import "server-only";
import { createHash, randomUUID } from "node:crypto";
import prisma from "@/lib/prisma";
import { assertMoraActor, type MoraActor } from "@/lib/analyst-mora-access";
import type { AttentionDb } from "@/lib/atencion-storage";
import { colombiaDateKey } from "@/lib/colombia-date";
import { CreditApprovalError } from "@/lib/credit-approval-errors";
import { ensureMoraExceptionRequestSchema } from "@/lib/mora-exception-schema";
import type { MoraProrrogaCompliance } from "@/lib/mora-exception-types";
import { EMPTY_MORA_COMPLIANCE, moraComplianceMessage } from "./mora-extension-compliance-policy";
export { EMPTY_MORA_COMPLIANCE, moraComplianceMessage } from "./mora-extension-compliance-policy";

const transactionOptions = { isolationLevel: "ReadCommitted" as const, maxWait: 10000, timeout: 30000 };
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const day = (value: Date | string | null) => value instanceof Date ? value.toISOString().slice(0, 10) : value?.slice(0, 10) || null;
const daysBetween = (start: string, end: string) => Math.max(0, Math.round((Date.parse(end) - Date.parse(start)) / 86400000));
type ComplianceRow = {
  requestId: string; customerKey: string; state: string; expiresOn: Date | string;
  toleranceEndsOn: Date | string; breachedOn: Date | string | null; enabledOn: Date | string | null;
  promiseAmount: number | string;
  paymentDateReview: boolean;
};

/** Same customer lock and SQL evaluator are also used by every writer's database trigger. */
export async function readMoraProrrogaComplianceDetails(db: AttentionDb, creditoId: number, now = new Date(), centralAdmin = false): Promise<{
  compliance: MoraProrrogaCompliance; blockingRequestIds: string[];
}> {
  const [identity] = await db.$queryRawUnsafe<{ key: string }[]>(`SELECT public.mora_compliance_customer_key($1::integer) AS key`, creditoId);
  if (!identity?.key) return { compliance: { ...EMPTY_MORA_COMPLIANCE }, blockingRequestIds: [] };
  await db.$queryRawUnsafe(`SELECT public.mora_compliance_refresh($1,$2::timestamptz)::text`, identity.key, now.toISOString());
  const rows = await db.$queryRawUnsafe<ComplianceRow[]>(`SELECT "requestId"::text,"customerKey",state,"expiresOn","toleranceEndsOn","breachedOn","enabledOn","promiseAmount","paymentDateReview"
    FROM "CreditMoraExtensionCompliance" WHERE "customerKey"=$1 AND state NOT IN ('WAIVED','CANCELLED')
      AND (("paymentDateReview" AND $2::date<COALESCE("enabledOn","toleranceEndsOn"+1+"restrictionDays"))
        OR (state='BREACHED' AND "enabledOn">$2::date) OR ("expiresOn"<$2::date AND "toleranceEndsOn">=$2::date))
    ORDER BY CASE WHEN state='BREACHED' THEN 0 ELSE 1 END,"enabledOn" DESC NULLS LAST,"requestId"`, identity.key, colombiaDateKey(now));
  const row = rows[0];
  if (!row) return { compliance: { ...EMPTY_MORA_COMPLIANCE }, blockingRequestIds: [] };
  const enabledOn = day(row.enabledOn), restricted = row.state === "BREACHED";
  const paymentDateReview = rows.some(item => item.paymentDateReview);
  return { compliance: { phase: restricted ? "RESTRICTED" : "TOLERANCE", requestId: row.requestId,
    breachedOn: day(row.breachedOn), promiseAmount: Number(row.promiseAmount), enabledOn,
    remainingDays: restricted && enabledOn ? daysBetween(colombiaDateKey(now), enabledOn) : 0,
    toleranceEndsOn: day(row.toleranceEndsOn), canRelease: restricted && centralAdmin, paymentDateReview,
    ...(centralAdmin ? { canAuthorize: !paymentDateReview } : {}) }, blockingRequestIds: rows.map(item => item.requestId).sort() };
}

export async function readMoraProrrogaCompliance(db: AttentionDb, creditoId: number, now = new Date(), centralAdmin = false): Promise<MoraProrrogaCompliance> {
  return (await readMoraProrrogaComplianceDetails(db, creditoId, now, centralAdmin)).compliance;
}

