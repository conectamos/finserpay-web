import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { randomUUID } from "node:crypto";
import ts from "typescript";
import { createJiti } from "jiti";
import { PGlite } from "@electric-sql/pglite";
import { DocumentBlacklistError } from "../lib/document-blacklist-core.ts";
import { SecondCreditAuthorizationError } from "../lib/second-credit-authorization-core.ts";
const jiti = createJiti(import.meta.url);
const { createDataCreditoClient, DataCreditoError: RealDataCreditoError } = await jiti.import("../lib/datacredito/client.ts");
const policyModule = await jiti.import("../lib/datacredito/policy.ts");

const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);

async function source(relativePath) {
  return readFile(path.join(projectRoot, relativePath), "utf8");
}

const [
  evaluationRoute,
  advisorAssessmentRoute,
  adminAssessmentRoute,
  storage,
  adminStorage,
] = await Promise.all([
  source("app/api/creditos/datacredito/evaluaciones/route.ts"),
  source("app/api/creditos/datacredito/evaluaciones/[id]/route.ts"),
  source("app/api/creditos/datacredito/admin/evaluaciones/[id]/route.ts"),
  source("lib/datacredito/storage.ts"),
  source("lib/datacredito/admin-storage.ts"),
]);

function sectionBetween(contents, startMarker, endMarker) {
  const start = contents.indexOf(startMarker);
  assert.notEqual(start, -1, `No se encontro el inicio: ${startMarker}`);

  const end = contents.indexOf(endMarker, start + startMarker.length);
  assert.notEqual(end, -1, `No se encontro el final: ${endMarker}`);
  return contents.slice(start, end);
}

test("produccion bloquea un proveedor demo o UAT antes de reservar o consultar", () => {
  const post = evaluationRoute.slice(
    evaluationRoute.indexOf("export async function POST")
  );
  const guardStart = post.indexOf('process.env.NODE_ENV === "production"');
  const reservationStart = post.indexOf("reserveDataCreditoAssessment({");
  const providerCallStart = post.indexOf("await queryDataCreditoNaturalPerson({");

  assert.ok(guardStart >= 0, "Falta el guard explicito de NODE_ENV=production");
  assert.ok(guardStart < reservationStart, "El guard debe ejecutarse antes de reservar");
  assert.ok(guardStart < providerCallStart, "El guard debe ejecutarse antes del proveedor");

  const guard = post.slice(
    guardStart,
    post.indexOf("assertDataCreditoSecureRecordConfigured", guardStart)
  );
  assert.match(guard, /!provider\.productionReady/);
  assert.match(guard, /!allowsDataCreditoNonProductionProvider\(\)/);
  assert.match(guard, /code:\s*"DATACREDITO_NON_PRODUCTION_PROVIDER"/);
  assert.match(guard, /status:\s*503/);

  assert.match(evaluationRoute, /allowsDataCreditoNonProductionProvider/);
  assert.doesNotMatch(evaluationRoute, /function allowsNonProductionProvider/);
});

test("la reserva fija y persiste el ambiente efectivo del proveedor", () => {
  const reservation = sectionBetween(
    evaluationRoute,
    "reservation = await reserveDataCreditoAssessment({",
    "} catch (error)"
  );
  assert.match(
    reservation,
    /providerEnvironment:\s*provider\.environment/
  );

  assert.match(storage, /providerEnvironment:\s*string/);
  assert.match(storage, /input\.providerEnvironment/);
  assert.match(storage, /"providerEnvironment"/);
});

test("el payload crudo del proveedor nunca se serializa al asesor", () => {
  const serializer = sectionBetween(
    storage,
    "export function serializeDataCreditoAssessment",
    "export async function"
  );
  assert.doesNotMatch(serializer, /providerPayload|secureRecord/);
  assert.doesNotMatch(serializer, /documentNumber|firstSurname/);

  assert.doesNotMatch(advisorAssessmentRoute, /providerPayload|secureRecord/);
  assert.match(
    advisorAssessmentRoute,
    /serializeDataCreditoAssessment\(row\)/
  );

  const post = evaluationRoute.slice(
    evaluationRoute.indexOf("export async function POST")
  );
  assert.equal(
    (post.match(/result\.providerPayload/g) || []).length,
    2,
    "La respuesta cruda solo debe entrar al sobre cifrado y al normalizador de riesgo"
  );
  assert.match(
    post,
    /encryptDataCreditoSecureRecord\([\s\S]*?providerPayload:\s*result\.providerPayload[\s\S]*?\}\)/
  );
  assert.match(
    post,
    /const riskSummary = buildDataCreditoAdminRiskSummary\([\s\S]*?result\.providerPayload[\s\S]*?\)/
  );
  assert.match(post, /riskSummary\?\.telcos\.delinquentBalance/);
  assert.match(post, /riskSummary\?\.totals\?\.delinquentBalance/);
  assert.match(post, /telcoPriorityRuleEnabled/);
  assert.match(post, /totalPriorityRuleEnabled/);
  assert.match(post, /telcoRiskMetricValid/);
  assert.match(post, /telcoRiskMetricUnavailable/);
  assert.match(post, /totalDelinquencyInformationAvailable/);
  assert.match(post, /totalRiskMetricValid/);
  assert.match(post, /totalRiskMetricUnavailable/);
  assert.match(
    post,
    /failDataCreditoAssessmentWithSecureRecord[\s\S]*?TELCO_RISK_METRIC_UNAVAILABLE/
  );
  assert.match(
    post,
    /failDataCreditoAssessmentWithSecureRecord[\s\S]*?TOTAL_DELINQUENCY_RISK_METRIC_UNAVAILABLE/
  );
  const decisionCall = sectionBetween(
    post,
    "const resolution = resolveDataCreditoDecision(",
    "if (!resolution)"
  );
  for (const riskField of [
    "telcoDelinquentBalanceCop",
    "telcoDelinquencyInformationAvailable",
    "totalDelinquentBalanceCop",
    "totalDelinquencyInformationAvailable",
  ]) {
    assert.ok(decisionCall.includes(riskField), `Falta ${riskField}`);
  }
  assert.match(post, /\.\.\.serializeDataCreditoAssessment\(completed\)/);
  assert.doesNotMatch(
    post,
    /NextResponse\.json\([\s\S]{0,300}providerPayload:\s*result\.providerPayload/
  );
  assert.doesNotMatch(serializer, /totalDelinquentBalanceCop/);

  assert.match(
    adminAssessmentRoute,
    /providerData:\s*providerPayload\s*\?\s*sanitizeDataCreditoProviderPayload\(providerPayload\)/
  );
  assert.doesNotMatch(
    adminAssessmentRoute,
    /providerData:\s*providerPayload\s*[,}]/
  );
});

