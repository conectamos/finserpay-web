import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { renderToStaticMarkup } from "react-dom/server";
import * as jsxRuntime from "react/jsx-runtime";
import ts from "typescript";
import { load, nodes, ui } from "./cartera-ui-harness.mjs";
import { applyClaimCommand, createRegistry, validateRegistry } from "../lib/fianza-registry.ts";

const roles = load("../lib/roles.ts");
const { isFinserPayCentralAlly } = load("../lib/aliados.ts");
const session = load("../lib/session.ts");
const origin = "http://127.0.0.1:3000";
const endpoint = origin + "/api/fianza-reclamaciones";
const env = {
  NODE_ENV: "development", FINSER_LOCAL_CLAIMS: "1",
  DATABASE_URL: "postgresql://local:local@127.0.0.1:5432/synthetic",
};
const preproduction = {
  NODE_ENV: "production",
  FINSER_CLAIMS_PREPRODUCTION: "1",
  FINSER_LOCAL_CLAIMS: "1",
  FINSER_LOCAL_CLAIMS_STORAGE: "postgres",
  FINSER_LOCAL_CLAIMS_BATCH_ID: "SYNTHETIC-LOT",
  FINSER_LOCAL_CLAIMS_ORIGIN: origin,
  DATABASE_URL: "postgresql://ensayo_ab123:isolated@127.0.0.1:49321/finser_claims_preprod_cd456",
};
const releaseOrigin = "https://finserpay.example";
const releaseHost = "finserpay.example";
const releaseEndpoint = releaseOrigin + "/api/fianza-reclamaciones";
const administrativeRelease = {
  NODE_ENV: "production",
  FINSER_CLAIMS_ADMIN_RELEASE: "1",
  FINSER_CLAIMS_ADMIN_ORIGIN: releaseOrigin,
  FINSER_CLAIMS_ADMIN_BATCH_ID: "SYNTHETIC-LOT",
  DATABASE_URL: "postgresql://synthetic:synthetic@db.railway.internal:5432/synthetic",
  FINSER_CLAIMS_DATABASE_URL: "postgresql://finser_claims_runtime:isolated@db.railway.internal:5432/synthetic",
  RAILWAY_ENVIRONMENT_NAME: "production",
};
const seed = {
  id: "SYNTHETIC-LOT", source: "Lote de prueba de acceso",
  asOf: "2025-01-01T15:00:00Z",
  lines: [
    { row: 2, credit: "000001", daysOverdue: 80, overdue: 111_111, balance: 222_222 },
    { row: 3, credit: "000002", daysOverdue: 50, overdue: 123_456, balance: 444_444 },
  ],
};
const at = "2025-01-02T15:00:00Z";
const sample = {
  kind: "file", expectedVersion: 0, creditIds: [seed.lines[0].credit],
  amounts: { [seed.lines[0].credit]: seed.lines[0].overdue },
  reference: "RAD-TEST", date: "2025-01-02", support: "Soporte sintético",
};
const cross = {
  batchId: seed.id, asOf: seed.asOf, rows: seed.lines.map(line => ({
    credit: line.credit, linked: true, number: line.credit, portfolioDays: line.daysOverdue,
    portfolioBalance: line.balance, portfolioOverdue: line.overdue,
    verifiedCapital: null, informativeCapital: null, status: "PENDIENTE", notes: [],
  })),
};

const compiled = new Map();
function isolated(file, dependencies, globals = {}) {
  if (!compiled.has(file)) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    compiled.set(file, ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText);
  }
  const exports = {};
  runInNewContext(compiled.get(file), {
    exports, URL, Response, Buffer, TextDecoder,
    require: name => {
      assert.ok(Object.hasOwn(dependencies, name), "Dependencia inesperada: " + name);
      return dependencies[name];
    },
    ...globals,
  });
  return exports;
}

const redirectError = location => { throw new Error("redirect " + location); };
const notFoundError = () => { throw new Error("notFound"); };
const ClaimRegistry = ({ initial }) => initial.batch.id;
class RegistryConflict extends Error {}
class RegistryBusy extends Error {}
class RegistryInputError extends Error {}