export async function assertMoraProrrogaCompliance(db: AttentionDb, creditoId: number, now = new Date()) {
  const compliance = await readMoraProrrogaCompliance(db, creditoId, now);
  if (compliance.phase !== "NONE") throw new CreditApprovalError("MORA_PRORROGA_RESTRICTED", moraComplianceMessage(compliance), 409);
  return compliance;
}

type Policy = { graceDays: number; restrictionDays: number; effectiveFrom: Date | string; version: number };
const policyDto = (row: Policy) => ({ ...row, effectiveFrom: new Date(row.effectiveFrom).toISOString() });
function mutationInput(body: Record<string, unknown>, keys: string[]) {
  if (Object.keys(body).some(key => !keys.includes(key)) || typeof body.reason !== "string" || body.reason.trim().length < 5 || body.reason.trim().length > 1000
    || typeof body.idempotencyKey !== "string" || !uuid.test(body.idempotencyKey))
    throw new CreditApprovalError("INVALID_INPUT", "Indica un motivo de entre 5 y 1000 caracteres y una operación válida.");
  return { reason: body.reason.trim(), idempotencyKey: body.idempotencyKey };
}
function bodyRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new CreditApprovalError("INVALID_INPUT", "Solicitud inválida.");
  return value as Record<string, unknown>;
}
export async function getMoraCompliancePolicy(actor: MoraActor) {
  await ensureMoraExceptionRequestSchema();
  return prisma.$transaction(async db => {
    await assertMoraActor(db, actor, true);
    const [row] = await db.$queryRawUnsafe<Policy[]>(`SELECT "graceDays","restrictionDays","effectiveFrom",version FROM "MoraExtensionCompliancePolicy" WHERE id=1`);
    return { policy: policyDto(row) };
  }, transactionOptions);
}
export async function updateMoraCompliancePolicy(value: unknown, actor: MoraActor) {
  const body=bodyRecord(value);
  const input = mutationInput(body, ["reason", "idempotencyKey", "graceDays", "restrictionDays", "version"]);
  if (!Number.isSafeInteger(body.graceDays) || Number(body.graceDays) < 0 || Number(body.graceDays) > 30
    || !Number.isSafeInteger(body.restrictionDays) || Number(body.restrictionDays) < 1 || Number(body.restrictionDays) > 365
    || !Number.isSafeInteger(body.version) || Number(body.version) < 1)
    throw new CreditApprovalError("INVALID_INPUT", "Selecciona entre 0 y 30 días de tolerancia y entre 1 y 365 días de restricción.");
  await ensureMoraExceptionRequestSchema();
  const hash = createHash("sha256").update(JSON.stringify({ graceDays:body.graceDays,restrictionDays:body.restrictionDays,
    version:body.version,reason:input.reason,idempotencyKey:input.idempotencyKey,actorId:actor.id })).digest("hex");
  return prisma.$transaction(async db => {
    const verified = await assertMoraActor(db, actor, true);
    const [current] = await db.$queryRawUnsafe<Policy[]>(`SELECT "graceDays","restrictionDays","effectiveFrom",version FROM "MoraExtensionCompliancePolicy" WHERE id=1 FOR UPDATE`);
    const [prior] = await db.$queryRawUnsafe<{ requestHash: string }[]>(`SELECT "requestHash" FROM "MoraExtensionComplianceEvent" WHERE "idempotencyKey"=$1::uuid`, input.idempotencyKey);
    if (prior) {
      if (prior.requestHash !== hash) throw new CreditApprovalError("IDEMPOTENCY_CONFLICT", "La operación ya corresponde a otro cambio.", 409);
      return { policy: policyDto(current), unchanged: true };
    }
    if (current.version !== body.version) throw new CreditApprovalError("POLICY_CHANGED", "La configuración cambió. Actualiza antes de guardar.", 409);
    const [updated] = await db.$queryRawUnsafe<Policy[]>(`UPDATE "MoraExtensionCompliancePolicy" SET "graceDays"=$1,"restrictionDays"=$2,version=version+1,"updatedAt"=CURRENT_TIMESTAMP
      WHERE id=1 RETURNING "graceDays","restrictionDays","effectiveFrom",version`, body.graceDays, body.restrictionDays);
    await db.$queryRawUnsafe(`INSERT INTO "MoraExtensionComplianceEvent"(id,action,payload,"actorUserId","actorName","idempotencyKey","requestHash")
      VALUES($1::uuid,'POLICY_CHANGED',$2::jsonb,$3,$4,$5::uuid,$6)`, randomUUID(), JSON.stringify({ before: policyDto(current), after: policyDto(updated), reason: input.reason }), verified.id, verified.nombre, input.idempotencyKey, hash);
    return { policy: policyDto(updated), unchanged: false };
  }, transactionOptions);
}

