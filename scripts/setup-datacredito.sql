-- FINSER PAY schema change: 2026-08-11 / DataCredito prequalification v1
-- Idempotent preflight. Run before DATACREDITO_QUERY_ENABLED=true:
--   npm run db:setup-datacredito

BEGIN;

CREATE TABLE IF NOT EXISTS "DataCreditoPolicy" (
  "version" INTEGER PRIMARY KEY,
  "policy" JSONB NOT NULL,
  "createdByUserId" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- The legacy global table remains in place for blue-green compatibility.
-- New policy profiles use immutable, profile-scoped revisions.
CREATE TABLE IF NOT EXISTS "DataCreditoPolicyProfile" (
  "id" UUID PRIMARY KEY,
  "name" VARCHAR(80) NOT NULL,
  "description" VARCHAR(240),
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdByUserId" INTEGER,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO "DataCreditoPolicyProfile" (
  "id", "name", "description", "active", "createdByUserId"
)
VALUES (
  '00000000-0000-4000-8000-000000000001'::uuid,
  'Política general',
  'Política migrada desde la configuración global de DataCrédito.',
  true,
  NULL
)
ON CONFLICT ("id") DO NOTHING;

CREATE TABLE IF NOT EXISTS "DataCreditoPolicyRevision" (
  "id" UUID PRIMARY KEY,
  "profileId" UUID NOT NULL,
  "version" INTEGER NOT NULL,
  "policy" JSONB NOT NULL,
  "createdByUserId" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DataCreditoPolicyRevision_profile_fkey"
    FOREIGN KEY ("profileId")
    REFERENCES "DataCreditoPolicyProfile" ("id")
    ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS "DataCreditoPolicyProfile_name_ci_key"
  ON "DataCreditoPolicyProfile" (LOWER("name"));

CREATE INDEX IF NOT EXISTS "DataCreditoPolicyProfile_active_idx"
  ON "DataCreditoPolicyProfile" ("active", "name");

CREATE UNIQUE INDEX IF NOT EXISTS "DataCreditoPolicyRevision_profile_version_key"
  ON "DataCreditoPolicyRevision" ("profileId", "version");

CREATE INDEX IF NOT EXISTS "DataCreditoPolicyRevision_profile_created_idx"
  ON "DataCreditoPolicyRevision" ("profileId", "createdAt" DESC);

-- Deterministic UUIDs make the legacy backfill idempotent without extensions.
INSERT INTO "DataCreditoPolicyRevision" (
  "id", "profileId", "version", "policy", "createdByUserId", "createdAt"
)
SELECT
  (
    SUBSTRING(MD5('finserpay-datacredito-general:' || legacy."version"::text), 1, 8)
    || '-' || SUBSTRING(MD5('finserpay-datacredito-general:' || legacy."version"::text), 9, 4)
    || '-5' || SUBSTRING(MD5('finserpay-datacredito-general:' || legacy."version"::text), 13, 3)
    || '-a' || SUBSTRING(MD5('finserpay-datacredito-general:' || legacy."version"::text), 16, 3)
    || '-' || SUBSTRING(MD5('finserpay-datacredito-general:' || legacy."version"::text), 19, 12)
  )::uuid,
  '00000000-0000-4000-8000-000000000001'::uuid,
  legacy."version",
  legacy."policy",
  legacy."createdByUserId",
  legacy."createdAt"
FROM "DataCreditoPolicy" legacy
ON CONFLICT ("profileId", "version") DO NOTHING;

-- A fresh database has no legacy revisions. Seed one deterministic,
-- fail-closed revision so the required general profile is always usable
-- by the catalog but can never approve or finance a sale by accident.
WITH seeded AS (
  INSERT INTO "DataCreditoPolicyRevision" (
    "id", "profileId", "version", "policy", "createdByUserId"
  )
  SELECT
    '00000000-0000-5000-a000-000000000001'::uuid,
    '00000000-0000-4000-8000-000000000001'::uuid,
    1,
    $policy$
    {
      "bands": [
        {"id":"bootstrap_android_noinfo","platform":"ANDROID","scoreMin":-1,"scoreMax":-1,"decision":"RECHAZADO","initialPaymentPercentage":0,"suretyPercentage":0,"maxFinancedAmount":1},
        {"id":"bootstrap_android_all","platform":"ANDROID","scoreMin":0,"scoreMax":1000,"decision":"RECHAZADO","initialPaymentPercentage":0,"suretyPercentage":0,"maxFinancedAmount":1},
        {"id":"bootstrap_iphone_noinfo","platform":"IPHONE","scoreMin":-1,"scoreMax":-1,"decision":"RECHAZADO","initialPaymentPercentage":0,"suretyPercentage":0,"maxFinancedAmount":1},
        {"id":"bootstrap_iphone_all","platform":"IPHONE","scoreMin":0,"scoreMax":1000,"decision":"RECHAZADO","initialPaymentPercentage":0,"suretyPercentage":0,"maxFinancedAmount":1}
      ]
    }
    $policy$::jsonb,
    0
  WHERE NOT EXISTS (SELECT 1 FROM "DataCreditoPolicyRevision")
  ON CONFLICT ("profileId", "version") DO NOTHING
  RETURNING 1
)
UPDATE "DataCreditoPolicyProfile"
SET "description" = 'Bootstrap fail-closed: rechaza toda solicitud hasta publicar una política comercial.',
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "id" = '00000000-0000-4000-8000-000000000001'::uuid
  AND EXISTS (SELECT 1 FROM seeded);

CREATE OR REPLACE FUNCTION "finser_sync_legacy_datacredito_policy"()
RETURNS TRIGGER AS $$
DECLARE
  digest TEXT;
BEGIN
  digest := MD5('finserpay-datacredito-general:' || NEW."version"::text);
  INSERT INTO "DataCreditoPolicyRevision" (
    "id", "profileId", "version", "policy", "createdByUserId", "createdAt"
  ) VALUES (
    (
      SUBSTRING(digest, 1, 8) || '-' || SUBSTRING(digest, 9, 4)
      || '-5' || SUBSTRING(digest, 13, 3)
      || '-a' || SUBSTRING(digest, 16, 3)
      || '-' || SUBSTRING(digest, 19, 12)
    )::uuid,
    '00000000-0000-4000-8000-000000000001'::uuid,
    NEW."version", NEW."policy", NEW."createdByUserId", NEW."createdAt"
  )
  ON CONFLICT ("profileId", "version") DO NOTHING;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "DataCreditoPolicy_sync_profile_revision" ON "DataCreditoPolicy";
CREATE TRIGGER "DataCreditoPolicy_sync_profile_revision"
AFTER INSERT ON "DataCreditoPolicy"
FOR EACH ROW EXECUTE FUNCTION "finser_sync_legacy_datacredito_policy"();

CREATE OR REPLACE FUNCTION "finser_prevent_datacredito_revision_mutation"()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'Las revisiones de política DataCrédito son inmutables.';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "DataCreditoPolicyRevision_immutable" ON "DataCreditoPolicyRevision";
CREATE TRIGGER "DataCreditoPolicyRevision_immutable"
BEFORE UPDATE OR DELETE ON "DataCreditoPolicyRevision"
FOR EACH ROW EXECUTE FUNCTION "finser_prevent_datacredito_revision_mutation"();

ALTER TABLE "Aliado"
  ADD COLUMN IF NOT EXISTS "dataCreditoPolicyId" UUID,
  ADD COLUMN IF NOT EXISTS "dataCreditoDailyQueryLimit" INTEGER;

UPDATE "Aliado"
SET "dataCreditoPolicyId" = '00000000-0000-4000-8000-000000000001'::uuid
WHERE "dataCreditoPolicyId" IS NULL;

ALTER TABLE "Aliado"
  ALTER COLUMN "dataCreditoPolicyId"
    SET DEFAULT '00000000-0000-4000-8000-000000000001'::uuid,
  ALTER COLUMN "dataCreditoPolicyId" SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'Aliado_dataCreditoPolicy_fkey'
      AND conrelid = '"Aliado"'::regclass
  ) THEN
    ALTER TABLE "Aliado"
      ADD CONSTRAINT "Aliado_dataCreditoPolicy_fkey"
      FOREIGN KEY ("dataCreditoPolicyId")
      REFERENCES "DataCreditoPolicyProfile" ("id")
      ON DELETE RESTRICT;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS "Aliado_dataCreditoPolicyId_idx"
  ON "Aliado" ("dataCreditoPolicyId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'Aliado_dataCreditoDailyQueryLimit_check'
      AND conrelid = '"Aliado"'::regclass
  ) THEN
    ALTER TABLE "Aliado"
      ADD CONSTRAINT "Aliado_dataCreditoDailyQueryLimit_check"
      CHECK (
        "dataCreditoDailyQueryLimit" IS NULL
        OR "dataCreditoDailyQueryLimit" BETWEEN 0 AND 10000
      );
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS "DataCreditoAssessment" (
  "id" UUID PRIMARY KEY,
  "documentHash" CHAR(64) NOT NULL,
  "documentLast4" VARCHAR(4) NOT NULL,
  "surnameHash" CHAR(64) NOT NULL,
  "platform" VARCHAR(16) NOT NULL,
  "providerEnvironment" VARCHAR(32) NOT NULL DEFAULT 'legacy',
  "status" VARCHAR(24) NOT NULL DEFAULT 'PENDING',
  "score" INTEGER,
  "decision" VARCHAR(16),
  "offer" JSONB,
  "policyVersion" INTEGER NOT NULL,
  "policyRevisionId" UUID NOT NULL,
  "reusedFromAssessmentId" UUID,
  "consentVersion" VARCHAR(16) NOT NULL,
  "consentHash" CHAR(64) NOT NULL,
  "consentAt" TIMESTAMP(3) NOT NULL,
  "userId" INTEGER NOT NULL,
  "sellerId" INTEGER,
  "sedeId" INTEGER NOT NULL,
  "aliadoId" INTEGER,
  "ipHash" CHAR(64),
  "userAgentHash" CHAR(64),
  "correlationId" UUID NOT NULL,
  "transactionCode" VARCHAR(32),
  "providerStatus" VARCHAR(64),
  "errorCode" VARCHAR(64),
  "durationMs" INTEGER,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "claimedAt" TIMESTAMP(3),
  "claimTokenHash" CHAR(64),
  "claimExpiresAt" TIMESTAMP(3),
  "consumedAt" TIMESTAMP(3),
  "creditId" INTEGER,
  "retainedUntil" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE "DataCreditoAssessment"
  ADD COLUMN IF NOT EXISTS "documentHash" CHAR(64),
  ADD COLUMN IF NOT EXISTS "documentLast4" VARCHAR(4),
  ADD COLUMN IF NOT EXISTS "surnameHash" CHAR(64),
  ADD COLUMN IF NOT EXISTS "platform" VARCHAR(16),
  ADD COLUMN IF NOT EXISTS "providerEnvironment" VARCHAR(32) DEFAULT 'legacy',
  ADD COLUMN IF NOT EXISTS "status" VARCHAR(24) DEFAULT 'PENDING',
  ADD COLUMN IF NOT EXISTS "score" INTEGER,
  ADD COLUMN IF NOT EXISTS "decision" VARCHAR(16),
  ADD COLUMN IF NOT EXISTS "offer" JSONB,
  ADD COLUMN IF NOT EXISTS "policyVersion" INTEGER,
  ADD COLUMN IF NOT EXISTS "policyRevisionId" UUID,
  ADD COLUMN IF NOT EXISTS "reusedFromAssessmentId" UUID,
  ADD COLUMN IF NOT EXISTS "consentVersion" VARCHAR(16),
  ADD COLUMN IF NOT EXISTS "consentHash" CHAR(64),
  ADD COLUMN IF NOT EXISTS "consentAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "userId" INTEGER,
  ADD COLUMN IF NOT EXISTS "sellerId" INTEGER,
  ADD COLUMN IF NOT EXISTS "sedeId" INTEGER,
  ADD COLUMN IF NOT EXISTS "aliadoId" INTEGER,
  ADD COLUMN IF NOT EXISTS "ipHash" CHAR(64),
  ADD COLUMN IF NOT EXISTS "userAgentHash" CHAR(64),
  ADD COLUMN IF NOT EXISTS "correlationId" UUID,
  ADD COLUMN IF NOT EXISTS "transactionCode" VARCHAR(32),
  ADD COLUMN IF NOT EXISTS "providerStatus" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "errorCode" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "durationMs" INTEGER,
  ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "claimedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "claimTokenHash" CHAR(64),
  ADD COLUMN IF NOT EXISTS "claimExpiresAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "consumedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "creditId" INTEGER,
  ADD COLUMN IF NOT EXISTS "retainedUntil" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP;

UPDATE "DataCreditoAssessment"
SET
  "providerEnvironment" = COALESCE("providerEnvironment", 'legacy'),
  "status" = COALESCE("status", 'NO_EVALUADO'),
  "expiresAt" = COALESCE("expiresAt", CURRENT_TIMESTAMP),
  "retainedUntil" = COALESCE("retainedUntil", CURRENT_TIMESTAMP),
  "createdAt" = COALESCE("createdAt", CURRENT_TIMESTAMP),
  "updatedAt" = COALESCE("updatedAt", CURRENT_TIMESTAMP)
WHERE
  "providerEnvironment" IS NULL
  OR "status" IS NULL
  OR "expiresAt" IS NULL
  OR "retainedUntil" IS NULL
  OR "createdAt" IS NULL
  OR "updatedAt" IS NULL;

-- Older runtimes released a timed-out provider attempt as STALE_PENDING.
-- Because the provider may already have charged that request, migrate every
-- historical row to the protected ambiguous outcome before deriving the
-- root 15-day window and propagating it to reused rows.
UPDATE "DataCreditoAssessment"
SET "errorCode" = 'PROVIDER_OUTCOME_AMBIGUOUS',
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "status" = 'NO_EVALUADO'
  AND "errorCode" = 'STALE_PENDING';

-- The root owns the contractual 15-day clock. A reused row must never extend
-- it from the clone creation time, even when this setup is executed again.
UPDATE "DataCreditoAssessment" root
SET "expiresAt" = LEAST(
  root."retainedUntil",
  root."createdAt" + INTERVAL '15 days'
)
WHERE root."reusedFromAssessmentId" IS NULL
  AND (
    root."status" IN ('APROBADO', 'RECHAZADO')
    OR (
      root."status" = 'NO_EVALUADO'
      AND (
        root."durationMs" IS NOT NULL
        OR root."errorCode" IN (
          'PROVIDER_OUTCOME_AMBIGUOUS', 'NO_EVALUABLE_INFORMATION',
          'TELCO_RISK_METRIC_UNAVAILABLE',
          'TOTAL_DELINQUENCY_RISK_METRIC_UNAVAILABLE', 'POLICY_NO_MATCH'
        )
      )
    )
  );

UPDATE "DataCreditoAssessment" clone
SET "expiresAt" = LEAST(clone."retainedUntil", root."expiresAt")
FROM "DataCreditoAssessment" root
WHERE clone."reusedFromAssessmentId" = root."id";

UPDATE "DataCreditoAssessment" assessment
SET "policyRevisionId" = revision."id"
FROM "DataCreditoPolicyRevision" revision
WHERE assessment."policyRevisionId" IS NULL
  AND revision."profileId" = '00000000-0000-4000-8000-000000000001'::uuid
  AND revision."version" = assessment."policyVersion";

-- Fail the preflight instead of accepting a partially upgraded audit table.
-- Existing incomplete rows must be remediated explicitly before activation.
ALTER TABLE "DataCreditoAssessment"
  ALTER COLUMN "documentHash" SET NOT NULL,
  ALTER COLUMN "documentLast4" SET NOT NULL,
  ALTER COLUMN "surnameHash" SET NOT NULL,
  ALTER COLUMN "platform" SET NOT NULL,
  ALTER COLUMN "providerEnvironment" SET DEFAULT 'legacy',
  ALTER COLUMN "providerEnvironment" SET NOT NULL,
  ALTER COLUMN "status" SET NOT NULL,
  ALTER COLUMN "policyVersion" SET NOT NULL,
  ALTER COLUMN "policyRevisionId" SET NOT NULL,
  ALTER COLUMN "consentVersion" SET NOT NULL,
  ALTER COLUMN "consentHash" SET NOT NULL,
  ALTER COLUMN "consentAt" SET NOT NULL,
  ALTER COLUMN "userId" SET NOT NULL,
  ALTER COLUMN "sedeId" SET NOT NULL,
  ALTER COLUMN "correlationId" SET NOT NULL,
  ALTER COLUMN "expiresAt" SET NOT NULL,
  ALTER COLUMN "retainedUntil" SET NOT NULL,
  ALTER COLUMN "createdAt" SET NOT NULL,
  ALTER COLUMN "updatedAt" SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'DataCreditoAssessment_policyRevision_fkey'
      AND conrelid = '"DataCreditoAssessment"'::regclass
  ) THEN
    ALTER TABLE "DataCreditoAssessment"
      ADD CONSTRAINT "DataCreditoAssessment_policyRevision_fkey"
      FOREIGN KEY ("policyRevisionId")
      REFERENCES "DataCreditoPolicyRevision" ("id")
      ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'DataCreditoAssessment_reusedFrom_fkey'
      AND conrelid = '"DataCreditoAssessment"'::regclass
  ) THEN
    ALTER TABLE "DataCreditoAssessment"
      ADD CONSTRAINT "DataCreditoAssessment_reusedFrom_fkey"
      FOREIGN KEY ("reusedFromAssessmentId")
      REFERENCES "DataCreditoAssessment" ("id")
      ON DELETE CASCADE;
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION "finser_resolve_legacy_assessment_revision"()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW."policyRevisionId" IS NULL THEN
    SELECT revision."id"
    INTO NEW."policyRevisionId"
    FROM "DataCreditoPolicyRevision" revision
    WHERE revision."profileId" = '00000000-0000-4000-8000-000000000001'::uuid
      AND revision."version" = NEW."policyVersion"
    LIMIT 1;
  END IF;
  IF NEW."policyRevisionId" IS NULL THEN
    RAISE EXCEPTION 'No existe revisión para policyVersion %', NEW."policyVersion";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "DataCreditoAssessment_resolve_legacy_revision"
  ON "DataCreditoAssessment";
