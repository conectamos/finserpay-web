import {
  annualEffectiveToPeriodicRate,
  floorCommercialInstallment,
  roundPeriodicRateForAres,
} from "@/lib/credit-amortization";
import { PAYMENT_FREQUENCY_OPTIONS, getPaymentFrequencyPeriodsPerYear } from "@/lib/credit-factory";
import { getCapitalOutstandingBalance } from "@/lib/credit-principal-payment";
import { calculateMassCreditComponents, readMassCreditComponents } from "@/lib/mass-credit-financial-components";
import { splitOutstandingBalance, type OutstandingBalanceInput } from "@/lib/credit-outstanding-balance";

export const CREDIT_INFORMATIVE_REFERENCE_RATES = Object.freeze({
  tasaInteresEa: 29.24,
  fianzaTotalPorcentaje: 75,
  seguroCuotaPorcentaje: 0.03,
} as const);

export type CreditInformativeBalanceInput = OutstandingBalanceInput & {
  frecuenciaPago?: string | null;
  tasaInteresEa?: number | null;
  fianzaPorcentaje?: number | null;
  amortizacion?: unknown;
  settled?: boolean;
};
export type CreditInformativeComponents = {
  capital: number; fianza: number; intereses: number; seguro: number;
  total: number; cuota: number; numeroCuotas: number;
};
export type CreditInformativeBalanceResult = {
  balances: { saldoCapital: number; saldoFianza: number; saldoIntereses: number; saldoSeguro: number };
  ratesReference: typeof CREDIT_INFORMATIVE_REFERENCE_RATES;
  source: "CAPITAL_CONCILIADO" | "MASIVO_DOCUMENTADO" | "AMORTIZACION_DOCUMENTADA" | "COMPONENTES_DOCUMENTADOS" |
    "RECONSTRUIDO" | "ESTIMADO" | "REQUIERE_CONCILIACION" | "SALDADO";
  sourceLabel: string;
  note: string | null;
  estimated: boolean;
  originalComponents?: CreditInformativeComponents;
};

const SOURCE_LABELS: Record<CreditInformativeBalanceResult["source"], string> = {
  CAPITAL_CONCILIADO: "Componentes del plan de capital conciliado",
  MASIVO_DOCUMENTADO: "Componentes registrados de la importación",
  AMORTIZACION_DOCUMENTADA: "Componentes de la amortización registrada",
  COMPONENTES_DOCUMENTADOS: "Componentes financieros registrados",
  RECONSTRUIDO: "Desglose reconstruido · solo informativo",
  ESTIMADO: "Desglose estimado · solo informativo",
  REQUIERE_CONCILIACION: "Desglose pendiente de conciliación",
  SALDADO: "Sin saldo pendiente",
};
const INFORMATIVE_NOTE = "Distribución informativa del saldo existente; no modifica la deuda, las cuotas ni los pagos. No es una liquidación ni una conciliación de capital.";

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function amount(value: unknown): number | null {
  if (value == null || typeof value === "boolean" || (typeof value === "string" && !value.trim())) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1e12 && Number.isSafeInteger(Math.round(parsed * 100))
    ? Math.round(parsed * 100) / 100 : null;
}
function cents(value: number) { return Math.round(value * 100); }
function knownCapital(input: CreditInformativeBalanceInput) {
  const base = amount(input.saldoBaseFinanciado);
  if (base !== null && base > 0) return base;
  const sale = amount(input.valorEquipoTotal);
  const initial = amount(input.cuotaInicial);
  return sale !== null && initial !== null && sale > initial ? (cents(sale) - cents(initial)) / 100 : null;
}

