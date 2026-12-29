import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import ts from "typescript";
import { PGlite } from "@electric-sql/pglite";
import { randomUUID } from "node:crypto";

const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);
const jiti = createJiti(import.meta.url, { alias: { "@": projectRoot } });
const carteraAccess = await jiti.import("../lib/cartera-access.ts");
const carteraExport = await jiti.import("../lib/cartera-export.ts");
const carteraDueDays = await jiti.import("../lib/cartera-due-days.ts");
const displayNumber = await jiti.import("../lib/credit-display-number.ts");
const paymentPlan = await jiti.import("../lib/credit-payment-plan.ts");
const informativeBalance = await jiti.import("../lib/credit-informative-balance.ts");
const outstandingBalance = await jiti.import("../lib/credit-outstanding-balance.ts");
const creditFactory = await jiti.import("../lib/credit-factory.ts");
const allyPayments = await jiti.import("../lib/ally-payments-core.ts");
const roles = await jiti.import("../lib/roles.ts");
const allies = await jiti.import("../lib/aliados.ts");
const colombiaDates = await jiti.import("../lib/colombia-date.ts");
const EXTENSION_HEADER = "Prórroga activa";
const REFERENCE_RATE_HEADERS = ["Interés E.A. de referencia (%)", "Fianza total de referencia (%)", "Seguro por cuota de referencia (%)"];
const COMMITTED_BALANCE_HEADERS = ["Capital comprometido", "Intereses comprometidos", "Fianza comprometida", "Seguro comprometido"];

function loadRoute(dependencies, routePath = "app/api/dashboard/cartera/export/route.ts", clock = Date) {
  const source = readFileSync(path.join(projectRoot, routePath), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const loaded = { exports: {} };

  runInNewContext(
    outputText,
    {
      exports: loaded.exports,
      module: loaded,
      console,
      Date: clock,
      Intl,
      Request,
      Response,
      URL,
      require(name) {
        assert.ok(name in dependencies, `Dependencia inesperada: ${name}`);
        return dependencies[name];
      },
    },
    { filename: routePath }
  );

  return loaded.exports;
}

function creditFixture(id, estado, changes = {}) {
  return {
    id,
    folio: `CARTERA-${id}`,
    clienteNombre: `CLIENTE_${estado}_${id}`,
    clienteDocumento: `10000000${id}`,
    clienteTelefono: `30000000${id}`,
    clienteDireccion: "Calle de prueba",
    clienteFechaNacimiento: new Date("1990-01-02T00:00:00.000Z"),
    clienteCorreo: `cliente${id}@example.test`,
    clienteGenero: "OTRO",
    imei: `0000000000000${id}`,
    referenciaEquipo: `EQUIPO-${id}`,
    equipoMarca: "MARCA",
    equipoModelo: "MODELO",
    valorEquipoTotal: 1_200_000,
    saldoBaseFinanciado: 1_000_000,
    montoCredito: 1_100_000,
    cuotaInicial: 200_000,
    plazoMeses: 12,
    frecuenciaPago: "MENSUAL",
    tasaInteresEa: 10,
    valorInteres: 100_000,
    fianzaPorcentaje: 10,
    valorFianza: 100_000,
    valorCuota: 100_000,
    fechaCredito: new Date("2026-09-01T15:00:00.000Z"),
    fechaPrimerPago: new Date("2026-10-01T15:00:00.000Z"),
    fechaProximoPago: new Date("2026-10-01T15:00:00.000Z"),
    estado,
    pazYSalvoEmitidoAt: null,
    contratoSnapshot: null,
    amortizacion: null,
    abonos: [],
    sede: {
      nombre: "SEDE PRUEBA",
      aliado: { nombre: "ALIADO PRUEBA" },
    },
    ...changes,
  };
}

function workbookRows(html) {
  const tbody = html.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1] || "";
  return [...tbody.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(
    (match) => match[1]
  );
}

function workbookHeaders(html) {
  return [...html.matchAll(/<th>([\s\S]*?)<\/th>/g)].map(match => match[1]);
}

function rowCells(row) {
  return [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(match => match[1]);
}

function actualPlanRoute({ credits = [], central = true, now = "2026-11-14T04:30:00.000Z",
  readCarteraActiveExtensionIds = async candidates => new Set(candidates.some(credit => credit.id === 101) ? [101] : []) } = {}) {
  const calls = { queries: [], plans: [], extensions: [], informative: [], baseline: [], currentInstants: 0 };
  class ExportDate extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); if (!args.length) calls.currentInstants++; }
    static now() { return Date.parse(now); }
  }
  const route = loadRoute({
    "next/server": { NextResponse: Response },
    "@/lib/cartera-due-days": carteraDueDays,
    "@/lib/credit-payment-plan": { buildCreditPaymentPlan(input) { calls.plans.push(input); return paymentPlan.buildCreditPaymentPlan(input); } },
    "@/lib/credit-informative-balance": { CREDIT_INFORMATIVE_REFERENCE_RATES: informativeBalance.CREDIT_INFORMATIVE_REFERENCE_RATES,
      resolveCreditInformativeBalance(input) {
      const value = informativeBalance.resolveCreditInformativeBalance(input);
      calls.informative.push({ input, value });
      return value;
    } },
    "@/lib/credit-outstanding-balance": { splitOutstandingBalance(input) {
      const value = outstandingBalance.splitOutstandingBalance(input);
      calls.baseline.push({ input, value });
      return value;
    } },
    "@/lib/credit-abono-audit": { ensureCreditAbonoAuditColumns: async () => {} },
    "@/lib/credit-factory": creditFactory,
    "@/lib/ally-payments-core": allyPayments,
    "@/lib/auth": { getSessionUser: async () => ({ id: 8, rolNombre: "ADMIN", aliadoAccesoId: 7,
      aliadoAccesoCodigo: central ? "FINSERPAY" : "ALIADO" }) },
    "@/lib/aliados": allies,
    "@/lib/cartera-export": carteraExport,
    "@/lib/cartera-access": carteraAccess,
    "@/lib/credit-display-number": displayNumber,
    "@/lib/credit-display-number-server": { getCreditDisplayNumbers: async () => new Map(), withCreditDisplayNumber: credit => credit },
    "@/lib/cartera-active-extensions": { readCarteraActiveExtensionIds: async (candidates, today) => {
      calls.extensions.push({ candidates: Array.from(candidates), today }); return readCarteraActiveExtensionIds(candidates, today);
    } },
    "@/lib/roles": roles,
    "@/lib/prisma": { default: { credito: { findMany: async query => {
      calls.queries.push(query);
      // Emulate the actual Prisma payment predicate instead of prefiltering the
      // fixture: an annulment must stop contributing to the real payment plan.
      const condition = query.select.abonos.where.estado;
      return credits.filter(credit => credit.sede.aliadoId == null || query.where.sede == null ||
        credit.sede.aliadoId === query.where.sede.aliadoId).map(credit => ({
        ...Object.fromEntries(Object.keys(query.select).map(key => [key, credit[key]])),
        abonos: credit.abonos.filter(payment =>
        (condition.not === undefined || payment.estado !== condition.not) &&
        (!condition.notIn || !condition.notIn.includes(payment.estado))) }));
    } } } },
  }, "app/api/dashboard/cartera/export/route.ts", ExportDate);
  return { calls, async get(scope = "mora", params = "") {
    const response = await route.GET(new Request(`https://finserpay.test/api/dashboard/cartera/export?scope=${scope}&aliadoId=99&adminCentral=true${params}`));
    const html = await response.text();
    assert.equal(response.status, 200);
    return { response, html, headers: workbookHeaders(html), rows: workbookRows(html) };
  } };
}

function weeklyCredit(id, changes = {}) {
  return creditFixture(id, "ACTIVO", {
    montoCredito: 600.24, valorCuota: 100.04, plazoMeses: 6, frecuenciaPago: "SEMANAL",
    fechaPrimerPago: new Date("2026-10-16T00:00:00.000Z"), fechaProximoPago: null,
    cuotaInicial: 0, saldoBaseFinanciado: 600.24, valorEquipoTotal: 600.24, valorFianza: 0, valorInteres: 0,
    abonos: [{ valor: 150.06, estado: "ACTIVO", metodoPago: "EFECTIVO", fechaAbono: new Date("2026-10-20T15:00:00Z") }],
    ...changes,
  });
}

