import "server-only";

import type { Prisma } from "@/app/generated/prisma/client";
import prisma from "@/lib/prisma";
import { getDataCreditoPublicConfig } from "./config";
import { ensureDataCreditoSchema, hmacDataCreditoValue, isDataCreditoAuditConfigured } from "./storage";

type Database = Pick<Prisma.TransactionClient, "$queryRawUnsafe" | "$executeRawUnsafe">;
type LookupInput = { allyId: number; documentNumber: unknown; actorUserId: number };
type CreateInput = LookupInput & { sourceSolicitudId: unknown; reason: unknown; mutationId: unknown };
type AuthorizationStatus = "AVAILABLE" | "ASSIGNED" | "USED" | "EXPIRED";
type Candidate = {
  sourceSolicitudId: number;
  decidedAt: string;
  queryPercentage: number;
  expiresAt: string;
  authorization: null | {
    status: AuthorizationStatus;
    targetSolicitudId: number | null;
    authorizedAt: string;
    expiresAt: string;
  };
};
type LookupResult = { candidate: Candidate | null };

export class PercentageAuthorizationError extends Error {
  constructor(readonly code: string, readonly status: number) {
    super(code);
    this.name = "PercentageAuthorizationError";
  }
}

function fail(code: string, status: number): never {
  throw new PercentageAuthorizationError(`PERCENTAGE_AUTHORIZATION_${code}`, status);
}

function validId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 2_147_483_647;
}

function scope(input: LookupInput) {
  if (!validId(input.allyId)) fail("INPUT_INVALID", 400);
  if (!validId(input.actorUserId)) fail("CENTRAL_ADMIN_REQUIRED", 403);
  if (typeof input.documentNumber !== "string" || !/^\d{5,13}$/.test(input.documentNumber)) fail("DOCUMENT_INVALID", 400);
  if (!isDataCreditoAuditConfigured()) fail("AUDIT_NOT_CONFIGURED", 503);
  return {
    allyId: input.allyId,
    documentNumber: input.documentNumber,
    actorUserId: input.actorUserId,
    environment: getDataCreditoPublicConfig().environment,
    documentHash: hmacDataCreditoValue("document", input.documentNumber),
  };
}

type Scope = ReturnType<typeof scope>;

async function requireCentral(db: Database, actor: number, lockRows = false) {
  const rows = await db.$queryRawUnsafe<Array<{ id: number }>>(`
    SELECT u.id FROM "Usuario" u JOIN "Rol" r ON r.id=u."rolId"
    JOIN "Sede" s ON s.id=u."sedeId" JOIN "Aliado" a ON a.id=s."aliadoId"
    WHERE u.id=$1 AND u.activo=TRUE AND s.activa=TRUE AND a.activo=TRUE
      AND UPPER(r.nombre)='ADMIN' AND UPPER(a.codigo)='FINSERPAY'
    ${lockRows ? "FOR SHARE OF u,r,s,a" : ""}`, actor);
  if (rows.length !== 1) fail("CENTRAL_ADMIN_REQUIRED", 403);
}

async function requireAlly(db: Database, allyId: number) {
  const [ally] = await db.$queryRawUnsafe<Array<{ id: number }>>(`
    SELECT id FROM "Aliado" WHERE id=$1 AND activo=TRUE AND UPPER(TRIM(COALESCE(codigo,'')))<>'FINSERPAY'`, allyId);
  if (!ally) fail("ALLY_NOT_FOUND", 404);
}

async function requireSchema(db: Database) {
  const [result] = await db.$queryRawUnsafe<Array<{ ready: boolean }>>(`
    SELECT to_regclass('"DataCreditoPercentageAuthorization"') IS NOT NULL
      AND EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('"DataCreditoPercentageDecision"')
        AND attname='authorizationSourceSolicitudId' AND NOT attisdropped)
      AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='PercentageAuthorization_protect'
        AND tgrelid=to_regclass('"DataCreditoPercentageAuthorization"') AND tgenabled IN ('O','A'))
      AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='PercentageAttempt_consume_authorization'
        AND tgrelid=to_regclass('"DataCreditoPercentageAttempt"') AND tgenabled IN ('O','A')) AS ready`);
  if (!result?.ready) fail("SCHEMA_NOT_READY", 503);
}