/** Largest remainders partition the existing balance; no component becomes a new charge. */
function partition(pending: number, weights: readonly number[]): CreditInformativeBalanceResult["balances"] {
  const debt = BigInt(cents(pending));
  const values = weights.map(value => BigInt(cents(value)));
  const total = values.reduce((sum, value) => sum + value, BigInt(0));
  if (total === BigInt(0)) return { saldoCapital: pending, saldoFianza: 0, saldoIntereses: 0, saldoSeguro: 0 };
  const parts = values.map((value, index) => ({ index, value: debt * value / total, remainder: debt * value % total }));
  let remainder = debt - parts.reduce((sum, part) => sum + part.value, BigInt(0));
  for (const part of [...parts].sort((left, right) => left.remainder === right.remainder
    ? left.index - right.index : left.remainder > right.remainder ? -1 : 1)) {
    if (remainder === BigInt(0)) break;
    part.value += BigInt(1);
    remainder -= BigInt(1);
  }
  return { saldoCapital: Number(parts[0].value) / 100, saldoFianza: Number(parts[1].value) / 100,
    saldoIntereses: Number(parts[2].value) / 100, saldoSeguro: Number(parts[3].value) / 100 };
}
function result(
  source: CreditInformativeBalanceResult["source"],
  balances: CreditInformativeBalanceResult["balances"],
  note: string | null = null,
  originalComponents?: CreditInformativeComponents,
): CreditInformativeBalanceResult {
  return { balances, ratesReference: CREDIT_INFORMATIVE_REFERENCE_RATES, source, sourceLabel: SOURCE_LABELS[source],
    note, estimated: source === "ESTIMADO", ...(originalComponents ? { originalComponents } : {}) };
}
function componentWeights(components: CreditInformativeComponents) {
  return [components.capital, components.fianza, components.intereses, components.seguro];
}
function baseline(input: CreditInformativeBalanceInput, pending: number, note: string) {
  const previous = { ...splitOutstandingBalance({ ...input, planCapitalVigente: undefined, contratoSnapshot: undefined }), saldoSeguro: 0 };
  if (Object.values(previous).every(value => amount(value) !== null) &&
      Object.values(previous).reduce((sum, value) => sum + cents(value), 0) === cents(pending)) {
    return result("REQUIERE_CONCILIACION", previous, note);
  }
  return result("REQUIERE_CONCILIACION", partition(pending,
    [knownCapital(input) ?? 0, amount(input.valorFianza) ?? 0, amount(input.valorInteres) ?? 0, 0]), note);
}

/** Validate persisted totals against the current credit before using them as a presentation source. */
function amortizationComponents(input: CreditInformativeBalanceInput): CreditInformativeComponents | "CONFLICT" | null {
  const header = record(input.amortizacion);
  const fields = ["valorFinanciado", "totalFianza", "totalInteres", "totalSeguro", "totalPagar"] as const;
  if (!header || !fields.some(field => Object.hasOwn(header, field))) return null;
  const values = fields.map(field => amount(header[field]));
  const count = Number(header.numeroCuotas);
  const version = String(header.calculoVersion ?? "");
  const original = amount(input.montoCredito);
  const principal = knownCapital(input);
  if (values.some(value => value === null) || !["FRANCES_V1", "ARES_FRANCES_V1", "ARES_FRANCES_V2"].includes(version) ||
      !Number.isSafeInteger(count) || count < 1 || count > 600 || count !== input.plazoMeses || original === null) return "CONFLICT";
  const [capital, fianza, grossInterest, seguro, total] = values as number[];
  if (capital <= 0 || cents(total) !== cents(original) || (principal !== null && cents(capital) !== cents(principal))) return "CONFLICT";
  if (header.frecuenciaPago && input.frecuenciaPago && String(header.frecuenciaPago).trim().toUpperCase() !== input.frecuenciaPago.trim().toUpperCase()) return "CONFLICT";
  const quota = amount(input.valorCuota);
  if (quota === null || quota <= 0) return "CONFLICT";
  const gross = cents(capital) + cents(fianza) + cents(grossInterest) + cents(seguro);
  const effectiveInterest = cents(total) - cents(capital) - cents(fianza) - cents(seguro);
  if (effectiveInterest < 0) return "CONFLICT";
  const recordedSurety = amount(input.valorFianza);
  const recordedInterest = amount(input.valorInteres);
  const acceptedInterest = [effectiveInterest, cents(grossInterest), effectiveInterest + cents(seguro), cents(grossInterest) + cents(seguro)];
  if ((recordedSurety !== null && recordedSurety > 0 && cents(recordedSurety) !== cents(fianza)) ||
      (recordedInterest !== null && recordedInterest > 0 && !acceptedInterest.includes(cents(recordedInterest)))) return "CONFLICT";
  if (version === "ARES_FRANCES_V2") {
    const commercial = amount(header.cuotaComercial);
    if (commercial === null || cents(commercial) !== cents(quota) || cents(quota) * count !== cents(total) ||
        gross < cents(total) - 1 || gross - cents(total) > count * 5000 + 1) return "CONFLICT";
  } else if (Math.abs(gross - cents(total)) > 1) return "CONFLICT";
  // Existing commercial discounts stay discounted; do not resurrect theoretical interest.
  return { capital, fianza, intereses: effectiveInterest / 100, seguro, total, cuota: quota, numeroCuotas: count };
}

