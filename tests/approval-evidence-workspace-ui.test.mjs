import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";
import * as jsxRuntime from "react/jsx-runtime";

const stub = (name) => Object.defineProperty(() => null, "name", { value: name });
const opaque = new Set();
const placeholder = (name) => { const component = stub(name); opaque.add(component); return component; };
const ui = Object.fromEntries(["Badge", "Button", "Card", "EmptyState", "Input", "LoadingState", "Select", "Tabs"].map(name => [name, placeholder(name)]));
const SidePanel = placeholder("FinserSidePanel");
const Correction = placeholder("ApprovalEvidenceCorrection");
const DataCorrection = placeholder("SharedDataCorrection");
const History = placeholder("SharedNoveltyHistory");
const Pdf = placeholder("LastPdfPagePreview");
const icons = new Proxy({}, { get: (_, name) => placeholder(String(name)) });
let active;
const react = {
  useState(initial) {
    const instance = active, index = instance.index++;
    if (!(index in instance.slots)) instance.slots[index] = typeof initial === "function" ? initial() : initial;
    return [instance.slots[index], value => {
      const next = typeof value === "function" ? value(instance.slots[index]) : value;
      if (!Object.is(next, instance.slots[index])) { instance.slots[index] = next; instance.owner.dirty = true; }
    }];
  },
  useRef(initial) {
    const instance = active, index = instance.index++;
    if (!(index in instance.slots)) instance.slots[index] = { current: initial };
    return instance.slots[index];
  },
  useCallback(callback) { return callback; },
  useMemo(callback) { return callback(); },
  useEffect(effect, dependencies) {
    const instance = active, index = instance.index++;
    const previous = instance.effects[index];
    if (!previous || !dependencies || dependencies.some((value, i) => !Object.is(value, previous.dependencies?.[i]))) {
      instance.effects[index] = { effect, dependencies, cleanup: previous?.cleanup };
      instance.owner.pendingEffects.push(() => {
        previous?.cleanup?.();
        instance.effects[index].cleanup = effect();
      });
    }
  },
};
function load(path, dependencies = {}) {
  const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } });
  const loadedModule = { exports: {} };
  runInNewContext(outputText, {
    module: loadedModule, exports: loadedModule.exports, Date, Intl, URLSearchParams,
    require(name) {
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return jsxRuntime;
      if (name === "lucide-react") return icons;
      if (name === "@/app/_components/finser-ui") return ui;
      if (name.endsWith(".module.css")) return { default: new Proxy({}, { get: (_, key) => String(key) }) };
      if (name === "@/lib/credit-display-number") return { creditDisplayNumber: value => value.numeroCreditoVisible || value.folio };
      if (name === "@/lib/credit-factory") return { PAYMENT_FREQUENCY_OPTIONS: [{ value: "QUINCENAL", label: "Quincenal" }, { value: "MENSUAL", label: "Mensual" }] };
      assert.ok(name in dependencies, `Unexpected dependency ${name} in ${path}`);
      return dependencies[name];
    },
  });
  return loadedModule.exports.default;
}
const Viewer = load("app/dashboard/aprobaciones/approval-evidence-viewer.tsx", {
  "@/app/_components/finser-side-panel": { default: SidePanel },
  "./approval-evidence-correction": { default: Correction },
});
const Workspace = load("app/dashboard/aprobaciones/approval-evidence-workspace.tsx", {
  "next/link": { default: placeholder("Link") },
  "@/app/_components/finser-side-panel": { default: SidePanel },
  "@/app/revision-creditos/shared-data-correction": { default: DataCorrection },
  "@/app/revision-creditos/shared-novelty-history": { default: History },
  "./last-pdf-page-preview": { default: Pdf },
  "./approval-evidence-viewer": { default: Viewer },
});