type CandidateRow = {
  sourceSolicitudId: number; decidedAt: Date; queryPercentage: number; expiresAt: Date; retainedUntil: Date; retentionDays: number;
  sourceLive: boolean; authorizedAt: Date | null; authorizationExpiresAt: Date | null;
  authorizationStatus: AuthorizationStatus | null; targetSolicitudId: number | null;
};

async function readCandidate(db: Database, identity: Scope, sourceId?: number, lockRows = false) {
  const [row] = await db.$queryRawUnsafe<CandidateRow[]>(`
    SELECT p."solicitudId" AS "sourceSolicitudId", p."decidedAt", p."queryPercentage",
      p."decidedAt"+interval '15 days' AS "expiresAt",
      p."decidedAt"+make_interval(days=>p."retentionDays") AS "retainedUntil",p."retentionDays",
      p."decidedAt"+interval '15 days'>clock_timestamp() AS "sourceLive",
      g."authorizedAt",g."expiresAt" AS "authorizationExpiresAt",g."targetSolicitudId",
      CASE WHEN g."sourceSolicitudId" IS NULL THEN NULL WHEN g."consumedAt" IS NOT NULL THEN 'USED'
        WHEN g."expiresAt"<=clock_timestamp() THEN 'EXPIRED' WHEN g."targetSolicitudId" IS NOT NULL THEN 'ASSIGNED'
        ELSE 'AVAILABLE' END AS "authorizationStatus"
    FROM "DataCreditoPercentageDecision" p
    JOIN "CreditoBorrador" d ON d.id=p."solicitudId" JOIN "Sede" s ON s.id=d."sedeId"
    LEFT JOIN "DataCreditoPercentageAuthorization" g ON g."sourceSolicitudId"=p."solicitudId"
      AND g."allyId"=p."allyId" AND g.environment=p.environment AND g."documentHash"=p."documentHash"
    WHERE p."allyId"=$1 AND p.environment=$2 AND p."documentHash"=$3
      AND REGEXP_REPLACE(COALESCE(d."clienteDocumento",''),'[^0-9]','','g')=$4
      AND ($5::integer IS NULL OR p."solicitudId"=$5)
      AND p.decision='REJECT' AND p.reason='FINSER_PERCENTAGE_REJECTION' AND p."result"='RECHAZADO'
      AND p."decidedAt" IS NOT NULL AND p."assessmentId" IS NULL AND d."dataCreditoAssessmentId" IS NULL
      AND d."creditoId" IS NULL AND d.estado='CERRADO' AND d."closedReason"='RECHAZADA' AND d."currentStep"=1
      AND d.payload->>'solicitudOrigen'='FINSER' AND d."sedeId"=p."sedeId" AND s."aliadoId"=p."allyId"
      AND d."usuarioId"=p."userId" AND d."vendedorId" IS NOT DISTINCT FROM p."sellerId"
      AND NOT EXISTS (SELECT 1 FROM "DataCreditoPercentageAttempt" t WHERE t."solicitudId"=p."solicitudId")
      AND (p."decidedAt"+interval '15 days'>clock_timestamp() OR g."sourceSolicitudId" IS NOT NULL)
      AND ($5::integer IS NOT NULL OR NOT EXISTS (SELECT 1 FROM "DataCreditoPercentageDecision" newer
        WHERE newer."allyId"=p."allyId" AND newer.environment=p.environment AND newer."documentHash"=p."documentHash"
          AND newer.decision='REJECT' AND newer."decidedAt"+interval '15 days'>clock_timestamp()
          AND (newer."decidedAt",newer."solicitudId")>(p."decidedAt",p."solicitudId")))
    ORDER BY p."decidedAt" DESC,p."solicitudId" DESC LIMIT 1 ${lockRows ? "FOR SHARE OF p,d,s" : ""}`,
    identity.allyId, identity.environment, identity.documentHash, identity.documentNumber, sourceId ?? null);
  return row ?? null;
}

function result(row: CandidateRow | null): LookupResult {
  if (!row) return { candidate: null };
  return { candidate: {
    sourceSolicitudId: row.sourceSolicitudId,
    decidedAt: row.decidedAt.toISOString(),
    queryPercentage: row.queryPercentage,
    expiresAt: row.expiresAt.toISOString(),
    authorization: row.authorizationStatus && row.authorizedAt && row.authorizationExpiresAt ? {
      status: row.authorizationStatus,
      targetSolicitudId: row.targetSolicitudId,
      authorizedAt: row.authorizedAt.toISOString(),
      expiresAt: row.authorizationExpiresAt.toISOString(),
    } : null,
  } };
}

