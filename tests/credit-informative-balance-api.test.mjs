import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";
import { createJiti } from "jiti";

const root = path.resolve(import.meta.dirname, "..");
const jiti = createJiti(import.meta.url, { alias: { "@": root } });
const dependencies = await Promise.all([
  "credit-factory", "credit-payment-plan", "credit-early-payoff", "mass-credit-financial-components",
  "credit-factory-snapshot", "credit-route-lookup", "roles", "aliados", "credit-client-data-visibility",
  "credit-assigned-seller",
].map(name => jiti.import(`../lib/${name}.ts`)));
const informativeBalances = await jiti.import("../lib/credit-informative-balance.ts");
const realFunctions = Object.assign({}, ...dependencies);
const json = value => JSON.parse(JSON.stringify(value));
const routePath = "app/api/creditos/route.ts";
const names = ["extractFamilyReferences", "readCommercialInstallmentFromSnapshot", "resolveCommercialInstallment",
  "safeIsoDate", "serializeCredit", "redactCreditForNonAdmin", "parseTake", "parseId", "GET"];

function freeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

function record(overrides = {}) {
  return {
    id: 629, folio: "FC-TEST-629", clienteDocumento: "900000629", clienteTipoDocumento: "CC",
    clienteNombre: "CLIENTE LEGACY DE PRUEBA", clientePrimerNombre: "CLIENTE", clientePrimerApellido: "PRUEBA",
    clienteCorreo: "cliente@example.test", clienteTelefono: "3000000629", clienteDireccion: "Dirección de prueba",
    clienteFechaNacimiento: new Date("1990-01-02T00:00:00Z"), clienteFechaExpedicion: new Date("2008-02-03T00:00:00Z"),
    fechaCredito: new Date("2026-09-15T15:00:00Z"), fechaPrimerPago: new Date("2026-10-02T00:00:00Z"),
    fechaProximoPago: null, createdAt: new Date("2026-09-15T15:00:00Z"), updatedAt: new Date("2026-09-15T15:00:00Z"),
    montoCredito: 5824800, saldoBaseFinanciado: 2842400, valorEquipoTotal: 2842400, cuotaInicial: 0,
    valorCuota: 121350, plazoMeses: 48, frecuenciaPago: "QUINCENAL", valorFianza: 0, valorInteres: 0,
    tasaInteresEa: 0, fianzaPorcentaje: 0, estado: "ACTIVO", referenciaPago: "REF-629",
    pazYSalvoEmitidoAt: null, planCapitalVigente: null, amortizacion: null,
    contratoSnapshot: { equipo: { plataforma: "ANDROID" }, cliente: { estadoCivil: "SOLTERO", estrato: "2" } },
    usuario: { id: 7, nombre: "Usuario de prueba", usuario: "fixture-login" },
    vendedor: { id: 23, nombre: "Vendedor de prueba", documento: "900000023" },
    sede: { id: 14, nombre: "Sede de prueba", aliadoId: 4 },
    ...overrides,
  };
}

