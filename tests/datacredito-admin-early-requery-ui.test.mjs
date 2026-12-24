import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../app/dashboard/datacredito/liberaciones/tx06-release-console.tsx", import.meta.url), "utf8");
const jsx = (type, props) => ({ type, props: props || {} });
const nodes = tree => Array.isArray(tree) ? tree.flatMap(nodes) : tree && typeof tree === "object" ? [tree, ...nodes(tree.props?.children)] : [];
const text = tree => Array.isArray(tree) ? tree.map(text).join("") : tree && typeof tree === "object" ? text(tree.props?.children) : typeof tree === "string" || typeof tree === "number" ? String(tree) : "";
const lookupPath = "/api/creditos/datacredito/admin/liberaciones/buscar";
const assessmentId = "00000000-0000-4000-8000-000000000001";
const reason = "Solicitud del titular revisada por administración central.";
const documentNumber = "00001234";
const expiresAt = "2026-12-30T18:00:00Z";
const requery = (patch = {}) => ({
  assessmentId, documentLabel: "•••• 1234", eligible: true,
  eligibilityMessage: "La consulta permite un intento adicional.", expiresAt,
  requiresNewSolicitud: false, draftId: 22, authorization: null, ...patch,
});
const grant = (status = "AVAILABLE") => ({ status, authorizedAt: "2026-12-20T18:00:00Z", expiresAt, targetSolicitudId: 22 });
const original = candidate => ({
  assessmentId, documentLabel: "•••• 1234", eligible: false, eligibilityMessage: "Caso no permite liberación técnica.",
  alreadyAuthorized: false, status: "NO_EVALUADO", errorCode: "NO_EVALUABLE_INFORMATION", providerStatus: "ACCEPTED",
  transactionCode: null, platform: "IPHONE", createdAt: "2026-12-15T18:00:00Z", expiresAt,
  actor: { userName: "Asesor de prueba" }, draftId: 22, authorizedAt: null, requiresNewSolicitud: false,
  earlyRequery: candidate,
});

function mount({ mode = "admin", candidate = requery(), mutate } = {}) {
  const slots = [], requests = [];
  let cursor = 0, dirty = true, tree;
  const controls = new Proxy({}, { get: (_, key) => String(key) });
  const loaded = { exports: {} };
  const compiled = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  runInNewContext(compiled, {
    module: loaded, exports: loaded.exports, Intl, Date, Error, AbortController, DOMException,
    crypto: { randomUUID }, document: { getElementById: () => null }, window: { setTimeout, clearTimeout },
    fetch: async (url, options) => {
      const body = JSON.parse(options.body);
      requests.push({ url, body });
      if (url === lookupPath) return Response.json({ ok: true, result: original(candidate) });
      assert.ok(url.endsWith(`/${assessmentId}/autorizar-reconsulta`));
      return mutate ? mutate(body) : Response.json({ ok: true, result: requery({ eligible: false, authorization: grant() }) });
    },
    require(name) {
      if (name === "react") return {
        useState(initial) {
          const index = cursor++;
          slots[index] ??= { value: initial };
          return [slots[index].value, next => {
            slots[index].value = typeof next === "function" ? next(slots[index].value) : next;
            dirty = true;
          }];
        },
        useRef(initial) { return slots[cursor++] ??= { current: initial }; },
        useEffect() {},
      };
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
      if (name === "lucide-react" || name === "@/app/_components/finser-ui") return controls;
      if (name.endsWith(".module.css")) return { default: controls };
      if (name === "next/link") return { default: "Link" };
      if (name === "@/app/_components/finser-confirm-dialog") return { default: "ConfirmDialog" };
      throw new Error(`Unexpected dependency ${name}`);
    },
  });
  const ui = {
    requests,
    async flush() {
      for (let count = 0; count < 20; count++) {
        if (dirty) { cursor = 0; dirty = false; tree = loaded.exports.default({ mode }); }
        await new Promise(resolve => setImmediate(resolve));
        if (!dirty) return;
      }
      throw new Error("Requery UI did not settle");
    },
    find(id) { return nodes(tree).find(node => node.props.id === id); },
    form(id) { return nodes(tree).find(node => node.type === "form" && nodes(node).some(child => child.props.id === id)); },
    dialog() { return nodes(tree).find(node => node.type === "ConfirmDialog" && node.props.title === "Autorizar una nueva consulta DataCrédito").props; },
    text: () => text(tree),
    async search() {
      ui.find("tx06-document").props.onChange({ target: { value: documentNumber } });
      await ui.flush();
      await ui.form("tx06-document").props.onSubmit({ preventDefault() {} });
      await ui.flush();
    },
    async set(id, value) { ui.find(id).props.onChange({ target: value }); await ui.flush(); },
    async prepare() { ui.form("dc-requery-reason").props.onSubmit({ preventDefault() {} }); await ui.flush(); },
    async authorize() {
      await ui.set("dc-requery-reason", { value: reason });
      await ui.set("dc-requery-identity", { checked: true });
      await ui.set("dc-requery-risk", { checked: true });
      await ui.prepare();
    },
  };
  return ui;
}

