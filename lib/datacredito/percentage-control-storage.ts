import { permitsInquiry } from "./percentage-control";
import type { Prisma } from "@/app/generated/prisma/client";

type Database = Pick<Prisma.TransactionClient, "$queryRawUnsafe" | "$executeRawUnsafe">;
export type PercentageIdentity = {
  aliadoId: number | null;
  providerEnvironment: string;
  documentHash: string;
  actorUserId: number;
};

export async function findPercentageRejection(db: Database, identity: PercentageIdentity) {
  const [match] = await db.$queryRawUnsafe<Array<{ solicitudId: number }>>(`
    SELECT "solicitudId" FROM "DataCreditoPercentageDecision"
    WHERE "allyId"=$1 AND "environment"=$2 AND "documentHash"=$3
      AND "decision"='REJECT' AND "decidedAt">clock_timestamp()-interval '15 days'
    ORDER BY "decidedAt" DESC,"solicitudId" DESC LIMIT 1`,
    identity.aliadoId, identity.providerEnvironment, identity.documentHash);
  return match?.solicitudId ?? null;
}

// A grant may open one new draft, or let that exact draft be resumed. The
// latter does not grant another paid inquiry; reservation checks it separately.
export async function findPercentageAuthorization(db: Database, identity: PercentageIdentity,
  sourceSolicitudId: number, targetSolicitudId?: number | null) {
  const [grant] = await db.$queryRawUnsafe<Array<{ sourceSolicitudId: number }>>(`
    SELECT "sourceSolicitudId" FROM "DataCreditoPercentageAuthorization"
    WHERE "sourceSolicitudId"=$1 AND "allyId"=$2 AND environment=$3 AND "documentHash"=$4
      AND (($5::integer IS NULL AND "targetSolicitudId" IS NULL AND "consumedAt" IS NULL AND "expiresAt">clock_timestamp())
        OR ($5::integer IS NOT NULL AND "targetSolicitudId"=$5))
    FOR UPDATE`, sourceSolicitudId, identity.aliadoId, identity.providerEnvironment, identity.documentHash, targetSolicitudId ?? null);
  return grant?.sourceSolicitudId ?? null;
}

export async function bindPercentageAuthorization(db: Database, sourceSolicitudId: number, targetSolicitudId: number,
  identity: PercentageIdentity) {
  const updated = await db.$executeRawUnsafe(`
    UPDATE "DataCreditoPercentageAuthorization" g SET "targetSolicitudId"=$2,
      "retainedUntil"=GREATEST(g."retainedUntil",p."receivedAt"+make_interval(days=>p."retentionDays"))
    FROM "DataCreditoPercentageDecision" p
    WHERE g."sourceSolicitudId"=$1 AND g."targetSolicitudId" IS NULL AND g."consumedAt" IS NULL
      AND g."expiresAt">clock_timestamp() AND g."allyId"=$3 AND g.environment=$4 AND g."documentHash"=$5
      AND p."solicitudId"=$2 AND p."authorizationSourceSolicitudId"=$1 AND p."allyId"=$3 AND p.environment=$4 AND p."documentHash"=$5
      AND p.decision='WAITING'`, sourceSolicitudId, targetSolicitudId, identity.aliadoId, identity.providerEnvironment, identity.documentHash);
  if (updated !== 1) throw new Error("PERCENTAGE_AUTHORIZATION_BIND_CONFLICT");
}

// Read the policy under the same lock as admin updates. Persist this small,
// server-only snapshot on the original draft INSERT, never in the public payload.
export async function readPercentageIntake(db: Database, identity: PercentageIdentity, retentionDays: number) {
  await db.$queryRawUnsafe('SELECT id FROM "Aliado" WHERE id=$1 FOR SHARE', identity.aliadoId);
  const [policy] = await db.$queryRawUnsafe<Array<{
    enabled: boolean; queryPercentage: number; version: number; sequenceVersion: number;
  }>>(`
    SELECT COALESCE(c.enabled,false) AS enabled, COALESCE(c."queryPercentage",100) AS "queryPercentage",
      COALESCE(c.version,0) AS version, COALESCE(c."sequenceVersion",0) AS "sequenceVersion"
    FROM "Aliado" a LEFT JOIN "DataCreditoPercentageControl" c ON c."allyId"=a.id
    WHERE a.id=$1`, identity.aliadoId);
  if (!policy) throw new Error("PERCENTAGE_ALLY_MISMATCH");
  const paused = process.env.DATACREDITO_PERCENTAGE_PAUSED === "true";
  return { ...policy, active: policy.enabled && !paused, paused, retentionDays,
    allyId: identity.aliadoId, actorUserId: identity.actorUserId, environment: identity.providerEnvironment };
}

