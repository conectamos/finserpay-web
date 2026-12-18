-- Versions requested after credit creation. Never overwrite the original factory receipt.
BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(hashtext('finserpay:auco:approval-reissue:v1'));

CREATE TABLE IF NOT EXISTS public."AucoApprovalReissue" (
  "processUuid" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "draftId" integer NOT NULL REFERENCES public."AucoFactoryProcess"("draftId") ON DELETE RESTRICT,
  "creditoId" integer NOT NULL REFERENCES public."Credito"("id") ON DELETE RESTRICT,
  "previousProcessUuid" uuid NOT NULL UNIQUE CHECK ("previousProcessUuid"<>"processUuid"),
  "requestedByUserId" integer NOT NULL REFERENCES public."Usuario"("id") ON DELETE RESTRICT,
  "reason" varchar(500) NOT NULL CHECK (length(btrim("reason", E' \t\r\n')) BETWEEN 5 AND 500),
  "sourceHash" text NOT NULL CHECK ("sourceHash" ~ '^[a-f0-9]{64}$'),
  "state" text NOT NULL DEFAULT 'READY' CHECK ("state" IN
    ('READY','FACE_RESERVED','FACE_PENDING','FACE_APPROVED','SIGN_RESERVED','SIGN_PENDING','SIGNED','REVIEW','BLOCKED')),
  "revision" integer NOT NULL DEFAULT 0 CHECK ("revision" >= 0),
  "sealed" text,
  "faceHash" text UNIQUE CHECK ("faceHash" ~ '^[a-f0-9]{64}$'),
  "docHash" text UNIQUE CHECK ("docHash" ~ '^[a-f0-9]{64}$'),
  "ticketHash" text CHECK ("ticketHash" IS NULL),
  "mobileHash" text CHECK ("mobileHash" IS NULL),
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  "completedAt" timestamptz,
  CHECK (("state"='READY' AND "sealed" IS NULL)
    OR ("state"<>'READY' AND "sealed" IS NOT NULL AND length(btrim("sealed"))>0)),
  CHECK (("state"='SIGNED') = ("completedAt" IS NOT NULL))
);
-- Require a fresh identity for every reissue, including on pre-existing installations.
-- The provider assigns the document code only after the SIGN_RESERVED step.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public."AucoApprovalReissue"'::regclass
      AND conname='AucoApprovalReissue_evidence_required') THEN
    ALTER TABLE public."AucoApprovalReissue" ADD CONSTRAINT "AucoApprovalReissue_evidence_required"
      CHECK (("state" NOT IN ('FACE_PENDING','FACE_APPROVED','SIGN_RESERVED','SIGN_PENDING','SIGNED')
              OR "faceHash" IS NOT NULL)
        AND ("state" NOT IN ('SIGN_PENDING','SIGNED') OR "docHash" IS NOT NULL));
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS "AucoApprovalReissue_one_pending"
  ON public."AucoApprovalReissue" ("creditoId") WHERE "state"<>'SIGNED';
CREATE INDEX IF NOT EXISTS "AucoApprovalReissue_credit_created"
  ON public."AucoApprovalReissue" ("creditoId","createdAt" DESC);

CREATE TABLE IF NOT EXISTS public."AucoApprovalReissueAudit" (
  "processUuid" uuid NOT NULL REFERENCES public."AucoApprovalReissue"("processUuid") ON DELETE RESTRICT,
  "revision" integer NOT NULL,
  "state" text NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("processUuid","revision")
);