function fixture(options = {}) {
  const calls = { users: [], auth: [], bootstraps: [], dir: 0, storage: 0, reads: 0, crosses: [], updates: [], persistent: [] };
  let current = createRegistry(seed, "Carga sintética", at);
  const admin = {
    id: 41, nombre: "Administrador de prueba", usuario: "PRIVATE_USER", activo: true, claveHash: "PRIVATE_HASH",
    legacySessionRevokedAt: null, sedeId: 3, rolId: 5, rol: { nombre: options.role ?? "ADMIN" },
    sede: { activa: true, aliadoId: 7, aliado: { id: 7, codigo: "FINSERPAY", activo: true } },
  };
  options.changeUser?.(admin);
  const cookie = new Map([[session.SESSION_COOKIE_NAME, "valid"]]);
  options.changeCookies?.(cookie);
  const nextHeaders = {
    cookies: async () => ({ get: name => cookie.has(name) ? { value: cookie.get(name) } : undefined }),
    headers: async () => new Headers({ host: options.host ?? "127.0.0.1:3000" }),
  };
  const credentials = {
    ...session,
    verifySessionToken: value => value === "valid" ? {
      userId: 41,
      ...(options.legacy ? {} : { credentialVersion: session.getSessionCredentialVersion("PRIVATE_HASH") }),
      ...options.token,
    } : null,
    verifySellerSessionToken: () => null,
    verifyApprovalAnalystSessionToken: () => null,
  };
  const allies = {
    isFinserPayCentralAlly,
    ensureAliadoSchema: async () => calls.bootstraps.push("schema"),
    ensureFinserPayCentralAdmin: async () => calls.bootstraps.push("admin"),
  };
  const prisma = { usuario: { findUnique: async ({ where }) => {
    calls.users.push(where.id);
    if (options.authError) throw options.authError;
    return options.missingUser ? null : admin;
  } } };
  const auth = isolated("../lib/auth.ts", {
    "next/headers": nextHeaders, "@/lib/prisma": { default: prisma }, "@/lib/session": credentials,
    "@/lib/roles": roles, "@/lib/aliados": allies,
  });
  const access = isolated("../lib/fianza-registry-access.ts", {
    "server-only": {}, "next/headers": nextHeaders, "@/lib/session": credentials,
    "@/lib/roles": roles, "@/lib/aliados": allies,
    "@/lib/auth": { getSessionUser: settings => {
      calls.auth.push({ ...settings });
      return auth.getSessionUser(settings);
    } },
  });
  const storage = {
    RegistryConflict, RegistryBusy, RegistryInputError,
    localRegistryDir() {
      calls.dir++;
      return "synthetic-dir";
    },
    registryFile(directory) {
      assert.equal(directory, "synthetic-dir");
      calls.storage++;
      return {
        async read() {
          calls.reads++;
          if (options.readError) throw options.readError;
          return structuredClone(current);
        },
        async readCross(existing) {
          calls.crosses.push(existing.batch.id);
          if (options.crossError) throw options.crossError;
          return structuredClone(cross);
        },
        async update(input, actor) {
          calls.updates.push({ input: structuredClone(input), actor });
          if (options.updateError) throw options.updateError;
          if (typeof input?.expectedVersion === "number" && input.expectedVersion !== current.version) {
            throw new RegistryConflict("Versión de prueba obsoleta.");
          }
          let next;
          try {
            next = validateRegistry(applyClaimCommand(current, input, actor, at));
          } catch (error) {
            throw new RegistryInputError(error.message);
          }
          current = next;
          return structuredClone(current);
        },
      };
    },
  };
  const globals = { process: { env: { ...env, ...options.env } } };
  const preproductionModule = isolated("../lib/fianza-preproduction.ts", {}, globals);
  const adminReleaseModule = isolated("../lib/fianza-admin-release.ts", {
    "./fianza-preproduction": preproductionModule,
  }, globals);
  const http = isolated("../lib/fianza-registry-http.ts", {
    "./fianza-registry-file": storage,
    "./fianza-preproduction": preproductionModule,
    "./fianza-admin-release": adminReleaseModule,
  }, globals);
  const dependencies = {
    "@/lib/fianza-registry-access": access,
    "@/lib/fianza-registry-file": storage,
    "@/lib/fianza-registry-http": http,
    "@/lib/fianza-registry-local-postgres": {
      async localClaimsPostgres(host) {
        calls.persistent.push(["open", host]);
        if (!options.persistent) throw new Error("Unexpected database adapter");
        const config = http.claimsRegistryPostgresConfig(host);
        assert.ok(config);
        return {
          canonicalOrigin: config.canonicalOrigin,
          allowCanonicalProxy: "allowCanonicalProxy" in config,
          allowLocalLoopbackAlias: config.allowLocalLoopbackAlias ?? false,
          repository: {
            async read(actor) {
              calls.persistent.push(["read", actor]);
              return structuredClone(current);
            },
            async readCross(actor) {
              calls.persistent.push(["cross", actor]);
              return structuredClone(cross);
            },
          },
        };
      },
    },
    "@/lib/fianza-registry-persistent-http": {
      createPersistentClaimHandler(config) {
        if (config.allowCanonicalProxy) {
          assert.equal(config.canonicalOrigin, releaseOrigin);
          assert.equal(config.allowLocalLoopbackAlias, false);
        } else {
          assert.equal(config.canonicalOrigin, origin);
        }
        assert.equal(config.enabled, true);
        return async request => {
          const user = await config.getNominalAdminId();
          calls.persistent.push(["handler", user, request.method]);
          return http.registryResponse(await config.repository.read("usuario-" + user));
        };
      },
    },
  };
  const route = isolated("../app/api/fianza-reclamaciones/route.ts", dependencies);
  const page = isolated("../app/(simulacion)/dashboard/cartera/reclamaciones/page.tsx", {
    ...dependencies, "next/headers": nextHeaders, "react/jsx-runtime": jsxRuntime,
    "next/navigation": { redirect: redirectError, notFound: notFoundError },
    "@/app/_components/finser-ui": ui, "./claim-registry": { default: ClaimRegistry },
  });
  const request = ({ method = "GET", url = endpoint, headers = {}, body } = {}) => {
    const values = new Headers({ host: options.host ?? "127.0.0.1:3000", "sec-fetch-site": "same-origin",
      "content-type": "application/json", origin });
    for (const [key, value] of Object.entries(headers)) {
      if (value === null) values.delete(key);
      else values.set(key, value);
    }
    return new Request(url, { method, headers: values, body, duplex: "half" });
  };
  const call = async request => {
    const routeHandler = route[request.method];
    assert.ok(routeHandler, "Método de la ruta inesperado");
    const response = await routeHandler(request);
    assert.match(response.headers.get("cache-control"), /private.*no-store/);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    const data = await response.json();
    if (!response.ok) {
      assert.deepEqual(Object.keys(data), ["error"]);
      assert.doesNotMatch(JSON.stringify(data), /PRIVATE_|SYNTHETIC-LOT|claveHash/);
    }
    return { response, data, status: response.status };
  };
  return {
    request, call, http, route, page, calls, adminReleaseModule, preproductionModule,
    view: () => page.default(), state: () => structuredClone(current),
  };
}

