import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

// Execute the actual components with inert JSX, controlled hooks and no network.
function harness(file, globals = {}, dependencies = {}) {
  const source = readFileSync(new URL("../app/" + file, import.meta.url), "utf8");
  const js = ts.transpileModule(source, { compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  }}).outputText;
  const values = [], effects = [];
  let cursor = 0;
  const react = {
    useCallback: fn => fn,
    useEffect: effect => effects.push(effect),
    useState: initial => {
      const i = cursor++;
      if (!(i in values)) values[i] = initial;
      return [values[i], value => { values[i] = typeof value === "function" ? value(values[i]) : value; }];
    },
    useRef: initial => values[cursor++] ??= { current: initial },
  };
  const jsx = (type, props) => ({ type, props });
  const modules = { react, "react/jsx-runtime": { jsx, jsxs: jsx }, ...dependencies };
  const exports = {};
  runInNewContext(js, {
    exports, AbortSignal, AbortController, URL, process: { env: { NODE_ENV: "test" } },
    require: name => modules[name] ?? new Proxy({}, { get: (_, prop) => prop === "default" ? name : prop }),
    ...globals,
  });
  return { exports, effects, render(props = {}) {
    cursor = 0;
    effects.length = 0;
    return exports.default(props);
  }};
}

function find(node, type) {
  if (Array.isArray(node)) return node.flatMap(child => find(child, type));
  if (!node?.props) return [];
  return [...(node.type === type ? [node.props] : []), ...find(node.props.children, type)];
}
const settle = () => new Promise(resolve => setImmediate(resolve));
const face = { kind: "face", code: "A".repeat(16), publicKey: "puk_" + "X".repeat(32) };
const sign = { kind: "sign", code: "B".repeat(12) };
const frameModule = harness("_components/auco-frame.tsx").exports;
const deps = { "@/app/_components/auco-frame": frameModule };

test("cada iframe delega la cámara solo a su origen y solo la firma avisa de la selfie adicional", () => {
  for (const [frame, origin] of [[face, "https://veriface.auco.ai"], [sign, "https://sign.auco.ai"]]) {
    const component = harness("_components/auco-frame.tsx");
    const ui = component.render({ frame });
    assert.equal(find(ui, "iframe")[0].allow, `camera ${origin}; fullscreen ${origin}`);
    const description = find(ui, "dialog")[0]["aria-describedby"];
    const notices = find(ui, "p").filter(p => /otra selfie para el certificado de firma/.test(p.children));
    assert.equal(notices.length, frame.kind === "sign" ? 1 : 0);
    assert.equal(description, notices[0]?.id);
    if (frame.kind === "sign") assert.ok(description);
  }
});

test("un iframe ajeno no recibe configuración ni puede cerrar el proceso y la firma no contiene la llave", () => {
  for (const frame of [face, sign]) {
    const messages = [], closes = [];
    const peer = { postMessage: (...args) => messages.push(args) };
    let receive;
    const window = {
      addEventListener: (_, fn) => { receive = fn; },
      removeEventListener: () => { receive = null; },
      setTimeout() {}, clearTimeout() {},
    };
    const component = harness("_components/auco-frame.tsx", { window, location: { origin: "https://local.test", pathname: "/draft" } });
    const ui = component.render({ frame, onClose: reason => closes.push(reason) });
    find(ui, "dialog")[0].ref.current = { showModal() {}, close() {} };
    const iframe = { contentWindow: peer };
    find(ui, "iframe")[0].ref.current = iframe;
    const cleanup = component.effects[0]();
    const origin = frame.kind === "face" ? "https://veriface.auco.ai" : "https://sign.auco.ai";
    assert.equal(new URL(iframe.src).origin, origin);
    for (const data of [{ ready: true }, { type: "SDK-FINISH" }]) {
      receive({ origin: "https://other.test", source: peer, data });
      receive({ origin, source: {}, data });
    }
    assert.equal(messages.length + closes.length, 0);
    receive({ origin, source: peer, data: { ready: true } });
    assert.equal(messages[0][1], origin);
    assert.equal(messages[0][0].document, frame.code);
    assert.equal(messages[0][0].keyPublic, frame.publicKey);
    receive({ origin, source: peer, data: { type: "SDK-FINISH", approved: true } });
    assert.deepEqual(closes, [""]);
    cleanup();
    assert.equal(receive, null);
  }
});

test("el móvil acepta solo el código de cada etapa y rechaza campos adicionales o llaves privadas", () => {
  const parse = frameModule.parseAucoFrame;
  assert.equal(parse(face).code, face.code);
  assert.equal(parse(sign).code, sign.code);
  for (const invalid of [
    { ...sign, code: sign.code.slice(1) }, { ...sign, publicKey: face.publicKey },
    { ...face, code: sign.code }, { ...face, publicKey: "prk_" + "A".repeat(32) },
    { ...face, redirect: "https://other.invalid" }, null,
  ]) assert.throws(() => parse(invalid), /AUCO_FRAME/);
});

