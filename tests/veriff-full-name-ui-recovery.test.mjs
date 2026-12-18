import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { createCreditProcessStatusPoller } from "../lib/credit-process-status-polling.ts";

const source = await readFile(new URL("../app/dashboard/creditos/credit-factory-console.tsx", import.meta.url), "utf8");
const ast = ts.createSourceFile("factory.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function declaration(name) {
  let result;
  function visit(node) {
    if ((ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) && node.name?.getText(ast) === name) result = node;
    ts.forEachChild(node, visit);
  }
  visit(ast); assert.ok(result, name);
  if (ts.isFunctionDeclaration(result)) return result.getText(ast);
  const initializer = result.initializer;
  return "const " + name + " = " + (ts.isCallExpression(initializer) && initializer.expression.getText(ast) === "useCallback" ? initializer.arguments[0] : initializer).getText(ast) + ";";
}
function effectContaining(marker) {
  let result;
  function visit(node) {
    if (ts.isCallExpression(node) && node.expression.getText(ast) === "useEffect" && node.arguments[0]?.getText(ast).includes(marker)) result = node.arguments[0];
    ts.forEachChild(node, visit);
  }
  visit(ast); assert.ok(result, marker); return result.getText(ast);
}
function processSnapshotCallback() {
  let result;
  function visit(node) {
    if (ts.isCallExpression(node) && node.expression.getText(ast) === "useCreditProcessLiveStatus") {
      result = node.arguments[0].properties.find(property => property.name?.getText(ast) === "onSnapshot")?.initializer;
    }
    ts.forEachChild(node, visit);
  }
  visit(ast); assert.ok(result, "onSnapshot del seguimiento automático"); return result.getText(ast);
}
const names = ["IdentityValidationDialog", "getDataCreditoClientDisplayName", "serializeCreditDraftSaveRequest", "formatCreditDraftSaveError", "VeriffDraftPreparationFailure", "cancelPendingDraftAutosave", "updateEquipmentImeiConfirmation", "synchronizeEquipmentImeiConfirmation", "resolvePersistedDraftStep", "recoverEquipmentImeiConfirmation", "saveDraftPayloadForVeriff", "validateIdentityWithVeriff", "refreshVeriffValidation", "applyVeriffIdentityData", "veriffApprovalCanUnlockClient", "veriffIdentityHasAutofillData", "getDataCreditoVeriffDocumentRejectionMessage"];
const declarations = names.map(declaration).join("\n") + "\nconst applyProcessSnapshot = " + processSnapshotCallback() + ";";
const autosaveEffect = effectContaining("closureFingerprintAtSchedule");
const draftUnmountEffect = effectContaining("() => cancelPendingDraftAutosave(true)");
const pollingEffect = effectContaining("attempts >= VERIFF_POLL_MAX_ATTEMPTS");
const mediaEffect = effectContaining("void refreshVeriffMedia(veriffValidation)");
const fullName = "María del Mar José De la Peña Muñoz del Río";
const effective = { fullName, nameMode: "FULL_NAME_ONLY", names: "", firstSurname: "", secondSurname: "", documentNumber: "123456789", documentType: "CEDULA_DE_CIUDADANIA", missing: [] };
const approval = { documentNumber: "123456789", identity: { original: effective, effective } };
const pending = { id: 42, draftId: 2883, status: "PENDING", sessionUrl: "https://test.invalid/veriff/42", veriffSessionId: "session-42", approved: false, pending: true, decidedAt: null, identityData: null };

