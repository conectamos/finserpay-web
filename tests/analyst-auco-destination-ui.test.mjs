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
function harness(center = false, review = false) {
  const requests = [], state = [], cleanup = [], timers = new Map(), approvals = [];
  let index, tree;
  const react = {
    useState(initial) {
      const slot = index++;
      if (!(slot in state)) state[slot] = initial;
      return [state[slot], value => { state[slot] = value; }];
    },
    useRef(initial) { return state[index++] ??= { current: initial }; },
    useEffect(effect, deps) {
      const slot = index++;
      if (state[slot] && deps?.every((value, i) => state[slot][i] === value)) return;
      cleanup[slot]?.();
      state[slot] = deps;
      cleanup[slot] = effect();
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
    window: {
      setTimeout(callback, delay) { timers.set(callback, delay); return callback; },
      clearTimeout(callback) { timers.delete(callback); },
    },
    exports, AbortController, AbortSignal, requestAnimationFrame: callback => callback(),
    require(name) { assert.ok(Object.hasOwn(dependencies, name), name); return dependencies[name]; },
    fetch: (url, options) => new Promise((resolve, reject) => requests.push({
      url, options, reject, respond(data, ok = true) { resolve({ ok, json: async () => data }); },
    })),
  });
  const render = () => {
    index = 0;
    tree = center ? exports.default() : review
      ? exports.AnalystAucoSurnameReview({ draftId: 41, onSent: () => approvals.push(41) })
      : exports.AnalystAucoDestination({ draftId: 41, clientName });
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
    selectedLink: () => nodes(tree).find(n=>n.type==="Link" && n.href?.startsWith("/dashboard/aprobaciones/firma-seguro?"))?.href,
    action: () => find(exports.AnalystAucoDestination),
    reviewAction: () => find(exports.AnalystAucoSurnameReview),
    approvals, timers,
    unmount: () => cleanup.forEach(stop => stop?.()),
    submit: () => find("form").onSubmit({ preventDefault() {} }),
  };
}

