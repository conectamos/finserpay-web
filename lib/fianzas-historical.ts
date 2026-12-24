import type { FianzaSnapshot } from "./fianzas-simulation";

// Inclusive civil date in Bogotá. Matches the start of ally settlements.
export const FIANZA_ALLY_FROM = "2026-09-01";

export type FianzaHistoricalPayment = {
  id: number;
  amount: number;
  day: string;
  allyPending: boolean;
  reconciled: boolean;
};

// Only already anonymized facts belong in this projection. All monetary
// fields are integer COP cents. The three rounding deltas can have either sign.
export type FianzaHistoricalRow = {
  id: number;
  collected: number;
  documented: number;
  estimated: number;
  estimate: "none" | "noSchedule" | "partial" | "revised" | "other";
  hold: "none" | "payment" | "ally" | "support";
  signed: boolean;
  digital: boolean;
  invalid: boolean;
  test: boolean;
  deviceLocked: boolean;
  theftLocked?: boolean;
  warranty: boolean;
  allyBefore: number;
  allyAfter: number;
  countBefore: number;
  countAfter: number;
  payments: FianzaHistoricalPayment[];
  rounding: { capital: number; surety: number; insurance: number; explained: boolean } | null;
};

export type FianzaHistorical = {
  rows: FianzaHistoricalRow[];
  excluded: { id: number; paymentId: number; amount: number }[];
};

function check(valid: boolean): asserts valid {
  if (!valid) throw new Error("El detalle histórico no concilia con el corte de fianzas.");
}

function add(total: number, value: number) {
  check(Number.isSafeInteger(value) && value >= 0 && Number.isSafeInteger(total + value));
  return total + value;
}

function register(ids: Set<number>, id: number) {
  check(Number.isInteger(id) && id > 0 && id <= 2147483647 && !ids.has(id));
  ids.add(id);
}

function validDay(day: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day;
}

export function historicalPaymentTotals(payments: FianzaHistoricalPayment[]) {
  let allyBefore = 0, allyAfter = 0, countBefore = 0, countAfter = 0;
  for (const p of payments) {
    // A missing date is an invalid payment. It has no assignable period.
    if (!p.allyPending || !p.day) continue;
    if (p.day < FIANZA_ALLY_FROM) {
      allyBefore = add(allyBefore, p.amount);
      countBefore++;
    } else {
      allyAfter = add(allyAfter, p.amount);
      countAfter++;
    }
  }
  return { allyBefore, allyAfter, countBefore, countAfter };
}

export function historicalHold(row: Pick<FianzaHistoricalRow,
  "documented" | "signed" | "test" | "digital" | "invalid" | "countBefore" | "countAfter">): FianzaHistoricalRow["hold"] {
  if (!row.documented) return "none";
  if (row.test || row.digital || row.invalid) return "payment";
  if (row.countBefore || row.countAfter) return "ally";
  return row.signed ? "none" : "support";
}

/** Recompute the bridge from receipts to the conservative base. The original
 * two holds remain comparable to Cartera. A missing signature can only retain
 * money still free after those checks. No classification certifies custody. */
export function summarizeFianzaHistorical(snapshot: FianzaSnapshot) {
  const history = snapshot.historical;
  check(!!history && Array.isArray(history.rows) && Array.isArray(history.excluded));
  const credits = new Set<number>(), payments = new Set<number>();
  let collected = 0, documented = 0, estimated = 0, paymentHold = 0, allyHold = 0, supportHold = 0;
  let paymentCredits = 0, allyCredits = 0, supportCredits = 0, roundingCredits = 0;
  let allyBefore = 0, allyAfter = 0, countBefore = 0, countAfter = 0, excludedAmount = 0;
  for (const row of history.rows) {
    register(credits, row.id);
    check([row.signed, row.test, row.digital, row.invalid, row.deviceLocked, row.warranty].every(v => typeof v === "boolean"));
    check(row.theftLocked === undefined || typeof row.theftLocked === "boolean");
    check(Array.isArray(row.payments));
    let received = 0;
    for (const payment of row.payments) {
      register(payments, payment.id);
      check(typeof payment.reconciled === "boolean" && typeof payment.allyPending === "boolean");
      check(typeof payment.day === "string" && (validDay(payment.day) || (payment.day === "" && !payment.reconciled)));
      check(payment.amount > 0 || !payment.reconciled);
      received = add(received, payment.amount);
    }
    check(row.invalid === row.payments.some(p => !p.reconciled));
    check(received === row.collected && add(row.documented, row.estimated) <= received);
    check(["none", "noSchedule", "partial", "revised", "other"].includes(row.estimate) &&
      (row.estimated === 0) === (row.estimate === "none"));
    const split = historicalPaymentTotals(row.payments);
    check(row.allyBefore === split.allyBefore && row.allyAfter === split.allyAfter &&
      row.countBefore === split.countBefore && row.countAfter === split.countAfter);
    check(row.hold === historicalHold(row));
    if (row.rounding !== null) {
      const { capital, surety, insurance, explained } = row.rounding;
      check(typeof explained === "boolean" && [capital, surety, insurance].every(Number.isSafeInteger) &&
        (capital !== 0 || surety !== 0 || insurance !== 0));
      roundingCredits++;
    }
    collected = add(collected, row.collected);
    documented = add(documented, row.documented);
    estimated = add(estimated, row.estimated);
    allyBefore = add(allyBefore, row.allyBefore);
    allyAfter = add(allyAfter, row.allyAfter);
    countBefore = add(countBefore, row.countBefore);
    countAfter = add(countAfter, row.countAfter);
    if (row.hold === "payment") { paymentHold = add(paymentHold, row.documented); paymentCredits++; }
    if (row.hold === "ally") { allyHold = add(allyHold, row.documented); allyCredits++; }
    if (row.hold === "support") { supportHold = add(supportHold, row.documented); supportCredits++; }
  }
  for (const item of history.excluded) {
    register(payments, item.paymentId);
    check(Number.isInteger(item.id) && item.id > 0 && item.id <= 2147483647 && !credits.has(item.id));
    excludedAmount = add(excludedAmount, item.amount);
  }
  const review = snapshot.fundReview;
  check(snapshot.credits.every(c => credits.has(c.id)) && collected === snapshot.realCollections &&
    documented === snapshot.documentedSurety && estimated === snapshot.estimatedSurety &&
    review.paymentHold === paymentHold && review.paymentCredits === paymentCredits &&
    review.allyHold === allyHold && review.allyCredits === allyCredits);
  const base = documented - paymentHold - allyHold - supportHold;
  check(base >= 0);
  return { documented, estimated, paymentHold, allyHold, supportHold, supportCredits, base,
    allyBefore, allyAfter, countBefore, countAfter, excludedAmount, roundingCredits };
}
