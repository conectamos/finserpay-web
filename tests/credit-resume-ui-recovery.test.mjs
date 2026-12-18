import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { createJiti } from "jiti";
import ts from "typescript";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readProjectFile = (file) => readFile(path.join(projectRoot, file), "utf8");
const jiti = createJiti(import.meta.url, { alias: { "@": projectRoot } });

function sourceBlock(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.ok(start >= 0, `No se encontró ${startMarker}`);
  assert.ok(end > start, `No se encontró ${endMarker}`);
  return source.slice(start, end);
}

function autosaveBlock(source) {
  const fingerprint = source.indexOf("const closureFingerprintAtSchedule =");
  const start = source.lastIndexOf("useEffect(() => {", fingerprint);
  const end = source.indexOf("const handleDataCreditoBypass", fingerprint);
  assert.ok(fingerprint >= 0 && start >= 0 && end > fingerprint);
  return source.slice(start, end);
}

async function restoredApprovalFixture(snapshotOverrides = {}) {
  const source = await readProjectFile("app/dashboard/creditos/credit-factory-console.tsx");
  const handler = sourceBlock(source, "const handleDataCreditoApproved = async", "const openLookupCredit =");
  const factory = jiti("../lib/credit-factory.ts");
  const { resolveCreditPolicyFinancialSettings } = jiti("../lib/credit-policy-financial-settings.ts");
  const { hasCurrentCreditOriginationTerms } = jiti("../lib/credit-current-origination-terms.ts");
  const financialSettings = { calculoVersion: "ARES_FRANCES_V1", tasaInteresEa: 29.66,
    fianzaTotalPorcentaje: 60, seguroCuotaPorcentaje: 0.03, frecuenciaPago: "QUINCENAL",
    tasaPeriodoDecimales: 6, redondeoComercial: { modo: "PISO", multiplo: 50 } };
  const result = { solicitudId: 92, assessmentId: "approved-original", platform: "IPHONE",
    documentNumber: "123456789", firstSurname: "PRUEBA",
    offer: { installmentCount: 24, suretyPercentage: 60, initialPaymentPercentage: 20,
      maxFinancedAmount: 3000000, maxInstallmentAmount: 250000, policyVersion: 3, financialSettings },
    identity: { effective: { nameMode: "STRUCTURED", names: "CLIENTE", firstSurname: "PRUEBA", secondSurname: "FICTICIO" } } };
  const snapshot = { draftId: 92, assessmentId: "approved-original", plazoMeses: "10",
    frecuenciaPago: "MENSUAL", fechaPrimerPago: "2026-12-10", fianzaPorcentaje: "60",
    wizardStep: 3, veriffValidationId: null, ...snapshotOverrides };
  const calls = { currentTerms: 0, cancelAutosave: [], hydration: [], state: {} };
  const context = {
    module: { exports: {} },
    hasStartedAucoProcess: jiti("../lib/auco/summary.ts").hasStartedAucoProcess,
    aucoIphonePlanLocked: false,
    normalizeCreditInstallments: factory.normalizeCreditInstallments,
    parseCreditInstallmentSelection: factory.parseCreditInstallmentSelection,
    normalizePaymentFrequency: factory.normalizePaymentFrequency,
    DEFAULT_CREDIT_INSTALLMENTS: factory.DEFAULT_CREDIT_INSTALLMENTS,
    MAX_CREDIT_INSTALLMENTS: factory.MAX_CREDIT_INSTALLMENTS,
    resolveCreditPolicyFinancialSettings,
    hasCurrentCreditOriginationTerms: settings => {
      calls.currentTerms += 1;
      return hasCurrentCreditOriginationTerms(settings);
    },
    dataCreditoFinancialTermsRecovery: true,
    restoredDraftSnapshotRef: { current: snapshot },
    applyingDraftRef: { current: false }, pendingDraftFinancialTermsRef: { current: null },
    auditedIdentityCorrectionRef: { current: null }, preservedCanonicalClientNameRef: { current: null },
    draftId: 92, dataCreditoAssessmentId: "approved-original", editingDataCreditoNames: false,
    dataCreditoCreditCreationMode: true, wizardStep: 1,
    plazoMeses: "24", frecuenciaPagoCredito: "QUINCENAL", fechaPrimerPago: "2027-01-01",
    globalCreditSettings: { ...financialSettings, calculoVersion: "ARES_FRANCES_V2",
      tasaInteresEa: 29.24, fianzaTotalPorcentaje: 75, fianzaCuotaPorcentaje: 5 },
    cancelPendingDraftAutosave: value => calls.cancelAutosave.push(value),
    updateDraftResumeHydration: value => calls.hydration.push(value),
  };
  for (const name of ["DataCreditoAssessmentId", "DataCreditoResumeErrorCode", "DataCreditoApproval",
    "DataCreditoBypassed", "ClienteTipoDocumento", "ClienteDocumento", "ClientePrimerApellido",
    "ClientePrimerNombre", "ClienteSegundoApellido", "EditingDataCreditoNames", "FianzaPorcentaje",
    "PlazoMeses", "FechaPrimerPago", "WizardStep", "Notice", "VeriffRestoreFailure", "VeriffInlineMessage", "DraftResumeLoadFailed"]) {
    calls.state[name] = [];
    context[`set${name}`] = value => calls.state[name].push(value);
  }
  runInNewContext(ts.transpileModule(handler + "\nmodule.exports = handleDataCreditoApproved;", {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, context);
  return { submit: () => context.module.exports(result), result, snapshot, calls, context };
}

test("retomar el mismo assessment conserva la oferta y el paso guardados aunque quede una marca de renovación", async () => {
  const fixture = await restoredApprovalFixture();
  const originalResult = structuredClone(fixture.result);
  const originalSnapshot = structuredClone(fixture.snapshot);
  await fixture.submit();
  const { calls, context } = fixture;
  assert.equal(calls.currentTerms, 0, "rehidratar la aprobación vinculada no exige términos de una nueva oferta");
  assert.deepEqual(calls.cancelAutosave, [true]);
  assert.deepEqual(calls.state.DataCreditoAssessmentId, ["approved-original"]);
  assert.deepEqual(calls.state.DataCreditoResumeErrorCode, [null]);
  assert.deepEqual(calls.state.WizardStep, [3], "debe restaurar el paso previo, no tomar la rama de renovación");
  assert.deepEqual(calls.state.PlazoMeses, ["10"]);
  assert.deepEqual(calls.state.FechaPrimerPago, ["2026-12-10"]);
  assert.deepEqual(calls.state.FianzaPorcentaje, ["60"]);
  assert.deepEqual(calls.state.Notice, [], "no debe presentar la aprobación histórica como oferta renovada");
  assert.equal(calls.state.DataCreditoApproval.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(calls.state.DataCreditoApproval[0])), {
    ...originalResult, offer: { ...originalResult.offer,
      financialSettings: { ...originalResult.offer.financialSettings, frecuenciaPago: "MENSUAL" } },
  });
  assert.deepEqual(JSON.parse(JSON.stringify(context.pendingDraftFinancialTermsRef.current)), {
    documento: "123456789", plazoMeses: "10", fechaPrimerPago: "2026-12-10",
    frecuenciaPago: "MENSUAL", fianzaPorcentaje: "60", policyControlled: true, restoringDraft: true,
  });
  assert.deepEqual(fixture.result, originalResult);
  assert.deepEqual(fixture.snapshot, originalSnapshot, "la hidratación no modifica el snapshot original");
  assert.equal(context.restoredDraftSnapshotRef.current, null, "el snapshot temporal se consume al completar la restauración");
  assert.deepEqual(calls.hydration, [false]);
});

test("retomar un iPhone con AUCO iniciado conserva 48 cuotas aunque la oferta actual solo muestre 24", async () => {
  for (const auco of [{ state: "READY", ticketActive: true }, { state: "FACE_PENDING" },
    { state: "SIGN_PENDING" }, { state: "SIGNED", signed: true }]) {
    const fixture = await restoredApprovalFixture({ auco, wizardStep: 4, plazoMeses: "48" });
    await fixture.submit();
    assert.deepEqual(fixture.calls.state.PlazoMeses, ["48"], auco.state);
    assert.deepEqual(fixture.calls.state.FechaPrimerPago, ["2026-12-10"]);
    assert.equal(fixture.context.pendingDraftFinancialTermsRef.current.plazoMeses, "48");
    assert.equal(fixture.calls.state.DataCreditoApproval[0].offer.installmentCount, 24);
    assert.deepEqual(fixture.calls.hydration, [false]);
  }
  for (const [platform, state] of [["IPHONE", "READY"], ["ANDROID", "SIGNED"]]) {
    const fixture = await restoredApprovalFixture({ auco: { state }, plazoMeses: "48" });
    fixture.result.platform = platform;
    await fixture.submit();
    assert.deepEqual(fixture.calls.state.PlazoMeses, ["24"]);
  }
});

test("un plazo de AUCO ausente o inválido detiene la restauración en vez de inventar cuotas", async () => {
  for (const plazoMeses of ["", "0", "3.5", "61"]) {
    const fixture = await restoredApprovalFixture({ auco: { state: "SIGN_PENDING" }, plazoMeses });
    await fixture.submit();
    assert.deepEqual(fixture.calls.state.PlazoMeses, []);
    assert.deepEqual(fixture.calls.state.DataCreditoApproval, []);
    assert.match(fixture.calls.state.Notice[0].text, /plazo guardado de AUCO/);
    assert.deepEqual(fixture.calls.state.DraftResumeLoadFailed, [true]);
    assert.deepEqual(fixture.calls.hydration, [false]);
  }
});

test("el iPhone recupera el plazo, la inicial y la fecha del folio verificado sin copiar valores de otra venta", async () => {
  const source = await readProjectFile("app/dashboard/creditos/credit-factory-console.tsx");
  const restore = sourceBlock(source, 'const payloadPlatform = value("plataformaDispositivo")', "setFirmaSeguroSignedCorrectionFrequency(");
  const script = ts.transpileModule(restore + "\n({ restoredInstallments, restoredFirstPaymentDate, restoredPaymentFrequency, signedPlan });", {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const factory = jiti("../lib/credit-factory.ts");
  const { hasStartedAucoProcess } = jiti("../lib/auco/summary.ts");
  const payload = { plataformaDispositivo: "IPHONE", valorEquipoTotal: "3200000", plazoMeses: "24",
    cuotaInicial: "1050000", fechaPrimerPago: "2026-12-30", frecuenciaPago: "MENSUAL" };
  const remission = { numeroCuotas: 48, valorVenta: 3200000, valorInicial: 960000, valorCuota: 95600,
    fechaPrimerPago: "2027-01-02", frecuenciaPago: "QUINCENAL" };
  const signed = { state: "SIGNED", signed: true, identityApproved: true, financialTermsChecksum: "test", remission };
  const run = (assigned, changes = {}) => runInNewContext(script, {
    hasStartedAucoProcess, assigned, devicePlatform: "android", plazoMeses: "6",
    value: key => ({ ...payload, ...changes })[key] ?? "", iphonePlanDefaultsLockedRef: { current: false },
    MAX_CREDIT_INSTALLMENTS: factory.MAX_CREDIT_INSTALLMENTS, parseCreditInstallmentSelection: factory.parseCreditInstallmentSelection,
  });
  const result = run(signed);
  assert.equal(result.restoredInstallments, "48");
  assert.equal(result.restoredFirstPaymentDate, remission.fechaPrimerPago);
  assert.equal(result.restoredPaymentFrequency, remission.frecuenciaPago);
  assert.equal(result.signedPlan.valorInicial, remission.valorInicial);
  assert.equal(run({ state: "SIGN_PENDING" }).restoredInstallments, "24");
  assert.throws(() => run({ state: "SIGN_PENDING" }, { plazoMeses: "" }), /verificar el plan/);
  assert.throws(() => run(signed, { valorEquipoTotal: "1000000" }), /verificar el plan/);
  for (const change of [{ identityApproved: false }, { financialTermsChecksum: "" }, { remission: null }]) {
    assert.throws(() => run({ ...signed, ...change }), /verificar el plan/);
  }
  assert.equal(run(signed, { plataformaDispositivo: "ANDROID" }).restoredInstallments, "24");
});

test("la marca de renovación sigue exigiendo términos vigentes si cambia la solicitud o el assessment", async () => {
  for (const snapshot of [{ draftId: 93 }, { assessmentId: "another-assessment" }]) {
    const fixture = await restoredApprovalFixture(snapshot);
    await fixture.submit();
    assert.equal(fixture.calls.currentTerms, 1);
    assert.deepEqual(fixture.calls.state.DataCreditoApproval, []);
    assert.deepEqual(fixture.calls.state.WizardStep, []);
    assert.equal(fixture.context.restoredDraftSnapshotRef.current, fixture.snapshot);
    assert.deepEqual(fixture.calls.hydration, []);
    assert.equal(fixture.calls.state.Notice.length, 1);
    assert.match(fixture.calls.state.Notice[0].text, /condiciones anteriores/);
  }
});

test("la expiración conserva el assessment canónico hasta que el gate la confirme", async () => {
  const factory = await readProjectFile(
    "app/dashboard/creditos/credit-factory-console.tsx"
  );
  const timer = sourceBlock(
    factory,
    "const invalidateExpiredAssessment = () => {",
    "const delay = Number.isFinite(expiresAt)"
  );
  const invalidated = sourceBlock(
    factory,
    "const handleDataCreditoAssessmentInvalidated = () => {",
    "const handleDataCreditoApproved = async"
  );

  assert.match(timer, /setDataCreditoApproval\(null\)/);
  assert.doesNotMatch(timer, /setDataCreditoAssessmentId\(null\)/);
  assert.match(invalidated, /setDataCreditoApproval\(null\)/);
  assert.doesNotMatch(invalidated, /setDataCreditoAssessmentId\(null\)/);
});

test("una reconsulta expirada no permite cambiar la identidad del borrador", async () => {
  const gate = await readProjectFile(
    "app/dashboard/creditos/datacredito-prequalification-gate.tsx"
  );

  assert.match(
    gate,
    /disabled=\{[\s\S]{0,120}isSubmitting \|\|[\s\S]{0,120}initialSolicitudId && normalizedInitialDocument/
  );
  assert.match(
    gate,
    /disabled=\{[\s\S]{0,120}isSubmitting \|\|[\s\S]{0,120}initialSolicitudId && normalizedInitialSurname/
  );
});

test("un error al cargar la solicitud reintenta el borrador y no DataCrédito", async () => {
  const factory = await readProjectFile(
    "app/dashboard/creditos/credit-factory-console.tsx"
  );
  const loadDraft = sourceBlock(
    factory,
    "const loadDraft = async () => {",
    "void loadDraft();"
  );
  const loadErrorPanel = sourceBlock(
    factory,
    "{dataCreditoDraftLoadFailed ? (",
    ") : dataCreditoDraftLoading ? ("
  );
  const autosave = autosaveBlock(factory);

  assert.match(loadDraft, /setDraftResumeLoadFailed\(false\)/);
  assert.match(loadDraft, /setDraftResumeLoadFailed\(true\)/);
  assert.match(factory, /draftLoadRetryKey, initialDraftId/);
  assert.match(loadErrorPanel, /No se pudo cargar la solicitud/);
  assert.match(loadErrorPanel, /setDraftLoadRetryKey\(\(current\) => current \+ 1\)/);
  assert.match(loadErrorPanel, /no realiza una[\s\S]*nueva consulta a DataCrédito/);
  assert.doesNotMatch(loadErrorPanel, /DatacreditoPrequalificationGate/);
  assert.match(autosave, /draftResumeLoadFailed/);
});

test("si Veriff no se restaura, conserva los pasos previos y vuelve al paso interno 4", async () => {
  const factory = await readProjectFile(
    "app/dashboard/creditos/credit-factory-console.tsx"
  );
  const restore = sourceBlock(
    factory,
    "if (restoredDraftSnapshot.veriffValidationId) {",
    "} finally {"
  );
  const retry = sourceBlock(
    factory,
    "const retryRestoredVeriffValidation = async () => {",
    "const goToStep ="
  );

  assert.match(
    restore,
    /if \(!restoredValidation\) \{[\s\S]*restoredDraftSnapshot\.wizardStep >= 4[\s\S]*\? 4[\s\S]*: restoredDraftSnapshot\.wizardStep/
  );
  assert.match(restore, /setVeriffRestoreFailure\(\{/);
  assert.match(
    restore,
    /!veriffApprovalCanUnlockClient\([\s\S]*restoredDraftSnapshot\.wizardStep >= 4[\s\S]*\? 4[\s\S]*: restoredDraftSnapshot\.wizardStep/
  );
  assert.match(
    restore,
    /dataCreditoCreditCreationMode &&[\s\S]*restoredDraftSnapshot\.wizardStep >= 4[\s\S]*setWizardStep\(4\)/
  );
  assert.doesNotMatch(restore, /setWizardStep\(1\)/);
  assert.doesNotMatch(restore, /dataCreditoRequiresVeriff/);
  assert.match(retry, /refreshVeriffValidation\(failure\.validationId/);
  assert.match(
    retry,
    /approvalRecovered[\s\S]*\? clampWizardStep\(failure\.targetStep\)[\s\S]*: clampWizardStep\(failure\.targetStep >= 4 \? 4 : failure\.targetStep\)/
  );
  assert.match(factory, /paso 3: identidad y firma/);
  assert.match(factory, /Reintentar validación facial/);
});

test("requestJson cancela esperas colgadas sin recortar cargas ni el cierre", async () => {
  const factory = await readProjectFile(
    "app/dashboard/creditos/credit-factory-console.tsx"
  );
  const requestJson = sourceBlock(
    factory,
    "type RequestJsonInit = RequestInit & {",
    "const CREDIT_CREATE_RECOVERY_DELAYS_MS"
  );
  const loadDraft = sourceBlock(
    factory,
    "const loadDraft = async () => {",
    "void loadDraft();"
  );

  assert.match(requestJson, /timeoutMs\?: number/);
  assert.match(requestJson, /new AbortController\(\)/);
  assert.match(requestJson, /callerSignal\?\.addEventListener\("abort"/);
  assert.match(requestJson, /REQUEST_JSON_UPLOAD_TIMEOUT_MS = 180_000/);
  assert.match(requestJson, /requestInit\.body instanceof FormData/);
  assert.match(requestJson, /timedOut = true;[\s\S]*requestController\.abort\(\)/);
  assert.match(loadDraft, /timeoutMs: 20_000/);
  assert.match(factory, /requestJson<CreateCreditResponse>[\s\S]*?timeoutMs: 120_000/);
});

test("la actualización Veriff es single-flight y descarta respuestas obsoletas", async () => {
  const factory = await readProjectFile(
    "app/dashboard/creditos/credit-factory-console.tsx"
  );
  const refresh = sourceBlock(
    factory,
    "const refreshVeriffValidation = (",
    "const validateIdentityWithVeriff = async"
  );

  assert.match(refresh, /activeFlight\?\.validationId === validationId/);
  assert.match(refresh, /return activeFlight\.promise/);
  assert.match(refresh, /veriffRefreshGenerationRef\.current !== refreshGeneration/);
  assert.match(refresh, /timeoutMs: VERIFF_REQUEST_TIMEOUT_MS/);
  assert.doesNotMatch(refresh, /refreshVeriffMedia\(/);
  assert.ok(
    (factory.match(/veriffRefreshGenerationRef\.current \+= 1/g) || []).length >= 6,
    "crear, limpiar o cambiar de solicitud debe invalidar cualquier respuesta pendiente"
  );
});

test("el polling Veriff tiene backoff, límite y se pausa con la pestaña oculta", async () => {
  const factory = await readProjectFile(
    "app/dashboard/creditos/credit-factory-console.tsx"
  );
  const polling = sourceBlock(
    factory,
    "const refreshVeriffValidationRef = useRef(refreshVeriffValidation);",
    "const clampWizardStep ="
  );

  assert.match(factory, /VERIFF_POLL_BACKOFF_MS = \[4_000, 6_000, 10_000, 15_000, 30_000\]/);
  assert.match(factory, /VERIFF_POLL_MAX_ATTEMPTS = 12/);
  assert.match(polling, /document\.hidden/);
  assert.match(polling, /attempts >= VERIFF_POLL_MAX_ATTEMPTS/);
  assert.match(polling, /window\.setTimeout/);
  assert.match(polling, /visibilitychange/);
  assert.doesNotMatch(polling, /window\.setInterval/);
  assert.doesNotMatch(polling, /refreshVeriffMedia\(/);
});

test("la evidencia Veriff solo se consulta para admin central y tras un estado final", async () => {
  const factory = await readProjectFile(
    "app/dashboard/creditos/credit-factory-console.tsx"
  );
  const mediaRefresh = sourceBlock(
    factory,
    "const refreshVeriffMedia = useCallback",
    "const saveDraftPayloadForVeriff"
  );

  assert.match(mediaRefresh, /if \(!canAdminMoveFreelyInFactory\)/);
  assert.match(mediaRefresh, /!veriffHasFinalDecision/);
  assert.match(mediaRefresh, /void refreshVeriffMedia\(veriffValidation\)/);
});

test("el conflicto canónico recarga una sola vez la solicitud indicada por el servidor", async () => {
  const factory = await readProjectFile(
    "app/dashboard/creditos/credit-factory-console.tsx"
  );
  const redirect = sourceBlock(
    factory,
    "const resumeActiveSolicitudFromConflict = useCallback(",
    "const clienteTipoDocumentoLabel ="
  );

  assert.match(redirect, /result\.status !== 409/);
  assert.match(
    redirect,
    /result\.data\?\.code !== ACTIVE_SOLICITUD_CONFLICT_CODE/
  );
  assert.match(redirect, /!Number\.isSafeInteger\(resumeSolicitudId\)/);
  assert.match(redirect, /resumeSolicitudId <= 0/);
  assert.match(redirect, /resumeSolicitudId === attemptedId/);
  assert.match(
    redirect,
    /if \(activeSolicitudRedirectingRef\.current\) return true;[\s\S]*activeSolicitudRedirectingRef\.current = true;/
  );
  assert.match(redirect, /cancelPendingDraftAutosave\(true\)/);
  assert.match(redirect, /params\.set\("draft", String\(resumeSolicitudId\)\)/);
  assert.match(redirect, /window\.location\.replace\(/);
  assert.equal(
    (redirect.match(/window\.location\.replace\(/g) || []).length,
    1,
    "el helper debe ordenar una sola navegación aunque coincidan varios guardados"
  );

  const cancelAutosave = sourceBlock(factory,
    "const cancelPendingDraftAutosave = useCallback(",
    "useEffect(() => () => cancelPendingDraftAutosave(true)");
  const calls = { clearedTimers: [], aborts: 0, navigation: [] };
  const context = {
    module: { exports: {} }, URLSearchParams,
    useCallback: callback => callback,
    ACTIVE_SOLICITUD_CONFLICT_CODE: "ACTIVE_SOLICITUD_EXISTS",
    ACTIVE_SOLICITUD_RESUME_MESSAGE: "Retomando solicitud",
    activeSolicitudRedirectingRef: { current: false },
    draftSaveTimerRef: { current: 5 },
    draftSaveGenerationRef: { current: 8 },
    draftExplicitSaveGenerationRef: { current: 11 },
    draftSaveAbortControllerRef: { current: { abort: () => { calls.aborts += 1; } } },
    setDraftStatus: () => {}, setDraftErrorMessage: () => {}, setNotice: () => {},
    window: {
      clearTimeout: id => calls.clearedTimers.push(id),
      location: { search: "?mode=create-client&platform=iphone&draft=91", pathname: "/dashboard/creditos", hash: "#firma",
        replace: href => calls.navigation.push(href) },
    },
  };
  runInNewContext(ts.transpileModule(cancelAutosave + redirect + "\nmodule.exports = resumeActiveSolicitudFromConflict;", {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, context);
  const resume = context.module.exports;
  for (const result of [{ status: 200 }, { status: 409, data: { code: "OTHER", resumeSolicitudId: 92 } },
    { status: 409, data: { code: context.ACTIVE_SOLICITUD_CONFLICT_CODE, resumeSolicitudId: 0 } },
    { status: 409, data: { code: context.ACTIVE_SOLICITUD_CONFLICT_CODE, resumeSolicitudId: 91 } }]) {
    assert.equal(resume(result, 91), false);
  }
  assert.equal(context.draftExplicitSaveGenerationRef.current, 11);
  const conflict = { status: 409, data: { code: context.ACTIVE_SOLICITUD_CONFLICT_CODE, resumeSolicitudId: 92 } };
  assert.equal(resume(conflict, 91), true);
  assert.equal(resume(conflict, 91), true);
  assert.deepEqual(calls.clearedTimers, [5]);
  assert.equal(calls.aborts, 1);
  assert.equal(context.draftSaveTimerRef.current, null);
  assert.equal(context.draftSaveGenerationRef.current, 9);
  assert.equal(context.draftExplicitSaveGenerationRef.current, 12,
    "la retoma también invalida respuestas de guardados explícitos de la solicitud anterior");
  assert.equal(context.draftSaveAbortControllerRef.current, null);
  assert.deepEqual(calls.navigation, ["/dashboard/creditos?mode=create-client&platform=iphone&draft=92#firma"]);
});

test("Veriff y autosave entregan el conflicto al redirect canónico y el guardado manual comparte ese flujo", async () => {
  const factory = await readProjectFile(
    "app/dashboard/creditos/credit-factory-console.tsx"
  );
  const veriffSave = sourceBlock(
    factory,
    "const saveDraftPayloadForVeriff = async (",
    "const refreshVeriffValidation = ("
  );
  const currentSave = sourceBlock(
    factory,
    "const saveCurrentDraft = async (",
    "const retryStepTwoDraftSave = async ("
  );
  const autosave = sourceBlock(
    factory,
    "const saveDraft = async () => {",
    "const handleDataCreditoBypass ="
  );
  const expectedCalls = [
    [veriffSave, "currentDraftId"],
    [autosave, "canonicalDraftId"],
  ];

  for (const [flow, attemptedId] of expectedCalls) {
    assert.equal(
      (flow.match(/resumeActiveSolicitudFromConflict\(/g) || []).length,
      1,
      `el flujo ${attemptedId} debe evaluar el redirect exactamente una vez`
    );
    assert.match(flow, /method:\s*"POST"/);
    assert.match(
      flow,
      new RegExp(
        `resumeActiveSolicitudFromConflict\\(result, ${attemptedId}\\)`
      )
    );
    assert.ok(
      flow.indexOf("resumeActiveSolicitudFromConflict(result") <
        flow.indexOf("if (!result.ok || !result.data?.item)"),
      `el flujo ${attemptedId} debe redirigir antes de convertir el 409 en error genérico`
    );
  }

  assert.equal(
    (factory.match(/if \(resumeActiveSolicitudFromConflict\(result,/g) || [])
      .length,
    2,
    "solo el helper compartido y el autosave deben iniciar la retoma canónica"
  );
  assert.match(
    autosave,
    /resumeActiveSolicitudFromConflict\(result, canonicalDraftId\)[\s\S]{0,80}return;/
  );
  assert.doesNotMatch(currentSave, /requestJson|resumeActiveSolicitudFromConflict/);
  const calls = [];
  const persisted = [];
  let fail = false;
  const loaded = { exports: {} };
  const payload = { clienteDocumento: "123456789" };
  runInNewContext(ts.transpileModule(currentSave + "\nmodule.exports = saveCurrentDraft;", {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, {
    module: loaded, currentIphoneClosureFingerprint: "current-closure",
    canAdminMoveFreelyInFactory: false, nextFactoryStep: { id: 2 }, wizardStep: 4,
    factoryDraftPayload: payload, draftId: 91, firmaSeguroProcessSigned: true,
    setPersistedIphoneClosureFingerprint: (value) => persisted.push(value),
    saveDraftPayloadForVeriff: async (...args) => {
      calls.push(args);
      if (fail) throw new Error("ACTIVE_SOLICITUD_RESUME");
      return { id: 91 };
    },
  });
  assert.equal(await loaded.exports(5), 91);
  assert.equal(calls[0][0], payload);
  assert.deepEqual(calls[0].slice(1), [5, 91, "DELIVERY_EVIDENCE", undefined]);
  assert.deepEqual(persisted, ["current-closure"]);
  fail = true;
  await assert.rejects(loaded.exports(4), /ACTIVE_SOLICITUD_RESUME/);
  assert.deepEqual(calls[1].slice(1), [4, 91, "FULL", undefined]);
  assert.equal(persisted.length, 1, "un conflicto no confirma que el cierre quedó guardado");
  fail = false;
  assert.equal(await loaded.exports(2, true), 91);
  assert.equal(calls[2][0], payload);
  assert.deepEqual(calls[2].slice(1), [2, 91, "FULL", "ADVANCE_CLIENT"]);
  assert.deepEqual(persisted, ["current-closure", "current-closure"]);
});


async function customerExitDialog() {
  const source = await readProjectFile("app/dashboard/creditos/credit-factory-console.tsx");
  const ast = ts.createSourceFile("factory.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const dialogs = [];
  function visit(node) {
    if (ts.isJsxSelfClosingElement(node)) dialogs.push(node);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  const attributeExpression = (node, name) => node.attributes.properties.find(
    attribute => ts.isJsxAttribute(attribute) && attribute.name.getText(ast) === name,
  )?.initializer?.expression;
  const exit = dialogs.find(node => node.tagName.getText(ast) === "ConfirmDialog" &&
    attributeExpression(node, "open")?.getText(ast).includes("customerExitIntent"));
  const imei = dialogs.find(node => node.tagName.getText(ast) === "ImeiConfirmationDialog");
  const clearEquipment = dialogs.find(node => node.tagName.getText(ast) === "ConfirmDialog" &&
    attributeExpression(node, "open")?.getText(ast) === "stepTwoClearConfirmOpen");
  assert.ok(exit, "Cancelar/Limpiar debe tener un diálogo de confirmación");
  assert.ok(imei);
  assert.ok(clearEquipment);
  return { ast, exit, imei, clearEquipment, attributeExpression };
}

async function customerExitFixture(intent = "cancel") {
  const { ast, exit, attributeExpression } = await customerExitDialog();
  const calls = { reset: 0, cancelAutosave: 0, save: [], busy: [], intents: [], notices: [], navigation: [] };
  let finishSave;
  let failSave;
  const saved = new Promise((resolve, reject) => { finishSave = resolve; failSave = reject; });
  const context = {
    Error,
    customerExitIntent: intent,
    customerExitBusy: false,
    module: { exports: {} },
    resetForm: () => { calls.reset += 1; },
    cancelPendingDraftAutosave: () => { calls.cancelAutosave += 1; },
    saveCurrentDraft: (...args) => { calls.save.push(args); return saved; },
    setCustomerExitBusy: value => { context.customerExitBusy = value; calls.busy.push(value); },
    setCustomerExitIntent: value => { context.customerExitIntent = value; calls.intents.push(value); },
    setNotice: value => calls.notices.push(value),
    window: { location: { assign: href => calls.navigation.push(href) } },
  };
  const callbackSource = ["onCancel", "onConfirm"].map(name => {
    const expression = attributeExpression(exit, name);
    assert.ok(expression, name);
    return name + ": " + expression.getText(ast);
  }).join(",\n");
  runInNewContext(ts.transpileModule("module.exports = {" + callbackSource + "};", {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, context);
  return { callbacks: context.module.exports, calls, context, finishSave, failSave };
}

const flushCustomerExit = async () => {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
};

test("Cancelar y Limpiar se confirman desde Nueva venta fuera de la vista de pagos", async () => {
  const { exit, imei, clearEquipment, ast } = await customerExitDialog();
  assert.ok(ts.isJsxElement(exit.parent), "El diálogo debe montarse en el contenedor global");
  assert.equal(exit.parent, imei.parent, "Debe compartir contenedor con el diálogo global de IMEI");
  assert.equal(exit.parent, clearEquipment.parent, "Debe compartir contenedor con la limpieza global del equipo");
  for (let ancestor = exit.parent; ancestor; ancestor = ancestor.parent) {
    if (ts.isBinaryExpression(ancestor) && ancestor.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
      assert.doesNotMatch(ancestor.left.getText(ast), /paymentsView|selectedCredit/,
        "El diálogo de Nueva venta no debe depender de un crédito seleccionado o de la vista de pagos");
    }
  }
});

test("descartar la confirmación conserva los datos y Limpiar sólo reinicia tras confirmar", async () => {
  const dismissed = await customerExitFixture("clear");
  dismissed.callbacks.onCancel();
  assert.deepEqual(dismissed.calls.intents, [null]);
  assert.equal(dismissed.calls.reset, 0);
  assert.equal(dismissed.calls.save.length, 0);
  assert.equal(dismissed.calls.navigation.length, 0);

  const confirmed = await customerExitFixture("clear");
  assert.equal(confirmed.calls.reset, 0);
  confirmed.callbacks.onConfirm();
  assert.equal(confirmed.calls.reset, 1);
  assert.deepEqual(confirmed.calls.intents, [null]);
  assert.equal(confirmed.calls.save.length, 0);
  assert.equal(confirmed.calls.navigation.length, 0);
});

test("Cancelar espera al borrador antes de navegar y evita envíos duplicados mientras guarda", async () => {
  const fixture = await customerExitFixture();
  fixture.callbacks.onConfirm();
  assert.equal(fixture.calls.cancelAutosave, 1);
  assert.deepEqual(fixture.calls.save, [[1]]);
  assert.deepEqual(fixture.calls.busy, [true]);
  assert.equal(fixture.calls.navigation.length, 0, "No debe salir con el guardado aún pendiente");
  fixture.callbacks.onConfirm();
  assert.equal(fixture.calls.save.length, 1);
  fixture.finishSave(91);
  await flushCustomerExit();
  assert.deepEqual(fixture.calls.navigation, ["/dashboard/creditos"]);
  assert.deepEqual(fixture.calls.busy, [true, false]);
  assert.equal(fixture.calls.reset, 0);
});

test("si falla Guardar y salir se conservan los datos, no se navega y se habilita reintentar", async () => {
  const fixture = await customerExitFixture();
  fixture.callbacks.onConfirm();
  fixture.failSave(new Error("No se pudo guardar la solicitud"));
  await flushCustomerExit();
  assert.equal(fixture.calls.navigation.length, 0);
  assert.equal(fixture.calls.reset, 0);
  assert.equal(fixture.context.customerExitIntent, "cancel");
  assert.deepEqual(fixture.calls.busy, [true, false]);
  assert.equal(fixture.context.customerExitBusy, false);
  assert.equal(fixture.calls.notices.length, 1);
  assert.equal(fixture.calls.notices[0].text, "No se pudo guardar la solicitud");
  assert.equal(fixture.calls.notices[0].tone, "red");
});