function nodes(node) {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!node || typeof node !== "object") return [];
  return [node, ...nodes("rendered" in node ? node.rendered : node.props?.children)];
}
function text(node) {
  if (Array.isArray(node)) return node.map(text).join(" ");
  if (node && typeof node === "object") return text("rendered" in node ? node.rendered : node.props?.children);
  return node == null || typeof node === "boolean" ? "" : String(node);
}
function mount(Component, initialProps) {
  const owner = { dirty: false, pendingEffects: [], instances: new Map() };
  let props = initialProps, tree;
  function render(node, path) {
    if (Array.isArray(node)) return node.map((child, index) => render(child, `${path}/${child?.key ?? index}`));
    if (!node || typeof node !== "object") return node;
    if (typeof node.type === "function" && !opaque.has(node.type)) {
      const key = `${path}/${node.type.name}:${node.key ?? ""}`;
      let instance = owner.instances.get(key);
      if (!instance) { instance = { slots: [], effects: [], index: 0, owner }; owner.instances.set(key, instance); }
      instance.index = 0;
      const previous = active;
      active = instance;
      const result = node.type(node.props);
      active = previous;
      return { ...node, rendered: render(result, key) };
    }
    const children = node.type === SidePanel && !node.props.open ? null : node.props?.children;
    return { ...node, props: { ...node.props, children: render(children, path + "/children") } };
  }
  const api = {
    render(nextProps = props) {
      props = nextProps;
      let runs = 0;
      do {
        owner.dirty = false; owner.pendingEffects = [];
        tree = render(jsxRuntime.jsx(Component, props), "root");
        const effects = owner.pendingEffects;
        owner.pendingEffects = [];
        for (const effect of effects) effect();
        assert.ok(++runs < 20, "The component must settle without an effect loop");
      } while (owner.dirty);
      return api;
    },
    all(predicate) { return nodes(tree).filter(predicate); },
    find(predicate) { const found = nodes(tree).find(predicate); assert.ok(found, "Expected rendered control"); return found; },
    text() { return text(tree); },
  };
  return api.render();
}
const evidenceKeys = ["cedula-frente", "cedula-posterior", "selfie-cedula", "foto-entrega", "foto-remision"];
function detail(id = 81, name = "Cliente Uno") {
  return {
    id, folio: `QA-${id}`, numeroCreditoVisible: `TEST-${id}`, clienteNombre: name, clienteDocumento: `1000000${id}`,
    clienteTelefono: `30000000${id}`, aliadoNombre: `Aliado ${id}`, sedeNombre: `Sede ${id}`,
    clienteCorreo: `qa${id}@example.invalid`, clienteDepartamento: "Bogotá", clienteCiudad: "Bogotá", clienteDireccion: "Dirección de prueba",
    referenciaEquipo: "Equipo de prueba", imei: `0000000000000${id}`, numeroCuotas: 16, frecuenciaPago: "QUINCENAL",
    valorCuota: 83150, fechaPrimerPago: "2026-12-17", creditoAutorizado: 720000, cuotaInicial: 180000, valorVenta: 900000,
    fechaCredito: "2026-11-29T12:00:00Z", score: 658,
    review: { required: true, status: "PENDING", revision: 4, reviewHash: "a".repeat(64), approvedAt: null, approvedByName: null },
    capabilities: { canCorrectEvidence: true, canEditData: true, correctionBlockedReason: null, dataCorrectionBlockedReason: null },
    document: { available: true, href: `/api/aprobaciones/${id}/documento` },
    evidence: evidenceKeys.map((key, index) => ({ key, label: ["Cédula frontal", "Cédula posterior", "Selfie con cédula", "Foto de entrega", "Remisión"][index], available: true, href: `/api/aprobaciones/${id}/evidencias?tipo=${key}&revision=aaaa` })),
  };
}
const queueItem = current => ({ ...current, status: current.review.status, required: true });
function workspaceProps(current = detail(), overrides = {}) {
  return {
    view: "pending", counts: { pending: 2, approved: 0 }, query: "", items: [queueItem(current), queueItem(detail(82, "Cliente Dos"))],
    selectedId: current.id, selectedItem: queueItem(current), detail: current,
    queueLoaded: true, searching: false, searchError: "", nextCursor: null, loadingDetail: false, detailError: "",
    busy: false, correctionDisabled: false, notice: null,
    onSelect() {}, onView() {}, onSearch() {}, onRefresh() {}, onMore() {}, onBack() {}, onRetryDetail() {}, onUpdated: async () => {}, onCorrectionBusy() {},
    callPanel: jsxRuntime.jsx("div", { children: `Llamada exclusiva ${current.id}` }),
    noveltyPanel: jsxRuntime.jsx("div", { children: `Novedades exclusivas ${current.id}` }),
    signaturePanel: jsxRuntime.jsx("div", { children: `Firma exclusiva ${current.id}` }),
    approvalPanel: jsxRuntime.jsx("button", { children: `OK exclusivo ${current.id}` }),
    confirmationDialog: null, ...overrides,
  };
}
const button = (h, label) => h.find(node => (node.type === "button" || node.type === ui.Button) && (node.props["aria-label"] === label || text(node).trim() === label));
const mainPhoto = h => h.find(node => typeof node.type === "function" && node.props?.item && !node.props.thumbnail);
const viewerProps = (current = detail(), overrides = {}) => ({ detail: current, readOnly: false, disabled: false, onUpdated: async () => {}, onBusyChange() {}, ...overrides });

