import "server-only";

import prisma, { type AppPrismaClient } from "@/lib/prisma";

export type PortfolioCollectionScheduleRow = { numero: number; abonoCapital: unknown; interes: unknown; fianza: unknown; seguro: unknown; cuotaCobro: unknown };
export type PortfolioCollectionAudit = { abonoId: number; sourceReceipt: string; allocations: unknown; snapshotAfter: unknown };
export type PortfolioHistoricalCollection = { source: unknown; paymentIds: unknown; snapshotAfter: unknown };
export type PortfolioCollectionEvidence = {
  schedule?: PortfolioCollectionScheduleRow[];
  principalPayments?: Array<{ abonoId: number; capital: unknown }>;
  audits?: PortfolioCollectionAudit[];
  historicalRevisions?: PortfolioHistoricalCollection[];
};

type ScopedCredit = {
  id: number; hasPayments: boolean; hasAmortization: boolean; revised: boolean;
  schedule?: PortfolioCollectionScheduleRow[];
};
type EvidenceDb = Pick<AppPrismaClient, "$queryRaw" | "creditoAmortizacionCuota">;

/** All IDs come from the central administrator's already-filtered Cartera query. */
export async function getPortfolioCollectionEvidence(credits: ScopedCredit[], db: EvidenceDb = prisma) {
  const paid = credits.filter(credit => credit.hasPayments);
  const originals = paid.filter(credit => credit.hasAmortization && !credit.revised);
  const originalIds = originals.filter(credit => !credit.schedule).map(credit => credit.id);
  const revisedIds = paid.filter(credit => credit.revised).map(credit => credit.id);
  const paidIds = paid.map(credit => credit.id);
  const evidence = new Map<number, PortfolioCollectionEvidence>();
  if (!paidIds.length) return evidence;
  // Bind the scoped IDs as one PostgreSQL array literal so the adapter receives a scalar.
  const paidIdArray = `{${paidIds.join(",")}}`;

  for (const credit of originals) evidence.set(credit.id, { schedule: credit.schedule ?? [] });
  const [schedule, revisions, audits] = await Promise.all([
    originalIds.length ? db.creditoAmortizacionCuota.findMany({
      where: { amortizacion: { creditoId: { in: originalIds } } },
      select: { numero: true, abonoCapital: true, interes: true, fianza: true, seguro: true, cuotaCobro: true,
        amortizacion: { select: { creditoId: true } } },
      orderBy: [{ amortizacionId: "asc" }, { numero: "asc" }],
    }) : [],
    db.$queryRaw<Array<{ creditoId: number; abonoId: number; capital: unknown; source: unknown; paymentIds: unknown; snapshotAfter: unknown }>>`
      SELECT "creditoId", "abonoId", resultado->'quote'->'abonoCapital' AS capital,
        CASE WHEN "idempotencyKey" LIKE 'HISTORICAL:%' THEN conciliacion END AS source,
        CASE WHEN "idempotencyKey" LIKE 'HISTORICAL:%' THEN resultado->'abonoIds' END AS "paymentIds",
        CASE WHEN "idempotencyKey" LIKE 'HISTORICAL:%' THEN "snapshotAfter" END AS "snapshotAfter"
      FROM "CreditPrincipalPaymentRevision" WHERE "creditoId" = ANY(${paidIdArray}::int[])
      ORDER BY "creditoId", revision
    `,
    revisedIds.length ? readPortfolioCollectionAudits(db, revisedIds) : [],
  ]);

  for (const { amortizacion, ...row } of schedule) evidence.get(amortizacion.creditoId)?.schedule?.push(row);

  for (const row of revisions) {
    const entry = evidence.get(row.creditoId) ?? {};
    if (row.capital !== null) (entry.principalPayments ??= []).push({ abonoId: row.abonoId, capital: row.capital });
    if (row.source !== null) (entry.historicalRevisions ??= []).push({ source: row.source, paymentIds: row.paymentIds, snapshotAfter: row.snapshotAfter });
    evidence.set(row.creditoId, entry);
  }
  for (const { creditoId, ...audit } of audits) {
    const entry = evidence.get(creditoId) ?? {};
    (entry.audits ??= []).push(audit);
    evidence.set(creditoId, entry);
  }
  return evidence;
}

async function readPortfolioCollectionAudits(db: EvidenceDb, creditIds: number[]) {
  const registry = await db.$queryRaw<Array<{ present: boolean }>>`SELECT to_regclass('public."CreditAresReconciliation"') IS NOT NULL AS present`;
  if (!registry[0]?.present) return [];
  const creditIdArray = `{${creditIds.join(",")}}`;
  return db.$queryRaw<Array<PortfolioCollectionAudit & { creditoId: number }>>`
    SELECT "creditoId", "abonoId", "sourceReceipt", allocations, "snapshotAfter"
    FROM "CreditAresReconciliation" WHERE "creditoId" = ANY(${creditIdArray}::int[])
  `;
}