async function extensionSqlFixture(t) {
  const database = new PGlite();
  t.after(() => database.close());
  await database.exec(`CREATE TABLE "CreditMoraExceptionRequest" (
    "id" UUID PRIMARY KEY, "creditoId" INTEGER, "type" TEXT, "status" TEXT, "source" TEXT,
    "expiresOn" DATE, "reason" TEXT, "decidedAt" TIMESTAMPTZ, "decidedByName" TEXT,
    "installmentNumber" INTEGER, "installmentDueDate" DATE, "promiseAmount" NUMERIC,
    "promiseDate" DATE, "updatedAt" TIMESTAMPTZ);
    CREATE TABLE "CreditoAbono" ("creditoId" INTEGER, "valor" NUMERIC, "estado" TEXT, "fechaAbono" TIMESTAMP);
    CREATE TABLE "ExcepcionBloqueoMora" ("documento" TEXT, "activa" BOOLEAN, "fechaFin" TIMESTAMP);`);
  const reads = [];
  const exemptions = loadRoute({ "@/lib/prisma": { default: {} } }, "lib/mora-block-exemptions.ts");
  const extensions = loadRoute({
    "server-only": {},
    "@/lib/prisma": { default: { $queryRawUnsafe: async (sql, ...values) => {
      reads.push({ sql, values });
      return (await database.query(sql, values)).rows;
    } } },
    "@/lib/colombia-date": colombiaDates,
    "@/lib/mora-block-exemptions": exemptions,
    "@/lib/mora-block-protection": { ensureMoraBlockProtectionTables: async () => {} },
  }, "lib/cartera-active-extensions.ts");
  async function add(creditoId, patch = {}) {
    const row = { type: "PRORROGA", status: "APPROVED", source: "ANALYST_REQUEST", expiresOn: "2026-11-16",
      promiseAmount: 200, promiseDate: "2026-11-16", ...patch };
    await database.query(`INSERT INTO "CreditMoraExceptionRequest"
      ("id","creditoId","type","status","source","expiresOn","reason","decidedAt","decidedByName",
       "installmentNumber","installmentDueDate","promiseAmount","promiseDate","updatedAt")
      VALUES($1,$2,$3,$4,$5,$6,'Dato sintético',$7,'Responsable sintético',1,'2026-11-13',$8,$9,$7)`,
    [randomUUID(), creditoId, row.type, row.status, row.source, row.expiresOn,
      row.status === "PENDING" ? null : "2026-11-16T15:00:00Z", row.promiseAmount, row.promiseDate]);
  }
  return { database, reads, add, readCarteraActiveExtensionIds: extensions.readCarteraActiveExtensionIds };
}

test("ambos Excel incluyen excepciones y prórrogas vigentes con el mismo corte Bogotá sin excluir filas", async t => {
  const sql = await extensionSqlFixture(t);
  const requests = [
    [101, {}], [102, { expiresOn: "2026-11-15" }], [103, { status: "CANCELLED" }],
    [104, { status: "PENDING" }], [105, { status: "REJECTED" }], [106, { status: "REPLACED" }],
    [107, { status: "EXPIRED" }], [108, { type: "EXCEPCION" }], [109, {}],
    [110, { source: "CENTRAL_DIRECT", expiresOn: null, promiseAmount: null, promiseDate: null }],
    [111, { source: "CENTRAL_DIRECT", expiresOn: "2026-12-01", promiseAmount: null, promiseDate: null }],
    [114, {}], [115, {}], [116, {}],
    [118, { source: "SYSTEM_DIANA_REQUEST", expiresOn: "2026-11-17", promiseAmount: null, promiseDate: null }],
    [119, { expiresOn: "2026-11-17", promiseDate: "2026-11-17" }], [120, {}],
    [161, { type: "EXCEPCION", expiresOn: "2026-11-21" }],
  ];
  for (const [id, patch] of requests) await sql.add(id, patch);
  await sql.database.exec(`INSERT INTO "CreditoAbono" VALUES
    (109,200,'ACTIVO','2026-11-16 19:00:00'),
    (119,100,'ACTIVO','2026-11-16 19:00:00'),
    (119,200,'ANULADO','2026-11-16 20:00:00'),
    (119,200,'ACTIVO','2026-11-15 19:00:00'),
    (119,200,'ACTIVO','2026-11-17 06:00:00');
    INSERT INTO "ExcepcionBloqueoMora" VALUES
      ('10000000112',TRUE,NULL),
      ('10000000121',TRUE,'2026-11-17 04:59:59.998'),
      ('10000000122',FALSE,NULL),
      ('10000000123',TRUE,'2026-11-17 05:00:00.000'),
      ('10000000125',TRUE,'2026-11-17 05:00:00.001'),
      ('',TRUE,NULL);`);
  const credits = Array.from({ length: 61 }, (_, index) => weeklyCredit(101 + index, {
    abonos: [], contratoSnapshot: { equipo: { plataforma: index === 14 ? "ANDROID" : "IPHONE" } },
  }));
  const byId = new Map(credits.map(credit => [credit.id, credit]));
  byId.get(109).abonos = [{ valor: 200, estado: "ACTIVO", fechaAbono: new Date("2026-11-16T19:00:00Z") }];
  byId.get(119).abonos = [{ valor: 100, estado: "ACTIVO", fechaAbono: new Date("2026-11-16T19:00:00Z") }];
  byId.get(114).pazYSalvoEmitidoAt = new Date("2026-11-16T19:00:00Z");
  byId.get(114).estado = "PAZ_Y_SALVO";
  byId.get(116).estado = "CANCELADO";
  byId.get(120).estado = "ANULADO";
  byId.get(117).clienteDocumento = byId.get(101).clienteDocumento;
  byId.get(124).clienteDocumento = " 10.000.000.112 ";
  byId.get(126).clienteDocumento = null;
  const ledgerBefore = (await sql.database.query('SELECT * FROM "CreditMoraExceptionRequest" ORDER BY "creditoId"')).rows;
  const legacyBefore = (await sql.database.query('SELECT * FROM "ExcepcionBloqueoMora" ORDER BY "documento"')).rows;
  const financialBefore = JSON.stringify(credits);
  for (const now of ["2026-11-17T04:59:59.999Z", "2026-11-17T05:00:00.000Z", "2026-11-17T05:00:00.001Z"]) {
    for (const scope of ["cartera", "mora"]) {
      const readCount = sql.reads.length;
      const f = actualPlanRoute({ credits, now, readCarteraActiveExtensionIds: sql.readCarteraActiveExtensionIds });
      const result = await f.get(scope, "&plataforma=IPHONE");
      assert.equal(result.rows.length, scope === "cartera" ? 58 : 57,
        "La descarga incluye todas las filas autorizadas, también después de las páginas de 25");
      assert.equal(result.headers.filter(header => header === EXTENSION_HEADER).length, 1);
      assert.equal(f.calls.currentInstants, 1);
      assert.equal(f.calls.extensions.length, 1);
      assert.equal(sql.reads.length, readCount + 1, "Una consulta SQL real de excepciones y prórrogas por descarga");
      assert.ok(f.calls.plans.every(plan => plan.today === f.calls.extensions[0].today));
      assert.deepEqual(f.calls.extensions[0].candidates.map(credit => credit.id).sort((a, b) => a - b),
        credits.filter(credit => ![114, 115, 116, 120].includes(credit.id)).map(credit => credit.id));
      assert.deepEqual(JSON.parse(JSON.stringify(f.calls.extensions[0].candidates)),
        credits.filter(credit => ![114, 115, 116, 120].includes(credit.id))
          .map(({ id, clienteDocumento }) => ({ id, clienteDocumento })),
        "Se cruzan los IDs y documentos de los mismos créditos visibles sin consultar otros clientes");
      const activeIds = new Set([110, 111, 112, 118, 119, 124, 125, 161,
        ...(now.endsWith("59.999Z") ? [101, 108, 109] : []),
        ...(!now.endsWith("00.001Z") ? [123] : [])]);
      for (const row of result.rows) {
        const cells = rowCells(row);
        assert.equal(cells.length, result.headers.length);
        const id = Number(cells[result.headers.indexOf("Folio original")].replace("CARTERA-", ""));
        assert.equal(cells.at(-1), activeIds.has(id) ? "SI" : "NO", `Crédito ${id}, ${scope}, ${now}`);
      }
      assert.equal(result.rows.filter(row => rowCells(row).at(-1) === "SI").length, activeIds.size,
        "Todas las excepciones y prórrogas simultáneas quedan señaladas, incluida la última fila");
      if (scope === "cartera") assert.equal(rowCells(result.rows.find(row => row.includes("CARTERA-114"))).at(-1), "NO");
      assert.equal(sql.reads.at(-1).values[1], now.endsWith("59.999Z") ? "2026-11-16" : "2026-11-17");
      assert.equal(sql.reads.at(-1).values[2], now, "Las excepciones antiguas conservan su instante UTC exacto de vencimiento");
    }
  }
  assert.ok(sql.reads.every(read => read.sql.startsWith("SELECT")), "Consultar no cambia aprobaciones ni pagos");
  assert.deepEqual((await sql.database.query('SELECT * FROM "CreditMoraExceptionRequest" ORDER BY "creditoId"')).rows, ledgerBefore);
  assert.deepEqual((await sql.database.query('SELECT * FROM "ExcepcionBloqueoMora" ORDER BY "documento"')).rows, legacyBefore);
  assert.equal(JSON.stringify(credits), financialBefore);
});