CREATE TRIGGER "DataCreditoAssessment_resolve_legacy_revision"
BEFORE INSERT ON "DataCreditoAssessment"
FOR EACH ROW EXECUTE FUNCTION "finser_resolve_legacy_assessment_revision"();

-- During a blue-green rollout an old runtime can still reserve with its
-- historical short TTL. Normalize the root exactly when it becomes terminal;
-- clones keep the root expiry so reuse never creates a sliding window.
CREATE OR REPLACE FUNCTION "finser_set_datacredito_terminal_expiry"()
RETURNS TRIGGER AS $$
BEGIN
  -- An old runtime may release a stale PENDING and immediately query again.
  -- The outcome is ambiguous once the process may have reached the provider.
  IF OLD."status" = 'PENDING'
    AND NEW."status" = 'NO_EVALUADO'
    AND NEW."errorCode" = 'STALE_PENDING'
  THEN
    NEW."errorCode" := 'PROVIDER_OUTCOME_AMBIGUOUS';
  END IF;

  IF OLD."status" = 'PENDING'
    AND NEW."reusedFromAssessmentId" IS NULL
    AND (
      NEW."status" IN ('APROBADO', 'RECHAZADO')
      OR (
        NEW."status" = 'NO_EVALUADO'
        AND (
          NEW."durationMs" IS NOT NULL
          OR NEW."errorCode" IN (
            'PROVIDER_OUTCOME_AMBIGUOUS', 'NO_EVALUABLE_INFORMATION',
            'TELCO_RISK_METRIC_UNAVAILABLE',
            'TOTAL_DELINQUENCY_RISK_METRIC_UNAVAILABLE', 'POLICY_NO_MATCH'
          )
        )
      )
    )
  THEN
    NEW."expiresAt" := LEAST(
      NEW."retainedUntil",
      NEW."createdAt" + INTERVAL '15 days'
    );
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "DataCreditoAssessment_terminal_expiry"
  ON "DataCreditoAssessment";
CREATE TRIGGER "DataCreditoAssessment_terminal_expiry"
BEFORE UPDATE OF "status" ON "DataCreditoAssessment"
FOR EACH ROW EXECUTE FUNCTION "finser_set_datacredito_terminal_expiry"();

LOCK TABLE "DataCreditoAssessment" IN SHARE ROW EXCLUSIVE MODE;

CREATE OR REPLACE FUNCTION "finser_guard_datacredito_pending_global"()
RETURNS TRIGGER AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended(
      'datacredito-document:' || NEW."providerEnvironment" || ':' ||
        NEW."documentHash",
      0::bigint
    )
  );

  IF EXISTS (
    SELECT 1
    FROM "DataCreditoAssessment" assessment
    WHERE assessment."documentHash" = NEW."documentHash"
      AND assessment."providerEnvironment" = NEW."providerEnvironment"
      AND (
        assessment."status" = 'PENDING'
        OR (assessment."status" = 'APROBADO' AND assessment."claimTokenHash" IS NOT NULL
          AND assessment."claimExpiresAt" > CURRENT_TIMESTAMP)
        OR (
          assessment."status" IN ('APROBADO', 'RECHAZADO')
          AND assessment."expiresAt" > CURRENT_TIMESTAMP
          AND (
            -- A historical offer is never reusable. A new paid inquiry is
            -- allowed only after the credit that spent it was annulled or fully paid.
            (assessment."consumedAt" IS NOT NULL AND NOT EXISTS (
              SELECT 1 FROM "Credito" prior_credit
              WHERE prior_credit."id" = assessment."creditId"
                AND (
                  prior_credit."estado" = 'ANULADO'
                  OR prior_credit."montoCredito" <= GREATEST(0, COALESCE((
                    SELECT SUM(prior_payment."valor") FROM "CreditoAbono" prior_payment
                    WHERE prior_payment."creditoId" = prior_credit."id"
                      AND prior_payment."estado" <> 'ANULADO'
                  ), 0))
                )
            ))
            OR (assessment."consumedAt" IS NULL AND NOT EXISTS (
              SELECT 1 FROM "DataCreditoAssessment" spent
              INNER JOIN "Credito" prior_credit
                ON prior_credit."id" = spent."creditId"
                AND (
                  prior_credit."estado" = 'ANULADO'
                  OR prior_credit."montoCredito" <= GREATEST(0, COALESCE((
                    SELECT SUM(prior_payment."valor") FROM "CreditoAbono" prior_payment
                    WHERE prior_payment."creditoId" = prior_credit."id"
                      AND prior_payment."estado" <> 'ANULADO'
                  ), 0))
                )
              WHERE COALESCE(spent."reusedFromAssessmentId", spent."id") =
                COALESCE(assessment."reusedFromAssessmentId", assessment."id")
                AND spent."consumedAt" IS NOT NULL
            ))
          )
        )
        OR (
          assessment."status" = 'NO_EVALUADO'
          AND assessment."expiresAt" > CURRENT_TIMESTAMP
          AND (
            assessment."durationMs" IS NOT NULL
            OR assessment."errorCode" IN (
              'PROVIDER_OUTCOME_AMBIGUOUS', 'NO_EVALUABLE_INFORMATION',
              'TELCO_RISK_METRIC_UNAVAILABLE',
              'TOTAL_DELINQUENCY_RISK_METRIC_UNAVAILABLE', 'POLICY_NO_MATCH'
            )
          )
        )
      )
  ) THEN
    RAISE EXCEPTION
      'Ya existe una consulta DataCredito activa para documento y ambiente'
      USING ERRCODE = '23505',
        CONSTRAINT = 'DataCreditoAssessment_document_guard_key';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "DataCreditoAssessment_global_pending_guard"
  ON "DataCreditoAssessment";
DROP TRIGGER IF EXISTS "DataCreditoAssessment_guard_pending_global"
  ON "DataCreditoAssessment";
CREATE TRIGGER "DataCreditoAssessment_guard_pending_global"
BEFORE INSERT ON "DataCreditoAssessment"
FOR EACH ROW
WHEN (NEW."status" = 'PENDING')
EXECUTE FUNCTION "finser_guard_datacredito_pending_global"();

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "DataCreditoAssessment" assessment
    WHERE assessment."status" = 'APROBADO'
      AND assessment."claimTokenHash" IS NOT NULL
      AND assessment."claimExpiresAt" > CURRENT_TIMESTAMP
    GROUP BY assessment."documentHash", assessment."providerEnvironment"
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION
      'Existen reclamaciones DataCredito globales duplicadas; espere su vencimiento y reintente el setup';
  END IF;
END
$$;

