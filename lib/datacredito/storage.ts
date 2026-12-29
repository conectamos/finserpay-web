import "server-only";

import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Prisma } from "@/app/generated/prisma/client";
import prisma from "@/lib/prisma";
import { buildDataCreditoAdminRiskSummary } from "@/lib/datacredito/admin-report";
import { serializeDataCreditoDailyQuota } from "@/lib/datacredito/daily-quota";
import { assignPercentageSlot, linkPercentageAttempt } from "@/lib/datacredito/percentage-control-storage";
import { earlyRequeryMatchesTarget, earlyRequerySchemaReady, findActiveEarlyRequeryAuthorization } from "@/lib/datacredito/early-requery-storage";
import { syncDataCreditoBranchDailyQuotaUsage } from "@/lib/datacredito/branch-quota";
import { boundDataCreditoDraftExpirySql, dataCreditoApprovalDraftId } from "@/lib/datacredito/draft-approval";
import {
  DATACREDITO_MAX_SCORE,
  DataCreditoPolicyValidationError,
  parseDataCreditoPolicyBands,
  parseDataCreditoPolicyFinancialSettings,
  parseDataCreditoPolicyPriorityRules,
  resolveDataCreditoDecision,
  resolveDataCreditoOfferFinancingTerms,
  type DataCreditoDecision,
  type DataCreditoOffer,
  type DataCreditoPlatform,
  type DataCreditoPolicy,
  type DataCreditoPolicyBand,
  type DataCreditoPolicyFinancialSettings,
  type DataCreditoPolicyPriorityRules,
} from "@/lib/datacredito/policy";
import {
  decryptDataCreditoSecureRecord,
  type DecryptDataCreditoSecureRecordInput,
} from "@/lib/datacredito/secure-record";
import {
  matchesDataCreditoSchemaIndex,
  type DataCreditoSchemaIndexMetadata,
} from "@/lib/datacredito/schema-index";

export const DEFAULT_DATACREDITO_POLICY_PROFILE_ID =
  "00000000-0000-4000-8000-000000000001";
export const DATACREDITO_ASSESSMENT_DEFAULT_TTL_MINUTES = 21_600;

export const DATACREDITO_CONSENT_VERSION = "v1";
export const DATACREDITO_CONSENT_TEXT =
  "Confirmo que el titular, antes de esta consulta, autorizó de manera previa, expresa e informada a FINSER PAY S.A.S. para consultar su información crediticia y financiera en DataCrédito Experian con el fin de evaluar esta solicitud de financiación.";
export const DATACREDITO_CONSENT_HASH = createHash("sha256")
  .update(DATACREDITO_CONSENT_TEXT, "utf8")
  .digest("hex");

export type DataCreditoAssessmentStatus =
  | DataCreditoDecision
  | "PENDING"
  | "NO_EVALUADO";

export type DataCreditoAssessmentScope = {
  userId: number;
  sellerId: number | null;
  sedeId: number;
  aliadoId: number | null;
};

export type DataCreditoIdentityInput = {
  documentNumber: string;
  firstSurname: string;
  platform: DataCreditoPlatform;
};

export type DataCreditoAssessmentRow = {
  id: string;
  documentHash: string;
  documentLast4: string;
  surnameHash: string;
  platform: DataCreditoPlatform;
  providerEnvironment: string;
  status: DataCreditoAssessmentStatus;
  score: number | null;
  decision: DataCreditoDecision | null;
  offer: DataCreditoOffer | null;
  policyVersion: number;
  policyRevisionId: string;
  reusedFromAssessmentId: string | null;
  consentVersion: string;
  consentHash: string;
  consentAt: Date;
  userId: number;
  sellerId: number | null;
  sedeId: number;
  aliadoId: number | null;
  ipHash: string | null;
  userAgentHash: string | null;
  correlationId: string;
  transactionCode: string | null;
  providerStatus: string | null;
  errorCode: string | null;
  durationMs: number | null;
  expiresAt: Date;
  /** Read-time authority of the same draft, without changing the inquiry expiry. */
  draftApprovalExpiresAt?: Date | null;
  claimedAt: Date | null;
  claimTokenHash: string | null;
  claimExpiresAt: Date | null;
  consumedAt: Date | null;
  creditId: number | null;
  retainedUntil: Date;
  createdAt: Date;
  updatedAt: Date;
};

type DataCreditoPolicyRow = {
  version: number;
  policy: unknown;
  createdByUserId: number;
  createdAt: Date;
};

type DataCreditoPolicyRevisionRow = DataCreditoPolicyRow & {
  revisionId: string;
  profileId: string;
  profileName: string;
  profileDescription: string | null;
  profileActive: boolean;
};

type DataCreditoAssignedPolicyRow = {
  allyId: number;
  policyId: string | null;
  profileName: string | null;
  profileDescription: string | null;
  profileActive: boolean | null;
  revisionId: string | null;
  version: number | null;
  policy: unknown;
  createdByUserId: number | null;
  createdAt: Date | null;
};

type DataCreditoQueryExecutor = Prisma.TransactionClient | typeof prisma;

export type DataCreditoAssessmentReuseInput = DataCreditoAssessmentScope & {
  platform: DataCreditoPlatform;
  providerEnvironment: string;
  policyVersion: number;
  policyRevisionId: string;
  documentHash: string;
  documentLast4: string;
  surnameHash: string;
  correlationId: string;
  consentAt: Date;
  ipHash: string | null;
  userAgentHash: string | null;
};

type CreatePendingAssessmentInput = DataCreditoAssessmentReuseInput;

export type DataCreditoDailyQuotaReservation = {
  allyId: number;
  branchId: number;
  businessDate: string;
};

type CompleteAssessmentInput = {
  id: string;
  score: number;
  decision: DataCreditoDecision;
  offer: DataCreditoOffer;
  transactionCode: string | null;
  providerStatus: string | null;
  durationMs: number | null;
};

export type DataCreditoAssessmentReservation =
  | {
      kind: "CREATED";
      tracked: boolean;
      assessment: DataCreditoAssessmentRow;
      dailyQuotaReservation: DataCreditoDailyQuotaReservation;
    }
  | { kind: "IN_PROGRESS" }
  | { kind: "PERCENTAGE_REJECTED" }
  | { kind: "EARLY_REQUERY_TARGET_MISMATCH" }
  | { kind: "RATE_LIMITED" }
  | {
      kind: "DAILY_QUOTA_EXHAUSTED";
      scope: "ALLY" | "BRANCH";
      limit: number;
      used: number;
      remaining: 0;
      resetsAt: Date;
    }
  | { kind: "ALREADY_CONSUMED"; assessment: DataCreditoAssessmentRow }
  | { kind: "IDENTITY_MISMATCH" }
  | { kind: "REQUIRES_REVIEW" }
  | { kind: "REUSED"; assessment: DataCreditoAssessmentRow };

export class DataCreditoStorageConfigurationError extends Error {
  readonly code:
    | "AUDIT_NOT_CONFIGURED"
    | "SCHEMA_NOT_READY"
    | "TELCO_RISK_METRIC_UNAVAILABLE"
    | "TOTAL_DELINQUENCY_RISK_METRIC_UNAVAILABLE";

  constructor(
    message: string,
    code:
      | "AUDIT_NOT_CONFIGURED"
      | "SCHEMA_NOT_READY"
      | "TELCO_RISK_METRIC_UNAVAILABLE"
      | "TOTAL_DELINQUENCY_RISK_METRIC_UNAVAILABLE" = "AUDIT_NOT_CONFIGURED"
  ) {
    super(message);
    this.name = "DataCreditoStorageConfigurationError";
    this.code = code;
  }
}

export class DataCreditoPolicyConflictError extends Error {
  readonly currentVersion: number | null;

  constructor(currentVersion: number | null) {
    super("La politica fue modificada por otro usuario. Recarga antes de guardar.");
    this.name = "DataCreditoPolicyConflictError";
    this.currentVersion = currentVersion;
  }
}

export class DataCreditoPolicyNotFoundError extends Error {
  constructor() {
    super("La politica seleccionada no existe.");
    this.name = "DataCreditoPolicyNotFoundError";
  }
}

let schemaPromise: Promise<void> | null = null;

function isUuid(value: unknown) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    String(value || "")
  );
}

function readBoundedInteger(
  name: string,
  fallback: number,
  minimum: number,
  maximum: number
) {
  const raw = String(process.env[name] || "").trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= minimum && parsed <= maximum
    ? parsed
    : fallback;
}

export function getDataCreditoAssessmentTtlMinutes() {
  // Contractual validity: exactly 15 days. Historical environment values
  // (for example 120 minutes) must not silently shorten the production cache.
  return DATACREDITO_ASSESSMENT_DEFAULT_TTL_MINUTES;
}

export function getDataCreditoRetentionDays() {
  const raw = String(process.env.DATACREDITO_RETENTION_DAYS || '').trim();
  if (raw) {
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 15 || parsed > 730) {
      throw new DataCreditoStorageConfigurationError(
        'DATACREDITO_RETENTION_DAYS debe ser un entero entre 15 y 730'
      );
    }
  }

  return readBoundedInteger("DATACREDITO_RETENTION_DAYS", 90, 15, 730);
}

export function getDataCreditoRateLimitMax() {
  return readBoundedInteger("DATACREDITO_RATE_LIMIT_MAX", 5, 1, 100);
}

function getDataCreditoPendingStaleMinutes() {
  const timeoutMs = readBoundedInteger(
    "DATACREDITO_TIMEOUT_MS",
    12_000,
    1_000,
    60_000
  );
  const maximumProviderSequenceMs = timeoutMs * 4;

  // Token + query + one complete authentication retry can consume four
  // provider timeouts. Two extra minutes prevent a live request from being
  // invalidated by a concurrent reservation at the boundary.
  return Math.max(5, Math.ceil(maximumProviderSequenceMs / 60_000) + 2);
}

function getAuditHmacSecret() {
  const secret = String(process.env.DATACREDITO_AUDIT_HMAC_SECRET || "");
  if (Buffer.byteLength(secret, "utf8") < 32) {
    throw new DataCreditoStorageConfigurationError(
      "DATACREDITO_AUDIT_HMAC_SECRET debe tener al menos 32 bytes"
    );
  }
  return secret;
}

export function isDataCreditoAuditConfigured() {
  return (
    Buffer.byteLength(
      String(process.env.DATACREDITO_AUDIT_HMAC_SECRET || ""),
      "utf8"
    ) >= 32
  );
}

export function normalizeDataCreditoDocument(value: unknown) {
  return String(value || "").replace(/\D/g, "");
}

export function normalizeDataCreditoSurname(value: unknown) {
  return String(value || "")
    .normalize("NFKC")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleUpperCase("es-CO");
}

export function hmacDataCreditoValue(label: string, value: string) {
  return createHmac("sha256", getAuditHmacSecret())
    .update(`${label}\u0000${value}`, "utf8")
    .digest("hex");
}

export function buildDataCreditoIdentityHashes(input: {
  documentNumber: string;
  firstSurname: string;
}) {
  const documentNumber = normalizeDataCreditoDocument(input.documentNumber);
  const firstSurname = normalizeDataCreditoSurname(input.firstSurname);

  return {
    documentHash: hmacDataCreditoValue("document", documentNumber),
    documentLast4: documentNumber.slice(-4),
    surnameHash: hmacDataCreditoValue("surname", firstSurname),
  };
}

export function hashDataCreditoRequestMetadata(label: "ip" | "user-agent", value: string) {
  const normalized = String(value || "").trim();
  return normalized ? hmacDataCreditoValue(label, normalized) : null;
}

function policyFromRow(row: DataCreditoPolicyRow | null): DataCreditoPolicy | null {
  if (!row) return null;
  const payload =
    row.policy && typeof row.policy === "object" && !Array.isArray(row.policy)
      ? (row.policy as Record<string, unknown>)
      : {};
  const bands = parseDataCreditoPolicyBands(payload.bands, { allowLegacyCoverage: true });
  const financialSettings = parseDataCreditoPolicyFinancialSettings(
    payload.financialSettings,
    { optional: true }
  );
  const priorityRules = parseDataCreditoPolicyPriorityRules(
    payload.priorityRules,
    { optional: true }
  );

  return {
    version: row.version,
    bands,
    financialSettings,
    priorityRules,
    createdAt:
      row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
  };
}

function policyFromRevisionRow(
  row: DataCreditoPolicyRevisionRow | null
): DataCreditoPolicy | null {
  const policy = policyFromRow(row);
  if (!policy || !row) return null;
  return {
    ...policy,
    profileId: row.profileId,
    profileName: row.profileName,
    revisionId: row.revisionId,
  };
}

export type DataCreditoAssignedPolicyResolution =
  | { kind: "READY"; policy: DataCreditoPolicy & { profileId: string; revisionId: string } }
  | {
      kind:
        | "ALLY_NOT_FOUND"
        | "POLICY_NOT_ASSIGNED"
        | "POLICY_INACTIVE"
        | "POLICY_NO_REVISION";
      policy: null;
      profileId: string | null;
    };

async function setupDataCreditoSchema() {
  const setupSql = await readFile(
    join(process.cwd(), "scripts", "setup-datacredito.sql"),
    "utf8"
  );
  await prisma.$executeRawUnsafe(setupSql);
}

const REQUIRED_POLICY_COLUMNS = [
  "version",
  "policy",
  "createdByUserId",
  "createdAt",
] as const;

const REQUIRED_ASSESSMENT_COLUMNS = [
  "id",
  "documentHash",
  "documentLast4",
  "surnameHash",
  "platform",
  "providerEnvironment",
  "status",
  "score",
  "decision",
  "offer",
  "policyVersion",
  "policyRevisionId",
  "reusedFromAssessmentId",
  "consentVersion",
  "consentHash",
  "consentAt",
  "userId",
  "sellerId",
  "sedeId",
  "aliadoId",
  "ipHash",
  "userAgentHash",
  "correlationId",
  "transactionCode",
  "providerStatus",
  "errorCode",
  "durationMs",
  "expiresAt",
  "claimedAt",
  "claimTokenHash",
  "claimExpiresAt",
  "consumedAt",
  "creditId",
  "retainedUntil",
  "createdAt",
  "updatedAt",
] as const;

const REQUIRED_SECURE_PAYLOAD_COLUMNS = [
  "assessmentId",
  "algorithm",
  "keyId",
  "aadVersion",
  "plaintextVersion",
  "nonce",
  "authTag",
  "ciphertext",
  "plaintextBytes",
  "createdAt",
] as const;

const REQUIRED_ADMIN_AUDIT_COLUMNS = [
  "id",
  "assessmentId",
  "actorUserId",
  "action",
  "outcome",
  "requestCorrelationId",
  "ipHash",
  "userAgentHash",
  "retainedUntil",
  "createdAt",
  "metadata",
] as const;

const REQUIRED_POLICY_NOT_NULL_COLUMNS = REQUIRED_POLICY_COLUMNS;
const REQUIRED_ASSESSMENT_NOT_NULL_COLUMNS = [
  "id",
  "documentHash",
  "documentLast4",
  "surnameHash",
  "platform",
  "providerEnvironment",
  "status",
  "policyVersion",
  "policyRevisionId",
  "consentVersion",
  "consentHash",
  "consentAt",
  "userId",
  "sedeId",
  "correlationId",
  "expiresAt",
  "retainedUntil",
  "createdAt",
  "updatedAt",
] as const;

const REQUIRED_SECURE_PAYLOAD_NOT_NULL_COLUMNS = REQUIRED_SECURE_PAYLOAD_COLUMNS;
const REQUIRED_ADMIN_AUDIT_NOT_NULL_COLUMNS = [
  "id",
  "assessmentId",
  "actorUserId",
  "action",
  "outcome",
  "requestCorrelationId",
  "retainedUntil",
  "createdAt",
  "metadata",
] as const;

const REQUIRED_ASSESSMENT_INDEXES = [
  "DataCreditoAssessment_correlation_key",
  "DataCreditoAssessment_pending_key",
  "DataCreditoAssessment_pending_document_key",
  "DataCreditoAssessment_reuse_idx",
  "DataCreditoAssessment_reuse_environment_idx",
  "DataCreditoAssessment_pending_global_key",
  "DataCreditoAssessment_reuse_global_idx",
  "DataCreditoAssessment_reuse_environment_global_idx",
  "DataCreditoAssessment_rate_idx",
  "DataCreditoAssessment_credit_updated_idx",
  "DataCreditoAssessment_retention_idx",
  "DataCreditoAssessment_admin_created_idx",
  "DataCreditoAssessment_admin_document_idx",
  "DataCreditoAssessment_admin_status_idx",
] as const;

const REQUIRED_SECURE_PAYLOAD_INDEXES = [
  "DataCreditoSecurePayload_key_nonce_key",
] as const;

const REQUIRED_ADMIN_AUDIT_INDEXES = [
  "DataCreditoAdminAudit_retention_idx",
  "DataCreditoAdminAudit_assessment_created_idx",
] as const;

const REQUIRED_SECURE_PAYLOAD_CHECKS = [
  "DataCreditoSecurePayload_algorithm_check",
  "DataCreditoSecurePayload_key_id_check",
  "DataCreditoSecurePayload_aad_version_check",
  "DataCreditoSecurePayload_plaintext_version_check",
  "DataCreditoSecurePayload_nonce_check",
  "DataCreditoSecurePayload_auth_tag_check",
  "DataCreditoSecurePayload_plaintext_size_check",
  "DataCreditoSecurePayload_ciphertext_size_check",
] as const;

const REQUIRED_ADMIN_AUDIT_CHECKS = [
  "DataCreditoAdminAudit_action_check",
  "DataCreditoAdminAudit_outcome_check",
] as const;

function schemaNotReady() {
  return new DataCreditoStorageConfigurationError(
    "El esquema de DataCredito no esta preparado. Ejecuta npm run db:setup-datacredito antes de habilitar la integracion.",
    "SCHEMA_NOT_READY"
  );
}