function snapshotComponents(input: CreditInformativeBalanceInput): CreditInformativeComponents | "CONFLICT" | null {
  const root = record(input.contratoSnapshot);
  const financial = record(root?.financiero) ?? root;
  if (!financial) return null;
  const values = [financial.saldoBaseFinanciado ?? financial.valorFinanciado, financial.valorFianza,
    financial.valorInteres, financial.valorSeguro, financial.montoCredito ?? financial.saldoFinanciado,
    financial.valorCuota, financial.numeroCuotas ?? financial.plazoMeses ?? financial.plazo ?? financial.cuotas];
  if (values.some(value => value == null)) return null;
  const parsed = values.slice(0, 6).map(amount);
  const count = Number(values[6]);
  if (parsed.some(value => value === null) || !Number.isSafeInteger(count) || count < 1 || count > 600 || count !== input.plazoMeses) return "CONFLICT";
  const [capital, fianza, intereses, seguro, total, cuota] = parsed as number[];
  const principal = knownCapital(input);
  const recordedSurety = amount(input.valorFianza);
  const recordedInterest = amount(input.valorInteres);
  const currentQuota = amount(input.valorCuota);
  const currentTotal = amount(input.montoCredito);
  if (capital <= 0 || cuota <= 0 || currentQuota === null || currentTotal === null ||
      cents(total) !== cents(currentTotal) || cents(cuota) !== cents(currentQuota) ||
      cents(capital) + cents(fianza) + cents(intereses) + cents(seguro) !== cents(total) ||
      (principal !== null && cents(principal) !== cents(capital)) ||
      (recordedSurety !== null && recordedSurety > 0 && cents(recordedSurety) !== cents(fianza)) ||
      (recordedInterest !== null && recordedInterest > 0 && cents(recordedInterest) !== cents(intereses) &&
        cents(recordedInterest) !== cents(intereses) + cents(seguro))) return "CONFLICT";
  return { capital, fianza, intereses, seguro, total, cuota, numeroCuotas: count };
}

