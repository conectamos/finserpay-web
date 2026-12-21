import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { loadApprovalModule, approvalErrors, plain } from "./credit-approval-test-loader.mjs";

const now = new Date("2026-10-06T20:00:00Z");
const dates = loadApprovalModule("lib/colombia-date.ts");
const types = loadApprovalModule("lib/analyst-mora-types.ts");
const products = loadApprovalModule("lib/ally-payments-core.ts");
const numbers = loadApprovalModule("lib/credit-display-number.ts");
const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("..", import.meta.url)) } });
const paymentPlan = await jiti.import("../lib/credit-payment-plan.ts");
function listComparable(items) {
  return items.map(item => {
    const row = { ...item };
    for (const key of ["referenciaFamiliar1Nombre", "referenciaFamiliar1Parentesco", "referenciaFamiliar2Nombre", "referenciaFamiliar2Parentesco"]) delete row[key];
    return row;
  });
}

function source(id, patch = {}) {
  return {
    id, folio: `FC-${id}`, clienteNombre: `Cliente sintético ${id}`, clienteDocumento: `000123${id}`,
    clienteTelefono: "3001234567", estado: "ACTIVO", montoCredito: 1000000, valorCuota: 100000,
    plazoMeses: 10, frecuenciaPago: "QUINCENAL", fechaPrimerPago: new Date(id <= 30 ? "2026-09-17T00:00:00Z" : "2026-10-01T00:00:00Z"),
    fechaProximoPago: null, planCapitalVigente: null, pazYSalvoEmitidoAt: null,
    createdAt: now, fechaCredito: now, sede: { aliado: { id: id <= 30 ? 2 : 3, nombre: `Aliado ${id <= 30 ? 2 : 3}` } },
    registroSadmin: { numeroCredito: `00000${id}`, numeroCreditoConfirmado: true }, abonos: [],
    imei: `00000000000${id}`, deviceUid: null, referenciaEquipo: "Equipo sintético", equipoMarca: "IPHONE", equipoModelo: "13",
    ...patch,
  };
}

function fixture() {
  const rows = Array.from({ length: 60 }, (_, index) => source(index + 1));
  rows.push(source(61, { fechaPrimerPago: new Date("2026-10-17T00:00:00Z") }),
    source(62, { abonos: [{ valor: 1000000, fechaAbono: now }] }), source(63, { estado: "ANULADO" }),
    source(64, { pazYSalvoEmitidoAt: now }));
  const events = rows.map(row => ({
    id: `event-${row.id}`, creditoId: row.id, action: "LLAMADA", managementStatus: "SIN_RESPUESTA",
    actedAt: now, createdAt: now, nextFollowUpAt: new Date(row.id <= 30 ? "2026-10-08T04:30:00Z" : "2026-10-08T05:30:00Z"),
    responsibleUserId: row.id <= 30 ? 7 : 9, responsibleName: "Analista sintético", actorUserId: 7, actorName: "Analista sintético",
    result: "No contesta", resultCode: "SIN_RESPUESTA", requestHash: "private-request-hash",
  }));
  const expiredAgreements = new Set();
  const calls = [];
  const prisma = {
    credito: { findMany: async ({ where, select }) => {
      calls.push({ type: "credits", where, select });
      return rows.filter(row => !where.estado?.notIn?.includes(row.estado))
        .filter(row => !("pazYSalvoEmitidoAt" in where) || row.pazYSalvoEmitidoAt === where.pazYSalvoEmitidoAt);
    } },
    $queryRawUnsafe: async (sql, ...values) => {
      assert.match(sql.trim(), /^SELECT/);
      if (sql.includes('AS "referenciaFamiliar1Telefono"')) {
        calls.push({ type: "references", ids: values[0] });
        return [];
      }
      if (sql.includes('to_char("agreementDate"')) {
        calls.push({ type: "agreements", ids: values[0] });
        return values[0].map(creditoId => ({ creditoId, agreementDate: expiredAgreements.has(creditoId) ? "2026-10-05" : null }));
      }
      calls.push({ type: sql.includes('FROM "CreditMoraManagementEvent"') ? "events" : "responsibles" });
      return sql.includes('FROM "CreditMoraManagementEvent"') ? events : [{ id: 7, nombre: "Analista sintético" }];
    },
  };
  const creditService = loadApprovalModule("lib/analyst-mora-credit.ts", {
    "@/lib/prisma": { default: prisma }, "@/lib/credit-payment-plan": paymentPlan, "@/lib/colombia-date": dates,
    "@/lib/credit-display-number": numbers, "@/lib/credit-approval-errors": approvalErrors, "@/lib/ally-payments-core": products,
  });
  const service = loadApprovalModule("lib/analyst-mora-management.ts", {
    "@/lib/prisma": { default: prisma }, "@/lib/credit-approval-errors": approvalErrors,
    "@/lib/analyst-mora-access": {}, "@/lib/analyst-mora-credit": {
      ...creditService, moraCreditSummary: (credit, clock) => {
        calls.push({ type: "summary", clock });
        return creditService.moraCreditSummary(credit, clock);
      },
    },
    "@/lib/analyst-mora-schema": { ensureAnalystMoraSchema: async () => {} },
    "@/lib/analyst-mora-types": types, "@/lib/colombia-date": dates,
    "@/lib/analyst-mora-extension": { readActiveMoraExtensions: async (ids, clock) => {
      calls.push({ type: "extensions", ids, clock });
      return new Map(ids.filter(id => id <= 30).map(id => [id, {
        id: `extension-${id}`, expiresOn: "2026-10-07", reason: "Prórroga autorizada", approvedAt: now.toISOString(),
        approvedByName: "Administrador sintético", installmentNumber: 1, installmentDueDate: "2026-09-17",
      }]));
    } },
  });
  return { service, calls, rows, events, expiredAgreements };
}