async function verifyDataCreditoPolicyProfileSchema() {
  const rows = await prisma.$queryRawUnsafe<
    Array<{
      aliasPolicyNotNull: boolean;
      aliasPolicyTable: string | null;
      assignmentAuditHasPrimaryKey: boolean;
      assignmentAuditTable: string | null;
      policyProfileHasPrimaryKey: boolean;
      policyProfileTable: string | null;
      policyRevisionHasPrimaryKey: boolean;
      policyRevisionTable: string | null;
      globalPendingGuardPresent: boolean;
      globalUsageGuardPresent: boolean;
      requiredIndexesPresent: boolean;
      requiredTriggersPresent: boolean;
    }>
  >(`
    SELECT
      to_regclass('"Aliado"')::text AS "aliasPolicyTable",
      to_regclass('"DataCreditoPolicyProfile"')::text AS "policyProfileTable",
      to_regclass('"DataCreditoPolicyRevision"')::text AS "policyRevisionTable",
      to_regclass('"DataCreditoPolicyAssignmentAudit"')::text AS "assignmentAuditTable",
      EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = to_regclass('"Aliado"')
          AND attname = 'dataCreditoPolicyId' AND attnotnull
      ) AS "aliasPolicyNotNull",
      EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = to_regclass('"DataCreditoPolicyProfile"') AND contype = 'p'
      ) AS "policyProfileHasPrimaryKey",
      EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = to_regclass('"DataCreditoPolicyRevision"') AND contype = 'p'
      ) AS "policyRevisionHasPrimaryKey",
      EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = to_regclass('"DataCreditoPolicyAssignmentAudit"') AND contype = 'p'
      ) AS "assignmentAuditHasPrimaryKey",
      NOT EXISTS (
        SELECT required.name
        FROM (VALUES
          ('DataCreditoPolicyProfile_name_ci_key'),
          ('DataCreditoPolicyRevision_profile_version_key'),
          ('Aliado_dataCreditoPolicyId_idx'),
          ('DataCreditoPolicyAssignmentAudit_ally_created_idx')
        ) AS required(name)
        WHERE to_regclass(quote_ident(required.name)) IS NULL
      ) AS "requiredIndexesPresent",
      NOT EXISTS (
        SELECT required.name
        FROM (VALUES
          ('DataCreditoPolicy_sync_profile_revision'),
          ('DataCreditoPolicyRevision_immutable'),
          ('DataCreditoAssessment_resolve_legacy_revision'),
          ('DataCreditoAssessment_terminal_expiry'),
          ('DataCreditoAssessment_guard_pending_global'),
          ('DataCreditoAssessment_guard_global_usage')
        ) AS required(name)
        WHERE NOT EXISTS (
          SELECT 1 FROM pg_trigger
          WHERE tgname = required.name AND NOT tgisinternal AND tgenabled IN ('O', 'A')
        )
      ) AS "requiredTriggersPresent",
      EXISTS (
        SELECT 1
        FROM pg_trigger pending_guard
        INNER JOIN pg_proc pending_guard_function
          ON pending_guard_function.oid = pending_guard.tgfoid
        WHERE pending_guard.tgname = 'DataCreditoAssessment_guard_pending_global'
          AND pending_guard_function.proname = 'finser_guard_datacredito_pending_global'
          AND pending_guard.tgrelid = to_regclass('"DataCreditoAssessment"')
          AND NOT pending_guard.tgisinternal
          AND pending_guard.tgenabled IN ('O', 'A')
          AND pending_guard.tgtype = 7
          AND pending_guard.tgqual IS NOT NULL
          AND pg_get_triggerdef(pending_guard.oid, false) ILIKE '%status%'
          AND pg_get_triggerdef(pending_guard.oid, false) ILIKE '%PENDING%'
      ) AS "globalPendingGuardPresent",
      EXISTS (
        SELECT 1
        FROM pg_trigger usage_guard
        INNER JOIN pg_proc usage_guard_function
          ON usage_guard_function.oid = usage_guard.tgfoid
        WHERE usage_guard.tgname = 'DataCreditoAssessment_guard_global_usage'
          AND usage_guard_function.proname = 'finser_guard_datacredito_global_usage_v1'
          AND usage_guard.tgrelid = to_regclass('"DataCreditoAssessment"')
          AND NOT usage_guard.tgisinternal
          AND usage_guard.tgenabled IN ('O', 'A')
          AND usage_guard.tgtype = 19
          AND to_regprocedure('finser_has_bound_datacredito_draft_v1(uuid,integer)') IS NOT NULL
          AND pg_get_functiondef(usage_guard_function.oid) ILIKE '%finser_has_bound_datacredito_draft_v1%'
      ) AS "globalUsageGuardPresent"
  `);
  const state = rows[0];
  if (
    !state?.aliasPolicyTable ||
    !state.policyProfileTable ||
    !state.policyRevisionTable ||
    !state.assignmentAuditTable ||
    !state.aliasPolicyNotNull ||
    !state.policyProfileHasPrimaryKey ||
    !state.policyRevisionHasPrimaryKey ||
    !state.assignmentAuditHasPrimaryKey ||
    !state.requiredIndexesPresent ||
    !state.requiredTriggersPresent ||
    !state.globalPendingGuardPresent ||
    !state.globalUsageGuardPresent
  ) {
    throw schemaNotReady();
  }

  const columnRows = await prisma.$queryRawUnsafe<
    Array<{ columnName: string; isNotNull: boolean; tableName: string }>
  >(`
    SELECT c.relname AS "tableName", a.attname AS "columnName",
      a.attnotnull AS "isNotNull"
    FROM pg_attribute a
    INNER JOIN pg_class c ON c.oid = a.attrelid
    WHERE a.attrelid IN (
      to_regclass('"DataCreditoPolicyProfile"'),
      to_regclass('"DataCreditoPolicyRevision"'),
      to_regclass('"DataCreditoPolicyAssignmentAudit"')
    ) AND a.attnum > 0 AND NOT a.attisdropped
  `);
  const requiredColumns: Record<string, string[]> = {
    DataCreditoPolicyProfile: [
      "id", "name", "description", "active", "createdByUserId", "createdAt", "updatedAt",
    ],
    DataCreditoPolicyRevision: [
      "id", "profileId", "version", "policy", "createdByUserId", "createdAt",
    ],
    DataCreditoPolicyAssignmentAudit: [
      "id", "allyId", "previousPolicyId", "policyId", "actorUserId", "createdAt",
    ],
  };
  const nullableColumns = new Set([
    "DataCreditoPolicyProfile:description",
    "DataCreditoPolicyProfile:createdByUserId",
  ]);
  for (const [tableName, columns] of Object.entries(requiredColumns)) {
    for (const columnName of columns) {
      const column = columnRows.find(
        (candidate) =>
          candidate.tableName === tableName && candidate.columnName === columnName
      );
      if (
        !column ||
        (!nullableColumns.has(`${tableName}:${columnName}`) && !column.isNotNull)
      ) {
        throw schemaNotReady();
      }
    }
  }

  const constraints = await prisma.$queryRawUnsafe<
    Array<{
      constraintName: string;
      constraintType: string;
      deleteAction: string;
      isValid: boolean;
      referencedTable: string | null;
    }>
  >(`
    SELECT constraint_state.conname AS "constraintName",
      constraint_state.contype::text AS "constraintType",
      constraint_state.confdeltype::text AS "deleteAction",
      constraint_state.convalidated AS "isValid",
      referenced_table.relname AS "referencedTable"
    FROM pg_constraint constraint_state
    LEFT JOIN pg_class referenced_table
      ON referenced_table.oid = constraint_state.confrelid
    WHERE constraint_state.conname IN (
      'Aliado_dataCreditoPolicy_fkey',
      'DataCreditoPolicyRevision_profile_fkey',
      'DataCreditoAssessment_policyRevision_fkey',
      'DataCreditoAssessment_reusedFrom_fkey',
      'DataCreditoPolicyAssignmentAudit_ally_fkey',
      'DataCreditoPolicyAssignmentAudit_previous_fkey',
      'DataCreditoPolicyAssignmentAudit_policy_fkey'
    )
  `);
  const constraintMap = new Map(
    constraints.map((constraint) => [constraint.constraintName, constraint])
  );
  const requiredForeignKeys: Array<[string, string, string]> = [
    ["Aliado_dataCreditoPolicy_fkey", "DataCreditoPolicyProfile", "r"],
    ["DataCreditoPolicyRevision_profile_fkey", "DataCreditoPolicyProfile", "r"],
    ["DataCreditoAssessment_policyRevision_fkey", "DataCreditoPolicyRevision", "r"],
    ["DataCreditoAssessment_reusedFrom_fkey", "DataCreditoAssessment", "c"],
    ["DataCreditoPolicyAssignmentAudit_ally_fkey", "Aliado", "r"],
    ["DataCreditoPolicyAssignmentAudit_previous_fkey", "DataCreditoPolicyProfile", "r"],
    ["DataCreditoPolicyAssignmentAudit_policy_fkey", "DataCreditoPolicyProfile", "r"],
  ];
  if (
    requiredForeignKeys.some(([name, referencedTable, deleteAction]) => {
      const constraint = constraintMap.get(name);
      return (
        constraint?.constraintType !== "f" ||
        !constraint.isValid ||
        constraint.referencedTable !== referencedTable ||
        constraint.deleteAction !== deleteAction
      );
    })
  ) {
    throw schemaNotReady();
  }
}

async function verifyDataCreditoDailyQuotaSchema() {
  const tableRows = await prisma.$queryRawUnsafe<
    Array<{
      allyDailyQuotaColumnPresent: boolean;
      auditHasPrimaryKey: boolean;
      auditTable: string | null;
      usageHasPrimaryKey: boolean;
      usageTable: string | null;
    }>
  >(`
    SELECT
      to_regclass('"DataCreditoDailyQuotaUsage"')::text AS "usageTable",
      to_regclass('"DataCreditoDailyQuotaAudit"')::text AS "auditTable",
      EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = to_regclass('"Aliado"')
          AND attname = 'dataCreditoDailyQueryLimit'
          AND attnum > 0 AND NOT attisdropped
      ) AS "allyDailyQuotaColumnPresent",
      EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = to_regclass('"DataCreditoDailyQuotaUsage"')
          AND contype = 'p'
      ) AS "usageHasPrimaryKey",
      EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = to_regclass('"DataCreditoDailyQuotaAudit"')
          AND contype = 'p'
      ) AS "auditHasPrimaryKey"
  `);
  const tableState = tableRows[0];
  if (
    !tableState?.allyDailyQuotaColumnPresent ||
    !tableState.usageTable ||
    !tableState.auditTable ||
    !tableState.usageHasPrimaryKey ||
    !tableState.auditHasPrimaryKey
  ) {
    throw schemaNotReady();
  }

  const columnRows = await prisma.$queryRawUnsafe<
    Array<{ columnName: string; isNotNull: boolean; tableName: string }>
  >(`
    SELECT c.relname AS "tableName", a.attname AS "columnName",
      a.attnotnull AS "isNotNull"
    FROM pg_attribute a
    INNER JOIN pg_class c ON c.oid = a.attrelid
    WHERE a.attrelid IN (
      to_regclass('"DataCreditoDailyQuotaUsage"'),
      to_regclass('"DataCreditoDailyQuotaAudit"')
    ) AND a.attnum > 0 AND NOT a.attisdropped
  `);
  const requiredColumns: Record<string, string[]> = {
    DataCreditoDailyQuotaUsage: [
      "allyId", "businessDate", "usedCount", "createdAt", "updatedAt",
    ],
    DataCreditoDailyQuotaAudit: [
      "id", "allyId", "previousLimit", "dailyLimit", "actorUserId",
      "requestCorrelationId", "reason", "createdAt",
    ],
  };
  const nullableColumns = new Set([
    "DataCreditoDailyQuotaAudit:previousLimit",
    "DataCreditoDailyQuotaAudit:dailyLimit",
    "DataCreditoDailyQuotaAudit:reason",
  ]);
  for (const [tableName, columns] of Object.entries(requiredColumns)) {
    for (const columnName of columns) {
      const column = columnRows.find(
        (candidate) =>
          candidate.tableName === tableName && candidate.columnName === columnName
      );
      if (
        !column ||
        (!nullableColumns.has(`${tableName}:${columnName}`) && !column.isNotNull)
      ) {
        throw schemaNotReady();
      }
    }
  }

  const constraintRows = await prisma.$queryRawUnsafe<
    Array<{
      constraintName: string;
      constraintType: string;
      deleteAction: string;
      isValid: boolean;
      referencedTable: string | null;
      tableName: string;
    }>
  >(`
    SELECT constraint_state.conname AS "constraintName",
      constraint_state.contype::text AS "constraintType",
      constraint_state.confdeltype::text AS "deleteAction",
      constraint_state.convalidated AS "isValid",
      referenced_table.relname AS "referencedTable",
      source_table.relname AS "tableName"
    FROM pg_constraint constraint_state
    INNER JOIN pg_class source_table
      ON source_table.oid = constraint_state.conrelid
    LEFT JOIN pg_class referenced_table
      ON referenced_table.oid = constraint_state.confrelid
    WHERE constraint_state.conrelid IN (
      to_regclass('"Aliado"'),
      to_regclass('"DataCreditoDailyQuotaUsage"'),
      to_regclass('"DataCreditoDailyQuotaAudit"')
    )
  `);
  const constraints = new Map(
    constraintRows.map((row) => [`${row.tableName}:${row.constraintName}`, row])
  );
  const validCheck = (tableName: string, constraintName: string) => {
    const constraint = constraints.get(`${tableName}:${constraintName}`);
    return constraint?.constraintType === "c" && constraint.isValid;
  };
  const validAllyForeignKey = (tableName: string, constraintName: string) => {
    const constraint = constraints.get(`${tableName}:${constraintName}`);
    return (
      constraint?.constraintType === "f" &&
      constraint.deleteAction === "r" &&
      constraint.isValid &&
      constraint.referencedTable === "Aliado"
    );
  };
  if (
    !validCheck("Aliado", "Aliado_dataCreditoDailyQueryLimit_check") ||
    !validCheck(
      "DataCreditoDailyQuotaUsage",
      "DataCreditoDailyQuotaUsage_used_check"
    ) ||
    !validCheck(
      "DataCreditoDailyQuotaAudit",
      "DataCreditoDailyQuotaAudit_previous_limit_check"
    ) ||
    !validCheck(
      "DataCreditoDailyQuotaAudit",
      "DataCreditoDailyQuotaAudit_daily_limit_check"
    ) ||
    !validAllyForeignKey(
      "DataCreditoDailyQuotaUsage",
      "DataCreditoDailyQuotaUsage_ally_fkey"
    ) ||
    !validAllyForeignKey(
      "DataCreditoDailyQuotaAudit",
      "DataCreditoDailyQuotaAudit_ally_fkey"
    )
  ) {
    throw schemaNotReady();
  }

  const indexRows = await prisma.$queryRawUnsafe<
    Array<
      DataCreditoSchemaIndexMetadata & {
        indexName: string;
        tableName: string;
      }
    >
  >(`
    SELECT
      ARRAY(
        SELECT indexed_attribute.attname::text
        FROM unnest(index_state.indkey::smallint[]) WITH ORDINALITY
          AS index_key(attnum, position)
        LEFT JOIN pg_attribute indexed_attribute
          ON indexed_attribute.attrelid = index_state.indrelid
          AND indexed_attribute.attnum = index_key.attnum
          AND index_key.attnum > 0
        WHERE index_key.position <= index_state.indnkeyatts
        ORDER BY index_key.position
      ) AS "columnNames",
      ARRAY(
        SELECT CASE
          WHEN index_key.attnum = 0 THEN pg_get_indexdef(
            index_state.indexrelid,
            index_key.position::integer,
            false
          )
          ELSE NULL
        END
        FROM unnest(index_state.indkey::smallint[]) WITH ORDINALITY
          AS index_key(attnum, position)
        WHERE index_key.position <= index_state.indnkeyatts
        ORDER BY index_key.position
      ) AS "expressionDefinitions",
      index_class.relname AS "indexName",
      index_table.relname AS "tableName",
      index_state.indisunique AS "isUnique",
      index_state.indisvalid AS "isValid",
      pg_get_expr(index_state.indpred, index_state.indrelid) AS "predicate"
    FROM pg_index index_state
    INNER JOIN pg_class index_class ON index_class.oid = index_state.indexrelid
    INNER JOIN pg_class index_table ON index_table.oid = index_state.indrelid
    WHERE index_state.indrelid IN (
      to_regclass('"DataCreditoDailyQuotaUsage"'),
      to_regclass('"DataCreditoDailyQuotaAudit"')
    )
  `);
  const index = (tableName: string, indexName: string) =>
    indexRows.find(
      (candidate) =>
        candidate.tableName === tableName && candidate.indexName === indexName
    );
  if (
    !matchesDataCreditoSchemaIndex(
      index("DataCreditoDailyQuotaUsage", "DataCreditoDailyQuotaUsage_pkey"),
      {
        keys: [{ column: "allyId" }, { column: "businessDate" }],
        predicate: null,
        unique: true,
      }
    ) ||
    !matchesDataCreditoSchemaIndex(
      index("DataCreditoDailyQuotaAudit", "DataCreditoDailyQuotaAudit_pkey"),
      {
        keys: [{ column: "id" }],
        predicate: null,
        unique: true,
      }
    ) ||
    !matchesDataCreditoSchemaIndex(
      index(
        "DataCreditoDailyQuotaAudit",
        "DataCreditoDailyQuotaAudit_ally_created_idx"
      ),
      {
        keys: [{ column: "allyId" }, { column: "createdAt" }],
        predicate: null,
        unique: false,
      }
    )
  ) {
    throw schemaNotReady();
  }
}