test("el módulo local permanece inaccesible fuera del entorno explícito y nunca toca sesión ni almacenamiento", async t => {
  const cases = [
    { env: { NODE_ENV: "production" } },
    { env: { NODE_ENV: "test" } },
    { env: { FINSER_LOCAL_CLAIMS: "" } },
    { env: { FINSER_LOCAL_CLAIMS: "true" } },
    { env: { DATABASE_URL: "" } },
    { env: { DATABASE_URL: "postgresql://user:pass@db.provider.test/database" } },
    { env: { DATABASE_URL: "postgresql://localhost@db.provider.test/database" } },
    { env: { DATABASE_URL: "file://localhost/path" } },
    { env: { DATABASE_URL: "nonsense" } },
    { host: "finserpay.test" },
    { host: "localhost,finserpay.test" },
    { host: "localhost.provider.test" },
    { host: "localhost:0" },
  ];
  for (const [index, options] of cases.entries()) {
    await t.test("guarda " + (index + 1), async () => {
      const f = fixture(options);
      assert.equal(f.route.dynamic, "force-dynamic");
      assert.equal(f.route.runtime, "nodejs");
      assert.equal(f.page.dynamic, "force-dynamic");
      assert.equal((await f.call(f.request())).status, 404);
      const post = f.request({ method: "POST", body: JSON.stringify(sample) });
      assert.equal((await f.call(post)).status, 404);
      assert.equal(post.bodyUsed, false);
      await assert.rejects(f.view(), /notFound/);
      assert.deepEqual(f.calls.users, []);
      assert.deepEqual(f.calls.auth, []);
      assert.deepEqual(f.calls.bootstraps, []);
      assert.equal(f.calls.storage, 0);
      assert.equal(f.calls.dir, 0);
    });
  }
});

test("solo el administrador central vigente obtiene el lote y sus conciliaciones", async () => {
  const f = fixture();
  const initial = f.state();
  const received = await f.call(f.request());
  assert.equal(received.status, 200);
  assert.deepEqual(received.data, initial);
  const view = await f.view();
  const workspace = nodes(view, node => node.type === ClaimRegistry);
  assert.equal(workspace.length, 1);
  assert.deepEqual(workspace[0].props.initial, initial);
  assert.deepEqual(workspace[0].props.cross, cross);
  const html = renderToStaticMarkup(view);
  assert.match(html, /SYNTHETIC-LOT/);
  assert.doesNotMatch(JSON.stringify(workspace), /PRIVATE_USER|PRIVATE_HASH|claveHash/);
  assert.deepEqual(f.calls.users, [41, 41]);
  assert.deepEqual(f.calls.auth, [{ readOnly: true }, { readOnly: true }]);
  assert.deepEqual(f.calls.bootstraps, []);
  assert.deepEqual(f.calls.crosses, [seed.id]);
  assert.equal(f.calls.reads, 2);
  assert.deepEqual(f.calls.updates, []);
});

test("la preparación persistente se selecciona solo en desarrollo local y conserva el actor nominal", async () => {
  const config = { FINSER_LOCAL_CLAIMS_STORAGE: "postgres",
    FINSER_LOCAL_CLAIMS_BATCH_ID: seed.id, FINSER_LOCAL_CLAIMS_ORIGIN: origin };
  const local = fixture({ persistent: true, env: config });
  assert.equal((await local.call(local.request())).status, 200);
  const workspace = nodes(await local.view(), node => node.type === ClaimRegistry)[0];
  assert.deepEqual(workspace.props.initial, local.state());
  assert.deepEqual(workspace.props.cross, cross);
  assert.deepEqual(local.calls.persistent, [
    ["open", "127.0.0.1:3000"], ["handler", 41, "GET"], ["read", "usuario-41"],
    ["open", "127.0.0.1:3000"], ["read", "usuario-41"], ["cross", "usuario-41"],
  ]);
  assert.equal(local.calls.storage, 0);
  const production = fixture({ persistent: true, env: { ...config, NODE_ENV: "production" } });
  assert.equal((await production.call(production.request())).status, 404);
  await assert.rejects(production.view(), /notFound/);
  assert.deepEqual(production.calls.persistent, []);
  const bad = fixture({ persistent: true, env: { ...config, FINSER_LOCAL_CLAIMS_ORIGIN: "http://otro.test" } });
  assert.equal((await bad.call(bad.request())).status, 503);
  assert.deepEqual(bad.calls.persistent, []);
  assert.equal(bad.calls.storage, 0);
  assert.equal(nodes(await bad.view(), node => node.type === ClaimRegistry).length, 0);
});

test("preproducción aislada admite el build de producción con actor nominal y persistencia explícita", async () => {
  const f = fixture({ persistent: true, env: preproduction });
  const registered = await f.call(f.request());
  assert.equal(registered.status, 200);
  assert.deepEqual(registered.data, f.state());
  const workspace = nodes(await f.view(), node => node.type === ClaimRegistry)[0];
  assert.deepEqual(workspace.props.initial, f.state());
  assert.deepEqual(workspace.props.cross, cross);
  assert.deepEqual(f.calls.persistent, [
    ["open", "127.0.0.1:3000"], ["handler", 41, "GET"], ["read", "usuario-41"],
    ["open", "127.0.0.1:3000"], ["read", "usuario-41"], ["cross", "usuario-41"],
  ]);
  assert.deepEqual(f.calls.bootstraps, []);
  assert.equal(f.calls.storage, 0);
  const seller = fixture({ persistent: true, env: preproduction, role: "VENDEDOR" });
  assert.equal((await seller.call(seller.request())).status, 403);
  await assert.rejects(seller.view(), /redirect \/dashboard\/cartera/);
  assert.deepEqual(seller.calls.persistent, []);
});