test("el expediente PENDING se guarda antes de llamar al proveedor", () => {
  const post = evaluationRoute.slice(
    evaluationRoute.indexOf("export async function POST")
  );
  const pendingWrite = post.indexOf(
    "await storePendingDataCreditoSecureRecord(pendingSecure)"
  );
  const providerCall = post.indexOf("await queryDataCreditoNaturalPerson({");

  assert.ok(pendingWrite >= 0, "Falta persistir el expediente PENDING");
  assert.ok(providerCall >= 0, "Falta la consulta al proveedor");
  assert.ok(
    pendingWrite < providerCall,
    "El expediente cifrado debe existir antes de iniciar el consumo facturable"
  );

  const pendingStorage = sectionBetween(
    adminStorage,
    "export async function storePendingDataCreditoSecureRecord",
    "export async function completeDataCreditoAssessmentWithSecureRecord"
  );
  assert.match(pendingStorage, /await ensureDataCreditoSchema\(\)/);
  assert.match(pendingStorage, /await upsertSecureRecord\(prisma,\s*input\)/);
});

test("completion y failure guardan payload y estado en una sola transaccion", () => {
  const complete = sectionBetween(
    adminStorage,
    "export async function completeDataCreditoAssessmentWithSecureRecord",
    "export async function failDataCreditoAssessmentWithSecureRecord"
  );
  const failStart = adminStorage.indexOf(
    "export async function failDataCreditoAssessmentWithSecureRecord"
  );
  assert.notEqual(failStart, -1);
  const fail = adminStorage.slice(failStart);

  for (const [name, operation] of [
    ["completion", complete],
    ["failure", fail],
  ]) {
    assert.match(operation, /return prisma\.\$transaction\(async \(transaction\) =>/);
    assert.match(
      operation,
      /await upsertSecureRecord\(transaction,\s*input\.secure\)/
    );
    assert.match(operation, /transaction\.\$queryRawUnsafe/);
    assert.doesNotMatch(operation, /upsertSecureRecord\(prisma,\s*input\.secure\)/);
    assert.ok(
      operation.indexOf("upsertSecureRecord(transaction, input.secure)") <
        operation.indexOf("transaction.$queryRawUnsafe"),
      `${name}: el sobre cifrado debe escribirse dentro de la misma transaccion`
    );
  }

  const post = evaluationRoute.slice(
    evaluationRoute.indexOf("export async function POST")
  );
  assert.ok(
    (post.match(/await failDataCreditoAssessmentWithSecureRecord\(/g) || [])
      .length >= 2,
    "Los fallos evaluables deben persistir el payload de forma atomica"
  );
  assert.equal(
    (post.match(/await completeDataCreditoAssessmentWithSecureRecord\(/g) || [])
      .length,
    1
  );
});

// Execute the production POST handler. HTTP transport, persistence and the paid
// provider are isolated in memory; these tests never reach external services.
const compiledEvaluationRoute = ts.transpileModule(evaluationRoute, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const accessModule = { exports: {} };
runInNewContext(ts.transpileModule(await source("lib/solicitud-operation-access.ts"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { module: accessModule, exports: accessModule.exports });
const operationAccess = accessModule.exports;
const storageAst = ts.createSourceFile("storage.ts", storage, ts.ScriptTarget.Latest, true);
const realNormalizers = storageAst.statements.filter(node =>
  ts.isFunctionDeclaration(node) &&
  ["normalizeDataCreditoDocument", "normalizeDataCreditoSurname"].includes(node.name?.text)
).map(node => node.getText(storageAst).replace(/^export /, "")).join("\n");
const normalizers = runInNewContext(`${ts.transpileModule(realNormalizers, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText}\n({normalizeDataCreditoDocument, normalizeDataCreditoSurname})`);

function evaluationFixture(options = {}) {
  const DataCreditoError = options.errorType || class extends Error {
    constructor(code, httpStatus = 504) {
      super(code);
      this.code = code;
      this.httpStatus = httpStatus;
    }
  }
  class DataCreditoStorageConfigurationError extends Error {}
  class DataCreditoSecureRecordConfigurationError extends Error {}
  class DataCreditoSecureRecordValidationError extends Error {}
  class ActiveSolicitudConflictError extends Error {}
  class SolicitudDataCreditoLinkError extends Error {}
  const calls = [];
  const state = { cached: options.cached || null, locked: false };
  const user = { id: 4, rolNombre: options.central === false ? "ASESOR" : "ADMIN",
    aliadoAccesoCodigo: options.central === false ? "ALLY-7" : "FINSERPAY",
    aliadoId: 7, sedeId: 9, activo: true, aliadoAccesoId: 7, sedeAccesoId: 9,
    sedeAccesoActiva: true, aliadoAccesoActivo: true, ...options.user };
  const owner = { id: 21, usuarioId: 4, vendedorId: null, sedeId: 9, aliadoId: 7,
    clienteDocumento: "0001234567890", clientePrimerApellido: "DE LA PEÑA", plataforma: "IPHONE", ...options.owner };
  const pending = { id: "c23ad54f-3f60-42f6-9941-311c2db08a26", status: "PENDING" };
  const identity = { effective: { names: "María José", firstSurname: "De la Peña", secondSurname: "Muñoz" } };
  const record = (name, input) => calls.push({ name, input });
  const storageMocks = {
    ...normalizers,
    DataCreditoStorageConfigurationError,
    hashDataCreditoRequestMetadata: () => "metadata-hash",
    isDataCreditoAuditConfigured: () => true,
    buildDataCreditoIdentityHashes: input => ({ documentHash: input.documentNumber, surnameHash: input.firstSurname }),
    getAssignedDataCreditoPolicy: async () => ({ kind: "READY", policy: { version: 3, revisionId: 8, ...options.policy } }),
    getDataCreditoAssessmentById: async () => null,
    reuseDataCreditoAssessment: async input => { record("reuse", input); return state.cached; },
    reserveDataCreditoAssessment: async input => {
      record("reserve", input);
      return options.reservation || { kind: "CREATED", assessment: pending, tracked: true,
        dailyQuotaReservation: { allyId: 7, branchId: 9, businessDate: "2026-10-09" } };
    },
    serializeDataCreditoAssessment: assessment => ({ assessment: { ...assessment } }),
    failDataCreditoAssessmentBeforeProviderDispatch: async input => { record("fail-before-provider", input);return options.compensate?.(input); },
    failDataCreditoAssessment: async input => {
      record("fail", input);
      if (input.errorCode === "PROVIDER_OUTCOME_AMBIGUOUS") state.cached = { kind: "REQUIRES_REVIEW" };
      return options.persistFailure?.(input);
    },
  };
  const dependencies = {
    "@/lib/second-credit-authorization-core": { SecondCreditAuthorizationError },
    "@/lib/second-credit-authorization": { assertSecondCreditEligibility: async () => {
      record("second-credit-before-provider");
      if (options.secondCreditBeforeProviderError) throw options.secondCreditBeforeProviderError;
      return null;
    } },
    "@/lib/datacredito/admin-rejection-storage": {
      findRecentDataCreditoAdministrativeRejection: async () => options.administrativeRejection || null,
    },
    "node:crypto": { randomUUID },
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "@/lib/auth": { getSessionUser: async () => options.authenticated === false ? null : user },
    "@/lib/roles": { isAdminRole: value => value === "ADMIN" },
    "@/lib/aliados": { isFinserPayCentralAlly: value => value === "FINSERPAY" },
    "@/lib/seller-auth": { getSellerSessionUser: async () => options.seller || null },
    "@/lib/solicitud-operation-access": {
      ...operationAccess,
      canOperateSolicitud: input => options.authorized !== false && operationAccess.canOperateSolicitud(input),
    },
    "@/lib/document-blacklist": {
      assertDocumentNotBlacklisted: async (document, transaction) => {
        record("blacklist", { document, insideTransaction: Boolean(transaction) });
        await options.checkBlacklist?.({ transaction, calls });
      },
    },
    "@/lib/document-blacklist-response": {
      documentBlacklistErrorResponse: error => error instanceof DocumentBlacklistError
        ? Response.json({ ok: false, code: error.code, error: error.message }, { status: error.status })
        : null,
    },
    "@/lib/datacredito/config": { resolveDataCreditoConfig: () => ({ timeoutMs: 1000 }) },
    "@/lib/prisma": { default: { $transaction: async operation => operation({}) } },
    "@/lib/datacredito": {
      DataCreditoError,
      allowsDataCreditoNonProductionProvider: () => false,
      getDataCreditoPublicConfig: () => ({ enabled: true, configured: true, productionReady: true, environment: "prod" }),
      queryDataCreditoNaturalPerson: async input => {
        record("provider", input);
        if (options.client) return options.client.queryDataCreditoNaturalPerson(input);
        await input.onProviderDispatch?.();record("provider-dispatch");
        if (options.provider) return options.provider(input, DataCreditoError);
        return { outcome: "SCORE", score: 700, providerPayload: {}, durationMs: 5, transactionCode: "00" };
      },
    },
    "@/lib/datacredito/admin-report": { buildDataCreditoAdminRiskSummary: () => null },
    "@/lib/datacredito/database-errors": { isDataCreditoUniqueViolation: () => false },
    "@/lib/datacredito/daily-quota": { serializeDataCreditoDailyQuota: value => value },
    "@/lib/datacredito/policy": {
      DATACREDITO_MAX_SCORE: policyModule.DATACREDITO_MAX_SCORE, DATACREDITO_LEGACY_MAX_SCORE: 950,
      DATACREDITO_MIN_SCORE: 0, DATACREDITO_NO_INFORMATION_SCORE: -1,
      isDataCreditoNoInformationScore: score => score === -1,
      normalizeDataCreditoPlatform: platform => ["IPHONE", "ANDROID"].includes(platform) ? platform : null,
      resolveDataCreditoPolicyBand: (...args) => options.policy ? policyModule.resolveDataCreditoPolicyBand(...args) : {},
      resolveDataCreditoDecision: (...args) => options.policy ? policyModule.resolveDataCreditoDecision(...args)
        : ({ decision: options.decision || "APROBADO", offer: {} }),
    },
    "@/lib/datacredito/admin-storage": {
      storePendingDataCreditoSecureRecord: async input => record("secure", input),
      failDataCreditoAssessmentWithSecureRecord: async input => {
        record("fail-secure", input);
        if (input.errorCode === "POLICY_SCORE_BAND_UNCONFIGURED") state.cached = { kind: "REQUIRES_REVIEW" };
      },
      completeDataCreditoAssessmentWithSecureRecord: async input => {
        record("complete", input);
        const assessment = { id: input.id, status: input.decision, offer: input.offer };
        state.cached = { kind: "REUSED", assessment };
        return assessment;
      },
    },
    "@/lib/datacredito/secure-record": {
      DataCreditoSecureRecordConfigurationError, DataCreditoSecureRecordValidationError,
      assertDataCreditoSecureRecordConfigured() {},
      encryptDataCreditoSecureRecord: input => {
        record("seal", input);
        return "encrypted-test-envelope";
      },
    },
    "@/lib/datacredito/storage": storageMocks,
    "@/lib/datacredito/resume-gate": { canRecoverAssessmentIdentityMismatch: () => false, canRecoverPendingAssessment: () => false },
    "@/lib/firmaseguro-storage": {
      getLatestFirmaSeguroProcessByDraft: async () => null,
      tryAcquireSolicitudOperationLock: async () => {
        record("lock");
        if (state.locked) return null;
        state.locked = true;
        return { recordInquiryDispatch: async id => { record("dispatch-audit", id); },
          release: async () => { state.locked = false; record("release"); } };
      },
    },
    "@/lib/firmaseguro-status": { isFirmaSeguroFailedStatus: () => false },
    "@/lib/credit-current-origination-terms": { hasCurrentCreditOriginationTerms: () => true },
    "@/lib/solicitudes-storage": {
      ActiveSolicitudConflictError, SolicitudDataCreditoLinkError,
      getActiveSolicitudCreditContext: async () => owner,
      reserveSolicitudForIdentity: async input => {
        record("solicitud", input);
        if (options.draftReservationError) throw options.draftReservationError;
        owner.clienteDocumento = input.clienteDocumento;
        owner.clientePrimerApellido = input.clientePrimerApellido;
        owner.plataforma = input.plataforma;
        return { id: owner.id };
      },
      attachDataCreditoToSolicitud: async input => record("attach", input),
      markSolicitudDataCreditoRecoverablePending: async input => record("recoverable", input),
      markSolicitudDataCreditoTechnicalError: async input => record("technical", input),
    },
    "@/lib/datacredito/customer-identity": { getDataCreditoCustomerIdentityForDisplay: async () => identity },
  };
  const loaded = { exports: {} };
  runInNewContext(compiledEvaluationRoute, {
    module: loaded, exports: loaded.exports, Date, process: { env: { NODE_ENV: "production" } },
    console: { warn() {}, error: (...args) => record("log", args) },
    require(name) { assert.ok(name in dependencies, `Unexpected endpoint dependency: ${name}`); return dependencies[name]; },
  });
  return {
    calls, state, identity,
    request: body => loaded.exports.POST(new Request("https://qa.invalid/api/creditos/datacredito/evaluaciones", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ documentNumber: "0001234567890", firstSurname: "De la Peña", platform: "IPHONE", consentAccepted: true, ...body }),
    })),
  };
}

test("el rechazo administrativo vigente se muestra sin reservar ni consultar y no altera el resultado del proveedor", async () => {
  const api = evaluationFixture({ administrativeRejection: { source: "FINSER_ADMIN", status: "RECHAZADA", reason: "Revisión interna privada" } });
  const response = await api.request({});
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.code, "ADMINISTRATIVE_REJECTION");
  assert.equal(body.status, "NO_EVALUADO");
  assert.deepEqual(body.administrativeDecision, { source: "FINSER_ADMIN", status: "RECHAZADA" });
  assert.ok(!JSON.stringify(body).includes("Revisión interna privada"));
  for (const name of ["solicitud", "provider", "provider-dispatch", "complete", "technical", "attach"]) {
    assert.equal(api.calls.filter(call => call.name === name).length, 0, name);
  }
});

test("el endpoint exige autorización expresa e identidad válida antes de reservar o consultar", async t => {
  for (const [body, code] of [
    [{ consentAccepted: false }, "CONSENT_REQUIRED"],
    [{ consentAccepted: "true" }, "CONSENT_REQUIRED"],
    [{ consentAccepted: null }, "CONSENT_REQUIRED"],
    [{ documentNumber: "12" }, "INVALID_DOCUMENT"],
    [{ documentNumber: "12345678901234" }, "INVALID_DOCUMENT"],
    [{ documentNumber: "1.234.567" }, "INVALID_DOCUMENT"],
    [{ documentNumber: "123 4567" }, "INVALID_DOCUMENT"],
    [{ documentNumber: "123e5" }, "INVALID_DOCUMENT"],
    [{ firstSurname: "" }, "INVALID_SURNAME"],
    [{ firstSurname: "Peña3" }, "INVALID_SURNAME"],
    [{ firstSurname: "A".repeat(81) }, "INVALID_SURNAME"],
  ]) await t.test(`${code}: ${JSON.stringify(body)}`, async () => {
    const api = evaluationFixture();
    const response = await api.request(body);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, code);
    assert.equal(api.calls.length, 0, "Invalid input must not reserve, audit or contact a provider.");
  });
});

test("el rechazo porcentual y su reintento no generan evaluación, llamadas externas ni exposición de datos internos", async () => {
  for (const [options, body] of [
    [{ reservation: { kind: "PERCENTAGE_REJECTED" } }, { enabled: false, queryPercentage: 100, aliadoId: 45 }],
    [{ owner: { percentageRejected: true } }, { solicitudId: 21 }],
  ]) {
    const api = evaluationFixture(options);
    const response = await api.request(body);
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.status, "RECHAZADO");
    assert.equal(payload.source, "FINSER");
    assert.deepEqual(Object.keys(payload).sort(), ["correlationId","ok","source","status"]);
    assert.equal(api.state.locked, false);
    for (const name of ["provider","provider-dispatch","dispatch-audit","attach","secure","complete","technical","fail"]) {
      assert.equal(api.calls.filter(call => call.name === name).length, 0, name);
    }
    if (options.reservation) {
      const reservation = api.calls.find(call => call.name === "reserve").input;
      assert.equal(reservation.aliadoId, 7);
      assert.equal(reservation.solicitudId, 21);
      assert.equal("queryPercentage" in reservation, false);
    }
  }
});

