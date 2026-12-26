-- Candidate institutional installation guard, after capture-dispatch-schema.sql and other institutional migrations.
-- Extend the existing durable nonce journal for the newly signed continuation request channel.
ALTER TABLE finser_movil_capture.inbound_nonce DROP CONSTRAINT inbound_nonce_channel_check;
ALTER TABLE finser_movil_capture.inbound_nonce ADD CONSTRAINT inbound_nonce_channel_check
  CHECK(channel IN ('movil-case-to-finser','finser-assessment-internal','movil-continuation-to-finser'));

-- Recipient registry for encrypted, independently signed institutional proof receipts. No signing key exists in app role.
DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='finser_movil_provider_receipt_writer') THEN
  CREATE ROLE finser_movil_provider_receipt_writer NOLOGIN;
END IF; END $$;
GRANT USAGE ON SCHEMA finser_movil_capture TO finser_movil_provider_receipt_writer;
CREATE TABLE finser_movil_capture.provider_proof_receipt (
  kind text NOT NULL CHECK(kind IN ('case','assessment-review','preexisting-review','operator-access','holder-session','draft','draft-context','individual-plan')),
  case_ref text NOT NULL CHECK(case_ref ~ '^MFIN-[a-f0-9]{32}$'),
  subject_ref text NOT NULL CHECK(subject_ref ~ '^[a-f0-9]{64}$'),
  ally_id bigint NOT NULL CHECK(ally_id>0),
  issued_at timestamptz NOT NULL,expires_at timestamptz NOT NULL CHECK(expires_at>issued_at),
  state text NOT NULL CHECK(state IN ('active','revoked')),
  proof_source text NOT NULL CHECK(proof_source IN ('institutional-verified','fixture')),
  key_id text NOT NULL CHECK(key_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  payload_digest text NOT NULL CHECK(payload_digest ~ '^[a-f0-9]{64}$'),
  signature text NOT NULL CHECK(signature ~ '^[A-Za-z0-9_-]{86}$'),
  sealed jsonb NOT NULL CHECK(finser_movil_capture.exact_keys(sealed,ARRAY['nonce','tag','ciphertext']) AND sealed->>'nonce' ~ '^[A-Za-z0-9_-]{16}$' AND sealed->>'tag' ~ '^[A-Za-z0-9_-]{22}$' AND sealed->>'ciphertext' ~ '^[A-Za-z0-9_-]+$' AND length(sealed->>'ciphertext')<=65536),
  PRIMARY KEY(kind,subject_ref,issued_at)
);
ALTER TABLE finser_movil_capture.provider_proof_receipt ENABLE ROW LEVEL SECURITY;
CREATE POLICY provider_proof_scope ON finser_movil_capture.provider_proof_receipt TO finser_movil_capture_runtime,finser_movil_institutional_writer,finser_movil_provider_receipt_writer
  USING (ally_id=NULLIF(current_setting('finser_movil_capture.ally_id',true),'')::bigint)
  WITH CHECK (ally_id=NULLIF(current_setting('finser_movil_capture.ally_id',true),'')::bigint);
REVOKE ALL ON finser_movil_capture.provider_proof_receipt FROM PUBLIC,finser_movil_capture_runtime,finser_movil_institutional_writer,finser_movil_provider_receipt_writer;
GRANT SELECT ON finser_movil_capture.provider_proof_receipt TO finser_movil_capture_runtime,finser_movil_institutional_writer;
GRANT INSERT ON finser_movil_capture.provider_proof_receipt TO finser_movil_provider_receipt_writer;
CREATE INDEX provider_case_receipt_lookup ON finser_movil_capture.provider_proof_receipt(case_ref,kind,issued_at DESC);
CREATE FUNCTION finser_movil_capture.guard_provider_receipt_subject() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.kind||':'||NEW.subject_ref,0));
  IF EXISTS(SELECT 1 FROM finser_movil_capture.provider_proof_receipt r WHERE r.kind=NEW.kind AND (r.subject_ref=NEW.subject_ref OR NEW.kind='case' AND r.case_ref=NEW.case_ref)
    AND (r.case_ref<>NEW.case_ref OR r.ally_id<>NEW.ally_id OR r.proof_source<>NEW.proof_source OR r.issued_at>=NEW.issued_at OR r.state='revoked' AND NEW.state='active')) THEN
    RAISE EXCEPTION 'institutional receipt conflict' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_provider_receipt_subject BEFORE INSERT ON finser_movil_capture.provider_proof_receipt FOR EACH ROW EXECUTE FUNCTION finser_movil_capture.guard_provider_receipt_subject();
CREATE FUNCTION finser_movil_capture.provider_scope_for_case(p_case text) RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT ally_id FROM finser_movil_capture.provider_proof_receipt WHERE kind='case' AND case_ref=p_case ORDER BY issued_at DESC LIMIT 1
$$;
CREATE FUNCTION finser_movil_capture.provider_scope_for_holder(p_subject text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('allyId',ally_id,'caseRef',case_ref) FROM finser_movil_capture.provider_proof_receipt WHERE kind='holder-session' AND subject_ref=p_subject ORDER BY issued_at DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION finser_movil_capture.guard_provider_receipt_subject(),finser_movil_capture.provider_scope_for_case(text),finser_movil_capture.provider_scope_for_holder(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finser_movil_capture.provider_scope_for_case(text),finser_movil_capture.provider_scope_for_holder(text) TO finser_movil_capture_runtime;