async function verifyDataCreditoBranchDailyQuotaSchema() {
  const columns = await prisma.$queryRawUnsafe<Array<{
    tableName: string; columnName: string; typeName: string; isNotNull: boolean; defaultValue: string | null;
  }>>(`
    SELECT table_state.relname AS "tableName", attribute.attname AS "columnName",
      attribute.atttypid::regtype::text AS "typeName", attribute.attnotnull AS "isNotNull",
      pg_get_expr(column_default.adbin, column_default.adrelid) AS "defaultValue"
    FROM pg_attribute attribute
    INNER JOIN pg_class table_state ON table_state.oid = attribute.attrelid
    LEFT JOIN pg_attrdef column_default ON column_default.adrelid = attribute.attrelid
      AND column_default.adnum = attribute.attnum
    WHERE attribute.attrelid IN (to_regclass('"Aliado"'), to_regclass('"Sede"'),
      to_regclass('"DataCreditoAssessment"'), to_regclass('"DataCreditoBranchDailyQuotaUsage"'),
      to_regclass('"DataCreditoBranchDailyQuotaAudit"'))
      AND attribute.attnum > 0 AND NOT attribute.attisdropped
  `);
  const required: Array<[string, string, string, boolean]> = [
    ["Aliado", "dataCreditoBranchQuotaEnabled", "boolean", true],
    ["Sede", "dataCreditoDailyQueryLimit", "integer", false],
    ["DataCreditoAssessment", "dailyQuotaBusinessDate", "date", false],
    ...["allyId", "branchId", "usedCount"].map((column): [string, string, string, boolean] => ["DataCreditoBranchDailyQuotaUsage", column, "integer", true]),
    ["DataCreditoBranchDailyQuotaUsage", "businessDate", "date", true],
    ...["createdAt", "updatedAt"].map((column): [string, string, string, boolean] => ["DataCreditoBranchDailyQuotaUsage", column, "timestamp without time zone", true]),
    ["DataCreditoBranchDailyQuotaAudit", "id", "uuid", true],
    ["DataCreditoBranchDailyQuotaAudit", "allyId", "integer", true],
    ["DataCreditoBranchDailyQuotaAudit", "actorUserId", "integer", true],
    ["DataCreditoBranchDailyQuotaAudit", "requestCorrelationId", "uuid", true],
    ...["previousEnabled", "enabled"].map((column): [string, string, string, boolean] => ["DataCreditoBranchDailyQuotaAudit", column, "boolean", true]),
    ...["previousLimits", "limits"].map((column): [string, string, string, boolean] => ["DataCreditoBranchDailyQuotaAudit", column, "jsonb", true]),
    ["DataCreditoBranchDailyQuotaAudit", "reason", "character varying", false],
    ["DataCreditoBranchDailyQuotaAudit", "createdAt", "timestamp without time zone", true],
  ];
  if (required.some(([table, column, type, notNull]) => !columns.some((state) =>
    state.tableName === table && state.columnName === column && state.typeName === type && state.isNotNull === notNull
  )) || !columns.some((state) => state.tableName === "Aliado" && state.columnName === "dataCreditoBranchQuotaEnabled" && state.defaultValue === "false")) {
    throw schemaNotReady();
  }
  const constraints = await prisma.$queryRawUnsafe<Array<{
    tableName: string; name: string; kind: string; valid: boolean; deleteAction: string; referencedTable: string | null;
  }>>(`
    SELECT source.relname AS "tableName", state.conname AS name, state.contype::text AS kind,
      state.convalidated AS valid, state.confdeltype::text AS "deleteAction", target.relname AS "referencedTable"
    FROM pg_constraint state INNER JOIN pg_class source ON source.oid = state.conrelid
    LEFT JOIN pg_class target ON target.oid = state.confrelid
    WHERE state.conrelid IN (to_regclass('"Sede"'), to_regclass('"DataCreditoBranchDailyQuotaUsage"'),
      to_regclass('"DataCreditoBranchDailyQuotaAudit"'))
  `);
  const checks = [
    ["Sede", "Sede_dataCreditoDailyQueryLimit_check"],
    ["DataCreditoBranchDailyQuotaUsage", "DataCreditoBranchDailyQuotaUsage_used_check"],
    ["DataCreditoBranchDailyQuotaAudit", "DataCreditoBranchDailyQuotaAudit_previous_limits_check"],
    ["DataCreditoBranchDailyQuotaAudit", "DataCreditoBranchDailyQuotaAudit_limits_check"],
  ];
  const foreignKeys = [
    ["DataCreditoBranchDailyQuotaUsage", "DataCreditoBranchDailyQuotaUsage_ally_fkey", "Aliado"],
    ["DataCreditoBranchDailyQuotaUsage", "DataCreditoBranchDailyQuotaUsage_branch_fkey", "Sede"],
    ["DataCreditoBranchDailyQuotaAudit", "DataCreditoBranchDailyQuotaAudit_ally_fkey", "Aliado"],
  ];
  if (checks.some(([table, name]) => !constraints.some((state) => state.tableName === table && state.name === name && state.kind === "c" && state.valid)) ||
    foreignKeys.some(([table, name, target]) => !constraints.some((state) => state.tableName === table && state.name === name && state.kind === "f" && state.valid && state.deleteAction === "r" && state.referencedTable === target))) {
    throw schemaNotReady();
  }
  const indexes = await prisma.$queryRawUnsafe<Array<{
    tableName: string; name: string; valid: boolean; unique: boolean; columns: string[];
  }>>(`
    SELECT source.relname AS "tableName", index_class.relname AS name,
      state.indisvalid AS valid, state.indisunique AS "unique",
      ARRAY(SELECT CASE WHEN key.attnum=0 THEN '' ELSE attribute.attname::text END
        FROM unnest(state.indkey::smallint[]) WITH ORDINALITY AS key(attnum,position)
        LEFT JOIN pg_attribute attribute ON attribute.attrelid=state.indrelid AND attribute.attnum=key.attnum
        WHERE key.position<=state.indnkeyatts ORDER BY key.position) AS columns
    FROM pg_index state INNER JOIN pg_class source ON source.oid=state.indrelid
    INNER JOIN pg_class index_class ON index_class.oid=state.indexrelid
    WHERE state.indrelid IN (to_regclass('"DataCreditoBranchDailyQuotaUsage"'),
      to_regclass('"DataCreditoBranchDailyQuotaAudit"'), to_regclass('"DataCreditoAssessment"'))
  `);
  const indexValid = (table: string, name: string, unique: boolean, expected: string[]) => indexes.some((state) =>
    state.tableName === table && state.name === name && state.valid && state.unique === unique && JSON.stringify(state.columns) === JSON.stringify(expected));
  if (!indexValid("DataCreditoBranchDailyQuotaUsage", "DataCreditoBranchDailyQuotaUsage_pkey", true, ["allyId", "branchId", "businessDate"]) ||
      !indexValid("DataCreditoBranchDailyQuotaAudit", "DataCreditoBranchDailyQuotaAudit_pkey", true, ["id"]) ||
      !indexValid("DataCreditoBranchDailyQuotaAudit", "DataCreditoBranchDailyQuotaAudit_ally_created_idx", false, ["allyId", "createdAt"]) ||
      !indexValid("DataCreditoAssessment", "DataCreditoAssessment_branch_quota_date_idx", false, ["aliadoId", "", "sedeId"])) {
    throw schemaNotReady();
  }
}

async function verifyDataCreditoSchema() {
  await verifyDataCreditoPolicyProfileSchema();
  await verifyDataCreditoDailyQuotaSchema();
  await verifyDataCreditoBranchDailyQuotaSchema();
  if (!await earlyRequerySchemaReady(prisma)) throw schemaNotReady();
  // The percentage trigger is verified only for drafts with an active policy.
  // Its absence must not disable ordinary inquiries, the wall or retention.
  const tableRows = await prisma.$queryRawUnsafe<
    Array<{
      adminAuditHasPrimaryKey: boolean;
      adminAuditTable: string | null;
      assessmentHasPrimaryKey: boolean;
      assessmentTable: string | null;
      policyHasPrimaryKey: boolean;
      policyTable: string | null;
      securePayloadHasPrimaryKey: boolean;
      securePayloadTable: string | null;
    }>
  >(`
    SELECT
      to_regclass('"DataCreditoPolicy"')::text AS "policyTable",
      to_regclass('"DataCreditoAssessment"')::text AS "assessmentTable",
      to_regclass('"DataCreditoAssessmentSecurePayload"')::text AS "securePayloadTable",
      to_regclass('"DataCreditoAdminAccessAudit"')::text AS "adminAuditTable",
      EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = to_regclass('"DataCreditoPolicy"') AND contype = 'p'
      ) AS "policyHasPrimaryKey",
      EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = to_regclass('"DataCreditoAssessment"') AND contype = 'p'
      ) AS "assessmentHasPrimaryKey",
      EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = to_regclass('"DataCreditoAssessmentSecurePayload"') AND contype = 'p'
      ) AS "securePayloadHasPrimaryKey",
      EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = to_regclass('"DataCreditoAdminAccessAudit"') AND contype = 'p'
      ) AS "adminAuditHasPrimaryKey"
  `);
  const tableState = tableRows[0];

  if (
    !tableState?.policyTable ||
    !tableState.assessmentTable ||
    !tableState.securePayloadTable ||
    !tableState.adminAuditTable ||
    !tableState.policyHasPrimaryKey ||
    !tableState.assessmentHasPrimaryKey ||
    !tableState.securePayloadHasPrimaryKey ||
    !tableState.adminAuditHasPrimaryKey
  ) {
    throw schemaNotReady();
  }

  const columnRows = await prisma.$queryRawUnsafe<
    Array<{ columnName: string; isNotNull: boolean; tableName: string }>
  >(`
    SELECT
      c.relname AS "tableName",
      a.attname AS "columnName",
      a.attnotnull AS "isNotNull"
    FROM pg_attribute a
    INNER JOIN pg_class c ON c.oid = a.attrelid
    WHERE a.attrelid IN (
      to_regclass('"DataCreditoPolicy"'),
      to_regclass('"DataCreditoAssessment"'),
      to_regclass('"DataCreditoAssessmentSecurePayload"'),
      to_regclass('"DataCreditoAdminAccessAudit"')
    )
      AND a.attnum > 0
      AND NOT a.attisdropped
  `);
  const policyColumns = new Set(
    columnRows
      .filter((row) => row.tableName === "DataCreditoPolicy")
      .map((row) => row.columnName)
  );
  const assessmentColumns = new Set(
    columnRows
      .filter((row) => row.tableName === "DataCreditoAssessment")
      .map((row) => row.columnName)
  );
  const securePayloadColumns = new Set(
    columnRows
      .filter((row) => row.tableName === "DataCreditoAssessmentSecurePayload")
      .map((row) => row.columnName)
  );
  const adminAuditColumns = new Set(
    columnRows
      .filter((row) => row.tableName === "DataCreditoAdminAccessAudit")
      .map((row) => row.columnName)
  );
  const policyNotNullColumns = new Set(
    columnRows
      .filter((row) => row.tableName === "DataCreditoPolicy" && row.isNotNull)
      .map((row) => row.columnName)
  );
  const assessmentNotNullColumns = new Set(
    columnRows
      .filter(
        (row) => row.tableName === "DataCreditoAssessment" && row.isNotNull
      )
      .map((row) => row.columnName)
  );

  const securePayloadNotNullColumns = new Set(
    columnRows
      .filter(
        (row) =>
          row.tableName === "DataCreditoAssessmentSecurePayload" && row.isNotNull
      )
      .map((row) => row.columnName)
  );
  const adminAuditNotNullColumns = new Set(
    columnRows
      .filter(
        (row) => row.tableName === "DataCreditoAdminAccessAudit" && row.isNotNull
      )
      .map((row) => row.columnName)
  );

  if (
    REQUIRED_POLICY_COLUMNS.some((column) => !policyColumns.has(column)) ||
    REQUIRED_ASSESSMENT_COLUMNS.some((column) => !assessmentColumns.has(column)) ||
    REQUIRED_SECURE_PAYLOAD_COLUMNS.some(
      (column) => !securePayloadColumns.has(column)
    ) ||
    REQUIRED_ADMIN_AUDIT_COLUMNS.some((column) => !adminAuditColumns.has(column)) ||
    REQUIRED_POLICY_NOT_NULL_COLUMNS.some(
      (column) => !policyNotNullColumns.has(column)
    ) ||
    REQUIRED_ASSESSMENT_NOT_NULL_COLUMNS.some(
      (column) => !assessmentNotNullColumns.has(column)
    ) ||
    REQUIRED_SECURE_PAYLOAD_NOT_NULL_COLUMNS.some(
      (column) => !securePayloadNotNullColumns.has(column)
    ) ||
    REQUIRED_ADMIN_AUDIT_NOT_NULL_COLUMNS.some(
      (column) => !adminAuditNotNullColumns.has(column)
    )
  ) {
    throw schemaNotReady();
  }

  const constraintRows = await prisma.$queryRawUnsafe<
    Array<{
      constraintName: string;
      constraintType: string;
      deleteAction: string;
      isValid: boolean;
      referencedTable: string | null;
      tableName: string;
    }>
  >(`
    SELECT
      constraint_state.conname AS "constraintName",
      constraint_state.contype::text AS "constraintType",
      constraint_state.confdeltype::text AS "deleteAction",
      constraint_state.convalidated AS "isValid",
      referenced_table.relname AS "referencedTable",
      source_table.relname AS "tableName"
    FROM pg_constraint constraint_state
    INNER JOIN pg_class source_table
      ON source_table.oid = constraint_state.conrelid
    LEFT JOIN pg_class referenced_table
      ON referenced_table.oid = constraint_state.confrelid
    WHERE constraint_state.conrelid IN (
      to_regclass('"DataCreditoAssessmentSecurePayload"'),
      to_regclass('"DataCreditoAdminAccessAudit"')
    )
  `);
  const constraints = new Map(
    constraintRows.map((row) => [
      `${row.tableName}:${row.constraintName}`,
      row,
    ])
  );
  const securePayloadForeignKey = constraints.get(
    "DataCreditoAssessmentSecurePayload:DataCreditoSecurePayload_assessment_fkey"
  );
  const adminAuditForeignKey = constraints.get(
    "DataCreditoAdminAccessAudit:DataCreditoAdminAudit_assessment_fkey"
  );
  const hasValidCascadeForeignKey = (
    constraint:
      | {
          constraintType: string;
          deleteAction: string;
          isValid: boolean;
          referencedTable: string | null;
        }
      | undefined
  ) =>
    constraint?.constraintType === "f" &&
    constraint.deleteAction === "c" &&
    constraint.isValid &&
    constraint.referencedTable === "DataCreditoAssessment";

  if (
    !hasValidCascadeForeignKey(securePayloadForeignKey) ||
    !hasValidCascadeForeignKey(adminAuditForeignKey) ||
    REQUIRED_SECURE_PAYLOAD_CHECKS.some(
      (name) =>
        constraints.get(`DataCreditoAssessmentSecurePayload:${name}`)
          ?.constraintType !== "c" ||
        !constraints.get(`DataCreditoAssessmentSecurePayload:${name}`)?.isValid
    ) ||
    REQUIRED_ADMIN_AUDIT_CHECKS.some(
      (name) =>
        constraints.get(`DataCreditoAdminAccessAudit:${name}`)?.constraintType !==
          "c" ||
        !constraints.get(`DataCreditoAdminAccessAudit:${name}`)?.isValid
    )
  ) {
    throw schemaNotReady();
  }

  const indexRows = await prisma.$queryRawUnsafe<
    Array<
      DataCreditoSchemaIndexMetadata & {
        indexName: string;
        tableName: string;
      }
    >
  >(`
    SELECT
      ARRAY(
        SELECT indexed_attribute.attname::text
        FROM unnest(index_state.indkey::smallint[]) WITH ORDINALITY
          AS index_key(attnum, position)
        LEFT JOIN pg_attribute indexed_attribute
          ON indexed_attribute.attrelid = index_state.indrelid
          AND indexed_attribute.attnum = index_key.attnum
          AND index_key.attnum > 0
        WHERE index_key.position <= index_state.indnkeyatts
        ORDER BY index_key.position
      ) AS "columnNames",
      ARRAY(
        SELECT CASE
          WHEN index_key.attnum = 0 THEN pg_get_indexdef(
            index_state.indexrelid,
            index_key.position::integer,
            false
          )
          ELSE NULL
        END
        FROM unnest(index_state.indkey::smallint[]) WITH ORDINALITY
          AS index_key(attnum, position)
        WHERE index_key.position <= index_state.indnkeyatts
        ORDER BY index_key.position
      ) AS "expressionDefinitions",
      index_class.relname AS "indexName",
      index_table.relname AS "tableName",
      index_state.indisunique AS "isUnique",
      index_state.indisvalid AS "isValid",
      pg_get_expr(index_state.indpred, index_state.indrelid) AS "predicate"
    FROM pg_index index_state
    INNER JOIN pg_class index_class ON index_class.oid = index_state.indexrelid
    INNER JOIN pg_class index_table ON index_table.oid = index_state.indrelid
    WHERE index_state.indrelid IN (
      to_regclass('"DataCreditoAssessment"'),
      to_regclass('"DataCreditoAssessmentSecurePayload"'),
      to_regclass('"DataCreditoAdminAccessAudit"')
    )
  `);
  const indexes = new Map(
    indexRows.map((row) => [`${row.tableName}:${row.indexName}`, row])
  );
  const assessmentIndex = (name: string) =>
    indexes.get(`DataCreditoAssessment:${name}`);
  const securePayloadIndex = (name: string) =>
    indexes.get(`DataCreditoAssessmentSecurePayload:${name}`);
  const adminAuditIndex = (name: string) =>
    indexes.get(`DataCreditoAdminAccessAudit:${name}`);
  const correlationIndex = assessmentIndex(
    "DataCreditoAssessment_correlation_key"
  );
  const identityPendingIndex = assessmentIndex(
    "DataCreditoAssessment_pending_key"
  );
  const pendingIndex = assessmentIndex(
    "DataCreditoAssessment_pending_document_key"
  );
  const reuseIndex = assessmentIndex(
    "DataCreditoAssessment_reuse_idx"
  );
  const reuseEnvironmentIndex = assessmentIndex(
    "DataCreditoAssessment_reuse_environment_idx"
  );
  const pendingGlobalIndex = assessmentIndex(
    "DataCreditoAssessment_pending_global_key"
  );
  const reuseGlobalIndex = assessmentIndex(
    "DataCreditoAssessment_reuse_global_idx"
  );
  const reuseEnvironmentGlobalIndex = assessmentIndex(
    "DataCreditoAssessment_reuse_environment_global_idx"
  );
  const creditUpdatedIndex = assessmentIndex(
    "DataCreditoAssessment_credit_updated_idx"
  );
  const secureKeyNonceIndex = securePayloadIndex(
    "DataCreditoSecurePayload_key_nonce_key"
  );
  const auditRetentionIndex = adminAuditIndex(
    "DataCreditoAdminAudit_retention_idx"
  );

  if (
    REQUIRED_ASSESSMENT_INDEXES.some(
      (index) => !assessmentIndex(index)?.isValid
    ) ||
    REQUIRED_SECURE_PAYLOAD_INDEXES.some(
      (index) => !securePayloadIndex(index)?.isValid
    ) ||
    REQUIRED_ADMIN_AUDIT_INDEXES.some(
      (index) => !adminAuditIndex(index)?.isValid
    ) ||
    !matchesDataCreditoSchemaIndex(correlationIndex, {
      keys: [{ column: "correlationId" }],
      predicate: null,
      unique: true,
    }) ||
    !matchesDataCreditoSchemaIndex(identityPendingIndex, {
      keys: [
        { column: "documentHash" },
        { column: "surnameHash" },
        { column: "platform" },
        { column: "policyRevisionId" },
        { column: "userId" },
        { expression: 'COALESCE("sellerId", 0)' },
        { column: "sedeId" },
        { expression: 'COALESCE("aliadoId", 0)' },
      ],
      predicate: "PENDING_STATUS",
      unique: true,
    }) ||
    !matchesDataCreditoSchemaIndex(pendingIndex, {
      keys: [
        { column: "documentHash" },
        { column: "providerEnvironment" },
        { expression: 'COALESCE("aliadoId", 0)' },
      ],
      predicate: "PENDING_STATUS",
      unique: true,
    }) ||
    !matchesDataCreditoSchemaIndex(reuseIndex, {
      keys: [
        { column: "documentHash" },
        { expression: 'COALESCE("aliadoId", 0)' },
        { column: "expiresAt" },
        { column: "createdAt" },
      ],
      predicate: null,
      unique: false,
    }) ||
    !matchesDataCreditoSchemaIndex(reuseEnvironmentIndex, {
      keys: [
        { column: "documentHash" },
        { column: "providerEnvironment" },
        { expression: 'COALESCE("aliadoId", 0)' },
        { column: "expiresAt" },
        { column: "createdAt" },
      ],
      predicate: null,
      unique: false,
    }) ||
    !matchesDataCreditoSchemaIndex(pendingGlobalIndex, {
      keys: [
        { column: "documentHash" },
        { column: "providerEnvironment" },
      ],
      predicate: "PENDING_STATUS",
      unique: true,
    }) ||
    !matchesDataCreditoSchemaIndex(reuseGlobalIndex, {
      keys: [
        { column: "documentHash" },
        { column: "expiresAt" },
        { column: "createdAt" },
      ],
      predicate: null,
      unique: false,
    }) ||
    !matchesDataCreditoSchemaIndex(reuseEnvironmentGlobalIndex, {
      keys: [
        { column: "documentHash" },
        { column: "providerEnvironment" },
        { column: "expiresAt" },
        { column: "createdAt" },
      ],
      predicate: null,
      unique: false,
    }) ||
    !matchesDataCreditoSchemaIndex(creditUpdatedIndex, {
      keys: [{ column: "creditId" }, { column: "updatedAt" }],
      predicate: null,
      unique: false,
    }) ||
    !matchesDataCreditoSchemaIndex(secureKeyNonceIndex, {
      keys: [{ column: "keyId" }, { column: "nonce" }],
      predicate: null,
      unique: true,
    }) ||
    !matchesDataCreditoSchemaIndex(auditRetentionIndex, {
      keys: [{ column: "retainedUntil" }],
      predicate: null,
      unique: false,
    })
  ) {
    throw schemaNotReady();
  }
}

