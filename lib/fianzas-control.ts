import { summarizeFianzaHistorical } from "@/lib/fianzas-historical";
import {
  fianzaBlock, fianzaDeviceReview, fianzaIndicators, isFianzaCreditId, isFianzaTimestamp,
  MAX_FIANZA_CREDITS, quoteFianza, startFianzaScenario, type FianzaSnapshot,
} from "@/lib/fianzas-simulation";

// Always derive the control from the original cut. A trial payment, a pasted
// receipt or a simulated approval must never change these figures.
export function fianzaCutControl(snapshot: FianzaSnapshot, actorId: number) {
  if (!snapshot.historical || !isFianzaCreditId(actorId) || !isFianzaTimestamp(snapshot.asOf)) {
    throw new Error("Faltan el histórico, la fecha del corte o el administrador.");
  }
  const summary = summarizeFianzaHistorical(snapshot);
  const initial = startFianzaScenario(snapshot);
  const totals = fianzaIndicators(snapshot, initial);
  const rows = snapshot.historical.rows;
  const records = new Map(rows.map(row => [row.id, row]));
  const eligible = snapshot.credits.filter(c => !fianzaBlock(c)).map(credit => {
    const row = records.get(credit.id)!;
    if (!row.signed || row.test || row.invalid || row.estimated || row.digital || row.warranty ||
        row.rounding || row.hold !== "none" || row.payments.some(p => p.allyPending)) {
      throw new Error("El histórico y la elegibilidad del crédito difieren.");
    }
    const device = fianzaDeviceReview(row);
    return { id: credit.id, capital: credit.components!.capital, device };
  }).sort((a, b) => a.id - b.id);
  function group(items: typeof eligible) {
    const ids = items.map(c => c.id);
    const capital = items.reduce((total, item) => total + item.capital, 0);
    if (!Number.isSafeInteger(capital)) throw new Error("El capital excede el límite del informe.");
    const quote = ids.length && ids.length <= MAX_FIANZA_CREDITS ? quoteFianza(snapshot, initial, ids) : null;
    return { ids, capital, count: ids.length, quote: quote && {
      total: quote.total, waived: quote.forgiven, shortfall: quote.shortfall, fundAfter: quote.fundAfter,
      adjustment: quote.difference, ordinaryAfter: quote.fundAfter === null ? null : quote.ordinaryAfter,
    } };
  }
  const ordinaryLock = group(eligible.filter(item => item.device.action === "CONSERVAR_RESTRICCIONES"));
  const verifyDevice = group(eligible.filter(item => item.device.action !== "CONSERVAR_RESTRICCIONES"));
  const all = group(eligible);
  if (initial.fund !== summary.base || ordinaryLock.capital + verifyDevice.capital !== all.capital) {
    throw new Error("Los importes de control no concilian.");
  }
  const pendingAlly = rows.flatMap(row => row.payments.filter(payment => payment.allyPending));
  const unmatched = rows.flatMap(row => row.payments.filter(payment => !payment.reconciled)
    .map(({ id, amount }) => ({ creditId: row.id, paymentId: id, amount })));
  const payments = rows.reduce((count, row) => count + row.payments.length, 0);
  return {
    version: 1, mode: "SIMULACION", asOf: snapshot.asOf, actorId, currency: "COP", unit: "CENTAVOS",
    certified: false, executable: false, authorizedAmount: 0, verifiedCustody: null,
    portfolio: { credits: rows.length, payments, collections: snapshot.realCollections,
      unclassified: snapshot.unclassifiedCollections, historicalSurety: totals.historicalSurety,
      ordinary: snapshot.credits.length, blocked: snapshot.credits.length - all.count,
      ordinaryCapital: initial.ordinaryCapital },
    fund: summary,
    review: {
      estimates: rows.filter(row => row.estimated > 0).length,
      held: rows.filter(row => row.hold !== "none").map(({ id, hold, documented }) => ({ id, hold, documented })),
      pendingAllyPayments: pendingAlly.length,
      pendingAllyAmount: pendingAlly.reduce((total, payment) => total + payment.amount, 0),
      unmatched,
      excluded: snapshot.historical.excluded.map(({ id, paymentId, amount }) => ({ id, paymentId, amount })),
      electronic: rows.filter(row => row.digital).map(row => row.id),
      rounding: rows.filter(row => row.rounding).map(row => row.id),
    },
    eligible, all, ordinaryLock, verifyDevice,
  };
}
