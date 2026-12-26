-- Candidate FINSER migration after institutional-binding-schema.sql.
-- Provision only with an independently verified single-case authorization. Store a SHA-256
-- fingerprint of the HMAC key, never the key itself. This registry does not authorize a holder or a draft.
DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['finser_movil_principal_owner','finser_movil_principal_provisioner'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',role_name);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=role_name
      AND (rolcanlogin OR rolinherit OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)) THEN
      RAISE EXCEPTION 'institutional principal roles must be restricted';
    END IF;
  END LOOP;
END $$;

GRANT USAGE,CREATE ON SCHEMA finser_movil_capture TO finser_movil_principal_owner;
GRANT USAGE ON SCHEMA finser_movil_capture TO finser_movil_principal_provisioner;
GRANT USAGE ON SCHEMA public TO finser_movil_principal_owner;
GRANT SELECT (id,nombre,codigo,activo) ON public."Aliado" TO finser_movil_principal_owner;
GRANT SELECT (id,nombre,codigo,"aliadoId",activa) ON public."Sede" TO finser_movil_principal_owner;
GRANT SELECT (id,"rolId","sedeId",activo) ON public."Usuario" TO finser_movil_principal_owner;
GRANT SELECT (id,nombre) ON public."Rol" TO finser_movil_principal_owner;
GRANT SELECT (id,nombre,"tipoPerfil",activo,"debeCambiarPin") ON public."Vendedor" TO finser_movil_principal_owner;
GRANT SELECT ("vendedorId","sedeId",activo) ON public."SedeVendedor" TO finser_movil_principal_owner;

CREATE TABLE finser_movil_capture.institutional_principal (
  actor_ref text PRIMARY KEY CHECK(actor_ref ~ '^MFIN-O-[a-f0-9]{32}$'),
  key_id text UNIQUE NOT NULL CHECK(key_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  key_fingerprint text UNIQUE NOT NULL CHECK(key_fingerprint ~ '^[a-f0-9]{64}$'),
  case_ref text NOT NULL CHECK(case_ref ~ '^MFIN-[a-f0-9]{32}$'),
  ally_id integer NOT NULL CHECK(ally_id>0),
  sede_id integer NOT NULL CHECK(sede_id>0),
  user_id integer NOT NULL CHECK(user_id>0),
  seller_id integer NOT NULL CHECK(seller_id>0),
  access_sede_id integer NOT NULL CHECK(access_sede_id=sede_id),
  role text NOT NULL DEFAULT 'seller' CHECK(role='seller'),
  purpose text NOT NULL DEFAULT 'continuation-existing-draft' CHECK(purpose='continuation-existing-draft'),
  issued_at timestamptz NOT NULL CHECK(isfinite(issued_at)),
  valid_from timestamptz NOT NULL CHECK(isfinite(valid_from)),
  valid_until timestamptz NOT NULL CHECK(isfinite(valid_until)),
  authorized_until timestamptz NOT NULL CHECK(isfinite(authorized_until)),
  authorization_digest text NOT NULL CHECK(authorization_digest ~ '^[a-f0-9]{64}$'),
  CHECK(valid_from<valid_until AND issued_at<valid_until AND valid_until<=authorized_until)
);

CREATE TABLE finser_movil_capture.institutional_principal_revocation (
  actor_ref text PRIMARY KEY REFERENCES finser_movil_capture.institutional_principal(actor_ref),
  revoked_at timestamptz NOT NULL CHECK(isfinite(revoked_at)),
  revocation_digest text NOT NULL CHECK(revocation_digest ~ '^[a-f0-9]{64}$')
);

ALTER TABLE finser_movil_capture.institutional_principal ENABLE ROW LEVEL SECURITY;
ALTER TABLE finser_movil_capture.institutional_principal_revocation ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON finser_movil_capture.institutional_principal,finser_movil_capture.institutional_principal_revocation
  FROM PUBLIC,finser_movil_capture_runtime,finser_movil_institutional_writer,finser_movil_principal_provisioner;

CREATE FUNCTION finser_movil_capture.prevent_institutional_principal_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'institutional principal history is append-only' USING ERRCODE='23514';
END $$;

CREATE TRIGGER immutable_institutional_principal
  BEFORE UPDATE OR DELETE OR TRUNCATE ON finser_movil_capture.institutional_principal
  FOR EACH STATEMENT EXECUTE FUNCTION finser_movil_capture.prevent_institutional_principal_mutation();
CREATE TRIGGER immutable_institutional_principal_revocation
  BEFORE UPDATE OR DELETE OR TRUNCATE ON finser_movil_capture.institutional_principal_revocation
  FOR EACH STATEMENT EXECUTE FUNCTION finser_movil_capture.prevent_institutional_principal_mutation();

-- Match the official access account and single branch, as well as the effective seller and active assignment.
CREATE FUNCTION finser_movil_capture.institutional_principal_directory_matches(
  p_ally integer,p_sede integer,p_user integer,p_seller integer,p_access_sede integer
) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public."Aliado" a
    JOIN public."Sede" s ON s.id=p_sede AND s."aliadoId"=a.id
    JOIN public."Usuario" u ON u.id=p_user AND u."sedeId"=s.id
    JOIN public."Rol" r ON r.id=u."rolId"
    JOIN public."Vendedor" v ON v.id=p_seller
    JOIN public."SedeVendedor" sv ON sv."vendedorId"=v.id AND sv."sedeId"=p_access_sede
    WHERE a.id=p_ally AND p_access_sede=s.id AND a.activo AND s.activa AND u.activo AND v.activo AND sv.activo
      AND upper(btrim(a.nombre))='MOVIL AI' AND upper(btrim(a.codigo))='MOVIL-AI'
      AND upper(btrim(s.nombre))='MOVIL AI VIRTUAL' AND upper(btrim(s.codigo))='MOVIL-AI-VIRTUAL'
      AND upper(btrim(r.nombre))='USUARIO' AND upper(btrim(v."tipoPerfil"))='VENDEDOR'
      AND upper(translate(btrim(v.nombre),'áÁ','aA'))='NICOLAS MOVIL AI'
      AND v."debeCambiarPin" IS FALSE
  )
