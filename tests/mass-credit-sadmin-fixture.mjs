import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import ts from "typescript";
const nativeRequire = createRequire(import.meta.url);
export function load(path, mocks = {}, globals = {}) {
  const loaded = { exports: {} };
  const source = readFileSync(new URL("../" + path, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true,
  } }).outputText;
  runInNewContext(compiled, { module: loaded, exports: loaded.exports, Date, console, Request, Response,
    process: { env: {} }, ...globals,
    require(name) {
      if (name === "server-only") return {};
      if (name in mocks) return mocks[name];
      if (name.startsWith("node:")) return nativeRequire(name);
      if (name === "../scripts/second-credit-authorization-schema.mjs") return nativeRequire(name);
      if (name.startsWith("@/lib/")) return load(name.slice(2) + ".ts", mocks, globals);
      throw new Error("Unexpected dependency: " + name);
    },
  });
  return loaded.exports;
}
export const approvalErrors = load("lib/credit-approval-errors.ts");
export const blacklistErrors = load("lib/document-blacklist-core.ts");
const secondCreditStore = load("lib/second-credit-authorization.ts", {
  "@/lib/prisma": { __esModule: true, default: {} },
});
export const secondCreditHelper = { ...secondCreditStore, ensureSecondCreditAuthorizationSchema: async () => {} };
export const helper = load("lib/mass-credit-sadmin.ts", {
  "@/lib/credit-approval-errors": approvalErrors, "@/lib/second-credit-authorization": secondCreditHelper,
});
const validImeiFor = index => {
  const base = String(index).padStart(14, "0");
  let sum = 0;
  for (let position = 0; position < base.length; position += 1) {
    let digit = Number(base[position]);
    if (position % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return base + String((10 - (sum % 10)) % 10);
};
export const sample = (index = 1, changes = {}) => ({
  aliado: "ALIADO PRUEBA", sede: "SEDE PRUEBA", vendedor: "VENDEDOR PRUEBA", cedula: `90000${index}`,
  numeroCreditoSadmin: `000-SADMIN-${index}`, cliente: `CLIENTE PRUEBA ${index}`, telefono: "3001234567",
  direccion: "Calle 1 #2-3", correo: `cliente${index}@example.test`, fechaNacimiento: "1990-01-15", sexo: "MASCULINO",
  referencia: "EQUIPO PRUEBA", imei: validImeiFor(index), fecha: "2026-09-01", fechaPago: "2026-09-15",
  inicial: "100000", valorCredito: "600000", cuota: "60000", plazo: "12", frecuencia: "CATORCENAL", ...changes,
});
export const individualSample = (index = 1, changes = {}) => sample(index, {
  cliente: undefined, nombres: "MARIO ANDRÉS", primerApellido: "PÉREZ", segundoApellido: "RÍOS",
  tipoDocumento: "CEDULA_DE_CIUDADANIA", fechaExpedicion: "2010-02-11",
  departamento: "VALLE_DEL_CAUCA", ciudad: "Cali", estadoCivil: "SOLTERO", estrato: "3",
  referenciaFamiliar1Nombre: "SOFÍA EJEMPLO", referenciaFamiliar1Parentesco: "Madre", referenciaFamiliar1Telefono: "3100000001",
  referenciaFamiliar2Nombre: "JOSÉ PRUEBA", referenciaFamiliar2Parentesco: "Padre", referenciaFamiliar2Telefono: "3100000002",
  plataforma: "ANDROID", marca: "SAMSUNG", referencia: "GALAXY A55", ...changes,
});
export function routeFixture(db, options = {}) {
  return load("app/api/creditos/masivos/route.ts", {
    "next/server": { NextResponse: Response, after: options.after ?? (() => {}) }, "@/lib/prisma": { __esModule: true, default: db },
    "@/lib/credit-welcome-voice-dispatch": { dispatchCreditWelcomeVoice: options.dispatchCreditWelcomeVoice ?? (async () => ({ configured: false })) },
    "@/lib/mass-credit-sadmin": helper, "@/lib/credit-approval-errors": approvalErrors,
    "@/lib/second-credit-authorization": secondCreditHelper,
    "@/lib/dapta-welcome": { sendDaptaWelcome: options.sendDaptaWelcome ?? (async () => "disabled") },
    "@/lib/credit-welcome-voice-store": {
      enqueueCreditWelcomeVoice: options.enqueueCreditWelcomeVoice ?? (async () => null),
      ensureCreditWelcomeVoiceSchema: options.ensureCreditWelcomeVoiceSchema ?? (async () => {}),
    },
    "@/lib/document-blacklist-core": blacklistErrors,
    "@/lib/document-blacklist": { assertDocumentNotBlacklisted: async document => {
      if (options.blocked === document) throw new blacklistErrors.DocumentBlacklistError("DOCUMENT_BLACKLISTED", "Cédula bloqueada", 403);
    } },
    "@/lib/document-blacklist-response": { documentBlacklistErrorResponse: () => null },
    "@/lib/auth": { getSessionUser: async () => options.user === undefined
      ? { id: 1, nombre: "Admin sintético", rolNombre: "ADMIN", aliadoAccesoCodigo: "FINSERPAY" } : options.user },
    "@/lib/credit-device-replacement-storage": {
      CreditDeviceReplacementError: class extends Error {}, ensureCreditDeviceReplacementSchema: async () => {},
      lockCreditDeviceReplacementImeiForCreditCreation: async (_db, input) => { options.onImeiLock?.(input); },
    },
    "@/lib/credit-factory": {
      getQuincenalFirstPaymentDateObject: load("lib/credit-factory.ts").getQuincenalFirstPaymentDateObject,
      generateCreditFolio: () => `FC-${nativeRequire("node:crypto").randomUUID()}`,
      generatePaymentReference: folio => folio, MAX_CREDIT_INSTALLMENTS: 36,
      sanitizeDeviceValue: value => String(value ?? "").trim(), sanitizeText: value => String(value ?? "").trim(),
    },
  }, { process: { env: options.env ?? {} } });
}
export const catalogs = {
  aliado: { findMany: async () => [{ id: 2, nombre: "ALIADO PRUEBA", codigo: "ALLY", activo: true }] },
  sede: { findMany: async () => [{ id: 2, aliadoId: 2, nombre: "SEDE PRUEBA", codigo: "SEDE", activa: true }] },
  sedeVendedor: { findMany: async () => [{ sedeId: 2, vendedor: { id: 1, nombre: "VENDEDOR PRUEBA", documento: "12345", activo: true } }] },
};
export async function call(route, rows, options = {}) {
  const response = await route.POST(new Request("https://finserpay.test/api/creditos/masivos", {
    method: "POST", body: JSON.stringify({ rows, ...options }), headers: { "content-type": "application/json" },
  }));
  return { status: response.status, data: await response.json() };
}
export function postgresAdapter(pool, state = {}) {
  const adapter = client => ({
    ...catalogs,
    $queryRawUnsafe: async (sql, ...params) => {
      if (sql.includes('INSERT INTO "CreditSadminRegistration"')) {
        if (state.failRegistration || state.failRegistrationNumber === params[1]) throw new Error("Injected registration failure");
        await state.beforeRegistration?.();
      }
      return (await client.query(sql, params)).rows;
    },
    $executeRawUnsafe: async (sql, ...params) => {
      if (state.failAudit && sql.includes('INSERT INTO "CreditSadminEvent"')) throw new Error("Injected audit failure");
      return (await client.query(sql, params)).rowCount;
    },
    credito: {
      findMany: async ({ where }) => (await client.query(`SELECT "folio","imei","imei" AS "deviceUid" FROM "Credito" WHERE "imei"=ANY($1::text[]) AND "estado"<>'ANULADO'`, [where.OR[0].imei.in])).rows,
      findUnique: async ({ where }) => (await client.query('SELECT "id" FROM "Credito" WHERE "folio"=$1', [where.folio])).rows[0] || null,
      create: async ({ data }) => {
        // These assertions protect the historical-import approval/finance rules.
        assert.equal(data.estado, "GENERADO"); assert.equal(data.deliverableReady, false);
        assert.equal(data.equalityService, "IMPORTACION_MASIVA");
        const fields = ["folio", "clienteDocumento", "clienteNombre", "clienteDireccion", "clienteCorreo",
          "clienteFechaNacimiento", "clienteGenero", "imei", "contratoSnapshot", "sedeId", "estado",
          "createdAt", "fechaCredito", "fechaPrimerPago", "fechaProximoPago", "montoCredito", "valorCuota", "plazoMeses",
          "frecuenciaPago", "cuotaInicial", "saldoBaseFinanciado", "valorEquipoTotal", "valorInteres"];
        data.createdAt = new Date();
        return (await client.query('INSERT INTO "Credito" (' + fields.map(key => '"' + key + '"').join(',') + ') VALUES (' +
          fields.map((_, i) => '$' + (i + 1)).join(',') + ') RETURNING "id","folio"', fields.map(key => data[key]))).rows[0];
      },
    },
  });
  return { ...adapter(pool), async $transaction(work) {
    const client = await pool.connect();
    try { await client.query("BEGIN"); const result = await work(adapter(client)); await client.query("COMMIT"); return result; }
    catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
  } };
}
