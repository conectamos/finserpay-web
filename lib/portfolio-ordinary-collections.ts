import {
  ARES_COMMERCIAL_AMORTIZATION_VERSION,
  ARES_COMMERCIAL_INSTALLMENT_INCREMENT,
} from "@/lib/credit-amortization";
import {
  resolveCreditInformativeBalance,
  type CreditInformativeBalanceInput,
} from "@/lib/credit-informative-balance";
import {
  addCollectionComponents,
  allocateCollectionCents,
  collectionCents,
  emptyCollectionComponents,
  sumCollectionComponents,
  type CollectionComponents,
} from "@/lib/portfolio-collection-money";

type PlannedInstallment = { numero: number; valorProgramado: number };

export type PortfolioAmortizationRow = {
  numero: number;
  abonoCapital: unknown;
  interes: unknown;
  fianza: unknown;
  seguro: unknown;
  cuotaCobro: unknown;
};

type OrdinaryPortfolioCollectionsInput = {
  credit: Omit<CreditInformativeBalanceInput, "saldoPendiente">;
  plannedInstallments: readonly PlannedInstallment[];
  amortizationRows?: readonly PortfolioAmortizationRow[] | null;
  collectedCents: number;
};

function documentedCents(value: unknown) {
  const cents = collectionCents(value);
  return Number.isFinite(cents) ? cents : null;
}

function installmentComponents(
  scheduled: PlannedInstallment,
  amortized: PortfolioAmortizationRow,
  number: number,
  maxDiscount: number,
  roundingTolerance: number,
): CollectionComponents | null {
  const installment = documentedCents(amortized.cuotaCobro);
  const capital = documentedCents(amortized.abonoCapital);
  const interest = documentedCents(amortized.interes);
  const surety = documentedCents(amortized.fianza);
  const insurance = documentedCents(amortized.seguro);
  if (scheduled.numero !== number || amortized.numero !== number || installment === null || installment <= 0 ||
      installment !== documentedCents(scheduled.valorProgramado) ||
      capital === null || interest === null || surety === null || insurance === null) return null;

  // Honor the commercial amount actually due, including any discount already agreed in the plan.
  const effectiveInterest = installment - capital - surety - insurance;
  if (effectiveInterest < 0 || effectiveInterest < interest - maxDiscount - roundingTolerance ||
      effectiveInterest > interest + roundingTolerance) return null;

  return { capital, interest: effectiveInterest, surety, insurance, other: 0 };
}

/** Applies cash to original installments in the same order as the ordinary payment plan. */
export function resolveOrdinaryPortfolioCollections({ credit, plannedInstallments, amortizationRows, collectedCents }: OrdinaryPortfolioCollectionsInput) {
  const confirmed = emptyCollectionComponents();
  let estimated = emptyCollectionComponents();
  const contractualCents = documentedCents(credit.montoCredito);
  if (!Number.isSafeInteger(collectedCents) || collectedCents <= 0 || contractualCents === null || contractualCents <= 0) {
    return { confirmed, estimated };
  }

  let remaining = Math.min(collectedCents, contractualCents);
  if (!amortizationRows?.length) {
    // Without installment-level evidence, use the validated legacy totals only as weights.
    const { originalComponents } = resolveCreditInformativeBalance({
      ...credit,
      saldoPendiente: contractualCents / 100,
      settled: false,
    });
    if (originalComponents) {
      const weights = {
        capital: collectionCents(originalComponents.capital),
        interest: collectionCents(originalComponents.intereses),
        surety: collectionCents(originalComponents.fianza),
        insurance: collectionCents(originalComponents.seguro),
        other: 0,
      };
      const documentedTotal = sumCollectionComponents(weights);
      if (documentedTotal > 0 && documentedTotal === collectionCents(originalComponents.total)) {
        estimated = allocateCollectionCents(Math.min(remaining, documentedTotal), weights);
      }
    }
    return { confirmed, estimated };
  }

  const commercial = !!credit.amortizacion && typeof credit.amortizacion === "object" &&
    "calculoVersion" in credit.amortizacion && credit.amortizacion.calculoVersion === ARES_COMMERCIAL_AMORTIZATION_VERSION;
  const maxDiscount = commercial ? collectionCents(ARES_COMMERCIAL_INSTALLMENT_INCREMENT) : 0;
  for (const [index, scheduled] of plannedInstallments.entries()) {
    if (!remaining) break;
    const amortized = amortizationRows[index];
    if (!amortized) break;
    // The last non-commercial installment absorbs preceding per-installment cent rounding.
    const roundingTolerance = !commercial && index === plannedInstallments.length - 1
      ? plannedInstallments.length + 2 : 2;
    const components = installmentComponents(scheduled, amortized, index + 1, maxDiscount, roundingTolerance);
    if (!components) break;
    const due = sumCollectionComponents(components);
    if (remaining < due) {
      estimated = allocateCollectionCents(remaining, components);
      break;
    }
    addCollectionComponents(confirmed, components);
    remaining -= due;
  }

  return { confirmed, estimated };
}