async function allPages(service, params, clock = now) {
  const items = [];
  for (let page = 1; ; page++) {
    const search = new URLSearchParams(params);
    search.set("page", String(page));
    const result = await service.listCreditPortfolio(search, clock);
    items.push(...result.items);
    if (!result.hasMore) return items;
  }
}

test("Todos exporta mora, al día, pagados y anulados con una sola lectura y reloj, sin paginar ni leer contratos", async () => {
  const f = fixture();
  const result = await f.service.exportCreditPortfolio(new URLSearchParams("page=incorrecta"), now);
  assert.equal(result.items.length, 64);
  assert.deepEqual(Array.from(new Set(result.items.map(row => row.estadoCartera))).sort(), ["AL_DIA", "ANULADO", "EN_MORA", "PAGADO"]);
  assert.equal(result.items.find(row => row.id === 61).ultimaGestion.id, "event-61", "conserva la gestión de los clientes al día");
  assert.equal(result.items.find(row => row.id === 62).saldoPendiente, 0);
  assert.ok(result.items.filter(row => row.estadoCartera !== "EN_MORA").every(row => row.cuotasVencidas === 0));
  for (const type of ["credits", "events", "extensions"]) assert.equal(f.calls.filter(call => call.type === type).length, 1, type);
  assert.deepEqual(plain(f.calls.find(call => call.type === "credits").where), {});
  assert.equal(f.calls.filter(call => call.type === "responsibles").length, 0);
  assert.equal(f.calls.filter(call => call.type === "references").length, 1);
  assert.deepEqual(Array.from(f.calls.find(call => call.type === "references").ids), result.items.map(item => item.id));
  assert.ok(f.calls.filter(call => call.clock).every(call => call.clock === now));
  assert.equal(f.calls.find(call => call.type === "credits").select.contratoSnapshot, undefined);
  assert.doesNotMatch(JSON.stringify(result), /private-request-hash|contratoSnapshot/);
});

test("cada estado financiero y prórrogas activas exportan exactamente todas las páginas visibles", async () => {
  const f = fixture();
  for (const [query, count] of [["", 64], ["financialStatus=EN_MORA", 60], ["financialStatus=AL_DIA", 1],
    ["financialStatus=PAGADO", 2], ["financialStatus=ANULADO", 1], ["status=PRORROGA", 30]]) {
    const result = await f.service.exportCreditPortfolio(new URLSearchParams(`${query}&page=999`), now);
    assert.equal(result.items.length, count, query);
    assert.deepEqual(plain(listComparable(result.items)), plain(await allPages(f.service, query)), query);
  }
  const overdue = await f.service.exportMoraPortfolio(new URLSearchParams(), now);
  assert.equal(overdue.items.length, 60, "la exportación previa conserva su alcance solo mora");
});

test("combina todos los filtros aplicados y conserva selecciones vacías sin ampliar el alcance", async () => {
  const f = fixture();
  const query = "q=CLIENTE%20SINTÉTICO&ally=2&responsible=7&minDays=19&maxDays=19&status=PRORROGA&followUp=2026-10-07&financialStatus=EN_MORA";
  const result = await f.service.exportCreditPortfolio(new URLSearchParams(query), now);
  assert.equal(result.items.length, 30);
  assert.deepEqual(plain(listComparable(result.items)), plain(await allPages(f.service, query)));
  for (const search of ["q=0000061&financialStatus=AL_DIA", "q=0000061&financialStatus=EN_MORA", "ally=99", "responsible=99", "minDays=100", "status=PENDIENTE", "followUp=2026-10-09"]) {
    assert.deepEqual(plain(listComparable((await f.service.exportCreditPortfolio(new URLSearchParams(search), now)).items)), plain(await allPages(f.service, search)), search);
  }
});

