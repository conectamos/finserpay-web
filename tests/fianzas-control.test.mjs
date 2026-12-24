import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { resolve } from "node:path";
const jiti = createJiti(import.meta.url, { alias: { "@": resolve(import.meta.dirname, "..") }, fsCache: false });
const { fianzaCutControl } = await jiti.import("../lib/fianzas-control.ts");

function cut() {
  const credits = [1, 2, 3, 4].map(id => ({
    id, number: "PRIVADO-" + id, clientKey: id, balance: 1800, reportedCapital: 980, daysOverdue: 4,
    overdue: 50, components: { capital: 1000, interest: 50, surety: 750, insurance: 0, other: 0 },
    reasons: id === 4 ? ["Sin distribución documental"] : [], openWarranty: false,
  }));
  const rows = credits.map(({ id }) => ({
    id, documented: id === 4 ? 0 : 1000, estimated: id === 4 ? 1000 : 0, collected: 3000,
    estimate: id === 4 ? "noSchedule" : "none", hold: "none", signed: true, test: false,
    warranty: false, deviceLocked: id !== 2, theftLocked: id === 3, digital: false, invalid: id === 4,
    payments: [{ id: id + 50, day: "2026-09-01", amount: 3000, allyPending: false, reconciled: id !== 4 }],
    allyBefore: 0, allyAfter: 0, countBefore: 0, countAfter: 0, rounding: null,
  }));
  return { asOf: "2026-09-02T21:00:00Z", realCollections: 12000, estimatedPaidCapital: 2000, paidCapital: 4000,
    estimatedSurety: 1000, documentedSurety: 3000, unclassifiedCollections: 0, historical: { rows, excluded: [] },
    fundReview: { paymentHold: 0, paymentCredits: 0, allyHold: 0, allyCredits: 0 }, credits };
}

test("el control separa mora, restricciones y origen pendiente sin retener dos veces una estimación", () => {
  const snapshot = cut();
  const before = structuredClone(snapshot);
  const report = fianzaCutControl(snapshot, 9);
  assert.deepEqual(snapshot, before);
  assert.deepEqual(report.review.unmatched, [{ creditId: 4, paymentId: 54, amount: 3000 }]);
  assert.equal(report.fund.paymentHold, 0);
  assert.equal(report.fund.base, 3000);
  assert.equal(report.portfolio.blocked, 1);
  assert.deepEqual(report.all.ids, [1, 2, 3]);
  assert.deepEqual(report.ordinaryLock.ids, [1]);
  assert.deepEqual(report.verifyDevice.ids, [2, 3]);
  assert.equal(report.all.quote.fundAfter, 0);
  assert.equal(report.ordinaryLock.quote.fundAfter, 2000);
  assert.equal(report.all.quote.ordinaryAfter, 980);
  assert.equal(report.all.quote.waived, 2400);
  assert.equal(report.all.quote.adjustment, 60);
  assert.equal(report.executable, false);
  assert.equal(report.authorizedAmount, 0);
  assert.equal(report.verifiedCustody, null);
  assert.equal(report.certified, false);
  assert.doesNotMatch(JSON.stringify(report), /PRIVADO|clientKey|reasons/);
});

test("el control no presenta una proyección imposible ni prepara un corte incongruente", () => {
  const snapshot = cut();
  snapshot.documentedSurety--;
  snapshot.historical.rows[0].documented--;
  const { quote } = fianzaCutControl(snapshot, 9).all;
  assert.equal(quote.shortfall, 1);
  assert.equal(quote.fundAfter, null);
  assert.equal(quote.ordinaryAfter, null);
  assert.throws(() => fianzaCutControl(snapshot, 0));
  assert.throws(() => fianzaCutControl({ ...snapshot, historical: undefined }, 9));
  snapshot.credits[3].reasons = [];
  assert.throws(() => fianzaCutControl(snapshot, 9), /elegibilidad/);
});
