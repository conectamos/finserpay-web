import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { load } from "./cartera-ui-harness.mjs";

const simulation = load("../lib/fianzas-simulation.ts");
const preflight = load("../lib/fianzas-preflight.ts", { "@/lib/fianzas-simulation": simulation });
const { buildFianzaPreflight, sameFianzaPreflight } = preflight;
const roles = load("../lib/roles.ts");
const allies = load("../lib/aliados.ts");
const admin = { id: 12, rolNombre: "ADMIN", aliadoAccesoCodigo: "FINSERPAY", sedeAccesoActiva: true, aliadoAccesoActivo: true };
const origin = "https://finserpay.test";
const endpoint = origin + "/api/fianzas/prevalidar";
const source = readFileSync(new URL("../app/api/fianzas/prevalidar/route.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function credit(id) {
  return {
    id, number: "TEST-" + id, clientKey: 14, daysOverdue: 20, overdue: 25_000,
    balance: 185_000, reportedCapital: 99_000, openWarranty: false,
    components: { capital: 100_000, interest: 9_500, surety: 75_000, insurance: 500, other: 0 },
    reasons: [], source: "Tabla de amortización", extraPrivateData: "NO_REVELAR",
  };
}

function cut() {
  return {
    asOf: "2030-01-02T12:00:00.000Z", realCollections: 5_000_000,
    paidCapital: 2_000_000, estimatedPaidCapital: 80_000, documentedSurety: 350_000,
    fundReview: { paymentHold: 50_000, allyHold: 100_000, paymentCredits: 1, allyCredits: 2 },
    estimatedSurety: 31_000, unclassifiedCollections: 500,
    credits: [credit(1), credit(2), { ...credit(3), openWarranty: true, number: "NO_REVELAR" }],
  };
}

// Only the nominal session and the repeatable-read snapshot cross this boundary.
function fixture({ user = admin, shared = false, fail = "", snapshot = cut() } = {}) {
  const calls = { auth: [], read: [] };
  const modules = {
    "next/headers": { cookies: async () => ({ get: name => shared && name === "shared" ? { value: "fake" } : undefined }) },
    "@/lib/roles": roles, "@/lib/aliados": allies, "@/lib/session": { APPROVAL_SHARED_COOKIE_NAME: "shared" },
    "@/lib/auth": { getSessionUser: async options => {
      calls.auth.push({ ...options });
      if (fail === "auth") throw new Error("NO_REVELAR");
      return user;
    } },
    "@/lib/fianzas-read": { loadFianzaSnapshot: async id => {
      calls.read.push(id);
      if (fail === "read") throw new Error("NO_REVELAR");
      return snapshot;
    } },
    "@/lib/fianzas-preflight": preflight,
  };
  const exports = {};
  runInNewContext(compiled, {
    exports, URL, Response, TextDecoder, require: name => {
      assert.ok(Object.hasOwn(modules, name), "Dependencia inesperada " + name);
      return modules[name];
    },
  });
  assert.deepEqual(Object.keys(exports).sort(), ["POST", "dynamic", "runtime"]);
  assert.equal(exports.dynamic, "force-dynamic");
  const post = async ({ url = endpoint, headers = {}, body = '{"ids":[2,1]}' } = {}) => {
    const h = new Headers({ origin, "content-type": "application/json; charset=UTF-8", "sec-fetch-site": "same-origin" });
    for (const [key, value] of Object.entries(headers)) {
      if (value === null) h.delete(key);
      else h.set(key, value);
    }
    const response = await exports.POST(new Request(url, { headers: h, method: "POST", body, duplex: "half" }));
    assert.match(response.headers.get("cache-control"), /private.*no-store/);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    const data = await response.json();
    if (!response.ok) assert.deepEqual(Object.keys(data), ["error"]);
    assert.doesNotMatch(JSON.stringify(data), /NO_REVELAR|extraPrivateData|clientKey|operationId|authorized/i);
    return { data, status: response.status };
  };
  return { post, calls };
}

test("dos lecturas del mismo lote reciben cortes independientes sin datos privados ni efectos", async () => {
  const snapshot = cut();
  const before = structuredClone(snapshot);
  const { post, calls } = fixture({ snapshot });
  const a = await post();
  assert.equal(a.status, 200);
  assert.deepEqual(snapshot, before);
  assert.deepEqual(a.data.projection.credits.map(c => c.id), [1, 2]);
  assert.equal(a.data.projection.clients, 1);
  assert.equal(a.data.projection.base.fund, 200_000);
  assert.equal(a.data.projection.fundAfter, 0);
  assert.equal(a.data.projection.difference, 2_000);
  assert.equal(a.data.projection.forgiven, 170_000);
  assert.equal(a.data.projection.ordinaryAfter, 99_000);
  snapshot.asOf = "2030-01-02T12:05:00.000Z";
  const b = await post({
    url: "http://localhost:3000/api/fianzas/prevalidar",
    headers: { "sec-fetch-site": null, host: "finserpay.test", "x-forwarded-proto": "https" },
    body: '{ "ids": [1, 2] }',
  });
  assert.equal(b.status, 200);
  assert.equal(b.data.asOf, snapshot.asOf);
  assert.ok(sameFianzaPreflight(a.data, b.data));
  assert.deepEqual(calls, { auth: [{ readOnly: true }, { readOnly: true }], read: [12, 12] });
});

test("comparación por ID y detalle, incluso con totales idénticos", () => {
  const snapshot = cut();
  const ids = [2, 1];
  const original = buildFianzaPreflight(snapshot, ids);
  const newer = cut();
  newer.credits.reverse();
  newer.asOf = "2030-01-02T12:03:00.000Z";
  assert.ok(sameFianzaPreflight(original, buildFianzaPreflight(newer, [1, 2])));
  assert.deepEqual(ids, [2, 1]);
  for (const mutate of [
    c => { c.credits[0].daysOverdue++; },
    c => { c.credits[1].clientKey++; },
    c => { c.credits[0].overdue++; },
    c => { c.credits[0].components.capital++; c.credits[0].components.interest--;
      c.credits[1].components.capital--; c.credits[1].components.interest++; },
    c => { c.fundReview.paymentHold--; c.fundReview.allyHold++; },
    c => { c.estimatedSurety++; }, c => { c.paidCapital++; c.estimatedPaidCapital--; },
    c => { c.unclassifiedCollections++; }, c => { c.realCollections++; }, c => { c.documentedSurety++; },
  ]) {
    const change = cut();
    mutate(change);
    assert.equal(sameFianzaPreflight(original, buildFianzaPreflight(change, ids)), false);
  }
  for (const failed of [null, {}, { error: "no" }, { ...original, ok: true }, { ...original, asOf: "inválido" },
    { ...original, projection: { ...original.projection, total: null } },
    { ...original, projection: { ...original.projection, approved: true } }]) {
    assert.equal(sameFianzaPreflight(original, failed), false);
  }
});

test("las sesiones no autorizadas nunca cargan saldos", async () => {
  for (const options of [{ user: null }, { shared: true }, ...[
    { rolNombre: "VENDEDOR" }, { rolNombre: "SUPERVISOR" }, { rolNombre: "ANALISTA_APROBACION" },
    { aliadoAccesoCodigo: "EXTERNO" }, { sedeAccesoActiva: false }, { aliadoAccesoActivo: false },
  ].map(overrides => ({ user: { ...admin, ...overrides } }))]) {
    const { post, calls } = fixture(options);
    assert.equal((await post()).status, options.user === null ? 401 : 403);
    assert.deepEqual(calls.read, []);
  }
  for (const fail of ["auth", "read"]) {
    const { post } = fixture({ fail });
    assert.equal((await post()).status, 503);
  }
});

test("se rechaza un origen distinto o ambiguo antes de consultar la sesión", async () => {
  const { post, calls } = fixture();
  for (const headers of [
    { origin: null }, { origin: "null" }, { origin: "https://other.test" },
    { origin: "http://finserpay.test" }, { origin: origin + "/otra" },
    { origin: "https://other.test", "x-forwarded-host": "other.test" },
    { "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" },
    { "x-forwarded-proto": "http" }, { host: "finserpay.test,other.test" },
  ]) assert.equal((await post({ headers })).status, 403);
  assert.equal((await post({ url: endpoint + "?fondo=100" })).status, 400);
  assert.equal((await post({ headers: { "content-type": "text/plain" } })).status, 415);
  assert.deepEqual(calls, { auth: [], read: [] });
});

test("la solicitud solo permite enteros positivos únicos dentro del límite y ningún dato financiero", async () => {
  const { post, calls } = fixture();
  for (const body of [
    null, "", "[]", "{}", "{", '{"ids":[1],"ids":[2]}', '{"ids":[1.00000000000000000001]}',
    '{"ids":[1],"monto":0}', '{"ids":[1],"certificado":true}', '{"ids":[1],"execute":false}',
    '{"ids":[1],"__proto__":null}', ...[
      [], [1, 1], [0], [1.2], [2147483648], [null], [true], [-2], ["2"], "1", [1, {}],
      Array.from({ length: simulation.MAX_FIANZA_CREDITS + 1 }, (_, i) => i + 1),
    ].map(ids => JSON.stringify({ ids })),
  ]) assert.equal((await post({ body })).status, 400);
  assert.equal((await post({ headers: { "content-length": "4097" } })).status, 413);
  assert.equal((await post({ body: new ReadableStream({
    start(c) { c.enqueue(new Uint8Array(3000)); c.enqueue(new Uint8Array(1097)); c.close(); },
  }) })).status, 413);
  assert.deepEqual(calls.read, []);
});

test("un solo crédito inválido o un faltante de un centavo bloquean todo el lote", async () => {
  const snapshot = cut();
  const { post, calls } = fixture({ snapshot });
  assert.equal((await post({ body: '{"ids":[1,3]}' })).status, 409);
  assert.equal((await post({ body: '{"ids":[1,7]}' })).status, 409);
  snapshot.fundReview.allyHold++;
  assert.equal((await post()).status, 409);
  snapshot.fundReview.allyHold--;
  snapshot.credits[0].reasons.push("NO_REVELAR");
  assert.equal((await post()).status, 409);
  assert.equal(calls.read.length, 4);
});
