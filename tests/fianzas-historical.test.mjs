import assert from "node:assert/strict";
import test from "node:test";
import { ALLY_PAYMENTS_AVAILABLE_FROM } from "../lib/ally-payments-core.ts";
import {
  FIANZA_ALLY_FROM, historicalHold, historicalPaymentTotals, summarizeFianzaHistorical,
} from "../lib/fianzas-historical.ts";
import { startFianzaScenario } from "../lib/fianzas-simulation.ts";

function row(id, patch = {}) {
  const p = { id: 100 + id, amount: 500, day: "2026-09-01", allyPending: false, reconciled: true, ...patch };
  return {
    id, collected: p.amount, documented: 201, estimated: 0, estimate: "none", hold: "none",
    signed: true, invalid: !p.reconciled, test: false, digital: false, warranty: false, deviceLocked: true,
    payments: [p], ...historicalPaymentTotals([p]), rounding: null,
  };
}

function fixture() {
  const rows = [
    row(1),
    { ...row(2, { day: "2026-08-31", allyPending: true }), signed: false, hold: "ally" },
    { ...row(3), signed: false, hold: "support" },
    { ...row(4, { allyPending: true, reconciled: false }), signed: false, hold: "payment" },
    { ...row(5), signed: false, estimated: 300, documented: 0, estimate: "noSchedule" },
  ];
  return {
    asOf: "2026-12-20T16:00:00Z", realCollections: 2_500, documentedSurety: 804, estimatedSurety: 300,
    credits: [], fundReview: { paymentHold: 201, allyHold: 201, paymentCredits: 1, allyCredits: 1 },
    historical: { rows, excluded: [{ id: 8, paymentId: 108, amount: 500 }, { id: 8, paymentId: 109, amount: 300 }] },
  };
}

test("el resumen cruza cobros y retenciones excluyentes sin incorporar los de créditos anulados", () => {
  assert.equal(FIANZA_ALLY_FROM, ALLY_PAYMENTS_AVAILABLE_FROM);
  const cut = fixture();
  const before = structuredClone(cut);
  for (const item of cut.historical.rows) assert.equal(historicalHold(item), item.hold);
  const totals = summarizeFianzaHistorical(cut);
  assert.deepEqual(totals, {
    documented: 804, estimated: 300, paymentHold: 201, allyHold: 201, supportHold: 201, supportCredits: 1,
    base: 201, allyBefore: 500, allyAfter: 500, countBefore: 1, countAfter: 1, excludedAmount: 800, roundingCredits: 0,
  });
  assert.equal(startFianzaScenario(cut).fund, totals.base);
  assert.deepEqual(cut, before);
});

test("el detalle rechaza alteraciones, inconsistencias de un centavo, pagos duplicados y datos incompletos", () => {
  for (const change of [
    cut => { delete cut.historical; },
    cut => { cut.realCollections++; },
    cut => { cut.estimatedSurety--; },
    cut => { cut.fundReview.allyHold--; },
    cut => { cut.fundReview.paymentCredits++; },
    cut => { cut.credits.push({ id: 88 }); },
    (_, rows) => { rows[0].signed = false; },
    (_, rows) => { rows[2].hold = "none"; },
    (_, rows) => { rows[3].hold = "ally"; },
    (_, rows) => { rows[0].documented -= 0.5; },
    (_, rows) => { rows[1].payments[0].amount++; },
    (_, rows) => { rows[0].payments[0].day = "2026-02-30"; },
    (_, rows) => { rows[0].payments[0].reconciled = false; },
    (_, rows) => { rows[1].countAfter++; },
    (_, rows) => { rows[2].id = 1; },
    (_, rows) => { rows[3].payments[0].id = 101; },
    (_, rows) => { rows[4].estimate = "none"; },
    cut => { cut.historical.excluded[0].id = 1; },
    cut => { cut.historical.excluded[0].paymentId = 101; },
    cut => { cut.historical.excluded[0].amount = Number.MAX_SAFE_INTEGER; },
  ]) {
    const cut = fixture();
    change(cut, cut.historical.rows);
    assert.throws(() => summarizeFianzaHistorical(cut), /histórico/);
  }
});
