import { resolveCarteraDaysPastDue } from "@/lib/cartera-due-days";
import { isExcludedCarteraCreditState } from "@/lib/cartera-export";
import { resolveCreditInformativeBalance } from "@/lib/credit-informative-balance";
import { buildCreditPaymentPlan } from "@/lib/credit-payment-plan";
import { colombiaDateKey } from "@/lib/colombia-date";
import { resolvePrincipalPaymentContext } from "@/lib/credit-principal-payment-context";
import {
  historicalHold, historicalPaymentTotals, summarizeFianzaHistorical, type FianzaHistorical, type FianzaHistoricalRow,
} from "@/lib/fianzas-historical";
import type { FianzaComponents, FianzaSnapshot } from "@/lib/fianzas-simulation";
import type { PortfolioCollectionEvidence, PortfolioCollectionScheduleRow } from "@/lib/portfolio-collection-evidence";
import { collectionCents } from "@/lib/portfolio-collection-money";
import {
  calculatePortfolioCollections, type PortfolioCollectionBreakdownResult, type PortfolioCollectionCredit,
} from "@/lib/portfolio-collections";

export type FianzaPayment = PortfolioCollectionCredit["payments"][number] & {
  creditoId: number;
  reconciled: boolean;
  allyPending: boolean;
};

export type FianzaSource = PortfolioCollectionCredit["credit"] & {
  id: number;
  number: string;
  clientKey: number;
  missingDocument: boolean;
  sealMatchesCredit: boolean;
  estado: string;
  valorCuota: number;
  fechaPrimerPago: Date | null;
  fechaProximoPago: Date | null;
  pazYSalvoEmitidoAt: Date | null;
  imported: boolean;
  revised: boolean;
  paymentPending: boolean;
  signed: boolean;
  deviceLocked: boolean;
  theftLocked: boolean;
  openWarranty: boolean;
  protected: boolean;
  testOrDuplicate: boolean;
  amortizacion: {
    cuotas: PortfolioCollectionScheduleRow[];
    totalFianza: unknown;
    totalInteres: unknown;
    totalSeguro: unknown;
  } | null;
  abonos: FianzaPayment[];
};

function cents(value: unknown) {
  const result = collectionCents(value);
  if (!Number.isSafeInteger(result)) throw new Error("Importe inválido en el corte de cartera.");
  return result;
}

function accumulate(total: number, value: number) {
  const result = total + value;
  if (value < 0 || !Number.isSafeInteger(result) || result < 0) throw new Error("El total de cartera no es válido.");
  return result;
}

type Plan = ReturnType<typeof buildCreditPaymentPlan>;

// PostgreSQL NUMERIC(20,6) -> integer millionths of a peso. Never use a
// floating-point sum to explain an observed difference in the original plan.
function micros(value: unknown) {
  const parts = /^(\d{1,14})(?:\.(\d{1,6}))?$/.exec(String(value));
  if (!parts) throw new Error("La precisión de la amortización no es válida.");
  return BigInt(parts[1] + (parts[2] ?? "").padEnd(6, "0"));
}

function roundAtEnd(amount: bigint) {
  const value = Number((amount + BigInt(5_000)) / BigInt(10_000));
  if (!Number.isSafeInteger(value)) throw new Error("La amortización excede la precisión del corte.");
  return value;
}

// A diagnostic only. It must not silently close a difference or make a loan
// eligible. Compare recorded receipts to individual installments before
// testing the six-decimal alternative, so unrelated differences cannot cancel.
function explainRounding(
  credit: FianzaSource, plan: Plan, collected: PortfolioCollectionBreakdownResult, capital: number,
) {
  const header = credit.amortizacion!;
  let principal = BigInt(0), surety = BigInt(0), insurance = BigInt(0);
  let paidCapital = 0, paidSurety = 0, paidInsurance = 0;
  for (const row of header.cuotas) {
    const entry = plan.installments[row.numero - 1];
    const a = micros(row.abonoCapital), f = micros(row.fianza), s = micros(row.seguro);
    surety += f;
    insurance += s;
    if (entry.saldoPendiente > 0) {
      if (entry.valorAbonado > 0) return false;
      continue;
    }
    principal += a;
    paidCapital += roundAtEnd(a);
    paidSurety += roundAtEnd(f);
    paidInsurance += roundAtEnd(s);
  }
  const paid = collected.components;
  return paidCapital === cents(paid.capital) && paidSurety === cents(paid.surety) &&
    paidInsurance === cents(paid.insurance) && capital + roundAtEnd(principal) === cents(credit.saldoBaseFinanciado) &&
    roundAtEnd(surety) === roundAtEnd(micros(header.totalFianza)) &&
    roundAtEnd(insurance) === roundAtEnd(micros(header.totalSeguro));
}

/** The administrative balance is proportional. Only the original, verified schedule
 * can supply the proposed debit. Revisions need their own documentary review. */
