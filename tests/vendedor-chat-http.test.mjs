import { strict as assert } from "node:assert";
import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { createJiti } from "jiti";
import ts from "typescript";

const jiti = createJiti(import.meta.url, { alias: {
  "@": fileURLToPath(new URL("..", import.meta.url)),
  "server-only": fileURLToPath(new URL("../node_modules/next/dist/compiled/server-only/empty.js", import.meta.url)),
} });
const http = await jiti.import("../lib/atencion-http.ts");
const session = await jiti.import("../lib/session.ts");
const roles = await jiti.import("../lib/roles.ts");
const service = await jiti.import("../lib/vendedor-chat/service.ts");

// The route and gate use an isolated environment. The origin guard, stream
// reader, parser, permission checks, reply signing and HTTP responses are real.
function compile(file) {
  const code = ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  return (env, modules) => {
    const exports = {};
    runInNewContext(code, { exports, process: { env }, require(name) {
      assert.ok(Object.hasOwn(modules, name), "Unexpected dependency " + name);
      return modules[name];
    } });
    return exports;
  };
}
const route = compile("../app/api/ventas/asistente/route.ts");
const permissions = compile("../lib/vendedor-chat/permission.ts");
const base = "https://ventas.example.test";
const documento = "900054321";
const query = { intent: "condiciones", documento };
const secret = randomBytes(32).toString("hex");

function harness(options = {}) {
  const env = { SESSION_SECRET: secret, FINSER_VENDEDOR_CHAT_ENABLED: "true", ...options.env };
  const permission = permissions(env, { "../roles": roles });
  const user = { id: 7, rolNombre: "VENDEDOR", activo: true, sedeAccesoActiva: true, aliadoAccesoActivo: true,
    aliadoId: 3, aliadoAccesoId: 3, sedeId: 4, sedeAccesoId: 4, ...options.user };
  const seller = { id: 6, sedeId: 4, accesoSedeId: 4, activo: true, debeCambiarPin: false, tipoPerfil: "VENDEDOR", ...options.seller };
  const cookies = new Map([[session.SESSION_COOKIE_NAME, "private-account"], [session.SELLER_SESSION_COOKIE_NAME, "private-profile"]]);
  const calls = [], journal = [], operations = [];
  function trace(stage) {
    calls.push(stage);
    if (stage === options.fail) throw Error("private-detail SQL " + documento + " " + secret);
  }
  const operation = (intent, actor, document, key) => {
    trace("operation");
    operations.push({ intent, actor, document, key });
    if (!key && (intent === "prorroga" || intent === "desistir")) {
      return { status: "confirm", text: "Revisa tu solicitud.", choices: [{ label: "Confirmar", key: "private-choice" }] };
    }
    return { status: "ok", text: "Consulta completada.", fields: [{ label: "Resultado", value: intent }] };
  };
  const api = route(env, {
    "node:crypto": {createHmac},
    "next/headers": { cookies: async () => {
      trace("cookies");
      return { get: name => ({ value: cookies.get(name) }), has: name => cookies.has(name) };
    } },
    "@/lib/atencion-http": http, "@/lib/session": session, "@/lib/vendedor-chat/permission": permission,
    "@/lib/vendedor-chat/service": service, "@/lib/prisma": { default: {} },
    "@/lib/auth": { getSessionUser: async flags => {
      trace("account");
      assert.equal(flags.readOnly, true);
      return options.noUser ? null : user;
    } },
    "@/lib/seller-auth": { getSellerSessionUser: async account => {
      trace("profile");
      assert.equal(account, user);
      return options.noSeller ? null : seller;
    } },
    "@/lib/vendedor-chat/journal": { sellerJournal: () => ({
      async begin(event) { trace("begin"); journal.push(event); return options.admission ?? "accepted"; },
      async end(id, result) { trace("end"); journal.push({ id, result }); },
    }) },
    "@/lib/vendedor-chat/estudio": { consultarEstudio: (a, d, intent) => operation(intent, a, d) },
    "@/lib/vendedor-chat/prorroga": { gestionarProrroga: (a, d, key) => operation("prorroga", a, d, key) },
    "@/lib/vendedor-chat/desistir": { gestionarDesistimiento: (a, d, key) => operation("desistir", a, d, key) },
  });
  async function post(status, data = query, overrides = {}) {
    const headers = new Headers({ origin: base, "sec-fetch-site": "same-origin",
      "content-type": "application/json; charset=utf-8", "x-finser-perfil": permission.sellerChatProfile({ user, seller }) });
    for (const [name, value] of Object.entries(overrides)) {
      if (value === null) headers.delete(name);
      else headers.set(name, value);
    }
    const request = new Request(base + "/api/ventas/asistente", {
      method: "POST", headers, body: typeof data === "string" || data === null ? data : JSON.stringify(data),
    });
    const response = await api.POST(request);
    assert.equal(response.status, status);
    assert.equal(response.headers.get("cache-control"), "private, no-store, max-age=0");
    assert.equal(response.headers.get("vary"), "Cookie");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.match(response.headers.get("content-type"), /^application\/json/);
    assert.equal(response.headers.get("set-cookie"), null);
    const raw = await response.text();
    assert.ok(!raw.includes(secret));
    assert.doesNotMatch(raw, /private-|SQL|900054321|stack|prisma/i);
    const result = JSON.parse(raw);
    if (status !== 200 || result.status === "blocked") {
      assert.equal(result.status, "blocked");
      assert.deepEqual(Object.keys(result).sort(), ["status", "text"]);
      assert.ok(result.text.length > 0);
    }
    return result;
  }
  return { api, user, seller, cookies, calls, journal, operations, post };
}