test("una respuesta de otro cliente no presenta identidad, imágenes ni acciones del expediente anterior", () => {
  const h = mount(Workspace, workspaceProps(detail(), { selectedId: 82, selectedItem: queueItem(detail(82, "Cliente Dos")) }));
  assert.doesNotMatch(h.text(), /Cliente Uno|100000081|3000000081|Llamada exclusiva|Novedades exclusivas|Firma exclusiva|OK exclusivo/);
  assert.equal(h.all(node => node.type === Viewer || node.type === "img" && node.props.src.includes("/api/aprobaciones/")).length, 0);
  assert.equal(h.all(node => node.type === ui.LoadingState).length, 1);
});

test("cambiar de cliente sustituye identidad, fotos y acciones juntas y cierra la gestión anterior", () => {
  const first = detail(), second = detail(82, "Cliente Dos");
  const h = mount(Workspace, workspaceProps(first));
  button(h, "Foto de entrega").props.onClick(); h.render();
  button(h, "Abrir gestión").props.onClick(); h.render();
  assert.match(h.text(), /Llamada exclusiva 81/);
  assert.equal(mainPhoto(h).props.item.key, "foto-entrega");
  h.render(workspaceProps(second));
  assert.match(h.text(), /Cliente Dos/);
  assert.doesNotMatch(h.text(), /Cliente Uno|100000081|3000000081|exclusiv[ao]s? 81/);
  assert.equal(mainPhoto(h).props.item.key, "cedula-frente");
  assert.ok(h.all(node => node.type === "img" && node.props.src.startsWith("/api/aprobaciones/")).every(node => node.props.src.includes("/82/")));
  assert.ok(h.all(node => node.type === SidePanel).every(node => node.props.open === false));
});

test("abrir y cerrar gestión mantiene la misma evidencia y los datos financieros reales", () => {
  const current = detail(), h = mount(Workspace, workspaceProps(current));
  button(h, "Remisión").props.onClick(); h.render();
  const selectedHref = mainPhoto(h).props.item.href;
  button(h, "Abrir gestión").props.onClick(); h.render();
  const management = h.find(node => node.type === SidePanel && node.props.title.startsWith("Gestión"));
  assert.equal(management.props.open, true);
  assert.match(h.text(), /Llamada exclusiva 81|Novedades exclusivas 81|Firma exclusiva 81/);
  management.props.onClose(); h.render();
  assert.equal(mainPhoto(h).props.item.href, selectedHref);
  assert.equal(button(h, "Remisión").props["aria-pressed"], true);
  assert.match(h.text(), /720.000/); assert.match(h.text(), /83.150/);
  assert.match(h.text(), /Quincenal/); assert.match(h.text(), /16 cuotas/); assert.match(h.text(), /17\/12\/2026/);
});

test("la navegación usa el orden de la lista activa y espera una página nueva antes de avanzar", () => {
  const first = detail(), second = detail(82, "Cliente Dos"), selected = [], more = [];
  const props = workspaceProps(first, { items: [queueItem(first)], nextCursor: "page-2", onSelect: id => selected.push(id), onMore: () => more.push(true) });
  const h = mount(Workspace, props);
  assert.equal(button(h, "Expediente anterior").props.disabled, true);
  assert.match(h.text(), /1 de 2/);
  button(h, "Expediente siguiente").props.onClick(); h.render();
  assert.deepEqual(more, [true]); assert.deepEqual(selected, []);
  h.render({ ...props, searching: true }); assert.deepEqual(selected, []);
  h.render({ ...props, items: [queueItem(first), queueItem(second)], nextCursor: null });
  assert.deepEqual(selected, [82]);
  h.render({ ...props, selectedId: 82, selectedItem: queueItem(second), detail: second, items: [queueItem(first), queueItem(second)], nextCursor: null });
  assert.match(h.text(), /2 de 2/);
  assert.equal(button(h, "Expediente siguiente").props.disabled, true);
  button(h, "Expediente anterior").props.onClick(); assert.deepEqual(selected, [82, 81]);
});