test("el endpoint conserva ceros iniciales, tildes, ñ y apellidos compuestos al consultar", async () => {
  const api = evaluationFixture();
  const response = await api.request({ firstSurname: "  de   la   Pen\u0303a  " });
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.assessment.status, "APROBADO");
  assert.deepEqual(payload.identity, api.identity, "Keep the identity returned by the existing display reader.");
  const provider = api.calls.find(call => call.name === "provider").input;
  assert.ok(api.calls.findIndex(call => call.name === "dispatch-audit") >= 0);
  assert.ok(api.calls.findIndex(call => call.name === "dispatch-audit") < api.calls.findIndex(call => call.name === "provider-dispatch"));
  assert.equal(provider.documentNumber, "0001234567890");
  assert.equal(provider.firstSurname, "DE LA PEÑA");
  assert.ok(api.calls.find(call => call.name === "reserve").input.consentAt instanceof Date);
  assert.equal(api.state.locked, false);
});

test("TX01 con puntaje superior a 950 requiere una nueva banda publicada antes de generar oferta", async () => {
  const legacyBand = { id: "old", platform: "IPHONE", scoreMin: 0, scoreMax: 950, decision: "APROBADO",
    initialPaymentPercentage: 40, suretyPercentage: 20, maxFinancedAmount: 1_000_000,
    installmentCount: 24, maxInstallmentAmount: 160_000 };
  const upperBand = { id: "high", platform: "IPHONE", scoreMin: 951, scoreMax: 1000, decision: "APROBADO",
    initialPaymentPercentage: 20, suretyPercentage: 75, maxFinancedAmount: 4_000_000,
    installmentCount: 48, maxInstallmentAmount: 160_000 };
  const providerReply = score => ({ outcome: "SCORE", score, durationMs: 125, transactionCode: "01",
    providerStatus: "ACCEPTED", providerPayload: { status: "ACCEPTED", content: {
      respuesta: { informacionRiesgo: { conInformacion: true, score: String(score) } },
    } } });
  for (const score of [951, 1000]) {
    const legacy = evaluationFixture({ policy: { bands: [legacyBand] }, provider: () => providerReply(score) });
    const failure = await legacy.request({});
    assert.equal(failure.status, 422);
    assert.equal((await failure.json()).code, "POLICY_SCORE_BAND_UNCONFIGURED");
    const stored = legacy.calls.find(call => call.name === "fail-secure").input;
    assert.equal(stored.errorCode, "POLICY_SCORE_BAND_UNCONFIGURED");
    assert.equal(stored.transactionCode, "01");
    assert.equal(stored.providerStatus, "ACCEPTED");
    const providerEnvelope = legacy.calls.find(call => call.name === "seal" && call.input.providerPayload.status === "ACCEPTED");
    assert.equal(providerEnvelope.input.providerPayload.content.respuesta.informacionRiesgo.score, String(score));
    assert.ok(!legacy.calls.some(call => call.name === "complete"));
    const finalLink = legacy.calls.findLast(call => call.name === "attach");
    assert.equal(finalLink.input.status, "NO_EVALUADO");
    assert.equal(finalLink.input.errorCode, "POLICY_SCORE_BAND_UNCONFIGURED");
    const retry = await legacy.request({});
    assert.equal(retry.status, 409);
    assert.equal((await retry.json()).code, "ASSESSMENT_REQUIRES_REVIEW");
    assert.equal(legacy.calls.filter(call => call.name === "provider").length, 1);

    const current = evaluationFixture({ policy: { bands: [legacyBand, upperBand] }, provider: () => providerReply(score) });
    assert.equal((await current.request({})).status, 200);
    const completed = current.calls.find(call => call.name === "complete").input;
    assert.equal(completed.score, score);
    assert.equal(completed.decision, "APROBADO");
    assert.equal(completed.offer.maxFinancedAmount, 4_000_000);
    assert.equal(completed.offer.initialPaymentPercentage, 20);
    assert.equal(completed.offer.suretyPercentage, 75);
    assert.equal(completed.offer.installmentCount, 48);
    assert.equal(completed.offer.maxInstallmentAmount, 160_000);
  }
});