test("la memoria del chat depende de ambas sesiones y del perfil vigente sin ejecutar gestiones",async()=>{
  const f=harness(), action={action:"chat-memory"};
  const first=await f.post(200,action);
  assert.match(first.key,/^[a-f0-9]{64}$/);
  assert.deepEqual(await f.post(200,action),first);
  for(const cookie of [session.SESSION_COOKIE_NAME,session.SELLER_SESSION_COOKIE_NAME]){
    const previous=f.cookies.get(cookie);
    f.cookies.set(cookie,"otra");
    assert.notEqual((await f.post(200,action)).key,first.key);
    f.cookies.set(cookie,previous);
  }
  await f.post(403,action,{"x-finser-perfil":"otro"});
  await f.post(403,action,{origin:"https://otro.example.test"});
  await f.post(400,{...action,...query});
  await harness({noSeller:true}).post(403,action);
  assert.deepEqual(f.operations,[]);
  assert.deepEqual(f.journal,[]);
});

test("POST de ventas usa el actor de la sesión, registra una huella y responde sin caché", async () => {
  const f = harness();
  assert.equal(f.api.runtime, "nodejs");
  assert.equal(f.api.dynamic, "force-dynamic");
  assert.equal(f.api.GET, undefined);
  for (const intent of ["condiciones", "ubicacion"]) {
    const result = await f.post(200, { intent, documento });
    assert.equal(result.status, "ok");
    assert.equal(result.fields[0].value, intent);
    const op = f.operations.at(-1);
    assert.equal(op.actor.user, f.user);
    assert.equal(op.actor.seller, f.seller);
    assert.equal(op.document, documento);
    assert.equal(op.intent, intent);
    const [start, end] = f.journal.slice(-2);
    assert.equal(start.id, end.id);
    assert.equal(end.result, "ok");
    assert.match(start.fingerprint, /^[a-f0-9]{64}$/);
    assert.ok(!JSON.stringify(start).includes(documento));
  }
  assert.equal(f.operations.length, 2);
});

test("el interruptor y el origen se comprueban antes de abrir cookies o leer datos", async () => {
  for (const value of [undefined, "false", "1", "TRUE"]) {
    const f = harness({ env: { FINSER_VENDEDOR_CHAT_ENABLED: value } });
    await f.post(404);
    assert.deepEqual(f.calls, []);
  }
  const f = harness();
  for (const headers of [
    { origin: null }, { origin: "null" }, { origin: "https://otros.example.test" },
    { origin: base + "/otra" }, { host: "diferente.example.test" }, { "x-forwarded-proto": "http" },
    { "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" },
  ]) await f.post(403, query, headers);
  assert.deepEqual(f.calls, []);
});

test("requiere ambas sesiones y rechaza cualquier contexto de aprobaciones, incluso una cookie vacía", async () => {
  for (const name of [session.SESSION_COOKIE_NAME, session.SELLER_SESSION_COOKIE_NAME,
    session.APPROVAL_ACCESS_COOKIE_NAME, session.APPROVAL_ANALYST_SESSION_COOKIE_NAME, session.APPROVAL_SHARED_COOKIE_NAME]) {
    const f = harness();
    if (f.cookies.has(name)) f.cookies.delete(name);
    else f.cookies.set(name, "");
    await f.post(403);
    assert.deepEqual(f.calls, ["cookies"]);
  }
});

