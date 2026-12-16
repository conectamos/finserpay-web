import type { Prisma } from "@/app/generated/prisma/client";
import { nextSettings, type ControlSettings, type PercentageChange } from "./percentage-control";

type Database = Pick<Prisma.TransactionClient, "$queryRawUnsafe" | "$executeRawUnsafe">;
export class ControlError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function getSettings(db: Database, allyId: number): Promise<ControlSettings> {
  const [row] = await db.$queryRawUnsafe<ControlSettings[]>(`
    SELECT COALESCE(c.enabled,false) AS enabled, COALESCE(c."queryPercentage",100) AS "queryPercentage",
      c."unitPriceCop"::text AS "unitPriceCop", COALESCE(c.version,0) AS version,
      COALESCE(c."sequenceVersion",0) AS "sequenceVersion"
    FROM "Aliado" a LEFT JOIN "DataCreditoPercentageControl" c ON c."allyId"=a.id
    WHERE a.id=$1 AND upper(trim(COALESCE(a.codigo,''))) <> 'FINSERPAY'`, allyId);
  if (!row) throw new ControlError(404, "Aliado comercial no encontrado.");
  return row;
}

// Caller owns a transaction. Replays never overwrite a newer setting.
export async function changeSettings(db: Database, allyId: number, actor: number, change: PercentageChange) {
  await db.$queryRawUnsafe('SELECT id FROM "Aliado" WHERE id=$1 FOR UPDATE', allyId);
  const current = await getSettings(db, allyId);
  const [prior] = await db.$queryRawUnsafe<Array<{ same: boolean }>>(`
    SELECT ("allyId"=$2 AND "actorUserId"=$3 AND previous->>'version'=$4 AND reason=$5
      AND "current"->>'enabled'=$6 AND "current"->>'queryPercentage'=$7
      AND ("current"->>'unitPriceCop') IS NOT DISTINCT FROM
        CASE WHEN $8::boolean THEN previous->>'unitPriceCop' ELSE $9::text END) AS same
    FROM "DataCreditoPercentageControlAudit" WHERE "mutationId"=$1::uuid`,
    change.mutationId, allyId, actor, String(change.expectedVersion), change.reason, String(change.enabled),
    String(change.queryPercentage), change.unitPriceCop === undefined, change.unitPriceCop ?? null);
  if (prior?.same) return current;
  if (prior || current.version !== change.expectedVersion) {
    throw new ControlError(409, "La configuración cambió. Recarga y revisa los valores antes de guardar.");
  }
  const next = nextSettings(current, change);
  if (next === current) return current;
  await db.$executeRawUnsafe(`
    INSERT INTO "DataCreditoPercentageControl"
      ("allyId",enabled,"queryPercentage",version,"sequenceVersion","unitPriceCop","updatedByUserId")
    VALUES ($1,$2,$3,$4,$5,$6::numeric,$7)
    ON CONFLICT ("allyId") DO UPDATE SET enabled=EXCLUDED.enabled,
      "queryPercentage"=EXCLUDED."queryPercentage",version=EXCLUDED.version,
      "sequenceVersion"=EXCLUDED."sequenceVersion","unitPriceCop"=EXCLUDED."unitPriceCop",
      "updatedByUserId"=EXCLUDED."updatedByUserId","updatedAt"=clock_timestamp()`,
    allyId, next.enabled, next.queryPercentage, next.version, next.sequenceVersion, next.unitPriceCop, actor);
  await db.$executeRawUnsafe(`
    INSERT INTO "DataCreditoPercentageControlAudit"
      ("mutationId","allyId","actorUserId",version,previous,"current",reason)
    VALUES ($1::uuid,$2,$3,$4,$5::jsonb,$6::jsonb,$7)`,
    change.mutationId, allyId, actor, next.version, JSON.stringify(current), JSON.stringify(next), change.reason);
  return next;
}

export function validRange(start: string, end: string) {
  const valid = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= "2000-01-01" &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;
  return valid(start) && valid(end) && start <= end;
}

type Totals = {
  received: number; eligible: number; sent: number; confirmed: number; confirmedRequests: number;
  excluded: number; approved: number; rejected: number; reused: number; uncertain: number;
  technical: number; pending: number; cost: string | null; saved: string | null;
};