const token = "T".repeat(43);
async function phone(steps, options = {}) {
  const calls = [], locations = [];
  const mobile = harness("auco/movil/page.tsx", {
    window: { setTimeout: fn => fn() },
    location: { origin: "https://finserpay.com", pathname: "/auco/movil", hash: "#" + token, ...options },
    performance: { getEntriesByType: () => [{ type: "navigate" }] },
    history: { replaceState: (...args) => locations.push(args) },
    fetch: async (url, init) => {
      calls.push({ url, init });
      const reply = steps.shift();
      if (!reply) throw Error("unexpected request");
      return { ok: true, status: 200, json: async () => reply };
    },
  }, deps);
  mobile.render();
  mobile.effects[0]();
  await settle();
  assert.equal(locations[0][2], "/auco/movil");
  assert.equal(calls.length, 0);
  return { calls, view: () => mobile.render(), accept: async () => {
    find(mobile.render(), "input")[0].onChange({ currentTarget: { checked: true } });
    const button = find(mobile.render(), "Button")[0];
    await Promise.all([button.onClick(), button.onClick()]);
  }};
}

test("aceptación explícita, canje único y transición sin otro QR con confirmación del servidor", async () => {
  const { calls, view, accept } = await phone([
    { state: "FACE_PENDING", frame: face }, { state: "FACE_PENDING", frame: face },
    { state: "FACE_APPROVED" }, { state: "SIGN_PENDING", frame: sign },
    { state: "SIGN_PENDING", verifying: true }, { state: "SIGNED", integrity: "VERIFIED" },
  ]);
  assert.equal(find(view(), "Button")[0].disabled, true);
  await find(view(), "Button")[0].onClick();
  assert.equal(calls.length, 0);
  await accept();
  const frame = () => find(view(), frameModule.default)[0];
  assert.equal(calls.length, 1);
  assert.equal(frame().frame.kind, "face");
  const finishFace = frame().onClose;
  finishFace("", "face");
  finishFace("", "face");
  await settle();
  assert.equal(frame().frame.kind, "sign");
  frame().onClose("", "sign");
  await settle();
  assert.match(JSON.stringify(view()), /Proceso completado/);
  assert.equal(frame(), undefined);
  assert.equal(calls.length, 6);
  for (const [i, { url, init }] of calls.entries()) {
    assert.equal(url, "/api/auco/movil");
    assert.equal(init.credentials, "same-origin");
    assert.equal(init.mode, "same-origin");
    assert.equal(init.redirect, "error");
    assert.equal(init.method, "POST");
    assert.equal(init.cache, "no-store");
    assert.deepEqual(JSON.parse(init.body), i === 0 ? { token } : { action: "continue" });
  }
});

test("un retorno, revisión o firma sin evidencia no da por terminado el folio", async () => {
  for (const reply of [
    { state: "REVIEW", frame: sign }, { state: "BLOCKED" }, { state: "SIGNED" },
    { state: "SIGNED", integrity: "REVIEW" }, { state: "SIGNED", integrity: "VERIFIED", verifying: true },
    { state: "FACE_PENDING", frame: sign },
  ]) {
    const { view, accept, calls } = await phone([{ state: "FACE_PENDING", frame: face }, reply]);
    await accept();
    find(view(), frameModule.default)[0].onClose("");
    await settle();
    assert.equal(calls.length, 1);
    await find(view(), "Button")[0].onClick();
    assert.doesNotMatch(JSON.stringify(view()), /Proceso completado|Firma verificada/);
    assert.equal(find(view(), frameModule.default).length, 0);
  }
});

test("rechaza enlaces alterados y no sirve la página si no está habilitada", async () => {
  const env = {};
  const config = harness("../lib/auco/config.ts", { process: { env } }).exports;
  const layout = harness("auco/movil/layout.tsx", {}, {
    "server-only": {}, "@/lib/auco/config": config,
    "next/navigation": { notFound() { throw Error("NOT_FOUND"); } },
  });
  assert.throws(() => layout.render({ children: "mobile" }), /NOT_FOUND/);
  assert.equal(layout.exports.metadata.robots.index, false);
  for (const invalid of [{ search: "?bad=1" }, { hash: "" }, { hash: "#bad" }, { origin: "https://other.invalid" }]) {
    const { view } = await phone([], invalid);
    assert.equal(find(view(), "Button").length, 0);
  }
});

const summaryModule = harness("../lib/auco/summary.ts").exports;
const ready = { provider: "AUCO", state: "READY", processUuid: "12345678-aaaa-bbbb-cccc-123456789abc", revision: 0,
  mobileActive: false, ticketActive: false, signed: false, identityApproved: false, verifying: false };
const phoneLink = "https://finserpay.com/auco/movil#" + "A".repeat(43);
const issued = () => ({ ...ready, state: "SHARED", revision: 1, ticketActive: true, mobileLink: phoneLink, mobilePhone: "+573000000000",
  qr: "data:image/png;base64,AQID", expiresAt: Date.now() + 300000 });
const button = (ui, label) => find(ui, "Button").find(item => item.children.includes(label));

