-- Candidate migration 3. Apply only after the authoritative FINSER tables and capture-schema.sql.
-- Separate trusted installer; never run as a web request or against an unresolved environment.
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='finser_movil_institutional_writer') THEN
  CREATE ROLE finser_movil_institutional_writer NOLOGIN;
END IF; END $$;
GRANT USAGE ON SCHEMA finser_movil_capture TO finser_movil_institutional_writer;

CREATE TABLE finser_movil_capture.institutional_case_authority (
  case_ref text NOT NULL CHECK(case_ref ~ '^MFIN-[a-f0-9]{32}$'),
  ally_id bigint NOT NULL CHECK(ally_id>0),
  event_ref text PRIMARY KEY CHECK(event_ref ~ '^MFIN-E-[a-f0-9]{32}$'),
  occurred_at timestamptz NOT NULL,
  proof_source text NOT NULL CHECK(proof_source IN ('institutional-verified','fixture')),
  consent jsonb NOT NULL CHECK(finser_movil_capture.valid_consent(consent)),
  business_scope jsonb NOT NULL CHECK(finser_movil_capture.exact_keys(business_scope,ARRAY['allyId','sedeId','userId','sellerId','role'])),
  access_sede_id integer NOT NULL CHECK(access_sede_id>0),
  commercial jsonb NOT NULL CHECK(jsonb_typeof(commercial)='object'),
  valid_until timestamptz NOT NULL CHECK(valid_until>occurred_at),
  authority_digest text NOT NULL CHECK(authority_digest ~ '^[a-f0-9]{64}$'),
  UNIQUE(case_ref,ally_id,event_ref), UNIQUE(case_ref,occurred_at),
  CHECK((consent->>'eventRef'=event_ref AND consent->>'caseRef'=case_ref AND (consent->>'occurredAt')::timestamptz=occurred_at
    AND consent->>'actDigest'='f95d0753f63720d0e7569fc5e9b95d8d81007b0a69075e617fc8aa9d72570ee7'
    AND business_scope->>'role'='seller' AND (business_scope->>'allyId')::bigint=ally_id
    AND (business_scope->>'sedeId')::bigint>0 AND (business_scope->>'userId')::bigint>0 AND (business_scope->>'sellerId')::bigint>0) IS TRUE)
);
CREATE INDEX institutional_case_latest ON finser_movil_capture.institutional_case_authority(case_ref,occurred_at DESC);