test("la guarda de preproducción rechaza destinos ambiguos, flags incompletos y marcadores de Railway", async t => {
  const cases = [
    { env: { FINSER_CLAIMS_PREPRODUCTION: "true" } },
    { env: { FINSER_CLAIMS_PREPRODUCTION: "" } },
    { env: { FINSER_LOCAL_CLAIMS: "0" } },
    { env: { FINSER_LOCAL_CLAIMS_STORAGE: "file" } },
    { env: { FINSER_LOCAL_CLAIMS_BATCH_ID: "invalid/lote" } },
    { env: { FINSER_LOCAL_CLAIMS_ORIGIN: "https://finserpay.com" } },
    { env: { FINSER_LOCAL_CLAIMS_ORIGIN: "http://127.0.0.1:3000/" } },
    { env: { FINSER_LOCAL_CLAIMS_ORIGIN: "http://127.0.0.1:65536" } },
    { host: "127.0.0.1:3999" },
    { host: "finserpay.com" },
    { env: { DATABASE_URL: "postgresql://ensayo_ab123:isolated@127.0.0.1:49321/finserpay" } },
    { env: { DATABASE_URL: "postgresql://postgres:isolated@127.0.0.1:49321/finser_claims_preprod_cd456" } },
    { env: { DATABASE_URL: "postgresql://ensayo_ab123:isolated@db.provider.test:49321/finser_claims_preprod_cd456" } },
    { env: { DATABASE_URL: "postgresql://ensayo_ab123:isolated@127.0.0.1:49321/finser_claims_preprod_cd456?host=db.provider.test" } },
    { env: { DATABASE_URL: "postgresql://ensayo_ab123:isolated@127.0.0.1/finser_claims_preprod_cd456" } },
    { env: { RAILWAY_ENVIRONMENT_NAME: "production" } },
    { env: { RAILWAY_PROJECT_ID: "production-id" } },
    { env: { RAILWAY_ENVIRONMENT: "" } },
  ];
  for (const [index, options] of cases.entries()) {
    await t.test("guarda de preproducción " + (index + 1), async () => {
      const f = fixture({ ...options, persistent: true, env: { ...preproduction, ...options.env } });
      assert.equal((await f.call(f.request())).status, 404);
      const post = f.request({ method: "POST", body: JSON.stringify(sample) });
      assert.equal((await f.call(post)).status, 404);
      assert.equal(post.bodyUsed, false);
      await assert.rejects(f.view(), /notFound/);
      assert.deepEqual(f.calls.auth, []);
      assert.deepEqual(f.calls.persistent, []);
      assert.equal(f.calls.storage, 0);
    });
  }
});

test("la publicación administrativa requiere el flag nuevo y exclusivamente el Host HTTPS configurado", async t => {
  const f = fixture({ persistent: true, host: releaseHost, env: administrativeRelease });
  const received = await f.call(f.request({ url: releaseEndpoint, headers: { origin: releaseOrigin } }));
  assert.equal(received.status, 200);
  const workspace = nodes(await f.view(), node => node.type === ClaimRegistry)[0];
  assert.deepEqual(workspace.props.initial, f.state());
  assert.deepEqual(workspace.props.cross, cross);
  assert.deepEqual(f.calls.persistent, [
    ["open", releaseHost], ["handler", 41, "GET"], ["read", "usuario-41"],
    ["open", releaseHost], ["read", "usuario-41"], ["cross", "usuario-41"],
  ]);
  assert.equal(f.calls.storage, 0);
  assert.deepEqual(f.calls.bootstraps, []);
  assert.equal(f.http.localClaimsAppEnabled(), true);
  assert.equal(f.http.localClaimsAppEnabled(releaseHost), true);
  assert.equal(f.http.localClaimsAppEnabled("127.0.0.1:3000"), false);
  const seller = fixture({ persistent: true, host: releaseHost, env: administrativeRelease, role: "VENDEDOR" });
  assert.equal((await seller.call(seller.request({ url: releaseEndpoint, headers: { origin: releaseOrigin } }))).status, 403);
  await assert.rejects(seller.view(), /redirect \/dashboard\/cartera/);
  assert.deepEqual(seller.calls.persistent, []);
  assert.equal(seller.calls.storage, 0);

  const cases = [
    { env: { FINSER_CLAIMS_ADMIN_RELEASE: undefined, FINSER_LOCAL_CLAIMS: "1", FINSER_LOCAL_CLAIMS_STORAGE: "postgres" } },
    { env: { FINSER_CLAIMS_ADMIN_RELEASE: "true" } },
    { env: { FINSER_CLAIMS_ADMIN_ORIGIN: "" } },
    { env: { FINSER_CLAIMS_ADMIN_ORIGIN: "http://finserpay.example" } },
    { env: { FINSER_CLAIMS_ADMIN_ORIGIN: releaseOrigin + "/claims" } },
    { env: { FINSER_CLAIMS_ADMIN_ORIGIN: "https://user@finserpay.example" } },
    { env: { FINSER_CLAIMS_ADMIN_BATCH_ID: "bad/batch" } },
    { env: { DATABASE_URL: "" } },
    { env: { FINSER_CLAIMS_DATABASE_URL: "" } },
    { env: { FINSER_CLAIMS_DATABASE_URL: administrativeRelease.DATABASE_URL } },
    { env: { FINSER_CLAIMS_DATABASE_URL: administrativeRelease.FINSER_CLAIMS_DATABASE_URL.replace("/synthetic", "/other") } },
    { env: { FINSER_CLAIMS_DATABASE_URL: administrativeRelease.FINSER_CLAIMS_DATABASE_URL + "?host=other.internal" } },
    { env: { NODE_ENV: "development" } },
    { env: { FINSER_CLAIMS_PREPRODUCTION: "1" } },
    { host: "otro.test" },
    { host: releaseHost + ":443" },
    { host: "127.0.0.1:3000" },
  ];
  for (const [index, options] of cases.entries()) {
    await t.test("publicación denegada " + (index + 1), async () => {
      const denied = fixture({ persistent: true, host: releaseHost, ...options,
        env: { ...administrativeRelease, ...options.env } });
      const request = denied.request({ method: "POST", url: releaseEndpoint,
        headers: { origin: releaseOrigin, "x-forwarded-host": releaseHost, "x-forwarded-proto": "https" },
        body: JSON.stringify(sample) });
      assert.equal((await denied.call(request)).status, 404);
      assert.equal(request.bodyUsed, false);
      await assert.rejects(denied.view(), /notFound/);
      assert.deepEqual(denied.calls.auth, []);
      assert.deepEqual(denied.calls.persistent, []);
      assert.equal(denied.calls.storage, 0);
    });
  }
});

