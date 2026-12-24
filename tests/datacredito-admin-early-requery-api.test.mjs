import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";

function load(path, dependencies) {
  const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const loaded = { exports: {} };
  runInNewContext(compiled, {
    module: loaded, exports: loaded.exports, Response, Request, URL, TextDecoder, Uint8Array,
    console: { error() {} },
    require: name => dependencies[name] ?? {},
  });
  return loaded.exports;
}

class CreditApprovalError extends Error {
  constructor(code, message, status = 400) { super(message); this.code = code; this.status = status; }
}
class EarlyRequeryError extends Error {
  constructor(code, status, message = "Storage details") { super(message); this.code = code; this.status = status; }
}
class DataCreditoAdminRetryError extends Error {}

const approvalHttp = load("lib/credit-approval-http.ts", { "@/lib/credit-approval": { CreditApprovalError } });
const central = { ok: true, status: 200, user: { id: 92 } };
const analyst = { ok: true, status: 200, user: { id: 93 } };
const forbidden = { ok: false, status: 403, user: null };
const id = "00000000-0000-4000-8000-000000000001";
const documentNumber = "00001234";
const baseBody = {
  documentNumber, reason: "Solicitud revisada por administración central.",
  riskAcknowledged: true, identityVerified: true, confirmed: true, mutationId: randomUUID(),
};
const result = {
  assessmentId: id, documentLabel: "•••• 1234", eligible: false, eligibilityMessage: "Autorización registrada.",
  expiresAt: "2026-12-30T18:00:00Z", requiresNewSolicitud: false, draftId: 22,
  authorization: { status: "AVAILABLE", authorizedAt: "2026-12-20T18:00:00Z", expiresAt: "2026-12-30T18:00:00Z", targetSolicitudId: 22 },
};
function request(body, headers = {}) {
  return new Request("https://example.test/api", {
    method: "POST", headers: { "Content-Type": "application/json", origin: "https://example.test", ...headers },
    body: JSON.stringify(body),
  });
}

const context = { params: Promise.resolve({ id }) };
function harness({ centralAccess = central, retryActor = centralAccess, authorizationError, lookupError } = {}) {
  const reads = [], mutations = [], lookups = [];
  const dependencies = {
    "node:crypto": { randomUUID },
    "next/server": { NextResponse: Response },
    "@/lib/credit-approval": { CreditApprovalError },
    "@/lib/credit-approval-http": { readApprovalRequest(...args) { reads.push(args[1]); return approvalHttp.readApprovalRequest(...args); } },
    "@/lib/datacredito": { getDataCreditoPublicConfig: () => ({ environment: "test" }) },
    "@/lib/datacredito/admin-access": {
      getDataCreditoCentralAdmin: async () => centralAccess,
      getDataCreditoRetryReleaseActor: async () => retryActor,
    },
    "@/lib/datacredito/admin-early-requery-storage": {
      EarlyRequeryError,
      async authorizeEarlyRequery(input) { mutations.push(input); if (authorizationError) throw authorizationError; return result; },
      async lookupEarlyRequery(input) { lookups.push(input); if (lookupError) throw lookupError; return result; },
    },
    "@/lib/datacredito/admin-retry-storage": {
      DataCreditoAdminRetryError,
      findDataCreditoAdminRetryCandidate: async () => ({ assessmentId: id, draftId: 22, eligible: false, alreadyAuthorized: false }),
    },
    "@/lib/datacredito/admin-rejection-storage": {
      getDataCreditoAdministrativeRejectionCandidate: async () => ({ eligible: false, decision: null, solicitudId: 22 }),
    },
  };
  return {
    authorize: load("app/api/creditos/datacredito/admin/evaluaciones/[id]/autorizar-reconsulta/route.ts", dependencies).POST,
    search: load("app/api/creditos/datacredito/admin/liberaciones/buscar/route.ts", dependencies).POST,
    reads, mutations, lookups,
  };
}

test("authorization checks Central before the body and never permits a nominal analyst", async () => {
  for (const access of [forbidden, { ok: false, status: 401, user: null }]) {
    const f = harness({ centralAccess: access, retryActor: analyst });
    const response = await f.authorize(request(baseBody), context);
    assert.equal(response.status, access.status);
    assert.equal(f.reads.length, 0);
    assert.equal(f.mutations.length, 0);
  }
});

test("authorization requires same-origin JSON, body bound, strict fields, identity, risk acceptance and final confirmation", async () => {
  const f = harness();
  for (const input of [
    request(baseBody, { origin: "https://external.example.test" }),
    request(baseBody, { "sec-fetch-site": "cross-site" }),
    request(baseBody, { "content-type": "text/plain" }),
    request({ ...baseBody, reason: "x".repeat(4100) }),
    request({ ...baseBody, identityVerified: false }),
    request({ ...baseBody, riskAcknowledged: false }),
    request({ ...baseBody, confirmed: false }),
    request({ ...baseBody, actorUserId: 2 }),
    request({ ...baseBody, providerEnvironment: "production" }),
    request({ ...baseBody, documentNumber: 1234 }),
  ]) {
    const response = await f.authorize(input, context);
    assert.ok([400, 403].includes(response.status));
  }
  assert.equal(f.mutations.length, 0);
  assert.ok(f.reads.every(read => read.maxBytes === 4096));
});

test("mutation uses authenticated actor, server environment, selected assessment and original idempotency key", async () => {
  const f = harness();
  const response = await f.authorize(request(baseBody), context);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(JSON.parse(JSON.stringify(f.mutations[0])), {
    assessmentId: id, documentNumber, reason: baseBody.reason, riskAcknowledged: true,
    mutationId: baseBody.mutationId, providerEnvironment: "test", actorUserId: 92,
  });
  assert.deepEqual((await response.json()).result, result);
});

test("known conflict or unknown errors are private and do not echo internal messages", async () => {
  for (const error of [new EarlyRequeryError("NOT_ELIGIBLE", 409, "sensitive detail"), new Error("sensitive detail")]) {
    const f = harness({ authorizationError: error });
    const response = await f.authorize(request(baseBody), context);
    assert.ok([409, 503].includes(response.status));
    const body = await response.text();
    assert.doesNotMatch(body, /sensitive detail/);
    assert.match(response.headers.get("cache-control"), /no-store/);
  }
});

test("one private search includes individual capability only for the authenticated Central actor", async () => {
  const f = harness();
  const response = await f.search(request({ documentNumber }));
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).result.earlyRequery, result);
  assert.deepEqual(JSON.parse(JSON.stringify(f.lookups[0])), { documentNumber, providerEnvironment: "test", actorUserId: 92 });
  assert.equal(f.mutations.length, 0);
  assert.equal(f.reads[0].maxBytes, 1024);

  const a = harness({ centralAccess: forbidden, retryActor: analyst });
  const analystResponse = await a.search(request({ documentNumber }));
  assert.equal(analystResponse.status, 200);
  assert.equal((await analystResponse.json()).result.earlyRequery, undefined);
  assert.equal(a.lookups.length, 0);
});

test("cross-origin search is rejected and an unavailable new capability leaves legacy search available", async () => {
  const f = harness({ lookupError: new Error("sensitive detail") });
  const bad = await f.search(request({ documentNumber }, { origin: "https://other.example.test" }));
  assert.equal(bad.status, 403);
  assert.equal(f.lookups.length, 0);
  const response = await f.search(request({ documentNumber }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.result.assessmentId, id);
  assert.equal(body.result.earlyRequery, null);
  assert.match(body.result.earlyRequeryError, /No se pudo verificar/);
  assert.doesNotMatch(JSON.stringify(body), /sensitive detail/);
});
