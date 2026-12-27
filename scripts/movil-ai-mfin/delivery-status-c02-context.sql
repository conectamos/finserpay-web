-- Private C02 observation-only association. Do not grant this function to the
-- existing IMEI runtime or any caller. A separately provisioned role-bound
-- delivery pin invokes it through the new SECURITY DEFINER reader boundary.
-- The pin's assessment ID and original manifest signature must first be
-- verified against the signed existing private IMEI probe by the installer.
CREATE FUNCTION finser_movil_capture.read_c02_delivery_status_context(
  p jsonb,p_operator_key text,p_operator_fingerprint text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $$
DECLARE h jsonb; plan jsonb; principal jsonb; s jsonb; receipt jsonb; original jsonb;
  b record; review_id uuid; plan_matches boolean; final_credit boolean;
  delivery_ready boolean:=false; linked_auco boolean:=false; now_at timestamptz:=clock_timestamp();
BEGIN
  -- The existing archive checker requires a fresh READ COMMITTED snapshot
  -- after taking its case lock; never reuse its revocation check from a repeatable snapshot.
  IF current_setting('transaction_isolation')<>'read committed' THEN RETURN NULL; END IF;
  IF (jsonb_typeof(p)='object' AND p ?& ARRAY['caseRef','scopeRef','referralRef','planDigest','holderBinding','plan','draftRef','assessmentId','resolutionReceiptSignature','expiresAt']
    AND p-ARRAY['caseRef','scopeRef','referralRef','planDigest','holderBinding','plan','draftRef','assessmentId','resolutionReceiptSignature','expiresAt']='{}'::jsonb
    AND p->>'caseRef' ~ '^MFIN-[a-f0-9]{32}$' AND p->>'scopeRef' ~ '^MFIN-V-[a-f0-9]{32}$'
    AND p->>'referralRef' ~ '^PILOT-FINANCE-REF-AUTO-TURN-[a-f0-9]{32}$' AND p->>'draftRef' ~ '^MFIN-B-[a-f0-9]{32}$'
    AND p->>'assessmentId' ~ '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
    AND p->>'planDigest'='9308c688364ecf5d0a5149dd5b87b163ae504d3d023cfabc8246f9e5de5f3a1e'
    AND p->>'resolutionReceiptSignature' ~ '^[a-f0-9]{64}$' AND p->>'expiresAt' ~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$'
    AND (p->>'expiresAt')::timestamptz>now_at AND (p->>'expiresAt')::timestamptz<='2027-01-01 20:30:31.036+00'::timestamptz
    AND p_operator_key ~ '^[A-Za-z0-9_-]{1,64}$' AND p_operator_fingerprint ~ '^[a-f0-9]{64}$') IS NOT TRUE THEN RETURN NULL; END IF;
  h:=p->'holderBinding'; plan:=p->'plan';
  IF (jsonb_typeof(h)='object' AND h ?& ARRAY['caseRef','scopeRef','actorRef','referralRef','consentRef','consentEventRef','authorizationDigest','archiveRef','archiveSubmissionDigest','holderStatusDigest']
    AND h-ARRAY['caseRef','scopeRef','actorRef','referralRef','consentRef','consentEventRef','authorizationDigest','archiveRef','archiveSubmissionDigest','holderStatusDigest']='{}'::jsonb
    AND h->>'caseRef'=p->>'caseRef' AND h->>'scopeRef'=p->>'scopeRef' AND h->>'referralRef'=p->>'referralRef'
    AND h->>'actorRef' ~ '^MFIN-O-[a-f0-9]{32}$' AND h->>'consentRef' ~ '^MFIN-C-[a-f0-9]{32}$' AND h->>'consentEventRef' ~ '^MFIN-E-[a-f0-9]{32}$'
    AND h->>'archiveRef' ~ '^MFIN-E-[a-f0-9]{32}$' AND h->>'authorizationDigest' ~ '^[a-f0-9]{64}$' AND h->>'archiveSubmissionDigest' ~ '^[a-f0-9]{64}$' AND h->>'holderStatusDigest' ~ '^[a-f0-9]{64}$'
    AND plan='{"device":"iPhone 13 128GB","price":2200000,"initial":500000,"installments":37,"paymentPerInstallment":90850,"acceptedAt":"2026-12-27T04:35:44.000Z","quoteObservedAt":"2026-12-27T04:33:18.000Z"}'::jsonb
    AND now_at>=(plan->>'acceptedAt')::timestamptz) IS NOT TRUE THEN RETURN NULL; END IF;

  -- Original imported receipt is an immutable private anchor, NOT historical authorization.
  -- The installer verifies its original HMAC and assessment HMAC before pinning this signature.
  SELECT m.record INTO STRICT receipt FROM finser_movil_capture.holder_intake_date_resolution_manifest m
  WHERE m.id=1 AND m.release_commit='b17514e0b649e1d37b02fe9ae77dcf549bb2c212';
  original:=receipt->'payload';
  IF (receipt->>'signature'=p->>'resolutionReceiptSignature' AND original->>'source'='finser-holder-data-date-resolution-v1'
    AND original->>'status'='imported' AND original->>'caseRef'=h->>'caseRef' AND original->>'consentRef'=h->>'consentRef'
    AND original->>'consentEventRef'=h->>'consentEventRef' AND original->>'authorizationDigest'=h->>'authorizationDigest'
    AND original->>'archiveRef'=h->>'archiveRef' AND original->>'archiveSubmissionDigest'=h->>'archiveSubmissionDigest' AND original->>'holderStatusDigest'=h->>'holderStatusDigest'
    AND original->>'assessmentDigest' ~ '^[a-f0-9]{64}$' AND original->'newCreditCheck'='false'::jsonb AND original->'identityVerified'='false'::jsonb
    AND original->'historicalConsentVerified'='false'::jsonb AND original->'conflictingFieldCount'='0'::jsonb AND original->'fieldCount'='20'::jsonb) IS NOT TRUE THEN RETURN NULL; END IF;
  principal:=finser_movil_capture.current_institutional_principal(h->>'actorRef',p_operator_key,p->>'caseRef',now_at);
  s:=principal->'scope';
  IF (principal->>'actorRef'=h->>'actorRef' AND principal->>'fingerprint'=p_operator_fingerprint AND s->>'role'='seller'
    AND (principal->>'validUntil')::timestamptz>now_at AND finser_movil_capture.holder_intake_archive_matches(h,s)) IS NOT TRUE THEN RETURN NULL; END IF;
  IF NOT EXISTS(SELECT 1 FROM finser_movil_capture.holder_intake_invitation i JOIN finser_movil_capture.holder_intake_submission sub USING(request_ref,case_ref,ally_id)
    WHERE i.case_ref=p->>'caseRef' AND i.scope_ref=p->>'scopeRef' AND i.actor_ref=h->>'actorRef' AND i.referral_ref=p->>'referralRef'
      AND i.ally_id=(s->>'allyId')::integer AND i.operator_key_id=p_operator_key AND i.operator_fingerprint=p_operator_fingerprint
      AND i.request_ref=original->>'requestRef' AND i.invite_receipt_ref=original->>'inviteReceiptRef' AND sub.field_count=20
      AND sub.received_at=(original->>'holderReceivedAt')::timestamptz AND i.invite->>'consentRef'=h->>'consentRef' AND i.invite->>'consentEventRef'=h->>'consentEventRef'
      AND i.invite->>'authorizationDigest'=h->>'authorizationDigest' AND i.invite->>'archiveRef'=h->>'archiveRef' AND i.invite->>'archiveSubmissionDigest'=h->>'archiveSubmissionDigest') THEN RETURN NULL; END IF;

  -- Same transaction-scoped draft lock as the official draft mutation/IMEI acknowledgement.
  PERFORM pg_advisory_xact_lock(1179865177,8956);
  SELECT draft.id,draft.estado,draft."closedAt",draft."creditoId",draft.payload,
    a."creditId" assessment_credit,a."consumedAt" assessment_consumed,
    c.id credit_id,c.estado credit_state,c."deliverableReady",c."equipoModelo",c."valorEquipoTotal",c."cuotaInicial",c."plazoMeses",c."frecuenciaPago",c."valorCuota",
    c."contratoAceptadoAt",c."pagareAceptadoAt",auco."creditoId" auco_credit,auco.state auco_state,
    cardinality(array_remove(ARRAY[NULLIF(CASE WHEN c.id IS NULL THEN draft.payload->>'contratoCedulaFrenteDataUrl' ELSE c."contratoCedulaFrenteDataUrl" END,''),
      NULLIF(CASE WHEN c.id IS NULL THEN draft.payload->>'contratoCedulaRespaldoDataUrl' ELSE c."contratoCedulaRespaldoDataUrl" END,''),
      NULLIF(CASE WHEN c.id IS NULL THEN draft.payload->>'iphoneSelfieCedulaDataUrl' ELSE c."iphoneSelfieCedulaDataUrl" END,''),
      NULLIF(CASE WHEN c.id IS NULL THEN draft.payload->>'fotoEntregaDataUrl' ELSE c."fotoEntregaDataUrl" END,''),
      NULLIF(CASE WHEN c.id IS NULL THEN draft.payload->>'fotoRemisionDataUrl' ELSE c."fotoRemisionDataUrl" END,'')],NULL)) photo_count
    INTO STRICT b
  FROM public."CreditoBorrador" draft JOIN public."DataCreditoAssessment" a ON a.id=draft."dataCreditoAssessmentId" AND a.id=(p->>'assessmentId')::uuid
  JOIN public."Sede" office ON office.id=draft."sedeId" AND office."aliadoId"=a."aliadoId" AND office.activa
  JOIN public."Aliado" ally ON ally.id=a."aliadoId" AND ally.activo
  LEFT JOIN public."Credito" c ON c.id=draft."creditoId" AND c."usuarioId"=draft."usuarioId" AND c."vendedorId"=draft."vendedorId" AND c."sedeId"=draft."sedeId"
    AND c.imei=draft.imei AND c."clienteDocumento"=draft."clienteDocumento"
  LEFT JOIN public."AucoFactoryProcess" auco ON auco."draftId"=draft.id
  WHERE draft.id=8956 AND draft."usuarioId"=(s->>'userId')::integer AND draft."vendedorId"=(s->>'sellerId')::integer AND draft."sedeId"=(s->>'sedeId')::integer
    AND a."aliadoId"=(s->>'allyId')::integer AND a."userId"=draft."usuarioId" AND a."sellerId"=draft."vendedorId" AND a."sedeId"=draft."sedeId"
    AND draft.plataforma='IPHONE' AND a.platform='IPHONE' AND a.status='APROBADO' AND a.decision='APROBADO' AND lower(a."providerEnvironment") IN ('prod','production')
    AND a."createdAt"='2026-12-26 05:34:07.707+00'::timestamptz AND a."consentAt"='2026-12-26 05:34:07.578+00'::timestamptz
    AND a."expiresAt"='2027-01-10 05:34:07.707+00'::timestamptz AND a."expiresAt">now_at AND a."retainedUntil">now_at
    AND a."reusedFromAssessmentId" IS NULL AND a."claimTokenHash" IS NULL AND a."claimExpiresAt" IS NULL AND draft."withdrawalRequestedAt" IS NULL
    AND draft."updatedAt">=(original->>'observedAt')::timestamptz AND draft."updatedAt"<=now_at
    AND NULLIF(draft.payload->>'dataCreditoAssessmentId','')=a.id::text
    AND regexp_replace(COALESCE(draft."clienteDocumento",''),'[^0-9]','','g') ~ '^[0-9]{5,15}$'
    AND regexp_replace(COALESCE(draft."clienteDocumento",''),'[^0-9]','','g')=regexp_replace(COALESCE(draft.payload->>'clienteDocumento',''),'[^0-9]','','g')
    AND NOT EXISTS(SELECT 1 FROM public."ListaNegraDocumento" black WHERE black."documento"=regexp_replace(COALESCE(draft."clienteDocumento",''),'[^0-9]','','g') AND black.activa)
    AND (draft.estado='ABIERTO' AND draft."creditoId" IS NULL AND draft."closedAt" IS NULL AND draft."expiresAt">now_at
      AND (draft."currentStep" IN (2,3,4) OR (draft."currentStep"=5 AND auco."draftId"=draft.id AND auco.state='SIGNED' AND auco."completedAt" IS NOT NULL AND auco."creditoId" IS NULL))
      AND a."creditId" IS NULL AND a."consumedAt" IS NULL AND a."claimedAt" IS NULL AND a."updatedAt"='2026-12-26 05:34:15.866+00'::timestamptz
      OR draft.estado='CERRADO' AND draft."closedReason"='FINALIZADA' AND draft."closedAt" IS NOT NULL AND draft."closedAt" BETWEEN (plan->>'acceptedAt')::timestamptz AND now_at
      AND c.id=draft."creditoId" AND a."creditId"=c.id AND a."consumedAt" BETWEEN (plan->>'acceptedAt')::timestamptz AND now_at
      AND a."updatedAt">='2026-12-26 05:34:15.866+00'::timestamptz AND a."updatedAt"<=now_at);
  plan_matches:=(b.payload->>'equipoMarca'='IPHONE' AND b.payload->>'equipoModelo'='IPHONE 13 128GB' AND b.payload->>'valorEquipoTotal'='2200000'
    AND b.payload->>'cuotaInicial'='500000' AND b.payload->>'plazoMeses'='37' AND b.payload->>'frecuenciaPago'='QUINCENAL'
    AND b.payload->>'calculoVersion'='ARES_FRANCES_V2' AND b.payload->>'cuotaComercial'='90850') IS TRUE;
  final_credit:=(b.estado='CERRADO' AND b.credit_id=b."creditoId" AND b.assessment_credit=b.credit_id AND b.assessment_consumed IS NOT NULL) IS TRUE;
  IF final_credit THEN
    plan_matches:=plan_matches AND (upper(trim(b."equipoModelo"))='IPHONE 13 128GB' AND b."valorEquipoTotal"=2200000 AND b."cuotaInicial"=500000
      AND b."plazoMeses"=37 AND b."frecuenciaPago"='QUINCENAL' AND b."valorCuota"=90850) IS TRUE;
    delivery_ready:=(b.credit_state='ENTREGABLE' AND b."deliverableReady"=true AND b."contratoAceptadoAt" IS NOT NULL AND b."pagareAceptadoAt" IS NOT NULL AND b.photo_count=5) IS TRUE;
    linked_auco:=(b.auco_credit=b.credit_id AND b.auco_state='SIGNED') IS TRUE;
  END IF;
  SELECT min(review.id::text)::uuid INTO review_id FROM public."IphoneEnrollmentReview" review
  WHERE review."solicitudId"=b.id AND review.decision='APROBADO' AND review."supersededAt" IS NULL HAVING count(*)<=1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- Only a private context for canonical FINSER verification, never an actual
  -- historical authorization, enrollment or finalization receipt. The separate
  -- approved draftRef denotes this observation grant and cannot mint an escrow link.
  RETURN jsonb_build_object('draftId',b.id,'draftRef',p->>'draftRef','assessmentId',p->>'assessmentId','creditId',b.credit_id,'scope',s,'consentEventRef',h->>'consentEventRef',
    'open',b.estado='ABIERTO','planMatches',plan_matches,'officialFinalized',final_credit,'officialDeliverable',delivery_ready,'evidenceCount',b.photo_count,
    'enrollmentReviewId',review_id::text,'aucoLinked',linked_auco,'readAt',to_char(now_at,'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION finser_movil_capture.read_c02_delivery_status_context(jsonb,text,text) FROM PUBLIC;
