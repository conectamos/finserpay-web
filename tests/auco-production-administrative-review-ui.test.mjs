import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import ts from "typescript";

const path = "../app/dashboard/aprobaciones/centro/analyst-center.tsx";
const compiled = ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
}).outputText;
const node = (type, props) => ({ type, props });
const children = value => Array.isArray(value) ? value.flatMap(children) : value && typeof value === "object"
  ? [value, ...children(value.props?.children)] : [];
const text = value => Array.isArray(value) ? value.map(text).join(" ") : typeof value === "string" ? value :
  value && typeof value === "object" ? text(value.props?.children) : "";
const components = { Button: "finser-button", Input: "finser-input" };

function harness({ available = true, loseResponse = false, failRead = false } = {}) {
  const slots = [], requests = [], refreshes = [], pending = [];
  let cursor = 0, effects = [], tree;
  const proof = (Date.now() + 300000) + "." + "a".repeat(64);
  const loaded = { exports: {} };
  const hooks = {
    useState(initial) {
      const index = cursor++;
      slots[index] ||= { value: typeof initial === "function" ? initial() : initial };
      return [slots[index].value, value => {
        slots[index].value = typeof value === "function" ? value(slots[index].value) : value;
      }];
    },
    useRef(value) { const index = cursor++; slots[index] ||= { current: value }; return slots[index]; },
    useEffect(effect, deps) {
      const index = cursor++;
      const previous = slots[index];
      if (!previous || deps.some((value, part) => !Object.is(value, previous.deps[part]))) {
        effects.push(() => { previous?.cleanup?.(); slots[index] = { deps, cleanup: effect() }; });
      }
    },
  };
  const props = {
    draftId: 8835,
    onBusyChange() {},
    onNeedsCheckChange(needsCheck) { pending.push(needsCheck); },
    async onUpdated(signal, message) {
      assert.equal(signal.aborted, false);
      refreshes.push(message);
      if (failRead) { failRead = false; throw new Error("No se pudo consultar"); }
    },
  };
  runInNewContext(compiled, {
    module: loaded, exports: loaded.exports, Date, AbortController, AbortSignal,
    async fetch(url, options) {
      requests.push({ url, method: options.method, body: options.body ? JSON.parse(options.body) : undefined });
      if (options.method === "GET") return { ok: true, json: async () => ({ available, suffix: "1234", proof }) };
      if (loseResponse) throw new Error("Respuesta perdida");
      return { ok: true, json: async () => ({ state: "SIGN_PENDING" }) };
    },
    require(name) {
      if (name === "react") return hooks;
      if (name === "react/jsx-runtime") return { jsx: node, jsxs: node, Fragment: "fragment" };
      if (name === "lucide-react") return new Proxy({}, { get: () => () => null });
      if (name === "@/app/_components/finser-ui") return components;
      if (name === "./analyst-center.module.css") return { default: {} };
      if (name === "next/link") return { default: "link" };
      if (name === "@/lib/cartera-export" || name === "../credit-welcome-voice-result" || name === "../auco-credit-reissue") return {};
      throw new Error("Unexpected dependency: " + name);
    },
  }, { filename: path });
  function render() {
    cursor = 0;
    effects = [];
    tree = loaded.exports.AnalystAucoAdministrativeReview(props);
    for (const effect of effects) effect();
  }
  async function settle() {
    await setImmediate();
    await setImmediate();
    render();
  }
  const find = predicate => children(tree).find(predicate);
  const button = label => find(item => item.type === components.Button && text(item.props.children).trim() === label);
  const input = predicate => find(item => item.type === components.Input && predicate(item.props));
  const checkbox = () => find(item => item.type === "input" && item.props.type === "checkbox");
  const form = () => find(item => item.type === "form");

  async function open() { render(); await settle(); }
  function validConfirmation() {
    button("Confirmar aprobación manual de AUCO").props.onClick();
    render();
    assert.equal(button("Confirmar aprobación y enviar folio").props.disabled, true);
    input(props => props.maxLength === 16).props.onChange({ currentTarget: { value: "X".repeat(16) } });
    render();
    input(props => props.maxLength === 500).props.onChange({ currentTarget: { value: "  Revisé las capturas originales.  " } });
    render();
    assert.equal(button("Confirmar aprobación y enviar folio").props.disabled, true);
    checkbox().props.onChange({ currentTarget: { checked: true } });
    render();
    assert.equal(button("Confirmar aprobación y enviar folio").props.disabled, false);
  }
  async function send() {
    const submit = form().props.onSubmit;
    submit({ preventDefault() {} });
    submit({ preventDefault() {} });
    await settle();
  }
  return { open, validConfirmation, send, settle, button, requests, refreshes, pending, proof,
    contents: () => text(tree), changeCase: id => { props.draftId = id; render(); } };
}

test("la confirmación administrativa no se ofrece cuando el servidor declara el caso no disponible", async () => {
  const view = harness({ available: false });
  await view.open();
  assert.equal(view.button("Confirmar aprobación manual de AUCO"), undefined);
  assert.equal(view.requests.length, 1);
  assert.equal(view.requests[0].method, "GET");
});

test("el formulario administrativo exige código, motivo y confirmación y envía un solo POST", async () => {
  const view = harness();
  await view.open();
  view.validConfirmation();
  await view.send();
  assert.deepEqual(view.requests.map(item => item.method), ["GET", "POST"]);
  assert.deepEqual(view.requests[1].body, { confirm: true, proof: view.proof, portalCode: "X".repeat(16),
    reason: "Revisé las capturas originales." });
  assert.match(view.contents(), /AUCO aceptó el envío del folio/);
  assert.equal(view.refreshes.length, 1);
});

test("una respuesta ambigua no repite el envío y obliga a consultar la solicitud si falla la actualización", async () => {
  const view = harness({ loseResponse: true, failRead: true });
  await view.open();
  view.validConfirmation();
  await view.send();
  assert.equal(view.requests.filter(item => item.method === "POST").length, 1);
  assert.equal(view.pending.at(-1), true);
  view.button("Consultar solicitud").props.onClick();
  await view.settle();
  assert.equal(view.requests.filter(item => item.method === "POST").length, 1);
  assert.equal(view.pending.at(-1), false);
  assert.equal(view.refreshes.length, 2);
});
