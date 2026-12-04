import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";

const compiled = ts.transpileModule(readFileSync(new URL("../app/dashboard/aprobaciones/excepciones-mora/mora-exception-requests-client.tsx", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
}).outputText;

function harness({ centralAdmin = true, product = "IPHONE", detailProduct = product, deferDetails = false, compliance, detailComplianceById = {}, extraCandidates = false, deferCreates = false, createFailures = 0 } = {}) {
  const components = Object.fromEntries(["Badge", "Button", "Card", "DataTable", "EmptyState", "Input", "LoadingState", "PageHeader", "Select", "StatusPill", "Tabs"]
    .map(name => [name, Object.defineProperty(() => null, "name", { value: name })]));
  const ConfirmDialog = () => null, MoraSupports = () => null;
  const stubs = new Set([...Object.values(components), ConfirmDialog, MoraSupports]);
  const node = (type, props) => typeof type === "function" && !stubs.has(type) ? type(props) : { type, props };
  const slots = [], effects = [], requests = [], scrolls = [];
  const pendingDetails = new Map(), pendingCreates = [];
  let cursor = 0, dirty = false, tree, createCount = 0, uuid = 0;
  const same = (before, after) => before?.length === after?.length && before.every((value, index) => Object.is(value, after[index]));
  const hooks = {
    useState(initial) {
      const index = cursor++; slots[index] ||= { value: typeof initial === "function" ? initial() : initial };
      return [slots[index].value, next => { const value = typeof next === "function" ? next(slots[index].value) : next; dirty ||= !Object.is(value, slots[index].value); slots[index].value = value; }];
    },
    useRef(initial) { const index = cursor++; slots[index] ||= { current: initial }; return slots[index]; },
    useCallback(value, dependencies) { const index = cursor++; if (!slots[index] || !same(slots[index].dependencies, dependencies)) slots[index] = { value, dependencies }; return slots[index].value; },
    useEffect(callback, dependencies) {
      const index = cursor++;
      if (!slots[index] || !same(slots[index].dependencies, dependencies)) {
        const previous = slots[index]; slots[index] = { dependencies };
        effects.push(() => { previous?.cleanup?.(); slots[index].cleanup = callback(); });
      }
    },
  };
  // Deliberately contradictory references: the product must come only from the server field.
  const credit = { id: 77, producto: product, folio: "FC-77", numeroSadmin: "0100000077", clienteNombre: "Cliente de prueba", clienteDocumento: "00111222333", clienteTelefono: "3209998877", equipo: "IPHONE ANDROID MODELO", imei: "001234567890123", aliadoNombre: "Aliado de prueba", valorVencido: 100000, diasMora: 3 };
  const item = { id: "request-77", creditoId: 77, type: "EXCEPCION", status: "APPROVED", version: 1, centralDirect: true, expiresOn: "2026-10-21", reason: "Motivo registrado", observation: "", promiseAmount: null, promiseDate: null, installmentNumber: null, installmentDueDate: null, createdByName: "Administrador", createdAt: "2026-10-18T12:00:00Z", credit };
  const secondCredit = { ...credit, id: 88, folio: "FC-88", numeroSadmin: null, clienteNombre: "Cliente pendiente", clienteDocumento: "00222333444", producto: "ANDROID" };
  const secondItem = { ...item, id: "request-88", creditoId: 88, type: "PRORROGA", status: "PENDING", version: 4, centralDirect: false, expiresOn: "2026-11-19", createdByName: "Analista de prueba", credit: secondCredit };
  const items = deferDetails ? [item, secondItem] : [item];
  const list = { ok: true, items, page: 1, pageSize: 25, total: items.length, totalPages: 1 };
  const loaded = { exports: {} };
  runInNewContext(compiled, {
    module: loaded, exports: loaded.exports, AbortController, URLSearchParams, Intl, Date, Number, Error,
    crypto: { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` },
    window: { scrollY: 420, scrollTo: position => scrolls.push(position.top) },
    fetch: async (url, options = {}) => {
      requests.push({ url, method: options.method || "GET", body: options.body });
      let payload;
      if (url === "/api/aprobaciones/excepciones-mora" && options.method === "POST") {
        const attempt = ++createCount, body = JSON.parse(options.body);
        if (deferCreates) await new Promise(resolve => pendingCreates.push(resolve));
        if (attempt <= createFailures) return { ok: false, status: 409, json: async () => ({ ok: false, error: "El bloqueo cambió. Actualiza el expediente antes de autorizar." }) };
        return { ok: true, json: async () => ({ ok: true, item: { ...item, creditoId: body.creditoId, type: body.type, expiresOn: body.expiresOn } }) };
      }
      const target = items.find(entry => url === "/api/aprobaciones/excepciones-mora/" + entry.id);
      if (target) {
        const replacement = deferDetails
          ? await new Promise(resolve => pendingDetails.set(target.id, { resolve, signal: options.signal }))
          : undefined;
        const result = items.find(entry => entry.id === replacement) ?? target;
        payload = { ok: true, item: result, history: [], compliance: detailComplianceById[result.id], credit: result === item ? { ...credit, producto: detailProduct } : secondCredit };
      } else if (url.includes("/creditos?q=") || url.startsWith("/api/aprobaciones/cartera-mora?q=")) payload = { ok: true, items: extraCandidates ? [credit, secondCredit] : [credit] };
      else if (url.includes("?creditoId=")) {
        const selected = new URLSearchParams(url.split("?")[1]).get("creditoId") === "88" ? secondCredit : credit;
        payload = { ...list, credit: selected, eligibility: { compliance, promise: { amount: 100000, date: "2026-10-21" }, excepcion: { canRequest: true }, prorroga: { canRequest: true } } };
      }
      else if (url.startsWith("/api/aprobaciones/excepciones-mora?")) payload = list;
      else throw new Error("Petición inesperada: " + url);
      return { ok: true, json: async () => payload };
    },
    require(name) {
      if (name === "react") return hooks;
      if (name === "react/jsx-runtime") return { jsx: node, jsxs: node, Fragment: "fragment" };
      if (name === "next/link") return { default: props => node("a", props) };
      if (name === "next/image") return { default: props => node("img", props) };
      if (name === "lucide-react") return new Proxy({}, { get: (_, key) => props => node("svg", { ...props, "data-icon": key }) });
      if (name === "@/app/_components/finser-ui") return components;
      if (name === "@/app/_components/finser-confirm-dialog") return { default: ConfirmDialog };
      if (name === "@/app/_components/finser-side-panel") return { default: props => props.open ? node("aside", props) : null };
      if (name === "@/app/_components/mora-prorroga-compliance") return { MoraProrrogaComplianceAlert: props => props.compliance && props.compliance.phase !== "NONE" ? node("section", { "data-compliance-request": props.compliance.requestId }) : null, MoraProrrogaComplianceSettings: () => null };
      if (name === "@/lib/colombia-date") return { colombiaDateKey: () => "2026-10-18" };
      if (name === "../mora-supports") return { default: MoraSupports };
      if (name.endsWith(".module.css")) return { default: new Proxy({}, { get: (_, key) => key }) };
      throw new Error("Importación inesperada: " + name);
    },
  });
  const children = value => value.props?.children ?? value.props?.actions;
  const nodes = value => Array.isArray(value) ? value.flatMap(nodes) : !value || typeof value !== "object" ? [] : [value, ...nodes(children(value))];
  const text = value => Array.isArray(value) ? value.map(text).join(" ") : typeof value === "string" ? value : value && typeof value === "object" ? text(children(value)) : "";
  const paint = () => { dirty = false; cursor = 0; tree = loaded.exports.default({ centralAdmin }); };
  const render = () => { let count = 0; do { paint(); effects.splice(0).forEach(callback => callback()); if (++count > 20) throw new Error("Render no estable"); } while (dirty); };
  const find = predicate => nodes(tree).find(predicate);
  const byClass = (className, root = tree) => nodes(root).find(value => value.props?.className === className);
  const button = label => find(value => value.type === components.Button && text(value.props.children).trim() === label);
  const rowButton = (name = credit.clienteNombre) => find(value => ["button", components.Button].includes(value.type) && value.props["aria-label"]?.split(", crédito ")[0] === "Ver detalle de " + name);
  const rowTriggers = new Map();
  const activate = (target, flushEffects = true) => {
    assert.ok(target);
    assert.equal(Boolean(target.props.disabled), false);
    const label = target.props["aria-label"];
    if (!rowTriggers.has(label)) rowTriggers.set(label, { isConnected: true, focus() { this.focused = true; } });
    target.props.onClick({ currentTarget: rowTriggers.get(label) });
    if (flushEffects) render();
    else paint();
  };
  const openDetail = (name, flushEffects) => activate(rowButton(name), flushEffects);
  const detail = () => find(value => value.type === "aside" && value.props["aria-labelledby"] === "mora-detail-title");
  const settle = async () => { for (let index = 0; index < 4; index++) { await setImmediate(); render(); } };
  const click = label => { const target = button(label); assert.ok(target, label); assert.equal(Boolean(target.props.disabled), false); target.props.onClick(); render(); };
  const start = async () => { render(); await settle(); };
  const searchCandidates = async () => {
    click("Nueva solicitud");
    const input = find(value => value.type === components.Input && value.props["aria-label"] === (centralAdmin ? "Buscar crédito" : "Buscar crédito en mora"));
    input.props.onChange({ target: { value: "00111222333" } }); render();
    byClass("candidateSearch").props.onSubmit({ preventDefault() {} }); await settle();
  };
  const label = name => find(value => value.type === "label" && text(value).trim().startsWith(name));
  const field = name => nodes(label(name)).find(value => value.type === components.Input || value.type === "textarea" || value.type === "input");
  const change = (name, value) => { const input = field(name); assert.ok(input, name); input.props.onChange({ target: input.props.type === "checkbox" ? { checked: value } : { value } }); render(); };
  const dialog = () => find(value => value.type === ConfirmDialog && value.props.open);
  const selectCandidate = async (index = 0) => { nodes(byClass("candidates")).filter(value => value.type === "button")[index].props.onClick(); render(); await settle(); };
  const submitCreate = async () => { byClass("form").props.onSubmit({ preventDefault() {} }); render(); await settle(); };
  return { start, settle, click, find, byClass, nodes, text, requests, searchCandidates, render, openDetail, rowButton, rowTriggers, detail, pendingDetails, button, scrolls,
    field, change, dialog, selectCandidate, submitCreate, pendingCreates, setCompliance(value) { compliance = value; } };
}

for (const [product, label, icon] of [["IPHONE", "iPhone", "/assets/dashboard/apple.svg"], ["ANDROID", "Android", "/assets/dashboard/android.svg"], [null, "Sin identificar", null]]) {
  test(`listado: producto ${product ?? "desconocido"} usa el dato canónico y preserva los identificadores`, async () => {
    const ui = harness({ product }); await ui.start();
    const table = ui.byClass("table");
    assert.deepEqual(ui.nodes(table).filter(node => node.type === "th" && node.props.scope === "col").map(node => ui.text(node)), ["Cliente / Crédito", "Producto", "Tipo", "Vencimiento", "Estado"]);
    const row = ui.nodes(table).find(node => node.type === "tbody");
    const cells = ui.nodes(row).filter(node => node.type === "td" || (node.type === "th" && node.props.scope === "row"));
    assert.equal(ui.text(ui.byClass("product", cells[1])).trim(), label);
    assert.match(ui.text(cells[0]), /Cliente de prueba/);
    assert.match(ui.text(cells[0]), /0100000077/);
    assert.equal(ui.rowButton().props["aria-expanded"], false);
    const image = ui.nodes(cells[1]).find(node => node.type === "img");
    if (icon) { assert.equal(image.props.src, icon); assert.equal(image.props.alt, ""); }
    else { assert.equal(image, undefined); assert.ok(ui.nodes(cells[1]).find(node => node.type === "svg" && node.props["data-icon"] === "Smartphone")); }
    assert.ok(ui.requests.every(request => request.method === "GET"));
  });

  test(`detalle: producto ${product ?? "desconocido"} se muestra junto al equipo sin modificar la solicitud`, async () => {
    const ui = harness({ product: "ANDROID", detailProduct: product }); await ui.start(); ui.openDetail(); await ui.settle();
    const detail = ui.detail();
    assert.match(ui.text(detail), /Producto/); assert.equal(ui.text(ui.byClass("product", detail)).trim(), label);
    assert.match(ui.text(detail), /001234567890123/);
    assert.match(ui.text(detail), /00111222333/); assert.match(ui.text(detail), /FC-77/);
    assert.ok(ui.requests.every(request => request.method === "GET"));
  });
}

test("la ficha y sus acciones siguen a la fila activa aunque la respuesta anterior llegue de última", async () => {
  const ui = harness({ deferDetails: true });
  await ui.start();
  const all = () => ui.find(node => node.props.role === "tab" && ui.text(node) === "Todas");
  assert.equal(all().props["aria-selected"], true);
  const search = () => ui.find(node => node.props["aria-label"] === "Buscar por nombre, cédula o crédito");
  search().props.onChange({ target: { value: "Cliente" } });
  ui.render();
  ui.byClass("search").props.onSubmit({ preventDefault() {} });
  await ui.settle();
  assert.ok(ui.requests.some(request => new URL(request.url, "https://example.test").searchParams.get("q") === "Cliente"));
  ui.openDetail("Cliente de prueba");
  assert.equal(ui.rowButton().props["aria-expanded"], true);
  assert.equal(ui.button("Editar solicitud"), undefined);

  ui.openDetail("Cliente pendiente");
  assert.equal(ui.rowButton().props["aria-expanded"], false);
  assert.equal(ui.rowButton("Cliente pendiente").props["aria-expanded"], true);
  assert.equal(ui.button("Aprobar"), undefined);
  assert.equal(ui.button("Editar solicitud"), undefined);
  assert.equal(ui.pendingDetails.get("request-77").signal.aborted, true);
  assert.match(ui.text(ui.byClass("table")), /FC-88/);

  ui.pendingDetails.get("request-88").resolve();
  await ui.settle();
  const current = () => ui.text(ui.detail());
  assert.match(current(), /Cliente pendiente/);
  assert.match(current(), /FC-88/);
  assert.match(current(), /19(?:\/11\/|\s+(?:de\s+)?nov\S*\s+(?:de\s+)?)2026/i);
  assert.ok(ui.button("Aprobar"));
  assert.ok(ui.button("Rechazar"));

  ui.pendingDetails.get("request-77").resolve();
  await ui.settle();
  assert.match(current(), /Cliente pendiente/);
  assert.doesNotMatch(current(), /Cliente de prueba|FC-77|21\/10\/2026/);
  assert.ok(ui.button("Aprobar"));

  // The previous detail stops being actionable immediately, before any new response.
  ui.openDetail("Cliente de prueba", false);
  assert.doesNotMatch(current(), /Cliente pendiente|FC-88/);
  assert.equal(ui.button("Aprobar"), undefined);
  assert.equal(ui.button("Editar solicitud"), undefined);
  ui.render();
  ui.pendingDetails.get("request-77").resolve();
  await ui.settle();
  assert.match(current(), /Cliente de prueba/);
  assert.match(current(), /FC-77/);
  assert.ok(ui.button("Editar solicitud"));
  assert.equal(ui.button("Aprobar"), undefined);

  const close = ui.nodes(ui.detail()).find(node => node.props["aria-label"] === "Cerrar detalle");
  assert.ok(close);
  close.props.onClick();
  ui.render();
  assert.equal(ui.detail(), undefined);
  assert.equal(ui.rowButton().props["aria-expanded"], false);
  assert.equal(ui.rowTriggers.get(ui.rowButton().props["aria-label"]).focused, true);
  assert.deepEqual(ui.scrolls, [420]);
  assert.equal(all().props["aria-selected"], true);
  assert.equal(search().props.value, "Cliente");
});

test("la alerta de cumplimiento conserva la identidad activa aunque llegue una respuesta antigua", async () => {
  const ui = harness({ deferDetails: true, detailComplianceById: {
    "request-77": { phase: "RESTRICTED", requestId: "breach-77" },
    "request-88": { phase: "TOLERANCE", requestId: "extension-88" },
  } });
  await ui.start();
  const shown = () => ui.nodes(ui.detail()).find(value => value.props["data-compliance-request"]);
  ui.openDetail("Cliente de prueba");
  ui.openDetail("Cliente pendiente");
  assert.equal(shown(), undefined);
  ui.pendingDetails.get("request-88").resolve(); await ui.settle();
  assert.equal(shown().props["data-compliance-request"], "extension-88");
  ui.pendingDetails.get("request-77").resolve(); await ui.settle();
  assert.equal(shown().props["data-compliance-request"], "extension-88");
  ui.openDetail("Cliente de prueba", false);
  assert.equal(shown(), undefined);
});

test("un detalle con otro identificador solo muestra un error y no habilita gestiones", async () => {
  const ui = harness({ deferDetails: true });
  await ui.start();
  ui.openDetail("Cliente de prueba");
  ui.pendingDetails.get("request-77").resolve("request-88");
  await ui.settle();
  const contents = ui.text(ui.detail());
  assert.match(contents, /El detalle recibido no corresponde/);
  assert.doesNotMatch(contents, /Cliente pendiente|FC-88/);
  assert.equal(ui.button("Aprobar"), undefined);
  assert.equal(ui.button("Editar solicitud"), undefined);
});

for (const centralAdmin of [true, false]) {
  test(`${centralAdmin ? "central" : "analista"}: búsqueda y selección conservan el alcance y muestran producto sin mutaciones`, async () => {
    const ui = harness({ centralAdmin, product: "ANDROID" }); await ui.start(); await ui.searchCandidates();
    const candidates = ui.byClass("candidates"), candidate = ui.nodes(candidates).find(node => node.type === "button");
    assert.equal(ui.text(ui.byClass("product", candidate)).trim(), "Android");
    candidate.props.onClick(); ui.render(); await ui.settle();
    const selected = ui.byClass("selectedCredit");
    assert.equal(ui.text(ui.byClass("product", selected)).trim(), "Android");
    assert.match(ui.text(selected), /Producto/); assert.match(ui.text(selected), /001234567890123/);
    assert.ok(ui.requests.some(request => request.url === (centralAdmin ? "/api/aprobaciones/excepciones-mora/creditos?q=" : "/api/aprobaciones/cartera-mora?q=") + "00111222333"));
    assert.ok(ui.requests.some(request => request.url === "/api/aprobaciones/excepciones-mora?creditoId=77"));
    assert.ok(ui.requests.every(request => request.method === "GET"));
  });
}

for (const phase of ["TOLERANCE", "RESTRICTED"]) {
  for (const centralAdmin of [true, false]) {
    test(`${centralAdmin ? "central" : "analista"}: ${phase} deshabilita ambos tipos y no permite enviar por el formulario`, async () => {
      const ui = harness({ centralAdmin, compliance: { phase, requestId: "prior-request" } }); await ui.start(); await ui.searchCandidates();
      ui.nodes(ui.byClass("candidates")).find(node => node.type === "button").props.onClick(); ui.render(); await ui.settle();
      for (const kind of ["EXCEPCION", "PRORROGA"]) {
        const select = ui.find(node => node.type?.name === "Select" && ["EXCEPCION", "PRORROGA"].includes(node.props.value));
        select.props.onChange({ target: { value: kind } }); ui.render();
        const submit = ui.find(node => node.type?.name === "Button" && node.props.type === "submit" && ui.text(node).includes(centralAdmin ? kind === "PRORROGA" ? "Guardar prórroga" : "Guardar excepción" : "Enviar a revisión"));
        assert.ok(submit); assert.equal(submit.props.disabled, true);
        ui.byClass("form").props.onSubmit({ preventDefault() {} }); await ui.settle();
        assert.ok(ui.requests.every(request => request.method === "GET"));
      }
    });
  }
}

test("nueva prórroga central exige vencimiento aunque antes estuviera seleccionada excepción sin fecha", async () => {
  const ui = harness(); await ui.start(); await ui.searchCandidates();
  ui.nodes(ui.byClass("candidates")).find(node => node.type === "button").props.onClick(); ui.render(); await ui.settle();
  assert.ok(ui.find(node => node.type === "input" && node.props.type === "checkbox"));
  ui.find(node => node.type?.name === "Select" && node.props.value === "EXCEPCION").props.onChange({ target: { value: "PRORROGA" } }); ui.render();
  assert.equal(ui.find(node => node.type === "input" && node.props.type === "checkbox"), undefined);
  const expiry = ui.find(node => node.type?.name === "Input" && node.props.type === "date"); assert.ok(expiry); assert.equal(expiry.props.required, true);
  ui.byClass("form").props.onSubmit({ preventDefault() {} }); await ui.settle();
  const sent = ui.requests.find(request => request.method === "POST"); assert.ok(sent);
  assert.equal(JSON.parse(sent.body).expiresOn, "2026-10-21"); assert.equal(JSON.parse(sent.body).type, "PRORROGA");
});

const overrideLabel = "Autorizar esta solicitud durante el bloqueo";
const overrideReasonLabel = "Motivo de la autorización excepcional";
const overrideReason = "Autorización excepcional central con soporte revisado";
const blockedCompliance = (phase = "TOLERANCE", patch = {}) => ({ phase, requestId: "prior-compliance-77", canAuthorize: true, canRelease: phase === "RESTRICTED", paymentDateReview: false, ...patch });
const createButton = ui => ui.nodes(ui.byClass("form")).find(node => node.type?.name === "Button" && node.props.type === "submit");
function chooseKind(ui, value) {
  ui.find(node => node.type?.name === "Select" && ["EXCEPCION", "PRORROGA"].includes(node.props.value)).props.onChange({ target: { value } });
  ui.render();
}
async function readyOverride(options = {}) {
  const ui = harness({ compliance: blockedCompliance(), ...options });
  await ui.start(); await ui.searchCandidates(); await ui.selectCandidate();
  return ui;
}
function agreeOverride(ui) { ui.change(overrideLabel, true); ui.change(overrideReasonLabel, overrideReason); }

for (const phase of ["TOLERANCE", "RESTRICTED"]) for (const kind of ["EXCEPCION", "PRORROGA"]) {
  test(`central: ${phase} permite ${kind} sólo con aceptación, motivo y confirmación de esta solicitud`, async () => {
    const compliance = blockedCompliance(phase), before = structuredClone(compliance);
    const ui = await readyOverride({ compliance }); chooseKind(ui, kind);
    assert.ok(ui.field(overrideLabel)); assert.equal(ui.field(overrideLabel).props.checked, false);
    assert.equal(createButton(ui).props.disabled, true);
    await ui.submitCreate(); assert.equal(ui.dialog(), undefined);
    ui.change(overrideLabel, true);
    const reason = ui.field(overrideReasonLabel); assert.ok(reason); assert.equal(reason.props.minLength, 5); assert.equal(reason.props.maxLength, 1000);
    ui.change(overrideReasonLabel, "abc"); assert.equal(createButton(ui).props.disabled, true);
    await ui.submitCreate(); assert.equal(ui.dialog(), undefined);
    ui.change(overrideReasonLabel, overrideReason); assert.equal(createButton(ui).props.disabled, false);
    await ui.submitCreate(); const confirmation = ui.dialog(); assert.ok(confirmation);
    assert.ok(ui.requests.every(request => request.method === "GET"));
    assert.match(confirmation.props.description, /historial/i);
    assert.ok(ui.find(node => node.props["data-compliance-request"] === compliance.requestId));
    confirmation.props.onConfirm(); await ui.settle();
    const writes = ui.requests.filter(request => request.method !== "GET"); assert.equal(writes.length, 1);
    assert.equal(writes[0].url, "/api/aprobaciones/excepciones-mora"); assert.equal(writes[0].method, "POST");
    const sent = JSON.parse(writes[0].body);
    assert.deepEqual(sent.complianceOverride, { requestId: compliance.requestId, reason: overrideReason });
    assert.equal(sent.creditoId, 77); assert.equal(sent.type, kind); assert.equal(sent.expiresOn, kind === "PRORROGA" ? "2026-10-21" : null);
    assert.match(sent.idempotencyKey, /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i);
    assert.deepEqual(compliance, before); assert.ok(ui.detail());
    assert.ok(!ui.requests.some(request => request.url.includes("levantar-restriccion")));
  });
}

for (const scenario of [
  { label: "analista aunque el dato de capability esté presente", centralAdmin: false, compliance: blockedCompliance() },
  { label: "central sin capability del servidor", compliance: blockedCompliance("RESTRICTED", { canAuthorize: false }) },
  { label: "central con fecha efectiva pendiente", compliance: blockedCompliance("TOLERANCE", { paymentDateReview: true }) },
]) test(`no autoriza: ${scenario.label}`, async () => {
  const ui = await readyOverride(scenario);
  assert.equal(ui.field(overrideLabel), undefined); assert.equal(ui.field(overrideReasonLabel), undefined);
  for (const kind of ["EXCEPCION", "PRORROGA"]) {
    chooseKind(ui, kind); assert.equal(createButton(ui).props.disabled, true);
    await ui.submitCreate(); assert.equal(ui.dialog(), undefined);
  }
  assert.ok(ui.requests.every(request => request.method === "GET"));
});

test("confirmación excepcional pendiente no duplica la autorización ni habilita otras gestiones", async () => {
  const ui = await readyOverride({ deferCreates: true }); agreeOverride(ui);
  await ui.submitCreate(); const confirm = ui.dialog().props.onConfirm;
  confirm(); confirm(); await ui.settle();
  assert.equal(ui.requests.filter(request => request.method === "POST").length, 1);
  assert.equal(ui.dialog().props.busy, true); assert.equal(createButton(ui).props.disabled, true);
  ui.pendingCreates.shift()(); await ui.settle();
  assert.ok(ui.detail()); assert.equal(ui.dialog(), undefined);
});

test("rechazo por bloqueo cambiado no simula una autorización ni levanta el cumplimiento", async () => {
  const ui = await readyOverride({ createFailures: 1 }); agreeOverride(ui);
  await ui.submitCreate(); ui.dialog().props.onConfirm(); await ui.settle();
  assert.match(ui.text(ui.byClass("panelContent")), /El bloqueo cambió/);
  assert.equal(ui.detail(), undefined); assert.equal(ui.dialog(), undefined);
  assert.ok(ui.find(node => node.props["data-compliance-request"] === "prior-compliance-77"));
  assert.equal(ui.requests.filter(request => request.method === "POST").length, 1);
  assert.ok(!ui.requests.some(request => request.url.includes("levantar-restriccion")));
});

for (const change of ["tipo", "fecha", "crédito", "bloqueo"]) test(`la autorización explícita no se reutiliza al cambiar ${change}`, async () => {
  const ui = await readyOverride({ extraCandidates: true }); chooseKind(ui, "PRORROGA"); agreeOverride(ui);
  assert.equal(createButton(ui).props.disabled, false);
  if (change === "tipo") chooseKind(ui, "EXCEPCION");
  else if (change === "fecha") ui.change("Vencimiento", "2026-10-22");
  else if (change === "crédito") await ui.selectCandidate(1);
  else { ui.setCompliance(blockedCompliance("TOLERANCE", { requestId: "new-compliance-77" })); ui.click("Actualizar"); await ui.settle(); }
  assert.equal(ui.field(overrideLabel).props.checked, false);
  const reason = ui.field(overrideReasonLabel); if (reason) assert.equal(reason.props.value, "");
  assert.equal(createButton(ui).props.disabled, true);
  await ui.submitCreate(); assert.equal(ui.dialog(), undefined);
  assert.ok(ui.requests.every(request => request.method === "GET"));
});

test("una confirmación obsoleta no aplica el consentimiento a una fecha distinta", async () => {
  const ui = await readyOverride(); chooseKind(ui, "PRORROGA"); agreeOverride(ui);
  await ui.submitCreate(); const staleConfirm = ui.dialog().props.onConfirm;
  ui.change("Vencimiento", "2026-10-22"); assert.equal(ui.dialog(), undefined);
  staleConfirm(); await ui.settle();
  assert.ok(ui.requests.every(request => request.method === "GET"));
  assert.equal(createButton(ui).props.disabled, true);
});