-- Internal escrow. IDs from FINSER source remain here; no raw identity/hash, score or provider response stored.
CREATE TABLE finser_movil_capture.institutional_assessment_link (
  result_ref text PRIMARY KEY CHECK(result_ref ~ '^MFIN-R-[a-f0-9]{32}$'),
  event_ref text UNIQUE NOT NULL CHECK(event_ref ~ '^MFIN-E-[a-f0-9]{32}$'),
  case_ref text NOT NULL, ally_id bigint NOT NULL,
  consent_event_ref text NOT NULL,
  form_ref text NOT NULL CHECK(form_ref ~ '^MFIN-F-[a-f0-9]{32}$'),
  expedient_ref text NOT NULL CHECK(expedient_ref ~ '^MFIN-X-[a-f0-9]{32}$'),
  assessment_id uuid NOT NULL UNIQUE,
  source_digest text NOT NULL CHECK(source_digest ~ '^[a-f0-9]{64}$'),
  source_receipt jsonb NOT NULL CHECK(finser_movil_capture.exact_keys(source_receipt,ARRAY['platform','providerEnvironment','status','occurredAt','expiresAt','policyRevisionId','policyVersion','policySettings','terms','offerPolicyVersion','consumption','consentVersion','consentHash','consentAt'])),
  verified_plan jsonb NOT NULL CHECK(verified_plan='null'::jsonb OR finser_movil_capture.exact_keys(verified_plan,ARRAY['offer','configurationDigest','commercialSourceVerified','individualCalculationVerified'])),
  review_digest text NOT NULL CHECK(review_digest ~ '^[a-f0-9]{64}$'),
  holder_evidence_digest text NOT NULL CHECK(holder_evidence_digest ~ '^[a-f0-9]{64}$'),
  identity_binding_digest text NOT NULL CHECK(identity_binding_digest ~ '^[a-f0-9]{64}$'),
  consumption_digest text NOT NULL CHECK(consumption_digest ~ '^[a-f0-9]{64}$'),
  verified_at timestamptz NOT NULL,
  valid_until timestamptz NOT NULL CHECK(valid_until>verified_at),
  FOREIGN KEY(case_ref,ally_id,consent_event_ref) REFERENCES finser_movil_capture.institutional_case_authority(case_ref,ally_id,event_ref),
  FOREIGN KEY(case_ref,ally_id) REFERENCES finser_movil_capture.capture_case(case_ref,ally_id),
  UNIQUE(case_ref,form_ref,expedient_ref)
);
DO $$ DECLARE t text; BEGIN FOREACH t IN ARRAY ARRAY['institutional_case_authority','institutional_assessment_link'] LOOP
  EXECUTE format('ALTER TABLE finser_movil_capture.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('REVOKE ALL ON finser_movil_capture.%I FROM PUBLIC,finser_movil_capture_runtime,finser_movil_institutional_writer',t);
  EXECUTE format('CREATE POLICY ally_scope ON finser_movil_capture.%I TO finser_movil_capture_runtime,finser_movil_institutional_writer USING (ally_id=NULLIF(current_setting(''finser_movil_capture.ally_id'',true),'''')::bigint) WITH CHECK (ally_id=NULLIF(current_setting(''finser_movil_capture.ally_id'',true),'''')::bigint)',t);
  EXECUTE format('GRANT SELECT ON finser_movil_capture.%I TO finser_movil_capture_runtime,finser_movil_institutional_writer',t);
  EXECUTE format('GRANT INSERT ON finser_movil_capture.%I TO finser_movil_institutional_writer',t);
END LOOP; END $$;

-- Current authoritative user/access-sede/effective-sede/seller assignment. Session attestation is separate.
CREATE FUNCTION finser_movil_capture.current_institutional_operator(p_case text,p_event text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog, finser_movil_capture AS $$
  SELECT jsonb_build_object('userActive', u."activo" AND upper(trim(r."nombre"))<>'ADMIN' AND u."sedeId"=b.access_sede_id,
    'allyActive', a."activo", 'sedeActive', s."activa" AND access_sede."activa", 'sellerActive', v."activo",
    'assignmentActive', sv."activo",'profileType',v."tipoPerfil",'mustChangePin',v."debeCambiarPin")
  FROM finser_movil_capture.institutional_case_authority b
  JOIN public."Aliado" a ON a.id=b.ally_id
  JOIN public."Sede" s ON s.id=(b.business_scope->>'sedeId')::integer AND s."aliadoId"=a.id
  JOIN public."Usuario" u ON u.id=(b.business_scope->>'userId')::integer
  JOIN public."Rol" r ON r.id=u."rolId"
  JOIN public."Sede" access_sede ON access_sede.id=b.access_sede_id
  JOIN public."Vendedor" v ON v.id=(b.business_scope->>'sellerId')::integer
  JOIN public."SedeVendedor" sv ON sv."vendedorId"=v.id AND sv."sedeId"=s.id
  WHERE b.case_ref=p_case AND b.event_ref=p_event AND b.ally_id=NULLIF(current_setting('finser_movil_capture.ally_id',true),'')::bigint
    AND NOT EXISTS(SELECT 1 FROM finser_movil_capture.institutional_case_authority later WHERE later.case_ref=b.case_ref AND later.occurred_at>b.occurred_at)
$$;

-- Source returns only explicit assessment/terms fields and consumption evidence. Identity HMACs are compared inside the boundary.
-- Require current active allocated policy and revision. New revision invalidates publication until authorized review.
CREATE FUNCTION finser_movil_capture.private_review_source(p_case text,p_event text,p_assessment uuid,p_document_hash text,p_surname_hash text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog, finser_movil_capture AS $$
  SELECT jsonb_build_object('platform',d.platform,'providerEnvironment',d."providerEnvironment",'status',d.status,
    'occurredAt',to_char(d."updatedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'expiresAt',to_char(d."expiresAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'policyRevisionId',d."policyRevisionId",'policyVersion',d."policyVersion",'policySettings',CASE WHEN d.status='APROBADO' THEN rev.policy->'financialSettings' ELSE NULL END,
    'terms',CASE WHEN d.status='APROBADO' THEN jsonb_build_object('initialPaymentPercentage',d.offer->'initialPaymentPercentage','maxFinancedAmount',d.offer->'maxFinancedAmount',
      'installmentCount',d.offer->'installmentCount','maxInstallmentAmount',d.offer->'maxInstallmentAmount','financialSettings',d.offer->'financialSettings') ELSE NULL END,
    'offerPolicyVersion',d.offer->'policyVersion','consumption',c.data->'consumption','consentVersion',d."consentVersion",'consentHash',trim(d."consentHash"),
    'consentAt',to_char(d."consentAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
  FROM finser_movil_capture.institutional_case_authority b
  JOIN finser_movil_capture.capture_case c ON c.case_ref=b.case_ref AND c.ally_id=b.ally_id
  JOIN public."Aliado" a ON a.id=b.ally_id
  JOIN public."DataCreditoAssessment" d ON d.id=p_assessment AND d."aliadoId"=b.ally_id
    AND d."sedeId"=(b.business_scope->>'sedeId')::integer AND d."userId"=(b.business_scope->>'userId')::integer
    AND d."sellerId"=(b.business_scope->>'sellerId')::integer
  JOIN public."DataCreditoPolicyProfile" profile ON profile.id=a."dataCreditoPolicyId" AND profile.active
  JOIN public."DataCreditoPolicyRevision" rev ON rev.id=d."policyRevisionId" AND rev."profileId"=profile.id AND rev.version=d."policyVersion"
  WHERE b.case_ref=p_case AND b.event_ref=p_event AND b.ally_id=NULLIF(current_setting('finser_movil_capture.ally_id',true),'')::bigint
    AND b.consent->>'decision'='granted' AND c.state='captured' AND c.data#>'{grant,event}'=b.consent AND c.data->'lastConsentEvent'=b.consent
    AND c.data#>'{grant,scope}'=b.business_scope AND c.data->>'capturedPlatform'=d.platform AND b.commercial->>'platform'=d.platform
    AND c.data#>>'{consumption,eventRef}' IS NOT NULL AND d.status IN ('APROBADO','RECHAZADO','NO_EVALUADO')
    AND (d.status='NO_EVALUADO' OR d."decision"=d.status)
    AND (b.proof_source='institutional-verified' AND lower(d."providerEnvironment") IN ('prod','production') OR b.proof_source='fixture' AND d."providerEnvironment"='fixture')
    AND d."consumedAt" IS NULL AND d."creditId" IS NULL AND d."claimedAt" IS NULL AND d."reusedFromAssessmentId" IS NULL
    AND d."documentHash"=p_document_hash AND d."surnameHash"=p_surname_hash
    AND NOT EXISTS(SELECT 1 FROM public."DataCreditoPolicyRevision" newer WHERE newer."profileId"=profile.id AND newer.version>rev.version)
    AND NOT EXISTS(SELECT 1 FROM finser_movil_capture.institutional_case_authority later WHERE later.case_ref=b.case_ref AND later.occurred_at>b.occurred_at)
$$;
CREATE FUNCTION finser_movil_capture.review_source_for_link(p_case text,p_event text,p_assessment uuid,p_document_hash text,p_surname_hash text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog, finser_movil_capture AS $$
  SELECT finser_movil_capture.private_review_source(p_case,p_event,p_assessment,p_document_hash,p_surname_hash)
$$;
CREATE FUNCTION finser_movil_capture.review_linked_source(p_case text,p_result text,p_document_hash text,p_surname_hash text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog, finser_movil_capture AS $$
  SELECT finser_movil_capture.private_review_source(l.case_ref,l.consent_event_ref,l.assessment_id,p_document_hash,p_surname_hash)
  FROM finser_movil_capture.institutional_assessment_link l WHERE l.case_ref=p_case AND l.result_ref=p_result
    AND l.ally_id=NULLIF(current_setting('finser_movil_capture.ally_id',true),'')::bigint
$$;
REVOKE ALL ON FUNCTION finser_movil_capture.current_institutional_operator(text,text),finser_movil_capture.private_review_source(text,text,uuid,text,text),finser_movil_capture.review_source_for_link(text,text,uuid,text,text),finser_movil_capture.review_linked_source(text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finser_movil_capture.current_institutional_operator(text,text),finser_movil_capture.review_linked_source(text,text,text,text) TO finser_movil_capture_runtime,finser_movil_institutional_writer;
GRANT EXECUTE ON FUNCTION finser_movil_capture.review_source_for_link(text,text,uuid,text,text) TO finser_movil_institutional_writer;
-- Lock each opaque case globally before appending authority or assessment. This preserves the scope even across allies.
CREATE FUNCTION finser_movil_capture.enforce_institutional_case() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, finser_movil_capture AS $$
DECLARE previous finser_movil_capture.institutional_case_authority%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.case_ref,1));
  SELECT * INTO previous FROM finser_movil_capture.institutional_case_authority WHERE case_ref=NEW.case_ref ORDER BY occurred_at DESC LIMIT 1;
  IF FOUND AND (previous.ally_id<>NEW.ally_id OR previous.proof_source<>NEW.proof_source OR previous.business_scope<>NEW.business_scope OR previous.commercial<>NEW.commercial OR previous.access_sede_id<>NEW.access_sede_id
    OR previous.consent->>'consentRef'<>NEW.consent->>'consentRef' OR previous.occurred_at>=NEW.occurred_at OR previous.consent->>'decision'<>'granted' OR NEW.consent->>'decision'<>'denied') THEN
    RAISE EXCEPTION 'institutional case conflict' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION finser_movil_capture.enforce_institutional_link() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog, finser_movil_capture AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.case_ref,1));
  IF NOT EXISTS(SELECT 1 FROM finser_movil_capture.institutional_case_authority b JOIN finser_movil_capture.capture_case c ON c.case_ref=b.case_ref AND c.ally_id=b.ally_id
    WHERE b.case_ref=NEW.case_ref AND b.ally_id=NEW.ally_id AND b.event_ref=NEW.consent_event_ref AND b.consent->>'decision'='granted'
      AND c.state='captured' AND c.data#>'{grant,event}'=b.consent AND c.data->'lastConsentEvent'=b.consent AND c.data#>'{grant,scope}'=b.business_scope
      AND c.data#>>'{consumption,formRef}'=NEW.form_ref AND c.data#>>'{consumption,expedientRef}'=NEW.expedient_ref AND c.data#>>'{consumption,evidenceDigest}'=NEW.consumption_digest
      AND NEW.valid_until<=b.valid_until AND NEW.verified_at>=(c.data#>>'{consumption,occurredAt}')::timestamptz
      AND NOT EXISTS(SELECT 1 FROM finser_movil_capture.institutional_case_authority later WHERE later.case_ref=b.case_ref AND later.occurred_at>b.occurred_at)) THEN
    RAISE EXCEPTION 'institutional link conflict' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER enforce_institutional_case BEFORE INSERT ON finser_movil_capture.institutional_case_authority FOR EACH ROW EXECUTE FUNCTION finser_movil_capture.enforce_institutional_case();
CREATE TRIGGER enforce_institutional_link BEFORE INSERT ON finser_movil_capture.institutional_assessment_link FOR EACH ROW EXECUTE FUNCTION finser_movil_capture.enforce_institutional_link();
REVOKE ALL ON FUNCTION finser_movil_capture.enforce_institutional_case(),finser_movil_capture.enforce_institutional_link() FROM PUBLIC;
