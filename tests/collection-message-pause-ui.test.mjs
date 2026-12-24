import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import * as jsx from "react/jsx-runtime";
import ts from "typescript";

function load(file, dependencies = {}, globals = {}) {
  const output = ts.transpileModule(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const loaded = { exports: {} };
  runInNewContext(output, { module: loaded, exports: loaded.exports, URLSearchParams, AbortController, Date, Intl,
    require: name => { assert.ok(name in dependencies, `Unexpected dependency ${name}`); return dependencies[name]; }, ...globals });
  return loaded.exports;
}
const ui = load("app/_components/finser-ui.tsx", { "react/jsx-runtime": jsx });
const core = load("lib/collection-message-pause-core.ts");
const styles = { default: new Proxy({}, { get: (_, key) => String(key) }) };
const icon = () => null;
const dialog = props => props.open ? jsx.jsx("section", { role: "alertdialog", children: props.description }) : null;
const flush = () => new Promise(resolve => setImmediate(resolve));
const walk = node => !node || typeof node !== "object" ? [] : Array.isArray(node) ? node.flatMap(walk)
  : [node, ...walk(node.props?.children)];
const text = node => Array.isArray(node) ? node.map(text).join("") : node == null || typeof node === "boolean" ? ""
  : typeof node === "object" ? text(node.props?.children) : String(node);
const item = (patch = {}) => ({ id: "00000000-0000-4000-8000-000000000001", document: "00123456", reason: "Solicitud de prueba",
  createdAt: "2026-12-02T15:00:00Z", updatedAt: "2026-12-02T15:00:00Z", createdByName: "Administradora de prueba", version: 1, ...patch });
const listing = (items = [], patch = {}) => ({ ok: true, items, total: items.length, page: 1, pageSize: 25, ...patch });
const response = (body, status = 200) => ({ status, ok: status >= 200 && status < 300, json: async () => body });

function fixture(fetcher = async () => response(listing())) {
  const states = [], refs = [], effects = [], pending = new Set(), requests = [];
  let si = 0, ri = 0, ei = 0;
  const hooks = {
    useState(initial) { const i = si++; if (!(i in states)) states[i] = initial;
      return [states[i], value => { states[i] = typeof value === "function" ? value(states[i]) : value; }]; },
    useRef(initial) { return refs[ri++] ??= { current: initial }; },
    useEffect(callback, dependencies) { const i = ei++, old = effects[i];
      if (!old || dependencies.some((value, j) => value !== old.dependencies[j])) {
        effects[i] = { callback, dependencies, cleanup: old?.cleanup }; pending.add(i);
      }
    },
  };
  const Component = load("app/dashboard/cartera/pausa-mensajes/pause-list.tsx", {
    react: hooks, "react/jsx-runtime": jsx, "lucide-react": { Plus: icon, RefreshCw: icon, Search: icon, X: icon },
    "@/app/_components/finser-ui": ui, "@/app/_components/finser-confirm-dialog": { default: dialog },
    "@/lib/collection-message-pause-core": core, "./pause-list.module.css": styles,
  }, { fetch: async (url, options) => { requests.push({ url, options }); return fetcher(url, options); } }).default;
  const tree = () => { si = 0; ri = 0; ei = 0; return Component(); };
  const settle = async () => { for (let k = 0; k < 4; k++) {
    tree(); for (const i of pending) { const e = effects[i]; e.cleanup?.(); e.cleanup = e.callback(); } pending.clear(); await flush();
  } return renderToStaticMarkup(tree()); };
  const control = id => { const node = walk(tree()).find(n => n.props?.id === id); assert.ok(node, id); return node.props; };
  const button = label => { const node = walk(tree()).find(n => n.type === ui.Button && (n.props["aria-label"] === label || text(n) === label)); assert.ok(node, label); return node.props; };
  const form = index => walk(tree()).filter(n => n.type === "form")[index].props;
  return { requests, tree, settle, button, control,
    html: () => renderToStaticMarkup(tree()), change: (id, value) => control(id).onChange({ target: { value } }),
    add: () => form(0).onSubmit({ preventDefault() {} }), find: () => form(1).onSubmit({ preventDefault() {} }),
    dialog: () => walk(tree()).find(n => n.type === dialog).props,
    unmount: () => { effects.forEach(e => e.cleanup?.()); },
  };
}

test("opening only reads the list and explains the five-day message condition without changing calls", async () => {
  const f = fixture(); assert.equal(f.requests.length, 0); assert.match(f.html(), /Cargando cédulas/);
  const html = await f.settle(); assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].options.method, "GET"); assert.equal(f.requests[0].options.cache, "no-store");
  assert.equal(f.requests[0].url, "/api/cartera/pausa-mensajes?q=&page=1&pageSize=25");
  assert.match(html, /menos de 5 días de mora/); assert.match(html, /Las llamadas de cobranza se conservan/);
  assert.match(html, /No bloquea el texto libre/); assert.match(html, /No hay cédulas en pausa/);
  assert.equal(f.button("Agregar a la lista").disabled, true); f.unmount();
});

