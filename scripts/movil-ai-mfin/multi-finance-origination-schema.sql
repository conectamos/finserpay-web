-- Candidate for new-customer origination only. No dependency on, or grants to,
-- existing credit assessment, consent archive or holder-intake tables.
DO $$
DECLARE role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['finser_movil_origination_owner','finser_movil_origination_writer','finser_movil_origination_scope_registrar','finser_movil_origination_document_registrar'] LOOP
    IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',role_name);
    END IF;
    IF EXISTS(SELECT 1 FROM pg_roles r WHERE r.rolname=role_name AND
      (r.rolcanlogin OR r.rolinherit OR r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls
        OR EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid))) THEN
      RAISE EXCEPTION 'origination role must be restricted';
    END IF;
  END LOOP;
END $$;

CREATE SCHEMA finser_movil_origination AUTHORIZATION finser_movil_origination_owner;
REVOKE ALL ON SCHEMA finser_movil_origination FROM PUBLIC;
SET ROLE finser_movil_origination_owner;

CREATE TABLE finser_movil_origination.authorization_document(
  kind text NOT NULL CHECK(kind IN ('act','notice')),
  version text NOT NULL CHECK(version ~ '^[a-z0-9-]{1,100}$'),
  digest text NOT NULL CHECK(digest ~ '^[a-f0-9]{64}$'),
  canonical_content text NOT NULL CHECK(length(canonical_content) BETWEEN 2 AND 32768
    AND jsonb_typeof(canonical_content::jsonb) IN ('array','object')
    AND digest=encode(sha256(convert_to(canonical_content,'UTF8')),'hex')),
  PRIMARY KEY(kind,version,digest),
  UNIQUE(kind,version)
);
ALTER TABLE finser_movil_origination.authorization_document ENABLE ROW LEVEL SECURITY;
ALTER TABLE finser_movil_origination.authorization_document FORCE ROW LEVEL SECURITY;
CREATE POLICY document_owner_read ON finser_movil_origination.authorization_document
  FOR SELECT TO finser_movil_origination_owner USING(true);
CREATE POLICY document_registrar_append ON finser_movil_origination.authorization_document
  FOR INSERT TO finser_movil_origination_document_registrar WITH CHECK(true);

CREATE TABLE finser_movil_origination.scope_authority(
  login_role text NOT NULL CHECK(login_role='finser_movil_origination_writer_login'),
  case_ref text NOT NULL CHECK(case_ref ~ '^MFIN-[a-f0-9]{32}$'),
  scope_ref text NOT NULL CHECK(scope_ref ~ '^MFIN-V-[a-f0-9]{32}$'),
  actor_ref text NOT NULL CHECK(actor_ref ~ '^MFIN-O-[a-f0-9]{32}$'),
  referral_ref text NOT NULL CHECK(referral_ref ~ '^PILOT-FINANCE-REF-AUTO-TURN-[a-f0-9]{32}$'),
  seller_ref text NOT NULL CHECK(seller_ref ~ '^MFIN-[A-Z]-[a-f0-9]{32}$'),
  ally_ref text NOT NULL CHECK(ally_ref ~ '^MFIN-[A-Z]-[a-f0-9]{32}$'),
  authority_digest text NOT NULL CHECK(authority_digest ~ '^[a-f0-9]{64}$'),
  act_version text NOT NULL CHECK(act_version='finser-multientidad-v1'),
  act_digest text NOT NULL CHECK(act_digest ~ '^[a-f0-9]{64}$'),
  notice_version text NOT NULL CHECK(notice_version ~ '^[a-z0-9-]{1,100}$'),
  notice_digest text NOT NULL CHECK(notice_digest ~ '^[a-f0-9]{64}$'),
  act_kind text GENERATED ALWAYS AS ('act') STORED,
  notice_kind text GENERATED ALWAYS AS ('notice') STORED,
  valid_from timestamptz NOT NULL,
  valid_until timestamptz NOT NULL CHECK(valid_from<valid_until),
  PRIMARY KEY(login_role,case_ref),
  UNIQUE(login_role,case_ref,authority_digest),
  FOREIGN KEY(act_kind,act_version,act_digest) REFERENCES finser_movil_origination.authorization_document(kind,version,digest),
  FOREIGN KEY(notice_kind,notice_version,notice_digest) REFERENCES finser_movil_origination.authorization_document(kind,version,digest)
);
CREATE TABLE finser_movil_origination.scope_revocation(
  login_role text NOT NULL,
  case_ref text NOT NULL,
  authority_digest text NOT NULL,
  revoked_at timestamptz NOT NULL,
  PRIMARY KEY(login_role,case_ref),
  FOREIGN KEY(login_role,case_ref,authority_digest)
    REFERENCES finser_movil_origination.scope_authority(login_role,case_ref,authority_digest)
);
ALTER TABLE finser_movil_origination.scope_authority ENABLE ROW LEVEL SECURITY;
ALTER TABLE finser_movil_origination.scope_authority FORCE ROW LEVEL SECURITY;
ALTER TABLE finser_movil_origination.scope_revocation ENABLE ROW LEVEL SECURITY;
ALTER TABLE finser_movil_origination.scope_revocation FORCE ROW LEVEL SECURITY;
CREATE POLICY authority_owner_read ON finser_movil_origination.scope_authority
  FOR SELECT TO finser_movil_origination_owner USING(true);
