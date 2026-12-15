import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../app/dashboard/parametros-credito/individual-credit-authorization-console.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
} }).outputText;
const jsx = (type, props) => typeof type === "function" ? type(props) : { type, props };
const controls = new Proxy({}, { get: (_, key) => String(key) });
const nodes = node => Array.isArray(node) ? node.flatMap(nodes) : node && typeof node === "object" ? [node, ...nodes(node.props?.children)] : [];
const text = node => Array.isArray(node) ? node.map(text).join("") : typeof node === "string" || typeof node === "number" ? String(node) : text(node?.props?.children ?? node?.props?.title ?? "");
const endpoint = "/api/creditos/datacredito/autorizaciones-individuales";
const documentNumber = "123459203";
const preview = (changes = {}) => ({ solicitudId: 7908, assessmentId: "11111111-1111-4111-8111-111111111111",
  documentLast4: "9203", platform: "ANDROID", decisionRule: "TOTAL_DELINQUENCY_THRESHOLD", expiresAt: "2030-12-30T17:00:00.000Z",
  offer: { maxFinancedAmount: 1800000, initialPaymentPercentage: 10, suretyPercentage: 60, installmentCount: 16, maxInstallmentAmount: null },
  alreadyAuthorized: false, ...changes });
const saved = (changes = {}) => ({ authorization: { id: "22222222-2222-4222-8222-222222222222", solicitudId: 7908,
  maxFinancedAmount: 1500000, expiresAt: "2030-12-30T17:00:00.000Z", ...changes }, idempotent: false });

function mount(fetch) {
  const slots = []; let index = 0, dirty = true, effects = [], tree;
  const hooks = {
    useState(initial) { const i = index++; slots[i] ??= { value: typeof initial === "function" ? initial() : initial };
      return [slots[i].value, value => { slots[i].value = typeof value === "function" ? value(slots[i].value) : value; dirty = true; }]; },
    useRef(initial) { const i = index++; return slots[i] ??= { current: initial }; },
    useEffect(effect) { const i = index++; if (!slots[i]) { slots[i] = {}; effects.push(effect); } },
  };
  const loaded = { exports: {} };
  runInNewContext(compiled, { module: loaded, exports: loaded.exports, fetch, console, Intl, Date, Error,
    AbortController, crypto: { randomUUID }, require(name) {
      if (name === "react") return hooks;
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
      if (name === "next/link") return { default: "Link" };
      if (name === "lucide-react" || name === "@/app/_components/finser-ui") return controls;
      if (name === "./credit-parameters-ui") return {
        ParameterSection: ({ title, action, children }) => jsx("section", { children: [jsx("h3", { children: title }), action, children] }),
        ParameterHelp: ({ title, children }) => jsx("details", { children: [jsx("summary", { children: title }), children] }),
      };
      if (name === "./credit-parameters.module.css") return { default: controls };
      if (name === "@/app/_components/finser-confirm-dialog") return { default: "ConfirmDialog" };
      throw new Error(name);
    },
  });
  return {
    async flush() { for (let n = 0; n < 25; n++) {
      if (dirty) { dirty = false; index = 0; effects = []; tree = loaded.exports.default(); for (const effect of effects) effect(); }
      await setImmediate(); if (!dirty) return;
    } throw new Error("UI did not settle"); },
    find(predicate) { const found = nodes(tree).find(predicate); assert.ok(found, "Expected rendered control"); return found; },
    has(predicate) { return nodes(tree).some(predicate); },
    text: () => text(tree),
  };
}
const button = (h, label) => h.find(node => node.type === "Button" && text(node).trim() === label);
const dialog = h => h.find(node => node.type === "ConfirmDialog");
const input = (h, id) => h.find(node => node.type === "Input" && node.props.id === id);
async function search(h, value = documentNumber) {
  input(h, "individual-credit-document").props.onChange({ target: { value } }); await h.flush();
  h.find(node => node.type === "form").props.onSubmit({ preventDefault() {} }); await h.flush();
}
async function setReason(h, value = "Crédito anterior pagado; habilitación solicitada por el administrador") {
  h.find(node => node.type === "textarea").props.onChange({ target: { value } }); await h.flush();
}
async function acknowledge(h, checked = true) {
  h.find(node => node.type === "input" && node.props.type === "checkbox").props.onChange({ target: { checked } }); await h.flush();
}
async function prepare(h) {
  await setReason(h); await acknowledge(h);
  button(h, "Revisar autorización").props.onClick(); await h.flush();
}

