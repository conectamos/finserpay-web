-- Install after the exact C02 context function. The installation owner owns
-- these views/functions, never the web runtime. The reader is a dedicated
-- login with no role membership and no grants on the original tables.
CREATE SCHEMA finser_delivery_read;
REVOKE ALL ON SCHEMA finser_delivery_read FROM PUBLIC;
CREATE TABLE finser_delivery_read.scope_pin(
  reader_role name PRIMARY KEY CHECK(reader_role='finser_mfin_delivery_reader_login'),
  payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object'),
  operator_key text NOT NULL CHECK(operator_key ~ '^[A-Za-z0-9_-]{1,64}$'),
  operator_fingerprint text NOT NULL CHECK(operator_fingerprint ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz NOT NULL CHECK(expires_at=(payload->>'expiresAt')::timestamptz)
);
REVOKE ALL ON finser_delivery_read.scope_pin FROM PUBLIC,finser_mfin_delivery_reader_login;

-- The session principal, rather than a caller-settable GUC, determines the
-- case. Current consent, principal, archive/proof and draft are independently
-- revalidated under the official C02 locks on every use of the boundary.
CREATE FUNCTION finser_delivery_read.read_context() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $$
DECLARE p finser_delivery_read.scope_pin%ROWTYPE; r record;
BEGIN
  IF session_user<>'finser_mfin_delivery_reader_login' OR current_setting('transaction_read_only')<>'on' OR
    current_setting('transaction_isolation')<>'read committed' THEN RETURN NULL; END IF;
  SELECT oid,rolcanlogin,rolinherit,rolsuper,rolbypassrls,rolcreatedb,rolcreaterole,rolreplication INTO r FROM pg_roles WHERE rolname=session_user;
  IF NOT FOUND OR NOT r.rolcanlogin OR r.rolinherit OR r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR
    EXISTS(SELECT 1 FROM pg_auth_members WHERE member=r.oid) THEN RETURN NULL; END IF;
  SELECT * INTO p FROM finser_delivery_read.scope_pin WHERE reader_role=session_user AND expires_at>clock_timestamp();
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN finser_movil_capture.read_c02_delivery_status_context(p.payload,p.operator_key,p.operator_fingerprint);
END $$;

-- Do not allow the application to silently substitute a different external
-- binding or plan for the database pin. No private pin values are returned.
CREATE FUNCTION finser_delivery_read.read_approved_context(p jsonb,p_actor text,p_key text,p_fingerprint text,p_binding jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $$
DECLARE approved finser_delivery_read.scope_pin%ROWTYPE;
BEGIN
  SELECT * INTO approved FROM finser_delivery_read.scope_pin WHERE reader_role=session_user AND expires_at>clock_timestamp();
  IF NOT FOUND OR p IS DISTINCT FROM jsonb_build_object('caseRef',approved.payload->>'caseRef','plan',approved.payload->'plan') OR
    p_binding IS DISTINCT FROM jsonb_build_object('caseRef',approved.payload->>'caseRef','scopeRef',approved.payload->>'scopeRef',
      'referralRef',approved.payload->>'referralRef','planDigest',approved.payload->>'planDigest') OR
    p_actor IS DISTINCT FROM approved.payload#>>'{holderBinding,actorRef}' OR p_key IS DISTINCT FROM approved.operator_key OR
    p_fingerprint IS DISTINCT FROM approved.operator_fingerprint THEN RETURN NULL; END IF;
  RETURN finser_delivery_read.read_context();
END $$;

CREATE VIEW finser_delivery_read."CreditoBorrador" WITH (security_barrier=true) AS
SELECT d.id,d.estado,d."createdAt",d."expiresAt",d."closedAt",d."creditoId",d."usuarioId",d."vendedorId",d."sedeId",
  d."clienteDocumento",d.imei,d.payload,d."dataCreditoAssessmentId",d.plataforma
FROM public."CreditoBorrador" d WHERE d.id=((SELECT finser_delivery_read.read_context())->>'draftId')::integer;
CREATE VIEW finser_delivery_read."DataCreditoAssessment" WITH (security_barrier=true) AS
SELECT a.id,a."aliadoId",a."userId",a."sellerId",a."sedeId",a."consentAt",a."createdAt"
FROM public."DataCreditoAssessment" a WHERE a.id=((SELECT finser_delivery_read.read_context())->>'assessmentId')::uuid;
CREATE VIEW finser_delivery_read."Credito" WITH (security_barrier=true) AS
SELECT c.id,c.estado,c."deliverableReady",c."contratoSnapshot",c."usuarioId",c."vendedorId",c."sedeId",c.imei,c."clienteDocumento",
  c."contratoCedulaFrenteDataUrl",c."contratoCedulaRespaldoDataUrl",c."iphoneSelfieCedulaDataUrl",c."fotoEntregaDataUrl",c."fotoRemisionDataUrl"
FROM public."Credito" c WHERE c.id=((SELECT finser_delivery_read.read_context())->>'creditId')::integer;

CREATE VIEW finser_delivery_read."Usuario" WITH (security_barrier=true) AS
SELECT u.id,u.activo,u."rolId",u."sedeId" FROM public."Usuario" u
WHERE u.id=(SELECT CASE WHEN d.payload#>>'{imeiConfirmation,confirmedByUserId}' ~ '^[1-9][0-9]{0,8}$'
  THEN (d.payload#>>'{imeiConfirmation,confirmedByUserId}')::integer END FROM finser_delivery_read."CreditoBorrador" d);
CREATE VIEW finser_delivery_read."Rol" WITH (security_barrier=true) AS
SELECT r.id,r.nombre FROM public."Rol" r WHERE r.id IN (SELECT u."rolId" FROM finser_delivery_read."Usuario" u);
CREATE VIEW finser_delivery_read."Sede" WITH (security_barrier=true) AS
SELECT s.id,s."aliadoId",s.activa FROM public."Sede" s WHERE s.id IN (SELECT d."sedeId" FROM finser_delivery_read."CreditoBorrador" d UNION SELECT u."sedeId" FROM finser_delivery_read."Usuario" u);
CREATE VIEW finser_delivery_read."Aliado" WITH (security_barrier=true) AS
SELECT a.id,a.codigo,a.activo FROM public."Aliado" a WHERE a.id IN (SELECT s."aliadoId" FROM finser_delivery_read."Sede" s);
CREATE VIEW finser_delivery_read."Vendedor" WITH (security_barrier=true) AS
SELECT v.id,v.activo,v."tipoPerfil" FROM public."Vendedor" v WHERE v.id=((SELECT finser_delivery_read.read_context())#>>'{scope,sellerId}')::integer;
CREATE VIEW finser_delivery_read."SedeVendedor" WITH (security_barrier=true) AS
SELECT a."vendedorId",a."sedeId",a.activo FROM public."SedeVendedor" a WHERE a."vendedorId"=((SELECT finser_delivery_read.read_context())#>>'{scope,sellerId}')::integer
  AND a."sedeId" IN (SELECT s.id FROM finser_delivery_read."Sede" s);

CREATE VIEW finser_delivery_read."AucoFactoryProcess" WITH (security_barrier=true) AS
SELECT a."draftId",a."processUuid",a."creditoId",a.state,a.revision,a.sealed,a."completedAt",a."ticketHash",a."mobileHash",a."faceHash",a."docHash"
FROM public."AucoFactoryProcess" a WHERE a."draftId"=((SELECT finser_delivery_read.read_context())->>'draftId')::integer;
CREATE VIEW finser_delivery_read."AucoWebhookInbox" WITH (security_barrier=true) AS
SELECT w."processHash",w.kind,w.status,w.finished,w."needsReview",w."eventKey",w."receivedAt" FROM public."AucoWebhookInbox" w
WHERE w."processHash" IN (SELECT a."faceHash" FROM finser_delivery_read."AucoFactoryProcess" a UNION SELECT a."docHash" FROM finser_delivery_read."AucoFactoryProcess" a);

-- The official AUCO verifier also checks notices for retired hashes. An
-- empty result from a scoped view MUST NOT be mistaken for absence of older
-- adverse notices. For this deployment, deny such requests explicitly.
CREATE FUNCTION finser_delivery_read.owns_current_auco_hash(p_hash text) RETURNS boolean LANGUAGE sql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$ SELECT p_hash ~ '^[a-f0-9]{64}$' AND EXISTS(
  SELECT 1 FROM finser_delivery_read."AucoFactoryProcess" a WHERE p_hash IN (a."faceHash",a."docHash")) $$;

CREATE VIEW finser_delivery_read."VeriffIdentityValidation" WITH (security_barrier=true) AS
SELECT v."draftId" FROM public."VeriffIdentityValidation" v WHERE v."draftId"=((SELECT finser_delivery_read.read_context())->>'draftId')::integer;
CREATE VIEW finser_delivery_read."FirmaSeguroProcess" WITH (security_barrier=true) AS
SELECT f.id,f."draftId",f."createdAt",f."supersededAt",f."completedAt",f."signedDocumentBase64",f."draftPayload"
FROM public."FirmaSeguroProcess" f WHERE f."draftId"=((SELECT finser_delivery_read.read_context())->>'draftId')::integer;
CREATE VIEW finser_delivery_read."FirmaSeguroDraftDispatch" WITH (security_barrier=true) AS
SELECT f."draftId" FROM public."FirmaSeguroDraftDispatch" f WHERE f."draftId"=((SELECT finser_delivery_read.read_context())->>'draftId')::integer;

CREATE VIEW finser_delivery_read."IphoneEnrollmentReview" WITH (security_barrier=true) AS
SELECT r.id,r."solicitudId",r.decision,r."checklistVersion",r.checklist,r."documentHash",r."imeiHash",r."checklistHash",
  r."analystName",r."analystExternalId",r."identityKeyVersion",r."grantId",r."grantIssuedByUserId",r."grantIssuedByName",
  r."accessFingerprint",r."correlationId",r."approvedAt",r."createdAt",r."supersededAt"
FROM public."IphoneEnrollmentReview" r WHERE r.id=((SELECT finser_delivery_read.read_context())->>'enrollmentReviewId')::uuid;

CREATE VIEW finser_delivery_read.preexisting_assessment_link WITH (security_barrier=true) AS
SELECT l.case_ref,l.ally_id,l.draft_id,l.draft_ref,l.assessment_id,l.consent_event_ref,l.result_ref,l.expedient_ref,l.review_digest,
  l.holder_evidence_digest,l.identity_binding_digest,l.draft_binding_digest,l.verified_at,l.valid_until,l.proof_source
FROM finser_movil_capture.preexisting_assessment_link l WHERE l.case_ref=(SELECT p.payload->>'caseRef' FROM finser_delivery_read.scope_pin p WHERE p.reader_role=session_user)
  AND l.ally_id=((SELECT finser_delivery_read.read_context())#>>'{scope,allyId}')::bigint
  AND l.draft_id=((SELECT finser_delivery_read.read_context())->>'draftId')::integer
  AND l.draft_ref=(SELECT finser_delivery_read.read_context()->>'draftRef')
  AND l.assessment_id=((SELECT finser_delivery_read.read_context())->>'assessmentId')::uuid
  AND l.consent_event_ref=(SELECT finser_delivery_read.read_context()->>'consentEventRef');

-- Existing receipt RLS remains enforced. This is the only reader function
-- owned by the previous NOLOGIN runtime role; it sets the ally from the
-- approved context, then filters case and receipt kind explicitly. The new
-- dedicated login obtains no membership or grants on the base receipt table.
GRANT USAGE,CREATE ON SCHEMA finser_delivery_read TO finser_movil_capture_runtime;
GRANT EXECUTE ON FUNCTION finser_delivery_read.read_context() TO finser_movil_capture_runtime;
CREATE FUNCTION finser_delivery_read.read_bound_receipts() RETURNS SETOF finser_movil_capture.provider_proof_receipt
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c jsonb; case_ref_value text; ally_id_value bigint;
BEGIN
  c:=finser_delivery_read.read_context(); IF c IS NULL OR NOT row_security_active('finser_movil_capture.provider_proof_receipt') THEN RETURN; END IF;
  case_ref_value:=finser_delivery_read.bound_case_ref(); ally_id_value:=(c#>>'{scope,allyId}')::bigint;
  IF case_ref_value IS NULL OR ally_id_value IS NULL THEN RETURN; END IF;
  PERFORM set_config('finser_movil_capture.ally_id',ally_id_value::text,true);
  RETURN QUERY SELECT r.* FROM finser_movil_capture.provider_proof_receipt r WHERE r.case_ref=case_ref_value AND r.ally_id=ally_id_value
    AND r.kind IN ('preexisting-review','historical-assessment-consent');
END $$;
CREATE FUNCTION finser_delivery_read.bound_case_ref() RETURNS text LANGUAGE sql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$ SELECT p.payload->>'caseRef' FROM finser_delivery_read.scope_pin p WHERE p.reader_role=session_user AND p.expires_at>clock_timestamp() AND finser_delivery_read.read_context() IS NOT NULL $$;
GRANT EXECUTE ON FUNCTION finser_delivery_read.bound_case_ref() TO finser_movil_capture_runtime;
CREATE FUNCTION finser_delivery_read.receipt_rls_active() RETURNS boolean LANGUAGE sql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$ SELECT row_security_active('finser_movil_capture.provider_proof_receipt') AND finser_delivery_read.read_context() IS NOT NULL $$;
ALTER FUNCTION finser_delivery_read.read_bound_receipts() OWNER TO finser_movil_capture_runtime;
ALTER FUNCTION finser_delivery_read.receipt_rls_active() OWNER TO finser_movil_capture_runtime;
REVOKE CREATE ON SCHEMA finser_delivery_read FROM finser_movil_capture_runtime;
CREATE VIEW finser_delivery_read.provider_proof_receipt WITH (security_barrier=true) AS SELECT * FROM finser_delivery_read.read_bound_receipts();

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA finser_delivery_read FROM PUBLIC,finser_mfin_delivery_reader_login;
REVOKE ALL ON ALL TABLES IN SCHEMA finser_delivery_read FROM PUBLIC,finser_mfin_delivery_reader_login;
GRANT USAGE ON SCHEMA finser_delivery_read TO finser_mfin_delivery_reader_login;
GRANT SELECT ON finser_delivery_read."CreditoBorrador",finser_delivery_read."DataCreditoAssessment",finser_delivery_read."Credito",
  finser_delivery_read."Usuario",finser_delivery_read."Rol",finser_delivery_read."Sede",finser_delivery_read."Aliado",
  finser_delivery_read."Vendedor",finser_delivery_read."SedeVendedor",finser_delivery_read."AucoFactoryProcess",finser_delivery_read."AucoWebhookInbox",
  finser_delivery_read."VeriffIdentityValidation",finser_delivery_read."FirmaSeguroProcess",finser_delivery_read."FirmaSeguroDraftDispatch",
  finser_delivery_read."IphoneEnrollmentReview",finser_delivery_read.preexisting_assessment_link,finser_delivery_read.provider_proof_receipt TO finser_mfin_delivery_reader_login;
GRANT EXECUTE ON FUNCTION finser_delivery_read.read_approved_context(jsonb,text,text,text,jsonb),finser_delivery_read.read_context(),
  finser_delivery_read.owns_current_auco_hash(text),finser_delivery_read.receipt_rls_active(),finser_delivery_read.read_bound_receipts() TO finser_mfin_delivery_reader_login;
