import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import * as jsxRuntime from "react/jsx-runtime";
import ts from "typescript";

const source = readFileSync(new URL("../app/dashboard/aprobaciones/approval-console.tsx", import.meta.url), "utf8");
const output = ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
} }).outputText;
const placeholder = name => Object.defineProperty(() => null, "name", { value: name });
const Workspace = placeholder("Workspace"), ConfirmDialog = placeholder("ConfirmDialog");
const ui = new Proxy({}, { get: (_, name) => placeholder(String(name)) });
const components = Object.fromEntries([
  "LastPdfPagePreview", "ApprovalEvidenceCorrection", "ApprovalSignatureReissue", "ApprovalSignedDocumentRecovery",
  "AucoCreditReissue",
  "ApprovalCallRecording", "CreditWelcomeVoiceResult", "ApprovalNoveltyPanel", "ApprovalWelcomeChat",
].map(name => [name, placeholder(name)]));
const row = id => ({ id, folio: `QA-${id}`, clienteNombre: `Cliente ${id}`, clienteDocumento: `1000000${id}`,
  clienteTelefono: `30000000${id}`, aliadoNombre: `Aliado ${id}`, fechaCredito: "2026-11-29", status: "PENDING", required: true });
const detail = (id, revision = 1) => ({ ...row(id), cuotaInicial: 200, creditoAutorizado: 800, valorVenta: 1000,
  review: { required: true, status: "PENDING", revision, reviewHash: String(revision).repeat(64), approvedAt: null, approvedByName: null },
  capabilities: { canCorrectEvidence: true, canReissueSignature: true, canEditData: true },
  callRecording: { required: false, recording: null }, canApprove: true, blockingReasons: [],
  evidence: [{ key: "front", label: "Cédula frontal", available: true, href: `/qa/${id}/frontal` }],
  document: { available: true, href: `/qa/${id}/contrato`, processUuid: `firma-${id}` },
});
const page = items => ({ items, counts: { pending: items.length, approved: 0 }, nextCursor: null });
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
function nodes(node) {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!node || typeof node !== "object") return [];
  return [node, ...nodes(node.props?.children)];
}

// Execute the real console with controlled, deliberately uncancellable reads.
// No network, provider, database or production approval is used by this harness.
function mount(api = {}, props = {}) {
  const slots = [], intervals = new Map(), listeners = new Map();
  let cursor = 0, dirty = true, effects = [], tree;
  const changed = (a, b) => !a || !b || a.length !== b.length || b.some((v, i) => !Object.is(v, a[i]));
  const react = {
    useState(initial) {
      const i = cursor++;
      slots[i] ||= { value: typeof initial === "function" ? initial() : initial,
        set(value) { const next = typeof value === "function" ? value(slots[i].value) : value;
          if (!Object.is(next, slots[i].value)) { slots[i].value = next; dirty = true; } } };
      return [slots[i].value, slots[i].set];
    },
    useRef(value) { const i = cursor++; slots[i] ||= { current: value }; return slots[i]; },
    useCallback(fn, deps) { const i = cursor++; if (!slots[i] || changed(slots[i].deps, deps)) slots[i] = { value: fn, deps }; return slots[i].value; },
    useEffect(effect, deps) {
      const i = cursor++;
      if (!slots[i] || changed(slots[i].deps, deps)) effects.push(() => { slots[i]?.cleanup?.(); slots[i] = { deps, cleanup: effect() }; });
    },
  };
  class ApprovalRequestError extends Error {}
  const dependencies = {
    react, "react/jsx-runtime": jsxRuntime, "lucide-react": ui, "@/app/_components/finser-ui": ui,
    "@/lib/credit-display-number": { creditDisplayNumber: credit => credit.numeroCreditoVisible || credit.folio },
    "@/lib/atencion-work-links": { isWelcomeChatWorkId: () => false },
    "@/lib/credit-factory": { PAYMENT_FREQUENCY_OPTIONS: [] },
    "@/app/revision-creditos/shared-approval-workspace": { default: Workspace },
    "./analyst-approval-workspace": { default: Workspace },
    "./approval-evidence-workspace": { default: Workspace },
    "@/app/_components/finser-confirm-dialog": { default: ConfirmDialog },
    "./approval-client": {
      ApprovalRequestError, readApprovalQueue: async () => page([row(81), row(82)]),
      readApprovalCredit: async id => detail(id), approveCreditReview: async () => ({ ok: true }),
      mergeApprovalQueuePage: (current, incoming, append) => append ? [...new Map([...current, ...incoming].map(item => [item.id, item])).values()] : incoming,
      ...api,
    },
  };
  for (const [name, path] of [
    ["LastPdfPagePreview", "./last-pdf-page-preview"], ["ApprovalEvidenceCorrection", "./approval-evidence-correction"],
    ["ApprovalSignatureReissue", "./approval-signature-reissue"], ["ApprovalSignedDocumentRecovery", "./approval-signed-document-recovery"],
    ["AucoCreditReissue", "./auco-credit-reissue"],
    ["AucoReactivate", "./auco-reactivate"],
    ["ApprovalCallRecording", "./approval-call-recording"], ["CreditWelcomeVoiceResult", "./credit-welcome-voice-result"],
    ["ApprovalNoveltyPanel", "./approval-novelty-panel"], ["ApprovalWelcomeChat", "./approval-welcome-chat"],
  ]) dependencies[path] = { default: components[name] };
  const loaded = { exports: {} };
  runInNewContext(output, {
    module: loaded, exports: loaded.exports, AbortController, Intl,
    document: { visibilityState: "visible", getElementById: () => null },
    window: { addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name),
      setInterval(fn) { const id = Symbol(); intervals.set(id, fn); return id; }, clearInterval: id => intervals.delete(id) },
    require(name) { assert.ok(name in dependencies, `Unexpected dependency ${name}`); return dependencies[name]; },
  });
  return {
    async flush() {
      for (let i = 0; i < 30; i++) {
        if (dirty) { dirty = false; cursor = 0; effects = []; tree = loaded.exports.default({ redesigned: true, ...props }); effects.forEach(effect => effect()); }
        await setImmediate(); if (!dirty) return;
      }
      assert.fail("Console did not settle");
    },
    workspace: () => nodes(tree).find(node => node.type === Workspace)?.props,
    poll: () => [...intervals.values()].forEach(fn => fn()),
    unmount: () => slots.forEach(slot => slot?.cleanup?.()),
  };
}
function panelProps(workspace, component) { return nodes(workspace.callPanel).find(node => node.type === components[component])?.props; }

