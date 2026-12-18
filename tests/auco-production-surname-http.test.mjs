import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

// Execute the real route and analyst policy with inert session and provider ports.
function compile(file) {
  const source = readFileSync(new URL("../" + file, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  return dependencies => {
    const exports = {};
    runInNewContext(outputText, {
      exports, Buffer, TextDecoder, URL, Response,
      require(name) {
        assert.ok(Object.hasOwn(dependencies, name), name);
        return dependencies[name];
      },
    }, { filename: file });
    return exports;
  };
}

const loadRoute = compile("app/api/aprobaciones/centro/auco/[id]/apellido/route.ts");
const loadHttp = compile("lib/analyst-center-http.ts");
const errors = compile("lib/credit-approval-errors.ts")({});
const origin = "https://finser.test";
const analyst = { id: 17, nombre: "Analista de prueba" };
const decision = { surname: "APELLIDO DE PRUEBA", confirmed: true, proof: "ab".repeat(32) };
const inspection = { available: true, registeredSurname: decision.surname, readSurname: "PRUEBA", proof: decision.proof };

class SurnameReviewError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

function fixture({ nominal = analyst, shared, failure, recheck = false } = {}) {
  const calls = [];
  const http = loadHttp({
    "server-only": {},
    "next/server": { NextResponse: Response },
    "@/lib/auth": { getNominalApprovalWorkspaceSessionUser: async () => nominal },
    "@/lib/approval-shared-session": { getApprovalSharedRequestActor: async () => shared },
    "@/lib/credit-approval-errors": errors,
    "@/lib/approval-operations-read": { OperationalCaseReadError: class extends Error {} },
  });
  const service = (op, result) => async (...args) => {
    calls.push([op, ...structuredClone(args)]);
    if (failure) throw failure;
    return result;
  };
  const route = (recheck ? compile("app/api/aprobaciones/centro/auco/[id]/revalidar/route.ts") : loadRoute)({
    "@/lib/auco/server": { recheckAucoReview: service("recheck",{state:"SIGNED",message:"Verificado"}) },
    "@/lib/analyst-center-http": http,
    "@/lib/auco/config": { origin },
    "@/lib/auco/analyst-surname": {
      SurnameReviewError,
      inspectAnalystSurname: service("inspect", inspection),
      approveAnalystSurname: service("approve", { sent: true }),
    },
  });
  async function request(method, { id = "23", query = "", body = JSON.stringify(decision), headers = {} } = {}) {
    const base = new Headers({ origin, "sec-fetch-site": "same-origin", "content-type": "application/json; charset=utf-8" });
    for (const [key, value] of Object.entries(headers)) {
      if (value === null) base.delete(key);
      else base.set(key, value);
    }
    const url = origin + "/api/aprobaciones/centro/auco/" + id + (recheck ? "/revalidar" : "/apellido") + query;
    const input = new Request(url, { method, headers: base, body: method === "POST" ? body : undefined });
    const response = await route[method](input, { params: Promise.resolve({ id }) });
    assert.match(response.headers.get("cache-control"), /private, no-store, max-age=0/);
    assert.equal(response.headers.get("vary"), "Cookie");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    return { status: response.status, data: await response.json() };
  }
  return { request, calls };
}

test("revalidación nominal y confirmada, sin admitir destino, actor o evidencia externos", async () => {
  const body = JSON.stringify({ confirm:true });
  for(const [settings, options, code] of [
    [{ nominal:null },{},401], [{shared:null},{},403], [{shared:{id:22}},{},403],
    [{},{headers:{origin:"https://otro.invalid"}},403], [{},{headers:{"sec-fetch-site":"cross-site"}},403],
    [{},{id:"0001"},400], [{},{query:"?actor=8"},400], [{},{body:"{}"},400],
    [{},{body:JSON.stringify({confirm:true,phone:"otra línea"})},400],
    [{},{body:JSON.stringify({confirm:false})},400], [{},{body:" ".repeat(150)+body},400],
    [{},{headers:{"content-type":"text/plain"}},400],
  ]) {
    const f=fixture({recheck:true,...settings});
    assert.equal((await f.request("POST",{body,...options})).status,code);
    assert.deepEqual(f.calls,[]);
  }
  const f=fixture({recheck:true});
  const response=await f.request("POST",{body,headers:{"x-actor-id":"42"}});
  assert.equal(response.status,200);
  assert.deepEqual(f.calls,[["recheck",23,analyst.id]]);
});

test("la lectura privada solo inspecciona y la decisión identifica al actor de la sesión nominal", async () => {
  const { request, calls } = fixture();
  assert.deepEqual(await request("GET"), { status: 200, data: inspection });
  assert.deepEqual(calls, [["inspect", 23, analyst.id]]);
  const result = await request("POST", { headers: { "x-actor-id": "77", "sec-fetch-site": null } });
  assert.deepEqual(result, { status: 200, data: { sent: true } });
  assert.deepEqual(calls[1], ["approve", 23, analyst.id, decision]);
  assert.equal(calls.length, 2);
});

test("sin sesión nominal o con acceso compartido incluso caducado no se consulta ni se aprueba", async () => {
  for (const [options, expected] of [[{ nominal: null }, 401], [{ shared: { id: 88 } }, 403], [{ shared: null }, 403]]) {
    const { request, calls } = fixture(options);
    for (const method of ["GET", "POST"]) assert.equal((await request(method)).status, expected);
    assert.deepEqual(calls, []);
  }
});

test("rechaza identificadores inválidos y cualquier parámetro adicional en lectura y decisión", async () => {
  const { request, calls } = fixture();
  for (const method of ["GET", "POST"]) {
    for (const id of ["0", "-2", "023", "23.0", "D-23", "2147483648", "10000000000"]) {
      assert.equal((await request(method, { id })).status, 400);
    }
    for (const query of ["?actor=77", "?id=24", "?proof=privado", "?confirmed=true", "?refresh=1&refresh=1"]) {
      assert.equal((await request(method, { query })).status, 400);
    }
  }
  assert.deepEqual(calls, []);
});

test("la aprobación exige el origen exacto y rechaza contextos cruzados", async () => {
  const { request, calls } = fixture();
  for (const headers of [{ origin: null }, { origin: origin + ".invalid" }, { origin: "http://finser.test" },
    { "sec-fetch-site": "same-site" }, { "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "none" }]) {
    assert.equal((await request("POST", { headers })).status, 403);
  }
  assert.deepEqual(calls, []);
});

test("se exigen exactamente los apellidos, la prueba y la confirmación explícita sin suplantación", async () => {
  const { request, calls } = fixture();
  for (const change of [{ actor: 77 }, { actorId: 77 }, { id: 24 }, { phone: "otro" },
    { confirmed: undefined }, { confirmed: false }, { confirmed: 1 }, { confirmed: "true" },
    { proof: undefined }, { proof: null }, { surname: undefined }, { surname: [] }]) {
    const body = JSON.stringify({ ...decision, ...change });
    assert.equal((await request("POST", { body })).status, 400);
  }
  for (const body of [null, "", "null", "[]", "{", new Uint8Array([255, 0])]) {
    assert.equal((await request("POST", { body })).status, 400);
  }
  assert.deepEqual(calls, []);
});

test("limita el cuerpo JSON por bytes recibidos aunque se oculte o falsee la longitud", async () => {
  const { request, calls } = fixture();
  for (const headers of [{ "content-type": null }, { "content-type": "text/plain" }, { "content-length": "1025" }]) {
    assert.equal((await request("POST", { headers })).status, 400);
  }
  const huge = JSON.stringify({ ...decision, surname: "Ñ".repeat(512) });
  assert.ok(huge.length < 1024 && Buffer.byteLength(huge) > 1024);
  for (const headers of [{}, { "content-length": "1" }]) {
    assert.equal((await request("POST", { headers, body: huge })).status, 400);
  }
  assert.deepEqual(calls, []);
  const body = JSON.stringify(decision).padEnd(1024);
  assert.equal((await request("POST", { id: "2147483647", body })).status, 200);
  assert.deepEqual(calls, [["approve", 2147483647, analyst.id, decision]]);
});

test("conserva el conflicto operativo y no expone fallos internos ni datos de revisión", async () => {
  for (const method of ["GET", "POST"]) {
    const conflict = fixture({ failure: new SurnameReviewError("La solicitud cambió.", 409) });
    assert.deepEqual(await conflict.request(method), { status: 409, data: { error: "La solicitud cambió." } });
    const internal = fixture({ failure: new Error("INTERNAL " + decision.proof) });
    const result = await internal.request(method);
    assert.equal(result.status, 503);
    assert.equal(result.data.code, "CENTER_UNAVAILABLE");
    assert.doesNotMatch(JSON.stringify(result.data), /INTERNAL|APELLIDO|abababab/);
  }
});