function originHandler(config, env = {}) {
  const f = fixture({ env });
  const calls = [];
  const warnings = [];
  const errorTypes = ["PostgresRegistryAccessDenied", "PostgresRegistryConflict", "PostgresRegistryInputError",
    "PostgresRegistryIntegrityError", "PostgresRegistryNotFound"];
  const { createPersistentClaimHandler } = isolated("../lib/fianza-registry-persistent-http.ts", {
    "./fianza-registry-http": f.http,
    "./fianza-admin-release": f.adminReleaseModule,
    "./fianza-preproduction": f.preproductionModule,
    "./fianza-registry-postgres": Object.fromEntries(errorTypes.map(name => [name, class extends Error {}])),
  }, { console: { warn: warning => warnings.push(JSON.parse(warning)) } });
  const handler = createPersistentClaimHandler({
    ...config, enabled: true,
    async getNominalAdminId() { calls.push(["auth"]); return 41; },
    repository: {
      async read(actor) { calls.push(["read", actor]); return { actor }; },
      async update(command, actor, key) { calls.push(["update", structuredClone(command), actor, key]); return { actor }; },
    },
  });
  const post = (url, headers = {}) => handler(new Request(url, { method: "POST", headers: {
    "content-type": "application/json", "idempotency-key": "nominal-operation-0001", "sec-fetch-site": "same-origin",
    ...headers,
  }, body: JSON.stringify(sample) }));
  return { calls, handler, post, warnings };
}

test("el handler administrativo acepta HTTPS canónico y URLs internas del proxy con Host exacto", async () => {
  const config = { canonicalOrigin: releaseOrigin, allowCanonicalProxy: true };
  const canonicalHeaders = { host: releaseHost, origin: releaseOrigin };
  const trusted = { HOSTNAME: "container-123", RAILWAY_PRIVATE_DOMAIN: "app.railway.internal" };
  for (const [url, headers] of [
    [releaseEndpoint, canonicalHeaders],
    ["http://localhost:8080/api/fianza-reclamaciones", { ...canonicalHeaders, "x-forwarded-proto": "https" }],
    ["https://0.0.0.0:3000/api/fianza-reclamaciones", { ...canonicalHeaders, "x-forwarded-proto": "https" }],
    ["https://container-123:3000/api/fianza-reclamaciones", { ...canonicalHeaders, "x-forwarded-proto": "https" }],
    ["https://app.railway.internal:3000/api/fianza-reclamaciones", { ...canonicalHeaders, "x-forwarded-proto": "https" }],
    ["https://[::]:3000/api/fianza-reclamaciones", { ...canonicalHeaders, "x-forwarded-proto": "https" }],
    ["http://127.0.0.1:8080/api/fianza-reclamaciones",
      { ...canonicalHeaders, "x-forwarded-proto": "https", "x-forwarded-host": releaseHost }],
    ["http://" + releaseHost + "/api/fianza-reclamaciones", { ...canonicalHeaders, "x-forwarded-proto": "https" }],
  ]) {
    const h = originHandler(config, trusted);
    assert.equal((await h.post(url, headers)).status, 200);
    assert.deepEqual(h.calls, [["auth"], ["update", sample, "usuario-41", "nominal-operation-0001"]]);
  }
  for (const [url, headers] of [
    [releaseEndpoint, { origin: releaseOrigin, "x-forwarded-host": releaseHost }],
    [releaseEndpoint, { ...canonicalHeaders, host: "otro.test", "x-forwarded-host": releaseHost }],
    [releaseEndpoint, { ...canonicalHeaders, "x-forwarded-host": "otro.test" }],
    ["http://localhost:8080/api/fianza-reclamaciones", canonicalHeaders],
    ["http://localhost:8080/api/fianza-reclamaciones", { ...canonicalHeaders, "x-forwarded-proto": "http" }],
    ["http://localhost:8080/api/fianza-reclamaciones", { ...canonicalHeaders, "x-forwarded-proto": "https,http" }],
    ["http://externo.test/api/fianza-reclamaciones", { ...canonicalHeaders, "x-forwarded-proto": "https" }],
    ["https://externo.test/api/fianza-reclamaciones", { ...canonicalHeaders, "x-forwarded-proto": "https" }],
    ["https://app.railway.internal.evil.test/api/fianza-reclamaciones", { ...canonicalHeaders, "x-forwarded-proto": "https" }],
    ["https://container-123:3000/api/fianza-reclamaciones", canonicalHeaders],
    [releaseEndpoint, { host: releaseHost }],
    [releaseEndpoint, { ...canonicalHeaders, origin: "https://otro.test" }],
    [releaseEndpoint, { ...canonicalHeaders, origin: "null" }],
    [releaseEndpoint, { ...canonicalHeaders, "sec-fetch-site": "cross-site" }],
  ]) {
    const h = originHandler(config, trusted);
    assert.equal((await h.post(url, headers)).status, 403);
    assert.deepEqual(h.calls, []);
    assert.equal(h.warnings.length, 1);
    assert.deepEqual(Object.keys(h.warnings[0]), ["event", "reason"]);
    assert.equal(h.warnings[0].event, "claim_registry_origin_rejected");
    assert.match(h.warnings[0].reason, /^[A-Z_]+$/);
  }
  const h = originHandler(config);
  const response = await h.handler(new Request(releaseEndpoint, { headers: { host: releaseHost } }));
  assert.equal(response.status, 200);
  assert.deepEqual(h.calls, [["auth"], ["read", "usuario-41"]]);
  const get = originHandler(config, trusted);
  assert.equal((await get.handler(new Request("https://container-123:3000/api/fianza-reclamaciones", {
    headers: { host: releaseHost, "x-forwarded-proto": "https", "sec-fetch-site": "same-origin" },
  }))).status, 200);
  assert.deepEqual(get.calls, [["auth"], ["read", "usuario-41"]]);
  const invalid = originHandler(config, { HOSTNAME: "https://externo.test/path", RAILWAY_PRIVATE_DOMAIN: "externo.test:443" });
  assert.equal((await invalid.post("https://externo.test/api/fianza-reclamaciones", {
    ...canonicalHeaders, "x-forwarded-proto": "https",
  })).status, 403);
  assert.equal(invalid.warnings[0].reason, "INTERNAL_HOST");
});

