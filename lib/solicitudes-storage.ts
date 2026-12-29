import { createHash } from "node:crypto";
import { assignNewDraft, aucoPhase } from "@/lib/auco/evidence";
import type { Prisma } from "@/app/generated/prisma/client";
import prisma from "@/lib/prisma";
import { solicitudWithdrawalSchemaStatements } from "@/scripts/solicitud-withdrawal-schema.mjs";
import { assertDocumentNotBlacklisted } from "@/lib/document-blacklist";
import { createCreditAuthorizationChecklist, readSignedCreditAuthorizationChecklist,
  type CreditAuthorizationChecklist } from "@/lib/credit-authorizations";
import {
  ensureSecondCreditAuthorizationSchema,
  getSecondCreditEligibility,
  normalizeSecondCreditDocument,
} from "@/lib/second-credit-authorization";
import {
  assertSolicitudBlacklistDocumentsLocked,
  collectSolicitudBlacklistDocuments,
} from "@/lib/solicitud-blacklist-locks";
import { bindPercentageAuthorization, capturePercentageSettings, findPercentageAuthorization, findPercentageRejection, readPercentageIntake, type PercentageIdentity } from "@/lib/datacredito/percentage-control-storage";
import { ensureDataCreditoSchema, getDataCreditoRetentionDays } from "@/lib/datacredito/storage";
import { activeRiskExceptionSql } from "@/lib/datacredito/risk-exception-display-sql";
import { activePaidCreditCaseSql } from "@/lib/datacredito/paid-credit-case-display-sql";
import { activeManualSaleAuthorizationSql } from "@/lib/datacredito/manual-sale-authorization-display-sql";
import {
  isFirmaSeguroFailedStatus,
  isFirmaSeguroSuccessfulStatus,
} from "@/lib/firmaseguro-status";
import {
  ensureFirmaSeguroSchema,
  lockSolicitudOperationMutation,
  SOLICITUD_OPERATION_LOCK_NAMESPACE,
} from "@/lib/firmaseguro-storage";
import {
  isOmittedSignedDraftAutosaveValue,
  mergeDeliveryEvidenceDraftPayload,
} from "@/lib/delivery-evidence-draft";
import { ensureVeriffSchema } from "@/lib/veriff-storage";
import { getUnresolvedDraftDispatch } from "@/lib/firmaseguro-draft-dispatch-ledger";
import { preserveAnalystDataCorrectionAutosave } from "@/lib/approval-request-correction-core";
import { preserveAnalystFinancialCorrectionAutosave } from "@/lib/approval-request-financial-correction-core";
import { preserveAnalystEvidenceCorrectionAutosave } from "@/lib/approval-request-evidence-correction-core";
import { hasCurrentContractImeiConfirmation, ImeiConfirmationError, preserveCreditImeiConfirmation } from "@/lib/credit-imei-confirmation";
import {
  SOLICITUD_FILTER_STATES,
  SOLICITUD_STATE_LABELS,
  SOLICITUD_WITHDRAWAL_REASON_MAX,
  canonicalSolicitudDocumentKey,
  canAuthorizeProtectedWithdrawal,
  canRequestProtectedSolicitudWithdrawal,
  canSeeSensitiveSolicitudData,
  getSolicitudActions,
  isSolicitudVisibleOnWall,
  isSolicitudImeiChangeBlocked,
  maskDocument,
  maskImei,
  resolveSolicitudDraftCanonicalIdentity,
  resolveSolicitudDeliveryStage,
  resolveSolicitudProcessStage,
  resolveSolicitudStage,
  selectCanonicalSolicitudesByDocument,
  SolicitudCanonicalMutationError,
  type ProtectedWithdrawalApprover,
  type SolicitudFilterState,
  type SolicitudFilters,
  type SolicitudOwnership,
  type SolicitudViewer,
  type SolicitudWithdrawalAuditEntry,
} from "@/lib/solicitudes";

import { aucoRequestJoin, hasAucoRequests } from "@/lib/auco/solicitud-state";

type Database = typeof prisma | Prisma.TransactionClient;

type SolicitudRow = {
  source: "DRAFT" | "CREDIT";
  entityId: number;
  numero: string;
  numeroCreditoVisible?: string | null;
  rawState: string;
  closedReason: string | null;
  currentStep: number | null;
  withdrawalProtected?: boolean;
  withdrawalPending?: boolean;
  usuarioId: number;
  vendedorId: number | null;
  sedeId: number;
  aliadoId: number | null;
  clienteNombre: string | null;
  clienteDocumento: string | null;
  imei: string | null;
  plataforma: string | null;
  createdAt: Date | string;
  canonicalCreditCreatedAt?: Date | string | null;
  operationAt: Date | string;
  finalizedAt: Date | string | null;
  updatedAt: Date | string;
  closedAt: Date | string | null;
  expiresAt: Date | string | null;
  usuarioNombre: string | null;
  vendedorNombre: string | null;
  sedeNombre: string | null;
  aliadoNombre: string | null;
  dataCreditoStatus: string | null;
  dataCreditoErrorCode: string | null;
  dataCreditoUpdatedAt: Date | string | null;
  creditRiskExceptionAuthorized?: boolean;
  creditRejectedCaseAuthorized?: boolean;
  manualSaleAuthorized?: boolean;
  manualSaleAuthorizationId?: string | null;
  dataCreditoAssessmentId?: string | null;
  aucoPhase: string | null;
  aucoHasDocument?: boolean;
  aucoUpdatedAt: Date | string | null;
  aucoCompletedAt: Date | string | null;
  veriffStatus: string | null;
  veriffUpdatedAt: Date | string | null;
  firmaStatus: string | null;
  firmaLastError: string | null;
  firmaUpdatedAt: Date | string | null;
  deliverableReady: boolean | null;
  hasDeliveryEvidence: boolean | null;
};

export type SaveSolicitudDraftInput = {
  verifiedDataCreditoFirstSurname?: string;
  id?: number | null;
  usuarioId: number;
  vendedorId: number | null;
  sedeId: number;
  currentStep: number;
  clienteNombre: string | null;
  clienteDocumento: string | null;
  clienteTelefono: string | null;
  imei: string | null;
  plataforma: string | null;
  dataCreditoAssessmentId?: string | null;
  payload: Record<string, unknown>;
  payloadScope?: "FULL" | "DELIVERY_EVIDENCE";
};

export type SolicitudListItem = ReturnType<typeof serializeSolicitudRow>;

export class ActiveSolicitudConflictError extends Error {
  readonly code = "SOLICITUD_ACTIVA_EXISTENTE";
  readonly status = 409;
  readonly resumeSolicitudId: number | null;

  constructor(
    message =
      "Ya existe una solicitud en proceso. El asesor titular debe retomarla o desistirla antes de iniciar otra.",
    resumeSolicitudId: number | null = null
  ) {
    super(message);
    this.name = "ActiveSolicitudConflictError";
    this.resumeSolicitudId =
      Number.isSafeInteger(resumeSolicitudId) && Number(resumeSolicitudId) > 0
        ? Number(resumeSolicitudId)
        : null;
  }
}

let solicitudSchemaPromise: Promise<void> | null = null;

function isUuid(value: unknown) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    String(value || "")
  );
}

function normalizeDigits(value: unknown) {
  return String(value || "").replace(/\D/g, "").slice(0, 40);
}

function isCompleteImei(value: unknown) {
  return /^\d{15}$/.test(normalizeDigits(value));
}

function normalizePlatform(value: unknown) {
  const platform = String(value || "").trim().toUpperCase();
  return platform === "ANDROID" || platform === "IPHONE" ? platform : null;
}

function normalizeDraftStep(value: unknown, fallback = 1) {
  const parsed = Math.trunc(Number(value));
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.max(1, Math.min(5, parsed));
}

function lockDigest(kind: "document" | "imei", value: string) {
  return createHash("sha256").update(`${kind}:${value}`).digest("hex");
}