export async function releaseMoraComplianceRestriction(requestId: string, value: unknown, actor: MoraActor, now = new Date()) {
  const body=bodyRecord(value);
  if (!uuid.test(requestId)) throw new CreditApprovalError("INVALID_INPUT", "Prórroga inválida.");
  const input = mutationInput(body, ["reason", "idempotencyKey"]);
  await ensureMoraExceptionRequestSchema();
  const hash = createHash("sha256").update(JSON.stringify({ requestId, ...input, actorId: actor.id })).digest("hex");
  return prisma.$transaction(async db => {
    const verified = await assertMoraActor(db, actor, true);
    const [identity] = await db.$queryRawUnsafe<{ customerKey: string; creditoId: number }[]>(`SELECT "customerKey","creditoId" FROM "CreditMoraExtensionCompliance" WHERE "requestId"=$1::uuid`, requestId);
    if (!identity) throw new CreditApprovalError("NOT_FOUND", "Restricción no encontrada.", 404);
    await db.$queryRawUnsafe(`SELECT public.mora_compliance_refresh($1,$2::timestamptz)::text`, identity.customerKey, now.toISOString());
    const [prior] = await db.$queryRawUnsafe<{ requestHash: string }[]>(`SELECT "requestHash" FROM "MoraExtensionComplianceEvent" WHERE "idempotencyKey"=$1::uuid`, input.idempotencyKey);
    if (prior) {
      if (prior.requestHash !== hash) throw new CreditApprovalError("IDEMPOTENCY_CONFLICT", "La operación ya corresponde a otro cambio.", 409);
      return { compliance: await readMoraProrrogaCompliance(db, identity.creditoId, now, true), unchanged: true };
    }
    const released = await db.$queryRawUnsafe<{ requestId: string }[]>(`UPDATE "CreditMoraExtensionCompliance" SET state='WAIVED',"releasedByUserId"=$2,
      "releasedByName"=$3,"releaseReason"=$4,"releasedAt"=$5::timestamptz,
      notification=CASE WHEN notification->>'status'='SENT' THEN notification ELSE notification||jsonb_build_object('status','CANCELLED','nextAttemptAt',NULL,'error','RESTRICTION_RELEASED') END
      WHERE "requestId"=$1::uuid AND state='BREACHED' AND "enabledOn">$6::date RETURNING "requestId"::text`, requestId, verified.id, verified.nombre, input.reason, now.toISOString(), colombiaDateKey(now));
    if (!released.length) throw new CreditApprovalError("RESTRICTION_CHANGED", "La restricción ya no está vigente. Actualiza el expediente.", 409);
    await db.$queryRawUnsafe(`INSERT INTO "MoraExtensionComplianceEvent"(id,"requestId",action,payload,"actorUserId","actorName","idempotencyKey","requestHash")
      VALUES($1::uuid,$2::uuid,'RELEASED',$3::jsonb,$4,$5,$6::uuid,$7)`, randomUUID(), requestId, JSON.stringify({ reason: input.reason }), verified.id, verified.nombre, input.idempotencyKey, hash);
    return { compliance: await readMoraProrrogaCompliance(db, identity.creditoId, now, true), unchanged: false };
  }, transactionOptions);
}

/** Recovery is bounded and oldest-first; the gate/payment trigger also evaluates synchronously. */
export async function runMoraExtensionCompliance({ limit = 100, now = new Date() } = {}) {
  await ensureMoraExceptionRequestSchema();
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error("INVALID_COMPLIANCE_LIMIT");
  const keys = await prisma.$queryRawUnsafe<{ customerKey: string }[]>(`SELECT "customerKey" FROM "CreditMoraExtensionCompliance"
    WHERE state NOT IN ('WAIVED','CANCELLED') AND (state='PENDING' OR "toleranceEndsOn">=$2::date OR (state='BREACHED' AND "enabledOn">$2::date))
    GROUP BY "customerKey" ORDER BY MIN(COALESCE("evaluatedAt",'epoch'::timestamptz)) LIMIT $1`, limit,colombiaDateKey(now));
  for (const item of keys) await prisma.$transaction(async db => {
    await db.$queryRawUnsafe(`SELECT public.mora_compliance_refresh($1,$2::timestamptz)::text`, item.customerKey, now.toISOString());
  }, transactionOptions);
  return { selected: keys.length };
}