test("el alias de URL interno en preproducción preserva el Host y puerto loopback configurados", async () => {
  const config = { canonicalOrigin: origin, allowLocalLoopbackAlias: true };
  const headers = { host: "127.0.0.1:3000", origin, "x-forwarded-proto": "http" };
  const direct = originHandler(config);
  assert.equal((await direct.handler(new Request("http://localhost:3000/api/fianza-reclamaciones",
    { headers }))).status, 200);
  assert.deepEqual(direct.calls, [["auth"], ["read", "usuario-41"]]);

  const post = originHandler(config);
  assert.equal((await post.post("http://localhost:3000/api/fianza-reclamaciones", headers)).status, 200);
  assert.deepEqual(post.calls, [["auth"], ["update", sample, "usuario-41", "nominal-operation-0001"]]);
  for (const [url, changed] of [
    ["http://localhost:3999/api/fianza-reclamaciones", {}],
    ["http://otro.test:3000/api/fianza-reclamaciones", {}],
    ["https://localhost:3000/api/fianza-reclamaciones", {}],
    [endpoint, { host: "localhost:3000" }],
    [endpoint, { origin: "http://localhost:3000" }],
    [endpoint, { "x-forwarded-proto": "https" }],
    [endpoint, { "x-forwarded-host": "localhost:3000" }],
  ]) {
    const h = originHandler(config);
    assert.equal((await h.post(url, { ...headers, ...changed })).status, 403);
    assert.deepEqual(h.calls, []);
  }
});

test("instrumentation deshabilita todos los workers únicamente en la preproducción válida", async () => {
  const workers = {
    "./lib/internal-cron": "startInternalCron",
    "./lib/solicitudes-export-jobs": "startSolicitudExportWorker",
    "./lib/ally-settlement-delivery-service": "startSettlementDeliveryWorker",
    "./lib/atencion-push-worker": "startAttentionPushWorker",
    "./lib/atencion-dapta-event-runtime": "startAttentionDaptaEventWorker",
    "./lib/atencion-payment-receipt-runtime": "startAttentionPaymentReceiptWorker",
    "./lib/payment-applied-receipt-runtime": "startPaymentAppliedReceiptWorker",
  };
  const registration = configuration => {
    const calls = [];
    const globals = { process: { env: { NEXT_RUNTIME: "nodejs", ...configuration } } };
    const dependencies = {
      "./lib/fianza-preproduction": isolated("../lib/fianza-preproduction.ts", {}, globals),
      ...Object.fromEntries(Object.entries(workers).map(([path, name]) => [
        path, { [name]: () => calls.push(name) },
      ])),
    };
    return { calls, register: isolated("../instrumentation.ts", dependencies, globals).register };
  };
  const valid = registration(preproduction);
  await valid.register();
  assert.deepEqual(valid.calls, []);
  const invalid = registration({ ...preproduction, RAILWAY_SERVICE_ID: "production-id" });
  await assert.rejects(invalid.register(), /base y un origen locales aislados/);
  assert.deepEqual(invalid.calls, []);
  const live = registration({ NODE_ENV: "production" });
  await live.register();
  assert.deepEqual(live.calls, Object.values(workers));
  const build = registration({ NODE_ENV: "production", NEXT_PHASE: "phase-production-build" });
  await build.register();
  assert.deepEqual(build.calls, []);
});