test("the real normalizer rejects invalid batches and formatted documents retain leading zeroes in a single guarded POST", async () => {
  let finish;
  const f = fixture(async (_url, options) => options.method === "POST" ? new Promise(resolve => { finish = resolve; }) : response(listing()));
  await f.settle();
  for (const value of ["CC123456", "00000", "1234", Array(201).fill("123456").join(",")]) {
    f.change("pause-documents", value); assert.equal(f.button("Agregar a la lista").disabled, true); f.add();
  }
  const documents = "00.123.456;90-000-123\n90000124";
  f.change("pause-documents", documents); f.change("pause-reason", "  Solicitud del titular  ");
  assert.equal(f.button("Agregar a la lista").disabled, false);
  f.add(); f.add(); assert.equal(f.requests.filter(r => r.options.method === "POST").length, 1);
  assert.deepEqual(JSON.parse(f.requests.at(-1).options.body), { documents, reason: "Solicitud del titular" });
  assert.equal(f.control("pause-documents").disabled, true);
  finish(response({ ok: true, added: 1, reactivated: 1, unchanged: 0 }));
  const html = await f.settle(); assert.match(html, /1 agregadas, 1 reactivadas/);
  assert.equal(f.control("pause-documents").value, ""); assert.equal(f.requests.at(-1).options.method, "GET"); f.unmount();
});

test("removal needs explicit confirmation with the current version; conflict requires a fresh list", async () => {
  let version = 1, patches = 0;
  const f = fixture(async (_url, options) => {
    if (options.method === "PATCH") { patches++; version = 2; return response({ ok: false, error: "stale" }, 409); }
    return response(listing([item({ version })]));
  });
  await f.settle(); f.button("Quitar 00123456 de la pausa").onClick();
  assert.equal(f.requests.filter(r => r.options.method === "PATCH").length, 0);
  assert.equal(f.dialog().open, true); assert.match(f.dialog().description, /00123456/); assert.match(f.dialog().description, /no inicia un envío inmediato/);
  f.dialog().onConfirm(); await f.settle();
  assert.equal(patches, 1); assert.deepEqual(JSON.parse(f.requests.find(r => r.options.method === "PATCH").options.body), { id: item().id, version: 1 });
  assert.match(f.html(), /La lista cambió/); assert.equal(f.dialog().open, false); assert.doesNotMatch(f.html(), /00123456/);
  f.button("Actualizar").onClick(); await f.settle(); f.button("Quitar 00123456 de la pausa").onClick();
  f.dialog().onConfirm(); await f.settle();
  assert.equal(JSON.parse(f.requests.filter(r => r.options.method === "PATCH").at(-1).options.body).version, 2); f.unmount();
});

test("confirmed removal refreshes the list and never sends a collection message", async () => {
  let removed = false;
  const f = fixture(async (_url, options) => {
    if (options.method === "PATCH") { removed = true; return response({ ok: true, removed: true }); }
    return response(listing(removed ? [] : [item()]));
  });
  await f.settle(); f.button("Quitar 00123456 de la pausa").onClick(); f.dialog().onConfirm();
  const html = await f.settle(); assert.match(html, /no se inicia un envío inmediato/); assert.match(html, /No hay cédulas en pausa/);
  assert.ok(f.requests.every(r => r.url.startsWith("/api/cartera/pausa-mensajes"))); f.unmount();
});