test("un fallo verificando segundo crédito responde 503 antes de reservar evaluación o consultar al proveedor", async () => {
  const api = evaluationFixture({ draftReservationError: new SecondCreditAuthorizationError(
    "SECOND_CREDIT_AUTHORIZATION_UNAVAILABLE", "No fue posible verificar la autorización", 503
  ) });
  const response = await api.request({});
  const body = await response.json();
  assert.equal(response.status, 503);
  assert.equal(body.code, "SECOND_CREDIT_AUTHORIZATION_UNAVAILABLE");
  for (const name of ["provider", "provider-dispatch", "reserve", "complete", "fail-before-provider"]) {
    assert.equal(api.calls.filter(call => call.name === name).length, 0, name);
  }
  assert.equal(api.state.locked, false);
});

test("admin aliado consulta con su usuario, sede y política sin inventar un vendedor", async () => {
  const api = evaluationFixture({ central: false, user: { rolNombre: "ADMIN" } });
  const response = await api.request({ usuarioId: 999, vendedorId: 999, sedeId: 999, aliadoId: 999 });
  assert.equal(response.status, 200);
  const reserved = api.calls.find(call => call.name === "solicitud").input;
  assert.equal(reserved.usuarioId, 4);
  assert.equal(reserved.vendedorId, null);
  assert.equal(reserved.sedeId, 9);
  const scope = api.calls.find(call => call.name === "reserve").input;
  assert.equal(scope.userId, 4);
  assert.equal(scope.sellerId, null);
  assert.equal(scope.sedeId, 9);
  assert.equal(scope.aliadoId, 7);
  assert.equal(api.calls.filter(call => call.name === "provider").length, 1, "El proveedor es un doble aislado");
});

