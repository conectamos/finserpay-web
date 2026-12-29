import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import * as icons from "lucide-react";
import ts from "typescript";
import { createJiti } from "jiti";
import { fileURLToPath } from "node:url";
import {
  DATACREDITO_MAX_FINANCED_AMOUNT_LIMIT,
  DATACREDITO_MAX_INSTALLMENT_COUNT,
} from "../lib/datacredito/policy.ts";
import { resolveMissingAssessmentGateView } from "../lib/datacredito/resume-gate.ts";
import { normalizeSolicitudFilters, resolveSolicitudStage, SOLICITUD_STATE_LABELS } from "../lib/solicitudes.ts";
import { formatQuotaRehabilitationDate } from "../lib/datacredito/quota-rehabilitation-date.ts";
import { isPaidCreditCaseScope } from "../lib/datacredito/paid-credit-case-scope.ts";

const jiti = createJiti(import.meta.url, { alias: { "@": fileURLToPath(new URL("..", import.meta.url)) } });
const { hasCurrentCreditOriginationTerms, CREDIT_CURRENT_ORIGINATION_TERMS_ERROR_CODE } = jiti("../lib/credit-current-origination-terms.ts");

const readSource = (path) => readFile(new URL(path, import.meta.url), "utf8");
const [gate, factory, creditPage, wall, modal, sharedUi] = await Promise.all([
  readSource("../app/dashboard/creditos/datacredito-prequalification-gate.tsx"),
  readSource("../app/dashboard/creditos/credit-factory-console.tsx"),
  readSource("../app/dashboard/creditos/page.tsx"),
  readSource("../app/dashboard/solicitudes/solicitudes-wall-client.tsx"),
  readSource("../app/dashboard/creditos/datacredito-daily-quota-modal.tsx"),
  readSource("../app/_components/finser-ui.tsx"),
]);
const ast = ts.createSourceFile("gate.tsx", gate, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

function loadJsxModule(source, dependencies = {}, globals = {}) {
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } });
  const loadedModule = { exports: {} };
  runInNewContext(outputText, {
    module: loadedModule, exports: loadedModule.exports,
    require(name) {
      if (name === "react/jsx-runtime") return jsxRuntime;
      if (name === "lucide-react") return icons;
      assert.ok(name in dependencies, `Unexpected modal dependency: ${name}`);
      return dependencies[name];
    },
    ...globals,
  }, { timeout: 1000 });
  return loadedModule.exports;
}

function renderQuotaModal(overrides = {}) {
  let nextId = 0;
  const ui = loadJsxModule(sharedUi);
  const component = loadJsxModule(modal, {
    react: {
      ...React,
      useEffect: () => undefined,
      useRef: () => ({ current: null }),
      useId: () => `quota-modal-test-${++nextId}`,
      useSyncExternalStore: () => true,
    },
    "react-dom": { createPortal: (children) => children },
    "next/link": { default: ({ children, ...props }) => React.createElement("a", props, children) },
    "next/image": { default: ({ src, alt, className }) => React.createElement("img", { src, alt, className }) },
    "@/app/_components/finser-ui": ui,
    "@/lib/datacredito/quota-rehabilitation-date": { formatQuotaRehabilitationDate },
    "./datacredito-daily-quota-modal.module.css": { default: new Proxy({}, { get: (_target, name) => String(name) }) },
  }, { document: { body: {} } }).default;
  // Render the actual JSX, shared UI and icons; browser-only lifecycle is covered by browser QA.
  return renderToStaticMarkup(component({
    open: true, onClose() {}, percentUsed: 100, resetsAt: "2026-09-12T05:00:00.000Z",
    approvedHref: "/dashboard/solicitudes?estado=PROCESO",
    simulatorHref: "/dashboard/creditos?mode=simulator",
    illustrationSrc: "/assets/creditos/approved-sad-phone-only.webp",
    returnFocusId: "datacredito-evaluate-submit",
    ...overrides,
  }));
}

// Execute the real component's helpers and callbacks, retaining their branches.
// Only React state, refs and HTTP transport are replaced by an in-memory harness.
function realDeclaration(name) {
  let declaration;
  const visit = (node) => {
    if (
      (ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) &&
      node.name?.getText(ast) === name
    ) declaration = node;
    ts.forEachChild(node, visit);
  };
  visit(ast);
  assert.ok(declaration, `Missing real gate declaration: ${name}`);
  if (ts.isFunctionDeclaration(declaration)) return declaration.getText(ast);
  const initializer = declaration.initializer;
  assert.ok(initializer);
  const callback = ts.isCallExpression(initializer) && initializer.expression.getText(ast) === "useCallback"
    ? initializer.arguments[0]
    : initializer;
  return `const ${name} = ${callback.getText(ast)};`;
}

function mountQuotaRecheckEffect(harness, clockTimestamp) {
  let callback;
  const visit = (node) => {
    if (
      ts.isCallExpression(node) && node.expression.getText(ast) === "useEffect" &&
      node.arguments[0]?.getText(ast).includes("checkDailyQueryQuota()") &&
      node.arguments[0]?.getText(ast).includes("daily-limit-reached")
    ) callback = node.arguments[0];
    ts.forEachChild(node, visit);
  };
  visit(ast);
  assert.ok(callback, "Must exercise the actual quota recheck effect");
  const intervals = new Map();
  const clearedIntervals = [];
  const windowListeners = new Map();
  const documentListeners = new Map();
  let clockReads = 0;
  harness.context.Date = class extends Date {
    static now() { clockReads++; return clockTimestamp; }
  };
  harness.context.window = {
    ...harness.context.window,
    setInterval(handler, duration) {
      const id = intervals.size + 1;
      intervals.set(id, { handler, duration });
      return id;
    },
    clearInterval(id) { clearedIntervals.push(id); intervals.delete(id); },
    addEventListener(name, handler) { windowListeners.set(name, handler); },
    removeEventListener(name) { windowListeners.delete(name); },
  };
  harness.context.document = {
    visibilityState: "visible",
    addEventListener(name, handler) { documentListeners.set(name, handler); },
    removeEventListener(name) { documentListeners.delete(name); },
  };
  harness.context.checkDailyQueryQuota = harness.functions.checkDailyQueryQuota;
  const { outputText } = ts.transpileModule(`(${callback.getText(ast)})()`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  });
  const cleanup = runInNewContext(outputText, harness.context, { timeout: 1000 });
  return {
    intervals, clearedIntervals, windowListeners, documentListeners, cleanup,
    getClockReads: () => clockReads,
  };
}

const helperNames = [
  "isRecord", "readString", "readNumber", "readPlatform", "readJson",
  "getCorrelationId", "getResponseCode", "getResponseSolicitudId", "getAssessmentConflictMessage", "normalizeDecision",
  "normalizeApprovedAssessment", "normalizeDailyQueryLimitReached", "isRecoverableInitialAssessmentFailure",
];

const exhausted = {
  limit: 5, used: 5, remaining: 0, percentUsed: 100, exhausted: true,
  resetsAt: "2026-09-12T05:00:00.000Z",
};
const available = { ...exhausted, used: 4, remaining: 1, percentUsed: 80, exhausted: false };
const policy = {
  ok: true, enabled: true, configured: true, hasPolicy: true,
  policy: { version: 1 }, dailyQuota: exhausted,
};
const approved = {
  ok: true, assessment: {
    assessmentId: "b13a8110-bd5c-4307-9d0e-deed918fdbe5",
    status: "APROBADO", platform: "IPHONE", solicitudId: 12,
    documentNumber: "123456789", firstSurname: "PRUEBA",
    expiresAt: "2026-09-25T05:00:00.000Z",
    offer: {
      initialPaymentPercentage: 30, suretyPercentage: 10,
      maxFinancedAmount: 1_000_000, installmentCount: 16, maxInstallmentAmount: null,
    },
  },
};