CREATE OR REPLACE FUNCTION public.auco_approval_reissue_protect()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    -- Same lock order and eligibility as the existing approval/settlement path.
    PERFORM 1 FROM public."Credito" WHERE "id"=NEW."creditoId" FOR UPDATE;
    IF NEW."state"<>'READY' OR NEW."revision"<>0 OR NEW."faceHash" IS NOT NULL OR NEW."docHash" IS NOT NULL THEN
      RAISE EXCEPTION 'REISSUE_INVALID_TRANSITION' USING ERRCODE='23514';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public."Credito" credit JOIN public."Sede" site ON site."id"=credit."sedeId"
      JOIN public."Aliado" ally ON ally."id"=site."aliadoId" CROSS JOIN public."CreditApprovalPolicy" policy
      WHERE credit."id"=NEW."creditoId" AND policy."id"=1 AND credit."createdAt">=policy."activatedAt"
        AND upper(btrim(ally."codigo"))<>'FINSERPAY'
        AND upper(btrim(credit."estado")) NOT IN ('ANULADO','ANULADA','CANCELADO','CANCELADA')
        AND NOT (coalesce(credit."equalityService",'')='IMPORTACION_MASIVA'
          AND coalesce(credit."contratoSnapshot" #>> '{origen,tipo}','')='IMPORTACION_MASIVA')
    ) OR EXISTS (SELECT 1 FROM public."LiquidacionAliadoCredito" WHERE "creditoId"=NEW."creditoId") THEN
      RAISE EXCEPTION 'REISSUE_CREDIT_NOT_ELIGIBLE' USING ERRCODE='23514';
    END IF;
    -- One successor per predecessor prevents branches, even if two versions have equal timestamps.
    PERFORM 1 FROM public."AucoFactoryProcess" original
      WHERE original."draftId"=NEW."draftId" AND original."creditoId"=NEW."creditoId" AND original."state"='SIGNED'
        AND (original."processUuid"=NEW."previousProcessUuid" OR EXISTS (
          SELECT 1 FROM public."AucoApprovalReissue" predecessor
          WHERE predecessor."processUuid"=NEW."previousProcessUuid" AND predecessor."state"='SIGNED'
            AND predecessor."sourceHash"=NEW."sourceHash"
            AND predecessor."draftId"=NEW."draftId" AND predecessor."creditoId"=NEW."creditoId"
        )) FOR SHARE;
    IF NOT FOUND OR EXISTS (SELECT 1 FROM public."AucoFactoryProcess" WHERE "processUuid"=NEW."processUuid") THEN
      RAISE EXCEPTION 'REISSUE_SOURCE_MISMATCH' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP='DELETE' OR OLD."state" IN ('SIGNED','BLOCKED','REVIEW') THEN
    RAISE EXCEPTION 'REISSUE_HISTORY_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  IF ROW(OLD."processUuid",OLD."draftId",OLD."creditoId",OLD."previousProcessUuid",OLD."requestedByUserId",
         OLD."reason",OLD."sourceHash",OLD."createdAt")
    IS DISTINCT FROM ROW(NEW."processUuid",NEW."draftId",NEW."creditoId",NEW."previousProcessUuid",NEW."requestedByUserId",
         NEW."reason",NEW."sourceHash",NEW."createdAt")
    OR (OLD."faceHash" IS NOT NULL AND NEW."faceHash" IS DISTINCT FROM OLD."faceHash")
    OR (OLD."docHash" IS NOT NULL AND NEW."docHash" IS DISTINCT FROM OLD."docHash") THEN
    RAISE EXCEPTION 'REISSUE_HISTORY_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  IF NEW."revision"<>OLD."revision"+1 OR NOT (
    NEW."state"=OLD."state" OR NEW."state" IN ('BLOCKED','REVIEW') OR
    (OLD."state"='READY' AND NEW."state"='FACE_RESERVED') OR
    (OLD."state"='FACE_RESERVED' AND NEW."state"='FACE_PENDING') OR
    (OLD."state"='FACE_PENDING' AND NEW."state"='FACE_APPROVED') OR
    (OLD."state"='FACE_APPROVED' AND NEW."state"='SIGN_RESERVED') OR
    (OLD."state"='SIGN_RESERVED' AND NEW."state"='SIGN_PENDING') OR
    (OLD."state"='SIGN_PENDING' AND NEW."state"='SIGNED')
  ) THEN RAISE EXCEPTION 'REISSUE_INVALID_TRANSITION' USING ERRCODE='23514'; END IF;

  IF (OLD."faceHash" IS NULL AND NEW."faceHash" IS NOT NULL AND
        (NEW."state"<>'FACE_PENDING' OR EXISTS (SELECT 1 FROM public."AucoFactoryProcess" WHERE "faceHash"=NEW."faceHash")))
    OR (OLD."docHash" IS NULL AND NEW."docHash" IS NOT NULL AND
        (NEW."state"<>'SIGN_PENDING' OR EXISTS (SELECT 1 FROM public."AucoFactoryProcess" WHERE "docHash"=NEW."docHash"))) THEN
    RAISE EXCEPTION 'REISSUE_INVALID_EVIDENCE' USING ERRCODE='23514';
  END IF;
  NEW."updatedAt":=now();
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER "AucoApprovalReissue_protect"
  BEFORE INSERT OR UPDATE OR DELETE ON public."AucoApprovalReissue"
  FOR EACH ROW EXECUTE FUNCTION public.auco_approval_reissue_protect();

