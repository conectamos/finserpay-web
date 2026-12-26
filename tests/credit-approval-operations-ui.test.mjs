import * as aucoControl from "../lib/auco/operations-control.ts";
import assert from "node:assert/strict";
import { aucoRequestJoin } from "../lib/auco/solicitud-state.ts";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";
import * as operationGuards from "../lib/approval-operations-core.ts";
import * as signatureStatus from "../lib/firmaseguro-status.ts";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const rolloutEnv = { FIRMASEGURO_PORTAL_RESEND_ENABLED: "true" };
const rollout = { exports: {} };
runInNewContext(ts.transpileModule(read("lib/firmaseguro-portal-rollout.ts"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { module: rollout, exports: rollout.exports, process: { env: rolloutEnv },
  require(name) { if (name === "server-only") return {}; throw new Error(`Unexpected rollout import: ${name}`); } });

const operationalRead = { exports: {} };
runInNewContext(ts.transpileModule(read("lib/approval-operations-read.ts"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, {
  module: operationalRead, exports: operationalRead.exports, Date,
  require(name) {
    if (name === "server-only") return {};
    if (name === "@/lib/prisma") return { default: {} };
    if (name === "@/lib/firmaseguro-portal-rollout") return rollout.exports;
    if (name === "@/lib/approval-operations-core") return operationGuards;
    if (name === "@/lib/auco/solicitud-state") return { aucoRequestJoin, hasAucoRequests: async () => false };
    if (name === "@/lib/firmaseguro-status") return signatureStatus;
    if (name === "@/lib/credit-amortization-contract") return { readFinancingTermsSeal: () => null };
    if (name === "@/lib/credit-device-replacement-remission") return { getReplacementRemission: async () => null };
    if (name === "@/lib/ally-payments-core") return { resolveAllyPaymentPlatform: () => null };
    throw new Error("Unexpected operational read dependency: " + name);
  },
});

async function pendingCaseFromReader(platform, portalEnabled = true) {
  const stamp = "2026-10-05T20:27:00.000Z";
  const row = {
    id: 22, estado: "ABIERTO", currentStep: 4, clienteNombre: "Cliente pendiente",
    clienteDocumento: "1052962070", clienteTelefono: "3218928117", clienteCorreo: "cliente@example.com",
    imei: "111111111111111", plataforma: platform,
    payload: { referenciaEquipo: platform === "ANDROID" ? "HONOR X7D" : "iPhone QA" },
    createdAt: stamp, updatedAt: stamp, expiresAt: "2199-01-01T00:00:00.000Z",
  };
  const process = {
    id: 30, processUuid: "20000000-0000-4000-8000-000000000002", status: "CREATED",
    requestPayload: { signers: [{ number: "3218928117", email: "cliente@example.com" }] },
    draftPayload: { clienteTelefono: "3218928117", clienteCorreo: "cliente@example.com" },
    lastError: null, hasSignedDocument: false, createdAt: stamp, completedAt: null, supersededAt: null,
  };
  rolloutEnv.FIRMASEGURO_PORTAL_RESEND_ENABLED = String(portalEnabled);
  try { return await operationalRead.exports.getOperationalCase("DRAFT", 22, {
    $queryRawUnsafe: async sql => {
      if (sql.includes('FROM "CreditoBorrador" draft')) return [row];
      if (sql.includes('FROM "FirmaSeguroProcess"')) return [process];
      if (sql.includes("to_regclass(")) return [{ present: false }];
      if (sql.includes('FROM "IphoneEnrollmentReview"') || sql.includes('FROM "SolicitudImeiCorrectionAudit"') ||
          sql.includes('FROM "ApprovalOperationalAction"')) return [];
      throw new Error("Unexpected pending case query: " + sql);
    },
  }); } finally { rolloutEnv.FIRMASEGURO_PORTAL_RESEND_ENABLED = "true"; }
}

for (const panel of ["imei", "signature"]) test(`el enlace contextual de ${panel} consulta el crédito sin abrir su formulario ni modificarlo`, async () => {
  const components = Object.fromEntries(["Badge", "Button", "Card", "Input", "LoadingState", "PageHeader", "Select", "StatusPill"]
    .map(name => [name, Object.defineProperty(() => null, "name", { value: name })]));
  const slots = [], requests = [];
  let hookIndex = 0, dirty = true, effects = [], tree;
  const hooks = {
    useState(initial) {
      const index = hookIndex++;
      slots[index] ||= { value: typeof initial === "function" ? initial() : initial };
      return [slots[index].value, value => {
        const next = typeof value === "function" ? value(slots[index].value) : value;
        if (!Object.is(next, slots[index].value)) { slots[index].value = next; dirty = true; }
      }];
    },
    useRef(value) { const index = hookIndex++; slots[index] ||= { current: value }; return slots[index]; },
    useEffect(effect, deps) {
      const index = hookIndex++;
      if (!slots[index] || deps.some((value, part) => !Object.is(value, slots[index].deps[part]))) {
        effects.push(() => { slots[index]?.cleanup?.(); slots[index] = { deps, cleanup: effect() }; });
      }
    },
  };
  const fixture = {
    kind: "CREDIT", id: 18, number: "0000300085", clientName: "Cliente contextual", document: "0001234567",
    phone: "3001234567", email: "qa@example.test", status: "FINALIZADO", equipment: "iPhone QA", imei: "000123456789012", timeline: [],
    signature: { status: "SIGNED", processUuid: "signed-18", sentPhone: "3001234567", sentEmail: "qa@example.test" },
    capabilities: { canChangeImei: true, canResendSignature: true }, replacement: null, remission: null,
  };
  const props = { mode: panel, preferredPanel: panel, initialCase: { kind: "CREDIT", id: 18 } };
  const loaded = { exports: {} };
  const node = (type, props) => ({ type, props });
  runInNewContext(ts.transpileModule(read("app/dashboard/aprobaciones/approval-operations.tsx"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText, {
    module: loaded, exports: loaded.exports, AbortController, Intl, Date,
    fetch: async (url, options = {}) => {
      requests.push({ url, method: options.method || "GET" });
      return { ok: true, json: async () => ({ ok: true, item: fixture }) };
    },
    require(name) {
      if (name === "react") return hooks;
      if (name === "react/jsx-runtime") return { jsx: node, jsxs: node, Fragment: "fragment" };
      if (name === "lucide-react") return new Proxy({}, { get: () => () => null });
      if (name === "@/app/_components/finser-ui") return components;
      if (name === "@/app/_components/finser-confirm-dialog") return { default: () => null };
      if (name === "@/app/_components/finser-support-link") return { default: "FinserSupportLink" };
      if (name === "./credit-welcome-voice-result") return { default: () => null };
      if (name === "@/lib/auco/operations-control") return aucoControl;
      if (["./auco-history","./auco-withdrawal","./auco-inbox","./auco-capture-viewer"].includes(name)) return { default:name };
      if (name === "./auco-credit-reissue" || name === "./auco-reactivate") return { default: () => null };
      if (name === "./centro/analyst-center") return { AnalystAucoDestination: "AnalystAucoDestination" };
      if (name === "./approval-operations.module.css") return { default: new Proxy({}, { get: (_, key) => String(key) }) };
      throw new Error("Unexpected import: " + name);
    },
  });
  async function flush() {
    for (let cycle = 0; cycle < 30; cycle++) {
      if (dirty) { dirty = false; hookIndex = 0; effects = []; tree = loaded.exports.default(props); effects.forEach(effect => effect()); }
      await setImmediate();
      if (!dirty) return;
    }
    assert.fail("The contextual component did not settle");
  }
  const nodes = value => Array.isArray(value) ? value.flatMap(nodes) : !value || typeof value !== "object" ? [] : [value, ...nodes(value.props?.children)];
  const text = value => Array.isArray(value) ? value.map(text).join(" ") : typeof value === "string" ? value : value && typeof value === "object" ? text(value.props?.children) : "";
  await flush();
  assert.ok(requests.some(request => request.url === "/api/aprobaciones/operativo/credit/18"));
  assert.equal(nodes(tree).filter(node => node.props?.id === `approval-${panel === "imei" ? "imei" : "signature"}-panel`).length, 0);
  const button = nodes(tree).find(node => node.type === components.Button && text(node.props.children).trim() === (panel === "imei" ? "Cambio de IMEI" : "Firma histórica"));
  assert.ok(button);
  button.props.onClick();
  await flush();
  assert.equal(nodes(tree).filter(node => node.props?.id === `approval-${panel === "imei" ? "imei" : "signature"}-panel`).length, 1);
  if (panel === "imei") assert.equal(nodes(tree).find(node => node.props?.id === "approval-imei-reason").props.value, "Garantía");
  assert.ok(requests.every(request => request.method === "GET"));
  slots.forEach(slot => slot?.cleanup?.());
});

test("Aprobaciones abre el detalle con cuenta nominal y no ofrece SADMIN al analista", () => {
  const operations = () => null;
  const consoleView = () => null;
  const sadmin = () => null;
  const states = [];
  let cursor = 0;
  const node = (type, props) => ({ type, props });
  const source = read("app/dashboard/aprobaciones/approval-workspace.tsx");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loaded = { exports: {} };
  runInNewContext(compiled, {
    module: loaded, exports: loaded.exports,
    require(name) {
      if (name === "react") return { useState(initial) {
        const index = cursor++;
        if (!(index in states)) states[index] = initial;
        return [states[index], value => { states[index] = typeof value === "function" ? value(states[index]) : value; }];
      } };
      if (name === "react/jsx-runtime") return { jsx: node, jsxs: node, Fragment: "fragment" };
      if (name === "lucide-react") return { Bell: () => null };
      if (name === "./approval-console") return { default: consoleView };
      if (name === "./approval-operations") return { default: operations };
      if (name === "./sadmin-credit-table") return { default: sadmin };
      if (name === "./shared-access-control") return { default: () => null };
      throw new Error("Unexpected import: " + name);
    },
  });
  const Workspace = loaded.exports.default;
  const render = props => { cursor = 0; return Workspace(props); };
  function findAll(tree, predicate) {
    const matches = [];
    function visit(value) {
      if (Array.isArray(value)) return value.forEach(visit);
      if (!value || typeof value !== "object") return;
      if (predicate(value)) matches.push(value);
      visit(value.props?.children);
    }
    visit(tree);
    return matches;
  }
  const has = (tree, type) => findAll(tree, item => item.type === type).length > 0;
  const personalProps = { allowOperations: true, canManageSadmin: false, userName: "Analista Finser" };
  let tree = render(personalProps);
  assert.ok(has(tree, operations));
  assert.ok(has(tree, consoleView));
  assert.equal(findAll(tree, item => item.type === "h1")[0].props.children, "Bandeja de aprobaciones");
  assert.equal(findAll(tree, item => item.type === consoleView)[0].props.onOpenSadmin, undefined,
    "el analista no recibe el comando de control SADMIN");

  findAll(tree, item => item.type === "button" && item.props?.children === "Detalle del crédito")[0].props.onClick();
  tree = render(personalProps);
  assert.ok(has(tree, operations));
  assert.equal(findAll(tree, item => item.type === operations)[0].props.active, true,
    "el detalle operativo se abre bajo demanda");

  findAll(tree, item => item.type === operations)[0].props.onOpenApproval(42);
  tree = render(personalProps);
  assert.ok(has(tree, consoleView));
  assert.ok(has(tree, operations), "la ficha se mantiene montada para conservar el crédito seleccionado");
  assert.equal(findAll(tree, item => item.type === operations)[0].props.active, false);
  assert.equal(findAll(tree, item => item.type === consoleView)[0].props.focusCreditId, 42,
    "el botón de FirmaSeguro debe abrir el expediente exacto");

  states.length = 0;
  tree = render({ shared: true });
  assert.ok(has(tree, consoleView));
  assert.ok(!has(tree, operations));
});

test("detalle operativo se ofrece en la sesión nominal y SADMIN depende del administrador central", () => {
  const page = read("app/dashboard/aprobaciones/page.tsx");
  const workspace = read("app/dashboard/aprobaciones/approval-workspace.tsx");
  const sharedPage = read("app/revision-creditos/page.tsx");
  assert.match(page, /allowOperations=\{sharedContext === undefined\}/);
  assert.match(page, /canManageSadmin=\{centralAdmin && sharedContext === undefined\}/);
  assert.match(workspace, /view === "operations" && allowOperations/);
  assert.doesNotMatch(page, /AdminWorkspaceTopbar/);
  assert.match(workspace, /onOpenSadmin=\{canManageSadmin \? \(\) => setView\("sadmin"\) : undefined\}/);
  assert.doesNotMatch(workspace, /manageSharedAccess/);
  assert.match(sharedPage, /<ApprovalWorkspace shared\s*\/>/);
  assert.doesNotMatch(sharedPage, /allowOperations/);
});

test("la vista distingue el cambio por garantía pendiente de enrolamiento del envío de una nueva firma", () => {
  const ui = read("app/dashboard/aprobaciones/approval-operations.tsx");
  assert.match(ui, /detail\?\.kind === "CREDIT" \? "Solicitar cambio y nueva remisión"/);
  assert.match(ui, /detail\.capabilities\.canConfirmReplacement/);
  assert.match(ui, /"PENDING_ENROLLMENT"/);
  assert.match(ui, /setConfirmation\("imei-confirm"\)/);
  assert.match(ui, /El enrolamiento del nuevo equipo fue aprobado/);
  assert.match(ui, /se regenerará una nueva versión del contrato/);
  assert.match(ui, /detail\.remission\?\.status !== "PENDING_REVIEW"/);
  assert.match(ui, /action === "REJECT" && \(note\.length < 5/);
});

test("la pantalla nunca presenta un fallo técnico de FirmaSeguro como rechazo", () => {
  const ui = read("app/dashboard/aprobaciones/approval-operations.tsx");
  assert.match(ui, /case "TECHNICAL_ERROR": return "Error técnico: requiere revisión"/);
  assert.doesNotMatch(ui, /firma rechazada|Firma rechazada/i);
});

test("las gestiones se abren bajo demanda y la remisión firmada requiere revisión explícita", async () => {
  const components = Object.fromEntries(["Badge", "Button", "Card", "Input", "LoadingState", "Select", "StatusPill"]
    .map(name => [name, Object.defineProperty(() => null, "name", { value: name })]));
  const ConfirmDialog = () => null;
  const node = (type, props) => ({ type, props });
  const slots = [];
  let cursor = 0;
  const hooks = {
    useState(initial) {
      const index = cursor++;
      slots[index] ||= { value: initial };
      return [slots[index].value, value => { slots[index].value = typeof value === "function" ? value(slots[index].value) : value; }];
    },
    useRef(initial) { const index = cursor++; slots[index] ||= { current: initial }; return slots[index]; },
    useEffect() { cursor++; },
  };
  const caseDetail = {
    kind: "CREDIT", id: 8, number: "CR-8", clientName: "Cliente QA", document: "12345678",
    phone: "3001234567", email: "qa@example.com", status: "FINALIZADO", equipment: "iPhone QA",
    imei: "111111111111111", updatedAt: "2026-10-04T12:00:00Z", timeline: [],
    signature: { status: "SIGNED", rawStatus: "SIGNED", processUuid: "process-8", sentPhone: "3001234567",
      sentEmail: "qa@example.com", sentAt: null, signedAt: "2026-10-04T12:00:00Z" },
    enrollmentReviewId: null, requiresEnrollmentReapproval: false, pendingVersion: null,
    replacement: null, remission: null,
    capabilities: { preSettlementApprovalCreditId: 8, canChangeImei: true, canDispatchSignatureWithImei: false,
      canFinalizeImei: false, canConfirmReplacement: false, canUpdateContact: false,
      canResendSignature: false, reason: null },
  };
  let openedCreditId = null;
  let remissionRequest = null;
  let contactRequest = null;
  let signatureRequest = null;
  let approvalReviewReads = 0;
  const response = payload => ({ ok: true, json: async () => payload });
  const source = read("app/dashboard/aprobaciones/approval-operations.tsx");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loaded = { exports: {} };
  runInNewContext(compiled, {
    module: loaded, exports: loaded.exports, AbortController, Intl, Date, crypto: globalThis.crypto,
    fetch: async (url, init) => {
      if (url.startsWith("/api/aprobaciones/operativo?q=")) return response({ ok: true, items: [caseDetail] });
      if (url === "/api/aprobaciones/operativo/credit/8") return response({ ok: true, item: caseDetail });
      if (url === "/api/aprobaciones/8/datos") {
        approvalReviewReads++;
        return response({ ok: true, item: { review: { revision: 3, reviewHash: "a".repeat(64) } } });
      }
      if (url === "/api/aprobaciones/operativo/credit/8/contacto" && init?.method === "PATCH") {
        contactRequest = JSON.parse(init.body);
        caseDetail.phone = contactRequest.phone;
        caseDetail.email = contactRequest.email;
        return response({ ok: true, message: "Contacto actualizado" });
      }
      if (url === "/api/aprobaciones/operativo/credit/8/firma" && init?.method === "POST") {
        signatureRequest = JSON.parse(init.body);
        caseDetail.signature.status = "PENDING";
        return response({ ok: true, operation: { id: "signature-8", status: "REQUESTED", message: "Solicitud enviada" } });
      }
      if (url === "/api/aprobaciones/operativo/credit/8/remision" && init?.method === "POST") {
        remissionRequest = JSON.parse(init.body);
        return response({ ok: true, remission: caseDetail.remission });
      }
      throw new Error("Unexpected request: " + url);
    },
    require(name) {
      if (name === "react") return hooks;
      if (name === "react/jsx-runtime") return { jsx: node, jsxs: node, Fragment: "fragment" };
      if (name === "lucide-react") return new Proxy({}, { get: () => () => null });
      if (name === "@/app/_components/finser-ui") return components;
      if (name === "@/app/_components/finser-confirm-dialog") return { default: ConfirmDialog };
      if (name === "@/app/_components/finser-support-link") return { default: "FinserSupportLink" };
      if (name === "./credit-welcome-voice-result") return { default: () => null };
      if (name === "@/lib/auco/operations-control") return aucoControl;
      if (["./auco-history","./auco-withdrawal","./auco-inbox","./auco-capture-viewer"].includes(name)) return { default:name };
      if (name === "./auco-credit-reissue" || name === "./auco-reactivate") return { default: () => null };
      if (name === "./centro/analyst-center") return { AnalystAucoDestination: "AnalystAucoDestination" };
      if (name === "./approval-operations.module.css") return { default: new Proxy({}, { get: (_, key) => String(key) }) };
      throw new Error("Unexpected import: " + name);
    },
  });
  const render = () => { cursor = 0; return loaded.exports.default({ onOpenApproval: id => { openedCreditId = id; } }); };
  const nodes = value => Array.isArray(value) ? value.flatMap(nodes) : !value || typeof value !== "object" ? [] :
    [value, ...nodes(value.props?.children)];
  const textOf = value => Array.isArray(value) ? value.map(textOf).join(" ") : typeof value === "string" ? value :
    value && typeof value === "object" ? textOf(value.props?.children) : "";
  const find = (tree, predicate) => nodes(tree).find(predicate);
  const button = (tree, label) => find(tree, item => item.type === components.Button && textOf(item.props.children).includes(label));
  const card = (tree, id) => find(tree, item => item.type === components.Card && item.props.id === id);

  let tree = render();
  assert.equal(card(tree, "approval-imei-panel"), undefined);
  assert.equal(card(tree, "approval-signature-panel"), undefined);
  find(tree, item => item.type === components.Input && item.props.id === "approval-operations-search")
    .props.onChange({ target: { value: "CR-8" } });
  tree = render();
  await find(tree, item => item.type === "form" && item.props.role === "search")
    .props.onSubmit({ preventDefault() {} });
  await setImmediate();
  tree = render();
  assert.ok(button(tree, "Cambio de IMEI"));
  assert.ok(button(tree, "Firma histórica"));
  assert.equal(card(tree, "approval-imei-panel"), undefined, "el formulario no aparece automáticamente");
  button(tree, "Cambio de IMEI").props.onClick();
  tree = render();
  assert.ok(card(tree, "approval-imei-panel"));
  assert.equal(find(tree, item => item.type === components.Select && item.props.id === "approval-imei-reason")?.props.value, "Garantía");
  assert.equal(find(tree, item => item.type === components.Input && item.props.id === "approval-new-imei")?.props.disabled, false);

  button(tree, "Firma histórica").props.onClick();
  tree = render();
  assert.equal(card(tree, "approval-imei-panel"), undefined);
  assert.ok(card(tree, "approval-signature-panel"));
  button(tree, "Gestionar firma en aprobaciones").props.onClick();
  assert.equal(openedCreditId, 8);

  caseDetail.capabilities.canUpdateContact = true;
  caseDetail.capabilities.canResendSignature = true;
  tree = render();
  assert.equal(button(tree, "Actualizar contacto"), undefined,
    "un contrato firmado no ofrece cambiar el contacto como si fuera un reenvío del documento existente");
  assert.equal(contactRequest, null);

  tree = render();
  button(tree, "Reenviar firma").props.onClick();
  tree = render();
  find(tree, item => item.type === components.Input && item.props.id === "approval-signature-reason")
    .props.onChange({ target: { value: "Nueva versión solicitada" } });
  tree = render();
  button(tree, "Continuar").props.onClick();
  tree = render();
  const reissueConfirm = find(tree, item => item.type === ConfirmDialog && item.props.title === "Reenviar firma");
  assert.match(reissueConfirm.props.description, /3001234567.*qa@example\.com/);
  reissueConfirm.props.onConfirm();
  await setImmediate();
  assert.equal(approvalReviewReads, 1, "el cliente obtiene la revisión vigente antes de solicitar otra versión contractual");
  assert.equal(signatureRequest.expectedRevision, 3);
  assert.equal(signatureRequest.expectedReviewHash, "a".repeat(64));
  assert.equal(signatureRequest.expectedProcessUuid, "process-8");
  assert.equal(caseDetail.signature.status, "PENDING", "el POST no adelanta la firma a completada");

  caseDetail.signature.status = "NOT_SENT";
  caseDetail.capabilities.canResendSignature = false;
  caseDetail.capabilities.signatureReason = "Error técnico: requiere revisión. No se pudo verificar el origen contractual.";
  tree = render();
  assert.equal(button(tree, "Enviar firma"), undefined,
    "un crédito sin firma verificable no puede ofrecer un envío que el servidor no autoriza");
  assert.ok(textOf(tree).includes(caseDetail.capabilities.signatureReason));
  assert.ok(button(tree, "Abrir revisión"));

  caseDetail.capabilities.canSendSignature = true;
  caseDetail.capabilities.signatureReason = null;
  caseDetail.signature.processUuid = null;
  tree = render();
  assert.ok(button(tree, "Enviar firma"), "la firma inicial se habilita solo cuando el servidor expone la capacidad");
  button(tree, "Enviar firma").props.onClick();
  tree = render();
  find(tree, item => item.type === components.Input && item.props.id === "approval-signature-reason")
    .props.onChange({ target: { value: "Firma inicial del contrato" } });
  tree = render();
  button(tree, "Continuar").props.onClick();
  tree = render();
  find(tree, item => item.type === ConfirmDialog && item.props.title === "Enviar firma")
    .props.onConfirm();
  await setImmediate();
  assert.equal(signatureRequest.expectedRevision, 3);
  assert.equal(signatureRequest.expectedReviewHash, "a".repeat(64));
  assert.equal(signatureRequest.expectedProcessUuid, null);
  assert.equal(caseDetail.signature.status, "PENDING");

  caseDetail.capabilities.canChangeImei = false;
  caseDetail.replacement = { id: "replacement-8", status: "PENDING_ENROLLMENT", previousImei: caseDetail.imei,
    newImei: "222222222222222", reason: "Garantía", createdAt: "2026-10-04T12:00:00Z" };
  caseDetail.remission = { id: "remission-8", replacementId: "replacement-8", version: 1,
    status: "PENDING_REVIEW", photoSha256: "a".repeat(64), requestedAt: "2026-10-04T12:00:00Z",
    uploadedAt: "2026-10-04T13:00:00Z", reviewedAt: null, uploadedByName: "Aliado QA" };
  button(tree, "Cambio de IMEI").props.onClick();
  tree = render();
  assert.equal(find(tree, item => item.type === components.Input && item.props.id === "approval-new-imei"), undefined,
    "la gestión pendiente no muestra un campo inutilizable");
  assert.match(find(tree, item => item.type === "a" && textOf(item.props.children).includes("Ver foto de remisión"))?.props.href || "",
    /replacementId=replacement-8/);
  button(tree, "Solicitar nueva foto").props.onClick();
  tree = render();
  find(tree, item => item.type === components.Input && item.props.id === "approval-remission-note")
    .props.onChange({ target: { value: "Falta la firma del cliente" } });
  tree = render();
  button(tree, "Continuar").props.onClick();
  tree = render();
  find(tree, item => item.type === ConfirmDialog && item.props.title === "Solicitar otra foto de remisión")
    .props.onConfirm();
  await setImmediate();
  assert.equal(remissionRequest.replacementId, "replacement-8");
  assert.equal(remissionRequest.action, "REJECT");
  assert.equal(remissionRequest.note, "Falta la firma del cliente");
});

test("FirmaSeguro permite corregir contacto y enviar una firma inicial sin anticipar la aprobación", async () => {
  const components = Object.fromEntries(["Badge", "Button", "Card", "Input", "LoadingState", "Select", "StatusPill"]
    .map(name => [name, Object.defineProperty(() => null, "name", { value: name })]));
  const ConfirmDialog = () => null;
  const node = (type, props) => ({ type, props });
  const slots = [];
  let cursor = 0;
  const hooks = {
    useState(initial) {
      const index = cursor++;
      slots[index] ||= { value: initial };
      return [slots[index].value, value => { slots[index].value = typeof value === "function" ? value(slots[index].value) : value; }];
    },
    useRef(initial) { const index = cursor++; slots[index] ||= { current: initial }; return slots[index]; },
    useEffect() { cursor++; },
  };
  const caseDetail = {
    kind: "DRAFT", id: 12, number: "B-12", clientName: "Cliente QA", document: "12345678",
    phone: "3001234567", email: "qa@example.com", status: "EN_FIRMA", equipment: "iPhone QA",
    imei: "111111111111111", updatedAt: "2026-10-04T12:00:00Z", timeline: [],
    signature: { status: "NOT_SENT", rawStatus: null, processUuid: null, sentPhone: null,
      sentEmail: null, sentAt: null, signedAt: null },
    enrollmentReviewId: null, requiresEnrollmentReapproval: false, pendingVersion: null,
    replacement: null, remission: null,
    capabilities: { preSettlementApprovalCreditId: null, canChangeImei: false,
      canDispatchSignatureWithImei: false, canFinalizeImei: false, canConfirmReplacement: false,
      canUpdateContact: true, canSendSignature: true, canResendSignature: false, reason: null },
  };
  const requests = [];
  const response = payload => ({ ok: true, json: async () => payload });
  const compiled = ts.transpileModule(read("app/dashboard/aprobaciones/approval-operations.tsx"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loaded = { exports: {} };
  runInNewContext(compiled, {
    module: loaded, exports: loaded.exports, AbortController, Intl, Date,
    crypto: { randomUUID: () => "operation-12" },
    fetch: async (url, init) => {
      if (url.startsWith("/api/aprobaciones/operativo?q=")) return response({ ok: true, items: [caseDetail] });
      if (url === "/api/aprobaciones/operativo/draft/12" && (!init || !init.method)) return response({ ok: true, item: caseDetail });
      if (url === "/api/aprobaciones/operativo/draft/12/contacto" && init?.method === "PATCH") {
        const body = JSON.parse(init.body);
        requests.push({ action: "contact", body });
        caseDetail.phone = body.phone;
        caseDetail.email = body.email;
        return response({ ok: true, message: "Contacto actualizado" });
      }
      if (url === "/api/aprobaciones/operativo/draft/12/firma" && init?.method === "POST") {
        const body = JSON.parse(init.body);
        requests.push({ action: "signature", body });
        caseDetail.signature.status = "PENDING";
        return response({ ok: true, operation: { id: "operation-12", status: "REQUESTED", message: "Solicitud enviada" } });
      }
      throw new Error("Unexpected request: " + url);
    },
    require(name) {
      if (name === "react") return hooks;
      if (name === "react/jsx-runtime") return { jsx: node, jsxs: node, Fragment: "fragment" };
      if (name === "lucide-react") return new Proxy({}, { get: () => () => null });
      if (name === "@/app/_components/finser-ui") return components;
      if (name === "@/app/_components/finser-confirm-dialog") return { default: ConfirmDialog };
      if (name === "@/app/_components/finser-support-link") return { default: "FinserSupportLink" };
      if (name === "./credit-welcome-voice-result") return { default: () => null };
      if (name === "@/lib/auco/operations-control") return aucoControl;
      if (["./auco-history","./auco-withdrawal","./auco-inbox","./auco-capture-viewer"].includes(name)) return { default:name };
      if (name === "./auco-credit-reissue" || name === "./auco-reactivate") return { default: () => null };
      if (name === "./centro/analyst-center") return { AnalystAucoDestination: "AnalystAucoDestination" };
      if (name === "./approval-operations.module.css") return { default: new Proxy({}, { get: (_, key) => String(key) }) };
      throw new Error("Unexpected import: " + name);
    },
  });
  const render = () => { cursor = 0; return loaded.exports.default({}); };
  const nodes = value => Array.isArray(value) ? value.flatMap(nodes) : !value || typeof value !== "object" ? [] :
    [value, ...nodes(value.props?.children)];
  const textOf = value => Array.isArray(value) ? value.map(textOf).join(" ") : typeof value === "string" ? value :
    value && typeof value === "object" ? textOf(value.props?.children) : "";
  const find = (tree, predicate) => nodes(tree).find(predicate);
  const button = (tree, label) => find(tree, item => item.type === components.Button && textOf(item.props.children).includes(label));
  const input = (tree, id) => find(tree, item => item.type === components.Input && item.props.id === id);

  let tree = render();
  input(tree, "approval-operations-search").props.onChange({ target: { value: "B-12" } });
  tree = render();
  await find(tree, item => item.type === "form" && item.props.role === "search")
    .props.onSubmit({ preventDefault() {} });
  await setImmediate();
  tree = render();
  button(tree, "FirmaSeguro").props.onClick();
  tree = render();
  assert.ok(button(tree, "Actualizar contacto"));
  assert.ok(button(tree, "Enviar firma"));
  assert.equal(button(tree, "Reenviar firma"), undefined);
  assert.equal(textOf(tree).includes("El cambio por garantía requiere"), false);

  button(tree, "Actualizar contacto").props.onClick();
  tree = render();
  assert.equal(input(tree, "approval-signature-phone").props.readOnly, false);
  input(tree, "approval-signature-phone").props.onChange({ target: { value: "3119876543" } });
  input(tree, "approval-signature-email").props.onChange({ target: { value: "nuevo@example.com" } });
  input(tree, "approval-contact-reason").props.onChange({ target: { value: "Corrección solicitada por cliente" } });
  tree = render();
  button(tree, "Guardar contacto").props.onClick();
  await setImmediate();
  assert.equal(requests[0].action, "contact");
  assert.equal(requests[0].body.phone, "3119876543");
  assert.equal(requests[0].body.email, "nuevo@example.com");

  tree = render();
  button(tree, "Enviar firma").props.onClick();
  tree = render();
  input(tree, "approval-signature-reason").props.onChange({ target: { value: "Firma inicial con contacto corregido" } });
  tree = render();
  button(tree, "Continuar").props.onClick();
  tree = render();
  const confirm = find(tree, item => item.type === ConfirmDialog && item.props.title === "Enviar firma");
  assert.match(confirm.props.description, /3119876543.*nuevo@example\.com/);
  confirm.props.onConfirm();
  await setImmediate();
  assert.equal(requests[1].action, "signature");
  assert.equal(requests[1].body.confirmed, true);
  assert.equal(requests[1].body.expectedProcessUuid, null);
  assert.equal(caseDetail.signature.status, "PENDING", "el envío no se presenta como firma aprobada");
});

for (const platform of ["IPHONE", "ANDROID"]) for (const scenario of ["network", "RESEND_FAILED", "durable", "sameContact", "historicalApi", "disabled"]) test(
  `el mismo documento pendiente se reenvía sin cambiar UUID ni contrato (${platform}, ${scenario})`, async () => {
  const components = Object.fromEntries(["Badge", "Button", "Card", "Input", "LoadingState", "Select", "StatusPill"]
    .map(name => [name, Object.defineProperty(() => null, "name", { value: name })]));
  const ConfirmDialog = () => null;
  const node = (type, props) => ({ type, props });
  const slots = [];
  let cursor = 0;
  const hooks = {
    useState(initial) {
      const index = cursor++;
      slots[index] ||= { value: initial };
      return [slots[index].value, value => { slots[index].value = typeof value === "function" ? value(slots[index].value) : value; }];
    },
    useRef(initial) { const index = cursor++; slots[index] ||= { current: initial }; return slots[index]; },
    useEffect() { cursor++; },
  };
  const previousProcessUuid = "20000000-0000-4000-8000-000000000002";
  const operationId = "10000000-0000-4000-8000-000000000001";
  const nextPhone = scenario === "sameContact" ? "3218928117" : "3119876543";
  const nextEmail = scenario === "sameContact" ? "cliente@example.com" : "nuevo@example.com";
  const reason = scenario === "sameContact" ? "Recordatorio del documento pendiente" : "Número anterior sin WhatsApp";
  const durable = ["durable", "historicalApi"].includes(scenario);
  const transport = scenario === "historicalApi" ? "API" : "PORTAL";
  const caseDetail = await pendingCaseFromReader(platform, scenario !== "disabled");
  assert.equal(caseDetail.signature.processUuid, previousProcessUuid);
  assert.equal(caseDetail.signature.status, "PENDING");
  assert.equal(caseDetail.capabilities.canRedirectPendingSignature, scenario !== "disabled",
    "la capacidad procede del lector real y no de un permiso de UI inventado");
  if (platform === "ANDROID") {
    assert.equal(caseDetail.equipment, "HONOR X7D");
    for (const capability of ["canChangeImei", "canDispatchSignatureWithImei", "canFinalizeImei", "canConfirmReplacement",
      "canUpdateContact", "canSendSignature", "canResendSignature"]) assert.equal(caseDetail.capabilities[capability], false, capability);
  }
  const pending = () => ({ id: operationId, status: "RESEND_FAILED", transport, processUuid: previousProcessUuid,
    phone: nextPhone, email: nextEmail, reason, actorName: "Analista nominal", retryable: true });
  if (durable) {
    caseDetail.pendingRecipientDelivery = pending();
    caseDetail.signature.sentPhone = nextPhone;
    caseDetail.signature.sentEmail = nextEmail;
  }
  caseDetail.signature.lastResend = { acceptedAt: "2026-10-05T18:00:00Z", transport,
    configuredNotificationChannel: transport === "PORTAL" && scenario !== "sameContact" ? "WHATSAPP" : null,
    channel: transport === "PORTAL" ? "UNCONFIRMED" : "EMAIL", phone: "3200000000",
    email: "acuse-anterior@example.com", deliveryStatus: "UNCONFIRMED" };
  const requests = [];
  let postAttempts = 0;
  let uuidCalls = 0;
  const response = (payload, ok = true) => ({ ok, json: async () => payload });
  const compiled = ts.transpileModule(read("app/dashboard/aprobaciones/approval-operations.tsx"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loaded = { exports: {} };
  runInNewContext(compiled, {
    module: loaded, exports: loaded.exports, AbortController, Intl, Date,
    crypto: { randomUUID: () => { uuidCalls++; return operationId; } },
    fetch: async (url, init) => {
      if (url.startsWith("/api/aprobaciones/operativo?q=")) return response({ ok: true, items: [caseDetail] });
      if (url === "/api/aprobaciones/operativo/draft/22" && (!init || !init.method))
        return response({ ok: true, item: caseDetail });
      if (url === "/api/aprobaciones/operativo/draft/22/firma/redireccion" && init?.method === "POST") {
        const body = JSON.parse(init.body);
        requests.push({ url, body });
        postAttempts++;
        if (postAttempts === 1 && scenario === "network") throw new Error("La red perdió la respuesta");
        if (postAttempts === 1 && scenario === "RESEND_FAILED") {
          caseDetail.pendingRecipientDelivery = pending();
          caseDetail.signature.sentPhone = body.phone;
          caseDetail.signature.sentEmail = body.email;
          return response({ ok: true, operation: { id: operationId, status: "RESEND_FAILED",
            message: "Destinatario actualizado. Falta completar el reenvío.", processUuid: previousProcessUuid } });
        }
        caseDetail.signature = { ...caseDetail.signature, status: "PENDING", rawStatus: "PENDING", processUuid: previousProcessUuid,
          sentPhone: body.phone, sentEmail: body.email, sentAt: "2026-10-05T20:30:00Z" };
        caseDetail.pendingRecipientDelivery = null;
        return response({ ok: true, operation: { id: body.idempotencyKey, status: "RESENT",
          message: "Mismo documento reenviado", processUuid: previousProcessUuid } });
      }
      if (url.endsWith("/contacto")) throw new Error("La redirección no debe usar PATCH contacto");
      throw new Error("Unexpected request: " + url);
    },
    require(name) {
      if (name === "react") return hooks;
      if (name === "react/jsx-runtime") return { jsx: node, jsxs: node, Fragment: "fragment" };
      if (name === "lucide-react") return new Proxy({}, { get: () => () => null });
      if (name === "@/app/_components/finser-ui") return components;
      if (name === "@/app/_components/finser-confirm-dialog") return { default: ConfirmDialog };
      if (name === "@/app/_components/finser-support-link") return { default: "FinserSupportLink" };
      if (name === "./credit-welcome-voice-result") return { default: () => null };
      if (name === "@/lib/auco/operations-control") return aucoControl;
      if (["./auco-history","./auco-withdrawal","./auco-inbox","./auco-capture-viewer"].includes(name)) return { default:name };
      if (name === "./auco-credit-reissue" || name === "./auco-reactivate") return { default: () => null };
      if (name === "./centro/analyst-center") return { AnalystAucoDestination: "AnalystAucoDestination" };
      if (name === "./approval-operations.module.css") return { default: new Proxy({}, { get: (_, key) => String(key) }) };
      throw new Error("Unexpected import: " + name);
    },
  });
  const render = () => { cursor = 0; return loaded.exports.default({}); };
  const nodes = value => Array.isArray(value) ? value.flatMap(nodes) : !value || typeof value !== "object" ? [] :
    [value, ...nodes(value.props?.children)];
  const textOf = value => Array.isArray(value) ? value.map(textOf).join(" ") : typeof value === "string" ? value :
    value && typeof value === "object" ? textOf(value.props?.children) : "";
  const find = (tree, predicate) => nodes(tree).find(predicate);
  const button = (tree, label) => find(tree, item => item.type === components.Button && textOf(item.props.children).includes(label));
  const input = (tree, id) => find(tree, item => item.type === components.Input && item.props.id === id);

  let tree = render();
  input(tree, "approval-operations-search").props.onChange({ target: { value: "1052962070" } });
  tree = render();
  await find(tree, item => item.type === "form" && item.props.role === "search")
    .props.onSubmit({ preventDefault() {} });
  await setImmediate();
  tree = render();
  button(tree, "FirmaSeguro").props.onClick();
  tree = render();
  assert.equal(input(tree, "approval-signature-phone").props.readOnly, true);
  assert.equal(input(tree, "approval-signature-email").props.readOnly, true);
  if (scenario === "disabled") {
    assert.equal(button(tree, "Actualizar celular y reenviar firma"), undefined);
    assert.equal(button(tree, "Completar reenvío"), undefined);
    assert.match(textOf(tree), /aún no están habilitados.*consultar el estado/);
    assert.equal(button(tree, "Consultar estado en FirmaSeguro").props.disabled, false);
    assert.equal(requests.length, 0);
    assert.equal(uuidCalls, 0);
    return;
  }
  const actionLabel = durable ? "Completar reenvío" : "Actualizar celular y reenviar firma";
  assert.ok(button(tree, actionLabel));
  assert.equal(button(tree, "Enviar firma"), undefined, "redirigir no habilita una firma nueva");
  assert.equal(button(tree, "Guardar cambio y enviar nueva firma"), undefined);
  assert.equal(button(tree, "Actualizar contacto"), undefined, "el contacto contractual sigue protegido");

  if (transport === "PORTAL") {
    assert.match(textOf(tree), /Reenvío solicitado desde el portal: celular\s+3200000000/);
    assert.match(textOf(tree), scenario === "sameContact" ? /Canal y entrega no confirmados/
      : /Configuración WhatsApp verificada.*envío efectivo y la entrega no están confirmados/);
    assert.doesNotMatch(textOf(tree), /Reenvío por correo aceptado/);
  } else {
    assert.match(textOf(tree), /Reenvío por correo aceptado:\s+acuse-anterior@example\.com/);
    assert.doesNotMatch(textOf(tree), /Reenvío solicitado desde el portal/);
  }
  button(tree, actionLabel).props.onClick();
  tree = render();
  assert.match(textOf(tree), /correo/);
  assert.match(textOf(tree), transport === "PORTAL"
    ? /Se ingresará al portal de FirmaSeguro.*WhatsApp estén activas.*correo desactivadas.*no confirma el envío efectivo ni la entrega/
    : /no confirma un envío por WhatsApp/);
  assert.equal(input(tree, "approval-signature-redirect-phone").props.value,
    durable ? nextPhone : "3218928117", "el formulario parte del destinatario vigente");
  assert.equal(input(tree, "approval-signature-redirect-email").props.value,
    durable ? nextEmail : "cliente@example.com");
  if (durable) {
    assert.equal(input(tree, "approval-signature-redirect-phone").props.disabled, true);
    assert.equal(input(tree, "approval-signature-redirect-email").props.disabled, true);
    assert.equal(input(tree, "approval-signature-redirect-reason").props.disabled, true);
    assert.equal(input(tree, "approval-signature-redirect-reason").props.value, reason);
  } else {
    assert.equal(button(tree, "Actualizar celular y reenviar").props.disabled, true,
      "el motivo es obligatorio aunque el contacto esté precargado");
    input(tree, "approval-signature-redirect-reason").props.onChange({ target: { value: reason } });
    tree = render();
    assert.equal(button(tree, "Actualizar celular y reenviar").props.disabled, false,
      "reenviar al mismo contacto válido está permitido");
    input(tree, "approval-signature-redirect-phone").props.onChange({ target: { value: nextPhone } });
    input(tree, "approval-signature-redirect-email").props.onChange({ target: { value: "correo-inválido" } });
    tree = render();
    assert.equal(button(tree, "Actualizar celular y reenviar").props.disabled, true,
      "no se envía un destinatario con correo inválido");
    input(tree, "approval-signature-redirect-email").props.onChange({ target: { value: nextEmail.toUpperCase() } });
  }
  tree = render();
  const submitLabel = durable ? "Completar reenvío" : "Actualizar celular y reenviar firma";
  assert.equal(button(tree, submitLabel).props.disabled, false);
  button(tree, submitLabel).props.onClick();
  tree = render();
  const confirmation = tree => find(tree, item => item.type === ConfirmDialog && item.props.open &&
    /Actualizar celular y reenviar firma|Completar reenvío/.test(item.props.title));
  let confirm = confirmation(tree);
  assert.ok(confirm.props.description.includes(nextPhone));
  assert.match(confirm.props.description, /mismo documento pendiente/);
  assert.match(confirm.props.description, /solicitud de firma y el documento existentes/);
  if (transport === "PORTAL") {
    assert.match(confirm.props.description, /Se ingresará al portal de FirmaSeguro/);
    assert.match(confirm.props.description, /se verificará la configuración: WhatsApp activo y correo desactivado/);
    assert.match(confirm.props.description, /no confirma el envío efectivo ni la entrega/);
    assert.equal(confirm.props.confirmLabel, "Confirmar reenvío desde el portal");
  } else {
    assert.match(confirm.props.description, /reenvío al correo/);
    assert.match(confirm.props.description, /envío por WhatsApp no está confirmado/);
    assert.doesNotMatch(confirm.props.description, /portal/);
  }
  assert.doesNotMatch(confirm.props.description, /nueva solicitud|archivado|reemplazada/);
  confirm.props.onConfirm();
  confirm.props.onConfirm();
  await setImmediate();
  await setImmediate();
  assert.equal(requests.length, 1, "un doble clic no inicia dos POST");
  assert.deepEqual(requests[0].body, {
    phone: nextPhone, email: nextEmail, reason,
    idempotencyKey: operationId,
    expectedProcessUuid: previousProcessUuid, confirmed: true,
  });

  if (["network", "RESEND_FAILED"].includes(scenario)) {
    tree = render();
    const retryLabel = scenario === "RESEND_FAILED" ? "Completar reenvío" : "Actualizar celular y reenviar";
    assert.equal(button(tree, retryLabel).props.disabled, false);
    if (scenario === "RESEND_FAILED") assert.equal(input(tree, "approval-signature-redirect-phone").props.disabled, true,
      "una entrega parcial mantiene el intento registrado para continuar con la misma llave");
    button(tree, retryLabel).props.onClick();
    tree = render();
    confirm = confirmation(tree);
    confirm.props.onConfirm();
    await setImmediate();
    await setImmediate();
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[1].body, requests[0].body,
      "el reintento conserva contacto, motivo y clave idempotente");
  }
  assert.equal(uuidCalls, durable ? 0 : 1,
    "una recarga recupera la llave durable sin crear otra operación");
  assert.equal(caseDetail.signature.processUuid, previousProcessUuid);
  assert.equal(caseDetail.signature.sentPhone, nextPhone);
  assert.equal(caseDetail.signature.sentEmail, nextEmail);
  assert.equal(caseDetail.phone, "3218928117", "el teléfono contractual del cliente no cambia");
  assert.equal(caseDetail.email, "cliente@example.com", "el correo contractual del cliente no cambia");
  assert.equal(caseDetail.signature.status, "PENDING", "el reenvío no anticipa una firma completada");
  tree = render();
  assert.equal(input(tree, "approval-signature-redirect-phone"), undefined, "el formulario se cierra al confirmar RESENT del mismo proceso");
  button(tree, "FirmaSeguro").props.onClick();
  tree = render();
  button(tree, "FirmaSeguro").props.onClick();
  await setImmediate();
  tree = render();
  assert.equal(input(tree, "approval-signature-phone").props.value, nextPhone,
    "cerrar y abrir el panel conserva el destinatario de entrega confirmado");
  assert.equal(input(tree, "approval-signature-email").props.value, nextEmail);
});