-- The inquiry TTL is never extended to keep an approved draft usable. Resolve
-- that draft independently and fail closed when the optional draft schema is
-- not installed. This helper does not grant authority to another assessment.
CREATE OR REPLACE FUNCTION "finser_has_bound_datacredito_draft_v1"(
  assessment_id UUID,
  finalized_credit_id INTEGER DEFAULT NULL
)
RETURNS BOOLEAN AS $$
BEGIN
  IF to_regclass('"CreditoBorrador"') IS NULL OR to_regclass('"Sede"') IS NULL THEN
    RETURN FALSE;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM "DataCreditoAssessment" assessment
    JOIN "CreditoBorrador" draft ON
      COALESCE(draft."dataCreditoAssessmentId"::text,
        NULLIF(draft."payload"->>'dataCreditoAssessmentId', '')) = assessment."id"::text
    JOIN "Sede" sede ON sede."id" = draft."sedeId"
    WHERE assessment."id" = assessment_id
      AND assessment."status" = 'APROBADO'
      AND assessment."retainedUntil" > clock_timestamp()
      AND assessment."consumedAt" IS NULL AND assessment."creditId" IS NULL
      AND COALESCE(draft."expiresAt", draft."createdAt" + INTERVAL '15 days') > clock_timestamp()
      AND (
        (finalized_credit_id IS NULL AND draft."estado" = 'ABIERTO' AND draft."creditoId" IS NULL)
        OR (finalized_credit_id > 0 AND draft."estado" = 'CERRADO'
          AND draft."closedReason" = 'FINALIZADA' AND draft."creditoId" = finalized_credit_id)
      )
      AND (NULLIF(draft."payload"->>'dataCreditoAssessmentId', '') IS NULL
        OR draft."payload"->>'dataCreditoAssessmentId' = assessment."id"::text)
      AND REGEXP_REPLACE(COALESCE(draft."clienteDocumento", ''), '[^0-9]', '', 'g') ~ '^[0-9]{3,13}$'
      AND REGEXP_REPLACE(COALESCE(draft."clienteDocumento", ''), '[^0-9]', '', 'g') =
        REGEXP_REPLACE(COALESCE(draft."payload"->>'clienteDocumento', ''), '[^0-9]', '', 'g')
      AND RIGHT(REGEXP_REPLACE(draft."clienteDocumento", '[^0-9]', '', 'g'), 4) = assessment."documentLast4"
      AND UPPER(COALESCE(NULLIF(draft."plataforma", ''), draft."payload"->>'plataformaDispositivo')) = assessment."platform"
      AND draft."usuarioId" = assessment."userId"
      AND draft."vendedorId" IS NOT DISTINCT FROM assessment."sellerId"
      AND draft."sedeId" = assessment."sedeId"
      AND sede."aliadoId" IS NOT DISTINCT FROM assessment."aliadoId"
  );
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "finser_guard_datacredito_global_usage_v1"()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW."documentHash" IS DISTINCT FROM OLD."documentHash"
    OR NEW."providerEnvironment" IS DISTINCT FROM OLD."providerEnvironment"
  THEN
    RAISE EXCEPTION
      'La llave global de una consulta DataCredito es inmutable'
      USING ERRCODE = '23514';
  END IF;

  -- Claim/consume must never renew the original inquiry as a side effect.
  IF OLD."status" = 'APROBADO'
    AND NEW."expiresAt" IS DISTINCT FROM OLD."expiresAt"
  THEN
    RAISE EXCEPTION
      'La vigencia original de DataCredito no puede modificarse al reservar o consumir'
      USING ERRCODE = '23514';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(
      'datacredito-document:' || NEW."providerEnvironment" || ':' ||
        NEW."documentHash",
      0::bigint
    )
  );

  -- A confirmed consumption can never be moved to another credit.
  IF OLD."consumedAt" IS NOT NULL
    AND (
      NEW."consumedAt" IS DISTINCT FROM OLD."consumedAt"
      OR NEW."creditId" IS DISTINCT FROM OLD."creditId"
    )
  THEN
    RETURN NULL;
  END IF;

  -- Old runtimes update the root and every clone. Skipping rows without the
  -- active claim turns that legacy statement into an exact one-row consume.
  IF OLD."consumedAt" IS NULL AND NEW."consumedAt" IS NOT NULL THEN
    IF OLD."status" <> 'APROBADO'
      OR (OLD."expiresAt" <= CURRENT_TIMESTAMP AND NOT
        "finser_has_bound_datacredito_draft_v1"(OLD."id", NEW."creditId"))
      OR OLD."claimTokenHash" IS NULL
      OR OLD."claimExpiresAt" IS NULL
      OR OLD."claimExpiresAt" <= CURRENT_TIMESTAMP
      OR NEW."creditId" IS NULL
      OR NEW."creditId" <= 0
    THEN
      RETURN NULL;
    END IF;

    IF EXISTS (
      SELECT 1
      FROM "DataCreditoAssessment" other
      WHERE other."id" <> OLD."id"
        AND other."documentHash" = OLD."documentHash"
        AND other."providerEnvironment" = OLD."providerEnvironment"
        AND other."status" IN ('APROBADO', 'RECHAZADO')
        AND (other."expiresAt" > CURRENT_TIMESTAMP OR
          COALESCE(other."reusedFromAssessmentId", other."id") =
            COALESCE(OLD."reusedFromAssessmentId", OLD."id"))
        AND other."consumedAt" IS NOT NULL
        AND (
          COALESCE(other."reusedFromAssessmentId", other."id") =
            COALESCE(OLD."reusedFromAssessmentId", OLD."id")
          OR NOT EXISTS (
            SELECT 1 FROM "Credito" prior_credit
            WHERE prior_credit."id" = other."creditId"
              AND (
                prior_credit."estado" = 'ANULADO'
                OR prior_credit."montoCredito" <= GREATEST(0, COALESCE((
                  SELECT SUM(prior_payment."valor") FROM "CreditoAbono" prior_payment
                  WHERE prior_payment."creditoId" = prior_credit."id"
                    AND prior_payment."estado" <> 'ANULADO'
                ), 0))
              )
          )
        )
    ) OR EXISTS (
      SELECT 1
      FROM "DataCreditoAssessment" other
      WHERE other."id" <> OLD."id"
        AND other."documentHash" = OLD."documentHash"
        AND other."providerEnvironment" = OLD."providerEnvironment"
        AND other."status" = 'APROBADO'
        AND other."claimTokenHash" IS NOT NULL
        AND other."claimExpiresAt" > CURRENT_TIMESTAMP
    ) THEN
      RETURN NULL;
    END IF;

    RETURN NEW;
  END IF;

  -- Claim creation or renewal is globally exclusive for the document.
  IF (
    NEW."claimTokenHash" IS NOT NULL
    OR NEW."claimExpiresAt" IS NOT NULL
  ) AND (
    NEW."claimTokenHash" IS DISTINCT FROM OLD."claimTokenHash"
    OR NEW."claimExpiresAt" IS DISTINCT FROM OLD."claimExpiresAt"
  ) THEN
    IF NEW."claimTokenHash" IS NULL
      OR NEW."claimExpiresAt" IS NULL
      OR NEW."claimExpiresAt" <= CURRENT_TIMESTAMP
      OR (
        OLD."claimTokenHash" IS NOT NULL
        AND OLD."claimExpiresAt" > CURRENT_TIMESTAMP
      )
      OR NEW."status" <> 'APROBADO'
      OR (NEW."expiresAt" <= CURRENT_TIMESTAMP AND NOT
        "finser_has_bound_datacredito_draft_v1"(OLD."id"))
      OR NEW."consumedAt" IS NOT NULL
      OR EXISTS (
        SELECT 1
        FROM "DataCreditoAssessment" other
        WHERE other."documentHash" = NEW."documentHash"
          AND other."providerEnvironment" = NEW."providerEnvironment"
          AND other."status" IN ('APROBADO', 'RECHAZADO')
          AND (other."expiresAt" > CURRENT_TIMESTAMP OR
            COALESCE(other."reusedFromAssessmentId", other."id") =
              COALESCE(NEW."reusedFromAssessmentId", NEW."id"))
          AND other."consumedAt" IS NOT NULL
          AND (
            COALESCE(other."reusedFromAssessmentId", other."id") =
              COALESCE(NEW."reusedFromAssessmentId", NEW."id")
            OR NOT EXISTS (
              SELECT 1 FROM "Credito" prior_credit
              WHERE prior_credit."id" = other."creditId"
                AND (
                  prior_credit."estado" = 'ANULADO'
                  OR prior_credit."montoCredito" <= GREATEST(0, COALESCE((
                    SELECT SUM(prior_payment."valor") FROM "CreditoAbono" prior_payment
                    WHERE prior_payment."creditoId" = prior_credit."id"
                      AND prior_payment."estado" <> 'ANULADO'
                  ), 0))
                )
            )
          )
      )
      OR EXISTS (
        SELECT 1
        FROM "DataCreditoAssessment" other
        WHERE other."id" <> OLD."id"
          AND other."documentHash" = NEW."documentHash"
          AND other."providerEnvironment" = NEW."providerEnvironment"
          AND other."status" = 'APROBADO'
          AND other."claimTokenHash" IS NOT NULL
          AND other."claimExpiresAt" > CURRENT_TIMESTAMP
      )
    THEN
      RETURN NULL;
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "DataCreditoAssessment_guard_global_usage"
  ON "DataCreditoAssessment";
CREATE TRIGGER "DataCreditoAssessment_guard_global_usage"
BEFORE UPDATE OF "claimTokenHash", "claimExpiresAt", "consumedAt", "creditId"
ON "DataCreditoAssessment"
FOR EACH ROW
EXECUTE FUNCTION "finser_guard_datacredito_global_usage_v1"();