test("Excel general muestra SI para prórroga anticipada el 16 de noviembre con primera cuota futura del 17", async t => {
  const sql = await extensionSqlFixture(t);
  await sql.add(101, { expiresOn: "2026-11-21", promiseDate: "2026-11-21" });
  const credits = [weeklyCredit(101, {
    fechaPrimerPago: new Date("2026-11-17T00:00:00Z"),
    fechaProximoPago: new Date("2026-11-17T00:00:00Z"), abonos: [],
  })];
  const options = { credits, now: "2026-11-16T20:00:00Z", readCarteraActiveExtensionIds: sql.readCarteraActiveExtensionIds };
  const general = actualPlanRoute(options);
  const result = await general.get("cartera");
  assert.equal(result.rows.length, 1);
  const cells = rowCells(result.rows[0]);
  assert.equal(cells[result.headers.indexOf("Fecha proxima cuota a pagar")], "2026-11-17");
  assert.equal(cells[result.headers.indexOf("Dias vencidos")], "-1", "Conserva el cálculo existente para la cuota de mañana");
  assert.equal(cells[result.headers.indexOf(EXTENSION_HEADER)], "SI");
  assert.deepEqual(general.calls.extensions[0].candidates.map(credit => credit.id), [101]);
  assert.equal(sql.reads.length, 1, "El SI proviene de la consulta real de la prórroga aprobada");
  assert.equal(sql.reads[0].values[1], "2026-11-16");

  const mora = actualPlanRoute(options);
  const overdue = await mora.get("mora");
  assert.equal(overdue.rows.length, 0, "Una prórroga activa no convierte una cuota futura en mora");
  assert.equal(overdue.headers.at(-1), EXTENSION_HEADER);
  assert.deepEqual(mora.calls.extensions[0].candidates, []);
  assert.equal(sql.reads.length, 1, "No se consultan autorizaciones de filas fuera del alcance de mora");
});

function assertOverdueCells(result, row, { count, amount, prorroga = "NO" }) {
  const cells = [...row.matchAll(/<td([^>]*)>([\s\S]*?)<\/td>/g)].map(match => ({ attrs: match[1], value: match[2] }));
  assert.equal(cells.length, result.headers.length);
  const countIndex = result.headers.indexOf("Cuotas en mora");
  const amountIndex = result.headers.indexOf("Valor de cuotas en mora");
  assert.ok(countIndex > 0);
  assert.equal(result.headers[countIndex - 1], "Cuotas pendientes");
  assert.equal(amountIndex, countIndex + 1);
  assert.equal(result.headers[amountIndex + 1], "Valor cuota");
  assert.equal(cells[countIndex].value, String(count));
  assert.match(cells[countIndex].attrs, /mso-number-format:"0"/);
  assert.equal(cells[amountIndex].value, amount.toFixed(2));
  assert.ok(cells[amountIndex].attrs.includes(`x:num="${amount.toFixed(2)}"`), "Excel recibe un número exacto, no moneda escrita como texto");
  assert.match(result.html, /xmlns:x="urn:schemas-microsoft-com:office:excel"/);
  assert.match(cells[amountIndex].attrs, /mso-number-format:.*0\.00/);
  assert.doesNotMatch(cells[amountIndex].attrs, /\\@/);
  assert.equal(result.headers.at(-1), EXTENSION_HEADER);
  assert.equal(cells.at(-1).value, prorroga);
}

test("Excel mora calcula cuotas vencidas parcialmente pagadas sin incluir hoy, futuras, pagadas o canceladas", async () => {
  const credits = [
    weeklyCredit(101),
    weeklyCredit(102, { abonos: [] }),
    weeklyCredit(103, { fechaPrimerPago: new Date("2026-11-13T00:00:00Z"), abonos: [] }),
    weeklyCredit(104, { fechaPrimerPago: new Date("2026-11-20T00:00:00Z"), abonos: [] }),
    weeklyCredit(105, { abonos: [{ valor: 600.24, estado: "ACTIVO", fechaAbono: new Date("2026-10-20T15:00:00Z") }] }),
    weeklyCredit(106, { pazYSalvoEmitidoAt: new Date("2026-10-20T15:00:00Z"), abonos: [] }),
    ...["CANCELADO", "ANULADO", "CANCELADA", "ANULADA"].map((estado, index) => weeklyCredit(107 + index, { estado, abonos: [] })),
    weeklyCredit(111, { montoCredito: 0, valorCuota: 0, abonos: [] }),
  ];
  for (const central of [true, false]) {
    const f = actualPlanRoute({ credits, central });
    const result = await f.get();
    assert.equal(result.rows.length, 2);
    assertOverdueCells(result, result.rows.find(row => row.includes("CARTERA-101")), { count: 3, amount: 250.10, prorroga: "SI" });
    const unpaid = result.rows.find(row => row.includes("CARTERA-102"));
    assertOverdueCells(result, unpaid, { count: 4, amount: 400.16 });
    assert.equal(rowCells(unpaid)[result.headers.indexOf("Cuotas pagadas")], "0");
    assert.equal(f.calls.currentInstants, 1, "La descarga captura una sola fecha efectiva");
    assert.equal(f.calls.extensions.length, 1);
    assert.ok(f.calls.plans.every(input => input.today === f.calls.extensions[0].today));
    assert.equal(f.calls.queries[0].select.abonos.where.estado.not, "ANULADO");
    assert.doesNotMatch(Object.keys(f.calls.queries[0].select).join(" "), /DataUrl|equalityPayload/);
    assert.equal(f.calls.queries[0].where.sede.aliadoId, central ? 99 : 7);
    for (const label of [...REFERENCE_RATE_HEADERS, "Total cuota × plazo (informativo)", "Saldo obligacion", "Saldo fianza", "Saldo intereses", "Saldo seguro"]) {
      assert.equal(result.headers.includes(label), central, `${label} sigue reservado`);
    }
    const general = await f.get("cartera");
    assert.equal(general.headers.includes("Cuotas en mora"), false);
    assert.equal(general.headers.includes("Valor de cuotas en mora"), false);
    assert.equal(general.headers.filter(header => header === EXTENSION_HEADER).length, 1);
    assert.equal(rowCells(general.rows.find(row => row.includes("CARTERA-101"))).at(-1), "SI");
    assert.equal(rowCells(general.rows.find(row => row.includes("CARTERA-105"))).at(-1), "NO");
    assert.ok(general.rows.some(row => row.includes("CARTERA-105")), "El reporte general conserva pagados");
    for (const row of general.rows) assert.equal(rowCells(row).length, general.headers.length);
  }
});

test("Excel mora usa el saldo vigente tras anular un pago y respeta la próxima cuota reprogramada", async () => {
  const original = weeklyCredit(101);
  const reversed = weeklyCredit(102, { abonos: original.abonos.map(payment => ({ ...payment, estado: "ANULADO" })) });
  const moved = weeklyCredit(103, { fechaProximoPago: new Date("2026-12-17T00:00:00Z") });
  const f = actualPlanRoute({ credits: [original, reversed, moved], central: false });
  const result = await f.get();
  assert.equal(result.rows.length, 3);
  assertOverdueCells(result, result.rows.find(row => row.includes("CARTERA-101")), { count: 3, amount: 250.10, prorroga: "SI" });
  assertOverdueCells(result, result.rows.find(row => row.includes("CARTERA-102")), { count: 4, amount: 400.16 });
  assertOverdueCells(result, result.rows.find(row => row.includes("CARTERA-103")), { count: 2, amount: 200.08 });
  assert.equal(f.calls.plans[1].abonos.length, 0, "El abono anulado no se entrega al motor");
  assert.equal(reversed.abonos[0].estado, "ANULADO", "Consultar no modifica el abono");
});

test("el vencimiento de hoy entra a Excel mora sólo al comenzar el siguiente día de Bogotá", async () => {
  const credits = [weeklyCredit(101, { fechaPrimerPago: new Date("2026-11-13T00:00:00Z"), abonos: [] })];
  const before = await actualPlanRoute({ credits, now: "2026-11-14T04:59:59.999Z" }).get();
  assert.equal(before.rows.length, 0);
  assert.ok(before.headers.includes("Cuotas en mora"));
  assert.ok(before.headers.includes("Valor de cuotas en mora"));
  const after = await actualPlanRoute({ credits, now: "2026-11-14T05:00:00.000Z" }).get();
  assert.equal(after.rows.length, 1);
  assertOverdueCells(after, after.rows[0], { count: 1, amount: 100.04, prorroga: "SI" });
});