test("Aprobaciones reserva el envío de AUCO a la vista nominal, sin recuperación ni reenvío por el proveedor anterior", async () => {
  for (const props of [{ analystDesk: true }, { analystDesk: false }, { analystDesk: true, shared: true }]) {
    const h = mount({ readApprovalCredit: async id => {
      const item = detail(id);
      return { ...item, document: { ...item.document, provider: "AUCO" } };
    } }, props);
    try {
      await h.flush();
      h.workspace().onSelect(81);
      await h.flush();
      const current = h.workspace();
      assert.equal(current.documentRecoveryPanel, null);
      if (!props.analystDesk || props.shared) assert.equal(current.signaturePanel, null);
      else {
        assert.equal(current.signaturePanel.type, components.AucoCreditReissue);
        assert.equal(current.signaturePanel.props.creditId, 81);
      }
    } finally { h.unmount(); }
  }
});
function approveButton(workspace) { return nodes(workspace.approvalPanel).find(node => node.type.name === "Button" && node.props.onClick?.name === "requestApproval"); }

test("cambiar dos veces antes del render descarta respuestas fuera de orden y conserva identidad, fotos y acciones del seleccionado", async () => {
  const old = deferred();
  const h = mount({ readApprovalCredit: id => id === 81 ? old.promise : Promise.resolve(detail(id)) });
  try {
    await h.flush(); const previous = h.workspace();
    previous.onSelect(81); previous.onSelect(82); await h.flush();
    old.resolve(detail(81)); await h.flush();
    const current = h.workspace();
    assert.equal(current.selectedId, 82); assert.equal(current.detail.clienteDocumento, row(82).clienteDocumento);
    assert.equal(current.detail.clienteTelefono, row(82).clienteTelefono);
    assert.equal(current.detail.evidence[0].href, "/qa/82/frontal");
    assert.equal(panelProps(current, "ApprovalCallRecording").detail.id, 82);
    assert.equal(current.signaturePanel.props.detail.id, 82);
  } finally { h.unmount(); }
});

test("un callback de gestión del expediente anterior no aborta ni recarga el expediente nuevo", async () => {
  const current = deferred(), reads = [];
  const h = mount({ readApprovalCredit(id) { reads.push(id); return id === 82 ? current.promise : Promise.resolve(detail(id)); } });
  try {
    await h.flush(); h.workspace().onSelect(81); await h.flush();
    const oldUpdate = h.workspace().signaturePanel.props.onUpdated;
    h.workspace().onSelect(82);
    await oldUpdate(); current.resolve(detail(82)); await h.flush();
    assert.deepEqual(reads, [81, 82]); assert.equal(h.workspace().detail.id, 82);
  } finally { h.unmount(); }
});

test("el refresco de fondo no puede restaurar otro cliente entre el clic y el siguiente render", async () => {
  const stale = deferred(); let calls = 0;
  const h = mount({ readApprovalCredit(id) { return id === 81 && ++calls > 1 ? stale.promise : Promise.resolve(detail(id)); } });
  try {
    await h.flush(); h.workspace().onSelect(81); await h.flush();
    h.poll(); await setImmediate();
    h.workspace().onSelect(82);
    stale.resolve({ ...detail(81), review: { ...detail(81).review, status: "APPROVED" } });
    await h.flush();
    assert.equal(h.workspace().selectedId, 82); assert.equal(h.workspace().detail.id, 82);
    assert.equal(h.workspace().detail.evidence[0].href, "/qa/82/frontal");
    assert.equal(h.workspace().notice, null);
  } finally { h.unmount(); }
});