/** The old unsigned importer stored all embedded charges in valorInteres. */
function hasReconciledLegacyEmbeddedCharges(
  input: CreditInformativeBalanceInput,
  terms: { capital: number; cuota: number; numeroCuotas: number; total: number },
): boolean {
  const root = record(input.contratoSnapshot);
  const origin = record(root?.origen);
  const financial = record(root?.financiero);
  if (!root || !financial || origin?.tipo !== "IMPORTACION_MASIVA" || origin.sinFirmaDigital !== true ||
      input.amortizacion != null || amount(input.valorFianza) !== 0 ||
      [input.tasaInteresEa, input.fianzaPorcentaje]
        .some(value => value != null && (!Number.isFinite(Number(value)) || Number(value) !== 0))) return false;
  // A signed contract or any explicit pricing source must never be reclassified
  // through the historical aggregate exception, even if its totals happen to fit.
  if (["firma", "firmaSeguro", "firmaseguro", "firmaDigital", "signature", "selloFinanciero", "firmadoAt", "signedAt"]
    .some(field => root[field] != null) || record(root.evidencia)?.autenticidad != null) return false;
  const importerFields = new Set(["cuotaInicial", "saldoBaseFinanciado", "montoCredito", "cargosIncorporados",
    "valorCuota", "plazo", "frecuenciaPago", "fechaCredito", "fechaPrimerPago"]);
  if (Object.keys(financial).some(field => !importerFields.has(field))) return false;
  const matchesMoney = (value: unknown, expected: number) => {
    const parsed = amount(value);
    return parsed !== null && cents(parsed) === cents(expected);
  };
  const embedded = amount(financial.cargosIncorporados);
  const original = amount(input.montoCredito);
  const initial = amount(input.cuotaInicial);
  const frequency = String(input.frecuenciaPago ?? "").trim().toUpperCase();
  return embedded !== null && embedded > 0 && original !== null && initial !== null &&
    knownCapital(input) !== null && cents(original) === cents(terms.total) &&
    cents(embedded) === cents(terms.total) - cents(terms.capital) &&
    matchesMoney(input.valorInteres, embedded) &&
    matchesMoney(financial.saldoBaseFinanciado, terms.capital) &&
    matchesMoney(financial.cuotaInicial, initial) &&
    matchesMoney(financial.montoCredito, terms.total) && matchesMoney(financial.valorCuota, terms.cuota) &&
    Number(financial.plazo) === terms.numeroCuotas &&
    PAYMENT_FREQUENCY_OPTIONS.some(option => option.value === frequency) &&
    String(financial.frecuenciaPago ?? "").trim().toUpperCase() === frequency;
}

/**
 * Presentation only. Never pass these estimates into payments, payoff, principal
 * conciliation, signed snapshots or persisted credit terms.
 */