export async function percentageReport(db: Database, allyId: number, environment: string, start: string, end: string) {
  if (!validRange(start, end)) throw new ControlError(400, "Revisa el intervalo de fechas.");
  // One row per draft. Physical attempts affect costs but never inflate decision rates.
  const [totals] = await db.$queryRawUnsafe<Totals[]>(`
    WITH cohort AS (
      SELECT p.decision, p.result, p."unitPriceCop", t.sent, t.confirmed, t.cost, t.missing, t.uncertain
      FROM "DataCreditoPercentageDecision" p
      CROSS JOIN LATERAL (
        SELECT bool_or(a."dispatchAt" IS NOT NULL) AS sent,
          count(a."confirmedAt") AS confirmed,
          sum(a."unitPriceCop") FILTER (WHERE a."confirmedAt" IS NOT NULL) AS cost,
          bool_or(a."confirmedAt" IS NOT NULL AND a."unitPriceCop" IS NULL) AS missing,
          bool_or(a.reason='PROVIDER_OUTCOME_AMBIGUOUS' AND a."confirmedAt" IS NULL) AS uncertain
        FROM "DataCreditoPercentageAttempt" a WHERE a."solicitudId"=p."solicitudId"
      ) t
      WHERE p."allyId"=$1 AND p.environment=$2
        AND p."receivedAt">=($3::date::timestamp AT TIME ZONE 'America/Bogota')
        AND p."receivedAt"<(($4::date + 1)::timestamp AT TIME ZONE 'America/Bogota')
      UNION ALL
      -- A disabled/paused intake never needs to write to the percentage ledger.
      -- Derive the same cohort from the authoritative draft and original paid attempts.
      SELECT CASE WHEN t.attempts>0 THEN 'BYPASS'
               WHEN d."dataCreditoAssessmentId" IS NOT NULL AND d."dataCreditoStatus" IN ('APROBADO','RECHAZADO')
                 THEN 'REUSED' ELSE 'WAITING' END,
        d."dataCreditoStatus", NULL::numeric, t.sent, t.confirmed, t.cost, t.missing, t.uncertain
      FROM "CreditoBorrador" d
      CROSS JOIN LATERAL (
        SELECT count(*) AS attempts,
          bool_or(a."durationMs" IS NOT NULL OR a."providerStatus" IS NOT NULL
            OR a."transactionCode" IS NOT NULL OR a.status IN ('APROBADO','RECHAZADO')) AS sent,
          count(*) FILTER (WHERE a."providerStatus"='ACCEPTED' AND a."transactionCode" IS NOT NULL) AS confirmed,
          sum(a."percentageUnitPriceCop") FILTER (WHERE a."providerStatus"='ACCEPTED' AND a."transactionCode" IS NOT NULL) AS cost,
          bool_or(a."providerStatus"='ACCEPTED' AND a."transactionCode" IS NOT NULL AND a."percentageUnitPriceCop" IS NULL) AS missing,
          bool_or(a."errorCode"='PROVIDER_OUTCOME_AMBIGUOUS') AS uncertain
        FROM "DataCreditoAssessment" a
        WHERE a."percentageSolicitudId"=d.id AND a."aliadoId"=$1 AND a."providerEnvironment"=$2
          AND a."reusedFromAssessmentId" IS NULL AND a."percentageTracked" IS FALSE
      ) t
      WHERE d."percentageContext"->>'active'='false'
        AND (d."percentageContext"->>'allyId')::integer=$1 AND d."percentageContext"->>'environment'=$2
        AND d."createdAt">=($3::date::timestamp AT TIME ZONE 'America/Bogota')
        AND d."createdAt"<(($4::date + 1)::timestamp AT TIME ZONE 'America/Bogota')
    )
    SELECT count(*)::int AS received,
      count(*) FILTER (WHERE decision IN ('REJECT','BYPASS','QUERY'))::int AS eligible,
      count(*) FILTER (WHERE sent)::int AS sent, COALESCE(sum(confirmed),0)::int AS confirmed,
      count(*) FILTER (WHERE confirmed>0)::int AS "confirmedRequests",
      count(*) FILTER (WHERE decision='REJECT')::int AS excluded,
      count(*) FILTER (WHERE result='APROBADO')::int AS approved,
      count(*) FILTER (WHERE result='RECHAZADO' AND decision<>'REJECT')::int AS rejected,
      count(*) FILTER (WHERE decision='REUSED')::int AS reused,
      count(*) FILTER (WHERE uncertain)::int AS uncertain,
      count(*) FILTER (WHERE result='NO_EVALUADO')::int AS technical,
      count(*) FILTER (WHERE result IS NULL OR result='PENDING')::int AS pending,
      CASE WHEN bool_or(missing) THEN NULL ELSE COALESCE(sum(cost),0)::text END AS cost,
      CASE WHEN bool_or(decision='REJECT' AND "unitPriceCop" IS NULL) THEN NULL
        ELSE COALESCE(sum("unitPriceCop") FILTER (WHERE decision='REJECT'),0)::text END AS saved
    FROM cohort`, allyId, environment, start, end);
  const rate = (n: number, total: number) => total ? Math.round(10000*n/total)/100 : null;
  return { ...totals, effectiveRate: rate(totals.confirmedRequests, totals.eligible),
    approvalRate: rate(totals.approved, totals.received),
    evaluatedRate: rate(totals.approved, totals.approved + totals.rejected) };
}