test("private lookup, bounded amount and administrator decision must precede final confirmation", async () => {
  const requests = [];
  const h = mount(async (url, options) => { requests.push({ url, options, body: JSON.parse(options.body) });
    return Response.json(url.endsWith("/buscar") ? { preview: preview() } : saved()); });
  await h.flush(); assert.equal(requests.length, 0);
  assert.match(h.text(), /Habilitación de venta/);
  await search(h);
  assert.equal(requests.length, 1); assert.equal(requests[0].url, `${endpoint}/buscar`);
  assert.equal(requests[0].options.method, "POST"); assert.equal(requests[0].options.cache, "no-store");
  assert.deepEqual(requests[0].body, { documentNumber }); assert.ok(requests.every(r => !r.url.includes(documentNumber)));
  assert.equal(input(h, "individual-credit-amount").props.value, "1500000");
  assert.equal(button(h, "Revisar autorización").props.disabled, true);
  await setReason(h, "Demasiado"); await acknowledge(h);
  assert.equal(button(h, "Revisar autorización").props.disabled, true);
  await setReason(h);
  input(h, "individual-credit-amount").props.onChange({ target: { value: "1500001" } }); await h.flush();
  assert.equal(button(h, "Revisar autorización").props.disabled, true);
  input(h, "individual-credit-amount").props.onChange({ target: { value: "1500000" } }); await h.flush();
  assert.equal(button(h, "Revisar autorización").props.disabled, false);
  button(h, "Revisar autorización").props.onClick(); await h.flush();
  assert.equal(requests.length, 1); assert.equal(dialog(h).props.open, true);
  assert.match(dialog(h).props.description, /únicamente SOL-007908/);
  assert.match(dialog(h).props.description, /1\.500\.000/);
  assert.match(dialog(h).props.description, /rechazo original de DataCrédito/);
  assert.equal(dialog(h).props.confirmLabel, "Autorizar esta venta");
  dialog(h).props.onConfirm(); await h.flush();
  assert.equal(requests.length, 2); assert.equal(requests[1].url, endpoint);
  assert.deepEqual({ ...requests[1].body, mutationId: "uuid" }, { documentNumber, solicitudId: 7908,
    assessmentId: "11111111-1111-4111-8111-111111111111", maxFinancedAmount: 1500000,
    reason: "Crédito anterior pagado; habilitación solicitada por el administrador", riskAcknowledged: true, mutationId: "uuid" });
  assert.match(h.text(), /Autorización registrada para SOL-007908/);
  assert.equal(dialog(h).props.open, false);
  assert.equal(h.find(node => node.type === "Link").props.href, "/dashboard/creditos?draft=7908&mode=create-client&returnTo=%2Fdashboard%2Fsolicitudes");
});

test("canceling confirmation leaves server unchanged, and changing cédula removes loaded request", async () => {
  let calls = 0;
  const h = mount(async () => { calls++; return Response.json({ preview: preview() }); });
  await h.flush(); await search(h); await prepare(h);
  dialog(h).props.onCancel(); await h.flush(); assert.equal(calls, 1); assert.equal(dialog(h).props.open, false);
  assert.equal(input(h, "individual-credit-amount").props.disabled, false);
  input(h, "individual-credit-document").props.onChange({ target: { value: "123456789" } }); await h.flush();
  assert.equal(h.has(node => node.type === "textarea"), false);
  assert.doesNotMatch(h.text(), /SOL-007908/);
});