test("una respuesta con identidad distinta no habilita evidencias ni gestión ni liquidación", async () => {
  const h = mount({ readApprovalCredit: async () => detail(82) });
  try {
    await h.flush(); h.workspace().onSelect(81); await h.flush();
    assert.equal(h.workspace().selectedId, 81); assert.equal(h.workspace().detail, null);
    assert.match(h.workspace().detailError, /no corresponde al expediente seleccionado/);
    assert.equal(h.workspace().callPanel, null); assert.equal(h.workspace().approvalPanel, null);
  } finally { h.unmount(); }
});

test("un botón de aprobación obsoleto no abre confirmación para el cliente anterior", async () => {
  const h = mount();
  try {
    await h.flush(); h.workspace().onSelect(81); await h.flush();
    const oldApprove = approveButton(h.workspace()).props.onClick;
    h.workspace().onSelect(82); oldApprove(); await h.flush();
    assert.equal(h.workspace().detail.id, 82);
    assert.equal(h.workspace().confirmationDialog.props.open, false);
  } finally { h.unmount(); }
});

test("confirmar bloquea navegación de inmediato y el doble envío conserva el mismo expediente y versión", async () => {
  const response = deferred(), approvals = [];
  const h = mount({ approveCreditReview(...args) { approvals.push(args); return response.promise; } });
  try {
    await h.flush(); h.workspace().onSelect(81); await h.flush();
    const oldWorkspace = h.workspace(); approveButton(oldWorkspace).props.onClick(); oldWorkspace.onSelect(82); await h.flush();
    assert.equal(h.workspace().selectedId, 81);
    const confirm = h.workspace().confirmationDialog.props.onConfirm;
    confirm(); confirm(); await h.flush();
    assert.equal(approvals.length, 1); assert.deepEqual(approvals[0], [81, 1, "1".repeat(64), null]);
    response.resolve({ ok: true }); await h.flush();
  } finally { h.unmount(); }
});

test("una búsqueda nueva descarta errores tardíos del refresco anterior y conserva sus resultados", async () => {
  const stale = deferred(); let queueCalls = 0;
  const h = mount({ readApprovalQueue(cursor, signal, view, options) {
    queueCalls++;
    if (options.query === "Cliente 82") return Promise.resolve(page([row(82)]));
    return queueCalls === 1 ? Promise.resolve(page([row(81), row(82)])) : stale.promise;
  } });
  try {
    await h.flush(); h.poll(); await setImmediate();
    h.workspace().onSearch("Cliente 82"); await h.flush();
    stale.reject(new Error("Error antiguo")); await h.flush();
    assert.equal(h.workspace().query, "Cliente 82"); assert.equal(h.workspace().searchError, "");
    assert.deepEqual(h.workspace().items.map(item => item.id), [82]);
  } finally { h.unmount(); }
});

test("una actualización confirmada que retira el caso también refresca el contador de la cola", async () => {
  let approved = false, reads = 0;
  const h = mount({
    readApprovalCredit: async id => approved ? { ...detail(id), review: { ...detail(id).review, status: "APPROVED" } } : detail(id),
    readApprovalQueue: async () => { reads++; return page(approved ? [row(82)] : [row(81), row(82)]); },
  });
  try {
    await h.flush(); h.workspace().onSelect(81); await h.flush();
    approved = true; await h.workspace().signaturePanel.props.onUpdated(); await h.flush();
    assert.equal(h.workspace().selectedId, null); assert.equal(h.workspace().detail, null);
    assert.equal(h.workspace().counts.pending, 1); assert.deepEqual(h.workspace().items.map(item => item.id), [82]);
    assert.equal(reads, 2);
  } finally { h.unmount(); }
});

test("un control de la lista anterior no abre ni cambia contexto después de aplicar otra búsqueda", async () => {
  const reads = [];
  const h = mount({
    readApprovalCredit: async id => { reads.push(id); return detail(id); },
    readApprovalQueue: async (cursor, signal, view, options) => page(options.query ? [row(82)] : [row(81), row(82)]),
  });
  try {
    await h.flush(); const stale = h.workspace();
    stale.onSearch("Cliente 82"); stale.onSelect(81); stale.onView("approved"); await h.flush();
    assert.equal(h.workspace().query, "Cliente 82"); assert.equal(h.workspace().view, "pending");
    assert.equal(h.workspace().selectedId, null); assert.deepEqual(reads, []);
    assert.deepEqual(h.workspace().items.map(item => item.id), [82]);
  } finally { h.unmount(); }
});