test("admin aliado no consulta una solicitud ajena ni con acceso comercial inactivo", async () => {
  for (const owner of [{ usuarioId: 5 }, { vendedorId: 71 }, { aliadoId: 8 }]) {
    const api = evaluationFixture({ central: false, user: { rolNombre: "ADMIN" }, owner });
    const response = await api.request({ solicitudId: 21 });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, "SOLICITUD_NOT_AUTHORIZED");
    assert.equal(api.calls.filter(call => ["provider", "reserve", "solicitud"].includes(call.name)).length, 0);
  }
  for (const user of [{ activo: false }, { sedeAccesoActiva: false }, { aliadoAccesoActivo: false },
    { aliadoAccesoId: 8 }, { sedeAccesoId: 10 }, { aliadoId: null }]) {
    const api = evaluationFixture({ central: false, user: { rolNombre: "ADMIN", ...user } });
    const response = await api.request({});
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, "ALLY_SALES_ACCESS_INACTIVE");
    assert.equal(api.calls.length, 0, "Sin reserva ni consulta pagada con acceso inactivo o inconsistente");
  }
});

test("las credenciales y el alcance bloquean consultas sin permisos", async t => {
  for (const [options, body, status, code] of [
    [{ authenticated: false }, {}, 401, "UNAUTHENTICATED"],
    [{ central: false }, {}, 403, "SELLER_SESSION_REQUIRED"],
    [{ authorized: false }, { solicitudId: 21 }, 403, "SOLICITUD_NOT_AUTHORIZED"],
  ]) await t.test(code, async () => {
    const api = evaluationFixture(options);
    const response = await api.request(body);
    assert.equal(response.status, status);
    assert.equal((await response.json()).code, code);
    assert.ok(!api.calls.some(call => ["provider", "reserve", "solicitud"].includes(call.name)));
  });
});

