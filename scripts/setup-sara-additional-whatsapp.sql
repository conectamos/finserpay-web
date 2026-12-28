-- Private per-credit permission. Existing phones, outbound notifications and credit data are never updated.
CREATE TABLE IF NOT EXISTS movil_collections_identity.additional_whatsapp (
 grant_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 credit_id integer NOT NULL REFERENCES public."Credito"(id),
 phone text NOT NULL CHECK (phone ~ '^573[0-9]{9}$'),
 holder_binding text NOT NULL CHECK(length(holder_binding)=64),
 can_extend boolean NOT NULL DEFAULT false,
 granted_by integer NOT NULL REFERENCES public."Usuario"(id),
 granted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 evidence_ref text NOT NULL CHECK(evidence_ref ~ '^[A-Za-z0-9][A-Za-z0-9_:-]{0,119}$'),
 revoked_by integer REFERENCES public."Usuario"(id),
 revoked_at timestamptz,
 CHECK ((revoked_by IS NULL)=(revoked_at IS NULL)),
 UNIQUE(credit_id,evidence_ref)
);
CREATE UNIQUE INDEX IF NOT EXISTS additional_whatsapp_active_credit ON movil_collections_identity.additional_whatsapp(credit_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS additional_whatsapp_active_phone ON movil_collections_identity.additional_whatsapp(phone) WHERE revoked_at IS NULL;
REVOKE ALL ON movil_collections_identity.additional_whatsapp FROM PUBLIC;

CREATE OR REPLACE FUNCTION movil_collections_identity.additional_holder_binding(credit integer,folio text,document text,primary_phone text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(credit,folio,document,primary_phone)::text,'UTF8')),'hex')
$$;
REVOKE ALL ON FUNCTION movil_collections_identity.additional_holder_binding(int,text,text,text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION movil_collections_identity.assert_additional_admin(actor integer)
RETURNS void LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
BEGIN
 IF NOT EXISTS (SELECT FROM public."Usuario" u JOIN public."Rol" r ON r.id=u."rolId"
  JOIN public."Sede" s ON s.id=u."sedeId" JOIN public."Aliado" a ON a.id=s."aliadoId"
  WHERE u.id=actor AND u.activo AND s.activa AND a.activo AND upper(trim(r.nombre))='ADMIN' AND upper(trim(a.codigo))='FINSERPAY')
 THEN RAISE EXCEPTION 'Additional WhatsApp admin required' USING ERRCODE='42501'; END IF;
END
$$;
REVOKE ALL ON FUNCTION movil_collections_identity.assert_additional_admin(int) FROM PUBLIC;

CREATE OR REPLACE FUNCTION movil_collections_identity.additional_whatsapp_events(credit integer,actor integer)
RETURNS TABLE(grant_id uuid,phone text,granted_at timestamptz,revoked_at timestamptz,usable boolean,can_extend boolean)
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
BEGIN
 PERFORM movil_collections_identity.assert_additional_admin(actor);
 RETURN QUERY SELECT g.grant_id,g.phone,g.granted_at,g.revoked_at,g.revoked_at IS NULL
 AND upper(trim(cr.estado)) IN ('ENTREGABLE','ENTREGADO','FINALIZADO','ACTIVO','AL_DIA','MORA','MORA_BLOQUEADO','ROBO_BLOQUEADO','PAGADO','PAZ_Y_SALVO')
 AND (g.holder_binding=movil_collections_identity.additional_holder_binding(cr.id,cr.folio,
   movil_collections_identity.document(cr."clienteDocumento",cr."clienteTipoDocumento"),movil_collections_identity.phone(cr."clienteTelefono"))) IS TRUE,g.can_extend
 FROM movil_collections_identity.additional_whatsapp g JOIN public."Credito" cr ON cr.id=g.credit_id
 WHERE g.credit_id=credit ORDER BY g.granted_at DESC,g.grant_id;
END
$$;
REVOKE ALL ON FUNCTION movil_collections_identity.additional_whatsapp_events(int,int) FROM PUBLIC;

CREATE OR REPLACE FUNCTION movil_collections_identity.set_additional_whatsapp(credit integer,actor integer,new_phone text,expected uuid,evidence text,allow_extension boolean DEFAULT false)
RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
 c record; existing movil_collections_identity.additional_whatsapp%ROWTYPE; binding text; new_id uuid;
BEGIN
 PERFORM movil_collections_identity.assert_additional_admin(actor);
 SELECT x.folio,movil_collections_identity.document(x."clienteDocumento",x."clienteTipoDocumento") AS document,
   movil_collections_identity.phone(x."clienteTelefono") AS primary_phone INTO c FROM public."Credito" x WHERE x.id=credit FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Invalid credit' USING ERRCODE='22023'; END IF;
 SELECT * INTO existing FROM movil_collections_identity.additional_whatsapp g WHERE g.credit_id=credit AND g.revoked_at IS NULL;
 IF allow_extension IS NULL THEN RAISE EXCEPTION 'Permission scope required' USING ERRCODE='22023'; END IF;
 IF new_phone IS NULL THEN
   IF expected IS NULL OR evidence IS NOT NULL OR allow_extension THEN RAISE EXCEPTION 'Invalid revocation' USING ERRCODE='22023'; END IF;
   IF existing.grant_id IS NULL AND EXISTS (SELECT FROM movil_collections_identity.additional_whatsapp g
     WHERE g.grant_id=expected AND g.credit_id=credit AND g.revoked_at IS NOT NULL) THEN RETURN expected; END IF;
   IF existing.grant_id IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Permission changed' USING ERRCODE='40001'; END IF;
   UPDATE movil_collections_identity.additional_whatsapp SET revoked_by=actor,revoked_at=clock_timestamp() WHERE grant_id=expected;
   RETURN expected;
 END IF;
 binding:=movil_collections_identity.additional_holder_binding(credit,c.folio,c.document,c.primary_phone);
 IF binding IS NULL OR new_phone=c.primary_phone OR new_phone !~ '^573[0-9]{9}$' OR evidence IS NULL OR evidence !~ '^[A-Za-z0-9][A-Za-z0-9_:-]{0,119}$'
 THEN RAISE EXCEPTION 'Invalid additional permission' USING ERRCODE='22023'; END IF;
 IF existing.grant_id IS NOT NULL AND existing.phone=new_phone AND existing.evidence_ref=evidence AND existing.granted_by=actor AND existing.holder_binding=binding AND existing.can_extend=allow_extension
   AND (expected IS NULL OR expected=existing.grant_id) THEN RETURN existing.grant_id; END IF;
 IF existing.grant_id IS NOT NULL OR expected IS NOT NULL OR EXISTS (SELECT FROM movil_collections_identity.additional_whatsapp g WHERE g.credit_id=credit AND g.evidence_ref=evidence)
 THEN RAISE EXCEPTION 'Permission changed or evidence already used' USING ERRCODE='40001'; END IF;
 INSERT INTO movil_collections_identity.additional_whatsapp(credit_id,phone,holder_binding,granted_by,evidence_ref,can_extend)
 VALUES(credit,new_phone,binding,actor,evidence,allow_extension) RETURNING grant_id INTO new_id;
 RETURN new_id;
END
$$;
REVOKE ALL ON FUNCTION movil_collections_identity.set_additional_whatsapp(int,int,text,uuid,text,boolean) FROM PUBLIC;
