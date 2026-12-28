import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import * as authorizationModule from "../lib/credit-authorizations.ts";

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
    useEffect: (effect,deps) => effects.push(Object.assign(effect,{deps})),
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
const destinationProof = "ab09".repeat(16);
const signatureEmail = "cliente@demo.local";
const emailSignatureProof = "cd45".repeat(16);
const ready = { provider: "AUCO", state: "READY", processUuid: "12345678-aaaa-bbbb-cccc-123456789abc", revision: 0,
  whatsappAvailable: true, qrAvailable: true, phoneSuffix: "1234", destinationProof,
  mobileActive: false, ticketActive: false, signed: false, identityApproved: false, verifying: false };
const phoneLink = "https://finserpay.com/auco/movil#" + "A".repeat(43);
const issued = () => ({ ...ready, state: "SHARED", revision: 1, ticketActive: true, channel: "web", whatsappAvailable: false, destinationProof: undefined,
  qr: "data:image/png;base64,AQID", expiresAt: Date.now() + 300000 });
const button = (ui, label) => find(ui, "Button").find(item => item.children.includes(label));
const confirm = ui => find(ui, "@/app/_components/finser-confirm-dialog")[0];
const chat = { ...ready, state: "FACE_PENDING", revision: 1, channel: "whatsapp", whatsappAvailable: false,
  qrAvailable: false, destinationProof: undefined };
const emailReady = { ...ready, emailSignatureAvailable: true, signatureEmailMasked: "c***@demo.local", emailSignatureProof };
const emailChat = { ...chat, signatureChannel: "email" };

// Exercise the factory's polling independently of the advisor's
// explicit controls and provider reconciliation. No real timers or network.
const waitingReview = { ...chat, state: "REVIEW", revision: 3 };
const awaitingSignature = { ...chat, state: "SIGN_PENDING", revision: 7, identityApproved: true };
const verifiedSignature = { ...awaitingSignature, state: "SIGNED", revision: 9, signed: true,
  financialTermsChecksum: "a".repeat(64), remission: {} };
const recoverable = { ...chat, state: "BLOCKED", revision: 4, canResume: true };
const rejected = { ...chat, state: "BLOCKED", revision: 5, identityRejected: true };

test("el resumen distingue una invalidación definitiva del bloqueo en espera del analista", () => {
  const { summary } = harness("../lib/auco/flow.ts", {}, {
    "@/lib/credit-amortization-contract": { readFinancingTermsSeal: () => null },
  }).exports;
  const receipt = { channel: "whatsapp", snapshot: {} };
  const decision = { ...receipt, identityRejection: { reason: "INVALIDATED", at: Date.now() } };
  const restart = summary(recoverable, receipt);
  assert.equal(restart.canResume, true);
  assert.equal(restart.identityRejected, undefined);
  const closed = summary(rejected, decision);
  assert.equal(closed.identityRejected, true);
  assert.equal(closed.canResume, undefined);
  assert.equal(summary(waitingReview, decision).identityRejected, undefined);
  assert.equal(summary(recoverable, { ...receipt, channel: "web" }).canResume, undefined);
  for (const result of [restart, closed]) {
    assert.equal(summaryModule.isAucoSummary(result), true);
    assert.doesNotMatch(JSON.stringify(result), /identityRejection|INVALIDATED|snapshot/);
  }
  for (const invalid of [
    { ...closed, canResume: true }, { ...closed, identityApproved: true }, { ...closed, folio: "TEST" },
    { ...waitingReview, identityRejected: true }, { ...chat, canResume: true },
    { ...restart, channel: "web" }, { ...restart, canResume: "true" },
  ]) assert.equal(summaryModule.isAucoSummary(invalid), false);
});