function reconcile(
  credit: FianzaSource,
  plan: Plan,
  collected: PortfolioCollectionBreakdownResult,
  reasons: string[],
  historical: FianzaHistoricalRow,
): FianzaComponents | null {
  if (credit.planCapitalVigente || credit.revised) {
    reasons.push("Verificar la revisión del calendario, la tasa y los pagos al corte.");
    return null;
  }
  if (credit.imported || !credit.amortizacion) {
    reasons.push(credit.imported
      ? "El crédito importado requiere conciliación documental."
      : "Falta la tabla de amortización original.");
    return null;
  }
  const context = resolvePrincipalPaymentContext({ credit, plan });
  if (context.modoConciliacion !== "AUTOMATICA" || context.capitalPendiente === null) {
    reasons.push("La amortización, las cuotas o los pagos no concilian con el crédito.");
    return null;
  }
  const contract = credit.contratoSnapshot as { financiero?: { selloFinanciero?: unknown } } | null;
  // resolvePrincipalPaymentContext checks the integrity and terms of any supplied seal.
  if (!contract?.financiero?.selloFinanciero || !credit.sealMatchesCredit) {
    reasons.push("Falta el sello financiero o no corresponde al crédito y al titular.");
    return null;
  }
  if (collected.unclassified > 0 || Object.values(collected.estimated).some(value => value > 0)) {
    reasons.push("Hay recaudos sin clasificar o con distribución estimada.");
    return null;
  }

  const header = credit.amortizacion;
  const capital = cents(context.capitalPendiente);
  let surety = 0;
  let insurance = 0;
  for (const row of plan.installments) {
    if (row.saldoPendiente <= 0) continue;
    const source = header.cuotas[row.numero - 1];
    surety += cents(source.fianza);
    insurance += cents(source.seguro);
  }
  // The commercial discount has already been applied to valorProgramado.
  const interest = cents(plan.saldoPendiente) - capital - surety - insurance;
  const grossInterest = header.cuotas.reduce((sum, row) => sum + Number(row.interes), 0);
  const paid = collected.components;
  const differences = {
    capital: capital + cents(paid.capital) - cents(credit.saldoBaseFinanciado),
    surety: surety + cents(paid.surety) - cents(header.totalFianza),
    insurance: insurance + cents(paid.insurance) - cents(header.totalSeguro),
  };
  const valid = capital > 0 && interest >= 0 && paid.other === 0 && cents(grossInterest) === cents(header.totalInteres);
  if (differences.capital || differences.surety || differences.insurance) {
    historical.rounding = { ...differences, explained: valid && explainRounding(credit, plan, collected, capital) };
  }
  if (!valid || historical.rounding) {
    reasons.push("El capital o los cargos no coinciden al centavo con la amortización.");
    return null;
  }
  return { capital, interest, surety, insurance, other: 0 };
}

