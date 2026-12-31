import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const compile = code => ts.transpileModule(code, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
} }).outputText;
const summary = {};
runInNewContext(compile(read("lib/auco/summary.ts")), { exports: summary });
const hook = compile(read("app/dashboard/creditos/use-auco-process.ts"));
const factory = read("app/dashboard/creditos/credit-factory-console.tsx");
const start = factory.indexOf("const params = new URLSearchParams({ id: String(initialDraftId) })");
const end = factory.indexOf("let firmaSeguroLoadIssue", start);
assert.ok(start > 0 && end > start);
const restore = compile("(async () => { " + factory.slice(start, end) + " onLegacy(); })()");
const legacy = { provider: "LEGACY" };
const assigned = { provider: "AUCO" };
const ready = { ...assigned, processUuid: "11111111-1111-4111-8111-111111111111", revision: 0,
  state: "READY", signed: false, identityApproved: false, mobileActive: false, verifying: false };
const base = "/api/creditos/borradores/17/auco";

function fixture(replies, { id = 17, recover = true } = {}) {
  const calls = [], applied = [], api = {};
  const controller = new AbortController();
  const window = { setTimeout: callback => setTimeout(callback, 0), clearTimeout };
  runInNewContext(hook, {
    exports: api, AbortSignal, window,
    require(name) {
      if (name === "react") return {};
      assert.equal(name, "@/lib/auco/summary");
      return summary;
    },
    async fetch(url, init) {
      calls.push(init.method + " " + url);
      assert.equal(init.cache, "no-store");
      assert.equal(init.credentials, "same-origin");
      assert.equal(init.mode, "same-origin");
      assert.equal(init.redirect, "error");
      assert.equal(init.body, undefined);
      assert.ok(init.signal instanceof AbortSignal);
      const value = replies.shift();
      if (typeof value === "function") return value(controller);
      if (value instanceof Response) return value;
      assert.ok(value, "Solicitud inesperada");
      return Response.json(value);
    },
  });
  const run = () => runInNewContext(restore, {
    ...api, controller, initialDraftId: 17, URLSearchParams, cancelled: false,
    async requestJson(url) {
      assert.equal(url, "/api/creditos/borradores?id=17");
      calls.push("draft");
      return { status: 200, ok: true, data: { item: { id, payload: { dataCreditoAssessmentId: "original" } } } };
    },
    async requestSellerSessionRecovery(target) {
      assert.equal(target, 17);
      calls.push("session");
      return recover;
    },
    applyDraftPayload(item, process) { applied.push([item.payload.dataCreditoAssessmentId, process?.state]); },
    setFirmaSeguroPendingDraftId: value => assert.equal(value, null),
    setFirmaSeguroDraftProcess: value => assert.equal(value, null),
    setNotice() {}, onLegacy() { calls.push("legacy"); },
  });
  return { run, calls, applied, api, controller };
}

test("retomar asigna una vez y exige el resumen real antes de recuperar el borrador original", async () => {
  const f = fixture([legacy, assigned, ready]);
  await f.run();
  assert.deepEqual(f.calls, ["draft", "GET " + base, "POST " + base + "/retomar", "GET " + base]);
  assert.deepEqual(f.applied, [["original", "READY"]]);
  assert.match(factory, /const restoredVeriffValidationId =\s*!assigned &&/);
});

test("la consulta ordinaria es de solo lectura y un proceso existente nunca vuelve a asignarse", async () => {
  const f = fixture([legacy, ready]);
  assert.equal(await f.api.readProvider(17), null);
  await f.run();
  assert.deepEqual(f.calls, ["GET " + base, "draft", "GET " + base]);
  assert.deepEqual(f.applied, [["original", "READY"]]);
});

test("solo una respuesta explícita del servidor conserva el proceso histórico", async () => {
  const f = fixture([legacy, legacy]);
  await f.run();
  assert.deepEqual(f.calls, ["draft", "GET " + base, "POST " + base + "/retomar", "legacy"]);
  assert.deepEqual(f.applied, [["original", undefined]]);
});

test("un conflicto, una respuesta inconsistente o un cambio de perfil no habilitan el flujo anterior", async () => {
  for (const replies of [
    [legacy, Response.json(legacy, { status: 409 })], [legacy, { provider: "unknown" }],
    [legacy, new Response("invalid")], [legacy, assigned, legacy], [legacy, assigned, assigned],
    [legacy, Response.json({ code: "SELLER_SESSION_REQUIRED" }, { status: 403 })],
  ]) {
    const f = fixture(replies, { recover: false });
    await assert.rejects(f.run());
    assert.deepEqual(f.applied, []);
    assert.ok(!f.calls.includes("legacy"));
  }
});

test("una confirmación de perfil o respuesta perdida reinicia la lectura y respeta la asignación ya realizada", async () => {
  for (const response of [Response.json({}, { status: 401 }), () => { throw new Error("network"); }]) {
    const f = fixture([legacy, response, ready]);
    await f.run();
    assert.deepEqual(f.calls, ["draft", "GET " + base, "POST " + base + "/retomar",
      ...(response instanceof Response ? ["session"] : []), "draft", "GET " + base]);
    assert.deepEqual(f.applied, [["original", "READY"]]);
  }
});

test("se cancela al cambiar de borrador o al recibir un identificador distinto", async () => {
  const wrong = fixture([], { id: 18 });
  await assert.rejects(wrong.run());
  assert.deepEqual(wrong.calls, ["draft"]);
  await assert.rejects(wrong.api.resumeLegacyProvider(0, wrong.controller.signal));
  const f = fixture([legacy, controller => { controller.abort(); return Response.json(assigned); }]);
  await assert.rejects(f.run());
  assert.deepEqual(f.calls, ["draft", "GET " + base, "POST " + base + "/retomar"]);
  assert.deepEqual(f.applied, []);
});
