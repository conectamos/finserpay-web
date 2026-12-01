import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": path.resolve(import.meta.dirname, "..") } });
const { measureMaturityApproval } = await jiti.import("../lib/cut-collection.ts");

const cutDate = "2026-02-02";
const initialClose = "2026-04-17T05:00:00.000Z";
const early = "2026-02-15T15:00:00.000Z";
const rules = [
  ["FPD INICIAL", 4, initialClose],
  ["FPD PRE MADURO", 6, "2026-05-17T05:00:00.000Z"],
  ["FPD MADURO", 10, "2026-07-16T05:00:00.000Z"],
];

function payment(id, value, paidAt = early, options = {}) {
  return { id, value, paidAt, createdAt: paidAt, state: "ACTIVO", annulledAt: null,
    method: "EFECTIVO", ...options };
}

function credit(id = 1, payments = [], options = {}) {
  const { plan, ...rest } = options;
  return {
    id, folio: `CR-${id}`, clientName: `Cliente ${id}`, document: `CLIENTE${id}`,
    aliadoId: 1, aliado: "Aliado", sedeId: 1, sede: "Sede", state: "ACTIVO", settledAt: null,
    originatedAt: "2026-01-31T15:00:00.000Z",
    plan: { montoCredito: 2000, valorCuota: 100, plazoMeses: 20, frecuenciaPago: "QUINCENAL",
      fechaPrimerPago: cutDate, fechaProximoPago: null, settled: false, ...plan },
    payments, ...rest,
  };
}

function metric(credits, label, now = "2027-01-01T15:00:00.000Z", cut = cutDate) {
  return measureMaturityApproval(credits, cut, now).find(item => item.label === label);
}

function freeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

test("aprobación usa 75, 105 y 165 días calendario y cierra el día completo de Bogotá", () => {
  const examples = [
    ["2026-01-31T15:00:00.000Z", cutDate,
      [initialClose, "2026-05-17T05:00:00.000Z", "2026-07-16T05:00:00.000Z"]],
    ["2026-08-31T15:00:00.000Z", "2026-09-02",
      ["2026-11-15T05:00:00.000Z", "2026-12-15T05:00:00.000Z", "2027-02-13T05:00:00.000Z"]],
    ["2027-12-31T15:00:00.000Z", "2028-01-02",
      ["2028-03-16T05:00:00.000Z", "2028-04-15T05:00:00.000Z", "2028-06-14T05:00:00.000Z"]],
    ["2026-03-01T04:59:59.999Z", "2026-03-02",
      ["2026-05-15T05:00:00.000Z", "2026-06-14T05:00:00.000Z", "2026-08-13T05:00:00.000Z"]],
    ["2026-03-01T05:00:00.000Z", "2026-03-02",
      ["2026-05-16T05:00:00.000Z", "2026-06-15T05:00:00.000Z", "2026-08-14T05:00:00.000Z"]],
  ];
  for (const [originatedAt, cut, closes] of examples) {
    const loan = freeze(credit(1, [], { originatedAt, plan: { fechaPrimerPago: cut } }));
    rules.forEach(([label], index) => {
      const close = closes[index];
      const beforeClose = new Date(Date.parse(close) - 1).toISOString();
      assert.deepEqual(metric([loan], label, beforeClose, cut),
        { label, approved: 0, eligible: 0, pending: 1, unavailable: 0 }, `${label}: ${originatedAt} antes`);
      assert.deepEqual(metric([loan], label, close, cut),
        { label, approved: 0, eligible: 1, pending: 0, unavailable: 0 }, `${label}: ${originatedAt} al cierre`);
    });
  }
});

for (const [label, required, close] of rules) {
  test(`${label} cuenta cuotas completas, conserva el historial y no duplica recibos`, () => {
    const beforeClose = new Date(Date.parse(close) - 1).toISOString();
    const preceding = (required - 1) * 100;
    const duplicatePartial = payment(12, 50, beforeClose);
    const loans = [
      credit(1, [payment(1, preceding), payment(2, 100, beforeClose)]),
      credit(2, [payment(3, preceding), payment(4, 100, close)]),
      credit(3, [payment(5, preceding), payment(6, 100, early, { state: "ANULADO", annulledAt: close })]),
      credit(4, [payment(7, preceding), payment(8, 100, early, { state: "ANULADO", annulledAt: beforeClose })]),
      credit(5, [payment(9, required * 100 - 0.01, beforeClose)]),
      credit(6, [payment(11, preceding), duplicatePartial, { ...duplicatePartial }]),
      credit(7, [payment(13, preceding), payment(14, 40), payment(15, 60, beforeClose)]),
    ];
    const original = structuredClone(loans);
    freeze(loans);
    const expected = { label, approved: 3, eligible: 7, pending: 0, unavailable: 0 };
    assert.deepEqual(metric(loans, label, close), expected);
    assert.deepEqual(metric(loans, label, "2029-01-01T15:00:00.000Z"), expected,
      "Consultar después no convierte pagos tardíos en aprobaciones históricas");
    assert.deepEqual(loans, original);
  });

  test(`${label} excluye reversos activos al cierre y no cuenta condonaciones como cuotas pagadas`, () => {
    const loans = ["ANULADO", "REVERSADO", "REVERTIDO"].map((state, index) =>
      credit(index + 1, [payment(index + 1, required * 100, early, { state, annulledAt: early })]));
    loans.push(credit(4, [payment(20, (required - 1) * 100)], {
      state: "PAGADO", settledAt: early, plan: { settled: true },
    }));
    assert.deepEqual(metric(loans, label, close),
      { label, approved: 0, eligible: 4, pending: 0, unavailable: 0 });
  });
}

