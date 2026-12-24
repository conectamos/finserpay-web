import {
  fianzaFundReview, fianzaIndicators, isFianzaCreditId, isFianzaTimestamp, MAX_FIANZA_CREDITS, quoteFianza, startFianzaScenario,
  type FianzaSnapshot,
} from "@/lib/fianzas-simulation";

export function validFianzaBatch(ids: unknown): ids is number[] {
  return Array.isArray(ids) && ids.length > 0 && ids.length <= MAX_FIANZA_CREDITS
    && ids.every(isFianzaCreditId) && new Set(ids).size === ids.length;
}

// Compare the original cut with a new read. Local hypothetical movements are
// deliberately excluded. This projection cannot authorize or reserve funds.
export function buildFianzaPreflight(snapshot: FianzaSnapshot, ids: readonly number[]) {
  if (!validFianzaBatch(ids)) throw new Error("El lote de créditos no es válido.");
  const state = startFianzaScenario(snapshot);
  const indicators = fianzaIndicators(snapshot, state);
  const ordered = [...ids].sort((a, b) => a - b);
  const quote = quoteFianza(snapshot, state, ordered);
  if (quote.fundAfter === null) throw new Error("La base de la simulación no cubre el lote.");

  const index = new Map(snapshot.credits.map(c => [c.id, c]));
  const history = new Map(snapshot.historical?.rows.map(row => [row.id, row]));
  const clients = new Set<number>();
  const credits = ordered.map(id => {
    const credit = index.get(id);
    if (!credit?.components) throw new Error("Falta el desglose del crédito.");
    const { capital, interest, surety, insurance, other } = credit.components;
    const row = history.get(id);
    if (snapshot.historical && !row) throw new Error("Falta el detalle del crédito en el corte.");
    // Equal totals do not identify a payment. A void and a replacement
    // must invalidate the preview even when their amounts match.
    const payments = row?.payments.map(({ id, amount, day, allyPending, reconciled }) =>
      ({ id, amount, day, allyPending, reconciled })).sort((a, b) => a.id - b.id);
    clients.add(credit.clientKey);
    return {
      id, number: credit.number, daysOverdue: credit.daysOverdue, overdue: credit.overdue,
      balance: credit.balance, reportedCapital: credit.reportedCapital,
      components: { capital, interest, surety, insurance, other },
      controls: row ? { signed: row.signed, deviceLocked: row.deviceLocked, theftLocked: row.theftLocked ?? null,
        hold: row.hold, payments,
        documented: row.documented, estimated: row.estimated, collected: row.collected } : null,
    };
  });
  const { paymentHold, allyHold, paymentCredits, allyCredits, supportHold, supportCredits } = fianzaFundReview(snapshot);
  return {
    asOf: snapshot.asOf,
    projection: {
      credits, clients: clients.size,
      base: {
        ordinaryCredits: snapshot.credits.length,
        ordinaryCapital: state.ordinaryCapital, ordinaryBalance: state.ordinaryBalance,
        realCollections: snapshot.realCollections, unclassifiedCollections: snapshot.unclassifiedCollections,
        paidCapital: snapshot.paidCapital, estimatedPaidCapital: snapshot.estimatedPaidCapital,
        documentedSurety: snapshot.documentedSurety, estimatedSurety: snapshot.estimatedSurety,
        historicalSurety: indicators.historicalSurety, capital: indicators.projectedCapital,
        fundReview: { paymentHold, allyHold, paymentCredits, allyCredits, supportHold, supportCredits }, fund: state.fund,
      },
      total: quote.total, forgiven: quote.forgiven, difference: quote.difference,
      comparableBefore: quote.comparableBefore, ordinaryAfter: quote.ordinaryAfter,
      balanceAfter: quote.balanceAfter, fundAfter: quote.fundAfter,
    },
  };
}

export type FianzaPreflight = ReturnType<typeof buildFianzaPreflight>;

function sameValues(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every(key =>
    Object.hasOwn(right, key) && sameValues(Reflect.get(left, key), Reflect.get(right, key)));
}

export function sameFianzaPreflight(left: FianzaPreflight, right: FianzaPreflight): boolean {
  // The new cut will have a different timestamp. Missing fields, extra
  // fields, swapped per-credit balances and invalid responses must fail closed.
  const valid = (value: FianzaPreflight) => value && Object.keys(value).length === 2
    && isFianzaTimestamp(value.asOf)
    && value.projection && Array.isArray(value.projection.credits) && value.projection.credits.length > 0;
  return Boolean(valid(left) && valid(right) && Date.parse(right.asOf) >= Date.parse(left.asOf)
    && sameValues(left.projection, right.projection));
}