async function initializeDataCreditoSchema() {
  if (process.env.NODE_ENV === "production") {
    await verifyDataCreditoSchema();
    return;
  }

  await setupDataCreditoSchema();
  await verifyDataCreditoSchema();
}

export async function ensureDataCreditoSchema() {
  if (!schemaPromise) {
    schemaPromise = initializeDataCreditoSchema().catch((error) => {
      schemaPromise = null;
      throw error;
    });
  }
  await schemaPromise;
}

async function getLatestDataCreditoPolicyRevision(
  profileId: string,
  database: DataCreditoQueryExecutor = prisma
) {
  const rows = await database.$queryRawUnsafe<DataCreditoPolicyRevisionRow[]>(
    `
      SELECT revision."id" AS "revisionId", revision."profileId",
        profile."name" AS "profileName",
        profile."description" AS "profileDescription",
        profile."active" AS "profileActive",
        revision."version", revision."policy", revision."createdByUserId",
        revision."createdAt"
      FROM "DataCreditoPolicyRevision" revision
      INNER JOIN "DataCreditoPolicyProfile" profile
        ON profile."id" = revision."profileId"
      WHERE revision."profileId" = $1
      ORDER BY revision."version" DESC
      LIMIT 1
    `,
    profileId
  );
  return policyFromRevisionRow(rows[0] || null);
}

export async function getCurrentDataCreditoPolicy() {
  await ensureDataCreditoSchema();
  return getLatestDataCreditoPolicyRevision(DEFAULT_DATACREDITO_POLICY_PROFILE_ID);
}

export async function getAssignedDataCreditoPolicy(
  allyId: number | null
): Promise<DataCreditoAssignedPolicyResolution> {
  await ensureDataCreditoSchema();
  if (!Number.isInteger(allyId) || Number(allyId) <= 0) {
    return { kind: "ALLY_NOT_FOUND", policy: null, profileId: null };
  }
  const rows = await prisma.$queryRawUnsafe<DataCreditoAssignedPolicyRow[]>(
    `
      SELECT ally."id" AS "allyId", ally."dataCreditoPolicyId" AS "policyId",
        profile."name" AS "profileName",
        profile."description" AS "profileDescription",
        profile."active" AS "profileActive",
        revision."id" AS "revisionId", revision."version", revision."policy",
        revision."createdByUserId", revision."createdAt"
      FROM "Aliado" ally
      LEFT JOIN "DataCreditoPolicyProfile" profile
        ON profile."id" = ally."dataCreditoPolicyId"
      LEFT JOIN LATERAL (
        SELECT candidate."id", candidate."version", candidate."policy",
          candidate."createdByUserId", candidate."createdAt"
        FROM "DataCreditoPolicyRevision" candidate
        WHERE candidate."profileId" = profile."id"
        ORDER BY candidate."version" DESC
        LIMIT 1
      ) revision ON true
      WHERE ally."id" = $1
      LIMIT 1
    `,
    allyId
  );
  const row = rows[0];
  if (!row) return { kind: "ALLY_NOT_FOUND", policy: null, profileId: null };
  if (!row.policyId || !row.profileName) {
    return { kind: "POLICY_NOT_ASSIGNED", policy: null, profileId: row.policyId };
  }
  if (!row.profileActive) {
    return { kind: "POLICY_INACTIVE", policy: null, profileId: row.policyId };
  }
  if (
    !row.revisionId ||
    row.version === null ||
    !row.createdAt ||
    row.createdByUserId === null
  ) {
    return { kind: "POLICY_NO_REVISION", policy: null, profileId: row.policyId };
  }
  const policy = policyFromRevisionRow({
    revisionId: row.revisionId,
    profileId: row.policyId,
    profileName: row.profileName,
    profileDescription: row.profileDescription,
    profileActive: row.profileActive,
    version: row.version,
    policy: row.policy,
    createdByUserId: row.createdByUserId,
    createdAt: row.createdAt,
  });
  if (!policy?.profileId || !policy.revisionId) {
    return { kind: "POLICY_NO_REVISION", policy: null, profileId: row.policyId };
  }
  return {
    kind: "READY",
    policy: policy as DataCreditoPolicy & { profileId: string; revisionId: string },
  };
}

export async function createDataCreditoPolicyRevision(input: {
  profileId: string;
  bands: DataCreditoPolicyBand[];
  financialSettings: DataCreditoPolicyFinancialSettings;
  priorityRules: DataCreditoPolicyPriorityRules;
  createdByUserId: number;
  expectedVersion?: number | null;
}) {
  await ensureDataCreditoSchema();
  if (!isUuid(input.profileId)) throw new DataCreditoPolicyNotFoundError();
  const bands = parseDataCreditoPolicyBands(input.bands);
  const financialSettings = parseDataCreditoPolicyFinancialSettings(
    input.financialSettings
  )!;
  const priorityRules = parseDataCreditoPolicyPriorityRules(
    input.priorityRules,
    { requireTotalDelinquency: true }
  )!;

  return prisma.$transaction(async (tx) => {
    if (input.profileId === DEFAULT_DATACREDITO_POLICY_PROFILE_ID) {
      await tx.$executeRawUnsafe(`LOCK TABLE "DataCreditoPolicy" IN EXCLUSIVE MODE`);
    }
    const profiles = await tx.$queryRawUnsafe<Array<{ active: boolean }>>(
      `SELECT "active" FROM "DataCreditoPolicyProfile" WHERE "id" = $1 FOR UPDATE`,
      input.profileId
    );
    if (!profiles[0]) throw new DataCreditoPolicyNotFoundError();
    if (!profiles[0].active) {
      throw new DataCreditoPolicyValidationError([
        "La politica inactiva no admite nuevas revisiones",
      ]);
    }
    const currentRows = await tx.$queryRawUnsafe<Array<{ version: number }>>(
      `
        SELECT "version" FROM "DataCreditoPolicyRevision"
        WHERE "profileId" = $1 ORDER BY "version" DESC LIMIT 1
      `,
      input.profileId
    );
    const currentVersion = currentRows[0]?.version ?? null;
    if (
      input.expectedVersion !== undefined &&
      input.expectedVersion !== currentVersion
    ) {
      throw new DataCreditoPolicyConflictError(currentVersion);
    }
    const nextVersion = (currentVersion || 0) + 1;
    const revisionId = randomUUID();
    await tx.$executeRawUnsafe(
      `
        INSERT INTO "DataCreditoPolicyRevision" (
          "id", "profileId", "version", "policy", "createdByUserId"
        ) VALUES ($1, $2, $3, $4::jsonb, $5)
      `,
      revisionId,
      input.profileId,
      nextVersion,
      JSON.stringify({ bands, financialSettings, priorityRules }),
      input.createdByUserId
    );
    if (input.profileId === DEFAULT_DATACREDITO_POLICY_PROFILE_ID) {
      await tx.$executeRawUnsafe(
        `
          INSERT INTO "DataCreditoPolicy" (
            "version", "policy", "createdByUserId"
          ) VALUES ($1, $2::jsonb, $3)
          ON CONFLICT ("version") DO NOTHING
        `,
        nextVersion,
        JSON.stringify({ bands, financialSettings, priorityRules }),
        input.createdByUserId
      );
    }
    return getLatestDataCreditoPolicyRevision(input.profileId, tx);
  });
}

export async function createDataCreditoPolicyVersion(input: {
  profileId?: string;
  bands: DataCreditoPolicyBand[];
  financialSettings: DataCreditoPolicyFinancialSettings;
  priorityRules: DataCreditoPolicyPriorityRules;
  createdByUserId: number;
  expectedVersion?: number | null;
}) {
  return createDataCreditoPolicyRevision({
    ...input,
    profileId: input.profileId || DEFAULT_DATACREDITO_POLICY_PROFILE_ID,
  });
}

export async function purgeExpiredDataCreditoAssessments() {
  await ensureDataCreditoSchema();
  const now = new Date();
  return prisma.$transaction(async (transaction) => {
    await transaction.$executeRawUnsafe(`
      DELETE FROM "DataCreditoEarlyRequeryAuthorization" WHERE "retainedUntil" <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')`);
    await transaction.$executeRawUnsafe(`
      DELETE FROM "DataCreditoPercentageAuthorization" WHERE "retainedUntil" <= CURRENT_TIMESTAMP`);
    await transaction.$executeRawUnsafe(
      `DELETE FROM "DataCreditoPercentageAttempt" t
       USING "DataCreditoAssessment" a
       WHERE t."assessmentId"=a.id AND a."retainedUntil"<$1`, now
    );
    // Remove evidence linked to the expiring record in the same transaction.
    // Orphaned attempts (e.g. after rollback to an older cron) use their own age.
    await transaction.$executeRawUnsafe(`
      DELETE FROM "DataCreditoPercentageAttempt" t USING "DataCreditoPercentageDecision" p
      WHERE p."solicitudId"=t."solicitudId"
        AND t."reservedAt"+make_interval(days=>p."retentionDays") <= CURRENT_TIMESTAMP
        AND NOT EXISTS (SELECT 1 FROM "DataCreditoAssessment" a WHERE a.id=t."assessmentId")`);
    await transaction.$executeRawUnsafe(`
      DELETE FROM "DataCreditoPercentageDecision" p
      WHERE NOT EXISTS (SELECT 1 FROM "DataCreditoPercentageAttempt" t WHERE t."solicitudId"=p."solicitudId")
        AND (EXISTS (SELECT 1 FROM "DataCreditoAssessment" a WHERE a.id=p."assessmentId" AND a."retainedUntil"<$1)
          OR (COALESCE(p."decidedAt",p."receivedAt")+make_interval(days=>p."retentionDays") <= CURRENT_TIMESTAMP
            AND NOT EXISTS (SELECT 1 FROM "DataCreditoAssessment" a WHERE a.id=p."assessmentId")))`, now);
    await transaction.$executeRawUnsafe(`
      UPDATE "CreditoBorrador" d SET "percentageContext"=NULL
      WHERE d."percentageContext" IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM "DataCreditoPercentageDecision" p WHERE p."solicitudId"=d.id)
        AND (EXISTS (SELECT 1 FROM "DataCreditoAssessment" a WHERE a.id=d."dataCreditoAssessmentId" AND a."retainedUntil"<$1)
          OR (d."createdAt"+make_interval(days=>(d."percentageContext"->>'retentionDays')::integer) <= CURRENT_TIMESTAMP
            AND NOT EXISTS (SELECT 1 FROM "DataCreditoAssessment" a WHERE a.id=d."dataCreditoAssessmentId")))`, now);
    await transaction.$executeRawUnsafe(
      `DELETE FROM "DataCreditoAdminAccessAudit" WHERE "retainedUntil" < $1`,
      now
    );
    return transaction.$executeRawUnsafe(
      `DELETE FROM "DataCreditoAssessment" WHERE "retainedUntil" < $1`,
      now
    );
  });
}

type ReusableDataCreditoAssessmentRow = DataCreditoAssessmentRow & {
  canonicalRootSurnameHash: string;
};

async function findReusableDataCreditoAssessment(
  input: {
    hashes: ReturnType<typeof buildDataCreditoIdentityHashes>;
    platform: DataCreditoPlatform;
    providerEnvironment: string;
    policyRevisionId: string;
    scope: DataCreditoAssessmentScope;
  },
  database: DataCreditoQueryExecutor
) {
  const rows = await database.$queryRawUnsafe<ReusableDataCreditoAssessmentRow[]>(
    `
      WITH canonical_root AS (
        SELECT root."id", root."surnameHash"
        FROM "DataCreditoAssessment" root
        WHERE root."reusedFromAssessmentId" IS NULL
          AND root."documentHash" = $1
          AND root."providerEnvironment" = $2
          AND root."status" IN ('APROBADO', 'RECHAZADO')
          AND root."expiresAt" > CURRENT_TIMESTAMP
          AND root."consumedAt" IS NULL
          AND NOT EXISTS (
            SELECT 1
            FROM "DataCreditoAssessment" consumed
            WHERE consumed."documentHash" = $1
              AND consumed."providerEnvironment" = $2
              AND consumed."status" IN ('APROBADO', 'RECHAZADO')
              AND consumed."expiresAt" > CURRENT_TIMESTAMP
              AND consumed."consumedAt" IS NOT NULL
              AND (
                COALESCE(consumed."reusedFromAssessmentId", consumed."id") = root."id"
                OR NOT EXISTS (
                  SELECT 1 FROM "Credito" prior_credit
                  WHERE prior_credit."id" = consumed."creditId"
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
        ORDER BY root."expiresAt" DESC, root."createdAt" DESC, root."id" DESC
        LIMIT 1
      )
      SELECT assessment.*,
        canonical_root."surnameHash" AS "canonicalRootSurnameHash"
      FROM canonical_root
      INNER JOIN "DataCreditoAssessment" assessment
        ON COALESCE(assessment."reusedFromAssessmentId", assessment."id") =
          canonical_root."id"
      WHERE assessment."documentHash" = $1
        AND assessment."providerEnvironment" = $2
        AND assessment."status" IN ('APROBADO', 'RECHAZADO')
        AND assessment."expiresAt" > CURRENT_TIMESTAMP
        AND assessment."consumedAt" IS NULL
        AND NOT EXISTS (
          SELECT 1
          FROM "DataCreditoAssessment" consumed
          WHERE consumed."documentHash" = $1
            AND consumed."providerEnvironment" = $2
            AND consumed."status" IN ('APROBADO', 'RECHAZADO')
            AND consumed."expiresAt" > CURRENT_TIMESTAMP
            AND consumed."consumedAt" IS NOT NULL
            AND (
              COALESCE(consumed."reusedFromAssessmentId", consumed."id") =
                canonical_root."id"
              OR NOT EXISTS (
                SELECT 1 FROM "Credito" prior_credit
                WHERE prior_credit."id" = consumed."creditId"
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
      ORDER BY (
        assessment."surnameHash" = $3
        AND assessment."platform" = $4
        AND assessment."userId" = $5
        AND assessment."sellerId" IS NOT DISTINCT FROM $6
        AND assessment."sedeId" = $7
        AND assessment."aliadoId" IS NOT DISTINCT FROM $8
        AND assessment."policyRevisionId" = $9
      ) DESC,
        assessment."createdAt" DESC, assessment."id" DESC
      LIMIT 1
    `,
    input.hashes.documentHash,
    input.providerEnvironment,
    input.hashes.surnameHash,
    input.platform,
    input.scope.userId,
    input.scope.sellerId,
    input.scope.sedeId,
    input.scope.aliadoId,
    input.policyRevisionId
  );
  return rows[0] || null;
}