function fixture() {
  const requests = []; const timers = new Map(); let timerId = 0;
  const payload = { clienteNombre: fullName, clientePrimerNombre: "", clientePrimerApellido: "", clienteSegundoApellido: "", clienteDocumento: "123456789", clienteTipoDocumento: "CEDULA_DE_CIUDADANIA", dataCreditoAssessmentId: "saved-assessment", clienteTelefono: "3001234567" };
  const context = { Error, AbortController, JSON, React, createPortal: children => children, X: () => null,
    factoryDraftPayload: payload, clienteNombre: fullName, clientePrimerNombre: "", clientePrimerApellido: "", clienteSegundoApellido: "",
    dataCreditoApproval: approval, dataCreditoAssessmentId: "saved-assessment", dataCreditoRequiresVeriff: true,
    draftId: 2883, wizardStep: 4, canAdmin: false, createClientMode: true, simulatorMode: false, deliveryMode: false,
    auco: null, aucoSigned: false, aucoStarted: false, legacyAllowed: true, provider: { process: null, waiting: false },
    imeiDigits: "035809100123456", equipmentImeiConfirmed: true,
    equipmentImeiConfirmation: { draftId: 2883, imei: "035809100123456" },
    equipmentImeiConfirmationRef: { current: { draftId: 2883, imei: "035809100123456" } },
    currentEquipmentDraftIdRef: { current: 2883 }, currentEquipmentImeiRef: { current: "035809100123456" },
    currentDraftDocumentRef: { current: JSON.stringify(["CEDULA_DE_CIUDADANIA", "123456789"]) },
    mobileCaptureSession: null, veriffConfig: { configured: true }, veriffValidation: null, veriffExpectedDraftId: 2883,
    veriffInlineMessage: "", veriffPreparationError: null, veriffSubmitting: false,
    veriffRequestInFlightRef: { current: false }, veriffRefreshGenerationRef: { current: 0 }, veriffRefreshFlightRef: { current: null },
    wizardStepTransitionInFlightRef: { current: false }, wizardStepTransitioning: false,
    draftSaveConflictFingerprintRef: { current: null }, draftSaveTimerRef: { current: null }, draftSaveGenerationRef: { current: 0 }, draftExplicitSaveGenerationRef: { current: 0 }, draftSaveAbortControllerRef: { current: null },
    analystDataSnapshotRef: { current: {} }, analystFinancialSnapshotRef: { current: { draftId: 2883 } }, analystEvidenceSnapshotRef: { current: {} },
    auditedIdentityCorrectionRef: { current: false }, applyingVeriffIdentityRef: { current: false },
    resumeActiveSolicitudFromConflict: () => false, replaceDraftInUrl() {}, synchronizeAnalystDraftData() {},
    dateOnly: value => value || "", normalizeVeriffGender: () => "", normalizeVeriffDocumentType: value => value,
    compareStrictIdentityDocuments: (actual, expected) => ({ ok: actual === expected }),
    veriffIdentityMatchesExpectedDocument: (actual, expected) => actual === expected,
    canAdminMoveFreelyInFactory: false, veriffMissingIdentityMessage: "Aprobada sin datos para autocompletar.", veriffRejectedMessage: "Validación rechazada.",
    VERIFF_REQUEST_TIMEOUT_MS: 15000, VERIFF_IDENTITY_CONFLICT_MESSAGE: "Conflicto de identidad", VERIFF_IDENTITY_MISSING_MESSAGE: "Falta identidad", veriffStatusLabel: validation => validation.status,
    ACTIVE_SOLICITUD_RESUME_MESSAGE: "Retomando solicitud", DRAFT_REQUIRES_DATACREDITO_CODE: "SOLICITUD_REQUIERE_CONSULTA_DATACREDITO",
    draftResumeHydrationRef: { current: false }, dataCreditoFinancialTermsRecovery: false, draftResumeHydrating: false, draftResumeLoadFailed: false,
    firmaSeguroDraftCorrectionPending: false, firmaSeguroSubmitting: false, pendingFirmaSeguroDispatch: null,
    firmaSeguroProcessSent: false, firmaSeguroProcessSigned: false, draftHasMeaningfulData: true,
    veriffMediaRequestedKeyRef: { current: "" },
    applyingDraftRef: { current: false }, nextFactoryStep: { id: 4 }, currentIphoneClosureFingerprint: "closure-fingerprint",
    veriffIdentityFlowEnabled: true, veriffHasFinalDecision: false, VERIFF_POLL_MAX_ATTEMPTS: 12, VERIFF_POLL_BACKOFF_MS: [4000, 6000],
    document: { hidden: false, body: { children: [], style: { overflow: "" } }, activeElement: null, addEventListener() {}, removeEventListener() {} },
    window: { setTimeout(callback, delay) { const id = ++timerId; timers.set(id, { callback, delay }); return id; }, clearTimeout(id) { timers.delete(id); }, requestAnimationFrame() { return 1; }, cancelAnimationFrame() {} },
  };
  const code = declarations + "\nmodule.exports = { " + [...names, "applyProcessSnapshot"].join(", ") + " };";
  for (const name of new Set((code + autosaveEffect).match(/\bset[A-Z]\w+/g) || [])) {
    context[name] = value => { const key = name[3].toLowerCase() + name.slice(4); context[key] = typeof value === "function" ? value(context[key]) : value; };
  }
  let transport = async (url, options) => {
    if (url === "/api/creditos/borradores") return { ok: true, status: 200, data: { item: { id: 2883, payload: JSON.parse(options.body).payload } } };
    if (url === "/api/creditos/veriff") return { ok: true, status: 200, data: { validation: pending } };
    if (url === "/api/creditos/borradores/2883/estado-proceso") return { ok: true, status: 200, data: { ok: true, draftId: 2883,
      revision: { draftUpdatedAt: "2026-10-10T00:00:00Z", processId: null, processUpdatedAt: null, validationId: 42, validationUpdatedAt: "2026-10-10T00:00:00Z" },
      process: null, signatureDispatch: null, pending: false, identityCorrectionPending: false, imeiCorrectionPending: false, financialCorrectionPending: false,
      validation: { ...pending, status: "APPROVED", approved: true, pending: false, decidedAt: "2026-10-10T00:00:00Z", identityDocumentStatus: "match", identityDocumentNumber: "123456789", identityDataAvailable: true, identityData: { firstName: "Otro nombre", lastName: "Otro apellido", documentNumber: "123456789" } } } };
    assert.fail("Unexpected request: " + url);
  };
  context.requestJson = async (url, options = {}) => { requests.push({ url, method: options.method || "GET", body: options.body ? JSON.parse(options.body) : null }); return transport(url, options); };
  const vmContext = { ...context, module: { exports: {} }, require: name => { assert.equal(name, "react/jsx-runtime"); return jsxRuntime; } };
  vmContext.exports = vmContext.module.exports;
  for (const name of new Set((code + autosaveEffect).match(/\bset[A-Z]\w+/g) || [])) vmContext[name] = value => { const key = name[3].toLowerCase() + name.slice(4); vmContext[key] = typeof value === "function" ? value(vmContext[key]) : value; };
  runInNewContext(ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText, vmContext);
  const functions = vmContext.module.exports;
  vmContext.refreshVeriffValidationRef = { current: functions.refreshVeriffValidation };
  function mount(effect) { return runInNewContext(ts.transpileModule("(" + effect + ")()", { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, vmContext); }
  return { context: vmContext, functions, requests, timers, mount, evaluate(name) { return runInNewContext(ts.transpileModule("(() => {" + declaration(name) + "\nreturn " + name + ";})()", { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, vmContext); }, setTransport(value) { transport = value; } };
}
async function flush() { for (let i = 0; i < 8; i++) await Promise.resolve(); }

test("una corrección mantiene bloqueada la firma anterior y el estado vigente confirmado la habilita", () => {
  const f = fixture();
  f.context.firmaSeguroProcessUiState = "signed";
  f.context.firmaSeguroRequiresFirstPaymentDateReissue = false;
  f.context.firmaSeguroIdentityCorrectionPending = false;
  f.context.firmaSeguroFinancialCorrectionPending = false;
  f.context.firmaSeguroDraftCorrectionPending = true;
  assert.equal(f.evaluate("firmaSeguroProcessSigned"), false);
  f.functions.applyProcessSnapshot({ draftId: 2883, validation: null, process: { processUuid: "current-version" }, imeiCorrectionPending: false, identityCorrectionPending: false, financialCorrectionPending: true });
  assert.equal(f.context.firmaSeguroDraftCorrectionPending, false);
  assert.equal(f.evaluate("firmaSeguroProcessSigned"), false);
  f.functions.applyProcessSnapshot({ draftId: 2883, validation: null, process: { processUuid: "current-version" }, imeiCorrectionPending: false, identityCorrectionPending: false, financialCorrectionPending: false });
  assert.equal(f.evaluate("firmaSeguroProcessSigned"), true);
});

test("sin autorización del proveedor legado no se puede generar ni regenerar un QR de Veriff", async () => {
  for (const process of [null, { state: "READY" }, { state: "SIGNED" }]) {
    const f = fixture();
    Object.assign(f.context, { provider: { process, waiting: !process }, auco: process, legacyAllowed: false });
    assert.equal(await f.functions.validateIdentityWithVeriff(), null);
    assert.equal(await f.functions.validateIdentityWithVeriff({ regenerate: true }), null);
    assert.equal(f.requests.length, 0);
  }
});

test("actualizar estados locales no vuelve a consultar la evidencia biométrica al proveedor", () => {
  const f = fixture(); const requested = [];
  f.context.canAdmin = true;
  f.context.canAdminMoveFreelyInFactory = true;
  f.context.veriffHasFinalDecision = true;
  f.context.refreshVeriffMedia = validation => requested.push(validation.id);
  for (let i = 0; i < 6; i++) {
    f.context.veriffValidation = { ...pending, status: "APPROVED", approved: true, pending: false, updatedAt: String(i) };
    f.mount(mediaEffect);
  }
  assert.deepEqual(requested, [42]);
  f.context.veriffValidation = { ...f.context.veriffValidation, id: 43, veriffSessionId: "new-session" };
  f.mount(mediaEffect);
  assert.deepEqual(requested, [42, 43], "una validación nueva conserva el acceso a su propia evidencia");
});

test("full provider name saves before Veriff and polling preserves it without creating another session", async () => {
  const f = fixture();
  await f.functions.validateIdentityWithVeriff();
  assert.deepEqual(f.requests.map(item => item.url), ["/api/creditos/borradores", "/api/creditos/veriff", "/api/creditos/borradores"]);
  assert.equal(f.requests[0].body.payload.clienteNombre, fullName);
  assert.equal(f.requests[0].body.payload.clientePrimerNombre, ""); assert.equal(f.requests[0].body.payload.clientePrimerApellido, "");
  assert.equal(f.requests[1].body.draftId, 2883); assert.equal(f.requests[2].body.payload.veriffValidationId, 42);
  assert.equal(f.context.veriffPreparationError, null);
  assert.equal(f.mount(pollingEffect), undefined, "Nueva venta desactiva el polling antiguo que consultaba al proveedor");
  assert.equal(f.timers.size, 0);
  const poller = createCreditProcessStatusPoller({
    binding: { draftId: 2883, validationId: 42 }, canRead: () => true, isPending: () => true,
    read: async () => (await f.context.requestJson("/api/creditos/borradores/2883/estado-proceso")).data,
    onSnapshot: f.functions.applyProcessSnapshot, onConnection() {},
    schedule: (callback, delay) => f.context.window.setTimeout(callback, delay),
    cancel: timer => f.context.window.clearTimeout(timer),
  });
  await poller.start();
  assert.equal(f.requests.at(-1).url, "/api/creditos/borradores/2883/estado-proceso");
  assert.equal(f.context.veriffValidation.approved, true);
  assert.equal(f.context.clienteNombre, fullName); assert.equal(f.context.clientePrimerNombre, ""); assert.equal(f.context.clientePrimerApellido, "");
  assert.equal(f.requests.filter(item => item.url === "/api/creditos/veriff").length, 1);
  assert.equal(f.requests.some(item => item.url === "/api/creditos/veriff/42"), false);
  assert.equal(f.requests.some(item => item.url.includes("datacredito")), false);
  assert.equal(f.timers.size, 0, "la aprobación terminal detiene las consultas");
  poller.dispose();
});

test("la aprobación de identidad puede reprogramar el autosave mientras se guarda su validación", async () => {
  const f = fixture(); let finishValidationSave; let draftSaves = 0;
  const approved = { ...pending, status: "APPROVED", approved: true, pending: false,
    trusted: true, decidedAt: "2026-10-10T00:00:00Z", identityDocumentStatus: "match",
    identityDocumentNumber: "123456789", identityDataAvailable: true,
    identityData: { firstName: "María", lastName: "De la Peña", documentNumber: "123456789" } };
  f.setTransport(async (url, options) => {
    if (url === "/api/creditos/veriff") return { ok: true, status: 200, data: { validation: approved } };
    assert.equal(url, "/api/creditos/borradores");
    const item = { id: 2883, payload: JSON.parse(options.body).payload };
    if (++draftSaves === 1) return { ok: true, status: 200, data: { item } };
    return new Promise(resolve => { finishValidationSave = () => resolve({ ok: true, status: 200, data: { item } }); });
  });
  const cleanup = f.mount(autosaveEffect);
  const validating = f.functions.validateIdentityWithVeriff();
  await flush();
  assert.equal(f.context.veriffValidation.approved, true, "la respuesta de identidad ya actualizó el estado");
  assert.equal(typeof finishValidationSave, "function");
  const generationDuringSave = f.context.draftSaveGenerationRef.current;
  cleanup();
  f.context.factoryDraftPayload = { ...f.context.factoryDraftPayload, veriffValidationId: approved.id };
  f.mount(autosaveEffect);
  assert.ok(f.context.draftSaveGenerationRef.current > generationDuringSave,
    "se ejecutó la cancelación real del autosave al cambiar la validación");
  finishValidationSave();
  const validation = await validating;
  assert.equal(validation?.id, approved.id);
  assert.equal(f.context.veriffInlineMessage, "");
  assert.equal(f.context.veriffPreparationError, null);
  assert.equal(f.context.draftStatus, "saved");
  assert.equal(f.context.draftErrorMessage, "");
  assert.equal(f.context.notice.tone, "emerald");
  assert.equal(f.requests.filter(request => request.url === "/api/creditos/veriff").length, 1);
  assert.equal(f.requests.some(request => request.url.includes("datacredito")), false);
});

test("el envío de firma pausa el autosave de identidad y lo permite al resolver el pendiente", async () => {
  const dispatch = { id: "11111111-1111-4111-8111-111111111111", pending: true,
    createdAt: "2026-10-20T16:39:50Z", updatedAt: "2026-10-20T16:39:50Z",
    hasReceipt: false, hasProviderLocator: false, failureStage: null };
  for (const state of [
    { firmaSeguroSubmitting: true },
    { pendingFirmaSeguroDispatch: { ...dispatch, status: "PREPARING", canResume: true } },
    { pendingFirmaSeguroDispatch: { ...dispatch, status: "UNCERTAIN", canResume: false } },
  ]) {
    const f = fixture();
    f.context.veriffValidation = { ...pending, status: "APPROVED", approved: true, pending: false };
    f.mount(autosaveEffect);
    assert.equal(f.timers.size, 1, "la identidad aprobada conserva el guardado normal antes del envío");

    Object.assign(f.context, state);
    f.mount(autosaveEffect);
    assert.equal(f.timers.size, 0, "un envío en curso o reservado cancela el guardado programado");
    await flush();
    assert.equal(f.requests.length, 0, "el contrato preparado no genera otro guardado ni consulta de identidad");

    f.context.firmaSeguroSubmitting = false;
    f.context.pendingFirmaSeguroDispatch = null;
    f.mount(autosaveEffect);
    assert.equal(f.timers.size, 1, "resolver el envío permite programar el guardado nuevamente");
    const [id, timer] = [...f.timers][0]; f.timers.delete(id); timer.callback(); await flush();
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].url, "/api/creditos/borradores");
    assert.equal(f.requests[0].body.payload.clienteNombre, fullName);
    assert.equal(f.context.draftStatus, "saved");
  }
});

test("salir del formulario invalida un guardado pendiente aunque no cambie la solicitud", async () => {
  const f = fixture(); let finish;
  f.setTransport((_url, options) => new Promise(resolve => {
    finish = () => resolve({ ok: true, status: 200,
      data: { item: { id: 2883, payload: JSON.parse(options.body).payload } } });
  }));
  const unmount = f.mount(draftUnmountEffect);
  const saving = f.functions.saveDraftPayloadForVeriff(f.context.factoryDraftPayload, 4, 2883);
  const rejected = assert.rejects(saving, /solicitud cambió/);
  unmount(); finish(); await rejected;
  assert.notEqual(f.context.draftStatus, "saved");
  assert.equal(f.context.draftId, 2883);
});

test("restaurar identidad consulta sólo el estado local y conserva el nombre completo del proveedor", async () => {
  const f = fixture();
  f.context.veriffValidation = pending;
  const validation = await f.functions.refreshVeriffValidation(42, { expectedDraftId: 2883, silent: true });
  assert.equal(validation.approved, true);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].url, "/api/creditos/borradores/2883/estado-proceso");
  assert.equal(f.requests[0].method, "GET");
  assert.equal(f.context.clienteNombre, fullName);
  assert.equal(f.context.clientePrimerNombre, "");
  assert.equal(f.context.clientePrimerApellido, "");
});

