-- Read-only projection for the single protected C02 file. The function is
-- owned by the existing schema installer, which already owns the private
-- date-resolution manifest. The runtime receives EXECUTE only, no table ACLs.
CREATE FUNCTION finser_movil_capture.read_c02_holder_imei_status(p jsonb,p_operator_key text,p_operator_fingerprint text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET timezone='UTC' AS $$
DECLARE principal jsonb; scope jsonb; resolved jsonb; original jsonb; draft record; confirmation jsonb; confirmed boolean:=false; matches_plan boolean; actual_now timestamptz:=clock_timestamp();
BEGIN
  IF (p->>'caseRef' ~ '^MFIN-[a-f0-9]{32}$' AND p->>'scopeRef' ~ '^MFIN-V-[a-f0-9]{32}$' AND p->>'actorRef' ~ '^MFIN-O-[a-f0-9]{32}$'
    AND p->>'referralRef' ~ '^PILOT-FINANCE-REF-AUTO-TURN-[a-f0-9]{32}$' AND p->>'consentRef' ~ '^MFIN-C-[a-f0-9]{32}$' AND p->>'consentEventRef' ~ '^MFIN-E-[a-f0-9]{32}$'
    AND p->>'archiveRef' ~ '^MFIN-E-[a-f0-9]{32}$' AND p->>'authorizationDigest' ~ '^[a-f0-9]{64}$' AND p->>'archiveSubmissionDigest' ~ '^[a-f0-9]{64}$' AND p->>'holderStatusDigest' ~ '^[a-f0-9]{64}$'
    AND p->>'device'='iPhone 13 128GB' AND p->'price'='2200000'::jsonb AND p->'initial'='500000'::jsonb AND p->'installments'='37'::jsonb AND p->'paymentPerInstallment'='90850'::jsonb
    AND p->>'quoteObservedAt'='2026-12-27T04:33:18.000Z' AND p->>'acceptedAt'='2026-12-27T04:35:44.000Z' AND actual_now>=(p->>'acceptedAt')::timestamptz AND actual_now<'2027-01-01 20:30:31.036+00'::timestamptz) IS NOT TRUE THEN RETURN NULL; END IF;
  -- The signed/imported manifest is private, immutable and the anchor for this
  -- projection, rather than an identifier supplied by the caller.
  SELECT m.record INTO resolved FROM finser_movil_capture.holder_intake_date_resolution_manifest m WHERE m.id=1 AND m.release_commit='b17514e0b649e1d37b02fe9ae77dcf549bb2c212';
  original:=resolved->'payload';
  IF (original->>'source'='finser-holder-data-date-resolution-v1' AND original->>'status'='imported' AND original->>'caseRef'=p->>'caseRef'
    AND original->>'consentRef'=p->>'consentRef' AND original->>'consentEventRef'=p->>'consentEventRef' AND original->>'authorizationDigest'=p->>'authorizationDigest'
    AND original->>'archiveRef'=p->>'archiveRef' AND original->>'archiveSubmissionDigest'=p->>'archiveSubmissionDigest' AND original->>'holderStatusDigest'=p->>'holderStatusDigest'
    AND original->>'assessmentDigest' ~ '^[a-f0-9]{64}$' AND original->'newCreditCheck'='false'::jsonb AND original->'identityVerified'='false'::jsonb
    AND original->'historicalConsentVerified'='false'::jsonb AND original->'conflictingFieldCount'='0'::jsonb AND original->'fieldCount'='20'::jsonb) IS NOT TRUE THEN RETURN NULL; END IF;
  principal:=finser_movil_capture.current_institutional_principal(p->>'actorRef',p_operator_key,p->>'caseRef',actual_now);
  scope:=principal->'scope';
  IF (principal->>'actorRef'=p->>'actorRef' AND principal->>'fingerprint'=p_operator_fingerprint AND scope->>'role'='seller'
    AND (principal->>'validUntil')::timestamptz>actual_now AND finser_movil_capture.holder_intake_archive_matches(p,scope)) IS NOT TRUE THEN RETURN NULL; END IF;
  IF NOT EXISTS(SELECT 1 FROM finser_movil_capture.holder_intake_invitation i JOIN finser_movil_capture.holder_intake_submission s USING(request_ref,case_ref,ally_id)
    WHERE i.case_ref=p->>'caseRef' AND i.scope_ref=p->>'scopeRef' AND i.actor_ref=p->>'actorRef' AND i.referral_ref=p->>'referralRef'
      AND i.ally_id=(scope->>'allyId')::integer AND i.operator_key_id=p_operator_key AND i.operator_fingerprint=p_operator_fingerprint
      AND i.request_ref=original->>'requestRef' AND i.invite_receipt_ref=original->>'inviteReceiptRef' AND s.field_count=20
      AND s.received_at=(original->>'holderReceivedAt')::timestamptz AND i.invite->>'consentRef'=p->>'consentRef' AND i.invite->>'consentEventRef'=p->>'consentEventRef'
      AND i.invite->>'authorizationDigest'=p->>'authorizationDigest' AND i.invite->>'archiveRef'=p->>'archiveRef' AND i.invite->>'archiveSubmissionDigest'=p->>'archiveSubmissionDigest') THEN RETURN NULL; END IF;
  -- Same lock as official draft mutation/IMEI confirmation. No credit mutation.
  PERFORM pg_advisory_xact_lock(1179865177,8956);
  SELECT b."payload",b."imei",b."currentStep",b."updatedAt",a.id AS assessment_id,
    jsonb_build_object('id',a.id::text,'scope',scope,'platform',a.platform,
      'createdAt',to_char(a."createdAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'updatedAt',to_char(a."updatedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'expiresAt',to_char(a."expiresAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) AS assessment_binding
    INTO draft
  FROM public."CreditoBorrador" b JOIN public."DataCreditoAssessment" a ON a.id=b."dataCreditoAssessmentId"
    JOIN public."Sede" s ON s.id=b."sedeId" AND s."aliadoId"=a."aliadoId" AND s.activa
    JOIN public."Aliado" ally ON ally.id=a."aliadoId" AND ally.activo
  WHERE b.id=8956 AND b."usuarioId"=(scope->>'userId')::integer AND b."vendedorId"=(scope->>'sellerId')::integer AND b."sedeId"=(scope->>'sedeId')::integer
    AND a."aliadoId"=(scope->>'allyId')::integer AND a."userId"=b."usuarioId" AND a."sellerId"=b."vendedorId" AND a."sedeId"=b."sedeId"
    AND b."plataforma"='IPHONE' AND a.platform='IPHONE' AND a.status='APROBADO' AND a.decision='APROBADO' AND lower(a."providerEnvironment") IN ('prod','production')
    AND a."createdAt"='2026-12-26 05:34:07.707+00'::timestamptz AND a."consentAt"='2026-12-26 05:34:07.578+00'::timestamptz
    AND a."updatedAt"='2026-12-26 05:34:15.866+00'::timestamptz AND a."expiresAt"='2027-01-10 05:34:07.707+00'::timestamptz
    AND a."expiresAt">actual_now AND a."retainedUntil">actual_now AND a."consumedAt" IS NULL AND a."claimedAt" IS NULL AND a."claimExpiresAt" IS NULL AND a."claimTokenHash" IS NULL
    AND a."creditId" IS NULL AND a."reusedFromAssessmentId" IS NULL AND b."estado"='ABIERTO' AND b."creditoId" IS NULL AND b."withdrawalRequestedAt" IS NULL AND b."closedAt" IS NULL
    AND b."expiresAt">actual_now AND b."updatedAt">=(original->>'observedAt')::timestamptz AND b."updatedAt"<=actual_now
    AND b."currentStep" IN (2,3,4) AND NULLIF(b."payload"->>'dataCreditoAssessmentId','')=a.id::text
    AND regexp_replace(COALESCE(b."clienteDocumento",''),'[^0-9]','','g') ~ '^[0-9]{5,15}$'
    AND regexp_replace(COALESCE(b."clienteDocumento",''),'[^0-9]','','g')=regexp_replace(COALESCE(b."payload"->>'clienteDocumento',''),'[^0-9]','','g')
    AND NOT EXISTS(SELECT 1 FROM public."ListaNegraDocumento" black WHERE black."documento"=regexp_replace(COALESCE(b."clienteDocumento",''),'[^0-9]','','g') AND black."activa");
  IF NOT FOUND THEN RETURN NULL; END IF;
  matches_plan:=(draft.payload->>'equipoMarca'='IPHONE' AND draft.payload->>'equipoModelo'='IPHONE 13 128GB' AND draft.payload->>'valorEquipoTotal'='2200000'
    AND draft.payload->>'cuotaInicial'='500000' AND draft.payload->>'plazoMeses'='37' AND draft.payload->>'frecuenciaPago'='QUINCENAL'
    AND draft.payload->>'calculoVersion'='ARES_FRANCES_V2' AND draft.payload->>'cuotaComercial'='90850') IS TRUE;
  IF matches_plan AND draft.imei ~ '^\d{15}$' AND draft.payload->>'imei'=draft.imei THEN
    confirmation:=draft.payload->'imeiConfirmation';
    -- Only an actual acknowledgement saved by the official dedicated endpoint
    -- qualifies; merely typing/saving an IMEI cannot create this evidence.
    confirmed:=(confirmation->>'imei'=draft.imei AND confirmation->>'confirmedAt' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$'
      AND (confirmation->>'confirmedAt')::timestamptz>=(p->>'acceptedAt')::timestamptz AND (confirmation->>'confirmedAt')::timestamptz<=actual_now
      AND confirmation->>'confirmedByUserId' ~ '^[1-9][0-9]{0,9}$' AND jsonb_typeof(draft.payload->'imeiConfirmationHistory')='array'
      AND (draft.payload->'imeiConfirmationHistory') @> jsonb_build_array(confirmation)) IS TRUE;
    IF confirmed THEN
      -- The current acknowledgement must be traceable to an active official actor
      -- with the same scope permitted by confirmDraftImei/canOperateSolicitud:
      -- central FINSER admin or the bound direct-sale seller in the same ally.
      confirmed:=EXISTS(SELECT 1 FROM public."Usuario" u JOIN public."Rol" r ON r.id=u."rolId"
        JOIN public."Sede" office ON office.id=u."sedeId" AND office.activa
        JOIN public."Aliado" actor_ally ON actor_ally.id=office."aliadoId" AND actor_ally.activo
        WHERE u.id::text=confirmation->>'confirmedByUserId' AND u.activo AND (
          upper(trim(r.nombre))='ADMIN' AND upper(trim(actor_ally.codigo))='FINSERPAY' AND confirmation->'confirmedBySellerId'='null'::jsonb
          OR upper(trim(r.nombre)) NOT IN ('ADMIN','ANALISTA_APROBACION') AND actor_ally.id=(scope->>'allyId')::integer
            AND confirmation->>'confirmedBySellerId'=scope->>'sellerId'
            AND EXISTS(SELECT 1 FROM public."Vendedor" seller JOIN public."SedeVendedor" assignment ON assignment."vendedorId"=seller.id AND assignment."sedeId"=u."sedeId" AND assignment.activo
              WHERE seller.id=(scope->>'sellerId')::integer AND seller.activo AND upper(trim(seller."tipoPerfil")) IN ('VENDEDOR','SUPERVISOR'))));
    END IF;
  END IF;
  -- No device, customer or draft identifier is returned. The internal assessment
  -- binding contains only the UUID and operational scope/timestamps required to
  -- verify the original HMAC, and is never copied into the public receipt.
  RETURN jsonb_build_object('status',CASE WHEN NOT matches_plan THEN 'blocked' WHEN confirmed THEN 'imei-confirmed' ELSE 'waiting-imei' END,
    'imeiConfirmed',confirmed,'confirmationAt',CASE WHEN confirmed THEN confirmation->>'confirmedAt' END,
    'draftUpdatedAt',to_char(draft."updatedAt",'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'resolutionReceipt',resolved,'assessmentBinding',draft.assessment_binding);
END $$;
REVOKE ALL ON FUNCTION finser_movil_capture.read_c02_holder_imei_status(jsonb,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finser_movil_capture.read_c02_holder_imei_status(jsonb,text,text) TO finser_movil_capture_runtime;
