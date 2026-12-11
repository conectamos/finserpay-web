import { annualEffectiveToMonthlyEffectiveRate } from "@/lib/credit-factory";

export type CarteraExportScope = "cartera" | "mora";

const EXCLUDED_CREDIT_STATES = new Set([
  "ANULADO",
  "ANULADA",
  "CANCELADO",
  "CANCELADA",
]);

type CreditAmortizationRates = {
  tasaInteresEaPorcentaje?: unknown;
  fianzaCuotaPorcentaje?: unknown;
  seguroCuotaPorcentaje?: unknown;
  numeroCuotas?: unknown;
};

type CarteraExportRatesInput = {
  tasaInteresEa?: unknown;
  fianzaPorcentaje?: unknown;
  plazoMeses?: unknown;
  valorFianza?: unknown;
  saldoBaseFinanciado?: unknown;
  contratoSnapshot?: unknown;
  amortizacion?: CreditAmortizationRates | null;
};

function objectRecord(value: unknown) {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonNegativeNumber(value: unknown) {
  if (value === null || value === undefined || String(value).trim() === "") {
    return null;
  }

  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? numeric : null;
}

function positiveNumber(value: unknown) {
  const numeric = nonNegativeNumber(value);
  return numeric !== null && numeric > 0 ? numeric : null;
}

function firstNumber(...values: unknown[]) {
  for (const value of values) {
    const numeric = nonNegativeNumber(value);

    if (numeric !== null) {
      return numeric;
    }
  }

  return null;
}

function percentageFraction(value: number | null) {
  return value === null ? null : value / 100;
}

export function shouldIncludeCarteraExportCredit(input: {
  scope: CarteraExportScope;
  saldoPendiente: unknown;
  hasOverdueInstallment: boolean;
}) {
  if (input.scope === "cartera") {
    return true;
  }

  const saldoPendiente = nonNegativeNumber(input.saldoPendiente) ?? 0;
  return saldoPendiente > 0 && input.hasOverdueInstallment;
}

export function isExcludedCarteraCreditState(value: unknown) {
  return EXCLUDED_CREDIT_STATES.has(String(value ?? "").trim().toUpperCase());
}

function annualEffectivePercentage(input: CarteraExportRatesInput) {
  const financiero = objectRecord(objectRecord(input.contratoSnapshot)?.financiero);
  return firstNumber(input.amortizacion?.tasaInteresEaPorcentaje, financiero?.tasaInteresEa, input.tasaInteresEa);
}

/** Annual rate from its recorded source; never invert the rounded monthly display. */
export function resolveCarteraExportAnnualRate(input: CarteraExportRatesInput) {
  return percentageFraction(annualEffectivePercentage(input));
}

export function resolveCarteraExportRates(input: CarteraExportRatesInput) {
  const financiero = objectRecord(
    objectRecord(input.contratoSnapshot)?.financiero
  );
  const amortizacion = input.amortizacion;
  const amortizacionCuotas = positiveNumber(amortizacion?.numeroCuotas);
  const amortizacionFianzaCuota = nonNegativeNumber(
    amortizacion?.fianzaCuotaPorcentaje
  );
  const snapshotCuotas = positiveNumber(
    financiero?.cuotas ?? financiero?.plazo
  );
  const snapshotFianzaCuota = nonNegativeNumber(
    financiero?.fianzaCuotaPorcentaje
  );
  const tasaInteresEa = annualEffectivePercentage(input);
  const currentInstallments = positiveNumber(input.plazoMeses);
  const currentSurety = nonNegativeNumber(input.valorFianza);
  const financedBase = positiveNumber(input.saldoBaseFinanciado);
  // A central revision preserves the signed amortization and updates operational
  // amounts. Its total surety must therefore follow the stored revised amount.
  const revisedSuretyPercentage =
    currentInstallments !== null && amortizacionCuotas !== null &&
    Number.isSafeInteger(currentInstallments) && Number.isSafeInteger(amortizacionCuotas) &&
    currentInstallments !== amortizacionCuotas && currentSurety !== null && financedBase !== null
      ? (currentSurety / financedBase) * 100
      : null;
  const fianzaTotalPorcentaje = firstNumber(
    revisedSuretyPercentage,
    amortizacionCuotas !== null && amortizacionFianzaCuota !== null
      ? amortizacionCuotas * amortizacionFianzaCuota
      : null,
    financiero?.fianzaTotalPorcentaje,
    financiero?.fianzaPorcentaje,
    snapshotCuotas !== null && snapshotFianzaCuota !== null
      ? snapshotCuotas * snapshotFianzaCuota
      : null,
    input.fianzaPorcentaje
  );
  const seguroCuotaPorcentaje = firstNumber(
    amortizacion?.seguroCuotaPorcentaje,
    financiero?.seguroCuotaPorcentaje
  );

  return {
    interesMensual:
      tasaInteresEa === null
        ? null
        : annualEffectiveToMonthlyEffectiveRate(tasaInteresEa),
    fianza: percentageFraction(fianzaTotalPorcentaje),
    seguro: percentageFraction(seguroCuotaPorcentaje),
  };
}

export function formatCarteraPercentageCell(value: number | null) {
  if (value === null || !Number.isFinite(value)) {
    return "<td></td>";
  }

  return `<td style='mso-number-format:"0.0000%";'>${value}</td>`;
}