test("se deniega a usuarios ajenos, inactivos y sesiones revocadas antes de leer o registrar el lote", async t => {
  const only = name => cookie => { cookie.clear(); cookie.set(name, "valid"); };
  const cases = [
    ["sin sesión", { changeCookies: cookie => cookie.clear() }],
    ["sesión inválida", { changeCookies: cookie => cookie.set(session.SESSION_COOKIE_NAME, "invalid") }],
    ["sesión comercial", { changeCookies: only(session.SELLER_SESSION_COOKIE_NAME) }],
    ["sesión de analista", { changeCookies: only(session.APPROVAL_ANALYST_SESSION_COOKIE_NAME) }],
    ["sesión por enlace", { changeCookies: only(session.APPROVAL_ACCESS_COOKIE_NAME) }],
    ["enlace convertido", { token: { approvalAccessGrantId: "LINK" } }],
    ["aprobación compartida", { changeCookies: cookie => cookie.set(session.APPROVAL_SHARED_COOKIE_NAME, "valid") }],
    ["usuario eliminado", { missingUser: true }],
    ["usuario inactivo", { changeUser: user => { user.activo = false; } }],
    ["sede inactiva", { changeUser: user => { user.sede.activa = false; } }],
    ["aliado inactivo", { changeUser: user => { user.sede.aliado.activo = false; } }],
    ["sin sede", { changeUser: user => { user.sede = null; } }],
    ["sin aliado", { changeUser: user => { user.sede.aliado = null; } }],
    ["administrador externo", { changeUser: user => { user.sede.aliado.codigo = "EXTERNO"; } }],
    ["vendedor", { role: "VENDEDOR" }],
    ["supervisor", { role: "SUPERVISOR" }],
    ["especialista de aprobaciones", { role: "ANALISTA_APROBACION" }],
    ["credencial cambiada", { changeUser: user => { user.claveHash = "replacement"; } }],
    ["sesión antigua revocada", { legacy: true, changeUser: user => { user.legacySessionRevokedAt = new Date(); } }],
  ];
  for (const [name, options] of cases) {
    await t.test(name, async () => {
      const f = fixture(options);
      assert.equal((await f.call(f.request())).status, 403);
      const post = f.request({ method: "POST", body: JSON.stringify(sample) });
      assert.equal((await f.call(post)).status, 403);
      assert.equal(post.bodyUsed, false);
      await assert.rejects(f.view(), /redirect \/dashboard\/cartera/);
      assert.deepEqual(f.calls.bootstraps, []);
      assert.equal(f.calls.dir, 0);
      assert.equal(f.calls.storage, 0);
      assert.equal(f.calls.reads, 0);
      assert.deepEqual(f.calls.updates, []);
    });
  }
});

test("la route rechaza orígenes ajenos, esquemas y parámetros fuera del contrato", async () => {
  const f = fixture();
  const cases = [
    { headers: { origin: null } },
    { headers: { origin: "null" } },
    { headers: { origin: "http://malicious.test" } },
    { headers: { origin: "http://localhost:3000" } },
    { headers: { origin: origin + "/ruta" } },
    { headers: { "sec-fetch-site": "cross-site" } },
    { headers: { "sec-fetch-site": "same-site" } },
    { url: endpoint.replace("http:", "https:") },
    { url: endpoint + "?actor=99" },
  ];
  const initial = f.state();
  for (const options of cases) {
    const request = f.request({ method: "POST", body: JSON.stringify(sample), ...options });
    assert.equal((await f.call(request)).status, 403);
    assert.equal(request.bodyUsed, false);
  }
  assert.equal((await f.call(f.request({ headers: { "sec-fetch-site": "cross-site" } }))).status, 403);
  assert.equal((await f.call(f.request({ url: endpoint + "?id=9" }))).status, 403);
  const unsupported = await f.http.handleLocalClaimRegistry(f.request({ method: "PUT" }), "synthetic-dir", "usuario-41");
  assert.equal(unsupported.status, 405);
  assert.equal(f.calls.reads, 0);
  assert.deepEqual(f.calls.updates, []);
  assert.deepEqual(f.state(), initial);
});

test("los cuerpos inválidos provocan errores HTTP antes de enviar datos al registro", async () => {
  const f = fixture();
  const request = options => f.request({ method: "POST", ...options });
  assert.equal((await f.call(request({ headers: { "content-type": "text/plain" }, body: "{}" }))).status, 415);
  assert.equal((await f.call(request({ body: undefined }))).status, 400);
  for (const body of ["{", "España", new Uint8Array([0xff, 0xfe, 0x00])]) {
    assert.equal((await f.call(request({ body }))).status, 400);
  }
  assert.equal((await f.call(request({ body: "{}", headers: { "content-length": "NaN" } }))).status, 413);
  assert.equal((await f.call(request({ body: "{}", headers: { "content-length": "9" } }))).status, 400);
  assert.equal((await f.call(request({ body: "{}", headers: { "content-length": "24577" } }))).status, 413);
  const oversized = new ReadableStream({ start(controller) {
    controller.enqueue(new Uint8Array(24 * 1024));
    controller.enqueue(new Uint8Array(1));
    controller.close();
  } });
  assert.equal((await f.call(request({ body: oversized }))).status, 413);
  assert.deepEqual(f.calls.updates, []);
  assert.equal(f.state().version, 0);
});