test("doble envío concurrente y reintento posterior despachan una sola consulta simulada", async () => {
  let finishProvider;
  let notifyProvider;
  const providerStarted = new Promise(resolve => { notifyProvider = resolve; });
  const providerPending = new Promise(resolve => { finishProvider = resolve; });
  const api = evaluationFixture({ provider: () => { notifyProvider(); return providerPending; } });
  const first = api.request({});
  await providerStarted;
  const simultaneous = await api.request({});
  assert.equal(simultaneous.status, 409);
  assert.equal((await simultaneous.json()).code, "SOLICITUD_OPERATION_IN_PROGRESS");
  finishProvider({ outcome: "SCORE", score: 700, providerPayload: {}, durationMs: 5 });
  assert.equal((await first).status, 200);
  const retry = await api.request({});
  assert.equal(retry.status, 200);
  assert.equal((await retry.json()).reused, true);
  assert.equal(api.calls.filter(call => call.name === "provider").length, 1);
  assert.equal(api.calls.filter(call => call.name === "reserve").length, 1);
  assert.equal(api.state.locked, false);
});

test("un resultado ambiguo no se repite automáticamente ni con un nuevo envío manual", async () => {
  const api = evaluationFixture({ provider: (_input, ProviderError) => { throw new ProviderError("PROVIDER_TIMEOUT"); } });
  const first = await api.request({});
  assert.equal(first.status, 504);
  assert.equal((await first.json()).code, "PROVIDER_TIMEOUT");
  const failure = api.calls.find(call => call.name === "fail").input;
  assert.equal(failure.errorCode, "PROVIDER_OUTCOME_AMBIGUOUS");
  assert.ok(Number.isInteger(failure.durationMs) && failure.durationMs >= 0);
  assert.equal(api.calls.filter(call => call.name === "fail-before-provider").length, 0);
  const retry = await api.request({});
  assert.equal(retry.status, 409);
  assert.equal((await retry.json()).code, "ASSESSMENT_REQUIRES_REVIEW");
  assert.equal(api.calls.filter(call => call.name === "provider").length, 1);
  assert.equal(api.state.locked, false);
});

test("reutilizar una aprobación o rechazo vigente conserva la decisión sin consumo del proveedor", async t => {
  for (const status of ["APROBADO", "RECHAZADO"]) await t.test(status, async () => {
    const api = evaluationFixture({ cached: { kind: "REUSED", assessment: { id: "saved-assessment", status } } });
    const response = await api.request({});
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.reused, true);
    assert.equal(payload.assessment.status, status);
    assert.ok(!api.calls.some(call => ["provider", "reserve"].includes(call.name)));
  });
});


const clientEnvironment = Object.freeze({
  DATACREDITO_API_BASE_URL: "https://service-fixture.datacredito.com.co",
  DATACREDITO_AUTH_BASE_URL: "https://auth-fixture.datacredito.com.co",
  DATACREDITO_CLIENT_ID: "fixture-client", DATACREDITO_CLIENT_SECRET: "fixture-secret",
  DATACREDITO_ENVIRONMENT: "uat", DATACREDITO_PASSWORD: "fixture-password",
  DATACREDITO_QUERY_ENABLED: "true", DATACREDITO_USERNAME: "fixture-user",
});
const mockClient = fetchImpl => createDataCreditoClient({ env: clientEnvironment, fetchImpl, timeoutSignal: () => new AbortController().signal });
const tokenResponse = () => Response.json({ access_token: "isolated-test-token", expires_in: "1800" });

// Execute the real compensation operation and review predicate against SQL.
// Only schema bootstrap is replaced; persisted error, duration and quota are not mocked.
async function compensationDatabase() {
  const pg = new PGlite();
  await pg.exec(`CREATE TABLE "DataCreditoAssessment" ("id" UUID PRIMARY KEY,"status" TEXT,"aliadoId" INTEGER,
    "errorCode" TEXT,"transactionCode" TEXT,"providerStatus" TEXT,"durationMs" INTEGER,
    "updatedAt" TIMESTAMPTZ,"documentHash" TEXT,"providerEnvironment" TEXT,"expiresAt" TIMESTAMPTZ,
    "sedeId" INTEGER,"dailyQuotaBusinessDate" DATE);
    CREATE TABLE "Aliado" (id INTEGER PRIMARY KEY);INSERT INTO "Aliado" VALUES(7);
    CREATE TABLE "DataCreditoDailyQuotaUsage" ("allyId" INTEGER,"businessDate" DATE,"usedCount" INTEGER,"updatedAt" TIMESTAMPTZ);
    CREATE TABLE "DataCreditoBranchDailyQuotaUsage" ("allyId" INTEGER,"branchId" INTEGER,"businessDate" DATE,"usedCount" INTEGER,"updatedAt" TIMESTAMPTZ);`);
  const client = driver => ({ $queryRawUnsafe: async (sql, ...args) => (await driver.query(sql, args)).rows });
  const prisma = { ...client(pg), $transaction: callback => pg.transaction(tx => callback(client(tx))) };
  const names = ["failDataCreditoAssessmentBeforeProviderDispatch", "failDataCreditoAssessment", "hasRecentDataCreditoReviewBlock"];
  const functions = names.map(name => storageAst.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name).getText(storageAst).replace(/^export /, "")).join("\n");
  const loaded = { exports: {} };
  runInNewContext(ts.transpileModule(functions + `\nmodule.exports = { ${names.join(",")} };`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { module: loaded, exports: loaded.exports, prisma, ensureDataCreditoSchema: async () => {} });
  return { pg, database: client(pg), ...loaded.exports, reset: () => pg.exec(`TRUNCATE "DataCreditoAssessment","DataCreditoDailyQuotaUsage","DataCreditoBranchDailyQuotaUsage";
    INSERT INTO "DataCreditoAssessment" (id,status,"aliadoId","sedeId","dailyQuotaBusinessDate","documentHash","providerEnvironment","expiresAt")
      VALUES ('c23ad54f-3f60-42f6-9941-311c2db08a26','PENDING',7,9,'2026-10-09','fixture-document','prod',CURRENT_TIMESTAMP + INTERVAL '15 days');
    INSERT INTO "DataCreditoDailyQuotaUsage" VALUES (7,'2026-10-09',1,NULL);
    INSERT INTO "DataCreditoBranchDailyQuotaUsage" VALUES (7,9,'2026-10-09',1,NULL);`) };
}

