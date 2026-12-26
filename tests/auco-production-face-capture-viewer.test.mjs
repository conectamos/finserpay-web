import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";

const viewerPath = "lib/auco/face-capture-viewer.ts";
const routePath = "app/api/aprobaciones/centro/auco/[id]/capturas/route.ts";
const assetPath = "app/api/aprobaciones/centro/auco/[id]/capturas/[attempt]/[role]/route.ts";
const origin = "https://finserpay.com";
const host = "ac-veriface-prod.s3.us-east-1.amazonaws.com";
const signed = (path, signature = "a".repeat(64)) => `https://${host}/${path}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=secret&X-Amz-Date=20261101T000000Z&X-Amz-Expires=1800&X-Amz-SignedHeaders=host&X-Amz-Signature=${signature}`;
const jpeg = new Uint8Array([255, 216, 255, 224, 1, 2, 3]);
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1]);
const errorClass = class CreditApprovalError extends Error {
  constructor(code, message, status) { super(message); this.code = code; this.status = status; }
};
const privateHeaders = { "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff", Vary: "Cookie" };
const principal = { id: 7, rolNombre: "ADMIN", aliadoAccesoCodigo: "FINSERPAY" };
const digest = value => crypto.createHash("sha256").update(value).digest("hex");
const req = (path, headers = {}) => new Request(origin + path, { headers });
const context = (id, attempt, role) => ({ params: Promise.resolve({ id, attempt, role }) });
const basePath = "/api/aprobaciones/centro/auco/42/capturas";
function load(path, dependencies, globals = {}) {
  const source = readFileSync(new URL("../" + path, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const loaded = { exports: {} };
  runInNewContext(compiled, {
    module: loaded, exports: loaded.exports, Request, Response, URL, Buffer, AbortSignal, Uint8Array, Error,
    ...globals, require(name) {
      assert.ok(Object.hasOwn(dependencies, name), `Unexpected dependency: ${name}`);
      return dependencies[name];
    },
  }, { filename: path });
  return loaded.exports;
}
function fixture() {
  const calls = [], actor = { id: principal.id };
  const receipt = {
    face: "X".repeat(16), fingerprint: "bound-fingerprint", documentNumber: "9000000000", fullName: "SYNTHETIC PERSON",
    snapshot: { clienteDocumento: "9000000000", clienteNombre: "SYNTHETIC PERSON" },
    channel: "whatsapp", phone: "+573000000001",
  };
  const row = { draftId: 42, processUuid: "MOCK-UUID", revision: 3, state: "REVIEW", sealed: "mock-seal",
    faceHash: digest("veriface:" + receipt.face), clienteDocumento: receipt.documentNumber,
    draftVersion: "1", processVersion: "2" };
  const provider = { status: "VALIDATED", providerFingerprint: "b".repeat(64), attempts: [
    { number: 1, date: "2026-12-20T00:00:00.000Z", successful: false, similarity: null,
      errorCodes: ["error_multiple_faces"], signalCodes: [], images: { front: signed("front.jpg"), selfie: signed("first.jpg") } },
    { number: 2, date: "2026-12-20T00:02:00.000Z", successful: true, similarity: 99.87,
      errorCodes: [], signalCodes: ["ALERT_FACE"], images: { selfie: signed("second.png"), back: "https://evil.example/secret" } },
  ] };
  const state = { user: principal, enabled: true, row, receipt, provider, actor, error: false, onProvider: undefined,
    response: () => new Response(jpeg, { headers: { "Content-Type": "image/jpeg", "Content-Length": String(jpeg.length) } }) };
  const http = {
    analystCenterPrivateHeaders: privateHeaders,
    requireAnalystCenterActor: async () => state.actor,
    analystCenterErrorResponse: error => Response.json({ code: error.code ?? "CENTER_UNAVAILABLE" }, { status: error.status ?? 503, headers: privateHeaders }),
    analystCenterQuery(request, names) {
      const query = new URL(request.url).searchParams;
      for (const key of query.keys()) {
        if (!names.includes(key) || query.getAll(key).length !== 1) throw new errorClass("INVALID_REQUEST", "invalid", 400);
      }
      return query;
    },
  };
  const dependencies = {
    "server-only": {}, "node:crypto": crypto,
    "@/lib/aliados": { isFinserPayCentralAlly: code => code === "FINSERPAY" },
    "@/lib/auth": { getNominalApprovalWorkspaceSessionUser: async () => state.user },
    "@/lib/roles": { isAdminRole: role => role === "ADMIN" },
    "@/lib/credit-approval-errors": { CreditApprovalError: errorClass },
    "@/lib/analyst-center-http": http,
    "@/lib/prisma": { default: { async $queryRawUnsafe(query, id) {
      calls.push(["db", id]);
      assert.match(query, /^\s*SELECT /);
      assert.match(query, /"withdrawalRequestedAt" IS NULL/);
      assert.match(query, /"creditoId" IS NULL/);
      return id === 42 && state.row ? [{ ...state.row }] : [];
    } } },
    "./client": { createAucoCreditClient: () => ({ async readFaceCaptures(input) {
      calls.push(["provider", { ...input }]);
      if (state.error) throw new Error("AUCO_MISMATCH");
      state.onProvider?.();
      return state.provider;
    } }) },
    "./config": { origin, productionAucoEnabled: () => state.enabled, productionKeys: () => ({}) },
    "./record": { digest, fingerprint: () => "bound-fingerprint", openReceipt: () => state.receipt },
  };
  const viewer = load(viewerPath, dependencies, {
    process: { env: { AUCO_PRODUCTION_STORAGE_KEY: Buffer.alloc(32, 54).toString("base64url") } },
    fetch: async (url, options) => {
      calls.push(["image", url.href, options]);
      return state.response();
    },
  });
  const shared = { "@/lib/auco/face-capture-viewer": viewer,
    "@/lib/analyst-center-http": http, "@/lib/credit-approval-errors": { CreditApprovalError: errorClass } };
  return { state, calls, viewer, manifest: load(routePath, shared), asset: load(assetPath, shared) };
}
const inspect = async api => api.manifest.GET(req(basePath), context("42"));
const get = async (api, href, attempt = "1", role = "front") => api.asset.GET(req(href), context("42", attempt, role));

test("el manifiesto muestra intentos sin divulgar referencias protegidas ni atribuir aceptaciones individuales", async () => {
  const api = fixture();
  const response = await inspect(api);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), privateHeaders["Cache-Control"]);
  assert.equal(response.headers.get("cross-origin-resource-policy"), "same-origin");
  const text = await response.text();
  for (const confidential of [host, "X-Amz", "MOCK-UUID", "secret", api.state.receipt.documentNumber, "providerFingerprint", "ACCEPTED"]) {
    assert.ok(!text.includes(confidential));
  }
  const data = JSON.parse(text);
  assert.equal(data.status, "VALIDATED");
  assert.deepEqual(data.attempts.map(value => value.outcome), ["FAILED", "SUCCESS"]);
  assert.deepEqual(data.attempts[1].signalCodes, ["ALERT_FACE"]);
  assert.deepEqual(data.attempts[1].images.map(value => value.role), ["selfie"]);
  assert.match(data.attempts[0].images[0].href, /^\/api\/aprobaciones\/centro\/auco\/42\/capturas\/1\/front\?proof=\d{13}\.[a-f0-9]{64}$/);
  assert.equal(api.calls.filter(call => call[0] === "image").length, 0);
});

