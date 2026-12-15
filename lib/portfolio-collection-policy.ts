import { annualEffectiveToPeriodicRate, roundPeriodicRateForAres } from "@/lib/credit-amortization";
import { getPaymentFrequencyPeriodsPerYear, PAYMENT_FREQUENCY_OPTIONS } from "@/lib/credit-factory";
import { CREDIT_INFORMATIVE_REFERENCE_RATES, type CreditInformativeBalanceInput } from "@/lib/credit-informative-balance";
import { allocateCollectionCents, collectionCents, emptyCollectionComponents, sumCollectionComponents } from "@/lib/portfolio-collection-money";

type CollectionTerms = Omit<CreditInformativeBalanceInput, "saldoPendiente">;

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function validCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 600;
}

function readTerm(credit: CollectionTerms) {
  const contract = record(credit.contratoSnapshot);
  const financial = record(contract?.financiero) ?? contract;
  const amortization = record(credit.amortizacion);
  const currentPlan = record(credit.planCapitalVigente);
  const documented = [amortization?.numeroCuotas, currentPlan?.numeroCuotasOriginal, credit.plazoMeses,
    financial?.numeroCuotas, financial?.plazoMeses, financial?.plazo].find(validCount);
  const frequency = [amortization?.frecuenciaPago, credit.frecuenciaPago, financial?.frecuenciaPago]
    .map(value => typeof value === "string" ? value.trim().toUpperCase() : "")
    .find(value => PAYMENT_FREQUENCY_OPTIONS.some(option => option.value === value));
  if (!frequency) return null;
  if (documented) return { count: documented, frequency };

  // An administrative revision can change the remaining obligation without changing the original term.
  const obligation = collectionCents(financial?.montoCredito ?? financial?.saldoFinanciado ??
    (currentPlan ? undefined : credit.montoCredito));
  const installment = collectionCents(financial?.valorCuota ?? (currentPlan ? undefined : credit.valorCuota));
  if (!(installment > 0 && obligation > 0)) return null;
  const quotient = obligation / installment;
  const nearest = Math.round(quotient);
  const inferred = Math.abs(obligation - nearest * installment) <= nearest ? nearest : Math.ceil(quotient);
  return validCount(inferred) ? { count: inferred, frequency } : null;
}

/** Derive proportions only. This applies to already collected cash, never to contractual terms. */
export function estimatePortfolioCollectionByPolicy(credit: CollectionTerms, residualCents: number) {
  if (!Number.isSafeInteger(residualCents) || residualCents <= 0) return emptyCollectionComponents();
  const term = readTerm(credit);
  if (!term) return emptyCollectionComponents();

  const { tasaInteresEa, fianzaTotalPorcentaje, seguroCuotaPorcentaje } = CREDIT_INFORMATIVE_REFERENCE_RATES;
  const rate = roundPeriodicRateForAres(annualEffectiveToPeriodicRate(tasaInteresEa, getPaymentFrequencyPeriodsPerYear(term.frequency)));
  const unitInterest = rate > 0 ? Math.max(0, term.count * rate / (1 - Math.pow(1 + rate, -term.count)) - 1) : 0;
  // The reference principal is a proportional weight, not an amount charged or recognized.
  const scale = Math.max(residualCents, 100_000_000);
  const weights = {
    capital: scale,
    interest: Math.round(scale * unitInterest),
    surety: Math.round(scale * fianzaTotalPorcentaje / 100),
    insurance: Math.round(scale * seguroCuotaPorcentaje * term.count / 100),
    other: 0,
  };
  return Number.isSafeInteger(sumCollectionComponents(weights))
    ? allocateCollectionCents(residualCents, weights)
    : emptyCollectionComponents();
}
