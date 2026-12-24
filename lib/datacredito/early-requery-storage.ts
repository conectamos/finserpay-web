import "server-only";

import type { Prisma } from "@/app/generated/prisma/client";

type Database = Pick<Prisma.TransactionClient, "$queryRawUnsafe">;

export type EarlyRequeryIdentity = { documentHash: string; providerEnvironment: string };

export type EarlyRequeryAuthorizationRow = EarlyRequeryIdentity & {
  assessmentId: string;
  mutationId: string;
  actorUserId: number;
  reason: string;
  originalExpiresAt: Date;
  authorizedAt: Date;
  expiresAt: Date;
  retainedUntil: Date;
  targetSolicitudId: number | null;
  consumedAt: Date | null;
  consumedSolicitudId: number | null;
  newAssessmentId: string | null;
};

export async function earlyRequerySchemaReady(db: Database) {
  const [row] = await db.$queryRawUnsafe<Array<{ ready: boolean }>>(`
    SELECT to_regclass('"DataCreditoEarlyRequeryAuthorization"') IS NOT NULL
      AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='EarlyRequeryAuthorization_protect'
        AND tgrelid=to_regclass('"DataCreditoEarlyRequeryAuthorization"') AND tgenabled IN ('O','A')
        AND tgtype=31 AND tgfoid=to_regprocedure('"FinserProtectEarlyRequeryAuthorization"()'))
      AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='EarlyRequeryAuthorization_consume'
        AND tgrelid=to_regclass('"DataCreditoAssessment"') AND tgenabled IN ('O','A')
        AND tgtype=5 AND tgfoid=to_regprocedure('"FinserConsumeEarlyRequeryAuthorization"()')) AS ready`);
  return row?.ready === true;
}

// Call inside the existing document advisory lock. The AFTER INSERT guard
// consumes an available grant atomically with the new paid reservation.
export async function findActiveEarlyRequeryAuthorization(db: Database, identity: EarlyRequeryIdentity) {
  const [grant] = await db.$queryRawUnsafe<EarlyRequeryAuthorizationRow[]>(`
    SELECT * FROM "DataCreditoEarlyRequeryAuthorization"
    WHERE "documentHash"=$1 AND "providerEnvironment"=$2
      AND "consumedAt" IS NULL AND "expiresAt">(statement_timestamp() AT TIME ZONE 'UTC')
    ORDER BY "authorizedAt" DESC LIMIT 1 FOR UPDATE`, identity.documentHash, identity.providerEnvironment);
  if (grant && !await earlyRequerySchemaReady(db)) throw new Error("EARLY_REQUERY_SCHEMA_NOT_READY");
  return grant ?? null;
}

export function earlyRequeryMatchesTarget(grant: EarlyRequeryAuthorizationRow | null, solicitudId: number) {
  return grant === null || grant.targetSolicitudId === null || grant.targetSolicitudId === solicitudId;
}
