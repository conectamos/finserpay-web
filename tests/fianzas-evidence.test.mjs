import assert from "node:assert/strict";
import test from "node:test";
import { compareFianzaReceipts, comparisonForCredit } from "../lib/fianzas-evidence.ts";
import { startFianzaScenario, fianzaFundReview } from "../lib/fianzas-simulation.ts";
import { summarizeFianzaHistorical } from "../lib/fianzas-historical.ts";
import { load } from "./cartera-ui-harness.mjs";

const row = {
  id: 3, collected: 20_001, documented: 5_000, estimated: 2_000, estimate: "partial",
  hold: "ally", signed: false, deviceLocked: false, warranty: false, digital: false,
  test: false, invalid: false, allyBefore: 0, allyAfter: 10_001, countBefore: 0, countAfter: 1, rounding: null,
  payments: [
    { id: 10, amount: 10_001, day: "2026-09-01", allyPending: true, reconciled: true },
    { id: 11, amount: 10_000, day: "2026-09-02", allyPending: false, reconciled: true },
  ],
};
const history = { rows: [row], excluded: [] };
const one = "3;10;2026-09-01;REF-10;50;10;35;5;0,01;LQ-01;100,01";
const two = "3;11;2026-09-02;REF-11;50;10;35.01;4.99;0";

test("la comparación espera a todos los recibos y mide la diferencia al centavo sin tocar el corte", () => {
  const before = structuredClone(history);
  const partial = compareFianzaReceipts(history, [], one, 3);
  assert.equal(comparisonForCredit(row, partial).difference, null);
  const full = compareFianzaReceipts(history, partial, one + "\n" + two.replaceAll(";", "\t"));
  assert.deepEqual(comparisonForCredit(row, full), { complete: true, count: 2, settlements: 1, sum: 7001, difference: 1 });
  assert.equal(partial.length, 1);
  assert.deepEqual(history, before);
});

test("un abono inválido impide incorporar el lote completo y no reemplaza movimientos previos", () => {
  const partial = compareFianzaReceipts(history, [], one);
  for (const bad of [two.replace("REF-11", "ref-10"), two.replace("35.01", "35.02"), two.replace("50", "5e1"),
    two.replace("3;11", "4;11"), two.replace("3;11", "3;12"), two.replace("09-02", "09-03"), two + ";A1;100",
    two.replace("4.99", "-1"), two.replace("REF-11", "=A1"), one.replace("100,01", "100,02"), one.replace("REF-10", "REF-99")]) {
    assert.throws(() => compareFianzaReceipts(history, partial, one + "\n" + bad));
    assert.equal(partial.length, 1);
  }
  assert.throws(() => compareFianzaReceipts(history, [], two, 1));
  assert.throws(() => compareFianzaReceipts(history, [], " "));
});

test("la base de simulación y prevalidación retiene una sola vez la falta de soporte", () => {
  const other = (id, signed) => ({ ...row, id, signed, hold: signed ? "none" : "support",
    payments: [{ ...row.payments[1], id, amount: 20_001 }], allyAfter: 0, countAfter: 0 });
  const cut = { historical: { rows: [row, other(4, false), other(5, true)], excluded: [] },
    documentedSurety: 15_000, estimatedSurety: 6_000, realCollections: 60_003,
    asOf: "2026-09-04T00:00:00Z", paidCapital: 0, estimatedPaidCapital: 0, unclassifiedCollections: 0,
    fundReview: { allyHold: 5000, allyCredits: 1, paymentHold: 0, paymentCredits: 0 },
    credits: [{ id: 5, number: "T5", clientKey: 5, daysOverdue: 8, balance: 9000, reportedCapital: 5000,
      components: { capital: 5000, interest: 0, insurance: 0, surety: 4000, other: 0 },
      overdue: 5000, reasons: [], openWarranty: false }] };
  const state = startFianzaScenario(cut);
  assert.equal(state.fund, 5000);
  assert.equal(state.fund, summarizeFianzaHistorical(cut).base);
  assert.equal(fianzaFundReview(cut).supportCredits, 1);
  const { buildFianzaPreflight, sameFianzaPreflight } = load("../lib/fianzas-preflight.ts", {
    "@/lib/fianzas-simulation": load("../lib/fianzas-simulation.ts"),
  });
  const first = buildFianzaPreflight(cut, [5]);
  assert.equal(first.projection.fundAfter, 0);
  for (const mutate of [
    c => { c.historical.rows[2].payments[0].id++; },
    c => { c.historical.rows[2].payments[0].day = "2026-09-03"; },
    c => { c.historical.rows[2].theftLocked = true; },
    c => { c.asOf = "2026-09-03T23:59:59.999Z"; },
  ]) {
    const edited = structuredClone(cut);
    mutate(edited);
    assert.equal(sameFianzaPreflight(first, buildFianzaPreflight(edited, [5])), false);
  }
  cut.historical.rows[2].deviceLocked = true;
  assert.equal(sameFianzaPreflight(first, buildFianzaPreflight(cut, [5])), false);
  cut.historical.rows[2] = other(5, false);
  assert.throws(() => buildFianzaPreflight(cut, [5]));
});
