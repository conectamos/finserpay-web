import type { CreditInformativeBalanceInput } from "@/lib/credit-informative-balance";
import type { PortfolioCollectionEvidence } from "@/lib/portfolio-collection-evidence";
import {
  addCollectionComponents,
  collectionCents,
  COLLECTION_COMPONENT_KEYS,
  emptyCollectionComponents,
  sumCollectionComponents,
  type CollectionComponents,
} from "@/lib/portfolio-collection-money";
import { resolveOrdinaryPortfolioCollections } from "@/lib/portfolio-ordinary-collections";
import { estimatePortfolioCollectionByPolicy } from "@/lib/portfolio-collection-policy";
import { resolveRevisedPortfolioCollections } from "@/lib/portfolio-revised-collections";

type CollectionPayment = { id: number; valor: number; fechaAbono: Date; observacion?: string | null };

export type PortfolioCollectionCredit = {
  id: number;
  totalPaid: number;
  credit: Omit<CreditInformativeBalanceInput, "saldoPendiente">;
  plannedInstallments: { numero: number; valorProgramado: number }[];
  payments: CollectionPayment[];
  settled: boolean;
};

export type PortfolioCollectionBreakdownResult = {
  total: number;
  components: CollectionComponents;
  estimated: CollectionComponents;
  unclassified: number;
  unclassifiedCredits: number;
  policyEstimated: number;
};

const EARLY_PAYOFF_AMOUNT = /(?:^| - )Liquidacion anticipada - Capital pagado hoy (\d+(?:\.\d{1,2})?) - Saldo anterior \d+(?:\.\d{1,2})? - Condonado intereses\/fianza \d+(?:\.\d{1,2})?(?: - |$)/;

function directCapitalPayments(credit: PortfolioCollectionCredit, evidence: PortfolioCollectionEvidence) {
  const revisions = new Map(evidence.principalPayments?.map(item => [item.abonoId, collectionCents(item.capital)]));
  const direct = new Map<number, number>();
  for (const payment of credit.payments) {
    const amount = collectionCents(payment.valor);
    if (!(amount > 0)) continue;
    const payoff = credit.settled ? EARLY_PAYOFF_AMOUNT.exec(payment.observacion ?? "")?.[1] : undefined;
    if (revisions.get(payment.id) === amount || collectionCents(payoff) === amount) direct.set(payment.id, amount);
  }
  return direct;
}

function displayComponents(cents: CollectionComponents): CollectionComponents {
  return { capital: cents.capital / 100, interest: cents.interest / 100, surety: cents.surety / 100,
    insurance: cents.insurance / 100, other: cents.other / 100 };
}

export function calculatePortfolioCollections(
  credits: PortfolioCollectionCredit[],
  evidenceById: ReadonlyMap<number, PortfolioCollectionEvidence>,
): PortfolioCollectionBreakdownResult {
  let total = 0;
  let unclassified = 0;
  let unclassifiedCredits = 0;
  let policyEstimated = 0;
  const components = emptyCollectionComponents();
  const estimated = emptyCollectionComponents();

  for (const item of credits) {
    // This is the same per-credit total already calculated by Cartera from effective payments.
    const paid = collectionCents(item.totalPaid);
    if (!(paid > 0)) continue;
    total += paid;

    const evidence = evidenceById.get(item.id) ?? {};
    const direct = directCapitalPayments(item, evidence);
    const directCents = [...direct.values()].reduce((sum, amount) => sum + amount, 0);
    const known = { ...emptyCollectionComponents(), capital: directCents <= paid ? directCents : 0 };
    let allocation = { confirmed: known, estimated: emptyCollectionComponents() };

    if (directCents <= paid) {
      if (item.credit.planCapitalVigente != null) {
        allocation = resolveRevisedPortfolioCollections({
          snapshot: item.credit.planCapitalVigente,
          payments: item.payments,
          collectedCents: paid,
          directCapitalByPayment: direct,
          audits: evidence.audits,
          historicalRevisions: evidence.historicalRevisions,
        });
      } else {
        allocation = resolveOrdinaryPortfolioCollections({
          credit: item.credit,
          plannedInstallments: item.plannedInstallments,
          amortizationRows: evidence.schedule,
          collectedCents: paid - directCents,
        });
        allocation.confirmed.capital += directCents;
      }
    }

    const allocated = sumCollectionComponents(allocation.confirmed) + sumCollectionComponents(allocation.estimated);
    const valid = allocated <= paid && COLLECTION_COMPONENT_KEYS.every(key =>
      Number.isSafeInteger(allocation.confirmed[key]) && allocation.confirmed[key] >= 0 &&
      Number.isSafeInteger(allocation.estimated[key]) && allocation.estimated[key] >= 0);
    if (!valid) allocation = { confirmed: known, estimated: emptyCollectionComponents() };

    const residual = paid - sumCollectionComponents(allocation.confirmed) - sumCollectionComponents(allocation.estimated);
    const policy = estimatePortfolioCollectionByPolicy(item.credit, residual);
    const policyTotal = sumCollectionComponents(policy);
    const unresolved = residual - policyTotal;
    addCollectionComponents(allocation.estimated, policy);
    policyEstimated += policyTotal;
    if (unresolved > 0) {
      unclassified += unresolved;
      unclassifiedCredits += 1;
    }
    addCollectionComponents(components, allocation.confirmed);
    addCollectionComponents(components, allocation.estimated);
    addCollectionComponents(estimated, allocation.estimated);
  }

  return { total: total / 100, components: displayComponents(components), estimated: displayComponents(estimated),
    unclassified: unclassified / 100, unclassifiedCredits, policyEstimated: policyEstimated / 100 };
}