test("un perfil de otra pestaña, una sesión inválida o un rol distinto no puede operar", async () => {
  for (const options of [
    { noUser: true }, { noSeller: true }, { user: { rolNombre: "ADMIN" } }, { user: { rolNombre: "ANALISTA_APROBACION" } },
    { user: { activo: false } }, { user: { aliadoAccesoActivo: false } }, { user: { sedeAccesoActiva: false } },
    { seller: { tipoPerfil: "SUPERVISOR" } }, { seller: { activo: false } }, { seller: { debeCambiarPin: true } },
    { seller: { sedeId: 9 } }, { seller: { accesoSedeId: 9 } },
  ]) {
    const f = harness(options);
    await f.post(403);
    assert.deepEqual(f.journal, []);
    assert.deepEqual(f.operations, []);
  }
  const f = harness();
  for (const value of [null, "", "7.8.3.4.4", "7.6.3.5.4"]) await f.post(403, query, { "x-finser-perfil": value });
  assert.deepEqual(f.journal, []);
});

test("solo admite JSON válido de hasta 1024 bytes y rechaza campos de autoridad o confirmaciones incompletas", async () => {
  const f = harness();
  for (const invalid of [null, "", "{", "null", [], {}, { ...query, documento: 123 }, { ...query, documento: "123 456" },
    { ...query, id: 18 }, { ...query, intent: "consultar" }, { ...query, aliadoId: 10 }, { ...query, vendedorId: 8 },
    { ...query, token: "otro" }, { ...query, intent: "prorroga", compromiso: true }, { ...query, intent: "desistir", compromiso: true }]) {
    await f.post(400, invalid);
  }
  await f.post(400, query, { "content-type": "text/plain" });
  await f.post(400, JSON.stringify(query).padEnd(1025), { "content-length": "1" });
  assert.deepEqual(f.journal, []);
  assert.equal((await f.post(200, JSON.stringify(query).padEnd(1024))).status, "ok");
  assert.equal(f.operations.length, 1);
});

test("cada gestión necesita una confirmación vinculada a la sesión y al compromiso correspondiente", async () => {
  for (const intent of ["prorroga", "desistir"]) {
    const f = harness();
    const preview = await f.post(200, { intent, documento });
    assert.equal(preview.status, "confirm");
    assert.deepEqual(Object.keys(preview.choices[0]).sort(), ["label", "token"]);
    const next = { intent, documento, token: preview.choices[0].token };
    if (intent === "prorroga") {
      await f.post(400, next);
      next.compromiso = true;
    }
    assert.equal(f.operations.length, 1);
    assert.equal(f.operations[0].key, undefined);
    assert.equal((await f.post(200, next)).status, "ok");
    assert.deepEqual(f.operations.map(op => op.key), [undefined, undefined, "private-choice"]);
    assert.equal(f.journal[2].parent, f.journal[0].id);
    for (const name of [session.SESSION_COOKIE_NAME, session.SELLER_SESSION_COOKIE_NAME]) {
      const other = harness();
      other.cookies.set(name, "private-different");
      assert.equal((await other.post(200, next)).status, "blocked");
      assert.ok(other.operations.every(op => op.key === undefined));
    }
  }
});

test("errores y límites devuelven mensajes seguros sin repetir operaciones", async () => {
  const missing = harness({ env: { SESSION_SECRET: undefined } });
  await missing.post(503);
  assert.deepEqual(missing.journal, []);
  for (const fail of ["cookies", "account", "profile", "begin", "end"]) {
    const f = harness({ fail });
    await f.post(503);
    assert.equal(f.operations.length, fail === "end" ? 1 : 0);
  }
  for (const admission of ["limited", "expired"]) {
    const f = harness({ admission });
    assert.equal((await f.post(200)).status, "blocked");
    assert.deepEqual(f.operations, []);
  }
  const f = harness({ fail: "operation" });
  assert.equal((await f.post(200)).status, "blocked");
  assert.equal(f.journal.at(-1).result, "error");
  assert.equal(f.calls.filter(stage => stage === "operation").length, 1);
});