function toIso(value: Date | string | null | undefined) {
  if (!value) return null;
  const parsed = value instanceof Date ? value : new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function latestIso(...values: Array<Date | string | null | undefined>) {
  const dates = values
    .map((value) => (value ? new Date(value) : null))
    .filter((value): value is Date => Boolean(value && !Number.isNaN(value.getTime())));
  if (!dates.length) return null;
  return new Date(Math.max(...dates.map((value) => value.getTime()))).toISOString();
}

export async function ensureSolicitudSchema() {
  if (!solicitudSchemaPromise) {
    solicitudSchemaPromise = (async () => {
      if (process.env.NODE_ENV === "production") {
        const rows = await prisma.$queryRawUnsafe<Array<{ columnName: string }>>(`
          SELECT column_name AS "columnName"
          FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'CreditoBorrador'
        `);
        const present = new Set(rows.map((row) => row.columnName));
        const required = [
          "id",
          "estado",
          "usuarioId",
          "vendedorId",
          "sedeId",
          "currentStep",
          "identitySigningReachedAt",
          "withdrawalRequestedAt",
          "clienteNombre",
          "clienteDocumento",
          "clienteTelefono",
          "imei",
          "plataforma",
          "dataCreditoAssessmentId",
          "dataCreditoStatus",
          "dataCreditoErrorCode",
          "creditoId",
          "closedReason",
          "payload",
          "createdAt",
          "updatedAt",
          "closedAt",
          "expiresAt",
          "desistedByUserId",
          "desistedBySellerId",
        ];
        if (required.some((column) => !present.has(column))) {
          throw new Error("SOLICITUD_SCHEMA_NOT_READY");
        }
        const policy = await prisma.$queryRawUnsafe<Array<{ ready: boolean }>>(`
          SELECT to_regclass('public."SolicitudWithdrawalAudit"') IS NOT NULL
            AND EXISTS (
              SELECT 1 FROM pg_trigger
              WHERE tgrelid = 'public."CreditoBorrador"'::regclass
                AND tgname = 'CreditoBorrador_withdrawal_guard' AND tgenabled IN ('O', 'A')
            ) AS ready
        `);
        if (!policy[0]?.ready) throw new Error("SOLICITUD_SCHEMA_NOT_READY");
        return;
      }

      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS "CreditoBorrador" (
          "id" SERIAL PRIMARY KEY,
          "estado" TEXT NOT NULL DEFAULT 'ABIERTO',
          "usuarioId" INTEGER NOT NULL,
          "vendedorId" INTEGER,
          "sedeId" INTEGER NOT NULL,
          "currentStep" INTEGER NOT NULL DEFAULT 1,
          "clienteNombre" TEXT,
          "clienteDocumento" TEXT,
          "clienteTelefono" TEXT,
          "imei" TEXT,
          "plataforma" TEXT,
          "dataCreditoAssessmentId" UUID,
          "creditRiskExceptionId" UUID,
          "dataCreditoStatus" TEXT,
          "dataCreditoErrorCode" TEXT,
          "creditoId" INTEGER,
          "closedReason" TEXT,
          "payload" JSONB NOT NULL DEFAULT '{}'::jsonb,
          "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          "closedAt" TIMESTAMPTZ,
          "expiresAt" TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '15 days'),
          "desistedByUserId" INTEGER,
          "desistedBySellerId" INTEGER
        )
      `);
      await prisma.$executeRawUnsafe(`
        ALTER TABLE "CreditoBorrador"
          ADD COLUMN IF NOT EXISTS "plataforma" TEXT,
          ADD COLUMN IF NOT EXISTS "percentageContext" JSONB,
          ADD COLUMN IF NOT EXISTS "dataCreditoAssessmentId" UUID,
          ADD COLUMN IF NOT EXISTS "creditRiskExceptionId" UUID,
          ADD COLUMN IF NOT EXISTS "dataCreditoStatus" TEXT,
          ADD COLUMN IF NOT EXISTS "dataCreditoErrorCode" TEXT,
          ADD COLUMN IF NOT EXISTS "creditoId" INTEGER,
          ADD COLUMN IF NOT EXISTS "closedReason" TEXT,
          ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS "desistedByUserId" INTEGER,
          ADD COLUMN IF NOT EXISTS "desistedBySellerId" INTEGER
      `);
      await prisma.$executeRawUnsafe(`
        UPDATE "CreditoBorrador"
        SET "expiresAt" = "createdAt" + INTERVAL '15 days'
        WHERE "estado" = 'ABIERTO' AND "expiresAt" IS NULL
      `);
      await prisma.$executeRawUnsafe(`
        UPDATE "CreditoBorrador"
        SET "dataCreditoAssessmentId" = COALESCE(
              "dataCreditoAssessmentId",
              CASE
                WHEN COALESCE("payload"->>'dataCreditoAssessmentId', '')
                  ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                THEN ("payload"->>'dataCreditoAssessmentId')::uuid
                ELSE NULL::uuid
              END
            ),
            "dataCreditoStatus" = COALESCE(
              NULLIF("dataCreditoStatus", ''),
              NULLIF("payload"->>'dataCreditoStatus', ''),
              CASE
                WHEN UPPER(COALESCE("payload"->>'solicitudOrigen', '')) = 'DATACREDITO'
                  OR NULLIF("payload"->>'dataCreditoAssessmentId', '') IS NOT NULL
                THEN 'PENDING'
                ELSE NULL
              END
            ),
            "dataCreditoErrorCode" = COALESCE(
              NULLIF("dataCreditoErrorCode", ''),
              NULLIF("payload"->>'dataCreditoErrorCode', '')
            )
        WHERE (
            "dataCreditoAssessmentId" IS NULL
            AND COALESCE("payload"->>'dataCreditoAssessmentId', '')
              ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          )
          OR (
            NULLIF("dataCreditoStatus", '') IS NULL
            AND (
              NULLIF("payload"->>'dataCreditoStatus', '') IS NOT NULL
              OR UPPER(COALESCE("payload"->>'solicitudOrigen', '')) = 'DATACREDITO'
              OR NULLIF("payload"->>'dataCreditoAssessmentId', '') IS NOT NULL
            )
          )
          OR (
            NULLIF("dataCreditoErrorCode", '') IS NULL
            AND NULLIF("payload"->>'dataCreditoErrorCode', '') IS NOT NULL
          )
      `);
      await prisma.$executeRawUnsafe(
        `CREATE INDEX IF NOT EXISTS "CreditoBorrador_expiresAt_idx" ON "CreditoBorrador" ("expiresAt")`
      );
      await prisma.$executeRawUnsafe(
        `CREATE INDEX IF NOT EXISTS "CreditoBorrador_assessment_idx" ON "CreditoBorrador" ("dataCreditoAssessmentId")`
      );
      await prisma.$executeRawUnsafe(
        `CREATE INDEX IF NOT EXISTS "CreditoBorrador_credito_idx" ON "CreditoBorrador" ("creditoId")`
      );
      await prisma.$executeRawUnsafe(`
        CREATE INDEX IF NOT EXISTS "CreditoBorrador_document_idx"
        ON "CreditoBorrador" ((regexp_replace(COALESCE("clienteDocumento", ''), '[^0-9]', '', 'g')))
      `);
      await prisma.$executeRawUnsafe(`
        CREATE INDEX IF NOT EXISTS "Credito_document_idx"
        ON "Credito" ((regexp_replace(COALESCE("clienteDocumento", ''), '[^0-9]', '', 'g')))
      `);
      await prisma.$executeRawUnsafe(`
        CREATE INDEX IF NOT EXISTS "CreditoBorrador_active_document_idx"
        ON "CreditoBorrador" ((regexp_replace(COALESCE("clienteDocumento", ''), '[^0-9]', '', 'g')))
        WHERE "estado" = 'ABIERTO'
      `);
      await prisma.$executeRawUnsafe(`
        CREATE INDEX IF NOT EXISTS "CreditoBorrador_active_imei_idx"
        ON "CreditoBorrador" ((regexp_replace(COALESCE("imei", ''), '[^0-9]', '', 'g')))
        WHERE "estado" = 'ABIERTO'
      `);
      await prisma.$transaction(async (transaction) => {
        await transaction.$executeRawUnsafe(
          `SELECT pg_advisory_xact_lock(hashtext('finserpay-solicitudes-schema'))`
        );
        for (const statement of solicitudWithdrawalSchemaStatements) {
          await transaction.$executeRawUnsafe(statement);
        }
      });
    })().catch((error) => {
      solicitudSchemaPromise = null;
      throw error;
    });
  }
  await solicitudSchemaPromise;
}

async function expireStaleWith(database: Database) {
  await database.$queryRawUnsafe<Array<{ id: number }>>(
    `
      WITH stale AS MATERIALIZED (
        SELECT "id"
        FROM "CreditoBorrador"
        WHERE "estado" = 'ABIERTO'
          AND "creditoId" IS NULL
          AND "identitySigningReachedAt" IS NULL
          AND "withdrawalRequestedAt" IS NULL
          AND COALESCE("expiresAt", "createdAt" + INTERVAL '15 days') <=
            CURRENT_TIMESTAMP
      ),
      lockable AS MATERIALIZED (
        SELECT stale."id"
        FROM stale
        WHERE pg_try_advisory_xact_lock($1::integer, stale."id")
      )
      UPDATE "CreditoBorrador" draft
      SET "estado" = 'CERRADO',
          "closedReason" = COALESCE(draft."closedReason", 'EXPIRADA_15_DIAS'),
          "closedAt" = COALESCE(draft."closedAt", CURRENT_TIMESTAMP),
          "updatedAt" = CURRENT_TIMESTAMP
      FROM lockable
      WHERE draft."id" = lockable."id"
        AND draft."estado" = 'ABIERTO'
        AND draft."creditoId" IS NULL
        AND draft."identitySigningReachedAt" IS NULL
        AND draft."withdrawalRequestedAt" IS NULL
        AND COALESCE(draft."expiresAt", draft."createdAt" + INTERVAL '15 days') <=
          CURRENT_TIMESTAMP
      RETURNING draft."id"
    `,
    SOLICITUD_OPERATION_LOCK_NAMESPACE
  );
}

export async function expireStaleSolicitudes() {
  await ensureSolicitudSchema();
  await expireStaleWith(prisma);
}

export type ActiveSolicitudCreditContext = {
  aucoAssigned?: boolean;
  withdrawalPending?: boolean;
  percentageRejected?: boolean;
  percentageControlled?: boolean;
  id: number;
  currentStep: number;
  usuarioId: number;
  vendedorId: number | null;
  sedeId: number;
  aliadoId: number | null;
  clienteDocumento: string | null;
  clientePrimerApellido: string | null;
  imei: string | null;
  plataforma: string | null;
  dataCreditoAssessmentId: string | null;
  dataCreditoErrorCode: string | null;
  creditRiskExceptionId: string | null;
  manualSaleAuthorizationId: string | null;
};

export async function getActiveSolicitudCreditContext(
  solicitudId: number,
  includeAdministrativeRejection = false,
  includeProvider = false
) {
  await ensureSolicitudSchema();
  if (includeAdministrativeRejection) await ensureDataCreditoSchema();
  await expireStaleSolicitudes();
  const stateCondition = includeAdministrativeRejection
    ? `(d."estado" = 'ABIERTO' OR (
        d."estado" = 'CERRADO' AND d."closedReason" = 'RECHAZADA'
        AND (EXISTS (SELECT 1 FROM "DataCreditoPercentageDecision" pct
          WHERE pct."solicitudId"=d.id AND pct.decision='REJECT' AND pct."allyId"=s."aliadoId"
            AND pct."sedeId"=d."sedeId" AND pct."userId"=d."usuarioId"
            AND pct."sellerId" IS NOT DISTINCT FROM d."vendedorId") OR EXISTS (
          SELECT 1 FROM "DataCreditoAdminAccessAudit" resolution
          WHERE resolution."assessmentId" = d."dataCreditoAssessmentId"
            AND resolution."action" = 'ADMIN_REJECT_NO_EVALUABLE'
            AND resolution."outcome" = 'REJECTED_BY_FINSER'
            AND resolution."metadata"->>'solicitudId' = d."id"::text
        ))
      ))`
    : `d."estado" = 'ABIERTO'`;
  const rows = await prisma.$queryRawUnsafe<ActiveSolicitudCreditContext[]>(
    `
      SELECT d."id", d."currentStep", d."usuarioId", d."vendedorId", d."sedeId",
        (d."withdrawalRequestedAt" IS NOT NULL) AS "withdrawalPending",
        COALESCE(d."percentageContext"->>'active'='true',false) AS "percentageControlled",
        (d."estado"='CERRADO' AND d."closedReason"='RECHAZADA' AND d."dataCreditoAssessmentId" IS NULL) AS "percentageRejected",
        s."aliadoId", d."clienteDocumento", d."imei",
        COALESCE(NULLIF(d."plataforma", ''), NULLIF(d."payload"->>'plataformaDispositivo', '')) AS "plataforma",
        NULLIF(d."payload"->>'clientePrimerApellido', '') AS "clientePrimerApellido",
        COALESCE(
          d."dataCreditoAssessmentId"::text,
          NULLIF(d."payload"->>'dataCreditoAssessmentId', '')
        ) AS "dataCreditoAssessmentId",
        NULLIF(d."payload"->>'dataCreditoErrorCode', '') AS "dataCreditoErrorCode",
        d."creditRiskExceptionId"::text AS "creditRiskExceptionId",
        d."manualSaleAuthorizationId"::text AS "manualSaleAuthorizationId"
      FROM "CreditoBorrador" d
      LEFT JOIN "Sede" s ON s."id" = d."sedeId"
      WHERE d."id" = $1
        AND ${stateCondition}
        AND (
          d."withdrawalRequestedAt" IS NOT NULL
          OR COALESCE(d."expiresAt", d."createdAt" + INTERVAL '15 days') > CURRENT_TIMESTAMP
        )
      LIMIT 1
    `,
    solicitudId
  );
  if (rows[0] && includeProvider) {
    const { isAucoAssigned } = await import("@/lib/auco/evidence");
    rows[0].aucoAssigned = await isAucoAssigned(solicitudId, prisma);
  }
  return rows[0] || null;
}

function sameOwner(
  row: { usuarioId: number; vendedorId: number | null; sedeId: number },
  input: { usuarioId: number; vendedorId: number | null; sedeId: number }
) {
  if (input.vendedorId) {
    return row.vendedorId === input.vendedorId && row.sedeId === input.sedeId;
  }
  return (
    row.vendedorId === null &&
    row.usuarioId === input.usuarioId &&
    row.sedeId === input.sedeId
  );
}

async function lockIdentity(database: Database, kind: "document" | "imei", value: string) {
  if (!value) return;
  await database.$executeRawUnsafe(
    `SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0::bigint))`,
    `solicitud:${lockDigest(kind, value)}`
  );
}

type ActiveDraftOwnerRow = {
  id: number;
  usuarioId: number;
  vendedorId: number | null;
  sedeId: number;
  currentStep?: number | null;
  createdAt?: Date | string | null;
  clienteDocumento: string | null;
  imei: string | null;
  plataforma?: string | null;
  dataCreditoAssessmentId?: string | null;
  payload?: Record<string, unknown> | null;
  materialized?: boolean;
  withdrawalPending?: boolean;
};

function compareActiveSolicitudDraftPriority(
  left: ActiveDraftOwnerRow,
  right: ActiveDraftOwnerRow
) {
  const leftStep = Math.max(1, Math.trunc(Number(left.currentStep) || 1));
  const rightStep = Math.max(1, Math.trunc(Number(right.currentStep) || 1));
  if (leftStep !== rightStep) return leftStep - rightStep;

  const leftCreatedAt = left.createdAt ? new Date(left.createdAt).getTime() : 0;
  const rightCreatedAt = right.createdAt ? new Date(right.createdAt).getTime() : 0;
  const leftTime = Number.isFinite(leftCreatedAt) ? leftCreatedAt : 0;
  const rightTime = Number.isFinite(rightCreatedAt) ? rightCreatedAt : 0;
  if (leftTime !== rightTime) return leftTime - rightTime;

  return left.id - right.id;
}

async function supersedeLowerPrioritySameOwnerDrafts(
  database: Database,
  targetId: number,
  document: string
) {
  if (!document) return 0;

  const eligibility = `
    target_draft."id" = $1
    AND target_draft."estado" = 'ABIERTO'
    AND target_draft."creditoId" IS NULL
    AND COALESCE(
      target_draft."expiresAt",
      target_draft."createdAt" + INTERVAL '15 days'
    ) > CURRENT_TIMESTAMP
    AND regexp_replace(
      COALESCE(target_draft."clienteDocumento", ''),
      '[^0-9]',
      '',
      'g'
    ) = $2::text
    AND (
      target_draft."dataCreditoAssessmentId" IS NOT NULL
      OR UPPER(COALESCE(target_draft."payload"->>'solicitudOrigen', '')) = 'DATACREDITO'
      OR NULLIF(target_draft."payload"->>'dataCreditoStatus', '') IS NOT NULL
      OR NULLIF(target_draft."payload"->>'dataCreditoAssessmentId', '') IS NOT NULL
    )
    AND duplicate_draft."id" <> target_draft."id"
    AND duplicate_draft."estado" = 'ABIERTO'
    AND duplicate_draft."creditoId" IS NULL
    AND duplicate_draft."currentStep" < 4
    AND duplicate_draft."identitySigningReachedAt" IS NULL
    AND COALESCE(
      duplicate_draft."expiresAt",
      duplicate_draft."createdAt" + INTERVAL '15 days'
    ) > CURRENT_TIMESTAMP
    AND regexp_replace(
      COALESCE(duplicate_draft."clienteDocumento", ''),
      '[^0-9]',
      '',
      'g'
    ) = $2::text
    AND duplicate_sede."id" = duplicate_draft."sedeId"
    AND target_sede."id" = target_draft."sedeId"
    AND duplicate_sede."aliadoId" = target_sede."aliadoId"
    AND (
      (
        target_draft."vendedorId" IS NOT NULL
        AND duplicate_draft."vendedorId" = target_draft."vendedorId"
      )
      OR (
        target_draft."vendedorId" IS NULL
        AND duplicate_draft."vendedorId" IS NULL
        AND duplicate_draft."usuarioId" = target_draft."usuarioId"
        AND duplicate_draft."sedeId" = target_draft."sedeId"
      )
    )
    AND (
      GREATEST(1, COALESCE(duplicate_draft."currentStep", 1))
        < GREATEST(1, COALESCE(target_draft."currentStep", 1))
      OR (
        GREATEST(1, COALESCE(duplicate_draft."currentStep", 1))
          = GREATEST(1, COALESCE(target_draft."currentStep", 1))
        AND (
          duplicate_draft."createdAt" < target_draft."createdAt"
          OR (
            duplicate_draft."createdAt" = target_draft."createdAt"
            AND duplicate_draft."id" < target_draft."id"
          )
        )
      )
    )
    AND (
      duplicate_draft."dataCreditoAssessmentId" IS NOT NULL
      OR UPPER(COALESCE(duplicate_draft."payload"->>'solicitudOrigen', '')) = 'DATACREDITO'
      OR NULLIF(duplicate_draft."payload"->>'dataCreditoStatus', '') IS NOT NULL
      OR NULLIF(duplicate_draft."payload"->>'dataCreditoAssessmentId', '') IS NOT NULL
    )
    AND NOT EXISTS (
      SELECT 1
      FROM "VeriffIdentityValidation" validation
      WHERE validation."draftId" = duplicate_draft."id"
        AND (
          COALESCE(UPPER(BTRIM(validation."status")), '') NOT IN (
            'ERROR',
            'ABANDONED',
            'EXPIRED',
            'PENDING'
          )
          OR validation."creditoId" IS NOT NULL
          OR NULLIF(BTRIM(validation."veriffSessionId"), '') IS NOT NULL
          OR NULLIF(BTRIM(validation."attemptId"), '') IS NOT NULL
          OR validation."createPayload" IS NOT NULL
          OR validation."mediaPayload" IS NOT NULL
          OR validation."submitPayload" IS NOT NULL
          OR validation."decisionPayload" IS NOT NULL
          OR validation."webhookPayload" IS NOT NULL
          OR validation."submittedAt" IS NOT NULL
          OR validation."decidedAt" IS NOT NULL
          OR NULLIF(BTRIM(validation."decision"), '') IS NOT NULL
          OR NULLIF(BTRIM(validation."code"), '') IS NOT NULL
          OR NULLIF(BTRIM(validation."reason"), '') IS NOT NULL
          OR NULLIF(BTRIM(validation."reasonCode"), '') IS NOT NULL
        )
    )
    AND NOT EXISTS (
      SELECT 1
      FROM "FirmaSeguroProcess" process
      WHERE process."draftId" = duplicate_draft."id"
    )
    ${await hasAucoRequests(database) ? `AND NOT EXISTS (
      SELECT 1 FROM public."AucoFactoryProcess" assigned
      WHERE assigned."draftId" = duplicate_draft."id" AND assigned."state" <> 'READY'
    )` : ""}
  `;
  const candidates = await database.$queryRawUnsafe<Array<{ id: number }>>(
    `
      SELECT duplicate_draft."id"
      FROM "CreditoBorrador" duplicate_draft,
        "CreditoBorrador" target_draft,
        "Sede" duplicate_sede,
        "Sede" target_sede
      WHERE ${eligibility}
      ORDER BY duplicate_draft."id" ASC
    `,
    targetId,
    document
  );

  let superseded = 0;
  for (const candidate of candidates) {
    const lock = await database.$queryRawUnsafe<Array<{ locked: boolean }>>(
      `SELECT pg_try_advisory_xact_lock($1::integer, $2::integer) AS "locked"`,
      SOLICITUD_OPERATION_LOCK_NAMESPACE,
      candidate.id
    );
    if (lock[0]?.locked !== true) continue;

    const rows = await database.$queryRawUnsafe<Array<{ id: number }>>(
      `
        UPDATE "CreditoBorrador" duplicate_draft
        SET "estado" = 'CERRADO',
            "closedReason" = 'DUPLICADA',
            "closedAt" = CURRENT_TIMESTAMP,
            "payload" = COALESCE(duplicate_draft."payload", '{}'::jsonb)
              || jsonb_build_object(
                'supersededBySolicitudId', target_draft."id",
                'supersededByUserId', target_draft."usuarioId",
                'supersededBySellerId', target_draft."vendedorId",
                'supersededReason', 'SAME_OWNER_LOWER_PRIORITY',
                'supersededAt', CURRENT_TIMESTAMP
              ),
            "updatedAt" = CURRENT_TIMESTAMP
        FROM "CreditoBorrador" target_draft,
          "Sede" duplicate_sede,
          "Sede" target_sede
        WHERE duplicate_draft."id" = $3::integer
          AND ${eligibility}
        RETURNING duplicate_draft."id"
      `,
      targetId,
      document,
      candidate.id
    );
    superseded += rows.length;
  }

  return superseded;
}

type FirmaSeguroDraftTermsRow = {
  processUuid: string;
  completedAt: Date | string | null;
  draftPayload: Record<string, unknown> | null;
  hasSignedDocument: boolean;
  lastError: string | null;
  status: string | null;
};

const FIRMASEGURO_SIGNED_DRAFT_FIELDS = [
  "clienteTipoDocumento",
  "clienteNombre",
  "clientePrimerNombre",
  "clientePrimerApellido",
  "clienteSegundoApellido",
  "clienteDocumento",
  "dataCreditoAssessmentId",
  "clienteTelefono",
  "clienteCorreo",
  "clienteDireccion",
  "clienteFechaNacimiento",
  "clienteDepartamento",
  "clienteCiudad",
  "equipoCatalogoId",
  "equipoMarca",
  "equipoModelo",
  "referenciaEquipo",
  "imei",
  "deviceUid",
  "plataformaDispositivo",
  "valorEquipoTotal",
  "cuotaInicial",
  "plazoMeses",
  "frecuenciaPago",
  "fechaPrimerPago",
] as const;

function comparableSignedDraftValue(value: unknown) {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

function preserveSignedAuthorizationChoices(
  payload: Record<string, unknown>,
  checklist: CreditAuthorizationChecklist | null,
  compare: boolean,
) {
  if (!checklist) {
    // No historical checklist can be inferred from a new browser autosave.
    delete payload.autorizacionesTitular;
    return;
  }
  if (compare && Object.prototype.hasOwnProperty.call(payload, "autorizacionesTitular")) {
    const incoming = createCreditAuthorizationChecklist(payload.autorizacionesTitular);
    if (!incoming || JSON.stringify(incoming.choices) !== JSON.stringify(checklist.choices)) {
      throw new SolicitudCanonicalMutationError("SOLICITUD_TERMINOS_FIRMADOS_INMUTABLE");
    }
  }
  payload.autorizacionesTitular = checklist.choices;
}

function imeiReissueSignedAt(
  processUuid: string,
  process: FirmaSeguroDraftTermsRow | null
) {
  if (
    !processUuid ||
    !process ||
    process.processUuid !== processUuid ||
    !process.hasSignedDocument ||
    !process.completedAt ||
    !isFirmaSeguroSuccessfulStatus(process.status)
  ) return null;
  const signedAt = new Date(process.completedAt).getTime();
  return Number.isFinite(signedAt) ? signedAt : null;
}

function assertFreshImeiReissueEvidence(
  incomingPayload: Record<string, unknown>,
  signedAt: number,
  now = Date.now()
) {
  for (const [imageField, capturedAtField] of [
    ["fotoEntregaDataUrl", "fotoEntregaCapturedAt"],
    ["fotoRemisionDataUrl", "fotoRemisionCapturedAt"],
  ] as const) {
    if (!String(incomingPayload[imageField] || "").trim()) continue;
    const capturedAt = incomingPayload[capturedAtField];
    if (
      typeof capturedAt !== "string" ||
      !/T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(capturedAt)
    ) {
      throw new SolicitudCanonicalMutationError("SOLICITUD_EVIDENCIA_IMEI_ANTERIOR");
    }
    const capturedAtMs = Date.parse(capturedAt);
    if (
      !Number.isFinite(capturedAtMs) ||
      capturedAtMs < signedAt ||
      capturedAtMs > now + 5 * 60_000
    ) {
      throw new SolicitudCanonicalMutationError("SOLICITUD_EVIDENCIA_IMEI_ANTERIOR");
    }
  }
}

async function assertNotArchivedImeiReissueEvidence(
  database: Prisma.TransactionClient,
  draftId: number,
  incomingPayload: Record<string, unknown>
) {
  const deliveryPhoto = String(incomingPayload.fotoEntregaDataUrl || "").trim();
  const remissionPhoto = String(incomingPayload.fotoRemisionDataUrl || "").trim();
  if (!deliveryPhoto && !remissionPhoto) return;
  const rows = await database.$queryRawUnsafe<Array<{ matchesArchived: boolean }>>(
    `
      SELECT EXISTS (
        SELECT 1 FROM "SolicitudImeiCorrectionAudit"
        WHERE "draftId" = $1 AND "eventType" = 'CORRECTED'
          AND (
            ($2::text <> '' AND "archivedEvidence"->'fields'->>'fotoEntregaDataUrl' = $2)
            OR ($3::text <> '' AND "archivedEvidence"->'fields'->>'fotoRemisionDataUrl' = $3)
          )
      ) AS "matchesArchived"
    `,
    draftId,
    deliveryPhoto,
    remissionPhoto
  );
  if (rows[0]?.matchesArchived) {
    throw new SolicitudCanonicalMutationError("SOLICITUD_EVIDENCIA_IMEI_ANTERIOR");
  }
}

function preservePendingImeiCorrectionAutosave(
  storedPayload: Record<string, unknown>,
  incomingPayload: Record<string, unknown>,
  correctionId: string
) {
  for (const field of FIRMASEGURO_SIGNED_DRAFT_FIELDS) {
    if (
      Object.prototype.hasOwnProperty.call(incomingPayload, field) &&
      !isOmittedSignedDraftAutosaveValue(incomingPayload[field]) &&
      comparableSignedDraftValue(incomingPayload[field]) !==
        comparableSignedDraftValue(storedPayload[field])
    ) {
      throw new SolicitudCanonicalMutationError("SOLICITUD_TERMINOS_FIRMADOS_INMUTABLE");
    }
  }

  // The signed source was archived by the audited IMEI correction. An autosave
  // from an older tab cannot restore its financial seal, folio or delivery
  // photos while the corrected contract is still waiting to be sent.
  const payload: Record<string, unknown> = {
    ...storedPayload,
    firmaSeguroCorrectionPending: true,
    firmaSeguroCorrectionId: correctionId,
    wizardStep: 4,
  };
  delete payload.financialTermsSeal;
  delete payload.firmaSeguroDraftFolio;
  return payload;
}

export async function lockSolicitudIdentityMutation(
  database: Prisma.TransactionClient,
  kind: "document" | "imei",
  value: string
) {
  return lockIdentity(database, kind, value);
}

export async function assertImeiNotReservedByActiveDeviceReplacement(
  database: Prisma.TransactionClient,
  value: string,
  conflictError: () => Error = () =>
    new ActiveSolicitudConflictError(
      "Este IMEI está reservado por un cambio de equipo en garantía."
    )
) {
  const imei = normalizeDigits(value);
  if (!imei) return;

  const rows = await database.$queryRawUnsafe<Array<{ id: string }>>(
    `
      SELECT replacement."id"::text AS "id"
      FROM "CreditDeviceReplacement" replacement
      WHERE replacement."newImei" = $1
        AND replacement."status" IN (
          'PENDING_ENROLLMENT',
          'ENROLLMENT_APPROVED'
        )
      LIMIT 1
    `,
    imei
  );
  if (rows[0]) throw conflictError();
}

async function lockSolicitudOperationsInOrder(
  database: Prisma.TransactionClient,
  ids: readonly number[]
) {
  const orderedIds = [...new Set(ids)]
    .filter((id) => Number.isSafeInteger(id) && id > 0)
    .sort((left, right) => left - right);
  for (const id of orderedIds) {
    await lockSolicitudOperationMutation(database, id);
  }
}

function firmaSeguroTermsAreLocked(row: FirmaSeguroDraftTermsRow | null) {
  if (!row) return false;
  if (
    row.completedAt ||
    row.hasSignedDocument ||
    isFirmaSeguroSuccessfulStatus(row.status)
  ) {
    return true;
  }
  if (String(row.lastError || "").trim() || isFirmaSeguroFailedStatus(row.status)) {
    return false;
  }
  return Boolean(String(row.status || "").trim());
}

type BlockingSolicitudIdentityRow = {
  source: "DRAFT" | "CREDIT";
  entityId: number;
  rawState: string;
  closedReason: string | null;
  clienteDocumento: string | null;
  createdAt: Date | string;
};

async function findBlockingSolicitudByDocument(
  database: Database,
  document: string,
  excludedDraftId?: number | null
) {
  if (!document) return null;
  // The central authorization and the active-credit ceiling use the same
  // balance calculation as final credit creation. Draft identity checks must
  // not reject an explicitly authorized second credit before reaching it.
  const eligibility = (await getSecondCreditEligibility(database, [document]))
    .get(normalizeSecondCreditDocument(document))!;
  const blockingCreditIds = eligibility.canCreate ? [] : eligibility.activeCreditIds;
  const rows = await database.$queryRawUnsafe<BlockingSolicitudIdentityRow[]>(
    `
      SELECT candidate.*
      FROM (
        SELECT 'DRAFT'::text AS "source", draft."id" AS "entityId",
          draft."estado" AS "rawState", draft."closedReason",
          draft."clienteDocumento", draft."createdAt"
        FROM "CreditoBorrador" draft
        WHERE regexp_replace(COALESCE(draft."clienteDocumento", ''), '[^0-9]', '', 'g') = $1
          AND ($2::integer IS NULL OR draft."id" <> $2)
          AND draft."creditoId" IS NULL
          AND (
            (draft."estado" = 'ABIERTO' AND draft."identitySigningReachedAt" IS NOT NULL)
            OR draft."dataCreditoAssessmentId" IS NOT NULL
            OR UPPER(COALESCE(draft."payload"->>'solicitudOrigen', '')) = 'DATACREDITO'
            OR NULLIF(draft."payload"->>'dataCreditoStatus', '') IS NOT NULL
            OR NULLIF(draft."payload"->>'dataCreditoAssessmentId', '') IS NOT NULL
          )
          AND NOT (
            draft."estado" = 'CERRADO'
            AND COALESCE(draft."closedReason", '') IN (
              'DESISTIDA', 'DESISTIDO', 'EXPIRADA_15_DIAS', 'EXPIRADA', 'DUPLICADA'
            )
          )
        UNION ALL
        SELECT 'CREDIT'::text AS "source", credit."id" AS "entityId",
          credit."estado" AS "rawState", NULL::text AS "closedReason",
          credit."clienteDocumento", credit."createdAt"
        FROM "Credito" credit
        WHERE credit."id" = ANY($3::integer[])
      ) candidate
      ORDER BY CASE WHEN candidate."source" = 'CREDIT' THEN 0 ELSE 1 END,
        candidate."createdAt" DESC,
        candidate."entityId" DESC
      LIMIT 1
    `,
    document,
    excludedDraftId || null,
    blockingCreditIds
  );
  return rows[0] || null;
}

function solicitudConflictFromBlocker(blocker: BlockingSolicitudIdentityRow) {
  return new ActiveSolicitudConflictError(
    blocker.source === "CREDIT"
      ? "Ya existe un crédito con saldo pendiente para esta cédula."
      : blocker.rawState !== "ABIERTO"
        ? "Ya existe una solicitud para esta cédula. La solicitud anterior debe quedar desistida antes de iniciar otra."
        : undefined
  );
}

async function findActiveByIdentity(
  database: Database,
  document: string,
  imei: string,
  excludedId?: number | null
) {
  const rows = await database.$queryRawUnsafe<ActiveDraftOwnerRow[]>(
    `
      SELECT "id", "usuarioId", "vendedorId", "sedeId", "currentStep", "createdAt",
        "clienteDocumento", "imei",
        ("withdrawalRequestedAt" IS NOT NULL) AS "withdrawalPending",
        "dataCreditoAssessmentId"::text AS "dataCreditoAssessmentId",
        "payload",
        (
          "dataCreditoAssessmentId" IS NOT NULL
          OR UPPER(COALESCE("payload"->>'solicitudOrigen', '')) = 'DATACREDITO'
          OR NULLIF("payload"->>'dataCreditoStatus', '') IS NOT NULL
          OR NULLIF("payload"->>'dataCreditoAssessmentId', '') IS NOT NULL
        ) AS "materialized"
      FROM "CreditoBorrador"
      WHERE "estado" = 'ABIERTO'
        AND (
          "identitySigningReachedAt" IS NOT NULL
          OR COALESCE("expiresAt", "createdAt" + INTERVAL '15 days') > CURRENT_TIMESTAMP
        )
        AND (
          "identitySigningReachedAt" IS NOT NULL OR "dataCreditoAssessmentId" IS NOT NULL
          OR UPPER(COALESCE("payload"->>'solicitudOrigen', '')) = 'DATACREDITO'
          OR NULLIF("payload"->>'dataCreditoStatus', '') IS NOT NULL
          OR NULLIF("payload"->>'dataCreditoAssessmentId', '') IS NOT NULL
        )
        AND ($3::integer IS NULL OR "id" <> $3)
        AND (
          ($1 <> '' AND regexp_replace(COALESCE("clienteDocumento", ''), '[^0-9]', '', 'g') = $1)
          OR ($2 <> '' AND regexp_replace(COALESCE("imei", ''), '[^0-9]', '', 'g') = $2)
        )
      ORDER BY GREATEST(1, COALESCE("currentStep", 1)) DESC,
        "createdAt" DESC,
        "id" DESC
      LIMIT 1
      FOR UPDATE
    `,
    document,
    imei,
    excludedId || null
  );
  return rows[0] || null;
}

export async function reserveSolicitudForIdentity(input: {
  percentageIdentity?: PercentageIdentity;
  solicitudId?: number | null;
  usuarioId: number;
  vendedorId: number | null;
  sedeId: number;
  clienteDocumento: string;
  clientePrimerApellido: string;
  imei?: string | null;
  plataforma?: string | null;
}) {
  await Promise.all([ensureSolicitudSchema(), ensureSecondCreditAuthorizationSchema()]);
  const document = normalizeDigits(input.clienteDocumento);
  const imei = normalizeDigits(input.imei);
  const platform = normalizePlatform(input.plataforma);
  if (document.length < 5) throw new Error("DOCUMENTO_SOLICITUD_INVALIDO");
  if (imei && !/^\d{15}$/.test(imei)) throw new Error("IMEI_SOLICITUD_INVALIDO");
  if (!platform) throw new Error("PLATAFORMA_SOLICITUD_INVALIDA");

  return prisma.$transaction(async (transaction) => {
    await assertDocumentNotBlacklisted(input.clienteDocumento, transaction);
    await lockIdentity(transaction, "document", document);
    if (imei) {
      await lockIdentity(transaction, "imei", imei);
      await assertImeiNotReservedByActiveDeviceReplacement(transaction, imei);
    }
    await expireStaleWith(transaction);

    // Check open drafts first. A concurrent rejection atomically replaces the
    // open blocker with a closed decision. Reading in reverse order can miss both.
    const blockingDraft = input.solicitudId ? null : await findBlockingSolicitudByDocument(transaction, document);
    let authorizationSourceSolicitudId: number | null = null;
    if (input.percentageIdentity) {
      const rejected = await findPercentageRejection(transaction, input.percentageIdentity);
      if (rejected) {
        authorizationSourceSolicitudId = await findPercentageAuthorization(transaction, input.percentageIdentity, rejected, input.solicitudId);
        if (!authorizationSourceSolicitudId) return { id: rejected, reused: true, percentageRejected: true };
      }
    }
    if (input.solicitudId) {
      const selected = await transaction.$queryRawUnsafe<ActiveDraftOwnerRow[]>(
        `
          SELECT "id", "usuarioId", "vendedorId", "sedeId",
            "clienteDocumento", "imei", "plataforma", "payload",
            ("withdrawalRequestedAt" IS NOT NULL) AS "withdrawalPending"
          FROM "CreditoBorrador"
          WHERE "id" = $1
            AND "estado" = 'ABIERTO'
            AND (
              "withdrawalRequestedAt" IS NOT NULL
              OR COALESCE("expiresAt", "createdAt" + INTERVAL '15 days') > CURRENT_TIMESTAMP
            )
            AND regexp_replace(COALESCE("clienteDocumento", ''), '[^0-9]', '', 'g') = $2
          LIMIT 1
          FOR UPDATE
        `,
        input.solicitudId,
        document
      );
      if (!selected[0] || !sameOwner(selected[0], input)) {
        throw new ActiveSolicitudConflictError();
      }
      if (selected[0].withdrawalPending) throw pendingWithdrawalConflict();
      const storedImei = normalizeDigits(selected[0].imei);
      const storedPlatform = normalizePlatform(selected[0].plataforma);
      if (imei && isCompleteImei(storedImei) && storedImei !== imei) {
        throw new ActiveSolicitudConflictError(
          "El IMEI no corresponde a la solicitud que estás retomando."
        );
      }
      if (storedPlatform && storedPlatform !== platform) {
        throw new ActiveSolicitudConflictError(
          "La plataforma no corresponde a la solicitud que estás retomando."
        );
      }
      const blocker = await findBlockingSolicitudByDocument(
        transaction,
        document,
        selected[0].id
      );
      if (blocker) throw solicitudConflictFromBlocker(blocker);
      if (imei) {
        const imeiBlocker = await findActiveByIdentity(
          transaction,
          "",
          imei,
          selected[0].id
        );
        if (imeiBlocker) {
          throw new ActiveSolicitudConflictError(
            "Ya existe una solicitud en proceso para este IMEI."
          );
        }
      }
      await transaction.$executeRawUnsafe(
        `
          UPDATE "CreditoBorrador"
          SET "plataforma" = $2,
              "imei" = COALESCE(NULLIF($3::text, ''), "imei"),
              "dataCreditoStatus" = COALESCE(
                NULLIF("dataCreditoStatus", ''),
                'PENDING'
              ),
              "payload" = COALESCE("payload", '{}'::jsonb)
                || jsonb_build_object('plataformaDispositivo', $2::text)
                || CASE
                  WHEN $3::text <> '' THEN jsonb_build_object(
                    'imei', $3::text,
                    'deviceUid', $3::text
                  )
                  ELSE '{}'::jsonb
                END,
              "updatedAt" = CURRENT_TIMESTAMP
          WHERE "id" = $1 AND "estado" = 'ABIERTO'
        `,
        selected[0].id,
        platform,
        imei
      );
      return { id: selected[0].id, reused: true };
    }

    if (blockingDraft) {
      throw solicitudConflictFromBlocker(blockingDraft);
    }
    if (imei) {
      const imeiBlocker = await findActiveByIdentity(transaction, "", imei);
      if (imeiBlocker) {
        throw new ActiveSolicitudConflictError(
          "Ya existe una solicitud en proceso para este IMEI."
        );
      }
    }

    const currentIntake = input.percentageIdentity
      ? await readPercentageIntake(transaction, input.percentageIdentity, getDataCreditoRetentionDays())
      : null;
    // An individually authorized draft is always tracked for evidence even if
    // the ordinary percentage policy was subsequently disabled or paused.
    const intake = currentIntake && authorizationSourceSolicitudId
      ? { ...currentIntake, active: true }
      : currentIntake;
    const rows = await transaction.$queryRawUnsafe<Array<{ id: number }>>(
      `
        INSERT INTO "CreditoBorrador" (
          "usuarioId", "vendedorId", "sedeId", "currentStep",
          "clienteDocumento", "imei", "plataforma", "dataCreditoStatus",
          "payload", "expiresAt", "updatedAt", "percentageContext"
        )
        VALUES ($1, $2, $3, 1, $4, NULLIF($5::text, ''), $6, 'PENDING', $7::jsonb, CURRENT_TIMESTAMP + INTERVAL '15 days', CURRENT_TIMESTAMP, $8::jsonb)
        RETURNING "id"
      `,
      input.usuarioId,
      input.vendedorId,
      input.sedeId,
      input.clienteDocumento.trim(),
      imei,
      platform,
      JSON.stringify({
        clienteDocumento: input.clienteDocumento.trim(),
        clientePrimerApellido: String(input.clientePrimerApellido || "")
          .replace(/[\u0000-\u001f\u007f]/g, " ")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 90),
        plataformaDispositivo: platform,
        ...(imei ? { imei, deviceUid: imei } : {}),
        solicitudOrigen: "DATACREDITO",
        dataCreditoStatus: "PENDING",
        dataCreditoErrorCode: null,
        dataCreditoUpdatedAt: new Date().toISOString(),
      }),
      intake ? JSON.stringify(intake) : null
    );
    if (!rows[0]) throw new Error("SOLICITUD_RESERVATION_FAILED");
    await assignNewDraft(transaction, rows[0].id);
    if (input.percentageIdentity && intake?.active) {
      await capturePercentageSettings(transaction, rows[0].id, input.percentageIdentity, intake, authorizationSourceSolicitudId);
      if (authorizationSourceSolicitudId) {
        await bindPercentageAuthorization(transaction, authorizationSourceSolicitudId, rows[0].id, input.percentageIdentity);
      }
    }
    return { id: rows[0].id, reused: false };
  });
}

export async function saveSolicitudDraft(input: SaveSolicitudDraftInput) {
  await Promise.all([ensureSolicitudSchema(), ensureFirmaSeguroSchema()]);
  const document = normalizeDigits(input.clienteDocumento);
  const imei = normalizeDigits(input.imei);
  const requestImeis = [
    imei,
    normalizeDigits(input.payload.imei),
    normalizeDigits(input.payload.deviceUid),
  ].filter(Boolean);
  if (new Set(requestImeis).size > 1) {
    throw new SolicitudCanonicalMutationError("SOLICITUD_IMEI_INMUTABLE");
  }
  const identityImei =
    requestImeis.find((candidate) => isCompleteImei(candidate)) || "";
  const assessmentId = isUuid(input.dataCreditoAssessmentId)
    ? String(input.dataCreditoAssessmentId)
    : null;

  return prisma.$transaction(async (transaction) => {
    let targetId = input.id || null;
    // Evidence-only autosaves omit the CC. Resolve it without row locks so all
    // paths acquire blacklist -> operation -> identity locks in the same order.
    const preliminaryRows = targetId
      ? await transaction.$queryRawUnsafe<Array<{
          id: number;
          usuarioId: number;
          vendedorId: number | null;
          sedeId: number;
          clienteDocumento: string | null;
          blacklistPayloadDocument: unknown;
        }>>(
          `SELECT "id", "usuarioId", "vendedorId", "sedeId", "clienteDocumento",
            "payload"->'clienteDocumento' AS "blacklistPayloadDocument"
           FROM "CreditoBorrador"
           WHERE "id" = $1 AND "estado" = 'ABIERTO'
             AND (
               "withdrawalRequestedAt" IS NOT NULL
               OR COALESCE("expiresAt", "createdAt" + INTERVAL '15 days') > CURRENT_TIMESTAMP
             )
           LIMIT 1`,
          targetId,
        )
      : [];
    const preliminary = preliminaryRows[0];
    if (targetId && (!preliminary || !sameOwner(preliminary, input))) {
      throw new Error("SOLICITUD_NO_AUTORIZADA");
    }
    const lockedBlacklistDocuments = new Set(collectSolicitudBlacklistDocuments(
      input.clienteDocumento,
      input.payload.clienteDocumento,
      preliminary?.clienteDocumento,
      preliminary?.blacklistPayloadDocument,
    ));
    for (const blacklistDocument of lockedBlacklistDocuments) {
      await assertDocumentNotBlacklisted(blacklistDocument, transaction);
    }
    const storedDocument = normalizeDigits(preliminary?.clienteDocumento);
    const documentToLock = document || storedDocument;
    if (targetId) {
      await lockSolicitudOperationMutation(transaction, targetId);
      if (await getUnresolvedDraftDispatch(targetId, transaction)) {
        throw new SolicitudCanonicalMutationError("SOLICITUD_ENVIO_FIRMA_PENDIENTE");
      }
    }
    if (documentToLock) {
      await lockIdentity(transaction, "document", documentToLock);
    }
    if (identityImei) await lockIdentity(transaction, "imei", identityImei);
    await expireStaleWith(transaction);

    let targetRow: ActiveDraftOwnerRow | null = null;
    let mustCheckIdentity = Boolean(document || identityImei);
    if (targetId) {
      const rows = await transaction.$queryRawUnsafe<ActiveDraftOwnerRow[]>(
        `
          SELECT "id", "usuarioId", "vendedorId", "sedeId", "currentStep", "createdAt",
            "clienteDocumento", "imei", "plataforma",
            ("withdrawalRequestedAt" IS NOT NULL) AS "withdrawalPending",
            "dataCreditoAssessmentId"::text AS "dataCreditoAssessmentId",
            "payload",
            (
              "dataCreditoAssessmentId" IS NOT NULL
              OR UPPER(COALESCE("payload"->>'solicitudOrigen', '')) = 'DATACREDITO'
              OR NULLIF("payload"->>'dataCreditoStatus', '') IS NOT NULL
              OR NULLIF("payload"->>'dataCreditoAssessmentId', '') IS NOT NULL
            ) AS "materialized"
          FROM "CreditoBorrador"
          WHERE "id" = $1 AND "estado" = 'ABIERTO'
            AND (
              "withdrawalRequestedAt" IS NOT NULL
              OR COALESCE("expiresAt", "createdAt" + INTERVAL '15 days') > CURRENT_TIMESTAMP
            )
          LIMIT 1 FOR UPDATE
        `,
        targetId
      );
      if (!rows[0] || !sameOwner(rows[0], input)) throw new Error("SOLICITUD_NO_AUTORIZADA");
      if (rows[0].withdrawalPending) throw pendingWithdrawalConflict();
      targetRow = rows[0];
      const targetDocument = normalizeDigits(rows[0].clienteDocumento);
      if (
        targetDocument &&
        targetDocument === documentToLock &&
        (!document || document === targetDocument)
      ) {
        await supersedeLowerPrioritySameOwnerDrafts(
          transaction,
          rows[0].id,
          targetDocument
        );
      }
      mustCheckIdentity = Boolean(
        (document && document !== normalizeDigits(rows[0].clienteDocumento)) ||
          (identityImei && identityImei !== normalizeDigits(rows[0].imei))
      );
    }

    if (mustCheckIdentity) {
      const conflicting = await findActiveByIdentity(
        transaction,
        documentToLock,
        identityImei,
        targetId
      );
      if (conflicting) {
        const targetDocument = normalizeDigits(targetRow?.clienteDocumento);
        const conflictingDocument = normalizeDigits(conflicting.clienteDocumento);
        if (
          conflictingDocument !== documentToLock &&
          identityImei &&
          normalizeDigits(conflicting.imei) === identityImei
        ) {
          throw new ActiveSolicitudConflictError(
            "Este IMEI está reservado en otra solicitud activa. Verifica el IMEI del equipo o solicita su liberación al administrador."
          );
        }
        const canResumeConflict = Boolean(
          targetId &&
            targetRow &&
            documentToLock &&
            targetDocument === documentToLock &&
            conflictingDocument === documentToLock &&
            sameOwner(conflicting, input) &&
            compareActiveSolicitudDraftPriority(conflicting, targetRow) > 0
        );
        if (!sameOwner(conflicting, input) || targetId) {
          throw new ActiveSolicitudConflictError(
            undefined,
            canResumeConflict ? conflicting.id : null
          );
        }
        if (conflicting.withdrawalPending) throw pendingWithdrawalConflict();
        // Client-corrected drafts must resume by id so the operation lock is
        // acquired before identity locks. This legacy no-id path cannot race
        // a signature dispatch or overwrite its exact payload snapshot.
        if (conflicting.payload?.firmaSeguroClientCorrectionPending === true ||
          conflicting.payload?.firmaSeguroClientCorrectionReissueProcessUuid) {
          throw new ActiveSolicitudConflictError(undefined, conflicting.id);
        }
        targetId = conflicting.id;
        targetRow = conflicting;
      }
    }

    const incomingAssessmentId =
      String(input.dataCreditoAssessmentId || "").trim() ||
      input.payload.dataCreditoAssessmentId;
    assertSolicitudBlacklistDocumentsLocked(
      lockedBlacklistDocuments,
      targetRow?.clienteDocumento,
      targetRow?.payload?.clienteDocumento,
    );
    const canonical = targetRow
      ? resolveSolicitudDraftCanonicalIdentity({
          materialized: Boolean(targetRow.materialized),
          storedDocument: targetRow.clienteDocumento,
          storedPayloadDocument: targetRow.payload?.clienteDocumento,
          storedPayloadFirstSurname:
            // An explicitly empty provider component must clear the surname
            // used to request the query; it is not a verified identity field.
            input.verifiedDataCreditoFirstSurname ?? targetRow.payload?.clientePrimerApellido,
          storedAssessmentId: targetRow.dataCreditoAssessmentId,
          storedPayloadAssessmentId: targetRow.payload?.dataCreditoAssessmentId,
          incomingDocument: input.clienteDocumento,
          incomingFirstSurname: input.payload.clientePrimerApellido,
          incomingAssessmentId,
          payload: input.payload,
        })
      : {
          clienteDocumento: input.clienteDocumento,
          dataCreditoAssessmentId: assessmentId,
          payload: input.payload,
        };
    const preserveAnalystCorrections = (payload: Record<string, unknown>) =>
      preserveAnalystDataCorrectionAutosave(targetRow?.payload || {},
        preserveAnalystFinancialCorrectionAutosave(targetRow?.payload || {},
          preserveAnalystEvidenceCorrectionAutosave(targetRow?.payload || {}, payload)));
    let canonicalPayload: Record<string, unknown> = preserveAnalystCorrections(canonical.payload);
    // If the identity changed since the preliminary read, retry rather than
    // taking a new blacklist lock after the operation/identity/row locks.
    assertSolicitudBlacklistDocumentsLocked(
      lockedBlacklistDocuments,
      canonical.clienteDocumento,
      canonical.payload.clienteDocumento,
    );
    const clientCorrectionPending = targetRow?.payload?.firmaSeguroClientCorrectionPending === true;
    const storedCorrectionId = String(
      targetRow?.payload?.firmaSeguroCorrectionId || ""
    ).trim();
    const storedReissueProcessUuid = String(
      targetRow?.payload?.firmaSeguroReissueProcessUuid || ""
    ).trim();
    const imeiCorrectionPending = Boolean(
      targetRow?.payload?.firmaSeguroCorrectionPending === true &&
      isUuid(storedCorrectionId)
    );
    // El estado de corrección pertenece exclusivamente al servidor. Una pestaña
    // anterior no puede reactivar un marcador ya cerrado por la nueva firma.
    delete canonicalPayload.firmaSeguroCorrectionPending;
    delete canonicalPayload.firmaSeguroCorrectionId;
    delete canonicalPayload.firmaSeguroReissueProcessUuid;
    delete canonicalPayload.firmaSeguroReissuedAt;
    if (storedReissueProcessUuid && targetRow?.payload) {
      // La versión de firma reemitida es autoritativa del servidor; ninguna
      // pestaña del navegador puede reemplazar su puntero ni su fecha.
      canonicalPayload.firmaSeguroReissueProcessUuid = storedReissueProcessUuid;
      canonicalPayload.firmaSeguroReissuedAt = targetRow.payload.firmaSeguroReissuedAt;
    }
    if (imeiCorrectionPending && targetRow?.payload) {
      // El IMEI nuevo y los términos del contrato corregido pertenecen a la
      // mutación central. El autosave únicamente puede repetirlos sin cambios.
      canonicalPayload = preservePendingImeiCorrectionAutosave(
        targetRow.payload, canonicalPayload, storedCorrectionId
      );
    }
    const storedIdentityCorrectionId = String(
      targetRow?.payload?.firmaSeguroIdentityCorrectionId || ""
    ).trim();
    const identityCorrectionPending = Boolean(
      targetRow?.payload?.firmaSeguroIdentityCorrectionPending === true &&
        isUuid(storedIdentityCorrectionId)
    );
    const identityCorrectionReissued = Boolean(
      targetRow?.payload?.firmaSeguroIdentityReissueProcessUuid
    );
    // Estos marcadores solo pueden provenir de la corrección central auditada.
    delete canonicalPayload.firmaSeguroIdentityCorrectionPending;
    delete canonicalPayload.firmaSeguroIdentityCorrectionId;
    delete canonicalPayload.firmaSeguroIdentityReissuedAt;
    delete canonicalPayload.firmaSeguroIdentityReissueProcessUuid;
    if ((identityCorrectionPending || identityCorrectionReissued) && targetRow?.payload) {
      if (identityCorrectionPending) {
        canonicalPayload.firmaSeguroIdentityCorrectionPending = true;
        canonicalPayload.firmaSeguroIdentityCorrectionId = storedIdentityCorrectionId;
        canonicalPayload.firmaSeguroCorrectionPending = true;
      }
      if (identityCorrectionReissued) {
        canonicalPayload.firmaSeguroIdentityReissuedAt = targetRow.payload.firmaSeguroIdentityReissuedAt;
        canonicalPayload.firmaSeguroIdentityReissueProcessUuid = targetRow.payload.firmaSeguroIdentityReissueProcessUuid;
      }
      const protectedFields = identityCorrectionPending
        ? FIRMASEGURO_SIGNED_DRAFT_FIELDS
        : ["clienteNombre", "clientePrimerNombre", "clientePrimerApellido", "clienteSegundoApellido",
          "clienteDocumento", "clienteTipoDocumento"] as const;
      for (const field of protectedFields) {
        const storedValue = targetRow.payload[field];
        if (
          Object.prototype.hasOwnProperty.call(canonicalPayload, field) &&
          !isOmittedSignedDraftAutosaveValue(canonicalPayload[field]) &&
          comparableSignedDraftValue(canonicalPayload[field]) !==
            comparableSignedDraftValue(storedValue)
        ) {
          throw new SolicitudCanonicalMutationError(
            "SOLICITUD_CORRECCION_IDENTIDAD_PENDIENTE"
          );
        }
        if (Object.prototype.hasOwnProperty.call(targetRow.payload, field)) {
          canonicalPayload[field] = storedValue;
        }
      }
      if (identityCorrectionPending) {
        if (targetRow.payload.firmaSeguroDraftFolio) {
          canonicalPayload.firmaSeguroDraftFolio = targetRow.payload.firmaSeguroDraftFolio;
        } else {
          delete canonicalPayload.firmaSeguroDraftFolio;
        }
        delete canonicalPayload.financialTermsSeal;
        for (const field of [
          "fotoRemisionDataUrl", "fotoRemisionCapturedAt", "fotoRemisionSource",
          "fotoEntregaDataUrl", "fotoEntregaCapturedAt", "fotoEntregaSource",
        ] as const) delete canonicalPayload[field];
      }
    }
    const storedFinancialCorrectionId = String(
      targetRow?.payload?.firmaSeguroFinancialCorrectionId || ""
    ).trim();
    const financialCorrectionPending = Boolean(
      targetRow?.payload?.firmaSeguroFinancialCorrectionPending === true &&
        isUuid(storedFinancialCorrectionId)
    );
    if (financialCorrectionPending && targetRow?.payload) {
      // La corrección central se confirma en una mutación privilegiada y
      // atómica. Hasta la nueva firma, ningún autosave (incluida una pestaña
      // antigua del asesor) puede cambiar los valores corregidos ni restaurar
      // la remisión anterior.
      for (const marker of [
        "firmaSeguroFinancialCorrectionPending",
        "firmaSeguroFinancialCorrectionId",
        "firmaSeguroFinancialCorrectionPreviousProcessUuid",
        "firmaSeguroFinancialCorrectionPreviousChecksum",
      ] as const) {
        if (Object.prototype.hasOwnProperty.call(targetRow.payload, marker)) {
          canonicalPayload[marker] = targetRow.payload[marker];
        }
      }
      for (const field of FIRMASEGURO_SIGNED_DRAFT_FIELDS) {
        const storedValue = targetRow.payload[field];
        if (
          Object.prototype.hasOwnProperty.call(canonicalPayload, field) &&
          !isOmittedSignedDraftAutosaveValue(canonicalPayload[field]) &&
          comparableSignedDraftValue(canonicalPayload[field]) !==
            comparableSignedDraftValue(storedValue)
        ) {
          throw new SolicitudCanonicalMutationError(
            "SOLICITUD_CORRECCION_FINANCIERA_PENDIENTE"
          );
        }
        if (Object.prototype.hasOwnProperty.call(targetRow.payload, field)) {
          canonicalPayload[field] = storedValue;
        }
      }
      for (const field of [
        "fotoRemisionDataUrl",
        "fotoRemisionCapturedAt",
        "fotoRemisionSource",
      ] as const) {
        delete canonicalPayload[field];
      }
    }
    if (targetRow?.payload && (clientCorrectionPending || identityCorrectionPending || financialCorrectionPending || imeiCorrectionPending)) {
      preserveSignedAuthorizationChoices(canonicalPayload,
        createCreditAuthorizationChecklist(targetRow.payload.autorizacionesTitular), false);
    }
    const firmaSeguroRows = targetId
      ? await transaction.$queryRawUnsafe<FirmaSeguroDraftTermsRow[]>(
          `
            SELECT "processUuid", "status", "completedAt",
              ("signedDocumentBase64" IS NOT NULL) AS "hasSignedDocument",
              "lastError", "draftPayload"
            FROM "FirmaSeguroProcess"
            WHERE "draftId" = $1
              AND "supersededAt" IS NULL
            ORDER BY "id" DESC
            LIMIT 1
          `,
          targetId
        )
      : [];
    const firmaSeguroTerms = firmaSeguroRows[0] || null;
    const aucoState = targetId ? await aucoPhase(targetId, transaction) : null;
    if (aucoState && (firmaSeguroTerms || (aucoState !== "SIGNED" &&
        (normalizeDraftStep(input.currentStep) >= 5 || input.payloadScope === "DELIVERY_EVIDENCE")))) {
      throw new SolicitudCanonicalMutationError("SOLICITUD_ENVIO_FIRMA_PENDIENTE");
    }
    if (aucoState && aucoState !== "READY" && targetRow) {
      if ((imei && imei !== targetRow.imei) || (document && document !== targetRow.clienteDocumento)) {
        throw new SolicitudCanonicalMutationError("SOLICITUD_TERMINOS_FIRMADOS_INMUTABLE");
      }
      // Late autosaves must not modify any fields submitted for identity or signature.
      canonicalPayload = { ...targetRow.payload };
    }
    const firmaSeguroTermsLocked = firmaSeguroTermsAreLocked(firmaSeguroTerms);
    const reissuedSignatureAt = imeiReissueSignedAt(
      storedReissueProcessUuid,
      firmaSeguroTerms
    );
    const imeiReissueAwaitingSignature = Boolean(
      storedReissueProcessUuid && reissuedSignatureAt === null
    );
    if (imeiReissueAwaitingSignature && (
      input.payloadScope === "DELIVERY_EVIDENCE" ||
      normalizeDraftStep(input.currentStep) >= 5 ||
      String(input.payload.fotoEntregaDataUrl || "").trim() ||
      String(input.payload.fotoRemisionDataUrl || "").trim()
    )) {
      throw new SolicitudCanonicalMutationError("SOLICITUD_FIRMA_IMEI_PENDIENTE");
    }
    if (storedReissueProcessUuid && reissuedSignatureAt !== null && targetId) {
      // Una pestaña que seguía abierta con la remisión del IMEI anterior no
      // puede volver a guardar esas fotos tras firmarse el nuevo contrato.
      assertFreshImeiReissueEvidence(input.payload, reissuedSignatureAt);
      await assertNotArchivedImeiReissueEvidence(transaction, targetId, input.payload);
    }
    const deliveryEvidenceScope = Boolean(
      targetRow &&
        !clientCorrectionPending &&
        !identityCorrectionPending &&
        !imeiReissueAwaitingSignature &&
        (firmaSeguroTermsLocked || aucoState === "SIGNED") &&
        (input.payloadScope === "DELIVERY_EVIDENCE" ||
          normalizeDraftStep(input.currentStep) >= 5)
    );
    if (deliveryEvidenceScope && targetRow) {
      // Una vez firmado el contrato, el último paso solo puede anexar las cinco
      // evidencias y su auditoría. El merge parte del payload autoritativo para
      // que valores derivados o catálogos cargados tarde no reescriban términos.
      canonicalPayload = mergeDeliveryEvidenceDraftPayload(
        targetRow.payload || {},
        input.payload
      );
    }
    if (firmaSeguroTermsLocked) {
      const signedPayload =
        firmaSeguroTerms?.draftPayload &&
        typeof firmaSeguroTerms.draftPayload === "object" &&
        !Array.isArray(firmaSeguroTerms.draftPayload)
          ? firmaSeguroTerms.draftPayload
          : {};
      for (const field of FIRMASEGURO_SIGNED_DRAFT_FIELDS) {
        if (!Object.prototype.hasOwnProperty.call(signedPayload, field)) continue;
        if (
          !deliveryEvidenceScope &&
          Object.prototype.hasOwnProperty.call(canonicalPayload, field) &&
          !isOmittedSignedDraftAutosaveValue(canonicalPayload[field]) &&
          comparableSignedDraftValue(canonicalPayload[field]) !==
            comparableSignedDraftValue(signedPayload[field])
        ) {
          throw new SolicitudCanonicalMutationError(
            "SOLICITUD_TERMINOS_FIRMADOS_INMUTABLE"
          );
        }
        canonicalPayload[field] = signedPayload[field];
      }
      const sealedChecklist = readSignedCreditAuthorizationChecklist(
        (signedPayload.financialTermsSeal as { snapshot?: { autorizacionesTitular?: unknown } } | null)?.snapshot?.autorizacionesTitular);
      preserveSignedAuthorizationChoices(canonicalPayload, sealedChecklist, !deliveryEvidenceScope);
    }
    const storedStep = normalizeDraftStep(targetRow?.currentStep);
    const storedPayloadStep = normalizeDraftStep(
      targetRow?.payload?.wizardStep,
      storedStep
    );
    const incomingStep = normalizeDraftStep(input.currentStep);
    const persistedStep = clientCorrectionPending || financialCorrectionPending || identityCorrectionPending || imeiCorrectionPending || imeiReissueAwaitingSignature
      ? 4
      : Math.max(storedStep, storedPayloadStep, incomingStep);
    const storedImei = normalizeDigits(targetRow?.imei);
    const storedIdentityImei = isCompleteImei(storedImei) ? storedImei : "";
    const payloadImei = normalizeDigits(canonicalPayload.imei);
    const payloadDeviceUid = normalizeDigits(canonicalPayload.deviceUid);
    const incomingImeis = [imei, payloadImei, payloadDeviceUid].filter(Boolean);
    const incomingCompleteImei =
      incomingImeis.find((candidate) => isCompleteImei(candidate)) || "";
    const imeiChanged = Boolean(
      storedIdentityImei && incomingCompleteImei &&
      incomingCompleteImei !== storedIdentityImei
    );
    let signatureStarted = false;
    if (imeiChanged && targetId) {
      // The operation lock above serializes this decision with dispatch
      // reservation. Check all historical processes, including superseded
      // attempts, so a failed or reissued signature cannot unlock the IMEI.
      const processRows = await transaction.$queryRawUnsafe<Array<{
        started: boolean;
        dispatchTablePresent: boolean;
      }>>(
        `SELECT
          EXISTS (SELECT 1 FROM "FirmaSeguroProcess" WHERE "draftId" = $1) AS "started",
          to_regclass('public."FirmaSeguroDraftDispatch"') IS NOT NULL AS "dispatchTablePresent"`,
        targetId,
      );
      signatureStarted = processRows[0]?.started === true;
      if (!signatureStarted && processRows[0]?.dispatchTablePresent) {
        const dispatchRows = await transaction.$queryRawUnsafe<Array<{ started: boolean }>>(
          `SELECT EXISTS (
            SELECT 1 FROM "FirmaSeguroDraftDispatch" WHERE "draftId" = $1
          ) AS "started"`,
          targetId,
        );
        signatureStarted = dispatchRows[0]?.started === true;
      }
    }
    if (
      new Set(incomingImeis).size > 1 ||
      isSolicitudImeiChangeBlocked({
        storedImei: storedIdentityImei,
        incomingImeis,
        signatureStarted,
      })
    ) {
      throw new SolicitudCanonicalMutationError("SOLICITUD_IMEI_INMUTABLE");
    }
    const canonicalVeriffRows = targetId
      ? await transaction.$queryRawUnsafe<Array<{ id: number }>>(
          `
            SELECT validation."id"
            FROM "VeriffIdentityValidation" validation
            WHERE validation."draftId" = $1
            ORDER BY validation."id" DESC
            LIMIT 1
          `,
          targetId
        )
      : [];
    const latestVeriffValidationId = Number(canonicalVeriffRows[0]?.id || 0);
    const canonicalVeriffValidationId =
      Number.isInteger(latestVeriffValidationId) &&
      latestVeriffValidationId > 0
        ? latestVeriffValidationId
        : null;
    const canonicalPlatform =
      normalizePlatform(targetRow?.plataforma) ||
      normalizePlatform(input.plataforma);
    const canonicalImei =
      (signatureStarted ? storedIdentityImei : "") ||
      incomingCompleteImei ||
      storedIdentityImei;
    canonicalPayload = preserveCreditImeiConfirmation(targetRow?.payload, canonicalPayload, canonicalImei);
    const imeiConfirmationReady = hasCurrentContractImeiConfirmation({
      imei: canonicalImei, payload: canonicalPayload, currentProcess: firmaSeguroTerms,
    });
    if (incomingStep >= 3 && !imeiConfirmationReady) {
      throw new ImeiConfirmationError("IMEI_CONFIRMATION_REQUIRED", "Confirma nuevamente los 15 dígitos del IMEI en Equipo y plan antes de continuar.");
    }
    const imeiVerifiedStep = imeiConfirmationReady ? persistedStep : Math.min(persistedStep, 2);
    if (canonicalImei) {
      if (canonicalImei !== imei) {
        await lockIdentity(transaction, "imei", canonicalImei);
      }
      await assertImeiNotReservedByActiveDeviceReplacement(
        transaction,
        canonicalImei
      );
    }
    const persistedPayload: Record<string, unknown> = preserveAnalystCorrections({
      ...canonicalPayload,
      wizardStep: imeiVerifiedStep,
      veriffValidationId: canonicalVeriffValidationId,
      ...(canonicalImei
        ? { imei: canonicalImei, deviceUid: canonicalImei }
        : {}),
      ...(canonicalPlatform
        ? { plataformaDispositivo: canonicalPlatform }
        : {}),
    });
    const payloadJson = JSON.stringify(persistedPayload);
    assertSolicitudBlacklistDocumentsLocked(
      lockedBlacklistDocuments,
      persistedPayload.clienteDocumento,
    );
    if (targetId) {
      const updated = await transaction.$queryRawUnsafe<Array<{ id: number }>>(
        `
          UPDATE "CreditoBorrador"
          SET "currentStep" = CASE
                WHEN $11::boolean THEN $2
                WHEN $10::boolean THEN 4
                ELSE GREATEST("currentStep", $2)
              END,
              "clienteNombre" = $3,
              "clienteDocumento" = COALESCE(
                NULLIF($4::text, ''), "clienteDocumento"
              ),
              "clienteTelefono" = $5,
              "imei" = CASE
                WHEN NULLIF($6::text, '') IS NOT NULL THEN $6::text
                WHEN regexp_replace(COALESCE("imei", ''), '[^0-9]', '', 'g')
                  ~ '^[0-9]{15}$' THEN "imei"
                ELSE NULL
              END,
              "plataforma" = COALESCE("plataforma", $7),
              "dataCreditoAssessmentId" = COALESCE($8::uuid, "dataCreditoAssessmentId"),
              "payload" = $9::jsonb,
              "updatedAt" = CURRENT_TIMESTAMP
          WHERE "id" = $1 AND "estado" = 'ABIERTO'
          RETURNING "id"
        `,
        targetId,
        imeiVerifiedStep,
        String(persistedPayload.clienteNombre || input.clienteNombre || "").trim() ||
          null,
        canonical.clienteDocumento,
        String(persistedPayload.clienteTelefono || input.clienteTelefono || "").trim() ||
          null,
        canonicalImei,
        normalizePlatform(input.plataforma),
        canonical.dataCreditoAssessmentId,
        payloadJson,
        clientCorrectionPending || financialCorrectionPending || identityCorrectionPending || imeiCorrectionPending || imeiReissueAwaitingSignature,
        !imeiConfirmationReady,
      );
      if (!updated[0]) throw new Error("SOLICITUD_NO_DISPONIBLE");
      return { id: updated[0].id, created: false };
    }

    // A draft is materialized only when DataCredito reserves the identity.
    // Autosave may update that canonical row (by id or by the same document),
    // but it must never create anonymous/pre-consultation wall entries.
    throw new Error("SOLICITUD_REQUIERE_CONSULTA_DATACREDITO");
  });
}

export class SolicitudDataCreditoLinkError extends Error {
  readonly code = "SOLICITUD_DATACREDITO_NO_VINCULADA";
  readonly status = 409;

  constructor() {
    super(
      "La consulta terminó, pero la solicitud ya no estaba abierta o vigente para vincular el resultado. No se ejecutó una nueva consulta."
    );
    this.name = "SolicitudDataCreditoLinkError";
  }
}

export async function attachDataCreditoToSolicitud(input: {
  percentageControlled: boolean;
  solicitudId: number;
  assessmentId: string;
  status: string;
  errorCode?: string | null;
  plataforma?: string | null;
  clientePrimerApellido?: string | null;
}) {
  if (!isUuid(input.assessmentId)) throw new SolicitudDataCreditoLinkError();
  await ensureSolicitudSchema();
  const status = String(input.status || "PENDING")
    .trim()
    .toUpperCase()
    .slice(0, 40);
  const errorCode = input.errorCode
    ? String(input.errorCode).trim().toUpperCase().slice(0, 80)
    : null;
  const rejected = status === "RECHAZADO";
  const updateDraft = `
      UPDATE "CreditoBorrador"
      SET "dataCreditoAssessmentId" = $2::uuid,
          "plataforma" = COALESCE("plataforma", $3),
          "dataCreditoStatus" = $5::text,
          "dataCreditoErrorCode" = $6::text,
          "payload" = COALESCE("payload", '{}'::jsonb) || jsonb_build_object(
            'solicitudOrigen', 'DATACREDITO',
            'dataCreditoAssessmentId', $2::text,
            'dataCreditoStatus', $5::text,
            'dataCreditoErrorCode', $6::text,
            'dataCreditoUpdatedAt', CURRENT_TIMESTAMP
          ) || CASE
            WHEN NULLIF($7::text, '') IS NOT NULL THEN
              jsonb_build_object('clientePrimerApellido', $7::text)
            ELSE '{}'::jsonb
          END,
          "estado" = CASE WHEN $4::boolean THEN 'CERRADO' ELSE "estado" END,
          "closedReason" = CASE WHEN $4::boolean THEN 'RECHAZADA' ELSE "closedReason" END,
          "closedAt" = CASE WHEN $4::boolean THEN CURRENT_TIMESTAMP ELSE "closedAt" END,
          "updatedAt" = CURRENT_TIMESTAMP
      WHERE "id" = $1
        AND "estado" = 'ABIERTO'
        AND "creditoId" IS NULL
        AND COALESCE("expiresAt", "createdAt" + INTERVAL '15 days') >
          CURRENT_TIMESTAMP
      RETURNING "id"
    `;
  const rows = await prisma.$queryRawUnsafe<Array<{ id: number }>>(
    input.percentageControlled ? `
      WITH attached AS (${updateDraft}), reused AS (
        UPDATE "DataCreditoPercentageDecision" SET
          decision=CASE WHEN decision='WAITING' THEN 'REUSED' ELSE decision END,
          reason=CASE WHEN decision='WAITING' THEN 'VALID_ASSESSMENT' ELSE reason END,
          "decidedAt"=COALESCE("decidedAt",clock_timestamp()),
          result=$5::text,"assessmentId"=$2::uuid
        WHERE "solicitudId" IN (SELECT id FROM attached)
          AND decision<>'REJECT' AND $5::text IN ('APROBADO','RECHAZADO')
      ) SELECT id FROM attached
    ` : updateDraft,
    input.solicitudId,
    input.assessmentId,
    normalizePlatform(input.plataforma),
    rejected,
    status,
    errorCode,
    String(input.clientePrimerApellido || "")
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 90)
  );
  if (rows.length !== 1) throw new SolicitudDataCreditoLinkError();
  return rows[0].id;
}

export async function markSolicitudDataCreditoTechnicalError(input: {
  percentageControlled: boolean;
  solicitudId: number;
  errorCode: string;
  plataforma?: string | null;
}) {
  await ensureSolicitudSchema();
  const errorCode = String(input.errorCode || "EVALUATION_ERROR")
    .trim()
    .toUpperCase()
    .slice(0, 80);
  const updateDraft = `
      UPDATE "CreditoBorrador"
      SET "plataforma" = COALESCE("plataforma", $2),
          "dataCreditoStatus" = 'NO_EVALUADO',
          "dataCreditoErrorCode" = $3::text,
          "payload" = COALESCE("payload", '{}'::jsonb) || jsonb_build_object(
            'solicitudOrigen', 'DATACREDITO',
            'dataCreditoStatus', 'NO_EVALUADO',
            'dataCreditoErrorCode', $3::text,
            'dataCreditoUpdatedAt', CURRENT_TIMESTAMP
          ),
          "updatedAt" = CURRENT_TIMESTAMP
      WHERE "id" = $1
        AND "estado" = 'ABIERTO'
        AND "creditoId" IS NULL
        AND COALESCE("expiresAt", "createdAt" + INTERVAL '15 days') >
          CURRENT_TIMESTAMP
      RETURNING "id", "dataCreditoStatus"
    `;
  const rows = await prisma.$queryRawUnsafe<Array<{ id: number }>>(
    input.percentageControlled ? `
      WITH marked AS (${updateDraft}), tracked AS (
        UPDATE "DataCreditoPercentageDecision" p
        SET result=marked."dataCreditoStatus", reason=$3::text
        FROM marked WHERE p."solicitudId"=marked.id AND p.decision='WAITING'
      ) SELECT id FROM marked
    ` : updateDraft,
    input.solicitudId,
    normalizePlatform(input.plataforma),
    errorCode
  );
  if (rows.length !== 1) throw new SolicitudDataCreditoLinkError();
  return rows[0].id;
}

export async function markSolicitudDataCreditoRecoverablePending(input: {
  percentageControlled: boolean;
  solicitudId: number;
  errorCode: string;
  plataforma?: string | null;
}) {
  await ensureSolicitudSchema();
  const errorCode = String(input.errorCode || "EVALUATION_PENDING")
    .trim()
    .toUpperCase()
    .slice(0, 80);
  const updateDraft = `
      UPDATE "CreditoBorrador"
      SET "plataforma" = COALESCE("plataforma", $2),
          "dataCreditoStatus" = 'PENDING',
          "dataCreditoErrorCode" = $3::text,
          "payload" = COALESCE("payload", '{}'::jsonb) || jsonb_build_object(
            'solicitudOrigen', 'DATACREDITO',
            'dataCreditoStatus', 'PENDING',
            'dataCreditoErrorCode', $3::text,
            'dataCreditoUpdatedAt', CURRENT_TIMESTAMP
          ),
          "updatedAt" = CURRENT_TIMESTAMP
      WHERE "id" = $1
        AND "estado" = 'ABIERTO'
        AND "creditoId" IS NULL
        AND "dataCreditoAssessmentId" IS NULL
        AND NULLIF("payload"->>'dataCreditoAssessmentId', '') IS NULL
        AND COALESCE("expiresAt", "createdAt" + INTERVAL '15 days') >
          CURRENT_TIMESTAMP
      RETURNING "id", "dataCreditoStatus"
    `;
  const rows = await prisma.$queryRawUnsafe<Array<{ id: number }>>(
    input.percentageControlled ? `
      WITH marked AS (${updateDraft}), tracked AS (
        UPDATE "DataCreditoPercentageDecision" p
        SET result=marked."dataCreditoStatus", reason=$3::text
        FROM marked WHERE p."solicitudId"=marked.id AND p.decision='WAITING'
      ) SELECT id FROM marked
    ` : updateDraft,
    input.solicitudId,
    normalizePlatform(input.plataforma),
    errorCode
  );
  if (rows.length !== 1) throw new SolicitudDataCreditoLinkError();
  return rows[0].id;
}

export class SolicitudWithdrawalError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 409
  ) {
    super(message);
    this.name = "SolicitudWithdrawalError";
  }
}

function protectedWithdrawalConflict() {
  return new SolicitudWithdrawalError(
    "SOLICITUD_DESISTIMIENTO_RESTRINGIDO",
    "La solicitud ya llegó a Identidad y firma. Un analista o Administración Central debe autorizar el desistimiento excepcional."
  );
}

function pendingWithdrawalConflict() {
  return new SolicitudWithdrawalError(
    "SOLICITUD_DESISTIMIENTO_PENDIENTE",
    "La solicitud está detenida por desistimiento. Un analista o Administración Central debe revisarla."
  );
}

async function lockProtectedWithdrawalTarget(transaction: Prisma.TransactionClient, solicitudId: number) {
  await lockSolicitudOperationMutation(transaction, solicitudId);
  const [initial] = await transaction.$queryRawUnsafe<Array<{ document: string }>>(
    `SELECT regexp_replace(COALESCE("clienteDocumento", ''), '[^0-9]', '', 'g') AS document
       FROM "CreditoBorrador" WHERE "id" = $1`,
    solicitudId
  );
  if (!initial) return null;
  if (initial.document) await lockIdentity(transaction, "document", initial.document);
  const [target] = await transaction.$queryRawUnsafe<Array<SolicitudOwnership & {
    pending: boolean;
    document: string;
  }>>(
    `
      SELECT draft."usuarioId", draft."vendedorId", draft."sedeId", sede."aliadoId",
        (draft."withdrawalRequestedAt" IS NOT NULL) AS pending,
        regexp_replace(COALESCE(draft."clienteDocumento", ''), '[^0-9]', '', 'g') AS document
      FROM "CreditoBorrador" draft
      INNER JOIN "Sede" sede ON sede."id" = draft."sedeId"
      WHERE draft."id" = $1 AND draft."estado" = 'ABIERTO' AND draft."creditoId" IS NULL
        AND (draft."identitySigningReachedAt" IS NOT NULL OR draft."currentStep" >= 4)
      FOR UPDATE OF draft
    `,
    solicitudId
  );
  return target?.document === initial.document ? target : null;
}

async function recordProtectedWithdrawal(
  transaction: Prisma.TransactionClient,
  input: { solicitudId: number; userId: number; action: "REQUESTED" | "WITHDRAWN"; reason: string }
) {
  const [schema] = await transaction.$queryRawUnsafe<Array<{ installed: boolean }>>(
    `SELECT to_regclass('public."AucoFactoryProcess"') IS NOT NULL
      AND to_regclass('public."AucoFactoryAudit"') IS NOT NULL AS installed`
  );
  const [auco] = schema?.installed
    ? await transaction.$queryRawUnsafe<Array<{ state: string; consumption: string }>>(
        `
          SELECT process."state", CASE
            WHEN process."state" IN ('FACE_RESERVED', 'SIGN_RESERVED') THEN 'PENDING_RECONCILIATION'
            WHEN process."faceHash" IS NOT NULL OR process."docHash" IS NOT NULL OR EXISTS (
              SELECT 1 FROM public."AucoFactoryAudit" audit
              WHERE audit."draftId" = process."draftId"
                AND audit."state" IN ('FACE_PENDING', 'FACE_APPROVED', 'SIGN_PENDING', 'SIGNED')
            ) THEN 'PROVIDER_PROCESS_EXISTS'
            WHEN process."state" IN ('READY', 'SHARED') AND NOT EXISTS (
              SELECT 1 FROM public."AucoFactoryAudit" audit
              WHERE audit."draftId" = process."draftId"
                AND audit."state" NOT IN ('READY', 'SHARED')
            ) THEN 'NO_KNOWN_CREATION'
            ELSE 'PENDING_RECONCILIATION'
          END AS consumption
          FROM public."AucoFactoryProcess" process
          WHERE process."draftId" = $1
        `,
        input.solicitudId
      )
    : [];
  await transaction.$executeRawUnsafe(
    `
      INSERT INTO public."SolicitudWithdrawalAudit" (
        "draftId", "action", "actorId", "reason", "aucoState", "billableConsumption"
      ) VALUES ($1, $2, $3, $4, $5, $6)
    `,
    input.solicitudId,
    input.action,
    input.userId,
    input.reason,
    auco?.state ?? (schema?.installed ? "UNASSIGNED" : "UNKNOWN"),
    auco?.consumption ?? (schema?.installed ? "NO_KNOWN_CREATION" : "PENDING_RECONCILIATION")
  );
}

async function assertProtectedClosureNotInFlight(transaction: Prisma.TransactionClient, solicitudId: number) {
  const [schema] = await transaction.$queryRawUnsafe<Array<{ installed: boolean }>>(
    `SELECT to_regclass('public."FirmaSeguroDraftDispatch"') IS NOT NULL AS installed`
  );
  if (!schema?.installed) return;
  const [dispatch] = await transaction.$queryRawUnsafe<Array<{ pending: boolean }>>(
    `SELECT EXISTS (
      SELECT 1 FROM public."FirmaSeguroDraftDispatch"
      WHERE "draftId" = $1 AND "status" = 'DISPATCHING'
        AND "dispatchedAt" > clock_timestamp() - INTERVAL '30 seconds'
    ) AS pending`,
    solicitudId
  );
  if (dispatch?.pending) {
    throw new SolicitudWithdrawalError(
      "SOLICITUD_ENVIO_FIRMA_PENDIENTE",
      "Hay un envío de firma en curso. Vuelve a intentar el cierre al terminar la operación."
    );
  }
}

export async function requestProtectedSolicitudWithdrawal(input: {
  solicitudId: number;
  userId: number;
  viewer: SolicitudViewer;
}) {
  if (!Number.isSafeInteger(input.solicitudId) || input.solicitudId <= 0 ||
      !Number.isSafeInteger(input.userId) || input.userId <= 0 || input.userId !== input.viewer.userId ||
      input.viewer.kind === "CENTRAL_ADMIN") {
    throw new SolicitudWithdrawalError("SOLICITUD_NO_AUTORIZADA", "Acción no autorizada", 403);
  }
  await ensureSolicitudSchema();
  return prisma.$transaction(async (transaction) => {
    const target = await lockProtectedWithdrawalTarget(transaction, input.solicitudId);
    if (!target || !canRequestProtectedSolicitudWithdrawal(input.viewer, target)) {
      throw new SolicitudWithdrawalError("SOLICITUD_NO_AUTORIZADA", "Solicitud no disponible para esta acción", 403);
    }
    if (target.pending) return { changed: false, identityReleased: false };
    await recordProtectedWithdrawal(transaction, {
      ...input, action: "REQUESTED", reason: "El cliente manifestó que no desea continuar con el crédito.",
    });
    await transaction.$executeRawUnsafe(
      `
        UPDATE "CreditoBorrador"
        SET "withdrawalRequestedAt" = CURRENT_TIMESTAMP, "updatedAt" = CURRENT_TIMESTAMP
        WHERE "id" = $1
      `,
      input.solicitudId
    );
    return { changed: true, identityReleased: false };
  });
}

// La consulta del centro de firmas nunca inicializa esquemas, vence solicitudes
// ni consulta al proveedor. El cierre vuelve a verificar al actor y al borrador.
export async function readAucoWithdrawalStatus(viewer: SolicitudViewer, draftId: number) {
  if (!canAuthorizeProtectedWithdrawal(viewer.kind) || !Number.isSafeInteger(viewer.userId) || viewer.userId <= 0 ||
      !Number.isSafeInteger(draftId) || draftId <= 0 || draftId > 2147483647) return null;
  const [row] = await prisma.$queryRawUnsafe<Array<{ status: "OPEN" | "PAUSED" | "WITHDRAWN" | null }>>(
    `SELECT CASE
       WHEN d."estado" = 'CERRADO' AND d."closedReason" = 'DESISTIDA'
         AND a."actorId" = d."desistedByUserId"
         AND a."createdAt"::timestamptz(3) = d."closedAt"::timestamptz(3) THEN 'WITHDRAWN'
       WHEN d."estado" = 'ABIERTO' AND a."draftId" IS NULL
         THEN CASE WHEN d."withdrawalRequestedAt" IS NULL THEN 'OPEN' ELSE 'PAUSED' END
       END AS status
     FROM public."CreditoBorrador" d
     JOIN public."AucoFactoryProcess" p ON p."draftId" = d."id"
     LEFT JOIN public."SolicitudWithdrawalAudit" a ON a."draftId" = d."id" AND a."action" = 'WITHDRAWN'
     WHERE d."id" = $1 AND d."creditoId" IS NULL
       AND (d."identitySigningReachedAt" IS NOT NULL OR d."currentStep" >= 4)`, draftId
  );
  return row?.status ?? null;
}

export async function authorizeProtectedSolicitudWithdrawal(input: {
  solicitudId: number;
  userId: number;
  actorKind: ProtectedWithdrawalApprover;
  reason: string;
}) {
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (!reason || reason.length > SOLICITUD_WITHDRAWAL_REASON_MAX) {
    throw new SolicitudWithdrawalError(
      "SOLICITUD_DESISTIMIENTO_MOTIVO_REQUERIDO",
      `Registra un motivo de hasta ${SOLICITUD_WITHDRAWAL_REASON_MAX} caracteres`,
      400
    );
  }
  if (!canAuthorizeProtectedWithdrawal(input.actorKind) ||
      !Number.isSafeInteger(input.solicitudId) || input.solicitudId <= 0 ||
      !Number.isSafeInteger(input.userId) || input.userId <= 0) {
    throw new SolicitudWithdrawalError("SOLICITUD_NO_AUTORIZADA", "Acción no autorizada", 403);
  }
  await Promise.all([ensureSolicitudSchema(), ensureSecondCreditAuthorizationSchema()]);
  return prisma.$transaction(async (transaction) => {
    const [actor] = await transaction.$queryRawUnsafe<Array<{ id: number }>>(
      `
        SELECT usuario."id" FROM "Usuario" usuario
        INNER JOIN "Rol" rol ON rol."id" = usuario."rolId"
        INNER JOIN "Sede" sede ON sede."id" = usuario."sedeId"
        INNER JOIN "Aliado" aliado ON aliado."id" = sede."aliadoId"
        WHERE usuario."id" = $1 AND usuario."activo" = TRUE
          AND sede."activa" = TRUE AND aliado."activo" = TRUE
          AND upper(btrim(rol."nombre")) = $2 AND upper(btrim(aliado."codigo")) = 'FINSERPAY'
        FOR SHARE OF usuario, rol, sede, aliado
      `,
      input.userId,
      input.actorKind === "APPROVAL_ANALYST" ? "ANALISTA_APROBACION" : "ADMIN"
    );
    if (!actor) {
      throw new SolicitudWithdrawalError("SOLICITUD_NO_AUTORIZADA", "Se requiere la cuenta personal de un analista o de Administración Central.", 403);
    }
    const target = await lockProtectedWithdrawalTarget(transaction, input.solicitudId);
    if (!target) return { changed: false, identityReleased: false };
    await assertProtectedClosureNotInFlight(transaction, input.solicitudId);
    await recordProtectedWithdrawal(transaction, { ...input, action: "WITHDRAWN", reason });
    const closed = await transaction.$executeRawUnsafe(
      `
        UPDATE "CreditoBorrador"
        SET "estado" = 'CERRADO', "closedReason" = 'DESISTIDA', "closedAt" = CURRENT_TIMESTAMP,
            "updatedAt" = CURRENT_TIMESTAMP, "desistedByUserId" = $2, "desistedBySellerId" = NULL
        WHERE "id" = $1 AND "estado" = 'ABIERTO' AND "creditoId" IS NULL
          AND ("identitySigningReachedAt" IS NOT NULL OR "currentStep" >= 4)
      `,
      input.solicitudId,
      input.userId
    );
    if (closed !== 1) {
      throw new SolicitudWithdrawalError("SOLICITUD_NO_DISPONIBLE", "La solicitud ya no está disponible para desistir.");
    }
    const blocker = await findBlockingSolicitudByDocument(transaction, target.document);
    return { changed: true, identityReleased: !blocker };
  });
}

async function assertOrdinaryWithdrawalUnprotected(transaction: Prisma.TransactionClient, ids: number[]) {
  if (!ids.length) return;
  const [target] = await transaction.$queryRawUnsafe<Array<{ id: number }>>(
    `SELECT "id" FROM "CreditoBorrador"
     WHERE "id" = ANY($1::integer[]) AND "creditoId" IS NULL
       AND ("currentStep" >= 4 OR "identitySigningReachedAt" IS NOT NULL)
     LIMIT 1`,
    ids
  );
  if (target) throw protectedWithdrawalConflict();
}

export async function desistSolicitud(input: {
  solicitudId: number;
  userId: number;
  sellerId: number | null;
  aliadoId: number;
}) {
  await Promise.all([ensureSolicitudSchema(), ensureSecondCreditAuthorizationSchema()]);
  await expireStaleSolicitudes();
  return prisma.$transaction(async (transaction) => {
    const target = await transaction.$queryRawUnsafe<
      Array<{ id: number; clienteDocumento: string | null; protected: boolean }>
    >(
      `
        SELECT draft."id", draft."clienteDocumento",
          (draft."currentStep" >= 4 OR draft."identitySigningReachedAt" IS NOT NULL) AS protected
        FROM "CreditoBorrador" draft
        INNER JOIN "Sede" sede ON sede."id" = draft."sedeId"
        WHERE draft."id" = $1
          AND draft."creditoId" IS NULL
          AND (
            ($2::integer IS NOT NULL AND draft."vendedorId" = $2)
            OR ($2::integer IS NULL AND draft."vendedorId" IS NULL AND draft."usuarioId" = $4)
          )
          AND sede."aliadoId" = $3
          AND (
            draft."dataCreditoAssessmentId" IS NOT NULL
            OR UPPER(COALESCE(draft."payload"->>'solicitudOrigen', '')) = 'DATACREDITO'
            OR NULLIF(draft."payload"->>'dataCreditoStatus', '') IS NOT NULL
            OR NULLIF(draft."payload"->>'dataCreditoAssessmentId', '') IS NOT NULL
          )
          AND NOT (
            draft."estado" = 'CERRADO'
            AND COALESCE(draft."closedReason", '') IN (
              'DESISTIDA', 'DESISTIDO', 'EXPIRADA_15_DIAS', 'EXPIRADA', 'DUPLICADA', 'FINALIZADA'
            )
          )
        LIMIT 1
      `,
      input.solicitudId,
      input.sellerId,
      input.aliadoId,
      input.userId
    );
    if (!target[0]) return { changed: false, identityReleased: false };
    if (target[0].protected) throw protectedWithdrawalConflict();

    const document = normalizeDigits(target[0].clienteDocumento);
    const operationTargets = await transaction.$queryRawUnsafe<
      Array<{ id: number }>
    >(
      `
        SELECT draft."id"
        FROM "CreditoBorrador" draft
        INNER JOIN "Sede" sede ON sede."id" = draft."sedeId"
        WHERE draft."creditoId" IS NULL
          AND (
            ($2::integer IS NOT NULL AND draft."vendedorId" = $2)
            OR ($2::integer IS NULL AND draft."vendedorId" IS NULL AND draft."usuarioId" = $5)
          )
          AND sede."aliadoId" = $3
          AND (
            ($4 <> '' AND regexp_replace(COALESCE(draft."clienteDocumento", ''), '[^0-9]', '', 'g') = $4)
            OR ($4 = '' AND draft."id" = $1)
          )
          AND (
            draft."dataCreditoAssessmentId" IS NOT NULL
            OR UPPER(COALESCE(draft."payload"->>'solicitudOrigen', '')) = 'DATACREDITO'
            OR NULLIF(draft."payload"->>'dataCreditoStatus', '') IS NOT NULL
            OR NULLIF(draft."payload"->>'dataCreditoAssessmentId', '') IS NOT NULL
          )
          AND NOT (
            draft."estado" = 'CERRADO'
            AND COALESCE(draft."closedReason", '') IN (
              'DESISTIDA', 'DESISTIDO', 'EXPIRADA_15_DIAS', 'EXPIRADA', 'DUPLICADA', 'FINALIZADA'
            )
          )
        ORDER BY draft."id" ASC
      `,
      input.solicitudId,
      input.sellerId,
      input.aliadoId,
      document,
      input.userId
    );
    await lockSolicitudOperationsInOrder(
      transaction,
      operationTargets.map((row) => row.id)
    );
    if (document) await lockIdentity(transaction, "document", document);
    await assertOrdinaryWithdrawalUnprotected(transaction, operationTargets.map(({ id }) => id));
    const rows = await transaction.$queryRawUnsafe<Array<{ id: number }>>(
      `
        UPDATE "CreditoBorrador" draft
        SET "estado" = 'CERRADO', "closedReason" = 'DESISTIDA',
            "closedAt" = CURRENT_TIMESTAMP, "updatedAt" = CURRENT_TIMESTAMP,
            "desistedByUserId" = $2, "desistedBySellerId" = $3
        WHERE draft."creditoId" IS NULL
          AND draft."id" = ANY($6::integer[])
          AND draft."identitySigningReachedAt" IS NULL AND draft."currentStep" < 4
          AND (
            ($3::integer IS NOT NULL AND draft."vendedorId" = $3)
            OR ($3::integer IS NULL AND draft."vendedorId" IS NULL AND draft."usuarioId" = $2)
          )
          AND draft."sedeId" IN (
            SELECT sede."id" FROM "Sede" sede WHERE sede."aliadoId" = $4
          )
          AND EXISTS (
            SELECT 1
            FROM "CreditoBorrador" selected
            INNER JOIN "Sede" selected_sede ON selected_sede."id" = selected."sedeId"
            WHERE selected."id" = $1
              AND selected."creditoId" IS NULL
              AND selected."identitySigningReachedAt" IS NULL AND selected."currentStep" < 4
              AND (
                ($3::integer IS NOT NULL AND selected."vendedorId" = $3)
                OR ($3::integer IS NULL AND selected."vendedorId" IS NULL AND selected."usuarioId" = $2)
              )
              AND selected_sede."aliadoId" = $4
              AND NOT (
                selected."estado" = 'CERRADO'
                AND COALESCE(selected."closedReason", '') IN (
                  'DESISTIDA', 'DESISTIDO', 'EXPIRADA_15_DIAS', 'EXPIRADA', 'DUPLICADA', 'FINALIZADA'
                )
              )
          )
          AND (
            ($5 <> '' AND regexp_replace(COALESCE(draft."clienteDocumento", ''), '[^0-9]', '', 'g') = $5)
            OR ($5 = '' AND draft."id" = $1)
          )
          AND (
            draft."dataCreditoAssessmentId" IS NOT NULL
            OR UPPER(COALESCE(draft."payload"->>'solicitudOrigen', '')) = 'DATACREDITO'
            OR NULLIF(draft."payload"->>'dataCreditoStatus', '') IS NOT NULL
            OR NULLIF(draft."payload"->>'dataCreditoAssessmentId', '') IS NOT NULL
          )
          AND NOT (
            draft."estado" = 'CERRADO'
            AND COALESCE(draft."closedReason", '') IN (
              'DESISTIDA', 'DESISTIDO', 'EXPIRADA_15_DIAS', 'EXPIRADA', 'DUPLICADA', 'FINALIZADA'
            )
          )
        RETURNING "id"
      `,
      input.solicitudId,
      input.userId,
      input.sellerId,
      input.aliadoId,
      document,
      operationTargets.map(({ id }) => id)
    );
    const changed = rows.length > 0;
    const blocker = changed
      ? await findBlockingSolicitudByDocument(transaction, document)
      : null;
    return { changed, identityReleased: changed && !blocker };
  });
}

export async function desistSolicitudAsCentralAdmin(input: {
  solicitudId: number;
  userId: number;
}) {
  await Promise.all([ensureSolicitudSchema(), ensureSecondCreditAuthorizationSchema()]);
  await expireStaleSolicitudes();
  return prisma.$transaction(async (transaction) => {
    const target = await transaction.$queryRawUnsafe<
      Array<{ id: number; clienteDocumento: string | null; protected: boolean }>
    >(
      `
        SELECT "id", "clienteDocumento",
          ("currentStep" >= 4 OR "identitySigningReachedAt" IS NOT NULL) AS protected
        FROM "CreditoBorrador"
        WHERE "id" = $1
          AND "creditoId" IS NULL
          AND (
            "dataCreditoAssessmentId" IS NOT NULL
            OR UPPER(COALESCE("payload"->>'solicitudOrigen', '')) = 'DATACREDITO'
            OR NULLIF("payload"->>'dataCreditoStatus', '') IS NOT NULL
            OR NULLIF("payload"->>'dataCreditoAssessmentId', '') IS NOT NULL
          )
          AND NOT (
            "estado" = 'CERRADO'
            AND COALESCE("closedReason", '') IN (
              'DESISTIDA', 'DESISTIDO', 'EXPIRADA_15_DIAS', 'EXPIRADA', 'DUPLICADA', 'FINALIZADA'
            )
          )
        LIMIT 1
      `,
      input.solicitudId
    );
    if (!target[0]) return { changed: false, identityReleased: false };
    if (target[0].protected) throw protectedWithdrawalConflict();

    const document = normalizeDigits(target[0].clienteDocumento);
    const operationTargets = await transaction.$queryRawUnsafe<
      Array<{ id: number }>
    >(
      `
        SELECT "id"
        FROM "CreditoBorrador"
        WHERE "creditoId" IS NULL
          AND (
            ($2 <> '' AND regexp_replace(COALESCE("clienteDocumento", ''), '[^0-9]', '', 'g') = $2)
            OR ($2 = '' AND "id" = $1)
          )
          AND (
            "dataCreditoAssessmentId" IS NOT NULL
            OR UPPER(COALESCE("payload"->>'solicitudOrigen', '')) = 'DATACREDITO'
            OR NULLIF("payload"->>'dataCreditoStatus', '') IS NOT NULL
            OR NULLIF("payload"->>'dataCreditoAssessmentId', '') IS NOT NULL
          )
          AND NOT (
            "estado" = 'CERRADO'
            AND COALESCE("closedReason", '') IN (
              'DESISTIDA', 'DESISTIDO', 'EXPIRADA_15_DIAS', 'EXPIRADA', 'DUPLICADA', 'FINALIZADA'
            )
          )
        ORDER BY "id" ASC
      `,
      input.solicitudId,
      document
    );
    await lockSolicitudOperationsInOrder(
      transaction,
      operationTargets.map((row) => row.id)
    );
    if (document) await lockIdentity(transaction, "document", document);
    await assertOrdinaryWithdrawalUnprotected(transaction, operationTargets.map(({ id }) => id));
    const rows = await transaction.$queryRawUnsafe<Array<{ id: number }>>(
      `
        UPDATE "CreditoBorrador"
        SET "estado" = 'CERRADO', "closedReason" = 'DESISTIDA',
            "closedAt" = CURRENT_TIMESTAMP, "updatedAt" = CURRENT_TIMESTAMP,
            "desistedByUserId" = $2, "desistedBySellerId" = NULL
        WHERE "creditoId" IS NULL
          AND "id" = ANY($4::integer[])
          AND "identitySigningReachedAt" IS NULL AND "currentStep" < 4
          AND EXISTS (
            SELECT 1
            FROM "CreditoBorrador" selected
            WHERE selected."id" = $1
              AND selected."creditoId" IS NULL
              AND selected."identitySigningReachedAt" IS NULL AND selected."currentStep" < 4
              AND NOT (
                selected."estado" = 'CERRADO'
                AND COALESCE(selected."closedReason", '') IN (
                  'DESISTIDA', 'DESISTIDO', 'EXPIRADA_15_DIAS', 'EXPIRADA', 'DUPLICADA', 'FINALIZADA'
                )
              )
          )
          AND (
            ($3 <> '' AND regexp_replace(COALESCE("clienteDocumento", ''), '[^0-9]', '', 'g') = $3)
            OR ($3 = '' AND "id" = $1)
          )
          AND (
            "dataCreditoAssessmentId" IS NOT NULL
            OR UPPER(COALESCE("payload"->>'solicitudOrigen', '')) = 'DATACREDITO'
            OR NULLIF("payload"->>'dataCreditoStatus', '') IS NOT NULL
            OR NULLIF("payload"->>'dataCreditoAssessmentId', '') IS NOT NULL
          )
          AND NOT (
            "estado" = 'CERRADO'
            AND COALESCE("closedReason", '') IN (
              'DESISTIDA', 'DESISTIDO', 'EXPIRADA_15_DIAS', 'EXPIRADA', 'DUPLICADA', 'FINALIZADA'
            )
          )
        RETURNING "id"
      `,
      input.solicitudId,
      input.userId,
      document,
      operationTargets.map(({ id }) => id)
    );
    const changed = rows.length > 0;
    const blocker = changed
      ? await findBlockingSolicitudByDocument(transaction, document)
      : null;
    return { changed, identityReleased: changed && !blocker };
  });
}

export async function desistSolicitudAsApprovalAnalyst(input: {
  solicitudId: number;
  userId: number;
}) {
  if (
    !Number.isSafeInteger(input.solicitudId) || input.solicitudId <= 0 ||
    !Number.isSafeInteger(input.userId) || input.userId <= 0
  ) {
    return { changed: false, identityReleased: false };
  }
  await Promise.all([ensureSolicitudSchema(), ensureSecondCreditAuthorizationSchema()]);
  await expireStaleSolicitudes();
  return prisma.$transaction(async (transaction) => {
    // El analista actúa sobre el expediente elegido, sin cerrar otros casos
    // de la misma cédula. Este bloqueo también serializa firma y conversión.
    await lockSolicitudOperationsInOrder(transaction, [input.solicitudId]);
    const target = await transaction.$queryRawUnsafe<
      Array<{ id: number; clienteDocumento: string | null; protected: boolean }>
    >(
      `
        SELECT "id", "clienteDocumento",
          ("currentStep" >= 4 OR "identitySigningReachedAt" IS NOT NULL) AS protected
        FROM "CreditoBorrador"
        WHERE "id" = $1
          AND "creditoId" IS NULL
          AND (
            "identitySigningReachedAt" IS NOT NULL OR "currentStep" >= 4
            OR COALESCE("expiresAt", "createdAt" + INTERVAL '15 days') > CURRENT_TIMESTAMP
          )
          AND (
            "dataCreditoAssessmentId" IS NOT NULL
            OR UPPER(COALESCE("payload"->>'solicitudOrigen', '')) = 'DATACREDITO'
            OR NULLIF("payload"->>'dataCreditoStatus', '') IS NOT NULL
            OR NULLIF("payload"->>'dataCreditoAssessmentId', '') IS NOT NULL
          )
          AND NOT (
            "estado" = 'CERRADO'
            AND COALESCE("closedReason", '') IN (
              'DESISTIDA', 'DESISTIDO', 'EXPIRADA_15_DIAS', 'EXPIRADA', 'DUPLICADA', 'FINALIZADA'
            )
          )
        LIMIT 1
      `,
      input.solicitudId
    );
    if (!target[0]) return { changed: false, identityReleased: false };
    if (target[0].protected) throw protectedWithdrawalConflict();

    const document = normalizeDigits(target[0].clienteDocumento);
    if (document) await lockIdentity(transaction, "document", document);
    const rows = await transaction.$queryRawUnsafe<Array<{ id: number }>>(
      `
        UPDATE "CreditoBorrador"
        SET "estado" = 'CERRADO', "closedReason" = 'DESISTIDA',
            "closedAt" = CURRENT_TIMESTAMP, "updatedAt" = CURRENT_TIMESTAMP,
            "desistedByUserId" = $2, "desistedBySellerId" = NULL
        WHERE "id" = $1
          AND "creditoId" IS NULL
          AND "identitySigningReachedAt" IS NULL AND "currentStep" < 4
          AND regexp_replace(COALESCE("clienteDocumento", ''), '[^0-9]', '', 'g') = $3
          AND COALESCE("expiresAt", "createdAt" + INTERVAL '15 days') > CURRENT_TIMESTAMP
          AND (
            "dataCreditoAssessmentId" IS NOT NULL
            OR UPPER(COALESCE("payload"->>'solicitudOrigen', '')) = 'DATACREDITO'
            OR NULLIF("payload"->>'dataCreditoStatus', '') IS NOT NULL
            OR NULLIF("payload"->>'dataCreditoAssessmentId', '') IS NOT NULL
          )
          AND NOT (
            "estado" = 'CERRADO'
            AND COALESCE("closedReason", '') IN (
              'DESISTIDA', 'DESISTIDO', 'EXPIRADA_15_DIAS', 'EXPIRADA', 'DUPLICADA', 'FINALIZADA'
            )
          )
        RETURNING "id"
      `,
      input.solicitudId,
      input.userId,
      document
    );
    const changed = rows.length === 1;
    const blocker = changed
      ? await findBlockingSolicitudByDocument(transaction, document)
      : null;
    return { changed, identityReleased: changed && !blocker };
  });
}

export async function completeSolicitudForCredit(
  input: {
    solicitudId?: number | null;
    assessmentId?: string | null;
    clienteDocumento?: string | null;
    imei?: string | null;
    plataforma?: string | null;
    usuarioId: number;
    vendedorId: number | null;
    sedeId: number;
    creditoId: number;
  },
  database: Database
) {
  const document = normalizeDigits(input.clienteDocumento);
  const imei = normalizeDigits(input.imei);
  const platform = normalizePlatform(input.plataforma);
  const assessmentId = isUuid(input.assessmentId) ? String(input.assessmentId) : null;

  if (input.solicitudId) {
    const rows = await database.$queryRawUnsafe<Array<{ id: number }>>(
      `
        UPDATE "CreditoBorrador"
        SET "estado" = 'CERRADO', "closedReason" = 'FINALIZADA',
            "creditoId" = $7, "closedAt" = COALESCE("closedAt", CURRENT_TIMESTAMP),
            "updatedAt" = CURRENT_TIMESTAMP
        WHERE "id" = $1
          AND "estado" = 'ABIERTO'
          AND (to_jsonb("CreditoBorrador")->>'withdrawalRequestedAt') IS NULL
          AND ($2 = '' OR regexp_replace(COALESCE("clienteDocumento", ''), '[^0-9]', '', 'g') = $2)
          AND (
            $3::uuid IS NULL
            OR COALESCE(
              "dataCreditoAssessmentId"::text,
              NULLIF("payload"->>'dataCreditoAssessmentId', '')
            ) = $3::text
          )
          AND "usuarioId" = $4
          AND "vendedorId" IS NOT DISTINCT FROM $5
          AND "sedeId" = $6
          AND (
            $8 = ''
            OR regexp_replace(COALESCE("imei", ''), '[^0-9]', '', 'g') = $8
          )
          AND ($9::text IS NULL OR UPPER(COALESCE("plataforma", '')) = $9)
        RETURNING "id"
      `,
      input.solicitudId,
      document,
      assessmentId,
      input.usuarioId,
      input.vendedorId,
      input.sedeId,
      input.creditoId,
      imei,
      platform
    );
    return rows.length === 1 ? rows[0].id : null;
  }

  const rows = await database.$queryRawUnsafe<Array<{ id: number }>>(
    `
      WITH candidate AS (
        SELECT "id"
        FROM "CreditoBorrador"
        WHERE "estado" = 'ABIERTO'
          AND "usuarioId" = $3
          AND "vendedorId" IS NOT DISTINCT FROM $4
          AND "sedeId" = $5
          AND (
            $7 = ''
            OR regexp_replace(COALESCE("imei", ''), '[^0-9]', '', 'g') = $7
          )
          AND ($8::text IS NULL OR UPPER(COALESCE("plataforma", '')) = $8)
          AND (
            (
              $1::uuid IS NOT NULL
              AND COALESCE(
                "dataCreditoAssessmentId"::text,
                NULLIF("payload"->>'dataCreditoAssessmentId', '')
              ) = $1::text
            )
            OR (
              $2 <> ''
              AND regexp_replace(COALESCE("clienteDocumento", ''), '[^0-9]', '', 'g') = $2
            )
          )
        ORDER BY
          CASE
            WHEN $1::uuid IS NOT NULL
              AND COALESCE(
                "dataCreditoAssessmentId"::text,
                NULLIF("payload"->>'dataCreditoAssessmentId', '')
              ) = $1::text
            THEN 0
            ELSE 1
          END,
          "currentStep" DESC,
          "updatedAt" DESC,
          "id" DESC
        LIMIT 1
        FOR UPDATE
      )
      UPDATE "CreditoBorrador" draft
      SET "estado" = 'CERRADO', "closedReason" = 'FINALIZADA',
          "creditoId" = $6, "closedAt" = COALESCE("closedAt", CURRENT_TIMESTAMP),
          "updatedAt" = CURRENT_TIMESTAMP
      FROM candidate
      WHERE draft."id" = candidate."id"
        AND (to_jsonb(draft)->>'withdrawalRequestedAt') IS NULL
      RETURNING draft."id"
    `,
    assessmentId,
    document,
    input.usuarioId,
    input.vendedorId,
    input.sedeId,
    input.creditoId,
    imei,
    platform
  );
  return rows.length === 1 ? rows[0].id : null;
}

function addWhere(
  conditions: string[],
  values: unknown[],
  expression: string,
  value: unknown
) {
  values.push(value);
  conditions.push(`${expression} $${values.length}`);
}

function bogotaBoundary(date: string, end: boolean) {
  if (!date) return null;
  const boundary = new Date(`${date}T05:00:00.000Z`);
  if (end) boundary.setUTCDate(boundary.getUTCDate() + 1);
  return boundary;
}

function parseCompositeId(value: string) {
  const match = /^(D|C)-(\d+)$/.exec(value.toUpperCase());
  if (!match) return null;
  return { source: match[1] === "D" ? "DRAFT" : "CREDIT", id: Number(match[2]) } as const;
}

function buildCommonWhere(input: {
  alias: "d" | "c";
  source: "DRAFT" | "CREDIT";
  viewer: SolicitudViewer;
  filters: SolicitudFilters;
  platformExpression: string;
  numberExpression: string;
  operationAtExpression: string;
}) {
  const { alias, viewer, filters } = input;
  const conditions: string[] = [];
  const values: unknown[] = [];

  if (viewer.kind !== "CENTRAL_ADMIN" && viewer.kind !== "APPROVAL_ANALYST") {
    if (!viewer.aliadoId) conditions.push("FALSE");
    else addWhere(conditions, values, `s."aliadoId" =`, viewer.aliadoId);
  }
  if (viewer.kind === "SUPERVISOR") {
    if (!viewer.sedeId) conditions.push("FALSE");
    else addWhere(conditions, values, `${alias}."sedeId" =`, viewer.sedeId);
  }
  if (viewer.kind === "SELLER") {
    if (!viewer.vendedorId) conditions.push("FALSE");
    else addWhere(conditions, values, `${alias}."vendedorId" =`, viewer.vendedorId);
  }

  if (filters.aliadoId) addWhere(conditions, values, `s."aliadoId" =`, filters.aliadoId);
  if (filters.sedeId) addWhere(conditions, values, `${alias}."sedeId" =`, filters.sedeId);
  if (filters.asesorId) addWhere(conditions, values, `${alias}."vendedorId" =`, filters.asesorId);
  if (filters.plataforma) {
    addWhere(conditions, values, `UPPER(COALESCE(${input.platformExpression}, '')) =`, filters.plataforma);
  }
  const start = bogotaBoundary(filters.desde, false);
  const end = bogotaBoundary(filters.hasta, true);
  if (start) addWhere(conditions, values, `${input.operationAtExpression} >=`, start);
  if (end) addWhere(conditions, values, `${input.operationAtExpression} <`, end);

  const compositeId = parseCompositeId(filters.id);
  if (filters.id) {
    if (!compositeId || compositeId.source !== input.source) conditions.push("FALSE");
    else addWhere(conditions, values, `${alias}."id" =`, compositeId.id);
  }

  if (filters.q) {
    values.push(`%${filters.q}%`);
    const index = values.length;
    conditions.push(`(
      COALESCE(${alias}."clienteNombre", '') ILIKE $${index}
      OR COALESCE(${alias}."clienteDocumento", '') ILIKE $${index}
      OR COALESCE(${alias}."imei", '') ILIKE $${index}
      OR COALESCE(${input.numberExpression}, '') ILIKE $${index}
      ${input.source === "CREDIT" ? `OR EXISTS (SELECT 1 FROM "CreditSadminRegistration" sadmin
        WHERE sadmin."creditoId"=${alias}."id" AND sadmin."numeroCreditoConfirmado" AND sadmin."numeroCredito" ILIKE $${index})` : ""}
    )`);
  }

  return { conditions, values };
}

type WallKey = Pick<SolicitudRow,
  | "source" | "entityId" | "clienteDocumento" | "rawState" | "closedReason"
  | "currentStep" | "createdAt" | "operationAt" | "canonicalCreditCreatedAt"
  | "withdrawalPending" | "vendedorId" | "sedeId" | "aliadoId"
> & Partial<Pick<SolicitudRow, "plataforma" | "clienteNombre" | "imei" | "numero" | "numeroCreditoVisible">>;

type WallPageScope = { db: Prisma.TransactionClient; ids: number[] };

function draftQueryScope(viewer: SolicitudViewer, filters: SolicitudFilters) {
  const platform = `COALESCE(NULLIF(d."plataforma", ''), dc."platform")`;
  const where = buildCommonWhere({
    alias: "d",
    source: "DRAFT",
    viewer,
    filters,
    platformExpression: platform,
    numberExpression: `'SOL-' || LPAD(d."id"::text, 6, '0')`,
    operationAtExpression: `d."createdAt"`,
  });
  where.conditions.unshift(`
    d."creditoId" IS NULL
    AND (
      d."identitySigningReachedAt" IS NOT NULL
      OR d."dataCreditoAssessmentId" IS NOT NULL
      OR NULLIF(d."dataCreditoStatus", '') IS NOT NULL
      OR (d."estado"='CERRADO' AND d."closedReason"='RECHAZADA'
        AND d."dataCreditoAssessmentId" IS NULL
        AND EXISTS (SELECT 1 FROM "DataCreditoPercentageDecision" pct
          WHERE pct."solicitudId"=d.id AND pct.decision='REJECT' AND pct."allyId"=s."aliadoId"
            AND pct."sedeId"=d."sedeId" AND pct."userId"=d."usuarioId"
            AND pct."sellerId" IS NOT DISTINCT FROM d."vendedorId"))
    )
    AND (
      d."estado" = 'ABIERTO'
      OR d."closedReason" IN (
        'DESISTIDA', 'DESISTIDO', 'EXPIRADA_15_DIAS', 'EXPIRADA', 'RECHAZADA'
      )
    )
  `);
  return { where, platform };
}

async function readDraftRows(viewer: SolicitudViewer, filters: SolicitudFilters, page?: WallPageScope) {
  if (page && !page.ids.length) return [];
  const db = page?.db ?? prisma;
  const { where, platform } = draftQueryScope(viewer, filters);
  if (page) {
    where.values.push(page.ids);
    where.conditions.push(`d."id" = ANY($${where.values.length}::int[])`);
  }

  return db.$queryRawUnsafe<SolicitudRow[]>(
    `
      SELECT 'DRAFT'::text AS "source", d."id" AS "entityId",
        ('SOL-' || LPAD(d."id"::text, 6, '0')) AS "numero",
        d."estado" AS "rawState", d."closedReason", d."currentStep",
        (d."identitySigningReachedAt" IS NOT NULL OR d."currentStep" >= 4) AS "withdrawalProtected",
        (d."withdrawalRequestedAt" IS NOT NULL AND d."estado" = 'ABIERTO') AS "withdrawalPending",
        d."usuarioId", d."vendedorId", d."sedeId", s."aliadoId",
        d."clienteNombre", d."clienteDocumento", d."imei", ${platform} AS "plataforma",
        d."createdAt", d."createdAt" AS "operationAt", NULL::timestamptz AS "finalizedAt",
        d."updatedAt", d."closedAt", d."expiresAt",
        u."nombre" AS "usuarioNombre", v."nombre" AS "vendedorNombre",
        s."nombre" AS "sedeNombre", a."nombre" AS "aliadoNombre",
        COALESCE(dc."status", NULLIF(d."dataCreditoStatus", '')) AS "dataCreditoStatus",
        COALESCE(dc."errorCode", NULLIF(d."dataCreditoErrorCode", '')) AS "dataCreditoErrorCode",
        COALESCE(dc."updatedAt", d."updatedAt") AS "dataCreditoUpdatedAt",
        CASE WHEN d."creditRiskExceptionId" IS NOT NULL THEN
          ${activeRiskExceptionSql({ draft: "d", assessment: "dc", allyId: 's."aliadoId"' })}
          ELSE FALSE END AS "creditRiskExceptionAuthorized",
        CASE WHEN d."creditRiskExceptionId" IS NOT NULL THEN
          ${activePaidCreditCaseSql({ draft: "d", assessment: "dc", allyId: 's."aliadoId"' })}
          ELSE FALSE END AS "creditRejectedCaseAuthorized",
        CASE WHEN d."manualSaleAuthorizationId" IS NOT NULL THEN
          ${activeManualSaleAuthorizationSql({ draft: "d", assessment: "dc", allyId: 's."aliadoId"' })}
          ELSE FALSE END AS "manualSaleAuthorized",
        d."manualSaleAuthorizationId"::text AS "manualSaleAuthorizationId",
        dc."id"::text AS "dataCreditoAssessmentId",
        auco.phase AS "aucoPhase", auco."hasDocument" AS "aucoHasDocument", auco."updatedAt" AS "aucoUpdatedAt", auco."completedAt" AS "aucoCompletedAt",
        veriff."status" AS "veriffStatus", veriff."updatedAt" AS "veriffUpdatedAt",
        firma."status" AS "firmaStatus", firma."lastError" AS "firmaLastError",
        firma."updatedAt" AS "firmaUpdatedAt",
        NULL::boolean AS "deliverableReady", NULL::boolean AS "hasDeliveryEvidence"
      FROM "CreditoBorrador" d
      ${aucoRequestJoin(await hasAucoRequests(db), "d")}
      LEFT JOIN "Usuario" u ON u."id" = d."usuarioId"
      LEFT JOIN "Vendedor" v ON v."id" = d."vendedorId"
      LEFT JOIN "Sede" s ON s."id" = d."sedeId"
      LEFT JOIN "Aliado" a ON a."id" = s."aliadoId"
      LEFT JOIN "DataCreditoAssessment" dc ON dc."id" = d."dataCreditoAssessmentId"
      LEFT JOIN LATERAL (
        SELECT validation."status", validation."updatedAt"
        FROM "VeriffIdentityValidation" validation
        WHERE validation."draftId" = d."id"
        ORDER BY validation."id" DESC LIMIT 1
      ) veriff ON TRUE
      LEFT JOIN LATERAL (
        SELECT process."status", process."lastError", process."updatedAt"
        FROM "FirmaSeguroProcess" process
        WHERE process."draftId" = d."id"
          AND process."supersededAt" IS NULL
        ORDER BY process."updatedAt" DESC LIMIT 1
      ) firma ON TRUE
      WHERE ${where.conditions.join(" AND ")}
    `,
    ...where.values
  );
}

const visibleCreditNumber = `COALESCE((SELECT NULLIF(BTRIM(sadmin."numeroCredito"),'') FROM "CreditSadminRegistration" sadmin
          WHERE sadmin."creditoId"=c."id" AND sadmin."numeroCreditoConfirmado"),c."folio")`;
const firstDraftJoin = `LEFT JOIN LATERAL (
        SELECT MIN(draft."createdAt") AS "createdAt"
        FROM "CreditoBorrador" draft
        WHERE draft."creditoId" = c."id"
      ) solicitud ON TRUE`;

function creditQueryScope(viewer: SolicitudViewer, filters: SolicitudFilters) {
  const platform = `COALESCE(NULLIF(c."contratoSnapshot"#>>'{equipo,plataforma}', ''), dc."platform")`;
  const createdAt = `COALESCE(solicitud."createdAt", c."createdAt" AT TIME ZONE 'UTC')`;
  const operationAt = `(c."fechaCredito" AT TIME ZONE 'UTC')`;
  const where = buildCommonWhere({
    alias: "c",
    source: "CREDIT",
    viewer,
    filters,
    platformExpression: platform,
    numberExpression: `c."folio"`,
    operationAtExpression: operationAt,
  });
  where.conditions.unshift("TRUE");
  return { where, platform, createdAt, operationAt };
}

async function readCreditRows(viewer: SolicitudViewer, filters: SolicitudFilters, page?: WallPageScope) {
  if (page && !page.ids.length) return [];
  const db = page?.db ?? prisma;
  const { where, platform, createdAt, operationAt } = creditQueryScope(viewer, filters);
  if (page) {
    where.values.push(page.ids);
    where.conditions.push(`c."id" = ANY($${where.values.length}::int[])`);
  }

  return db.$queryRawUnsafe<SolicitudRow[]>(
    `
      SELECT 'CREDIT'::text AS "source", c."id" AS "entityId", c."folio" AS "numero",
        ${visibleCreditNumber} AS "numeroCreditoVisible",
        c."estado" AS "rawState", NULL::text AS "closedReason", NULL::integer AS "currentStep",
        c."usuarioId", c."vendedorId", c."sedeId", s."aliadoId",
        c."clienteNombre", c."clienteDocumento", c."imei", ${platform} AS "plataforma",
        ${createdAt} AS "createdAt", ${operationAt} AS "operationAt", ${operationAt} AS "finalizedAt",
        (c."createdAt" AT TIME ZONE 'UTC') AS "canonicalCreditCreatedAt",
        c."updatedAt", NULL::timestamptz AS "closedAt",
        NULL::timestamptz AS "expiresAt",
        u."nombre" AS "usuarioNombre", v."nombre" AS "vendedorNombre",
        s."nombre" AS "sedeNombre", a."nombre" AS "aliadoNombre",
        dc."status" AS "dataCreditoStatus", dc."errorCode" AS "dataCreditoErrorCode",
        dc."updatedAt" AS "dataCreditoUpdatedAt",
        auco.phase AS "aucoPhase", auco."hasDocument" AS "aucoHasDocument", auco."updatedAt" AS "aucoUpdatedAt", auco."completedAt" AS "aucoCompletedAt",
        veriff."status" AS "veriffStatus", veriff."updatedAt" AS "veriffUpdatedAt",
        firma."status" AS "firmaStatus", firma."lastError" AS "firmaLastError",
        firma."updatedAt" AS "firmaUpdatedAt", c."deliverableReady",
        (c."fotoEntregaDataUrl" IS NOT NULL OR c."fotoRemisionDataUrl" IS NOT NULL) AS "hasDeliveryEvidence"
      FROM "Credito" c
      ${aucoRequestJoin(await hasAucoRequests(db), "c")}
      LEFT JOIN "Usuario" u ON u."id" = c."usuarioId"
      LEFT JOIN "Vendedor" v ON v."id" = c."vendedorId"
      LEFT JOIN "Sede" s ON s."id" = c."sedeId"
      LEFT JOIN "Aliado" a ON a."id" = s."aliadoId"
      ${firstDraftJoin}
      LEFT JOIN LATERAL (
        SELECT assessment."status", assessment."errorCode", assessment."platform", assessment."updatedAt"
        FROM "DataCreditoAssessment" assessment
        WHERE assessment."creditId" = c."id"
        ORDER BY assessment."updatedAt" DESC LIMIT 1
      ) dc ON TRUE
      LEFT JOIN LATERAL (
        SELECT validation."status", validation."updatedAt"
        FROM "VeriffIdentityValidation" validation
        WHERE validation."creditoId" = c."id"
        ORDER BY validation."id" DESC LIMIT 1
      ) veriff ON TRUE
      LEFT JOIN LATERAL (
        SELECT process."status", process."lastError", process."updatedAt"
        FROM "FirmaSeguroProcess" process
        WHERE process."creditoId" = c."id"
          AND process."supersededAt" IS NULL
        ORDER BY process."updatedAt" DESC LIMIT 1
      ) firma ON TRUE
      WHERE ${where.conditions.join(" AND ")}
    `,
    ...where.values
  );
}

// Keep the entire authorized document history for canonical selection, including
// matches on older requests. Only search requests need names, IMEIs and SADMIN.
async function readWallIndex(
  db: Prisma.TransactionClient,
  viewer: SolicitudViewer,
  scope: SolicitudFilters,
  search: boolean
) {
  const draft = draftQueryScope(viewer, scope);
  const credit = creditQueryScope(viewer, scope);
  const drafts = await db.$queryRawUnsafe<WallKey[]>(
    `SELECT 'DRAFT'::text AS "source", d."id" AS "entityId",
        d."estado" AS "rawState", d."closedReason", d."currentStep", d."clienteDocumento",
        d."createdAt", d."createdAt" AS "operationAt",
        (d."withdrawalRequestedAt" IS NOT NULL AND d."estado" = 'ABIERTO') AS "withdrawalPending",
        d."vendedorId", d."sedeId", s."aliadoId"
        ${search ? `, d."clienteNombre", d."imei", ('SOL-' || LPAD(d."id"::text, 6, '0')) AS "numero"` : ""}
      FROM "CreditoBorrador" d
      LEFT JOIN "Sede" s ON s."id" = d."sedeId"
      WHERE ${draft.where.conditions.join(" AND ")}`,
    ...draft.where.values
  );
  const credits = await db.$queryRawUnsafe<WallKey[]>(
    `SELECT 'CREDIT'::text AS "source", c."id" AS "entityId",
        c."estado" AS "rawState", NULL::text AS "closedReason", NULL::integer AS "currentStep",
        c."clienteDocumento", ${credit.createdAt} AS "createdAt", ${credit.operationAt} AS "operationAt",
        (c."createdAt" AT TIME ZONE 'UTC') AS "canonicalCreditCreatedAt",
        c."vendedorId", c."sedeId", s."aliadoId"
        ${search ? `, c."clienteNombre", c."imei", c."folio" AS "numero", ${visibleCreditNumber} AS "numeroCreditoVisible"` : ""}
      FROM "Credito" c
      LEFT JOIN "Sede" s ON s."id" = c."sedeId"
      ${firstDraftJoin}
      WHERE ${credit.where.conditions.join(" AND ")}`,
    ...credit.where.values
  );
  return { drafts, credits };
}

function solicitudListState(row: SolicitudRow) {
  const signals = {
    source: row.source,
    draftState: row.rawState,
    closedReason: row.closedReason,
    currentStep: row.currentStep,
    dataCreditoStatus: row.dataCreditoStatus,
    dataCreditoErrorCode: row.dataCreditoErrorCode,
    creditRiskExceptionAuthorized: row.creditRiskExceptionAuthorized === true,
    creditRejectedCaseAuthorized: row.creditRejectedCaseAuthorized === true,
    manualSaleAuthorized: row.manualSaleAuthorized === true,
    manualSaleAuthorizationId: row.manualSaleAuthorizationId,
    solicitudId: row.entityId,
    dataCreditoAssessmentId: row.dataCreditoAssessmentId,
    aucoPhase: row.aucoPhase,
    veriffStatus: row.veriffStatus,
    firmaStatus: row.firmaStatus,
    firmaLastError: row.firmaLastError,
    creditState: row.rawState,
  };
  const estado = resolveSolicitudStage(signals);
  const processStage = resolveSolicitudProcessStage(signals);
  const deliveryStage =
    row.source === "CREDIT"
      ? resolveSolicitudDeliveryStage({
          creditState: row.rawState,
          deliverableReady: row.deliverableReady,
          hasDeliveryEvidence: row.hasDeliveryEvidence,
        })
      : null;
  return { estado, processStage, deliveryStage };
}

function serializeSolicitudRow(row: SolicitudRow, viewer: SolicitudViewer, state = solicitudListState(row)) {
  const { estado, processStage, deliveryStage } = state;
  const ownership: SolicitudOwnership = {
    aliadoId: row.aliadoId,
    sedeId: row.sedeId,
    vendedorId: row.vendedorId,
    usuarioId: row.usuarioId,
  };
  const sensitive = canSeeSensitiveSolicitudData(viewer);
  const id = `${row.source === "DRAFT" ? "D" : "C"}-${row.entityId}`;
  const internallyClosed = row.source === "DRAFT" && row.rawState === "CERRADO" &&
    row.closedReason === "RECHAZADA" && !row.dataCreditoAssessmentId && !row.dataCreditoStatus;
  const actions = getSolicitudActions({
    internallyClosed,
    withdrawalProtected: row.withdrawalProtected === true,
    withdrawalPending: row.withdrawalPending === true,
    viewer,
    ownership,
    source: row.source,
    state: estado,
    draftState: row.rawState,
    platform: row.plataforma,
  });

  const phase = row.aucoPhase;
  const review = phase === "BLOCKED" || phase === "REVIEW";
  const rejectedIdentity = review && row.source === "DRAFT" && row.rawState === "CERRADO" && row.closedReason === "RECHAZADA";
  const approved = ["FACE_APPROVED", "SIGN_RESERVED", "SIGN_PENDING", "SIGNED"].includes(phase ?? "");
  const timeline = [
    { key: "CREADA", label: "Solicitud creada", status: "COMPLETADA", at: toIso(row.createdAt) },
    row.creditRiskExceptionAuthorized || row.creditRejectedCaseAuthorized || row.manualSaleAuthorized
      ? { key: "RIESGO_INTERNO", label: "Autorización interna excepcional", status: "AUTORIZADA", at: null }
      : null,
    row.dataCreditoStatus
      ? {
          key: "DATACREDITO",
          label: "Consulta DataCrédito",
          status: row.dataCreditoStatus,
          at: toIso(row.dataCreditoUpdatedAt),
        }
      : null,
    phase
      ? {
          key: "AUCO_FACE",
          label: "Validación facial de AUCO",
          status: rejectedIdentity ? "Rechazada" : review && row.aucoHasDocument ? "Validación registrada" : review ? "Requiere revisión" : approved ? "APPROVED" : "PENDING",
          at: rejectedIdentity || phase === "FACE_APPROVED" || phase === "FACE_PENDING" ? toIso(row.aucoUpdatedAt) : null,
        }
      : row.veriffStatus
      ? {
          key: "VERIFF",
          label: "Validación facial",
          status: row.veriffStatus,
          at: toIso(row.veriffUpdatedAt),
        }
      : null,
    phase
      ? {
          key: "AUCO_SIGNATURE",
          label: "Firma de AUCO",
          status: rejectedIdentity ? "No enviada" : review && row.aucoHasDocument === false ? "Sin folio confirmado" : review ? "Requiere revisión" : phase === "SIGNED" ? "SIGNED" : phase === "SIGN_PENDING" ? "SENT" : "PENDING",
          at: phase === "SIGNED" ? toIso(row.aucoCompletedAt) : phase === "SIGN_PENDING" ? toIso(row.aucoUpdatedAt) : null,
        }
      : row.firmaStatus
      ? {
          key: "CONTRATOS",
          label: "Contratos",
          status: row.firmaStatus,
          at: toIso(row.firmaUpdatedAt),
        }
      : null,
    row.source === "CREDIT"
      ? {
          key: "CREDITO",
          label: "Venta finalizada",
          status: "APROBADA",
          at: toIso(row.finalizedAt),
        }
      : null,
  ].filter(Boolean);

  return {
    id,
    source: row.source,
    entityId: row.entityId,
    numero: row.numero,
    numeroCreditoVisible: row.numeroCreditoVisible || row.numero,
    clienteNombre: row.clienteNombre || "Cliente sin nombre",
    documento: sensitive ? row.clienteDocumento : maskDocument(row.clienteDocumento),
    imei: sensitive ? row.imei : maskImei(row.imei),
    plataforma: normalizePlatform(row.plataforma),
    estado,
    estadoLabel: SOLICITUD_STATE_LABELS[estado],
    processStage,
    processStageLabel: processStage ? SOLICITUD_STATE_LABELS[processStage] : null,
    deliveryStage,
    deliveryStageLabel: deliveryStage ? SOLICITUD_STATE_LABELS[deliveryStage] : null,
    rawState: row.rawState,
    currentStep: row.currentStep,
    withdrawalProtected: row.withdrawalProtected === true,
    withdrawalPending: row.withdrawalPending === true,
    creadoPor: row.vendedorNombre || row.usuarioNombre || "Usuario",
    usuario: { id: row.usuarioId, nombre: row.usuarioNombre || "Usuario" },
    asesor: row.vendedorId
      ? { id: row.vendedorId, nombre: row.vendedorNombre || "Asesor" }
      : null,
    sede: { id: row.sedeId, nombre: row.sedeNombre || "Sede" },
    aliado: row.aliadoId
      ? { id: row.aliadoId, nombre: row.aliadoNombre || "Aliado" }
      : null,
    createdAt: toIso(row.createdAt),
    operationAt: toIso(row.operationAt),
    finalizedAt: toIso(row.finalizedAt),
    updatedAt: latestIso(
      row.updatedAt,
      row.dataCreditoUpdatedAt,
      phase ? row.aucoUpdatedAt : row.veriffUpdatedAt,
      phase ? row.aucoCompletedAt : row.firmaUpdatedAt
    ),
    closedAt: toIso(row.closedAt),
    expiresAt: toIso(row.expiresAt),
    technicalError: estado === "ERROR_TECNICO",
    technicalErrorCode: sensitive ? row.dataCreditoErrorCode : null,
    actions,
    retomarHref:
      row.source === "DRAFT" && !internallyClosed && !row.withdrawalPending
        ? `/dashboard/creditos?draft=${row.entityId}&mode=create-client`
        : null,
    creditHref:
      row.source === "CREDIT"
        ? `/dashboard/creditos?mode=correction&selected=${row.entityId}`
        : null,
    replacementHref:
      row.source === "CREDIT"
        ? `/dashboard/creditos?mode=replacement&selected=${row.entityId}`
        : null,
    timeline,
  };
}

function matchesState(
  item: ReturnType<typeof solicitudListState>,
  state: SolicitudFilterState | ""
) {
  if (!state) return true;
  return (
    item.estado === state ||
    item.processStage === state ||
    item.deliveryStage === state
  );
}

function solicitudRowGroupKey(row: WallKey) {
  return (
    canonicalSolicitudDocumentKey(row.clienteDocumento) ||
    `${row.source}:${row.entityId}`
  );
}

function rawRowMatchesQuery(row: WallKey, query: string) {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return true;
  const textMatch = [
    row.clienteNombre,
    row.clienteDocumento,
    row.imei,
    row.numero,
    row.numeroCreditoVisible,
  ].some((value) => String(value || "").toLowerCase().includes(normalizedQuery));
  if (textMatch) return true;

  if (!/^[\d\s.\-]+$/.test(query)) return false;
  const digitQuery = normalizeDigits(query);
  return Boolean(
    digitQuery &&
      [row.clienteDocumento, row.imei].some((value) =>
        normalizeDigits(value).includes(digitQuery)
      )
  );
}

function matchesOperationalFilters(
  row: WallKey,
  item: ReturnType<typeof solicitudListState>,
  filters: SolicitudFilters,
  queryGroupKeys: ReadonlySet<string> | null
) {
  if (queryGroupKeys && !queryGroupKeys.has(solicitudRowGroupKey(row))) return false;
  if (filters.aliadoId && row.aliadoId !== filters.aliadoId) return false;
  if (filters.sedeId && row.sedeId !== filters.sedeId) return false;
  if (filters.asesorId && row.vendedorId !== filters.asesorId) return false;
  if (
    filters.plataforma &&
    String(normalizePlatform(row.plataforma) || "") !== filters.plataforma
  ) {
    return false;
  }

  const operationAt = new Date(row.operationAt).getTime();
  const start = bogotaBoundary(filters.desde, false)?.getTime();
  const end = bogotaBoundary(filters.hasta, true)?.getTime();
  if (start !== undefined && (!Number.isFinite(operationAt) || operationAt < start)) {
    return false;
  }
  if (end !== undefined && (!Number.isFinite(operationAt) || operationAt >= end)) {
    return false;
  }
  return matchesState(item, filters.estado);
}

function scopeOnlyFilters(filters: SolicitudFilters): SolicitudFilters {
  return {
    ...filters,
    q: "",
    desde: "",
    hasta: "",
    aliadoId: null,
    sedeId: null,
    asesorId: null,
    plataforma: "",
    estado: "",
    id: "",
    page: 1,
  };
}

async function getFilterOptions(viewer: SolicitudViewer) {
  const aliadoWhere =
    viewer.kind === "CENTRAL_ADMIN" || viewer.kind === "APPROVAL_ANALYST"
      ? { activo: true }
      : viewer.aliadoId
        ? { id: viewer.aliadoId, activo: true }
        : { id: -1 };
  const sedeWhere = {
    activa: true,
    ...(viewer.kind === "CENTRAL_ADMIN" || viewer.kind === "APPROVAL_ANALYST"
      ? {}
      : { aliadoId: viewer.aliadoId || -1 }),
    ...(viewer.kind === "SUPERVISOR" || viewer.kind === "SELLER"
      ? { id: viewer.sedeId || -1 }
      : {}),
  };
  const sellerWhere = {
    activo: true,
    ...(viewer.kind === "SELLER" ? { id: viewer.vendedorId || -1 } : {}),
    asignaciones: {
      some: {
        activo: true,
        sede: sedeWhere,
      },
    },
  };
  const [aliados, sedes, asesores] = await Promise.all([
    prisma.aliado.findMany({
      where: aliadoWhere,
      select: { id: true, nombre: true },
      orderBy: { nombre: "asc" },
    }),
    prisma.sede.findMany({
      where: sedeWhere,
      select: { id: true, nombre: true, aliadoId: true },
      orderBy: { nombre: "asc" },
    }),
    prisma.vendedor.findMany({
      where: sellerWhere,
      select: {
        id: true,
        nombre: true,
        asignaciones: {
          where: { activo: true },
          select: { sedeId: true },
        },
      },
      orderBy: { nombre: "asc" },
    }),
  ]);
  return {
    aliados,
    sedes,
    asesores: asesores.map((item) => ({
      id: item.id,
      nombre: item.nombre,
      sedeIds: item.asignaciones.map((assignment) => assignment.sedeId),
    })),
    plataformas: [
      { value: "ANDROID", label: "Android" },
      { value: "IPHONE", label: "iPhone" },
    ],
    estados: SOLICITUD_FILTER_STATES.map((value) => ({
      value,
      label: SOLICITUD_STATE_LABELS[value],
    })),
  };
}

export async function listSolicitudes(input: {
  viewer: SolicitudViewer;
  filters: SolicitudFilters;
}) {
  await Promise.all([
    ensureSolicitudSchema(),
    ensureDataCreditoSchema(),
    ensureVeriffSchema(),
    ensureFirmaSeguroSchema(),
  ]);
  await expireStaleSolicitudes();
  const scopeFilters = scopeOnlyFilters(input.filters);
  // Filtering by process, delivery or platform needs the complete signals.
  if (input.filters.estado || input.filters.plataforma) {
    const [drafts, credits, options] = await Promise.all([
      readDraftRows(input.viewer, scopeFilters),
      readCreditRows(input.viewer, scopeFilters),
      getFilterOptions(input.viewer),
    ]);
    const { rows, ...meta } = selectWallPage(input, drafts, credits, solicitudListState);
    return {
      items: rows.map(({ row, item }) => serializeSolicitudRow(row, input.viewer, item)),
      ...meta,
      options,
    };
  }

  // Read the page and its details in one snapshot so a concurrent finalization
  // cannot replace a draft between selection and hydration.
  const [result, options] = await Promise.all([
    prisma.$transaction(async (db) => {
      const { drafts, credits } = await readWallIndex(db, input.viewer, scopeFilters, Boolean(input.filters.q));
      // Without a state filter only cancellations affect visibility. Resolve
      // them from the stored state and close reason, never publish this projection.
      const { rows, ...meta } = selectWallPage(input, drafts, credits, (row) => ({
        estado: resolveSolicitudStage({
          source: row.source,
          draftState: row.rawState,
          closedReason: row.closedReason,
          creditState: row.rawState,
        }),
        processStage: null,
        deliveryStage: null,
      }));
      const idsFor = (source: WallKey["source"]) =>
        rows.filter(({ row }) => row.source === source).map(({ row }) => row.entityId);
      const fullDrafts = await readDraftRows(input.viewer, scopeFilters, { db, ids: idsFor("DRAFT") });
      const fullCredits = await readCreditRows(input.viewer, scopeFilters, { db, ids: idsFor("CREDIT") });
      const byId = new Map([...fullDrafts, ...fullCredits].map((row) => [`${row.source}:${row.entityId}`, row]));
      const selected = rows.map(({ row }) => {
        const full = byId.get(`${row.source}:${row.entityId}`);
        if (!full) throw new Error("No se pudo obtener el detalle de la solicitud seleccionada.");
        return full;
      });
      return { selected, meta };
    }, { isolationLevel: "RepeatableRead", timeout: 15_000 }),
    getFilterOptions(input.viewer),
  ]);
  return {
    items: result.selected.map((row) => serializeSolicitudRow(row, input.viewer)),
    ...result.meta,
    options,
  };
}

function selectWallPage<T extends WallKey>(
  input: { viewer: SolicitudViewer; filters: SolicitudFilters },
  drafts: T[],
  credits: T[],
  stateFor: (row: T) => ReturnType<typeof solicitudListState>
) {
  const rawRows = [...drafts, ...credits];
  const queryGroupKeys = input.filters.q
    ? new Set(
        rawRows
          .filter((row) => rawRowMatchesQuery(row, input.filters.q))
          .map(solicitudRowGroupKey)
      )
    : null;
  const canonicalRows = selectCanonicalSolicitudesByDocument(rawRows);
  const canAuthorize = canAuthorizeProtectedWithdrawal(input.viewer.kind);
  const selectedRows = canAuthorize
    ? [...new Set([...canonicalRows, ...drafts.filter((row) => row.withdrawalPending)])]
    : canonicalRows;
  // Canonical selection and state filters apply to the entire authorized set.
  // Only build timelines, actions and masked fields for the requested page.
  const all = selectedRows
    .map((row) => ({ row, item: stateFor(row), operationAt: toIso(row.operationAt) }))
    .filter(({ item }) =>
      isSolicitudVisibleOnWall(item.estado, input.filters.estado)
    )
    .filter(({ row, item }) =>
      matchesOperationalFilters(row, item, input.filters, queryGroupKeys)
    )
    .sort(
      (left, right) =>
        (canAuthorize
          ? Number(right.row.withdrawalPending === true) - Number(left.row.withdrawalPending === true)
          : 0) ||
        String(right.operationAt || "").localeCompare(String(left.operationAt || "")) ||
        right.row.entityId - left.row.entityId ||
        right.row.source.localeCompare(left.row.source)
    );
  const total = all.length;
  const totalPages = Math.max(1, Math.ceil(total / input.filters.pageSize));
  const page = Math.min(input.filters.page, totalPages);
  const start = (page - 1) * input.filters.pageSize;
  return {
    rows: all.slice(start, start + input.filters.pageSize),
    total,
    page,
    pageSize: input.filters.pageSize,
    filters: { ...input.filters, page },
  };
}

export async function getSolicitudDetail(input: {
  viewer: SolicitudViewer;
  filters: SolicitudFilters;
  readOnly?: boolean;
}) {
  const compositeId = parseCompositeId(input.filters.id);
  if (!compositeId) return null;
  if (!input.readOnly) {
    await Promise.all([
      ensureSolicitudSchema(),
      ensureDataCreditoSchema(),
      ensureVeriffSchema(),
      ensureFirmaSeguroSchema(),
    ]);
    await expireStaleSolicitudes();
  }
  const detailFilters: SolicitudFilters = {
    ...scopeOnlyFilters(input.filters),
    id: input.filters.id,
    pageSize: 1,
  };
  const rows =
    compositeId.source === "DRAFT"
      ? await readDraftRows(input.viewer, detailFilters)
      : await readCreditRows(input.viewer, detailFilters);
  const row = rows[0];
  if (!row) return null;
  const detail = serializeSolicitudRow(row, input.viewer);
  if (!canAuthorizeProtectedWithdrawal(input.viewer.kind) || input.readOnly || row.source !== "DRAFT" || !row.withdrawalProtected) {
    return detail;
  }
  const audit = await prisma.$queryRawUnsafe<Array<Omit<SolicitudWithdrawalAuditEntry, "createdAt"> & { createdAt: Date }>>(
    `SELECT audit."action", audit."actorId", actor."nombre" AS "actorName", audit."reason",
        audit."createdAt", audit."aucoState", audit."billableConsumption"
       FROM public."SolicitudWithdrawalAudit" audit
       LEFT JOIN public."Usuario" actor ON actor."id" = audit."actorId"
       WHERE audit."draftId" = $1 ORDER BY audit."createdAt", audit."action"`, row.entityId
  );
  return { ...detail, withdrawalAudit: audit.map(entry => ({ ...entry, createdAt: toIso(entry.createdAt) })) };
}