test("uncertain commit retries the exact confirmed mutation and locks changing its scope", async () => {
  const requests = []; let fail = true;
  const h = mount(async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) });
    if (url.endsWith("/buscar")) return Response.json({ preview: preview() });
    if (fail) { fail = false; throw new Error("La conexión se interrumpió"); }
    return Response.json({ ...saved(), idempotent: true });
  });
  await h.flush(); await search(h); await prepare(h); dialog(h).props.onConfirm(); await h.flush();
  assert.match(h.text(), /La conexión se interrumpió/); assert.doesNotMatch(h.text(), /Autorización registrada/);
  assert.equal(input(h, "individual-credit-document").props.disabled, true);
  assert.equal(input(h, "individual-credit-amount").props.disabled, true);
  button(h, "Comprobar autorización").props.onClick(); await h.flush();
  assert.equal(requests.length, 2); assert.equal(dialog(h).props.confirmLabel, "Comprobar la misma autorización");
  dialog(h).props.onCancel(); await h.flush();
  assert.equal(input(h, "individual-credit-document").props.disabled, true, "canceling uncertain recovery cannot discard the pending key");
  button(h, "Comprobar autorización").props.onClick(); await h.flush(); dialog(h).props.onConfirm(); await h.flush();
  assert.deepEqual(requests[1].body, requests[2].body);
  assert.match(h.text(), /Autorización registrada/);
});

test("rejected or malformed responses never report a successful habilitation", async () => {
  for (const result of [
    { status: 409, body: { error: "La solicitud cambió. Consulta nuevamente." } },
    { status: 200, body: saved({ solicitudId: 999 }) },
    { status: 200, body: saved({ maxFinancedAmount: 2000000 }) },
  ]) {
    const h = mount(async url => Response.json(url.endsWith("/buscar") ? { preview: preview() } : result.body,
      { status: url.endsWith("/buscar") ? 200 : result.status }));
    await h.flush(); await search(h); await prepare(h); dialog(h).props.onConfirm(); await h.flush();
    assert.doesNotMatch(h.text(), /Autorización registrada/);
    assert.equal(h.has(node => node.type === "Link"), false);
    if (result.status === 409) {
      assert.equal(h.has(node => node.type === "textarea"), false);
      assert.ok(button(h, "Reintentar consulta"));
    } else assert.ok(button(h, "Comprobar autorización"));
  }
});

test("ineligible, stale or different preview cannot be used to authorize", async () => {
  for (const candidate of [null, preview({ documentLast4: "9999" }), preview({ decisionRule: "SCORE_BAND" }),
    preview({ expiresAt: "fecha inválida" })]) {
    const h = mount(async () => Response.json({ preview: candidate }));
    await h.flush(); await search(h);
    assert.equal(h.has(node => node.type === "textarea"), false);
    assert.equal(h.has(node => node.type === "Button" && text(node) === "Revisar autorización"), false);
    assert.doesNotMatch(h.text(), /Autorización registrada/);
  }
  const h = mount(async () => Response.json({ preview: preview({ expiresAt: "2020-01-01T00:00:00.000Z" }) }));
  await h.flush(); await search(h); await prepare(h);
  assert.equal(dialog(h).props.open, false); assert.match(h.text(), /ya no está vigente/);
});

test("existing server-authorized request is displayed without a second grant action", async () => {
  const h = mount(async () => Response.json({ preview: preview({ alreadyAuthorized: true,
    offer: { ...preview().offer, maxFinancedAmount: 1500000 } }) }));
  await h.flush(); await search(h);
  assert.match(h.text(), /Autorización registrada para SOL-007908/);
  assert.ok(h.find(node => node.type === "Link"));
  assert.equal(h.has(node => node.type === "textarea"), false);
});

test("a repeated final click cannot start another mutation while saving", async () => {
  let mutationCalls = 0, resolveSave;
  const h = mount(async url => {
    if (url.endsWith("/buscar")) return Response.json({ preview: preview() });
    mutationCalls++; await new Promise(resolve => { resolveSave = resolve; }); return Response.json(saved());
  });
  await h.flush(); await search(h); await prepare(h);
  const confirm = dialog(h).props.onConfirm; confirm(); confirm(); await h.flush();
  assert.equal(mutationCalls, 1); assert.equal(dialog(h).props.busy, true);
  resolveSave(); await h.flush(); assert.match(h.text(), /Autorización registrada/);
});
