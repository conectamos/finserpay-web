import "server-only";

import type { Prisma } from "@/app/generated/prisma/client";
import type { ApprovalDataCorrectionChainEntry } from "@/lib/credit-approval-data-core";

export async function readCreditContactCorrectionChain(
  db: Pick<Prisma.TransactionClient, "$queryRawUnsafe">,
  creditId: number,
): Promise<ApprovalDataCorrectionChainEntry[]> {
  const approval = await db.$queryRawUnsafe<Array<ApprovalDataCorrectionChainEntry & { createdAt: Date }>>(
    `SELECT "before","after","requestedRevision","resultingRevision","createdAt"
     FROM "CreditApprovalDataCorrection" WHERE "creditoId"=$1
     ORDER BY "resultingRevision","createdAt","id"`, creditId);
  const [ledger] = await db.$queryRawUnsafe<Array<{ present: boolean }>>(
    `SELECT to_regclass('public."ApprovalOperationalAction"') IS NOT NULL AS present`);
  if (!ledger?.present) return approval;

  const operational = await db.$queryRawUnsafe<Array<{ before: unknown; after: unknown; createdAt: Date }>>(
    `SELECT "beforeContact" AS "before","afterContact" AS "after","createdAt"
     FROM "ApprovalOperationalAction"
     WHERE "targetKind"='CREDIT' AND "targetId"=$1 AND "eventType"='CONTACT_UPDATED'
     ORDER BY "createdAt","id"`, creditId);
  return [...approval, ...operational]
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
}