/** Only this explicit projection may reach the client. All figures are COP cents. */
export function reconcileFianzaSnapshot(
  asOf: Date,
  credits: FianzaSource[],
  evidence: ReadonlyMap<number, PortfolioCollectionEvidence>,
  excludedPayments: FianzaPayment[] = [],
): FianzaSnapshot {
  const historical: FianzaHistorical = { rows: [], excluded: [] };
  const excluded = [...excludedPayments];
  const snapshot: FianzaSnapshot = {
    asOf: asOf.toISOString(), realCollections: 0, paidCapital: 0, estimatedPaidCapital: 0,
    documentedSurety: 0, estimatedSurety: 0, unclassifiedCollections: 0, credits: [], historical,
    fundReview: { paymentHold: 0, allyHold: 0, paymentCredits: 0, allyCredits: 0 },
  };
  const seen = new Set<number>();
  for (const credit of credits) {
    if (isExcludedCarteraCreditState(credit.estado)) {
      excluded.push(...credit.abonos);
      continue;
    }
    if (seen.has(credit.id)) throw new Error("Crédito duplicado en el corte.");
    seen.add(credit.id);
    const settled = Boolean(credit.pazYSalvoEmitidoAt);
    const plan = buildCreditPaymentPlan({ ...credit, today: asOf, settled });
    const collected = calculatePortfolioCollections([{
      id: credit.id, totalPaid: plan.totalPaid, credit, plannedInstallments: plan.installments,
      payments: credit.abonos, settled,
    }], evidence);
    const estimatedCapital = cents(collected.estimated.capital);
    const estimatedSurety = cents(collected.estimated.surety);
    const documentedSurety = cents(collected.components.surety) - estimatedSurety;
    snapshot.realCollections = accumulate(snapshot.realCollections, cents(collected.total));
    snapshot.unclassifiedCollections = accumulate(snapshot.unclassifiedCollections, cents(collected.unclassified));
    snapshot.estimatedPaidCapital = accumulate(snapshot.estimatedPaidCapital, estimatedCapital);
    snapshot.estimatedSurety = accumulate(snapshot.estimatedSurety, estimatedSurety);
    snapshot.paidCapital = accumulate(snapshot.paidCapital, cents(collected.components.capital) - estimatedCapital);
    snapshot.documentedSurety = accumulate(snapshot.documentedSurety, documentedSurety);

    const payments = credit.abonos.map(p => {
      const amount = cents(p.valor);
      const day = Number.isFinite(p.fechaAbono?.getTime()) ? colombiaDateKey(p.fechaAbono) : "";
      return {
        id: p.id, day, amount, allyPending: p.allyPending !== false,
        reconciled: p.reconciled === true && p.creditoId === credit.id && !!day && p.fechaAbono <= asOf &&
          amount > 0 && amount / 100 === p.valor,
      };
    });
    const invalidPayment = payments.some(p => !p.reconciled);
    const allyPending = payments.some(p => p.allyPending);
    const row: FianzaHistoricalRow = {
      id: credit.id, collected: cents(collected.total), documented: documentedSurety, estimated: estimatedSurety,
      estimate: !estimatedSurety ? "none" : credit.planCapitalVigente ? "revised" :
        !credit.amortizacion ? "noSchedule" :
          plan.installments.some(p => p.valorAbonado > 0 && p.saldoPendiente > 0) ? "partial" : "other",
      hold: "none", signed: credit.signed === true, digital: credit.paymentPending, invalid: invalidPayment,
      test: credit.testOrDuplicate, deviceLocked: credit.deviceLocked === true, warranty: credit.openWarranty === true,
      theftLocked: credit.theftLocked, rounding: null, payments, ...historicalPaymentTotals(payments),
    };
    row.hold = historicalHold(row);
    historical.rows.push(row);
    // The breakdown is per credit, not per receipt. Hold its documented
    // amount only once, even for settled credits or multiple open checks.
    const review = snapshot.fundReview;
    if (row.hold === "payment") {
      review.paymentHold = accumulate(review.paymentHold, documentedSurety);
      review.paymentCredits++;
    } else if (row.hold === "ally") {
      review.allyHold = accumulate(review.allyHold, documentedSurety);
      review.allyCredits++;
    }

    const overdue = plan.installments.filter(row => row.estaEnMora && row.saldoPendiente > 0);
    if (!overdue.length || settled || /^(MORA|RECUPERADO)[_ ]FIANZA$/.test(credit.estado.trim().toUpperCase())) continue;
    const balance = cents(plan.saldoPendiente);
    const view = resolveCreditInformativeBalance({
      ...credit, totalAbonado: plan.totalPaid, saldoPendiente: plan.saldoPendiente,
    });
    const reasons: string[] = [];
    if (credit.missingDocument) reasons.push("Falta el documento para verificar al titular y sus excepciones.");
    if (!row.signed) reasons.push("Verifica el contrato, el pagaré y el documento final firmado.");
    if (credit.testOrDuplicate) reasons.push("Señal de prueba o duplicado. Verifica el origen del crédito.");
    if (credit.estado === "PAZ_Y_SALVO") reasons.push("Estado de cierre inconsistente con el saldo pendiente.");
    if (!credit.fechaPrimerPago && !credit.planCapitalVigente) reasons.push("Falta el primer vencimiento.");
    if (balance + cents(plan.totalPaid) !== cents(credit.montoCredito)) {
      reasons.push("El saldo contractual difiere de la suma de cuotas pendientes.");
    }
    if (credit.paymentPending) reasons.push("Pago electrónico pendiente de aplicación o revisión.");
    if (credit.protected) reasons.push("Excepción o prórroga vigente o por resolver.");
    if (allyPending) reasons.push("Recaudo de aliado sin cruce confirmado.");
    if (invalidPayment) reasons.push("Verificar fecha, caja y origen de los recaudos.");
    const components = reconcile(credit, plan, collected, reasons, row);
    if (components && view.source !== "AMORTIZACION_DOCUMENTADA") reasons.push("El desglose informado requiere conciliación.");
    snapshot.credits.push({
      id: credit.id,
      number: credit.number,
      clientKey: credit.clientKey,
      openWarranty: credit.openWarranty,
      daysOverdue: resolveCarteraDaysPastDue({ installments: overdue, nextInstallment: null }, asOf),
      overdue: overdue.reduce((total, row) => total + cents(row.saldoPendiente), 0),
      balance, reportedCapital: cents(view.balances.saldoCapital),
      components, reasons, source: view.sourceLabel,
    });
  }
  snapshot.credits.sort((a, b) => Number(!!a.reasons.length) - Number(!!b.reasons.length)
    || b.daysOverdue - a.daysOverdue || a.id - b.id);
  historical.rows.sort((a, b) => a.id - b.id);
  historical.excluded = excluded.map(p => ({ id: p.creditoId, paymentId: p.id, amount: cents(p.valor) }))
    .sort((a, b) => a.id - b.id || a.paymentId - b.paymentId);
  summarizeFianzaHistorical(snapshot);
  return snapshot;
}