function createGateHarness({ responses = [], overrides = {}, callbacks = ["checkDailyQueryQuota", "submitAssessment"] } = {}) {
  const requests = [];
  const approvals = [];
  const state = {
    view: "ready", documentNumber: "123456789", firstSurname: "PRUEBA",
    consentAccepted: true, dailyQueryLimitReached: null, dailyQuotaModalOpen: false,
    correlationId: null, conflictMessage: null, conflictCode: null,
    conflictSolicitudId: null, consumedCreditId: null, retryMode: "form",
    ...overrides,
  };
  const context = {
    ...state,
    platform: "IPHONE", initialSolicitudId: null, initialAssessmentId: null,
    normalizedInitialDocument: "123456789", normalizedInitialSurname: "PRUEBA",
    normalizedInitialErrorCode: "", identityMismatchRecovery: false, newQueryRetryRecovery: false, pendingAssessmentRecovery: false,
    financialTermsRecovery: false, financialReuseUnavailable: false, hasCurrentCreditOriginationTerms,
    quotaRefreshAbortRef: { current: null }, submissionInFlightRef: { current: false },
    expiredRequerySolicitudIdRef: { current: null },
    approvedAssessmentIdsRef: { current: new Set() },
    onAssessmentInvalidatedRef: { current: () => assert.fail("Must retain the approved assessment") },
    onApprovedRef: { current: (result) => approvals.push(result) },
    showApproved: (result) => { state.view = "approved"; approvals.push(result); },
    finishBypass: () => { state.view = "bypassing"; },
    resolveMissingAssessmentGateView, isPaidCreditCaseScope,
    DATACREDITO_MAX_FINANCED_AMOUNT_LIMIT, DATACREDITO_MAX_INSTALLMENT_COUNT,
    CONSENT_ATTESTATION: "Autorización del titular requerida",
    URLSearchParams, Response, DOMException, Date, AbortController, console,
    window: { setTimeout, clearTimeout },
    fetch: async (url, options = {}) => {
      requests.push({ url, method: options.method || "GET", body: options.body });
      assert.ok(responses.length, `Unexpected request: ${url}`);
      const next = responses.shift();
      if (next instanceof Error) throw next;
      if (typeof next === "function") return next();
      return Response.json(next.body, { status: next.status || 200 });
    },
    ...overrides,
  };
  for (const key of [
    "view", "internalRejection", "dailyQueryLimitReached", "dailyQuotaModalOpen", "correlationId",
    "conflictMessage", "conflictCode", "conflictSolicitudId", "retryMode", "formErrors", "consentAccepted", "consentText",
    "consumedCreditId", "approvedResult", "documentNumber", "firstSurname",
    "checkingDailyQuota", "dailyQuotaCheckError", "financialReuseUnavailable",
  ]) {
    context[`set${key[0].toUpperCase()}${key.slice(1)}`] = (value) => {
      state[key] = typeof value === "function" ? value(state[key]) : value;
      context[key] = state[key];
    };
  }
  const names = [...helperNames, "validateForm", ...callbacks];
  const { outputText } = ts.transpileModule(
    `${names.map(realDeclaration).join("\n")}\n({ ${names.join(", ")} })`,
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }
  );
  const functions = runInNewContext(outputText, context, { timeout: 1000 });
  return { state, requests, approvals, functions, context };
}

test("financial renewal submits reuse-only and accepts only current commercial terms", async () => {
  const financialSettings = {
    calculoVersion: "ARES_FRANCES_V2", tasaInteresEa: 29.24, fianzaTotalPorcentaje: 75,
    seguroCuotaPorcentaje: 0.03, tasaPeriodoDecimales: 6,
    redondeoComercial: { modo: "PISO", multiplo: 50 },
  };
  for (const current of [true, false]) {
    const harness = createGateHarness({
      responses: [{ body: {
        ...approved,
        assessment: { ...approved.assessment, offer: { ...approved.assessment.offer,
          financialSettings: { ...financialSettings, tasaInteresEa: current ? 29.24 : 29.66 },
        } },
      } }],
      overrides: { initialSolicitudId: 12, financialTermsRecovery: true },
    });
    await harness.functions.submitAssessment({ preventDefault() {} });
    assert.equal(harness.requests.length, 1);
    const submitted = JSON.parse(harness.requests[0].body);
    assert.equal(submitted.solicitudId, 12);
    assert.equal(submitted.reuseOnly, true);
    assert.equal(submitted.refreshFinancialTerms, true);
    assert.equal(submitted.consentAccepted, true);
    assert.equal(harness.state.view, current ? "approved" : "unavailable");
    assert.equal(harness.approvals.length, current ? 1 : 0);
  }
});

test("financial renewal expiry prevents retries from becoming a new query", async () => {
  const harness = createGateHarness({
    responses: [{ status: 409, body: { ok: false, code: "ASSESSMENT_REUSE_NOT_FOUND" } }],
    overrides: { initialSolicitudId: 12, financialTermsRecovery: true },
  });
  await harness.functions.submitAssessment({ preventDefault() {} });
  assert.equal(harness.state.view, "ready");
  assert.equal(harness.state.financialReuseUnavailable, true);
  assert.equal(harness.state.consentAccepted, false);
  assert.equal(harness.approvals.length, 0);
  await harness.functions.submitAssessment({ preventDefault() {} });
  assert.equal(harness.requests.length, 1);
  assert.equal(JSON.parse(harness.requests[0].body).reuseOnly, true);
});

test("validates complete server snapshots without inventing exhausted or available quota", () => {
  const { functions } = createGateHarness({ callbacks: [] });
  const parse = (quota) => functions.normalizeDailyQueryLimitReached({ dailyQuota: quota });
  const valid = parse(exhausted);
  assert.equal(valid.percentUsed, 100);
  assert.equal(valid.limit, 5);
  assert.equal(parse(available).exhausted, false);
  assert.equal(parse({ ...exhausted, limit: null, remaining: null, percentUsed: null, exhausted: false }).exhausted, false);
  assert.equal(parse({ ...exhausted, limit: 0, used: 0 })?.percentUsed, 100);
  for (const quota of [
    undefined, null, {},
    { ...exhausted, exhausted: false }, { ...exhausted, exhausted: "true" },
    { ...exhausted, percentUsed: 99 }, { ...exhausted, remaining: 1 },
    { ...exhausted, used: 4 }, { ...exhausted, limit: null },
    { ...exhausted, limit: -1 }, { ...exhausted, limit: 1.5 },
    { ...exhausted, used: "5" }, { ...exhausted, resetsAt: "not-a-date" },
  ]) assert.equal(parse(quota), null, JSON.stringify(quota));
});

test("closing then attempting again reopens by read-only quota check without a paid POST", async () => {
  const harness = createGateHarness({
    overrides: { view: "daily-limit-reached", dailyQueryLimitReached: exhausted },
    responses: [{ body: policy }],
  });
  await harness.functions.submitAssessment({ preventDefault() {} });
  await new Promise(setImmediate);
  assert.equal(harness.state.dailyQuotaModalOpen, true);
  assert.equal(harness.state.view, "daily-limit-reached");
  assert.deepEqual(harness.requests.map(({ url, method }) => ({ url, method })), [
    { url: "/api/creditos/datacredito/politica", method: "GET" },
  ]);
});

test("branch exhaustion blocks new queries and retains the branch scope on read-only recheck", async () => {
  const branchQuota = { ...exhausted, scope: "BRANCH" };
  const harness = createGateHarness({ responses: [
    { status: 429, body: { ok: false, code: "BRANCH_DAILY_QUERY_LIMIT_REACHED", dailyQuota: branchQuota } },
    { body: { ...policy, dailyQuota: branchQuota } },
  ] });
  await harness.functions.submitAssessment({ preventDefault() {} });
  assert.equal(harness.state.view, "daily-limit-reached");
  assert.equal(harness.state.dailyQueryLimitReached.scope, "BRANCH");
  assert.equal(harness.state.dailyQuotaModalOpen, true);
  await harness.functions.submitAssessment({ preventDefault() {} });
  await new Promise(setImmediate);
  assert.deepEqual(harness.requests.map(({ method }) => method), ["POST", "GET"]);
  assert.equal(harness.state.dailyQueryLimitReached.scope, "BRANCH");
});

