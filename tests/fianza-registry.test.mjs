import assert from "node:assert/strict";
import test from "node:test";
import { createRegistry, applyClaimCommand, validateRegistry } from "../lib/fianza-registry.ts";

const at = "2026-12-24T05:03:00.000Z";
const seed = {
  id: "LOTE-01",
  source: "Reporte de prueba",
  asOf: "2026-12-22T15:00:51-05:00",
  lines: [
    { row: 2, credit: "00355", daysOverdue: 134, overdue: 58_012_324, balance: 110_072_025 },
    { row: 3, credit: "FC-00000000000100-0WY2", daysOverdue: 120, overdue: 49_030_226, balance: 83_080_022 },
  ],
};
const [first, second] = seed.lines.map(line => line.credit);
function open() {
  return createRegistry(seed, "Carga local", at);
}
function move(state, kind, selections, changes = {}) {
  const command = {
    kind, expectedVersion: state.version, creditIds: Object.keys(selections), amounts: selections,
    reference: `record-${state.version}`, date: "2026-12-24", support: "Soporte 01", ...changes,
  };
  return applyClaimCommand(state, command, "Operador local", at);
}

test("la carga conserva folios, filas y saldos de origen, con toda la cartera pendiente", () => {
  const registry = open();
  assert.equal(registry.version, 0);
  assert.deepEqual(registry.batch, { ...seed, lines: seed.lines.map(line => ({ ...line, status: "PENDIENTE_RADICACION" })) });
  assert.deepEqual(registry.history, [{ kind: "import", version: 0, actor: "Carga local", at, changes: [] }]);
  assert.deepEqual(validateRegistry(JSON.parse(JSON.stringify(registry))), registry);
  for (const changes of [{ lines: [seed.lines[0], seed.lines[0]] }, { asOf: "2026-02-30" },
    { asOf: "2026-12-25T03:00:00Z" }, { lines: [{ ...seed.lines[0], overdue: seed.lines[0].balance + 1 }] },
    { lines: [{ ...seed.lines[0], credit: "=FOLIO()" }] }, { lines: [{ ...seed.lines[0], daysOverdue: 0 }] }]) {
    assert.throws(() => createRegistry({ ...seed, ...changes }, "Operador local", at));
  }
});

test("los cambios parciales preservan los demás créditos y guardan el antes y el después", () => {
  const initial = open();
  const filed = move(initial, "file", { [first]: 55_300_012 });
  assert.deepEqual(filed.batch.lines.map(line => line.status), ["RADICADO", "PENDIENTE_RADICACION"]);
  assert.equal(initial.batch.lines[0].status, "PENDIENTE_RADICACION");
  assert.deepEqual(filed.history[1].changes, [{ credit: first, before: initial.batch.lines[0], after: filed.batch.lines[0] }]);
  assert.equal(filed.history[1].actor, "Operador local");
  const both = move(filed, "file", { [second]: 30_000_000 }, { reference: "RECORD-0" });
  const answered = move(both, "decide", { [first]: 33_433_101, [second]: 0 });
  assert.deepEqual(answered.batch.lines.map(line => line.status), ["RECONOCIDO", "RECHAZADO"]);
  assert.equal(answered.batch.lines[0].filed.amount, 55_300_012);
  assert.equal(answered.batch.lines[0].decision.amount, 33_433_101);
  assert.equal(answered.batch.lines[1].decision.amount, 0);
  assert.throws(() => move(answered, "payment", { [second]: 1 }));
  assert.deepEqual(validateRegistry(JSON.parse(JSON.stringify(answered))), answered);
});

test("los giros parciales se acumulan y impiden superar el importe reconocido o repetir una referencia", () => {
  const filed = move(open(), "file", { [first]: 10_001 });
  const recognized = move(filed, "decide", { [first]: 9_999 });
  const partial = move(recognized, "payment", { [first]: 4_000 });
  assert.equal(partial.batch.lines[0].status, "PAGO_PARCIAL");
  assert.throws(() => move(partial, "payment", { [first]: 1 }, { reference: "record-2" }), /referencia/);
  assert.throws(() => move(partial, "payment", { [first]: 6_000 }), /pendiente/);
  const paid = move(partial, "payment", { [first]: 5_999 });
  assert.equal(paid.batch.lines[0].status, "PAGO_CONFIRMADO");
  assert.equal(paid.batch.lines[0].payment.amount, 9_999);
  assert.equal(paid.history.at(-1).command.amounts[first], 5_999);
  assert.throws(() => move(paid, "payment", { [first]: 1 }));
  assert.deepEqual(validateRegistry(JSON.parse(JSON.stringify(paid))), paid);
});

