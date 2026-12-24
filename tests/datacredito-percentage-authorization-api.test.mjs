import assert from "node:assert/strict";
import test from "node:test";
import { loadReissueModule as load } from "./credit-approval-reissue-fixture.mjs";

const input = {
  action: "autorizar", documentNumber: "100000001", sourceSolicitudId: 45,
  reason: "Autorización individual de consulta para este titular",
  mutationId: "00000000-0000-4000-8000-000000000001", confirmed: true,
};
const candidate = {
  sourceSolicitudId: 45, decidedAt: "2026-12-24T18:26:00.000Z", queryPercentage: 60,
  expiresAt: "2027-01-08T18:26:00.000Z", authorization: null,
};
const grant = {
  status: "AVAILABLE", targetSolicitudId: null, authorizedAt: "2026-12-24T19:00:00.000Z",
  expiresAt: "2027-01-08T18:26:00.000Z",
};

class CreditApprovalError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
class PercentageAuthorizationError extends Error {
  constructor(code, status) {
    super("Dato interno reservado " + input.documentNumber);
    this.code = code;
    this.status = status;
  }
}

function harness() {
  let session = { id: 7, rolNombre: "ADMIN", aliadoAccesoCodigo: "FINSERPAY" };
  let failure;
  const events = [], logs = [];
  const authModule = { getSessionUser: async () => session };
  const adminAccess = load("lib/datacredito/admin-access.ts", {
    "@/lib/auth": { ...authModule, getNominalApprovalAnalystSessionUser: async () => ({ id: 222 }) },
    "@/lib/aliados": { isFinserPayCentralAlly: code => code === "FINSERPAY" },
    "@/lib/roles": { isAdminRole: role => role === "ADMIN" },
  });
  const creditApproval = { CreditApprovalError };
  const requestReader = load("lib/credit-approval-http.ts", {
    "next/server": { NextResponse: { json: Response.json } },
    "@/lib/auth": authModule, "@/lib/roles": {}, "@/lib/approval-shared-session": {},
    "@/lib/credit-approval-actor": {}, "@/lib/credit-approval": creditApproval,
  });
  const route = load("app/api/creditos/datacredito/admin/control-consultas/[allyId]/autorizaciones/route.ts", {
    "@/lib/datacredito/admin-access": adminAccess,
    "@/lib/credit-approval": creditApproval,
    "@/lib/credit-approval-http": requestReader,
    "@/lib/datacredito/percentage-authorization-storage": {
      PercentageAuthorizationError,
      lookupPercentageAuthorization: async scope => {
        events.push({ operation: "lookup", scope });
        if (failure) throw failure;
        return { candidate: { ...candidate, documentHash: "private-hash" }, secret: "private-top-level" };
      },
      createPercentageAuthorization: async scope => {
        events.push({ operation: "authorize", scope });
        if (failure) throw failure;
        return { candidate: { ...candidate, authorization: { ...grant, actorUserId: 7, mutationId: "private-key" } } };
      },
    },
  }, { console: { error: (...args) => logs.push(args) } });
  const request = (body, headers = {}, url = "https://finserpay.example/api") => new Request(url, {
    method: "POST", headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const context = (allyId = "17") => ({ params: Promise.resolve({ allyId }) });
  return {
    route, events, logs, request, context,
    setSession: value => { session = value; }, setFailure: value => { failure = value; },
    post: (body, headers, allyId) => route.POST(request(body, headers), context(allyId)),
  };
}
const lookup = { action: "buscar", documentNumber: input.documentNumber };

test("la autorización requiere una sesión central nominal antes de leer documento y cuerpo", async () => {
  const h = harness();
  for (const user of [null, { rolNombre: "ADMIN", aliadoAccesoCodigo: "OTRO" },
    { rolNombre: "ANALISTA", aliadoAccesoCodigo: "FINSERPAY" },
    { rolNombre: "VENDEDOR", aliadoAccesoCodigo: "FINSERPAY" }]) {
    h.setSession(user);
    const unopenedRequest = new Proxy({}, { get() { throw new Error("El body no debe leerse"); } });
    const unopenedContext = new Proxy({}, { get() { throw new Error("El contexto no debe leerse"); } });
    const response = await h.route.POST(unopenedRequest, unopenedContext);
    assert.equal(response.status, user ? 403 : 401);
    assert.match(response.headers.get("cache-control"), /private.*no-store/);
  }
  assert.equal(h.events.length, 0);
  assert.equal(h.route.GET, undefined);
  assert.equal(h.route.PATCH, undefined);
});

test("rechaza orígenes externos, cuerpos no admitidos, aliados inválidos y campos de autoridad inyectados", async () => {
  const h = harness();
  for (const headers of [
    { "sec-fetch-site": "cross-site" },
    { "sec-fetch-site": "same-site" },
    { origin: "https://externo.example" },
    { "Content-Type": "text/plain" },
  ]) assert.equal((await h.post(input, headers)).status, 403);
  for (const allyId of ["0", "-1", "017", "2147483648", "17.5", "otro"]) {
    assert.equal((await h.post(lookup, {}, allyId)).status, 400);
  }
  for (const body of [
    null, [], 4, "texto", { action: "incorrecta" },
    { ...lookup, allyId: 88 },
    { ...lookup, actorUserId: 88 },
    { ...lookup, providerEnvironment: "production" },
    { ...lookup, documentNumber: 100000001 },
    { ...input, confirmed: false },
    { ...input, confirmed: "true" },
    { ...input, sourceSolicitudId: "45" },
    { ...input, reason: 123 },
    { ...input, mutationId: undefined },
    { ...input, force: true },
    { ...input, reason: "x".repeat(5000) },
  ]) assert.equal((await h.post(body)).status, 400);
  const malformed = new Request("https://finserpay.example/api", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{",
  });
  assert.equal((await h.route.POST(malformed, h.context())).status, 400);
  assert.equal(h.events.length, 0);
});

test("búsqueda central por POST acepta Host canónico de Next y devuelve únicamente la información operativa", async () => {
  const h = harness();
  const request = h.request(lookup, { origin: "https://finserpay.example", host: "finserpay.example", "sec-fetch-site": "same-origin" },
    "http://127.0.0.1:8080/api");
  const response = await h.route.POST(request, h.context());
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /no-store/);
  assert.deepEqual((await response.json()).candidate, candidate);
  assert.deepEqual(h.events.map(event => JSON.parse(JSON.stringify(event))), [{
    operation: "lookup", scope: { allyId: 17, documentNumber: input.documentNumber, actorUserId: 7 },
  }]);
});

test("el permiso exige confirmación, transmite alcance y clave exactos y responde con la autorización pública", async () => {
  const h = harness();
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await h.post(input);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).candidate, { ...candidate, authorization: grant });
  }
  const expected = {
    allyId: 17, documentNumber: input.documentNumber, actorUserId: 7,
    sourceSolicitudId: input.sourceSolicitudId, reason: input.reason, mutationId: input.mutationId,
  };
  assert.deepEqual(h.events.map(event => JSON.parse(JSON.stringify(event))), [
    { operation: "authorize", scope: expected }, { operation: "authorize", scope: expected },
  ]);
});