test("un reverso sin fecha no certifica aprobación ni incumplimiento histórico", () => {
  const loans = [credit(1, [payment(1, 1000, early, { state: "REVERSADO" })]),
    credit(2, [payment(2, 2000)])];
  for (const [label] of rules) assert.deepEqual(metric(loans, label),
    { label, approved: 1, eligible: 1, pending: 0, unavailable: 1 });
});

test("cuenta clientes únicos y exige cumplir cada crédito sin trasladar cuotas entre obligaciones", () => {
  const loans = [
    credit(1, [payment(1, 800)], { document: " 12.345-678 " }),
    credit(2, [], { document: "12345678" }),
    credit(3, [payment(3, 400)], { document: " Ab 90 " }),
    credit(4, [payment(4, 400)], { document: "ab90" }),
    credit(5, [payment(5, 400)], { document: "" }),
    credit(6, [], { document: " . - " }),
  ];
  assert.deepEqual(metric(loans, "FPD INICIAL", initialClose),
    { label: "FPD INICIAL", approved: 2, eligible: 4, pending: 0, unavailable: 0 });
});

test("un cliente con algún crédito no comparable queda fuera y prima sobre créditos por madurar", () => {
  const loans = [
    credit(1, [payment(1, 400)], { document: "NOORIGIN" }),
    credit(2, [], { document: "NOORIGIN", originatedAt: undefined }),
    credit(3, [payment(3, 400)], { document: "WAITING" }),
    credit(4, [], { document: "WAITING", originatedAt: "2026-02-01T15:00:00.000Z" }),
    credit(5, [], { document: "BOTH", originatedAt: "2026-02-01T15:00:00.000Z" }),
    credit(6, [], { document: "BOTH", originatedAt: "invalid" }),
    credit(7, [payment(7, 400)], { document: "APPROVED" }),
  ];
  assert.deepEqual(metric(loans, "FPD INICIAL", initialClose),
    { label: "FPD INICIAL", approved: 1, eligible: 1, pending: 1, unavailable: 2 });
});

test("no inventa cuotas ausentes ni historia de un plan de capital modificado", () => {
  const loans = [
    credit(1, [payment(1, 300)], { plan: { montoCredito: 300, plazoMeses: 3 } }),
    credit(2, [payment(2, 2000)], { plan: { planCapitalVigente: { version: "CAPITAL_REDUCCION_PLAZO_V1" } } }),
    credit(3, [payment(3, 2000)], { originatedAt: "invalid" }),
  ];
  for (const [label] of rules) {
    assert.deepEqual(metric(loans, label), { label, approved: 0, eligible: 0, pending: 0, unavailable: 3 });
  }
});

test("solo incluye clientes con primera cuota en el corte y créditos vigentes con importe positivo", () => {
  const loans = [
    credit(1, [payment(1, 2000)], { plan: { fechaPrimerPago: "2026-02-17" } }),
    credit(2, [payment(2, 2000)], { plan: { montoCredito: 0 } }),
    ...["ANULADO", "ANULADA", "CANCELADO", "CANCELADA"].map((state, index) =>
      credit(index + 3, [payment(index + 3, 2000)], { state })),
    credit(7, [payment(7, 2000)]),
  ];
  for (const [label] of rules) {
    assert.deepEqual(metric(loans, label), { label, approved: 1, eligible: 1, pending: 0, unavailable: 0 });
  }
});

test("denominador vacío o aún inmaduro no produce clientes evaluados ni aprobaciones", () => {
  const labels = rules.map(([label]) => label);
  assert.deepEqual(measureMaturityApproval([], cutDate, initialClose),
    labels.map(label => ({ label, approved: 0, eligible: 0, pending: 0, unavailable: 0 })));
  const loans = [credit(1, [payment(1, 2000)])];
  assert.deepEqual(measureMaturityApproval(loans, cutDate, "2026-04-01T15:00:00.000Z"),
    labels.map(label => ({ label, approved: 0, eligible: 0, pending: 1, unavailable: 0 })));
});