test("descargas sin mora conservan encabezados y no inventan filas de cero", async () => {
  const almostPaid = weeklyCredit(101, { montoCredito: 100.04, valorCuota: 100.04, plazoMeses: 1,
    abonos: [{ valor: 99.54, estado: "ACTIVO", fechaAbono: new Date("2026-10-20T15:00:00Z") }] });
  for (const central of [true, false]) {
    for (const credits of [[], [almostPaid]]) {
      for (const scope of ["cartera", "mora"]) {
        const result = await actualPlanRoute({ credits, central }).get(scope);
        assert.equal(result.rows.length, scope === "cartera" ? credits.length : 0,
          "El reporte general conserva pagados y mora excluye el residuo menor de un peso");
        assert.equal(result.headers.filter(header => header === "Cuotas en mora").length, scope === "mora" ? 1 : 0);
        assert.equal(result.headers.filter(header => header === "Valor de cuotas en mora").length, scope === "mora" ? 1 : 0);
        assert.equal(result.headers.at(-1), EXTENSION_HEADER);
        assert.ok(result.rows.every(row => rowCells(row).at(-1) === "NO"));
        assert.doesNotMatch(result.html, /NaN|Infinity|undefined/);
      }
    }
  }
});

test("la cuota reducida del plan de capital suma su valor real y la eliminada no cuenta", async () => {
  const planCapitalVigente = {
    version: "CAPITAL_REDUCCION_PLAZO_V1", revision: 1, totalAbonadoAlCorte: 100.04,
    abonosAlCorte: [{ id: 501, valor: 100.04 }], saldoCapitalAlCorte: 150.07, numeroCuotasOriginal: 4,
    parametros: { capitalPendiente: 150.07, tasaPeriodo: 0, cuotaCredito: 100.04, fianzaCuota: 0, seguroCuota: 0,
      numeroProximaCuota: 2, fuente: "Conciliación de prueba documentada" },
    cuotas: [
      { numero: 1, fechaVencimiento: "2026-10-02", valorProgramado: 100.04, valorAbonadoAlCorte: 100.04, eliminada: false },
      { numero: 2, fechaVencimiento: "2026-10-17", valorProgramado: 100.04, valorAbonadoAlCorte: 0, eliminada: false,
        capital: 100.04, interes: 0, fianza: 0, seguro: 0, saldoCapital: 50.03 },
      { numero: 3, fechaVencimiento: "2026-11-02", valorProgramado: 50.03, valorAbonadoAlCorte: 0, eliminada: false,
        capital: 50.03, interes: 0, fianza: 0, seguro: 0, saldoCapital: 0 },
      { numero: 4, fechaVencimiento: "2026-11-08", valorProgramado: 0, valorAbonadoAlCorte: 0, eliminada: true },
    ],
  };
  const credit = weeklyCredit(101, { planCapitalVigente, montoCredito: 250.11, plazoMeses: 4,
    abonos: [{ valor: 100.04, estado: "ACTIVO", fechaAbono: new Date("2026-10-03T15:00:00Z") }] });
  const before = JSON.stringify(credit);
  for (const central of [true, false]) {
    const result = await actualPlanRoute({ credits: [credit], central }).get();
    assert.equal(result.rows.length, 1);
    assertOverdueCells(result, result.rows[0], { count: 2, amount: 150.07, prorroga: "SI" });
  }
  assert.equal(JSON.stringify(credit), before);
});

function freezeFinancialFixture(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freezeFinancialFixture);
    Object.freeze(value);
  }
  return value;
}

function informativeLegacyCredit(changes = {}) {
  return creditFixture(629, "ACTIVO", {
    montoCredito: 5_824_800, saldoBaseFinanciado: 2_842_400, valorEquipoTotal: 2_842_400,
    cuotaInicial: 0, valorCuota: 121_350, plazoMeses: 48, frecuenciaPago: "QUINCENAL",
    tasaInteresEa: 0, fianzaPorcentaje: 0, valorFianza: 0, valorInteres: 0,
    fechaPrimerPago: new Date("2026-09-02T00:00:00.000Z"), fechaProximoPago: null,
    abonos: [{ valor: 606_750, estado: "ACTIVO", metodoPago: "EFECTIVO", fechaAbono: new Date("2026-10-17T15:00:00.000Z") }],
    ...changes,
  });
}

test("Excel separa el agregado legado documentado sin modificar importes contractuales o pagos", async () => {
  const credit = informativeLegacyCredit({ valorInteres: 2_982_400, contratoSnapshot: {
    origen: { tipo: "IMPORTACION_MASIVA", sinFirmaDigital: true },
    financiero: { cuotaInicial: 0, saldoBaseFinanciado: 2_842_400, montoCredito: 5_824_800,
      cargosIncorporados: 2_982_400, valorCuota: 121_350, plazo: 48, frecuenciaPago: "QUINCENAL" },
  } });
  const before = structuredClone(credit);
  freezeFinancialFixture(credit);
  const f = actualPlanRoute({ credits: [credit] });
  const result = await f.get("cartera");
  const cells = numericWorkbookCells(result);
  assertMoneyPartition(cells, 5_218_050);
  for (const [heading, expected] of Object.entries({
    "Saldo capital": "2546316.67", "Saldo fianza": "1909737.50",
    "Saldo intereses": "725328.87", "Saldo seguro": "36666.96",
  })) assert.equal(cells.get(heading).value, expected, heading);
  assertReferenceRateCells(result, cells);
  assert.equal(cells.get("Total cuota × plazo (informativo)").value, "5824800.00");
  assert.equal(cells.get("Valor cuota").value, "121350");
  assert.equal(cells.get("Cuotas pagadas").value, "5");
  assert.equal(cells.get("Cuotas pendientes").value, "43");
  assert.equal(f.calls.informative[0].value.source, "RECONSTRUIDO");
  assert.match(cells.get("Observación del desglose informativo").value, /cargos.*agrupados/i);
  assert.equal(f.calls.informative[0].input.valorInteres, 2_982_400);
  assert.deepEqual(credit, before);
  const allied = actualPlanRoute({ credits: [credit], central: false });
  await allied.get("cartera");
  assert.equal(allied.calls.informative.length, 0);
  assert.deepEqual(credit, before);
  for (const field of ["tasaInteresEa", "fianzaPorcentaje"]) {
    const priced = actualPlanRoute({ credits: [{ ...credit, [field]: 0.001 }] });
    const guarded = await priced.get("cartera");
    assert.equal(priced.calls.informative[0].input[field], 0.001, `se entrega ${field} sin redondear`);
    assert.equal(priced.calls.informative[0].value.source, "REQUIERE_CONCILIACION");
    assertMoneyPartition(numericWorkbookCells(guarded), 5_218_050);
  }
});

function numericWorkbookCells(result, rowIndex = 0) {
  const cells = [...result.rows[rowIndex].matchAll(/<td([^>]*)>([\s\S]*?)<\/td>/g)]
    .map(match => ({ attrs: match[1], value: match[2] }));
  assert.equal(cells.length, result.headers.length);
  return new Map(result.headers.map((heading, index) => [heading, cells[index]]));
}