test("el proxy reconsulta la prueba, permite renovar la firma S3 y entrega solo datos de imagen", async () => {
  const api = fixture();
  const manifest = await (await inspect(api)).json();
  const href = manifest.attempts[0].images[0].href;
  api.state.provider.attempts[0].images.front = signed("front.jpg", "c".repeat(64));
  const image = await get(api, href);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get("content-type"), "image/jpeg");
  assert.equal(image.headers.get("content-disposition"), "inline");
  assert.equal(image.headers.get("cache-control"), privateHeaders["Cache-Control"]);
  assert.deepEqual(new Uint8Array(await image.arrayBuffer()), jpeg);
  const download = api.calls.find(call => call[0] === "image");
  assert.equal(download[1], api.state.provider.attempts[0].images.front);
  assert.equal(download[2].redirect, "error");
  assert.equal(download[2].credentials, "omit");
  assert.equal(api.calls.filter(call => call[0] === "provider").length, 2);
  api.state.response = () => new Response(png, { headers: { "Content-Type": "image/png" } });
  const selfie = await get(api, manifest.attempts[1].images[0].href, "2", "selfie");
  assert.equal(selfie.status, 200);
  assert.deepEqual(new Uint8Array(await selfie.arrayBuffer()), png);
});

test("rechaza cambios de actor, revisión, evidencia, ranura y destino antes de descargar", async () => {
  for (const change of [
    api => { api.state.actor = { id: 8 }; api.state.user = { ...principal, id: 8 }; },
    api => { api.state.row.revision++; },
    api => { api.state.row.processVersion++; },
    api => { api.state.provider.providerFingerprint = "d".repeat(64); },
    api => { api.state.provider.attempts[0].images.front = signed("other.jpg"); },
    api => { api.state.provider.attempts[0].images.front = signed("front.jpg").replace(host, host + ".evil.example"); },
    api => { api.state.provider.attempts[0].images.front = signed("front.jpg").replace("https://", "http://"); },
    api => { api.state.provider.attempts[0].images.front = "https://" + host + "/front.jpg"; },
    api => { api.state.row = null; },
  ]) {
    const api = fixture();
    const data = await (await inspect(api)).json();
    change(api);
    const result = await get(api, data.attempts[0].images[0].href);
    assert.equal(result.status, 404);
    assert.equal(api.calls.filter(call => call[0] === "image").length, 0);
  }
  const api = fixture();
  const href = (await (await inspect(api)).json()).attempts[0].images[0].href;
  assert.equal((await get(api, href, "1", "selfie")).status, 404);
  assert.equal((await get(api, href.replace(/proof=\d+/, "proof=1000000000000"))).status, 404);
  assert.equal((await get(api, href + "&proof=duplicate")).status, 400);
  assert.equal(api.calls.filter(call => call[0] === "image").length, 0);
});

