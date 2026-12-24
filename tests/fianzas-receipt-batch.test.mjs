import assert from "node:assert/strict";
import test from "node:test";
import * as evidence from "../lib/fianzas-evidence.ts";
import { load } from "./cartera-ui-harness.mjs";

const { receiptTemplate, compareReceiptBatch } = load("../lib/fianzas-receipt-batch.ts", {
  "@/lib/fianzas-evidence": evidence,
});
const history = {
  rows: [
    { id: 1, payments: [
      { id: 11, day: "2026-09-01", amount: 10_001, allyPending: true },
      { id: 12, day: "2026-09-02", amount: 10_000 },
    ], documented: 7000, estimated: 0 },
    { id: 2, payments: [{ id: 13, day: "", amount: 200 }] },
  ],
  excluded: [{ id: 3, paymentId: 14, amount: 100 }],
};
const first = ["1", "11", "2026-09-01", "100,01", "REC-11", "50", "10", "35", "5", "0,01", "LQ-01", "100,01"];
const second = ["1", "12", "2026-09-02", "100,00", "REC-12", "50", "10", "35", "5", "0", "", ""];
const legacy = "1;12;2026-09-02;REC-12;50;10;35;5;0";
const header = receiptTemplate(history.rows, []).tsv.split("\r\n")[0];
const tsv = (...rows) => [header, ...rows.map(row => row.join("\t"))].join("\r\n");

test("la plantilla solo ofrece abonos pendientes con ID, fecha y valor exacto, sin proponer un desglose", () => {
  const partial = compareReceiptBatch(history, [], legacy);
  const { count, pending, unavailable, tsv } = receiptTemplate(history.rows, partial);
  assert.equal(count, 1);
  assert.equal(pending, 1);
  assert.equal(unavailable, 1);
  assert.equal(tsv, header + "\r\n1\t11\t2026-09-01\t100,01" + "\t".repeat(8));
  const unsafe = [{ id: 3, payments: [
    { id: 101, day: "=SUM()", amount: 150 }, { id: 102, day: "2026-01-01", amount: 0 },
    { id: 103, day: "2026-01-01", amount: 1 },
  ] }];
  const subset = receiptTemplate(unsafe, []);
  assert.equal(subset.unavailable, 2);
  assert.match(subset.tsv, /103\t2026-01-01\t0,01/);
  assert.doesNotMatch(subset.tsv, /SUM/);
});

test("un lote pegado desde Excel reutiliza la comparación de recibos incluso con cruces y reintentos", () => {
  const before = structuredClone(history);
  const batch = "\uFEFF" + tsv(first, second) + "\r\n";
  const receipts = compareReceiptBatch(history, [], batch, 1);
  assert.equal(receipts.length, 2);
  assert.equal(receipts[0].settlement, "LQ-01");
  assert.equal(receipts[1].settlement, null);
  assert.equal(evidence.comparisonForCredit(history.rows[0], receipts).difference, 0);
  assert.equal(receiptTemplate(history.rows, receipts).tsv, "");
  assert.deepEqual(compareReceiptBatch(history, receipts, legacy), receipts);
  assert.deepEqual(compareReceiptBatch(history, receipts, legacy.replaceAll(";", "\t")), receipts);
  assert.deepEqual(compareReceiptBatch(history, receipts, batch), receipts);
  assert.deepEqual(compareReceiptBatch(history, receipts, tsv(second.slice(0, 10)).replace("\tCruce\tValorCruce", "")), receipts);
  assert.deepEqual(history, before);
});

test("una fila inválida identifica su posición en la hoja y descarta todo el lote, incluidos los cruces", () => {
  const previous = [];
  for (const [column, value] of [
    [0, "2"], [1, "13"], [2, "2026-09-03"], [3, "100,01"], [3, "1e2"], [4, "REC-11"],
    [4, "=A1"], [5, "50,01"], [7, "-35"], [8, ""], [9, "texto"], [10, "LQ-02"], [11, "100"],
  ]) {
    const bad = second.with(column, value);
    assert.throws(() => compareReceiptBatch(history, previous, tsv(first, bad)), /Fila 3/);
    assert.equal(previous.length, 0);
  }
  assert.throws(() => compareReceiptBatch(history, [], tsv(first), 2), /Fila 2/);
  assert.throws(() => compareReceiptBatch(history, [], tsv(first).replace("Capital", "Fianza")), /Fila 1/);
  assert.throws(() => compareReceiptBatch(history, [], tsv(first, second.slice(0, 11))), /Fila 3/);
  assert.throws(() => compareReceiptBatch(history, [], receiptTemplate(history.rows, []).tsv), /Fila 2/);
  assert.throws(() => compareReceiptBatch(history, [], header), /2.000/);
});

test("una comparación masiva continúa en el siguiente lote sin perder ni duplicar pagos", () => {
  const payments = Array.from({ length: 2001 }, (_, n) => ({ id: n + 1, day: "2026-01-01", amount: 100 }));
  const source = { rows: [{ id: 9, payments }], excluded: [] };
  const cut = receiptTemplate(source.rows, []);
  assert.equal(cut.count, 2000);
  assert.equal(cut.pending, 2001);
  const full = cut.tsv.split("\r\n").map((line, i) => i ?
    [...line.split("\t").slice(0, 4), "R-" + i, 0, 0, 1, 0, 0].join("\t") : line).join("\n");
  const receipts = compareReceiptBatch(source, [], full);
  assert.equal(receipts.length, 2000);
  assert.equal(receiptTemplate(source.rows, receipts).tsv, header + "\r\n9\t2001\t2026-01-01\t1,00" + "\t".repeat(8));
  assert.throws(() => compareReceiptBatch(source, [], full + "\n" + first.join("\t")), /2.000/);
  assert.throws(() => compareReceiptBatch(source, [], full.padEnd(500_001, " ")), /500.000/);
});