async function searched(options) { const ui = mount(options); await ui.flush(); await ui.search(); return ui; }

test("central release of a no-score accepted consultation requires reason, identity, possible charge and explicit confirmation", async () => {
  const ui = await searched();
  assert.equal(ui.requests.length, 1);
  await ui.prepare();
  assert.match(ui.text(), /entre 10 y 300 caracteres/);
  await ui.set("dc-requery-reason", { value: reason }); await ui.prepare();
  assert.match(ui.text(), /verificaste la identidad/);
  await ui.set("dc-requery-identity", { checked: true }); await ui.prepare();
  assert.match(ui.text(), /Acepta el posible nuevo cobro/);
  await ui.set("dc-requery-risk", { checked: true }); await ui.prepare();
  assert.equal(ui.dialog().open, true);
  assert.match(ui.dialog().description, /sola consulta adicional/);
  assert.match(ui.dialog().description, /solicitud #22/);
  assert.match(ui.dialog().description, /consentimiento nuevo/);
  assert.equal(ui.find("tx06-document").props.disabled, true);
  assert.equal(ui.requests.length, 1);
  const confirm = ui.dialog().onConfirm; confirm(); confirm(); await ui.flush();
  assert.equal(ui.requests.length, 2);
  assert.deepEqual({ ...ui.requests[1].body, mutationId: null }, {
    documentNumber, reason, riskAcknowledged: true, identityVerified: true, confirmed: true, mutationId: null,
  });
  assert.match(ui.text(), /Nueva consulta habilitada/);
  assert.match(ui.text(), /Retoma la solicitud #22/);
  assert.equal(ui.find("dc-requery-reason"), undefined);
});

test("analyst mode and unavailable, used or expired authorizations never offer another grant", async () => {
  const analyst = await searched({ mode: "analyst" });
  assert.equal(analyst.find("dc-requery-reason"), undefined);
  assert.equal(analyst.find("dc-requery-title"), undefined);
  for (const [candidate, expected] of [
    [requery({ eligible: false }), /no disponible/],
    [requery({ eligible: false, authorization: grant("USED") }), /Autorización utilizada/],
    [requery({ eligible: false, requiresNewSolicitud: true, draftId: 44, authorization: { ...grant("USED"), targetSolicitudId: null } }), /quedó reservado en la solicitud #44/],
    [requery({ eligible: false, authorization: grant("EXPIRED") }), /Autorización vencida/],
  ]) {
    const ui = await searched({ candidate });
    assert.match(ui.text(), expected);
    assert.equal(ui.find("dc-requery-reason"), undefined);
    assert.equal(ui.requests.length, 1);
  }
});

test("new solicitud requires fresh consent, cancellation does not write and a different document clears the form", async () => {
  const ui = await searched({ candidate: requery({ requiresNewSolicitud: true, draftId: null }) });
  await ui.authorize();
  assert.match(ui.dialog().description, /solicitud nueva/);
  ui.dialog().onCancel(); await ui.flush();
  assert.equal(ui.dialog().open, false);
  assert.equal(ui.requests.length, 1);
  await ui.set("tx06-document", { value: "00009876" });
  assert.equal(ui.find("dc-requery-reason"), undefined);
  await ui.search();
  assert.equal(ui.find("dc-requery-reason").props.value, "");
  assert.equal(ui.find("dc-requery-identity").props.checked, false);
  assert.equal(ui.find("dc-requery-risk").props.checked, false);
});

test("ambiguous response preserves inputs and mutation identity; a mismatched case cannot confirm the grant", async () => {
  let writes = 0;
  const ui = await searched({ mutate: () => {
    writes++;
    if (writes === 1) return Response.json({ ok: false, error: "Sin confirmación temporal" }, { status: 503 });
    if (writes === 2) return Response.json({ ok: true, result: requery({ assessmentId: randomUUID(), eligible: false, authorization: grant() }) });
    return Response.json({ ok: true, result: requery({ eligible: false, authorization: grant() }) });
  } });
  await ui.authorize(); ui.dialog().onConfirm(); await ui.flush();
  assert.equal(ui.find("dc-requery-reason").props.value, reason);
  await ui.prepare(); ui.dialog().onConfirm(); await ui.flush();
  assert.match(ui.text(), /confirmación válida para esta consulta/);
  assert.equal(ui.find("dc-requery-risk").props.checked, true);
  await ui.prepare(); ui.dialog().onConfirm(); await ui.flush();
  assert.equal(new Set(ui.requests.slice(1).map(request => request.body.mutationId)).size, 1);
  assert.match(ui.text(), /Nueva consulta habilitada/);
});