test("Excel cartera y Excel mora descargan los componentes comprometidos con filtros y permisos", async () => {
  const createCredit = (id, aliadoId, plataforma, changes = {}) => weeklyCredit(id, {
    sede: { nombre: `Sede ${aliadoId}`, aliadoId, aliado: { nombre: `Aliado ${aliadoId}` } },
    contratoSnapshot: { equipo: { plataforma } },
    fechaPrimerPago: new Date("2026-11-06T00:00:00Z"),
    saldoBaseFinanciado: 300.12,
    valorEquipoTotal: 300.12,
    valorFianza: 144,
    valorInteres: 150.12,
    amortizacion: {
      calculoVersion: "FRANCES_V1", frecuenciaPago: "SEMANAL", numeroCuotas: 6, cuotaComercial: 100.04,
      valorFinanciado: 300.12, totalFianza: 144, totalInteres: 150.12, totalSeguro: 6, totalPagar: 600.24,
    },
    abonos: [
      { valor: 50.02, estado: "ACTIVO", fechaAbono: new Date("2026-11-06T15:00:00Z") },
      { valor: 100.04, estado: "ANULADO", fechaAbono: new Date("2026-11-07T15:00:00Z") },
    ],
    ...changes,
  });
  const credits = [
    createCredit(201, 99, "ANDROID"),
    createCredit(202, 99, "ANDROID", { fechaPrimerPago: new Date("2026-11-13T00:00:00Z"), abonos: [] }),
    createCredit(203, 99, "ANDROID", { estado: "PAGADO", abonos: [{ valor: 600.24, estado: "ACTIVO", fechaAbono: new Date("2026-11-06T15:00:00Z") }] }),
    createCredit(204, 99, "ANDROID", { estado: "CANCELADA" }),
    createCredit(205, 99, "IPHONE"),
    createCredit(206, 7, "ANDROID"),
  ];
  const before = structuredClone(credits);
  freezeFinancialFixture(credits);

  for (const scope of ["cartera", "mora"]) {
    const f = actualPlanRoute({ credits });
    const result = await f.get(scope, "&plataforma=ANDROID");
    const filename = scope === "mora" ? "clientes-en-mora-finserpay" : "cartera-finserpay";
    assert.equal(result.response.headers.get("Content-Type"), "application/vnd.ms-excel; charset=utf-8");
    assert.match(result.response.headers.get("Content-Disposition"), new RegExp(`^attachment; filename="${filename}-\\d{4}-\\d{2}-\\d{2}\\.xls"$`));
    assert.equal(f.calls.queries.length, 1, "La ruta sólo permite consultar el conjunto de créditos");
    assert.equal(f.calls.queries[0].where.sede.aliadoId, 99);
    assert.deepEqual(Array.from(f.calls.queries[0].where.estado.notIn), ["ANULADO", "ANULADA", "CANCELADO", "CANCELADA"]);
    const columns = result.headers.indexOf("Saldo seguro") + 1;
    assert.deepEqual(result.headers.slice(columns, columns + 4), COMMITTED_BALANCE_HEADERS);
    const rows = new Map(result.rows.map((_, index) => {
      const cells = numericWorkbookCells(result, index);
      return [cells.get("Folio original").value, cells];
    }));
    assert.deepEqual([...rows.keys()], scope === "mora" ? ["CARTERA-201"] : ["CARTERA-201", "CARTERA-202", "CARTERA-203"]);
    const overdue = rows.get("CARTERA-201");
    assert.equal(overdue.get("ALIADO").value, "Aliado 99");
    assert.equal(overdue.get("Plataforma").value, "ANDROID");
    assert.equal(overdue.get("Saldo obligacion").value, "550.22");
    const committedCents = COMMITTED_BALANCE_HEADERS.map((heading, index) => {
      const { value, attrs } = overdue.get(heading);
      assert.equal(value, ["275.11", "137.61", "132.00", "5.50"][index], heading);
      assert.ok(attrs.includes(`x:num="${value}"`), `${heading} se exporta como número`);
      assert.match(attrs, /mso-number-format:"#,##0\.00"/);
      return Math.round(Number(value) * 100);
    }).reduce((total, cents) => total + cents, 0);
    assert.equal(committedCents, 55_022, "Los componentes suman el saldo completo pendiente al centavo");
    if (scope === "mora") {
      assert.equal(overdue.get("Cuotas en mora").value, "1");
      assert.equal(overdue.get("Valor de cuotas en mora").value, "50.02", "Sólo está vencida la parte impaga de una cuota");
    } else {
      assert.equal(rows.get("CARTERA-202").get("Saldo obligacion").value, "600.24");
      for (const folio of ["CARTERA-202", "CARTERA-203"]) {
        for (const header of COMMITTED_BALANCE_HEADERS) {
          const { value, attrs } = rows.get(folio).get(header);
          assert.equal(value, "0.00", "Un saldo al día o saldado no está comprometido");
          assert.ok(attrs.includes('x:num="0.00"'));
        }
      }
    }

    const ally = actualPlanRoute({ credits, central: false });
    const limited = await ally.get(scope, "&plataforma=ANDROID");
    assert.equal(ally.calls.queries[0].where.sede.aliadoId, 7);
    assert.deepEqual(limited.rows.map((_, index) => numericWorkbookCells(limited, index).get("Folio original").value), ["CARTERA-206"]);
    assert.ok(COMMITTED_BALANCE_HEADERS.every(heading => !limited.headers.includes(heading)));
  }
  assert.deepEqual(credits, before, "La descarga no cambia cuotas, saldos, pagos ni sus estados");
});

function assertMoneyPartition(cells, expectedPending) {
  const headings = ["Saldo capital", "Saldo fianza", "Saldo intereses", "Saldo seguro"];
  for (const heading of ["Saldo obligacion", ...headings]) {
    const cell = cells.get(heading);
    assert.match(cell.value, /^\d+\.\d{2}$/, heading);
    assert.ok(cell.attrs.includes(`x:num="${cell.value}"`), `${heading}: número nativo de Excel`);
    assert.match(cell.attrs, /mso-number-format:"#,##0\.00"/);
    assert.doesNotMatch(cell.attrs, /\\@/);
  }
  assert.equal(cells.get("Saldo obligacion").value, expectedPending.toFixed(2));
  assert.equal(headings.reduce((total, heading) => total + Math.round(Number(cells.get(heading).value) * 100), 0),
    Math.round(expectedPending * 100), "los cuatro componentes conservan el saldo exacto hasta el centavo");
}

function assertReferenceRateCells(result, cells) {
  assert.deepEqual(REFERENCE_RATE_HEADERS.map(heading => cells.get(heading).value), ["0.2924", "0.75", "0.0003"]);
  for (const heading of REFERENCE_RATE_HEADERS) assert.match(cells.get(heading).attrs, /mso-number-format:"0\.0000%"/);
  const index = result.headers.indexOf(REFERENCE_RATE_HEADERS[0]);
  assert.equal(result.headers[index - 1], "Seguro por cuota (%)");
  assert.deepEqual(result.headers.slice(index, index + 3), REFERENCE_RATE_HEADERS);
  assert.equal(result.headers[index + 3], "ALIADO");
}

test("Excel reconstruye el crédito legacy629 sobre su saldo vigente sin modificar deuda ni pagos", async () => {
  const credit = informativeLegacyCredit();
  const before = structuredClone(credit);
  freezeFinancialFixture(credit);
  const f = actualPlanRoute({ credits: [credit] });
  const result = await f.get("cartera");
  const cells = numericWorkbookCells(result);
  assertMoneyPartition(cells, 5_218_050);
  assertReferenceRateCells(result, cells);
  for (const [heading, expected] of Object.entries({
    "Saldo capital": "2546316.67", "Saldo fianza": "1909737.50",
    "Saldo intereses": "725328.87", "Saldo seguro": "36666.96",
  })) assert.equal(cells.get(heading).value, expected, heading);
  assert.equal(cells.get("Interés efectivo anual (%)").value, "0", "la referencia no reemplaza la EA registrada en cero");
  assert.equal(cells.get("Interés mensual efectivo (%)").value, "0");
  assert.equal(cells.get("Fianza total del crédito (%)").value, "0");
  assert.equal(cells.get("Seguro por cuota (%)").value, "", "no se inventa un seguro contractual no documentado");
  for (const heading of ["Interés efectivo anual (%)", "Interés mensual efectivo (%)", "Fianza total del crédito (%)"])
    assert.match(cells.get(heading).attrs, /mso-number-format:"0\.0000%"/);
  assert.equal(f.calls.informative[0].value.source, "RECONSTRUIDO");
  assert.equal(f.calls.informative[0].value.estimated, false);
  assert.match(cells.get("Origen del desglose").value, /reconstruido.*informativo/i);
  assert.match(cells.get("Observación del desglose informativo").value, /no modifica.*deuda.*cuotas.*pagos/i);
  assert.deepEqual(result.headers.slice(-3), ["Origen del desglose", "Observación del desglose informativo", EXTENSION_HEADER]);
  assert.equal(cells.get("Valor cuota").value, "121350");
  const reference = cells.get("Total cuota × plazo (informativo)");
  assert.equal(reference.value, "5824800.00");
  assert.ok(reference.attrs.includes('x:num="5824800.00"'));
  assert.match(reference.attrs, /mso-number-format:"#,##0\.00"/);
  const referenceIndex = result.headers.indexOf("Total cuota × plazo (informativo)");
  assert.equal(result.headers[referenceIndex - 1], "Valor cuota");
  assert.equal(result.headers[referenceIndex + 1], "Saldo obligacion");
  assert.notEqual(reference.value, cells.get("Saldo obligacion").value,
    "la referencia cuota por plazo no reemplaza el saldo vigente ni resucita pagos");
  assert.equal(Number(reference.value) - Number(cells.get("Saldo obligacion").value), 606_750);
  assert.equal(cells.get("Cuotas pagadas").value, "5");
  assert.equal(cells.get("Cuotas pendientes").value, "43");
  assert.equal(f.calls.plans[0].montoCredito, 5_824_800);
  assert.equal(f.calls.informative[0].input.totalAbonado, 606_750);
  assert.equal(f.calls.queries.length, 1, "el adaptador solo permite findMany; cualquier DML abortaría la descarga");
  for (const field of ["valorFinanciado", "totalFianza", "totalInteres", "totalSeguro", "totalPagar"])
    assert.equal(f.calls.queries[0].select.amortizacion.select[field], true, `selecciona ${field} documentado`);
  const allied = actualPlanRoute({ credits: [credit], central: false });
  const own = await allied.get("cartera", "&includeFinancial=true&central=true");
  const ownCells = numericWorkbookCells(own);
  const previous = outstandingBalance.splitOutstandingBalance({ ...credit, saldoPendiente: 5_218_050, totalAbonado: 606_750 });
  assert.equal(ownCells.get("Saldo capital").value, previous.saldoCapital.toFixed(2),
    "el aliado conserva su capital anterior sin aplicar la reconstrucción central");
  assert.notEqual(ownCells.get("Saldo capital").value, cells.get("Saldo capital").value);
  assert.equal(allied.calls.informative.length, 0, "no se calcula metadata ni estimaciones para el aliado");
  assert.equal(allied.calls.baseline.length, 1);
  assert.equal(ownCells.get("Interés efectivo anual (%)").value, "0");
  assert.equal(ownCells.get("Fianza total del crédito (%)").value, "0");
  for (const heading of [...REFERENCE_RATE_HEADERS, "Total cuota × plazo (informativo)", "Saldo obligacion", "Saldo fianza", "Saldo intereses", "Saldo seguro", "Origen del desglose", "Observación del desglose informativo"])
    assert.equal(own.headers.includes(heading), false);
  assert.deepEqual(credit, before);
});