test("filtra tipo, tamaño, redirección y contenido antes de servir", async () => {
  const variants = [
    () => new Response("<svg/>", { headers: { "Content-Type": "image/svg+xml" } }),
    () => new Response("not a jpeg", { headers: { "Content-Type": "image/jpeg" } }),
    () => new Response(jpeg, { status: 302, headers: { "Content-Type": "image/jpeg", Location: "https://evil.example" } }),
    () => new Response(jpeg, { headers: { "Content-Type": "image/jpeg", "Content-Length": "9000000" } }),
    () => new Response(new Uint8Array(5 * 1024 * 1024 + 1), { headers: { "Content-Type": "image/png" } }),
    () => new Response(jpeg, { headers: { "Content-Type": "image/jpeg", "Content-Length": "100" } }),
  ];
  for (const response of variants) {
    const api = fixture();
    const href = (await (await inspect(api)).json()).attempts[0].images[0].href;
    api.state.response = response;
    const asset = await get(api, href);
    assert.equal(asset.status, 404);
    assert.equal((await asset.json()).code, "AUCO_CAPTURE_UNAVAILABLE");
  }
});

test("descarta las imágenes si cambia el expediente durante la consulta o la descarga", async () => {
  const api = fixture();
  api.state.onProvider = () => { api.state.row.processVersion++; };
  assert.deepEqual(await (await inspect(api)).json(), { available: false });
  api.state.onProvider = undefined;
  const href = (await (await inspect(api)).json()).attempts[0].images[0].href;
  api.state.response = () => {
    api.state.row = null;
    return new Response(jpeg, { headers: { "Content-Type": "image/jpeg" } });
  };
  assert.equal((await get(api, href)).status, 404);
});

test("requiere sesión nominal de Administración Central y solicitud vigente vinculada", async () => {
  for (const user of [null, { ...principal, id: 8 }, { ...principal, rolNombre: "ANALYST" },
    { ...principal, aliadoAccesoCodigo: "OTRO" }]) {
    const api = fixture();
    api.state.user = user;
    assert.equal((await inspect(api)).status, 403);
    assert.equal((await get(api, basePath + "/1/front?proof=" + Date.now() + "." + "a".repeat(64))).status, 403);
    assert.equal(api.calls.length, 0);
  }
  const api = fixture();
  assert.equal((await api.manifest.GET(req(basePath, { "sec-fetch-site": "cross-site" }), context("42"))).status, 403);
  assert.equal((await api.manifest.GET(req(basePath, { origin: "https://evil.example" }), context("42"))).status, 403);
  assert.equal((await api.manifest.GET(req(basePath + "?debug=true"), context("42"))).status, 400);
  assert.equal(api.calls.length, 0);
  api.state.receipt.fingerprint = "wrong";
  assert.deepEqual(await (await inspect(api)).json(), { available: false });
  assert.equal(api.calls.filter(call => call[0] === "provider").length, 0);
  api.state.receipt.fingerprint = "bound-fingerprint";
  api.state.error = true;
  assert.deepEqual(await (await inspect(api)).json(), { available: false });
  api.state.error = false;
  api.state.enabled = false;
  assert.deepEqual(await (await inspect(api)).json(), { available: false });
});