test("server-confirmed next-day or increased quota releases the form without consulting automatically", async () => {
  for (const quota of [available, { ...available, used: 0, remaining: 5, percentUsed: 0 }]) {
    const harness = createGateHarness({
      overrides: { view: "daily-limit-reached", dailyQueryLimitReached: exhausted, dailyQuotaModalOpen: true },
      responses: [{ body: { ...policy, dailyQuota: quota } }, { body: approved }],
    });
    await harness.functions.checkDailyQueryQuota(true);
    assert.equal(harness.state.view, "ready");
    assert.equal(harness.state.dailyQuotaModalOpen, false);
    assert.equal(harness.state.dailyQueryLimitReached, null);
    assert.deepEqual(harness.requests.map(({ method }) => method), ["GET"]);
    await harness.functions.submitAssessment({ preventDefault() {} });
    assert.deepEqual(harness.requests.map(({ method }) => method), ["GET", "POST"]);
    assert.equal(harness.state.view, "approved");
  }
});

test("failed or incomplete quota rechecks retain the block and never perform a credit query", async () => {
  for (const response of [
    { status: 500, body: { ok: false } },
    { body: { ok: true, dailyQuota: {} } },
    new Error("Connection unavailable"),
  ]) {
    const harness = createGateHarness({
      overrides: { view: "daily-limit-reached", dailyQueryLimitReached: exhausted },
      responses: [response],
    });
    await harness.functions.checkDailyQueryQuota(true);
    assert.equal(harness.state.view, "daily-limit-reached");
    assert.equal(harness.state.dailyQueryLimitReached, exhausted);
    assert.match(harness.state.dailyQuotaCheckError, /No pudimos verificar/);
    assert.deepEqual(harness.requests.map(({ method }) => method), ["GET"]);
  }
});

test("simultaneous clicks cannot dispatch duplicate credit queries", async () => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const harness = createGateHarness({ responses: [() => pending] });
  const first = harness.functions.submitAssessment({ preventDefault() {} });
  const second = harness.functions.submitAssessment({ preventDefault() {} });
  assert.equal(harness.requests.length, 1);
  release(Response.json(approved));
  await Promise.all([first, second]);
  assert.equal(harness.requests.length, 1);
  assert.equal(harness.approvals.length, 1);
  assert.equal(harness.context.submissionInFlightRef.current, false);
});

test("approved assessments retain their existing authorization path even with exhausted quota and a prior quota marker", async () => {
  const harness = createGateHarness({
    callbacks: ["loadInitialState"],
    overrides: {
      initialSolicitudId: 12,
      initialAssessmentId: approved.assessment.assessmentId,
      normalizedInitialErrorCode: "ALLY_DAILY_QUERY_LIMIT_REACHED",
    },
    responses: [{ body: approved }],
  });
  await harness.functions.loadInitialState();
  assert.equal(harness.state.view, "bypassing");
  assert.equal(harness.state.dailyQuotaModalOpen, false);
  assert.equal(harness.approvals.length, 1);
  assert.equal(harness.approvals[0].solicitudId, 12);
  assert.deepEqual(harness.requests.map(({ method }) => method), ["GET"]);
  assert.match(harness.requests[0].url, /\/evaluaciones\/b13a8110-bd5c-4307-9d0e-deed918fdbe5\?/);
  assert.ok(!harness.requests.some(request => request.url.includes("/politica")),
    "restoring an existing approval does not depend on the current policy or quota");
});

test("retomar conserva la oferta original y consulta primero su assessment, incluso con marcador financiero antiguo y apellido display vacío", async () => {
  const originalOffer = { ...approved.assessment.offer, policyVersion: 3,
    financialSettings: { calculoVersion: "ARES_FRANCES_V1", tasaInteresEa: 29.66, frecuenciaPago: "QUINCENAL", fianzaTotalPorcentaje: 12 } };
  for (const financialTermsRecovery of [false, true]) {
    const payload = { ...approved, assessment: { ...approved.assessment, offer: originalOffer,
      identity: { querySurname: "PRUEBA", effective: { nameMode: "FULL_NAME_ONLY", firstSurname: "", fullName: "Nombre completo de prueba" } } } };
    const harness = createGateHarness({ callbacks: ["loadInitialState"], responses: [{ body: payload }],
      overrides: { initialSolicitudId: 12, initialAssessmentId: approved.assessment.assessmentId,
        normalizedInitialSurname: "", financialTermsRecovery,
        normalizedInitialErrorCode: financialTermsRecovery ? CREDIT_CURRENT_ORIGINATION_TERMS_ERROR_CODE : "" } });
    await harness.functions.loadInitialState();
    assert.equal(harness.state.view, "bypassing");
    assert.equal(harness.requests.length, 1, "no policy lookup, reassignment or POST is allowed during resume");
    assert.match(harness.requests[0].url, /\/evaluaciones\/.+draftId=12/);
    assert.equal(harness.requests[0].method, "GET");
    assert.equal(harness.approvals.length, 1);
    assert.equal(harness.approvals[0].assessmentId, approved.assessment.assessmentId);
    assert.deepEqual(JSON.parse(JSON.stringify(harness.approvals[0].offer)), originalOffer);
    assert.equal(harness.approvals[0].identity.effective.firstSurname, "", "query surname must not be invented as a display component");
  }
});

