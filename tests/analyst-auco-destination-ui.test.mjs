import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const source = readFileSync(new URL("../app/dashboard/aprobaciones/centro/analyst-center.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
}).outputText;
const clientName = "Titular sintético";
const proof = "a".repeat(64);
const ready = { available: true, canSend: true, suffix: "0001", proof, state: "FACE_PENDING" };
const phone = "3000000002";
const jsx = (type, props, key) => ({ ...props, inputType: props.type, type, key });
const controls = new Proxy({}, { get: (_, name) => name });
function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return tree && typeof tree === "object" ? [tree, ...nodes(tree.children)] : [];
}

// Render the production handlers with deferred, in-memory responses. No browser, network or AUCO credentials.
function harness(center = false) {
  const requests = [], state = [], cleanup = [];
  let index, tree;
  const react = {
    useState(initial) {
      const slot = index++;
      if (!(slot in state)) state[slot] = initial;
      return [state[slot], value => { state[slot] = value; }];
    },
    useRef(initial) { return state[index++] ??= { current: initial }; },
    useEffect(effect) {
      const slot = index++;
      if (!(slot in state)) { state[slot] = true; cleanup.push(effect()); }
    },
  };
  const dependencies = {
    react, "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
    "lucide-react": controls, "@/app/_components/finser-ui": controls,
    "next/link": "Link", "./analyst-center.module.css": {}, "../credit-welcome-voice-result": "Voice",
    "../auco-credit-reissue": "AucoCreditReissue",
    "@/lib/cartera-export": { isExcludedCarteraCreditState: () => false },
  };
  const exports = {};
  runInNewContext(compiled, {
    exports, AbortController, AbortSignal, requestAnimationFrame: callback => callback(),
    require(name) { assert.ok(Object.hasOwn(dependencies, name), name); return dependencies[name]; },
    fetch: (url, options) => new Promise((resolve, reject) => requests.push({
      url, options, reject, respond(data, ok = true) { resolve({ ok, json: async () => data }); },
    })),
  });
  const render = () => {
    index = 0;
    tree = center ? exports.default() : exports.AnalystAucoDestination({ draftId: 41, clientName });
  };
  const find = type => nodes(tree).find(node => node.type === type);
  const button = label => nodes(tree).find(node => node.type === "Button" && node.children === label);
  function change(type, value) { find(type).onChange({ currentTarget: value, target: value }); render(); }
  function click(label) { button(label).onClick(); render(); }
  async function settle() { await new Promise(resolve => setImmediate(resolve)); render(); }
  async function reply(data, ok) { requests.at(-1).respond(data, ok); await settle(); }
  render();
  return {
    requests, find, button, change, click, render, reply, settle, snapshot: () => JSON.stringify(tree),
    action: () => find(exports.AnalystAucoDestination),
    unmount: () => cleanup.forEach(stop => stop?.()),
    submit: () => find("form").onSubmit({ preventDefault() {} }),
  };
}

test("solo el borrador elegido por cédula monta la acción con su propia clave", async () => {
  const ui = harness(true);
  const draft = { kind: "DRAFT", id: 41, clientName, status: "Identidad", capabilities: {},
    signature: { provider: "AUCO", status: "PENDING", rawStatus: "FACE_PENDING" } };
  async function select(item, detail = item) {
    ui.change("Input", { value: "000000001" });
    ui.submit();
    ui.render();
    assert.equal(ui.action(), undefined);
    await ui.reply({ ok: true, items: [item] });
    await ui.reply({ ok: true, item: detail });
    return ui.action();
  }
  const action = await select(draft);
  assert.deepEqual([action.key, action.draftId, action.clientName], [41, 41, clientName]);
  assert.equal(await select({ ...draft, signature: { status: "PENDING" } }), undefined);
  assert.equal(await select({ ...draft, signature: { provider: "AUCO", status: "TECHNICAL_ERROR", rawStatus: "REVIEW" } }), undefined);
  assert.equal(await select({ ...draft, signature: { provider: "AUCO", status: "PENDING", rawStatus: "SIGN_PENDING" } }), undefined);
  assert.equal(await select(draft, { ...draft, id: 42 }), undefined);
  assert.equal(await select({ ...draft, kind: "CREDIT" }), undefined);
  const credit = { ...draft, kind: "CREDIT", signature: { provider: "AUCO" } };
  assert.equal(await select(credit), undefined);
  assert.equal(ui.find("AucoCreditReissue").creditId, draft.id);
  await select(credit, { ...credit, id: 51 });
  assert.equal(ui.find("AucoCreditReissue"), undefined);
  await select({ ...credit, signature: { status: "SIGNED" } });
  assert.equal(ui.find("AucoCreditReissue"), undefined);
});