function harness({ role = "ADMIN", central = true, authenticated = true, item = record(), paid = 606750 } = {}) {
  const calls = { queries: [], imports: [], informative: [], writes: 0 };
  const session = authenticated ? { id: 7, rolNombre: role === "SUPERVISOR" ? "VENDEDOR" : role,
    aliadoAccesoCodigo: central ? "FINSERPAY" : "ALLY", aliadoAccesoId: 4, sedeId: 14 } : null;
  const paymentMap = new Map([[item.id, { totalAbonado: paid, abonosCount: paid > 0 ? 5 : 0,
    ultimoAbonoAt: paid > 0 ? new Date("2026-12-04T15:00:00Z") : null }]]);
  for (const aggregate of paymentMap.values()) freeze(aggregate);
  const source = ts.createSourceFile(routePath, readFileSync(path.join(root, routePath), "utf8"), ts.ScriptTarget.Latest, true);
  const declarations = names.map(name => {
    const node = source.statements.find(value => ts.isFunctionDeclaration(value) && value.name?.text === name);
    assert.ok(node, `Missing handler function: ${name}`);
    return node.getText(source).replace(/^export\s+/, "");
  });
  const code = ts.transpileModule(`${declarations.join("\n")}\nexports.result = { ${names.join(",")} };`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  const forbiddenWrite = () => { calls.writes++; assert.fail("GET cannot write credits or payments"); };
  runInNewContext(code, {
    exports, console, URL, Map, Set, Date, Request, Response, ...realFunctions,
    NextResponse: { json: (body, options) => Response.json(body, options) },
    getSessionUser: async () => session,
    getSellerSessionUser: async () => ({ id: 23, sedeId: 14, tipoPerfil: role }),
    buildPaymentSummaryMap: async () => paymentMap, getCreditDisplayNumbers: async () => new Map(),
    withCreditDisplayNumber: value => ({ ...value, numeroCreditoVisible: value.folio }),
    creditListInclude: {}, creditListOmit: {},
    prisma: { credito: {
      findMany: async query => { calls.queries.push(json(query.where)); return [item]; },
      create: forbiddenWrite, update: forbiddenWrite, updateMany: forbiddenWrite, delete: forbiddenWrite,
    }, creditoAbono: { create: forbiddenWrite, update: forbiddenWrite, delete: forbiddenWrite } },
    require: name => {
      calls.imports.push(name);
      assert.equal(name, "@/lib/credit-informative-balance", "Do not load live providers or databases");
      return { resolveCreditInformativeBalance: input => {
        calls.informative.push(json(input));
        return informativeBalances.resolveCreditInformativeBalance(input);
      } };
    },
  }, { filename: routePath });
  return { ...exports.result, calls, paymentMap, item };
}

test("GET central añade el desglose legacy separado y conserva serialización, cuota y liquidación operativas", async () => {
  const item = freeze(record());
  const before = json(item);
  const f = harness({ item });
  const paymentsBefore = json([...f.paymentMap]);
  const original = json({ ...f.serializeCredit(item, f.paymentMap), numeroCreditoVisible: item.folio, numeroSadmin: null });
  assert(!("desgloseInformativo" in original), "El serializador operativo no contiene estimaciones");
  const response = await f.GET(new Request("https://fixture.test/api/creditos?id=629"));
  assert.equal(response.status, 200);
  const body = await response.json();
  const { desgloseInformativo, ...serialized } = body.items[0];
  assert.deepEqual(serialized, original);
  assert.equal(body.scope, "global");
  assert.equal(desgloseInformativo.source, "RECONSTRUIDO");
  assert.equal(desgloseInformativo.estimated, false);
  assert.deepEqual(desgloseInformativo.balances, {
    saldoCapital: 2546316.67, saldoFianza: 1909737.50, saldoIntereses: 725328.87, saldoSeguro: 36666.96,
  });
  assert.equal(Object.values(desgloseInformativo.balances).reduce((sum, value) => sum + Math.round(value * 100), 0),
    Math.round(serialized.saldoPendiente * 100));
  assert.equal(serialized.saldoPendiente, 5218050);
  assert.equal(serialized.montoCredito, 5824800);
  assert.equal(serialized.valorCuota, 121350);
  assert.equal(serialized.valorFianza, 0);
  assert.equal(serialized.valorInteres, 0);
  assert.deepEqual(desgloseInformativo.ratesReference, { tasaInteresEa: 29.24, fianzaTotalPorcentaje: 75, seguroCuotaPorcentaje: 0.03 });
  assert.match(desgloseInformativo.note, /informativ[ao]/i);
  assert.deepEqual(f.calls.imports, ["@/lib/credit-informative-balance"]);
  assert.equal(f.calls.writes, 0);
  assert.deepEqual(json(item), before);
  assert.deepEqual(json([...f.paymentMap]), paymentsBefore);
});

test("GET central separa cargos agrupados de importación sin reescribir el interés legado ni los pagos", async () => {
  const item = freeze(record({ valorInteres: 2_982_400, contratoSnapshot: {
    origen: { tipo: "IMPORTACION_MASIVA", sinFirmaDigital: true },
    financiero: { cuotaInicial: 0, saldoBaseFinanciado: 2_842_400, montoCredito: 5_824_800,
      cargosIncorporados: 2_982_400, valorCuota: 121_350, plazo: 48, frecuenciaPago: "QUINCENAL" },
  } }));
  const before = json(item);
  const f = harness({ item });
  const paymentsBefore = json([...f.paymentMap]);
  const original = json({ ...f.serializeCredit(item, f.paymentMap), numeroCreditoVisible: item.folio, numeroSadmin: null });
  const response = await f.GET(new Request("https://fixture.test/api/creditos?id=629"));
  assert.equal(response.status, 200);
  const { items: [{ desgloseInformativo, ...serialized }] } = await response.json();
  assert.deepEqual(serialized, original);
  assert.equal(desgloseInformativo.source, "RECONSTRUIDO");
  assert.deepEqual(desgloseInformativo.balances, {
    saldoCapital: 2546316.67, saldoFianza: 1909737.50, saldoIntereses: 725328.87, saldoSeguro: 36666.96,
  });
  assert.match(desgloseInformativo.note, /cargos.*agrupados/i);
  assert.equal(serialized.valorInteres, 2_982_400, "el importe legado persistido sigue intacto");
  assert.equal(serialized.saldoPendiente, 5_218_050);
  assert.equal(serialized.valorCuota, 121_350);
  assert.equal(f.calls.writes, 0);
  assert.deepEqual(json(item), before);
  assert.deepEqual(json([...f.paymentMap]), paymentsBefore);
  const allied = harness({ item, central: false });
  const alliedResponse = await allied.GET(new Request("https://fixture.test/api/creditos?id=629"));
  const { items: [alliedResult] } = await alliedResponse.json();
  assert(!("desgloseInformativo" in alliedResult));
  assert.equal(alliedResult.valorInteres, 2_982_400);
  assert.deepEqual(allied.calls.imports, []);
  assert.equal(allied.calls.writes, 0);
  for (const field of ["tasaInteresEa", "fianzaPorcentaje"]) {
    const priced = freeze({ ...item, [field]: 0.001 });
    const guarded = harness({ item: priced });
    const guardedResponse = await guarded.GET(new Request("https://fixture.test/api/creditos?id=629"));
    const { items: [guardedResult] } = await guardedResponse.json();
    assert.equal(guarded.calls.informative[0][field], 0.001, `se entrega la tasa directa ${field} sin redondear`);
    assert.equal(guardedResult.desgloseInformativo.source, "REQUIERE_CONCILIACION");
    assert.equal(guarded.calls.writes, 0);
  }
});

for (const role of ["ADMIN", "VENDEDOR", "SUPERVISOR"]) {
  test(`GET ${role} no central omite metadata informativa incluso si la URL la solicita`, async () => {
    const item = freeze(record());
    const before = json(item);
    const f = harness({ role, central: false, item });
    const response = await f.GET(new Request("https://fixture.test/api/creditos?id=629&adminCentral=true&desgloseInformativo=1"));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert(!("desgloseInformativo" in body.items[0]));
    assert.deepEqual(f.calls.imports, [], "El helper informativo ni siquiera se importa fuera del administrador central");
    assert.equal(body.items[0].saldoPendiente, 5218050);
    assert.equal(body.items[0].montoCredito, 5824800);
    assert.equal(body.items[0].valorCuota, 121350);
    assert.equal(body.items[0].valorFianza, 0);
    assert.equal(body.items[0].valorInteres, 0);
    assert.equal(f.calls.writes, 0);
    if (role === "VENDEDOR") assert.deepEqual(f.calls.queries[0].AND[0], { sedeId: 14, vendedorId: 23 });
    else assert.deepEqual(f.calls.queries[0].AND[0], { sede: { aliadoId: 4 } });
    assert.deepEqual(json(item), before);
  });
}

test("GET central marca el capital desconocido como estimado sin alterar la deuda ni el resumen contractual", async () => {
  const item = freeze(record({ saldoBaseFinanciado: 0, valorEquipoTotal: 0 }));
  const f = harness({ item });
  const before = json(item);
  const original = json(f.serializeCredit(item, f.paymentMap));
  const response = await f.GET(new Request("https://fixture.test/api/creditos?id=629"));
  assert.equal(response.status, 200);
  const { items: [result] } = await response.json();
  assert.equal(result.desgloseInformativo.source, "ESTIMADO");
  assert.equal(result.desgloseInformativo.estimated, true);
  assert.match(result.desgloseInformativo.note, /capital estimado/i);
  assert.equal(Object.values(result.desgloseInformativo.balances).reduce((sum, value) => sum + Math.round(value * 100), 0), 521805000);
  for (const key of ["saldoBaseFinanciado", "valorEquipoTotal", "montoCredito", "saldoPendiente", "valorCuota", "resumenFabrica", "liquidacionAnticipada"]) {
    assert.deepEqual(result[key], original[key], key);
  }
  assert.deepEqual(json(item), before);
  assert.equal(f.calls.writes, 0);
});

for (const state of ["ANULADO", "ANULADA", "CANCELADO", "CANCELADA"]) {
  test(`GET central ${state} omite el desglose y conserva los importes registrados sin ejecutar reconstrucciones`, async () => {
    const item = freeze(record({ estado: state, pazYSalvoEmitidoAt: null }));
    const before = json(item);
    const f = harness({ item });
    const paymentsBefore = json([...f.paymentMap]);
    const original = json({ ...f.serializeCredit(item, f.paymentMap), numeroCreditoVisible: item.folio, numeroSadmin: null });
    const response = await f.GET(new Request("https://fixture.test/api/creditos?id=629"));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.scope, "global");
    assert(!("desgloseInformativo" in body.items[0]));
    assert.deepEqual(body.items[0], original,
      "La exclusión informativa no corrige importes, resumen contractual ni liquidación operativa");
    assert.deepEqual(f.calls.informative, [], "No se intenta reconstruir un crédito anulado o cancelado");
    assert.equal(item.montoCredito, 5824800, "El caso conserva un monto positivo sin paz y salvo");
    assert.equal(f.calls.writes, 0);
    assert.deepEqual(json(item), before);
    assert.deepEqual(json([...f.paymentMap]), paymentsBefore);
  });
}

test("GET no autenticado no consulta créditos ni carga cálculos informativos", async () => {
  const f = harness({ authenticated: false });
  const response = await f.GET(new Request("https://fixture.test/api/creditos?id=629"));
  assert.equal(response.status, 401);
  assert.deepEqual(f.calls.queries, []);
  assert.deepEqual(f.calls.imports, []);
  assert.equal(f.calls.writes, 0);
});