CREATE POLICY revocation_owner_read ON finser_movil_origination.scope_revocation
  FOR SELECT TO finser_movil_origination_owner USING(true);
CREATE POLICY authority_registrar_append ON finser_movil_origination.scope_authority
  FOR INSERT TO finser_movil_origination_scope_registrar WITH CHECK(true);
CREATE POLICY revocation_registrar_append ON finser_movil_origination.scope_revocation
  FOR INSERT TO finser_movil_origination_scope_registrar WITH CHECK(true);

CREATE FUNCTION finser_movil_origination.scope_authorized(p_until timestamptz DEFAULT NULL)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  WITH s AS (SELECT NULLIF(current_setting('finser_movil_origination.scope',true),'')::jsonb AS pin)
  SELECT session_user='finser_movil_origination_writer_login'
    AND pg_has_role(session_user,'finser_movil_origination_writer','MEMBER')
    AND EXISTS(
      SELECT 1 FROM finser_movil_origination.scope_authority a, s
      WHERE a.login_role=session_user
        AND a.case_ref=s.pin->>'caseRef' AND a.scope_ref=s.pin->>'scopeRef'
        AND a.actor_ref=s.pin->>'actorRef' AND a.referral_ref=s.pin->>'referralRef'
        AND a.seller_ref=s.pin->>'sellerRef' AND a.ally_ref=s.pin->>'allyRef'
        AND a.authority_digest=s.pin->>'authorityDigest'
        AND a.act_version=s.pin->>'actVersion' AND a.act_digest=s.pin->>'actDigest'
        AND a.notice_version=s.pin->>'noticeVersion' AND a.notice_digest=s.pin->>'noticeDigest'
        AND a.valid_from<=clock_timestamp() AND clock_timestamp()<a.valid_until
        AND (p_until IS NULL OR p_until<=a.valid_until)
        AND NOT EXISTS(SELECT 1 FROM finser_movil_origination.scope_revocation r
          WHERE r.login_role=a.login_role AND r.case_ref=a.case_ref AND r.authority_digest=a.authority_digest)
    )
