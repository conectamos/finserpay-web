import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { PGlite } from "@electric-sql/pglite";
import { loadApprovalModule, approvalErrors, plain } from "./credit-approval-test-loader.mjs";

const now = new Date("2026-10-06T20:00:00Z");
const products = loadApprovalModule("lib/ally-payments-core.ts");
const dates = loadApprovalModule("lib/colombia-date.ts");
const numbers = loadApprovalModule("lib/credit-display-number.ts");
const types = loadApprovalModule("lib/analyst-mora-types.ts");
const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("..", import.meta.url)) } });
const paymentPlan = await jiti.import("../lib/credit-payment-plan.ts");

function credit(id = 1, patch = {}) {
  return { id, folio: `FC-${id}`, clienteNombre: `Cliente sintético ${id}`, clienteDocumento: `000123${id}`,
    clienteTelefono: "03001234567", estado: "ACTIVO", montoCredito: 1000000, valorCuota: 100000,
    plazoMeses: 10, frecuenciaPago: "QUINCENAL", fechaPrimerPago: new Date("2026-09-17T00:00:00Z"),
    fechaProximoPago: null, planCapitalVigente: null, pazYSalvoEmitidoAt: null, createdAt: now, fechaCredito: now,
    sede: { aliado: { id: 2, nombre: "Aliado sintético" } }, registroSadmin: null, abonos: [],
    imei: "000000000000001", deviceUid: null, referenciaEquipo: "Equipo sintético", equipoMarca: "IPHONE", equipoModelo: "13",
    ...patch };
}

function creditModule(prisma) {
  return loadApprovalModule("lib/analyst-mora-credit.ts", {
    "@/lib/prisma": { default: prisma }, "@/lib/credit-payment-plan": paymentPlan, "@/lib/colombia-date": dates,
    "@/lib/credit-display-number": numbers, "@/lib/credit-approval-errors": approvalErrors, "@/lib/ally-payments-core": products,
  });
}

