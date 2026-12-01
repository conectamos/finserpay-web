import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { jsx } from "react/jsx-runtime";
import ts from "typescript";

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "..");
const empty = () => null;
const Link = ({ children, ...props }) => jsx("a", { ...props, children });

function load(file, overrides = {}, globals = {}) {
  const { outputText } = ts.transpileModule(readFileSync(path.join(root, file), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  });
  const mod = { exports: {} };
  const resolve = (name) => {
    if (name in overrides) return overrides[name];
    if (name === "./commission-balances") return { __esModule: true, default: empty };
    if (name === "next/link") return { __esModule: true, default: Link };
    if (name.endsWith("finser-brand") || name === "./logout-button") return { __esModule: true, default: empty };
    if (name === "./attention-notifications") return { AttentionNotificationBell: empty };
    if (name.endsWith(".module.css")) return {};
    if (name === "@/lib/roles") return load("lib/roles.ts");
    if (name === "@/lib/commissions") return load("lib/commissions.ts");
    if (name === "@/app/_components/finser-ui") return load("app/_components/finser-ui.tsx");
    if (name === "@/app/_components/finser-confirm-dialog") return { __esModule: true, default: empty };
    return require(name);
  };
  new Function("require", "module", "exports", ...Object.keys(globals), outputText)(resolve, mod, mod.exports, ...Object.values(globals));
  return mod.exports;
}

const Sidebar = load("app/dashboard/_components/admin-sidebar.tsx").default;
const render = (adminCentral, rolUsuario) => renderToStaticMarkup(jsx(Sidebar, {
  adminCentral, rolUsuario, activeHref: "/dashboard/comisiones", nombreUsuario: "Verificación de permisos",
}));

test("Comisiones aparece únicamente para el administrador central real", () => {
  for (const [central, role, expected] of [
    [true, "ADMIN", true], [false, "ADMIN", false], [true, "ANALISTA_APROBACION", false],
    [false, "ANALISTA_APROBACION", false], [true, "VENDEDOR", false], [true, "SUPERVISOR", false],
  ]) {
    const html = render(central, role);
    assert.equal(html.includes('href="/dashboard/comisiones"'), expected, `${central}/${role}`);
    if (expected) assert.match(html, /href="\/dashboard\/comisiones" aria-current="page"/);
  }
});

test("Comisiones usa el wordmark original sobre el menú oscuro", () => {
  const html = render(true, "ADMIN");
  assert.match(html, /bg-\[var\(--fp-graphite\)\]/);
  assert.match(html, /src="\/branding\/finserpay-wordmark-transparent\.png"[^>]+alt="FINSER PAY"|alt="FINSER PAY"[^>]+src="\/branding\/finserpay-wordmark-transparent\.png"/);
});

test("la integración conserva los módulos recientes y el menú aislado del analista", () => {
  const central = render(true, "ADMIN");
  for (const route of ["aprobaciones", "solicitudes", "pagos-aliados", "lista-negra", "integraciones/enrolamiento-iphone", "datacredito/liberaciones"]) {
    assert.ok(central.includes(`href="/dashboard/${route}"`), route);
  }
  const ally = render(false, "ADMIN");
  assert.ok(ally.includes('href="/dashboard/pendientes"'));
  assert.ok(ally.includes('href="/dashboard/pagos-aliados"'));
  const analyst = render(true, "ANALISTA_APROBACION");
  assert.ok(analyst.includes('href="/dashboard/aprobaciones"'));
  assert.ok(!analyst.includes('href="/dashboard/pagos-aliados"'));
  assert.ok(!analyst.includes('href="/dashboard/creditos"'));
});

test("la página de comisiones exige el guard central antes de devolver contenido", async () => {
  let calls = 0;
  const Page = load("app/dashboard/comisiones/page.tsx", {
    "@/lib/dashboard-access": { requireCentralAdminDashboardAccess: async () => { calls++; throw new Error("CENTRAL_ONLY"); } },
    "@/app/dashboard/_components/admin-sidebar": { default: empty },
    "@/app/dashboard/_components/admin-workspace-topbar": { default: empty },
    "./commission-admin-console": { default: empty },
  }).default;
  await assert.rejects(Page(), /CENTRAL_ONLY/);
  assert.equal(calls, 1);
});

test("saldos exige el acceso central y se monta sin la consola que sincroniza solicitudes", async () => {
  const dependencies = [];
  let allowed = false;
  const Page = load("app/dashboard/comisiones/saldos/page.tsx", {
    "@/lib/dashboard-access": { requireCentralAdminDashboardAccess: async () => {
      if (!allowed) throw new Error("CENTRAL_ONLY");
      return { session: { nombre: "Administrador", rolNombre: "ADMIN" } };
    } },
    "@/app/dashboard/_components/admin-sidebar": { __esModule: true, default: empty },
    "@/app/dashboard/_components/admin-workspace-topbar": { __esModule: true, default: empty },
    "../commission-balances": { __esModule: true, default: (props) => {
      dependencies.push(props);
      return jsx("section", { "aria-label": "Consulta de saldos" });
    } },
  }).default;
  await assert.rejects(Page(), /CENTRAL_ONLY/);
  assert.deepEqual(dependencies, []);
  allowed = true;
  const html = renderToStaticMarkup(await Page());
  assert.match(html, /Consulta de saldos/);
  assert.deepEqual(dependencies, [{ revision: 0 }]);
  assert.match(html, /href="\/dashboard\/comisiones"/);
  assert.ok(!html.includes("Confirmar pago"));
  assert.ok(!html.includes("Rechazar"));
});