$$;

CREATE FUNCTION finser_movil_capture.register_institutional_principal(
  p_principal text,p_key_id text,p_fingerprint text,p_case text,
  p_ally integer,p_sede integer,p_user integer,p_seller integer,p_access_sede integer,
  p_valid_from timestamptz,p_valid_until timestamptz,p_authorized_until timestamptz,p_authorization_digest text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE issued timestamptz;
BEGIN
  IF (p_principal ~ '^MFIN-O-[a-f0-9]{32}$') IS NOT TRUE THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('mfin-institutional-principal:'||p_principal,0));
  issued:=clock_timestamp();
  IF (p_key_id ~ '^[A-Za-z0-9_-]{1,64}$'
    AND p_fingerprint ~ '^[a-f0-9]{64}$' AND p_case ~ '^MFIN-[a-f0-9]{32}$'
    AND p_authorization_digest ~ '^[a-f0-9]{64}$' AND isfinite(p_valid_from) AND isfinite(p_valid_until)
    AND isfinite(p_authorized_until) AND p_valid_from<p_valid_until AND issued<p_valid_until
    AND p_valid_until<=p_authorized_until
    AND finser_movil_capture.institutional_principal_directory_matches(p_ally,p_sede,p_user,p_seller,p_access_sede)) IS NOT TRUE THEN
    RETURN false;
  END IF;
  INSERT INTO finser_movil_capture.institutional_principal(
    actor_ref,key_id,key_fingerprint,case_ref,ally_id,sede_id,user_id,seller_id,access_sede_id,
    issued_at,valid_from,valid_until,authorized_until,authorization_digest
  ) VALUES (p_principal,p_key_id,p_fingerprint,p_case,p_ally,p_sede,p_user,p_seller,p_access_sede,
    issued,p_valid_from,p_valid_until,p_authorized_until,p_authorization_digest)
  ON CONFLICT DO NOTHING;
  RETURN FOUND;
END $$;

CREATE FUNCTION finser_movil_capture.revoke_institutional_principal(p_principal text,p_revocation_digest text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF (p_principal ~ '^MFIN-O-[a-f0-9]{32}$' AND p_revocation_digest ~ '^[a-f0-9]{64}$') IS NOT TRUE THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('mfin-institutional-principal:'||p_principal,0));
  INSERT INTO finser_movil_capture.institutional_principal_revocation(actor_ref,revoked_at,revocation_digest)
    SELECT actor_ref,clock_timestamp(),p_revocation_digest
    FROM finser_movil_capture.institutional_principal WHERE actor_ref=p_principal
    ON CONFLICT DO NOTHING;
  RETURN FOUND;