test("consulta PostgreSQL por lote conserva prioridad, estructura JSON, posiciones y último borrador sin exponer otros datos", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`CREATE TABLE "Credito" ("id" INT PRIMARY KEY,"contratoSnapshot" JSONB);
    CREATE TABLE "CreditoBorrador" ("id" INT PRIMARY KEY,"creditoId" INT,"payload" JSONB,"updatedAt" TIMESTAMPTZ);`);
  const snapshots = new Map([
    [1, { cliente: { referenciasFamiliares: [{ telefono: " 03001111111 " }, { telefono: "\t\u00a0 " }] }, documentoPrivado: "NO_EXPORTAR" }],
    [2, { cliente: { referenciasFamiliares: { 0: { telefono: "OBJETO_NO_ES_ARRAY" } } } }],
    [3, { cliente: { referenciasFamiliares: [[], { telefono: 3103333333 }] } }],
    [4, null], [5, { cliente: [] }],
    [6, { cliente: { referenciasFamiliares: [{ telefono: "NO_AUTORIZADO" }, { telefono: "NO_AUTORIZADO_DOS" }] } }],
    [7, { cliente: { referenciasFamiliares: [null, { telefono: "3107777777" }] } }],
    [8, { cliente: { referenciasFamiliares: [{ telefono: "\ufeff\u2009" }] } }],
    [9, { cliente: { referenciasFamiliares: [{ telefono: "0000000000" }] } }],
    [10, { cliente: { referenciasFamiliares: [{ telefono: "\u180e" }] } }],
    [11, { cliente: { referenciasFamiliares: [{ telefono: "\u0085" }] } }],
  ]);
  for (const [id, snapshot] of snapshots) await db.query('INSERT INTO "Credito" VALUES($1,$2::jsonb)', [id, JSON.stringify(snapshot)]);
  const drafts = [
    [1, 1, { referenciaFamiliar1Telefono: "BORRADOR_ANTERIOR", referenciaFamiliar2Telefono: "ANTERIOR_DOS" }, "2026-10-01T12:00:00Z"],
    [2, 1, { referenciaFamiliar1Telefono: "3001222222", referenciaFamiliar2Telefono: "\t3101222222\u00a0" }, "2026-10-02T12:00:00Z"],
    [3, 2, { referenciaFamiliar1Telefono: "3002222222", referenciaFamiliar2Telefono: " " }, "2026-10-02T12:00:00Z"],
    [4, 3, { referenciaFamiliar1Telefono: { valor: "NO_ES_TEXTO" }, referenciaFamiliar2Telefono: "3103333333" }, "2026-10-02T12:00:00Z"],
    [5, 4, { referenciaFamiliar1Telefono: "NO_USAR_ANTIGUO", referenciaFamiliar2Telefono: "3104444400" }, "2026-10-03T12:00:00Z"],
    [6, 4, { referenciaFamiliar1Telefono: 3004444444, referenciaFamiliar2Telefono: "3104444444" }, "2026-10-03T12:00:00Z"],
    [7, 6, { referenciaFamiliar1Telefono: "BORRADOR_NO_AUTORIZADO" }, "2026-10-04T12:00:00Z"],
    [8, 8, { referenciaFamiliar1Telefono: "3008888888" }, "2026-10-04T12:00:00Z"],
    [9, 10, { referenciaFamiliar1Telefono: "NO_REEMPLAZAR_U180E" }, "2026-10-04T12:00:00Z"],
    [10, 11, { referenciaFamiliar1Telefono: "NO_REEMPLAZAR_U0085" }, "2026-10-04T12:00:00Z"],
  ];
  for (const [id, creditoId, payload, updatedAt] of drafts) {
    await db.query('INSERT INTO "CreditoBorrador" VALUES($1,$2,$3::jsonb,$4::timestamptz)', [id, creditoId, JSON.stringify(payload), updatedAt]);
  }
  const queries = [];
  const sourceRows = await db.query('SELECT * FROM "Credito" ORDER BY "id"');
  const api = creditModule({
    credito: { findUnique: async ({ where }) => snapshots.has(where.id) ? credit(where.id, { contratoSnapshot: snapshots.get(where.id) }) : null },
    $queryRawUnsafe: async (sql, ...params) => {
      const rows = (await db.query(sql, params)).rows;
      queries.push({ sql, params, rows });
      return rows;
    },
  });
  for (const ids of [[], [0, -1, NaN, Infinity, 1.5]]) assert.equal((await api.readMoraCreditReferencePhones(ids)).size, 0);
  assert.equal(queries.length, 0);
  const selectedIds = [1, 2, 3, 4, 5, 7, 8, 9, 10, 11];
  const result = await api.readMoraCreditReferencePhones([...selectedIds, 1, 0, -1, NaN]);
  assert.equal(queries.length, 1, "una única consulta para todos los créditos seleccionados");
  assert.deepEqual(Array.from(queries[0].params[0]), selectedIds);
  assert.equal(queries[0].params[1].trim(), "", "la poda SQL coincide con espacios eliminados por JS trim");
  assert.deepEqual(plain(result.get(1)), { referenciaFamiliar1Telefono: "03001111111", referenciaFamiliar2Telefono: "3101222222" });
  assert.deepEqual(plain(result.get(2)), { referenciaFamiliar1Telefono: "3002222222", referenciaFamiliar2Telefono: null });
  assert.deepEqual(plain(result.get(3)), { referenciaFamiliar1Telefono: null, referenciaFamiliar2Telefono: "3103333333" });
  assert.deepEqual(plain(result.get(4)), { referenciaFamiliar1Telefono: null, referenciaFamiliar2Telefono: "3104444444" });
  assert.deepEqual(plain(result.get(5)), { referenciaFamiliar1Telefono: null, referenciaFamiliar2Telefono: null });
  assert.deepEqual(plain(result.get(7)), { referenciaFamiliar1Telefono: null, referenciaFamiliar2Telefono: "3107777777" });
  assert.equal(result.get(8).referenciaFamiliar1Telefono, "3008888888");
  assert.equal(result.get(9).referenciaFamiliar1Telefono, "0000000000");
  assert.equal(result.get(10).referenciaFamiliar1Telefono, "\u180e");
  assert.equal(result.get(11).referenciaFamiliar1Telefono, "\u0085");
  assert.equal(result.has(6), false);
  for (const row of queries[0].rows) assert.deepEqual(Object.keys(row).sort(), ["id", "referenciaFamiliar1Telefono", "referenciaFamiliar2Telefono"]);
  assert.doesNotMatch(JSON.stringify(queries[0].rows), /NO_AUTORIZADO|NO_EXPORTAR|contratoSnapshot|payload|clienteDocumento/);
  assert.match(queries[0].sql, /WHERE credit\."id"=ANY\(\$1::int\[\]\)/);
  assert.doesNotMatch(queries[0].sql, /SELECT \*/);
  for (const id of selectedIds) {
    const detail = await api.readMoraCredit(id, true);
    assert.deepEqual(plain(result.get(id)), {
      referenciaFamiliar1Telefono: detail.referenciaFamiliar1Telefono,
      referenciaFamiliar2Telefono: detail.referenciaFamiliar2Telefono,
    }, `mismo criterio de prioridad y tipos que el detalle para ${id}`);
  }
  assert.deepEqual((await db.query('SELECT * FROM "Credito" ORDER BY "id"')).rows, sourceRows.rows, "ningún crédito fue modificado");
  assert.equal((await db.query('SELECT count(*)::int AS total FROM "CreditoBorrador"')).rows[0].total, drafts.length);
});