test("search and pagination are server-side and a late aborted response cannot replace the current list", async () => {
  let finish;
  const f = fixture(async (url) => {
    const q = new URL(url, "https://example.invalid").searchParams;
    if (q.get("q") === "00123") return new Promise(resolve => { finish = resolve; });
    return response(listing([item()], { total: 26, page: Number(q.get("page")) }));
  });
  await f.settle(); f.button("Siguiente").onClick(); await f.settle(); assert.match(f.requests.at(-1).url, /page=2/);
  f.change("pause-search", "00123"); f.find(); await f.settle(); const slow = f.requests.at(-1);
  f.change("pause-search", "00999"); f.find(); await f.settle(); assert.equal(slow.options.signal.aborted, true);
  assert.match(f.requests.at(-1).url, /q=00999&page=1/);
  finish(response(listing([item({ document: "99999999" })]))); await f.settle();
  assert.doesNotMatch(f.html(), /99999999/); assert.match(f.html(), /00123456/); f.unmount();
});

test("lost authorization clears protected data even with an unreadable error response", async () => {
  let denied = false;
  const f = fixture(async () => denied ? { status: 403, ok: false, json: async () => { throw new Error("private"); } } : response(listing([item()])));
  await f.settle(); f.change("pause-documents", "00987654"); denied = true; f.button("Actualizar").onClick();
  const html = await f.settle(); assert.doesNotMatch(html, /00123456|00987654|Solicitud de prueba/);
  assert.match(html, /ya no tiene acceso/); assert.equal(f.control("pause-documents").value, "");
  assert.equal(f.button("Agregar a la lista").disabled, true); f.add();
  assert.ok(f.requests.every(r => r.options.method === "GET")); f.unmount();
});

test("network failures keep the draft, report uncertainty and unmount aborts reads", async () => {
  let finish;
  const f = fixture(async (_url, options) => options.method === "POST" ? Promise.reject(new Error("private provider failure")) : response(listing()));
  await f.settle(); f.change("pause-documents", "00123456"); f.add(); await f.settle();
  assert.match(f.html(), /No se pudo confirmar el cambio/); assert.doesNotMatch(f.html(), /private provider failure/);
  assert.equal(f.control("pause-documents").value, "00123456"); f.unmount();
  const pending = fixture(async () => new Promise(resolve => { finish = resolve; })); await pending.settle();
  pending.unmount(); assert.equal(pending.requests[0].options.signal.aborted, true);
  finish(response(listing([item()]))); await flush(); assert.doesNotMatch(pending.html(), /00123456/);
});

test("the page uses the real central guard, preserves Cartera navigation and allows an incidental shared cookie", async () => {
  let session = { nombre: "Admin", rolNombre: "ADMIN", aliadoAccesoCodigo: "FINSERPAY" };
  const access = load("lib/dashboard-access.ts", {
    "next/navigation": { redirect: path => { throw new Error(`REDIRECT:${path}`); } },
    "@/lib/auth": { getSessionUser: async () => session },
    "@/lib/seller-auth": { getSellerSessionUser: async () => null },
    "@/lib/aliados": { isFinserPayCentralAlly: value => value === "FINSERPAY" },
    "@/lib/roles": { isAdminRole: value => value === "ADMIN", isApprovalAnalystRole: value => value === "ANALISTA_APROBACION" },
  });
  const dependencies = {
    "react/jsx-runtime": jsx, "next/link": { default: props => jsx.jsx("a", props) },
    "lucide-react": { ArrowLeft: icon },
    "@/app/_components/finser-ui": ui, "@/app/dashboard/_components/finser-navigation": { default: props => jsx.jsx("nav", { "data-active": props.activeSection }) },
    "@/lib/dashboard-access": access,
    "@/lib/approval-shared-session": { getApprovalSharedRequestActor: async () => { throw new Error("An incidental shared cookie must not override the regular admin"); } },
    "./pause-list": { default: () => jsx.jsx("div", { children: "Authorized list" }) }, "./pause-list.module.css": styles,
  };
  const file = "app/dashboard/cartera/pausa-mensajes/page.tsx";
  const Page = load(file, dependencies).default, html = renderToStaticMarkup(await Page());
  assert.match(html, /data-active="portfolio"/); assert.match(html, /href="\/dashboard\/cartera"/); assert.match(html, /Authorized list/);
  // The regular-session reader returns no actor for a shared-only or anonymous browser.
  for (const unauthorized of [null, { nombre: "Aliado", rolNombre: "ADMIN", aliadoAccesoCodigo: "ALLY" },
    { nombre: "Analista", rolNombre: "ANALISTA_APROBACION", aliadoAccesoCodigo: "FINSERPAY" },
    { nombre: "Asesor", rolNombre: "VENDEDOR", aliadoAccesoCodigo: "FINSERPAY" }]) {
    session = unauthorized;
    await assert.rejects(Page(), /REDIRECT/);
  }
});