$$;
REVOKE ALL ON FUNCTION finser_movil_origination.scope_authorized(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finser_movil_origination.scope_authorized(timestamptz) TO finser_movil_origination_writer;

CREATE FUNCTION finser_movil_origination.scope_matches(p_case text,p_scope text,p_actor text,p_referral text,p_seller text,p_ally text,p_digest text)
RETURNS boolean LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
  WITH s AS (SELECT NULLIF(current_setting('finser_movil_origination.scope',true),'')::jsonb AS pin)
  SELECT coalesce(finser_movil_origination.scope_authorized(NULL) AND p_case=s.pin->>'caseRef'
    AND p_scope=s.pin->>'scopeRef' AND p_actor=s.pin->>'actorRef' AND p_referral=s.pin->>'referralRef'
    AND p_seller=s.pin->>'sellerRef' AND p_ally=s.pin->>'allyRef' AND p_digest=s.pin->>'authorityDigest',false) FROM s
$$;
REVOKE ALL ON FUNCTION finser_movil_origination.scope_matches(text,text,text,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finser_movil_origination.scope_matches(text,text,text,text,text,text,text) TO finser_movil_origination_writer;

CREATE TABLE finser_movil_origination.invitation(
  request_ref text PRIMARY KEY CHECK(request_ref ~ '^MFIN-[ER]-[a-f0-9]{32}$'),
  case_ref text UNIQUE NOT NULL CHECK(case_ref ~ '^MFIN-[a-f0-9]{32}$'),
  scope_ref text NOT NULL CHECK(scope_ref ~ '^MFIN-V-[a-f0-9]{32}$'),
  actor_ref text NOT NULL CHECK(actor_ref ~ '^MFIN-O-[a-f0-9]{32}$'),
  referral_ref text NOT NULL CHECK(referral_ref ~ '^PILOT-FINANCE-REF-AUTO-TURN-[a-f0-9]{32}$'),
  seller_ref text NOT NULL CHECK(seller_ref ~ '^MFIN-[A-Z]-[a-f0-9]{32}$'),
  ally_ref text NOT NULL CHECK(ally_ref ~ '^MFIN-[A-Z]-[a-f0-9]{32}$'),
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK(issued_at<expires_at AND expires_at<=issued_at+interval '20 minutes'),
  token_hash text UNIQUE NOT NULL CHECK(token_hash ~ '^[a-f0-9]{64}$'),
  invite_receipt_ref text UNIQUE NOT NULL CHECK(invite_receipt_ref ~ '^MFIN-E-[a-f0-9]{32}$'),
  authority_digest text NOT NULL CHECK(authority_digest ~ '^[a-f0-9]{64}$')
);
CREATE TABLE finser_movil_origination.decision(
  request_ref text PRIMARY KEY REFERENCES finser_movil_origination.invitation(request_ref),
  decision text NOT NULL CHECK(decision IN ('granted','denied')),
  act_version text NOT NULL CHECK(act_version='finser-multientidad-v1'),
  act_digest text NOT NULL CHECK(act_digest ~ '^[a-f0-9]{64}$'),
  receipt_ref text UNIQUE NOT NULL CHECK(receipt_ref ~ '^MFIN-E-[a-f0-9]{32}$'),
  recorded_at timestamptz NOT NULL,
  notice_version text NOT NULL CHECK(notice_version ~ '^[a-z0-9-]{1,100}$'),
  notice_digest text NOT NULL CHECK(notice_digest ~ '^[a-f0-9]{64}$'),
  act_kind text GENERATED ALWAYS AS ('act') STORED,
  notice_kind text GENERATED ALWAYS AS ('notice') STORED,
  UNIQUE(request_ref,receipt_ref),
  FOREIGN KEY(act_kind,act_version,act_digest) REFERENCES finser_movil_origination.authorization_document(kind,version,digest),
  FOREIGN KEY(notice_kind,notice_version,notice_digest) REFERENCES finser_movil_origination.authorization_document(kind,version,digest)
);
CREATE TABLE finser_movil_origination.capture(
  request_ref text PRIMARY KEY,
  consent_receipt_ref text NOT NULL,
  receipt_ref text UNIQUE NOT NULL CHECK(receipt_ref ~ '^MFIN-E-[a-f0-9]{32}$'),
  field_count integer NOT NULL CHECK(field_count IN(14,20)),
  received_at timestamptz NOT NULL,
  key_id text NOT NULL CHECK(key_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  iv text NOT NULL CHECK(iv ~ '^[A-Za-z0-9_-]{16}$'),
  tag text NOT NULL CHECK(tag ~ '^[A-Za-z0-9_-]{21}[AQgw]$'),
  ciphertext text NOT NULL CHECK(length(ciphertext) BETWEEN 2 AND 16384 AND ciphertext ~ '^[A-Za-z0-9_-]+$' AND length(ciphertext)%4<>1),
  sealed_digest text NOT NULL CHECK(sealed_digest ~ '^[a-f0-9]{64}$'),
  FOREIGN KEY(request_ref,consent_receipt_ref) REFERENCES finser_movil_origination.decision(request_ref,receipt_ref)
);

ALTER TABLE finser_movil_origination.invitation ENABLE ROW LEVEL SECURITY;
ALTER TABLE finser_movil_origination.invitation FORCE ROW LEVEL SECURITY;
ALTER TABLE finser_movil_origination.decision ENABLE ROW LEVEL SECURITY;
ALTER TABLE finser_movil_origination.decision FORCE ROW LEVEL SECURITY;
ALTER TABLE finser_movil_origination.capture ENABLE ROW LEVEL SECURITY;
ALTER TABLE finser_movil_origination.capture FORCE ROW LEVEL SECURITY;
CREATE POLICY invitation_scope ON finser_movil_origination.invitation TO finser_movil_origination_writer
  USING(finser_movil_origination.scope_matches(case_ref,scope_ref,actor_ref,referral_ref,seller_ref,ally_ref,authority_digest))
  WITH CHECK(finser_movil_origination.scope_matches(case_ref,scope_ref,actor_ref,referral_ref,seller_ref,ally_ref,authority_digest));
CREATE POLICY invitation_owner_resolve ON finser_movil_origination.invitation
  FOR SELECT TO finser_movil_origination_owner USING(true);
CREATE POLICY decision_scope ON finser_movil_origination.decision TO finser_movil_origination_writer
  USING(EXISTS(SELECT 1 FROM finser_movil_origination.invitation i WHERE i.request_ref=decision.request_ref))
  WITH CHECK(EXISTS(SELECT 1 FROM finser_movil_origination.invitation i WHERE i.request_ref=decision.request_ref));
CREATE POLICY capture_scope ON finser_movil_origination.capture TO finser_movil_origination_writer
  USING(EXISTS(SELECT 1 FROM finser_movil_origination.invitation i WHERE i.request_ref=capture.request_ref))
  WITH CHECK(EXISTS(SELECT 1 FROM finser_movil_origination.invitation i WHERE i.request_ref=capture.request_ref));

-- These lookups return only opaque registered scope pins. Callers must first
-- authenticate the signed machine operation or verify the token format/hash.
CREATE FUNCTION finser_movil_origination.resolve_scope(p_kind text,p_case text,p_digest text,p_token text,p_request text,p_receipt text)
RETURNS jsonb LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('caseRef',a.case_ref,'scopeRef',a.scope_ref,'actorRef',a.actor_ref,'referralRef',a.referral_ref,
    'sellerRef',a.seller_ref,'allyRef',a.ally_ref,'authorityDigest',a.authority_digest,'actVersion',a.act_version,'actDigest',a.act_digest,
    'noticeVersion',a.notice_version,'noticeDigest',a.notice_digest)
  FROM finser_movil_origination.scope_authority a
  LEFT JOIN finser_movil_origination.invitation i ON i.case_ref=a.case_ref
    AND i.scope_ref=a.scope_ref AND i.actor_ref=a.actor_ref AND i.referral_ref=a.referral_ref
    AND i.seller_ref=a.seller_ref AND i.ally_ref=a.ally_ref AND i.authority_digest=a.authority_digest
  WHERE session_user='finser_movil_origination_writer_login'
    AND pg_has_role(session_user,'finser_movil_origination_writer','MEMBER') AND a.login_role=session_user
    AND a.valid_from<=clock_timestamp() AND clock_timestamp()<a.valid_until
    AND NOT EXISTS(SELECT 1 FROM finser_movil_origination.scope_revocation r WHERE r.login_role=a.login_role AND r.case_ref=a.case_ref AND r.authority_digest=a.authority_digest)
    AND (
      (p_kind='invite' AND p_case ~ '^MFIN-[a-f0-9]{32}$' AND p_digest ~ '^[a-f0-9]{64}$' AND a.case_ref=p_case AND a.authority_digest=p_digest
        AND p_token IS NULL AND p_request IS NULL AND p_receipt IS NULL)
      OR (p_kind='token' AND p_token ~ '^[a-f0-9]{64}$' AND i.token_hash=p_token AND i.expires_at>clock_timestamp()
        AND p_case IS NULL AND p_digest IS NULL AND p_request IS NULL AND p_receipt IS NULL)
      OR (p_kind='status' AND p_case ~ '^MFIN-[a-f0-9]{32}$' AND p_request ~ '^MFIN-[ER]-[a-f0-9]{32}$' AND p_receipt ~ '^MFIN-E-[a-f0-9]{32}$'
        AND a.case_ref=p_case AND i.request_ref=p_request AND i.invite_receipt_ref=p_receipt AND p_digest IS NULL AND p_token IS NULL)
    )
$$;
CREATE FUNCTION finser_movil_origination.resolve_invite_scope(p_case text,p_digest text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT finser_movil_origination.resolve_scope('invite',p_case,p_digest,NULL,NULL,NULL)
$$;
CREATE FUNCTION finser_movil_origination.resolve_token_scope(p_token text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT finser_movil_origination.resolve_scope('token',NULL,NULL,p_token,NULL,NULL)
$$;
CREATE FUNCTION finser_movil_origination.resolve_status_scope(p_case text,p_request text,p_receipt text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT finser_movil_origination.resolve_scope('status',p_case,NULL,NULL,p_request,p_receipt)
$$;
REVOKE ALL ON FUNCTION finser_movil_origination.resolve_scope(text,text,text,text,text,text),
  finser_movil_origination.resolve_invite_scope(text,text),finser_movil_origination.resolve_token_scope(text),
  finser_movil_origination.resolve_status_scope(text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finser_movil_origination.resolve_invite_scope(text,text),finser_movil_origination.resolve_token_scope(text),
  finser_movil_origination.resolve_status_scope(text,text,text) TO finser_movil_origination_writer;

CREATE FUNCTION finser_movil_origination.reject_mutation() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'origination records are immutable';
END $$;
CREATE FUNCTION finser_movil_origination.lock_registry_append() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('finser-origination-case-v1'),hashtext(NEW.case_ref));
  IF TG_TABLE_NAME='scope_revocation' THEN
    IF NEW.revoked_at>clock_timestamp()+interval '2 seconds' THEN
      RAISE EXCEPTION 'invalid origination authority event';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION finser_movil_origination.validate_invitation() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('finser-origination-case-v1'),hashtext(NEW.case_ref));
  IF NOT finser_movil_origination.scope_authorized(NEW.expires_at)
    OR NEW.issued_at>clock_timestamp()+interval '2 seconds' OR NEW.expires_at<=clock_timestamp() THEN
    RAISE EXCEPTION 'invalid origination invitation';
  END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION finser_movil_origination.validate_decision() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE i finser_movil_origination.invitation%ROWTYPE;
DECLARE pin jsonb;
BEGIN
  SELECT * INTO i FROM finser_movil_origination.invitation WHERE request_ref=NEW.request_ref;
  IF NOT FOUND THEN RAISE EXCEPTION 'invalid origination decision'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('finser-origination-case-v1'),hashtext(i.case_ref));
  pin:=NULLIF(current_setting('finser_movil_origination.scope',true),'')::jsonb;
  IF NOT finser_movil_origination.scope_authorized(NULL) OR clock_timestamp()>=i.expires_at
    OR NEW.recorded_at<i.issued_at OR NEW.recorded_at>=i.expires_at OR NEW.recorded_at>clock_timestamp()+interval '2 seconds'
    OR (NEW.act_version=pin->>'actVersion' AND NEW.act_digest=pin->>'actDigest'
      AND NEW.notice_version=pin->>'noticeVersion' AND NEW.notice_digest=pin->>'noticeDigest') IS NOT TRUE THEN
    RAISE EXCEPTION 'invalid origination decision';
  END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION finser_movil_origination.validate_capture() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE i finser_movil_origination.invitation%ROWTYPE;
DECLARE d finser_movil_origination.decision%ROWTYPE;
DECLARE expected_digest text;
BEGIN
  SELECT * INTO i FROM finser_movil_origination.invitation WHERE request_ref=NEW.request_ref;
  IF NOT FOUND THEN RAISE EXCEPTION 'invalid origination capture'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('finser-origination-case-v1'),hashtext(i.case_ref));
  SELECT * INTO d FROM finser_movil_origination.decision WHERE request_ref=NEW.request_ref;
  expected_digest:=encode(sha256(convert_to(concat_ws('|',NEW.consent_receipt_ref,NEW.receipt_ref,NEW.field_count::text,
    to_char(NEW.received_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),NEW.key_id,NEW.iv,NEW.tag,NEW.ciphertext),'UTF8')),'hex');
  IF d.decision IS DISTINCT FROM 'granted' OR d.receipt_ref IS DISTINCT FROM NEW.consent_receipt_ref
    OR NOT finser_movil_origination.scope_authorized(NULL)
    OR clock_timestamp()>=i.expires_at OR NEW.received_at<d.recorded_at OR NEW.received_at>=i.expires_at
    OR NEW.received_at>clock_timestamp()+interval '2 seconds' OR NEW.sealed_digest<>expected_digest THEN
    RAISE EXCEPTION 'invalid origination capture';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION finser_movil_origination.reject_mutation(),finser_movil_origination.lock_registry_append(),
  finser_movil_origination.validate_invitation(),finser_movil_origination.validate_decision(),finser_movil_origination.validate_capture() FROM PUBLIC;

CREATE TRIGGER scope_authority_append BEFORE INSERT ON finser_movil_origination.scope_authority FOR EACH ROW EXECUTE FUNCTION finser_movil_origination.lock_registry_append();
CREATE TRIGGER scope_revocation_append BEFORE INSERT ON finser_movil_origination.scope_revocation FOR EACH ROW EXECUTE FUNCTION finser_movil_origination.lock_registry_append();
CREATE TRIGGER invitation_validate BEFORE INSERT ON finser_movil_origination.invitation FOR EACH ROW EXECUTE FUNCTION finser_movil_origination.validate_invitation();
CREATE TRIGGER decision_validate BEFORE INSERT ON finser_movil_origination.decision FOR EACH ROW EXECUTE FUNCTION finser_movil_origination.validate_decision();
CREATE TRIGGER capture_validate BEFORE INSERT ON finser_movil_origination.capture FOR EACH ROW EXECUTE FUNCTION finser_movil_origination.validate_capture();
CREATE TRIGGER scope_authority_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON finser_movil_origination.scope_authority FOR EACH STATEMENT EXECUTE FUNCTION finser_movil_origination.reject_mutation();
CREATE TRIGGER authorization_document_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON finser_movil_origination.authorization_document FOR EACH STATEMENT EXECUTE FUNCTION finser_movil_origination.reject_mutation();
CREATE TRIGGER scope_revocation_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON finser_movil_origination.scope_revocation FOR EACH STATEMENT EXECUTE FUNCTION finser_movil_origination.reject_mutation();
CREATE TRIGGER invitation_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON finser_movil_origination.invitation FOR EACH STATEMENT EXECUTE FUNCTION finser_movil_origination.reject_mutation();
CREATE TRIGGER decision_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON finser_movil_origination.decision FOR EACH STATEMENT EXECUTE FUNCTION finser_movil_origination.reject_mutation();
CREATE TRIGGER capture_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON finser_movil_origination.capture FOR EACH STATEMENT EXECUTE FUNCTION finser_movil_origination.reject_mutation();

GRANT USAGE ON SCHEMA finser_movil_origination TO finser_movil_origination_writer,finser_movil_origination_scope_registrar,finser_movil_origination_document_registrar;
GRANT INSERT ON finser_movil_origination.authorization_document TO finser_movil_origination_document_registrar;
GRANT INSERT ON finser_movil_origination.scope_authority,finser_movil_origination.scope_revocation TO finser_movil_origination_scope_registrar;
GRANT SELECT,INSERT ON finser_movil_origination.invitation,finser_movil_origination.decision TO finser_movil_origination_writer;
GRANT INSERT ON finser_movil_origination.capture TO finser_movil_origination_writer;
GRANT SELECT(request_ref,consent_receipt_ref,receipt_ref,field_count,received_at,sealed_digest)
  ON finser_movil_origination.capture TO finser_movil_origination_writer;
RESET ROLE;
