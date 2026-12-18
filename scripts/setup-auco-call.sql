-- Only a live, audited reissue of the identical AUCO folio can carry an
-- existing call forward. The recording and approval decision never change.
BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(hashtext('finserpay:auco:approval-call:v1'));

CREATE TABLE IF NOT EXISTS public."AucoApprovalCallSeal" (
  "processUuid" uuid PRIMARY KEY REFERENCES public."AucoApprovalReissue"("processUuid") ON DELETE RESTRICT,
  "creditoId" integer NOT NULL REFERENCES public."Credito"("id") ON DELETE RESTRICT,
  "recordingId" uuid NOT NULL REFERENCES public."CreditApprovalCallRecording"("id") ON DELETE RESTRICT,
  "sourceRevision" integer NOT NULL CHECK ("sourceRevision">0),
  "sourceReviewHash" text NOT NULL CHECK ("sourceReviewHash" ~ '^[a-f0-9]{64}$'),
  "contextHash" text NOT NULL CHECK ("contextHash" ~ '^[a-f0-9]{64}$'),
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("creditoId","sourceRevision")
);
CREATE TABLE IF NOT EXISTS public."AucoApprovalCallContinuation" (
  "processUuid" uuid PRIMARY KEY REFERENCES public."AucoApprovalCallSeal"("processUuid") ON DELETE RESTRICT,
  "targetRevision" integer NOT NULL CHECK ("targetRevision">2),
  "targetReviewHash" text NOT NULL CHECK ("targetReviewHash" ~ '^[a-f0-9]{64}$'),
  "createdAt" timestamptz NOT NULL DEFAULT now()
);

-- The contract snapshot and original signed process remain immutable. Only
-- the fresh signature, its encrypted receipt and the review tuple may differ.
CREATE OR REPLACE FUNCTION public.auco_call_context(operation_id uuid)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT encode(sha256(convert_to(jsonb_build_array(
    public.credit_approval_call_contract_hash(c."id"),c."contratoSnapshot",c."imei",c."sedeId",
    c."plazoMeses",c."frecuenciaPago",c."valorCuota",c."fechaPrimerPago",a."cuotaComercial",
    -- Match the application's review hash: the original data URL matters
    -- too. A malformed replacement fails comparison without decoding it.
    encode(sha256(convert_to(c."contratoCedulaFrenteDataUrl",'UTF8')),'hex'),
    encode(sha256(convert_to(c."contratoCedulaRespaldoDataUrl",'UTF8')),'hex'),
    encode(sha256(convert_to(c."iphoneSelfieCedulaDataUrl",'UTF8')),'hex'),
    encode(sha256(convert_to(c."fotoEntregaDataUrl",'UTF8')),'hex'),
    encode(sha256(convert_to(c."fotoRemisionDataUrl",'UTF8')),'hex'),
    r."draftId",r."previousProcessUuid",r."sourceHash",review."reviewHashVersion"
  )::text,'UTF8')),'hex')
  FROM public."AucoApprovalReissue" r
  JOIN public."Credito" c ON c."id"=r."creditoId"
  JOIN public."CreditApprovalReview" review ON review."creditoId"=c."id"
  JOIN public."AucoFactoryProcess" original ON original."draftId"=r."draftId"
    AND original."creditoId"=c."id" AND original."state"='SIGNED'
  LEFT JOIN public."CreditoAmortizacion" a ON a."creditoId"=c."id"
  WHERE r."processUuid"=operation_id
    AND c."contratoSnapshot" #>> '{firma,proveedorDigital}'='AUCO'
    AND c."contratoSnapshot" #>> '{firma,borradorId}'=original."draftId"::text
    AND c."contratoSnapshot" #>> '{firma,procesoUuid}'=original."processUuid"::text
    AND c."contratoSnapshot" #>> '{firma,revision}'=original."revision"::text
    AND c."contratoSnapshot" #>> '{firma,sha256}' ~ '^[a-f0-9]{64}$'
    AND c."contratoSnapshot" #>> '{financiero,selloFinanciero,checksum}' ~ '^[a-f0-9]{64}$'
    AND public.credit_approval_call_contract_matches_snapshot(c."id")
    AND upper(btrim(c."estado")) NOT IN ('ANULADO','ANULADA','CANCELADO','CANCELADA')
    AND NOT EXISTS (SELECT 1 FROM public."LiquidacionAliadoCredito" p WHERE p."creditoId"=c."id")
    AND NOT EXISTS (SELECT 1 FROM public."AucoWebhookInbox" alert WHERE alert."needsReview"
      AND (alert."processHash" IN (original."faceHash",original."docHash")
        OR EXISTS (SELECT 1 FROM public."AucoApprovalReissue" earlier
          WHERE earlier."creditoId"=c."id" AND alert."processHash" IN (earlier."faceHash",earlier."docHash"))))