END $$;

CREATE FUNCTION finser_movil_capture.current_institutional_principal(p_principal text,p_key_id text,p_case text,p_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE actual_time timestamptz; principal jsonb;
BEGIN
  IF (p_principal ~ '^MFIN-O-[a-f0-9]{32}$' AND p_key_id ~ '^[A-Za-z0-9_-]{1,64}$'
    AND p_case ~ '^MFIN-[a-f0-9]{32}$' AND isfinite(p_at)) IS NOT TRUE THEN RETURN NULL; END IF;
  -- An older transaction snapshot could otherwise hide a committed revocation.
  IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') THEN RETURN NULL; END IF;
  -- A transaction that resolves the current grant can finish before the concurrent revocation is committed.
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('mfin-institutional-principal:'||p_principal,0));
  actual_time:=clock_timestamp();
  SELECT jsonb_build_object('actorRef',p.actor_ref,'scope',jsonb_build_object(
    'allyId',p.ally_id,'sedeId',p.sede_id,'userId',p.user_id,'sellerId',p.seller_id,'role',p.role),
    'validUntil',to_char(p.valid_until AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'fingerprint',p.key_fingerprint) INTO principal
  FROM finser_movil_capture.institutional_principal p
  WHERE p.actor_ref=p_principal AND p.key_id=p_key_id AND p.case_ref=p_case
    AND p.purpose='continuation-existing-draft' AND p.role='seller'
    AND p.issued_at<=actual_time AND p.valid_from<=actual_time AND actual_time<p.valid_until
    AND p.valid_from<=p_at AND p_at<p.valid_until
    AND NOT EXISTS(SELECT 1 FROM finser_movil_capture.institutional_principal_revocation r WHERE r.actor_ref=p.actor_ref)
    AND finser_movil_capture.institutional_principal_directory_matches(p.ally_id,p.sede_id,p.user_id,p.seller_id,p.access_sede_id);
  RETURN principal;
END $$;

REVOKE ALL ON FUNCTION
  finser_movil_capture.prevent_institutional_principal_mutation(),
  finser_movil_capture.institutional_principal_directory_matches(integer,integer,integer,integer,integer),
  finser_movil_capture.register_institutional_principal(text,text,text,text,integer,integer,integer,integer,integer,timestamptz,timestamptz,timestamptz,text),
  finser_movil_capture.revoke_institutional_principal(text,text),
  finser_movil_capture.current_institutional_principal(text,text,text,timestamptz)
  FROM PUBLIC,finser_movil_capture_runtime,finser_movil_institutional_writer,finser_movil_principal_provisioner;
GRANT EXECUTE ON FUNCTION
  finser_movil_capture.register_institutional_principal(text,text,text,text,integer,integer,integer,integer,integer,timestamptz,timestamptz,timestamptz,text),
  finser_movil_capture.revoke_institutional_principal(text,text)
  TO finser_movil_principal_provisioner;
GRANT EXECUTE ON FUNCTION finser_movil_capture.current_institutional_principal(text,text,text,timestamptz)
  TO finser_movil_capture_runtime,finser_movil_institutional_writer;

ALTER TABLE finser_movil_capture.institutional_principal OWNER TO finser_movil_principal_owner;
ALTER TABLE finser_movil_capture.institutional_principal_revocation OWNER TO finser_movil_principal_owner;
ALTER FUNCTION finser_movil_capture.prevent_institutional_principal_mutation() OWNER TO finser_movil_principal_owner;
ALTER FUNCTION finser_movil_capture.institutional_principal_directory_matches(integer,integer,integer,integer,integer) OWNER TO finser_movil_principal_owner;
ALTER FUNCTION finser_movil_capture.register_institutional_principal(text,text,text,text,integer,integer,integer,integer,integer,timestamptz,timestamptz,timestamptz,text) OWNER TO finser_movil_principal_owner;
ALTER FUNCTION finser_movil_capture.revoke_institutional_principal(text,text) OWNER TO finser_movil_principal_owner;
ALTER FUNCTION finser_movil_capture.current_institutional_principal(text,text,text,timestamptz) OWNER TO finser_movil_principal_owner;
REVOKE CREATE ON SCHEMA finser_movil_capture FROM finser_movil_principal_owner;