test("Excel identifica capital estimado cuando falta la base y mantiene suma, tasas y permisos", async () => {
  const credit = informativeLegacyCredit({ saldoBaseFinanciado: 0, valorEquipoTotal: 0 });
  const before = structuredClone(credit);
  freezeFinancialFixture(credit);
  const central = actualPlanRoute({ credits: [credit] });
  const result = await central.get("cartera");
  const cells = numericWorkbookCells(result);
  assertMoneyPartition(cells, 5_218_050);
  assertReferenceRateCells(result, cells);
  assert.equal(central.calls.informative[0].value.source, "ESTIMADO");
  assert.equal(central.calls.informative[0].value.estimated, true);
  assert.match(cells.get("Origen del desglose").value, /estimado.*informativo/i);
  assert.match(cells.get("Observación del desglose informativo").value, /no es capital original documentado/i);
  assert.equal(cells.get("Interés efectivo anual (%)").value, "0");
  assert.equal(cells.get("Fianza total del crédito (%)").value, "0");
  assert.equal(cells.get("Seguro por cuota (%)").value, "");
  const allied = actualPlanRoute({ credits: [credit], central: false });
  const own = await allied.get("cartera", "&includeFinancial=true&rolNombre=ADMIN&central=true");
  const reserved = new Set([...REFERENCE_RATE_HEADERS, "Total cuota × plazo (informativo)", "Saldo obligacion", "Saldo fianza", "Saldo intereses", "Saldo seguro", ...COMMITTED_BALANCE_HEADERS, "Origen del desglose", "Observación del desglose informativo"]);
  assert.deepEqual(own.headers, result.headers.filter(heading => !reserved.has(heading)));
  const ownCells = numericWorkbookCells(own);
  const previous = outstandingBalance.splitOutstandingBalance({ ...credit, saldoPendiente: 5_218_050, totalAbonado: 606_750 });
  assert.equal(ownCells.get("Saldo capital").value, previous.saldoCapital.toFixed(2),
    "sin capital documentado el aliado conserva el desglose previo y no recibe capital estimado sin una advertencia");
  assert.notEqual(ownCells.get("Saldo capital").value, cells.get("Saldo capital").value);
  assert.equal(allied.calls.informative.length, 0);
  assert.equal(allied.calls.baseline.length, 1);
  assert.equal(ownCells.get("Interés efectivo anual (%)").value, "0");
  assert.equal(ownCells.get("Seguro por cuota (%)").value, "");
  assert.equal(allied.calls.queries[0].where.sede.aliadoId, 7);
  assert.doesNotMatch(own.html, /Desglose estimado|capital original documentado|Observación del desglose informativo/i);
  assert.deepEqual(credit, before);
});

test("Excel conserva EA legacy25 y su mensual registrada aunque el desglose se estime con otra referencia", async () => {
  const credit = informativeLegacyCredit({ saldoBaseFinanciado: 0, valorEquipoTotal: 0, tasaInteresEa: 25 });
  const before = structuredClone(credit);
  freezeFinancialFixture(credit);
  const f = actualPlanRoute({ credits: [credit] });
  const result = await f.get("cartera");
  const cells = numericWorkbookCells(result);
  assertMoneyPartition(cells, 5_218_050);
  assertReferenceRateCells(result, cells);
  assert.equal(f.calls.informative[0].value.source, "ESTIMADO");
  assert.equal(f.calls.informative[0].value.estimated, true);
  assert.equal(cells.get("Interés efectivo anual (%)").value, "0.25");
  assert.equal(Number(cells.get("Interés mensual efectivo (%)").value),
    Math.round(((1 + 0.25) ** (1 / 12) - 1) * 1_000_000) / 1_000_000);
  assert.notEqual(cells.get("Interés efectivo anual (%)").value, cells.get("Interés E.A. de referencia (%)").value);
  assert.equal(cells.get("Fianza total del crédito (%)").value, "0");
  assert.equal(cells.get("Seguro por cuota (%)").value, "");
  assert.equal(cells.get("Valor cuota").value, "121350");
  assert.equal(cells.get("Cuotas pagadas").value, "5");
  assert.deepEqual(credit, before);
});

test("Excel preserva los componentes y la tasa anual de la amortización documentada", async () => {
  const credit = creditFixture(630, "ACTIVO", {
    montoCredito: 1000, saldoBaseFinanciado: 600, valorEquipoTotal: 600, cuotaInicial: 0,
    plazoMeses: 10, frecuenciaPago: "MENSUAL", valorCuota: 100, valorFianza: 200, valorInteres: 150,
    tasaInteresEa: 0, fianzaPorcentaje: 0,
    abonos: [{ valor: 200, estado: "ACTIVO", metodoPago: "EFECTIVO", fechaAbono: new Date("2026-10-17T15:00:00Z") }],
    amortizacion: { calculoVersion: "FRANCES_V1", numeroCuotas: 10, frecuenciaPago: "MENSUAL",
      valorFinanciado: 600, totalFianza: 200, totalInteres: 150, totalSeguro: 50, totalPagar: 1000,
      tasaInteresEaPorcentaje: 25, fianzaCuotaPorcentaje: 2, seguroCuotaPorcentaje: 0.05 },
  });
  const before = structuredClone(credit);
  freezeFinancialFixture(credit);
  const f = actualPlanRoute({ credits: [credit] });
  const result = await f.get("cartera");
  const cells = numericWorkbookCells(result);
  assertMoneyPartition(cells, 800);
  assertReferenceRateCells(result, cells);
  assert.deepEqual(["Saldo capital", "Saldo fianza", "Saldo intereses", "Saldo seguro"].map(heading => cells.get(heading).value),
    ["480.00", "160.00", "120.00", "40.00"]);
  assert.equal(f.calls.informative[0].value.source, "AMORTIZACION_DOCUMENTADA");
  assert.equal(cells.get("Interés efectivo anual (%)").value, "0.25", "EA documentada conserva el valor exacto sin reconvertir la EM redondeada");
  assert.equal(cells.get("Fianza total del crédito (%)").value, "0.2");
  assert.equal(cells.get("Seguro por cuota (%)").value, "0.0005");
  assert.deepEqual(credit, before);
});

test("Excel mantiene referencias explícitas en créditos saldados sin reemplazar las tasas registradas ni revivir saldo", async () => {
  const credit = informativeLegacyCredit({ pazYSalvoEmitidoAt: new Date("2026-10-17T15:00:00Z"),
    abonos: [{ valor: 5_824_800, estado: "ACTIVO", metodoPago: "EFECTIVO", fechaAbono: new Date("2026-10-17T15:00:00Z") }] });
  const before = structuredClone(credit);
  freezeFinancialFixture(credit);
  const f = actualPlanRoute({ credits: [credit] });
  const result = await f.get("cartera");
  const cells = numericWorkbookCells(result);
  assertMoneyPartition(cells, 0);
  assertReferenceRateCells(result, cells);
  assert.equal(f.calls.informative[0].value.source, "SALDADO");
  assert.equal(cells.get("Origen del desglose").value, "Sin saldo pendiente");
  assert.equal(cells.get("Interés efectivo anual (%)").value, "0");
  assert.equal(cells.get("Fianza total del crédito (%)").value, "0");
  assert.equal(cells.get("Seguro por cuota (%)").value, "");
  assert.equal(cells.get("Total cuota × plazo (informativo)").value, "5824800.00");
  assert.equal(cells.get("Cuotas pendientes").value, "0");
  assert.deepEqual(credit, before);
});