async function findRecentConsumedDataCreditoAssessment(
  input: {
    documentHash: string;
    providerEnvironment: string;
  },
  database: DataCreditoQueryExecutor
) {
  const rows = await database.$queryRawUnsafe<DataCreditoAssessmentRow[]>(
    `
      SELECT assessment.*
      FROM "DataCreditoAssessment" assessment
      WHERE assessment."documentHash" = $1
        AND assessment."providerEnvironment" = $2
        AND assessment."status" IN ('APROBADO', 'RECHAZADO')
        AND assessment."expiresAt" > CURRENT_TIMESTAMP
        AND assessment."consumedAt" IS NOT NULL
        -- A spent offer stays immutable. Only an annulled or fully paid linked credit permits
        -- a separate paid inquiry with a new consent and a new assessment id.
        AND NOT EXISTS (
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
        )
      ORDER BY assessment."consumedAt" DESC,
        assessment."expiresAt" DESC, assessment."createdAt" DESC,
        assessment."id" DESC
      LIMIT 1
    `,
    input.documentHash,
    input.providerEnvironment
  );
  return rows[0] || null;
}

async function hasRecentDataCreditoReviewBlock(
  input: {
    documentHash: string;
    providerEnvironment: string;
  },
  database: DataCreditoQueryExecutor
) {
  const rows = await database.$queryRawUnsafe<Array<{ active: boolean }>>(
    `
      SELECT EXISTS (
        SELECT 1
        FROM "DataCreditoAssessment" assessment
        WHERE assessment."documentHash" = $1
          AND assessment."providerEnvironment" = $2
          AND assessment."status" = 'NO_EVALUADO'
          AND assessment."expiresAt" > CURRENT_TIMESTAMP
          AND (
            assessment."durationMs" IS NOT NULL
            OR assessment."errorCode" IN (
              'PROVIDER_OUTCOME_AMBIGUOUS', 'NO_EVALUABLE_INFORMATION',
              'TELCO_RISK_METRIC_UNAVAILABLE',
              'TOTAL_DELINQUENCY_RISK_METRIC_UNAVAILABLE', 'POLICY_NO_MATCH',
              'POLICY_SCORE_BAND_UNCONFIGURED'
            )
          )
      ) AS "active"
    `,
    input.documentHash,
    input.providerEnvironment
  );
  return Boolean(rows[0]?.active);
}

function dataCreditoAssessmentHasCurrentIdentityAndScope(
  row: DataCreditoAssessmentRow,
  input: DataCreditoAssessmentReuseInput
) {
  return (
    row.surnameHash === input.surnameHash &&
    row.platform === input.platform &&
    row.userId === input.userId &&
    row.sellerId === input.sellerId &&
    row.sedeId === input.sedeId &&
    row.aliadoId === input.aliadoId &&
    row.policyRevisionId === input.policyRevisionId
  );
}

async function hasActiveClaimForDataCreditoDocument(
  sourceRow: DataCreditoAssessmentRow,
  database: DataCreditoQueryExecutor
) {
  const rows = await database.$queryRawUnsafe<Array<{ active: boolean }>>(
    `
      SELECT EXISTS (
        SELECT 1
        FROM "DataCreditoAssessment" claimed
        WHERE claimed."documentHash" = $1
          AND claimed."providerEnvironment" = $2
          AND claimed."status" = 'APROBADO'
          AND claimed."claimTokenHash" IS NOT NULL
          AND claimed."claimExpiresAt" > CURRENT_TIMESTAMP
      ) AS "active"
    `,
    sourceRow.documentHash,
    sourceRow.providerEnvironment
  );
  return Boolean(rows[0]?.active);
}

type ReusableDataCreditoSecurePayloadRow = {
  assessmentId: string;
  correlationId: string;
  algorithm: string;
  keyId: string;
  aadVersion: number;
  plaintextVersion: number;
  nonce: Buffer;
  authTag: Buffer;
  ciphertext: Buffer;
  plaintextBytes: number;
};

type DataCreditoAssessmentResumeIdentityRow =
  ReusableDataCreditoSecurePayloadRow & {
    documentHash: string;
    surnameHash: string;
  };

export type DataCreditoAssessmentResumeIdentity = {
  documentNumber: string;
  firstSurname: string;
};

async function readReusableDataCreditoRiskContext(
  sourceRow: DataCreditoAssessmentRow,
  database: DataCreditoQueryExecutor
) {
  const rootId = sourceRow.reusedFromAssessmentId || sourceRow.id;
  const rows = await database.$queryRawUnsafe<ReusableDataCreditoSecurePayloadRow[]>(
    `
      SELECT root."id" AS "assessmentId", root."correlationId",
        secure."algorithm", secure."keyId", secure."aadVersion",
        secure."plaintextVersion", secure."nonce", secure."authTag",
        secure."ciphertext", secure."plaintextBytes"
      FROM "DataCreditoAssessment" root
      INNER JOIN "DataCreditoAssessmentSecurePayload" secure
        ON secure."assessmentId" = root."id"
      WHERE root."id" = $1
        AND root."retainedUntil" > CURRENT_TIMESTAMP
      LIMIT 1
    `,
    rootId
  );
  const row = rows[0];
  if (!row) {
    return {
      securePayloadAvailable: false as const,
      telcoDelinquentBalanceCop: null,
      telcoDelinquencyInformationAvailable: null,
      totalDelinquentBalanceCop: null,
      totalDelinquencyInformationAvailable: null,
    };
  }

  const envelope: Omit<
    DecryptDataCreditoSecureRecordInput,
    "assessmentId" | "correlationId"
  > = {
    algorithm: row.algorithm,
    keyId: row.keyId,
    aadVersion: row.aadVersion,
    plaintextVersion: row.plaintextVersion,
    nonce: row.nonce,
    authTag: row.authTag,
    ciphertext: row.ciphertext,
    plaintextBytes: row.plaintextBytes,
  };
  const secureRecord = decryptDataCreditoSecureRecord({
    assessmentId: row.assessmentId,
    correlationId: row.correlationId,
    ...envelope,
  });
  const riskSummary = buildDataCreditoAdminRiskSummary(
    secureRecord.providerPayload
  );
  const telcoDelinquentBalanceCop =
    riskSummary?.telcos.delinquentBalance ?? null;
  const telcoDelinquencyInformationAvailable =
    riskSummary?.telcos.available ?? null;
  const totalDelinquentBalanceCop =
    riskSummary?.totals?.delinquentBalance ?? null;
  const totalDelinquencyInformationAvailable =
    riskSummary === null
      ? null
      : riskSummary.indicatorValuesHaveInformation === false
        ? false
        : riskSummary.totals !== null
          ? true
          : null;

  return {
    securePayloadAvailable: true as const,
    telcoDelinquentBalanceCop,
    telcoDelinquencyInformationAvailable,
    totalDelinquentBalanceCop,
    totalDelinquencyInformationAvailable,
  };
}

async function cloneReusableDataCreditoAssessment(
  sourceRow: DataCreditoAssessmentRow,
  input: DataCreditoAssessmentReuseInput,
  database: DataCreditoQueryExecutor
) {
  const rootId = sourceRow.reusedFromAssessmentId || sourceRow.id;
  const revisionRows = await database.$queryRawUnsafe<DataCreditoPolicyRevisionRow[]>(
    `
      SELECT revision."id" AS "revisionId", revision."profileId",
        profile."name" AS "profileName",
        profile."description" AS "profileDescription",
        profile."active" AS "profileActive", revision."version",
        revision."policy", revision."createdByUserId", revision."createdAt"
      FROM "DataCreditoPolicyRevision" revision
      INNER JOIN "DataCreditoPolicyProfile" profile
        ON profile."id" = revision."profileId"
      WHERE revision."id" = $1
        AND revision."version" = $2
      LIMIT 1
    `,
    input.policyRevisionId,
    input.policyVersion
  );
  const currentPolicy = policyFromRevisionRow(revisionRows[0] || null);
  const telcoPriorityRuleEnabled =
    currentPolicy?.priorityRules?.telcoDelinquency.enabled === true;
  const totalPriorityRuleEnabled =
    currentPolicy?.priorityRules?.totalDelinquency?.enabled === true;
  const riskContext = telcoPriorityRuleEnabled || totalPriorityRuleEnabled
    ? await readReusableDataCreditoRiskContext(sourceRow, database)
    : null;
  if (
    (telcoPriorityRuleEnabled || totalPriorityRuleEnabled) &&
    !riskContext?.securePayloadAvailable
  ) {
    throw new DataCreditoStorageConfigurationError(
      "La consulta vigente no tiene un expediente cifrado disponible para aplicar la regla prioritaria de mora. No se realizo una nueva consulta.",
      "SCHEMA_NOT_READY"
    );
  }
  const reusableTelcoDelinquencyCop =
    riskContext?.telcoDelinquentBalanceCop;
  const reusableTelcoRiskMetricValid =
    typeof reusableTelcoDelinquencyCop === "number" &&
    Number.isSafeInteger(reusableTelcoDelinquencyCop) &&
    reusableTelcoDelinquencyCop >= 0;
  const reusableTelcoRiskMetricUnavailable =
    riskContext?.telcoDelinquencyInformationAvailable === null ||
    (riskContext?.telcoDelinquencyInformationAvailable === true &&
      !reusableTelcoRiskMetricValid);
  if (telcoPriorityRuleEnabled && reusableTelcoRiskMetricUnavailable) {
    throw new DataCreditoStorageConfigurationError(
      "La consulta vigente no contiene una mora vigente Telcos valida para aplicar la regla prioritaria. No se realizo una nueva consulta.",
      "TELCO_RISK_METRIC_UNAVAILABLE"
    );
  }
  const telcoRejectionThresholdCop =
    currentPolicy?.priorityRules?.telcoDelinquency.rejectAboveCopByPlatform?.[
      input.platform
    ];
  const telcoPriorityRejection =
    telcoPriorityRuleEnabled &&
    riskContext?.telcoDelinquencyInformationAvailable === true &&
    reusableTelcoRiskMetricValid &&
    Number.isSafeInteger(telcoRejectionThresholdCop) &&
    telcoRejectionThresholdCop! > 0 &&
    reusableTelcoDelinquencyCop! > telcoRejectionThresholdCop!;
  const reusableTotalDelinquencyCop =
    riskContext?.totalDelinquentBalanceCop;
  const reusableTotalRiskMetricValid =
    typeof reusableTotalDelinquencyCop === "number" &&
    Number.isSafeInteger(reusableTotalDelinquencyCop) &&
    reusableTotalDelinquencyCop >= 0;
  const reusableTotalRiskMetricUnavailable =
    riskContext?.totalDelinquencyInformationAvailable === null ||
    riskContext?.totalDelinquencyInformationAvailable === undefined ||
    (riskContext.totalDelinquencyInformationAvailable === true &&
      !reusableTotalRiskMetricValid);
  if (
    totalPriorityRuleEnabled &&
    !telcoPriorityRejection &&
    reusableTotalRiskMetricUnavailable
  ) {
    throw new DataCreditoStorageConfigurationError(
      "La consulta vigente no contiene una mora vigente total valida para aplicar la regla prioritaria. No se realizo una nueva consulta.",
      "TOTAL_DELINQUENCY_RISK_METRIC_UNAVAILABLE"
    );
  }
  const resolution =
    currentPolicy && sourceRow.score !== null
      ? resolveDataCreditoDecision(
          currentPolicy,
          input.platform,
          sourceRow.score,
          telcoPriorityRuleEnabled || totalPriorityRuleEnabled
            ? {
                telcoDelinquentBalanceCop:
                  riskContext?.telcoDelinquentBalanceCop ?? null,
                telcoDelinquencyInformationAvailable:
                  riskContext?.telcoDelinquencyInformationAvailable ?? null,
                totalDelinquentBalanceCop:
                  riskContext?.totalDelinquentBalanceCop ?? null,
                totalDelinquencyInformationAvailable:
                  riskContext?.totalDelinquencyInformationAvailable ?? null,
              }
            : undefined
        )
      : null;
  if (!resolution) throw schemaNotReady();

  const rows = await database.$queryRawUnsafe<DataCreditoAssessmentRow[]>(
    `
      INSERT INTO "DataCreditoAssessment" (
        "id", "documentHash", "documentLast4", "surnameHash", "platform",
        "providerEnvironment", "status", "score", "decision", "offer",
        "policyVersion", "policyRevisionId", "reusedFromAssessmentId",
        "consentVersion", "consentHash", "consentAt", "userId", "sellerId",
        "sedeId", "aliadoId", "ipHash", "userAgentHash", "correlationId",
        "transactionCode", "providerStatus", "errorCode", "durationMs",
        "expiresAt", "retainedUntil"
      )
      SELECT $1, source."documentHash", source."documentLast4",
        $3, $4, source."providerEnvironment",
        $5, source."score", $5, $6::jsonb,
        $7, $8, $2,
        $9, $10, $11, $12, $13, $14, $15, $16, $17, $18,
        source."transactionCode", source."providerStatus", NULL,
        source."durationMs", source."expiresAt", source."retainedUntil"
      FROM "DataCreditoAssessment" source
      WHERE source."id" = $19
        AND source."status" IN ('APROBADO', 'RECHAZADO')
        AND source."expiresAt" > CURRENT_TIMESTAMP
        AND source."consumedAt" IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM "DataCreditoAssessment" consumed
          WHERE consumed."documentHash" = source."documentHash"
            AND consumed."providerEnvironment" = source."providerEnvironment"
            AND consumed."status" IN ('APROBADO', 'RECHAZADO')
            AND consumed."expiresAt" > CURRENT_TIMESTAMP
            AND consumed."consumedAt" IS NOT NULL
            AND (
              COALESCE(consumed."reusedFromAssessmentId", consumed."id") =
                COALESCE(source."reusedFromAssessmentId", source."id")
              OR NOT EXISTS (
                SELECT 1 FROM "Credito" prior_credit
                WHERE prior_credit."id" = consumed."creditId"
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
        AND NOT EXISTS (
          SELECT 1 FROM "DataCreditoAssessment" claimed
          WHERE claimed."documentHash" = source."documentHash"
            AND claimed."providerEnvironment" = source."providerEnvironment"
            AND claimed."status" = 'APROBADO'
              AND claimed."claimTokenHash" IS NOT NULL
            AND claimed."claimExpiresAt" > CURRENT_TIMESTAMP
        )
      RETURNING *
    `,
    randomUUID(),
    rootId,
    input.surnameHash,
    input.platform,
    resolution.decision,
    JSON.stringify(resolution.offer),
    input.policyVersion,
    input.policyRevisionId,
    DATACREDITO_CONSENT_VERSION,
    DATACREDITO_CONSENT_HASH,
    input.consentAt,
    input.userId,
    input.sellerId,
    input.sedeId,
    input.aliadoId,
    input.ipHash,
    input.userAgentHash,
    input.correlationId,
    sourceRow.id
  );
  return rows[0] || null;
}

async function tryReuseDataCreditoAssessment(
  input: DataCreditoAssessmentReuseInput,
  database: DataCreditoQueryExecutor
): Promise<
  Extract<
    DataCreditoAssessmentReservation,
    { kind: "REUSED" | "IN_PROGRESS" | "IDENTITY_MISMATCH" }
  > | null
> {
  const reusable = await findReusableDataCreditoAssessment(
    {
      hashes: {
        documentHash: input.documentHash,
        documentLast4: input.documentLast4,
        surnameHash: input.surnameHash,
      },
      platform: input.platform,
      providerEnvironment: input.providerEnvironment,
      policyRevisionId: input.policyRevisionId,
      scope: input,
    },
    database
  );
  if (!reusable) return null;
  if (reusable.canonicalRootSurnameHash !== input.surnameHash) {
    return { kind: "IDENTITY_MISMATCH" };
  }
  if (await hasActiveClaimForDataCreditoDocument(reusable, database)) {
    return { kind: "IN_PROGRESS" };
  }
  if (dataCreditoAssessmentHasCurrentIdentityAndScope(reusable, input)) {
    return { kind: "REUSED", assessment: reusable };
  }
  const clone = await cloneReusableDataCreditoAssessment(reusable, input, database);
  if (clone) return { kind: "REUSED", assessment: clone };
  if (await hasActiveClaimForDataCreditoDocument(reusable, database)) {
    return { kind: "IN_PROGRESS" };
  }
  return null;
}

function dataCreditoDocumentLockKey(input: {
  documentHash: string;
  providerEnvironment: string;
}) {
  return [
    "datacredito-document",
    input.providerEnvironment,
    input.documentHash,
  ].join(":");
}

export async function reuseDataCreditoAssessment(
  input: DataCreditoAssessmentReuseInput
): Promise<
  Extract<
    DataCreditoAssessmentReservation,
    {
      kind: "REUSED" | "IN_PROGRESS" | "ALREADY_CONSUMED" |
        "IDENTITY_MISMATCH" | "REQUIRES_REVIEW";
    }
  > | null
> {
  await ensureDataCreditoSchema();
  const staleMinutes = getDataCreditoPendingStaleMinutes();
  return prisma.$transaction(async (transaction) => {
    await transaction.$executeRawUnsafe(
      `SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0::bigint))`,
      dataCreditoDocumentLockKey(input)
    );
    const consumed = await findRecentConsumedDataCreditoAssessment(input, transaction);
    if (consumed) {
      return { kind: "ALREADY_CONSUMED", assessment: consumed };
    }
    if (await hasRecentDataCreditoReviewBlock(input, transaction)) {
      return { kind: "REQUIRES_REVIEW" };
    }
    const reusable = await tryReuseDataCreditoAssessment(input, transaction);
    if (reusable) return reusable;
    const pendingRows = await transaction.$queryRawUnsafe<Array<{ id: string }>>(
      `
        SELECT "id" FROM "DataCreditoAssessment"
        WHERE "status" = 'PENDING' AND "documentHash" = $1
          AND "providerEnvironment" = $2
          AND "createdAt" >= CURRENT_TIMESTAMP - ($3::integer * INTERVAL '1 minute')
        LIMIT 1
      `,
      input.documentHash,
      input.providerEnvironment,
      staleMinutes
    );
    return pendingRows.length ? { kind: "IN_PROGRESS" as const } : null;
  });
}

async function countRecentDataCreditoAssessments(
  input: {
    documentHash: string;
    scope: DataCreditoAssessmentScope;
  },
  database: DataCreditoQueryExecutor
) {
  const rows = await database.$queryRawUnsafe<Array<{ count: bigint }>>(
    `
      SELECT COUNT(*)::bigint AS "count"
      FROM "DataCreditoAssessment"
      WHERE "sedeId" = $1
        AND "aliadoId" IS NOT DISTINCT FROM $2
        AND "createdAt" >= CURRENT_TIMESTAMP - INTERVAL '15 minutes'
        AND ("userId" = $3 OR "documentHash" = $4)
    `,
    input.scope.sedeId,
    input.scope.aliadoId,
    input.scope.userId,
    input.documentHash
  );
  return Number(rows[0]?.count || 0);
}