-- The initial receipt must remain decryptable throughout the chain of reissues.
CREATE OR REPLACE FUNCTION public.auco_approval_preserve_original()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public."AucoApprovalReissue" WHERE "creditoId"=OLD."creditoId") THEN
    RAISE EXCEPTION 'REISSUE_ORIGINAL_IMMUTABLE' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER "AucoFactoryProcess_preserve_reissue_original"
  BEFORE UPDATE OR DELETE ON public."AucoFactoryProcess"
  FOR EACH ROW WHEN (OLD."state"='SIGNED' AND OLD."creditoId" IS NOT NULL)
  EXECUTE FUNCTION public.auco_approval_preserve_original();

CREATE OR REPLACE FUNCTION public.auco_approval_reissue_audit()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public."AucoApprovalReissueAudit" ("processUuid","revision","state")
    VALUES (NEW."processUuid",NEW."revision",NEW."state");
  IF TG_OP='INSERT' THEN
    PERFORM public.credit_approval_invalidate(NEW."creditoId",'SIGNATURE_REISSUE_REQUESTED');
  ELSIF NEW."state"='SIGNED' THEN
    PERFORM public.credit_approval_invalidate(NEW."creditoId",'SIGNED_DOCUMENT_CHANGED');
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER "AucoApprovalReissue_audit"
  AFTER INSERT OR UPDATE ON public."AucoApprovalReissue"
  FOR EACH ROW EXECUTE FUNCTION public.auco_approval_reissue_audit();

-- Never allow an independently inserted audit entry to preempt a future revision.
CREATE OR REPLACE FUNCTION public.auco_approval_reissue_audit_check()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public."AucoApprovalReissue" r WHERE r."processUuid"=NEW."processUuid"
      AND r."revision"=NEW."revision" AND r."state"=NEW."state") THEN
    RAISE EXCEPTION 'REISSUE_AUDIT_MISMATCH' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER "AucoApprovalReissueAudit_check"
  BEFORE INSERT ON public."AucoApprovalReissueAudit"
  FOR EACH ROW EXECUTE FUNCTION public.auco_approval_reissue_audit_check();
CREATE OR REPLACE TRIGGER "AucoApprovalReissueAudit_immutable"
  BEFORE UPDATE OR DELETE ON public."AucoApprovalReissueAudit"
  FOR EACH ROW EXECUTE FUNCTION public.credit_approval_reject_history_mutation();
CREATE OR REPLACE TRIGGER "AucoApprovalReissueAudit_no_truncate"
  BEFORE TRUNCATE ON public."AucoApprovalReissueAudit"
  FOR EACH STATEMENT EXECUTE FUNCTION public.credit_approval_reject_history_mutation();
CREATE OR REPLACE TRIGGER "AucoApprovalReissue_no_truncate"
  BEFORE TRUNCATE ON public."AucoApprovalReissue"
  FOR EACH STATEMENT EXECUTE FUNCTION public.credit_approval_reject_history_mutation();

CREATE OR REPLACE FUNCTION public.auco_approval_reissue_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME='CreditApprovalReview' THEN
    IF NEW."status"<>'APPROVED' THEN RETURN NEW; END IF;
  END IF;
  PERFORM 1 FROM public."Credito" WHERE "id"=NEW."creditoId" FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public."AucoApprovalReissue" WHERE "creditoId"=NEW."creditoId" AND "state"<>'SIGNED') THEN
    RAISE EXCEPTION 'SIGNATURE_REISSUE_PENDING' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER "CreditApprovalReview_auco_reissue_guard"
  BEFORE INSERT OR UPDATE ON public."CreditApprovalReview"
  FOR EACH ROW EXECUTE FUNCTION public.auco_approval_reissue_guard();
CREATE OR REPLACE TRIGGER "LiquidacionAliadoCredito_auco_reissue_guard"
  BEFORE INSERT OR UPDATE OF "creditoId" ON public."LiquidacionAliadoCredito"
  FOR EACH ROW EXECUTE FUNCTION public.auco_approval_reissue_guard();
COMMIT;