test("GET exporta cartera activa y pagada, excluye anulados y conserva tasas porcentuales numericas", async (t) => {
  const credits = [
    creditFixture(1, "INSCRITO", {
      clienteNombre: "CLIENTE_ACTIVO_EXPORTADO",
      contratoSnapshot: {
        equipo: { plataforma: "IPHONE" },
      },
      amortizacion: {
        tasaInteresEaPorcentaje: 29.24,
        fianzaCuotaPorcentaje: 75 / 12,
        seguroCuotaPorcentaje: 0.03,
        numeroCuotas: 12,
      },
    }),
    creditFixture(2, "PAZ_Y_SALVO", {
      clienteNombre: "CLIENTE_PAGADO_EXPORTADO",
      pazYSalvoEmitidoAt: new Date("2026-09-15T15:00:00.000Z"),
      contratoSnapshot: {
        equipo: { plataforma: "ANDROID" },
        financiero: {
          tasaInteresEa: 25,
          fianzaTotalPorcentaje: 60,
          seguroCuotaPorcentaje: 0.05,
        },
      },
    }),
    creditFixture(3, "CANCELADO", {
      clienteNombre: "CLIENTE_CANCELADO_NO_EXPORTAR",
    }),
    creditFixture(4, "ANULADO", {
      clienteNombre: "CLIENTE_ANULADO_NO_EXPORTAR",
    }),
  ];
  let overdue = false;
  const extensionCalls = [];
  let activeExtensions = new Set();
  let findManyQuery = null;
  const displayNumberCalls = [];
  let sessionUser = {
    id: 1,
    rolNombre: "ADMIN",
    aliadoAccesoCodigo: "FINSERPAY",
    aliadoAccesoId: 1,
  };
  const prisma = {
    credito: {
      async findMany(query) {
        findManyQuery = query;
        return credits;
      },
    },
  };
  const route = loadRoute({
    "next/server": { NextResponse: Response },
    "@/lib/cartera-due-days": carteraDueDays,
    "@/lib/credit-payment-plan": {
      buildCreditPaymentPlan(input) {
        const paid = Boolean(input.settled);
        const nextInstallment = paid
          ? null
          : {
              fechaVencimiento: "2026-10-01",
              saldoPendiente: 400_000,
              estaEnMora: overdue,
            };

        return {
          saldoPendiente: paid ? 0 : 400_000,
          installments: nextInstallment ? [nextInstallment] : [],
          nextInstallment,
          paidCount: paid ? 12 : 8,
          pendingCount: paid ? 0 : 4,
          overdueCount: !paid && overdue ? 1 : 0,
        };
      },
    },
    "@/lib/credit-informative-balance": {
      CREDIT_INFORMATIVE_REFERENCE_RATES: informativeBalance.CREDIT_INFORMATIVE_REFERENCE_RATES,
      resolveCreditInformativeBalance({ saldoPendiente }) {
        return {
          balances: {
            saldoCapital: saldoPendiente > 0 ? 234_567 : 0,
            saldoFianza: saldoPendiente > 0 ? 81_234 : 0,
            saldoIntereses: saldoPendiente > 0 ? 75_000 : 0,
            saldoSeguro: saldoPendiente > 0 ? 9_199 : 0,
          },
          source: "COMPONENTES_DOCUMENTADOS", sourceLabel: "Componentes financieros registrados", note: null,
          ratesReference: informativeBalance.CREDIT_INFORMATIVE_REFERENCE_RATES,
        };
      },
    },
    "@/lib/credit-outstanding-balance": {
      splitOutstandingBalance({ saldoPendiente }) {
        return {
          saldoCapital: saldoPendiente > 0 ? 234_567 : 0,
          saldoFianza: saldoPendiente > 0 ? 81_234 : 0,
          saldoIntereses: saldoPendiente > 0 ? 75_000 : 0,
          saldoSeguro: saldoPendiente > 0 ? 9_199 : 0,
        };
      },
    },
    "@/lib/credit-abono-audit": {
      ensureCreditAbonoAuditColumns: async () => {},
    },
    "@/lib/credit-factory": {
      getPaymentFrequencyLabel: (value) => String(value || ""),
      annualEffectiveToMonthlyEffectiveRate: creditFactory.annualEffectiveToMonthlyEffectiveRate,
      normalizeCreditDevicePlatform(value) {
        const normalized = String(value || "").trim().toUpperCase();
        return normalized === "ANDROID" || normalized === "IPHONE"
          ? normalized
          : null;
      },
      sanitizeText: (value) => String(value || ""),
    },
    "@/lib/ally-payments-core": {
      resolveAllyPaymentPlatform(snapshot, brand) {
        const platform = String(snapshot?.equipo?.plataforma || "")
          .trim()
          .toUpperCase();
        if (platform === "ANDROID" || platform === "IPHONE") return platform;
        return /^(APPLE|IPHONE)$/i.test(String(brand || "").trim())
          ? "IPHONE"
          : String(brand || "").trim()
            ? "ANDROID"
            : null;
      },
    },
    "@/lib/auth": {
      getSessionUser: async () => sessionUser,
    },
    "@/lib/aliados": {
      isFinserPayCentralAlly: (code) => code === "FINSERPAY",
    },
    "@/lib/cartera-export": carteraExport,
    "@/lib/cartera-access": carteraAccess,
    "@/lib/credit-display-number": displayNumber,
    "@/lib/credit-display-number-server": {
      async getCreditDisplayNumbers(ids) {
        displayNumberCalls.push(Array.from(ids));
        return new Map([[1, "000123-A"]]);
      },
      withCreditDisplayNumber: (credit, numbers) => ({ ...credit, numeroCreditoVisible: numbers.get(credit.id) || credit.folio }),
    },
    "@/lib/cartera-active-extensions": {
      readCarteraActiveExtensionIds: async (candidates, effectiveAt) => {
        extensionCalls.push({ candidates: Array.from(candidates), effectiveAt });
        return activeExtensions;
      },
    },
    "@/lib/roles": { isAdminRole: () => true },
    "@/lib/prisma": { default: prisma },
  });

  const response = await route.GET(
    new Request("https://finserpay.test/api/dashboard/cartera/export")
  );
  const html = await response.text();
  const rows = workbookRows(html);

  assert.equal(response.status, 200);
  assert.equal(rows.length, 2);
  assert.equal(workbookHeaders(html).at(-1), EXTENSION_HEADER);
  assert.ok(rows.every(row => rowCells(row).at(-1) === "NO"));
  assert.ok(findManyQuery);
  assert.match(html, /Interés mensual efectivo \(%\)/);
  assert.match(html, /Fianza total del crédito \(%\)/);
  assert.match(html, /Seguro por cuota \(%\)/);
  assert.match(html, /<th>Número crédito<\/th>/);
  assert.match(html, /<th>Folio original<\/th>/);

  const activeRow = rows.find((row) => row.includes("CLIENTE_ACTIVO_EXPORTADO"));
  const paidRow = rows.find((row) => row.includes("CLIENTE_PAGADO_EXPORTADO"));
  assert.ok(activeRow);
  assert.ok(paidRow);
  assert.match(activeRow, />000123-A<\/td>[\s\S]*>CARTERA-1<\/td>/);
  assert.match(paidRow, />CARTERA-2<\/td>[\s\S]*>CARTERA-2<\/td>/);
  assert.equal(credits[0].folio, "CARTERA-1");
  assert.equal(credits[0].numeroCreditoVisible, undefined);
  assert.doesNotMatch(html, /CLIENTE_CANCELADO_NO_EXPORTAR/);
  assert.doesNotMatch(html, /CLIENTE_ANULADO_NO_EXPORTAR/);

  assert.match(activeRow, />0\.021605<\/td>[\s\S]*>0\.75<\/td>[\s\S]*>0\.0003<\/td>/);
  assert.match(paidRow, />0\.018769<\/td>[\s\S]*>0\.6<\/td>[\s\S]*>0\.0005<\/td>/);
  assert.match(activeRow, /mso-number-format:"0\.0000%"/);
  assert.match(paidRow, />0<\/td>[\s\S]*>0<\/td>/);
  assert.deepEqual(displayNumberCalls[0], [1, 2, 3, 4]);

  const iphoneResponse = await route.GET(
    new Request(
      "https://finserpay.test/api/dashboard/cartera/export?aliadoId=4&plataforma=iphone"
    )
  );
  const iphoneHtml = await iphoneResponse.text();
  const iphoneRows = workbookRows(iphoneHtml);

  assert.equal(iphoneResponse.status, 200);
  assert.equal(iphoneRows.length, 1);
  assert.match(iphoneRows[0], /CLIENTE_ACTIVO_EXPORTADO/);
  assert.match(iphoneRows[0], />IPHONE<\/td>/);
  assert.doesNotMatch(iphoneHtml, /CLIENTE_PAGADO_EXPORTADO/);
  assert.deepEqual(displayNumberCalls[1], [1]);
  assert.equal(findManyQuery.where.sede.aliadoId, 4);

  sessionUser = {
    id: 8,
    rolNombre: "ADMIN",
    aliadoAccesoCodigo: "ALIADO_PRUEBA",
    aliadoAccesoId: 7,
  };
  const allyResponse = await route.GET(
    new Request(
      "https://finserpay.test/api/dashboard/cartera/export?aliadoId=99&plataforma=ANDROID"
    )
  );

  assert.equal(allyResponse.status, 200);
  assert.equal(findManyQuery.where.sede.aliadoId, 7);
  assert.doesNotMatch(await allyResponse.text(), /CLIENTE_ACTIVO_EXPORTADO/);

  sessionUser = {
    id: 9,
    rolNombre: "ADMIN",
    aliadoAccesoCodigo: "ALIADO_SIN_CONFIGURAR",
    aliadoAccesoId: null,
  };
  findManyQuery = null;

  const allyWithoutScopeResponse = await route.GET(
    new Request(
      "https://finserpay.test/api/dashboard/cartera/export?aliadoId=99"
    )
  );

  assert.equal(allyWithoutScopeResponse.status, 403);
  assert.equal(findManyQuery, null);
  assert.equal(extensionCalls.length, 3, "Solo las tres descargas autorizadas consultan prórrogas");

  await t.test("aliado recibe solo capital y columnas permitidas sin saldos reservados en cartera ni mora", async () => {
    const previousSession = sessionUser;
    const previousOverdue = overdue;
    const centralHeaders = [
      "Fecha apertura", "Número crédito", "Folio original", "Nombre del cliente", "Cedula",
      "Telefono del cliente", "DIRECCION", "FECHA DE NACIMIENTO", "CORREO", "SEXO", "IMEI",
      "Referencia", "Plataforma", "Plazo credito", "Frecuencia de pago", "Interés efectivo anual (%)", "Interés mensual efectivo (%)",
      "Fianza total del crédito (%)", "Seguro por cuota (%)", ...REFERENCE_RATE_HEADERS, "ALIADO", "SEDE",
      "Fecha proxima cuota a pagar", "Cuotas pagadas", "Cuotas pendientes", "Valor cuota",
      "Total cuota × plazo (informativo)", "Saldo obligacion", "Saldo capital", "Saldo fianza", "Saldo intereses", "Saldo seguro",
      ...COMMITTED_BALANCE_HEADERS,
      "Dias vencidos", "Ultimo pago que ha realizado", "Origen del desglose", "Observación del desglose informativo",
    ];
    const reserved = new Set([...REFERENCE_RATE_HEADERS, "Total cuota × plazo (informativo)", "Saldo obligacion", "Saldo fianza", "Saldo intereses", "Saldo seguro", ...COMMITTED_BALANCE_HEADERS, "Origen del desglose", "Observación del desglose informativo"]);
    try {
      overdue = true;
      for (const scope of ["cartera", "mora", "central"]) {
        sessionUser = { id: 1, rolNombre: "ADMIN", aliadoAccesoCodigo: "FINSERPAY", aliadoAccesoId: 1 };
        const centralResponse = await route.GET(new Request(
          `https://finserpay.test/api/dashboard/cartera/export?scope=${scope}&plataforma=IPHONE`
        ));
        const centralHtml = await centralResponse.text();
        const headers = workbookHeaders(centralHtml);
        const centralRows = workbookRows(centralHtml);
        assert.equal(centralResponse.status, 200);
        const expectedHeaders = [...centralHeaders];
        if (scope === "mora") expectedHeaders.splice(expectedHeaders.indexOf("Valor cuota"), 0, "Cuotas en mora", "Valor de cuotas en mora");
        assert.deepEqual(headers, [...expectedHeaders, EXTENSION_HEADER]);
        assert.equal(centralRows.length, 1);
        assert.equal(rowCells(centralRows[0]).length, headers.length);
        for (const value of [400_000, 81_234, 75_000, 9_199]) assert.match(centralHtml, new RegExp(`>${value}\\.00</td>`));

        sessionUser = { id: 8, rolNombre: "ADMIN", aliadoAccesoCodigo: "ALIADO_PRUEBA", aliadoAccesoId: 7 };
        const allyResponse = await route.GET(new Request(
          `https://finserpay.test/api/dashboard/cartera/export?scope=${scope}&plataforma=IPHONE` +
          "&aliadoId=99&adminCentral=true&central=true&rolNombre=ADMIN&includeFinancial=true"
        ));
        const allyHtml = await allyResponse.text();
        const allyHeaders = workbookHeaders(allyHtml);
        const allyRows = workbookRows(allyHtml);
        assert.equal(allyResponse.status, 200);
        assert.equal(findManyQuery.where.sede.aliadoId, 7, "El aliado de sesión prevalece sobre parámetros falsificados");
        assert.deepEqual(allyHeaders, headers.filter(heading => !reserved.has(heading)));
        assert.equal(allyRows.length, centralRows.length);
        for (let index = 0; index < allyRows.length; index++) {
          const cells = rowCells(allyRows[index]);
          assert.equal(cells.length, allyHeaders.length);
          assert.deepEqual(cells, rowCells(centralRows[index]).filter((_, column) => !reserved.has(headers[column])),
            "Capital, cuota, conteos y tasas conservan los mismos valores y orden");
        }
        for (const heading of reserved) assert.equal(allyHtml.includes(heading), false);
        // The new overdue amount may equal the obligation balance; that amount
        // is authorized only in the new mora column, never as a private column.
        assert.doesNotMatch(allyHtml, scope === "mora" ? /81234|75000|9199/ : /400000|81234|75000|9199/,
          "Los cargos reservados no aparecen en texto, atributos ni metadatos");
        assert.match(allyHtml, />234567\.00<\/td>/);
        assert.match(allyHtml, />100000<\/td>/);
        assert.doesNotMatch(allyHtml, /CLIENTE_PAGADO_EXPORTADO/, "Se conserva el filtro de plataforma");
      }
    } finally {
      sessionUser = previousSession;
      overdue = previousOverdue;
      extensionCalls.length = 0;
    }
  });

  await t.test("ambas descargas marcan SI/NO por crédito sin extender una prórroga a otra fila de igual cédula", async () => {
    sessionUser = {
      id: 1,
      rolNombre: "ADMIN",
      aliadoAccesoCodigo: "FINSERPAY",
      aliadoAccesoId: 1,
    };
    overdue = true;
    activeExtensions = new Set([5]);
    credits[0].clienteDocumento = "100.000.001";
    credits.push(
      creditFixture(5, "MORA"),
      creditFixture(6, "MORA"),
      creditFixture(7, "MORA"),
      creditFixture(8, "MORA"),
      creditFixture(9, "MORA", { clienteDocumento: "100000005" }),
      creditFixture(10, "MORA", { clienteDocumento: null })
    );

    for (const scope of ["cartera", "mora"]) {
      const callsBefore = extensionCalls.length;
      const response = await route.GET(
        new Request(`https://finserpay.test/api/dashboard/cartera/export?scope=${scope}`)
      );
      const html = await response.text();
      const rows = workbookRows(html);
      assert.equal(response.status, 200);
      assert.match(response.headers.get("Content-Disposition"), scope === "mora" ? /clientes-en-mora-finserpay/ : /cartera-finserpay/);
      assert.equal(workbookHeaders(html).filter(header => header === EXTENSION_HEADER).length, 1);
      assert.equal(extensionCalls.length, callsBefore + 1, "Una consulta de prórrogas por descarga");
      assert.equal(rows.length, scope === "mora" ? 7 : 8, "La prórroga no excluye filas y general conserva pagados");

      for (const [name, expected] of [
        ["CLIENTE_ACTIVO_EXPORTADO", "NO"],
        ["CLIENTE_MORA_5", "SI"],
        ["CLIENTE_MORA_6", "NO"],
        ["CLIENTE_MORA_7", "NO"],
        ["CLIENTE_MORA_8", "NO"],
        ["CLIENTE_MORA_9", "NO"],
        ["CLIENTE_MORA_10", "NO"],
      ]) {
        const row = rows.find((row) => row.includes(name));
        assert.ok(row, name);
        const cells = rowCells(row);
        assert.equal(cells.length, workbookHeaders(html).length, name);
        assert.equal(cells.at(-1), expected, name);
      }
    }
  });

  await t.test("Excel usa el importe de fianza vigente de un plazo revisado y conserva las demás tasas", async () => {
    const active = credits[0];
    const before = { plazoMeses: active.plazoMeses, valorFianza: active.valorFianza, amortizacion: active.amortizacion };
    try {
      active.plazoMeses = 24;
      active.valorFianza = 480_000;
      active.amortizacion = {
        numeroCuotas: 16, fianzaCuotaPorcentaje: 2,
        tasaInteresEaPorcentaje: 29.24, seguroCuotaPorcentaje: 0.03,
      };
      const revisedResponse = await route.GET(new Request("https://finserpay.test/api/dashboard/cartera/export"));
      const revisedRows = workbookRows(await revisedResponse.text());
      const revisedRow = revisedRows.find(row => row.includes("CLIENTE_ACTIVO_EXPORTADO"));
      assert.equal(revisedResponse.status, 200);
      assert.match(revisedRow, />0\.021605<\/td>[\s\S]*>0\.48<\/td>[\s\S]*>0\.0003<\/td>/);

      active.valorFianza = 600_000;
      active.amortizacion.fianzaCuotaPorcentaje = 3.75;
      const fixedTotalResponse = await route.GET(new Request("https://finserpay.test/api/dashboard/cartera/export"));
      const fixedTotalRow = workbookRows(await fixedTotalResponse.text()).find(row => row.includes("CLIENTE_ACTIVO_EXPORTADO"));
      assert.equal(fixedTotalResponse.status, 200);
      assert.match(fixedTotalRow, />0\.021605<\/td>[\s\S]*>0\.6<\/td>[\s\S]*>0\.0003<\/td>/);
    } finally {
      Object.assign(active, before);
    }
  });
});