export async function getDataCreditoQuotaSolicitudOwner(solicitudId: number) {
  const rows = await prisma.$queryRawUnsafe<
    Array<{ usuarioId: number; vendedorId: number | null; sedeId: number; aliadoId: number | null }>
  >(
    `
      SELECT d."usuarioId", d."vendedorId", d."sedeId", s."aliadoId"
      FROM "CreditoBorrador" d
      LEFT JOIN "Sede" s ON s."id" = d."sedeId"
      WHERE d."id" = $1
        AND d."estado" = 'ABIERTO'
        AND COALESCE(d."expiresAt", d."createdAt" + INTERVAL '15 days') > CURRENT_TIMESTAMP
      LIMIT 1
    `,
    solicitudId
  );
  return rows[0] || null;
}

export async function getDataCreditoDailyQuotaSnapshot(
  aliadoId: number | null,
  branchId: number | null = null
) {
  if (!Number.isInteger(aliadoId) || Number(aliadoId) <= 0) return null;
  await ensureDataCreditoSchema();
  const rows = await prisma.$queryRawUnsafe<
    Array<{
      limit: number | null; used: number; resetsAt: Date;
      branchQuotaEnabled: boolean; branchId: number | null;
      branchName: string | null; branchLimit: number | null; branchUsed: number;
    }>
  >(
    `
      WITH quota_clock AS MATERIALIZED (
        SELECT
          (clock_timestamp() AT TIME ZONE 'America/Bogota')::date AS "businessDate"
      )
      SELECT
        ally."dataCreditoDailyQueryLimit" AS "limit",
        COALESCE(usage."usedCount", 0)::integer AS "used",
        ally."dataCreditoBranchQuotaEnabled" AS "branchQuotaEnabled",
        branch."id" AS "branchId", branch."nombre" AS "branchName",
        branch."dataCreditoDailyQueryLimit" AS "branchLimit",
        COALESCE(branch_usage."usedCount", 0)::integer AS "branchUsed",
        ((quota_clock."businessDate" + 1)::timestamp
          AT TIME ZONE 'America/Bogota') AS "resetsAt"
      FROM "Aliado" ally
      CROSS JOIN quota_clock
      LEFT JOIN "DataCreditoDailyQuotaUsage" usage
        ON usage."allyId" = ally."id"
       AND usage."businessDate" = quota_clock."businessDate"
      LEFT JOIN "Sede" branch
        ON branch."id" = $2 AND branch."aliadoId" = ally."id"
       AND branch."activa" = true
      LEFT JOIN "DataCreditoBranchDailyQuotaUsage" branch_usage
        ON branch_usage."allyId" = ally."id"
       AND branch_usage."branchId" = branch."id"
       AND branch_usage."businessDate" = quota_clock."businessDate"
      WHERE ally."id" = $1
    `,
    aliadoId,
    branchId
  );
  const row = rows[0];
  if (!row) return null;
  const allyQuota = serializeDataCreditoDailyQuota(row);
  if (!row.branchQuotaEnabled) return allyQuota;
  if (!row.branchId || row.limit === null) throw schemaNotReady();
  const branchQuota = serializeDataCreditoDailyQuota({
    limit: row.branchLimit ?? 0, used: row.branchUsed, resetsAt: row.resetsAt,
  });
  return {
    ...(allyQuota.exhausted ? allyQuota : branchQuota),
    remaining: Math.min(allyQuota.remaining ?? 0, branchQuota.remaining ?? 0),
    scope: allyQuota.exhausted ? "ALLY" as const : "BRANCH" as const,
    branchId: row.branchId,
    branchName: row.branchName,
    allyQuota,
    branchQuota,
  };
}

type DataCreditoDailyQuotaState =
  | {
      allowed: true;
      limit: number | null;
      used: number;
      remaining: number | null;
      resetsAt: Date;
      businessDate: string;
    }
  | {
      allowed: false;
      scope: "ALLY" | "BRANCH";
      limit: number;
      used: number;
      remaining: 0;
      resetsAt: Date;
    };

async function reserveDataCreditoDailyQuota(
  aliadoId: number | null,
  database: DataCreditoQueryExecutor,
  branchId: number,
  beforeSpend?: () => Promise<boolean>
): Promise<DataCreditoDailyQuotaState | null> {
  if (!Number.isInteger(aliadoId) || Number(aliadoId) <= 0) {
    throw new DataCreditoStorageConfigurationError(
      "El usuario no tiene un aliado valido para reservar el cupo diario",
      "SCHEMA_NOT_READY"
    );
  }

  const allyRows = await database.$queryRawUnsafe<
    Array<{ dailyQueryLimit: number | null; branchQuotaEnabled: boolean }>
  >(
    `
      SELECT "dataCreditoDailyQueryLimit" AS "dailyQueryLimit",
        "dataCreditoBranchQuotaEnabled" AS "branchQuotaEnabled"
      FROM "Aliado"
      WHERE "id" = $1
      FOR UPDATE
    `,
    aliadoId
  );
  if (!allyRows[0]) {
    throw new DataCreditoStorageConfigurationError(
      "El aliado de la evaluacion no existe",
      "SCHEMA_NOT_READY"
    );
  }

  const limit = allyRows[0].dailyQueryLimit;
  if (
    limit !== null &&
    (!Number.isInteger(limit) || limit < 0 || limit > 10_000)
  ) {
    throw schemaNotReady();
  }

  // All quota writers lock the ally first. This serializes its shared total
  // across different branches and administrative budget changes.
  if (!Number.isInteger(branchId) || branchId <= 0) throw schemaNotReady();
  const branchRows = await database.$queryRawUnsafe<
    Array<{ dailyQueryLimit: number | null }>
  >(`
    SELECT "dataCreditoDailyQueryLimit" AS "dailyQueryLimit"
    FROM "Sede"
    WHERE "id" = $1 AND "aliadoId" = $2 AND "activa" = true
    FOR SHARE
  `, branchId, aliadoId);
  if (!branchRows[0]) throw schemaNotReady();
  const branchLimit = branchRows[0].dailyQueryLimit ?? 0;
  if (!Number.isInteger(branchLimit) || branchLimit < 0 || branchLimit > 10_000 ||
      (allyRows[0].branchQuotaEnabled && limit === null)) throw schemaNotReady();

  // Capture the Colombia date only after the ally lock was acquired. Both the
  // UPSERT and the exhaustion read reuse it, even if execution crosses midnight.
  const clockRows = await database.$queryRawUnsafe<
    Array<{ businessDate: string; resetsAt: Date }>
  >(`
    SELECT
      to_char(quota_clock."businessDate", 'YYYY-MM-DD') AS "businessDate",
      (
        (quota_clock."businessDate" + 1)::timestamp
        AT TIME ZONE 'America/Bogota'
      ) AS "resetsAt"
    FROM (
      SELECT
        (clock_timestamp() AT TIME ZONE 'America/Bogota')::date AS "businessDate"
    ) quota_clock
  `);
  const quotaClock = clockRows[0];
  if (!quotaClock || !/^\d{4}-\d{2}-\d{2}$/.test(quotaClock.businessDate)) {
    throw schemaNotReady();
  }

  const businessDate = quotaClock.businessDate;
  await syncDataCreditoBranchDailyQuotaUsage(database, Number(aliadoId), businessDate);
  const stateRows = await database.$queryRawUnsafe<
    Array<{ used: number; branchUsed: number }>
  >(`
    SELECT COALESCE(usage."usedCount", 0)::integer AS "used",
      COALESCE(branch_usage."usedCount", 0)::integer AS "branchUsed"
    FROM (SELECT 1) singleton
    LEFT JOIN "DataCreditoDailyQuotaUsage" usage
      ON usage."allyId" = $1 AND usage."businessDate" = $3::date
    LEFT JOIN "DataCreditoBranchDailyQuotaUsage" branch_usage
      ON branch_usage."allyId" = $1 AND branch_usage."branchId" = $2
     AND branch_usage."businessDate" = $3::date
  `, aliadoId, branchId, businessDate);
  const current = stateRows[0];
  if (!current) throw schemaNotReady();
  if (limit !== null && current.used >= limit) {
    return { allowed: false, scope: "ALLY", limit, used: current.used,
      remaining: 0, resetsAt: quotaClock.resetsAt };
  }
  if (allyRows[0].branchQuotaEnabled && current.branchUsed >= branchLimit) {
    return { allowed: false, scope: "BRANCH", limit: branchLimit, used: current.branchUsed,
      remaining: 0, resetsAt: quotaClock.resetsAt };
  }

  // Both limits and the decision use the same locked ally. A rejected request spends neither.
  if (beforeSpend && !(await beforeSpend())) return null;
  // Check both budgets before incrementing either; a denied branch never spends
  // the ally's budget. Both inserts and the pending assessment commit together.
  const rows = await database.$queryRawUnsafe<Array<{ used: number }>>(
    `
      INSERT INTO "DataCreditoDailyQuotaUsage" AS usage (
        "allyId", "businessDate", "usedCount", "createdAt", "updatedAt"
      )
      SELECT $1, $3::date, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
      WHERE $2::integer IS NULL OR $2::integer > 0
      ON CONFLICT ("allyId", "businessDate") DO UPDATE
      SET "usedCount" = usage."usedCount" + 1,
          "updatedAt" = CURRENT_TIMESTAMP
      WHERE $2::integer IS NULL OR usage."usedCount" < $2::integer
      RETURNING "usedCount" AS "used"
    `,
    aliadoId,
    limit,
    businessDate
  );
  const reserved = rows[0];
  if (reserved) {
    await database.$queryRawUnsafe(`
      INSERT INTO "DataCreditoBranchDailyQuotaUsage" AS usage (
        "allyId", "branchId", "businessDate", "usedCount", "createdAt", "updatedAt"
      ) VALUES ($1, $2, $3::date, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      ON CONFLICT ("allyId", "branchId", "businessDate") DO UPDATE
      SET "usedCount" = usage."usedCount" + 1, "updatedAt" = CURRENT_TIMESTAMP
      RETURNING "usedCount"
    `, aliadoId, branchId, businessDate);
    const used = Number(reserved.used);
    return {
      allowed: true,
      limit,
      used,
      remaining: limit === null ? null : Math.max(0, limit - used),
      resetsAt: quotaClock.resetsAt,
      businessDate,
    };
  }

  throw new Error("DATACREDITO_DAILY_QUOTA_RESERVATION_FAILED");
}

async function insertPendingDataCreditoAssessment(
  input: CreatePendingAssessmentInput & { dailyQuotaBusinessDate: string; solicitudId: number; percentageTracked: boolean },
  database: DataCreditoQueryExecutor
) {
  const ttlMinutes = getDataCreditoAssessmentTtlMinutes();
  const retentionDays = getDataCreditoRetentionDays();
  const id = randomUUID();
  const rows = await database.$queryRawUnsafe<DataCreditoAssessmentRow[]>(
    `
      INSERT INTO "DataCreditoAssessment" (
        "id", "documentHash", "documentLast4", "surnameHash", "platform",
        "providerEnvironment", "status", "policyVersion", "policyRevisionId",
        "consentVersion", "consentHash", "consentAt",
        "userId", "sellerId", "sedeId", "aliadoId", "ipHash", "userAgentHash",
        "correlationId", "expiresAt", "retainedUntil", "dailyQuotaBusinessDate",
        "percentageSolicitudId", "percentageTracked", "percentageUnitPriceCop"
      )
      VALUES (
        $1, $2, $3, $4, $5, $6, 'PENDING', $7, $8, $9, $10, $11,
        $12, $13, $14, $15, $16, $17, $18,
        CURRENT_TIMESTAMP + ($19::integer * INTERVAL '1 minute'),
        CURRENT_TIMESTAMP + ($20::integer * INTERVAL '1 day'), $21::date, $22, $23,
        (SELECT "unitPriceCop" FROM "DataCreditoPercentageControl" WHERE "allyId"=$15)
      )
      RETURNING *
    `,
    id,
    input.documentHash,
    input.documentLast4,
    input.surnameHash,
    input.platform,
    input.providerEnvironment,
    input.policyVersion,
    input.policyRevisionId,
    DATACREDITO_CONSENT_VERSION,
    DATACREDITO_CONSENT_HASH,
    input.consentAt,
    input.userId,
    input.sellerId,
    input.sedeId,
    input.aliadoId,
    input.ipHash,
    input.userAgentHash,
    input.correlationId,
    ttlMinutes,
    retentionDays,
    input.dailyQuotaBusinessDate,
    input.solicitudId,
    input.percentageTracked
  );
  return rows[0] || null;
}

export async function reserveDataCreditoAssessment(
  input: CreatePendingAssessmentInput & {
    solicitudId: number;
    percentageControlled: boolean;
    rateLimitMax?: number;
  }
): Promise<DataCreditoAssessmentReservation> {
  await ensureDataCreditoSchema();
  const rateLimitMax = input.rateLimitMax ?? getDataCreditoRateLimitMax();
  const staleMinutes = getDataCreditoPendingStaleMinutes();
  const actorLockKey = [
    "datacredito-rate",
    input.aliadoId || 0,
    input.sedeId,
    input.userId,
  ].join(":");
  const documentLockKey = dataCreditoDocumentLockKey(input);

  return prisma.$transaction(
    async (transaction) => {
      await transaction.$executeRawUnsafe(
        `SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0::bigint))`,
        actorLockKey
      );
      await transaction.$executeRawUnsafe(
        `SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0::bigint))`,
        documentLockKey
      );

      // The document lock is global for the provider environment. Only stale
      // work for that exact paid-query key may be released.
      await transaction.$executeRawUnsafe(
        `
          UPDATE "DataCreditoAssessment"
          SET "status" = 'NO_EVALUADO',
              "errorCode" = 'PROVIDER_OUTCOME_AMBIGUOUS',
              "updatedAt" = CURRENT_TIMESTAMP
          WHERE "status" = 'PENDING'
            AND "documentHash" = $1
            AND "providerEnvironment" = $2
            AND "createdAt" < CURRENT_TIMESTAMP - ($3::integer * INTERVAL '1 minute')
        `,
        input.documentHash,
        input.providerEnvironment,
        staleMinutes
      );

      const consumed = await findRecentConsumedDataCreditoAssessment(input, transaction);
      if (consumed) {
        return { kind: "ALREADY_CONSUMED", assessment: consumed };
      }
      if (await hasRecentDataCreditoReviewBlock(input, transaction)) {
        return { kind: "REQUIRES_REVIEW" };
      }
      const reusable = await tryReuseDataCreditoAssessment(input, transaction);
      if (reusable) return reusable;

      const activeRows = await transaction.$queryRawUnsafe<Array<{ id: string }>>(
        `
          SELECT "id"
          FROM "DataCreditoAssessment"
          WHERE "status" = 'PENDING'
            AND "documentHash" = $1
            AND "providerEnvironment" = $2
          LIMIT 1
        `,
        input.documentHash,
        input.providerEnvironment
      );
      if (activeRows.length) {
        return { kind: "IN_PROGRESS" };
      }

      // The early-release ledger is scoped globally to the document and
      // provider, and may be bound to a specific existing solicitud. The
      // assessment INSERT trigger records the reservation in this transaction.
      const earlyAuthorization = await findActiveEarlyRequeryAuthorization(transaction, input);
      if (!earlyRequeryMatchesTarget(earlyAuthorization, input.solicitudId)) {
        return { kind: "EARLY_REQUERY_TARGET_MISMATCH" };
      }

      const recentCount = await countRecentDataCreditoAssessments(
        { documentHash: input.documentHash, scope: input },
        transaction
      );
      if (recentCount >= rateLimitMax) {
        return { kind: "RATE_LIMITED" };
      }

      // Only new paid inquiries reach this point. Provider-side outcomes remain
      // consumed; an ordinary local pre-dispatch failure can compensate the exact
      // date reservation returned here.
      const slot: { value: Awaited<ReturnType<typeof assignPercentageSlot>> | null } = { value: null };
      const dailyQuota = await reserveDataCreditoDailyQuota(
        input.aliadoId,
        transaction,
        input.sedeId,
        input.percentageControlled ? async () => {
          slot.value = await assignPercentageSlot(transaction, input);
          return slot.value === "ALLOW";
        } : undefined
      );
      if (!dailyQuota) {
        if (slot.value === "REJECT") return { kind: "PERCENTAGE_REJECTED" };
        return { kind: "REQUIRES_REVIEW" };
      }
      if (!dailyQuota.allowed) {
        return {
          kind: "DAILY_QUOTA_EXHAUSTED",
          scope: dailyQuota.scope,
          limit: dailyQuota.limit,
          used: dailyQuota.used,
          remaining: 0,
          resetsAt: dailyQuota.resetsAt,
        };
      }

      const tracked = slot.value === "ALLOW";
      const assessment = await insertPendingDataCreditoAssessment(
        { ...input, percentageTracked: tracked, dailyQuotaBusinessDate: dailyQuota.businessDate }, transaction
      );
      if (!assessment) {
        throw new Error("DATACREDITO_ASSESSMENT_RESERVATION_FAILED");
      }

      if (tracked) await linkPercentageAttempt(transaction, input.solicitudId, assessment.id);
      return {
        kind: "CREATED",
        tracked,
        assessment,
        dailyQuotaReservation: {
          allyId: Number(input.aliadoId),
          branchId: input.sedeId,
          businessDate: dailyQuota.businessDate,
        },
      };
    },
    { maxWait: 5_000, timeout: 10_000 }
  );
}

export async function completeDataCreditoAssessment(input: CompleteAssessmentInput) {
  await ensureDataCreditoSchema();
  const rows = await prisma.$queryRawUnsafe<DataCreditoAssessmentRow[]>(
    `
      UPDATE "DataCreditoAssessment"
      SET "status" = $2,
          "score" = $3,
          "decision" = $2,
          "offer" = $4::jsonb,
          "transactionCode" = $5,
          "providerStatus" = $6,
          "durationMs" = $7,
          "errorCode" = NULL,
          "updatedAt" = CURRENT_TIMESTAMP
      WHERE "id" = $1 AND "status" = 'PENDING'
      RETURNING *
    `,
    input.id,
    input.decision,
    input.score,
    JSON.stringify(input.offer),
    input.transactionCode,
    input.providerStatus,
    input.durationMs
  );
  return rows[0] || null;
}