test("errores conocidos y fallas inesperadas preservan confidencialidad y no ofrecen éxito", async () => {
  const h = harness();
  for (const [failure, status, code] of [
    [new PercentageAuthorizationError("PERCENTAGE_AUTHORIZATION_SOURCE_NOT_ELIGIBLE", 409), 409, "PERCENTAGE_AUTHORIZATION_SOURCE_NOT_ELIGIBLE"],
    [new PercentageAuthorizationError("PERCENTAGE_AUTHORIZATION_DOCUMENT_INVALID", 400), 400, "PERCENTAGE_AUTHORIZATION_DOCUMENT_INVALID"],
    [new PercentageAuthorizationError("PERCENTAGE_AUTHORIZATION_CENTRAL_ADMIN_REQUIRED", 403), 403, "PERCENTAGE_AUTHORIZATION_CENTRAL_ADMIN_REQUIRED"],
    [new Error("Dato privado " + input.documentNumber), 503, "PERCENTAGE_AUTHORIZATION_UNAVAILABLE"],
  ]) {
    h.setFailure(failure);
    const response = await h.post(input);
    assert.equal(response.status, status);
    const result = await response.json();
    assert.equal(result.ok, false);
    assert.equal(result.code, code);
    assert.equal(JSON.stringify([result, h.logs]).includes(input.documentNumber), false);
    assert.equal(result.candidate, undefined);
  }
});