test("el lote completo se rechaza si hay una solicitud inválida, una versión anterior o falta evidencia", () => {
  const initial = open();
  for (const changes of [{ expectedVersion: 1 }, { date: "2026-12-21" }, { date: "2026-12-25" },
    { date: "2026-12-99" }, { support: "" }, { reference: "bad reference" }, { creditIds: [first, first] },
    { creditIds: ["305"] }, { amounts: { [first]: 1.2 } }, { amounts: { [first]: 1, [second]: 1 } }]) {
    assert.throws(() => move(initial, "file", { [first]: 5_000 }, changes));
  }
  assert.throws(() => move(initial, "file", { [first]: 5_000, [second]: seed.lines[1].balance + 1 }), /saldo/);
  assert.throws(() => move(initial, "file", { [first]: 0 }), /importe/);
  assert.deepEqual(initial, open());
  const filed = move(initial, "file", { [first]: 1000 });
  assert.throws(() => move(filed, "decide", { [first]: 1001 }));
  assert.throws(() => move(filed, "decide", { [first]: 990 }, { date: "2026-12-23" }));
  assert.throws(() => move(filed, "file", { [first]: 1000, [second]: 1000 }));
  assert.deepEqual(filed.batch.lines.map(line => line.status), ["RADICADO", "PENDIENTE_RADICACION"]);
});

test("la reconstrucción detecta una proyección alterada y bitácoras incompletas", () => {
  const filed = move(open(), "file", { [first]: 1200 });
  for (const change of [value => value.batch.lines[0].status = "PAGO_CONFIRMADO",
    value => value.history[1].changes[0].after.filed.amount++, value => value.history[1].version++,
    value => value.history[1].command.expectedVersion++, value => value.history.pop()]) {
    const invalid = JSON.parse(JSON.stringify(filed));
    change(invalid);
    assert.throws(() => validateRegistry(invalid));
  }
});

test("la exclusión conserva el crédito de origen, su monto y el motivo en el historial", () => {
  const initial = open();
  const excluded = move(initial, "exclude", { [first]: 0 }, {
    reference: "exclusion-01", support: "Crédito saldado",
  });
  assert.equal(excluded.batch.lines.length, initial.batch.lines.length);
  assert.deepEqual(excluded.batch.lines[0], {
    ...seed.lines[0], status: "EXCLUIDO",
    exclusion: { reference: "EXCLUSION-01", date: "2026-12-24", amount: 0, support: "Crédito saldado" },
  });
  assert.deepEqual(excluded.batch.lines[1], initial.batch.lines[1]);
  assert.equal(excluded.history[1].kind, "exclude");
  assert.equal(excluded.history[1].support, "Crédito saldado");
  assert.deepEqual(excluded.history[1].changes, [
    { credit: first, before: initial.batch.lines[0], after: excluded.batch.lines[0] },
  ]);
  assert.deepEqual(validateRegistry(JSON.parse(JSON.stringify(excluded))), excluded);
  for (const [kind, amount] of [["exclude", 0], ["file", 1], ["decide", 0], ["payment", 1]]) {
    assert.throws(() => move(excluded, kind, { [first]: amount }), /exclu/);
  }
});

test("la exclusión requiere motivo e importe cero y conserva íntegro un lote con créditos radicados", () => {
  const initial = open();
  assert.throws(() => move(initial, "exclude", { [first]: 1 }), /importe cero/);
  assert.throws(() => move(initial, "exclude", { [first]: 0 }, { support: " " }), /motivo/);
  const filed = move(initial, "file", { [first]: 500 });
  assert.throws(() => move(filed, "exclude", { [second]: 0, [first]: 0 }), /pendientes/);
  assert.deepEqual(filed.batch.lines.map(line => line.status), ["RADICADO", "PENDIENTE_RADICACION"]);
  assert.equal(filed.history.length, 2);
});