export async function capturePercentageSettings(db: Database, solicitudId: number, identity: PercentageIdentity,
  intake: Awaited<ReturnType<typeof readPercentageIntake>>, authorizationSourceSolicitudId: number | null = null) {
  // Disabled requests use only the existing draft and assessment records.
  if (!intake.active) return;
  const count = await db.$executeRawUnsafe(`
    INSERT INTO "DataCreditoPercentageDecision"
      ("solicitudId","allyId","sedeId","userId","sellerId","actorUserId","environment","documentHash",
       "enabled","queryPercentage","version","sequenceVersion","retentionDays","authorizationSourceSolicitudId")
    SELECT d.id,s."aliadoId",d."sedeId",d."usuarioId",d."vendedorId",$4,$2,$3,
      $10,$6,$7,$8,$9,$11
    FROM "CreditoBorrador" d JOIN "Sede" s ON s.id=d."sedeId"
    WHERE d.id=$5 AND s."aliadoId"=$1 AND d.estado='ABIERTO' AND d."creditoId" IS NULL
      AND d."percentageContext"->>'active'='true'`,
    identity.aliadoId, identity.providerEnvironment, identity.documentHash, identity.actorUserId, solicitudId,
    intake.queryPercentage, intake.version, intake.sequenceVersion, intake.retentionDays, intake.enabled, authorizationSourceSolicitudId);
  if (count !== 1) throw new Error("PERCENTAGE_DRAFT_MISMATCH");
}

type SlotInput = Omit<PercentageIdentity, "actorUserId"> & {
  solicitudId: number; sedeId: number; userId: number; sellerId: number | null;
};
type Slot = "ALLOW" | "REJECT" | "BLOCKED";