test("el asesor solo puede leer un cierre por rechazo vigente, propio y sin crédito vinculado", async t => {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE "Aliado" (id integer PRIMARY KEY, activo boolean);
    CREATE TABLE "Sede" (id integer PRIMARY KEY, activa boolean, "aliadoId" integer);
    CREATE TABLE "CreditoBorrador" (id integer PRIMARY KEY, "usuarioId" integer, "vendedorId" integer,
      "sedeId" integer, "creditoId" integer, estado text, "currentStep" integer,
      "closedReason" text, "closedAt" timestamptz, "expiresAt" timestamptz, "createdAt" timestamptz DEFAULT now());
    INSERT INTO "Aliado" VALUES (1, true), (2, true), (3, false);
    INSERT INTO "Sede" VALUES (1, true, 1), (2, true, 2), (3, true, 3), (4, false, 1);
    INSERT INTO "CreditoBorrador" VALUES
      (1, 8, 7, 1, null, 'ABIERTO', 4, null, null, null),
      (2, 8, 7, 1, null, 'CERRADO', 4, 'RECHAZADA', now(), null),
      (3, 8, 7, 1, null, 'CERRADO', 4, 'DESISTIDA', now(), null),
      (4, 8, 7, 1, null, 'CERRADO', 4, 'RECHAZADA', now(), now()-interval '1 hour'),
      (5, 8, 6, 1, null, 'CERRADO', 4, 'RECHAZADA', now(), null),
      (6, 8, 7, 2, null, 'CERRADO', 4, 'RECHAZADA', now(), null),
      (7, 8, 7, 1, 99, 'CERRADO', 4, 'RECHAZADA', now(), null),
      (8, 8, 7, 1, null, 'CERRADO', 1, 'RECHAZADA', now(), null),
      (9, 8, 7, 1, null, 'CERRADO', 4, 'RECHAZADA', null, null),
      (10, 8, 7, 4, null, 'CERRADO', 4, 'RECHAZADA', now(), null);
  `);
  const baseUser = { id: 8, aliadoId: 1, rolNombre: "VENDEDOR", activo: true, sedeAccesoActiva: true, aliadoAccesoActivo: true };
  let user = baseUser;
  let seller = { id: 7, tipoPerfil: "VENDEDOR" };
  let reads = 0;
  const { authorizeAdvisor } = harness("../lib/auco/draft.ts", {}, {
    "@/lib/auth": { getSessionUser: async () => user },
    "@/lib/roles": harness("../lib/roles.ts").exports,
    "@/lib/seller-auth": { getSellerSessionUser: async () => seller },
    "@/lib/solicitud-operation-access": harness("../lib/solicitud-operation-access.ts").exports,
    "@/lib/prisma": { default: { async $queryRaw(parts, ...params) {
      reads++;
      return (await db.query(parts.reduce((sql, part, i) => sql + "$" + i + part), params)).rows;
    } } },
  }).exports;
  assert.equal(await authorizeAdvisor(1), 8);
  assert.equal(await authorizeAdvisor(1, true), 8);
  assert.equal(await authorizeAdvisor(2, true), null);
  await assert.rejects(authorizeAdvisor(2), /AUCO_FORBIDDEN/);
  await assert.rejects(authorizeAdvisor(2, "true"), /AUCO_FORBIDDEN/);
  for (let id = 3; id <= 11; id++) await assert.rejects(authorizeAdvisor(id, true), /AUCO_FORBIDDEN/);
  const readsBeforeRecovery = reads;
  user = null;
  await assert.rejects(authorizeAdvisor(1), /AUCO_AUTH_REQUIRED/);
  user = baseUser;
  seller = null;
  await assert.rejects(authorizeAdvisor(1), /AUCO_SELLER_SESSION_REQUIRED/);
  for (const disabled of [{ activo: false }, { sedeAccesoActiva: false }, { aliadoAccesoActivo: false }, { rolNombre: "ANALISTA_APROBACION" }]) {
    user = { ...baseUser, ...disabled };
    await assert.rejects(authorizeAdvisor(1), /AUCO_FORBIDDEN/);
  }
  user = baseUser;
  seller = { id: 7, tipoPerfil: "ADMIN" };
  await assert.rejects(authorizeAdvisor(1), /AUCO_FORBIDDEN/);
  assert.equal(reads, readsBeforeRecovery, "Sin autenticación comercial válida no se consulta ninguna solicitud");
  seller = { id: 6, tipoPerfil: "VENDEDOR" };
  await assert.rejects(authorizeAdvisor(1), /AUCO_FORBIDDEN/);
  seller = { id: 7, tipoPerfil: "VENDEDOR" };
  assert.equal(await authorizeAdvisor(1), 8, "El mismo titular puede consultar tras recuperar su sesión");
});

function factoryWatch(replies, allowRecoveryPosts = false, recoverSession) {
  const calls = [], timers = new Map();
  let serial = 0, cleanup = [], props;
  const hook = harness("dashboard/creditos/use-auco-process.ts", {
    window: {
      setTimeout(fn, delay) { timers.set(++serial, { fn, delay }); return serial; },
      clearTimeout(id) { timers.delete(id); },
    },
    fetch: async (url, init) => {
      calls.push({ url, init });
      const reply = await replies.shift();
      if (reply instanceof Error) throw reply;
      if (reply?.httpStatus) return { ok: false, status: reply.httpStatus, json: async () => reply.body };
      return { ok: true, json: async () => reply };
    },
  }, { "@/lib/auco/summary": summaryModule });
  hook.exports.default = ({ id, watch }) => hook.exports.useAucoProcess(id, watch, recoverSession);
  function unmount() {
    cleanup.forEach(stop => stop?.());
    cleanup = [];
  }
  async function observe() {
    await settle();
    for (const { url, init } of calls) {
      assert.equal(url, "/api/creditos/borradores/71/auco");
      assert.equal(init.cache, "no-store");
      assert.equal(init.credentials, "same-origin");
      assert.equal(init.redirect, "error");
      if (allowRecoveryPosts && init.method === "POST") assert.deepEqual(JSON.parse(init.body), { action: "refresh" });
      else {
        assert.equal(init.method, "GET");
        assert.equal(init.body, undefined);
      }
    }
    return hook.render(props);
  }
  async function mount(watch = true) {
    unmount();
    props = { id: 71, watch };
    hook.render(props);
    cleanup = hook.effects.map(run => run());
    return observe();
  }
  function tick() {
    assert.equal(timers.size, 1, "debe existir un único sondeo local pendiente");
    const [id, { fn, delay }] = timers.entries().next().value;
    assert.equal(delay, 5000);
    timers.delete(id);
    fn();
    return observe();
  }
  return { calls, timers, mount, unmount, tick, observe };
}

test("el sondeo solo activa la recuperación autorizada y limita los reintentos para la misma revisión", async () => {
  for (const state of ["REVIEW", "BLOCKED"]) {
    const flagged = { ...waitingReview, state, manualRedirectPending: true };
    const monitor = factoryWatch([flagged, flagged, flagged, verifiedSignature], true);
    assert.equal((await monitor.mount()).process, flagged);
    assert.deepEqual(monitor.calls.map(call => call.init.method), ["GET", "POST"]);
    assert.equal((await monitor.tick()).process, flagged);
    assert.deepEqual(monitor.calls.map(call => call.init.method), ["GET", "POST", "GET"]);
    assert.equal((await monitor.tick()).process, verifiedSignature);
    monitor.unmount();
  }
  const inactive = factoryWatch([{ ...waitingReview, manualRedirectPending: true }]);
  await inactive.mount(false);
  assert.deepEqual(inactive.calls.map(call => call.init.method), ["GET"]);
  inactive.unmount();
});

test("el sondeo descarta una autorización obsoleta o de otro proceso y aplica solo la respuesta de su expediente", async () => {
  const flagged = { ...waitingReview, manualRedirectPending: true };
  const monitor = factoryWatch([waitingReview,
    { ...flagged, revision: flagged.revision - 1 },
    { ...flagged, processUuid: "aaaaaaaa-bbbb-cccc-dddd-000000000001" },
    { ...flagged, channel: "web" }, flagged, awaitingSignature], true);
  await monitor.mount();
  for (let i = 0; i < 3; i++) assert.equal((await monitor.tick()).process, waitingReview);
  assert.deepEqual(monitor.calls.map(call => call.init.method), Array(4).fill("GET"));
  assert.equal((await monitor.tick()).process, awaitingSignature);
  assert.deepEqual(monitor.calls.map(call => call.init.method), [...Array(5).fill("GET"), "POST"]);
  monitor.unmount();
});

test("salir del paso aborta la recuperación sin aplicar una respuesta tardía", async () => {
  let release;
  const flagged = { ...waitingReview, manualRedirectPending: true };
  const monitor = factoryWatch([flagged, new Promise(resolve => { release = resolve; })], true);
  assert.equal((await monitor.mount()).process, flagged);
  assert.deepEqual(monitor.calls.map(call => call.init.method), ["GET", "POST"]);
  assert.equal(monitor.timers.size, 0);
  monitor.unmount();
  assert.equal(monitor.calls.at(-1).init.signal.aborted, true);
  release(awaitingSignature);
  assert.equal((await monitor.observe()).process, flagged);
  assert.equal(monitor.timers.size, 0);
});

for (const intermediate of [[], [waitingReview, awaitingSignature]]) {
  test("la fábrica detecta la firma desde revisión de WhatsApp " +
    (intermediate.length ? "pasando por firma pendiente" : "directamente"), async () => {
    const monitor = factoryWatch([waitingReview, ...intermediate, verifiedSignature]);
    assert.equal((await monitor.mount()).process, waitingReview);
    for (const step of intermediate) assert.equal((await monitor.tick()).process, step);
    const result = await monitor.tick();
    assert.equal(result.waiting, false);
    assert.equal(result.process, verifiedSignature);
    assert.equal(monitor.calls.length, intermediate.length + 2);
    assert.equal(monitor.timers.size, 0);
    monitor.unmount();
  });
}

test("el sondeo de revisión no continúa fuera del paso, en web, con bloqueo ni con firma verificada", async () => {
  for (const state of [{ ...waitingReview, channel: "web" }, { ...waitingReview, state: "BLOCKED" }, verifiedSignature]) {
    const monitor = factoryWatch([state]);
    assert.equal((await monitor.mount()).process, state);
    assert.equal(monitor.calls.length, 1);
    assert.equal(monitor.timers.size, 0);
    monitor.unmount();
  }
  const monitor = factoryWatch([waitingReview, waitingReview]);
  await monitor.mount();
  assert.equal(monitor.timers.size, 1);
  await monitor.mount(false);
  assert.equal(monitor.timers.size, 0);
  assert.equal(monitor.calls[0].init.signal.aborted, true);
  monitor.unmount();
});

test("el bloqueo recuperable sigue por GET, exige una revisión más nueva y se detiene al rechazar", async () => {
  const capture = { ...chat, revision: 6 };
  const monitor = factoryWatch([recoverable, recoverable, { ...rejected, revision: 4 }, capture, awaitingSignature, verifiedSignature]);
  assert.equal((await monitor.mount()).process, recoverable);
  assert.equal((await monitor.tick()).process, recoverable);
  const stale = await monitor.tick();
  assert.equal(stale.waiting, true);
  assert.equal(stale.process, recoverable);
  assert.equal((await monitor.tick()).process, capture);
  assert.equal((await monitor.tick()).process, awaitingSignature);
  assert.equal((await monitor.tick()).process, verifiedSignature);
  assert.equal(monitor.timers.size, 0);
  monitor.unmount();
  const final = factoryWatch([waitingReview, recoverable, rejected]);
  await final.mount();
  assert.equal((await final.tick()).process, recoverable);
  const result = await final.tick();
  assert.equal(result.process, rejected);
  assert.equal(final.timers.size, 0);
  result.update(verifiedSignature);
  assert.equal((await final.observe()).process, rejected);
  final.unmount();
});

test("una falla temporal de lectura conserva la revisión y permite recuperar el folio verificado", async () => {
  const monitor = factoryWatch([waitingReview, Error("offline"), verifiedSignature]);
  await monitor.mount();
  const disconnected = await monitor.tick();
  assert.equal(disconnected.waiting, true);
  assert.equal(disconnected.process, waitingReview);
  const recovered = await monitor.tick();
  assert.equal(recovered.waiting, false);
  assert.equal(recovered.process, verifiedSignature);
  assert.equal(monitor.timers.size, 0);
  monitor.unmount();
});

test("el sondeo conserva el canal de firma por correo durante la validación y el cierre", async () => {
  const pending = { ...awaitingSignature, signatureChannel: "email" };
  const signedEmail = { ...verifiedSignature, signatureChannel: "email" };
  const monitor = factoryWatch([emailChat, pending, verifiedSignature, signedEmail]);
  assert.equal((await monitor.mount()).process, emailChat);
  assert.equal((await monitor.tick()).process, pending);
  const wrongChannel = await monitor.tick();
  assert.equal(wrongChannel.process, pending);
  assert.equal(wrongChannel.waiting, true);
  assert.equal((await monitor.tick()).process, signedEmail);
  assert.equal(monitor.timers.size, 0);
  monitor.unmount();
});

test("el canal histórico cambia a correo solo con una revisión final de Administración Central confirmada por el servidor", async () => {
  const changed = { ...verifiedSignature, signatureChannel: "email" };
  const reconciled = { ...changed, signatureChannelReconciled: true };
  assert.equal(summaryModule.isAucoSummary(reconciled), true);
  assert.equal(summaryModule.isAucoSummary({ ...awaitingSignature, signatureChannel: "email", signatureChannelReconciled: true }), false);
  assert.equal(summaryModule.isAucoSummary({ ...verifiedSignature, signatureChannelReconciled: true }), false);
  const monitor = factoryWatch([waitingReview, changed, reconciled]);
  assert.equal((await monitor.mount()).process, waitingReview);
  assert.equal((await monitor.tick()).process, waitingReview);
  assert.equal((await monitor.tick()).process, reconciled);
  assert.equal(monitor.timers.size, 0);
  monitor.unmount();

  const direct = advisor(waitingReview, [reconciled]);
  await button(direct.view(), "Consultar estado").onClick();
  assert.equal(direct.calls.length, 1);
  assert.equal(direct.calls[0].init.method, "GET");
  assert.equal(direct.updates[0].signatureChannel, "email");
  assert.equal(direct.updates[0].signatureChannelReconciled, true);
  assert.equal(direct.updates[0].signed, true);
  assert.match(JSON.stringify(direct.view()), /Firma por.*correo electrónico/);
});

test("el sondeo restaura el perfil comercial y consulta otra vez el mismo expediente por GET", async () => {
  for (const auth of [{ httpStatus: 401, body: { code: "AUTH_REQUIRED" } },
    { httpStatus: 403, body: { code: "SELLER_SESSION_REQUIRED" } }]) {
    let confirm;
    const recoveredIds = [];
    const monitor = factoryWatch([waitingReview, auth, verifiedSignature], false, id => {
      recoveredIds.push(id);
      return new Promise(resolve => { confirm = resolve; });
    });
    await monitor.mount();
    const blocked = await monitor.tick();
    assert.equal(blocked.waiting, true);
    assert.deepEqual(recoveredIds, [71]);
    assert.equal(monitor.timers.size, 0);
    blocked.update(verifiedSignature); // A previously mounted panel must not unblock the session.
    assert.equal((await monitor.observe()).waiting, true);
    confirm(true);
    const recovered = await monitor.observe();
    assert.equal(recovered.waiting, false);
    assert.equal(recovered.process, verifiedSignature);
    assert.deepEqual(monitor.calls.map(call => call.init.method), ["GET", "GET", "GET"]);
    assert.equal(monitor.timers.size, 0);
    monitor.unmount();
  }
});

test("la recuperación cancelada, el acceso denegado o un perfil aún inválido no repiten el diálogo", async () => {
  const auth = { httpStatus: 403, body: { code: "SELLER_SESSION_REQUIRED" } };
  for (const [replies, accepted, expectedPrompts, expectedGets] of [
    [[waitingReview, auth], false, 1, 2],
    [[waitingReview, auth, auth], true, 1, 3],
    [[waitingReview, { httpStatus: 403, body: { code: "AUCO_FORBIDDEN" } }], true, 0, 2],
  ]) {
    let prompts = 0;
    const monitor = factoryWatch(replies, false, async () => { prompts++; return accepted; });
    await monitor.mount();
    const stopped = await monitor.tick();
    assert.equal(stopped.waiting, true);
    assert.ok(stopped.error);
    assert.equal(stopped.process, waitingReview);
    assert.equal(prompts, expectedPrompts);
    assert.equal(monitor.calls.length, expectedGets);
    assert.equal(monitor.timers.size, 0);
    monitor.unmount();
  }
});

test("la rehidratación repite la lectura completa tras recuperar sesión o un error temporal y respeta cancelación", async () => {
  const timers = [];
  const { recoverAucoRead, AucoReadError } = harness("dashboard/creditos/use-auco-process.ts", {
    window: { setTimeout(fn) { timers.push(fn); return timers.length; }, clearTimeout() {} },
  }).exports;
  const signal = new AbortController().signal;
  let reads = 0, prompts = 0;
  const load = recoverAucoRead(async () => {
    reads++;
    if (reads === 1) throw new AucoReadError(503);
    if (reads === 2) throw new AucoReadError(403, "SELLER_SESSION_REQUIRED");
    return verifiedSignature;
  }, { signal, retryDelays: [1000, 2000], recoverSession: async () => { prompts++; return true; } });
  await settle();
  assert.equal(reads, 1);
  timers.shift()();
  assert.equal(await load, verifiedSignature);
  assert.equal(reads, 3);
  assert.equal(prompts, 1);
  const controller = new AbortController();
  let release;
  const abandoned = recoverAucoRead(() => new Promise(resolve => { release = resolve; }), { signal: controller.signal });
  controller.abort();
  release(verifiedSignature);
  await assert.rejects(abandoned, /aborted/i);
});

test("una revisión no acepta firmas desactualizadas, ajenas ni de otro canal y sigue consultando", async () => {
  const stale = [
    { ...verifiedSignature, revision: waitingReview.revision - 1 },
    { ...verifiedSignature, revision: waitingReview.revision },
    { ...verifiedSignature, processUuid: "aaaaaaaa-bbbb-cccc-dddd-000000000001" },
    { ...verifiedSignature, channel: "web" },
    { ...verifiedSignature, remission: null },
    { ...chat, state: "FACE_RESERVED", revision: 4 },
    { provider: "LEGACY" },
  ];
  const monitor = factoryWatch([waitingReview, ...stale, verifiedSignature]);
  await monitor.mount();
  for (let i = 0; i < stale.length; i++) {
    const result = await monitor.tick();
    assert.equal(result.process, waitingReview);
    assert.equal(result.waiting, true);
  }
  assert.equal((await monitor.tick()).process, verifiedSignature);
  assert.equal(monitor.timers.size, 0);
  monitor.unmount();
});

test("desmontar la fábrica aborta la consulta y descarta una respuesta tardía sin programar otra", async () => {
  let release;
  const monitor = factoryWatch([waitingReview, new Promise(resolve => { release = resolve; })]);
  await monitor.mount();
  await monitor.tick();
  assert.equal(monitor.calls.length, 2);
  assert.equal(monitor.timers.size, 0);
  monitor.unmount();
  assert.equal(monitor.calls.at(-1).init.signal.aborted, true);
  release(awaitingSignature);
  assert.equal((await monitor.observe()).process, waitingReview);
  assert.equal(monitor.timers.size, 0);
});

function advisor(initial, replies = [], registeredEmail, options = {}) {
  const calls = [], chats = [], updates = [], authorizationSaves = [];
  const timers = new Map();
  let timerId = 0;
  const props = {
    draftId: 71,
    summary: initial,
    registeredEmail,
    authorizations: options.authorizations === undefined ? {
      ...authorizationModule.createEmptyCreditAuthorizationChoices(),
      tratamientoDatos: true, centralesRiesgo: true, gestionCartera: true,
    } : options.authorizations,
    registeredPhone: "3000001234",
    onAuthorizationsChange: choices => { props.authorizations = choices; },
    prepareAuthorizations: async () => {
      authorizationSaves.push(props.authorizations);
      await options.prepareAuthorizations?.();
    },
    onChange: s => {
      updates.push(s);
      props.summary = s;
    },
  };
  const globals = {
    window: {
      setTimeout(fn, delay) { timers.set(++timerId, { fn, delay }); return timerId; },
      clearTimeout(id) { timers.delete(id); },
    },
    document: { createElement(tag) {
      assert.equal(tag, "a");
      return { click() { chats.push(this); } };
    }},
    fetch: async (url, init) => {
      calls.push({ url, init });
      if (!replies.length) throw Error("Unexpected network");
      return { ok: true, json: async () => replies.shift() };
    },
  };
  const modules = { "@/lib/auco/summary": summaryModule, "@/lib/credit-authorizations": authorizationModule };
  const provider = harness("dashboard/creditos/use-auco-process.ts", globals, modules);
  const panel = harness("dashboard/creditos/auco-draft-panel.tsx", globals, {
    ...modules, "./use-auco-process": provider.exports,
  });
  function view() {
    const child = panel.render(props);
    return typeof child.type === "function" ? child.type(child.props) : child;
  }
  function mount() {
    view();
    applyEffects();
    return () => mounted.splice(0).forEach(entry => entry.cleanup?.());
  }
  function tick() {
    assert.equal(timers.size, 1, "solo se programa una comprobación a la vez");
    const [id, { fn, delay }] = timers.entries().next().value;
    timers.delete(id);
    assert.equal(delay, 15000);
    return fn();
  }
  const mounted=[];
  function applyEffects() {
    panel.effects.forEach((effect,i)=>{
      const last=mounted[i];
      if (last && effect.deps && effect.deps.every((item,j)=>Object.is(item,last.deps[j]))) return;
      last?.cleanup?.();
      mounted[i]={deps:effect.deps,cleanup:effect()};
    });
  }
  return { calls, chats, view, updates, props, timers, mount, tick, authorizationSaves, renderEffects(){view();applyEffects();} };
}

test("el checklist del titular se guarda antes del primer acceso; WhatsApp y comunicaciones comerciales siguen independientes", async () => {
  const f = advisor(ready, [issued()], undefined, { authorizations: null });
  const checklist = () => find(f.view(), "./credit-authorization-checklist")[0];
  assert.equal(checklist().locked, false);
  assert.equal(button(f.view(), "Generar QR").disabled, true);
  assert.equal(button(f.view(), "Enviar por WhatsApp").disabled, true);
  await button(f.view(), "Generar QR").onClick();
  assert.equal(f.calls.length, 0);
  assert.equal(f.authorizationSaves.length, 0);

  checklist().onChange({
    ...authorizationModule.createEmptyCreditAuthorizationChoices(),
    tratamientoDatos: true,
    centralesRiesgo: true,
    gestionCartera: true,
  });
  assert.equal(button(f.view(), "Generar QR").disabled, false);
  assert.equal(button(f.view(), "Enviar por WhatsApp").disabled, false);
  await button(f.view(), "Generar QR").onClick();
  assert.equal(f.authorizationSaves.length, 1);
  assert.equal(f.authorizationSaves[0].whatsappCredito, false);
  assert.equal(f.authorizationSaves[0].comunicacionesComerciales, false);
  assert.equal(f.calls.length, 1);
  assert.equal(checklist().locked, true);
});

test("un fallo al guardar el checklist no genera accesos ni consume el envío de AUCO", async () => {
  const f = advisor(ready, [], undefined, {
    prepareAuthorizations: async () => { throw Error("conflicto de borrador"); },
  });
  button(f.view(), "Enviar por WhatsApp").onClick();
  await confirm(f.view()).onConfirm();
  assert.equal(f.authorizationSaves.length, 1);
  assert.equal(f.calls.length, 0);
  assert.match(JSON.stringify(f.view()), /No se pudieron guardar las autorizaciones/);
  assert.equal(button(f.view(), "Enviar por WhatsApp").disabled, false);
});

test("el asesor genera un solo QR web sin exponer el enlace ni enviar datos de acceso al borrador", async () => {
  const { view, calls, chats, updates, props } = advisor(ready, [issued()]);
  const trigger = button(view(), "Generar QR");
  assert.equal(trigger.variant, "secondary");
  assert.equal(calls.length, 0);
  await Promise.all([trigger.onClick(), trigger.onClick()]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/creditos/borradores/71/auco");
  assert.deepEqual(JSON.parse(calls[0].init.body), { action: "share" });
  assert.equal(calls[0].init.redirect, "error");
  assert.equal(chats.length, 0);
  assert.equal(updates.length, 1);
  assert.doesNotMatch(JSON.stringify(updates), /mobilePhone|mobileLink|"qr"|expiresAt/);
  assert.doesNotMatch(JSON.stringify(view()), /573000000000|movil#/);
  assert.ok(find(view(), "next/image").some(i => i.src === issued().qr));
  assert.equal(button(view(), "Enviar por WhatsApp"), undefined);
  assert.equal(find(view(), "a").length, 0);
  assert.equal(chats.length, 0);
  props.summary = { ...ready, revision: 2, state: "FACE_PENDING", mobileActive: true };
  assert.ok(!find(view(), "next/image").some(i => i.src === issued().qr));
  assert.equal(button(view(), "Abrir WhatsApp"), undefined);
});

// These tests exercise the advisor component with simulated AUCO responses,
// no customer information and no outbound requests. They cannot verify message delivery.
test("WhatsApp requiere confirmar el destino y la autorización, sin abrir chats externos ni pedir códigos", async () => {
  const { view, calls, chats, updates } = advisor(ready, [chat]);
  const primary = button(view(), "Enviar por WhatsApp");
  assert.equal(primary.variant, "primary");
  primary.onClick();
  const dialog = confirm(view());
  assert.match(dialog.title, /1234/);
  assert.match(dialog.description, /autoriza el contacto por WhatsApp y la validación facial/);
  assert.match(dialog.description, /mismo chat/);
  assert.equal(find(view(), "input").find(item => item.value === "registered").checked, true);
  assert.equal(find(view(), "Input").length, 0);
  assert.ok(!JSON.stringify(view()).includes(destinationProof));
  assert.equal(calls.length, 0);
  dialog.onCancel();
  assert.equal(confirm(view()), undefined);
  assert.equal(calls.length, 0);
  primary.onClick();
  const send = confirm(view()).onConfirm;
  await Promise.all([send(), send()]);
  await send();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/creditos/borradores/71/auco");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.credentials, "same-origin");
  assert.equal(calls[0].init.redirect, "error");
  assert.deepEqual(JSON.parse(calls[0].init.body), { action: "whatsapp", destinationProof });
  assert.equal(updates[0].channel, "whatsapp");
  assert.equal(chats.length, 0);
  assert.equal(find(view(), "a").length, 0);
  assert.equal(find(view(), "input").length, 0);
  assert.equal(button(view(), "Enviar por WhatsApp"), undefined);
  assert.equal(button(view(), "Generar QR"), undefined);
  assert.match(JSON.stringify(view()), /chat oficial de AUCO/);
  assert.doesNotMatch(JSON.stringify([view(), updates]), /mobilePhone|mobileLink|movil#|wa\.me|data:image/);
  assert.ok(!JSON.stringify([view(), updates, chats, calls[0].url, calls[0].init.headers]).includes(destinationProof));
});

test("el envío inicial a otro WhatsApp exige número colombiano y autorización del mismo cliente", async () => {
  const alternatePhone = "3120005678";
  const { view, calls, updates } = advisor(ready, [{ ...chat, phoneSuffix: "5678" }]);
  button(view(), "Enviar por WhatsApp").onClick();
  find(view(), "input").find(item => item.value === "alternate").onChange();
  assert.equal(confirm(view()).confirmDisabled, true);
  assert.match(JSON.stringify(view()), /El número de la venta no cambia/);
  for (const value of ["312000567", "31200056789", "2120005678", "+573120005678", "312 0005678"]) {
    find(view(), "Input")[0].onChange({ currentTarget: { value } });
    assert.equal(confirm(view()).confirmDisabled, true);
    assert.equal(find(view(), "input").find(item => item.type === "checkbox").disabled, true);
    await confirm(view()).onConfirm();
  }
  find(view(), "Input")[0].onChange({ currentTarget: { value: alternatePhone } });
  assert.equal(confirm(view()).confirmDisabled, true);
  assert.match(JSON.stringify(view()), /validación facial, la firma y el código de verificación/);
  find(view(), "input").find(item => item.type === "checkbox").onChange({ currentTarget: { checked: true } });
  assert.equal(confirm(view()).confirmDisabled, false);
  const stale = confirm(view()).onConfirm;
  find(view(), "Input")[0].onChange({ currentTarget: { value: "3120008765" } });
  assert.equal(confirm(view()).confirmDisabled, true);
  await stale();
  await confirm(view()).onConfirm();
  assert.equal(calls.length, 0);
  find(view(), "Input")[0].onChange({ currentTarget: { value: alternatePhone } });
  find(view(), "input").find(item => item.type === "checkbox").onChange({ currentTarget: { checked: true } });
  const send = confirm(view()).onConfirm;
  await Promise.all([send(), send()]);
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    action: "whatsapp", destinationProof, alternatePhone, sameCustomer: true,
  });
  assert.equal(updates[0].phoneSuffix, "5678");
  assert.doesNotMatch(JSON.stringify([view(), updates]), /3120005678|sameCustomer|alternatePhone/);
  assert.equal(button(view(), "Enviar por WhatsApp"), undefined);
});

test("el canal de firma se elige antes de enviar la validación, con WhatsApp por defecto", async () => {
  const normal = advisor(emailReady, [chat], signatureEmail);
  button(normal.view(), "Enviar por WhatsApp").onClick();
  assert.equal(find(normal.view(), "input").find(item => item.name === "auco-signature-channel" && item.value === "whatsapp").checked, true);
  assert.equal(confirm(normal.view()).confirmDisabled, false);
  await confirm(normal.view()).onConfirm();
  assert.deepEqual(JSON.parse(normal.calls[0].init.body), { action: "whatsapp", destinationProof });

  const { view, calls, updates } = advisor(emailReady, [emailChat], signatureEmail);
  button(view(), "Enviar por WhatsApp").onClick();
  find(view(), "input").find(item => item.name === "auco-signature-channel" && item.value === "email").onChange();
  assert.equal(confirm(view()).confirmDisabled, true);
  assert.match(JSON.stringify(view()), /cliente@demo\.local/);
  assert.match(JSON.stringify(view()), /primero la validación facial por WhatsApp/);
  const checkbox = find(view(), "input").find(item => item.type === "checkbox");
  checkbox.onChange({ currentTarget: { checked: true } });
  assert.equal(confirm(view()).confirmDisabled, false);
  const send = confirm(view()).onConfirm;
  await Promise.all([send(), send()]);
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].init.body), { action: "whatsapp", destinationProof, signatureChannel: "email",
    sameEmailCustomer: true, signatureEmail, emailSignatureProof });
  assert.equal(updates[0].channel, "whatsapp");
  assert.equal(updates[0].signatureChannel, "email");
  assert.match(JSON.stringify(view()), /Firma por.*correo electrónico/);
  assert.match(JSON.stringify(view()), /validación facial desde el mensaje de AUCO.*correo electrónico/);
  assert.doesNotMatch(JSON.stringify([view(), updates]), /cliente@demo\.local|emailSignatureProof|sameEmailCustomer/);
  assert.equal(button(view(), "Enviar por WhatsApp"), undefined);
});

test("el correo registrado requiere la oferta vigente, y el servidor debe conservar el canal seleccionado", async () => {
  for (const initial of [{ ...emailReady, emailSignatureProof: "invalid" }, { ...emailReady, signatureEmailMasked: "x***@demo.local" },
    { ...emailReady, emailSignatureAvailable: false }]) {
    const invalid = advisor(initial, [], signatureEmail);
    button(invalid.view(), "Enviar por WhatsApp")?.onClick();
    assert.equal(find(invalid.view(), "input").find(item => item.name === "auco-signature-channel"), undefined);
    assert.equal(invalid.calls.length, 0);
  }

  const changed = advisor(emailReady, [], signatureEmail);
  button(changed.view(), "Enviar por WhatsApp").onClick();
  find(changed.view(), "input").find(item => item.name === "auco-signature-channel" && item.value === "email").onChange();
  find(changed.view(), "input").find(item => item.type === "checkbox").onChange({ currentTarget: { checked: true } });
  const stale = confirm(changed.view()).onConfirm;
  changed.props.summary = { ...emailReady, emailSignatureProof: "ef01".repeat(16) };
  const stop = changed.mount();
  assert.equal(confirm(changed.view()), undefined);
  await stale();
  assert.equal(changed.calls.length, 0);
  stop();

  const mismatch = advisor(emailReady, [chat], signatureEmail);
  button(mismatch.view(), "Enviar por WhatsApp").onClick();
  find(mismatch.view(), "input").find(item => item.name === "auco-signature-channel" && item.value === "email").onChange();
  find(mismatch.view(), "input").find(item => item.type === "checkbox").onChange({ currentTarget: { checked: true } });
  await confirm(mismatch.view()).onConfirm();
  assert.equal(mismatch.calls.length, 1);
  assert.equal(mismatch.updates.length, 0);
  assert.ok(find(mismatch.view(), "p").some(item => item.role === "alert"));
  assert.equal(button(mismatch.view(), "Enviar por WhatsApp"), undefined);
});

test("un cambio de oferta de firma por correo durante el guardado del checklist impide despachar", async () => {
  let releaseSave;
  const f = advisor(emailReady, [], signatureEmail, {
    prepareAuthorizations: () => new Promise(resolve => { releaseSave = resolve; }),
  });
  button(f.view(), "Enviar por WhatsApp").onClick();
  find(f.view(), "input").find(item => item.name === "auco-signature-channel" && item.value === "email").onChange();
  find(f.view(), "input").find(item => item.type === "checkbox").onChange({ currentTarget: { checked: true } });
  const send = confirm(f.view()).onConfirm();
  assert.equal(f.authorizationSaves.length, 1);
  assert.equal(f.calls.length, 0);
  f.props.summary = { ...emailReady, emailSignatureProof: "ef01".repeat(16) };
  f.renderEffects();
  releaseSave();
  await send;
  assert.equal(f.calls.length, 0);
  assert.match(JSON.stringify(f.view()), /La solicitud cambió/);
  assert.equal(button(f.view(), "Enviar por WhatsApp").disabled, false);
});

test("una validación a otro WhatsApp y firma por correo requieren las dos autorizaciones", async () => {
  const alternatePhone = "3120005678";
  const { view, calls, updates } = advisor(emailReady, [{ ...emailChat, phoneSuffix: "5678" }], signatureEmail);
  button(view(), "Enviar por WhatsApp").onClick();
  find(view(), "input").find(item => item.name === "auco-signature-channel" && item.value === "email").onChange();
  find(view(), "input").find(item => item.name === "auco-initial-destination" && item.value === "alternate").onChange();
  find(view(), "Input")[0].onChange({ currentTarget: { value: alternatePhone } });
  const checkboxes = () => find(view(), "input").filter(item => item.type === "checkbox");
  assert.equal(checkboxes().length, 2);
  assert.equal(confirm(view()).confirmDisabled, true);
  checkboxes()[0].onChange({ currentTarget: { checked: true } });
  assert.equal(confirm(view()).confirmDisabled, true);
  checkboxes()[1].onChange({ currentTarget: { checked: true } });
  assert.equal(confirm(view()).confirmDisabled, false);
  await confirm(view()).onConfirm();
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].init.body), { action: "whatsapp", destinationProof, alternatePhone, sameCustomer: true,
    signatureChannel: "email", signatureEmail, emailSignatureProof, sameEmailCustomer: true });
  assert.equal(updates[0].phoneSuffix, "5678");
  assert.equal(updates[0].signatureChannel, "email");
});

test("cambiar de opción o cancelar invalida la confirmación previa y nunca envía al destino anterior", async () => {
  const { view, calls } = advisor(ready, [chat]);
  button(view(), "Enviar por WhatsApp").onClick();
  find(view(), "input").find(item => item.value === "alternate").onChange();
  find(view(), "Input")[0].onChange({ currentTarget: { value: "3120005678" } });
  find(view(), "input").find(item => item.type === "checkbox").onChange({ currentTarget: { checked: true } });
  const staleAlternate = confirm(view()).onConfirm;
  find(view(), "input").find(item => item.value === "registered").onChange();
  await staleAlternate();
  assert.equal(find(view(), "Input").length, 0);
  const staleRegistered = confirm(view()).onConfirm;
  confirm(view()).onCancel();
  await staleRegistered();
  assert.equal(calls.length, 0);
  button(view(), "Enviar por WhatsApp").onClick();
  assert.equal(find(view(), "input").find(item => item.value === "registered").checked, true);
  await confirm(view()).onConfirm();
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].init.body), { action: "whatsapp", destinationProof });
});

test("una respuesta a otro destino no confirma el envío ni habilita volver a consumir", async () => {
  const { view, calls, updates } = advisor(ready, [chat]);
  button(view(), "Enviar por WhatsApp").onClick();
  find(view(), "input").find(item => item.value === "alternate").onChange();
  find(view(), "Input")[0].onChange({ currentTarget: { value: "3120005678" } });
  find(view(), "input").find(item => item.type === "checkbox").onChange({ currentTarget: { checked: true } });
  await confirm(view()).onConfirm();
  assert.equal(calls.length, 1);
  assert.equal(updates.length, 0);
  assert.ok(find(view(), "p").some(item => item.role === "alert"));
  assert.equal(button(view(), "Enviar por WhatsApp"), undefined);
  assert.ok(button(view(), "Actualizar estado"));
});

test("WhatsApp invalida una confirmación si el número cambia en otra pestaña aunque conserve los cuatro últimos dígitos", async () => {
  for (const invalid of [undefined, null, "", "a".repeat(63), "b".repeat(65), "A".repeat(64), "g".repeat(64), [destinationProof]]) {
    const f = advisor({ ...ready, destinationProof: invalid });
    assert.equal(button(f.view(), "Enviar por WhatsApp"), undefined);
    assert.equal(f.calls.length, 0);
  }
  const f = advisor(ready, [chat]);
  button(f.view(), "Enviar por WhatsApp").onClick();
  const stale = confirm(f.view()).onConfirm;
  const replacement = "ef01".repeat(16);
  f.props.summary = { ...ready, destinationProof: replacement };
  const stop = f.mount();
  assert.equal(confirm(f.view()), undefined);
  await stale();
  assert.equal(f.calls.length, 0);
  button(f.view(), "Enviar por WhatsApp").onClick();
  await confirm(f.view()).onConfirm();
  assert.equal(f.calls.length, 1);
  assert.deepEqual(JSON.parse(f.calls[0].init.body), { action: "whatsapp", destinationProof: replacement });
  assert.equal(f.calls[0].url, "/api/creditos/borradores/71/auco");
  stop();
});

test("el seguimiento por WhatsApp concilia sin solapar peticiones, repetir envíos ni crear una firma desde el navegador", async () => {
  const face = { ...chat, state: "FACE_APPROVED", revision: 2, identityApproved: true };
  const signature = { ...face, state: "SIGN_PENDING", revision: 3 };
  const complete = { ...signature, state: "SIGNED", revision: 4, signed: true,
    financialTermsChecksum: "a".repeat(64), remission: {} };
  const { mount, tick, timers, view, calls, updates } = advisor(chat, [face, signature, complete]);
  const stop = mount();
  const refresh = button(view(), "Actualizar estado").onClick;
  const first = tick();
  assert.equal(timers.size, 0, "no hay un segundo temporizador mientras espera la respuesta");
  await Promise.all([first, refresh()]);
  assert.equal(calls.length, 1);
  assert.match(JSON.stringify(view()), /mismo chat/);
  stop();
  assert.equal(timers.size, 0);
  const stopFace = mount();
  await tick();
  assert.match(JSON.stringify(view()), /revisar y firmar/);
  stopFace();
  const stopSign = mount();
  await button(view(), "Actualizar estado").onClick();
  stopSign();
  const stopComplete = mount();
  assert.equal(timers.size, 0);
  assert.equal(find(view(), "a")[0].href, "/api/creditos/borradores/71/auco?pdf=1");
  assert.equal(find(view(), "Button").length, 0);
  assert.deepEqual(updates.map(s => s.state), ["FACE_APPROVED", "SIGN_PENDING", "SIGNED"]);
  assert.deepEqual(calls.map(c => JSON.parse(c.init.body)), Array(3).fill({ action: "refresh" }));
  stopComplete();
});

test("un error ambiguo, un destino cambiado o una respuesta de otro canal no habilitan reenvíos", async () => {
  const changed = advisor(ready);
  button(changed.view(), "Enviar por WhatsApp").onClick();
  changed.props.summary = { ...ready, phoneSuffix: "4321" };
  assert.equal(confirm(changed.view()), undefined);
  assert.equal(changed.calls.length, 0);
  for (const replies of [[], [issued()], [{ ...chat, mobileLink: phoneLink }], [{ ...chat, qr: issued().qr }],
    [{ ...chat, revision: 0 }], [{ ...chat, processUuid: "12345678-aaaa-bbbb-cccc-000000000000" }]]) {
    const { calls, view, updates } = advisor(ready, replies);
    button(view(), "Enviar por WhatsApp").onClick();
    const send = confirm(view()).onConfirm;
    await send();
    await send();
    assert.equal(calls.length, 1);
    assert.equal(updates.length, 0);
    assert.equal(button(view(), "Enviar por WhatsApp"), undefined);
    assert.equal(button(view(), "Generar QR"), undefined);
    assert.ok(button(view(), "Actualizar estado"));
    assert.ok(find(view(), "p").some(p => p.role === "alert"));
    assert.doesNotMatch(JSON.stringify(view()), /movil#|data:image/);
  }
});

test("revisión del PDF conserva el hecho biométrico, sin habilitar envío o entrega", () => {
  const sample={...waitingReview,identityRecorded:true,folio:"FOLIO-PRUEBA",pdfReview:"DOWNLOAD"};
  const {view,calls}=advisor(sample);
  assert.match(JSON.stringify(view()), /Validación registrada.*Revisar.*verifique el PDF/);
  assert.equal(button(view(),"Enviar por WhatsApp"),undefined);
  assert.equal(calls.length,0);
  for(const patch of [{identityRejected:true},{folio:undefined},{signed:true},{pdfReview:"OTHER"}]){
    assert.equal(summaryModule.isAucoSummary({...sample,...patch}),false);
  }
});

test("las lecturas intermedias del mismo proceso conservan el reloj del proveedor y usan la última revisión",async()=>{
  const item=advisor(chat,[verifiedSignature]);
  const stop=item.mount();
  const scheduled=[...item.timers.keys()];
  item.props.summary={...awaitingSignature};
  item.renderEffects();
  assert.deepEqual([...item.timers.keys()],scheduled);
  await item.tick();
  assert.equal(item.calls.length,1);
  assert.deepEqual(JSON.parse(item.calls[0].init.body),{action:"refresh"});
  assert.equal(item.updates.at(-1).signed,true);
  stop();
});

test("la disponibilidad por canal y la vigencia del proceso limitan las acciones", () => {
  for (const change of [{ whatsappAvailable: false }, { phoneSuffix: undefined }, { phoneSuffix: "1234567890" },
    { whatsappAvailable: "true" }, { state: "FACE_PENDING" }, { mobileActive: true }, { ticketActive: true }]) {
    assert.equal(button(advisor({ ...ready, ...change }).view(), "Enviar por WhatsApp"), undefined);
  }
  for (const change of [{ qrAvailable: false }, { qrAvailable: undefined }, { qrAvailable: "true" },
    { channel: "whatsapp", state: "FACE_PENDING" }]) {
    assert.equal(button(advisor({ ...ready, ...change }).view(), "Generar QR"), undefined);
  }
  for (const state of ["BLOCKED", "REVIEW"]) {
    const { mount, timers, view } = advisor({ ...chat, state });
    const stop = mount();
    assert.equal(timers.size, 0);
    assert.equal(find(view(), "Button").length, state === "REVIEW" ? 1 : 0);
    assert.equal(Boolean(button(view(), "Consultar estado")), state === "REVIEW");
    stop();
  }
  assert.equal(button(advisor({ ...ready, state: "REVIEW", channel: "web" }).view(), "Consultar estado"), undefined);
});

test("la fábrica deja consultar un bloqueo recuperable y distingue el rechazo sin pedir otro envío", async () => {
  const { calls, updates, timers, view, mount } = advisor(chat, [recoverable, recoverable, rejected]);
  await button(view(), "Actualizar estado").onClick();
  assert.equal(updates[0].canResume, true);
  const stop = mount();
  assert.equal(timers.size, 0);
  assert.match(JSON.stringify(view()), /Gestionar firma/);
  await button(view(), "Consultar estado").onClick();
  assert.match(JSON.stringify(view()), /sigue en revisión/);
  await button(view(), "Consultar estado").onClick();
  assert.deepEqual(calls.map(c => c.init.method), ["POST", "GET", "GET"]);
  assert.equal(updates.at(-1).identityRejected, true);
  assert.equal(find(view(), "Button").length, 0);
  assert.equal(find(view(), "a").length, 0);
  assert.match(JSON.stringify(view()), /Solicitud rechazada.*Rechazada.*No enviada.*AUCO invalidó la identidad/);
  assert.doesNotMatch(JSON.stringify(view()), /Revisar|Gestionar firma|Enviar por WhatsApp|código personal/);
  stop();
});

test("consultar una revisión solo lee el estado local y reanuda el seguimiento si el analista habilitó el folio", async () => {
  const review = { ...chat, state: "REVIEW", revision: 3 };
  const pending = { ...review, state: "SIGN_PENDING", revision: 6, identityApproved: true };
  const { calls, updates, timers, mount, view } = advisor(review, [review, pending]);
  const stop = mount();
  assert.equal(timers.size, 0);
  assert.equal(calls.length, 0);
  assert.match(JSON.stringify(view()), /analista.*Gestionar firma.*No repitas/);
  assert.match(JSON.stringify(view()), /El estado se actualizará automáticamente/);
  const consult = button(view(), "Consultar estado").onClick;
  const first = consult();
  assert.equal(button(view(), "Consultando…").disabled, true);
  await Promise.all([first, consult()]);
  assert.equal(calls.length, 1);
  assert.equal(updates.length, 0);
  assert.match(JSON.stringify(view()), /sigue en revisión/);
  assert.equal(timers.size, 0);
  await consult();
  await consult();
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.url, "/api/creditos/borradores/71/auco");
    assert.equal(call.init.method, "GET");
    assert.equal(call.init.cache, "no-store");
    assert.equal(call.init.credentials, "same-origin");
    assert.equal(call.init.redirect, "error");
    assert.equal(call.init.body, undefined);
  }
  assert.deepEqual(updates.map(item => item.state), ["SIGN_PENDING"]);
  assert.equal(button(view(), "Consultar estado"), undefined);
  assert.ok(button(view(), "Actualizar estado"));
  assert.match(JSON.stringify(view()), /revisar y firmar/);
  stop();
  const stopTracking = mount();
  assert.equal(timers.size, 1);
  stopTracking();
});

test("una consulta fallida, obsoleta o de otro proceso no reactiva el envío ni cambia el expediente", async () => {
  const review = { ...chat, state: "REVIEW", revision: 3 };
  const pending = { ...review, state: "SIGN_PENDING", revision: 6, identityApproved: true };
  for (const replies of [[], [{ provider: "LEGACY" }], [{ ...pending, revision: 2 }], [{ ...pending, revision: 3 }],
    [{ ...pending, channel: "web" }], [{ ...pending, processUuid: "22222222-2222-4222-8222-222222222222" }],
    [{ ...ready, revision: 8 }], [{ ...chat, revision: 4, state: "FACE_RESERVED" }], [{ ...pending, identityApproved: false }]]) {
    const { calls, updates, timers, mount, view } = advisor(review, replies);
    const stop = mount();
    await button(view(), "Consultar estado").onClick();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].init.method, "GET");
    assert.equal(updates.length, 0);
    assert.equal(timers.size, 0);
    assert.equal(find(view(), "Button").length, 1);
    assert.equal(button(view(), "Consultar estado").disabled, false);
    assert.ok(find(view(), "p").some(p => p.role === "alert"));
    stop();
  }
  const closed = advisor(review, [pending]);
  const stop = closed.mount();
  const read = button(closed.view(), "Consultar estado").onClick();
  stop();
  await read;
  assert.equal(closed.updates.length, 0);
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
    await button(view(), "Generar QR").onClick();
    assert.equal(button(view(), "Abrir WhatsApp"), undefined);
    assert.equal(chats.length, 0);
    assert.ok(find(view(), "p").some(p => p.role === "alert"));
  }
  for (const state of ["BLOCKED", "REVIEW", "FACE_RESERVED", "SIGN_RESERVED", "SIGN_PENDING"]) {
    const { view } = advisor({ ...ready, state, verifying: state === "SIGN_PENDING", identityApproved: state.startsWith("SIGN_") });
    assert.equal(button(view(), "Generar QR"), undefined);
    assert.equal(button(view(), "Enviar por WhatsApp"), undefined);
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