export async function failDataCreditoAssessment(input: {
  id: string;
  errorCode: string;
  transactionCode?: string | null;
  providerStatus?: string | null;
  durationMs?: number | null;
}) {
  await ensureDataCreditoSchema();
  const rows = await prisma.$queryRawUnsafe<DataCreditoAssessmentRow[]>(
    `
      UPDATE "DataCreditoAssessment"
      SET "status" = 'NO_EVALUADO',
          "errorCode" = $2,
          "transactionCode" = $3,
          "providerStatus" = $4,
          "durationMs" = $5,
          "updatedAt" = CURRENT_TIMESTAMP
      WHERE "id" = $1 AND "status" = 'PENDING'
      RETURNING *
    `,
    input.id,
    input.errorCode,
    input.transactionCode || null,
    input.providerStatus || null,
    input.durationMs ?? null
  );
  return rows[0] || null;
}

export async function failDataCreditoAssessmentBeforeProviderDispatch(input: {
  id: string;
  errorCode: string;
  dailyQuotaReservation: DataCreditoDailyQuotaReservation;
}) {
  await ensureDataCreditoSchema();
  const { allyId, branchId, businessDate } = input.dailyQuotaReservation;
  if (
    !Number.isInteger(allyId) ||
    allyId <= 0 ||
    !Number.isInteger(branchId) || branchId <= 0 ||
    !/^\d{4}-\d{2}-\d{2}$/.test(businessDate)
  ) {
    throw new Error("DATACREDITO_DAILY_QUOTA_RESERVATION_INVALID");
  }

  return prisma.$transaction(async (transaction) => {
    const failedRows = await transaction.$queryRawUnsafe<
      DataCreditoAssessmentRow[]
    >(
      `
        UPDATE "DataCreditoAssessment"
        SET "status" = 'NO_EVALUADO',
            "errorCode" = $2,
            "transactionCode" = NULL,
            "providerStatus" = NULL,
            "durationMs" = NULL,
            "updatedAt" = CURRENT_TIMESTAMP
        WHERE "id" = $1
          AND "status" = 'PENDING'
          AND "aliadoId" = $3
          AND "sedeId" = $4
          AND "dailyQuotaBusinessDate" = $5::date
        RETURNING *
      `,
      input.id,
      input.errorCode,
      allyId,
      branchId,
      businessDate
    );
    const failed = failedRows[0];
    if (!failed) return null;

    // Match stale-pending recovery's assessment-before-quota order. No branch
    // or usage row is locked until the ally lock is held.
    await transaction.$queryRawUnsafe(
      `SELECT "id" FROM "Aliado" WHERE "id" = $1 FOR UPDATE`, allyId
    );

    const compensatedRows = await transaction.$queryRawUnsafe<
      Array<{ usedCount: number }>
    >(
      `
        UPDATE "DataCreditoDailyQuotaUsage"
        SET "usedCount" = "usedCount" - 1,
            "updatedAt" = CURRENT_TIMESTAMP
        WHERE "allyId" = $1
          AND "businessDate" = $2::date
          AND "usedCount" > 0
        RETURNING "usedCount"
      `,
      allyId,
      businessDate
    );
    if (!compensatedRows[0]) {
      throw new Error("DATACREDITO_DAILY_QUOTA_COMPENSATION_FAILED");
    }
    const compensatedBranchRows = await transaction.$queryRawUnsafe<Array<{ usedCount: number }>>(`
      UPDATE "DataCreditoBranchDailyQuotaUsage"
      SET "usedCount" = "usedCount" - 1, "updatedAt" = CURRENT_TIMESTAMP
      WHERE "allyId" = $1 AND "branchId" = $2 AND "businessDate" = $3::date
        AND "usedCount" > 0
      RETURNING "usedCount"
    `, allyId, branchId, businessDate);
    if (!compensatedBranchRows[0]) {
      throw new Error("DATACREDITO_BRANCH_QUOTA_COMPENSATION_FAILED");
    }

    return failed;
  });
}

export async function getDataCreditoAssessmentById(id: string) {
  if (!isUuid(id)) return null;
  await ensureDataCreditoSchema();
  const rows = await prisma.$queryRawUnsafe<DataCreditoAssessmentRow[]>(
    `SELECT * FROM "DataCreditoAssessment" WHERE "id" = $1 LIMIT 1`,
    id
  );
  return rows[0] || null;
}

export async function getDataCreditoAssessmentResumeIdentity(
  id: string,
  expectedDocumentNumber: unknown
): Promise<DataCreditoAssessmentResumeIdentity | null> {
  if (!isUuid(id)) return null;
  const expectedDocument = normalizeDataCreditoDocument(expectedDocumentNumber);
  if (!expectedDocument) return null;

  await ensureDataCreditoSchema();
  const rows = await prisma.$queryRawUnsafe<
    DataCreditoAssessmentResumeIdentityRow[]
  >(
    `
      SELECT assessment."documentHash", assessment."surnameHash",
        root."id" AS "assessmentId", root."correlationId",
        secure."algorithm", secure."keyId", secure."aadVersion",
        secure."plaintextVersion", secure."nonce", secure."authTag",
        secure."ciphertext", secure."plaintextBytes"
      FROM "DataCreditoAssessment" assessment
      INNER JOIN "DataCreditoAssessment" root
        ON root."id" = COALESCE(
          assessment."reusedFromAssessmentId",
          assessment."id"
        )
      INNER JOIN "DataCreditoAssessmentSecurePayload" secure
        ON secure."assessmentId" = root."id"
      WHERE assessment."id" = $1
        AND assessment."retainedUntil" > CURRENT_TIMESTAMP
        AND root."retainedUntil" > CURRENT_TIMESTAMP
      LIMIT 1
    `,
    id
  );
  const row = rows[0];
  if (!row) return null;

  let secureRecord: ReturnType<typeof decryptDataCreditoSecureRecord>;
  try {
    secureRecord = decryptDataCreditoSecureRecord({
      assessmentId: row.assessmentId,
      correlationId: row.correlationId,
      algorithm: row.algorithm,
      keyId: row.keyId,
      aadVersion: row.aadVersion,
      plaintextVersion: row.plaintextVersion,
      nonce: row.nonce,
      authTag: row.authTag,
      ciphertext: row.ciphertext,
      plaintextBytes: row.plaintextBytes,
    });
  } catch {
    return null;
  }

  const documentNumber = normalizeDataCreditoDocument(
    secureRecord.documentNumber
  );
  const firstSurname = normalizeDataCreditoSurname(secureRecord.firstSurname);
  if (!documentNumber || !firstSurname || documentNumber !== expectedDocument) {
    return null;
  }

  const identity = buildDataCreditoIdentityHashes({
    documentNumber,
    firstSurname,
  });
  if (
    identity.documentHash !== row.documentHash ||
    identity.surnameHash !== row.surnameHash
  ) {
    return null;
  }

  return { documentNumber, firstSurname };
}

export async function getDataCreditoAssessmentDocumentState(
  row: Pick<
    DataCreditoAssessmentRow,
    "id" | "documentHash" | "providerEnvironment"
  >
) {
  await ensureDataCreditoSchema();
  const rows = await prisma.$queryRawUnsafe<
    Array<{ consumedElsewhere: boolean; inProgress: boolean }>
  >(
    `
      SELECT
        EXISTS (
          SELECT 1
          FROM "DataCreditoAssessment" consumed
          WHERE consumed."id" <> $1
            AND consumed."documentHash" = $2
            AND consumed."providerEnvironment" = $3
            AND consumed."status" IN ('APROBADO', 'RECHAZADO')
            AND (consumed."expiresAt" > CURRENT_TIMESTAMP OR EXISTS (
              SELECT 1 FROM "DataCreditoAssessment" same_family
              WHERE same_family."id" = $1
                AND COALESCE(same_family."reusedFromAssessmentId", same_family."id") =
                  COALESCE(consumed."reusedFromAssessmentId", consumed."id")
            ))
            AND consumed."consumedAt" IS NOT NULL
            AND (
              EXISTS (
                SELECT 1 FROM "DataCreditoAssessment" current_assessment
                WHERE current_assessment."id" = $1
                  AND COALESCE(current_assessment."reusedFromAssessmentId", current_assessment."id") =
                    COALESCE(consumed."reusedFromAssessmentId", consumed."id")
              )
              OR NOT EXISTS (
                SELECT 1 FROM "Credito" prior_credit
                WHERE prior_credit."id" = consumed."creditId"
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
        ) AS "consumedElsewhere",
        EXISTS (
          SELECT 1
          FROM "DataCreditoAssessment" claimed
          WHERE claimed."id" <> $1
            AND claimed."documentHash" = $2
            AND claimed."providerEnvironment" = $3
            AND claimed."status" = 'APROBADO'
            AND claimed."claimTokenHash" IS NOT NULL
            AND claimed."claimExpiresAt" > CURRENT_TIMESTAMP
        ) AS "inProgress"
    `,
    row.id,
    row.documentHash,
    row.providerEnvironment
  );
  return {
    consumedElsewhere: Boolean(rows[0]?.consumedElsewhere),
    inProgress: Boolean(rows[0]?.inProgress),
  };
}

export function dataCreditoAssessmentMatchesScope(
  row: DataCreditoAssessmentRow,
  scope: DataCreditoAssessmentScope
) {
  return (
    row.userId === scope.userId &&
    row.sellerId === scope.sellerId &&
    row.sedeId === scope.sedeId &&
    row.aliadoId === scope.aliadoId
  );
}

export async function readDataCreditoIdentitySource(row: DataCreditoAssessmentRow) {
  await ensureDataCreditoSchema();
  const rows = await prisma.$queryRawUnsafe<ReusableDataCreditoSecurePayloadRow[]>(    'SELECT root."id" AS "assessmentId", root."correlationId", secure."algorithm", secure."keyId", secure."aadVersion", secure."plaintextVersion", secure."nonce", secure."authTag", secure."ciphertext", secure."plaintextBytes" FROM "DataCreditoAssessment" root INNER JOIN "DataCreditoAssessmentSecurePayload" secure ON secure."assessmentId" = root."id" WHERE root."id" = $1 AND root."retainedUntil" > CURRENT_TIMESTAMP LIMIT 1',
    row.reusedFromAssessmentId || row.id
  );
  if (!rows[0]) return null;
  const source = decryptDataCreditoSecureRecord(rows[0]);
  if (buildDataCreditoIdentityHashes({ documentNumber: source.documentNumber, firstSurname: source.firstSurname }).documentHash !== row.documentHash) {
    throw new Error("DATACREDITO_IDENTITY_DOCUMENT_MISMATCH");
  }
  return source;
}

export function serializeDataCreditoAssessment(row: DataCreditoAssessmentRow) {
  const approved = row.status === "APROBADO";
  const financingTerms = approved
    ? resolveDataCreditoOfferFinancingTerms(row.platform, row.offer)
    : null;
  const financialSettings = approved
    ? parseDataCreditoPolicyFinancialSettings(row.offer?.financialSettings, {
        optional: true,
      })
    : null;
  const approvalExpiresAt = row.draftApprovalExpiresAt || row.expiresAt;
  return {
    assessmentId: row.id,
    platform: row.platform,
    status: row.status === "RECHAZADO" ? "RECHAZADO" : approved ? "APROBADO" : "NO_EVALUADO",
    expiresAt:
      approvalExpiresAt instanceof Date ? approvalExpiresAt.toISOString() : String(approvalExpiresAt),
    ...(row.draftApprovalExpiresAt ? {
      assessmentExpiresAt: row.expiresAt instanceof Date ? row.expiresAt.toISOString() : String(row.expiresAt),
    } : {}),
    offer: approved && financingTerms
      ? {
          initialPaymentPercentage: Number(row.offer?.initialPaymentPercentage),
          suretyPercentage: Number(row.offer?.suretyPercentage),
          maxFinancedAmount: Number(row.offer?.maxFinancedAmount),
          installmentCount: financingTerms.installmentCount,
          maxInstallmentAmount: financingTerms.maxInstallmentAmount,
          policyVersion: row.policyVersion,
          financialSettings,
        }
      : null,
  } as const;
}

export type DataCreditoAssessmentMatchInput = DataCreditoIdentityInput &
  DataCreditoAssessmentScope & {
    assessmentId: string;
    providerEnvironment: string;
    solicitudId?: number | null;
  };

export type DataCreditoAssessmentCreditClassification =
  | { status: "CONSUMED"; creditId: number }
  | { status: "CONSUMED_ELSEWHERE" }
  | { status: "EXPIRED" }
  | { status: "IN_PROGRESS" }
  | { status: "INVALID" };

function assessmentMatchParams(input: DataCreditoAssessmentMatchInput) {
  return {
    ...buildDataCreditoIdentityHashes(input),
    ...input,
  };
}

export async function classifyDataCreditoAssessmentForCredit(
  input: DataCreditoAssessmentMatchInput
): Promise<DataCreditoAssessmentCreditClassification> {
  if (!isUuid(input.assessmentId)) return { status: "INVALID" };

  await ensureDataCreditoSchema();
  const match = assessmentMatchParams(input);
  const rows = await prisma.$queryRawUnsafe<
    Array<{
      claimExpiresAt: Date | null;
      claimTokenHash: string | null;
      consumedAt: Date | null;
      creditId: number | null;
      expiresAt: Date | null;
      globalClaimActive: boolean;
      globalConsumedElsewhere: boolean;
      providerEnvironment: string;
      status: string;
    }>
  >(
    `
      SELECT
        assessment."status",
        assessment."expiresAt",
        assessment."claimTokenHash",
        assessment."claimExpiresAt",
        assessment."consumedAt",
        assessment."creditId",
        assessment."providerEnvironment",
        EXISTS (
          SELECT 1
          FROM "DataCreditoAssessment" consumed
          WHERE consumed."id" <> assessment."id"
            AND consumed."documentHash" = assessment."documentHash"
            AND consumed."providerEnvironment" = assessment."providerEnvironment"
            AND consumed."status" IN ('APROBADO', 'RECHAZADO')
            AND (consumed."expiresAt" > CURRENT_TIMESTAMP OR
              COALESCE(consumed."reusedFromAssessmentId", consumed."id") =
                COALESCE(assessment."reusedFromAssessmentId", assessment."id"))
            AND consumed."consumedAt" IS NOT NULL
            AND (
              COALESCE(consumed."reusedFromAssessmentId", consumed."id") =
                COALESCE(assessment."reusedFromAssessmentId", assessment."id")
              OR NOT EXISTS (
                SELECT 1 FROM "Credito" prior_credit
                WHERE prior_credit."id" = consumed."creditId"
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
        ) AS "globalConsumedElsewhere",
        EXISTS (
          SELECT 1
          FROM "DataCreditoAssessment" claimed
          WHERE claimed."documentHash" = assessment."documentHash"
            AND claimed."providerEnvironment" = assessment."providerEnvironment"
            AND claimed."status" = 'APROBADO'
            AND claimed."claimTokenHash" IS NOT NULL
            AND claimed."claimExpiresAt" > CURRENT_TIMESTAMP
        ) AS "globalClaimActive"
      FROM "DataCreditoAssessment" assessment
      WHERE assessment."id" = $1
        AND assessment."documentHash" = $2
        AND assessment."surnameHash" = $3
        AND assessment."platform" = $4
        AND assessment."userId" = $5
        AND assessment."sellerId" IS NOT DISTINCT FROM $6
        AND assessment."sedeId" = $7
        AND assessment."aliadoId" IS NOT DISTINCT FROM $8
      LIMIT 1
    `,
    match.assessmentId,
    match.documentHash,
    match.surnameHash,
    match.platform,
    match.userId,
    match.sellerId,
    match.sedeId,
    match.aliadoId
  );
  const row = rows[0];

  if (!row) return { status: "INVALID" };

  const creditId = Number(row.creditId);
  if (row.consumedAt && Number.isInteger(creditId) && creditId > 0) {
    return { status: "CONSUMED", creditId };
  }

  if (row.providerEnvironment !== match.providerEnvironment) {
    return { status: "INVALID" };
  }

  if (row.globalConsumedElsewhere) {
    return { status: "CONSUMED_ELSEWHERE" };
  }

  if (row.status !== "APROBADO") return { status: "INVALID" };

  if (row.globalClaimActive) {
    return { status: "IN_PROGRESS" };
  }

  const now = Date.now();
  const expiresAt = row.expiresAt ? new Date(row.expiresAt).getTime() : Number.NaN;
  if (Number.isFinite(expiresAt) && expiresAt <= now) {
    return { status: "EXPIRED" };
  }

  return { status: "INVALID" };
}