type ReplayRow = { sourceSolicitudId: number; same: boolean };
async function replay(db: Database, identity: Scope, sourceId: number, reason: string, mutationId: string) {
  const [prior] = await db.$queryRawUnsafe<ReplayRow[]>(`
    SELECT "sourceSolicitudId", ("sourceSolicitudId"=$2 AND "allyId"=$3 AND environment=$4 AND "documentHash"=$5
      AND "actorUserId"=$6 AND reason=$7) AS same
    FROM "DataCreditoPercentageAuthorization" WHERE "mutationId"=$1::uuid`,
    mutationId, sourceId, identity.allyId, identity.environment, identity.documentHash, identity.actorUserId, reason);
  if (prior && !prior.same) fail("MUTATION_CONFLICT", 409);
  return prior ?? null;
}

export async function lookupPercentageAuthorization(input: LookupInput): Promise<LookupResult> {
  const identity = scope(input);
  await ensureDataCreditoSchema();
  await requireCentral(prisma, identity.actorUserId);
  await requireAlly(prisma, identity.allyId);
  await requireSchema(prisma);
  return result(await readCandidate(prisma, identity));
}

export async function createPercentageAuthorization(input: CreateInput): Promise<LookupResult> {
  const identity = scope(input);
  if (!validId(input.sourceSolicitudId)) fail("INPUT_INVALID", 400);
  const sourceId = input.sourceSolicitudId;
  if (typeof input.reason !== "string") fail("REASON_INVALID", 400);
  const reason = input.reason.normalize("NFC").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (reason.length < 10 || reason.length > 500) fail("REASON_INVALID", 400);
  if (typeof input.mutationId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.mutationId)) fail("IDEMPOTENCY_KEY_INVALID", 400);
  const mutationId = input.mutationId;
  await ensureDataCreditoSchema();
  return prisma.$transaction(async db => {
    await requireCentral(db, identity.actorUserId, true);
    await requireAlly(db, identity.allyId);
    await requireSchema(db);
    if (await replay(db, identity, sourceId, reason, mutationId)) {
      return result(await readCandidate(db, identity, sourceId));
    }
    const source = await readCandidate(db, identity, undefined, true);
    if (!source || source.sourceSolicitudId !== sourceId || !source.sourceLive) fail("SOURCE_NOT_ELIGIBLE", 409);
    if (source.authorizationStatus) {
      // If another transaction just committed this same mutation, return its result.
      if (await replay(db, identity, sourceId, reason, mutationId)) return result(await readCandidate(db, identity, sourceId));
      fail("ALREADY_AUTHORIZED", 409);
    }
    const inserted = await db.$executeRawUnsafe(`
      INSERT INTO "DataCreditoPercentageAuthorization" ("sourceSolicitudId","mutationId","allyId",environment,"documentHash",
        "actorUserId",reason,"authorizedAt","expiresAt","retainedUntil")
      SELECT $1,$2::uuid,$3,$4,$5,$6,$7,now,expires,GREATEST(retained,now+make_interval(days=>$10::integer))
      FROM (SELECT clock_timestamp() AS now,$8::timestamptz AS expires,$9::timestamptz AS retained) bounds
      WHERE now<expires ON CONFLICT DO NOTHING`, sourceId, mutationId, identity.allyId, identity.environment,
      identity.documentHash, identity.actorUserId, reason, source.expiresAt, source.retainedUntil, source.retentionDays);
    if (inserted !== 1) {
      if (await replay(db, identity, sourceId, reason, mutationId)) return result(await readCandidate(db, identity, sourceId));
      const current = await readCandidate(db, identity, sourceId);
      if (current?.authorizationStatus) fail("ALREADY_AUTHORIZED", 409);
      fail("SOURCE_NOT_ELIGIBLE", 409);
    }
    const authorized = await readCandidate(db, identity, sourceId);
    if (!authorized?.authorizationStatus) fail("SOURCE_NOT_ELIGIBLE", 409);
    return result(authorized);
  });
}