test("OAuth fallido sin despacho devuelve el cupo, deja duración NULL y no crea bloqueo de revisión de 15 días", async t => {
  const f = await compensationDatabase();
  try {
    for (const [name, status, code] of [["401", 401, "AUTHENTICATION_FAILED"], ["500", 500, "PROVIDER_UNAVAILABLE"], ["red", null, "NETWORK_ERROR"]]) {
      await t.test(name, async () => {
        await f.reset();
        const requests = [];
        const client = mockClient(async url => {
          requests.push(String(url));
          assert.ok(String(url).includes("/token"), "La consulta MiDecisor no debe comenzar");
          if (status === null) throw new TypeError("isolated token network failure");
          return new Response(null, { status });
        });
        const api = evaluationFixture({ client, errorType: RealDataCreditoError, compensate: f.failDataCreditoAssessmentBeforeProviderDispatch });
        const response = await api.request({});
        assert.equal(response.status, status === null ? 502 : 503);assert.equal((await response.json()).code, code);
        assert.equal(requests.length, 1);assert.equal(api.calls.filter(call => call.name === "fail-before-provider").length, 1);
        assert.equal(api.calls.filter(call => call.name === "fail").length, 0);
        const saved = (await f.pg.query('SELECT "status","errorCode","durationMs","providerStatus","transactionCode" FROM "DataCreditoAssessment"')).rows[0];
        assert.deepEqual(saved, { status: "NO_EVALUADO", errorCode: code, durationMs: null, providerStatus: null, transactionCode: null });
        assert.equal((await f.pg.query('SELECT "usedCount" FROM "DataCreditoDailyQuotaUsage"')).rows[0].usedCount, 0);
        assert.equal((await f.pg.query('SELECT "usedCount" FROM "DataCreditoBranchDailyQuotaUsage"')).rows[0].usedCount, 0);
        assert.equal(await f.hasRecentDataCreditoReviewBlock({ documentHash: "fixture-document", providerEnvironment: "prod" }, f.database), false);
        assert.equal(api.state.locked, false);
      });
    }
  } finally { await f.pg.close(); }
});

test("revocación o tercer crédito antes del despacho devuelve ambos cupos sin consultar ni fingir un rechazo", async t => {
  const f = await compensationDatabase();
  try {
    for (const code of ["ACTIVE_CREDIT_EXISTS", "SECOND_CREDIT_LIMIT_REACHED"]) await t.test(code, async () => {
      await f.reset();
      const api = evaluationFixture({
        secondCreditBeforeProviderError: new SecondCreditAuthorizationError(code, "La autorización cambió antes de consultar", 409),
        compensate: f.failDataCreditoAssessmentBeforeProviderDispatch,
      });
      const response = await api.request({});
      const body = await response.json();
      assert.equal(response.status, 409);
      assert.equal(body.code, code);
      assert.equal(api.calls.filter(call => call.name === "provider").length, 0);
      assert.equal(api.calls.filter(call => call.name === "provider-dispatch").length, 0);
      assert.equal(api.calls.filter(call => call.name === "fail-before-provider").length, 1);
      assert.equal(api.calls.filter(call => call.name === "fail").length, 0);
      assert.equal((await f.pg.query('SELECT "usedCount" FROM "DataCreditoDailyQuotaUsage"')).rows[0].usedCount, 0);
      assert.equal((await f.pg.query('SELECT "usedCount" FROM "DataCreditoBranchDailyQuotaUsage"')).rows[0].usedCount, 0);
      const row = (await f.pg.query('SELECT status,"errorCode","durationMs" FROM "DataCreditoAssessment"')).rows[0];
      assert.equal(row.status, "NO_EVALUADO");
      assert.equal(row.errorCode, code);
      assert.equal(row.durationMs, null);
      assert.equal(api.state.locked, false);
    });
  } finally { await f.pg.close(); }
});