const { CommissionBagsTable } = load("app/dashboard/comisiones/commission-admin-console.tsx");

test("las bolsas muestran la cartera y el estado de aliados incluso sin solicitudes", () => {
  const bags = [
    { allyId: 1, allyName: "Aliado sin solicitudes", overdueBalance: 7999, totalBalance: 100000, overduePercent: 7.999, paused: false },
    { allyId: 2, allyName: "Aliado en el límite", overdueBalance: 8000, totalBalance: 100000, overduePercent: 8, paused: true },
    { allyId: 3, allyName: "Aliado sobre el límite", overdueBalance: 10000, totalBalance: 100000, overduePercent: 10, paused: true },
    { allyId: 4, allyName: "Aliado sin cartera", overdueBalance: 0, totalBalance: 0, overduePercent: 0, paused: false },
    { allyId: 5, allyName: "Aliado justo debajo del límite", overdueBalance: 7999999, totalBalance: 100000000, overduePercent: 7.999999, paused: false },
  ];
  const html = renderToStaticMarkup(jsx(CommissionBagsTable, { bags, loading: false }));
  for (const bag of bags) assert.ok(html.includes(bag.allyName));
  assert.match(html, /7,999%/);
  assert.match(html, /8,00%/);
  assert.match(html, /10,00%/);
  assert.match(html, /0,00%/);
  assert.equal((html.match(/En pausa/g) || []).length, 2);
  assert.equal((html.match(/Habilitada/g) || []).length, 3);
  assert.match(html, /Menos de 8%/);
  assert.match(html, /igual o superior al 8%/);
  assert.match(html, /Las reservas anteriores se conservan/);
});

test("la tabla no inventa bolsas durante carga o sin aliados", () => {
  const loading = renderToStaticMarkup(jsx(CommissionBagsTable, { bags: [], loading: true }));
  assert.match(loading, /Consultando cartera de los aliados/);
  assert.ok(!loading.includes("Habilitada"));
  const emptyHtml = renderToStaticMarkup(jsx(CommissionBagsTable, { bags: [], loading: false }));
  assert.match(emptyHtml, /No hay bolsas de aliados para mostrar/);
  assert.ok(!emptyHtml.includes("En pausa"));
});

function elements(tree) {
  if (Array.isArray(tree)) return tree.flatMap(elements);
  if (!tree || typeof tree !== "object") return [];
  return [tree, ...elements(tree.props?.children)];
}

function content(tree) {
  if (Array.isArray(tree)) return tree.map(content).join("");
  if (tree && typeof tree === "object") return content(tree.props?.children);
  return typeof tree === "string" || typeof tree === "number" ? String(tree) : "";
}

function mountConsole() {
  let cursor = 0;
  let tree;
  const slots = [];
  const effects = [];
  const requests = [];
  const dialog = () => null;
  const changed = (previous, next) => !previous || next.some((value, index) => !Object.is(previous[index], value));
  const react = {
    useState(initial) {
      const index = cursor++;
      slots[index] ??= { value: typeof initial === "function" ? initial() : initial };
      const slot = slots[index];
      return [slot.value, update => { slot.value = typeof update === "function" ? update(slot.value) : update; }];
    },
    useRef(initial) {
      const index = cursor++;
      slots[index] ??= { current: initial };
      return slots[index];
    },
    useCallback(fn, deps) {
      const index = cursor++;
      if (changed(slots[index]?.deps, deps)) slots[index] = { deps, fn };
      return slots[index].fn;
    },
    useEffect(fn, deps) {
      const index = cursor++;
      if (!changed(slots[index]?.deps, deps)) return;
      effects.push(() => {
        slots[index]?.cleanup?.();
        slots[index] = { deps, cleanup: fn() };
      });
    },
  };
  const Console = load("app/dashboard/comisiones/commission-admin-console.tsx", {
    react,
    "@/app/_components/finser-confirm-dialog": { __esModule: true, default: dialog },
  }, {
    fetch: (url, init = {}) => new Promise(resolve => {
      requests.push({
        url,
        init,
        respond: body => resolve({ ok: true, status: 200, json: async () => body }),
      });
    }),
    requestAnimationFrame: callback => callback(),
  }).default;
  function update() {
    cursor = 0;
    tree = Console();
    for (const effect of effects.splice(0)) effect();
  }
  async function flush() {
    await new Promise(resolve => setImmediate(resolve));
    update();
  }
  function find(predicate) {
    const match = elements(tree).find(predicate);
    assert.ok(match, "el control o panel debe estar montado");
    return match;
  }
  function select(name) {
    find(node => node.props["aria-label"]?.startsWith("Revisar solicitud de " + name + ",")).props.onClick({ currentTarget: {} });
    update();
  }
  update();
  return { requests, dialog, flush, find, select, update };
}

