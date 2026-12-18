import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";

const actor = { key: "admin:1", name: "Central", central: true };
const chat = { id: "00000000-0000-4000-8000-000000000001", name: "Contacto A", phone: "+573001234567", channel: "whatsapp", externalId: "legacy", status: "open", version: 4, tags: [] };
const other = { ...chat, id: "00000000-0000-4000-8000-000000000002", name: "Contacto B" };
const inbox = { actor, schemaReady: true, conversations: [chat, other], total: 2, pageSize: 40, team: [], quickReplies: [], metrics: {}, integration: { configured: true, canSync: true, canSend: true } };
const detail = { conversation: chat, permissions: { canSend: true, manage: true }, messaging: { canReply: true, windowExpiresAt: "2099-01-01T00:00:00Z", reason: null }, customer: {}, notes: [], tasks: [], messages: [] };
const outbound = { id: "00000000-0000-4000-8000-000000000003", text: "Respuesta", direction: "outbound", sentAt: "2026-10-30T15:00:00Z", author: "Analista" };
const jsx = (type, props, key) => ({ type, props: props || {}, key });
function nodes(tree) { return Array.isArray(tree) ? tree.flatMap(nodes) : tree && typeof tree === "object" ? [tree, ...nodes(tree.props?.children)] : []; }
function text(tree) { return Array.isArray(tree) ? tree.map(text).join("") : tree && typeof tree === "object" ? text(tree.props?.children) : typeof tree === "string" ? tree : ""; }

const activeTypes = fixture => {
  const workspace = nodes(fixture.all().find(node => node.type === "section" && node.props["data-attention"] === "workspace" && !node.props.hidden));
  return workspace.find(node => node.props["data-attention"] === "type-filters") || workspace.find(node => node.type?.name?.endsWith("attention-work-queues") && node.props.active)?.props.navigation;
};
const chooseType = (fixture, label) => nodes(activeTypes(fixture)).find(node => node.type === "button" && text(node) === label).props.onClick();

test("los tres tipos usan bandejas separadas y conservan el borrador al volver a Clientes", async () => {
  const f = mount(); await f.ready(); await f.select(); await f.change({ text: "Mensaje que sigo preparando" });
  assert.deepEqual(nodes(activeTypes(f)).filter(node => node.type === "button").map(text), ["Clientes", "Enrolamientos", "Aprobaciones"]);
  assert.equal(new URL(f.requests[0].url, "https://finserpay.test").searchParams.get("collection"), "clients");
  assert.equal(f.all().find(node => node.type?.name === "AttentionWorkFilters").props.showClientTag, false);
  chooseType(f, "Enrolamientos"); await f.flush();
  const queues = () => f.all().filter(node => node.type?.name?.endsWith("attention-work-queues"));
  assert.equal(queues().find(node => node.props.kind === "enrollment").props.active, true);
  assert.equal(queues()[0].props.embedded, true);
  chooseType(f, "Aprobaciones"); await f.flush();
  assert.equal(queues().length, 2, "se conserva montada la bandeja anterior para sus borradores");
  assert.equal(queues().find(node => node.props.kind === "enrollment").props.active, false);
  assert.equal(queues().find(node => node.props.kind === "welcome").props.active, true);
  chooseType(f, "Clientes"); await f.flush();
  assert.equal(f.composer().props.draft.text, "Mensaje que sigo preparando");
  assert.ok(queues().every(node => node.props.active === false));
  assert.equal(f.requests.filter(request => request.init.method === "POST").length, 0);
  f.unmount();
});

test("una gestión de solicitud pendiente bloquea el cambio de tipo hasta resolver el intento", async () => {
  const f = mount(); await f.ready(); chooseType(f, "Enrolamientos"); await f.flush();
  const queue = f.all().find(node => node.type?.name?.endsWith("attention-work-queues"));
  queue.props.onBusyChange(true); await f.flush();
  assert.ok(nodes(activeTypes(f)).filter(node => node.type === "button").every(node => node.props.disabled));
  chooseType(f, "Aprobaciones"); await f.flush();
  assert.equal(f.all().filter(node => node.type?.name?.endsWith("attention-work-queues")).length, 1);
  queue.props.onBusyChange(false); await f.flush(); chooseType(f, "Aprobaciones"); await f.flush();
  assert.equal(f.all().find(node => node.type?.name?.endsWith("attention-work-queues") && node.props.kind === "welcome").props.active, true);
  f.unmount();
});