test("el endpoint conserva el bloqueo de lista negra y distingue si la consulta ya se despachó", async t => {
  const f = await compensationDatabase();
  t.after(() => f.pg.close());
  for (const afterDispatch of [false, true]) {
    await t.test(afterDispatch ? "bloqueo después de la respuesta" : "bloqueo antes del despacho", async () => {
      await f.reset();
      let blacklistActive = true;
      const error = new DocumentBlacklistError("DOCUMENT_BLACKLISTED", "Cédula bloqueada en prueba", 403);
      const providerPayload = { fixture: "respuesta del proveedor" };
      const expectedCode = afterDispatch ? "PROVIDER_OUTCOME_AMBIGUOUS" : error.code;
      const api = evaluationFixture({
        checkBlacklist: ({ transaction, calls }) => {
          const reachedDispatch = calls.some(call => call.name === "provider-dispatch");
          if (!blacklistActive || (afterDispatch ? !reachedDispatch : !transaction)) return;
          if (afterDispatch) {
            assert.equal(calls.filter(call => call.name === "secure").length, 2);
            assert.deepEqual(calls.findLast(call => call.name === "seal").input.providerPayload, providerPayload);
          }
          throw error;
        },
        provider: () => ({ outcome: "SCORE", score: 700, providerPayload, durationMs: 5, transactionCode: "TX00" }),
        compensate: f.failDataCreditoAssessmentBeforeProviderDispatch,
        persistFailure: f.failDataCreditoAssessment,
      });

      const response = await api.request({});
      assert.equal(response.status, 403);
      assert.deepEqual(await response.json(), { ok: false, code: error.code, error: error.message });
      assert.equal(api.calls.filter(call => call.name === "provider-dispatch").length, Number(afterDispatch));
      assert.equal(api.calls.filter(call => call.name === "complete").length, 0);
      assert.equal(api.calls.findLast(call => call.name === "attach").input.status, "NO_EVALUADO");
      assert.equal(api.calls.findLast(call => call.name === "attach").input.errorCode, expectedCode);
      assert.deepEqual((await f.pg.query('SELECT status,"errorCode" FROM "DataCreditoAssessment"')).rows,
        [{ status: "NO_EVALUADO", errorCode: expectedCode }]);
      assert.equal((await f.pg.query('SELECT "usedCount" FROM "DataCreditoDailyQuotaUsage"')).rows[0].usedCount, Number(afterDispatch));
      assert.equal((await f.pg.query('SELECT "usedCount" FROM "DataCreditoBranchDailyQuotaUsage"')).rows[0].usedCount, Number(afterDispatch));

      if (afterDispatch) {
        blacklistActive = false;
        const retry = await api.request({});
        assert.equal(retry.status, 409);
        assert.equal((await retry.json()).code, "ASSESSMENT_REQUIRES_REVIEW");
        assert.equal(api.calls.filter(call => call.name === "provider-dispatch").length, 1);
      }
      assert.equal(api.state.locked, false);
    });
  }
});

test("timeout después del despacho real conserva ambigüedad, duración y cupo; otro envío no llama al proveedor", async () => {
  const f = await compensationDatabase();
  try {
  await f.reset();
  const requests = [];
  const client = mockClient(async url => {
    requests.push(String(url));
    if (String(url).includes("/token")) return tokenResponse();
    const error = new Error("isolated query timeout");error.name = "TimeoutError";throw error;
  });
  const api = evaluationFixture({ client, errorType: RealDataCreditoError, persistFailure: f.failDataCreditoAssessment });
  const response = await api.request({});assert.equal(response.status, 504);assert.equal((await response.json()).code, "TIMEOUT");
  assert.equal(requests.filter(url => url.includes("/token")).length, 1);
  assert.equal(requests.filter(url => !url.includes("/token")).length, 1);
  const saved = api.calls.find(call => call.name === "fail").input;
  assert.equal(saved.errorCode, "PROVIDER_OUTCOME_AMBIGUOUS");assert.ok(Number.isInteger(saved.durationMs) && saved.durationMs >= 0);
  assert.equal(api.calls.filter(call => call.name === "fail-before-provider").length, 0);
  const retry = await api.request({});assert.equal(retry.status, 409);assert.equal((await retry.json()).code, "ASSESSMENT_REQUIRES_REVIEW");
  assert.equal(requests.length, 2);assert.equal(api.state.locked, false);
  const stored = (await f.pg.query('SELECT "errorCode","durationMs" FROM "DataCreditoAssessment"')).rows[0];
  assert.equal(stored.errorCode, "PROVIDER_OUTCOME_AMBIGUOUS");assert.equal(stored.durationMs, saved.durationMs);
  assert.equal(await f.hasRecentDataCreditoReviewBlock({ documentHash: "fixture-document", providerEnvironment: "prod" }, f.database), true);
  assert.equal((await f.pg.query('SELECT "usedCount" FROM "DataCreditoDailyQuotaUsage"')).rows[0].usedCount, 1);
  assert.equal((await f.pg.query('SELECT "usedCount" FROM "DataCreditoBranchDailyQuotaUsage"')).rows[0].usedCount, 1);
  } finally { await f.pg.close(); }
});

test("fallar OAuth al refrescar tras una consulta 401 conserva la evidencia de despacho y no devuelve cupo", async () => {
  const f = await compensationDatabase();
  try {
  await f.reset();
  let tokens = 0, queries = 0;
  const client = mockClient(async url => {
    if (String(url).includes("/token")) return ++tokens === 1 ? tokenResponse() : new Response(null, { status: 500 });
    queries++;return new Response(null, { status: 401 });
  });
  const api = evaluationFixture({ client, errorType: RealDataCreditoError, persistFailure: f.failDataCreditoAssessment });
  const response = await api.request({});assert.equal(response.status, 503);assert.equal((await response.json()).code, "PROVIDER_UNAVAILABLE");
  assert.equal(tokens, 2);assert.equal(queries, 1);
  const saved = api.calls.find(call => call.name === "fail").input;
  assert.equal(saved.errorCode, "PROVIDER_OUTCOME_AMBIGUOUS");assert.equal(saved.providerStatus, "HTTP 500");
  assert.ok(Number.isInteger(saved.durationMs) && saved.durationMs >= 0);
  assert.equal(api.calls.filter(call => call.name === "fail-before-provider").length, 0);
  const retry = await api.request({});assert.equal(retry.status, 409);assert.equal((await retry.json()).code, "ASSESSMENT_REQUIRES_REVIEW");
  assert.equal(tokens, 2);assert.equal(queries, 1);
  assert.equal(await f.hasRecentDataCreditoReviewBlock({ documentHash: "fixture-document", providerEnvironment: "prod" }, f.database), true);
  assert.equal((await f.pg.query('SELECT "usedCount" FROM "DataCreditoDailyQuotaUsage"')).rows[0].usedCount, 1);
  assert.equal((await f.pg.query('SELECT "usedCount" FROM "DataCreditoBranchDailyQuotaUsage"')).rows[0].usedCount, 1);
  assert.equal((await f.pg.query('SELECT "durationMs" FROM "DataCreditoAssessment"')).rows[0].durationMs, saved.durationMs);
  } finally { await f.pg.close(); }
});