test("a draft409 is a save failure with the actual message and no Veriff session or query", async () => {
  const f = fixture(); const message = "La identidad de esta solicitud requiere revisión.";
  f.setTransport(async () => ({ ok: false, status: 409, data: { code: "SOLICITUD_IDENTIDAD_INMUTABLE", error: message } }));
  await f.functions.validateIdentityWithVeriff();
  assert.equal(f.requests.length, 1); assert.equal(f.requests[0].url, "/api/creditos/borradores");
  const expectedMessage = message + " Código: SOLICITUD_IDENTIDAD_INMUTABLE.";
  assert.equal(f.context.veriffPreparationError, expectedMessage); assert.equal(f.context.veriffInlineMessage, "");
  assert.equal(f.context.draftStatus, "error"); assert.equal(f.context.draftErrorMessage, expectedMessage);
  const html = renderToStaticMarkup(React.createElement(f.functions.VeriffDraftPreparationFailure, { message, onRetry() {}, onBack() {} }));
  assert.ok(html.includes(message)); assert.ok(html.includes("Reintentar guardado"));
  assert.ok(!html.includes("Conexion interrumpida")); assert.ok(!html.includes("Regenerar QR"));
  f.mount(autosaveEffect); assert.equal(f.timers.size, 0);
  assert.equal(f.requests.length, 1);
});

