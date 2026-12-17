import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";
import { isPaidCreditCaseScope } from "../lib/datacredito/paid-credit-case-scope.ts";
import { resolveSolicitudStage, resolveSolicitudProcessStage } from "../lib/solicitudes.ts";

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const assessmentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const exceptionId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const solicitudId = 61;
const offer = { initialPaymentPercentage: 20, suretyPercentage: 80, maxFinancedAmount: 2_000_000,
  installmentCount: 40, maxInstallmentAmount: 150_000, policyVersion: 4 };

function normalizers() {
  const source = read("app/dashboard/creditos/datacredito-prequalification-gate.tsx");
  const tree = ts.createSourceFile("gate.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const names = ["isRecord", "readString", "readNumber", "readPlatform", "normalizeApprovedAssessment", "normalizeDecision"];
  const functions = tree.statements.filter(node => ts.isFunctionDeclaration(node) && names.includes(node.name?.text));
  assert.equal(functions.length, names.length);
  const code = ts.transpileModule(functions.map(node => node.getText(tree)).join("\n") +
    "\nexports.normalize=normalizeApprovedAssessment;exports.decision=normalizeDecision;", {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loadedModule = { exports: {} };
  runInNewContext(code, { module: loadedModule, exports: loadedModule.exports, Date, isPaidCreditCaseScope,
    DATACREDITO_MAX_FINANCED_AMOUNT_LIMIT: 100_000_000, DATACREDITO_MAX_INSTALLMENT_COUNT: 120 });
  return loadedModule.exports;
}

test("restoring a manual grant uses its initial payment and cap for every supported terminal source result", () => {
  const { normalize, decision } = normalizers();
  const fallback = { solicitudId, assessmentId, documentNumber: "123456789", platform: "IPHONE" };
  for (const status of ["APROBADO", "RECHAZADO", "NO_EVALUADO"]) {
    const payload = { status, assessmentId, solicitudId, documentNumber: "123456789", firstSurname: "PRUEBA", platform: "IPHONE",
      expiresAt: "2099-01-01T00:00:00Z", offer: { ...offer, initialPaymentPercentage: 40, maxFinancedAmount: 1_000_000 },
      creditAuthorization: { source: "INTERNAL_EXCEPTION", authorizationKind: "MANUAL_SALE", exceptionId, solicitudId,
        assessmentId, expiresAt: "2099-01-01T00:00:00Z", offer } };
    assert.equal(decision(payload), "INTERNAL_EXCEPTION");
    const result = normalize(payload, fallback);
    assert.equal(result.creditAuthorizationKind, "MANUAL_SALE");
    assert.equal(result.offer.initialPaymentPercentage, 20);
    assert.equal(result.offer.maxFinancedAmount, 2_000_000);
    assert.equal(payload.status, status);
    for (const [change, context] of [
      [{ status: "PENDING" }, fallback],
      [{ assessmentId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" }, fallback],
      [{ documentNumber: "987654321" }, fallback],
      [{ creditAuthorization: { ...payload.creditAuthorization, solicitudId: 62 } }, fallback],
      [{ creditAuthorization: { ...payload.creditAuthorization, exceptionId: "forged" } }, fallback],
      [{ creditAuthorization: { ...payload.creditAuthorization, expiresAt: "2001-01-01T00:00:00Z" } }, fallback],
      [{ creditAuthorization: { ...payload.creditAuthorization, offer: null } }, fallback],
      [{ creditAuthorization: { ...payload.creditAuthorization, offer: "malformed" } }, fallback],
      [{ platform: "ANDROID" }, fallback],
      [{}, { ...fallback, solicitudId: undefined }],
      [{}, { ...fallback, assessmentId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" }],
    ]) assert.equal(normalize({ ...payload, ...change }, context), null);
  }
});

test("the requests wall requires a distinct live server proof and bound identifiers to continue a rejected manual sale", () => {
  const signals = { source: "DRAFT", draftState: "ABIERTO", dataCreditoStatus: "RECHAZADO", currentStep: 3,
    solicitudId, dataCreditoAssessmentId: assessmentId, manualSaleAuthorizationId: exceptionId, manualSaleAuthorized: true };
  assert.equal(resolveSolicitudStage(signals), "PROCESO");
  assert.equal(resolveSolicitudProcessStage(signals), "VALIDACION_FACIAL");
  for (const variant of [
    { manualSaleAuthorized: false }, { manualSaleAuthorizationId: null }, { dataCreditoAssessmentId: null },
    { solicitudId: 0 }, { manualSaleAuthorizationId: "forged" }, { draftState: "CERRADO", closedReason: "RECHAZADA" },
  ]) assert.equal(resolveSolicitudStage({ ...signals, ...variant }), "RECHAZADA");
  assert.equal(resolveSolicitudStage({ ...signals, veriffStatus: "ERROR" }), "ERROR_TECNICO");
  assert.equal(resolveSolicitudStage({ ...signals, draftState: "CERRADO", closedReason: "DESISTIDA" }), "CANCELADA");
  assert.equal(resolveSolicitudProcessStage({ ...signals, dataCreditoStatus: "PENDING" }), "CONSULTA_PENDIENTE");
});

test("risk dispatcher claims and consumes the manual grant instead of the provider or an older authority", async () => {
  const source = read("lib/datacredito/risk-exception.ts");
  const tree = ts.createSourceFile("risk.ts", source, ts.ScriptTarget.Latest, true);
  const names = ["claimCreditRiskException", "consumeCreditRiskException", "releaseCreditRiskException"];
  const declarations = tree.statements.filter(node => ts.isFunctionDeclaration(node) && names.includes(node.name?.text));
  const loadedModule = { exports: {} };
  const calls = [];
  const match = { solicitudId, assessmentId, exceptionId, documentNumber: "123456789", platform: "IPHONE" };
  const manual = { getActiveManualSaleAuthorizationForDraft: async () => ({ id: exceptionId, authorizationKind: "MANUAL_SALE" }),
    claimManualSaleAuthorization: async input => { calls.push(["claim", input]); return { claimToken: "manual-token" }; },
    consumeManualSaleAuthorization: async (input, tx) => { calls.push(["consume", input, tx]); return true; },
    releaseManualSaleAuthorization: async input => { calls.push(["release", input]); } };
  const code = ts.transpileModule(declarations.map(node => node.getText(tree)).join("\n"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  runInNewContext(code, { module: loadedModule, exports: loadedModule.exports, uuid: () => false,
    require(name) { assert.equal(name, "./manual-sale-authorization"); return manual; } });
  assert.equal((await loadedModule.exports.claimCreditRiskException(match)).claimToken, "manual-token");
  const tx = {};
  assert.equal(await loadedModule.exports.consumeCreditRiskException({ ...match, creditId: 71, claimToken: "manual-token" }, tx), true);
  await loadedModule.exports.releaseCreditRiskException({ ...match, claimToken: "manual-token" });
  assert.deepEqual(calls.map(item => item[0]), ["claim", "consume", "release"]);
  assert.equal(calls[1][2], tx);
  assert.equal(await loadedModule.exports.claimCreditRiskException({ ...match, exceptionId: "another-id" }), null);
  assert.equal(await loadedModule.exports.consumeCreditRiskException({ ...match, exceptionId: "another-id" }, tx), false);
  assert.equal(calls.length, 3);
});