// Runs only after successful eligibility + quota checks, with the ally already locked.
export async function assignPercentageSlot(db: Database, input: SlotInput): Promise<Slot> {
  const [row] = await db.$queryRawUnsafe<Array<{
    matches: boolean; decision: string; enabled: boolean; queryPercentage: number;
    sequenceVersion: number; canRetry: boolean; ready: boolean;
    authorizationSourceSolicitudId: number | null;
  }>>(`
    SELECT p.decision,p.enabled,p."queryPercentage",p."sequenceVersion",p."authorizationSourceSolicitudId",
      (to_regclass('"DataCreditoPercentageAttempt_pending_key"') IS NOT NULL AND EXISTS (
        SELECT 1 FROM pg_trigger WHERE tgname='PercentageAttempt_finish'
        AND tgrelid=to_regclass('"DataCreditoAssessment"') AND tgenabled IN ('O','A'))) AS ready,
      (p."allyId"=$2 AND p."environment"=$3 AND p."documentHash"=$4 AND p."sedeId"=$5 AND
       p."userId"=$6 AND p."sellerId" IS NOT DISTINCT FROM $7::integer) AS matches,
      ((p.result='NO_EVALUADO' AND EXISTS (
        SELECT 1 FROM "DataCreditoPercentageAttempt" t WHERE t."assessmentId"=p."assessmentId"
          AND t."solicitudId"=p."solicitudId" AND t.result='NO_EVALUADO'
          AND ((t."dispatchAt" IS NULL AND t."confirmedAt" IS NULL AND t.reason IS DISTINCT FROM 'PROVIDER_OUTCOME_AMBIGUOUS')
            OR EXISTS (SELECT 1 FROM "DataCreditoAdminAccessAudit" a
              WHERE a."assessmentId"=t."assessmentId" AND
                ((a.action='OPS_TX06_RETRY_AUTHORIZED' AND a.outcome='AUTHORIZED') OR
                 (a.action='OPS_NO_EVALUABLE_RETRY_AUTH' AND a.outcome='AUTHORIZED_WITH_RISK_ACK'
                   AND t.reason='NO_EVALUABLE_INFORMATION' AND EXISTS (
                     SELECT 1 FROM "DataCreditoAssessment" original WHERE original.id=t."assessmentId"
                       AND original."providerStatus"='ACCEPTED' AND original."transactionCode"='07'
                       AND original."reusedFromAssessmentId" IS NULL AND original."expiresAt"<=CURRENT_TIMESTAMP
                   )) OR
                 (a.action='OPS_AMBIGUOUS_RETRY_AUTHORIZED' AND a.outcome='AUTHORIZED_WITH_RISK_ACK'))))
      )) OR (p."authorizationSourceSolicitudId" IS NULL AND p.result IN ('APROBADO','RECHAZADO','NO_EVALUADO')
        AND EXISTS (SELECT 1 FROM "DataCreditoEarlyRequeryAuthorization" g
          WHERE g."documentHash"=p."documentHash" AND g."providerEnvironment"=p.environment
            AND g."targetSolicitudId"=p."solicitudId" AND g."consumedAt" IS NULL
            AND g."expiresAt">(statement_timestamp() AT TIME ZONE 'UTC')
            AND p."assessmentId"=ANY(g."familyAssessmentIds"))
        AND EXISTS (SELECT 1 FROM "DataCreditoPercentageAttempt" t
          WHERE t."solicitudId"=p."solicitudId" AND t."assessmentId"=p."assessmentId" AND t.result=p.result)
        AND NOT EXISTS (SELECT 1 FROM "DataCreditoPercentageAttempt" t WHERE t."solicitudId"=p."solicitudId" AND t.result='PENDING')
      )) AS "canRetry"
    FROM "DataCreditoPercentageDecision" p WHERE p."solicitudId"=$1 FOR UPDATE OF p`,
    input.solicitudId, input.aliadoId, input.providerEnvironment, input.documentHash,
    input.sedeId, input.userId, input.sellerId);
  // Only drafts with a positive, server-side activation snapshot enter this path.
  if (!row?.ready) throw new Error("PERCENTAGE_CONTROL_NOT_READY");
  if (!row.matches) throw new Error("PERCENTAGE_OWNER_MISMATCH");
  if (row.authorizationSourceSolicitudId != null) {
    // The one grant is consumed by the attempt-insert trigger in the same
    // transaction as the quota reservation and assessment. Never fall through
    // to the normal sequence, even when the authorization has expired/purged.
    if (row.decision !== "WAITING") return "BLOCKED";
    const [grant] = await db.$queryRawUnsafe<Array<{ allowed: boolean }>>(`
      SELECT true AS allowed FROM "DataCreditoPercentageAuthorization" g
      WHERE g."sourceSolicitudId"=$1 AND g."targetSolicitudId"=$2 AND g."allyId"=$3
        AND g.environment=$4 AND g."documentHash"=$5 AND g."consumedAt" IS NULL AND g."expiresAt">clock_timestamp()
        AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='PercentageAttempt_consume_authorization'
          AND tgrelid=to_regclass('"DataCreditoPercentageAttempt"') AND tgenabled IN ('O','A'))
      FOR UPDATE`, row.authorizationSourceSolicitudId, input.solicitudId, input.aliadoId, input.providerEnvironment, input.documentHash);
    if (!grant?.allowed) return "BLOCKED";
    const recorded = await db.$executeRawUnsafe(`
      UPDATE "DataCreditoPercentageDecision" SET decision='BYPASS', reason='FINSER_INDIVIDUAL_AUTHORIZATION',
        "decidedAt"=clock_timestamp(),"unitPriceCop"=(SELECT "unitPriceCop" FROM "DataCreditoPercentageControl" WHERE "allyId"=$2)
      WHERE "solicitudId"=$1 AND decision='WAITING' AND "authorizationSourceSolicitudId"=$3`,
      input.solicitudId, input.aliadoId, row.authorizationSourceSolicitudId);
    if (recorded !== 1) throw new Error("PERCENTAGE_AUTHORIZATION_SLOT_CONFLICT");
    return "ALLOW";
  }
  if (row.decision === "REJECT") return "REJECT";
  if (row.decision !== "WAITING") {
    return row.canRetry && ["QUERY","BYPASS"].includes(row.decision) ? "ALLOW" : "BLOCKED";
  }

  const paused = process.env.DATACREDITO_PERCENTAGE_PAUSED === "true";
  let position: bigint | null = null;
  if (row.enabled && !paused) {
    const [sequence] = await db.$queryRawUnsafe<Array<{ position: bigint }>>(`
      INSERT INTO "DataCreditoPercentageSequence" AS seq ("allyId","sequenceVersion","position")
      VALUES ($1,$2,1) ON CONFLICT ("allyId","sequenceVersion") DO UPDATE
      SET "position"=seq."position"+1,"updatedAt"=clock_timestamp() RETURNING "position"`,
      input.aliadoId, row.sequenceVersion);
    position = BigInt(sequence.position);
  }
  const decision = position === null ? "BYPASS" : permitsInquiry(position, row.queryPercentage) ? "QUERY" : "REJECT";
  const reason = decision === "BYPASS" ? paused ? "EMERGENCY_PAUSE" : "CONTROL_DISABLED"
    : decision === "QUERY" ? "PERCENTAGE_ALLOWED" : "FINSER_PERCENTAGE_REJECTION";
  const recorded = await db.$executeRawUnsafe(`
    UPDATE "DataCreditoPercentageDecision" SET decision=$2, "position"=$3, reason=$4, "decidedAt"=clock_timestamp(),
      result=CASE WHEN $2='REJECT' THEN 'RECHAZADO' END,
      "unitPriceCop"=(SELECT "unitPriceCop" FROM "DataCreditoPercentageControl" WHERE "allyId"=$5)
    WHERE "solicitudId"=$1 AND decision='WAITING'`, input.solicitudId, decision, position, reason, input.aliadoId);
  if (recorded !== 1) throw new Error("PERCENTAGE_SLOT_CONFLICT");
  if (decision !== "REJECT") return "ALLOW";

  // Remove the initial pending marker from both sources. Never fabricate a bureau record.
  const closed = await db.$executeRawUnsafe(`
    UPDATE "CreditoBorrador" SET estado='CERRADO',"closedReason"='RECHAZADA',
      "closedAt"=clock_timestamp(),"updatedAt"=clock_timestamp(),
      "dataCreditoStatus"=NULL,"dataCreditoErrorCode"=NULL,
      payload=(COALESCE(payload,'{}'::jsonb) - ARRAY['dataCreditoAssessmentId','dataCreditoStatus',
        'dataCreditoErrorCode','dataCreditoUpdatedAt']) || '{"solicitudOrigen":"FINSER"}'::jsonb
    WHERE id=$1 AND estado='ABIERTO' AND "creditoId" IS NULL AND "dataCreditoAssessmentId" IS NULL
      AND "sedeId"=$2 AND "usuarioId"=$3 AND "vendedorId" IS NOT DISTINCT FROM $4::integer
      AND "currentStep"=1 AND COALESCE("expiresAt","createdAt"+interval '15 days')>clock_timestamp()`,
    input.solicitudId, input.sedeId, input.userId, input.sellerId);
  if (closed !== 1) throw new Error("PERCENTAGE_CLOSE_CONFLICT");
  return "REJECT";
}

export async function linkPercentageAttempt(db: Database, solicitudId: number, assessmentId: string) {
  const count = await db.$executeRawUnsafe(`
    WITH linked AS (
      UPDATE "DataCreditoPercentageDecision" SET "assessmentId"=$2::uuid,result='PENDING'
      WHERE "solicitudId"=$1 AND decision IN ('QUERY','BYPASS') RETURNING "allyId"
    )
    INSERT INTO "DataCreditoPercentageAttempt" ("solicitudId","assessmentId","unitPriceCop")
    SELECT $1,$2::uuid,c."unitPriceCop" FROM linked
      LEFT JOIN "DataCreditoPercentageControl" c USING ("allyId")`, solicitudId, assessmentId);
  if (count !== 1) throw new Error("PERCENTAGE_LINK_CONFLICT");
}