export async function getApprovedDataCreditoAssessmentForCredit(
  input: DataCreditoAssessmentMatchInput
) {
  if (!isUuid(input.assessmentId)) return null;
  const draftId = dataCreditoApprovalDraftId(input.solicitudId);
  if (input.solicitudId != null && draftId === null) return null;
  await ensureDataCreditoSchema();
  const match = assessmentMatchParams(input);
  const rows = await prisma.$queryRawUnsafe<DataCreditoAssessmentRow[]>(
    `
      SELECT assessment.*, ${boundDataCreditoDraftExpirySql("assessment", "$10", "$11")} AS "draftApprovalExpiresAt"
      FROM "DataCreditoAssessment" assessment
      WHERE assessment."id" = $1
        AND assessment."documentHash" = $2
        AND assessment."surnameHash" = $3
        AND assessment."platform" = $4
        AND assessment."providerEnvironment" = $5
        AND assessment."userId" = $6
        AND assessment."sellerId" IS NOT DISTINCT FROM $7
        AND assessment."sedeId" = $8
        AND assessment."aliadoId" IS NOT DISTINCT FROM $9
        AND assessment."status" = 'APROBADO'
        AND assessment."score" BETWEEN -1 AND ${DATACREDITO_MAX_SCORE}
        AND assessment."offer" IS NOT NULL
        AND (($10::integer IS NULL AND assessment."expiresAt" > CURRENT_TIMESTAMP)
          OR ($10::integer IS NOT NULL AND ${boundDataCreditoDraftExpirySql("assessment", "$10", "$11")} > clock_timestamp()))
        AND assessment."consumedAt" IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM "DataCreditoAssessment" consumed
          WHERE consumed."documentHash" = assessment."documentHash"
            AND consumed."providerEnvironment" = assessment."providerEnvironment"
            AND consumed."status" IN ('APROBADO', 'RECHAZADO')
            AND (consumed."expiresAt" > CURRENT_TIMESTAMP OR
              COALESCE(consumed."reusedFromAssessmentId", consumed."id") =
                COALESCE(assessment."reusedFromAssessmentId", assessment."id"))
            AND consumed."consumedAt" IS NOT NULL
            AND (
              COALESCE(consumed."reusedFromAssessmentId", consumed."id") =
                COALESCE(assessment."reusedFromAssessmentId", assessment."id")
              OR NOT EXISTS (
                SELECT 1 FROM "Credito" prior_credit
                WHERE prior_credit."id" = consumed."creditId"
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
        AND NOT EXISTS (
          SELECT 1 FROM "DataCreditoAssessment" claimed
          WHERE claimed."documentHash" = assessment."documentHash"
            AND claimed."providerEnvironment" = assessment."providerEnvironment"
            AND claimed."status" = 'APROBADO'
            AND claimed."claimTokenHash" IS NOT NULL
            AND claimed."claimExpiresAt" > CURRENT_TIMESTAMP
        )
      LIMIT 1
    `,
    match.assessmentId,
    match.documentHash,
    match.surnameHash,
    match.platform,
    match.providerEnvironment,
    match.userId,
    match.sellerId,
    match.sedeId,
    match.aliadoId,
    draftId,
    normalizeDataCreditoDocument(input.documentNumber)
  );
  return rows[0] || null;
}

export async function claimDataCreditoAssessment(input: DataCreditoAssessmentMatchInput) {
  if (!isUuid(input.assessmentId)) return null;
  const draftId = dataCreditoApprovalDraftId(input.solicitudId);
  if (input.solicitudId != null && draftId === null) return null;
  await ensureDataCreditoSchema();
  const match = assessmentMatchParams(input);
  const claimToken = randomBytes(32).toString("base64url");
  const claimTokenHash = hmacDataCreditoValue("claim", claimToken);

  return prisma.$transaction(async (transaction) => {
    const targets = await transaction.$queryRawUnsafe<
      Array<{ documentHash: string; providerEnvironment: string }>
    >(
      `
        SELECT "documentHash", "providerEnvironment"
        FROM "DataCreditoAssessment"
        WHERE "id" = $1
          AND "documentHash" = $2 AND "surnameHash" = $3
          AND "platform" = $4 AND "providerEnvironment" = $5
          AND "userId" = $6 AND "sellerId" IS NOT DISTINCT FROM $7
          AND "sedeId" = $8 AND "aliadoId" IS NOT DISTINCT FROM $9
        LIMIT 1
      `,
      match.assessmentId,
      match.documentHash,
      match.surnameHash,
      match.platform,
      match.providerEnvironment,
      match.userId,
      match.sellerId,
      match.sedeId,
      match.aliadoId
    );
    const target = targets[0];
    if (!target) return null;

    await transaction.$executeRawUnsafe(
      `SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0::bigint))`,
      dataCreditoDocumentLockKey(target)
    );

    const rows = await transaction.$queryRawUnsafe<DataCreditoAssessmentRow[]>(
      `
        UPDATE "DataCreditoAssessment" target
        SET "claimedAt" = CURRENT_TIMESTAMP,
            "claimTokenHash" = $10,
            "claimExpiresAt" = CURRENT_TIMESTAMP + INTERVAL '5 minutes',
            "updatedAt" = CURRENT_TIMESTAMP
        WHERE target."id" = $1
          AND target."documentHash" = $2 AND target."surnameHash" = $3
          AND target."platform" = $4 AND target."providerEnvironment" = $5
          AND target."userId" = $6 AND target."sellerId" IS NOT DISTINCT FROM $7
          AND target."sedeId" = $8 AND target."aliadoId" IS NOT DISTINCT FROM $9
          AND target."status" = 'APROBADO'
          AND target."score" BETWEEN -1 AND ${DATACREDITO_MAX_SCORE}
          AND target."offer" IS NOT NULL
          AND (($11::integer IS NULL AND target."expiresAt" > CURRENT_TIMESTAMP)
            OR ($11::integer IS NOT NULL AND ${boundDataCreditoDraftExpirySql("target", "$11", "$12")} > clock_timestamp()))
          AND target."consumedAt" IS NULL
          AND (target."claimTokenHash" IS NULL OR target."claimExpiresAt" <= CURRENT_TIMESTAMP)
          AND NOT EXISTS (
            SELECT 1 FROM "DataCreditoAssessment" consumed
            WHERE consumed."documentHash" = target."documentHash"
              AND consumed."providerEnvironment" = target."providerEnvironment"
              AND consumed."status" IN ('APROBADO', 'RECHAZADO')
              AND (consumed."expiresAt" > CURRENT_TIMESTAMP OR
                COALESCE(consumed."reusedFromAssessmentId", consumed."id") =
                  COALESCE(target."reusedFromAssessmentId", target."id"))
              AND consumed."consumedAt" IS NOT NULL
              AND (
                COALESCE(consumed."reusedFromAssessmentId", consumed."id") =
                  COALESCE(target."reusedFromAssessmentId", target."id")
                OR NOT EXISTS (
                  SELECT 1 FROM "Credito" prior_credit
                  WHERE prior_credit."id" = consumed."creditId"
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
          AND NOT EXISTS (
            SELECT 1 FROM "DataCreditoAssessment" claimed
            WHERE claimed."documentHash" = target."documentHash"
              AND claimed."providerEnvironment" = target."providerEnvironment"
              AND claimed."status" = 'APROBADO'
                AND claimed."claimTokenHash" IS NOT NULL
              AND claimed."claimExpiresAt" > CURRENT_TIMESTAMP
          )
          AND NOT EXISTS (
            SELECT 1 FROM "CreditRiskException" exception
            WHERE exception."documentHash" = target."documentHash"
              AND exception."providerEnvironment" = target."providerEnvironment"
              AND (
                (exception."claimTokenHash" IS NOT NULL AND exception."claimExpiresAt" > CURRENT_TIMESTAMP)
                OR (exception."consumedAt" IS NOT NULL AND NOT EXISTS (
                  SELECT 1 FROM "Credito" prior_credit WHERE prior_credit."id" = exception."creditId"
                    AND (prior_credit."estado" = 'ANULADO' OR prior_credit."montoCredito" <= GREATEST(0, COALESCE((
                      SELECT SUM(prior_payment."valor") FROM "CreditoAbono" prior_payment
                      WHERE prior_payment."creditoId" = prior_credit."id" AND prior_payment."estado" <> 'ANULADO'
                    ), 0)))
                ))
              )
          )
          AND NOT EXISTS (
            SELECT 1 FROM "ManualSaleAuthorization" manual_authority
            WHERE manual_authority."documentHash" = target."documentHash"
              AND manual_authority."providerEnvironment" = target."providerEnvironment"
              AND (
                (manual_authority."consumedAt" IS NULL AND manual_authority."revokedAt" IS NULL AND manual_authority."expiresAt" > CURRENT_TIMESTAMP)
                OR (manual_authority."claimTokenHash" IS NOT NULL AND manual_authority."claimExpiresAt" > CURRENT_TIMESTAMP)
                OR (manual_authority."consumedAt" IS NOT NULL AND NOT EXISTS (
                  SELECT 1 FROM "Credito" prior_credit WHERE prior_credit."id" = manual_authority."creditId"
                    AND (prior_credit."estado" = 'ANULADO' OR prior_credit."montoCredito" <= GREATEST(0, COALESCE((
                      SELECT SUM(prior_payment."valor") FROM "CreditoAbono" prior_payment
                      WHERE prior_payment."creditoId" = prior_credit."id" AND prior_payment."estado" <> 'ANULADO'
                    ), 0)))
                ))
              )
          )
          AND NOT EXISTS (
            SELECT 1 FROM "PaidCreditCaseAuthorization" case_authority
            WHERE case_authority."documentHash" = target."documentHash"
              AND case_authority."providerEnvironment" = target."providerEnvironment"
              AND (
                (case_authority."consumedAt" IS NULL AND case_authority."revokedAt" IS NULL AND case_authority."expiresAt" > CURRENT_TIMESTAMP)
                OR (case_authority."claimTokenHash" IS NOT NULL AND case_authority."claimExpiresAt" > CURRENT_TIMESTAMP)
                OR (case_authority."consumedAt" IS NOT NULL AND NOT EXISTS (
                  SELECT 1 FROM "Credito" prior_credit WHERE prior_credit."id" = case_authority."creditId"
                    AND (prior_credit."estado" = 'ANULADO' OR prior_credit."montoCredito" <= GREATEST(0, COALESCE((
                      SELECT SUM(prior_payment."valor") FROM "CreditoAbono" prior_payment
                      WHERE prior_payment."creditoId" = prior_credit."id" AND prior_payment."estado" <> 'ANULADO'
                    ), 0)))
                ))
              )
          )
        RETURNING target.*
      `,
      match.assessmentId,
      match.documentHash,
      match.surnameHash,
      match.platform,
      match.providerEnvironment,
      match.userId,
      match.sellerId,
      match.sedeId,
      match.aliadoId,
      claimTokenHash,
      draftId,
      normalizeDataCreditoDocument(input.documentNumber)
    );
    return rows[0] ? { assessment: rows[0], claimToken } : null;
  });
}

async function consumeDataCreditoAssessmentInTransaction(
  input: { assessmentId: string; claimToken: string; creditId: number; solicitudId?: number | null; documentNumber?: string },
  database: Prisma.TransactionClient
) {
  const claimTokenHash = hmacDataCreditoValue("claim", input.claimToken);
  const targets = await database.$queryRawUnsafe<
    Array<{ documentHash: string; providerEnvironment: string }>
  >(
    `
      SELECT "documentHash", "providerEnvironment"
      FROM "DataCreditoAssessment"
      WHERE "id" = $1 AND "claimTokenHash" = $2
        AND "claimExpiresAt" > CURRENT_TIMESTAMP
      LIMIT 1
    `,
    input.assessmentId,
    claimTokenHash
  );
  const target = targets[0];
  if (!target) return null;

  await database.$executeRawUnsafe(
    `SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0::bigint))`,
    dataCreditoDocumentLockKey(target)
  );

  const claimedRows = await database.$queryRawUnsafe<Array<{ id: string }>>(
    `
      SELECT target."id"
      FROM "DataCreditoAssessment" target
      WHERE target."id" = $1 AND target."claimTokenHash" = $2
        AND target."claimExpiresAt" > CURRENT_TIMESTAMP
        AND target."status" = 'APROBADO'
        AND (($3::integer IS NULL AND target."expiresAt" > CURRENT_TIMESTAMP)
          OR ($3::integer IS NOT NULL AND ${boundDataCreditoDraftExpirySql("target", "$3", "$4", "$5")} > clock_timestamp()))
        AND target."consumedAt" IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM "DataCreditoAssessment" consumed
          WHERE consumed."documentHash" = target."documentHash"
            AND consumed."providerEnvironment" = target."providerEnvironment"
            AND consumed."status" IN ('APROBADO', 'RECHAZADO')
            AND (consumed."expiresAt" > CURRENT_TIMESTAMP OR
              COALESCE(consumed."reusedFromAssessmentId", consumed."id") =
                COALESCE(target."reusedFromAssessmentId", target."id"))
            AND consumed."consumedAt" IS NOT NULL
            AND (
              COALESCE(consumed."reusedFromAssessmentId", consumed."id") =
                COALESCE(target."reusedFromAssessmentId", target."id")
              OR NOT EXISTS (
                SELECT 1 FROM "Credito" prior_credit
                WHERE prior_credit."id" = consumed."creditId"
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
        AND NOT EXISTS (
          SELECT 1 FROM "DataCreditoAssessment" claimed
          WHERE claimed."id" <> target."id"
            AND claimed."documentHash" = target."documentHash"
            AND claimed."providerEnvironment" = target."providerEnvironment"
            AND claimed."status" = 'APROBADO'
            AND claimed."claimTokenHash" IS NOT NULL
            AND claimed."claimExpiresAt" > CURRENT_TIMESTAMP
        )
          AND NOT EXISTS (
            SELECT 1 FROM "CreditRiskException" exception
            WHERE exception."documentHash" = target."documentHash"
              AND exception."providerEnvironment" = target."providerEnvironment"
              AND (
                (exception."claimTokenHash" IS NOT NULL AND exception."claimExpiresAt" > CURRENT_TIMESTAMP)
                OR (exception."consumedAt" IS NOT NULL AND NOT EXISTS (
                  SELECT 1 FROM "Credito" prior_credit WHERE prior_credit."id" = exception."creditId"
                    AND (prior_credit."estado" = 'ANULADO' OR prior_credit."montoCredito" <= GREATEST(0, COALESCE((
                      SELECT SUM(prior_payment."valor") FROM "CreditoAbono" prior_payment
                      WHERE prior_payment."creditoId" = prior_credit."id" AND prior_payment."estado" <> 'ANULADO'
                    ), 0)))
                ))
              )
          )
          AND NOT EXISTS (
            SELECT 1 FROM "ManualSaleAuthorization" manual_authority
            WHERE manual_authority."documentHash" = target."documentHash"
              AND manual_authority."providerEnvironment" = target."providerEnvironment"
              AND (
                (manual_authority."consumedAt" IS NULL AND manual_authority."revokedAt" IS NULL AND manual_authority."expiresAt" > CURRENT_TIMESTAMP)
                OR (manual_authority."claimTokenHash" IS NOT NULL AND manual_authority."claimExpiresAt" > CURRENT_TIMESTAMP)
                OR (manual_authority."consumedAt" IS NOT NULL AND NOT EXISTS (
                  SELECT 1 FROM "Credito" prior_credit WHERE prior_credit."id" = manual_authority."creditId"
                    AND (prior_credit."estado" = 'ANULADO' OR prior_credit."montoCredito" <= GREATEST(0, COALESCE((
                      SELECT SUM(prior_payment."valor") FROM "CreditoAbono" prior_payment
                      WHERE prior_payment."creditoId" = prior_credit."id" AND prior_payment."estado" <> 'ANULADO'
                    ), 0)))
                ))
              )
          )
          AND NOT EXISTS (
            SELECT 1 FROM "PaidCreditCaseAuthorization" case_authority
            WHERE case_authority."documentHash" = target."documentHash"
              AND case_authority."providerEnvironment" = target."providerEnvironment"
              AND (
                (case_authority."consumedAt" IS NULL AND case_authority."revokedAt" IS NULL AND case_authority."expiresAt" > CURRENT_TIMESTAMP)
                OR (case_authority."claimTokenHash" IS NOT NULL AND case_authority."claimExpiresAt" > CURRENT_TIMESTAMP)
                OR (case_authority."consumedAt" IS NOT NULL AND NOT EXISTS (
                  SELECT 1 FROM "Credito" prior_credit WHERE prior_credit."id" = case_authority."creditId"
                    AND (prior_credit."estado" = 'ANULADO' OR prior_credit."montoCredito" <= GREATEST(0, COALESCE((
                      SELECT SUM(prior_payment."valor") FROM "CreditoAbono" prior_payment
                      WHERE prior_payment."creditoId" = prior_credit."id" AND prior_payment."estado" <> 'ANULADO'
                    ), 0)))
                ))
              )
          )
      FOR UPDATE
    `,
    input.assessmentId,
    claimTokenHash,
    dataCreditoApprovalDraftId(input.solicitudId),
    normalizeDataCreditoDocument(input.documentNumber),
    input.creditId
  );
  if (!claimedRows[0]) return null;

  const consumedRows = await database.$queryRawUnsafe<DataCreditoAssessmentRow[]>(
    `
      UPDATE "DataCreditoAssessment"
      SET "consumedAt" = CURRENT_TIMESTAMP, "creditId" = $3,
          "claimTokenHash" = NULL, "claimExpiresAt" = NULL,
          "updatedAt" = CURRENT_TIMESTAMP
      WHERE "id" = $1
        AND "claimTokenHash" = $2
        AND "consumedAt" IS NULL
      RETURNING *
    `,
    input.assessmentId,
    claimTokenHash,
    input.creditId
  );
  return consumedRows[0] || null;
}

export async function consumeDataCreditoAssessment(
  input: {
    assessmentId: string;
    claimToken: string;
    creditId: number;
    solicitudId?: number | null;
    documentNumber?: string;
  },
  database: Prisma.TransactionClient | typeof prisma = prisma
) {
  if (
    !isUuid(input.assessmentId) ||
    !String(input.claimToken || "") ||
    !Number.isInteger(input.creditId) ||
    input.creditId <= 0
  ) {
    return null;
  }
  if (input.solicitudId != null && (!dataCreditoApprovalDraftId(input.solicitudId) || !normalizeDataCreditoDocument(input.documentNumber))) return null;
  await ensureDataCreditoSchema();
  if (database === prisma) {
    return prisma.$transaction((transaction) =>
      consumeDataCreditoAssessmentInTransaction(input, transaction)
    );
  }
  return consumeDataCreditoAssessmentInTransaction(
    input,
    database as Prisma.TransactionClient
  );
}

export async function releaseDataCreditoAssessment(input: {
  assessmentId: string;
  claimToken: string;
}) {
  if (!isUuid(input.assessmentId) || !String(input.claimToken || "")) return null;
  await ensureDataCreditoSchema();
  const claimTokenHash = hmacDataCreditoValue("claim", input.claimToken);
  const rows = await prisma.$queryRawUnsafe<DataCreditoAssessmentRow[]>(
    `
      UPDATE "DataCreditoAssessment"
      SET "claimedAt" = NULL,
          "claimTokenHash" = NULL,
          "claimExpiresAt" = NULL,
          "updatedAt" = CURRENT_TIMESTAMP
      WHERE "id" = $1
        AND "claimTokenHash" = $2
        AND "consumedAt" IS NULL
      RETURNING *
    `,
    input.assessmentId,
    claimTokenHash
  );
  return rows[0] || null;
}