for (const code of ["ASSESSMENT_IDENTITY_MISMATCH", "ASSESSMENT_PLATFORM_MISMATCH", "ASSESSMENT_CONSUMED", "ASSESSMENT_CONSUMED_ELSEWHERE", "ASSESSMENT_ENVIRONMENT_MISMATCH"]) {
  test(`retomar rechaza ${code} sin consultar política ni volver a evaluar`, async () => {
    const harness = createGateHarness({ callbacks: ["loadInitialState"], responses: [{ status: 409, body: { ok: false, code } }],
      overrides: { initialSolicitudId: 12, initialAssessmentId: approved.assessment.assessmentId, financialTermsRecovery: true } });
    await harness.functions.loadInitialState();
    assert.equal(harness.state.view, "technical-error");
    assert.equal(harness.approvals.length, 0);
    assert.equal(harness.requests.length, 1);
    assert.match(harness.requests[0].url, /\/evaluaciones\//);
  });
}

test("solo vencimiento confirmado por servidor prepara política nueva, sin consulta automática ni aprobación", async () => {
  let invalidated = 0;
  const harness = createGateHarness({ callbacks: ["loadInitialState"],
    responses: [{ status: 410, body: { ok: false, code: "ASSESSMENT_EXPIRED" } }, { body: policy }],
    overrides: { initialSolicitudId: 12, initialAssessmentId: approved.assessment.assessmentId,
      onAssessmentInvalidatedRef: { current: () => { invalidated++; } } } });
  await harness.functions.loadInitialState();
  assert.equal(invalidated, 1);
  assert.equal(harness.approvals.length, 0);
  assert.equal(harness.state.view, "ready");
  assert.equal(harness.state.consentAccepted, false);
  assert.deepEqual(harness.requests.map(request => request.method), ["GET", "GET"]);
  assert.match(harness.requests[0].url, /\/evaluaciones\//);
  assert.equal(harness.requests[1].url, "/api/creditos/datacredito/politica");
});

test("un assessment vencido no permite bypass si la configuración actual deshabilita consultas", async () => {
  const harness = createGateHarness({ callbacks: ["loadInitialState"],
    responses: [{ status: 410, body: { ok: false, code: "ASSESSMENT_EXPIRED" } }, { body: { ...policy, enabled: false } }],
    overrides: { initialSolicitudId: 12, initialAssessmentId: approved.assessment.assessmentId } });
  await harness.functions.loadInitialState();
  assert.equal(harness.state.view, "unavailable");
  assert.equal(harness.approvals.length, 0);
  assert.equal(harness.requests.length, 2);
});

test("only restored quota failures show the modal during bootstrap, using current server quota", async () => {
  for (const [initialErrorCode, quota, expected] of [
    ["ALLY_DAILY_QUERY_LIMIT_REACHED", exhausted, "daily-limit-reached"],
    ["ALLY_DAILY_QUERY_LIMIT_REACHED", available, "ready"],
    ["BRANCH_DAILY_QUERY_LIMIT_REACHED", { ...exhausted, scope: "BRANCH" }, "daily-limit-reached"],
    ["ASSESSMENT_RETRY_AUTHORIZED", exhausted, "ready"],
  ]) {
    const harness = createGateHarness({
      callbacks: ["loadInitialState"],
      overrides: { initialSolicitudId: 12, newQueryRetryRecovery: true, normalizedInitialErrorCode: initialErrorCode },
      responses: [{ body: { ...policy, dailyQuota: quota } }],
    });
    await harness.functions.loadInitialState();
    assert.equal(harness.state.view, expected);
    assert.equal(harness.state.dailyQuotaModalOpen, expected === "daily-limit-reached");
    assert.deepEqual(harness.requests.map(({ method }) => method), ["GET"]);
    assert.equal(harness.requests[0].url, ["ALLY_DAILY_QUERY_LIMIT_REACHED", "BRANCH_DAILY_QUERY_LIMIT_REACHED"].includes(initialErrorCode)
      ? "/api/creditos/datacredito/politica?solicitudId=12"
      : "/api/creditos/datacredito/politica");
  }
});

test("quota rechecks retain the resumed request scope instead of using the viewer's ally", async () => {
  const harness = createGateHarness({
    overrides: { initialSolicitudId: 12, view: "daily-limit-reached", dailyQueryLimitReached: exhausted },
    responses: [{ body: policy }],
  });
  await harness.functions.checkDailyQueryQuota(true);
  assert.equal(harness.requests[0].url, "/api/creditos/datacredito/politica?solicitudId=12");
  assert.equal(harness.requests[0].method, "GET");
  assert.equal(harness.state.dailyQuotaModalOpen, true);
});

test("changing request context aborts a pending quota read, clears disabled state and ignores its stale response", async () => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const harness = createGateHarness({
    callbacks: ["checkDailyQueryQuota", "loadInitialState"],
    overrides: { initialSolicitudId: 12, view: "daily-limit-reached", dailyQueryLimitReached: exhausted },
    responses: [() => pending, { body: { ...policy, dailyQuota: available } }],
  });
  const previousRead = harness.functions.checkDailyQueryQuota(true);
  const previousController = harness.context.quotaRefreshAbortRef.current;
  assert.equal(harness.state.checkingDailyQuota, true);
  harness.context.initialSolicitudId = null;
  await harness.functions.loadInitialState();
  assert.equal(previousController.signal.aborted, true);
  assert.equal(harness.context.quotaRefreshAbortRef.current, null);
  assert.equal(harness.state.checkingDailyQuota, false);
  assert.equal(harness.state.view, "ready");
  assert.equal(harness.state.dailyQuotaModalOpen, false);
  release(Response.json(policy));
  await previousRead;
  assert.equal(harness.state.view, "ready");
  assert.equal(harness.state.dailyQuotaModalOpen, false);
  assert.equal(harness.state.dailyQueryLimitReached, null);
  assert.equal(harness.state.checkingDailyQuota, false);
  assert.deepEqual(harness.requests.map(({ url }) => url), [
    "/api/creditos/datacredito/politica?solicitudId=12",
    "/api/creditos/datacredito/politica",
  ]);
});

test("HTTP 429 with confirmed quota opens the modal and preserves entered identity", async () => {
  const harness = createGateHarness({ responses: [{ status: 429, body: {
    ok: false, code: "ALLY_DAILY_QUERY_LIMIT_REACHED", dailyQuota: exhausted,
  } }] });
  await harness.functions.submitAssessment({ preventDefault() {} });
  assert.equal(harness.state.view, "daily-limit-reached");
  assert.equal(harness.state.dailyQuotaModalOpen, true);
  assert.equal(harness.state.documentNumber, "123456789");
  assert.equal(harness.state.firstSurname, "PRUEBA");
  assert.equal(harness.state.dailyQueryLimitReached.percentUsed, 100);
  assert.deepEqual(harness.requests.map(({ method }) => method), ["POST"]);
  assert.equal(harness.approvals.length, 0);
});

test("generic throttling, server failures, malformed quota and connection errors never show the quota modal", async () => {
  for (const response of [
    { status: 429, body: { ok: false, code: "RATE_LIMITED", dailyQuota: exhausted } },
    { status: 500, body: { ok: false, code: "ALLY_DAILY_QUERY_LIMIT_REACHED", dailyQuota: exhausted } },
    { status: 429, body: { ok: false, code: "ALLY_DAILY_QUERY_LIMIT_REACHED" } },
    { status: 429, body: { ok: false, code: "ALLY_DAILY_QUERY_LIMIT_REACHED", dailyQuota: available } },
    new Error("Connection unavailable"),
  ]) {
    const harness = createGateHarness({ responses: [response] });
    await harness.functions.submitAssessment({ preventDefault() {} });
    assert.equal(harness.state.view, "technical-error");
    assert.equal(harness.state.dailyQuotaModalOpen, false);
    assert.equal(harness.approvals.length, 0);
  }
});

test("an ordinary approved or rejected response retains its credit decision flow", async () => {
  for (const [body, expectedView, approvalCount] of [
    [approved, "approved", 1],
    [{ ok: true, status: "RECHAZADO" }, "rejected", 0],
    [{ ok: true, status: "RECHAZADO", source: "FINSER" }, "rejected", 0],
  ]) {
    const harness = createGateHarness({ responses: [{ body }] });
    await harness.functions.submitAssessment({ preventDefault() {} });
    assert.equal(harness.state.view, expectedView);
    if (expectedView === "rejected") assert.equal(harness.state.internalRejection, body.source === "FINSER");
    assert.equal(harness.approvals.length, approvalCount);
    assert.equal(harness.state.dailyQuotaModalOpen, false);
  }
});

test("both quota recovery links use the existing PROCESO filter without changing the factory gate scope", () => {
  const recoveryLinks = [...gate.matchAll(/(?:approvedHref|href)="(\/dashboard\/solicitudes\?estado=[^"]+)"/g)];
  assert.deepEqual(recoveryLinks.map((match) => match[1]), [
    "/dashboard/solicitudes?estado=PROCESO",
    "/dashboard/solicitudes?estado=PROCESO",
  ]);
  assert.equal(normalizeSolicitudFilters(new URLSearchParams("estado=PROCESO")).estado, "PROCESO");
  assert.equal(SOLICITUD_STATE_LABELS.PROCESO, "Proceso");
  assert.equal(resolveSolicitudStage({ source: "DRAFT", dataCreditoStatus: "APROBADO" }), "PROCESO");
  assert.equal(resolveSolicitudStage({ source: "CREDIT", creditState: "ENTREGABLE" }), "APROBADA");
  assert.match(wall, /estado:\s*params\.get\("estado"\)/);
  assert.match(gate, /\/dashboard\/creditos\?mode=simulator/);
  assert.match(creditPage, /rawEntryMode === "simulator"/);
  assert.match(factory, /const dataCreditoCreditCreationMode\s*=\s*!paymentsView && !lookupMode && !simulatorMode/);
  assert.match(modal, /href=\{approvedHref\}/);
  assert.match(modal, /href=\{simulatorHref\}/);
  assert.match(gate, /percentUsed=\{dailyQueryLimitReached\.percentUsed\}/);
  assert.match(gate, /resetsAt=\{dailyQueryLimitReached\.resetsAt\}/);
  assert.match(modal, /formatQuotaRehabilitationDate\(resetsAt\)/);
  assert.doesNotMatch(modal, /percentUsed\s*=\s*100/);
  assert.doesNotMatch(modal, /Date\.now\(|new Date\(\)/);
});

test("the vertical modal renders the exact approved copy, real links and one separate mascot image", () => {
  const html = renderQuotaModal();
  const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  assert.match(html, /<dialog[^>]*role="dialog"[^>]*aria-modal="true"/);
  assert.match(html, /<h2[^>]*>LÍMITE DIARIO ALCANZADO<\/h2>/);
  assert.match(html, /<time[^>]*dateTime="2026-09-12T05:00:00\.000Z"[^>]*>12 de septiembre de 2026\.?<\/time>/);
  assert.match(text, /Las consultas estarán habilitadas el 12 de septiembre de 2026\s*\./);
  assert.match(text, /Retome sus solicitudes aprobadas y conviértalas en ventas\./);
  assert.match(html, /href="\/dashboard\/solicitudes\?estado=PROCESO"/);
  assert.match(html, /href="\/dashboard\/creditos\?mode=simulator"/);
  assert.match(text, /Ver aprobados/);
  assert.match(text, /Cotizar en el simulador/);
  assert.equal((html.match(/<a\b/g) || []).length, 2);
  assert.equal((html.match(/<p\b/g) || []).length, 2, "No extra paragraphs or simulator card");
  assert.equal((html.match(/<img\b/g) || []).length, 1);
  assert.match(html, /<img[^>]*src="\/assets\/creditos\/approved-sad-phone-only\.webp"/);
  assert.doesNotMatch(text, /Estimado aliado|Consultas disponibles nuevamente mañana|Para cotizaciones, utilice|Puede seguir trabajando|Retomar solicitudes aprobadas|Ir al simulador/);
  assert.doesNotMatch(modal, /styles\.simulatorNote|styles\.phoneBrand|ChartNoAxesColumnIncreasing/);
});

test("rehabilitation copy follows the server reset date, hides an invalid date and never invents tomorrow", () => {
  const nextYear = renderQuotaModal({ resetsAt: "2027-01-01T05:00:00.000Z" });
  assert.match(nextYear, /1 de enero de 2027/);
  assert.doesNotMatch(nextYear, /12 de septiembre de 2026/);
  const invalid = renderQuotaModal({ resetsAt: "not-a-date" });
  assert.doesNotMatch(invalid, /<time\b|Las consultas estarán habilitadas el|mañana|Invalid Date/);
  assert.match(invalid, /Retome sus solicitudes aprobadas/);
  assert.equal((invalid.match(/<a\b/g) || []).length, 2);
  assert.equal(renderQuotaModal({ open: false }), "");
});

test("the mascot indicator uses the supplied server percentage as HTML instead of a fixed image label", () => {
  const html = renderQuotaModal({ percentUsed: 73 });
  assert.match(html, /class="indicator">73<small> %<\/small>/);
  assert.doesNotMatch(html, />100<small>/);
  assert.equal((html.match(/<img\b/g) || []).length, 1);
});

test("automatic quota checks use a fixed visible-page interval regardless of the client's clock", async () => {
  for (const localClock of ["1990-01-01T00:00:00.000Z", "2099-12-31T23:59:59.000Z"]) {
    const harness = createGateHarness({
      overrides: { view: "daily-limit-reached", dailyQueryLimitReached: exhausted },
      responses: [{ body: policy }, { body: policy }, { body: { ...policy, dailyQuota: available } }],
    });
    const effect = mountQuotaRecheckEffect(harness, Date.parse(localClock));
    assert.equal(effect.intervals.size, 1);
    const interval = [...effect.intervals.values()][0];
    assert.equal(interval.duration, 30_000);
    interval.handler();
    await new Promise(setImmediate);
    assert.equal(harness.state.view, "daily-limit-reached", "An expired local date cannot release exhausted quota");
    assert.equal(harness.requests.length, 1);

    harness.context.document.visibilityState = "hidden";
    interval.handler();
    effect.windowListeners.get("focus")();
    effect.documentListeners.get("visibilitychange")();
    await new Promise(setImmediate);
    assert.equal(harness.requests.length, 1, "No automatic requests while the page is hidden");

    harness.context.document.visibilityState = "visible";
    effect.documentListeners.get("visibilitychange")();
    await new Promise(setImmediate);
    assert.equal(harness.requests.length, 2);
    assert.equal(harness.state.view, "daily-limit-reached");
    effect.windowListeners.get("focus")();
    await new Promise(setImmediate);
    assert.equal(harness.state.view, "ready", "Only an available server snapshot releases the form");
    assert.deepEqual(harness.requests.map(({ method }) => method), ["GET", "GET", "GET"]);
    assert.equal(effect.getClockReads(), 0);
    effect.cleanup();
    assert.equal(effect.intervals.size, 0);
    assert.equal(effect.clearedIntervals.length, 1);
    assert.equal(effect.windowListeners.size, 0);
    assert.equal(effect.documentListeners.size, 0);
  }
});

test("automatic recheck cleanup aborts an outstanding read and cannot reopen the closed context", async () => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const harness = createGateHarness({
    overrides: { view: "daily-limit-reached", dailyQueryLimitReached: exhausted },
    responses: [() => pending],
  });
  const effect = mountQuotaRecheckEffect(harness, Date.parse("2099-12-31T23:59:59.000Z"));
  const read = harness.functions.checkDailyQueryQuota(true);
  const controller = harness.context.quotaRefreshAbortRef.current;
  effect.cleanup();
  assert.equal(controller.signal.aborted, true);
  assert.equal(harness.context.quotaRefreshAbortRef.current, null);
  assert.equal(effect.intervals.size, 0);
  release(Response.json(policy));
  await read;
  assert.equal(harness.state.dailyQuotaModalOpen, false);
  assert.deepEqual(harness.requests.map(({ method }) => method), ["GET"]);
});

test("approved and ready states never install the quota recheck interval", () => {
  for (const view of ["approved", "ready", "bypassing"]) {
    const harness = createGateHarness({ overrides: { view, dailyQueryLimitReached: exhausted } });
    const effect = mountQuotaRecheckEffect(harness, Date.parse("2099-12-31T23:59:59.000Z"));
    assert.equal(effect.intervals.size, 0);
    assert.equal(effect.windowListeners.size, 0);
    assert.equal(effect.documentListeners.size, 0);
    assert.equal(harness.requests.length, 0);
  }
});

test("409 business conflicts preserve the server explanation and do not trigger another query", async () => {
  for (const code of ["ASSESSMENT_REQUIRES_REVIEW", "ASSESSMENT_IDENTITY_MISMATCH", "EVALUATION_IN_PROGRESS", "ASSESSMENT_ALREADY_CONSUMED"]) {
    const error = "La consulta vigente requiere revisión; no se hizo otra consulta.";
    const harness = createGateHarness({ responses: [{ status: 409, body: { ok: false, code, error, correlationId: "tracking-conflict" } }] });
    await harness.functions.submitAssessment({ preventDefault() {} });
    assert.equal(harness.state.view, "technical-error");
    assert.equal(harness.state.conflictMessage, error);
    assert.equal(harness.state.conflictCode, code);
    assert.equal(harness.state.correlationId, "tracking-conflict");
    assert.equal(harness.approvals.length, 0);
    assert.equal(harness.requests.length, 1);
  }
});

test("restoring a saved assessment preserves a business conflict using reads only", async () => {
  const error = "La consulta guardada está en revisión administrativa.";
  const harness = createGateHarness({
    responses: [{ status: 409, body: { ok: false, code: "ASSESSMENT_REQUIRES_REVIEW", error, correlationId: "tracking-read" } }],
    callbacks: ["loadInitialState"],
    overrides: { initialAssessmentId: approved.assessment.assessmentId, initialSolicitudId: 12, conflictMessage: "Mensaje anterior" },
  });
  await harness.functions.loadInitialState();
  assert.equal(harness.state.view, "technical-error");
  assert.equal(harness.state.conflictMessage, error);
  assert.equal(harness.state.correlationId, "tracking-read");
  assert.equal(harness.requests.length, 1);
  assert.ok(harness.requests.every(request => request.method === "GET"));
});

test("technical payloads are not exposed as business explanations", async () => {
  for (const status of [409, 422, 500]) {
    const harness = createGateHarness({ responses: [{ status, body: { ok: false, code: "EVALUATION_ERROR", error: "Sensitive internal failure" } }] });
    await harness.functions.submitAssessment({ preventDefault() {} });
    assert.equal(harness.state.view, "technical-error");
    assert.equal(harness.state.conflictMessage, null);
  }
});

test("review and in-progress conflicts link to authorized solicitudes without a paid retry or admin-only route", () => {
  const ui = loadJsxModule(sharedUi);
  const Panel = loadJsxModule(realDeclaration("TechnicalErrorPanel") + "\nmodule.exports = TechnicalErrorPanel;", {}, {
    ...ui, ...icons,
    Link: ({ children, ...props }) => React.createElement("a", props, children),
  });
  for (const [conflictCode, title] of [["ASSESSMENT_REQUIRES_REVIEW", "Consulta pendiente de revisión"], ["EVALUATION_IN_PROGRESS", "Consulta en proceso"]]) {
    const html = renderToStaticMarkup(React.createElement(Panel, {
      conflictCode, conflictMessage: "La consulta vigente requiere atención.",
      correlationId: "tracking-code", consumedCreditId: null, onRetry() { assert.fail("Unexpected query retry"); },
    }));
    assert.ok(html.includes(title));
    assert.ok(html.includes(conflictCode));
    assert.ok(html.includes('href="/dashboard/solicitudes"'));
    assert.ok(!html.includes('/dashboard/datacredito'));
    assert.ok(html.includes("Volver a solicitudes"));
    assert.ok(!html.includes("Intentar de nuevo"));
    assert.ok(!html.includes("No se pudo evaluar"));
    if (conflictCode === "EVALUATION_IN_PROGRESS") assert.ok(html.includes("Desistir la solicitud no cancela una consulta ya enviada"));
  }
});

test("a conflict preserves the created solicitud id and continuing opens that same draft", async () => {
  const harness = createGateHarness({ responses: [{ status: 409, body: {
    ok: false, code: "ASSESSMENT_REQUIRES_REVIEW", solicitudId: 2883,
    error: "La consulta vigente requiere revisión.",
  } }] });
  await harness.functions.submitAssessment({ preventDefault() {} });
  assert.equal(harness.state.conflictSolicitudId, 2883);
  assert.equal(harness.requests.length, 1);
  const ui = loadJsxModule(sharedUi);
  const Panel = loadJsxModule(realDeclaration("TechnicalErrorPanel") + "\nmodule.exports = TechnicalErrorPanel;", {}, {
    ...ui, ...icons, Link: ({ children, ...props }) => React.createElement("a", props, children),
  });
  const html = renderToStaticMarkup(React.createElement(Panel, {
    conflictCode: harness.state.conflictCode, conflictMessage: harness.state.conflictMessage,
    continuationHref: "/dashboard/creditos?mode=create-client&platform=iphone&draft=2883",
    correlationId: null, consumedCreditId: null, onRetry() { assert.fail("Unexpected new query"); },
  }));
  assert.ok(html.includes("Continuar solicitud"));
  assert.ok(html.includes("draft=2883"));
  assert.ok(!html.includes("Intentar de nuevo"));
  for (const solicitudId of [null, -1, 0, "other", 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(harness.functions.getResponseSolicitudId({ solicitudId }), null);
  }
});

test("a pending solicitud opens a manual reuse-only recovery with no automatic credit query", async () => {
  const harness = createGateHarness({ responses: [{ body: policy }], callbacks: ["loadInitialState", "submitAssessment"],
    overrides: { initialSolicitudId: 2883, initialAssessmentId: null, pendingAssessmentRecovery: true },
  });
  await harness.functions.loadInitialState();
  assert.equal(harness.state.view, "ready");
  assert.equal(harness.state.consentAccepted, false);
  assert.equal(harness.requests.length, 1);
  assert.equal(harness.requests[0].method, "GET");
  harness.context.consentAccepted = true;
  harness.context.fetch = async (url, options) => {
    harness.requests.push({ url, method: options.method, body: options.body });
    return Response.json({ ok: false, code: "EVALUATION_IN_PROGRESS", solicitudId: 2883, error: "La consulta está en proceso." }, { status: 409 });
  };
  await harness.functions.submitAssessment({ preventDefault() {} });
  const request = JSON.parse(harness.requests.at(-1).body);
  assert.equal(request.solicitudId, 2883);
  assert.equal(request.reuseOnly, true);
  assert.equal(request.documentNumber, "123456789");
  assert.equal(request.firstSurname, "PRUEBA");
  assert.equal(harness.state.conflictCode, "EVALUATION_IN_PROGRESS");
  assert.equal(harness.state.conflictSolicitudId, 2883);
  assert.equal(harness.requests.length, 2);
  assert.equal(harness.approvals.length, 0);
});


test("a pending recovery accepts the saved approval on the same solicitud without additional requests", async () => {
  const harness = createGateHarness({
    responses: [{ body: { ...approved, assessment: { ...approved.assessment, solicitudId: 2883 } } }],
    overrides: { initialSolicitudId: 2883, pendingAssessmentRecovery: true },
  });
  await harness.functions.submitAssessment({ preventDefault() {} });
  assert.equal(harness.state.view, "approved");
  assert.equal(harness.approvals.length, 1);
  assert.equal(harness.approvals[0].solicitudId, 2883);
  assert.equal(JSON.parse(harness.requests[0].body).reuseOnly, true);
  assert.equal(harness.requests.length, 1);
});


test("the advisor can reopen the current pending draft's saved-result form without issuing a request", async () => {
  const harness = createGateHarness({
    responses: [{ status: 409, body: { ok: false, code: "EVALUATION_IN_PROGRESS", solicitudId: 2883, error: "La consulta está en proceso." } }],
    callbacks: ["submitAssessment", "retryTechnicalFailure"],
    overrides: { initialSolicitudId: 2883, pendingAssessmentRecovery: true },
  });
  await harness.functions.submitAssessment({ preventDefault() {} });
  const ui = loadJsxModule(sharedUi);
  const Panel = loadJsxModule(realDeclaration("TechnicalErrorPanel") + "\nmodule.exports = TechnicalErrorPanel;", {}, {
    ...ui, ...icons, Link: ({ children, ...props }) => React.createElement("a", props, children),
  });
  const html = renderToStaticMarkup(React.createElement(Panel, {
    conflictMessage: harness.state.conflictMessage, conflictCode: harness.state.conflictCode,
    continuationHref: null, canReviewSavedResult: true, solicitudWallHref: "/dashboard/solicitudes?q=123456789",
    correlationId: null, consumedCreditId: null, onRetry: harness.functions.retryTechnicalFailure,
  }));
  assert.ok(html.includes("Revisar resultado guardado"));
  assert.ok(!html.includes("Intentar de nuevo"));
  assert.ok(!html.includes('/dashboard/datacredito'));
  harness.functions.retryTechnicalFailure();
  assert.equal(harness.state.view, "ready");
  assert.equal(harness.requests.length, 1);
  assert.equal(JSON.parse(harness.requests[0].body).reuseOnly, true);
});

function renderTechnicalErrorState(harness) {
  let expression;
  const visit = (node) => {
    if (ts.isIfStatement(node) && node.expression.getText(ast) === 'view === "technical-error"') {
      const returned = node.thenStatement.statements?.find(ts.isReturnStatement);
      expression = returned?.expression;
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  assert.ok(expression, "Must render the actual technical-error branch and its props");
  const ui = loadJsxModule(sharedUi);
  const Panel = loadJsxModule(realDeclaration("TechnicalErrorPanel") + "\nmodule.exports = TechnicalErrorPanel;", {}, {
    ...ui, ...icons, Link: ({ children, ...props }) => React.createElement("a", props, children),
  });
  const element = loadJsxModule(`module.exports = (${expression.getText(ast)});`, {}, {
    ...harness.context,
    TechnicalErrorPanel: Panel,
    retryTechnicalFailure: harness.functions.retryTechnicalFailure,
    solicitudWallHref: `/dashboard/solicitudes?q=${encodeURIComponent(harness.state.documentNumber)}`,
  });
  return renderToStaticMarkup(element);
}

test("un rechazo administrativo muestra un resultado breve y detiene los reintentos del asesor", async () => {
  const harness = createGateHarness({
    responses: [{ status: 409, body: { ok: false, code: "ADMINISTRATIVE_REJECTION", status: "NO_EVALUADO",
      error: "Detalle administrativo que se conserva para administración.",
      correlationId: "11111111-2222-4333-8444-555555555555" } }],
    callbacks: ["submitAssessment", "retryTechnicalFailure"],
    overrides: { documentNumber: "00123456789", firstSurname: "PRUEBA" },
  });
  await harness.functions.submitAssessment({ preventDefault() {} });
  assert.equal(harness.state.view, "technical-error");
  assert.equal(harness.state.conflictCode, "ADMINISTRATIVE_REJECTION");
  const html = renderTechnicalErrorState(harness);
  assert.ok(html.includes("Solicitud rechazada"));
  assert.ok(html.includes("No es posible continuar con esta solicitud."));
  for (const hidden of ["ADMINISTRATIVE_REJECTION", "NO_EVALUADO", "Código de seguimiento", "11111111-2222-4333-8444-555555555555", "Detalle administrativo", "información insuficiente", "Volver a créditos"]) {
    assert.ok(!html.includes(hidden), `El resultado del asesor no expone ${hidden}`);
  }
  assert.equal(html.match(/<a\b/g)?.length, 1);
  for (const action of ["Continuar solicitud", "Corregir datos", "Revisar disponibilidad", "Revisar resultado guardado"]) assert.ok(!html.includes(action));
  harness.functions.retryTechnicalFailure();
  await harness.functions.submitAssessment({ preventDefault() {} });
  assert.equal(harness.requests.length, 1);
  assert.equal(harness.state.view, "technical-error");
});

test("a generic submission error offers manual correction with preserved data and no automatic request", async () => {
  for (const response of [
    { status: 400, body: { ok: false, code: "INVALID_SURNAME" } },
    { status: 500, body: { ok: false, code: "EVALUATION_ERROR", correlationId: "tracking-error" } },
    new Error("Network connection lost"),
    { body: { ok: true, unexpected: true } },
  ]) {
    const harness = createGateHarness({ responses: [response],
      callbacks: ["submitAssessment", "retryTechnicalFailure"],
      overrides: { documentNumber: "00123456789", firstSurname: "PEÑA DEL RÍO" },
    });
    await harness.functions.submitAssessment({ preventDefault() {} });
    assert.equal(harness.state.view, "technical-error");
    assert.ok(renderTechnicalErrorState(harness).includes("Corregir datos"));
    harness.functions.retryTechnicalFailure();
    await new Promise(setImmediate);
    assert.equal(harness.state.view, "ready");
    assert.equal(harness.state.documentNumber, "00123456789");
    assert.equal(harness.state.firstSurname, "PEÑA DEL RÍO");
    assert.equal(harness.state.consentAccepted, true);
    assert.equal(harness.state.correlationId, null);
    assert.equal(harness.requests.length, 1, "Returning to edit must never call the server");
    assert.equal(harness.requests[0].method, "POST");
    assert.equal(harness.approvals.length, 0);
  }
});

test("manual correction cannot reopen review, pending, consumed or identity-conflict queries", async () => {
  for (const code of [
    "ASSESSMENT_REQUIRES_REVIEW", "EVALUATION_IN_PROGRESS", "SOLICITUD_OPERATION_IN_PROGRESS",
    "ASSESSMENT_ALREADY_CONSUMED", "ASSESSMENT_CONSUMED_ELSEWHERE",
    "ASSESSMENT_IDENTITY_MISMATCH", "SOLICITUD_IDENTITY_MISMATCH", "ASSESSMENT_RECOVERY_NOT_ALLOWED",
  ]) {
    const harness = createGateHarness({ responses: [{ status: 409, body: { ok: false, code } }],
      callbacks: ["submitAssessment", "retryTechnicalFailure"],
    });
    await harness.functions.submitAssessment({ preventDefault() {} });
    assert.ok(!renderTechnicalErrorState(harness).includes("Corregir datos"), code);
    harness.functions.retryTechnicalFailure();
    assert.equal(harness.state.view, "technical-error", code);
    assert.equal(harness.requests.length, 1, code);
  }
  const consumed = createGateHarness({ callbacks: ["retryTechnicalFailure"],
    overrides: { view: "technical-error", retryMode: "form", consumedCreditId: 99, conflictCode: null },
  });
  assert.ok(!renderTechnicalErrorState(consumed).includes("Corregir datos"));
  consumed.functions.retryTechnicalFailure();
  assert.equal(consumed.state.view, "technical-error");
  assert.equal(consumed.requests.length, 0);
});

test("an early requery assigned to another solicitud leads to the wall and blocks a duplicate submission", async () => {
  const harness = createGateHarness({
    responses: [{ status: 409, body: { ok: false, code: "EARLY_REQUERY_TARGET_MISMATCH" } }],
    callbacks: ["submitAssessment", "retryTechnicalFailure"],
  });
  await harness.functions.submitAssessment({ preventDefault() {} });
  assert.equal(harness.state.conflictCode, "EARLY_REQUERY_TARGET_MISMATCH");
  assert.match(harness.state.conflictMessage, /asignada a otra solicitud/);
  const html = renderTechnicalErrorState(harness);
  assert.match(html, /Consulta asignada a otra solicitud/);
  assert.match(html, /Volver a solicitudes/);
  for (const unexpected of ["Corregir datos", "Revisar disponibilidad", "Continuar solicitud", "Revisar resultado guardado"]) {
    assert.doesNotMatch(html, new RegExp(unexpected));
  }
  await harness.functions.retryTechnicalFailure();
  await harness.functions.submitAssessment({ preventDefault() {} });
  assert.equal(harness.state.view, "technical-error");
  assert.equal(harness.requests.length, 1);
  assert.equal(harness.approvals.length, 0);
});


const safeNoEvaluableMessage = "La respuesta de DataCrédito no contiene datos válidos suficientes para evaluar esta solicitud. Solicita revisión de la respuesta guardada antes de repetir la consulta.";
function assertSavedResponseReviewPanel(harness) {
  const ui = loadJsxModule(sharedUi);
  const Panel = loadJsxModule(realDeclaration("TechnicalErrorPanel") + "\nmodule.exports = TechnicalErrorPanel;", {}, {
    ...ui, ...icons, Link: ({ children, ...props }) => React.createElement("a", props, children),
  });
  const html = renderToStaticMarkup(React.createElement(Panel, {
    conflictCode: harness.state.conflictCode, conflictMessage: harness.state.conflictMessage,
    // Even stale action flags or a returned draft must not create a query loop.
    continuationHref: "/dashboard/creditos?mode=create-client&platform=iphone&draft=88",
    canRetryBootstrap: true, canCorrectInput: true, canReviewSavedResult: true,
    solicitudWallHref: "/dashboard/solicitudes?q=123456789",
    correlationId: harness.state.correlationId, consumedCreditId: null,
    onRetry() { assert.fail("A retained provider response requires review before any retry"); },
  }));
  assert.ok(html.includes("Solicitud pendiente de revisión"));
  assert.ok(html.includes("La solicitud requiere revisión de FINSER PAY."));
  assert.ok(!html.includes("Solicitud rechazada"), "Una respuesta incompleta conserva la revisión humana pendiente");
  assert.ok(html.includes('href="/dashboard/solicitudes?q=123456789"'));
  assert.ok(html.includes("Volver a solicitudes"));
  assert.equal(html.match(/<a\b/g)?.length, 1);
  for (const forbidden of ["Revisar disponibilidad", "Continuar solicitud", "Corregir datos", "Revisar resultado guardado", "No se pudo evaluar", "Sensitive provider detail", "NO_EVALUABLE_INFORMATION", "POLICY_SCORE_BAND_UNCONFIGURED", safeNoEvaluableMessage, "Solicita la revisión administrativa", "Código de seguimiento", "retained-response-get", "retained-response-post", "Volver a créditos"]) {
    assert.ok(!html.includes(forbidden), `The review state must not expose ${forbidden}`);
  }
}

test("GET 422 NO_EVALUABLE_INFORMATION conserva un motivo seguro y no ofrece otra consulta ni un bucle de disponibilidad", async () => {
  const harness = createGateHarness({
    responses: [{ status: 422, body: {
      ok: false, code: "NO_EVALUABLE_INFORMATION", error: "Sensitive provider detail", correlationId: "retained-response-get",
    } }],
    callbacks: ["loadInitialState", "retryTechnicalFailure", "submitAssessment"],
    overrides: { initialSolicitudId: 12, initialAssessmentId: approved.assessment.assessmentId },
  });
  await harness.functions.loadInitialState();
  assert.equal(harness.state.view, "technical-error");assert.equal(harness.state.retryMode, "bootstrap");
  assert.equal(harness.state.conflictCode, "NO_EVALUABLE_INFORMATION");assert.equal(harness.state.conflictMessage, safeNoEvaluableMessage);
  assert.equal(harness.state.correlationId, "retained-response-get");assert.equal(harness.approvals.length, 0);
  assert.deepEqual(harness.requests.map(request => request.method), ["GET"]);
  assertSavedResponseReviewPanel(harness);
  await harness.functions.retryTechnicalFailure();
  await harness.functions.submitAssessment({ preventDefault() {} });
  assert.equal(harness.requests.length, 1, "Reviewing a retained response never starts a POST or repeats bootstrap");
  assert.equal(harness.state.view, "technical-error");assert.equal(harness.approvals.length, 0);
});

test("los fallos temporales conservan su explicación y la acción de revisar disponibilidad", () => {
  const ui = loadJsxModule(sharedUi);
  const Panel = loadJsxModule(realDeclaration("TechnicalErrorPanel") + "\nmodule.exports = TechnicalErrorPanel;", {}, {
    ...ui, ...icons, Link: ({ children, ...props }) => React.createElement("a", props, children),
  });
  for (const conflictCode of ["PROVIDER_TIMEOUT", "DATACREDITO_NOT_CONFIGURED", "AUTHENTICATION_FAILED"]) {
    const html = renderToStaticMarkup(React.createElement(Panel, {
      conflictCode, conflictMessage: "El servicio no respondió. Revisa la disponibilidad.",
      canRetryBootstrap: true, correlationId: "temporary-failure-tracking", consumedCreditId: null,
      onRetry() { assert.fail("Renderizar un fallo temporal nunca reintenta la consulta"); },
    }));
    assert.ok(html.includes("El servicio no respondió."));
    assert.ok(html.includes("Revisar disponibilidad"));
    assert.ok(html.includes(conflictCode));
    assert.ok(html.includes("temporary-failure-tracking"));
    assert.ok(!html.includes("Solicitud rechazada"));
  }
});

test("POST 422 NO_EVALUABLE_INFORMATION muestra revisión de la respuesta guardada y no reenvía ni aprueba", async () => {
  const harness = createGateHarness({ responses: [{ status: 422, body: {
    ok: false, code: "NO_EVALUABLE_INFORMATION", error: "Sensitive provider detail", correlationId: "retained-response-post", solicitudId: 88,
  } }], callbacks: ["submitAssessment", "retryTechnicalFailure"] });
  await harness.functions.submitAssessment({ preventDefault() {} });
  assert.equal(harness.state.view, "technical-error");assert.equal(harness.state.retryMode, "form");
  assert.equal(harness.state.conflictCode, "NO_EVALUABLE_INFORMATION");assert.equal(harness.state.conflictMessage, safeNoEvaluableMessage);
  assert.equal(harness.state.correlationId, "retained-response-post");assert.equal(harness.state.conflictSolicitudId, 88);
  assert.equal(harness.requests.length, 1);assert.equal(harness.requests[0].method, "POST");assert.equal(harness.approvals.length, 0);
  assertSavedResponseReviewPanel(harness);
  await harness.functions.retryTechnicalFailure();
  await harness.functions.submitAssessment({ preventDefault() {} });
  assert.equal(harness.requests.length, 1, "The initial provider response must not trigger another evaluation");
  assert.equal(harness.state.view, "technical-error");assert.equal(harness.approvals.length, 0);
});

test("la explicación de respuesta no evaluable exige su código y estado permitidos", () => {
  const harness = createGateHarness({ callbacks: [] });
  const getMessage = harness.functions.getAssessmentConflictMessage;
  for (const [code, status] of [["NO_EVALUABLE_INFORMATION", 500], ["NO_EVALUABLE_INFORMATION", 409], ["NO_EVALUABLE_INFORMATION", 200], ["EVALUATION_ERROR", 422], ["AUTHENTICATION_FAILED", 422]]) {
    assert.equal(getMessage({ code, error: "Sensitive provider detail" }, new Response(null, { status })), null);
  }
  assert.equal(harness.functions.isRecoverableInitialAssessmentFailure(new Response(null, { status: 422 }), { code: "NO_EVALUABLE_INFORMATION" }), false);
});

test("una banda de puntaje sin configurar conserva la solicitud en revisión y no repite GET ni POST", async () => {
  for (const operation of ["GET", "POST"]) {
    const recovery = operation === "GET";
    const harness = createGateHarness({
      responses: [{ status: 422, body: {
        ok: false, code: "POLICY_SCORE_BAND_UNCONFIGURED", error: "Sensitive provider detail",
        correlationId: "retained-response-get", solicitudId: 88,
      } }],
      callbacks: ["loadInitialState", "retryTechnicalFailure", "submitAssessment"],
      ...(recovery ? { overrides: { initialSolicitudId: 12, initialAssessmentId: approved.assessment.assessmentId } } : {}),
    });
    if (recovery) await harness.functions.loadInitialState();
    else await harness.functions.submitAssessment({ preventDefault() {} });
    assert.equal(harness.state.conflictCode, "POLICY_SCORE_BAND_UNCONFIGURED");
    assert.match(harness.state.conflictMessage, /no tiene configurada una banda/);
    assert.equal(harness.state.view, "technical-error");
    assertSavedResponseReviewPanel(harness);
    await harness.functions.retryTechnicalFailure();
    await harness.functions.submitAssessment({ preventDefault() {} });
    assert.deepEqual(harness.requests.map(request => request.method), [operation]);
    assert.equal(harness.approvals.length, 0);
    assert.equal(harness.state.view, "technical-error");
  }
});


const exceptionalApproval = () => ({
  ok: true, status: "NO_EVALUADO", assessmentId: approved.assessment.assessmentId,
  platform: "IPHONE", solicitudId: 12, documentNumber: "123456789", firstSurname: "PRUEBA",
  offer: null, expiresAt: "2099-10-25T05:00:00.000Z",
  creditAuthorization: {
    source: "INTERNAL_EXCEPTION", exceptionId: "a710d188-4f94-44ef-94cd-42f8807f4daf",
    solicitudId: 12, assessmentId: approved.assessment.assessmentId,
    expiresAt: "2099-10-24T05:00:00.000Z", offer: { ...approved.assessment.offer },
  },
});

test("restores a scoped internal risk authorization by GET without changing the provider result", async () => {
  const payload = exceptionalApproval();
  const harness = createGateHarness({
    callbacks: ["loadInitialState"],
    overrides: { initialSolicitudId: 12, initialAssessmentId: payload.assessmentId },
    responses: [{ body: payload }],
  });
  await harness.functions.loadInitialState();
  assert.deepEqual(harness.requests.map(request => request.method), ["GET"]);
  assert.match(harness.requests[0].url, /draftId=12/);
  assert.equal(harness.approvals.length, 1);
  assert.equal(harness.approvals[0].creditAuthorizationSource, "INTERNAL_EXCEPTION");
  assert.equal(harness.approvals[0].creditRiskExceptionId, payload.creditAuthorization.exceptionId);
  assert.equal(harness.approvals[0].offer.maxFinancedAmount, payload.creditAuthorization.offer.maxFinancedAmount);
  assert.equal(harness.approvals[0].expiresAt, payload.creditAuthorization.expiresAt);
  assert.equal(payload.status, "NO_EVALUADO");
  assert.equal(payload.offer, null);
});

test("rejects stale, mismatched or malformed internal authorization snapshots", () => {
  const { functions } = createGateHarness({ callbacks: [] });
  const fallback = { solicitudId: 12, assessmentId: approved.assessment.assessmentId, documentNumber: "123456789", firstSurname: "PRUEBA" };
  const valid = exceptionalApproval();
  assert.equal(functions.normalizeDecision(valid), "INTERNAL_EXCEPTION");
  assert.equal(functions.normalizeApprovedAssessment(valid, fallback).creditAuthorizationSource, "INTERNAL_EXCEPTION");
  for (const mutation of [
    value => { value.creditAuthorization.solicitudId = 13; },
    value => { value.creditAuthorization.assessmentId = "b710d188-4f94-44ef-94cd-42f8807f4daf"; },
    value => { value.creditAuthorization.exceptionId = "not-an-authorization"; },
    value => { value.creditAuthorization.expiresAt = "2000-10-24T05:00:00.000Z"; },
    value => { value.creditAuthorization.expiresAt = "invalid"; },
    value => { value.documentNumber = "987654321"; },
    value => { value.status = "RECHAZADO"; },
    value => { value.creditAuthorization.offer = null; },
  ]) {
    const payload = exceptionalApproval(); mutation(payload);
    assert.equal(functions.normalizeApprovedAssessment(payload, fallback), null, JSON.stringify(payload));
  }
  assert.equal(functions.normalizeApprovedAssessment(valid, { ...fallback, solicitudId: null }), null);
  assert.equal(functions.normalizeDecision({ ...valid, creditAuthorization: undefined }), null);
});