const alpha = {
  id: "solicitud-alfa", sellerName: "Asesor Alfa", branchName: "Sede Alfa", amount: 300000, status: "PENDING",
  period: "2026-11", createdAt: "2026-11-14T14:00:00.000Z", nequi: "3005552042",
  credits: [{ id: 41, code: "RESPALDO-ALFA", finalizedAt: "2026-11-01T15:00:00.000Z" }], audit: [],
};
const beta = {
  ...alpha, id: "solicitud-beta", sellerName: "Asesor Beta", branchName: "Sede Beta", nequi: "3005557890",
  credits: [{ id: 42, code: "RESPALDO-BETA", finalizedAt: "2026-11-02T15:00:00.000Z" }],
};
function summaries(...rows) {
  return rows.map(({ id, sellerName, branchName, amount, status, period, createdAt, nequi }) => ({
    id, sellerName, branchName, amount, status, period, createdAt, nequiLast4: nequi.slice(-4),
  }));
}

test("al cambiar de solicitud, una respuesta anterior no mezcla el destino ni los créditos", async () => {
  const f = mountConsole();
  await f.flush();
  f.requests[0].respond({ requests: summaries(alpha, beta), bags: [] });
  await f.flush();

  f.select(alpha.sellerName);
  const firstRead = f.requests.at(-1);
  f.select(beta.sellerName);
  const secondRead = f.requests.at(-1);
  assert.equal(firstRead.init.signal.aborted, true);
  assert.equal(secondRead.url, "/api/admin/comisiones/" + beta.id);
  secondRead.respond({ request: beta });
  await f.flush();
  firstRead.respond({ request: alpha });
  await f.flush();

  const detail = () => content(f.find(node => node.props["aria-labelledby"] === "commission-review-title"));
  assert.match(detail(), /Asesor BetaSede Beta/);
  assert.match(detail(), /Nequi •••• 7890/);
  assert.match(detail(), /RESPALDO-BETA/);
  assert.doesNotMatch(detail(), /RESPALDO-ALFA|2042|3005557890/);
  f.find(node => typeof node.props.onClick === "function" && content(node) === "Ver número Nequi").props.onClick();
  f.update();
  assert.match(detail(), /3005557890/);

  f.select(alpha.sellerName);
  assert.doesNotMatch(detail(), /3005557890|RESPALDO-BETA/);
  f.requests.at(-1).respond({ request: alpha });
  await f.flush();
  assert.match(detail(), /Nequi •••• 2042/);
  assert.match(detail(), /RESPALDO-ALFA/);
  assert.doesNotMatch(detail(), /3005552042|7890|RESPALDO-BETA/);
});

test("dos confirmaciones simultáneas generan un solo POST y refrescan el pago seleccionado", async () => {
  const f = mountConsole();
  await f.flush();
  f.requests[0].respond({ requests: summaries(alpha), bags: [] });
  await f.flush();
  f.select(alpha.sellerName);
  f.requests.at(-1).respond({ request: alpha });
  await f.flush();

  f.find(node => node.props["aria-controls"] === "commission-payment").props.onClick();
  f.update();
  const file = new File(["comprobante simulado"], "prueba.png", { type: "image/png" });
  f.find(node => node.props.id === "commission-receipt").props.onChange({ target: { files: [file] } });
  f.update();
  f.find(node => typeof node.props.onClick === "function" && content(node).startsWith("Confirmar pago de ")).props.onClick();
  f.update();
  const action = f.find(node => node.type === f.dialog).props;
  assert.match(action.description, /3005552042/);
  action.onConfirm();
  action.onConfirm();
  const writes = () => f.requests.filter(request => request.init.method === "POST");
  assert.equal(writes().length, 1);
  assert.equal(writes()[0].url, "/api/admin/comisiones/" + alpha.id + "/pagar");
  assert.equal(writes()[0].init.body.get("receipt").name, "prueba.png");

  const paid = { ...alpha, status: "PAID", receiptFileName: "prueba.png", paidAt: "2026-11-14T15:00:00.000Z" };
  writes()[0].respond({ request: { id: paid.id, status: paid.status } });
  await f.flush();
  const queueRead = f.requests.findLast(request => request.url === "/api/admin/comisiones");
  const detailRead = f.requests.findLast(request => request.url === "/api/admin/comisiones/" + alpha.id);
  queueRead.respond({ requests: summaries(paid), bags: [] });
  detailRead.respond({ request: paid });
  await f.flush();
  assert.equal(writes().length, 1);
  assert.match(content(f.find(node => node.props.role === "status")), /Pago confirmado/);
  assert.equal(f.find(node => node.props.download).props.href, "/api/comisiones/solicitudes/" + alpha.id + "/comprobante");
});
