BEGIN;
-- Separate, reusable central decision. No provider assessment or existing
-- single-case authority is rewritten by this additive installer.
ALTER TABLE "CreditoBorrador" ADD COLUMN IF NOT EXISTS "manualSaleAuthorizationId" UUID;
CREATE TABLE IF NOT EXISTS "ManualSaleAuthorization" (
  "id" UUID PRIMARY KEY, "mutationId" UUID NOT NULL UNIQUE, "requestHash" TEXT NOT NULL,
  "solicitudId" INTEGER NOT NULL CHECK ("solicitudId">0), "assessmentId" UUID NOT NULL, "rootAssessmentId" UUID NOT NULL,
  "documentHash" TEXT NOT NULL, "surnameHash" TEXT NOT NULL,
  "platform" TEXT NOT NULL CHECK ("platform" IN ('ANDROID','IPHONE')), "providerEnvironment" TEXT NOT NULL,
  "userId" INTEGER NOT NULL, "sellerId" INTEGER, "sedeId" INTEGER NOT NULL, "aliadoId" INTEGER,
  "actorUserId" INTEGER NOT NULL, "reason" TEXT NOT NULL CHECK (LENGTH(BTRIM("reason")) BETWEEN 10 AND 500),
  "riskAcknowledged" BOOLEAN NOT NULL CHECK ("riskAcknowledged"=TRUE),
  "maxFinancedAmount" INTEGER NOT NULL CHECK ("maxFinancedAmount" BETWEEN 1 AND 100000000),
  "initialPaymentPercentage" DOUBLE PRECISION NOT NULL CHECK ("initialPaymentPercentage">=0 AND "initialPaymentPercentage"<=100 AND ABS("initialPaymentPercentage"*100-ROUND(("initialPaymentPercentage"*100)::numeric)::float8)<=1e-8),
  "policyVersion" INTEGER NOT NULL CHECK ("policyVersion">0), "policyRevisionId" UUID NOT NULL,
  "sourcePolicyVersion" INTEGER NOT NULL, "sourcePolicyRevisionId" UUID NOT NULL,
  "sourceStatus" TEXT NOT NULL CHECK ("sourceStatus" IN ('APROBADO','RECHAZADO','NO_EVALUADO')),
  "sourceDecisionRule" TEXT, "termsSource" TEXT NOT NULL CHECK ("termsSource" IN ('ASSESSMENT_OFFER','ASSIGNED_NO_INFORMATION_BAND')),
  "providerStatus" TEXT NOT NULL CHECK ("providerStatus"='ACCEPTED'),
  "transactionCode" TEXT NOT NULL CHECK ("transactionCode" IN ('01','07')), "historyCode" TEXT, "errorCode" TEXT,
  "sourceOffer" JSONB, "baselineOffer" JSONB NOT NULL CHECK (jsonb_typeof("baselineOffer")='object'),
  "offer" JSONB NOT NULL CHECK (jsonb_typeof("offer")='object'
    AND "offer" ?& ARRAY['maxFinancedAmount','initialPaymentPercentage']
    AND jsonb_typeof("offer"->'maxFinancedAmount')='number' AND ("offer"->>'maxFinancedAmount')::numeric="maxFinancedAmount"
    AND jsonb_typeof("offer"->'initialPaymentPercentage')='number' AND ("offer"->>'initialPaymentPercentage')::float8="initialPaymentPercentage"
    AND ("offer"-ARRAY['maxFinancedAmount','initialPaymentPercentage'])=("baselineOffer"-ARRAY['maxFinancedAmount','initialPaymentPercentage'])),
  "expiresAt" TIMESTAMPTZ NOT NULL, "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP, "revokedAt" TIMESTAMPTZ,
  "claimedAt" TIMESTAMPTZ, "claimTokenHash" TEXT, "claimExpiresAt" TIMESTAMPTZ,
  "consumedAt" TIMESTAMPTZ, "creditId" INTEGER UNIQUE,
  CHECK (("consumedAt" IS NULL)=("creditId" IS NULL)), CHECK (("claimTokenHash" IS NULL)=("claimExpiresAt" IS NULL)),
  CHECK ("expiresAt">"createdAt" AND "expiresAt"<="createdAt"+INTERVAL '15 days'),
  CHECK (("sourceStatus" IN ('APROBADO','RECHAZADO') AND "transactionCode"='01' AND "errorCode" IS NULL AND "termsSource"='ASSESSMENT_OFFER' AND "sourceOffer" IS NOT NULL AND "sourceOffer"="baselineOffer")
    OR ("sourceStatus"='NO_EVALUADO' AND "transactionCode"='07' AND "errorCode"='NO_EVALUABLE_INFORMATION' AND "sourceOffer" IS NULL AND "termsSource"='ASSIGNED_NO_INFORMATION_BAND'))
);
CREATE INDEX IF NOT EXISTS "ManualSaleAuthorization_document_idx" ON "ManualSaleAuthorization" ("documentHash","providerEnvironment");
CREATE INDEX IF NOT EXISTS "ManualSaleAuthorization_draft_idx" ON "ManualSaleAuthorization" ("solicitudId","assessmentId");
CREATE UNIQUE INDEX IF NOT EXISTS "ManualSaleAuthorization_one_unrevoked_draft_idx" ON "ManualSaleAuthorization" ("solicitudId") WHERE "revokedAt" IS NULL;
CREATE TABLE IF NOT EXISTS "ManualSaleAuthorizationAudit" (
  "id" BIGSERIAL PRIMARY KEY, "authorizationId" UUID NOT NULL,
  "action" TEXT NOT NULL CHECK ("action" IN ('AUTHORIZED','CLAIMED','RELEASED','CONSUMED','REVOKED')),
  "actorUserId" INTEGER, "solicitudId" INTEGER NOT NULL, "assessmentId" UUID NOT NULL,
  "documentHash" TEXT NOT NULL, "reason" TEXT, "mutationId" UUID UNIQUE, "requestHash" TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (("mutationId" IS NULL)=("requestHash" IS NULL)),
  CHECK ("action" NOT IN ('AUTHORIZED','REVOKED') OR ("actorUserId" IS NOT NULL AND LENGTH(BTRIM("reason")) BETWEEN 10 AND 500))
);
CREATE INDEX IF NOT EXISTS "ManualSaleAuthorizationAudit_authority_idx" ON "ManualSaleAuthorizationAudit" ("authorizationId","id");
CREATE OR REPLACE FUNCTION "FinserProtectManualSaleAuthorization"() RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Manual sale authority cannot be deleted'; END IF;
  IF (to_jsonb(NEW)-ARRAY['claimedAt','claimTokenHash','claimExpiresAt','consumedAt','creditId','revokedAt','updatedAt']) IS DISTINCT FROM
     (to_jsonb(OLD)-ARRAY['claimedAt','claimTokenHash','claimExpiresAt','consumedAt','creditId','revokedAt','updatedAt']) THEN
    RAISE EXCEPTION 'Manual sale authority and financial terms are immutable';
  END IF;
  IF OLD."consumedAt" IS NOT NULL AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN RAISE EXCEPTION 'Manual sale consumption is final'; END IF;
  IF OLD."revokedAt" IS NOT NULL AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN RAISE EXCEPTION 'Manual sale revocation is final'; END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;
CREATE OR REPLACE FUNCTION "FinserProtectManualSaleAudit"() RETURNS TRIGGER AS $$
BEGIN RAISE EXCEPTION 'Manual sale audit is immutable'; END; $$ LANGUAGE plpgsql;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='ManualSaleAuthorization_immutable' AND tgrelid='"ManualSaleAuthorization"'::regclass AND NOT tgisinternal) THEN
    CREATE TRIGGER "ManualSaleAuthorization_immutable" BEFORE UPDATE OR DELETE ON "ManualSaleAuthorization" FOR EACH ROW EXECUTE FUNCTION "FinserProtectManualSaleAuthorization"();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='ManualSaleAuthorizationAudit_immutable' AND tgrelid='"ManualSaleAuthorizationAudit"'::regclass AND NOT tgisinternal) THEN
    CREATE TRIGGER "ManualSaleAuthorizationAudit_immutable" BEFORE UPDATE OR DELETE ON "ManualSaleAuthorizationAudit" FOR EACH ROW EXECUTE FUNCTION "FinserProtectManualSaleAudit"();
  END IF;
END $$;
COMMIT;