test("autosave does not retry an unchanged409 but a changed payload, step, scope or manual save can retry", async () => {
  const f = fixture();
  f.setTransport(async () => ({ ok: false, status: 409, data: { error: "Conflicto de guardado" } }));
  const rejected = f.functions.serializeCreditDraftSaveRequest({ draftId: 2883, currentStep: 4, payload: f.context.factoryDraftPayload });
  f.context.draftSaveConflictFingerprintRef.current = rejected;
  f.mount(autosaveEffect); assert.equal(f.timers.size, 0);
  f.context.factoryDraftPayload = { ...f.context.factoryDraftPayload, clienteTelefono: "3011234567" };
  f.mount(autosaveEffect); assert.equal(f.timers.size, 1);
  const [id, timer] = [...f.timers][0]; f.timers.delete(id); timer.callback(); await flush();
  assert.equal(f.requests.length, 1); assert.equal(f.context.draftStatus, "error");
  f.mount(autosaveEffect); assert.equal(f.timers.size, 0);
  assert.notEqual(f.functions.serializeCreditDraftSaveRequest({ draftId: 2883, currentStep: 5, payload: f.context.factoryDraftPayload }), f.context.draftSaveConflictFingerprintRef.current);
  assert.notEqual(f.functions.serializeCreditDraftSaveRequest({ draftId: 2883, currentStep: 4, payloadScope: "DELIVERY_EVIDENCE", payload: f.context.factoryDraftPayload }), f.context.draftSaveConflictFingerprintRef.current);
  f.setTransport(async (_url, options) => ({ ok: true, status: 200, data: { item: { id: 2883, payload: JSON.parse(options.body).payload } } }));
  await f.functions.saveDraftPayloadForVeriff(f.context.factoryDraftPayload, 4, 2883);
  assert.equal(f.requests.length, 2); assert.equal(f.context.draftSaveConflictFingerprintRef.current, null);
});