function advisor(initial, replies = []) {
  const calls = [], chats = [], updates = [];
  const props = { draftId: 71, summary: initial, onChange: s => {
    updates.push(s);
    props.summary = s;
  }};
  const panel = harness("dashboard/creditos/auco-draft-panel.tsx", {
    document: { createElement(tag) {
      assert.equal(tag, "a");
      return { click() { chats.push(this); } };
    }},
    fetch: async (url, init) => {
      calls.push({ url, init });
      if (!replies.length) throw Error("Unexpected network");
      return { ok: true, json: async () => replies.shift() };
    },
  }, { "@/lib/auco/summary": summaryModule });
  function view() {
    const child = panel.render(props);
    return typeof child.type === "function" ? child.type(child.props) : child;
  }
  return { calls, chats, view, updates, props };
}

test("el asesor genera un solo QR y abre WhatsApp por acción explícita, sin enviar datos de acceso al borrador", async () => {
  const { view, calls, chats, updates, props } = advisor(ready, [issued()]);
  const trigger = button(view(), "Generar QR y enlace");
  assert.equal(calls.length, 0);
  await Promise.all([trigger.onClick(), trigger.onClick()]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/creditos/borradores/71/auco");
  assert.deepEqual(JSON.parse(calls[0].init.body), { action: "share" });
  assert.equal(calls[0].init.redirect, "error");
  assert.equal(chats.length, 0);
  assert.equal(updates.length, 1);
  assert.doesNotMatch(JSON.stringify(updates), /mobilePhone|mobileLink|qr|expiresAt/);
  assert.doesNotMatch(JSON.stringify(view()), /573000000000|movil#/);
  assert.ok(find(view(), "next/image").some(i => i.src === issued().qr));
  button(view(), "Abrir WhatsApp").onClick();
  assert.equal(chats.length, 1);
  const chat = new URL(chats[0].href);
  assert.equal(chat.origin + chat.pathname, "https://wa.me/573000000000");
  assert.ok(chat.searchParams.get("text").endsWith(phoneLink));
  assert.equal(chats[0].rel, "noopener noreferrer");
  props.summary = { ...ready, revision: 2, state: "FACE_PENDING", mobileActive: true };
  assert.ok(!find(view(), "next/image").some(i => i.src === issued().qr));
  assert.equal(button(view(), "Abrir WhatsApp"), undefined);
});

test("revocar la sesión anterior exige confirmación y actualizar nunca repite la creación", async () => {
  const pending = { ...ready, state: "FACE_PENDING", mobileActive: true };
  const { calls, view } = advisor(pending, [{ ...issued(), state: "FACE_PENDING" }, pending]);
  button(view(), "Reemplazar acceso").onClick();
  assert.equal(calls.length, 0);
  const dialog = find(view(), "@/app/_components/finser-confirm-dialog")[0];
  await dialog.onConfirm();
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].init.body), { action: "share" });
  await button(view(), "Actualizar estado").onClick();
  assert.deepEqual(JSON.parse(calls[1].init.body), { action: "refresh" });
  // A slower response at a prior revision cannot revive a replaced grant.
  assert.ok(find(view(), "p").some(p => p.role === "alert"));
  assert.equal(button(view(), "Abrir WhatsApp"), undefined);
});

test("rechaza destinos y respuestas de otro proceso y no ofrece acceso en revisión, verificación o bloqueo", async () => {
  for (const change of [
    { mobileLink: phoneLink.replace("finserpay.com", "finserpay.com.example.invalid") },
    { mobileLink: phoneLink.replace("#", "?secret=") }, { mobilePhone: "+12025550153" },
    { expiresAt: Date.now() - 100 }, { qr: "data:image/svg+xml;base64,AAAA" },
    { processUuid: "12345678-aaaa-bbbb-cccc-000000000000" }, { revision: -1 },
  ]) {
    const { view, chats } = advisor(ready, [{ ...issued(), ...change }]);
    await button(view(), "Generar QR y enlace").onClick();
    assert.equal(button(view(), "Abrir WhatsApp"), undefined);
    assert.equal(chats.length, 0);
    assert.ok(find(view(), "p").some(p => p.role === "alert"));
  }
  for (const state of ["BLOCKED", "REVIEW", "FACE_RESERVED", "SIGN_RESERVED", "SIGN_PENDING"]) {
    const { view } = advisor({ ...ready, state, verifying: state === "SIGN_PENDING", identityApproved: state.startsWith("SIGN_") });
    assert.equal(button(view(), "Generar QR y enlace"), undefined);
    assert.equal(button(view(), "Reemplazar acceso"), undefined);
    assert.equal(find(view(), "a").length, 0);
  }
});

test("solo se ofrece la descarga para el cierre confirmado con sus evidencias", () => {
  const signed = { ...ready, state: "SIGNED", signed: true, identityApproved: true };
  assert.equal(find(advisor(signed).view(), "a").length, 0);
  const { view, calls } = advisor({ ...signed, financialTermsChecksum: "a".repeat(64), remission: {} });
  assert.equal(find(view(), "a")[0].href, "/api/creditos/borradores/71/auco?pdf=1");
  assert.equal(find(view(), "Button").length, 0);
  assert.equal(calls.length, 0);
});
