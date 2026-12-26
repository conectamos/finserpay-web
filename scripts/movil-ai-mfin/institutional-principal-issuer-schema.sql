-- Candidate migration after institutional-installation-schema.sql and institutional-principal-schema.sql.
-- The provider writer remains insert-only; the definer cannot read or mutate FINSER source records.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='finser_movil_operator_receipt_definer') THEN
    CREATE ROLE finser_movil_operator_receipt_definer NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='finser_movil_operator_receipt_definer'
    AND (rolcanlogin OR rolinherit OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)) THEN
    RAISE EXCEPTION 'operator receipt definer must be restricted';
  END IF;
END $$;
GRANT USAGE,CREATE ON SCHEMA finser_movil_capture TO finser_movil_operator_receipt_definer;
GRANT SELECT,INSERT ON finser_movil_capture.provider_proof_receipt TO finser_movil_operator_receipt_definer;
CREATE POLICY operator_receipt_definer_scope ON finser_movil_capture.provider_proof_receipt
  TO finser_movil_operator_receipt_definer USING (kind IN ('case','operator-access') AND ally_id=NULLIF(current_setting('finser_movil_capture.ally_id',true),'')::bigint)
  WITH CHECK (kind='operator-access' AND ally_id=NULLIF(current_setting('finser_movil_capture.ally_id',true),'')::bigint);
GRANT EXECUTE ON FUNCTION finser_movil_capture.current_institutional_principal(text,text,text,timestamptz)
    TO finser_movil_provider_receipt_writer,finser_movil_operator_receipt_definer;

CREATE TABLE finser_movil_capture.operator_access_issue (
  idempotency_key text PRIMARY KEY CHECK(idempotency_key ~ '^[a-f0-9]{64}$'),
  kind text NOT NULL DEFAULT 'operator-access' CHECK(kind='operator-access'),
  subject_ref text NOT NULL CHECK(subject_ref ~ '^[a-f0-9]{64}$'),
  case_ref text NOT NULL CHECK(case_ref ~ '^MFIN-[a-f0-9]{32}$'),
  ally_id bigint NOT NULL CHECK(ally_id>0), issued_at timestamptz NOT NULL,
  principal_ref text NOT NULL CHECK(principal_ref ~ '^MFIN-O-[a-f0-9]{32}$'),
  principal_fingerprint text NOT NULL CHECK(principal_fingerprint ~ '^[a-f0-9]{64}$'),
  authorization_digest text NOT NULL CHECK(authorization_digest ~ '^[a-f0-9]{64}$'),
  binding_digest text NOT NULL CHECK(binding_digest ~ '^[a-f0-9]{64}$'),
  UNIQUE(kind,subject_ref,issued_at),
  FOREIGN KEY(kind,subject_ref,issued_at) REFERENCES finser_movil_capture.provider_proof_receipt(kind,subject_ref,issued_at)
);
ALTER TABLE finser_movil_capture.operator_access_issue ENABLE ROW LEVEL SECURITY;
CREATE POLICY operator_access_issue_scope ON finser_movil_capture.operator_access_issue TO finser_movil_operator_receipt_definer
  USING (ally_id=NULLIF(current_setting('finser_movil_capture.ally_id',true),'')::bigint)
  WITH CHECK (ally_id=NULLIF(current_setting('finser_movil_capture.ally_id',true),'')::bigint);
REVOKE ALL ON finser_movil_capture.operator_access_issue FROM PUBLIC,finser_movil_provider_receipt_writer,finser_movil_capture_runtime,finser_movil_institutional_writer;
GRANT SELECT,INSERT ON finser_movil_capture.operator_access_issue TO finser_movil_operator_receipt_definer;

