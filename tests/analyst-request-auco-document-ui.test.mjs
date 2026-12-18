import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import * as jsxRuntime from "react/jsx-runtime";
import ts from "typescript";

const src = name => readFileSync(new URL("../app/dashboard/aprobaciones/" + name, import.meta.url), "utf8");
const compile = name => ts.transpileModule(src(name), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const detail = compile("solicitudes/[id]/analyst-request-detail.tsx");
const tabs = compile("solicitudes/[id]/analyst-request-tabs.tsx");
const preview = compile("last-pdf-page-preview.tsx");
const reader = compile("last-pdf-page.ts");
const controls = new Proxy({}, { get: (_, name) => name });
const elements = tree => Array.isArray(tree) ? tree.flatMap(elements) : !tree?.props ? [] : [tree, ...elements(tree.props.children)];
const text = tree => Array.isArray(tree) ? tree.map(text).join("") : typeof tree === "string" ? tree : tree?.props ? text(tree.props.children) : "";
const signed = { key: "documento-firmado", label: "Documento firmado", pdf: true, available: true, provider: "AUCO", href: "/api/aprobaciones/solicitudes/C-81/folio-auco" };
const photo = { key: "foto-entrega", label: "Foto de entrega", pdf: false, available: true, href: "/api/aprobaciones/81/evidencias?tipo=foto-entrega" };

// Execute both real tab selection and the real PDF loader. The test supplies the
// browser boundary and PDF.js page count. No client document leaves the process.
function mount(doc, { status = "ACTIVO", source = "CREDIT", aucoCorrectionsLocked = false,
  pendingFirstPage, numPages = 7 } = {}) {
  const requests = [], pages = [], unmount = [], destroyed = [];
  let tab = "summary", current, panel;
  const modules = {
    "react/jsx-runtime": jsxRuntime, "lucide-react": controls, "@/app/_components/finser-ui": controls,
    "next/link": { default: "Link" }, "./analyst-request-detail.module.css": { default: controls },
    "./analyst-request-data-editor": { default: "DataEditor" },
    "./analyst-request-financial-editor": { default: "FinancialEditor" },
    "./analyst-request-evidence-editor": { default: "EvidenceEditor" },
    "pdfjs-dist": {
      version: "local", GlobalWorkerOptions: {},
      getDocument: () => ({
        promise: Promise.resolve({ numPages, async getPage(page) {
          pages.push(page);
          if (pages.length === 1 && pendingFirstPage) await pendingFirstPage;
          return { getTextContent: async () => ({ items: [] }) };
        } }),
        destroy: async () => { destroyed.push(true); },
      }),
    },
  };
  function load(code, react = {}) {
    const exports = {};
    runInNewContext(code, {
      exports, URL, AbortController, DOMException, Uint8Array, window: { location: { origin: "https://local.invalid" } },
      document: { getElementById: () => null },
      fetch: async (href, options) => {
        requests.push({ href, options });
        return new Response("%PDF-synthetic", { headers: { "content-type": "application/pdf" } });
      },
      require(name) {
        if (name === "react") return react;
        assert.ok(Object.hasOwn(modules, name), name);
        return modules[name];
      },
    });
    return exports;
  }
  modules["./last-pdf-page"] = load(reader);
  modules["../../last-pdf-page-preview"] = load(preview, {
    useState: initial => [initial, () => {}], useRef: value => ({ current: value }),
    useEffect: effect => unmount.push(effect()),
  });
  const Preview = modules["../../last-pdf-page-preview"].default;
  modules["./analyst-request-tabs"] = load(tabs, {
    useState: () => [tab, value => { tab = value; }], useId: () => "qa",
  });
  const Tabs = modules["./analyst-request-tabs"].default;
  const Detail = load(detail).default;
  const view = Detail({ detail: {
    id: source === "DRAFT" ? "D-81" : "C-81", number: "QA-81", source, aucoCorrectionsLocked, status, statusLabel: status,
    client: {}, equipment: {}, financial: {}, assignment: {}, actions: [], validations: [], timeline: [],
    documents: doc ? [photo, doc] : [photo],
  } });
  const props = elements(view).find(node => node.type === Tabs).props;
  const byName = label => elements(current).find(node => node.props.role === "tab" && text(node) === label);
  async function render() {
    while (unmount.length) unmount.pop()?.();
    current = Tabs(props);
    // Hidden panels still mount their children. Deliberately count those as loads too.
    const viewers = elements(current).filter(node => node.type === Preview);
    assert.ok(viewers.length <= 1);
    const controls = viewers[0] ? Preview(viewers[0].props) : null;
    panel = elements(current).find(node => node.props.role === "tabpanel" && !node.props.hidden);
    await setImmediate();
    return { panel, viewer: viewers[0], controls };
  }
  return { requests, pages, destroyed, render, select: label => { byName(label).props.onClick(); return render(); },
    next: label => { byName(label).props.onKeyDown({ key: "ArrowRight", preventDefault() {} }); return render(); } };
}

for (const status of ["ACTIVO", "ANULADO"]) {
  test(`Solicitud de crédito ${status} carga la firma y el certificado de AUCO en una descarga al abrir Documentos`, async () => {
    const ui = mount(signed, { status });
    assert.equal((await ui.render()).viewer, undefined);
    await ui.select("Historial");
    assert.equal(ui.requests.length, 0);
    const { panel, viewer, controls } = await ui.select("Documentos");
    assert.equal(viewer.props.viewer, true);
    assert.equal(viewer.props.auco, true);
    assert.equal(viewer.props.folio, "QA-81");
    assert.equal(viewer.props.href, signed.href);
    assert.match(text(panel), /Documento firmado.*Folio firmado en AUCO/);
    assert.doesNotMatch(text(panel), /FirmaSeguro/);
    assert.deepEqual(ui.pages, [6, 7]);
    assert.deepEqual(ui.requests.map(item => item.href), [signed.href]);
    assert.equal(ui.requests[0].options.cache, "no-store");
    assert.equal(ui.requests[0].options.credentials, "same-origin");
    const links = elements(panel).filter(node => node.type === "a");
    assert.equal(links[0].props.href, photo.href);
    const full = links.find(link => text(link) === "Abrir PDF completo");
    assert.equal(full.props.href, signed.href);
    assert.equal(full.props.target, "_blank");
    assert.equal(full.props.rel, "noopener noreferrer");
    assert.match(text(controls), /Firma y certificado de AUCO/);
    assert.ok(elements(controls).some(node => node.props["aria-label"] === "Ampliar firma y certificado"));
    assert.ok(elements(controls).some(node => node.props["aria-label"] === "Reducir firma y certificado"));
    assert.equal((await ui.select("Resumen")).viewer, undefined);
    assert.equal(ui.requests[0].options.signal.aborted, true);
    assert.equal(ui.destroyed.length, 1);
    await ui.next("Resumen");
    assert.deepEqual(ui.pages, [6, 7, 6, 7]);
    assert.equal(ui.requests[1].options.signal.aborted, false);
    await ui.select("Historial");
    assert.equal(ui.requests[1].options.signal.aborted, true);
    assert.equal(ui.requests.length, 2);
    assert.equal(ui.destroyed.length, 2);
  });
}

test("salir de Documentos mientras la página de firma está en curso impide leer el certificado anterior", async () => {
  let release;
  const pendingFirstPage = new Promise(resolve => { release = resolve; });
  const ui = mount(signed, { pendingFirstPage });
  await ui.render();
  await ui.select("Documentos");
  assert.deepEqual(ui.pages, [6]);
  await ui.select("Historial");
  assert.equal(ui.requests[0].options.signal.aborted, true);
  assert.equal(ui.destroyed.length, 1);
  await ui.select("Documentos");
  assert.deepEqual(ui.pages, [6, 6, 7]);
  release();
  await setImmediate();
  assert.deepEqual(ui.pages, [6, 6, 7]);
  assert.equal(ui.requests.length, 2);
  assert.equal(ui.requests[1].options.signal.aborted, false);
  await ui.select("Resumen");
  assert.equal(ui.destroyed.length, 2);
});

test("un PDF AUCO de una sola página nunca solicita la página cero", async () => {
  const ui = mount(signed, { numPages: 1 });
  await ui.render();
  await ui.select("Documentos");
  assert.deepEqual(ui.pages, [1]);
  assert.equal(ui.requests.length, 1);
  await ui.select("Resumen");
});

test("el borrador AUCO utiliza su archivo nominal y conserva el proveedor en el editor de fotos", async () => {
  const draft = { ...signed, href: "/api/aprobaciones/solicitudes/D-81/folio-auco" };
  const ui = mount(draft, { source: "DRAFT", status: "ABIERTO" });
  await ui.render();
  const { panel } = await ui.next("Resumen");
  assert.deepEqual(ui.requests.map(item => item.href), [draft.href]);
  assert.deepEqual(ui.pages, [6, 7]);
  assert.equal(elements(panel).find(item => item.type === "EvidenceEditor").props.provider, "AUCO");
  await ui.select("Resumen");
});

test("una validación AUCO iniciada permite consultar sin mostrar editores", async () => {
  const ui = mount(signed, { source: "DRAFT", status: "ABIERTO", aucoCorrectionsLocked: true });
  const summary = await ui.render();
  assert.ok(!elements(summary.panel).some(node => ["DataEditor", "FinancialEditor"].includes(node.type)));
  const docs = await ui.select("Documentos");
  assert.ok(!elements(docs.panel).some(node => node.type === "EvidenceEditor"));
  assert.ok(docs.viewer);
  await ui.select("Resumen");
});

test("FirmaSeguro mantiene su apertura actual y no activa el visor de AUCO", async () => {
  const legacy = { ...signed, provider: undefined, href: "/api/aprobaciones/81/documento" };
  const ui = mount(legacy);
  await ui.render();
  const { panel, viewer } = await ui.select("Documentos");
  assert.equal(viewer, undefined);
  assert.match(text(panel), /Contrato generado por FirmaSeguro/);
  assert.equal(elements(panel).find(node => node.type === "a" && node.props.href === legacy.href).props["aria-label"], "Abrir Documento firmado");
  assert.equal(ui.requests.length, 0);
});

test("un documento ausente, pendiente o sin enlace no dispara una lectura de PDF", async () => {
  for (const item of [null, { ...signed, available: false }, { ...signed, href: null }, { ...signed, available: false, href: null }]) {
    const ui = mount(item);
    await ui.render();
    const { panel, viewer } = await ui.select("Documentos");
    assert.equal(viewer, undefined);
    assert.doesNotMatch(text(panel), /FirmaSeguro|Folio firmado en AUCO|Abrir PDF completo/);
    if (item) assert.match(text(panel), /Firma de AUCO.*Pendiente/);
    assert.ok(!elements(panel).some(node => node.type === "a" && node.props.href === signed.href));
    assert.equal(ui.requests.length, 0);
  }
});
