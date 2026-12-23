// Shared between the deployment installer and the development schema bootstrap.
export const solicitudWithdrawalSchemaStatements = [
  `ALTER TABLE public."CreditoBorrador"
      ADD COLUMN IF NOT EXISTS "identitySigningReachedAt" timestamptz,
      ADD COLUMN IF NOT EXISTS "withdrawalRequestedAt" timestamptz`,
  `CREATE TABLE IF NOT EXISTS public."SolicitudWithdrawalAudit" (
      "draftId" integer NOT NULL REFERENCES public."CreditoBorrador" ("id") ON DELETE RESTRICT,
      "action" text NOT NULL CHECK ("action" IN ('REQUESTED', 'WITHDRAWN')),
      "actorId" integer NOT NULL CHECK ("actorId" > 0),
      "reason" text NOT NULL CHECK (length(btrim("reason")) BETWEEN 1 AND 1000),
      "createdAt" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "aucoState" text NOT NULL,
      "billableConsumption" text NOT NULL CHECK ("billableConsumption" IN (
        'NO_KNOWN_CREATION', 'PROVIDER_PROCESS_EXISTS', 'PENDING_RECONCILIATION'
      )),
      "transactionId" bigint NOT NULL DEFAULT txid_current(),
      PRIMARY KEY ("draftId", "action")
    )`,
  `CREATE OR REPLACE FUNCTION public.reject_solicitud_withdrawal_audit_mutation() RETURNS trigger
    LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'SOLICITUD_DESISTIMIENTO_AUDITORIA_INMUTABLE' USING ERRCODE = '23514';
    END
    $$`,
  `CREATE OR REPLACE TRIGGER "SolicitudWithdrawalAudit_immutable"
    BEFORE UPDATE OR DELETE OR TRUNCATE ON public."SolicitudWithdrawalAudit"
    FOR EACH STATEMENT EXECUTE FUNCTION public.reject_solicitud_withdrawal_audit_mutation()`,
  `DO $$
    BEGIN
      IF to_regclass('public."AucoFactoryProcess"') IS NOT NULL THEN
        EXECUTE 'UPDATE public."CreditoBorrador" draft
          SET "identitySigningReachedAt" = process."updatedAt"
          FROM public."AucoFactoryProcess" process
          WHERE draft."id" = process."draftId"
            AND draft."identitySigningReachedAt" IS NULL
            AND draft."estado" = ''ABIERTO'' AND draft."creditoId" IS NULL
            AND COALESCE(draft."expiresAt", draft."createdAt" + INTERVAL ''15 days'') > CURRENT_TIMESTAMP
            AND process."state" <> ''READY''';
      END IF;
      IF to_regclass('public."FirmaSeguroProcess"') IS NOT NULL THEN
        EXECUTE 'UPDATE public."CreditoBorrador" draft
          SET "identitySigningReachedAt" = firma."firstObservedAt" AT TIME ZONE ''UTC''
          FROM (
            SELECT "draftId", min("createdAt") AS "firstObservedAt"
            FROM public."FirmaSeguroProcess"
            WHERE "draftId" IS NOT NULL
            GROUP BY "draftId"
          ) firma
          WHERE draft."id" = firma."draftId"
            AND draft."identitySigningReachedAt" IS NULL
            AND draft."estado" = ''ABIERTO'' AND draft."creditoId" IS NULL
            AND COALESCE(draft."expiresAt", draft."createdAt" + INTERVAL ''15 days'') > CURRENT_TIMESTAMP';
      END IF;
    END
    $$`,
  `UPDATE public."CreditoBorrador"
      SET "identitySigningReachedAt" = COALESCE("updatedAt", "createdAt")
      WHERE "identitySigningReachedAt" IS NULL AND "currentStep" >= 4
        AND "estado" = 'ABIERTO' AND "creditoId" IS NULL
        AND COALESCE("expiresAt", "createdAt" + INTERVAL '15 days') > CURRENT_TIMESTAMP`,
  `CREATE OR REPLACE FUNCTION public.protect_solicitud_withdrawal() RETURNS trigger
    LANGUAGE plpgsql AS $$
    DECLARE
      confirmed_rejection boolean := FALSE;
      auco_assigned boolean := FALSE;
      protected_transition boolean;
    BEGIN
      IF TG_OP = 'INSERT' THEN
        IF NEW."estado" = 'ABIERTO' AND NEW."creditoId" IS NULL AND NEW."currentStep" >= 4 THEN
          NEW."identitySigningReachedAt" := CURRENT_TIMESTAMP;
        END IF;
        RETURN NEW;
      END IF;

      protected_transition := OLD."identitySigningReachedAt" IS NOT NULL OR (
        OLD."estado" = 'ABIERTO' AND OLD."creditoId" IS NULL AND OLD."currentStep" >= 4
        AND COALESCE(OLD."expiresAt", OLD."createdAt" + INTERVAL '15 days') > CURRENT_TIMESTAMP
      );
      IF TG_OP = 'DELETE' THEN
        IF protected_transition THEN
          RAISE EXCEPTION 'SOLICITUD_DESISTIMIENTO_RESTRINGIDO' USING ERRCODE = '23514';
        END IF;
        RETURN OLD;
      END IF;

      -- Preserve the old lifecycle of archived rows and drafts already expired
      -- at rollout. A new open draft entering signing is protected permanently.
      protected_transition := protected_transition OR (
        OLD."estado" = 'ABIERTO' AND OLD."creditoId" IS NULL
        AND OLD."currentStep" < 4 AND NEW."currentStep" >= 4
      );
      IF OLD."identitySigningReachedAt" IS NOT NULL THEN
        NEW."identitySigningReachedAt" := OLD."identitySigningReachedAt";
      ELSIF protected_transition OR (
        NEW."estado" = 'ABIERTO' AND NEW."creditoId" IS NULL AND NEW."currentStep" >= 4
        AND COALESCE(NEW."expiresAt", NEW."createdAt" + INTERVAL '15 days') > CURRENT_TIMESTAMP
      ) THEN
        NEW."identitySigningReachedAt" := COALESCE(NEW."identitySigningReachedAt", CURRENT_TIMESTAMP);
      END IF;

      IF OLD."withdrawalRequestedAt" IS NOT NULL THEN
        NEW."withdrawalRequestedAt" := OLD."withdrawalRequestedAt";
      ELSIF NEW."withdrawalRequestedAt" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public."SolicitudWithdrawalAudit" audit
        WHERE audit."draftId" = OLD."id" AND audit."action" = 'REQUESTED'
          AND audit."transactionId" = txid_current()
          AND audit."createdAt" = NEW."withdrawalRequestedAt"
      ) THEN
        RAISE EXCEPTION 'SOLICITUD_DESISTIMIENTO_RESTRINGIDO' USING ERRCODE = '23514';
      END IF;

      IF protected_transition AND (
        NEW."estado" IS DISTINCT FROM OLD."estado" OR
        NEW."closedReason" IS DISTINCT FROM OLD."closedReason" OR
        NEW."closedAt" IS DISTINCT FROM OLD."closedAt" OR
        NEW."desistedByUserId" IS DISTINCT FROM OLD."desistedByUserId" OR
        NEW."desistedBySellerId" IS DISTINCT FROM OLD."desistedBySellerId" OR
        NEW."creditoId" IS DISTINCT FROM OLD."creditoId"
      ) THEN
        IF NEW."estado" = 'CERRADO' AND NEW."closedReason" = 'DESISTIDA'
          AND OLD."estado" = 'ABIERTO' AND OLD."creditoId" IS NULL
          AND NEW."creditoId" IS NULL AND NEW."desistedBySellerId" IS NULL
          AND EXISTS (
            SELECT 1 FROM public."SolicitudWithdrawalAudit" audit
            WHERE audit."draftId" = OLD."id" AND audit."action" = 'WITHDRAWN'
              AND audit."actorId" = NEW."desistedByUserId"
              AND audit."transactionId" = txid_current()
              AND audit."createdAt" = NEW."closedAt"
          ) THEN
          RETURN NEW;
        END IF;

        IF OLD."withdrawalRequestedAt" IS NULL AND NEW."withdrawalRequestedAt" IS NULL
          AND OLD."estado" = 'ABIERTO' AND NEW."estado" = 'CERRADO' AND OLD."creditoId" IS NULL THEN
          IF NEW."closedReason" = 'FINALIZADA' AND NEW."creditoId" IS NOT NULL THEN
            RETURN NEW;
          END IF;
          IF NEW."closedReason" = 'RECHAZADA' AND NEW."creditoId" IS NULL THEN
            IF to_regclass('public."AucoFactoryProcess"') IS NOT NULL THEN
              EXECUTE 'SELECT EXISTS (SELECT 1 FROM public."AucoFactoryProcess" p WHERE p."draftId" = $1)'
                INTO auco_assigned USING OLD."id";
            END IF;
            IF auco_assigned AND to_regclass('public."AucoWebhookInbox"') IS NOT NULL THEN
              EXECUTE 'SELECT EXISTS (
                SELECT 1 FROM public."AucoFactoryProcess" p
                WHERE p."draftId" = $1 AND p."state" = ''BLOCKED'' AND p."docHash" IS NULL
                  AND p.xmin = pg_current_xact_id()::xid
                  AND EXISTS (SELECT 1 FROM public."AucoWebhookInbox" w
                    WHERE w."processHash" = p."faceHash" AND w."kind" = ''veriface''
                      AND w."status" = ''INVALIDATED'' AND w."finished")
                  AND NOT EXISTS (SELECT 1 FROM public."AucoWebhookInbox" w
                    WHERE w."processHash" = p."faceHash" AND w."kind" = ''veriface''
                      AND w."status" IN (''APPROVED'', ''VALIDATED''))
              )' INTO confirmed_rejection USING OLD."id";
            END IF;
            IF NOT auco_assigned AND to_regclass('public."VeriffIdentityValidation"') IS NOT NULL
              AND NEW."payload"->'veriffRejectedAt' = to_jsonb(CURRENT_TIMESTAMP) THEN
              -- The legacy retry policy stamps the decision and its current
              -- provider attempt together when it closes the draft.
              EXECUTE 'SELECT EXISTS (
                SELECT 1 FROM (
                  SELECT * FROM public."VeriffIdentityValidation" v
                  WHERE v."draftId" = $1 ORDER BY v.id DESC LIMIT 1
                ) v
                WHERE v."creditoId" IS NULL
                  AND v."usuarioId" = $2 AND v."vendedorId" IS NOT DISTINCT FROM $3 AND v."sedeId" = $4
                  AND (
                    ($5->>''veriffStatus'' = ''DECLINED'' AND v."status" = ''DECLINED''
                      AND $5->>''veriffDeclinedAttempts'' SIMILAR TO ''[1-9][0-9]*'')
                    OR ($5->>''veriffStatus'' = ''IDENTITY_DOCUMENT_REJECTED''
                      AND $6::uuid IS NOT NULL AND v.id::text = $5->>''veriffValidationId''
                      AND $5->>''dataCreditoErrorCode'' = $5->>''veriffIdentityRejectionCode''
                      AND $5->>''veriffIdentityRejectionCode'' IN (
                        ''DATACREDITO_VERIFF_DOCUMENT_INVALID'', ''DATACREDITO_VERIFF_DOCUMENT_TYPE_INVALID'',
                        ''DATACREDITO_VERIFF_DOCUMENT_COUNTRY_INVALID'', ''DATACREDITO_VERIFF_DOCUMENT_MISMATCH''
                      )
                      AND (jsonb_typeof(v."decisionPayload") IN (''object'', ''array'')
                        OR jsonb_typeof(v."webhookPayload") IN (''object'', ''array'')))
                  )
              )' INTO confirmed_rejection
              USING OLD."id", OLD."usuarioId", OLD."vendedorId", OLD."sedeId",
                NEW."payload", NEW."dataCreditoAssessmentId";
            END IF;
            IF NOT confirmed_rejection AND NEW."dataCreditoStatus" = 'RECHAZADO'
              AND NEW."dataCreditoAssessmentId" IS NOT NULL
              AND to_regclass('public."DataCreditoAssessment"') IS NOT NULL THEN
              EXECUTE 'SELECT EXISTS (
                SELECT 1 FROM public."DataCreditoAssessment" a
                WHERE a."id" = $1 AND a."status" = ''RECHAZADO'' AND a."decision" = ''RECHAZADO''
                  AND a."userId" = $2 AND a."sellerId" IS NOT DISTINCT FROM $3 AND a."sedeId" = $4
              )' INTO confirmed_rejection
              USING NEW."dataCreditoAssessmentId", OLD."usuarioId", OLD."vendedorId", OLD."sedeId";
            END IF;
            IF confirmed_rejection THEN
              RETURN NEW;
            END IF;
          END IF;
        END IF;

        RAISE EXCEPTION 'SOLICITUD_DESISTIMIENTO_RESTRINGIDO' USING ERRCODE = '23514';
      END IF;

      IF OLD."withdrawalRequestedAt" IS NOT NULL
        AND (to_jsonb(NEW) - 'updatedAt') IS DISTINCT FROM (to_jsonb(OLD) - 'updatedAt')
        AND NOT (
          -- Scheduled retention may redact that context without altering the
          -- paused draft, its final state or its withdrawal audit.
          to_jsonb(OLD)->>'percentageContext' IS NOT NULL
          AND to_jsonb(NEW)->>'percentageContext' IS NULL
          AND (to_jsonb(NEW) - 'updatedAt' - 'percentageContext')
            IS NOT DISTINCT FROM (to_jsonb(OLD) - 'updatedAt' - 'percentageContext')
        ) THEN
        RAISE EXCEPTION 'SOLICITUD_DESISTIMIENTO_PENDIENTE' USING ERRCODE = '23514';
      END IF;

      RETURN NEW;
    END
    $$`,
  `CREATE OR REPLACE TRIGGER "CreditoBorrador_withdrawal_guard"
      BEFORE INSERT OR UPDATE OR DELETE ON public."CreditoBorrador"
      FOR EACH ROW EXECUTE FUNCTION public.protect_solicitud_withdrawal()`,
];