test("volver a la bandeja durante una paginación pendiente cancela el salto tardío y conserva la búsqueda", () => {
  const current = detail(), selected = [], props = workspaceProps(current, {
    items: [queueItem(current)], nextCursor: "page-2", query: "Cliente", onSelect: id => selected.push(id),
  });
  const h = mount(Workspace, props);
  button(h, "Expediente siguiente").props.onClick(); h.render();
  h.render({ ...props, selectedId: null, selectedItem: null, detail: null, searching: true });
  h.render({ ...props, selectedId: null, selectedItem: null, detail: null, items: [queueItem(current), queueItem(detail(82))], nextCursor: null });
  assert.deepEqual(selected, []);
  assert.equal(h.find(node => node.type === ui.Input && node.props.type === "search").props.value, "Cliente");
  assert.match(h.text(), /Más antiguos primero/);
});

test("el corrector recibe el crédito y la evidencia elegidos y su propio busy no bloquea guardar", () => {
  const current = detail(), busy = [], h = mount(Viewer, viewerProps(current, { onBusyChange: value => busy.push(value) }));
  button(h, "Cédula posterior").props.onClick(); h.render();
  button(h, "Reemplazar").props.onClick(); h.render();
  let correction = h.find(node => node.type === Correction);
  assert.equal(correction.props.detail, current);
  assert.equal(correction.props.initialKey, "cedula-posterior");
  assert.equal(correction.props.disabled, false);
  correction.props.onBusyChange(true); h.render();
  assert.equal(button(h, "Reemplazar").props.disabled, true);
  assert.ok(h.all(node => node.type === "button" && "aria-pressed" in node.props).every(node => node.props.disabled));
  correction = h.find(node => node.type === Correction);
  assert.equal(correction.props.disabled, false);
  assert.deepEqual(busy, [true]);
});

test("solo lectura y capacidades del servidor impiden reemplazar evidencias", () => {
  for (const overrides of [{ readOnly: true }, { detail: { ...detail(), capabilities: { canCorrectEvidence: false, correctionBlockedReason: "Crédito liquidado" } } }]) {
    const h = mount(Viewer, viewerProps(detail(), overrides));
    assert.equal(h.all(node => node.type === ui.Button && text(node).trim() === "Reemplazar").length, 0);
    assert.equal(h.all(node => node.type === Correction).length, 0);
    if (!overrides.readOnly) assert.match(h.text(), /Crédito liquidado/);
  }
});

test("una evidencia ausente no reutiliza otra imagen y una nueva revisión recupera la foto original autenticada", () => {
  const current = detail(); current.evidence[0].available = false;
  const h = mount(Viewer, viewerProps(current));
  let selected = mainPhoto(h);
  assert.equal(nodes(selected).filter(node => node.type === "img").length, 0);
  assert.match(text(selected), /Cédula frontal: archivo no disponible/);
  assert.equal(h.all(node => node.type === "a" && node.props["aria-label"]?.startsWith("Ampliar")).length, 0);
  button(h, "Selfie con cédula").props.onClick(); h.render();
  selected = mainPhoto(h);
  assert.ok(nodes(selected).find(node => node.type === "img").props.src.includes("tipo=selfie-cedula"));
  nodes(selected).find(node => node.type === "img").props.onError(); h.render();
  assert.match(text(mainPhoto(h)), /No se pudo cargar la evidencia/);
  const changed = { ...current, review: { ...current.review, reviewHash: "b".repeat(64) }, evidence: current.evidence.map(item => ({ ...item, href: item.href.replace("revision=aaaa", "revision=bbbb") })) };
  h.render(viewerProps(changed));
  selected = mainPhoto(h);
  const image = nodes(selected).find(node => node.type === "img");
  assert.ok(image.props.src.endsWith("revision=bbbb"));
  assert.equal(image.props.alt, "Selfie con cédula de Cliente Uno");
});