test("las colas exportadas respetan grupos, acuerdos vencidos, estado financiero y orden antes de paginar", async () => {
  const f = fixture();
  for (const event of f.events) {
    event.nextFollowUpAt = new Date(event.creditoId <= 30 ? "2026-10-06T19:00:00Z" : event.creditoId < 60 ? "2026-10-06T21:00:00Z" : "2026-10-07T19:00:00Z");
    if (event.creditoId < 30) f.expiredAgreements.add(event.creditoId);
    if (event.creditoId === 31) event.managementStatus = "CERRADO";
  }
  for (const [group, count] of [["overdue", 29], ["today", 28], ["scheduled", 1]]) {
    const query = `followup=${group}`;
    const exported = await f.service.exportCreditPortfolio(new URLSearchParams(query), now);
    assert.equal(exported.items.length, count, group);
    assert.ok(exported.items.every(item => item.estadoCartera === "EN_MORA"));
    assert.deepEqual(plain(listComparable(exported.items)), plain(await allPages(f.service, query)), group);
  }
  assert.equal((await f.service.exportCreditPortfolio(new URLSearchParams("followup=today&financialStatus=AL_DIA"), now)).items.length, 0);
  assert.equal((await f.service.exportCreditPortfolio(new URLSearchParams("followup=today&ally=2"), now)).items.length, 0);
});

test("exportación y listado validan los mismos filtros y grupos; exportar ignora solo la paginación", async () => {
  const f = fixture();
  for (const query of ["q=" + "x".repeat(101), "ally=-1", "responsible=abc", "minDays=1.5", "maxDays=-2", "minDays=20&maxDays=1", "status=DESCONOCIDO", "financialStatus=SEGUIMIENTO", "followUp=2026-02-30", "followup=invalid"]) {
    for (const method of ["exportCreditPortfolio", "listCreditPortfolio"]) {
      await assert.rejects(f.service[method](new URLSearchParams(query), now), error => error.code === "INVALID_FILTER", `${method}: ${query}`);
    }
  }
  await assert.rejects(f.service.listCreditPortfolio(new URLSearchParams("page=0"), now), error => error.code === "INVALID_FILTER");
  assert.equal((await f.service.exportCreditPortfolio(new URLSearchParams("page=0&pageSize=1"), now)).items.length, 64);
});

test("más de 10.000 resultados se rechazan completos y un filtro permite exportar sin truncar", async () => {
  let count = 10000;
  const contacts = [];
  const service = loadApprovalModule("lib/analyst-mora-management.ts", {
    "@/lib/prisma": { default: {
      credito: { findMany: async () => Array.from({ length: count }, (_, i) => ({ id: i + 1, estadoCartera: i < 10000 ? "AL_DIA" : "EN_MORA", diasMora: i < 10000 ? 0 : 30 })) },
      $queryRawUnsafe: async () => [],
    } },
    "@/lib/credit-approval-errors": approvalErrors, "@/lib/analyst-mora-access": {},
    "@/lib/analyst-mora-credit": { moraCreditSelect: {}, moraCreditSummary: row => row,
      readMoraCreditReferencePhones: async ids => { contacts.push(ids); return new Map(); } },
    "@/lib/analyst-mora-schema": { ensureAnalystMoraSchema: async () => {} },
    "@/lib/analyst-mora-types": types, "@/lib/colombia-date": dates,
    "@/lib/analyst-mora-extension": { readActiveMoraExtensions: async () => new Map() },
  });
  assert.equal((await service.exportCreditPortfolio(new URLSearchParams(), now)).items.length, 10000);
  assert.equal(contacts.length, 1);
  count++;
  await assert.rejects(service.exportCreditPortfolio(new URLSearchParams(), now), error => error.status === 413 && error.code === "CREDIT_PORTFOLIO_EXPORT_TOO_LARGE");
  assert.equal(contacts.length, 1, "no consulta referencias si la selección es demasiado grande");
  assert.equal((await service.exportCreditPortfolio(new URLSearchParams("financialStatus=AL_DIA"), now)).items.length, 10000);
  assert.equal((await service.exportCreditPortfolio(new URLSearchParams("followup=today"), now)).items.length, 0, "el límite se aplica a la selección de la cola, no a todos los créditos");
  assert.equal((await service.listCreditPortfolio(new URLSearchParams(), now)).total, 10001);
  assert.equal(contacts.length, 2, "no consulta referencias para una cola vacía ni para el listado ordinario");
});