-- Called only with receipt bytes already verified by the independent Ed25519 issuer/adapter.
-- A direct SQL call cannot authenticate ciphertext for the consumer; the consumer verifies its signature.
CREATE FUNCTION finser_movil_capture.append_operator_access_receipt(
  p_request jsonb,p_principal jsonb,p_authorization text,p_binding text,p_evidence_until timestamptz,p_idempotency text,p_record jsonb
) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE m jsonb; sealed jsonb; actual_clock timestamptz; issued timestamptz; expires timestamptz;
  ally bigint; subject text; case_subject text; payload_hash text; idempotency_hash text; current_grant jsonb;
  prior finser_movil_capture.provider_proof_receipt%ROWTYPE; linked finser_movil_capture.operator_access_issue%ROWTYPE;
  case_receipt finser_movil_capture.provider_proof_receipt%ROWTYPE;
BEGIN
  IF NOT row_security_active('finser_movil_capture.provider_proof_receipt') OR NOT row_security_active('finser_movil_capture.operator_access_issue')
    OR current_setting('transaction_isolation') <> 'read committed' THEN RETURN 'blocked'; END IF;
  IF (p_request->>'caseRef' ~ '^MFIN-[a-f0-9]{32}$' AND p_request->>'draftRef' ~ '^MFIN-B-[a-f0-9]{32}$'
    AND p_request->>'principalRef' ~ '^MFIN-O-[a-f0-9]{32}$' AND p_request->>'keyId' ~ '^[A-Za-z0-9_-]{1,64}$'
    AND p_principal->>'actorRef'=p_request->>'principalRef' AND p_principal->>'fingerprint' ~ '^[a-f0-9]{64}$'
    AND p_authorization ~ '^[a-f0-9]{64}$' AND p_binding ~ '^[a-f0-9]{64}$' AND p_idempotency ~ '^[a-f0-9]{64}$'
    AND isfinite(p_evidence_until)) IS NOT TRUE THEN RETURN 'blocked'; END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(p_request))<>4 THEN RETURN 'blocked'; END IF;
  m:=p_record->'metadata'; sealed:=p_record->'sealed';
  ally:=NULLIF(current_setting('finser_movil_capture.ally_id',true),'')::bigint;
  IF (ally>0 AND ally=(p_principal#>>'{scope,allyId}')::bigint AND p_principal#>>'{scope,role}'='seller'
    AND m->>'kind'='operator-access' AND m->>'state'='active' AND m->>'source'='institutional-verified'
    AND m->>'caseRef'=p_request->>'caseRef' AND (m->>'allyId')::bigint=ally
    AND m->>'keyId' ~ '^[A-Za-z0-9_-]{1,64}$' AND p_record->>'signature' ~ '^[A-Za-z0-9_-]{86}$') IS NOT TRUE THEN RETURN 'blocked'; END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(p_record))<>3 OR (SELECT count(*) FROM jsonb_object_keys(m))<>10 THEN RETURN 'blocked'; END IF;

  -- Canonical encoding for the fixed ASCII-only opaque reference contract (same field order as digestOpaque).
  subject:=encode(sha256(convert_to(format('{"kind":"operator-access","purpose":"finser-institutional-subject-v1","value":{"caseRef":"%s","draftRef":"%s","keyId":"%s"}}',
    p_request->>'caseRef',p_request->>'draftRef',p_request->>'keyId'),'UTF8')),'hex');
  case_subject:=encode(sha256(convert_to(format('{"kind":"case","purpose":"finser-institutional-subject-v1","value":{"caseRef":"%s"}}',p_request->>'caseRef'),'UTF8')),'hex');
  payload_hash:=encode(sha256(convert_to(format('{"caseRef":"%s","draftRef":"%s","keyId":"%s","principalRef":"%s"}',
    p_request->>'caseRef',p_request->>'draftRef',p_request->>'keyId',p_request->>'principalRef'),'UTF8')),'hex');
  idempotency_hash:=encode(sha256(convert_to(format('{"authorizationDigest":"%s","bindingDigest":"%s","payloadDigest":"%s","principalFingerprint":"%s","purpose":"finser-mfin-operator-access-admission-v1","subjectRef":"%s"}',
    p_authorization,p_binding,payload_hash,p_principal->>'fingerprint',subject),'UTF8')),'hex');
  IF (m->>'subjectRef'=subject AND m->>'payloadDigest'=payload_hash AND p_idempotency=idempotency_hash) IS NOT TRUE THEN RETURN 'blocked'; END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('operator-access:'||subject,0));
  actual_clock:=clock_timestamp(); issued:=(m->>'issuedAt')::timestamptz; expires:=(m->>'expiresAt')::timestamptz;
  IF (isfinite(issued) AND isfinite(expires) AND issued<=actual_clock AND actual_clock<expires
    AND expires<=issued+INTERVAL '5 minutes' AND expires<=p_evidence_until) IS NOT TRUE THEN RETURN 'blocked'; END IF;
  current_grant:=finser_movil_capture.current_institutional_principal(p_request->>'principalRef',p_request->>'keyId',p_request->>'caseRef',actual_clock);
  IF current_grant IS DISTINCT FROM p_principal OR (expires<=(current_grant->>'validUntil')::timestamptz) IS NOT TRUE THEN RETURN 'blocked'; END IF;

  -- Match the append-only registry guard's lock; competing case revocation must serialize with this read.
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('case:'||case_subject,0));
  SELECT * INTO case_receipt FROM finser_movil_capture.provider_proof_receipt
    WHERE kind='case' AND case_ref=p_request->>'caseRef' AND subject_ref=case_subject ORDER BY issued_at DESC LIMIT 1;
  IF NOT FOUND OR case_receipt.state<>'active' OR case_receipt.proof_source<>'institutional-verified'
    OR NOT (case_receipt.issued_at<=clock_timestamp() AND case_receipt.expires_at>=expires) THEN RETURN 'blocked'; END IF;

  SELECT * INTO prior FROM finser_movil_capture.provider_proof_receipt WHERE kind='operator-access' AND subject_ref=subject ORDER BY issued_at DESC LIMIT 1;
  IF FOUND THEN
    IF prior.state<>'active' OR prior.proof_source<>'institutional-verified' OR prior.case_ref<>p_request->>'caseRef' OR prior.payload_digest<>payload_hash THEN RETURN 'blocked'; END IF;
    SELECT * INTO linked FROM finser_movil_capture.operator_access_issue WHERE kind=prior.kind AND subject_ref=prior.subject_ref AND issued_at=prior.issued_at;
    IF NOT FOUND THEN RETURN 'blocked'; END IF;
    IF linked.idempotency_key=p_idempotency THEN
      IF prior.expires_at>clock_timestamp() THEN RETURN 'replay'; END IF;
      RETURN 'blocked';
    END IF;
    IF prior.issued_at>=issued THEN RETURN 'blocked'; END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM finser_movil_capture.operator_access_issue WHERE idempotency_key=p_idempotency) THEN RETURN 'blocked'; END IF;
  IF expires<=clock_timestamp() THEN RETURN 'blocked'; END IF;
  INSERT INTO finser_movil_capture.provider_proof_receipt(kind,case_ref,subject_ref,ally_id,issued_at,expires_at,state,proof_source,key_id,payload_digest,signature,sealed)
    VALUES ('operator-access',m->>'caseRef',subject,ally,issued,expires,'active','institutional-verified',m->>'keyId',payload_hash,p_record->>'signature',sealed);
  INSERT INTO finser_movil_capture.operator_access_issue(idempotency_key,subject_ref,case_ref,ally_id,issued_at,principal_ref,principal_fingerprint,authorization_digest,binding_digest)
    VALUES (p_idempotency,subject,m->>'caseRef',ally,issued,p_request->>'principalRef',p_principal->>'fingerprint',p_authorization,p_binding);
  RETURN 'created';
END $$;
REVOKE ALL ON FUNCTION finser_movil_capture.append_operator_access_receipt(jsonb,jsonb,text,text,timestamptz,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finser_movil_capture.append_operator_access_receipt(jsonb,jsonb,text,text,timestamptz,text,jsonb) TO finser_movil_provider_receipt_writer;
ALTER FUNCTION finser_movil_capture.append_operator_access_receipt(jsonb,jsonb,text,text,timestamptz,text,jsonb) OWNER TO finser_movil_operator_receipt_definer;
REVOKE CREATE ON SCHEMA finser_movil_capture FROM finser_movil_operator_receipt_definer;
