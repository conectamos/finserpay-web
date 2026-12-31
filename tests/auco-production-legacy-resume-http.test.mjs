import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const origin = "https://finserpay.com";
const path = "/api/creditos/borradores/17/auco/retomar";
const source = readFileSync(new URL("../app" + path.replace("/17/", "/[id]/") + "/route.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
} }).outputText;

function fixture({ authError, result = "AUCO", busy = false } = {}) {
  const events = [], exports = {}, actor = { userId: 21 }, tx = {};
  const imports = {
    "@/lib/auco/config": { origin },
    "@/lib/prisma": { default: { async $transaction(fn) {
      events.push("transaction");
      return fn(tx);
    } } },
    "@/lib/auco/draft": { async readActor() {
      events.push("session");
      if (authError) throw Error(authError);
      return actor;
    } },
    "@/lib/auco/legacy-resume": { async resumeLegacyDraft(transaction, id, viewer) {
      assert.equal(transaction, tx);
      assert.equal(id, 17);
      assert.equal(viewer, actor);
      events.push("resume");
      if (busy) throw Error("AUCO_BUSY");
      return result;
    } },
  };
  runInNewContext(compiled, { exports, process: { env: { AUCO_PRODUCTION_ENABLED: "true" } },
    Response, Error, URL, require(name) { assert.ok(Object.hasOwn(imports, name)); return imports[name]; } });
  assert.equal(exports.GET, undefined);
  const run = ({ id = "17", method = "POST", headers = {}, search = "" } = {}) =>
    exports.POST(new Request(origin + path + search, { method, headers: { origin, ...headers } }),
      { params: Promise.resolve({ id }) });
  return { run, events };
}

test("retomar solo acepta el identificador del borrador y el perfil de la sesión", async () => {
  for (const result of ["AUCO", "LEGACY"]) {
    const { run, events } = fixture({ result });
    const response = await run({ headers: { "sec-fetch-site": "same-origin", "content-length": "0" } });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.deepEqual(await response.json(), { provider: result });
    assert.deepEqual(events, ["session", "transaction", "resume"]);
  }
});

test("una solicitud externa, lectura, otro destino o cuerpo ajeno no puede asignar proveedor", async () => {
  const { run, events } = fixture();
  for (const input of [{ method: "GET" }, { id: "17.0" }, { id: "2147483648" }, { id: "0" },
    { search: "?provider=AUCO" }, { headers: { "content-length": "12" } },
    { headers: { "transfer-encoding": "chunked" } }]) assert.equal((await run(input)).status, 400);
  for (const headers of [{ origin: "https://otro.example" }, { origin: "" }, { "sec-fetch-site": "cross-site" }])
    assert.equal((await run({ headers })).status, 403);
  assert.deepEqual(events, []);
});

test("la recuperación del perfil y los conflictos no devuelven el proveedor anterior", async () => {
  for (const [authError, status, code] of [["AUCO_AUTH_REQUIRED", 401, "AUTH_REQUIRED"],
    ["AUCO_SELLER_SESSION_REQUIRED", 403, "SELLER_SESSION_REQUIRED"], ["AUCO_FORBIDDEN", 403, "AUCO_FORBIDDEN"],
    ["detalle interno", 503, "AUCO_RESUME_UNAVAILABLE"]]) {
    const { run, events } = fixture({ authError });
    const response = await run();
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { code });
    assert.deepEqual(events, ["session"]);
  }
  const response = await fixture({ busy: true }).run();
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { code: "AUCO_BUSY" });
});
