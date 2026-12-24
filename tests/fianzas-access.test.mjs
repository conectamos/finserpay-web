import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { load, nodes, ui } from "./cartera-ui-harness.mjs";

const roles = load("../lib/roles.ts");
const { isFinserPayCentralAlly } = load("../lib/aliados.ts");
const session = load("../lib/session.ts");
const simulation = load("../lib/fianzas-simulation.ts");
const snapshot = { asOf: "2030-01-01T12:00:00Z", realCollections: 765432101, credits: [] };
const Workspace = ({ snapshot }) => String(snapshot.realCollections);

// Run the page and getSessionUser together. Only the cookie verification, database
// and external UI boundaries are replaced. No credentials or database are needed.
function fixture(options = {}) {
  const calls = { bootstraps: [], users: [], access: [], snapshots: [] };
  const user = {
    id: 41, nombre: "Prueba", usuario: "usuario-interno", activo: true,
    claveHash: "clave-de-prueba", legacySessionRevokedAt: null, sedeId: 3, rolId: 5,
    rol: { nombre: options.role ?? "ADMIN" },
    sede: { activa: true, aliadoId: 7, aliado: { id: 7, codigo: "FINSERPAY", activo: true } },
  };
  options.changeUser?.(user);
  const cookies = new Map([[session.SESSION_COOKIE_NAME, "regular"]]);
  options.changeCookies?.(cookies);
  const headers = { cookies: async () => ({
    get: name => cookies.has(name) ? { value: cookies.get(name) } : undefined,
  }) };
  const sessionMock = {
    ...session,
    verifySessionToken: value => value === "regular" ? {
      userId: 41,
      ...(options.legacy ? {} : { credentialVersion: session.getSessionCredentialVersion("clave-de-prueba") }),
      ...options.token,
    } : null,
    verifySellerSessionToken: () => null,
    verifyApprovalAnalystSessionToken: () => null,
  };
  const aliados = {
    isFinserPayCentralAlly,
    ensureAliadoSchema: async () => calls.bootstraps.push("schema"),
    ensureFinserPayCentralAdmin: async () => calls.bootstraps.push("admin"),
  };
  const prisma = { usuario: { findUnique: async ({ where }) => {
    calls.users.push(where.id);
    if (options.authError) throw options.authError;
    return options.missingUser ? null : user;
  } } };
  const dependencies = {
    "next/headers": headers, "@/lib/roles": roles, "@/lib/session": sessionMock, "@/lib/aliados": aliados,
  };
  const auth = load("../lib/auth.ts", { ...dependencies, "@/lib/prisma": { default: prisma } });
  const page = load("../app/(simulacion)/dashboard/fianzas/page.tsx", {
    ...dependencies,
    "next/navigation": { redirect: location => { throw new Error(`redirect ${location}`); } },
    "@/lib/auth": { getSessionUser: settings => {
      calls.access.push({ ...settings });
      return auth.getSessionUser(settings);
    } },
    "@/lib/fianzas-read": { loadFianzaSnapshot: async userId => {
      calls.snapshots.push(userId);
      if (options.snapshotError) throw options.snapshotError;
      return snapshot;
    } },
    "@/lib/fianzas-simulation": simulation,
    "@/app/_components/finser-ui": ui,
    "@/app/dashboard/_components/finser-navigation": { default: () => null },
    "./fianza-workspace": { default: Workspace },
  });
  const visit = (creditos = "7,11") => page.default({
    searchParams: Promise.resolve({ creditos, userId: "999", adminCentral: "true", rolNombre: "ADMIN" }),
  });
  return { auth, calls, visit, dynamic: page.dynamic };
}

test("la sesión de solo lectura omite ambas inicializaciones sin alterar las sesiones operativas", async () => {
  const { auth, calls } = fixture();
  const readOnly = await auth.getSessionUser({ readOnly: true });
  assert.equal(readOnly.id, 41);
  assert.deepEqual(calls.bootstraps, []);
  const operational = await auth.getSessionUser();
  assert.deepEqual(operational, readOnly);
  assert.deepEqual(calls.bootstraps, ["schema", "admin"]);
  assert.deepEqual(calls.users, [41, 41]);
});