test("solo el expediente elegido dirige a Gestionar firma sin exponer el contacto ni duplicar operaciones", async () => {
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
  assert.equal(action,undefined);
  assert.equal(ui.selectedLink(),"/dashboard/aprobaciones/firma-seguro?caso=D-41");
  assert.equal(ui.reviewAction(), undefined);
  assert.equal(await select({ ...draft, signature: { status: "PENDING" } }), undefined);
  const review = { ...draft, signature: { provider: "AUCO", status: "TECHNICAL_ERROR", rawStatus: "REVIEW" } };
  assert.equal(await select(review), undefined);
  assert.equal(ui.reviewAction(),undefined);
  assert.equal(ui.selectedLink(),"/dashboard/aprobaciones/firma-seguro?caso=D-41");
  await select(review, { ...review, id: 42 });
  assert.equal(ui.selectedLink(),undefined);
  assert.doesNotMatch(ui.snapshot(), /Titular sintético/);
  await select(review,{...review,kind:"CREDIT"});
  assert.equal(ui.selectedLink(),undefined);
  assert.equal(ui.reviewAction(), undefined);
  await select({ ...review, kind: "CREDIT" });
  assert.equal(ui.reviewAction(), undefined);
  await select({ ...review, signature: { ...review.signature, provider: "FIRMA_SEGURO" } });
  assert.equal(ui.reviewAction(), undefined);
  assert.equal(await select({ ...draft, signature: { provider: "AUCO", status: "PENDING", rawStatus: "SIGN_PENDING" } }), undefined);
  assert.equal(ui.reviewAction(), undefined);
  assert.equal(await select(draft, { ...draft, id: 42 }), undefined);
  assert.equal(await select({ ...draft, kind: "CREDIT" }), undefined);
  const credit = { ...draft, kind: "CREDIT", signature: { provider: "AUCO" } };
  assert.equal(await select(credit), undefined);
  assert.equal(ui.find("AucoCreditReissue"),undefined);
  assert.equal(ui.selectedLink(),"/dashboard/aprobaciones/firma-seguro?caso=C-41");
  await select(credit, { ...credit, id: 51 });
  assert.equal(ui.selectedLink(),undefined);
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

test("un destino sin procesos de validación restantes muestra el límite y no ofrece otro envío", async () => {
  const ui = harness();
  await ui.reply({ ...ready, canSend: false, proof: "",
    reason: "Esta solicitud ya alcanzó el límite de dos procesos de validación de identidad en AUCO." });
  assert.match(ui.snapshot(), /límite de dos procesos de validación de identidad/);
  assert.equal(ui.button("Gestionar envío"), undefined);
  assert.equal(ui.find("form"), undefined);
  assert.equal(ui.requests.length, 1);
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
  for (const warning of [/nuevos procesos/, /máximo de dos procesos de validación facial/, /desvinculará/, /anulación/, /venta no cambia/, /titular sintético/i, /validación facial/, /mismo chat/]) {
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

function comparison() {
  const expiresAt = Date.now() + 60_000;
  return { available: true, expiresAt, proof: String(expiresAt) + "." + proof, suffix: "0042",
    registeredSurname: "MUÑOZ ROJAS", readSurname: "MUÑOZ ROJES" };
}

async function openReview() {
  const ui = harness(false, true);
  assert.equal(ui.requests.length, 0);
  ui.click("Revisar apellido");
  assert.equal(ui.requests[0].url, "/api/aprobaciones/centro/auco/41/apellido");
  assert.equal(ui.requests[0].options.cache, "no-store");
  assert.equal(ui.requests[0].options.method || "GET", "GET");
  const data = comparison();
  await ui.reply(data);
  return { ui, data };
}

test("el analista debe cotejar y transcribir ambos apellidos para aprobar un único envío", async () => {
  const { ui, data } = await openReview();
  const label = "Aprobar y enviar folio";
  const snapshot = ui.snapshot();
  for (const part of ["SOL-000041", data.readSurname, data.registeredSurname, data.suffix,
    "cédula original", "WhatsApp", "OTP", "sin repetir la validación facial"]) assert.ok(snapshot.includes(part), part);
  assert.ok(!snapshot.includes(proof));
  assert.equal(ui.find("Input").value, "");
  for (const event of ["onPaste", "onDrop"]) {
    let blocked = false;
    ui.find("Input")[event]({ preventDefault() { blocked = true; } });
    assert.ok(blocked);
  }
  for (const value of ["", "MUÑOZ", "MUNOZ ROJAS", data.readSurname]) {
    ui.change("Input", { value });
    assert.equal(ui.find("input").disabled, true);
    assert.equal(ui.button(label).disabled, true);
    ui.submit();
    assert.equal(ui.requests.length, 1);
  }
  ui.change("Input", { value: data.registeredSurname });
  ui.submit();
  assert.equal(ui.requests.length, 1);
  ui.change("input", { checked: true });
  ui.change("Input", { value: "  mun\u0303oz   Rojas " });
  assert.equal(ui.find("input").checked, false);
  assert.equal(ui.button(label).disabled, true);
  ui.change("input", { checked: true });
  assert.equal(ui.button(label).disabled, false);
  ui.submit();
  ui.submit();
  ui.render();
  assert.equal(ui.requests.length, 2);
  const post = ui.requests[1];
  assert.equal(post.url, ui.requests[0].url);
  assert.equal(post.options.method, "POST");
  assert.equal(post.options.cache, "no-store");
  assert.deepEqual(JSON.parse(post.options.body), { proof: data.proof, confirmed: true, surname: data.registeredSurname });
  assert.equal(ui.find("form"), undefined);
  assert.ok(!ui.snapshot().includes(data.readSurname));
  await ui.reply({ sent: true, message: "Folio enviado." });
  assert.match(ui.snapshot(), /aceptó el envío del folio/);
  assert.deepEqual(ui.approvals, [41]);
  assert.equal(ui.find("Button"), undefined);
});

test("la comparación se borra al cancelar, al vencer o al perder la solicitud seleccionada", async () => {
  const { ui, data } = await openReview();
  ui.change("Input", { value: data.registeredSurname });
  ui.change("input", { checked: true });
  ui.click("Cancelar");
  assert.equal(ui.timers.size, 0);
  assert.ok(!ui.snapshot().includes(data.registeredSurname));
  ui.click("Revisar apellido");
  const late = ui.requests.at(-1);
  ui.click("Cancelar");
  assert.ok(late.options.signal.aborted);
  ui.click("Revisar apellido");
  await ui.reply(comparison());
  late.respond({ available: false });
  await ui.settle();
  assert.equal(ui.find("Input").value, "");
  assert.equal(ui.find("input").checked, false);
  assert.equal(ui.timers.size, 1);
  ui.timers.keys().next().value();
  ui.render();
  assert.match(ui.snapshot(), /Venció/);
  assert.equal(ui.find("form"), undefined);
  assert.ok(!ui.snapshot().includes(data.registeredSurname));
  assert.equal(ui.requests.length, 3);
  const closed = harness(false, true);
  closed.click("Revisar apellido");
  closed.unmount();
  assert.ok(closed.requests.at(-1).options.signal.aborted);
  await closed.reply(comparison());
  assert.equal(closed.find("form"), undefined);
});

test("el panel rechaza permisos vencidos, pruebas incompletas y comparaciones inválidas", async () => {
  for (const overrides of [{ available: false }, { available: "true" }, { expiresAt: Date.now() - 1000 },
    { proof }, { proof: "" }, { readSurname: null }, { readSurname: "MUÑOZ ROJAS" },
    { registeredSurname: "" }, { suffix: "3000001234" }]) {
    const ui = harness(false, true);
    ui.click("Revisar apellido");
    await ui.reply({ ...comparison(), ...overrides });
    assert.equal(ui.find("form"), undefined);
    assert.ok(!ui.snapshot().includes(proof));
    assert.ok(!ui.snapshot().includes("3000001234"));
    assert.equal(ui.requests.length, 1);
  }
});

test("una respuesta incierta o tardía tras aprobar nunca habilita reenvío ni confirma la firma", async () => {
  for (const outcome of ["pending", "review", "ambiguous", "rejected", "disconnected", "closed"]) {
    const { ui, data } = await openReview();
    ui.change("Input", { value: data.registeredSurname });
    ui.change("input", { checked: true });
    ui.submit();
    ui.render();
    if (outcome === "pending") await ui.reply({ sent: false, pending: true, message: "Pendiente de verificar." });
    if (outcome === "review") await ui.reply({ sent: false, message: "Se requiere verificación. No entregues el equipo." });
    if (outcome === "ambiguous") await ui.reply({ sent: true, pending: true });
    if (outcome === "rejected") await ui.reply({ error: "La solicitud cambió." }, false);
    if (outcome === "disconnected") ui.requests.at(-1).reject(Error("sin red"));
    if (outcome === "closed") {
      ui.unmount();
      assert.ok(ui.requests.at(-1).options.signal.aborted);
      await ui.reply({ sent: true });
    }
    await ui.settle();
    assert.deepEqual(ui.approvals, []);
    assert.equal(ui.requests.length, 2);
    assert.equal(ui.find("Button"), undefined);
    assert.equal(ui.find("form"), undefined);
    assert.doesNotMatch(ui.snapshot(), /aceptó el envío/);
    if (outcome === "pending") assert.match(ui.snapshot(), /Pendiente de verificar/);
    if (outcome === "review") assert.match(ui.snapshot(), /No entregues el equipo/);
    if (outcome === "rejected") assert.match(ui.snapshot(), /solicitud cambió/);
    if (["disconnected", "ambiguous"].includes(outcome)) assert.match(ui.snapshot(), /No lo repitas/);
  }
});