$$;

CREATE OR REPLACE FUNCTION public.auco_call_capture_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  op public."AucoApprovalReissue"%ROWTYPE;
  current_review public."CreditApprovalReview"%ROWTYPE;
BEGIN
  -- xmin ties both the reservation and its audit to this transaction. A
  -- later refresh of an abandoned READY row cannot invent a source call.
  SELECT * INTO op FROM public."AucoApprovalReissue"
    WHERE "processUuid"=NEW."processUuid" AND "state"='READY' AND "revision"=0
      AND xmin=pg_current_xact_id()::xid;
  IF NOT FOUND OR op."creditoId" IS DISTINCT FROM NEW."creditoId" THEN
    RAISE EXCEPTION 'AUCO_CALL_RESERVATION_INVALID' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM public."Credito" WHERE "id"=op."creditoId" FOR UPDATE;
  SELECT * INTO current_review FROM public."CreditApprovalReview" WHERE "creditoId"=op."creditoId" FOR UPDATE;
  IF NOT FOUND OR current_review."status"<>'PENDING' OR current_review."revision"<>NEW."sourceRevision"+1
    OR NOT EXISTS (SELECT 1 FROM public."AucoApprovalReissueAudit"
        WHERE "processUuid"=op."processUuid" AND "revision"=0 AND "state"='READY'
          AND xmin=pg_current_xact_id()::xid)
    OR NOT EXISTS (SELECT 1 FROM public."CreditApprovalEvent"
        WHERE "creditoId"=op."creditoId" AND "eventType"='INVALIDATED'
          AND "reason"='SIGNATURE_REISSUE_REQUESTED' AND "revision"=current_review."revision"
          AND ("reviewHash" IS NULL OR "reviewHash"=NEW."sourceReviewHash")
          AND xmin=pg_current_xact_id()::xid)
    OR NOT public.credit_approval_call_reissue_transition_valid(
        op."creditoId",NEW."sourceRevision",current_review."revision") THEN
    RAISE EXCEPTION 'AUCO_CALL_RESERVATION_INVALID' USING ERRCODE='23514';
  END IF;
  NEW."contextHash":=public.auco_call_context(op."processUuid");
  IF NEW."contextHash" IS NULL OR NEW."recordingId" IS NULL
    OR NEW."recordingId" IS DISTINCT FROM public.credit_approval_effective_call_recording(
        op."creditoId",NEW."sourceRevision",NEW."sourceReviewHash")
    OR NOT EXISTS (SELECT 1 FROM public."CreditApprovalCallRecording"
        WHERE "id"=NEW."recordingId" AND "creditoId"=op."creditoId") THEN
    RAISE EXCEPTION 'AUCO_CALL_SOURCE_INVALID' USING ERRCODE='23514';
  END IF;
  NEW."createdAt":=now();
  RETURN NEW;
END $$;

CREATE OR REPLACE TRIGGER "AucoApprovalCallSeal_insert_guard"
  BEFORE INSERT ON public."AucoApprovalCallSeal"
  FOR EACH ROW EXECUTE FUNCTION public.auco_call_capture_guard();
CREATE OR REPLACE TRIGGER "AucoApprovalCallSeal_immutable"
  BEFORE UPDATE OR DELETE ON public."AucoApprovalCallSeal"
  FOR EACH ROW EXECUTE FUNCTION public.credit_approval_reject_history_mutation();
CREATE OR REPLACE TRIGGER "AucoApprovalCallSeal_no_truncate"
  BEFORE TRUNCATE ON public."AucoApprovalCallSeal"
  FOR EACH STATEMENT EXECUTE FUNCTION public.credit_approval_reject_history_mutation();

CREATE OR REPLACE FUNCTION public.auco_capture_call(
  operation_id uuid, recording_id uuid, source_revision integer, source_review_hash text)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public."AucoApprovalCallSeal"
    ("processUuid","creditoId","recordingId","sourceRevision","sourceReviewHash")
    SELECT "processUuid","creditoId",recording_id,source_revision,source_review_hash
      FROM public."AucoApprovalReissue" WHERE "processUuid"=operation_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'AUCO_CALL_RESERVATION_INVALID' USING ERRCODE='23514'; END IF;
  RETURN TRUE;
END $$;