test("el legado oculta AUCO y una firma bloqueada muestra la razón sin permitir envíos", async () => {
  const legacy = harness();
  await legacy.reply({ available: false });
  assert.equal(legacy.snapshot(), "null");
  for (const status of [
    { ...ready, canSend: false, reason: "Anulación por confirmar", state: "SIGN_PENDING" },
    { ...ready, proof: "" }, { ...ready, canSend: "true" },
  ]) {
    const ui = harness();
    await ui.reply(status);
    if (status.reason) assert.match(ui.snapshot(), /Anulación por confirmar/);
    assert.equal(ui.find("Button"), undefined);
    assert.equal(ui.find("form"), undefined);
    assert.equal(ui.requests.length, 1);
    assert.ok(!ui.snapshot().includes(proof));
  }
});

test("el envío exige celular colombiano, autorización actual y un único POST por caso", async () => {
  const ui = harness();
  const get = ui.requests[0];
  assert.equal(get.url, "/api/aprobaciones/centro/auco/41");
  assert.equal(get.options.cache, "no-store");
  await ui.reply(ready);
  assert.match(ui.snapshot(), /terminado en 0001/);
  assert.ok(!ui.snapshot().includes(proof));
  ui.click("Gestionar envío");
  for (const warning of [/nuevos procesos/, /desvinculará/, /anulación/, /venta no cambia/, /titular sintético/i, /validación facial/, /mismo chat/]) {
    assert.match(ui.snapshot(), warning);
  }
  for (const value of ["300000002", "2000000002", "+573000000002", "30000000022", "300 000002"]) {
    ui.change("Input", { value });
    assert.ok(ui.find("input").disabled);
    ui.submit();
    assert.equal(ui.requests.length, 1);
  }
  ui.change("Input", { value: "3000000003" });
  ui.change("input", { checked: true });
  ui.click("Cancelar");
  ui.click("Gestionar envío");
  assert.equal(ui.find("Input").value, "");
  ui.change("Input", { value: "3000000003" });
  ui.change("input", { checked: true });
  ui.change("Input", { value: phone });
  assert.equal(ui.find("input").checked, false);
  assert.ok(ui.button("Enviar por WhatsApp").disabled);
  ui.submit();
  assert.equal(ui.requests.length, 1);
  ui.change("input", { checked: true });
  assert.equal(ui.button("Enviar por WhatsApp").disabled, false);
  ui.submit();
  ui.submit();
  ui.render();
  assert.equal(ui.requests.length, 2);
  const { url, options } = ui.requests[1];
  assert.equal(url, get.url);
  assert.equal(options.method, "POST");
  assert.deepEqual(JSON.parse(options.body), { phone, confirmed: true, proof });
  assert.ok(!ui.snapshot().includes(phone));
  await ui.reply({ sent: true, suffix: "0002" });
  assert.match(ui.snapshot(), /aceptó el envío/);
  assert.match(ui.snapshot(), /0002/);
  assert.ok(!ui.snapshot().includes(phone));
  assert.equal(ui.find("Button"), undefined);
});

test("un error, respuesta cruzada o desconexión nunca provoca reenvíos ni confirma un envío incierto", async () => {
  for (const result of ["error", "unknown", "wrong", "closed"]) {
    const ui = harness();
    await ui.reply(ready);
    ui.click("Gestionar envío");
    ui.change("Input", { value: phone });
    ui.change("input", { checked: true });
    ui.submit();
    ui.render();
    if (result === "error") await ui.reply({ error: "El estado del caso cambió" }, false);
    if (result === "wrong") await ui.reply({ sent: true, suffix: "1111" });
    if (result === "unknown") ui.requests[1].reject(new Error("Desconectado"));
    if (result === "closed") {
      ui.unmount();
      assert.ok(ui.requests[1].options.signal.aborted);
      await ui.reply({ sent: true, suffix: "0002" });
    }
    await ui.settle();
    assert.equal(ui.requests.length, 2);
    assert.equal(ui.find("Button"), undefined);
    assert.doesNotMatch(ui.snapshot(), /aceptó el envío/);
    if (result === "error") assert.match(ui.snapshot(), /estado del caso cambió/);
    if (result === "wrong" || result === "unknown") assert.match(ui.snapshot(), /No se pudo confirmar/);
  }
  const stale = harness();
  stale.unmount();
  assert.ok(stale.requests[0].options.signal.aborted);
  await stale.reply(ready);
  assert.equal(stale.find("Button"), undefined);
});
