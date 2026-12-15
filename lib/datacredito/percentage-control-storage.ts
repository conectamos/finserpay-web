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
    ORDER BY "decidedAt" DESC LIMIT 1`,
    identity.aliadoId, identity.providerEnvironment, identity.documentHash);
  return match?.solicitudId ?? null;
}

// Called inside the transaction creating the draft. Admin writes lock the same ally.
export async function capturePercentageSettings(db: Database, solicitudId: number, identity: PercentageIdentity) {
  await db.$queryRawUnsafe('SELECT id FROM "Aliado" WHERE id=$1 FOR SHARE', identity.aliadoId);
  const count = await db.$executeRawUnsafe(`
    INSERT INTO "DataCreditoPercentageDecision"
      ("solicitudId","allyId","sedeId","userId","sellerId","actorUserId","environment","documentHash",
       "enabled","queryPercentage","version","sequenceVersion")
    SELECT d.id,s."aliadoId",d."sedeId",d."usuarioId",d."vendedorId",$4,$2,$3,
      COALESCE(c.enabled,false), COALESCE(c."queryPercentage",100), COALESCE(c.version,0), COALESCE(c."sequenceVersion",0)
    FROM "CreditoBorrador" d JOIN "Sede" s ON s.id=d."sedeId"
    LEFT JOIN "DataCreditoPercentageControl" c ON c."allyId"=s."aliadoId"
    WHERE d.id=$5 AND s."aliadoId"=$1 AND d.estado='ABIERTO' AND d."creditoId" IS NULL`,
    identity.aliadoId, identity.providerEnvironment, identity.documentHash, identity.actorUserId, solicitudId);
  if (count !== 1) throw new Error("PERCENTAGE_DRAFT_MISMATCH");
}

type SlotInput = Omit<PercentageIdentity, "actorUserId"> & {
  solicitudId: number; sedeId: number; userId: number; sellerId: number | null;
};
type Slot = "LEGACY" | "ALLOW" | "REJECT" | "BLOCKED";

// Runs only after successful eligibility + quota checks, with the ally already locked.
export async function assignPercentageSlot(db: Database, input: SlotInput): Promise<Slot> {
  const [row] = await db.$queryRawUnsafe<Array<{
    matches: boolean; decision: string; enabled: boolean; queryPercentage: number;
    sequenceVersion: number; canRetry: boolean;
  }>>(`
    SELECT p.decision,p.enabled,p."queryPercentage",p."sequenceVersion",
      (p."allyId"=$2 AND p."environment"=$3 AND p."documentHash"=$4 AND p."sedeId"=$5 AND
       p."userId"=$6 AND p."sellerId" IS NOT DISTINCT FROM $7::integer) AS matches,
      (p.result='NO_EVALUADO' AND EXISTS (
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
      )) AS "canRetry"
    FROM "DataCreditoPercentageDecision" p WHERE p."solicitudId"=$1 FOR UPDATE OF p`,
    input.solicitudId, input.aliadoId, input.providerEnvironment, input.documentHash,
    input.sedeId, input.userId, input.sellerId);
  // Drafts created before rollout are never assigned a new policy.
  if (!row) return "LEGACY";
  if (!row.matches) throw new Error("PERCENTAGE_OWNER_MISMATCH");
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