test("solo el administrador central vigente recibe el corte y la selección validada", async () => {
  const { calls, visit, dynamic } = fixture();
  assert.equal(dynamic, "force-dynamic");
  const tree = await visit();
  assert.deepEqual(calls, { bootstraps: [], users: [41], access: [{ readOnly: true }], snapshots: [41] });
  const workspaces = nodes(tree, node => node.type === Workspace);
  assert.equal(workspaces.length, 1);
  const { initialSelection, snapshot: received } = workspaces[0].props;
  assert.deepEqual([...initialSelection.ids], [7, 11]);
  assert.equal(initialSelection.error, null);
  assert.equal(received, snapshot);
  assert.match(renderToStaticMarkup(tree), /765432101/);
  assert.doesNotMatch(JSON.stringify(tree), /clave-de-prueba|usuario-interno|999/);
  const invalid = nodes(await visit("7,7"), node => node.type === Workspace)[0].props.initialSelection;
  assert.equal(invalid.ids.length, 0);
  assert.ok(invalid.error);
});

test("la página redirige sin consultar el corte, inicializar tablas ni exponer saldos", async t => {
  const only = cookie => cookies => { cookies.clear(); cookies.set(cookie, "regular"); };
  const cases = [
    ["sin sesión", { changeCookies: cookies => cookies.clear() }],
    ["sesión inválida", { changeCookies: cookies => cookies.set(session.SESSION_COOKIE_NAME, "invalid") }],
    ["solo cookie de analista", { changeCookies: only(session.APPROVAL_ANALYST_SESSION_COOKIE_NAME) }],
    ["solo enlace de aprobación", { changeCookies: only(session.APPROVAL_ACCESS_COOKIE_NAME) }],
    ["enlace convertido en sesión nominal", { token: { approvalAccessGrantId: "enlace" } }],
    ["usuario eliminado", { missingUser: true }],
    ["usuario inactivo", { changeUser: user => { user.activo = false; } }],
    ["aliado inactivo", { changeUser: user => { user.sede.aliado.activo = false; } }],
    ["contraseña actualizada", { changeUser: user => { user.claveHash = "nueva-clave"; } }],
    ["sesión antigua revocada", { legacy: true,
      changeUser: user => { user.legacySessionRevokedAt = new Date(); } }],
    ["analista de aprobación", { role: "ANALISTA_APROBACION" }],
    ["vendedor", { role: "VENDEDOR" }, "/dashboard"],
    ["supervisor", { role: "SUPERVISOR" }, "/dashboard"],
    ["administrador aliado", { changeUser: user => { user.sede.aliado.codigo = "OTRO"; } }, "/dashboard"],
    ["sin sede", { changeUser: user => { user.sede = null; } }, "/dashboard"],
    ["sin aliado", { changeUser: user => { user.sede.aliado = null; } }, "/dashboard"],
    ["sede inactiva", { changeUser: user => { user.sede.activa = false; } }, "/dashboard"],
    ["aprobación compartida", { changeCookies: cookies => cookies.set(session.APPROVAL_SHARED_COOKIE_NAME, "link") }, "/dashboard"],
  ];
  for (const [name, options, destination = "/aliados"] of cases) {
    await t.test(name, async () => {
      const { calls, visit } = fixture(options);
      await assert.rejects(visit(), { message: `redirect ${destination}` });
      assert.deepEqual(calls.access, [{ readOnly: true }]);
      assert.deepEqual(calls.snapshots, []);
      assert.deepEqual(calls.bootstraps, []);
    });
  }
});

test("un error de sesión no intenta reparar el esquema ni consultar el corte", async () => {
  const authError = new Error("instalación incompleta");
  const { visit, calls } = fixture({ authError });
  await assert.rejects(visit(), authError);
  assert.deepEqual(calls.bootstraps, []);
  assert.deepEqual(calls.snapshots, []);
});

test("un corte denegado tras validar la sesión no filtra el error, la selección ni saldos anteriores", async () => {
  const options = {};
  const { visit, calls } = fixture(options);
  assert.match(renderToStaticMarkup(await visit()), /765432101/);
  options.snapshotError = new Error("interno 765432101");
  const tree = await visit();
  assert.deepEqual(calls.snapshots, [41, 41]);
  assert.deepEqual(calls.bootstraps, []);
  assert.equal(nodes(tree, node => node.type === Workspace).length, 0);
  const html = renderToStaticMarkup(tree);
  assert.match(html, /Simulación no disponible/);
  assert.doesNotMatch(html + JSON.stringify(tree), /interno|765432101|initialSelection|7,11/);
});