CREATE TABLE IF NOT EXISTS "DataCreditoAssessmentSecurePayload" (
  "assessmentId" UUID PRIMARY KEY,
  "algorithm" VARCHAR(32) NOT NULL,
  "keyId" VARCHAR(32) NOT NULL,
  "aadVersion" INTEGER NOT NULL,
  "plaintextVersion" INTEGER NOT NULL,
  "nonce" BYTEA NOT NULL,
  "authTag" BYTEA NOT NULL,
  "ciphertext" BYTEA NOT NULL,
  "plaintextBytes" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DataCreditoSecurePayload_assessment_fkey"
    FOREIGN KEY ("assessmentId")
    REFERENCES "DataCreditoAssessment" ("id")
    ON DELETE CASCADE,
  CONSTRAINT "DataCreditoSecurePayload_algorithm_check"
    CHECK ("algorithm" = 'AES-256-GCM'),
  CONSTRAINT "DataCreditoSecurePayload_key_id_check"
    CHECK ("keyId" ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$'),
  CONSTRAINT "DataCreditoSecurePayload_aad_version_check"
    CHECK ("aadVersion" > 0),
  CONSTRAINT "DataCreditoSecurePayload_plaintext_version_check"
    CHECK ("plaintextVersion" > 0),
  CONSTRAINT "DataCreditoSecurePayload_nonce_check"
    CHECK (octet_length("nonce") = 12),
  CONSTRAINT "DataCreditoSecurePayload_auth_tag_check"
    CHECK (octet_length("authTag") = 16),
  CONSTRAINT "DataCreditoSecurePayload_plaintext_size_check"
    CHECK ("plaintextBytes" BETWEEN 1 AND 6291456),
  CONSTRAINT "DataCreditoSecurePayload_ciphertext_size_check"
    CHECK (octet_length("ciphertext") = "plaintextBytes")
);

CREATE TABLE IF NOT EXISTS "DataCreditoAdminAccessAudit" (
  "id" UUID PRIMARY KEY,
  "assessmentId" UUID NOT NULL,
  "actorUserId" INTEGER NOT NULL,
  "action" VARCHAR(32) NOT NULL,
  "outcome" VARCHAR(32) NOT NULL,
  "requestCorrelationId" UUID NOT NULL,
  "ipHash" CHAR(64),
  "userAgentHash" CHAR(64),
  "retainedUntil" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DataCreditoAdminAudit_assessment_fkey"
    FOREIGN KEY ("assessmentId")
    REFERENCES "DataCreditoAssessment" ("id")
    ON DELETE CASCADE,
  CONSTRAINT "DataCreditoAdminAudit_action_check"
    CHECK ("action" ~ '^[A-Z][A-Z0-9_]{0,31}$'),
  CONSTRAINT "DataCreditoAdminAudit_outcome_check"
    CHECK ("outcome" ~ '^[A-Z][A-Z0-9_]{0,31}$')
);

-- Preserve an explicit administrative resolution independently of the provider
-- result. Existing access audit rows retain their empty metadata.
ALTER TABLE "DataCreditoAdminAccessAudit"
  ADD COLUMN IF NOT EXISTS "metadata" JSONB NOT NULL DEFAULT '{}'::jsonb;

-- An explicitly authorized TX06 surname correction may end the failed root's
-- reuse window. Reapply only that audited exception after the contractual
-- backfill above so subsequent deployments cannot reinstate its review block.
-- The original result and retention period remain unchanged.
UPDATE "DataCreditoAssessment" root
SET "expiresAt" = LEAST(root."expiresAt", retry_authorization."authorizedAt")
FROM (
  SELECT "assessmentId", MIN("createdAt") AS "authorizedAt"
  FROM "DataCreditoAdminAccessAudit"
  WHERE "action" = 'OPS_TX06_RETRY_AUTHORIZED'
    AND "outcome" = 'AUTHORIZED'
  GROUP BY "assessmentId"
) retry_authorization
WHERE root."id" = retry_authorization."assessmentId"
  AND root."reusedFromAssessmentId" IS NULL
  AND root."status" = 'NO_EVALUADO'
  AND root."errorCode" = 'NO_EVALUABLE_INFORMATION'
  AND root."providerStatus" = 'ACCEPTED'
  AND root."transactionCode" = '06'
  AND root."consumedAt" IS NULL
  AND root."creditId" IS NULL
  AND retry_authorization."authorizedAt" >= root."createdAt"
  AND root."expiresAt" > retry_authorization."authorizedAt";

-- An ambiguous timeout or HTTP 5xx can be released only after an explicit, risk-acknowledged
-- operational authorization. Reapply that narrowly audited exception after the
-- contractual backfill so a later deployment cannot reinstate the review block.
-- The ambiguous provider outcome, correlation and retention evidence stay intact.
UPDATE "DataCreditoAssessment" root
SET "expiresAt" = LEAST(root."expiresAt", retry_authorization."authorizedAt")
FROM (
  SELECT "assessmentId", MIN("createdAt") AS "authorizedAt"
  FROM "DataCreditoAdminAccessAudit"
  WHERE "action" = 'OPS_AMBIGUOUS_RETRY_AUTHORIZED'
    AND "outcome" = 'AUTHORIZED_WITH_RISK_ACK'
    AND "createdAt" >= (
      SELECT assessment."createdAt" FROM "DataCreditoAssessment" assessment
      WHERE assessment."id" = "DataCreditoAdminAccessAudit"."assessmentId"
    )
  GROUP BY "assessmentId"
) retry_authorization
WHERE root."id" = retry_authorization."assessmentId"
  AND root."reusedFromAssessmentId" IS NULL
  AND root."status" = 'NO_EVALUADO'
  AND root."errorCode" = 'PROVIDER_OUTCOME_AMBIGUOUS'
  AND root."score" IS NULL
  AND root."decision" IS NULL
  AND root."offer" IS NULL
  AND (
    root."providerStatus" IS NULL
    OR root."providerStatus" ~ '^HTTP 5[0-9]{2}$'
  )
  AND root."transactionCode" IS NULL
  AND root."durationMs" IS NOT NULL
  AND root."claimedAt" IS NULL
  AND root."claimTokenHash" IS NULL
  AND root."claimExpiresAt" IS NULL
  AND root."consumedAt" IS NULL
  AND root."creditId" IS NULL
  AND retry_authorization."authorizedAt" >= root."createdAt"
  AND root."expiresAt" > retry_authorization."authorizedAt";

-- An explicitly risk-acknowledged retry of a non-evaluable ACCEPTED/TX07
-- response may end only that audited root's reuse window. This is permission
-- to request another inquiry, never a credit approval or a TX06 correction.
-- Reapply after the contractual backfill; preserve all original evidence,
-- retention, provider outcome and consumed daily quota.
UPDATE "DataCreditoAssessment" root
SET "expiresAt" = LEAST(root."expiresAt", retry_authorization."authorizedAt")
FROM (
  SELECT "assessmentId", MIN("createdAt") AS "authorizedAt"
  FROM "DataCreditoAdminAccessAudit"
  WHERE "action" = 'OPS_NO_EVALUABLE_RETRY_AUTH'
    AND "outcome" = 'AUTHORIZED_WITH_RISK_ACK'
  GROUP BY "assessmentId"
) retry_authorization
WHERE root."id" = retry_authorization."assessmentId"
  AND root."reusedFromAssessmentId" IS NULL
  AND root."status" = 'NO_EVALUADO'
  AND root."errorCode" = 'NO_EVALUABLE_INFORMATION'
  AND root."providerStatus" = 'ACCEPTED'
  AND root."transactionCode" = '07'
  AND root."score" IS NULL
  AND root."decision" IS NULL
  AND root."offer" IS NULL
  AND root."durationMs" IS NOT NULL
  AND root."claimedAt" IS NULL
  AND root."claimTokenHash" IS NULL
  AND root."claimExpiresAt" IS NULL
  AND root."consumedAt" IS NULL
  AND root."creditId" IS NULL
  AND retry_authorization."authorizedAt" >= root."createdAt"
  AND root."expiresAt" > retry_authorization."authorizedAt";

CREATE TABLE IF NOT EXISTS "DataCreditoPolicyAssignmentAudit" (
  "id" UUID PRIMARY KEY,
  "allyId" INTEGER NOT NULL,
  "previousPolicyId" UUID NOT NULL,
  "policyId" UUID NOT NULL,
  "actorUserId" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DataCreditoPolicyAssignmentAudit_ally_fkey"
    FOREIGN KEY ("allyId") REFERENCES "Aliado" ("id") ON DELETE RESTRICT,
  CONSTRAINT "DataCreditoPolicyAssignmentAudit_previous_fkey"
    FOREIGN KEY ("previousPolicyId")
    REFERENCES "DataCreditoPolicyProfile" ("id") ON DELETE RESTRICT,
  CONSTRAINT "DataCreditoPolicyAssignmentAudit_policy_fkey"
    FOREIGN KEY ("policyId")
    REFERENCES "DataCreditoPolicyProfile" ("id") ON DELETE RESTRICT
);

-- BEGIN AUDITED SAME-DOCUMENT IDENTITY REQUERY
-- An approved provider response remains approved evidence. A separately audited
-- correction of the queried surname may retire only its unused reuse window.
-- Restore that exception after the 15-day backfill on every deployment, without
-- editing identity, score, offer, retention or the daily inquiry consumption.
-- Retire the whole reuse family: the global reservation guard also checks clones.
-- Draft/signature guards and the document lock belong to the authorizing operation;
-- this preflight only preserves an already recorded, explicitly bound authorization.
WITH identity_requery_authorizations AS (
  SELECT root."id", MIN(audit."createdAt") AS "authorizedAt"
  FROM "DataCreditoAssessment" root
  JOIN "DataCreditoAdminAccessAudit" audit ON audit."assessmentId" = root."id"
  WHERE audit."action" = 'OPS_IDENTITY_REQUERY_AUTHORIZED'
    AND audit."outcome" = 'AUTHORIZED'
    AND audit."metadata" -> 'version' = '1'::jsonb
    AND audit."metadata" ->> 'code' = 'SAME_DOCUMENT_SURNAME_CORRECTION'
    AND audit."metadata" ->> 'originalStatus' = 'APROBADO'
    AND audit."metadata" ->> 'documentHash' = root."documentHash"
    AND audit."metadata" ->> 'providerEnvironment' = root."providerEnvironment"
    AND audit."metadata" ->> 'originalSurnameHash' = root."surnameHash"
    AND jsonb_typeof(audit."metadata" -> 'oldQuerySurname') = 'string'
    AND jsonb_typeof(audit."metadata" -> 'newQuerySurname') = 'string'
    AND LENGTH(BTRIM(audit."metadata" ->> 'oldQuerySurname')) BETWEEN 1 AND 128
    AND LENGTH(BTRIM(audit."metadata" ->> 'newQuerySurname')) BETWEEN 1 AND 128
    AND UPPER(REGEXP_REPLACE(BTRIM(audit."metadata" ->> 'oldQuerySurname'), '\s+', ' ', 'g'))
      <> UPPER(REGEXP_REPLACE(BTRIM(audit."metadata" ->> 'newQuerySurname'), '\s+', ' ', 'g'))
    AND jsonb_typeof(audit."metadata" -> 'reason') = 'string'
    AND LENGTH(BTRIM(audit."metadata" ->> 'reason')) BETWEEN 10 AND 500
    AND jsonb_typeof(audit."metadata" -> 'originalExpiresAt') = 'string'
    AND audit."metadata" ->> 'originalExpiresAt'
      ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$'
    AND jsonb_typeof(audit."metadata" -> 'targetDraftId') = 'number'
    AND audit."metadata" ->> 'targetDraftId' ~ '^[1-9][0-9]*$'
    AND root."reusedFromAssessmentId" IS NULL
    AND root."status" = 'APROBADO'
    AND root."providerStatus" = 'ACCEPTED'
    AND root."transactionCode" = '01'
    AND root."errorCode" IS NULL
    AND root."score" IS NOT NULL
    AND root."decision" = 'APROBADO'
    AND root."offer" IS NOT NULL
    AND audit."createdAt" >= root."createdAt"
    AND NOT EXISTS (
      SELECT 1 FROM "DataCreditoAssessment" protected_member
      WHERE COALESCE(protected_member."reusedFromAssessmentId", protected_member."id") = root."id"
        AND (
          protected_member."status" = 'PENDING'
          OR protected_member."claimedAt" IS NOT NULL
          OR protected_member."claimTokenHash" IS NOT NULL
          OR protected_member."claimExpiresAt" IS NOT NULL
          OR protected_member."consumedAt" IS NOT NULL
          OR protected_member."creditId" IS NOT NULL
          OR protected_member."documentHash" IS DISTINCT FROM root."documentHash"
          OR protected_member."providerEnvironment" IS DISTINCT FROM root."providerEnvironment"
        )
    )
  GROUP BY root."id"
)
UPDATE "DataCreditoAssessment" family
SET "expiresAt" = LEAST(family."expiresAt", requery_authorization."authorizedAt")
FROM identity_requery_authorizations requery_authorization
WHERE COALESCE(family."reusedFromAssessmentId", family."id") = requery_authorization."id"
  AND family."expiresAt" > requery_authorization."authorizedAt";
-- END AUDITED SAME-DOCUMENT IDENTITY REQUERY

CREATE TABLE IF NOT EXISTS "DataCreditoDailyQuotaUsage" (
  "allyId" INTEGER NOT NULL,
  "businessDate" DATE NOT NULL,
  "usedCount" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DataCreditoDailyQuotaUsage_pkey"
    PRIMARY KEY ("allyId", "businessDate"),
  CONSTRAINT "DataCreditoDailyQuotaUsage_ally_fkey"
    FOREIGN KEY ("allyId") REFERENCES "Aliado" ("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "DataCreditoDailyQuotaUsage_used_check"
    CHECK ("usedCount" >= 0)
);

CREATE TABLE IF NOT EXISTS "DataCreditoDailyQuotaAudit" (
  "id" UUID PRIMARY KEY,
  "allyId" INTEGER NOT NULL,
  "previousLimit" INTEGER,
  "dailyLimit" INTEGER,
  "actorUserId" INTEGER NOT NULL,
  "requestCorrelationId" UUID NOT NULL,
  "reason" VARCHAR(240),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DataCreditoDailyQuotaAudit_ally_fkey"
    FOREIGN KEY ("allyId") REFERENCES "Aliado" ("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "DataCreditoDailyQuotaAudit_previous_limit_check"
    CHECK ("previousLimit" IS NULL OR "previousLimit" BETWEEN 0 AND 10000),
  CONSTRAINT "DataCreditoDailyQuotaAudit_daily_limit_check"
    CHECK ("dailyLimit" IS NULL OR "dailyLimit" BETWEEN 0 AND 10000)
);

CREATE INDEX IF NOT EXISTS "DataCreditoPolicyAssignmentAudit_ally_created_idx"
  ON "DataCreditoPolicyAssignmentAudit" ("allyId", "createdAt" DESC);

CREATE INDEX IF NOT EXISTS "DataCreditoPolicyAssignmentAudit_policy_created_idx"
  ON "DataCreditoPolicyAssignmentAudit" ("policyId", "createdAt" DESC);

CREATE INDEX IF NOT EXISTS "DataCreditoDailyQuotaAudit_ally_created_idx"
  ON "DataCreditoDailyQuotaAudit" ("allyId", "createdAt" DESC);

-- BEGIN BRANCH DAILY QUERY QUOTAS
-- Opt-in only. Existing allies retain their shared quota until a central
-- administrator saves a complete distribution; no branch gets an allocation here.
ALTER TABLE "Aliado" ADD COLUMN IF NOT EXISTS "dataCreditoBranchQuotaEnabled" BOOLEAN NOT NULL DEFAULT false;
UPDATE "Aliado" SET "dataCreditoBranchQuotaEnabled" = false WHERE "dataCreditoBranchQuotaEnabled" IS NULL;
ALTER TABLE "Aliado" ALTER COLUMN "dataCreditoBranchQuotaEnabled" SET DEFAULT false,
  ALTER COLUMN "dataCreditoBranchQuotaEnabled" SET NOT NULL;
ALTER TABLE "Sede" ADD COLUMN IF NOT EXISTS "dataCreditoDailyQueryLimit" INTEGER;
ALTER TABLE "DataCreditoAssessment" ADD COLUMN IF NOT EXISTS "dailyQuotaBusinessDate" DATE;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='"Sede"'::regclass AND conname='Sede_dataCreditoDailyQueryLimit_check') THEN
    ALTER TABLE "Sede" ADD CONSTRAINT "Sede_dataCreditoDailyQueryLimit_check"
      CHECK ("dataCreditoDailyQueryLimit" IS NULL OR "dataCreditoDailyQueryLimit" BETWEEN 0 AND 10000);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "DataCreditoBranchDailyQuotaUsage" (
  "allyId" INTEGER NOT NULL, "branchId" INTEGER NOT NULL, "businessDate" DATE NOT NULL,
  "usedCount" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DataCreditoBranchDailyQuotaUsage_pkey" PRIMARY KEY ("allyId", "branchId", "businessDate"),
  CONSTRAINT "DataCreditoBranchDailyQuotaUsage_ally_fkey" FOREIGN KEY ("allyId") REFERENCES "Aliado"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "DataCreditoBranchDailyQuotaUsage_branch_fkey" FOREIGN KEY ("branchId") REFERENCES "Sede"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE TABLE IF NOT EXISTS "DataCreditoBranchDailyQuotaAudit" (
  "id" UUID PRIMARY KEY, "allyId" INTEGER NOT NULL,
  "previousEnabled" BOOLEAN NOT NULL, "enabled" BOOLEAN NOT NULL,
  "previousLimits" JSONB NOT NULL, "limits" JSONB NOT NULL,
  "actorUserId" INTEGER NOT NULL, "requestCorrelationId" UUID NOT NULL,
  "reason" VARCHAR(240), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DataCreditoBranchDailyQuotaAudit_ally_fkey" FOREIGN KEY ("allyId") REFERENCES "Aliado"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='"DataCreditoBranchDailyQuotaUsage"'::regclass AND conname='DataCreditoBranchDailyQuotaUsage_used_check') THEN
    ALTER TABLE "DataCreditoBranchDailyQuotaUsage" ADD CONSTRAINT "DataCreditoBranchDailyQuotaUsage_used_check" CHECK ("usedCount" >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='"DataCreditoBranchDailyQuotaAudit"'::regclass AND conname='DataCreditoBranchDailyQuotaAudit_previous_limits_check') THEN
    ALTER TABLE "DataCreditoBranchDailyQuotaAudit" ADD CONSTRAINT "DataCreditoBranchDailyQuotaAudit_previous_limits_check" CHECK (jsonb_typeof("previousLimits") = 'array');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='"DataCreditoBranchDailyQuotaAudit"'::regclass AND conname='DataCreditoBranchDailyQuotaAudit_limits_check') THEN
    ALTER TABLE "DataCreditoBranchDailyQuotaAudit" ADD CONSTRAINT "DataCreditoBranchDailyQuotaAudit_limits_check" CHECK (jsonb_typeof("limits") = 'array');
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS "DataCreditoBranchDailyQuotaAudit_ally_created_idx"
  ON "DataCreditoBranchDailyQuotaAudit" ("allyId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "DataCreditoAssessment_branch_quota_date_idx"
  ON "DataCreditoAssessment" ("aliadoId", (COALESCE("dailyQuotaBusinessDate",
    ("createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Bogota')::date)), "sedeId")
  WHERE "reusedFromAssessmentId" IS NULL;

-- Backfill legacy roots, including outstanding reservations and ambiguous
-- provider outcomes. Reused offers and proven pre-dispatch failures are free.
-- Never lower an existing historical counter and never modify the parent usage.
INSERT INTO "DataCreditoBranchDailyQuotaUsage" AS usage (
  "allyId", "branchId", "businessDate", "usedCount", "createdAt", "updatedAt"
)
SELECT assessment."aliadoId", assessment."sedeId",
  COALESCE(assessment."dailyQuotaBusinessDate",
    (assessment."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Bogota')::date),
  COUNT(*)::integer, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "DataCreditoAssessment" assessment
INNER JOIN "Aliado" ally ON ally."id" = assessment."aliadoId"
INNER JOIN "Sede" branch ON branch."id" = assessment."sedeId"
WHERE assessment."reusedFromAssessmentId" IS NULL
  AND (assessment."status" IN ('PENDING', 'APROBADO', 'RECHAZADO')
    OR (assessment."status" = 'NO_EVALUADO' AND (
      assessment."durationMs" IS NOT NULL
      OR BTRIM(COALESCE(assessment."providerStatus", '')) <> ''
      OR BTRIM(COALESCE(assessment."transactionCode", '')) <> ''
      OR assessment."errorCode" IN ('PROVIDER_OUTCOME_AMBIGUOUS', 'STALE_PENDING')
    )))
GROUP BY assessment."aliadoId", assessment."sedeId",
  COALESCE(assessment."dailyQuotaBusinessDate",
    (assessment."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Bogota')::date)
ON CONFLICT ("allyId", "branchId", "businessDate") DO UPDATE
SET "usedCount" = GREATEST(usage."usedCount", EXCLUDED."usedCount"), "updatedAt" = CURRENT_TIMESTAMP
WHERE usage."usedCount" < EXCLUDED."usedCount";
-- END BRANCH DAILY QUERY QUOTAS

-- Manual financed-amount caps are keyed exclusively by a deterministic HMAC.
-- The clear document number is intentionally never persisted.
CREATE TABLE IF NOT EXISTS "DataCreditoManualCreditLimit" (
  "id" UUID PRIMARY KEY,
  "documentHash" CHAR(64) NOT NULL,
  "documentLast4" VARCHAR(4) NOT NULL,
  "maxFinancedAmount" INTEGER NOT NULL,
  "reason" VARCHAR(240) NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdByUserId" INTEGER NOT NULL,
  "updatedByUserId" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DataCreditoManualCreditLimit_document_hash_check"
    CHECK ("documentHash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "DataCreditoManualCreditLimit_document_last4_check"
    CHECK ("documentLast4" ~ '^[0-9]{3,4}$'),
  CONSTRAINT "DataCreditoManualCreditLimit_amount_check"
    CHECK ("maxFinancedAmount" BETWEEN 1 AND 100000000),
  CONSTRAINT "DataCreditoManualCreditLimit_reason_check"
    CHECK (LENGTH(BTRIM("reason")) BETWEEN 5 AND 240),
  CONSTRAINT "DataCreditoManualCreditLimit_version_check"
    CHECK ("version" >= 1),
  CONSTRAINT "DataCreditoManualCreditLimit_created_by_fkey"
    FOREIGN KEY ("createdByUserId") REFERENCES "Usuario" ("id") ON DELETE RESTRICT,
  CONSTRAINT "DataCreditoManualCreditLimit_updated_by_fkey"
    FOREIGN KEY ("updatedByUserId") REFERENCES "Usuario" ("id") ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS "DataCreditoManualCreditLimit_document_key"
  ON "DataCreditoManualCreditLimit" ("documentHash");

CREATE INDEX IF NOT EXISTS "DataCreditoManualCreditLimit_active_updated_idx"
  ON "DataCreditoManualCreditLimit" ("active", "updatedAt" DESC, "id" DESC);

CREATE TABLE IF NOT EXISTS "DataCreditoManualCreditLimitAudit" (
  "id" UUID PRIMARY KEY,
  "manualLimitId" UUID NOT NULL,
  "mutationId" UUID NOT NULL,
  "requestHash" CHAR(64) NOT NULL,
  "action" VARCHAR(24) NOT NULL,
  "documentHash" CHAR(64) NOT NULL,
  "documentLast4" VARCHAR(4) NOT NULL,
  "previousMaxFinancedAmount" INTEGER,
  "maxFinancedAmount" INTEGER NOT NULL,
  "previousReason" VARCHAR(240),
  "reason" VARCHAR(240) NOT NULL,
  "previousActive" BOOLEAN,
  "active" BOOLEAN NOT NULL,
  "previousVersion" INTEGER,
  "version" INTEGER NOT NULL,
  "actorUserId" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DataCreditoManualCreditLimitAudit_limit_fkey"
    FOREIGN KEY ("manualLimitId")
    REFERENCES "DataCreditoManualCreditLimit" ("id")
    ON DELETE RESTRICT,
  CONSTRAINT "DataCreditoManualCreditLimitAudit_request_hash_check"
    CHECK ("requestHash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "DataCreditoManualCreditLimitAudit_document_hash_check"
    CHECK ("documentHash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "DataCreditoManualCreditLimitAudit_document_last4_check"
    CHECK ("documentLast4" ~ '^[0-9]{3,4}$'),
  CONSTRAINT "DataCreditoManualCreditLimitAudit_action_check"
    CHECK ("action" IN ('CREATED', 'UPDATED', 'DEACTIVATED', 'REACTIVATED')),
  CONSTRAINT "DataCreditoManualCreditLimitAudit_amount_check"
    CHECK ("maxFinancedAmount" BETWEEN 1 AND 100000000),
  CONSTRAINT "DataCreditoManualCreditLimitAudit_reason_check"
    CHECK (LENGTH(BTRIM("reason")) BETWEEN 5 AND 240),
  CONSTRAINT "DataCreditoManualCreditLimitAudit_version_check"
    CHECK ("version" >= 1),
  CONSTRAINT "DataCreditoManualCreditLimitAudit_actor_fkey"
    FOREIGN KEY ("actorUserId") REFERENCES "Usuario" ("id") ON DELETE RESTRICT
);

CREATE UNIQUE INDEX IF NOT EXISTS "DataCreditoManualCreditLimitAudit_mutation_key"
  ON "DataCreditoManualCreditLimitAudit" ("mutationId");

CREATE INDEX IF NOT EXISTS "DataCreditoManualCreditLimitAudit_limit_created_idx"
  ON "DataCreditoManualCreditLimitAudit" ("manualLimitId", "createdAt" DESC);

CREATE OR REPLACE FUNCTION "DataCreditoRejectImmutableAuditMutation"()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'DataCredito audit records are immutable';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "DataCreditoManualCreditLimitAudit_immutable"
  ON "DataCreditoManualCreditLimitAudit";
CREATE TRIGGER "DataCreditoManualCreditLimitAudit_immutable"
  BEFORE UPDATE OR DELETE ON "DataCreditoManualCreditLimitAudit"
  FOR EACH ROW EXECUTE FUNCTION "DataCreditoRejectImmutableAuditMutation"();

CREATE OR REPLACE FUNCTION "DataCreditoRejectManualLimitDelete"()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'DataCredito manual credit limits must be deactivated, not deleted';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "DataCreditoManualCreditLimit_no_delete"
  ON "DataCreditoManualCreditLimit";
CREATE TRIGGER "DataCreditoManualCreditLimit_no_delete"
  BEFORE DELETE ON "DataCreditoManualCreditLimit"
  FOR EACH ROW EXECUTE FUNCTION "DataCreditoRejectManualLimitDelete"();

CREATE UNIQUE INDEX IF NOT EXISTS "DataCreditoAssessment_correlation_key"
  ON "DataCreditoAssessment" ("correlationId");

DROP INDEX IF EXISTS "DataCreditoAssessment_pending_key";
CREATE UNIQUE INDEX "DataCreditoAssessment_pending_key"
  ON "DataCreditoAssessment" (
    "documentHash", "surnameHash", "platform", "policyRevisionId", "userId",
    COALESCE("sellerId", 0), "sedeId", COALESCE("aliadoId", 0)
  )
  WHERE "status" = 'PENDING';

-- A pending older than six minutes cannot still own the provider sequence.
-- Normalize it before installing the global anti-query uniqueness barrier.
UPDATE "DataCreditoAssessment"
SET "status" = 'NO_EVALUADO',
    "errorCode" = 'PROVIDER_OUTCOME_AMBIGUOUS',
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "status" = 'PENDING'
  AND "createdAt" < CURRENT_TIMESTAMP - INTERVAL '6 minutes';

CREATE UNIQUE INDEX IF NOT EXISTS "DataCreditoAssessment_pending_document_key"
  ON "DataCreditoAssessment" (
    "documentHash", "providerEnvironment", COALESCE("aliadoId", 0)
  )
  WHERE "status" = 'PENDING';

CREATE INDEX IF NOT EXISTS "DataCreditoAssessment_reuse_idx"
  ON "DataCreditoAssessment" (
    "documentHash", COALESCE("aliadoId", 0),
    "expiresAt" DESC, "createdAt" DESC
  );

CREATE INDEX IF NOT EXISTS "DataCreditoAssessment_reuse_environment_idx"
  ON "DataCreditoAssessment" (
    "documentHash", "providerEnvironment", COALESCE("aliadoId", 0),
    "expiresAt" DESC, "createdAt" DESC
  );

DROP INDEX IF EXISTS "DataCreditoAssessment_pending_global_key";
CREATE UNIQUE INDEX "DataCreditoAssessment_pending_global_key"
  ON "DataCreditoAssessment" ("documentHash", "providerEnvironment")
  WHERE "status" = 'PENDING';

DROP INDEX IF EXISTS "DataCreditoAssessment_reuse_global_idx";
CREATE INDEX "DataCreditoAssessment_reuse_global_idx"
  ON "DataCreditoAssessment" (
    "documentHash", "expiresAt" DESC, "createdAt" DESC
  );

DROP INDEX IF EXISTS "DataCreditoAssessment_reuse_environment_global_idx";
CREATE INDEX "DataCreditoAssessment_reuse_environment_global_idx"
  ON "DataCreditoAssessment" (
    "documentHash", "providerEnvironment",
    "expiresAt" DESC, "createdAt" DESC
  );

CREATE INDEX IF NOT EXISTS "DataCreditoAssessment_rate_idx"
  ON "DataCreditoAssessment" ("userId", "sellerId", "sedeId", "createdAt" DESC);

CREATE INDEX IF NOT EXISTS "DataCreditoAssessment_credit_updated_idx"
  ON "DataCreditoAssessment" ("creditId", "updatedAt" DESC);

CREATE INDEX IF NOT EXISTS "DataCreditoAssessment_retention_idx"
  ON "DataCreditoAssessment" ("retainedUntil");

CREATE INDEX IF NOT EXISTS "DataCreditoAssessment_admin_created_idx"
  ON "DataCreditoAssessment" ("createdAt" DESC, "id" DESC);

CREATE INDEX IF NOT EXISTS "DataCreditoAssessment_admin_document_idx"
  ON "DataCreditoAssessment" ("documentHash", "createdAt" DESC, "id" DESC);

CREATE INDEX IF NOT EXISTS "DataCreditoAssessment_admin_status_idx"
  ON "DataCreditoAssessment" ("status", "createdAt" DESC, "id" DESC);

CREATE UNIQUE INDEX IF NOT EXISTS "DataCreditoSecurePayload_key_nonce_key"
  ON "DataCreditoAssessmentSecurePayload" ("keyId", "nonce");

CREATE INDEX IF NOT EXISTS "DataCreditoAdminAudit_retention_idx"
  ON "DataCreditoAdminAccessAudit" ("retainedUntil");

CREATE INDEX IF NOT EXISTS "DataCreditoAdminAudit_assessment_created_idx"
  ON "DataCreditoAdminAccessAudit" ("assessmentId", "createdAt" DESC);

CREATE TABLE IF NOT EXISTS "DataCreditoIdentityCorrection" (
  "id" BIGSERIAL PRIMARY KEY,
  "assessmentId" UUID NOT NULL REFERENCES "DataCreditoAssessment"("id") ON DELETE CASCADE,
  "userId" INTEGER NOT NULL,
  "sellerId" INTEGER,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "original" JSONB NOT NULL,
  "previous" JSONB NOT NULL,
  "effective" JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS "DataCreditoIdentityCorrection_assessment_idx"
  ON "DataCreditoIdentityCorrection" ("assessmentId", "id" DESC);

-- Componentes de firma revisados por ADMIN; fuente distinta del proveedor.
CREATE TABLE IF NOT EXISTS "FirmaSeguroIdentityReview" (
      "id" UUID PRIMARY KEY, "draftId" INTEGER NOT NULL, "assessmentId" UUID NOT NULL,
      "validationId" INTEGER NOT NULL, "documentHash" TEXT NOT NULL, "canonicalFullName" TEXT NOT NULL,
      "firstNames" TEXT NOT NULL, "firstSurname" TEXT NOT NULL, "secondSurname" TEXT NOT NULL,
      "actorUserId" INTEGER NOT NULL, "actorName" TEXT NOT NULL, "reason" TEXT NOT NULL,
      "attestation" BOOLEAN NOT NULL CHECK ("attestation" = TRUE), "inputHash" TEXT NOT NULL,
      "original" JSONB NOT NULL, "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE ("draftId", "assessmentId", "validationId"),
      CHECK (LENGTH(BTRIM("reason")) BETWEEN 5 AND 500));
CREATE OR REPLACE FUNCTION "FinserRejectFirmaSeguroIdentityReviewMutation"()
      RETURNS TRIGGER AS $$ BEGIN RAISE EXCEPTION 'FirmaSeguro identity reviews are immutable'; END; $$ LANGUAGE plpgsql;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_trigger
      WHERE tgname='FirmaSeguroIdentityReview_immutable' AND tgrelid='"FirmaSeguroIdentityReview"'::regclass AND NOT tgisinternal) THEN
      CREATE TRIGGER "FirmaSeguroIdentityReview_immutable" BEFORE UPDATE OR DELETE ON "FirmaSeguroIdentityReview"
      FOR EACH ROW EXECUTE FUNCTION "FinserRejectFirmaSeguroIdentityReviewMutation"(); END IF; END $$;

-- BEGIN SINGLE CASE INTERNAL RISK EXCEPTION
-- Internal authority is independent of the immutable NO_EVALUADO provider reply.
CREATE TABLE IF NOT EXISTS "CreditRiskException" (
  "id" UUID PRIMARY KEY, "mutationId" UUID NOT NULL UNIQUE, "requestHash" TEXT NOT NULL,
  "solicitudId" INTEGER NOT NULL UNIQUE, "assessmentId" UUID NOT NULL UNIQUE,
  "documentHash" TEXT NOT NULL, "surnameHash" TEXT NOT NULL,
  "platform" TEXT NOT NULL CHECK ("platform" IN ('ANDROID','IPHONE')), "providerEnvironment" TEXT NOT NULL,
  "userId" INTEGER NOT NULL, "sellerId" INTEGER, "sedeId" INTEGER NOT NULL, "aliadoId" INTEGER,
  "actorUserId" INTEGER NOT NULL, "reason" TEXT NOT NULL CHECK (LENGTH(BTRIM("reason")) BETWEEN 10 AND 500),
  "riskAcknowledged" BOOLEAN NOT NULL CHECK ("riskAcknowledged"=TRUE),
  "policyVersion" INTEGER NOT NULL CHECK ("policyVersion">0), "policyRevisionId" UUID NOT NULL,
  "offer" JSONB NOT NULL CHECK (jsonb_typeof("offer")='object'),
  "providerStatus" TEXT NOT NULL CHECK ("providerStatus"='ACCEPTED'),
  "transactionCode" TEXT NOT NULL CHECK ("transactionCode"='07'), "historyCode" TEXT NOT NULL CHECK ("historyCode"='09'),
  "errorCode" TEXT NOT NULL CHECK ("errorCode"='NO_EVALUABLE_INFORMATION'),
  "expiresAt" TIMESTAMPTZ NOT NULL, "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP, "revokedAt" TIMESTAMPTZ,
  "claimedAt" TIMESTAMPTZ, "claimTokenHash" TEXT, "claimExpiresAt" TIMESTAMPTZ,
  "consumedAt" TIMESTAMPTZ, "creditId" INTEGER UNIQUE,
  CHECK (("consumedAt" IS NULL)=("creditId" IS NULL)),
  CHECK (("claimTokenHash" IS NULL)=("claimExpiresAt" IS NULL)),
  CHECK ("expiresAt">"createdAt")
);
CREATE INDEX IF NOT EXISTS "CreditRiskException_document_idx" ON "CreditRiskException" ("documentHash","providerEnvironment");
ALTER TABLE IF EXISTS "CreditoBorrador" ADD COLUMN IF NOT EXISTS "creditRiskExceptionId" UUID;
CREATE TABLE IF NOT EXISTS "CreditRiskExceptionAudit" (
  "id" BIGSERIAL PRIMARY KEY, "exceptionId" UUID NOT NULL,
  "action" TEXT NOT NULL CHECK ("action" IN ('AUTHORIZED','CLAIMED','RELEASED','CONSUMED','REVOKED')),
  "actorUserId" INTEGER, "solicitudId" INTEGER NOT NULL, "assessmentId" UUID NOT NULL,
  "documentHash" TEXT NOT NULL, "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "CreditRiskExceptionAudit_exception_idx" ON "CreditRiskExceptionAudit" ("exceptionId","id");
CREATE OR REPLACE FUNCTION "FinserProtectCreditRiskException"() RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Internal risk decisions cannot be deleted'; END IF;
  IF (to_jsonb(NEW)-ARRAY['claimedAt','claimTokenHash','claimExpiresAt','consumedAt','creditId','revokedAt','updatedAt']) IS DISTINCT FROM
     (to_jsonb(OLD)-ARRAY['claimedAt','claimTokenHash','claimExpiresAt','consumedAt','creditId','revokedAt','updatedAt']) THEN
    RAISE EXCEPTION 'Internal risk decision and terms are immutable';
  END IF;
  IF OLD."consumedAt" IS NOT NULL AND (NEW."consumedAt" IS DISTINCT FROM OLD."consumedAt" OR NEW."creditId" IS DISTINCT FROM OLD."creditId") THEN RAISE EXCEPTION 'Internal risk consumption is final'; END IF;
  IF OLD."revokedAt" IS NOT NULL AND NEW."revokedAt" IS DISTINCT FROM OLD."revokedAt" THEN RAISE EXCEPTION 'Internal risk revocation is final'; END IF;
  RETURN NEW;
END; $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "CreditRiskException_immutable_decision" ON "CreditRiskException";
CREATE TRIGGER "CreditRiskException_immutable_decision" BEFORE UPDATE OR DELETE ON "CreditRiskException" FOR EACH ROW EXECUTE FUNCTION "FinserProtectCreditRiskException"();
CREATE OR REPLACE FUNCTION "FinserRejectCreditRiskExceptionAuditMutation"() RETURNS TRIGGER AS $$ BEGIN RAISE EXCEPTION 'Internal risk audit is immutable'; END; $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "CreditRiskExceptionAudit_immutable" ON "CreditRiskExceptionAudit";
CREATE TRIGGER "CreditRiskExceptionAudit_immutable" BEFORE UPDATE OR DELETE ON "CreditRiskExceptionAudit" FOR EACH ROW EXECUTE FUNCTION "FinserRejectCreditRiskExceptionAuditMutation"();
-- END SINGLE CASE INTERNAL RISK EXCEPTION

-- BEGIN PERCENTAGE CONTROL
-- No backfill. The original reservation carries the report link even when
-- percentage tracking is off. No percentage trigger runs for those inquiries.
ALTER TABLE IF EXISTS "CreditoBorrador" ADD COLUMN IF NOT EXISTS "percentageContext" jsonb;
ALTER TABLE "DataCreditoAssessment"
  ADD COLUMN IF NOT EXISTS "percentageSolicitudId" integer,
  ADD COLUMN IF NOT EXISTS "percentageUnitPriceCop" numeric(14,2),
  ADD COLUMN IF NOT EXISTS "percentageTracked" boolean;
CREATE INDEX IF NOT EXISTS "DataCreditoAssessment_percentage_draft_idx"
  ON "DataCreditoAssessment" ("percentageSolicitudId") WHERE "percentageSolicitudId" IS NOT NULL;
-- Missing settings mean disabled, 100%, revision zero. No updates to historical drafts.
CREATE TABLE IF NOT EXISTS "DataCreditoPercentageControl" (
  "allyId" integer PRIMARY KEY REFERENCES "Aliado" ("id") ON DELETE RESTRICT,
  "enabled" boolean NOT NULL DEFAULT false,
  "queryPercentage" integer NOT NULL DEFAULT 100 CHECK ("queryPercentage" BETWEEN 0 AND 100),
  "version" integer NOT NULL CHECK ("version" > 0),
  "sequenceVersion" integer NOT NULL CHECK ("sequenceVersion" BETWEEN 0 AND "version"),
  "unitPriceCop" numeric(14,2) CHECK ("unitPriceCop" >= 0),
  "updatedByUserId" integer NOT NULL,
  "updatedAt" timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE IF NOT EXISTS "DataCreditoPercentageControlAudit" (
  "mutationId" uuid PRIMARY KEY,
  "allyId" integer NOT NULL REFERENCES "Aliado" ("id") ON DELETE RESTRICT,
  "actorUserId" integer NOT NULL,
  "version" integer NOT NULL,
  "previous" jsonb NOT NULL,
  "current" jsonb NOT NULL,
  "reason" text NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE ("allyId","version")
);
CREATE TABLE IF NOT EXISTS "DataCreditoPercentageSequence" (
  "allyId" integer NOT NULL REFERENCES "Aliado" ("id") ON DELETE RESTRICT,
  "sequenceVersion" integer NOT NULL,
  "position" bigint NOT NULL CHECK ("position" > 0),
  "createdAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
  "updatedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY ("allyId","sequenceVersion")
);
-- A snapshot belongs to one canonical request even before it becomes eligible.
CREATE TABLE IF NOT EXISTS "DataCreditoPercentageDecision" (
  "solicitudId" integer PRIMARY KEY,
  "allyId" integer NOT NULL REFERENCES "Aliado" ("id") ON DELETE RESTRICT,
  "sedeId" integer NOT NULL,
  "userId" integer NOT NULL,
  "sellerId" integer,
  "actorUserId" integer NOT NULL,
  "environment" text NOT NULL,
  "documentHash" text NOT NULL,
  "enabled" boolean NOT NULL,
  "queryPercentage" integer NOT NULL CHECK ("queryPercentage" BETWEEN 0 AND 100),
  "version" integer NOT NULL,
  "sequenceVersion" integer NOT NULL,
  "position" bigint,
  "decision" text NOT NULL DEFAULT 'WAITING' CHECK ("decision" IN ('WAITING','REUSED','BYPASS','QUERY','REJECT')),
  "reason" text,
  "result" text,
  "assessmentId" uuid,
  "unitPriceCop" numeric(14,2),
  "receivedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
  "decidedAt" timestamptz,
  CHECK (("decision" IN ('QUERY','REJECT')) = ("position" IS NOT NULL)),
  CHECK ("position" IS NULL OR ("position" > 0 AND "enabled")),
  CHECK ("decision" <> 'REJECT' OR ("assessmentId" IS NULL AND "result" IS NOT DISTINCT FROM 'RECHAZADO')),
  UNIQUE ("allyId","sequenceVersion","position")
);
ALTER TABLE "DataCreditoPercentageDecision"
  ADD COLUMN IF NOT EXISTS "retentionDays" integer NOT NULL DEFAULT 90 CHECK ("retentionDays" BETWEEN 15 AND 730);
-- A granted exception is kept separately from the original, immutable rejection.
ALTER TABLE "DataCreditoPercentageDecision"
  ADD COLUMN IF NOT EXISTS "authorizationSourceSolicitudId" integer;
CREATE TABLE IF NOT EXISTS "DataCreditoPercentageAuthorization" (
  "sourceSolicitudId" integer PRIMARY KEY,
  "mutationId" uuid NOT NULL UNIQUE,
  "allyId" integer NOT NULL,
  "environment" text NOT NULL,
  "documentHash" text NOT NULL,
  "actorUserId" integer NOT NULL,
  "reason" text NOT NULL CHECK (length("reason") BETWEEN 10 AND 500),
  "authorizedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
  "expiresAt" timestamptz NOT NULL,
  "retainedUntil" timestamptz NOT NULL,
  "targetSolicitudId" integer UNIQUE,
  "consumedAt" timestamptz,
  "assessmentId" uuid UNIQUE,
  CHECK ("expiresAt">"authorizedAt" AND "expiresAt"<="retainedUntil"),
  CHECK ("targetSolicitudId" IS NULL OR "targetSolicitudId"<>"sourceSolicitudId"),
  CHECK (("consumedAt" IS NULL)=("assessmentId" IS NULL)),
  CHECK ("consumedAt" IS NULL OR ("targetSolicitudId" IS NOT NULL AND "consumedAt"<"expiresAt"))
);
CREATE INDEX IF NOT EXISTS "DataCreditoPercentageAuthorization_retention_idx"
  ON "DataCreditoPercentageAuthorization" ("retainedUntil");
CREATE OR REPLACE FUNCTION "FinserProtectPercentageAuthorization"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE required_retention timestamptz;
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD."retainedUntil" <= CURRENT_TIMESTAMP THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'Percentage authorization still retained';
  END IF;
  IF (to_jsonb(NEW)-ARRAY['targetSolicitudId','consumedAt','assessmentId','retainedUntil'])
      IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['targetSolicitudId','consumedAt','assessmentId','retainedUntil'])
     OR (OLD."targetSolicitudId" IS NOT NULL AND NEW."targetSolicitudId" IS DISTINCT FROM OLD."targetSolicitudId")
     OR (OLD."consumedAt" IS NOT NULL AND (NEW."consumedAt" IS DISTINCT FROM OLD."consumedAt" OR NEW."assessmentId" IS DISTINCT FROM OLD."assessmentId"))
  THEN RAISE EXCEPTION 'Immutable percentage authorization'; END IF;
  -- Keep the authorization evidence for the retention period of the later
  -- request and its assessment. Only those two verified transitions can extend
  -- retention; they cannot extend the window in which a query is authorized.
  IF OLD."targetSolicitudId" IS NULL AND NEW."targetSolicitudId" IS NOT NULL THEN
    IF NEW."consumedAt" IS NOT NULL THEN RAISE EXCEPTION 'Percentage authorization must bind before consumption'; END IF;
    SELECT p."receivedAt"+make_interval(days=>p."retentionDays") INTO required_retention
    FROM "DataCreditoPercentageDecision" p
    WHERE p."solicitudId"=NEW."targetSolicitudId" AND p."authorizationSourceSolicitudId"=OLD."sourceSolicitudId"
      AND p."allyId"=OLD."allyId" AND p.environment=OLD.environment AND p."documentHash"=OLD."documentHash"
      AND p.decision='WAITING';
    IF required_retention IS NULL THEN RAISE EXCEPTION 'Percentage authorization target unavailable'; END IF;
  ELSIF OLD."consumedAt" IS NULL AND NEW."consumedAt" IS NOT NULL THEN
    SELECT a."retainedUntil" AT TIME ZONE 'UTC' INTO required_retention
    FROM "DataCreditoAssessment" a JOIN "DataCreditoPercentageDecision" p ON p."assessmentId"=a.id
    WHERE a.id=NEW."assessmentId" AND a."percentageSolicitudId"=OLD."targetSolicitudId" AND a."percentageTracked" IS TRUE
      AND a.status='PENDING' AND a."aliadoId"=OLD."allyId" AND a."providerEnvironment"=OLD.environment
      AND a."documentHash"=OLD."documentHash"
      AND p."solicitudId"=OLD."targetSolicitudId" AND p."authorizationSourceSolicitudId"=OLD."sourceSolicitudId"
      AND p.decision='BYPASS' AND p.reason='FINSER_INDIVIDUAL_AUTHORIZATION';
    IF required_retention IS NULL THEN RAISE EXCEPTION 'Percentage authorization assessment unavailable'; END IF;
  END IF;
  IF NEW."retainedUntil" IS DISTINCT FROM GREATEST(OLD."retainedUntil",required_retention) THEN
    RAISE EXCEPTION 'Immutable percentage authorization retention';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS "PercentageAuthorization_protect" ON "DataCreditoPercentageAuthorization";
CREATE TRIGGER "PercentageAuthorization_protect" BEFORE UPDATE OR DELETE ON "DataCreditoPercentageAuthorization"
  FOR EACH ROW EXECUTE FUNCTION "FinserProtectPercentageAuthorization"();
CREATE INDEX IF NOT EXISTS "DataCreditoPercentageDecision_report_idx"
  ON "DataCreditoPercentageDecision" ("allyId","environment","receivedAt");
CREATE INDEX IF NOT EXISTS "DataCreditoPercentageDecision_replay_idx"
  ON "DataCreditoPercentageDecision" ("allyId","environment","documentHash","decidedAt") WHERE "decision"='REJECT';

-- Keep evidence of separate explicitly authorized attempts after assessment retention.
CREATE TABLE IF NOT EXISTS "DataCreditoPercentageAttempt" (
  "assessmentId" uuid PRIMARY KEY,
  "solicitudId" integer NOT NULL REFERENCES "DataCreditoPercentageDecision" ("solicitudId"),
  "unitPriceCop" numeric(14,2),
  "reservedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
  "dispatchAt" timestamptz,
  "confirmedAt" timestamptz,
  "completedAt" timestamptz,
  "result" text NOT NULL DEFAULT 'PENDING',
  "reason" text
);
CREATE INDEX IF NOT EXISTS "DataCreditoPercentageAttempt_solicitud_idx"
  ON "DataCreditoPercentageAttempt" ("solicitudId");
CREATE UNIQUE INDEX IF NOT EXISTS "DataCreditoPercentageAttempt_pending_key"
  ON "DataCreditoPercentageAttempt" ("solicitudId") WHERE "result"='PENDING';

CREATE OR REPLACE FUNCTION "FinserProtectPercentageDecision"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'DataCreditoPercentageControlAudit' THEN
    RAISE EXCEPTION 'Immutable percentage audit';
  END IF;
  IF TG_OP='DELETE' THEN
    -- Only the expired cohort can be removed. Never shorten the replay window.
    IF OLD."assessmentId" IS NOT NULL THEN
      IF EXISTS (SELECT 1 FROM "DataCreditoAssessment" a WHERE a.id=OLD."assessmentId"
                 AND a."retainedUntil" >= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')) THEN
        RAISE EXCEPTION 'Percentage assessment still retained';
      END IF;
      IF EXISTS (SELECT 1 FROM "DataCreditoAssessment" a WHERE a.id=OLD."assessmentId") THEN
        RETURN OLD;
      END IF;
    END IF;
    IF COALESCE(OLD."decidedAt",OLD."receivedAt") + make_interval(days=>OLD."retentionDays") <= CURRENT_TIMESTAMP THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Percentage decision still retained';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['position','decision','reason','result','assessmentId','unitPriceCop','decidedAt'])
      IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['position','decision','reason','result','assessmentId','unitPriceCop','decidedAt'])
    OR (OLD."decision" <> 'WAITING' AND (to_jsonb(NEW) - ARRAY['result','assessmentId'])
        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['result','assessmentId']))
    OR (OLD."decision" = 'REJECT' AND NEW IS DISTINCT FROM OLD) THEN
    RAISE EXCEPTION 'Immutable percentage decision';
  END IF;
  IF NEW."authorizationSourceSolicitudId" IS NOT NULL AND
      (NEW.decision NOT IN ('WAITING','REUSED','BYPASS') OR
       (NEW.decision='BYPASS' AND NEW.reason IS DISTINCT FROM 'FINSER_INDIVIDUAL_AUTHORIZATION')) THEN
    RAISE EXCEPTION 'Individual authorization requires its own bypass';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS "PercentageControlAudit_protect" ON "DataCreditoPercentageControlAudit";
CREATE TRIGGER "PercentageControlAudit_protect" BEFORE UPDATE OR DELETE ON "DataCreditoPercentageControlAudit"
  FOR EACH ROW EXECUTE FUNCTION "FinserProtectPercentageDecision"();
DROP TRIGGER IF EXISTS "PercentageDecision_protect" ON "DataCreditoPercentageDecision";
CREATE TRIGGER "PercentageDecision_protect" BEFORE UPDATE OR DELETE ON "DataCreditoPercentageDecision"
  FOR EACH ROW EXECUTE FUNCTION "FinserProtectPercentageDecision"();

-- One reservation consumes the grant together with the original quota and
-- pending evaluation. A missing/expired/used grant prevents another attempt.
CREATE OR REPLACE FUNCTION "FinserConsumePercentageAuthorization"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE source_id integer; applied integer;
BEGIN
  SELECT p."authorizationSourceSolicitudId" INTO source_id
  FROM "DataCreditoPercentageDecision" p WHERE p."solicitudId"=NEW."solicitudId";
  IF source_id IS NULL THEN RETURN NEW; END IF;
  UPDATE "DataCreditoPercentageAuthorization" g
  SET "consumedAt"=clock_timestamp(), "assessmentId"=NEW."assessmentId",
    "retainedUntil"=GREATEST(g."retainedUntil",a."retainedUntil" AT TIME ZONE 'UTC')
  FROM "DataCreditoPercentageDecision" p JOIN "DataCreditoAssessment" a ON a.id=p."assessmentId"
  WHERE g."sourceSolicitudId"=source_id AND g."targetSolicitudId"=NEW."solicitudId"
    AND g."consumedAt" IS NULL AND g."expiresAt">clock_timestamp()
    AND p."solicitudId"=NEW."solicitudId" AND p."authorizationSourceSolicitudId"=source_id
    AND p."allyId"=g."allyId" AND p.environment=g.environment AND p."documentHash"=g."documentHash"
    AND p.decision='BYPASS' AND p.reason='FINSER_INDIVIDUAL_AUTHORIZATION'
    AND p."assessmentId"=NEW."assessmentId" AND a."documentHash"=g."documentHash"
    AND a."aliadoId"=g."allyId" AND a."providerEnvironment"=g.environment
    AND a."percentageSolicitudId"=g."targetSolicitudId" AND a."percentageTracked" IS TRUE AND a.status='PENDING';
  GET DIAGNOSTICS applied=ROW_COUNT;
  IF applied<>1 THEN RAISE EXCEPTION 'Percentage authorization unavailable'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS "PercentageAttempt_consume_authorization" ON "DataCreditoPercentageAttempt";
CREATE TRIGGER "PercentageAttempt_consume_authorization" BEFORE INSERT ON "DataCreditoPercentageAttempt"
  FOR EACH ROW EXECUTE FUNCTION "FinserConsumePercentageAuthorization"();

-- Covers normal completion, local compensation, failures and stale PENDING recovery atomically.
CREATE OR REPLACE FUNCTION "FinserFinishPercentageAttempt"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE draft_id integer;
BEGIN
  UPDATE "DataCreditoPercentageAttempt"
    SET "result"=NEW."status", "reason"=COALESCE(NEW."errorCode",NEW."offer"->>'decisionRule',NEW."status"),
        "completedAt"=clock_timestamp(),
        "confirmedAt"=CASE WHEN NEW."providerStatus"='ACCEPTED' AND NEW."transactionCode" IS NOT NULL
          THEN COALESCE("confirmedAt",clock_timestamp()) ELSE "confirmedAt" END
    WHERE "assessmentId"=NEW."id" AND "result"='PENDING'
    RETURNING "solicitudId" INTO draft_id;
  IF FOUND THEN
    UPDATE "DataCreditoPercentageDecision" SET "result"=NEW."status"
    WHERE "solicitudId"=draft_id AND "assessmentId"=NEW."id";
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS "PercentageAttempt_finish" ON "DataCreditoAssessment";
CREATE TRIGGER "PercentageAttempt_finish" AFTER UPDATE OF "status" ON "DataCreditoAssessment"
  FOR EACH ROW WHEN (OLD."percentageTracked" IS TRUE AND OLD."status"='PENDING' AND NEW."status"<>'PENDING')
  EXECUTE FUNCTION "FinserFinishPercentageAttempt"();
-- END PERCENTAGE CONTROL
-- BEGIN INDIVIDUAL EARLY REQUERY
-- One documented early inquiry per document/provider in any fifteen-day period.
-- The original provider result and reservation remain immutable evidence.
CREATE TABLE IF NOT EXISTS "DataCreditoEarlyRequeryAuthorization" (
  "assessmentId" uuid PRIMARY KEY,
  "mutationId" uuid NOT NULL UNIQUE,
  "documentHash" char(64) NOT NULL,
  "providerEnvironment" varchar(32) NOT NULL,
  "actorUserId" integer NOT NULL,
  "reason" text NOT NULL CHECK (length(btrim("reason")) BETWEEN 10 AND 300),
  "riskAcknowledged" boolean NOT NULL CHECK ("riskAcknowledged"),
  "authorizedAt" timestamp(3) NOT NULL,
  "originalExpiresAt" timestamp(3) NOT NULL,
  "expiresAt" timestamp(3) NOT NULL,
  "retainedUntil" timestamp(3) NOT NULL,
  "familyAssessmentIds" uuid[] NOT NULL,
  "targetSolicitudId" integer,
  "consumedAt" timestamp(3),
  "consumedSolicitudId" integer,
  "newAssessmentId" uuid UNIQUE,
  CHECK ("authorizedAt" < "expiresAt" AND "expiresAt" = "originalExpiresAt"
    AND "expiresAt" <= "authorizedAt" + interval '15 days' AND "retainedUntil" >= "authorizedAt" + interval '15 days'),
  CHECK ("assessmentId" = ANY("familyAssessmentIds")),
  CHECK (("consumedAt" IS NULL) = ("newAssessmentId" IS NULL)
    AND ("consumedAt" IS NULL) = ("consumedSolicitudId" IS NULL)),
  CHECK ("consumedAt" IS NULL OR ("consumedAt" >= "authorizedAt" AND "consumedAt" < "expiresAt"
    AND ("targetSolicitudId" IS NULL OR "consumedSolicitudId" = "targetSolicitudId")))
);
CREATE INDEX IF NOT EXISTS "DataCreditoEarlyRequeryAuthorization_document_idx"
  ON "DataCreditoEarlyRequeryAuthorization" ("documentHash", "providerEnvironment", "authorizedAt" DESC);
CREATE INDEX IF NOT EXISTS "DataCreditoEarlyRequeryAuthorization_retention_idx"
  ON "DataCreditoEarlyRequeryAuthorization" ("retainedUntil");

CREATE OR REPLACE FUNCTION "FinserProtectEarlyRequeryAuthorization"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE required_retention timestamp(3);
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."retainedUntil" <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'Early requery authorization still retained';
  END IF;
  IF TG_OP = 'INSERT' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('datacredito-document:' || NEW."providerEnvironment" || ':' || NEW."documentHash", 0));
    IF NEW."consumedAt" IS NOT NULL OR EXISTS (
      SELECT 1 FROM "DataCreditoEarlyRequeryAuthorization" a
      WHERE a."documentHash" = NEW."documentHash" AND a."providerEnvironment" = NEW."providerEnvironment"
        AND a."authorizedAt" > NEW."authorizedAt" - interval '15 days'
    ) THEN RAISE EXCEPTION 'Early requery authorization already exists'; END IF;
    IF NOT EXISTS (
      SELECT 1 FROM "DataCreditoAssessment" root
      WHERE root.id = NEW."assessmentId" AND root."reusedFromAssessmentId" IS NULL
        AND root."documentHash" = NEW."documentHash" AND root."providerEnvironment" = NEW."providerEnvironment"
        AND root."expiresAt" = NEW."originalExpiresAt" AND root."expiresAt" > NEW."authorizedAt"
        AND root."expiresAt" > (statement_timestamp() AT TIME ZONE 'UTC')
        AND root."retainedUntil" > NEW."authorizedAt" AND root."providerStatus" = 'ACCEPTED'
        AND ((root.status IN ('APROBADO','RECHAZADO') AND root."transactionCode" = '01'
          AND root."errorCode" IS NULL AND root.score IS NOT NULL AND root.decision = root.status AND root.offer IS NOT NULL)
          OR (root.status = 'NO_EVALUADO'
            AND ((root."errorCode" = 'NO_EVALUABLE_INFORMATION' AND (root."transactionCode" IS NULL OR root."transactionCode" IN ('-','TX-','01','07')))
              OR (root."errorCode" = 'POLICY_SCORE_BAND_UNCONFIGURED' AND root."transactionCode" = '01'))
            AND root.score IS NULL AND root.decision IS NULL AND root.offer IS NULL AND root."durationMs" >= 0))
    ) OR EXISTS (
      SELECT 1 FROM unnest(NEW."familyAssessmentIds") AS listed(id)
      WHERE NOT EXISTS (SELECT 1 FROM "DataCreditoAssessment" assessment WHERE assessment.id=listed.id
        AND COALESCE(assessment."reusedFromAssessmentId",assessment.id)=NEW."assessmentId")
    ) OR EXISTS (
      SELECT 1 FROM "DataCreditoAssessment" pending
      WHERE pending."documentHash"=NEW."documentHash" AND pending."providerEnvironment"=NEW."providerEnvironment" AND pending.status='PENDING'
    ) OR EXISTS (
      SELECT 1 FROM "DataCreditoAssessment" family
      WHERE COALESCE(family."reusedFromAssessmentId",family.id) = NEW."assessmentId"
        AND (NOT (family.id = ANY(NEW."familyAssessmentIds"))
          OR family."documentHash" IS DISTINCT FROM NEW."documentHash"
          OR family."providerEnvironment" IS DISTINCT FROM NEW."providerEnvironment"
          OR family.status = 'PENDING' OR family."claimedAt" IS NOT NULL OR family."claimTokenHash" IS NOT NULL
          OR family."claimExpiresAt" IS NOT NULL OR family."consumedAt" IS NOT NULL OR family."creditId" IS NOT NULL
          OR family."retainedUntil" > NEW."retainedUntil")
    ) THEN RAISE EXCEPTION 'Early requery source unavailable'; END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['consumedAt','consumedSolicitudId','newAssessmentId','retainedUntil'])
    IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['consumedAt','consumedSolicitudId','newAssessmentId','retainedUntil'])
    OR OLD."consumedAt" IS NOT NULL OR NEW."consumedAt" IS NULL
  THEN RAISE EXCEPTION 'Immutable early requery authorization'; END IF;
  SELECT assessment."retainedUntil" INTO required_retention
  FROM "DataCreditoAssessment" assessment JOIN "CreditoBorrador" draft ON draft.id=NEW."consumedSolicitudId"
    JOIN "Sede" sede ON sede.id=draft."sedeId"
  WHERE assessment.id = NEW."newAssessmentId" AND assessment.status='PENDING' AND assessment."reusedFromAssessmentId" IS NULL
    AND assessment."documentHash"=OLD."documentHash" AND assessment."providerEnvironment"=OLD."providerEnvironment"
    AND assessment."percentageSolicitudId"=draft.id AND assessment."createdAt">=OLD."authorizedAt"
    AND (OLD."targetSolicitudId" IS NULL OR OLD."targetSolicitudId"=draft.id)
    AND assessment."userId"=draft."usuarioId" AND assessment."sellerId" IS NOT DISTINCT FROM draft."vendedorId"
    AND assessment."sedeId"=draft."sedeId" AND assessment."aliadoId" IS NOT DISTINCT FROM sede."aliadoId"
    AND draft.estado='ABIERTO' AND draft."currentStep"=1 AND draft."creditoId" IS NULL
    AND draft."creditRiskExceptionId" IS NULL AND NULLIF(to_jsonb(draft)->>'manualSaleAuthorizationId','') IS NULL
    AND NULLIF(btrim(COALESCE(draft.imei,'')),'') IS NULL
    AND assessment.platform=UPPER(COALESCE(NULLIF(draft.plataforma,''),NULLIF(draft.payload->>'plataformaDispositivo','')))
    AND assessment."documentLast4"=RIGHT(regexp_replace(COALESCE(draft."clienteDocumento",''),'[^0-9]','','g'),4)
    AND draft."dataCreditoAssessmentId" IS NULL AND NULLIF(draft.payload->>'dataCreditoAssessmentId','') IS NULL
    AND COALESCE(draft."expiresAt",draft."createdAt"+interval '15 days') > CURRENT_TIMESTAMP;
  IF required_retention IS NULL OR NEW."retainedUntil" IS DISTINCT FROM GREATEST(OLD."retainedUntil", required_retention)
  THEN RAISE EXCEPTION 'Early requery reservation unavailable'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS "EarlyRequeryAuthorization_protect" ON "DataCreditoEarlyRequeryAuthorization";
CREATE TRIGGER "EarlyRequeryAuthorization_protect" BEFORE INSERT OR UPDATE OR DELETE ON "DataCreditoEarlyRequeryAuthorization"
  FOR EACH ROW EXECUTE FUNCTION "FinserProtectEarlyRequeryAuthorization"();

-- Also enforce the grant in the database when a compatible older client reserves.
CREATE OR REPLACE FUNCTION "FinserConsumeEarlyRequeryAuthorization"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE grant_row "DataCreditoEarlyRequeryAuthorization"%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('datacredito-document:' || NEW."providerEnvironment" || ':' || NEW."documentHash", 0));
  SELECT * INTO grant_row FROM "DataCreditoEarlyRequeryAuthorization" grant_record
    WHERE grant_record."documentHash"=NEW."documentHash" AND grant_record."providerEnvironment"=NEW."providerEnvironment"
      AND grant_record."consumedAt" IS NULL AND grant_record."expiresAt">(statement_timestamp() AT TIME ZONE 'UTC')
    ORDER BY grant_record."authorizedAt" DESC LIMIT 1 FOR UPDATE;
  IF FOUND THEN
    UPDATE "DataCreditoEarlyRequeryAuthorization"
    SET "consumedAt"=date_trunc('milliseconds',statement_timestamp() AT TIME ZONE 'UTC'), "consumedSolicitudId"=NEW."percentageSolicitudId", "newAssessmentId"=NEW.id,
      "retainedUntil"=GREATEST("retainedUntil",NEW."retainedUntil")
    WHERE "assessmentId"=grant_row."assessmentId";
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS "EarlyRequeryAuthorization_consume" ON "DataCreditoAssessment";
CREATE TRIGGER "EarlyRequeryAuthorization_consume" AFTER INSERT ON "DataCreditoAssessment"
  FOR EACH ROW WHEN (NEW.status='PENDING' AND NEW."reusedFromAssessmentId" IS NULL)
  EXECUTE FUNCTION "FinserConsumeEarlyRequeryAuthorization"();

-- Restore only the recorded family windows after the policy TTL backfill.
-- Do not manufacture evidence or sweep later paid inquiries into the family.
UPDATE "DataCreditoAssessment" family
SET "expiresAt"=LEAST(family."expiresAt",grant_record."authorizedAt")
FROM "DataCreditoEarlyRequeryAuthorization" grant_record
WHERE family.id=ANY(grant_record."familyAssessmentIds")
  AND COALESCE(family."reusedFromAssessmentId",family.id)=grant_record."assessmentId"
  AND family."documentHash"=grant_record."documentHash"
  AND family."providerEnvironment"=grant_record."providerEnvironment"
  AND family."expiresAt">grant_record."authorizedAt";
-- END INDIVIDUAL EARLY REQUERY
COMMIT;
