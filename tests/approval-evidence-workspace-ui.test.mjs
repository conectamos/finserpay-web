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
  useImperativeHandle(ref, create, dependencies) {
    react.useEffect(() => {
      if (!ref) return;
      const value = create();
      if (typeof ref === "function") ref(value); else ref.current = value;
      return () => { if (typeof ref === "function") ref(null); else ref.current = null; };
    }, dependencies);
  },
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
function load(path, dependencies = {}, globals = {}) {
  const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } });
  const loadedModule = { exports: {} };
  runInNewContext(outputText, {
    module: loadedModule, exports: loadedModule.exports, Date, Intl, URLSearchParams, ...globals,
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
  "./last-pdf-page-preview": { default: Pdf },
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
function mount(Component, initialProps, { createHost } = {}) {
  const owner = { dirty: false, pendingEffects: [], instances: new Map(), hosts: new Map(), visited: new Set() };
  let props = initialProps, tree;
  function render(node, path) {
    if (Array.isArray(node)) return node.map((child, index) => render(child, `${path}/${child?.key ?? index}`));
    if (!node || typeof node !== "object") return node;
    if (typeof node.type === "function" && !opaque.has(node.type)) {
      const key = `${path}/${node.type.name}:${node.key ?? ""}`;
      owner.visited.add(key);
      let instance = owner.instances.get(key);
      if (!instance) { instance = { slots: [], effects: [], index: 0, owner }; owner.instances.set(key, instance); }
      instance.index = 0;
      const previous = active;
      active = instance;
      const result = node.type(node.props);
      active = previous;
      return { ...node, rendered: render(result, key) };
    }
    if (typeof node.type === "string" && node.props?.ref && createHost) {
      const key = `${path}/${node.type}:${node.key ?? ""}`;
      if (!owner.hosts.has(key)) owner.hosts.set(key, createHost(node));
      node.props.ref.current = owner.hosts.get(key);
    }
    const children = node.type === SidePanel && !node.props.open ? null : node.props?.children;
    return { ...node, props: { ...node.props, children: render(children, path + "/children") } };
  }
  const api = {
    render(nextProps = props) {
      props = nextProps;
      let runs = 0;
      do {
        owner.dirty = false; owner.pendingEffects = []; owner.visited = new Set();
        tree = render(jsxRuntime.jsx(Component, props), "root");
        for (const [key, instance] of owner.instances) {
          if (!owner.visited.has(key)) {
            for (const effect of instance.effects) effect?.cleanup?.();
            owner.instances.delete(key);
          }
        }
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
    unmount() { for (const instance of owner.instances.values()) for (const effect of instance.effects) effect?.cleanup?.(); owner.instances.clear(); },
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
    document: { available: true, processUuid: `signed-process-${id}`, href: `/api/aprobaciones/${id}/documento` },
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

test("Editar referencia abre el corrector del mismo expediente y respeta el bloqueo de edición", () => {
  const current = detail(), h = mount(Workspace, workspaceProps(current), { createHost: () => ({ open: false }) });
  button(h, "Abrir gestión").props.onClick(); h.render();
  const editor = h.find(node => node.type === DataCorrection), opened = [];
  editor.props.editorRef.current = { editEquipment: () => opened.push(editor.props.detail.id) };
  const disclosure = h.find(node => node.type === "details");
  assert.equal(disclosure.props.ref.current.open, false);
  button(h, "Editar referencia").props.onClick();
  assert.equal(disclosure.props.ref.current.open, true);
  assert.deepEqual(opened, [81]);
  h.render(workspaceProps(current, { correctionDisabled: true }));
  assert.equal(button(h, "Editar referencia").props.disabled, true);

  const locked = { ...current, capabilities: { ...current.capabilities, canEditData: false, dataCorrectionBlockedReason: "Crédito liquidado" } };
  h.render(workspaceProps(locked));
  assert.equal(h.all(node => node.type === ui.Button && text(node).trim() === "Editar referencia").length, 0);
  assert.equal(h.all(node => node.type === DataCorrection).length, 0);
  assert.match(h.text(), /Crédito liquidado/);
  h.unmount();
});

function equipmentEditorFixture(overrides = {}) {
  const current = detail(), reads = [], writes = [], frames = [], focus = [], busy = [];
  const dialog = placeholder("ConfirmDialog");
  const editable = {
    ...current, plataforma: "IPHONE", clienteDepartamento: "BOGOTA_DC",
    capabilities: { canEditData: true, correctionBlockedReason: null },
    ...overrides.editable,
  };
  const catalog = [
    { id: 10, referenciaEquipo: "IPHONE 13 128GB", plataforma: "IPHONE" },
    { id: 11, referenciaEquipo: "SAMSUNG A55", plataforma: "ANDROID" },
  ];
  let h, updated = 0, history = 0;
  const Editor = load("app/revision-creditos/shared-data-correction.tsx", {
    "@/app/_components/finser-confirm-dialog": { default: dialog },
    "@/app/dashboard/aprobaciones/approval-client": {
      ApprovalRequestError: class ApprovalRequestError extends Error {},
      async readApprovalData(id) { reads.push(["data", id]); return { item: editable }; },
      async readApprovalEquipmentCatalog() { reads.push(["catalog"]); return catalog; },
      async updateApprovalData(id, input) { writes.push({ id, input }); return { replayed: false, unchanged: false }; },
    },
    "@/lib/colombia-locations": {
      COLOMBIA_DEPARTMENT_OPTIONS: [{ value: "BOGOTA_DC", label: "Bogotá" }],
      getColombiaCityOptions: () => ["Bogotá"],
      getColombiaDepartmentLabel: value => value === "BOGOTA_DC" ? "Bogotá" : value,
    },
  }, {
    AbortController, crypto: { randomUUID: () => "10000000-0000-4000-8000-000000000001" },
    window: { requestAnimationFrame: callback => frames.push(callback) },
    document: { getElementById(id) {
      if (!h.all(node => node.props?.id === id).length) return null;
      return { scrollIntoView() {}, focus: () => focus.push(id) };
    } },
  });
  const ref = { current: null };
  const props = { detail: current, editorRef: ref, disabled: false,
    onBusyChange: value => busy.push(value), onUpdated: async () => { updated++; }, onOpenHistory: () => { history++; },
    ...overrides.props };
  h = mount(Editor, props);
  return {
    h, props, ref, reads, writes, focus, busy, dialog,
    async settle() { await new Promise(resolve => setImmediate(resolve)); h.render(); while (frames.length) frames.shift()(); },
    counts: () => ({ updated, history }),
  };
}

test("el acceso directo carga y enfoca la referencia sin guardar, conserva lo editado y filtra la plataforma", async () => {
  const fixture = equipmentEditorFixture(), { h, ref, reads, writes, focus } = fixture;
  ref.current.editEquipment();
  h.render();
  assert.deepEqual(reads, [["data", 81], ["catalog"]]);
  assert.equal(writes.length, 0);
  ref.current.editEquipment();
  assert.equal(reads.length, 2, "Un clic repetido durante la carga no inicia otra lectura");
  await fixture.settle();
  assert.deepEqual(focus, ["approval-data-reference-81"]);
  const selectors = h.all(node => node.type === ui.Select);
  assert.equal(selectors[0].props.id, "approval-data-reference-81");
  assert.deepEqual(nodes(selectors[0]).filter(node => node.type === "option").map(node => node.props.value), ["", 10]);
  selectors[0].props.onChange({ target: { value: "10" } }); h.render();
  ref.current.editEquipment(); await fixture.settle();
  assert.equal(reads.length, 2, "Volver a enfocar un editor abierto conserva sus datos");
  assert.equal(h.find(node => node.props?.id === "approval-data-reference-81").props.value, "10");
  assert.equal(writes.length, 0);
  h.unmount();
});

test("una corrección de solo referencia requiere confirmar y guarda una vez con motivo y revisión vigentes", async () => {
  const fixture = equipmentEditorFixture(), { h, ref, writes, dialog } = fixture;
  ref.current.editEquipment(); await fixture.settle();
  h.find(node => node.props?.id === "approval-data-reference-81").props.onChange({ target: { value: "10" } });
  h.find(node => node.props?.id === "approval-data-reason-81").props.onChange({ target: { value: "Referencia confirmada con el equipo entregado" } });
  h.render();
  h.find(node => node.type === "form").props.onSubmit({ preventDefault() {} }); h.render();
  const confirmation = h.find(node => node.type === dialog);
  assert.equal(confirmation.props.open, true);
  assert.match(confirmation.props.description, /Equipo de prueba.*IPHONE 13 128GB/);
  assert.equal(writes.length, 0);
  confirmation.props.onConfirm(); confirmation.props.onConfirm();
  await fixture.settle();
  assert.equal(writes.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(writes[0])), {
    id: 81, input: { changes: { catalogItemId: 10 }, reason: "Referencia confirmada con el equipo entregado",
      revision: 4, reviewHash: "a".repeat(64), idempotencyKey: "10000000-0000-4000-8000-000000000001" },
  });
  assert.deepEqual(fixture.counts(), { updated: 1, history: 1 });
  h.unmount();
});

test("el acceso programático no carga ni modifica datos sin permisos o durante otro bloqueo", async () => {
  for (const props of [
    { disabled: true },
    { detail: { ...detail(), capabilities: { ...detail().capabilities, canEditData: false } } },
  ]) {
    const fixture = equipmentEditorFixture({ props });
    fixture.ref.current.editEquipment(); await fixture.settle();
    assert.equal(fixture.reads.length, 0);
    assert.equal(fixture.writes.length, 0);
    assert.equal(fixture.focus.length, 0);
    fixture.h.unmount();
  }
  const revoked = equipmentEditorFixture({ editable: { capabilities: { canEditData: false, correctionBlockedReason: "Crédito liquidado" } } });
  revoked.ref.current.editEquipment(); await revoked.settle();
  assert.match(revoked.h.text(), /Crédito liquidado/);
  assert.equal(revoked.h.all(node => node.type === "form").length, 0);
  assert.equal(revoked.writes.length, 0);
  revoked.h.unmount();
});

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

test("Firma es una sexta opción y no descarga el PDF hasta seleccionarla", () => {
  const current = detail(), originalEvidence = structuredClone(current.evidence);
  const h = mount(Viewer, viewerProps(current));
  const thumbnails = h.all(node => node.type === "button" && "aria-pressed" in node.props);
  assert.equal(thumbnails.length, 6);
  assert.equal(thumbnails.at(-1).props["aria-label"], "Firma del contrato");
  assert.equal(h.all(node => node.type === "option").at(-1).props.children[0], "Firma del contrato");
  assert.equal(h.all(node => node.type === Pdf).length, 0);
  assert.equal(mainPhoto(h).props.item.key, "cedula-frente");
  assert.equal(h.all(node => node.type === "img" && node.props.src === current.document.href).length, 0);

  button(h, "Firma del contrato").props.onClick(); h.render();
  const document = h.find(node => node.type === Pdf);
  assert.equal(document.props.href, current.document.href);
  assert.equal(document.props.folio, "TEST-81");
  assert.equal(document.props.viewer, true);
  assert.equal(h.all(node => typeof node.type === "function" && node.props?.item && !node.props.thumbnail).length, 0);
  assert.equal(button(h, "Firma del contrato").props["aria-pressed"], true);
  assert.equal(h.find(node => node.type === ui.Select).props.value, "firma-contrato");
  assert.equal(h.find(node => node.type === "a" && node.props["aria-label"] === "Ampliar Firma del contrato").props.href, current.document.href);
  assert.equal(h.all(node => node.type === ui.Button && text(node).trim() === "Reemplazar").length, 0);
  assert.deepEqual(current.evidence, originalEvidence, "La firma no cambia las cinco evidencias exigidas por el servidor");
});

test("el selector abre el PDF en solo lectura sin permitir reemplazarlo ni disparar acciones", () => {
  let updated = 0, busy = 0;
  const current = detail(), h = mount(Viewer, viewerProps(current, {
    readOnly: true, onUpdated: async () => { updated++; }, onBusyChange: () => { busy++; },
  }));
  const selector = h.find(node => node.type === ui.Select);
  assert.equal(selector.props.disabled, false);
  selector.props.onChange({ target: { value: "firma-contrato" } }); h.render();
  assert.equal(h.find(node => node.type === Pdf).props.href, current.document.href);
  assert.equal(h.all(node => node.type === Correction).length, 0);
  assert.equal(h.all(node => node.type === ui.Button && text(node).trim() === "Reemplazar").length, 0);
  assert.equal(updated, 0);
  assert.equal(busy, 0);
});

test("una firma ausente informa el estado real sin recuperar otro archivo", () => {
  for (const document of [{ available: false, href: "/api/aprobaciones/81/documento" }, { available: true, href: "" }]) {
    const current = { ...detail(), document };
    const h = mount(Viewer, viewerProps(current));
    assert.equal(h.all(node => node.type === Pdf).length, 0);
    button(h, "Firma del contrato, no disponible").props.onClick(); h.render();
    assert.match(h.text(), /Firma del contrato: documento firmado no disponible/);
    assert.equal(h.all(node => node.type === Pdf).length, 0);
    assert.equal(h.all(node => node.type === "a").length, 0);
    assert.equal(h.all(node => typeof node.type === "function" && node.props?.item && !node.props.thumbnail).length, 0);
    assert.equal(h.all(node => node.type === Correction).length, 0);
  }
});

test("volver de Firma a una foto conserva las cinco evidencias y su corrector", () => {
  const current = detail(), h = mount(Viewer, viewerProps(current));
  button(h, "Firma del contrato").props.onClick(); h.render();
  button(h, "Remisión").props.onClick(); h.render();
  assert.equal(h.all(node => node.type === Pdf).length, 0);
  assert.equal(mainPhoto(h).props.item.href, current.evidence[4].href);
  button(h, "Reemplazar").props.onClick(); h.render();
  assert.equal(h.find(node => node.type === Correction).props.initialKey, "foto-remision");
  assert.equal(h.find(node => node.type === Correction).props.detail.id, current.id);
});

test("revisión, proceso o URL nuevos sustituyen el PDF y otro cliente reinicia la selección", () => {
  let current = detail();
  const h = mount(Viewer, viewerProps(current));
  button(h, "Firma del contrato").props.onClick(); h.render();
  let previousKey = h.find(node => node.type === Pdf).key;
  for (const patch of [
    { review: { ...current.review, reviewHash: "b".repeat(64) } },
    { document: { ...current.document, processUuid: "new-signed-process" } },
    { document: { ...current.document, processUuid: "new-signed-process", href: "/api/aprobaciones/81/documento?revision=new" } },
  ]) {
    current = { ...current, ...patch };
    h.render(viewerProps(current));
    const document = h.find(node => node.type === Pdf);
    assert.notEqual(document.key, previousKey, "Cada versión monta un lienzo independiente y cancela la carga previa");
    assert.equal(document.props.href, current.document.href);
    previousKey = document.key;
  }
  current = detail(82, "Cliente Dos");
  h.render(viewerProps(current));
  assert.equal(h.all(node => node.type === Pdf).length, 0);
  assert.equal(mainPhoto(h).props.item.href, current.evidence[0].href);
  assert.ok(h.all(node => node.type === "img").every(node => node.props.src.includes("/82/")));
  button(h, "Firma del contrato").props.onClick(); h.render();
  const document = h.find(node => node.type === Pdf);
  assert.equal(document.props.href, "/api/aprobaciones/82/documento");
  assert.equal(document.props.folio, "TEST-82");
  assert.match(document.key, /^82:/);
  assert.doesNotMatch(h.text(), /Cliente Uno/);
  h.render(viewerProps({ ...current, document: { ...current.document, available: false } }));
  assert.equal(h.all(node => node.type === Pdf).length, 0);
  assert.match(h.text(), /documento firmado no disponible/);
});

test("una actualización o corrección en curso impide cambiar la evidencia incluso hacia Firma", () => {
  const current = detail(), h = mount(Viewer, viewerProps(current, { disabled: true }));
  assert.equal(h.find(node => node.type === ui.Select).props.disabled, true);
  assert.ok(h.all(node => node.type === "button" && "aria-pressed" in node.props).every(node => node.props.disabled));
  button(h, "Firma del contrato").props.onClick(); h.render();
  h.find(node => node.type === ui.Select).props.onChange({ target: { value: "firma-contrato" } }); h.render();
  assert.equal(h.all(node => node.type === Pdf).length, 0);
  assert.equal(mainPhoto(h).props.item.key, "cedula-frente");
  h.render(viewerProps(current));
  button(h, "Reemplazar").props.onClick(); h.render();
  h.find(node => node.type === Correction).props.onBusyChange(true); h.render();
  button(h, "Firma del contrato").props.onClick(); h.render();
  assert.equal(h.all(node => node.type === Pdf).length, 0);
  assert.equal(h.find(node => node.type === Correction).props.initialKey, "cedula-frente");
});

test("el resumen abre el expediente del cliente seleccionado y vuelve a su misma firma", () => {
  const current = detail(), h = mount(Workspace, workspaceProps(current));
  const summary = h.find(node => node.type === "section" && node.props["aria-label"] === "Expediente del cliente");
  assert.match(text(summary), /100000081/);
  assert.match(text(summary), /3000000081/);
  assert.match(text(summary), /000000000000081/);
  button(h, "Firma del contrato").props.onClick(); h.render();
  const signatureKey = h.find(node => node.type === Pdf).key;
  button(h, "Ver expediente completo").props.onClick(); h.render();
  assert.equal(h.find(node => node.type === "button" && text(node) === "Expediente").props["aria-selected"], true);
  assert.equal(h.find(node => node.type === DataCorrection).props.detail.id, current.id);
  assert.match(h.text(), /qa81@example.invalid/);
  h.find(node => node.type === SidePanel && node.props.title.startsWith("Gestión")).props.onClose(); h.render();
  assert.equal(h.find(node => node.type === Pdf).key, signatureKey);
  h.render(workspaceProps(detail(82, "Cliente Dos")));
  assert.doesNotMatch(h.text(), /100000081|3000000081|000000000000081|qa81@example.invalid/);
  assert.equal(h.all(node => node.type === Pdf).length, 0);
  assert.match(text(h.find(node => node.type === "section" && node.props["aria-label"] === "Expediente del cliente")), /100000082/);
});

function previewFixture(loadPage) {
  const requests = [], renders = [], observers = [];
  const page = { getViewport: ({ scale }) => ({ width: 600 * scale, height: 1000 * scale }) };
  const Preview = load("app/dashboard/aprobaciones/last-pdf-page-preview.tsx", {
    "pdfjs-dist": { version: "test", GlobalWorkerOptions: {}, getDocument() { assert.fail("El test usa únicamente documentos sintéticos"); } },
    "./last-pdf-page": {
      async loadLastPdfPage(request) {
        requests.push(request);
        return loadPage ? loadPage(request, page) : { page, pageNumber: 3, text: "Firma sintética", async destroy() {} };
      },
      renderLastPdfPage(selected, canvas, width, zoom) {
        renders.push({ selected, canvas, width, zoom });
        return { size: { cssWidth: width * zoom, cssHeight: width * zoom * 1000 / 600 }, task: { promise: Promise.resolve(), cancel() {} } };
      },
      lastPageErrorMessage(error) { return error.message; },
    },
  }, {
    AbortController, URL,
    window: { location: { origin: "https://qa.example.invalid" }, devicePixelRatio: 1 },
    ResizeObserver: class {
      constructor(callback) { this.callback = callback; observers.push(this); }
      observe() { this.callback([{ contentRect: { width: 640, height: 400 } }]); }
      disconnect() { this.disconnected = true; }
    },
  });
  function Slot(props) { return jsxRuntime.jsx(Preview, { ...props }, props.version); }
  const mountPreview = props => mount(Slot, props, { createHost: () => ({ style: {} }) });
  return { requests, renders, observers, mountPreview };
}
async function settlePreview(h) {
  for (let index = 0; index < 3; index++) {
    await new Promise(resolve => setTimeout(resolve, 0));
    h.render();
  }
}

test("el PDF del visor ajusta la última página completa al alto y ancho y conserva zoom y Ajustar", async () => {
  const fixture = previewFixture();
  const h = fixture.mountPreview({ href: "/api/aprobaciones/81/documento", folio: "TEST-81", viewer: true, version: "81:a:process-a" });
  await settlePreview(h);
  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.renders.at(-1).width, 240, "Una página vertical cabe completa en 400px de alto");
  assert.equal(fixture.renders.at(-1).zoom, 1);
  assert.equal(fixture.renders.at(-1).canvas.style.height, "400px");
  assert.match(h.find(node => node.props?.ref && node.type === "div").props.className, /min-h-0 flex-1/);
  button(h, "Ampliar última página").props.onClick(); h.render(); await settlePreview(h);
  assert.equal(fixture.renders.at(-1).zoom, 1.25);
  button(h, "Ajustar").props.onClick(); h.render(); await settlePreview(h);
  assert.equal(fixture.renders.at(-1).zoom, 1);
  fixture.observers[0].callback([{ contentRect: { width: 180, height: 500 } }]); h.render(); await settlePreview(h);
  assert.equal(fixture.renders.at(-1).width, 180, "En una pantalla estrecha manda el ancho disponible");
  assert.equal(fixture.requests.length, 1, "Ampliar o ajustar no vuelve a descargar el contrato");
  h.unmount();
  assert.equal(fixture.requests[0].signal.aborted, true);
  assert.equal(fixture.observers[0].disconnected, true);
});

test("el visor AUCO abre firma y certificado al 150 % y conserva el zoom manual al cambiar de tamaño", async () => {
  const fixture = previewFixture(async (_request, page) => ({
    previous: { page: { ...page, number: 6 }, pageNumber: 6, text: "Firma sintética" },
    page: { ...page, number: 7 }, pageNumber: 7, text: "Certificado sintético", async destroy() {},
  }));
  const props = { href: "/api/aprobaciones/81/documento", folio: "TEST-81",
    auco: true, viewer: true, version: "81:auco:test" };
  const h = fixture.mountPreview(props);
  const resize = async (width, height) => {
    fixture.observers[0].callback([{ contentRect: { width, height } }]);
    h.render();
    await settlePreview(h);
  };
  function assertPair(width, zoom, viewer = h) {
    const pair = fixture.renders.slice(-2);
    assert.equal(text(viewer.find(node => node.type === "span" && node.props["aria-live"] === "polite")).replace(/\s/g, ""), `${zoom * 100}%`);
    assert.deepEqual(pair.map(render => render.selected.number), [6, 7]);
    assert.notEqual(pair[0].canvas, pair[1].canvas);
    for (const render of pair) {
      assert.equal(render.width, width);
      assert.equal(render.zoom, zoom);
      assert.equal(render.canvas.style.width, `${width * zoom}px`);
    }
  }
  try {
    await settlePreview(h);
    assert.equal(fixture.requests[0].auco, true);
    assertPair(216, 1.5);
    assert.deepEqual(h.all(node => node.type === "canvas" && node.props.role === "img").map(node => node.props["aria-label"]),
      ["Firma del cliente · Página 6 de 7", "Certificado de AUCO · Página 7 de 7"]);
    await resize(760, 1000);
    assertPair(372, 1.5);
    button(h, "Ampliar firma y certificado").props.onClick(); h.render(); await settlePreview(h);
    assertPair(372, 1.75);
    await resize(1024, 400);
    assertPair(216, 1.75);
    await resize(350, 1000);
    assertPair(350, 1.75);
    button(h, "Ajustar").props.onClick(); h.render(); await settlePreview(h);
    assertPair(350, 1);
    await resize(760, 1000);
    assertPair(372, 1);
    assert.equal(fixture.requests.length, 1);
  } finally { h.unmount(); }
  assert.equal(fixture.requests[0].signal.aborted, true);
  assert.equal(fixture.observers[0].disconnected, true);
  const reopened = fixture.mountPreview(props);
  try {
    await settlePreview(reopened);
    assert.equal(fixture.requests.length, 2);
    assertPair(216, 1.5, reopened);
  } finally { reopened.unmount(); }
});

test("un folio AUCO de una sola página conserva el zoom histórico del 100 %", async () => {
  const fixture = previewFixture(async (_request, page) => ({
    previous: null, page, pageNumber: 1, text: "Página única", async destroy() {},
  }));
  const h = fixture.mountPreview({ href: "/api/aprobaciones/82/documento", folio: "TEST-82",
    auco: true, viewer: true, version: "82:auco:test" });
  try {
    await settlePreview(h);
    assert.equal(fixture.requests.length, 1);
    assert.equal(h.all(node => node.type === "canvas" && node.props.role === "img").length, 1);
    assert.equal(fixture.renders.at(-1).zoom, 1);
    assert.equal(button(h, "Ajustar").props.disabled, true);
    assert.equal(button(h, "Ampliar última página").props.disabled, false);
  } finally { h.unmount(); }
});

test("el PDF permite reintentar un fallo y cancela una carga pendiente al cambiar el expediente", async () => {
  let attempts = 0;
  const retryFixture = previewFixture(async (_request, page) => {
    if (++attempts === 1) throw new Error("Documento temporalmente no disponible");
    return { page, pageNumber: 3, text: "Firma recuperada", async destroy() {} };
  });
  const retry = retryFixture.mountPreview({ href: "/api/aprobaciones/81/documento", folio: "TEST-81", viewer: true, version: "81:a:process-a" });
  await settlePreview(retry);
  assert.match(retry.text(), /Documento temporalmente no disponible/);
  button(retry, "Reintentar").props.onClick(); retry.render(); await settlePreview(retry);
  assert.equal(retryFixture.requests.length, 2);
  assert.equal(retryFixture.requests[0].signal.aborted, true);
  assert.match(retry.text(), /Firma recuperada/);
  assert.doesNotMatch(retry.text(), /Documento temporalmente no disponible/);
  retry.unmount();

  const pending = [];
  const fixture = previewFixture((request, page) => new Promise((resolve, reject) => {
    pending.push(() => request.signal.aborted ? reject(new Error("Carga anterior cancelada")) : resolve({ page, pageNumber: 3, text: `Firma de ${request.href}`, async destroy() {} }));
  }));
  const h = fixture.mountPreview({ href: "/api/aprobaciones/81/documento", folio: "TEST-81", viewer: true, version: "81:a:process-a" });
  await settlePreview(h);
  h.render({ href: "/api/aprobaciones/82/documento", folio: "TEST-82", viewer: true, version: "82:b:process-b" });
  await settlePreview(h);
  assert.equal(fixture.requests[0].signal.aborted, true);
  assert.equal(fixture.requests[1].signal.aborted, false);
  pending[1](); await settlePreview(h);
  pending[0](); await settlePreview(h);
  assert.match(h.text(), /Firma de \/api\/aprobaciones\/82\/documento/);
  assert.doesNotMatch(h.text(), /Firma de \/api\/aprobaciones\/81\/documento|Carga anterior cancelada/);
  assert.equal(h.find(node => node.type === "canvas").props["aria-label"], "Última página del documento firmado del crédito TEST-82");
  h.unmount();
});
