import { colombiaDateKey } from "@/lib/colombia-date";
import { parseAuditedReceiptAllocation } from "@/lib/credit-audit-receipt";
import { validateHistoricalSource } from "@/lib/credit-historical-reconciliation";
import {
  parseCapitalPlanSnapshot,
  resolveCapitalPlanRows,
  type CapitalPlanSnapshot,
} from "@/lib/credit-principal-payment";
import {
  addCollectionComponents,
  collectionCents,
  emptyCollectionComponents,
  sumCollectionComponents,
  type CollectionComponents,
} from "@/lib/portfolio-collection-money";

type Payment = Parameters<typeof parseAuditedReceiptAllocation>[2][number];
type Audit = Parameters<typeof parseAuditedReceiptAllocation>[0];

export type HistoricalCollectionRevision = {
  source: unknown;
  paymentIds: unknown;
  snapshotAfter: unknown;
};

type RevisedCollectionsInput = {
  snapshot: unknown;
  payments: Payment[];
  collectedCents: number;
  directCapitalByPayment: ReadonlyMap<number, number>;
  audits?: Audit[];
  historicalRevisions?: HistoricalCollectionRevision[];
};

function sameCut(plan: CapitalPlanSnapshot, source: CapitalPlanSnapshot | null) {
  if (!source || source.revision !== plan.revision || source.totalAbonadoAlCorte !== plan.totalAbonadoAlCorte ||
    source.abonosAlCorte.length !== plan.abonosAlCorte.length) return false;
  const sourcePayments = new Map(source.abonosAlCorte.map(payment => [payment.id, payment.valor]));
  return plan.abonosAlCorte.every(payment => sourcePayments.get(payment.id) === payment.valor);
}

function planComponents(rows: ReturnType<typeof resolveCapitalPlanRows>) {
  const totals = emptyCollectionComponents();
  for (const row of rows) {
    const paid = row.componentsPaid;
    addCollectionComponents(totals, {
      capital: collectionCents(paid.capital),
      interest: collectionCents(paid.interes),
      surety: collectionCents(paid.fianza),
      insurance: collectionCents(paid.seguro),
      other: 0,
    });
  }
  return totals;
}

function auditedCutComponents(
  audit: Audit,
  plan: CapitalPlanSnapshot,
  payments: Payment[],
  atCut: CollectionComponents,
  scheduledAtCut: number,
): CollectionComponents | null {
  if (!sameCut(plan, parseCapitalPlanSnapshot(audit.snapshotAfter))) return null;

  const totals = emptyCollectionComponents();
  let ordinaryWithoutComponents = 0;
  let documentedOrdinary = 0;
  for (const payment of plan.abonosAlCorte) {
    const receipt = parseAuditedReceiptAllocation(audit, payment.id, payments);
    if (!receipt) return null;
    if (receipt.sourceComponents) {
      const source = receipt.sourceComponents;
      documentedOrdinary += collectionCents(receipt.ordinaryInstallment);
      addCollectionComponents(totals, {
        capital: collectionCents(source.capital),
        interest: collectionCents(source.interes),
        surety: 0,
        insurance: collectionCents(source.seguro),
        other: collectionCents(source.mora) + collectionCents(source.otros),
      });
    } else {
      totals.capital += collectionCents(receipt.extraordinaryPrincipal);
      totals.interest += collectionCents(receipt.additionalInterest);
      totals.other += collectionCents(receipt.lateFee) + collectionCents(receipt.otherCharges);
      ordinaryWithoutComponents += collectionCents(receipt.ordinaryInstallment);
    }
  }
  if (documentedOrdinary === 0 && ordinaryWithoutComponents === scheduledAtCut) {
    addCollectionComponents(totals, atCut);
  }
  return totals;
}

function historicalCutComponents(
  revision: HistoricalCollectionRevision,
  plan: CapitalPlanSnapshot,
  payments: ReadonlyMap<number, Payment>,
): CollectionComponents | null {
  if (!sameCut(plan, parseCapitalPlanSnapshot(revision.snapshotAfter))) return null;

  const source = validateHistoricalSource(revision.source);
  const ids = revision.paymentIds;
  if (!Array.isArray(ids) || ids.length !== source.abonos.length ||
    ids.length !== plan.abonosAlCorte.length || new Set(ids).size !== ids.length) return null;

  const cutIds = new Set(plan.abonosAlCorte.map(payment => payment.id));
  const totals = emptyCollectionComponents();
  for (const [index, receipt] of source.abonos.entries()) {
    const id: unknown = ids[index];
    if (typeof id !== "number" || !cutIds.has(id)) return null;
    const payment = payments.get(id);
    if (!payment || collectionCents(payment.valor) !== collectionCents(receipt.total) ||
      (colombiaDateKey(payment.fechaAbono) !== receipt.fecha &&
        payment.fechaAbono.toISOString().slice(0, 10) !== receipt.fecha)) return null;
    addCollectionComponents(totals, {
      capital: collectionCents(receipt.capital),
      interest: collectionCents(receipt.interes),
      surety: 0,
      insurance: collectionCents(receipt.seguro),
      other: collectionCents(receipt.mora) + collectionCents(receipt.otros),
    });
  }
  return totals;
}