test("cuotas vencidas cuenta el plan real incluso con abonos parciales y no divide saldos entre cuotas", () => {
  const api = creditModule({});
  for (const [patch, count, amount] of [
    [{}, 2, 200000],
    [{ abonos: [{ valor: 50000, fechaAbono: now }] }, 2, 150000],
    [{ abonos: [{ valor: 150000, fechaAbono: now }] }, 1, 50000],
    [{ abonos: [{ valor: 200000, fechaAbono: now }] }, 0, 0],
    [{ fechaProximoPago: new Date("2026-10-17T00:00:00Z") }, 1, 100000],
    [{ abonos: [{ valor: 150000, fechaAbono: now }], fechaProximoPago: new Date("2026-10-17T00:00:00Z") }, 0, 0],
    [{ abonos: [{ valor: 1000000, fechaAbono: now }] }, 0, 0],
    [{ pazYSalvoEmitidoAt: now }, 0, 0],
    [{ estado: "CANCELADO" }, 0, 0],
    [{ fechaPrimerPago: new Date("2026-10-17T00:00:00Z") }, 0, 0],
  ]) {
    const source = credit(1, patch);
    const before = structuredClone(source);
    const result = api.moraCreditSummary(source, now);
    assert.equal(result.cuotasVencidas, count, JSON.stringify(patch));
    assert.equal(result.valorVencido, amount, JSON.stringify(patch));
    assert.deepEqual(source, before);
  }
  assert.equal(api.moraCreditSummary(credit(), new Date("2026-09-17T16:00:00Z")).cuotasVencidas, 0, "una cuota que vence hoy aún no está en mora");
  assert.equal(api.moraCreditSummary(credit(), new Date("2026-09-18T16:00:00Z")).cuotasVencidas, 1);
});

test("ambas exportaciones enriquecen en lote solo la selección filtrada y la lista ordinaria nunca lee contactos", async () => {
  const calls = [];
  const rows = [credit(1), credit(2, { fechaPrimerPago: new Date("2026-10-17T00:00:00Z") }), credit(3, { estado: "ANULADO" })];
  const creditApi = creditModule({});
  const prisma = {
    credito: { findMany: async ({ where }) => rows.filter(row => !where.estado?.notIn?.includes(row.estado)) },
    $queryRawUnsafe: async () => [],
  };
  const service = loadApprovalModule("lib/analyst-mora-management.ts", {
    "@/lib/prisma": { default: prisma }, "@/lib/credit-approval-errors": approvalErrors, "@/lib/analyst-mora-access": {},
    "@/lib/analyst-mora-credit": { ...creditApi, readMoraCreditReferencePhones: async ids => {
      calls.push([...ids]);
      return new Map([[1, { referenciaFamiliar1Telefono: "3001111111", referenciaFamiliar2Telefono: null }],
        [2, { referenciaFamiliar1Telefono: null, referenciaFamiliar2Telefono: "3102222222" }]]);
    } },
    "@/lib/analyst-mora-schema": { ensureAnalystMoraSchema: async () => {} },
    "@/lib/analyst-mora-types": types, "@/lib/colombia-date": dates,
    "@/lib/analyst-mora-extension": { readActiveMoraExtensions: async () => new Map() },
  });
  const result = await service.exportCreditPortfolio(new URLSearchParams("financialStatus=AL_DIA"), now);
  assert.deepEqual(calls, [[2]]);
  assert.equal(result.items[0].clienteTelefono, "03001234567");
  assert.equal(result.items[0].referenciaFamiliar1Telefono, null);
  assert.equal(result.items[0].referenciaFamiliar2Telefono, "3102222222");
  const overdue = await service.exportMoraPortfolio(new URLSearchParams(), now);
  assert.deepEqual(calls, [[2], [1]]);
  assert.equal(overdue.items[0].referenciaFamiliar1Telefono, "3001111111");
  assert.equal(overdue.items[0].cuotasVencidas, 2);
  const current = await service.listCreditPortfolio(new URLSearchParams(), now);
  assert.ok(current.items.every(item => item.referenciaFamiliar1Telefono === null && item.referenciaFamiliar2Telefono === null));
  assert.equal(calls.length, 2);
  assert.equal((await service.exportCreditPortfolio(new URLSearchParams("ally=99"), now)).items.length, 0);
  assert.equal(calls.length, 2);
});
