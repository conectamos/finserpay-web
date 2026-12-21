import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const source = readFileSync(new URL("../app/api/aprobaciones/centro/auco/[id]/cambiar-destino-folio/route.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const origin = "https://fabrica.example";
const endpoint = origin + "/api/aprobaciones/centro/auco/42/cambiar-destino-folio";
const context = { params: Promise.resolve({ id: "42" }) };
const proof = "1797690300000." + "a".repeat(64);
const command = { proof, phone: "3100000017", sameCustomer: true, confirm: true };

function handlers({ actor = 7, offer = { available: true, suffix: "0054", proof }, conflict = false } = {}) {
  const calls = [];
  const exports = {};
  const privateHeaders = { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie" };
  class FolioRedirectError extends Error {
    constructor(message, status) {
      super(message);
      this.status = status;
    }
  }
  const deps = {
    "@/lib/analyst-center-http": {
      analystCenterPrivateHeaders: privateHeaders,
      async requireAnalystCenterActor() {
        if (!actor) throw new FolioRedirectError("Inicia sesión con tu cuenta personal.", 403);
        return { id: actor };
      },
      analystCenterErrorResponse(error) { throw error; },
    },
    "@/lib/auco/config": { origin },
    "@/lib/auco/folio-redirect": {
      FolioRedirectError,
      async inspectAucoFolioRedirect(...args) {
        calls.push(["inspect", ...args]);
        return { ...offer, internalPhone: "3100000054" };
      },
      async redirectAucoFolio(...args) {
        calls.push(["redirect", ...args]);
        if (conflict) throw new FolioRedirectError("La solicitud cambió. Consulta su estado.", 409);
        return { state: "FACE_PENDING", message: "AUCO aceptó la nueva validación.", privateCode: "omit" };
      },
    },
  };
  runInNewContext(compiled, {
    exports, Buffer, URL, TextDecoder, Response,
    require(name) { assert.ok(Object.hasOwn(deps, name)); return deps[name]; },
  });
  return { ...exports, calls };
}

function post(body = command, headers = {}, url = endpoint) {
  return new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin, "Sec-Fetch-Site": "same-origin", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

test("GET consulta como analista nominal y devuelve solo la oferta privada", async () => {
  const api = handlers();
  const response = await api.GET(new Request(endpoint), context);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Cache-Control"), /private, no-store/);
  assert.equal(response.headers.get("Vary"), "Cookie");
  assert.deepEqual(await response.json(), { available: true, suffix: "0054", proof });
  assert.deepEqual(api.calls, [["inspect", 42, 7]]);

  const unavailable = handlers({ offer: { available: false, reason: "El folio ya está firmado." } });
  const denied = await unavailable.GET(new Request(endpoint), context);
  assert.deepEqual(await denied.json(), { available: false, reason: "El folio ya está firmado." });
});

test("POST delega el cambio confirmado e informa el conflicto sin otro envío", async () => {
  const api = handlers();
  const sent = await api.POST(post(), context);
  assert.equal(sent.status, 200);
  assert.match(sent.headers.get("Cache-Control"), /private, no-store/);
  assert.deepEqual(await sent.json(), { state: "FACE_PENDING", message: "AUCO aceptó la nueva validación." });
  assert.deepEqual(api.calls, [["redirect", 42, 7, proof, command.phone]]);

  const unavailable = handlers({ conflict: true });
  const conflict = await unavailable.POST(post(), context);
  assert.equal(conflict.status, 409);
  assert.deepEqual(await conflict.json(), { ok: false, error: "La solicitud cambió. Consulta su estado." });
  assert.deepEqual(unavailable.calls, [["redirect", 42, 7, proof, command.phone]]);
});

test("las dos rutas exigen cuenta personal y POST no procesa peticiones de origen ajeno", async () => {
  const denied = handlers({ actor: 0 });
  assert.equal((await denied.GET(new Request(endpoint), context)).status, 403);
  assert.equal((await denied.POST(post(), context)).status, 403);
  assert.deepEqual(denied.calls, []);

  const api = handlers();
  for (const headers of [{ Origin: "https://otro.example" }, { "Sec-Fetch-Site": "cross-site" }]) {
    assert.equal((await api.POST(post(command, headers), context)).status, 403);
  }
  assert.deepEqual(api.calls, []);
});

test("rechaza una prueba mal formada, número sin confirmación, cuerpos excesivos y un borrador inválido", async () => {
  const api = handlers();
  for (const invalid of [
    { ...command, sameCustomer: false }, { ...command, confirm: false },
    { ...command, phone: "+573100000017" }, { ...command, proof: "x" },
    { ...command, extra: true }, " ".repeat(193) + JSON.stringify(command),
  ]) {
    assert.equal((await api.POST(post(invalid), context)).status, 400);
  }
  assert.equal((await api.POST(post(command, { "Content-Type": "text/plain" }), context)).status, 400);
  assert.equal((await api.POST(post(command, {}, endpoint + "?etapa=firma"), context)).status, 400);
  assert.equal((await api.GET(new Request(endpoint), { params: Promise.resolve({ id: "2147483648" }) })).status, 400);
  assert.deepEqual(api.calls, []);
});
