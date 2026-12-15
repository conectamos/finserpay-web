BEGIN;
-- Isolated authority for the one customer decision expressly requested by the
-- central administrator. Existing risk exceptions and policies stay untouched.
CREATE TABLE IF NOT EXISTS "PaidCreditCaseAuthorization" (
  "id" UUID PRIMARY KEY, "mutationId" UUID NOT NULL UNIQUE, "requestHash" TEXT NOT NULL,
  "solicitudId" INTEGER NOT NULL UNIQUE CHECK ("solicitudId"=7908),
  "assessmentId" UUID NOT NULL UNIQUE CHECK ("assessmentId"='2881164d-e84c-4811-9db0-08c89113cd1a'::uuid),
  "rootAssessmentId" UUID NOT NULL CHECK ("rootAssessmentId"='27d9c5c1-ed96-40c5-8a3c-bd409159c990'::uuid),
  "documentHash" TEXT NOT NULL, "surnameHash" TEXT NOT NULL,
  "platform" TEXT NOT NULL CHECK ("platform"='ANDROID'), "providerEnvironment" TEXT NOT NULL,
  "userId" INTEGER NOT NULL, "sellerId" INTEGER, "sedeId" INTEGER NOT NULL, "aliadoId" INTEGER,
  "actorUserId" INTEGER NOT NULL, "reason" TEXT NOT NULL CHECK (LENGTH(BTRIM("reason")) BETWEEN 10 AND 500),
  "riskAcknowledged" BOOLEAN NOT NULL CHECK ("riskAcknowledged"=TRUE),
  "paidCreditId" INTEGER NOT NULL CHECK ("paidCreditId">0),
  "maxFinancedAmount" INTEGER NOT NULL CHECK ("maxFinancedAmount" BETWEEN 1 AND 1500000),
  "policyVersion" INTEGER NOT NULL CHECK ("policyVersion">0), "policyRevisionId" UUID NOT NULL,
  "offer" JSONB NOT NULL CHECK (jsonb_typeof("offer")='object'
    AND "offer" ? 'maxFinancedAmount' AND jsonb_typeof("offer"->'maxFinancedAmount')='number'
    AND ("offer"->>'maxFinancedAmount')::numeric="maxFinancedAmount"),
  "sourceDecisionRule" TEXT NOT NULL CHECK ("sourceDecisionRule"='TOTAL_DELINQUENCY_THRESHOLD'),
  "providerStatus" TEXT NOT NULL CHECK ("providerStatus"='ACCEPTED'),
  "transactionCode" TEXT NOT NULL CHECK ("transactionCode"='01'),
  "expiresAt" TIMESTAMPTZ NOT NULL, "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP, "revokedAt" TIMESTAMPTZ,
  "claimedAt" TIMESTAMPTZ, "claimTokenHash" TEXT, "claimExpiresAt" TIMESTAMPTZ,
  "consumedAt" TIMESTAMPTZ, "creditId" INTEGER UNIQUE,
  CHECK (("consumedAt" IS NULL)=("creditId" IS NULL)),
  CHECK (("claimTokenHash" IS NULL)=("claimExpiresAt" IS NULL)),
  CHECK ("expiresAt">"createdAt")
);
CREATE TABLE IF NOT EXISTS "PaidCreditCaseAuthorizationAudit" (
  "id" BIGSERIAL PRIMARY KEY, "authorizationId" UUID NOT NULL,
  "action" TEXT NOT NULL CHECK ("action" IN ('AUTHORIZED','CLAIMED','RELEASED','CONSUMED','REVOKED')),
  "actorUserId" INTEGER, "solicitudId" INTEGER NOT NULL CHECK ("solicitudId"=7908),
  "assessmentId" UUID NOT NULL CHECK ("assessmentId"='2881164d-e84c-4811-9db0-08c89113cd1a'::uuid),
  "documentHash" TEXT NOT NULL, "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "PaidCreditCaseAuthorizationAudit_authority_idx"
  ON "PaidCreditCaseAuthorizationAudit" ("authorizationId","id");
CREATE OR REPLACE FUNCTION "FinserProtectPaidCreditCaseAuthorization"() RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Individual credit authority cannot be deleted'; END IF;
  IF (to_jsonb(NEW)-ARRAY['claimedAt','claimTokenHash','claimExpiresAt','consumedAt','creditId','revokedAt','updatedAt']) IS DISTINCT FROM
     (to_jsonb(OLD)-ARRAY['claimedAt','claimTokenHash','claimExpiresAt','consumedAt','creditId','revokedAt','updatedAt']) THEN
    RAISE EXCEPTION 'Individual credit authority and terms are immutable';
  END IF;
  IF OLD."consumedAt" IS NOT NULL AND (NEW."consumedAt" IS DISTINCT FROM OLD."consumedAt" OR NEW."creditId" IS DISTINCT FROM OLD."creditId") THEN
    RAISE EXCEPTION 'Individual credit consumption is final';
  END IF;
  IF OLD."revokedAt" IS NOT NULL AND NEW."revokedAt" IS DISTINCT FROM OLD."revokedAt" THEN
    RAISE EXCEPTION 'Individual credit revocation is final';
  END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;
CREATE OR REPLACE FUNCTION "FinserProtectPaidCreditCaseAudit"() RETURNS TRIGGER AS $$
BEGIN RAISE EXCEPTION 'Individual credit audit is immutable'; END; $$ LANGUAGE plpgsql;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='PaidCreditCaseAuthorization_immutable' AND tgrelid='"PaidCreditCaseAuthorization"'::regclass AND NOT tgisinternal) THEN
    CREATE TRIGGER "PaidCreditCaseAuthorization_immutable" BEFORE UPDATE OR DELETE ON "PaidCreditCaseAuthorization"
      FOR EACH ROW EXECUTE FUNCTION "FinserProtectPaidCreditCaseAuthorization"();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='PaidCreditCaseAuthorizationAudit_immutable' AND tgrelid='"PaidCreditCaseAuthorizationAudit"'::regclass AND NOT tgisinternal) THEN
    CREATE TRIGGER "PaidCreditCaseAuthorizationAudit_immutable" BEFORE UPDATE OR DELETE ON "PaidCreditCaseAuthorizationAudit"
      FOR EACH ROW EXECUTE FUNCTION "FinserProtectPaidCreditCaseAudit"();
  END IF;
END $$;
COMMIT;
