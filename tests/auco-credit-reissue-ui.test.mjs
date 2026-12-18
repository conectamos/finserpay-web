import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";

const compiled = ts.transpileModule(readFileSync(new URL("../app/dashboard/aprobaciones/auco-credit-reissue.tsx", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const endpoint = "/api/aprobaciones/centro/auco/credito/42";
const ready = { available: true, state: "READY", canSend: true, canRefresh: false, mode: "face", proof: "a".repeat(64), suffix: "0001" };
const pending = { ...ready, state: "FACE_PENDING", canSend: false, canRefresh: true, proof: "b".repeat(64) };
const signed = { ...ready, state: "SIGNED", proof: "c".repeat(64), previous: true };
const reason = "No se ve el trazo completo";
const jsx = (type, props) => typeof type === "function" ? type(props) : { type, props };
const nodes = tree => Array.isArray(tree) ? tree.flatMap(nodes) : tree && typeof tree === "object" ? [tree, ...nodes(tree.props.children)] : [];
const content = tree => Array.isArray(tree) ? tree.map(content).join("") : tree && typeof tree === "object" ? content(tree.props.children) : typeof tree === "string" ? tree : "";

// Controlled hooks and deferred fetch let us simulate reordered responses without contacting a provider.
function mount(props = {}) {
  const requests = [], slots = [], busy = [], updated = [];
  let cursor, tree;
  const dependencies = {
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "lucide-react": { Send: "Send", RefreshCw: "RefreshCw", Download: "Download" },
    "@/app/_components/finser-ui": { Button: "Button", Card: "Card", StatusPill: "StatusPill" },
    react: {
      useState(initial) {
        const slot = slots[cursor++] ??= { value: initial };
        return [slot.value, value => { slot.value = value; }];
      },
      useRef(value) { return slots[cursor++] ??= { current: value }; },
      useEffect(effect, deps) {
        const index = cursor++;
        if (!slots[index] || deps.some((item, i) => slots[index].deps[i] !== item)) {
          slots[index]?.cleanup?.();
          slots[index] = { deps, cleanup: effect() };
        }
      },
    },
  };
  const exports = {};
  runInNewContext(compiled, {
    exports, AbortController, AbortSignal,
    require(name) { assert.ok(Object.hasOwn(dependencies, name), name); return dependencies[name]; },
    fetch: (url, options) => new Promise((resolve, reject) => requests.push({
      url, options, reject,
      respond(data, ok) { resolve({ ok, json: async () => data }); },
    })),
  });
  const input = {
    creditId: 42, clientName: "Titular de prueba", onBusyChange: value => busy.push(value),
    onUpdated: async () => updated.push(true), ...props,
  };
  function render() { cursor = 0; tree = exports.default(input); }
  const field = type => nodes(tree).find(node => node.type === type)?.props;
  const button = label => nodes(tree).find(node => node.type === "Button" && content(node) === label)?.props;
  function change(type, value) { field(type).onChange({ currentTarget: value }); render(); }
  function click(label) { button(label).onClick(); render(); }
  async function settle() { await setImmediate(); render(); }
  async function reply(data, ok = true) { requests.at(-1).respond(data, ok); await settle(); }
  function prepare() {
    click("Enviar firma");
    change("textarea", { value: reason.replace("trazo completo", "trazo\ncompleto") });
    change("input", { checked: true });
  }
  render();
  return {
    requests, updated, busy, field, button, click, change, prepare, reply, settle, render,
    submit: () => field("form").onSubmit({ preventDefault() {} }),
    text: () => content(tree), snapshot: () => JSON.stringify(tree),
    unmount: () => slots.forEach(slot => slot.cleanup?.()),
  };
}

test("el motivo y consentimiento se vinculan al WhatsApp de AUCO sin capturar teléfono ni código", async () => {
  const ui = mount();
  const get = ui.requests[0];
  assert.equal(get.url, endpoint);
  assert.equal(get.options.cache, "no-store");
  assert.equal(get.options.body, undefined);
  await ui.reply(ready);
  assert.ok(!ui.snapshot().includes(ready.proof));
  ui.click("Enviar firma");
  assert.equal(ui.busy.at(-1), true);
  assert.equal(ui.field("input").type, "checkbox");
  assert.match(ui.text(), /Titular de prueba/);
  assert.match(ui.text(), /terminado en 0001/);
  assert.match(ui.text(), /validación facial/);
  assert.match(ui.text(), /ambas versiones.*sin cambiar la venta/);
  assert.match(ui.text(), /liquidación quedará bloqueada.*nuevo OK.*conservará la grabación válida.*volver a llamar/);
  for (const value of ["    ", " xyz ", "ab    c", "x".repeat(501)]) {
    ui.change("textarea", { value });
    ui.submit();
    assert.ok(ui.field("input").disabled);
    assert.equal(ui.requests.length, 1);
  }
  ui.change("textarea", { value: "Texto" });
  assert.equal(ui.field("input").disabled, false);
  ui.change("input", { checked: true });
  ui.change("textarea", { value: reason });
  assert.equal(ui.field("input").checked, false);
  ui.submit();
  assert.equal(ui.requests.length, 1);
  ui.click("Cancelar");
  assert.equal(ui.busy.at(-1), false);
  ui.prepare();
  ui.submit();
  ui.submit();
  ui.render();
  assert.equal(ui.requests.length, 2);
  const post = ui.requests[1];
  assert.equal(post.url, endpoint);
  assert.equal(post.options.method, "POST");
  assert.deepEqual(JSON.parse(post.options.body), { action: "send", proof: ready.proof, confirmed: true, reason });
  assert.equal(ui.field("form"), undefined);
  await ui.reply(pending);
  assert.equal(ui.busy.at(-1), false);
  assert.equal(ui.updated.length, 1);
  assert.equal(ui.button("Enviar firma"), undefined);
  assert.match(ui.text(), /Validación facial pendiente/);
  ui.click("Actualizar estado");
  assert.deepEqual(JSON.parse(ui.requests[2].options.body), { action: "refresh", proof: pending.proof });
  await ui.reply(signed);
  assert.equal(ui.updated.length, 2);
  assert.match(ui.text(), /Nueva firma verificada/);
  assert.equal(ui.field("a").href, endpoint + "?original=1");
  assert.equal(ui.button("Enviar firma").disabled, false);
  assert.equal(ui.requests.length, 3);
});

test("una corrección posterior exige otro consentimiento y una nueva validación facial", async () => {
  const ui = mount();
  await ui.reply(signed);
  ui.click("Enviar firma");
  assert.equal(ui.field("input").checked, false);
  assert.match(ui.text(), /cliente debe ingresar su código/);
  assert.match(ui.text(), /validación facial/);
  assert.equal(ui.field("textarea").value, "");
  ui.change("textarea", { value: "A".repeat(500) });
  assert.equal(ui.field("input").disabled, false);
  assert.ok(ui.button("Confirmar y enviar por WhatsApp").disabled);
});

test("un envío incierto bloquea repeticiones y solo permite consultar el estado manualmente", async () => {
  const ui = mount();
  await ui.reply(ready);
  ui.prepare();
  ui.submit();
  ui.requests[1].reject(new Error("Error de transporte"));
  await ui.settle();
  assert.match(ui.text(), /No lo repitas/);
  assert.equal(ui.requests.length, 2);
  assert.equal(ui.field("form"), undefined);
  ui.click("Consultar estado");
  assert.equal(ui.requests[2].options.body, undefined);
  await ui.reply(ready);
  assert.equal(ui.button("Enviar firma").disabled, true);
  assert.equal(ui.requests.filter(request => request.options.method === "POST").length, 1);
});

test("las respuestas tardías de otro expediente no habilitan acciones ni actualizan el caso nuevo", async () => {
  const old = mount();
  old.unmount();
  await old.reply(ready);
  assert.ok(old.requests[0].options.signal.aborted);
  assert.equal(old.button("Enviar firma"), undefined);
  const ui = mount();
  await ui.reply(ready);
  ui.prepare();
  ui.submit();
  ui.render();
  ui.unmount();
  assert.equal(ui.busy.at(-1), false);
  assert.ok(ui.requests[1].options.signal.aborted);
  ui.requests[1].respond(signed, true);
  await setImmediate();
  assert.equal(ui.updated.length, 0);
  const blocked = mount();
  await blocked.reply(ready);
  blocked.prepare();
  blocked.unmount();
  blocked.submit();
  assert.equal(blocked.requests.length, 1);
});

test("datos incompletos, bloqueo, crédito inválido o autorización denegada impiden el envío", async () => {
  assert.equal(mount({ creditId: -5 }).requests.length, 0);
  for (const status of [
    { available: false }, { ...ready, suffix: "3000000001" }, { ...ready, proof: "" },
    { ...ready, canSend: "true" }, { ...pending, canSend: true }, { ...ready, mode: "sign" }, { ...ready, mode: "otra" },
    { ...ready, canSend: false, state: "BLOCKED", reason: "Revisión manual" },
    { ...ready, canSend: false, state: "REVIEW", reason: "No repitas el envío" },
    { error: "Acceso denegado" },
  ]) {
    const ui = mount();
    await ui.reply(status, !status.error);
    if (status.reason) assert.ok(ui.text().includes(status.reason));
    if (status.error) assert.ok(ui.text().includes(status.error));
    assert.equal(ui.button("Enviar firma"), undefined);
    assert.doesNotMatch(ui.snapshot(), /3000000001/);
    assert.equal(ui.requests.length, 1);
  }
});