// Execute the real UI with deterministic React lifecycle and an inert transport.
// Deliberately allow responses after abort to cover navigation and late replies.
function mount(options = {}) {
  let cursor = 0, dirty = false, effects = [], tree, timerId = 0, now = 0, uuid = 10;
  const slots = [], timers = new Map(), requests = [], objectUrls = [], revokedUrls = [], mediaElements = [], observers = [];
  const epoch = Date.now();
  class ClockDate extends Date { constructor(...args) { super(...(args.length ? args : [epoch + now])); } static now() { return epoch + now; } }
  const changed = (a, b) => !a || !b || a.length !== b.length || b.some((v, i) => !Object.is(v, a[i]));
  const schedule = (fn, delay, interval = 0) => { const id = ++timerId; timers.set(id, { fn, at: now + delay, interval }); return id; };
  const react = {
    useState(initial) { const n = cursor++; slots[n] ??= { value: typeof initial === "function" ? initial() : initial }; return [slots[n].value, value => { slots[n].value = typeof value === "function" ? value(slots[n].value) : value; dirty = true; }]; },
    useRef(value) { const n = cursor++; slots[n] ??= { current: value }; return slots[n]; },
    useMemo(fn, deps) { const n = cursor++; if (!slots[n] || changed(slots[n].deps, deps)) slots[n] = { value: fn(), deps }; return slots[n].value; },
    useCallback(fn, deps) { const n = cursor++; if (!slots[n] || changed(slots[n].deps, deps)) slots[n] = { fn, deps }; return slots[n].fn; },
    useEffect(effect, deps) { const n = cursor++; if (!slots[n] || changed(slots[n].deps, deps)) effects.push(() => { slots[n]?.cleanup?.(); slots[n] = { deps, cleanup: effect() }; }); },
  };
  const component = name => Object.defineProperty(() => null, "name", { value: name });
  const source = readFileSync(new URL("../app/dashboard/atencion/attention-console.tsx", import.meta.url), "utf8") + "\nexport const testUi = { privateMediaUrl, replyValidation, replyWindowOpen, MessageContent, MediaImage, MessageDelivery, FinancialPanel, CustomerBadge, ConversationLabels, isReservedTag, ReplyComposer, ChatDropSurface, ReplyAudioPreview, AttentionMessageQuote, SendingReplyBubble };";
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } });
  const loaded = { exports: {} };
  const sources = [], events = new Map();
  const environment = { visibilityState: "visible", onLine: true };
  const eventTarget = target => ({ addEventListener(name, fn) { events.set(`${target}:${name}`, fn); }, removeEventListener(name) { events.delete(`${target}:${name}`); } });
  class FakeEventSource {
    constructor(url) { this.url = url; this.events = new Map(); this.closed = false; sources.push(this); }
    addEventListener(name, fn) { this.events.set(name, fn); }
    close() { this.closed = true; }
    emit(name, data = {}) { this.events.get(name)?.({ data: JSON.stringify(data) }); }
  }
  class FakeIntersectionObserver {
    constructor(callback, init) { this.callback = callback; this.root = init.root; this.threshold = init.threshold; observers.push(this); }
    observe(target) { this.target = target; }
    disconnect() { this.target = null; }
    emit(ratio) { if (this.target) this.callback([{ isIntersecting: ratio > 0, intersectionRatio: ratio }]); }
  }

  runInNewContext(outputText, {
    module: loaded, exports: loaded.exports, FormData, File, AbortController, URLSearchParams, Date: ClockDate, Intl: options.intl || Intl,
    URL: { createObjectURL(file) { const value = `blob:synthetic-${objectUrls.length + 1}`; objectUrls.push({ file, value }); return value; }, revokeObjectURL(value) { revokedUrls.push(value); } },
    document: { get visibilityState() { return environment.visibilityState; }, getElementById: id => options.messageTargets?.[id] || null, querySelector: selector => selector === "dialog[open]" && options.openDialog ? {} : null, ...eventTarget("document") }, navigator: { get onLine() { return environment.onLine; } }, window: eventTarget("window"),
    ...(options.sse ? { EventSource: FakeEventSource } : {}),
    ...(options.previewRoot ? { IntersectionObserver: FakeIntersectionObserver } : {}),
    crypto: { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` }, sessionStorage: { getItem: () => null, removeItem() {}, setItem() {} },
    setTimeout: (fn, delay) => schedule(fn, delay), clearTimeout: id => timers.delete(id), setInterval: (fn, delay) => schedule(fn, delay, delay), clearInterval: id => timers.delete(id),
    requestAnimationFrame: fn => schedule(fn, 0), cancelAnimationFrame: id => timers.delete(id),
    fetch: (url, init) => new Promise((resolve, reject) => requests.push({ url, init, done: false,
      respond(body, status = 200, { headers, blob } = {}) { this.done = true; resolve({ ok: status >= 200 && status < 300, status, headers: new Headers(headers), json: async () => body, blob: async () => blob }); },
      fail() { this.done = true; reject(new Error("Conexión interrumpida")); },
    })),
    require(name) {
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "fragment" };
      if (name === "lucide-react" || name === "@/app/_components/finser-ui") return new Proxy({}, { get: (_, key) => component(String(key)) });
      if (name === "./attention-operational") return new Proxy({}, { get: (_, key) => component(String(key)) });
      if (name === "./attention-quick-reply-shortcuts") return { useAttentionQuickReplyShortcuts: () => ({ onKeyDown: event => { if (options.slashConsumes) event.preventDefault(); return Boolean(options.slashConsumes); }, onCaretChange() {}, menu: null, popupProps: {} }) };
      if (name.endsWith(".css")) return { default: new Proxy({}, { get: (_, key) => String(key) }) };
      return { default: component(name) };
    },
  });
  function render() {
    cursor = 0; effects = []; dirty = false; tree = options.component ? loaded.exports.testUi[options.component](options.props) : loaded.exports.default({ actor: options.actor || actor });
    if (options.previewRoot && options.component === "MediaImage") {
      const anchor = nodes(tree).find(node => node.type === "div" && node.props.ref);
      anchor.props.ref.current ??= { closest: selector => selector === '[data-attention="messages"]' ? options.previewRoot : null };
    }
    if (options.mediaRefs) for (const node of nodes(tree)) if (["img", "video", "audio"].includes(node.type) && node.props.ref && !node.props.ref.current) {
      const element = { tag: node.type, src: "", pauses: 0, pause() { this.pauses++; }, removeAttribute(name) { if (name === "src") this.src = ""; } };
      node.props.ref.current = element; mediaElements.push(element);
    }
    for (const run of effects) run();
  }
  async function flush() { for (let i = 0; i < 18; i++) { await Promise.resolve(); if (dirty) render(); } }
  async function advance(ms) {
    const until = now + ms;
    for (;;) {
      const next = [...timers.entries()].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0]; if (!next) break;
      const [id, timer] = next; now = timer.at; if (timer.interval) timer.at += timer.interval; else timers.delete(id); timer.fn(); await flush();
    }
    now = until; await flush();
  }
  const all = () => nodes(tree);
  const composer = () => all().find(node => node.type?.name === "ReplyComposer");
  render();
  return { requests, flush, advance, all, composer, ui: loaded.exports.testUi, sources, environment, objectUrls, revokedUrls, mediaElements, observers,
    dropSurface: () => all().find(node => node.type?.name === "ChatDropSurface"),
    setProps(patch) { options.props = { ...options.props, ...patch }; render(); },
    dispatch(target, name) { events.get(`${target}:${name}`)?.(); },
    financial: () => all().find(node => node.type?.name === "CustomerPanel")?.props.financial,
    rerender() { render(); },
    async ready() { await advance(250); requests.at(-1).respond({ ...inbox, actor: options.actor || actor }); await flush(); all().find(node => node.type === "button" && text(node) === "Clientes").props.onClick(); await flush(); },
    async select(payload = detail) { all().find(node => node.type === "button" && text(node).includes(payload.conversation.name)).props.onClick(); await flush(); await advance(0); requests.at(-1).respond(payload); await flush(); },
    async change(patch) { composer().props.change(patch); await flush(); },
    async completeReads(payload = detail) { for (const r of requests.filter(r => !r.done && r.init.method !== "POST")) r.respond(r.url.includes("?") ? inbox : payload); await flush(); },
    unmount() { for (const slot of slots) slot?.cleanup?.(); },
  };
}

test("marcar leído para el equipo usa revisión y UUID, conserva borrador y filtros, y no responde ni finaliza", async () => {
  const f = mount(); await f.ready();
  const closed = { ...detail, conversation: { ...chat, status: "closed", unreadCount: 0 } };
  await f.select(closed);
  const file = new File(["archivo"], "borrador.jpg", { type: "image/jpeg" });
  await f.change({ text: "Respuesta que sigo preparando", file });
  const filters = () => f.all().find(node => node.type?.name === "AttentionWorkFilters");
  filters().props.change("unread", "Seguimiento"); await f.flush(); await f.advance(250); f.requests.at(-1).respond(inbox); await f.flush();
  const button = () => f.all().find(node => node.props["aria-label"] === "Marcar como leído para el equipo");
  assert.ok(button(), "la lectura nominal previa no debe ocultar la acción compartida");
  button().props.onClick(); button().props.onClick(); await f.flush();
  const writes = f.requests.filter(request => request.init.method === "POST"); assert.equal(writes.length, 1);
  assert.equal(writes[0].url, `/api/atencion/${chat.id}/read/team`);
  const payload = JSON.parse(writes[0].init.body); assert.equal(payload.version, chat.version); assert.match(payload.requestId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(Object.keys(payload).sort(), ["requestId", "version"]); assert.equal(button().props.disabled, true);
  writes[0].respond({ unreadCount: 0, changed: true }); await f.flush(); await f.completeReads(closed);
  assert.equal(f.composer().props.draft.text, "Respuesta que sigo preparando"); assert.equal(f.composer().props.draft.file, file);
  assert.equal(f.composer().props.detail.conversation.status, "closed"); assert.equal(filters().props.filter, "unread"); assert.equal(filters().props.tag, "Seguimiento");
  assert.ok(f.all().some(node => node.props.role === "status" && text(node).includes("leídos para el equipo")));
  assert.ok(!f.requests.some(request => request.init.method === "PATCH" || request.url.endsWith("/messages"))); f.unmount();
});

test("conflicto al compartir lectura actualiza el chat y exige otra pulsación sin borrar el borrador", async () => {
  const f = mount(); await f.ready(); await f.select(); await f.change({ text: "No perder mi respuesta" });
  const button = () => f.all().find(node => node.props["aria-label"] === "Marcar como leído para el equipo");
  button().props.onClick(); await f.flush(); const first = f.requests.at(-1), original = JSON.parse(first.init.body);
  first.respond({ error: "La conversación cambió" }, 409); await f.flush();
  const updated = { ...detail, conversation: { ...chat, version: chat.version + 1, unreadCount: 1 } };
  await f.completeReads(updated);
  assert.equal(f.requests.filter(request => request.init.method === "POST").length, 1);
  assert.equal(f.composer().props.draft.text, "No perder mi respuesta");
  assert.ok(f.all().some(node => node.props.role === "alert" && text(node).includes("vuelve a pulsar")));
  button().props.onClick(); await f.flush(); const retry = f.requests.at(-1), refreshed = JSON.parse(retry.init.body);
  assert.equal(refreshed.version, chat.version + 1); assert.notEqual(refreshed.requestId, original.requestId);
  retry.respond({ unreadCount: 0, changed: true }); await f.flush(); await f.completeReads(updated); f.unmount();
});

test("reintento de lectura tras fallo de red conserva intención y respuesta tardía de otro chat no modifica el actual", async () => {
  const f = mount(); await f.ready(); await f.select(); await f.change({ text: "Borrador A" });
  const button = () => f.all().find(node => node.props["aria-label"] === "Marcar como leído para el equipo");
  button().props.onClick(); await f.flush(); const first = f.requests.at(-1); first.fail(); await f.flush();
  button().props.onClick(); await f.flush(); const retry = f.requests.at(-1); assert.equal(retry.init.body, first.init.body);
  await f.select({ ...detail, conversation: other }); retry.respond({ unreadCount: 0, changed: true }); await f.flush(); await f.completeReads({ ...detail, conversation: other });
  assert.equal(f.composer().props.detail.conversation.id, other.id);
  assert.ok(!f.all().some(node => node.props.role === "status" && text(node).includes("leídos para el equipo")));
  await f.select(); assert.equal(f.composer().props.draft.text, "Borrador A"); f.unmount();
});

test("lectura compartida se oculta sin permiso y un404 retira el chat que dejó de estar autorizado", async () => {
  const restricted = mount(); await restricted.ready(); await restricted.select({ ...detail, permissions: { manage: false } });
  assert.equal(restricted.all().some(node => node.props["aria-label"] === "Marcar como leído para el equipo"), false); restricted.unmount();
  const f = mount(); await f.ready(); await f.select(); await f.change({ text: "Dato protegido" });
  f.all().find(node => node.props["aria-label"] === "Marcar como leído para el equipo").props.onClick(); await f.flush();
  f.requests.at(-1).respond({ error: "No autorizado" }, 404); await f.flush();
  assert.equal(f.composer(), undefined); assert.equal(f.financial(), undefined); f.unmount();
});

test("envío humano usa multipart con versión y requestId; no borra el borrador antes de aceptación", async () => {
  const f = mount(); await f.ready(); await f.select(); await f.change({ text: "  Respuesta humana  " });
  f.composer().props.send(); f.composer().props.send(); await f.flush();
  const sends = f.requests.filter(r => r.init.method === "POST"); assert.equal(sends.length, 1);
  assert.equal(sends[0].url, `/api/atencion/${chat.id}/messages`); assert.equal(sends[0].init.headers["Content-Type"], undefined);
  assert.equal(sends[0].init.body.get("text"), "Respuesta humana"); assert.equal(sends[0].init.body.get("version"), "4");
  assert.match(sends[0].init.body.get("requestId"), /^[0-9a-f-]{36}$/);
  assert.equal(f.composer().props.draft.text, "  Respuesta humana  "); assert.equal(f.composer().props.draft.locked, true);
  sends[0].respond({ message: { ...outbound, deliveryStatus: "accepted" } }); await f.flush();
  assert.equal(f.composer().props.draft.text, ""); await f.completeReads(); f.unmount();
});

test("responder cita el mensaje real sin perder texto ni archivo y conserva la referencia por conversación", async () => {
  const f = mount(); await f.ready();
  const incoming = { ...outbound, direction: "inbound", author: null, text: "¿Puedes revisar el pago?", canReplyTo: true, canForward: true };
  const payload = { ...detail, messages: [incoming] };
  await f.select(payload); const file = new File(["foto"], "pago.jpg", { type: "image/jpeg" }); await f.change({ text: "Lo reviso", file });
  const actions = () => f.all().find(node => node.type?.name?.endsWith("attention-message-actions"));
  assert.equal(actions().props.canReply, true); actions().props.onReply(); await f.flush();
  assert.equal(f.composer().props.draft.replyTo.id, incoming.id); assert.equal(f.composer().props.draft.text, "Lo reviso"); assert.equal(f.composer().props.draft.file, file);
  await f.select({ ...detail, conversation: other }); assert.equal(f.composer().props.draft.replyTo, null);
  await f.select(payload); assert.equal(f.composer().props.draft.replyTo.id, incoming.id);
  f.composer().props.send(); await f.flush(); const send = f.requests.filter(item => item.init.method === "POST").at(-1);
  assert.equal(send.init.body.get("replyToMessageId"), incoming.id); assert.equal(send.init.body.get("text"), "Lo reviso");
  assert.equal(send.init.body.has("replyToWamid"), false); assert.equal(send.init.body.has("forwardMessageId"), false);
  send.respond({ message: { ...outbound, deliveryStatus: "accepted" } }); await f.flush();
  assert.equal(f.composer().props.draft.replyTo, null); await f.completeReads(payload); f.unmount();
});

test("una respuesta fallida conserva la cita; cancelar la referencia conserva el resto del borrador", async () => {
  const f = mount(); await f.ready(); await f.select();
  const reference = { id: outbound.id, author: "Contacto A", text: "Mensaje original" };
  await f.change({ text: "Respuesta preparada", replyTo: reference }); f.composer().props.send(); await f.flush();
  f.requests.filter(item => item.init.method === "POST").at(-1).respond({ message: { ...outbound, deliveryStatus: "failed" } }); await f.flush();
  assert.equal(f.composer().props.draft.replyTo.id, outbound.id); assert.equal(f.composer().props.draft.locked, true);
  f.composer().props.restart(); await f.flush(); await f.change({ replyTo: null });
  assert.equal(f.composer().props.draft.replyTo, null); assert.equal(f.composer().props.draft.text, "Respuesta preparada"); f.unmount();
});

test("un cambio de actor retira chat y citas del perfil anterior antes de mostrar la nueva bandeja", async () => {
  const f = mount(); await f.ready(); await f.select(); await f.change({ text: "Borrador privado", replyTo: { id: outbound.id, author: "Contacto A", text: "Privado" } });
  const refresh = f.all().find(node => node.props["aria-label"] === "Actualizar");
  assert.ok(refresh); refresh.props.onClick(); await f.flush();
  const request = f.requests.filter(item => !item.done && item.url.includes("?")).at(-1);
  assert.ok(request); request.respond({ ...inbox, actor: { ...actor, key: "analyst:8", central: false } }); await f.flush();
  assert.equal(f.composer(), undefined); assert.equal(f.financial(), undefined); f.unmount();
});

test("la cita abre únicamente un mensaje cargado dentro del historial de la conversación", () => {
  const calls = [], target = { scrollIntoView: value => calls.push(["scroll", value]), focus: value => calls.push(["focus", value]) };
  const quote = { id: outbound.id, author: "Contacto A", text: "Original" };
  const f = mount({ messageTargets: { [`attention-message-${outbound.id}`]: target } });
  const loaded = f.ui.AttentionMessageQuote({ message: { ...outbound, replyTo: quote }, messages: [outbound], log: { current: { contains: item => item === target } } });
  assert.equal(typeof loaded.props.onOpen, "function"); loaded.props.onOpen(); assert.equal(calls.length, 2);
  const absent = f.ui.AttentionMessageQuote({ message: { ...outbound, replyTo: quote }, messages: [], log: { current: null } }); assert.equal(absent.props.onOpen, undefined);
  const foreign = f.ui.AttentionMessageQuote({ message: { ...outbound, replyTo: quote }, messages: [outbound], log: { current: { contains: () => false } } }); foreign.props.onOpen(); assert.equal(calls.length, 2); f.unmount();
});

test("aceptación muestra el mensaje y permite escribir mientras actualiza la versión, sin esperar la bandeja", async () => {
  const f = mount(); await f.ready(); await f.select(); await f.change({ text: "Primer mensaje" });
  f.composer().props.send(); await f.flush();
  f.requests.find(request => request.init.method === "POST").respond({ message: { ...outbound, deliveryStatus: "accepted" } }); await f.flush();
  assert.equal(f.composer().props.busy, false);
  assert.equal(f.composer().props.refreshing, true);
  assert.equal(f.composer().props.detail.messages.at(-1).id, outbound.id);
  await f.change({ text: "Ya preparo la siguiente respuesta" });
  f.composer().props.send(); await f.flush();
  assert.equal(f.requests.filter(request => request.init.method === "POST").length, 1, "no se envía con una versión anterior");
  const fresh = { ...detail, conversation: { ...chat, version: 5 }, messages: [{ ...outbound, deliveryStatus: "read" }] };
  f.requests.find(request => !request.done && request.url === `/api/atencion/${chat.id}`).respond(fresh); await f.flush();
  assert.equal(f.composer().props.refreshing, false);
  assert.equal(f.composer().props.draft.text, "Ya preparo la siguiente respuesta");
  assert.ok(f.requests.some(request => !request.done && request.url.includes("?")), "la bandeja aún puede estar pendiente");
  f.composer().props.send(); await f.flush();
  const next = f.requests.filter(request => request.init.method === "POST").at(-1);
  assert.equal(next.init.body.get("version"), "5"); f.unmount();
});

test("lectura posterior al envío reemplazada no libera el siguiente envío con una versión obsoleta", async t => {
  const f = mount(); t.after(() => f.unmount());
  await f.ready(); await f.select(); await f.change({ text: "Primera respuesta" });
  f.composer().props.send(); await f.flush();
  f.requests.find(request => request.init.method === "POST").respond({ message: { ...outbound, deliveryStatus: "accepted" } }); await f.flush();
  const firstRead = f.requests.find(request => !request.done && request.url === `/api/atencion/${chat.id}`);
  await f.change({ text: "Borrador que espera la versión vigente" });
  // Other view callbacks can start a newer scoped detail read while this one is pending.
  f.composer().props.refresh(); await f.flush();
  const currentRead = f.requests.filter(request => !request.done && request.url === `/api/atencion/${chat.id}`).at(-1);
  assert.notEqual(currentRead, firstRead);
  firstRead.respond({ ...detail, conversation: { ...chat, version: 5 } }); await f.flush();
  assert.equal(f.composer().props.detail.conversation.version, 4, "the superseded response is not applied");
  assert.equal(f.composer().props.refreshing, true, "finishing an ignored response cannot release the version gate");
  assert.equal(f.composer().props.refreshBusy, true);
  assert.equal(f.composer().props.draft.text, "Borrador que espera la versión vigente");
  f.composer().props.send(); await f.flush();
  assert.equal(f.requests.filter(request => request.init.method === "POST").length, 1);
  currentRead.respond({ ...detail, conversation: { ...chat, version: 6 }, messages: [{ ...outbound, deliveryStatus: "delivered" }] }); await f.flush();
  assert.equal(f.composer().props.refreshing, false); assert.equal(f.composer().props.refreshBusy, false);
  f.composer().props.send(); await f.flush();
  assert.equal(f.requests.filter(request => request.init.method === "POST").at(-1).init.body.get("version"), "6");
});

test("actualización postenvío vence a los quince segundos y conserva borrador y adjunto hasta recuperar estado", async t => {
  const f = mount(); t.after(() => f.unmount());
  await f.ready(); await f.select(); await f.change({ text: "Respuesta confirmada" });
  f.composer().props.send(); await f.flush();
  f.requests.find(request => request.init.method === "POST").respond({ message: { ...outbound, deliveryStatus: "accepted" } }); await f.flush();
  const expiredRead = f.requests.find(request => !request.done && request.url === `/api/atencion/${chat.id}`);
  f.requests.find(request => !request.done && request.url.includes("?")).respond(inbox); await f.flush();
  const file = new File(["imagen sintética"], "pendiente.png", { type: "image/png" });
  await f.change({ text: "Siguiente respuesta conservada", file });
  await f.advance(14_999); assert.equal(f.composer().props.refreshBusy, true);
  await f.advance(1);
  assert.equal(expiredRead.init.signal.aborted, true);
  assert.equal(f.composer().props.busy, false); assert.equal(f.composer().props.refreshBusy, false);
  assert.equal(f.composer().props.refreshing, true, "timeout never authorizes sending against the old version");
  assert.equal(f.composer().props.draft.text, "Siguiente respuesta conservada"); assert.equal(f.composer().props.draft.file, file);
  assert.equal(f.composer().props.detail.messages.at(-1).id, outbound.id, "the acknowledged message remains visible");
  assert.ok(f.all().some(node => node.props.role === "alert" && /consulta tardó demasiado/i.test(text(node))));
  f.composer().props.send(); await f.flush(); assert.equal(f.requests.filter(request => request.init.method === "POST").length, 1);
  f.composer().props.refresh(); await f.flush();
  const recovery = f.requests.filter(request => !request.done && request.url === `/api/atencion/${chat.id}`).at(-1);
  assert.notEqual(recovery, expiredRead); assert.equal(f.composer().props.refreshBusy, true);
  recovery.respond({ ...detail, conversation: { ...chat, version: 5 }, messages: [{ ...outbound, deliveryStatus: "delivered" }] }); await f.flush();
  assert.equal(f.composer().props.refreshing, false); assert.equal(f.composer().props.refreshBusy, false);
  assert.equal(f.composer().props.draft.text, "Siguiente respuesta conservada"); assert.equal(f.composer().props.draft.file, file);
  expiredRead.respond(detail); await f.flush();
  assert.equal(f.composer().props.detail.conversation.version, 5, "a late response after abort cannot replace the recovered version");
  f.composer().props.send(); await f.flush();
  const next = f.requests.filter(request => request.init.method === "POST").at(-1);
  assert.equal(next.init.body.get("version"), "5"); assert.equal(next.init.body.get("text"), "Siguiente respuesta conservada");
  assert.equal(next.init.body.get("file").name, "pendiente.png");
});

const replyInput = composer => composer.all().find(node => node.type === "textarea");
test("un PDF pequeño muestra KB reales y un archivo fallido no se presenta como pendiente de cargar", async () => {
  const f = mount(); await f.ready(); await f.select();
  await f.change({ file: new File([new Uint8Array(3315)], "recibo-prueba.pdf", { type: "application/pdf" }) });
  const composer = mount({ component: "ReplyComposer", props: f.composer().props });
  assert.match(text(composer.all().find(node => node.type === "header")), /3,2 KB/);
  const failed = f.ui.MessageContent({ text: "", dapta: false, media: { id: outbound.id, kind: "document", url: null, fileName: "recibo-prueba.pdf", mimeType: "application/pdf" }, deliveryStatus: "failed" });
  assert.match(text(failed), /El archivo no se envió/); assert.doesNotMatch(text(failed), /todavía no está disponible/);
  assert.equal(f.requests.some(request => request.init.method === "POST"), false); composer.unmount(); f.unmount();
});
const connectedComposer = parent => mount({ component: "ReplyComposer", props: parent.composer().props });

test("todo archivo pendiente abre preparación amplia con caption y miniatura sin enviar ni confirmar lecturas", async () => {
  for (const mime of ["image/png", "image/jpeg", "video/mp4", "image/webp", "audio/ogg", "application/pdf", "application/zip", ""]) {
    const root = mount(); await root.ready(); await root.select();
    const file = new File(["archivo sintético"], "soporte-local", { type: mime });
    await root.change({ file, text: "Mensaje que estoy preparando" });
    const composer = connectedComposer(root);
    assert.equal(composer.all().find(node => node.type === "form").props["data-media-preview"], true);
    assert.equal(root.dropSurface().props.previewOpen, true);
    assert.equal(root.all().find(node => node.type?.name === "AttentionObservedRead").props.active, false);
    assert.ok(composer.all().some(node => node.props["data-attention"] === "media-preview"));
    const previews = composer.all().filter(node => node.type?.name === "ReplyAudioPreview");
    assert.equal(previews.length, 2); assert.equal(previews[0].props.expanded, true); assert.equal(previews[1].props.thumbnail, true);
    assert.ok(previews.every(node => node.props.file === file));
    assert.equal(composer.all().some(node => node.props.className === "replyAttachment"), false);
    const submitButtons = composer.all().filter(node => node.props.type === "submit");
    assert.equal(submitButtons.length, 1, "una sola acción explícita de envío");
    assert.ok(nodes(composer.all().find(node => node.props.className === "mediaTray")).includes(submitButtons[0]), "Enviar permanece en la franja inferior de la vista previa");
    assert.equal(nodes(composer.all().find(node => node.props["data-attention"] === "reply-actions")).includes(submitButtons[0]), false);
    assert.equal(replyInput(composer).props.value, "Mensaje que estoy preparando");
    assert.equal(root.requests.some(request => request.init.method === "POST"), false);
    composer.all().find(node => node.props["aria-label"] === "Quitar archivo").props.onClick(); await root.flush();
    assert.equal(root.composer().props.draft.file, null); assert.equal(root.composer().props.draft.text, "Mensaje que estoy preparando");
    assert.equal(root.all().find(node => node.type?.name === "AttentionObservedRead").props.active, true);
    assert.equal(root.requests.some(request => request.init.method === "POST"), false);
    composer.unmount(); root.unmount();
  }
});

test("Escape quita solo el adjunto, pero conserva el intento bloqueado y respeta los menús abiertos", async () => {
  const root = mount(); await root.ready(); await root.select(); await root.change({ file: new File(["foto"], "foto.png", { type: "image/png" }), text: "Texto conservado" });
  const composer = connectedComposer(root), form = () => composer.all().find(node => node.type === "form");
  const event = (menu = false) => ({ key: "Escape", defaultPrevented: false, prevented: false, preventDefault() { this.prevented = true; }, currentTarget: { querySelector: () => menu ? {} : null } });
  const menuEscape = event(true); form().props.onKeyDown(menuEscape); await root.flush(); assert.equal(menuEscape.prevented, false); assert.ok(root.composer().props.draft.file);
  const modalComposer = mount({ component: "ReplyComposer", props: root.composer().props, openDialog: true });
  const modalEscape = event(); modalComposer.all().find(node => node.type === "form").props.onKeyDown(modalEscape); await root.flush();
  assert.equal(modalEscape.prevented, false); assert.ok(root.composer().props.draft.file, "cerrar un panel modal no debe quitar la imagen pendiente"); modalComposer.unmount();
  composer.setProps({ draft: { ...root.composer().props.draft, locked: true } });
  const lockedEscape = event(); form().props.onKeyDown(lockedEscape); assert.equal(lockedEscape.prevented, false);
  assert.equal(composer.all().find(node => node.props["aria-label"] === "Quitar archivo").props.disabled, true);
  composer.setProps(root.composer().props);
  const escape = event(); form().props.onKeyDown(escape); await root.flush(); assert.equal(escape.prevented, true);
  assert.equal(root.composer().props.draft.file, null); assert.equal(root.composer().props.draft.text, "Texto conservado");
  assert.equal(root.requests.some(request => request.init.method === "POST"), false); composer.unmount(); root.unmount();
});

test("documentos muestran metadatos sin incrustar contenido y el audio tiene un solo reproductor", () => {
  for (const mime of ["application/pdf", "application/zip", "text/html", ""]) {
    const file = new File([new Uint8Array(3315)], "soporte-local.pdf", { type: mime });
    const f = mount({ component: "ReplyAudioPreview", props: { file, expanded: true }, mediaRefs: true });
    assert.match(text(f.all()), /soporte-local.pdfPDF3,2 KB/);
    assert.ok(f.all().some(node => node.props.className === "filePreview"));
    assert.ok(f.all().every(node => !["iframe", "object", "embed", "audio", "video", "img"].includes(node.type)));
    assert.equal(f.objectUrls.length, 0); f.unmount();
  }
  const file = new File(["audio"], "nota.ogg", { type: "audio/ogg" });
  const main = mount({ component: "ReplyAudioPreview", props: { file, expanded: true }, mediaRefs: true });
  const thumb = mount({ component: "ReplyAudioPreview", props: { file, thumbnail: true }, mediaRefs: true });
  assert.equal(main.all().filter(node => node.type === "audio").length, 1);
  assert.equal(main.all().find(node => node.type === "audio").props.controls, true);
  assert.equal(thumb.all().some(node => node.type === "audio"), false);
  assert.equal(main.objectUrls.length, 1); assert.equal(thumb.objectUrls.length, 0);
  main.unmount(); thumb.unmount(); assert.equal(main.revokedUrls.length, 1);
});

test("la vista de video ampliada no reproduce su miniatura y los archivos inválidos no cargan multimedia", () => {
  const file = new File(["video"], "video.mp4", { type: "video/mp4" });
  const stage = mount({ component: "ReplyAudioPreview", props: { file, expanded: true }, mediaRefs: true });
  const thumb = mount({ component: "ReplyAudioPreview", props: { file, thumbnail: true }, mediaRefs: true });
  assert.equal(stage.all()[0].props.controls, true); assert.equal(stage.all()[0].props.className, "mediaFullSize");
  assert.equal(thumb.all()[0].props.controls, false); assert.equal(thumb.all()[0].props.muted, true); assert.equal(thumb.all()[0].props.autoPlay, undefined);
  stage.unmount(); thumb.unmount(); assert.equal(stage.revokedUrls.length, 1); assert.equal(thumb.revokedUrls.length, 1);
  for (const file of [new File([new Uint8Array(5 * 1024 * 1024 + 1)], "grande.png", { type: "image/png" }), new File(["gif"], "archivo.gif", { type: "image/gif" })]) {
    const f = mount({ component: "ReplyAudioPreview", props: { file, expanded: true }, mediaRefs: true });
    assert.ok(f.all().some(node => node.props.className === "filePreview"));
    assert.equal(f.all().some(node => node.type === "img"), false); assert.equal(f.objectUrls.length, 0); f.unmount();
  }
});

function replyKeyEvent(composer, patch = {}) {
  const event = {
    key: "Enter", keyCode: 13, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, repeat: false,
    nativeEvent: { isComposing: false, keyCode: 13 }, prevented: false, submits: 0,
    preventDefault() { this.prevented = true; },
    currentTarget: { form: { requestSubmit() { event.submits++; composer.all().find(node => node.type === "form").props.onSubmit({ preventDefault() {} }); } } },
    ...patch,
  };
  return event;
}
function replyPasteEvent(files = [], items = []) {
  return {
    clipboardData: { files, items, getData() { assert.fail("el pegado de imagen no debe leer ni interpretar HTML o URLs"); } },
    prevented: false, preventDefault() { this.prevented = true; },
  };
}

test("Enter conserva texto y adjunto sin enviar; el submit explícito conserva una sola intención hasta la aceptación", async () => {
  const root = mount(); await root.ready(); await root.select();
  const file = new File(["imagen"], "pegada.png", { type: "image/png" });
  await root.change({ text: "  Pie confirmado  ", file });
  const composer = connectedComposer(root);
  const first = replyKeyEvent(composer), second = replyKeyEvent(composer);
  replyInput(composer).props.onKeyDown(first); replyInput(composer).props.onKeyDown(second); await root.flush();
  assert.equal(first.prevented, false); assert.equal(first.submits, 0); assert.equal(second.submits, 0);
  assert.equal(root.requests.some(request => request.init.method === "POST"), false);
  assert.equal(root.composer().props.draft.text, "  Pie confirmado  "); assert.equal(root.composer().props.draft.file, file);
  assert.equal(replyInput(composer).props.enterKeyHint, "enter"); assert.equal(replyInput(composer).props["aria-keyshortcuts"], undefined);
  const submit = composer.all().find(node => node.type === "form").props.onSubmit;
  submit({ preventDefault() {} }); submit({ preventDefault() {} }); await root.flush();
  const writes = root.requests.filter(request => request.init.method === "POST");
  assert.equal(writes.length, 1, "el segundo submit no puede eludir el bloqueo síncrono del envío");
  assert.equal(writes[0].url, `/api/atencion/${chat.id}/messages`);
  assert.equal(writes[0].init.body.get("text"), "Pie confirmado");
  assert.equal(writes[0].init.body.get("file").name, file.name);
  assert.equal(root.composer().props.draft.file, file); assert.equal(root.composer().props.draft.locked, true);
  writes[0].respond({ message: { ...outbound, deliveryStatus: "accepted" } }); await root.flush();
  assert.equal(root.composer().props.draft.file, null); assert.equal(root.composer().props.draft.text, "");
  await root.completeReads(); composer.unmount(); root.unmount();
});

test("Shift Enter, modificadores, composición IME y Enter repetido no envían", async () => {
  const root = mount(); await root.ready(); await root.select(); await root.change({ text: "Borrador íntegro" });
  const composer = connectedComposer(root);
  for (const patch of [{ shiftKey: true }, { ctrlKey: true }, { altKey: true }, { metaKey: true }, { nativeEvent: { isComposing: true, keyCode: 13 } }, { nativeEvent: { isComposing: false, keyCode: 229 } }, { key: "a" }, { repeat: true }]) {
    const event = replyKeyEvent(composer, patch); replyInput(composer).props.onKeyDown(event);
    assert.equal(event.submits, 0); assert.equal(event.prevented, false, JSON.stringify(patch));
  }
  await root.flush(); assert.equal(root.requests.filter(request => request.init.method === "POST").length, 0);
  assert.equal(root.composer().props.draft.text, "Borrador íntegro"); composer.unmount(); root.unmount();
});

test("Enter permanece nativo incluso con permisos, vencimiento, validación y bloqueo restringidos", () => {
  const base = { detail, draft: { text: "Mensaje", file: null, locked: false }, busy: false, change() {}, send() { assert.fail("el atajo no debe enviar un borrador restringido"); } };
  for (const patch of [
    { detail: { ...detail, permissions: { canSend: false } } },
    { detail: { ...detail, messaging: { ...detail.messaging, canReply: false } } },
    { detail: { ...detail, messaging: { ...detail.messaging, windowExpiresAt: "2000-01-01T00:00:00Z" } } },
    { busy: true }, { draft: { ...base.draft, locked: true } }, { draft: { ...base.draft, text: "  " } }, { draft: { ...base.draft, text: "x".repeat(4097) } },
  ]) {
    const composer = mount({ component: "ReplyComposer", props: { ...base, ...patch } });
    const event = replyKeyEvent(composer); replyInput(composer).props.onKeyDown(event);
    assert.equal(event.prevented, false); assert.equal(event.submits, 0); composer.unmount();
  }
});

test("pegar una imagen prepara vista previa sin enviar, mantiene texto y deduplica files frente a items", async () => {
  for (const viaItems of [false, true]) {
    const root = mount(); await root.ready(); await root.select(); await root.change({ text: "Pie conservado" });
    const composer = connectedComposer(root), file = new File(["imagen"], "portapapeles.png", { type: "image/png" });
    const item = { kind: "file", type: "image/png", getAsFile: () => file };
    const event = replyPasteEvent(viaItems ? [] : [file], [item]);
    replyInput(composer).props.onPaste(event); await root.flush(); composer.setProps(root.composer().props);
    assert.equal(event.prevented, true); assert.equal(root.composer().props.draft.file, file);
    assert.equal(root.composer().props.draft.text, "Pie conservado");
    assert.ok(composer.all().some(node => node.type?.name === "ReplyAudioPreview" && node.props.file === file));
    assert.equal(root.requests.filter(request => request.init.method === "POST").length, 0);
    composer.unmount(); root.unmount();
  }
});

test("el pegado de texto o HTML permanece nativo y una imagen ilegible produce aviso sin adjuntar", async () => {
  const root = mount(); await root.ready(); await root.select(); await root.change({ text: "Texto original" });
  const composer = connectedComposer(root);
  const textOnly = replyPasteEvent([], [{ kind: "string", type: "text/html", getAsFile() { assert.fail("no es un archivo"); } }]);
  replyInput(composer).props.onPaste(textOnly); await root.flush();
  assert.equal(textOnly.prevented, false); assert.equal(root.composer().props.draft.text, "Texto original");
  const unreadable = replyPasteEvent([], [{ kind: "file", type: "image/png", getAsFile: () => null }]);
  replyInput(composer).props.onPaste(unreadable); await root.flush();
  assert.equal(unreadable.prevented, true); assert.equal(root.composer().props.draft.file, null);
  assert.match(root.composer().props.draft.error, /No se pudo leer/);
  assert.equal(root.requests.filter(request => request.init.method === "POST").length, 0);
  composer.unmount(); root.unmount();
});

test("pegar señala formato o tamaño inválido en la preparación y conserva un archivo ya preparado", async () => {
  const photo = new File(["foto"], "foto.png", { type: "image/png" });
  for (const [files, original, error] of [
    [[photo, photo], null, /un archivo a la vez/],
    [[new File([new Uint8Array(5 * 1024 * 1024 + 1)], "grande.png", { type: "image/png" })], null, /5 MB/],
    [[new File(["gif"], "imagen.gif", { type: "image/gif" })], null, /formato/],
    [[photo], new File(["pdf"], "preparado.pdf", { type: "application/pdf" }), /Ya tienes un archivo preparado/],
  ]) {
    const root = mount(); await root.ready(); await root.select(); await root.change({ text: "Pie preservado", file: original });
    const composer = connectedComposer(root), event = replyPasteEvent(files);
    replyInput(composer).props.onPaste(event); await root.flush();
    const expected = !original && files.length === 1 ? files[0] : original;
    assert.equal(event.prevented, true); assert.equal(root.composer().props.draft.file, expected);
    assert.equal(root.composer().props.draft.text, "Pie preservado"); assert.match(root.composer().props.draft.error, error);
    assert.equal(root.requests.filter(request => request.init.method === "POST").length, 0); composer.unmount(); root.unmount();
  }
});

test("pegar audio, PDF o cualquier archivo prepara la misma revisión sin interpretar HTML ni enviar", async () => {
  for (const [mime, name] of [["audio/ogg", "nota.ogg"], ["application/pdf", "soporte.pdf"], ["application/zip", "archivo.zip"], ["", "archivo-sin-tipo"]]) {
    const root = mount(); await root.ready(); await root.select(); await root.change({ text: "Texto conservado" });
    const file = new File(["archivo sintético"], name, { type: mime });
    const composer = connectedComposer(root), event = replyPasteEvent([], [{ kind: "file", type: mime, getAsFile: () => file }]);
    replyInput(composer).props.onPaste(event); await root.flush(); composer.setProps(root.composer().props);
    assert.equal(event.prevented, true); assert.equal(root.composer().props.draft.file, file);
    assert.equal(root.composer().props.draft.text, "Texto conservado"); assert.equal(root.dropSurface().props.previewOpen, true);
    assert.equal(composer.all().find(node => node.type === "form").props["data-media-preview"], true);
    if (["application/zip", ""].includes(mime)) assert.equal(composer.all().find(node => node.props.type === "submit").props.disabled, true);
    assert.equal(root.requests.some(request => request.init.method === "POST"), false); composer.unmount(); root.unmount();
  }
});

test("pegar no modifica un borrador sin permiso, vencido, ocupado o bloqueado", async () => {
  const photo = new File(["foto"], "foto.png", { type: "image/png" });
  for (const restriction of ["permission", "window", "busy", "locked"]) {
    const root = mount(); await root.ready(); await root.select(); await root.change({ text: "Texto privado" });
    let props = root.composer().props;
    if (restriction === "permission") props = { ...props, detail: { ...detail, permissions: { canSend: false } } };
    if (restriction === "window") props = { ...props, detail: { ...detail, messaging: { ...detail.messaging, windowExpiresAt: "2000-01-01T00:00:00Z" } } };
    if (restriction === "busy") props = { ...props, busy: true };
    if (restriction === "locked") props = { ...props, draft: { ...props.draft, locked: true } };
    const composer = mount({ component: "ReplyComposer", props }), event = replyPasteEvent([photo]);
    replyInput(composer).props.onPaste(event); await root.flush();
    assert.equal(event.prevented, true); assert.equal(root.composer().props.draft.file, null);
    assert.equal(root.composer().props.draft.text, "Texto privado"); assert.equal(root.composer().props.draft.error, "");
    assert.equal(root.requests.filter(request => request.init.method === "POST").length, 0); composer.unmount(); root.unmount();
  }
});

test("la imagen pegada pertenece al borrador de su chat y se conserva al volver", async () => {
  const root = mount(); await root.ready(); await root.select(); await root.change({ text: "Borrador A" });
  const composer = connectedComposer(root), photo = new File(["foto A"], "chat-a.png", { type: "image/png" });
  replyInput(composer).props.onPaste(replyPasteEvent([photo])); await root.flush(); composer.unmount();
  await root.select({ ...detail, conversation: other }); assert.equal(root.composer().props.draft.file, null);
  await root.change({ text: "Borrador B" });
  await root.select(); assert.equal(root.composer().props.draft.file, photo); assert.equal(root.composer().props.draft.text, "Borrador A");
  await root.select({ ...detail, conversation: other }); assert.equal(root.composer().props.draft.text, "Borrador B");
  assert.equal(root.requests.filter(request => request.init.method === "POST").length, 0); root.unmount();
});

test("archivo e incertidumbre conservan solicitud y borrador; consultar estado no vuelve a enviar", async () => {
  const f = mount(); await f.ready(); await f.select(); const file = new File(["imagen"], "imagen.jpg", { type: "image/jpeg" });
  await f.change({ file }); f.composer().props.send(); await f.flush(); const sent = f.requests.at(-1);
  assert.equal(sent.init.body.get("file").name, "imagen.jpg"); const requestId = sent.init.body.get("requestId");
  sent.fail(); await f.flush(); assert.equal(f.composer().props.draft.file, file); assert.equal(f.composer().props.draft.locked, true);
  await f.change({ text: "no debe cambiar" }); assert.equal(f.composer().props.draft.text, "");
  f.composer().props.send(); await f.flush(); assert.equal(f.requests.filter(r => r.init.method === "POST").length, 1);
  f.composer().props.resolve(); await f.flush(); const check = f.requests.at(-1);
  assert.equal(check.url, `/api/atencion/${chat.id}/messages?requestId=${requestId}`); assert.equal(check.init.method, undefined);
  check.respond({ message: { ...outbound, deliveryStatus: "sent" } }); await f.flush();
  assert.equal(f.composer().props.draft.file, null); await f.completeReads(); f.unmount();
});

test("202 pendiente no se presenta enviado; GET null solo permite repetir el mismo requestId y contenido", async () => {
  const f = mount(); await f.ready(); await f.select(); await f.change({ text: "Mensaje pendiente" });
  f.composer().props.send(); await f.flush(); const first = f.requests.at(-1); const firstId = first.init.body.get("requestId");
  first.respond({ message: { ...outbound, deliveryStatus: "uncertain" }, uncertain: true }, 202); await f.flush(); await f.completeReads();
  assert.equal(f.composer().props.draft.text, "Mensaje pendiente"); assert.equal(f.composer().props.draft.locked, true);
  f.composer().props.restart(); await f.flush(); assert.equal(f.composer().props.draft.locked, true);
  f.composer().props.resolve(); await f.flush(); f.requests.at(-1).respond({ message: null }); await f.flush(); await f.completeReads();
  assert.equal(f.composer().props.draft.locked, true); f.composer().props.restart(); await f.flush();
  assert.equal(f.composer().props.draft.locked, true); await f.change({ text: "Otro mensaje" });
  assert.equal(f.composer().props.draft.text, "Mensaje pendiente"); f.composer().props.retry(); await f.flush();
  assert.equal(f.requests.at(-1).init.body.get("requestId"), firstId); assert.equal(f.requests.at(-1).init.body.get("text"), first.init.body.get("text"));
  assert.equal(f.requests.at(-1).init.body.get("version"), first.init.body.get("version")); f.unmount();
});

test("estado pendiente y respuesta de otro chat no borran su borrador", async () => {
  const f = mount(); await f.ready(); await f.select(); await f.change({ text: "Borrador A" }); f.composer().props.send(); await f.flush(); const sent = f.requests.at(-1);
  await f.select({ ...detail, conversation: other });
  sent.respond({ message: { ...outbound, deliveryStatus: "queued" } }, 202); await f.flush(); await f.completeReads({ ...detail, conversation: other });
  assert.equal(f.composer().props.detail.conversation.id, other.id); await f.change({ text: "Borrador B" });
  await f.select(); assert.equal(f.composer().props.draft.text, "Borrador A"); assert.equal(f.composer().props.draft.locked, true);
  await f.select({ ...detail, conversation: other }); assert.equal(f.composer().props.draft.text, "Borrador B"); f.unmount();
});

test("descartar un intento exige confirmación del servidor y no desbloquea ante409", async () => {
  const f = mount(); await f.ready(); await f.select(); await f.change({ text: "Borrador conservado" });
  f.composer().props.send(); await f.flush(); const originalId = f.requests.at(-1).init.body.get("requestId"); f.requests.at(-1).fail(); await f.flush();
  f.composer().props.resolve(); await f.flush(); f.requests.at(-1).respond({ message: null }); await f.flush(); await f.completeReads();
  f.composer().props.discard(); await f.flush(); const cancel = f.requests.at(-1);
  assert.equal(cancel.init.method, "DELETE"); assert.ok(cancel.url.endsWith(`requestId=${originalId}`));
  cancel.respond({ error: "Ya está en proceso" }, 409); await f.flush(); assert.equal(f.composer().props.draft.locked, true);
  f.composer().props.discard(); await f.flush(); f.requests.at(-1).respond({ cancelled: true }); await f.flush(); await f.completeReads();
  assert.equal(f.composer().props.draft.locked, false); assert.equal(f.composer().props.draft.text, "Borrador conservado");
  f.composer().props.send(); await f.flush(); assert.notEqual(f.requests.at(-1).init.body.get("requestId"), originalId); f.unmount();
});

test("permiso, ventana y validación de archivos impiden llamar el envío", async () => {
  for (const restricted of [{ ...detail, permissions: { canSend: false } }, { ...detail, messaging: { canReply: false } }, { ...detail, messaging: { canReply: true, windowExpiresAt: "2000-01-01T00:00:00Z" } }]) {
    const f = mount(); await f.ready(); await f.select(restricted); await f.change({ text: "Bloqueado" }); f.composer().props.send(); await f.flush(); assert.equal(f.requests.length, 2); f.unmount();
  }
  const f = mount(); await f.ready(); await f.select();
  const base = { text: "", file: null };
  assert.match(f.ui.replyValidation({ ...base, file: new File(["<svg>"], "a.svg", { type: "image/svg+xml" }) }), /formato/);
  assert.match(f.ui.replyValidation({ ...base, file: { type: "image/png", size: 5 * 1024 * 1024 + 1 } }), /5 MB/);
  assert.equal(f.ui.replyValidation({ text: "Texto conservado como borrador", file: new File(["audio"], "a.ogg", { type: "audio/ogg" }) }), null);
  assert.match(f.ui.replyValidation({ ...base, text: "x".repeat(4097) }), /4.096/);
  await f.change({ file: new File(["html"], "a.html", { type: "text/html" }) }); f.composer().props.send(); await f.flush(); assert.equal(f.requests.length, 2); f.unmount();
});

test("reproductores y descargas solo usan URLs locales del mensaje; estados no afirman entrega sin recibo", () => {
  const f = mount(); const url = `/api/atencion/${chat.id}/messages/${outbound.id}/media`;
  for (const kind of ["audio", "video", "image", "document", "sticker"]) {
    const result = f.ui.MessageContent({ text: "", dapta: false, media: { kind, url, fileName: "Archivo" } });
    assert.ok(nodes(result).some(n => n.props.href === url || n.props.src === url || n.props.url === url));
    if (["audio", "video"].includes(kind)) assert.ok(nodes(result).some(n => n.type === kind && n.props.controls && n.props.preload === "none"));
    for (const unsafe of ["https://example.com/private", "//example.com/file", "javascript:alert(1)", `${url}?token=secret`, "/api/other/file"]) {
      const blocked = f.ui.MessageContent({ text: "", dapta: false, media: { kind, url: unsafe, fileName: "Archivo" } });
      assert.ok(!nodes(blocked).some(n => n.props.src || n.props.href || n.props.url));
    }
  }
  for (const [status, label] of [["queued", "En cola"], ["sending", "En proceso"], ["accepted", "Aceptado por WhatsApp"], ["uncertain", "Envío por confirmar"], ["delivered", "Entregado"], ["read", "Leído"]]) {
    assert.equal(text(f.ui.MessageDelivery({ message: { ...outbound, deliveryStatus: status } })), label);
  }
  assert.equal(f.ui.MessageDelivery({ message: outbound }), null); f.unmount();
});

test("las miniaturas esperan a entrar en el historial visible y comparten su imagen privada con el visor", async () => {
  for (const url of [`/api/atencion/${chat.id}/messages/${outbound.id}/media`, `/api/atencion/solicitudes/${chat.id}/files/${outbound.id}`]) {
    let layouts = 0;
    const previewRoot = {};
    const f = mount({ component: "MediaImage", previewRoot, props: { url, name: "Soporte recibido", onLoad: () => layouts++ } });
    assert.equal(f.requests.length, 0, "el historial sin posicionar no solicita medios");
    await f.advance(0);
    assert.equal(f.observers[0].root, previewRoot);
    assert.ok(f.observers[0].threshold > 0);
    f.observers[0].emit(0); await f.flush();
    assert.equal(f.requests.length, 0, "fuera de la parte visible no se solicita el archivo");
    f.observers[0].emit(0.4); await f.flush();
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].url, url);
    assert.equal(f.requests[0].init.cache, "no-store");
    assert.equal(f.requests[0].init.credentials, "same-origin");
    f.requests[0].fail(); await f.flush();
    const status = f.all().find(n => n.props.role === "status");
    assert.match(text(status), /No se pudo cargar la imagen/); assert.doesNotMatch(text(status), /Meta/);
    assert.equal(f.all().some(n => n.props.src), false, "no debe conservar una imagen rota");
    const retry = f.all().find(n => n.props.type === "button" && text(n) === "Reintentar imagen");
    assert.ok(retry); retry.props.onClick(); await f.flush();
    assert.equal(f.requests.length, 2);
    assert.equal(f.requests[1].url, url, "el reintento conserva la ruta privada y no expone una URL del proveedor");
    const image = new Blob(["PNG de prueba"], { type: "image/png" });
    f.requests[1].respond(null, 200, { headers: { "Content-Type": image.type }, blob: image }); await f.flush();
    const thumbnail = f.all().find(n => n.props.src === "blob:synthetic-1");
    assert.ok(thumbnail); assert.equal(thumbnail.props.unoptimized, true);
    assert.equal(thumbnail.props.width, 640); assert.equal(thumbnail.props.height, 480);
    assert.equal(f.objectUrls[0].file, image);
    thumbnail.props.onLoad(); assert.equal(layouts, 2);
    const openImage = () => f.all().find(n => n.props["aria-haspopup"] === "dialog");
    assert.equal(openImage().props["aria-expanded"], false);
    assert.equal(openImage().props.href, undefined, "la miniatura no navega a otra pestaña");
    openImage().props.onClick(); await f.flush();
    const viewer = f.all().find(n => n.type?.name === "./attention-image-viewer");
    assert.ok(viewer); assert.equal(viewer.props.url, thumbnail.props.src);
    assert.equal(viewer.props.downloadUrl, url);
    assert.equal(f.requests.length, 2, "abrir el visor no vuelve a consultar al proveedor");
    assert.equal(openImage().props["aria-expanded"], true);
    viewer.props.onClose(); await f.flush();
    assert.equal(openImage().props["aria-expanded"], false);
    assert.equal(f.all().some(n => n.type?.name === "./attention-image-viewer"), false);
    assert.equal(layouts, 2, "abrir y cerrar el visor no mueve el historial");
    const message = f.ui.MessageContent({ text: "", dapta: false, media: { kind: "image", url } });
    const imageProps = nodes(message).find(n => n.type?.name === "MediaImage").props;
    const download = nodes(imageProps.download).filter(n => n.type === "a" && n.props["aria-label"] === "Descargar Imagen" && text(n) === "Descargar");
    assert.equal(download.length, 1);
    assert.equal(download[0].props.target, undefined);
    assert.equal(download[0].props.download, "Imagen");
    f.unmount();
    assert.deepEqual(f.revokedUrls, ["blob:synthetic-1"]);
  }
});

test("una imagen limitada respeta Retry-After sin repetir la consulta y distingue un archivo no disponible", async () => {
  const url = `/api/atencion/${chat.id}/messages/${outbound.id}/media`;
  const download = jsx("a", { href: url, children: "Descargar" });
  const f = mount({ component: "MediaImage", previewRoot: {}, props: { url, name: "Imagen", download, caption: "Pie de foto" } });
  await f.advance(0);
  f.observers[0].emit(1); await f.flush();
  f.requests[0].respond({ code: "META_RATE_LIMITED", error: "No mostrar detalle interno" }, 429, { headers: { "Retry-After": "4" } }); await f.flush();
  const retry = () => f.all().find(n => n.props.type === "button" && text(n) === "Reintentar imagen");
  const status = () => text(f.all().find(n => n.props.role === "status"));
  assert.match(status(), /Puedes reintentar a las/);
  assert.doesNotMatch(status(), /No mostrar detalle interno/);
  assert.equal(retry().props.disabled, true);
  assert.equal(f.all().some(n => n.props.href === url), false);
  retry().props.onClick(); await f.advance(3999);
  assert.equal(f.requests.length, 1);
  assert.equal(retry().props.disabled, true);
  await f.advance(1);
  assert.equal(f.requests.length, 1, "el vencimiento del plazo no dispara otra consulta");
  assert.equal(retry().props.disabled, false);
  retry().props.onClick(); await f.flush();
  assert.equal(f.requests.length, 2);
  f.requests[1].respond({ code: "META_MEDIA_UNAVAILABLE" }, 404); await f.flush();
  assert.match(status(), /WhatsApp no pudo entregar este archivo/);
  assert.equal(retry(), undefined);
  assert.equal(f.all().some(n => n.props.href === url), false);
  assert.ok(f.all().some(n => text(n).includes("Pie de foto")));
  f.unmount();
});

test("al salir del historial se cancela la vista previa y no se usa una respuesta tardía", async () => {
  const url = `/api/atencion/${chat.id}/messages/${outbound.id}/media`;
  const f = mount({ component: "MediaImage", previewRoot: {}, props: { url, name: "Sticker", sticker: true } });
  await f.advance(0);
  f.observers[0].emit(1); await f.flush();
  const pending = f.requests[0];
  f.unmount();
  assert.equal(pending.init.signal.aborted, true);
  pending.respond(null, 200, { headers: { "Content-Type": "image/webp" }, blob: new Blob(["Sticker de prueba"]) });
  await f.flush();
  assert.equal(f.objectUrls.length, 0);
});

const makeDragEvent = (files = [], types = ["Files"]) => ({ dataTransfer: { files, types, dropEffect: "none" }, prevented: false, preventDefault() { this.prevented = true; } });
const dropSection = surface => surface.all().find(node => node.type === "section");
function connectedDropSurface(parent) {
  return mount({ component: "ChatDropSurface", props: { children: "Historial", receive: files => parent.dropSurface().props.receive(files) } });
}

test("arrastrar al historial prepara un archivo sin enviarlo y mantiene el overlay entre elementos hijos", async () => {
  const f = mount(); await f.ready(); await f.select(); await f.change({ text: "Pie de foto" });
  const surface = connectedDropSurface(f); const file = new File(["imagen"], "foto.png", { type: "image/png" });
  const unrelated = makeDragEvent([], ["text/plain"]); dropSection(surface).props.onDragEnter(unrelated); await surface.flush();
  assert.equal(unrelated.prevented, false); assert.equal(surface.all().some(n => n.props.role === "status"), false);
  dropSection(surface).props.onDragEnter(makeDragEvent([file])); dropSection(surface).props.onDragEnter(makeDragEvent([file])); await surface.flush();
  assert.match(text(surface.all().find(n => n.props.role === "status")), /revisarlo antes de enviarlo/);
  dropSection(surface).props.onDragLeave(makeDragEvent()); await surface.flush();
  assert.ok(surface.all().some(n => n.props.role === "status"), "entrar a un hijo no debe ocultar el destino de drop");
  const over = makeDragEvent([file]); dropSection(surface).props.onDragOver(over);
  assert.equal(over.prevented, true); assert.equal(over.dataTransfer.dropEffect, "copy");
  const drop = makeDragEvent([file]); dropSection(surface).props.onDrop(drop); await surface.flush(); await f.flush();
  assert.equal(drop.prevented, true); assert.equal(f.composer().props.draft.file, file); assert.equal(f.composer().props.draft.text, "Pie de foto");
  assert.equal(surface.all().some(n => n.props.role === "status"), false);
  assert.equal(f.requests.filter(r => r.init.method === "POST").length, 0);
  surface.unmount(); f.unmount();
});

test("drop conserva el archivo preparado, rechaza varios archivos y muestra un aviso sin enviar", async () => {
  const f = mount(); await f.ready(); await f.select(); const surface = connectedDropSurface(f);
  const original = new File(["pdf"], "original.pdf", { type: "application/pdf" });
  const replacement = new File(["foto"], "otra.jpg", { type: "image/jpeg" });
  dropSection(surface).props.onDrop(makeDragEvent([original, replacement])); await surface.flush(); await f.flush();
  assert.match(text(surface.all().find(n => n.props.role === "alert")), /un archivo a la vez/);
  assert.equal(f.composer().props.draft.file, null);
  await f.change({ file: original });
  dropSection(surface).props.onDrop(makeDragEvent([replacement])); await surface.flush(); await f.flush();
  assert.match(text(surface.all().find(n => n.props.role === "alert")), /Ya tienes un archivo preparado/);
  assert.equal(f.composer().props.draft.file, original);
  surface.all().find(n => n.props["aria-label"] === "Cerrar aviso de archivo").props.onClick(); await surface.flush();
  assert.equal(surface.all().some(n => n.props.role === "alert"), false);
  assert.equal(f.requests.filter(r => r.init.method === "POST").length, 0); surface.unmount(); f.unmount();
});

test("drop deniega permiso, ventana vencida, chat interno y solicitud bloqueada sin modificar el borrador", async () => {
  const file = new File(["foto"], "foto.jpg", { type: "image/jpeg" });
  for (const restricted of [
    { ...detail, permissions: { canSend: false }, messaging: { ...detail.messaging, reason: "Sin permiso de respuesta" } },
    { ...detail, messaging: { ...detail.messaging, canReply: false, reason: "Envío pendiente" } },
    { ...detail, messaging: { ...detail.messaging, windowExpiresAt: "2000-01-01T00:00:00Z" } },
    { ...detail, conversation: { ...chat, channel: "internal" } },
  ]) {
    const f = mount(); await f.ready(); await f.select(restricted);
    const surface = connectedDropSurface(f); dropSection(surface).props.onDrop(makeDragEvent([file])); await surface.flush(); await f.flush();
    assert.ok(surface.all().some(n => n.props.role === "alert")); assert.equal(f.composer()?.props.draft.file ?? null, null);
    assert.equal(f.requests.filter(r => r.init.method === "POST").length, 0); surface.unmount(); f.unmount();
  }
  const f = mount(); await f.ready(); await f.select(); await f.change({ text: "Intención conservada" });
  f.composer().props.send(); await f.flush(); f.requests.at(-1).fail(); await f.flush();
  const surface = connectedDropSurface(f); dropSection(surface).props.onDrop(makeDragEvent([file])); await surface.flush(); await f.flush();
  assert.match(text(surface.all().find(n => n.props.role === "alert")), /consulta su estado/);
  assert.equal(f.composer().props.draft.file, null); assert.equal(f.composer().props.draft.text, "Intención conservada");
  assert.equal(f.composer().props.draft.locked, true); assert.equal(f.requests.filter(r => r.init.method === "POST").length, 1);
  surface.unmount(); f.unmount();
});

test("micrófono sigue habilitado con texto escrito y los stickers se preparan desde la biblioteca", async () => {
  const root = mount(); await root.ready(); await root.select(); await root.change({ text: "Mensaje para después del audio" });
  const f = mount({ component: "ReplyComposer", props: root.composer().props });
  const tools = () => f.all().find(n => n.type?.name?.endsWith("attention-composer-tools"));
  assert.notEqual(tools().key, f.all().find(n => n.type?.name?.endsWith("attention-template-composer")).key, "herramientas y plantillas hermanas necesitan claves distintas");
  assert.equal(tools().props.disabled, false); assert.equal(tools().props.audioDisabled, false);
  const audio = new File(["audio"], "grabacion.ogg", { type: "audio/ogg" });
  tools().props.onAudio(audio); await root.flush(); f.setProps(root.composer().props);
  assert.equal(tools().props.audioDisabled, true); assert.equal(root.composer().props.draft.file, audio);
  assert.equal(root.composer().props.draft.text, "Mensaje para después del audio");
  assert.match(text(f.all().find(n => n.type === "p" && text(n).includes("borrador"))), /quedará como borrador/);
  const picker = f.all().find(n => n.type?.name?.endsWith("attention-sticker-picker"));
  assert.equal(picker.props.disabled, false);
  const sticker=new File(["sticker"],"sticker.webp",{type:"image/webp"});
  picker.props.onSelect(sticker);await root.flush();
  assert.equal(root.composer().props.draft.file,sticker);
  assert.equal(root.requests.filter(r => r.init.method === "POST").length, 0);
  f.unmount(); root.unmount();
});

for (const [kind, mime, name] of [["audio", "audio/ogg", "grabacion.ogg"], ["sticker", "image/webp", "sticker.webp"]]) {
  test(`${kind} se envía sin caption y la aceptación conserva íntegro el texto borrador`, async () => {
    const f = mount(); await f.ready(); await f.select(); const draftText = "  Texto para enviar después  ";
    const file = new File([kind], name, { type: mime }); await f.change({ text: draftText, file });
    assert.equal(f.ui.replyValidation(f.composer().props.draft), null);
    f.composer().props.send(); await f.flush(); const sent = f.requests.at(-1);
    assert.equal(sent.init.body.get("text"), ""); assert.equal(sent.init.body.get("file").name, name);
    assert.equal(f.composer().props.draft.text, draftText); assert.equal(f.composer().props.draft.file, file);
    sent.respond({ message: { ...outbound, text: "", deliveryStatus: "accepted", attachment: { kind } } }); await f.flush();
    assert.equal(f.composer().props.draft.text, draftText); assert.equal(f.composer().props.draft.file, null);
    assert.equal(f.composer().props.draft.locked, false); await f.completeReads();
    assert.equal(f.requests.filter(r => r.init.method === "POST").length, 1, "el texto conservado no se envía automáticamente"); f.unmount();
  });
}

for (const [tag, mime] of [["img", "image/png"], ["video", "video/mp4"], ["audio", "audio/ogg"]]) {
  test(`vista previa ${tag} utiliza un blob local y lo libera al sustituir el archivo y desmontar`, () => {
    const first = new File(["primero"], "primero", { type: mime }); const second = new File(["segundo"], "segundo", { type: mime });
    const f = mount({ component: "ReplyAudioPreview", mediaRefs: true, props: { file: first } });
    assert.ok(f.all().some(node => node.type === tag)); assert.equal(f.mediaElements[0].src, "blob:synthetic-1");
    if (tag !== "img") assert.equal(f.all().find(node => node.type === tag).props.controls, true);
    f.setProps({ file: second }); assert.deepEqual(f.revokedUrls, ["blob:synthetic-1"]); assert.equal(f.mediaElements[0].src, "blob:synthetic-2");
    f.unmount(); assert.deepEqual(f.revokedUrls, ["blob:synthetic-1", "blob:synthetic-2"]); assert.equal(f.mediaElements[0].src, "");
    if (tag !== "img") assert.equal(f.mediaElements[0].pauses, 2); assert.equal(f.requests.length, 0);
  });
}

test("alias MP3/M4A de Windows y application/ogg admiten preview de audio, caption vacío y borrador separado", async () => {
  for (const [mime, name] of [["audio/mp3", "nota.mp3"], ["audio/x-m4a", "nota.m4a"], ["audio/m4a", "grabacion.m4a"], ["application/ogg", "nota.ogg"]]) {
    const f = mount(); await f.ready(); await f.select();
    const file = new File(["audio sintético"], name, { type: mime }); const draftText = "Texto pendiente ".repeat(100);
    await f.change({ text: draftText, file });
    assert.equal(f.ui.replyValidation(f.composer().props.draft), null, `${mime} no debe usar el límite de caption de 1024 caracteres`);
    const composer = mount({ component: "ReplyComposer", props: f.composer().props });
    const picker = composer.all().find(n => n.type === "input" && n.props["aria-label"] === "Adjuntar archivo");
    assert.ok(picker.props.accept.split(",").includes(mime));
    const preview = mount({ component: "ReplyAudioPreview", mediaRefs: true, props: { file } });
    assert.equal(preview.all().find(node => node.type === "audio").props.controls, true);
    assert.equal(preview.mediaElements[0].src, "blob:synthetic-1");
    assert.equal(f.requests.filter(r => r.init.method === "POST").length, 0);
    f.composer().props.send(); await f.flush(); const sent = f.requests.at(-1);
    assert.equal(sent.init.body.get("text"), ""); assert.equal(sent.init.body.get("file").name, name);
    assert.equal(sent.init.body.get("file").type, mime);
    sent.respond({ message: { ...outbound, text: "", deliveryStatus: "accepted", attachment: { kind: "audio" } } }); await f.flush();
    assert.equal(f.composer().props.draft.text, draftText); assert.equal(f.composer().props.draft.file, null);
    await f.completeReads(); assert.equal(f.requests.filter(r => r.init.method === "POST").length, 1);
    composer.unmount(); preview.unmount(); f.unmount(); assert.deepEqual(preview.revokedUrls, ["blob:synthetic-1"]);
  }
});

const receiptInput = { creditId: 31, paymentId: 51, version: 4, requestId: "00000000-0000-4000-8000-000000000091" };
const extensionInput = { creditId: 31, days: 2, version: 4, requestId: "00000000-0000-4000-8000-000000000092", reason: "Acuerdo registrado", observation: "Cliente confirmó el compromiso", promiseAmount: 30000, promiseDate: "2026-10-31" };

test("recibo incierto conserva crédito, pago y UUID; consultar nunca reenvía y reintento reutiliza la intención", async () => {
  const f = mount(); await f.ready(); await f.select();
  f.financial().sendReceipt(receiptInput); f.financial().sendReceipt(receiptInput); await f.flush();
  const first = f.requests.at(-1); assert.equal(f.requests.filter(r => r.init.method === "POST").length, 1);
  assert.ok(first.url.endsWith("/receipts/latest/send")); assert.deepEqual(JSON.parse(first.init.body), receiptInput);
  first.fail(); await f.flush(); assert.equal(f.financial().attempts.receipt.phase, "uncertain");
  f.financial().sendReceipt({ ...receiptInput, requestId: "new-intention", creditId: 32 }); await f.flush();
  assert.equal(f.requests.filter(r => r.init.method === "POST").length, 1);
  f.financial().resolveReceipt(); await f.flush(); const check = f.requests.at(-1);
  assert.ok(check.url.endsWith(`messages?requestId=${receiptInput.requestId}`)); assert.equal(check.init.method, undefined);
  check.respond({ message: null }); await f.flush(); await f.completeReads();
  assert.equal(f.financial().attempts.receipt.phase, "missing");
  f.financial().sendReceipt({ ...receiptInput, creditId: 999, paymentId: 999, version: 99 }, true); await f.flush();
  assert.deepEqual(JSON.parse(f.requests.at(-1).init.body), receiptInput); f.unmount();
});

test("prórroga doble clic registra una intención; un replay vencido no anuncia una concesión nueva", async () => {
  const f = mount(); await f.ready(); await f.select();
  f.financial().grant(extensionInput); f.financial().grant(extensionInput); await f.flush();
  const first = f.requests.at(-1); assert.equal(f.requests.filter(r => r.init.method === "POST").length, 1);
  assert.deepEqual(JSON.parse(first.init.body), extensionInput);
  first.fail(); await f.flush(); assert.equal(f.financial().attempts.extension.phase, "uncertain");
  f.financial().grant({ ...extensionInput, requestId: "different", days: 4 }); await f.flush();
  assert.equal(f.requests.filter(r => r.init.method === "POST").length, 1);
  f.financial().grant(extensionInput); await f.flush();
  assert.deepEqual(JSON.parse(f.requests.at(-1).init.body), extensionInput);
  f.requests.at(-1).respond({ extension: { id: "ex-1", status: "EXPIRED", expiresOn: "2026-10-31" }, unchanged: true, version: 5 });
  await f.flush(); await f.completeReads();
  assert.match(f.financial().attempts.extension.message, /ya registrada: prórroga vencida/);
  assert.doesNotMatch(f.financial().attempts.extension.message, /concedida/); f.unmount();
});

test("un 409 de prórroga exige revisar la cuota y conserva la intención rechazada sin reenvío automático", async () => {
  const f = mount(); await f.ready(); await f.select();
  f.financial().grant(extensionInput); await f.flush();
  f.requests.at(-1).respond({ error: "La cuota pendiente cambió o no fue confirmada." }, 409); await f.flush();
  const attempt = f.financial().attempts.extension;
  assert.equal(attempt.phase, "failed"); assert.equal(attempt.requiresReview, true);
  assert.deepEqual(JSON.parse(JSON.stringify(attempt.input)), extensionInput);
  assert.equal(f.requests.filter(r => r.init.method === "POST").length, 1); f.unmount();
});

test("reasignación durante una operación financiera retira contexto protegido sin borrar otro chat", async () => {
  const f = mount(); await f.ready(); await f.select(); await f.change({ text: "Privado de A" });
  f.financial().sendReceipt(receiptInput); await f.flush(); const pending = f.requests.at(-1);
  await f.select({ ...detail, conversation: other });
  pending.respond({ error: "No disponible" }, 404); await f.flush();
  assert.equal(f.composer().props.detail.conversation.id, other.id);
  f.financial().sendReceipt({ ...receiptInput, requestId: "00000000-0000-4000-8000-000000000095" }); await f.flush();
  f.requests.at(-1).respond({ error: "No disponible" }, 404); await f.flush();
  assert.equal(f.composer(), undefined); assert.equal(f.financial(), undefined); f.unmount();
});

function financialFixture() {
  const day = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  const credit = { id: 31, number: "QA-031", state: "AL_DIA", extension: { canGrant: true, blockedReason: null, installmentNumber: 2, dueDate: day(0), choices: [{ days: 1, expiresOn: day(1) }, { days: 2, expiresOn: day(2) }], active: null, promise: { amount: 30000, date: day(1) } }, lastPayment: { id: 51, date: day(0), amount: 30000, method: "EFECTIVO", receiptAvailable: true } };
  return { credits: [credit, { ...credit, id: 32, number: "QA-032", lastPayment: { ...credit.lastPayment, id: 52 } }], version: 4, blockedReason: null };
}
const findButton = (f, label) => f.all().find(node => node.type?.name === "Button" && text(node).trim() === label);
const financialDialog = f => f.all().find(node => node.type?.name === "@/app/_components/finser-confirm-dialog");

test("ficha exige elegir crédito y confirmar el pago actual antes de enviar su PDF", async () => {
  const sent = [], payload = financialFixture();
  const actions = { attempts: {}, disabled: false, accessDenied: () => false, sendReceipt: async input => sent.push(input) };
  const f = mount({ component: "FinancialPanel", props: { detail, actions } });
  await f.advance(0); f.requests.at(-1).respond(payload); await f.flush();
  assert.equal(findButton(f, "Enviar recibo"), undefined);
  const selector = f.all().find(node => node.type?.name === "Select");
  assert.equal(selector.props.value, ""); selector.props.onChange({ target: { value: "32" } }); await f.flush();
  findButton(f, "Enviar recibo").props.onClick(); await f.flush();
  assert.equal(sent.length, 0); assert.equal(f.requests.length, 2);
  f.requests.at(-1).respond(payload); await f.flush();
  assert.equal(financialDialog(f).props.open, true); assert.match(financialDialog(f).props.description, /QA-032/);
  assert.equal(sent.length, 0); financialDialog(f).props.onConfirm(); await f.flush();
  assert.equal(sent.length, 1); assert.equal(sent[0].creditId, 32); assert.equal(sent[0].paymentId, 52);
  assert.equal(sent[0].version, 4); assert.match(sent[0].requestId, /^[0-9a-f-]{36}$/); f.unmount();
});

test("si cambia el último pago al confirmar, la ficha exige revisarlo y no abre confirmación antigua", async () => {
  const payload = financialFixture(); payload.credits = [payload.credits[0]];
  const f = mount({ component: "FinancialPanel", props: { detail, actions: { attempts: {}, disabled: false, accessDenied: () => false, sendReceipt: async () => assert.fail("No debe enviar") } } });
  await f.advance(0); f.requests.at(-1).respond(payload); await f.flush();
  findButton(f, "Enviar recibo").props.onClick(); await f.flush();
  f.requests.at(-1).respond({ ...payload, credits: [{ ...payload.credits[0], lastPayment: { ...payload.credits[0].lastPayment, id: 99 } }] }); await f.flush();
  assert.equal(financialDialog(f).props.open, false); assert.ok(f.all().some(node => text(node).includes("Cambió el último pago"))); f.unmount();
});

test("gestiones e historial enlaza solo el crédito autorizado elegido y sigue disponible al recargar", async () => {
  const payload = financialFixture();
  const actions = { attempts: {}, disabled: false, accessDenied: () => false };
  const historyLink = f => f.all().find(node => node.type?.name === "next/link" && text(node).startsWith("Gestiones e historial"));
  const f = mount({ component: "FinancialPanel", props: { detail, actions } });
  assert.equal(historyLink(f), undefined);
  await f.advance(0); f.requests.at(-1).respond(payload); await f.flush();
  assert.equal(historyLink(f), undefined, "varios créditos requieren selección explícita");
  for (const id of [32, 31]) {
    f.all().find(node => node.type?.name === "Select").props.onChange({ target: { value: String(id) } }); await f.flush();
    assert.equal(historyLink(f).props.href, `/dashboard/aprobaciones/gestion-cartera?creditId=${id}`);
    assert.equal(historyLink(f).props.target, "_blank"); assert.equal(historyLink(f).props.rel, "noopener noreferrer");
  }
  f.unmount();
  const reloaded = mount({ component: "FinancialPanel", props: { detail, actions } });
  await reloaded.advance(0); reloaded.requests.at(-1).respond({ ...payload, credits: [payload.credits[0]] }); await reloaded.flush();
  assert.equal(historyLink(reloaded).props.href, "/dashboard/aprobaciones/gestion-cartera?creditId=31");
  assert.equal(reloaded.requests.filter(r => r.init.method === "POST").length, 0); reloaded.unmount();
});

test("prórroga exige compromiso explícito y una opción vigente del servidor antes del diálogo", async () => {
  const granted = [], payload = financialFixture(); payload.credits = [payload.credits[0]];
  const actions = { attempts: {}, disabled: false, accessDenied: () => false, grant: async input => { granted.push(input); return null; } };
  const f = mount({ component: "FinancialPanel", props: { detail, actions } });
  await f.advance(0); f.requests.at(-1).respond(payload); await f.flush();
  findButton(f, "Conceder prórroga").props.onClick(); await f.flush();
  const edit = (label, value) => {
    const group = f.all().find(node => node.type === "label" && text(node).startsWith(label));
    const input = nodes(group).find(node => node.props.onChange); input.props.onChange({ target: { value } });
  };
  edit("Días autorizados", "2"); await f.flush();
  edit("Motivo", "Acuerdo de pago verificado"); edit("Observación", "Cliente confirmó fecha y valor por chat"); await f.flush();
  assert.equal(findButton(f, "Revisar y confirmar").props.disabled, true);
  f.all().find(node => node.type === "form").props.onSubmit({ preventDefault() {} }); await f.flush();
  assert.equal(f.requests.length, 1, "no consulta ni concede sin compromiso confirmado");
  f.all().find(node => node.type === "input" && node.props.type === "checkbox").props.onChange({ target: { checked: true } }); await f.flush();
  assert.equal(findButton(f, "Revisar y confirmar").props.disabled, false);
  f.all().find(node => node.type === "form").props.onSubmit({ preventDefault() {} }); await f.flush();
  f.requests.at(-1).respond({ ...payload, version: 8 }); await f.flush();
  assert.equal(granted.length, 0); assert.equal(financialDialog(f).props.open, true);
  assert.match(financialDialog(f).props.description, /QA-031/); assert.match(financialDialog(f).props.description, /2 días/);
  assert.match(financialDialog(f).props.description, /gestión de cartera como Acuerdo de pago/);
  assert.match(financialDialog(f).props.description, /08:00 \(Bogotá\) del día siguiente al compromiso/);
  financialDialog(f).props.onConfirm(); await f.flush();
  assert.equal(granted.length, 1); assert.equal(granted[0].creditId, 31); assert.equal(granted[0].days, 2); assert.equal(granted[0].version, 8);
  assert.equal(granted[0].installmentNumber, payload.credits[0].extension.installmentNumber); assert.equal(granted[0].installmentDueDate, payload.credits[0].extension.dueDate);
  assert.equal(granted[0].promiseAmount, 30000); assert.equal(granted[0].promiseDate, payload.credits[0].extension.promise.date); f.unmount();
});

function financialField(f, label) {
  return nodes(f.all().find(node => node.type === "label" && text(node).startsWith(label))).find(node => node.props.onChange);
}
async function prepareFinancialDraft(f) {
  findButton(f, "Conceder prórroga").props.onClick(); await f.flush();
  for (const [label, value] of [["Días autorizados", "2"], ["Motivo", "Acuerdo de pago verificado"], ["Observación", "Cliente confirmó la fecha por chat"]]) {
    financialField(f, label).props.onChange({ target: { value } }); await f.flush();
  }
  f.all().find(node => node.type === "input" && node.props.type === "checkbox").props.onChange({ target: { checked: true } }); await f.flush();
}

test("si la cuota cambia durante la revisión, conserva el formulario y exige revisar la nueva antes del diálogo", async () => {
  const payload = financialFixture(); payload.credits = [payload.credits[0]];
  const actions = { attempts: {}, disabled: false, accessDenied: () => false, grant: async () => assert.fail("No debe conceder sin revisar") };
  const f = mount({ component: "FinancialPanel", props: { detail, actions } });
  await f.advance(0); f.requests.at(-1).respond(payload); await f.flush(); await prepareFinancialDraft(f);
  f.all().find(node => node.type === "form").props.onSubmit({ preventDefault() {} }); await f.flush();
  const changed = { ...payload, version: 8, credits: [{ ...payload.credits[0], extension: { ...payload.credits[0].extension, installmentNumber: 3, dueDate: "2099-01-02" } }] };
  f.requests.at(-1).respond(changed); await f.flush();
  assert.equal(financialDialog(f).props.open, false);
  assert.match(text(f.all()[0]), /Cambió la cuota pendiente/);
  assert.equal(financialField(f, "Motivo").props.value, "Acuerdo de pago verificado");
  assert.equal(financialField(f, "Observación").props.value, "Cliente confirmó la fecha por chat");
  assert.equal(f.all().find(node => node.type === "input" && node.props.type === "checkbox").props.checked, false);
  assert.equal(findButton(f, "Revisar y confirmar").props.disabled, true); f.unmount();
});

test("tras409 actualizar cuota conserva datos, no envía y requiere compromiso y nueva confirmación con otro UUID", async () => {
  const payload = financialFixture(); payload.credits = [payload.credits[0]]; const granted = [];
  const actions = { attempts: {}, disabled: false, accessDenied: () => false, grant: async input => {
    granted.push(input); actions.attempts = { extension: { input, phase: "failed", requiresReview: true, message: "La cuota pendiente cambió." } }; return null;
  } };
  const f = mount({ component: "FinancialPanel", props: { detail, actions } });
  await f.advance(0); f.requests.at(-1).respond(payload); await f.flush(); await prepareFinancialDraft(f);
  f.all().find(node => node.type === "form").props.onSubmit({ preventDefault() {} }); await f.flush(); f.requests.at(-1).respond(payload); await f.flush();
  financialDialog(f).props.onConfirm(); await f.flush();
  const first = granted[0]; assert.equal(granted.length, 1); assert.equal(financialDialog(f).props.open, false);
  assert.equal(f.all().find(node => node.type === "input" && node.props.type === "checkbox").props.checked, false);
  f.all().find(node => node.type === "input" && node.props.type === "checkbox").props.onChange({ target: { checked: true } }); await f.flush();
  assert.equal(findButton(f, "Revisar y confirmar").props.disabled, true, "revisar requiere primero refrescar el409");
  findButton(f, "Actualizar cuota y revisar").props.onClick(); await f.flush();
  const fresh = { ...payload, version: 9, credits: [{ ...payload.credits[0], extension: { ...payload.credits[0].extension, installmentNumber: 3 } }] };
  f.requests.at(-1).respond(fresh); await f.flush();
  assert.equal(granted.length, 1, "refrescar nunca envía"); assert.equal(financialDialog(f).props.open, false);
  for (const [label, expected] of [["Días autorizados", "2"], ["Motivo", first.reason], ["Observación", first.observation], ["Compromiso de pago", String(first.promiseAmount)], ["Fecha del compromiso", first.promiseDate]]) assert.equal(financialField(f, label).props.value, expected);
  assert.equal(findButton(f, "Revisar y confirmar").props.disabled, true);
  f.all().find(node => node.type === "input" && node.props.type === "checkbox").props.onChange({ target: { checked: true } }); await f.flush();
  f.all().find(node => node.type === "form").props.onSubmit({ preventDefault() {} }); await f.flush(); f.requests.at(-1).respond(fresh); await f.flush();
  assert.equal(granted.length, 1); assert.equal(financialDialog(f).props.open, true); assert.match(financialDialog(f).props.description, /cuota 3/);
  financialDialog(f).props.onConfirm(); await f.flush();
  assert.equal(granted.length, 2); assert.notEqual(granted[1].requestId, first.requestId);
  assert.equal(granted[1].installmentNumber, 3); assert.equal(granted[1].installmentDueDate, fresh.credits[0].extension.dueDate); assert.equal(granted[1].version, 9); f.unmount();
});

test("solo un resultado con gestión del mismo crédito anuncia el registro y enlaza al muro", async () => {
  const management = { id: "mg-1", creditId: extensionInput.creditId, nextFollowUpAt: "2026-11-02T13:00:00.000Z" };
  for (const supplied of [undefined, management, { ...management, creditId: 999 }]) {
    const root = mount(); await root.ready(); await root.select(); root.financial().grant(extensionInput); await root.flush();
    root.requests.at(-1).respond({ extension: { id: "ex-1", status: "APPROVED", expiresOn: "2026-11-02" }, unchanged: false, version: 5, management: supplied });
    await root.flush(); await root.completeReads();
    const expected = supplied?.creditId === extensionInput.creditId;
    assert.equal(Boolean(root.financial().attempts.extension.management), expected);
    assert.equal(root.financial().attempts.extension.message.includes("Gestión registrada en Gestión de cartera"), expected);
    const panel = mount({ component: "FinancialPanel", props: { detail, actions: root.financial() } });
    await panel.advance(0); panel.requests.at(-1).respond(financialFixture()); await panel.flush();
    const link = panel.all().find(node => node.type?.name === "next/link" && text(node).includes("Ver en Gestión de cartera"));
    assert.equal(Boolean(link), expected);
    if (expected) { assert.equal(link.props.href, `/dashboard/aprobaciones/gestion-cartera?creditId=${extensionInput.creditId}`); assert.match(text(panel.all()[0]), /Próximo seguimiento/); }
    panel.unmount(); root.unmount();
  }
});

test("etiqueta FINSERPAY depende de clasificación automática y jamás de un texto manual", () => {
  const f = mount();
  assert.equal(f.ui.CustomerBadge({ conversation: { ...chat, tags: ["FINSERPAY"], autoTags: [] } }), null);
  assert.equal(text(f.ui.CustomerBadge({ conversation: { ...chat, autoTags: ["FINSERPAY"] } })), "FINSERPAY");
  for (const reserved of ["finserpay", "FINSER PAY", "ＦＩＮＳＥＲＰＡＹ"]) assert.equal(f.ui.isReservedTag(reserved), true);
  assert.equal(f.ui.isReservedTag("Seguimiento"), false); f.unmount();
});

test("SSE solo declara conectado tras ready, agrupa eventos y conserva borrador y scroll", async () => {
  const f = mount({ sse: true }); await f.ready(); await f.select(); await f.change({ text: "Borrador sin enviar" });
  const source = f.sources.at(-1); assert.equal(source.url, "/api/atencion/events");
  assert.equal(f.all().some(node => node.props.role === "status" && text(node) === "Conectado"), false);
  const log = f.all().find(node => node.props.role === "log");
  const position = { scrollTop: 150, scrollHeight: 1000, clientHeight: 200 };
  log.props.ref.current = position; await f.advance(0); position.scrollTop = 150; log.props.onScroll(); await f.flush();
  source.emit("ready", { connected: true }); await f.flush();
  assert.ok(f.all().some(node => node.props.role === "status" && text(node) === "Conectado"));
  for (let i = 0; i < 10; i++) source.emit("invalidate", { reason: "conversation_changed" });
  await f.advance(250); assert.equal(f.requests.length, 4);
  f.requests[2].respond(inbox); f.requests[3].respond({ ...detail, messages: [{ ...outbound, id: "message-live", text: "Mensaje en tiempo real" }] });
  await f.flush(); await f.advance(0);
  assert.equal(f.composer().props.draft.text, "Borrador sin enviar"); assert.equal(position.scrollTop, 150);
  assert.ok(f.all().some(node => node.type?.name === "MessageContent" && node.props.text === "Mensaje en tiempo real"));
  await f.advance(20_000); assert.equal(f.requests.length, 4, "no hace polling adicional mientras está conectado");
  source.emit("degraded", {}); await f.flush(); await f.advance(20_000); assert.equal(f.requests.length, 6);
  f.unmount(); assert.ok(f.sources.every(item => item.closed));
});

test("SSE difiere eventos durante envío, limpia acceso al revocarse y cierra al ocultar la página", async () => {
  const f = mount({ sse: true }); await f.ready(); await f.select(); await f.change({ text: "Mensaje humano" });
  let source = f.sources.at(-1); source.emit("ready", { connected: true });
  f.composer().props.send(); await f.flush(); const sent = f.requests.at(-1);
  source.emit("invalidate", {}); await f.advance(1500); assert.equal(f.requests.length, 3);
  sent.respond({ message: { ...outbound, deliveryStatus: "accepted" } }); await f.flush(); await f.completeReads();
  await f.advance(1000); assert.equal(f.requests.length, 7); await f.completeReads();
  f.environment.visibilityState = "hidden"; f.dispatch("document", "visibilitychange"); await f.flush();
  assert.equal(source.closed, true); const count = f.requests.length; await f.advance(20000); assert.equal(f.requests.length, count);
  f.environment.visibilityState = "visible"; f.dispatch("document", "visibilitychange"); await f.flush();
  source = f.sources.at(-1); source.emit("unauthorized", {}); await f.flush(); await f.advance(0);
  assert.equal(source.closed, true); assert.equal(f.composer(), undefined); assert.equal(f.financial(), undefined);
  await f.advance(20000); assert.equal(f.requests.length, count); f.unmount();
});

test("SSE abierto pero silencioso reactiva la consulta y reemplaza una sola conexión", async () => {
  const f = mount({ sse: true }); await f.ready(); await f.select();
  const first = f.sources.at(-1); first.emit("ready", { connected: true }); await f.flush();
  await f.advance(40_000); assert.equal(f.requests.length, 2); assert.equal(first.closed, false);
  await f.advance(20_000); assert.equal(f.requests.length, 4); assert.equal(first.closed, true);
  assert.equal(f.sources.filter(source => !source.closed).length, 1);
  assert.ok(f.all().some(node => node.props.role === "status" && text(node) === "Reconectando…"));
  const replacement = f.sources.at(-1); replacement.emit("ready", { connected: true }); await f.flush(); await f.completeReads();
  for (let i = 0; i < 4; i++) { await f.advance(15_000); replacement.emit("heartbeat", { at: new Date().toISOString(), connected: true }); await f.flush(); }
  assert.equal(replacement.closed, false); assert.equal(f.requests.length, 4); f.unmount();
});

test("la navegación compartida respeta central y analista nominal sin simular permisos administrativos", async () => {
  const central = mount(); await central.ready();
  const navigation = central.all().find(node => node.type?.name === "@/app/dashboard/_components/finser-navigation");
  assert.equal(navigation.props.admin, true); assert.equal(navigation.props.adminCentral, true);
  assert.equal(navigation.props.rolUsuario, "ADMIN"); assert.equal(navigation.props.variant, "administration");
  central.unmount();
  const analyst = mount({ actor: { key: "analyst:8", name: "Analista nominal", central: false, admin: false, analyst: true } }); await analyst.ready();
  assert.equal(analyst.all().some(node => node.type?.name === "@/app/dashboard/_components/finser-navigation"), false);
  const analystNavigation = analyst.all().find(node => node.type?.name === "@/app/dashboard/aprobaciones/analyst-navigation");
  assert.equal(analystNavigation.props.userRole, "ANALISTA_APROBACION"); assert.equal(analystNavigation.props.centralAdmin, false);
  assert.ok(analyst.all().some(node => node.props.href === "/dashboard/aprobaciones/centro")); analyst.unmount();
});

test("abrir y cerrar ficha conserva el chat, el borrador y la instancia de seguimiento", async () => {
  const f = mount(); await f.ready(); await f.select(); await f.change({ text: "Borrador conservado al consultar el crédito" });
  assert.notEqual(f.all().find(node => node.type?.name === "AttentionObservedRead").key, f.composer().key, "el lector y composer hermanos necesitan claves distintas");
  const sidePanel = () => f.all().find(node => node.type?.name === "@/app/_components/finser-side-panel");
  const contact = () => f.all().find(node => node.type?.name === "CustomerPanel");
  assert.equal(sidePanel().props.open, false); assert.equal(sidePanel().props.keepMounted, true);
  assert.equal(contact().props.board, null, "la ubicación no se consulta con la ficha cerrada");
  const instance = contact().key;
  f.all().find(node => node.type?.name === "Button" && text(node).trim() === "Ficha").props.onClick(); await f.flush();
  assert.equal(sidePanel().props.open, true); assert.equal(contact().key, instance);
  assert.equal(contact().props.board.props.conversationId, detail.conversation.id);
  assert.equal(contact().props.board.props.actorKey, actor.key);
  assert.equal(contact().props.board.props.active, true);
  sidePanel().props.onClose(); await f.flush();
  assert.equal(sidePanel().props.open, false); assert.equal(contact().key, instance);
  assert.equal(contact().props.board, null, "cerrar ficha desmonta solo el control de ubicación");
  assert.equal(f.composer().props.draft.text, "Borrador conservado al consultar el crédito"); f.unmount();
});

test("colas y etiqueta conservan página y borrador durante invalidaciones SSE", async () => {
  const f = mount({ sse: true }); await f.ready(); await f.select(); await f.change({ text: "Borrador antes del filtro" });
  const filters = () => f.all().find(node => node.type?.name === "AttentionWorkFilters");
  filters().props.change("unread", "Seguimiento"); await f.flush(); await f.advance(250);
  let read = f.requests.at(-1); assert.match(read.url, /filter=unread/); assert.match(read.url, /tag=Seguimiento/); assert.match(read.url, /page=1/);
  read.respond({ ...inbox, total: 81 }); await f.flush();
  f.all().find(node => node.props["aria-label"] === "Página siguiente").props.onClick(); await f.flush(); await f.advance(250);
  read = f.requests.at(-1); assert.match(read.url, /page=2/); read.respond({ ...inbox, total: 81, page: 2 }); await f.flush();
  const stream = f.sources.at(-1); stream.emit("ready", { connected: true }); stream.emit("invalidate"); await f.advance(250);
  const refresh = f.requests.filter(request => !request.done && request.url.includes("?")).at(-1);
  assert.match(refresh.url, /filter=unread/); assert.match(refresh.url, /page=2/); assert.match(refresh.url, /tag=Seguimiento/);
  await f.completeReads(); assert.equal(f.composer().props.draft.text, "Borrador antes del filtro"); assert.equal(filters().props.filter, "unread"); assert.equal(filters().props.tag, "Seguimiento"); f.unmount();
});


test("escribir en un historial de500 mensajes conserva sus elementos y evita volver a formatearlos", async () => {
  const counters = { constructors: 0, formats: 0 };
  const intl = { NumberFormat: Intl.NumberFormat, DateTimeFormat: function (...args) {
    counters.constructors++; const formatter = new Intl.DateTimeFormat(...args);
    return { format(value) { counters.formats++; return formatter.format(value); } };
  } };
  const f = mount({ intl }); await f.ready();
  const messages = Array.from({ length: 500 }, (_, index) => ({ ...outbound, id: "message-" + index, text: "Texto de prueba " + index }));
  await f.select({ ...detail, messages });
  const history = () => f.all().find(node => node.props["data-attention"] === "messages").props.children[0];
  const original = history(), formats = counters.formats;
  await f.change({ text: "Primera letra" }); await f.change({ text: "Sigo escribiendo sin esperar el historial" });
  assert.equal(history(), original, "la edición no debe reconstruir quinientas burbujas");
  assert.equal(counters.constructors, 4, "los formatos de fecha se crean una vez por módulo");
  assert.ok(counters.formats - formats < 20, "solo se reformatea la pequeña bandeja, no el historial completo");
  f.unmount();
});

test("al enviar aparece Enviando inmediatamente, cierra la preparación y mantiene el mismo intento al navegar", async () => {
  const f = mount(); await f.ready(); await f.select();
  const file = new File(["imagen de prueba"], "foto.jpg", { type: "image/jpeg" });
  await f.change({ text: "Pie que no se pierde", file }); f.composer().props.send(); await f.flush();
  const post = f.requests.find(request => request.init.method === "POST");
  const pending = () => f.all().find(node => node.type?.name === "SendingReplyBubble");
  assert.ok(pending()); assert.equal(pending().props.attempt.requestId, post.init.body.get("requestId"));
  const bubble = f.ui.SendingReplyBubble(pending().props);
  assert.match(text(bubble), /Enviando/); assert.doesNotMatch(text(bubble), /Aceptado|Entregado|Leído/);
  assert.equal(pending().props.attempt.draft.file, file); assert.equal(f.composer().props.draft.file, file);
  assert.equal(f.dropSurface().props.previewOpen, false, "la preparación debe dejar visible la burbuja que se está enviando");
  const editor = mount({ component: "ReplyComposer", props: { ...f.composer().props } });
  assert.equal(editor.all().find(node => node.type === "form").props["data-media-preview"], false);
  assert.equal(editor.all().find(node => node.type === "textarea").props.value, "");
  assert.ok(!editor.all().some(node => node.props["data-attention"] === "media-preview")); editor.unmount();
  await f.select({ ...detail, conversation: other }); assert.equal(pending(), undefined);
  f.composer().props.send(); await f.flush(); assert.equal(f.requests.filter(request => request.init.method === "POST").length, 1);
  await f.select(); assert.equal(pending().props.attempt.requestId, post.init.body.get("requestId"));
  post.fail(); await f.flush(); assert.equal(pending(), undefined);
  assert.equal(f.composer().props.draft.file, file); assert.equal(f.composer().props.draft.text, "Pie que no se pierde");
  assert.equal(f.composer().props.draft.locked, true); assert.match(f.composer().props.draft.error, /Consulta el estado/); f.unmount();
});

test("aceptación lenta del chat anterior no añade su mensaje ni borra el borrador del chat abierto", async () => {
  const f = mount(); await f.ready(); await f.select(); await f.change({ text: "Mensaje A" });
  await f.select({ ...detail, conversation: other }); await f.change({ text: "Borrador B" });
  await f.select(); f.composer().props.send(); await f.flush(); const post = f.requests.find(request => request.init.method === "POST");
  await f.select({ ...detail, conversation: other }); post.respond({ message: { ...outbound, deliveryStatus: "accepted" } }); await f.flush();
  assert.equal(f.composer().props.detail.conversation.id, other.id); assert.equal(f.composer().props.draft.text, "Borrador B");
  assert.ok(!f.composer().props.detail.messages.some(message => message.id === outbound.id));
  assert.ok(!f.all().some(node => node.type?.name === "SendingReplyBubble"));
  await f.select(); assert.equal(f.composer().props.draft.text, ""); f.unmount();
});

test("revocar acceso o cambiar actor durante un envío descarta la burbuja y su respuesta tardía", async () => {
  for (const mode of ["revoked", "actor"]) {
    const f = mount(); await f.ready(); await f.select(); await f.change({ text: "Mensaje del actor anterior" });
    f.composer().props.send(); await f.flush(); const post = f.requests.find(request => request.init.method === "POST");
    f.all().find(node => node.props["aria-label"] === "Actualizar").props.onClick(); await f.flush();
    const read = f.requests.filter(request => !request.done && request.url.startsWith("/api/atencion?")).at(-1);
    if (mode === "revoked") read.respond({ error: "Sin autorización" }, 403);
    else read.respond({ ...inbox, actor: { ...actor, key: "admin:2", name: "Otro administrador" } });
    await f.flush(); assert.ok(post.init.signal.aborted);
    post.respond({ message: { ...outbound, deliveryStatus: "accepted" } }); await f.flush();
    assert.ok(!f.all().some(node => node.type?.name === "SendingReplyBubble")); assert.equal(f.composer(), undefined);
    if (mode === "actor") { await f.select(); assert.equal(f.composer().props.draft.text, ""); }
    f.unmount();
  }
});

test("la bandeja pide resumen solo cuando se abre la vista Resumen", async () => {
  const f = mount(); await f.ready();
  assert.equal(new URL(f.requests[0].url, "https://finserpay.test").searchParams.get("dashboard"), "0");
  f.all().find(node => node.type === "button" && text(node) === "Resumen").props.onClick({ currentTarget: { closest: () => null } }); await f.flush(); await f.advance(250);
  const request = f.requests.filter(item => item.url.startsWith("/api/atencion?")).at(-1);
  assert.equal(new URL(request.url, "https://finserpay.test").searchParams.get("dashboard"), "1"); f.unmount();
});


test("historial recibido antes del POST conserva una sola copia confirmada y separa el progreso del envío", async () => {
  const f = mount(); await f.ready(); await f.select(); await f.change({ text: "Mensaje confirmado por webhook" });
  f.composer().props.send(); await f.flush(); const post = f.requests.find(request => request.init.method === "POST");
  await f.select({ ...detail, conversation: other });
  const confirmed = { ...outbound, text: "Mensaje confirmado por webhook", deliveryStatus: "accepted" };
  await f.select({ ...detail, conversation: { ...chat, version: chat.version + 1 }, messages: [confirmed] });
  const log = () => f.all().find(node => node.props["data-attention"] === "messages");
  const contents = () => nodes(log()).filter(node => node.type?.name === "MessageContent" && node.props.text === confirmed.text);
  assert.equal(contents().length, 1);
  assert.ok(!nodes(log()).some(node => node.type?.name === "SendingReplyBubble"), "el progreso no se mezcla con mensajes confirmados");
  assert.ok(f.all().some(node => node.type?.name === "SendingReplyBubble"));
  post.respond({ message: confirmed }); await f.flush();
  assert.equal(contents().length, 1); assert.ok(!f.all().some(node => node.type?.name === "SendingReplyBubble")); f.unmount();
});

test("consultar o descartar un intento no repone datos privados cuando se revoca el acceso", async () => {
  for (const action of ["resolve", "discard"]) {
    const f = mount({ sse: true }); await f.ready(); await f.select(); await f.change({ text: "Intención privada" });
    f.composer().props.send(); await f.flush(); f.requests.find(request => request.init.method === "POST").fail(); await f.flush();
    f.composer().props.resolve(); await f.flush();
    if (action === "discard") { f.requests.at(-1).respond({ message: null }); await f.flush(); f.composer().props.discard(); await f.flush(); }
    const request = f.requests.at(-1); f.sources.at(-1).emit("unauthorized"); await f.flush();
    assert.ok(request.init.signal.aborted);
    request.respond(action === "resolve" ? { message: { ...outbound, deliveryStatus: "failed" } } : { cancelled: true }); await f.flush();
    assert.equal(f.composer(), undefined); assert.ok(!f.all().some(node => node.type?.name === "SendingReplyBubble")); f.unmount();
  }
});


test("un poll correcto con otro actor retira el chat anterior y descarta su detalle paralelo tardío", async () => {
  const f = mount({ sse: true }); await f.ready(); await f.select(); await f.change({ text: "Borrador del perfil anterior" });
  f.composer().props.send(); await f.flush(); f.requests.find(request => request.init.method === "POST").fail(); await f.flush();
  assert.equal(f.composer().props.draft.locked, true);
  const stream = f.sources.at(-1); stream.emit("invalidate"); await f.advance(250);
  const list = f.requests.filter(request => !request.done && request.url.startsWith("/api/atencion?")).at(-1);
  const oldDetail = f.requests.filter(request => !request.done && request.url === "/api/atencion/" + chat.id).at(-1);
  assert.ok(list); assert.ok(oldDetail);
  list.respond({ ...inbox, actor: { ...actor, key: "admin:2", name: "Nuevo perfil" } }); await f.flush();
  assert.equal(f.composer(), undefined); assert.equal(stream.closed, true);
  oldDetail.respond({ ...detail, messages: [outbound] }); await f.flush();
  assert.equal(f.composer(), undefined, "el detalle de la identidad anterior no debe restaurarse");
  await f.select(); assert.equal(f.composer().props.draft.text, ""); assert.equal(f.composer().props.draft.locked, false); f.unmount();
});


test("Equipo conserva sus cargas reales al abrir y durante las actualizaciones en vivo", async () => {
  const f = mount({ sse: true }); await f.ready();
  f.all().find(node => node.type === "button" && text(node) === "Equipo").props.onClick({ currentTarget: { closest: () => null } }); await f.flush(); await f.advance(250);
  const initial = f.requests.filter(request => !request.done && request.url.startsWith("/api/atencion?")).at(-1);
  assert.equal(new URL(initial.url, "https://finserpay.test").searchParams.get("dashboard"), "1");
  const payload = { ...inbox, dashboard: { team: [{ key: "analyst:9", name: "Analista real de prueba", assigned: 4, pending: 2 }], daily: [], activity: [], activeConversations: [] } };
  initial.respond(payload); await f.flush();
  const team = () => f.all().find(node => node.type?.name === "TeamRows").props.team;
  assert.equal(team()[0].name, "Analista real de prueba"); assert.equal(team()[0].assigned, 4);
  f.sources.at(-1).emit("invalidate"); await f.advance(250);
  const poll = f.requests.filter(request => !request.done && request.url.startsWith("/api/atencion?")).at(-1);
  assert.equal(new URL(poll.url, "https://finserpay.test").searchParams.get("dashboard"), "1");
  poll.respond(payload); await f.flush(); assert.equal(team()[0].assigned, 4); assert.equal(team()[0].pending, 2); f.unmount();
});


test("el menú de adjuntos se cierra al preparar archivos y al enviar sin modificar el borrador ni forzar foco", async () => {
  const draft = { text: "Pie conservado", file: null, locked: false, replyTo: null, error: "" };
  let changes = 0, focuses = 0;
  const f = mount({ component: "ReplyComposer", props: { detail, draft, busy: false, actorKey: actor.key, change() { changes++; } } });
  const menu = { open: true, removeAttribute(name) { assert.equal(name, "open"); this.open = false; } };
  f.all().find(node => node.type === "details").props.ref.current = menu;
  f.all().find(node => node.type === "textarea").props.ref.current = { focus() { focuses++; } };
  const file = new File(["sticker"], "sticker.webp", { type: "image/webp" });
  f.setProps({ draft: { ...draft, file } }); await f.flush();
  assert.equal(menu.open, false); assert.equal(focuses, 1);
  assert.equal(f.all().find(node => node.type === "textarea").props.value, draft.text);
  menu.open = true;
  f.setProps({ draft: { ...draft, file, locked: true }, submitting: true, busy: true }); await f.flush();
  assert.equal(menu.open, false); assert.equal(focuses, 1, "iniciar el envío no fuerza el foco al campo deshabilitado");
  assert.equal(changes, 0, "cerrar las opciones no cambia ni quita el archivo guardado por el intento"); f.unmount();
});

test("la tarjeta de plantilla presenta botones históricos como texto y conserva el estado de entrega", async () => {
  const f = mount(); await f.ready();
  const body = "Prueba de recordatorio";
  const buttons = ["Consultar cuota", "Ya realicé el pago", "No enviar mensajes"];
  const attachment = { kind: "image", url: `/api/atencion/${chat.id}/messages/${outbound.id}/media` };
  await f.select({ ...detail, messages: [{ ...outbound, deliveryStatus: "read", attachment,
    text: [body, ...buttons].join("\n"), template: { body, footer: null, buttons } }] });
  const card = f.all().find(node => node.type === "article" && node.props["data-template"] === true);
  assert.ok(card);
  const rowList = nodes(card).find(node => node.props["aria-label"] === "Botones recibidos por el cliente");
  assert.deepEqual(nodes(rowList).filter(node => node.type === "li").map(text), buttons);
  assert.ok(nodes(rowList).every(node => !node.props.onClick && !node.props.href));
  const content = nodes(card).find(node => node.type?.name === "MessageContent");
  assert.equal(content.props.text, body);
  assert.equal(content.props.media.url, attachment.url);
  const delivery = nodes(card).find(node => node.type?.name === "MessageDelivery");
  assert.match(text(f.ui.MessageDelivery(delivery.props)), /Leído/);
  assert.equal(f.requests.filter(request => request.init.method === "POST").length, 0);
  f.unmount();
});

test("el recibo del sistema conserva el texto, la entrega real y una descarga con el nombre exacto", async () => {
  const f = mount(); await f.ready();
  const fileName = "recibo-de-pago-con-un-nombre-largo-de-prueba.pdf";
  const url = `/api/atencion/${chat.id}/messages/${outbound.id}/media`;
  const attachment = { kind: "document", url, fileName, mimeType: "application/pdf" };
  const receipt = { ...outbound, system: true, author: "Sistema FINSER PAY", text: "*Gracias por tu pago*\nTu pago quedó registrado.", deliveryStatus: "read", attachment };
  const ordinary = { ...outbound, id: "00000000-0000-4000-8000-000000000008", author: "Sistema FINSER PAY" };
  await f.select({ ...detail, messages: [receipt, ordinary] });
  const message = id => f.all().find(node => node.props.id === `attention-message-${id}`);
  assert.equal(message(receipt.id).props["data-message-kind"], "system");
  assert.equal(message(ordinary.id).props["data-message-kind"], "text");
  const footer = nodes(message(receipt.id)).find(node => node.type === "footer");
  const delivery = nodes(footer).find(node => node.type?.name === "MessageDelivery");
  assert.match(text(f.ui.MessageDelivery(delivery.props)), /Leído/);
  const body = f.ui.MessageContent({ text: receipt.text, media: attachment, dapta: false });
  const file = nodes(body).find(node => node.props["data-attention"] === "attachment-row");
  assert.match(text(file), new RegExp(fileName));
  const link = nodes(file).find(node => node.type === "a");
  assert.equal(link.props.href, url);
  assert.equal(link.props.download, fileName);
  assert.equal(text(link), "Descargar");
  f.unmount();
});