export function resolveCreditInformativeBalance(input: CreditInformativeBalanceInput): CreditInformativeBalanceResult {
  const providedPending = amount(input.saldoPendiente);
  if (providedPending === null) throw new Error("El saldo informativo debe ser un importe válido no negativo.");
  const pending = input.settled ? 0 : providedPending;
  if (pending === 0) return result("SALDADO", { saldoCapital: 0, saldoFianza: 0, saldoIntereses: 0, saldoSeguro: 0 });

  if (input.planCapitalVigente != null) {
    try {
      const documented = getCapitalOutstandingBalance(input.planCapitalVigente, Number(input.totalAbonado || 0));
      if (documented && Object.values(documented).every(value => amount(value) !== null) &&
          Object.values(documented).reduce((sum, value) => sum + cents(value), 0) === cents(pending)) {
        return result("CAPITAL_CONCILIADO", documented);
      }
    } catch { /* Invalid or stale plans must not become a reconstructed principal. */ }
    return baseline(input, pending, "El plan de capital no concilia con el saldo actual. Se conservan los importes existentes; requiere verificación de su fuente.");
  }

  const mass = readMassCreditComponents(input.contratoSnapshot, input);
  if (mass) {
    const components: CreditInformativeComponents = { capital: mass.capital, fianza: mass.fianza, intereses: mass.intereses,
      seguro: mass.seguro, total: mass.total, cuota: mass.cuota, numeroCuotas: mass.numeroCuotas };
    return result("MASIVO_DOCUMENTADO", partition(pending, componentWeights(components)), null, components);
  }
  const root = record(input.contratoSnapshot);
  const financial = record(root?.financiero) ?? root;
  if (financial?.componentesMasivos != null) return baseline(input, pending,
    "Los componentes guardados no concilian con los términos actuales. No se reemplazan por una estimación de capital.");

  const amortization = amortizationComponents(input);
  if (amortization === "CONFLICT") return baseline(input, pending,
    "La amortización guardada no concilia con el crédito actual. Se conserva el saldo existente para su revisión.");
  if (amortization) return result("AMORTIZACION_DOCUMENTADA", partition(pending, componentWeights(amortization)), null, amortization);

  const documentedComponents = snapshotComponents(input);
  if (documentedComponents === "CONFLICT") return baseline(input, pending,
    "El desglose financiero guardado no concilia con el crédito actual. Se conservan los importes existentes para su revisión.");
  if (documentedComponents) return result("COMPONENTES_DOCUMENTADOS", partition(pending, componentWeights(documentedComponents)), null, documentedComponents);

  const quota = amount(input.valorCuota);
  const count = Number(input.plazoMeses);
  if (quota === null || quota <= 0 || !Number.isSafeInteger(count) || count < 1 || count > 600) {
    return baseline(input, pending, "Falta una cuota o un plazo válido para completar el desglose informativo.");
  }
  const total = amount(quota * count);
  const original = amount(input.montoCredito);
  if (total === null || (original !== null && original > 0 && cents(original) !== cents(total))) {
    return baseline(input, pending, "El total de las cuotas no coincide con la obligación registrada. Se conserva el saldo existente sin recalcular la deuda.");
  }
  const frequency = String(input.frecuenciaPago ?? "").trim().toUpperCase();
  const knownFrequency = PAYMENT_FREQUENCY_OPTIONS.some(option => option.value === frequency);
  const rate = knownFrequency ? roundPeriodicRateForAres(annualEffectiveToPeriodicRate(29.24, getPaymentFrequencyPeriodsPerYear(frequency)), 6) : null;
  const factor = rate === null ? null : rate === 0 ? 1 / count : rate / (1 - Math.pow(1 + rate, -count));
  const storedCapital = knownCapital(input);
  if (storedCapital === null && factor === null) return baseline(input, pending,
    "Falta la frecuencia real de pago para estimar el capital. Se conserva el saldo existente sin asumir condiciones nuevas.");
  const capital = storedCapital ?? amount(quota / (factor! + 0.75 / count + 0.0003));
  if (capital === null || capital <= 0) return baseline(input, pending, "No se pudo completar un capital informativo válido con los datos disponibles.");
  try {
    const calculated = calculateMassCreditComponents({ capital, cuota: quota, numeroCuotas: count,
      fianzaPorcentaje: 75, seguroCuotaPorcentaje: 0.03 });
    const recordedSurety = amount(input.valorFianza);
    const recordedInterest = amount(input.valorInteres);
    const legacyEmbeddedCharges = hasReconciledLegacyEmbeddedCharges(input,
      { capital, cuota: quota, numeroCuotas: count, total });
    if ((recordedSurety !== null && recordedSurety > 0 && cents(recordedSurety) !== cents(calculated.fianza)) ||
        (recordedInterest !== null && recordedInterest > 0 && cents(recordedInterest) !== cents(calculated.intereses) &&
          cents(recordedInterest) !== cents(calculated.intereses) + cents(calculated.seguro) && !legacyEmbeddedCharges)) {
      return baseline(input, pending, "Los cargos positivos registrados no coinciden con el desglose de referencia. No se reemplazan por una estimación; requieren conciliación.");
    }
    const components: CreditInformativeComponents = { capital, fianza: calculated.fianza, intereses: calculated.intereses,
      seguro: calculated.seguro, total: calculated.total, cuota: quota, numeroCuotas: count };
    const policyQuota = factor === null ? null : floorCommercialInstallment(
      capital * factor + capital * ((75 / count) / 100) + capital * (0.03 / 100));
    const compatible = storedCapital !== null && policyQuota !== null && cents(policyQuota) === cents(quota);
    const note = storedCapital === null
      ? `Capital estimado a partir de la cuota, el plazo y las tasas de referencia; no es capital original documentado. ${INFORMATIVE_NOTE}`
      : compatible ? INFORMATIVE_NOTE
        : `Se conserva el capital registrado; la cuota o la frecuencia no permiten certificar la tasa de referencia. ${INFORMATIVE_NOTE}`;
    return result(compatible ? "RECONSTRUIDO" : "ESTIMADO", partition(pending, componentWeights(components)),
      legacyEmbeddedCharges ? `Cargos legados agrupados en intereses; reconstrucción informativa de sus componentes. ${note}` : note, components);
  } catch {
    return baseline(input, pending, "La obligación pactada no permite separar capital, fianza y seguro sin generar intereses negativos. Se conserva el desglose existente para conciliación.");
  }
}
