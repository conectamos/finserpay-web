import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createComplianceFixture } from "./mora-extension-compliance-fixture.mjs";
import { loadReissueModule } from "./credit-approval-reissue-fixture.mjs";

const errors = loadReissueModule("lib/credit-approval-errors.ts");
const access = loadReissueModule("lib/analyst-mora-access.ts", {
  "@/lib/auth": {}, "@/lib/approval-shared-session": {}, "@/lib/roles": {}, "@/lib/credit-approval-errors": errors,
});
const colombia = loadReissueModule("lib/colombia-date.ts");
class ActorError extends Error {}
const policyPath = "/api/aprobaciones/excepciones-mora/politica-cumplimiento";
const releasePath = id => `/api/aprobaciones/excepciones-mora/${id}/levantar-restriccion`;
const request = (path, method, body, headers = {}) => new Request(`https://finserpay.test${path}`, {
  method, headers: { "Content-Type": "application/json", origin: "https://finserpay.test", ...headers },
  ...(method !== "GET" ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
});
async function harness(t) {
  const f = await createComplianceFixture(t);
  let actor = { id: 1, nombre: "Nombre de sesión", centralAdmin: true }, denied = false;
  const service = loadReissueModule("lib/mora-extension-compliance.ts", {
    "@/lib/prisma": { default: f.prisma }, "@/lib/analyst-mora-access": access,
    "@/lib/colombia-date": colombia, "@/lib/credit-approval-errors": errors,
    "@/lib/mora-exception-schema": { ensureMoraExceptionRequestSchema: async () => undefined },
    "./mora-extension-compliance-policy": loadReissueModule("lib/mora-extension-compliance-policy.ts"),
  });
  const http = loadReissueModule("lib/credit-approval-http.ts", {
    "next/server": { NextResponse: Response }, "@/lib/auth": {}, "@/lib/roles": {},
    "@/lib/approval-shared-session": {},
    "@/lib/credit-approval-actor": { ApprovalActorAccessError: ActorError, ApprovalActorCreditAccessError: ActorError },
    "@/lib/credit-approval": errors,
  });
  const dependencies = { "next/server": { NextResponse: Response }, "@/lib/mora-extension-compliance": service,
    "@/lib/analyst-mora-access": { getMoraActor: async () => {
      if (denied) throw new errors.CreditApprovalError("UNAUTHENTICATED", "Inicia sesión.", 401);
      return actor;
    } }, "@/lib/credit-approval-http": http };
  const policy = loadReissueModule("app/api/aprobaciones/excepciones-mora/politica-cumplimiento/route.ts", dependencies);
  const release = loadReissueModule("app/api/aprobaciones/excepciones-mora/[id]/levantar-restriccion/route.ts", dependencies);
  const context = id => ({ params: Promise.resolve({ id }) });
  const events = async () => (await f.database.query('SELECT * FROM "MoraExtensionComplianceEvent" ORDER BY "createdAt",id')).rows;
  async function breached() {
    const expiry = new Date(); expiry.setUTCDate(expiry.getUTCDate() - 4);
    const expiresOn = expiry.toISOString().slice(0, 10);
    const item = await f.createRequest({ createdAt: `${expiresOn}T10:00:00Z`, decidedAt: `${expiresOn}T15:00:00Z`, expiresOn, promiseDate: expiresOn });
    await f.database.query('SELECT public.mora_compliance_refresh(public.mora_compliance_customer_key(1))');
    assert.equal((await f.compliance(item.id)).state, "BREACHED"); return item;
  }
  return { ...f, policy, release, context, events, breached, setActor(value) { actor = value; }, deny() { denied = true; } };
}

test("configuración y liberación exigen administrador central nominal vigente en BD", async t => {
  const f = await harness(t), item = await f.breached(), before = await f.events();
  for (const actor of [{ id: 2, nombre: "Analista", centralAdmin: false }, { id: 3, nombre: "Admin aliado", centralAdmin: true }]) {
    f.setActor(actor);
    assert.equal((await f.policy.GET()).status, 403);
    assert.equal((await f.policy.PATCH(request(policyPath, "PATCH", { graceDays: 2, restrictionDays: 30, version: 1, reason: "Configuración de prueba", idempotencyKey: randomUUID() }))).status, 403);
    assert.equal((await f.release.POST(request(releasePath(item.id), "POST", { reason: "Liberación de prueba", idempotencyKey: randomUUID() }), f.context(item.id))).status, 403);
  }
  f.setActor({ id: 1, nombre: "Administrador", centralAdmin: true });
  await f.database.exec('UPDATE "Usuario" SET activo=FALSE WHERE id=1');
  assert.equal((await f.policy.GET()).status, 403);
  assert.equal((await f.compliance(item.id)).state, "BREACHED"); assert.deepEqual(await f.events(), before);
  f.deny(); const denied = await f.policy.GET(); assert.equal(denied.status, 401);
  assert.match(denied.headers.get("Cache-Control"), /private.*no-store/);
});

test("rutas rechazan origen cruzado, JSON inválido y cuerpo excesivo sin eventos nuevos", async t => {
  const f = await harness(t), item = await f.breached(), before = await f.events();
  for (const [path, method, handler, context] of [[policyPath, "PATCH", f.policy.PATCH], [releasePath(item.id), "POST", f.release.POST, f.context(item.id)]]) {
    const payload = { reason: "Motivo de prueba", idempotencyKey: randomUUID(), graceDays: 2, restrictionDays: 30, version: 1 };
    assert.equal((await handler(request(path, method, payload, { origin: "https://attacker.invalid", "sec-fetch-site": "cross-site" }), context)).status, 403);
    assert.equal((await handler(request(path, method, "{malformed"), context)).status, 400);
    assert.equal((await handler(request(path, method, { note: "x".repeat(6100) }), context)).status, 400);
  }
  assert.deepEqual(await f.events(), before);
});

test("configuración es idempotente por contenido normalizado y conserva el corte prospectivo", async t => {
  const f = await harness(t);
  const before = await (await f.policy.GET()).json();
  const key = randomUUID(), body = { graceDays: 3, restrictionDays: 25, version: 1, reason: "Cambio de política", idempotencyKey: key };
  const first = await f.policy.PATCH(request(policyPath, "PATCH", body)); assert.equal(first.status, 200);
  const firstBody = await first.json(); assert.equal(firstBody.policy.version, 2);
  assert.equal(firstBody.policy.effectiveFrom, before.policy.effectiveFrom);
  const replay = await f.policy.PATCH(request(policyPath, "PATCH", { idempotencyKey: key, reason: " Cambio de política ", version: 1, restrictionDays: 25, graceDays: 3 }));
  assert.equal(replay.status, 200); assert.equal((await replay.json()).unchanged, true);
  const conflict = await f.policy.PATCH(request(policyPath, "PATCH", { ...body, graceDays: 4 }));
  assert.equal(conflict.status, 409); assert.equal((await conflict.json()).code, "IDEMPOTENCY_CONFLICT");
  assert.equal((await f.events()).filter(event => event.action === "POLICY_CHANGED").length, 1);
});

test("liberación central conserva motivo y actor nominal, admite replay y no cambia el dispositivo", async t => {
  const f = await harness(t), item = await f.breached();
  const beforeCredit = (await f.database.query('SELECT * FROM "Credito" WHERE id=1')).rows[0];
  const body = { reason: "Excepción central sustentada", idempotencyKey: randomUUID() };
  const first = await f.release.POST(request(releasePath(item.id), "POST", body), f.context(item.id));
  assert.equal(first.status, 200); assert.equal((await first.json()).compliance.phase, "NONE");
  const record = await f.compliance(item.id);
  assert.equal(record.state, "WAIVED"); assert.equal(record.releasedByUserId, 1);
  assert.equal(record.releasedByName, "Administrador vigente"); assert.equal(record.releaseReason, body.reason);
  const replay = await f.release.POST(request(releasePath(item.id), "POST", body), f.context(item.id));
  assert.equal(replay.status, 200); assert.equal((await replay.json()).unchanged, true);
  const changed = await f.release.POST(request(releasePath(item.id), "POST", { ...body, reason: "Otro motivo de prueba" }), f.context(item.id));
  assert.equal(changed.status, 409); assert.equal((await changed.json()).code, "IDEMPOTENCY_CONFLICT");
  const releaseEvents = (await f.events()).filter(event => event.action === "RELEASED");
  assert.equal(releaseEvents.length, 1); assert.equal(releaseEvents[0].actorName, "Administrador vigente");
  assert.equal(releaseEvents[0].payload.reason, body.reason);
  assert.deepEqual((await f.database.query('SELECT * FROM "Credito" WHERE id=1')).rows[0], beforeCredit);
});

test("JSON válido pero no objeto y campos de control desconocidos se rechazan como entrada inválida", async t => {
  const f = await harness(t);
  for (const body of [null, [], 123, { graceDays: 2, restrictionDays: 30, version: 1, reason: "Cambio válido", idempotencyKey: randomUUID(), centralAdmin: true }]) {
    const result = await f.policy.PATCH(request(policyPath, "PATCH", body)); assert.equal(result.status, 400);
  }
  assert.equal((await f.events()).length, 0);
});