test("document-only trusted approval unlocks the same draft and cedula without name autofill", () => {
  const f = fixture();
  const validation = { ...pending, approved: true, trusted: true, decidedAt: "2026-10-10T00:00:00Z", identityData: null,
    identityDataAvailable: false, identityDocumentStatus: "match", identityDocumentNumber: "123456789" };
  assert.equal(f.functions.veriffApprovalCanUnlockClient(validation, 2883, "123456789"), true);
  for (const invalid of [ { ...validation, trusted: false }, { ...validation, draftId: 9999 },
    { ...validation, identityDocumentNumber: "987654321" }, { ...validation, approved: false },
    { ...validation, decidedAt: null }, { ...validation, identityDocumentStatus: "missing" } ]) {
    assert.equal(f.functions.veriffApprovalCanUnlockClient(invalid, 2883, "123456789"), false);
  }
});

test("save and connection errors expose the actual dialog close button and Escape without making requests", () => {
  const f = fixture();
  const effects = []; const listeners = new Map(); let closed = 0;
  f.context.useRef = value => ({ current: value }); f.context.useEffect = callback => effects.push(callback);
  f.context.document.addEventListener = (name, callback) => listeners.set(name, callback);
  f.context.document.removeEventListener = name => listeners.delete(name);
  const element = f.functions.IdentityValidationDialog({ open: true, dismissible: true, onClose: () => closed++, children: "Error recuperable" });
  function find(node) {
    if (!node || typeof node !== "object") return null;
    if (node.props?.["aria-label"] === "Cerrar ventana de validacion") return node;
    return React.Children.toArray(node.props?.children).map(find).find(Boolean);
  }
  assert.ok(find(element)); find(element).props.onClick(); assert.equal(closed, 1);
  effects[0](); const cleanup = effects[1]();
  listeners.get("keydown")({ key: "Escape", preventDefault() {} }); assert.equal(closed, 2);
  cleanup(); assert.equal(f.requests.length, 0);
});