-- A successor that is still in READY needs the predecessor's effective
-- recording as its source. It cannot use the call for approval at n+1.
CREATE OR REPLACE FUNCTION public.auco_call_signed(operation_id uuid, target_revision integer)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM public."AucoApprovalCallSeal" s
    JOIN public."AucoApprovalReissue" r ON r."processUuid"=s."processUuid" AND r."creditoId"=s."creditoId"
    WHERE s."processUuid"=operation_id AND target_revision=s."sourceRevision"+2
      AND r."state"='SIGNED' AND r."completedAt" IS NOT NULL
      AND r."faceHash" IS NOT NULL AND r."docHash" IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public."AucoApprovalReissue" successor
        WHERE successor."previousProcessUuid"=r."processUuid" AND successor."state"='SIGNED')
      AND public.credit_approval_call_reissue_transition_valid(s."creditoId",s."sourceRevision",target_revision)
      AND EXISTS (SELECT 1 FROM public."CreditApprovalEvent" e WHERE e."creditoId"=s."creditoId"
        AND e."revision"=target_revision AND e."eventType"='INVALIDATED' AND e."reason"='SIGNED_DOCUMENT_CHANGED')
      AND s."contextHash"=public.auco_call_context(operation_id)
  )
$$;

CREATE OR REPLACE FUNCTION public.auco_call_completion_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  source public."AucoApprovalCallSeal"%ROWTYPE;
BEGIN
  SELECT * INTO source FROM public."AucoApprovalCallSeal" WHERE "processUuid"=NEW."processUuid";
  IF NOT FOUND OR NEW."targetReviewHash" IS NULL OR NEW."targetReviewHash" !~ '^[a-f0-9]{64}$'
    OR NEW."targetReviewHash"=source."sourceReviewHash" THEN
    RAISE EXCEPTION 'AUCO_CALL_TARGET_INVALID' USING ERRCODE='23514';
  END IF;
  PERFORM 1 FROM public."Credito" WHERE "id"=source."creditoId" FOR UPDATE;
  SELECT "revision" INTO NEW."targetRevision" FROM public."CreditApprovalReview"
    WHERE "creditoId"=source."creditoId" AND "status"='PENDING' FOR UPDATE;
  IF NOT FOUND OR NOT public.auco_call_signed(NEW."processUuid",NEW."targetRevision")
    OR NOT EXISTS (SELECT 1 FROM public."AucoApprovalReissueAudit"
        WHERE "processUuid"=NEW."processUuid" AND "state"='SIGNED' AND xmin=pg_current_xact_id()::xid)
    OR NOT EXISTS (SELECT 1 FROM public."CreditApprovalEvent"
        WHERE "creditoId"=source."creditoId" AND "revision"=NEW."targetRevision" AND "eventType"='INVALIDATED'
          AND "reason"='SIGNED_DOCUMENT_CHANGED' AND xmin=pg_current_xact_id()::xid) THEN
    RAISE EXCEPTION 'AUCO_CALL_TARGET_INVALID' USING ERRCODE='23514';
  END IF;
  NEW."createdAt":=now();
  RETURN NEW;
END $$;

CREATE OR REPLACE TRIGGER "AucoApprovalCallContinuation_insert_guard"
  BEFORE INSERT ON public."AucoApprovalCallContinuation"
  FOR EACH ROW EXECUTE FUNCTION public.auco_call_completion_guard();
CREATE OR REPLACE TRIGGER "AucoApprovalCallContinuation_immutable"
  BEFORE UPDATE OR DELETE ON public."AucoApprovalCallContinuation"
  FOR EACH ROW EXECUTE FUNCTION public.credit_approval_reject_history_mutation();
CREATE OR REPLACE TRIGGER "AucoApprovalCallContinuation_no_truncate"
  BEFORE TRUNCATE ON public."AucoApprovalCallContinuation"
  FOR EACH STATEMENT EXECUTE FUNCTION public.credit_approval_reject_history_mutation();

CREATE OR REPLACE FUNCTION public.auco_complete_call(operation_id uuid, target_review_hash text)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public."AucoApprovalCallContinuation" ("processUuid","targetReviewHash")
    SELECT "processUuid",target_review_hash FROM public."AucoApprovalCallSeal"
    WHERE "processUuid"=operation_id ON CONFLICT ("processUuid") DO NOTHING;
  RETURN FOUND;
EXCEPTION WHEN check_violation THEN
  -- A changed file or missing proof invalidates continuity, never the signature.
  RETURN FALSE;
END $$;

CREATE OR REPLACE FUNCTION public.auco_effective_call(
  target_credit_id integer, target_revision integer, target_review_hash text)
RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT s."recordingId" FROM public."AucoApprovalCallSeal" s
  JOIN public."AucoApprovalCallContinuation" link ON link."processUuid"=s."processUuid"
  WHERE s."creditoId"=target_credit_id AND s."sourceRevision"=target_revision-2
    AND link."targetRevision"=target_revision AND link."targetReviewHash"=target_review_hash
    AND public.auco_call_signed(s."processUuid",target_revision)
$$;

CREATE OR REPLACE TRIGGER "CreditApprovalCallRecording_auco_reissue_guard"
  BEFORE INSERT ON public."CreditApprovalCallRecording"
  FOR EACH ROW EXECUTE FUNCTION public.auco_approval_reissue_guard();
COMMIT;
