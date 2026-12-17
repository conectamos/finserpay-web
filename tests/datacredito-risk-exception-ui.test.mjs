import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { isPaidCreditCaseScope, PAID_CREDIT_CASE_ASSESSMENT_ID, PAID_CREDIT_CASE_SOLICITUD_ID } from "../lib/datacredito/paid-credit-case-scope.ts";

const source = readFileSync(new URL("../app/api/creditos/datacredito/evaluaciones/[id]/route.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const assessmentId = "b13a8110-bd5c-4307-9d0e-deed918fdbe5";
const exceptionId = "a710d188-4f94-44ef-94cd-42f8807f4daf";
const offer = { initialPaymentPercentage: 20, suretyPercentage: 10, maxFinancedAmount: 1_000_000, installmentCount: 16, maxInstallmentAmount: null };
const identity = { original: { fullName: "NOMBRE DE PRUEBA" }, effective: { fullName: "NOMBRE DE PRUEBA" } };

function fixture(options = {}) {
  const selectedAssessmentId = options.assessmentId || assessmentId;
  const selectedDraftId = options.draftId || 12;
  const calls = { grants: [], identities: [], blacklists: [], providerQueries: 0 };
  const scope = { userId: 10, sellerId: null, sedeId: 2, aliadoId: 3 };
  const row = { id: selectedAssessmentId, status: options.status || "NO_EVALUADO", errorCode: "NO_EVALUABLE_INFORMATION", correlationId: "technical-tracking", platform: "IPHONE", providerEnvironment: "production", expiresAt: new Date("2099-10-25T05:00:00Z"), consumedAt: null, creditId: null, documentHash: "document:123456789", surnameHash: "surname:PRUEBA", ...scope, ...options.row };
  const draft = { id: selectedDraftId, usuarioId: 10, vendedorId: null, sedeId: 2, aliadoId: 3, clienteDocumento: "123456789", clientePrimerApellido: "PRUEBA", dataCreditoAssessmentId: selectedAssessmentId, ...options.draft };
  const dependencies = {
    "next/server": { NextResponse: { json: (body, init) => Response.json(body, init) } },
    "@/lib/auth": { getSessionUser: async () => options.unauthenticated ? null : ({ id: 10, sedeId: 2, aliadoId: 3, rolNombre: "ADMIN", aliadoAccesoCodigo: options.central === false ? "OTHER" : "FINSERPAY" }) },
    "@/lib/aliados": { isFinserPayCentralAlly: value => value === "FINSERPAY" },
    "@/lib/roles": { isAdminRole: role => role === "ADMIN" },
    "@/lib/datacredito/paid-credit-case-scope": { isPaidCreditCaseScope },
    "@/lib/seller-auth": { getSellerSessionUser: async () => null },
    "@/lib/document-blacklist": { assertDocumentNotBlacklisted: async document => { calls.blacklists.push(document); } },
    "@/lib/document-blacklist-response": { documentBlacklistErrorResponse: () => null },
    "@/lib/solicitud-operation-access": { canOperateSolicitud: ({ owner }) => !!owner && options.authorized !== false, canActAsAllySalesAdmin: () => false, isDirectSalesProfile: () => false },
    "@/lib/solicitudes-storage": { getActiveSolicitudCreditContext: async id => id === selectedDraftId ? draft : null },
    "@/lib/datacredito": { getDataCreditoPublicConfig: () => ({ environment: "production" }) },
    "@/lib/datacredito/admin-rejection-storage": { getDataCreditoAdministrativeRejection: async () => options.adminRejected ? { action: "REJECTED_BY_FINSER" } : null },
    "@/lib/datacredito/policy": { normalizeDataCreditoPlatform: value => ["IPHONE", "ANDROID"].includes(value) ? value : null },
    "@/lib/datacredito/storage": {
      buildDataCreditoIdentityHashes: ({ documentNumber, firstSurname }) => ({ documentHash: `document:${documentNumber}`, surnameHash: `surname:${firstSurname}` }),
      dataCreditoAssessmentMatchesScope: (value, expected) => Object.keys(scope).every(key => value[key] === expected[key]),
      getDataCreditoAssessmentById: async id => id === selectedAssessmentId ? row : null,
      getDataCreditoAssessmentDocumentState: async () => ({ consumedElsewhere: false, inProgress: false }),
      getDataCreditoAssessmentResumeIdentity: async () => null,
      normalizeDataCreditoDocument: value => String(value || "").replace(/\D/g, ""),
      normalizeDataCreditoSurname: value => String(value || "").trim().toUpperCase(),
      serializeDataCreditoAssessment: value => ({ assessmentId: value.id, platform: value.platform, status: value.status, expiresAt: value.expiresAt.toISOString(), offer: null }),
    },
    "@/lib/datacredito/customer-identity": {
      getDataCreditoCustomerIdentityForDisplay: async () => identity,
      completeMissingDataCreditoIdentity: async (...args) => { calls.identities.push(args); return identity; },
    },
    "@/lib/datacredito/risk-exception": {
      getCreditRiskAuthorizationForDraft: async input => { calls.grants.push(input); return options.grant === false ? null : ({ source: "INTERNAL_EXCEPTION", ...(options.manualSale ? { authorizationKind: "MANUAL_SALE" } : {}), assessment: row, offer, policyVersion: 4, exceptionId, expiresAt: new Date("2099-10-24T05:00:00Z") }); },
      getActiveCreditRiskExceptionForDraft: async input => { calls.grants.push(input); return options.grant === false ? null : ({ id: exceptionId, ...(options.manualSale ? { authorizationKind: "MANUAL_SALE" } : {}) }); },
    },
  };
  const loaded = { exports: {} };
  runInNewContext(compiled, { module: loaded, exports: loaded.exports, URL, Date, console: { error() {} }, require(name) { assert.ok(name in dependencies, `Unexpected dependency: ${name}`); return dependencies[name]; } });
  return { calls, row, draft, get: (params = `draftId=${selectedDraftId}&platform=${row.platform}`) => loaded.exports.GET(new Request(`https://test.invalid/api/creditos/datacredito/evaluaciones/${selectedAssessmentId}?${params}`), { params: Promise.resolve({ id: selectedAssessmentId }) }),
    patch: body => loaded.exports.PATCH(new Request(`https://test.invalid/api/creditos/datacredito/evaluaciones/${selectedAssessmentId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id: selectedAssessmentId }) }) };
}

test("only the expressly bound rejected case can restore an independently valid grant", async () => {
  const exact = { assessmentId: PAID_CREDIT_CASE_ASSESSMENT_ID, draftId: PAID_CREDIT_CASE_SOLICITUD_ID,
    status: "RECHAZADO", row: { platform: "ANDROID", errorCode: null } };
  const allowed = fixture(exact); const response = await allowed.get(); const body = await response.json();
  assert.equal(response.status, 200); assert.equal(body.status, "RECHAZADO");
  assert.equal(body.creditAuthorization.source, "INTERNAL_EXCEPTION");
  assert.equal(allowed.row.status, "RECHAZADO"); assert.equal(allowed.calls.providerQueries, 0);
  const revoked = fixture({ ...exact, grant: false });
  assert.equal((await (await revoked.get()).json()).creditAuthorization, undefined);
  for (const variation of [{ assessmentId }, { draftId: 12 }]) {
    const denied = fixture({ ...exact, ...variation });
    const deniedBody = await (await denied.get()).json();
    assert.equal(deniedBody.status, "RECHAZADO"); assert.equal(deniedBody.creditAuthorization, undefined);
    assert.equal(denied.calls.grants.length, 1, "a rejected request may check for a manual grant but cannot reuse a legacy authority");
  }
  const completion = fixture(exact);
  assert.equal((await completion.patch({ draftId: PAID_CREDIT_CASE_SOLICITUD_ID, creditRiskExceptionId: exceptionId })).status, 200);
  const other = fixture({ ...exact, assessmentId });
  assert.equal((await other.patch({ draftId: PAID_CREDIT_CASE_SOLICITUD_ID, creditRiskExceptionId: exceptionId })).status, 409);
  assert.equal(other.calls.identities.length, 0);
});

test("GET restores only the independent internal authority while preserving NO_EVALUADO and a null provider offer", async () => {
  const api = fixture(); const response = await api.get(); const body = await response.json();
  assert.equal(response.status, 200); assert.equal(body.status, "NO_EVALUADO"); assert.equal(body.offer, null);
  assert.equal(body.creditAuthorization.source, "INTERNAL_EXCEPTION"); assert.equal(body.creditAuthorization.exceptionId, exceptionId);
  assert.equal(body.creditAuthorization.solicitudId, 12); assert.equal(body.creditAuthorization.assessmentId, assessmentId);
  assert.equal(body.creditAuthorization.offer.maxFinancedAmount, offer.maxFinancedAmount);
  assert.equal(api.row.status, "NO_EVALUADO"); assert.equal(api.calls.providerQueries, 0);
  assert.equal(api.calls.grants.length, 1); assert.equal(api.calls.grants[0].solicitudId, api.draft.id);
  assert.equal(api.calls.grants[0].documentNumber, api.draft.clienteDocumento);
  assert.deepEqual(api.calls.blacklists, ["123456789", "123456789"]);
});

test("GET and identity completion accept a current manual grant for another rejected request while preserving its decision", async () => {
  const api = fixture({ status: "RECHAZADO", manualSale: true, row: { errorCode: null } });
  const response = await api.get(); const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.status, "RECHAZADO");
  assert.equal(body.creditAuthorization.authorizationKind, "MANUAL_SALE");
  assert.equal(body.creditAuthorization.offer.initialPaymentPercentage, 20);
  assert.equal(body.creditAuthorization.assessmentId, assessmentId);
  assert.equal((await api.patch({ draftId: 12, creditRiskExceptionId: exceptionId })).status, 200);
  assert.equal(api.row.status, "RECHAZADO");
  assert.equal(api.calls.providerQueries, 0);
});

test("only a new manual decision can supersede the saved administrative rejection for its bound live request", async () => {
  for (const manualSale of [true, false]) {
    const api = fixture({ manualSale, adminRejected: true });
    const response = await api.get(); const body = await response.json();
    assert.equal(response.status, manualSale ? 200 : 409);
    assert.equal(body.status, "NO_EVALUADO");
    if (manualSale) assert.equal(body.creditAuthorization.authorizationKind, "MANUAL_SALE");
    else assert.equal(body.code, "ADMINISTRATIVE_REJECTION");
  }
});

test("GET fails closed without an active grant and cannot restore one for an unbound or altered request", async () => {
  for (const [options, params, status] of [
    [{ grant: false }, "draftId=12&platform=IPHONE", 422],
    [{}, "draftId=13&platform=IPHONE", 404],
    [{ draft: { dataCreditoAssessmentId: null } }, "draftId=12&platform=IPHONE", 404],
    [{ authorized: false }, "draftId=12&platform=IPHONE", 404],
    [{ draft: { clienteDocumento: "987654321" } }, "draftId=12&platform=IPHONE", 409],
    [{}, "draftId=12&platform=ANDROID", 409],
  ]) {
    const api = fixture(options); const response = await api.get(params); const body = await response.json();
    assert.equal(response.status, status); assert.equal(body.creditAuthorization, undefined);
    assert.equal(api.calls.providerQueries, 0);
  }
  const api = fixture(); assert.equal((await api.get("platform=IPHONE&documentNumber=123456789&firstSurname=PRUEBA")).status, 422);
  assert.equal(api.calls.grants.length, 0, "a requestless GET cannot restore an exception");
});

test("administrative completion is restricted to the central administrator and the exact live draft grant", async () => {
  const body = { draftId: 12, creditRiskExceptionId: exceptionId, firstSurname: "De la Peña" };
  const api = fixture(); const response = await api.patch(body);
  assert.equal(response.status, 200); assert.equal(api.calls.identities.length, 1);
  assert.equal(api.calls.identities[0][3], 12); assert.equal(api.calls.identities[0][2].userId, 10);
  assert.equal(api.calls.grants[0].documentNumber, "123456789");
  for (const [options, altered, status] of [
    [{ central: false }, body, 403],
    [{ grant: false }, body, 409],
    [{}, { ...body, draftId: 13 }, 404],
    [{}, { ...body, creditRiskExceptionId: "another-grant" }, 409],
    [{}, { ...body, draftId: null }, 403],
  ]) {
    const denied = fixture(options); assert.equal((await denied.patch(altered)).status, status); assert.equal(denied.calls.identities.length, 0);
  }
});


test("FirmaSeguro readiness binds the current saved structured name while preserving an unsplit provider name", () => {
  const factory = readFileSync(new URL("../app/dashboard/creditos/credit-factory-console.tsx", import.meta.url), "utf8");
  const ast = ts.createSourceFile("factory.tsx", factory, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let helper, nameExpression;
  const visit = node => {
    if (ts.isFunctionDeclaration(node) && node.name?.getText(ast) === "getDataCreditoClientDisplayName") helper = node.getText(ast);
    if (ts.isCallExpression(node) && node.expression.getText(ast) === "useFirmaSeguroIdentityReadiness") {
      const field = node.arguments[0].properties.find(property => property.name?.getText(ast) === "fullName");
      nameExpression = field.initializer.getText(ast);
    }
    ts.forEachChild(node, visit);
  };
  visit(ast); assert.ok(helper && nameExpression);
  const js = ts.transpileModule(`${helper}; (dataCreditoApproval, clienteNombre) => ${nameExpression}`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const binding = runInNewContext(js, {});
  const structured = { creditAuthorizationSource: "INTERNAL_EXCEPTION", identity: { original: { fullName: "" }, effective: { fullName: "De la Peña" } } };
  assert.equal(binding(structured, "María del Mar De la Peña"), "María del Mar De la Peña");
  const whole = { identity: { original: { fullName: "María del Mar De la Peña" }, effective: { fullName: "María del Mar De la Peña", nameMode: "FULL_NAME_ONLY" } } };
  assert.equal(binding(whole, "Otro nombre"), "María del Mar De la Peña");
});