test("the real Cartera page exposes the management link only to the central administrator", async () => {
  for (const central of [false, true]) {
    const Page = load("app/dashboard/cartera/page.tsx", {
      "react/jsx-runtime": jsx, "next/link": { default: props => jsx.jsx("a", props) },
      "next/navigation": { redirect: () => { throw new Error("Unexpected redirect"); } },
      "next/headers": { headers: async () => new Headers() },
      "@/lib/fianza-registry-http": { localClaimsAppEnabled: () => false },
      "lucide-react": new Proxy({}, { get: () => icon }), "@/app/_components/finser-ui": ui,
      "@/lib/prisma": { default: { aliado: { findMany: async () => [{ id: 1, codigo: "ALLY", nombre: "Aliado de prueba" }] },
        credito: { findMany: async () => [] }, gastoCartera: { findMany: async () => [] } } },
      "@/lib/dashboard-access": { requireAdminDashboardAccess: async () => ({ session: {
        nombre: "Admin", rolNombre: "ADMIN", aliadoAccesoCodigo: central ? "FINSERPAY" : "ALLY", aliadoAccesoId: 1,
      } }) },
      "@/lib/aliados": { ALIADO_FINSER_PAY: { codigo: "FINSERPAY" }, ensureAliadoSchema: async () => {},
        isFinserPayCentralAlly: code => code === "FINSERPAY", resolveRedescuentoPercentageByPlatform: () => 0 },
      "@/lib/cartera-access": { resolveCarteraAliadoId: input => input.adminCentral ? null : 1 },
      "@/lib/cartera-due-days": { resolveCarteraDaysPastDue: () => 0 },
      "@/lib/cartera-export": { isExcludedCarteraCreditState: () => false },
      "@/lib/credit-informative-balance": { resolveCreditInformativeBalance: () => ({}) },
      "@/lib/credit-factory": { normalizeCreditDevicePlatform: () => null },
      "@/lib/credit-display-number": { creditDisplayNumber: () => "" },
      "@/lib/credit-display-number-server": { getCreditDisplayNumbers: async () => new Map(), withCreditDisplayNumber: value => value },
      "@/lib/credit-warranty-storage": { getOpenCreditWarranties: async () => [] },
      "@/lib/portfolio-collection-evidence": { getPortfolioCollectionEvidence: async () => new Map() },
      "@/lib/portfolio-collections": { calculatePortfolioCollections: () => null },
      "@/lib/credit-assigned-seller": { resolveCreditAssignedAdministrator: () => null },
      "@/lib/ally-payments-core": { resolveAllyPaymentPlatform: () => "IPHONE" },
      "@/lib/credit-capital": { resolveCapitalOriginal: () => 0 },
      "@/lib/credit-outstanding-balance": { splitOutstandingBalance: () => ({}) },
      "@/lib/credit-payment-plan": { buildCreditPaymentPlan: () => ({}) },
      "@/lib/portfolio-profit": { calculatePortfolioProfit: () => 0, resolvePortfolioInvestment: () => 0 },
      "../_components/finser-navigation": { default: () => null },
      "./portfolio-profit-breakdown": { default: () => null }, "./portfolio-collections": { default: () => null },
      "./portfolio-collection-breakdown": { default: () => null },
      "./portfolio-tabs": { default: props => props.summary, PortfolioCalculationLink: () => null },
      "./fianza-selection": { default: props => props.children, FianzaCheckbox: () => null },
      "./cartera.module.css": styles,
    }).default;
    const html = renderToStaticMarkup(await Page({}));
    assert.equal(html.includes('href="/dashboard/cartera/pausa-mensajes"'), central);
    assert.equal(html.includes("Pausa de mensajes"), central);
  }
});