test("el actor proviene exclusivamente de la sesión, el conflicto de versión se devuelve como 409 y los cambios no son financieros", async () => {
  const f = fixture();
  const initial = f.state();
  const attempt = f.request({ method: "POST", body: JSON.stringify({
    ...sample, actor: "usuario-999", userId: 999, balance: 1, execute: true, certified: true,
  }) });
  const saved = await f.call(attempt);
  assert.equal(saved.status, 200);
  assert.equal(saved.data.version, 1);
  assert.deepEqual(saved.data.batch.lines.map(line => line.status), ["RADICADO", "PENDIENTE_RADICACION"]);
  assert.equal(saved.data.history.at(-1).actor, "usuario-41");
  assert.equal(saved.data.history.at(-1).command.kind, "file");
  assert.doesNotMatch(JSON.stringify(saved.data), /usuario-999|userId|certified|execute/);
  assert.deepEqual(saved.data.batch.lines.map(({ balance, overdue }) => [balance, overdue]),
    initial.batch.lines.map(({ balance, overdue }) => [balance, overdue]));
  assert.deepEqual(f.calls.bootstraps, []);
  const retry = await f.call(f.request({ method: "POST", body: JSON.stringify(sample) }));
  assert.equal(retry.status, 409);
  assert.deepEqual(f.state(), saved.data);
  for (const invalid of [
    null, [], {}, { ...sample, expectedVersion: 1, kind: "execute" },
    { ...sample, expectedVersion: 1, creditIds: [seed.lines[1].credit], amounts: { [seed.lines[1].credit]: -1 } },
  ]) {
    const result = await f.call(f.request({ method: "POST", body: JSON.stringify(invalid) }));
    assert.equal(result.status, 400);
    assert.deepEqual(f.state(), saved.data);
  }
});

test("el HTTP retorna conflictos y errores de almacenamiento sin revelar información interna", async () => {
  for (const [error, status] of [
    [new RegistryConflict("Versión obsoleta"), 409],
    [new RegistryBusy("Registro ocupado"), 409],
    [new RegistryInputError("Importe inválido"), 400],
    [new Error("PRIVATE_DATA"), 503],
  ]) {
    const f = fixture({ updateError: error });
    const result = await f.call(f.request({ method: "POST", body: JSON.stringify(sample) }));
    assert.equal(result.status, status);
    assert.equal(f.state().version, 0);
  }
  const authFailure = fixture({ authError: new Error("PRIVATE_AUTH") });
  assert.equal((await authFailure.call(authFailure.request())).status, 503);
  assert.equal(authFailure.calls.storage, 0);
  const readFailure = fixture({ readError: new Error("PRIVATE_DB") });
  assert.equal((await readFailure.call(readFailure.request())).status, 503);
  const html = renderToStaticMarkup(await readFailure.view());
  assert.match(html, /Registro local no disponible/);
  assert.doesNotMatch(html, /PRIVATE_|SYNTHETIC-LOT/);
  assert.deepEqual(readFailure.calls.crosses, []);
  const crossFailure = fixture({ crossError: new Error("PRIVATE_CROSS") });
  const workspaces = nodes(await crossFailure.view(), node => node.type === ClaimRegistry);
  assert.equal(workspaces.length, 1);
  assert.equal(workspaces[0].props.cross, null);
});

test("el proxy resguarda la ruta administrativa y la ejecución sigue bloqueada por diseño", async () => {
  const next = () => ({ kind: "next" });
  const { proxy } = isolated("../proxy.ts", {
    "next/server": { NextResponse: { next, json: Response.json, redirect: url => ({ kind: "redirect", url: String(url) }) } },
  });
  function check(pathname, cookieNames, method = "GET") {
    const url = origin + pathname;
    return proxy({
      nextUrl: { pathname, search: "", clone: () => new URL(url) },
      method, headers: new Headers({ authorization: "Bearer test" }),
      cookies: { get: name => cookieNames.includes(name) ? { value: "value" } : undefined },
    });
  }
  const api = "/api/fianza-reclamaciones";
  const page = "/dashboard/cartera/reclamaciones";
  for (const method of ["GET", "POST"]) {
    assert.equal(check(api, [], method).status, 401);
    assert.equal(check(api, [session.APPROVAL_ACCESS_COOKIE_NAME], method).status, 401);
    assert.equal(check(api, [session.APPROVAL_SHARED_COOKIE_NAME], method).status, 401);
    assert.equal(check(api, [session.SESSION_COOKIE_NAME, session.APPROVAL_ANALYST_SESSION_COOKIE_NAME], method).status, 403);
    assert.equal(check(api, [session.SESSION_COOKIE_NAME, session.SELLER_SESSION_COOKIE_NAME], method).status, 403);
    assert.deepEqual(check(api, [session.SESSION_COOKIE_NAME], method), next());
  }
  assert.match(check(page, []).url, /\/aliados$/);
  assert.match(check(page, [session.SELLER_SESSION_COOKIE_NAME, session.SESSION_COOKIE_NAME]).url, /\/dashboard$/);
  assert.deepEqual(check(page, [session.SESSION_COOKIE_NAME]), next());

  const { POST } = isolated("../app/api/fianzas/ejecutar/route.ts", {});
  for (const environment of ["development", "production"]) {
    const denied = isolated("../app/api/fianzas/ejecutar/route.ts", {}, { process: { env: {
      ...administrativeRelease, NODE_ENV: environment, FINSER_LOCAL_CLAIMS: "1", FINSER_FIANZAS_EXECUTION: "1",
    } } }).POST;
    for (const handler of [POST, denied]) {
      const request = new Request(origin + "/api/fianzas/ejecutar?force=true", { method: "POST",
        body: JSON.stringify({ certified: true, funds: 1_234_567, execute: true, role: "ADMIN" }),
      });
      const result = handler(request);
      assert.equal(result.status, 423);
      assert.equal(request.bodyUsed, false);
      assert.equal((await result.json()).code, "FIANZAS_BLOQUEADAS");
    }
  }
});

