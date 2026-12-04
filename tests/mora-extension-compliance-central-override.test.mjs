import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { createJiti } from "jiti";
import { PGlite } from "@electric-sql/pglite";
import ts from "typescript";
import { installMoraExceptionRequestSchema } from "../scripts/mora-exception-requests-schema.mjs";

const projectRoot = path.resolve(import.meta.dirname, "..");
const jiti = createJiti(import.meta.url, { alias: { "@": projectRoot,
  "server-only": path.join(projectRoot, "node_modules/next/dist/compiled/server-only/empty.js") } });
const { financialPlan } = await jiti.import("../lib/atencion-financial-core.ts");
const { buildCreditPaymentPlan } = await jiti.import("../lib/credit-payment-plan.ts");
class CreditApprovalError extends Error {
  constructor(code, message, status = 400) { super(message); this.code = code; this.status = status; }
}
function load(file, dependencies) {
  const source = ts.transpileModule(readFileSync(path.join(projectRoot, file), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const testModule = { exports: {} };
  runInNewContext(source, { module: testModule, exports: testModule.exports, Buffer, Date, Intl, Map, URL, URLSearchParams,
    require(name) {
      if (name === "server-only") return {};
      if (name === "node:crypto") return { createHash, randomUUID };
      assert.ok(name in dependencies, `Unexpected isolated dependency ${name} in ${file}`);
      return dependencies[name];
    },
  }, { filename: file });
  return testModule.exports;
}
const dates = load("lib/colombia-date.ts", {});
const access = load("lib/analyst-mora-access.ts", {
  "@/lib/auth": {}, "@/lib/approval-shared-session": {}, "@/lib/roles": {},
  "@/lib/credit-approval-errors": { CreditApprovalError },
});
const policy = load("lib/mora-extension-compliance-policy.ts", {});
const central = { id: 1, nombre: "Nombre no confiable del solicitante", centralAdmin: true };
const analyst = { id: 2, nombre: "Analista", centralAdmin: false };
const plain = value => JSON.parse(JSON.stringify(value));
const errorCode = code => error => error.code === code;
const constraint = error => error.code === "23514";
function addDays(value, days) {
  const at = new Date(`${value}T12:00:00Z`); at.setUTCDate(at.getUTCDate() + days); return at.toISOString().slice(0, 10);
}

async function fixture(t) {
  const pg = new PGlite(); t.after(() => pg.close());
  await pg.exec(`CREATE TABLE "Aliado"(id int PRIMARY KEY,codigo text,activo boolean);
    CREATE TABLE "Sede"(id int PRIMARY KEY,"aliadoId" int,activa boolean);
    CREATE TABLE "Rol"(id int PRIMARY KEY,nombre text);
    CREATE TABLE "Usuario"(id int PRIMARY KEY,nombre text,"rolId" int,"sedeId" int,activo boolean);
    INSERT INTO "Aliado" VALUES(1,'FINSERPAY',TRUE),(2,'OTRO_ALIADO',TRUE);
    INSERT INTO "Sede" VALUES(1,1,TRUE),(2,2,TRUE);
    INSERT INTO "Rol" VALUES(1,'ADMIN'),(2,'ANALISTA_APROBACION');
    INSERT INTO "Usuario" VALUES(1,'Administrador vigente',1,1,TRUE),(2,'Analista vigente',2,1,TRUE),
      (3,'Administrador aliado',1,2,TRUE),(4,'Administrador inactivo',1,1,FALSE);
    CREATE TABLE "Credito"(id int PRIMARY KEY,folio text,"clienteNombre" text,"clienteDocumento" text,"clienteTelefono" text,
      "equipoMarca" text,"contratoSnapshot" jsonb,estado text,"montoCredito" numeric,"valorCuota" numeric,"bloqueoMora" boolean);
    INSERT INTO "Credito" VALUES(101,'QA-101','Cliente sintético','900000101','3000000001','IPHONE',NULL,'ACTIVO',900,300,TRUE),
      (102,'QA-102','Mismo titular','900.000.101','3000000001','IPHONE',NULL,'ACTIVO',900,300,TRUE),
      (103,'QA-103','Otro titular','900000103','3000000003','IPHONE',NULL,'ACTIVO',900,300,TRUE);
    CREATE TABLE "CreditSadminRegistration"("creditoId" int PRIMARY KEY,"numeroCredito" text,"numeroCreditoConfirmado" boolean);
    CREATE TABLE "CreditoAbono"(id serial PRIMARY KEY,"creditoId" int,valor numeric,estado text,"anuladoAt" timestamp,
      "fechaAbono" timestamp,"createdAt" timestamp DEFAULT CURRENT_TIMESTAMP);`);
  const install = () => installMoraExceptionRequestSchema({ query: (sql, params = []) => pg.query(sql, params) });
  await install(); await pg.exec(`UPDATE "MoraExtensionCompliancePolicy" SET "effectiveFrom"='2000-01-01'`);
  const [clock] = (await pg.query(`SELECT CURRENT_TIMESTAMP AS at,(CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date::text AS day`)).rows;
  const now = new Date(clock.at), today = clock.day;
  const credits = new Map([101, 102, 103].map(id => [id, { id, folio: `QA-${id}`, clienteNombre: "Cliente sintético",
    clienteDocumento: id === 103 ? "900000103" : "900000101", estado: "ACTIVO", montoCredito: 900, valorCuota: 300,
    plazoMeses: 3, frecuenciaPago: "QUINCENAL", fechaPrimerPago: addDays(today, -1), fechaProximoPago: null,
    pazYSalvoEmitidoAt: null, abonos: [] }]));
  let failAudit = false;
  const queries = [];
  const adapter = db => ({
    async $queryRawUnsafe(sql, ...params) {
      queries.push(sql);
      if (failAudit && /INSERT INTO "CreditMoraExceptionEvent"/.test(sql)) { failAudit = false; throw new Error("Synthetic audit failure"); }
      return (await db.query(sql, params)).rows;
    },
    async $executeRawUnsafe(sql, ...params) { return (await db.query(sql, params)).affectedRows; },
    credito: { findUnique: async ({ where }) => credits.get(where.id) || null },
  });
  const prisma = { ...adapter(pg), $transaction: fn => pg.transaction(db => fn(adapter(db))) };
  const compliance = load("lib/mora-extension-compliance.ts", {
    "@/lib/prisma": { default: prisma }, "@/lib/analyst-mora-access": access,
    "@/lib/colombia-date": dates, "@/lib/credit-approval-errors": { CreditApprovalError },
    "@/lib/mora-exception-schema": { ensureMoraExceptionRequestSchema: async () => {} },
    "./mora-extension-compliance-policy": policy,
  });
  const api = load("lib/mora-exception-requests.ts", {
    "@/lib/mora-extension-compliance": compliance, "@/lib/prisma": { default: prisma }, "@/lib/analyst-mora-access": access,
    "@/lib/analyst-mora-management": {}, "@/lib/analyst-mora-extension": {},
    "@/lib/analyst-mora-credit": { moraCreditSelect: {}, moraCreditSummary: credit => credit,
      readMoraCredit: async id => credits.get(id), readMoraCreditProducts: async () => new Map() },
    "@/lib/analyst-mora-schema": { ensureAnalystMoraSchema: async () => {} },
    "@/lib/analyst-mora-support": {}, "@/lib/colombia-date": dates,
    "@/lib/credit-display-number": load("lib/credit-display-number.ts", {}),
    "@/lib/ally-payments-core": load("lib/ally-payments-core.ts", {}),
    "@/lib/credit-approval-errors": { CreditApprovalError }, "@/lib/credit-payment-plan": { buildCreditPaymentPlan },
    "@/lib/atencion-financial-core": { financialPlan },
    "@/lib/mora-exception-schema": { ensureMoraExceptionRequestSchema: async () => {} },
  });
  async function blocker({ creditId = 101, phase = "TOLERANCE" } = {}) {
    const id = randomUUID(), expiresOn = addDays(today, phase === "TOLERANCE" ? -1 : -4), toleranceEndsOn = addDays(expiresOn, 2);
    const breachedOn = phase === "RESTRICTED" ? addDays(toleranceEndsOn, 1) : null;
    await pg.query(`INSERT INTO "CreditMoraExceptionRequest"(id,"creditoId",type,status,source,"installmentNumber","installmentDueDate",
      "expiresOn","promiseAmount","promiseDate",reason,observation,"createdByUserId","createdByName","decidedByUserId","decidedByName","decidedAt",
      "createIdempotencyKey","createRequestHash","createdAt")
      VALUES($1::uuid,$2,'PRORROGA','EXPIRED','ANALYST_REQUEST',1,$3::date,$3::date,100,$3::date,'Antecedente sintético','Caso de prueba',2,'Analista vigente',1,
      'Administrador vigente',$4::timestamptz,$5::uuid,$6,$4::timestamptz)`, [id, creditId, expiresOn, `${addDays(today, -8)}T15:00:00Z`, randomUUID(), "a".repeat(64)]);
    await pg.query(`INSERT INTO "CreditMoraExtensionCompliance"("requestId","creditoId","customerKey","approvedAt","expiresOn","promiseAmount",
      "graceDays","restrictionDays","policyVersion","toleranceEndsOn",state,"breachedOn","enabledOn")
      VALUES($1::uuid,$2,public.mora_compliance_customer_key($2),$3::timestamptz,$4::date,100,2,30,1,$5::date,$6,$7::date,$8::date)`,
    [id, creditId, `${addDays(today, -8)}T15:00:00Z`, expiresOn, toleranceEndsOn, phase === "RESTRICTED" ? "BREACHED" : "PENDING",
      breachedOn, breachedOn ? addDays(breachedOn, 30) : null]);
    await pg.query(`INSERT INTO "CreditMoraExceptionEvent"(id,"requestId","creditoId",version,action,"fromStatus","toStatus",payload,"actorUserId","actorName","requestHash")
      VALUES($1::uuid,$2::uuid,$3,1,'APPROVED',NULL,'APPROVED','{}',1,'Administrador vigente',$4)`, [randomUUID(), id, creditId, "b".repeat(64)]);
    await prisma.$transaction(db => compliance.readMoraProrrogaCompliance(db, creditId, now));
    return id;
  }
  const scope = (creditId = 101, actor = central) => prisma.$transaction(db => compliance.readMoraProrrogaComplianceDetails(db, creditId, now, actor.centralAdmin));
  const input = (patch = {}) => api.parseCentralMoraExceptionCreate({ creditoId: 101, type: "PRORROGA", expiresOn: addDays(today, 3),
    reason: "Motivo de la nueva prórroga", observation: "", idempotencyKey: randomUUID(), ...patch });
  const state = async () => plain((await pg.query(`SELECT "requestId",state,"expiresOn","toleranceEndsOn","promiseAmount","breachedOn","enabledOn",
    "releasedByUserId","releaseReason" FROM "CreditMoraExtensionCompliance" ORDER BY "requestId"`)).rows);
  const history = async () => plain((await pg.query('SELECT * FROM "CreditMoraExceptionEvent" ORDER BY id')).rows);
  async function sqlAuthorization(mutate = value => value, patch = {}) {
    return pg.transaction(async db => {
      const id = randomUUID(), fresh = await compliance.readMoraProrrogaComplianceDetails(adapter(db), 101, now, true);
      const [time] = (await db.query(`SELECT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at`)).rows;
      const metadata = mutate({ newRequestId: id, creditId: 101, blockedRequestId: fresh.compliance.requestId,
        blockingRequestIds: plain(fresh.blockingRequestIds), phase: fresh.compliance.phase, reason: "Autorización expresa sintética",
        requestReason: "Motivo de nueva solicitud", authorizedByUserId: 1, authorizedByName: "Administrador vigente", authorizedAt: time.at });
      await db.query(`INSERT INTO "CreditMoraExceptionRequest"(id,"creditoId",type,status,source,"expiresOn",reason,observation,
        "createdByUserId","createdByName","decidedByUserId","decidedByName","decidedAt","createIdempotencyKey","createRequestHash",
        "compliancePromiseAmount","centralComplianceAuthorization") VALUES($1::uuid,101,'PRORROGA','APPROVED',$2,$3::date,
        'Motivo de nueva solicitud','', $4,$5,$4,$5,CURRENT_TIMESTAMP,$6::uuid,$7,300,$8::jsonb)`,
      [id, patch.source || "CENTRAL_DIRECT", addDays(today, 3), patch.actorId ?? 1, patch.actorName ?? "Administrador vigente", randomUUID(), "d".repeat(64), metadata === null ? null : JSON.stringify(metadata)]);
      return id;
    });
  }
  return { pg, prisma, api, compliance, now, today, install, blocker, scope, input, state, history, queries, sqlAuthorization,
    failNextAudit() { failAudit = true; } };
}

test("el consentimiento central es opcional y estricto; el parser de analista no admite el campo", async t => {
  const f = await fixture(t), requestId = randomUUID();
  assert.equal(Object.hasOwn(f.input(), "complianceOverride"), false);
  const parsed = f.input({ complianceOverride: { requestId: requestId.toUpperCase(), reason: "  Decisión central expresa  " } });
  assert.deepEqual(plain(parsed.complianceOverride), { requestId, reason: "Decisión central expresa" });
  for (const value of [null, [], true, {}, { requestId, reason: "corto".slice(0, 4) }, { requestId, reason: "x".repeat(1001) },
    { requestId: "incorrecto", reason: "Autorización expresa" }, { requestId, reason: "Motivo válido", centralAdmin: true },
    { requestId, reason: "Motivo\u0001oculto" }]) assert.throws(() => f.input({ complianceOverride: value }));
  const analystRequest = { creditoId: 101, type: "PRORROGA", expiresOn: f.today, promiseAmount: 100, promiseDate: f.today,
    reason: "Motivo de solicitud", observation: "Observación de solicitud", idempotencyKey: randomUUID() };
  assert.doesNotThrow(() => f.api.parseMoraExceptionCreate(analystRequest));
  assert.throws(() => f.api.parseMoraExceptionCreate({ ...analystRequest, complianceOverride: plain(parsed.complianceOverride) }), errorCode("INVALID_MORA_EXCEPTION"));
});

for (const phase of ["TOLERANCE", "RESTRICTED"]) test(`central autoriza sólo esta nueva operación en ${phase}, conserva antecedente y audita motivo nominal`, async t => {
  const f = await fixture(t), blocked = await f.blocker({ phase });
  const preflight = await f.api.getMoraExceptionPreflight(101, central, f.now);
  assert.equal(preflight.compliance.canAuthorize, true); assert.equal(preflight.eligibility.prorroga.canRequest, true);
  assert.equal(preflight.compliance.canRelease, phase === "RESTRICTED");
  await assert.rejects(f.api.createMoraExceptionRequest(f.input(), central, f.now), errorCode("MORA_PRORROGA_RESTRICTED"));
  const before = await f.state(), priorHistory = await f.history();
  const financialBefore = plain((await f.pg.query(`SELECT to_jsonb(c) AS value FROM "Credito" c ORDER BY id`)).rows);
  const policyBefore = plain((await f.pg.query('SELECT * FROM "MoraExtensionCompliancePolicy"')).rows);
  const request = f.input({ complianceOverride: { requestId: blocked, reason: "Autorización revisada por administración" } });
  const result = await f.api.createMoraExceptionRequest(request, central, f.now);
  assert.equal(result.item.status, "APPROVED"); assert.equal(result.item.source, "CENTRAL_DIRECT");
  assert.equal(Object.hasOwn(result.item, "centralComplianceAuthorization"), false);
  const row = (await f.pg.query('SELECT * FROM "CreditMoraExceptionRequest" WHERE id=$1', [result.item.id])).rows[0];
  const auth = row.centralComplianceAuthorization;
  assert.equal(auth.newRequestId, row.id); assert.equal(auth.creditId, 101); assert.equal(auth.blockedRequestId, blocked);
  assert.deepEqual(auth.blockingRequestIds, [blocked]); assert.equal(auth.phase, phase);
  assert.equal(auth.reason, request.complianceOverride.reason); assert.equal(auth.requestReason, request.reason);
  assert.equal(auth.authorizedByUserId, 1); assert.equal(auth.authorizedByName, "Administrador vigente");
  assert.match(auth.authorizedAt, /^\d{4}-\d{2}-\d{2}T.*\.\d{6}Z$/);
  const [event] = (await f.pg.query('SELECT payload,"actorUserId","actorName" FROM "CreditMoraExceptionEvent" WHERE "requestId"=$1', [row.id])).rows;
  assert.deepEqual(event.payload.centralComplianceAuthorization, auth); assert.equal(event.actorName, "Administrador vigente");
  assert.deepEqual((await f.state()).filter(item => item.requestId === blocked), before);
  const afterHistory = await f.history(); for (const event of priorHistory) assert.deepEqual(afterHistory.find(item => item.id === event.id), event);
  assert.deepEqual(plain((await f.pg.query(`SELECT to_jsonb(c) AS value FROM "Credito" c ORDER BY id`)).rows), financialBefore);
  assert.deepEqual(plain((await f.pg.query('SELECT * FROM "MoraExtensionCompliancePolicy"')).rows), policyBefore);
  assert.equal((await f.pg.query('SELECT count(*)::int AS count FROM "CreditoAbono"')).rows[0].count, 0);
  assert.equal((await f.api.createMoraExceptionRequest(request, central, f.now)).unchanged, true);
  await assert.rejects(f.api.createMoraExceptionRequest(f.input(), central, f.now), errorCode("MORA_PRORROGA_RESTRICTED"));
  await assert.rejects(f.api.createMoraExceptionRequest({ ...request, complianceOverride: { ...request.complianceOverride, reason: "Otro motivo de autorización" } }, central, f.now), errorCode("IDEMPOTENCY_CONFLICT"));
  await assert.rejects(f.prisma.$transaction(db => f.compliance.assertMoraProrrogaCompliance(db, 102, f.now)), errorCode("MORA_PRORROGA_RESTRICTED"));
  assert.equal((await f.scope()).compliance.requestId, blocked);
});

test("la autorización exige cuenta central vigente y jamás confía en flags de actor, sesión o payload", async t => {
  const f = await fixture(t), blocked = await f.blocker();
  const input = f.input({ complianceOverride: { requestId: blocked, reason: "Consentimiento central válido" } });
  for (const actor of [analyst, { ...central, id: 2 }, { ...central, id: 3 }, { ...central, id: 4 }])
    await assert.rejects(f.api.createMoraExceptionRequest(input, actor, f.now), errorCode("FORBIDDEN"));
  await f.pg.exec('UPDATE "Usuario" SET activo=FALSE WHERE id=1');
  await assert.rejects(f.api.createMoraExceptionRequest(input, central, f.now), errorCode("FORBIDDEN"));
  assert.equal((await f.pg.query(`SELECT count(*)::int AS count FROM "CreditMoraExceptionRequest" WHERE source='CENTRAL_DIRECT'`)).rows[0].count, 0);
});

test("el consentimiento pertenece al bloqueo actual y no puede aplicarse a otro titular ni después de que termine", async t => {
  const f = await fixture(t), blocked = await f.blocker();
  await assert.rejects(f.api.createMoraExceptionRequest(f.input({ complianceOverride: { requestId: randomUUID(), reason: "Motivo de otra revisión" } }), central, f.now), errorCode("MORA_COMPLIANCE_CHANGED"));
  await assert.rejects(f.api.createMoraExceptionRequest(f.input({ creditoId: 103, complianceOverride: { requestId: blocked, reason: "Motivo de otra revisión" } }), central, f.now), errorCode("MORA_COMPLIANCE_CHANGED"));
  const analystView = await f.api.getMoraExceptionPreflight(102, analyst, f.now);
  assert.notEqual(analystView.compliance.canAuthorize, true); assert.equal(analystView.eligibility.prorroga.canRequest, false);
});

test("SQL rechaza todos los canales sin autorización y rechaza metadata parcial, prestada, duplicada o alterada", async t => {
  const f = await fixture(t); await f.blocker(); await f.blocker({ creditId: 102, phase: "RESTRICTED" });
  for (const source of ["CENTRAL_DIRECT", "ANALYST_REQUEST", "SYSTEM_DIANA", "SYSTEM_DIANA_REQUEST"])
    await assert.rejects(f.sqlAuthorization(() => null, { source }), error => constraint(error) && /MORA_PRORROGA_RESTRICTED/.test(error.message));
  const bad = [
    a => ({ ...a, newRequestId: randomUUID() }), a => ({ ...a, creditId: 103 }), a => ({ ...a, blockedRequestId: randomUUID() }),
    a => ({ ...a, blockingRequestIds: a.blockingRequestIds.slice(0, 1) }),
    a => ({ ...a, blockingRequestIds: [...a.blockingRequestIds, randomUUID()] }),
    a => ({ ...a, blockingRequestIds: [...a.blockingRequestIds, a.blockingRequestIds[0]] }),
    a => ({ ...a, blockingRequestIds: [null] }), a => ({ ...a, blockingRequestIds: "incorrecto" }),
    a => ({ ...a, phase: "NONE" }), a => ({ ...a, reason: "" }), a => ({ ...a, requestReason: "Otro motivo" }),
    a => ({ ...a, authorizedByUserId: 2 }), a => ({ ...a, authorizedByName: "Nombre falso" }),
    a => ({ ...a, authorizedAt: "2000-01-01T00:00:00.000000Z" }), a => ({ ...a, authorizedAt: "2030-99-99T99:99:99.000000Z" }),
    a => ({ ...a, unexpected: true }), a => [a],
  ];
  for (const mutate of bad) await assert.rejects(f.sqlAuthorization(mutate), constraint);
  await assert.rejects(f.sqlAuthorization(a => ({ ...a, authorizedByUserId: 3, authorizedByName: "Administrador aliado" }),
    { actorId: 3, actorName: "Administrador aliado" }), constraint);
  await assert.rejects(f.sqlAuthorization(a => ({ ...a, authorizedByUserId: 2, authorizedByName: "Analista vigente" }),
    { actorId: 2, actorName: "Analista vigente" }), constraint);
  await assert.rejects(f.sqlAuthorization(a => a, { source: "SYSTEM_DIANA" }), constraint);
  assert.equal((await f.pg.query(`SELECT count(*)::int AS count FROM "CreditMoraExceptionRequest" WHERE source='CENTRAL_DIRECT'`)).rows[0].count, 0);
});

test("varios créditos del mismo titular quedan cubiertos exactamente sin levantar sus restricciones", async t => {
  const f = await fixture(t), first = await f.blocker(), second = await f.blocker({ creditId: 102, phase: "RESTRICTED" });
  const scope = await f.scope(), before = await f.state();
  const request = f.input({ complianceOverride: { requestId: scope.compliance.requestId, reason: "Revisión de ambos antecedentes vigentes" } });
  const [one, two] = await Promise.all([f.api.createMoraExceptionRequest(request, central, f.now), f.api.createMoraExceptionRequest(request, central, f.now)]);
  assert.equal(one.item.id, two.item.id); assert.equal(Number(one.unchanged) + Number(two.unchanged), 1);
  const [row] = (await f.pg.query('SELECT "centralComplianceAuthorization" AS authorization FROM "CreditMoraExceptionRequest" WHERE id=$1', [one.item.id])).rows;
  assert.deepEqual(row.authorization.blockingRequestIds, [first, second].sort());
  assert.deepEqual((await f.state()).filter(item => [first, second].includes(item.requestId)), before);
  await assert.rejects(f.api.createMoraExceptionRequest(f.input({ creditoId: 102 }), central, f.now), errorCode("MORA_PRORROGA_RESTRICTED"));
});

test("cualquier pago de fecha efectiva desconocida del titular impide autorizar, aunque otra fila sea la restricción prioritaria", async t => {
  const f = await fixture(t), primary = await f.blocker({ phase: "RESTRICTED" });
  await f.blocker({ creditId: 102 });
  await f.pg.query(`INSERT INTO "CreditoAbono"("creditoId",valor,estado,"fechaAbono","fechaEfectivaPagoVerificada") VALUES(102,100,'ACTIVO',$1::timestamp,FALSE)`, [`${f.today}T15:00:00`]);
  const { compliance } = await f.scope();
  assert.equal(compliance.requestId, primary); assert.equal(compliance.paymentDateReview, true); assert.equal(compliance.canAuthorize, false);
  await assert.rejects(f.api.createMoraExceptionRequest(f.input({ complianceOverride: { requestId: primary, reason: "No sustituye verificar el pago" } }), central, f.now), errorCode("MORA_PRORROGA_RESTRICTED"));
  await assert.rejects(f.sqlAuthorization(a => a), error => constraint(error) && /MORA_PRORROGA_RESTRICTED/.test(error.message));
});

test("aprobar una solicitud pendiente preexistente conserva el gate original incluso para central", async t => {
  const f = await fixture(t), pendingId = randomUUID();
  await f.pg.query(`INSERT INTO "CreditMoraExceptionRequest"(id,"creditoId",type,status,source,"installmentNumber","installmentDueDate",
    "expiresOn","promiseAmount","promiseDate",reason,observation,"createdByUserId","createdByName","createIdempotencyKey","createRequestHash")
    VALUES($1::uuid,101,'EXCEPCION','PENDING','ANALYST_REQUEST',1,$2::date,$3::date,100,$2::date,
    'Solicitud anterior','Observación anterior',2,'Analista vigente',$4::uuid,$5)`,
  [pendingId, f.today, addDays(f.today, 3), randomUUID(), "e".repeat(64)]);
  await f.blocker();
  const decision = f.api.parseCentralMoraExceptionDecision({ action: "APPROVE", version: 1, reason: "Revisión central", idempotencyKey: randomUUID() });
  await assert.rejects(f.api.actOnMoraExceptionRequest(pendingId, decision, central, f.now), errorCode("MORA_PRORROGA_RESTRICTED"));
  await assert.rejects(f.pg.query(`UPDATE "CreditMoraExceptionRequest" SET status='APPROVED',"decidedAt"=CURRENT_TIMESTAMP,
    "decidedByUserId"=1,"decidedByName"='Administrador vigente' WHERE id=$1`, [pendingId]),
  error => constraint(error) && /MORA_PRORROGA_RESTRICTED/.test(error.message));
  assert.equal((await f.pg.query('SELECT status FROM "CreditMoraExceptionRequest" WHERE id=$1', [pendingId])).rows[0].status, "PENDING");
});

test("autorización e historial se revierten juntos si falla el audit; el reintento conserva una sola aprobación", async t => {
  const f = await fixture(t), blocked = await f.blocker(), before = await f.state(), history = await f.history();
  const request = f.input({ complianceOverride: { requestId: blocked, reason: "Motivo excepcional que debe quedar auditado" } });
  f.failNextAudit(); await assert.rejects(f.api.createMoraExceptionRequest(request, central, f.now), /Synthetic audit failure/);
  assert.deepEqual(await f.state(), before); assert.deepEqual(await f.history(), history);
  assert.equal((await f.pg.query(`SELECT count(*)::int AS count FROM "CreditMoraExceptionRequest" WHERE source='CENTRAL_DIRECT'`)).rows[0].count, 0);
  const result = await f.api.createMoraExceptionRequest(request, central, f.now);
  assert.equal(result.unchanged, false); assert.equal((await f.api.createMoraExceptionRequest(request, central, f.now)).unchanged, true);
});

test("la migración es aditiva y repetible; metadata e historial no pueden modificarse ni borrarse", async t => {
  const f = await fixture(t), blocked = await f.blocker();
  const result = await f.api.createMoraExceptionRequest(f.input({ complianceOverride: { requestId: blocked, reason: "Decisión central con historial permanente" } }), central, f.now);
  const [before] = (await f.pg.query('SELECT "centralComplianceAuthorization" AS authorization FROM "CreditMoraExceptionRequest" WHERE id=$1', [result.item.id])).rows;
  await f.install();
  const [after] = (await f.pg.query('SELECT "centralComplianceAuthorization" AS authorization FROM "CreditMoraExceptionRequest" WHERE id=$1', [result.item.id])).rows;
  assert.deepEqual(after, before);
  await assert.rejects(f.pg.query('UPDATE "CreditMoraExceptionRequest" SET "centralComplianceAuthorization"=NULL WHERE id=$1', [result.item.id]), constraint);
  await assert.rejects(f.pg.query(`UPDATE "CreditMoraExceptionRequest" SET "centralComplianceAuthorization"="centralComplianceAuthorization"||'{"reason":"Otro motivo"}'::jsonb WHERE id=$1`, [result.item.id]), constraint);
  await assert.rejects(f.pg.query('DELETE FROM "CreditMoraExceptionEvent" WHERE "requestId"=$1', [result.item.id]), constraint);
});