/**
 * Cash at the registered cut and later receipts are reconciled independently.
 * An audited receipt takes precedence over a plan allocation for that same cash.
 */
export function resolveRevisedPortfolioCollections(input: RevisedCollectionsInput) {
  const { snapshot, payments, collectedCents, directCapitalByPayment, audits = [], historicalRevisions = [] } = input;
  const estimated = emptyCollectionComponents();
  const active = new Map(payments.map(payment => [payment.id, payment]));
  const direct = emptyCollectionComponents();
  if (active.size !== payments.length || !Number.isSafeInteger(collectedCents) || collectedCents < 0) {
    return { confirmed: direct, estimated };
  }

  for (const [id, amount] of directCapitalByPayment) {
    if (amount > 0 && Number.isSafeInteger(amount) && collectionCents(active.get(id)?.valor) === amount) {
      direct.capital += amount;
    }
  }
  if (direct.capital > collectedCents) return { confirmed: emptyCollectionComponents(), estimated };

  try {
    const plan = parseCapitalPlanSnapshot(snapshot);
    if (!plan || plan.abonosAlCorte.some(payment => collectionCents(active.get(payment.id)?.valor) !== collectionCents(payment.valor))) {
      return { confirmed: direct, estimated };
    }
    let directAtCut = 0;
    for (const payment of plan.abonosAlCorte) {
      const amount = collectionCents(payment.valor);
      if (directCapitalByPayment.get(payment.id) === amount) directAtCut += amount;
    }
    const cutCents = collectionCents(plan.totalAbonadoAlCorte);
    const afterCutDirect = direct.capital - directAtCut;
    const ordinaryAfterCut = collectedCents - cutCents - afterCutDirect;
    const scheduledAtCut = plan.cuotas.reduce((sum, row) => sum + collectionCents(row.valorAbonadoAlCorte), 0);
    if (ordinaryAfterCut < 0 || scheduledAtCut + directAtCut > cutCents) {
      return { confirmed: direct, estimated };
    }

    const remainingScheduled = plan.cuotas.reduce((sum, row) =>
      sum + collectionCents(row.valorProgramado) - collectionCents(row.valorAbonadoAlCorte), 0);
    const settledScheduleCents = cutCents + Math.min(ordinaryAfterCut, remainingScheduled);
    const atCut = planComponents(resolveCapitalPlanRows(plan, cutCents / 100));
    const now = planComponents(resolveCapitalPlanRows(plan, settledScheduleCents / 100));
    const confirmed = {
      capital: afterCutDirect + now.capital - atCut.capital,
      interest: now.interest - atCut.interest,
      surety: now.surety - atCut.surety,
      insurance: now.insurance - atCut.insurance,
      other: 0,
    };

    let documented: CollectionComponents | null = null;
    try {
      if (audits.length + historicalRevisions.length === 1) {
        documented = audits[0]
          ? auditedCutComponents(audits[0], plan, payments, atCut, scheduledAtCut)
          : historicalCutComponents(historicalRevisions[0], plan, active);
      }
    } catch {
      // A stale or mismatched historical receipt cannot reclassify an active payment.
    }

    if (historicalRevisions.length) {
      // The historical importer stores the document's "otros" as a future schedule component.
      if (documented) confirmed.other += confirmed.surety;
      confirmed.surety = 0;
    }
    if (documented && sumCollectionComponents(documented) <= cutCents) {
      addCollectionComponents(confirmed, documented);
    } else {
      confirmed.capital += directAtCut;
      // An older documentary cut may contain charges that cannot safely follow a later plan.
      if (!audits.length && !historicalRevisions.length) addCollectionComponents(confirmed, atCut);
    }

    return { confirmed: sumCollectionComponents(confirmed) <= collectedCents ? confirmed : direct, estimated };
  } catch {
    return { confirmed: direct, estimated };
  }
}
