import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { Pool, types } from "pg";
import ts from "typescript";
import {
  ensureDataCreditoEarlyRequerySchema, earlyRequeryProtectionSql, upgradeDataCreditoEarlyRequeryProtection,
} from "../scripts/ensure-datacredito-early-requery-schema.mjs";

// A fresh, loopback-only native PostgreSQL cluster is created for these tests.
// No application data, external provider or configured database is used.
const project = fileURLToPath(new URL("../", import.meta.url));
const setup = readFileSync(path.join(project, "scripts/setup-datacredito.sql"), "utf8");
const nodeRequire = createRequire(import.meta.url);
types.setTypeParser(1114, value => new Date(value.replace(" ", "T") + "Z"));
const hash = value => createHash("sha256").update(value).digest("hex");
// Prisma uses UTC for timestamp parameters. pg defaults to the host timezone.
const utcArguments = values => values.map(value => value instanceof Date ? value.toISOString() : value);

const base = `
  CREATE TABLE "Aliado" (id integer PRIMARY KEY,codigo text,nombre text,activo boolean DEFAULT true);
  CREATE TABLE "Sede" (id integer PRIMARY KEY,"aliadoId" integer,nombre text,activa boolean DEFAULT true);
  CREATE TABLE "Rol" (id integer PRIMARY KEY,nombre text);
  CREATE TABLE "Usuario" (id integer PRIMARY KEY,"rolId" integer,"sedeId" integer,nombre text,activo boolean DEFAULT true);
  CREATE TABLE "Vendedor" (id integer PRIMARY KEY,nombre text);
  CREATE TABLE "Credito" (id integer PRIMARY KEY,estado text,"montoCredito" numeric,"clienteDocumento" text,"createdAt" timestamp);
  CREATE TABLE "CreditoAbono" (id integer PRIMARY KEY,"creditoId" integer,estado text,valor numeric);
  CREATE TABLE "ManualSaleAuthorization" ("rootAssessmentId" uuid,"assessmentId" uuid,"solicitudId" integer);
  CREATE TABLE "PaidCreditCaseAuthorization" ("rootAssessmentId" uuid,"assessmentId" uuid,"solicitudId" integer);
  CREATE TABLE "AucoFactoryProcess" ("draftId" integer,state text,revision integer,"faceHash" text,"docHash" text);
  CREATE TABLE "FirmaSeguroProcess" ("draftId" integer);
  CREATE TABLE "VeriffIdentityValidation" ("draftId" integer);
  CREATE TABLE "CreditoBorrador" (id serial PRIMARY KEY,"usuarioId" integer,"vendedorId" integer,"sedeId" integer,
    "clienteDocumento" text,plataforma text,imei text,estado text,"closedReason" text,"creditoId" integer,
    "dataCreditoAssessmentId" uuid,"currentStep" integer DEFAULT 1,"createdAt" timestamp,"expiresAt" timestamp,
    "closedAt" timestamp,"updatedAt" timestamp,"withdrawalRequestedAt" timestamp,"identitySigningReachedAt" timestamp,
    "dataCreditoStatus" text,"dataCreditoErrorCode" text,payload jsonb);
  INSERT INTO "Aliado" VALUES (1,'ALPHA','Alpha',true),(2,'BETA','Beta',true),(3,'FINSERPAY','Central',true);
  INSERT INTO "Sede" VALUES (10,1,'Alpha',true),(20,2,'Beta',true),(30,3,'Central',true);
  INSERT INTO "Rol" VALUES (1,'ADMIN'),(2,'USUARIO');
  INSERT INTO "Usuario" VALUES (9,2,10,'Asesor A',true),(10,2,20,'Asesor B',true),
    (77,1,30,'Central',true),(78,1,10,'Administrador aliado',true),(79,1,30,'Central inactivo',false);
  INSERT INTO "Vendedor" VALUES (5,'Asesor A'),(6,'Asesor B');
`;

async function isolatedPostgres(t) {
  const tempRoot = path.resolve(os.tmpdir());
  const directory = await mkdtemp(path.join(tempRoot, "finser-datacredito-early-"));
  assert.equal(path.dirname(path.resolve(directory)), tempRoot);
  const data = path.join(directory, "data");
  const bin = process.env.DATACREDITO_EARLY_PG_BIN || (process.platform === "win32"
    ? "C:/Program Files/PostgreSQL/18/bin" : "/usr/bin");
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^PG|^DATABASE_URL$/.test(key)));
  const run = (name, args) => new Promise((resolve, reject) => {
    const child = spawn(path.join(bin, name + (process.platform === "win32" ? ".exe" : "")), args,
      { cwd: directory, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { output += chunk; });
    child.on("error", reject);
    child.on("exit", code => {
      child.stdout.destroy(); child.stderr.destroy();
      if (code === 0) resolve(); else reject(new Error(output));
    });
  });
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  let started = false;
  let pool;
  t.after(async () => {
    if (pool) await pool.end();
    if (started) await run("pg_ctl", ["-D", data, "-w", "-m", "fast", "stop"]);
    await rm(directory, { recursive: true, force: true });
  });
  await run("initdb", ["-D", data, "--username=early_test", "--auth=trust", "--no-locale", "--encoding=UTF8"]);
  await run("pg_ctl", ["-D", data, "-l", path.join(directory, "server.log"), "-w", "-o",
    `-h 127.0.0.1 -p ${port} -c max_connections=24`, "start"]);
  started = true;
  pool = new Pool({ host: "127.0.0.1", port, user: "early_test", database: "postgres", max: 10,
    ssl: false, password: "", connectionTimeoutMillis: 15000,
    options: "-c timezone=UTC -c statement_timeout=30000 -c lock_timeout=15000" });
  return pool;
}

async function fixture(t) {
  const pool = await isolatedPostgres(t);
  await pool.query(base);
  const migrationStart = setup.indexOf("-- BEGIN INDIVIDUAL EARLY REQUERY");
  const migrationEnd = setup.indexOf("-- END INDIVIDUAL EARLY REQUERY");
  assert.ok(migrationStart > setup.indexOf("BEGIN;") && migrationEnd > migrationStart);
  const migration = setup.slice(migrationStart, migrationEnd);

  // Start with the previous production schema, seed data, then replay the real migration.
  await pool.query(setup.replace(migration, ""));
  const db = client => ({
    $queryRawUnsafe: async (sql, ...args) => (await client.query(sql, utcArguments(args))).rows,
    $executeRawUnsafe: async (sql, ...args) => (await client.query(sql, utcArguments(args))).rowCount,
  });
  let beforeNextTransaction;
  const tx = async fn => {
    const before = beforeNextTransaction;
    beforeNextTransaction = undefined;
    if (before) await before();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(db(client));
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally { client.release(); }
  };
  const prisma = { ...db(pool), $transaction: tx };
  const modules = new Map();
  const testEnvironment = { DATACREDITO_AUDIT_HMAC_SECRET: "isolated-test-hmac-secret-not-a-real-key" };
  function load(file) {
    const full = path.resolve(project, file);
    if (modules.has(full)) return modules.get(full).exports;
    let source = readFileSync(full, "utf8");
    // The actual schema is installed via setup-datacredito.sql just above/below.
    // The fixture replaces this bootstrap only, leaving guards and mutations intact.
    if (file === "lib/datacredito/storage.ts") {
      const start = source.indexOf("export async function ensureDataCreditoSchema()");
      const end = source.indexOf("async function getLatestDataCreditoPolicyRevision(", start);
      assert.ok(start >= 0 && end > start);
      source = source.slice(0, start) + "export async function ensureDataCreditoSchema() {}\n" + source.slice(end);
    }
    const module = { exports: {} };
    modules.set(full, module);
    const require = name => {
      if (name === "server-only") return {};
      if (name === "@/lib/prisma") return { default: prisma };
      if (name === "@/lib/solicitudes-storage") return {
        ensureSolicitudSchema: async () => {},
        lockSolicitudIdentityMutation: async (database, kind, value) => database.$executeRawUnsafe(
          'SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0::bigint))', `solicitud:${hash(`${kind}:${value}`)}`),
      };
      if (name.startsWith("node:") || name === "pg") return nodeRequire(name);
      const target = name.startsWith("@/") ? path.resolve(project, name.slice(2))
        : name.startsWith(".") ? path.resolve(path.dirname(full), name) : null;
      assert.ok(target, `Unexpected dependency ${name}`);
      const candidate = [target, target + ".ts", target + ".mjs"].find(candidate => existsSync(candidate));
      assert.ok(candidate, `Missing ${name}`);
      return load(path.relative(project, candidate).replaceAll("\\", "/"));
    };
    runInNewContext(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS } }).outputText, {
      module, exports: module.exports, require, process: { env: testEnvironment }, Buffer, Date, Number,
      String, Object, Array, Set, Map, JSON, RegExp, Error, console,
    });
    return module.exports;
  }
  const storage = load("lib/datacredito/storage.ts");
  const operations = load("lib/datacredito/admin-early-requery-storage.ts");
  const percentage = load("lib/datacredito/percentage-control-storage.ts");
  const rows = async (table, clause = "", values = []) => (await pool.query(`SELECT * FROM "${table}" ${clause}`, values)).rows;
  const insert = async (table, row) => (await pool.query(
    `INSERT INTO "${table}" (${Object.keys(row).map(key => `"${key}"`).join(",")}) VALUES (${Object.keys(row).map((_, i) => `$${i + 1}`).join(",")}) RETURNING *`,
    utcArguments(Object.values(row).map(value => value && typeof value === "object" && !(value instanceof Date) && !Array.isArray(value) && !Buffer.isBuffer(value)
      ? JSON.stringify(value) : value)),
  )).rows[0];
  const revision = (await pool.query('SELECT id,version FROM "DataCreditoPolicyRevision" ORDER BY "version" LIMIT 1')).rows[0];
  const dates = (await pool.query(`SELECT date_trunc('milliseconds', now()-interval '1 day') AS "createdAt",
    date_trunc('milliseconds', now()+interval '14 days') AS "expiresAt", date_trunc('milliseconds', now()+interval '89 days') AS "retainedUntil"`)).rows[0];
  const assessment = async (document, changes = {}) => insert("DataCreditoAssessment", {
    id: randomUUID(), ...storage.buildDataCreditoIdentityHashes({ documentNumber: document, firstSurname: "PRUEBA" }),
    providerEnvironment: "test", platform: "ANDROID", status: "NO_EVALUADO", score: null, decision: null,
    offer: null, policyVersion: revision.version, policyRevisionId: revision.id,
    consentVersion: "test-v1", consentHash: hash("consent"), consentAt: dates.createdAt,
    userId: 9, sellerId: 5, sedeId: 10, aliadoId: 1, correlationId: randomUUID(), transactionCode: null,
    providerStatus: "ACCEPTED", errorCode: "NO_EVALUABLE_INFORMATION", durationMs: 263,
    expiresAt: dates.expiresAt, retainedUntil: dates.retainedUntil, createdAt: dates.createdAt, updatedAt: dates.createdAt,
    ...changes,
  });
  const draft = async (document, root, changes = {}) => insert("CreditoBorrador", {
    usuarioId: root.userId, vendedorId: root.sellerId, sedeId: root.sedeId, clienteDocumento: document,
    plataforma: root.platform, estado: "ABIERTO", currentStep: 1, dataCreditoAssessmentId: root.id,
    dataCreditoStatus: root.status, dataCreditoErrorCode: root.errorCode, createdAt: dates.createdAt,
    updatedAt: dates.createdAt, expiresAt: dates.expiresAt,
    payload: { solicitudOrigen: "DATACREDITO", clienteDocumento: document, clientePrimerApellido: "PRUEBA",
      plataformaDispositivo: root.platform, dataCreditoAssessmentId: root.id, dataCreditoStatus: root.status,
      dataCreditoErrorCode: root.errorCode, dataCreditoOffer: root.offer }, ...changes,
  });
  const lookupInput = (document, changes = {}) => ({ documentNumber: document, actorUserId: 77,
    providerEnvironment: "test", ...changes });
  const authorizationInput = (document, root, changes = {}) => ({ ...lookupInput(document), assessmentId: root.id,
    reason: "Prueba aislada de nueva consulta individual", riskAcknowledged: true, mutationId: randomUUID(), ...changes });
  const reserveInput = (document, solicitud, changes = {}) => ({ ...storage.buildDataCreditoIdentityHashes({
    documentNumber: document, firstSurname: "PRUEBA" }), providerEnvironment: "test", platform: solicitud.plataforma,
    policyVersion: revision.version, policyRevisionId: revision.id, consentAt: new Date(), userId: solicitud.usuarioId,
    sellerId: solicitud.vendedorId, sedeId: solicitud.sedeId, aliadoId: solicitud.sedeId / 10, ipHash: null,
    userAgentHash: null, correlationId: randomUUID(), solicitudId: solicitud.id, percentageControlled: false,
    rateLimitMax: 100, ...changes });
  const grant = async root => (await rows("DataCreditoEarlyRequeryAuthorization", 'WHERE "assessmentId"=$1', [root.id]))[0];
  const current = async root => (await rows("DataCreditoAssessment", 'WHERE id=$1', [root.id]))[0];
  return { pool, prisma, tx, migration, rows, insert, assessment, draft, lookupInput, authorizationInput,
    reserveInput, storage, percentage, operations, grant, current,
    beforeTransaction: callback => { beforeNextTransaction = callback; } };
}

const approval = { status: "APROBADO", score: 640, decision: "APROBADO", transactionCode: "01", errorCode: null,
  offer: { approved: true, maxFinancedAmount: 1800000, initialPercent: 20 } };
const rejection = { status: "RECHAZADO", score: 220, decision: "RECHAZADO", transactionCode: "01", errorCode: null,
  offer: { approved: false } };

test("reconsulta individual · PostgreSQL aislado, migración, custodia y reserva real", {
  skip: process.env.DATACREDITO_EARLY_NATIVE !== "1" && "Activar DATACREDITO_EARLY_NATIVE=1 para crear un clúster temporal",
  timeout: 180000,
}, async t => {
  const f = await fixture(t);
  const { pool, rows, assessment, draft, lookupInput, authorizationInput, reserveInput, operations, storage, grant, current } = f;
  const root = await assessment("900000001", { transactionCode: "01" });
  const sourceDraft = await draft("900000001", root);
  await f.insert("AucoFactoryProcess", { draftId: sourceDraft.id, state: "READY", revision: 0 });
  const secure = await f.insert("DataCreditoAssessmentSecurePayload", {
    assessmentId: root.id, algorithm: "AES-256-GCM", keyId: "fixture", aadVersion: 1, plaintextVersion: 1,
    nonce: Buffer.alloc(12, 1), authTag: Buffer.alloc(16, 2), ciphertext: Buffer.alloc(1, 3), plaintextBytes: 1,
  });
  const historic = await f.insert("DataCreditoAdminAccessAudit", { id: randomUUID(), assessmentId: root.id,
    actorUserId: 77, action: "DETAIL_VIEW", outcome: "SUCCESS", requestCorrelationId: randomUUID(),
    retainedUntil: root.retainedUntil, createdAt: root.createdAt });
  await pool.query(`INSERT INTO "DataCreditoDailyQuotaUsage"("allyId","businessDate","usedCount") VALUES(1,
    (clock_timestamp() AT TIME ZONE 'America/Bogota')::date,7)`);
  const originalQuota = await rows("DataCreditoDailyQuotaUsage");
  // Upgrade from the old schema must neither grant access nor change existing results.
  const setupEnvironment = { DATABASE_URL: `postgresql://early_test@127.0.0.1:${pool.options.port}/postgres` };
  await ensureDataCreditoEarlyRequerySchema(setupEnvironment);
  await ensureDataCreditoEarlyRequerySchema(setupEnvironment);
  assert.deepEqual(await current(root), root);
  assert.equal((await rows("DataCreditoEarlyRequeryAuthorization")).length, 0);

  await t.test("TX01 no evaluable: solo Central, validación explícita y una operación idempotente", async () => {
    const input = authorizationInput("900000001", root);
    assert.equal((await storage.reserveDataCreditoAssessment(reserveInput("900000001", sourceDraft))).kind, "REQUIRES_REVIEW");
    const candidate = await operations.lookupEarlyRequery(lookupInput("900000001"));
    assert.equal(candidate.assessmentId, root.id);
    assert.equal(candidate.eligible, true);
    assert.equal(candidate.authorization, null);
    for (const actorUserId of [9, 78, 79]) {
      await assert.rejects(operations.lookupEarlyRequery(lookupInput("900000001", { actorUserId })), error => error.status === 403);
      await assert.rejects(operations.authorizeEarlyRequery({ ...input, actorUserId }), error => error.status === 403);
    }
    for (const riskAcknowledged of [false, undefined, "true", 1]) {
      await assert.rejects(operations.authorizeEarlyRequery({ ...input, riskAcknowledged }));
    }
    await assert.rejects(operations.authorizeEarlyRequery({ ...input, reason: "corto" }));
    await assert.rejects(operations.authorizeEarlyRequery({ ...input, documentNumber: "900000099" }));
    await assert.rejects(operations.authorizeEarlyRequery({ ...input, providerEnvironment: "sandbox" }));
    assert.deepEqual(await current(root), root);
    const results = await Promise.all([operations.authorizeEarlyRequery(input), operations.authorizeEarlyRequery(input)]);
    for (const result of results) {
      assert.equal(result.authorization.status, "AVAILABLE");
      assert.equal(result.authorization.targetSolicitudId, sourceDraft.id);
    }
    await assert.rejects(operations.authorizeEarlyRequery({ ...input, reason: "Modificar la misma aprobación anterior" }));
    assert.equal((await rows("DataCreditoEarlyRequeryAuthorization")).length, 1);
    const saved = await grant(root);
    assert.equal(saved.documentHash, root.documentHash);
    assert.equal(saved.providerEnvironment, root.providerEnvironment);
    assert.equal(saved.actorUserId, input.actorUserId);
    assert.equal(saved.reason, input.reason);
    assert.equal(saved.riskAcknowledged, true);
    assert.equal(saved.originalExpiresAt.toISOString(), root.expiresAt.toISOString());
    assert.equal(saved.consumedAt, null);
    const retired = await current(root);
    assert.equal(retired.expiresAt.toISOString(), saved.authorizedAt.toISOString());
    assert.deepEqual({ ...retired, expiresAt: root.expiresAt }, root);
    const [reset] = await rows("CreditoBorrador", 'WHERE id=$1', [sourceDraft.id]);
    assert.equal(reset.currentStep, 1);
    assert.equal(reset.estado, "ABIERTO");
    assert.equal(reset.dataCreditoAssessmentId, null);
    assert.equal(reset.dataCreditoStatus, "PENDING");
    assert.equal(reset.dataCreditoErrorCode, "ASSESSMENT_RETRY_AUTHORIZED");
    assert.equal(reset.payload.clienteDocumento, sourceDraft.payload.clienteDocumento);
    assert.equal(reset.payload.clientePrimerApellido, sourceDraft.payload.clientePrimerApellido);
    assert.equal(Object.hasOwn(reset.payload, "dataCreditoOffer"), false);
    assert.deepEqual(await rows("DataCreditoDailyQuotaUsage"), originalQuota);
    assert.deepEqual(await rows("DataCreditoAssessmentSecurePayload", 'WHERE "assessmentId"=$1', [root.id]), [secure]);
    assert.deepEqual(await rows("DataCreditoAdminAccessAudit", 'WHERE id=$1', [historic.id]), [historic]);
    const audit = await rows("DataCreditoAdminAccessAudit", 'WHERE "assessmentId"=$1', [root.id]);
    assert.deepEqual(audit, [historic]);
    await assert.rejects(pool.query('DELETE FROM "DataCreditoEarlyRequeryAuthorization" WHERE "assessmentId"=$1', [root.id]));
    await assert.rejects(pool.query('UPDATE "DataCreditoEarlyRequeryAuthorization" SET reason=$2 WHERE "assessmentId"=$1', [root.id, "alteración de los términos"]));
  });

  await t.test("la reserva consume el permiso exactamente una vez y respeta cupos y límite de frecuencia", async () => {
    await pool.query('UPDATE "Aliado" SET "dataCreditoDailyQueryLimit"=0 WHERE id=1');
    assert.equal((await storage.reserveDataCreditoAssessment(reserveInput("900000001", sourceDraft))).kind, "DAILY_QUOTA_EXHAUSTED");
    assert.equal((await grant(root)).consumedAt, null);
    await pool.query('UPDATE "Aliado" SET "dataCreditoDailyQueryLimit"=100 WHERE id=1');
    await pool.query('UPDATE "Aliado" SET "dataCreditoBranchQuotaEnabled"=true WHERE id=1');
    await pool.query('UPDATE "Sede" SET "dataCreditoDailyQueryLimit"=0 WHERE id=10');
    const branchDenied = await storage.reserveDataCreditoAssessment(reserveInput("900000001", sourceDraft));
    assert.equal(branchDenied.kind, "DAILY_QUOTA_EXHAUSTED");
    assert.equal(branchDenied.scope, "BRANCH");
    assert.equal((await grant(root)).consumedAt, null);
    await pool.query('UPDATE "Aliado" SET "dataCreditoBranchQuotaEnabled"=false WHERE id=1');
    assert.equal((await storage.reserveDataCreditoAssessment(reserveInput("900000001", sourceDraft, { rateLimitMax: 0 }))).kind, "RATE_LIMITED");
    assert.equal((await grant(root)).consumedAt, null);
    // Reconciliation reconciles the branch ledger, not the already recorded historical ally consumption.
    assert.deepEqual(await rows("DataCreditoDailyQuotaUsage"), originalQuota);
    const wrongDraft = await draft("900000001", root, { usuarioId: 10, vendedorId: 6, sedeId: 20,
      dataCreditoAssessmentId: null, dataCreditoStatus: "PENDING", dataCreditoErrorCode: null,
      payload: { clienteDocumento: "900000001", clientePrimerApellido: "PRUEBA" } });
    const wrong = await storage.reserveDataCreditoAssessment(reserveInput("900000001", wrongDraft));
    assert.notEqual(wrong.kind, "CREATED");
    assert.equal((await grant(root)).consumedAt, null);
    const results = await Promise.all(Array.from({ length: 6 }, () => storage.reserveDataCreditoAssessment(reserveInput("900000001", sourceDraft))));
    const created = results.filter(result => result.kind === "CREATED");
    assert.equal(created.length, 1);
    const next = created[0].assessment;
    const used = await grant(root);
    assert.equal(used.newAssessmentId, next.id);
    assert.equal(used.consumedSolicitudId, sourceDraft.id);
    assert.ok(used.consumedAt);
    assert.equal(next.status, "PENDING");
    assert.equal(next.documentHash, root.documentHash);
    assert.equal(next.providerEnvironment, root.providerEnvironment);
    assert.ok(next.consentAt > root.consentAt);
    assert.equal(next.consentHash, storage.DATACREDITO_CONSENT_HASH);
    assert.equal((await rows("DataCreditoDailyQuotaUsage", 'WHERE "allyId"=1'))[0].usedCount, 8);
    assert.equal((await operations.lookupEarlyRequery(lookupInput("900000001"))).authorization.status, "USED");
    const snapshot = await rows("DataCreditoAssessment", 'ORDER BY id');
    const ledger = await rows("DataCreditoEarlyRequeryAuthorization");
    const protection = earlyRequeryProtectionSql(setup);
    const legacyProtection = protection.sql.replace(
      `AND ((root."errorCode" = 'NO_EVALUABLE_INFORMATION' AND (root."transactionCode" IS NULL OR root."transactionCode" IN ('-','TX-','01','07')))
              OR (root."errorCode" = 'POLICY_SCORE_BAND_UNCONFIGURED' AND root."transactionCode" = '01'))`,
      `AND root."errorCode" = 'NO_EVALUABLE_INFORMATION'
            AND (root."transactionCode" IS NULL OR root."transactionCode" IN ('-','TX-','07'))`);
    assert.notEqual(legacyProtection, protection.sql, "Simula la protección desplegada antes de aceptar TX01 no evaluable");
    const protectionBody = async () => (await pool.query(`SELECT prosrc AS body FROM pg_proc
      WHERE oid=to_regprocedure('public."FinserProtectEarlyRequeryAuthorization"()')`)).rows[0].body;
    const releaseTriggers = async () => (await pool.query(`SELECT oid,tgname,tgfoid,tgenabled,tgtype FROM pg_trigger
      WHERE tgname IN ('EarlyRequeryAuthorization_protect','EarlyRequeryAuthorization_consume') ORDER BY tgname`)).rows;
    const priorTriggers = await releaseTriggers();
    await pool.query(legacyProtection);
    assert.doesNotMatch(await protectionBody(), /POLICY_SCORE_BAND_UNCONFIGURED/);
    for (let pass = 0; pass < 2; pass += 1) {
      await upgradeDataCreditoEarlyRequeryProtection(setupEnvironment);
      assert.equal((await protectionBody()).trim(), protection.body.trim());
      assert.deepEqual(await releaseTriggers(), priorTriggers);
      assert.deepEqual(await rows("DataCreditoAssessment", 'ORDER BY id'), snapshot);
      assert.deepEqual(await rows("DataCreditoEarlyRequeryAuthorization"), ledger);
    }
    for (let pass = 0; pass < 2; pass += 1) {
      await pool.query(setup);
      await ensureDataCreditoEarlyRequerySchema(setupEnvironment);
      assert.deepEqual(await rows("DataCreditoAssessment", 'ORDER BY id'), snapshot);
      assert.deepEqual(await rows("DataCreditoEarlyRequeryAuthorization"), ledger);
    }
    assert.equal((await current(next)).expiresAt.toISOString(), next.expiresAt.toISOString());
    await assert.rejects(pool.query('UPDATE "DataCreditoEarlyRequeryAuthorization" SET "consumedAt"=NULL WHERE "assessmentId"=$1', [root.id]));
    await pool.query(`UPDATE "DataCreditoAssessment" SET status='NO_EVALUADO',"providerStatus"='ACCEPTED',
      "transactionCode"='01',"errorCode"='NO_EVALUABLE_INFORMATION',"durationMs"=55 WHERE id=$1`, [next.id]);
    assert.equal((await storage.reserveDataCreditoAssessment(reserveInput("900000001", sourceDraft))).kind, "REQUIRES_REVIEW");
    await assert.rejects(operations.authorizeEarlyRequery(authorizationInput("900000001", await current(next))));
    assert.equal((await rows("DataCreditoDailyQuotaUsage", 'WHERE "allyId"=1'))[0].usedCount, 8);
  });

  await t.test("TX07, evaluación positiva/negativa y familia de reutilizaciones preservada", async () => {
    for (const [i, variant] of [{ transactionCode: "07" }, { transactionCode: "-" }, { transactionCode: "TX-" },
      { transactionCode: null }, { transactionCode: "01", errorCode: "POLICY_SCORE_BAND_UNCONFIGURED" },
      approval, rejection].entries()) {
      const document = `90000001${i}`;
      const original = await assessment(document, variant);
      const closed = await draft(document, original, { estado: "CERRADO", closedReason: "RECHAZADA", closedAt: original.createdAt });
      let clone;
      if (variant.status === "APROBADO" || variant.status === "RECHAZADO") {
        clone = await assessment(document, { ...variant, reusedFromAssessmentId: original.id, aliadoId: 2,
          sedeId: 20, userId: 10, sellerId: 6, platform: "IPHONE" });
      }
      const prior = await rows("CreditoBorrador", 'WHERE id=$1', [closed.id]);
      const candidate = await operations.lookupEarlyRequery(lookupInput(document));
      assert.equal(candidate.assessmentId, original.id);
      assert.equal(candidate.eligible, true);
      assert.equal(candidate.requiresNewSolicitud, true);
      const authorized = await operations.authorizeEarlyRequery(authorizationInput(document, original));
      assert.equal(authorized.authorization.status, "AVAILABLE");
      assert.equal(authorized.authorization.targetSolicitudId, null);
      assert.deepEqual(await rows("CreditoBorrador", 'WHERE id=$1', [closed.id]), prior);
      for (const member of [original, clone].filter(Boolean)) {
        const released = await current(member);
        assert.ok(released.expiresAt < member.expiresAt);
        assert.deepEqual({ ...released, expiresAt: member.expiresAt }, member);
      }
      if (variant.status === "APROBADO") {
        const other = await assessment(document, { ...variant, providerEnvironment: "sandbox" });
        const foreign = await operations.lookupEarlyRequery(lookupInput(document, { providerEnvironment: "sandbox" }));
        assert.equal(foreign.assessmentId, other.id);
        assert.equal(foreign.authorization, null);
        assert.deepEqual(await current(other), other);
      }
      const target = await draft(document, original, { dataCreditoAssessmentId: null, dataCreditoStatus: "PENDING",
        dataCreditoErrorCode: null, ...(clone ? { usuarioId: 10, vendedorId: 6, sedeId: 20 } : {}),
        payload: { solicitudOrigen: "DATACREDITO", clienteDocumento: document,
          clientePrimerApellido: "PRUEBA", plataformaDispositivo: original.platform } });
      const reservation = await storage.reserveDataCreditoAssessment(reserveInput(document, target));
      assert.equal(reservation.kind, "CREATED");
      await pool.query(`UPDATE "DataCreditoAssessment" SET status='NO_EVALUADO',"providerStatus"='ACCEPTED',
        "transactionCode"='07',"errorCode"='NO_EVALUABLE_INFORMATION',"durationMs"=55 WHERE id=$1`, [reservation.assessment.id]);
      const newer = await current(reservation.assessment);
      const sameDocument = await operations.lookupEarlyRequery(lookupInput(document));
      assert.equal(sameDocument.eligible, false, "La liberación previa por documento impide otra antes de los 15 días");
      await assert.rejects(operations.authorizeEarlyRequery(authorizationInput(document, newer)));
      assert.equal((await grant(original)).newAssessmentId, newer.id);
    }
  });

  await t.test("controles de venta y de reserva impiden retirar evidencia comprometida", async () => {
    const blocked = [
      { assessment: { ...approval, claimedAt: new Date(), claimTokenHash: hash("active claim"), claimExpiresAt: new Date(Date.now() + 60000) } },
      { assessment: { ...approval, consumedAt: new Date(), creditId: 777 } },
      { draft: { currentStep: 2 } }, { draft: { imei: "TEST-ONLY" } },
      { draft: { withdrawalRequestedAt: new Date() } }, { draft: { identitySigningReachedAt: new Date() } },
      { draft: { estado: "CERRADO", closedReason: "FINALIZADA", creditoId: 778 } },
      { assessment: { providerStatus: "HTTP 500", errorCode: "PROVIDER_OUTCOME_AMBIGUOUS" } },
    ];
    await pool.query('INSERT INTO "Credito" (id,estado,"montoCredito","clienteDocumento") VALUES(777,\'ACTIVO\',200000,\'900000021\'),(778,\'ACTIVO\',200000,\'900000026\')');
    for (const [i, item] of blocked.entries()) {
      const document = `90000002${i}`;
      const original = await assessment(document, item.assessment || {});
      await draft(document, original, item.draft || {});
      const candidate = await operations.lookupEarlyRequery(lookupInput(document));
      assert.equal(candidate.eligible, false, `Caso bloqueado ${i}`);
      await assert.rejects(operations.authorizeEarlyRequery(authorizationInput(document, original)));
      assert.deepEqual(await current(original), original);
      assert.equal(await grant(original), undefined);
    }
    const document = "900000029";
    const original = await assessment(document, approval);
    await draft(document, original);
    // Historical race fixture: a terminal record transitioned to PENDING is
    // deliberately inconsistent with the active approval. The release must fail closed.
    const pending = await assessment(document, { ...approval, reusedFromAssessmentId: original.id });
    await pool.query(`UPDATE "DataCreditoAssessment" SET status='PENDING' WHERE id=$1`, [pending.id]);
    assert.equal((await operations.lookupEarlyRequery(lookupInput(document))).eligible, false);
    await assert.rejects(operations.authorizeEarlyRequery(authorizationInput(document, original)));
    assert.deepEqual(await current(original), original);
  });

  await t.test("TX01 sin decisión mantiene todas las guardas de liberación en aplicación y PostgreSQL", async () => {
    const invalid = [
      { score: 640 }, { decision: "APROBADO" }, { offer: { approved: true } },
      { status: "PENDING" }, { status: "APROBADO" }, { status: "RECHAZADO" },
      { providerStatus: "PRECONDITION_FAILED" }, { errorCode: null },
      { errorCode: "PROVIDER_OUTCOME_AMBIGUOUS" }, { durationMs: null }, { durationMs: -1 },
      { transactionCode: "02" }, { transactionCode: "17" },
      { transactionCode: "07", errorCode: "POLICY_SCORE_BAND_UNCONFIGURED" },
      { score: 951, errorCode: "POLICY_SCORE_BAND_UNCONFIGURED" },
    ];
    for (const [index, fields] of invalid.entries()) {
      const document = String(900000150 + index);
      const original = await assessment(document, { transactionCode: "01", ...fields });
      const target = await draft(document, original);
      assert.equal((await operations.lookupEarlyRequery(lookupInput(document))).eligible, false, JSON.stringify(fields));
      await assert.rejects(operations.authorizeEarlyRequery(authorizationInput(document, original)));
      const authorizedAt = (await pool.query(`SELECT date_trunc('milliseconds',now()) AS now`)).rows[0].now;
      await assert.rejects(f.insert("DataCreditoEarlyRequeryAuthorization", {
        assessmentId: original.id, mutationId: randomUUID(), documentHash: original.documentHash,
        providerEnvironment: original.providerEnvironment, actorUserId: 77, reason: "Autorizar prueba aislada inválida",
        riskAcknowledged: true, authorizedAt, originalExpiresAt: original.expiresAt, expiresAt: original.expiresAt,
        retainedUntil: original.retainedUntil, familyAssessmentIds: [original.id], targetSolicitudId: target.id,
      }), /Early requery source unavailable/);
      assert.equal(await grant(original), undefined);
      assert.deepEqual(await current(original), original);
      assert.deepEqual(await rows("CreditoBorrador", 'WHERE id=$1', [target.id]), [target]);
    }
  });

  await t.test("la autorización y el reinicio de la solicitud revierten juntos si falla una escritura", async () => {
    const document = "900000030";
    const original = await assessment(document, approval);
    const linked = await draft(document, original);
    const input = authorizationInput(document, original);
    await pool.query(`CREATE FUNCTION "early_test_fail_reset"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW."clienteDocumento"='900000030' AND NEW."dataCreditoErrorCode"='ASSESSMENT_RETRY_AUTHORIZED'
      THEN RAISE EXCEPTION 'simulated draft update failure'; END IF;
      RETURN NEW;
      END $$;
      CREATE TRIGGER early_test_fail_reset BEFORE UPDATE ON "CreditoBorrador" FOR EACH ROW
      EXECUTE FUNCTION "early_test_fail_reset"()`);
    try {
      await assert.rejects(operations.authorizeEarlyRequery(input), /simulated draft update failure/);
      assert.deepEqual(await current(original), original);
      assert.deepEqual(await rows("CreditoBorrador", 'WHERE id=$1', [linked.id]), [linked]);
      assert.equal(await grant(original), undefined);
    } finally {
      await pool.query('DROP TRIGGER early_test_fail_reset ON "CreditoBorrador"; DROP FUNCTION "early_test_fail_reset"()');
    }
    assert.equal((await operations.authorizeEarlyRequery(input)).authorization.status, "AVAILABLE");
  });

  await t.test("AUCO, firma, Veriff y autorizaciones de venta vigentes bloquean una liberación", async () => {
    for (const [i, table] of ["AucoFactoryProcess", "FirmaSeguroProcess", "VeriffIdentityValidation",
      "ManualSaleAuthorization", "PaidCreditCaseAuthorization"].entries()) {
      const document = `90000004${i}`;
      const original = await assessment(document, approval);
      const linked = await draft(document, original);
      const data = table === "AucoFactoryProcess" ? { draftId: linked.id, state: "READY", revision: 1 }
        : table.endsWith("Authorization") ? { solicitudId: linked.id, rootAssessmentId: original.id, assessmentId: original.id }
          : { draftId: linked.id };
      await f.insert(table, data);
      assert.equal((await operations.lookupEarlyRequery(lookupInput(document))).eligible, false, table);
      await assert.rejects(operations.authorizeEarlyRequery(authorizationInput(document, original)));
      assert.deepEqual(await current(original), original);
      assert.equal(await grant(original), undefined);
    }
  });

  await t.test("el límite móvil de 15 días permite otra autorización cuando termina el período", async () => {
    const document = "900000050";
    const old = (await pool.query(`SELECT date_trunc('milliseconds', now()-interval '20 days') AS "createdAt",
      date_trunc('milliseconds', now()-interval '16 days') AS "authorizedAt",
      date_trunc('milliseconds', now()-interval '5 days') AS "expiresAt"`)).rows[0];
    const previous = await assessment(document, { ...approval, createdAt: old.createdAt, updatedAt: old.createdAt,
      expiresAt: old.expiresAt, consentAt: old.createdAt });
    const historicalAuthorization = { assessmentId: previous.id, mutationId: randomUUID(),
      documentHash: previous.documentHash, providerEnvironment: previous.providerEnvironment, actorUserId: 77,
      reason: "Autorización histórica sintética", riskAcknowledged: true, authorizedAt: old.authorizedAt,
      originalExpiresAt: old.expiresAt, expiresAt: old.expiresAt, retainedUntil: previous.retainedUntil,
      familyAssessmentIds: [previous.id] };
    // Today's production guard rejects issuing an authorization for an expired
    // assessment. Seed only this historical fixture as if it had been issued
    // 16 days ago, and restore the trigger before testing the current request.
    await assert.rejects(f.insert("DataCreditoEarlyRequeryAuthorization", historicalAuthorization),
      /Early requery source unavailable/);
    await pool.query('ALTER TABLE "DataCreditoEarlyRequeryAuthorization" DISABLE TRIGGER "EarlyRequeryAuthorization_protect"');
    try {
      await f.insert("DataCreditoEarlyRequeryAuthorization", historicalAuthorization);
    } finally {
      await pool.query('ALTER TABLE "DataCreditoEarlyRequeryAuthorization" ENABLE TRIGGER "EarlyRequeryAuthorization_protect"');
    }
    const latest = await assessment(document, rejection);
    await draft(document, latest, { estado: "CERRADO", closedReason: "RECHAZADA", closedAt: latest.createdAt });
    assert.equal((await operations.lookupEarlyRequery(lookupInput(document))).eligible, true);
    const result = await operations.authorizeEarlyRequery(authorizationInput(document, latest));
    assert.equal(result.authorization.status, "AVAILABLE");
    assert.ok(await grant(previous));
    assert.ok(await grant(latest));
  });

  await t.test("un intento porcentual terminado conserva su asignación y registra un intento nuevo", async () => {
    const document = "900000060";
    const owner = { id: null, userId: 9, sellerId: 5, sedeId: 10, platform: "ANDROID", status: "PENDING",
      errorCode: null, offer: null };
    const target = await draft(document, owner);
    const reserve = reserveInput(document, target, { percentageControlled: true });
    const identity = { ...reserve, actorUserId: 9 };
    await f.insert("DataCreditoPercentageControl", { allyId: 1, enabled: true, queryPercentage: 100,
      version: 1, sequenceVersion: 1, updatedByUserId: 77 });
    await f.tx(async db => {
      const intake = await f.percentage.readPercentageIntake(db, identity, 90);
      assert.equal(intake.active, true);
      await db.$executeRawUnsafe('UPDATE "CreditoBorrador" SET "percentageContext"=$2::jsonb WHERE id=$1', target.id, JSON.stringify(intake));
      await f.percentage.capturePercentageSettings(db, target.id, identity, intake);
    });
    const first = await storage.reserveDataCreditoAssessment(reserve);
    assert.equal(first.kind, "CREATED");
    await pool.query(`UPDATE "DataCreditoAssessment" SET status='APROBADO',score=640,decision='APROBADO',
      offer=$2::jsonb,"providerStatus"='ACCEPTED',"transactionCode"='01',"durationMs"=150 WHERE id=$1`,
      [first.assessment.id, JSON.stringify(approval.offer)]);
    await pool.query(`UPDATE "CreditoBorrador" SET "dataCreditoAssessmentId"=$2,"dataCreditoStatus"='APROBADO',
      payload=payload||jsonb_build_object('dataCreditoAssessmentId',$2::uuid::text,'dataCreditoStatus','APROBADO',
        'dataCreditoOffer',$3::jsonb,'cuotaInicial',20,'plazoMeses',12) WHERE id=$1`,
      [target.id, first.assessment.id, JSON.stringify(approval.offer)]);
    const original = await current(first.assessment);
    const [attempt] = await rows("DataCreditoPercentageAttempt", 'WHERE "assessmentId"=$1', [original.id]);
    const sequence = await rows("DataCreditoPercentageSequence", 'ORDER BY "allyId","sequenceVersion"');
    const [decision] = await rows("DataCreditoPercentageDecision", 'WHERE "solicitudId"=$1', [target.id]);
    assert.equal(decision.decision, "QUERY");
    assert.equal(attempt.result, "APROBADO");
    assert.equal((await operations.lookupEarlyRequery(lookupInput(document))).eligible, true);
    await operations.authorizeEarlyRequery(authorizationInput(document, original));
    const [reset] = await rows("CreditoBorrador", 'WHERE id=$1', [target.id]);
    for (const key of ["dataCreditoOffer", "cuotaInicial", "plazoMeses"]) assert.equal(Object.hasOwn(reset.payload, key), false, key);
    // The old assignment remains the authorization to query this particular draft.
    const second = await storage.reserveDataCreditoAssessment(reserveInput(document, target, { percentageControlled: true }));
    assert.equal(second.kind, "CREATED");
    assert.equal(second.tracked, true);
    assert.deepEqual(await rows("DataCreditoPercentageAttempt", 'WHERE "assessmentId"=$1', [original.id]), [attempt]);
    assert.deepEqual(await rows("DataCreditoPercentageSequence", 'ORDER BY "allyId","sequenceVersion"'), sequence);
    assert.equal((await grant(original)).newAssessmentId, second.assessment.id);
    const attempts = await rows("DataCreditoPercentageAttempt", 'WHERE "solicitudId"=$1', [target.id]);
    assert.equal(attempts.length, 2);
  });

  // Historical non-evaluable response and subsequent open canonical request.
  // This is the shape written by markSolicitudDataCreditoTechnicalError when
  // a seller encounters the existing provider review block.
  async function canonicalCase(document, { sourceReason = "DESISTIDA", targetChanges = {}, payloadChanges = {}, rootChanges = {},
    omitSource = false, duplicateMarkers = true } = {}) {
    let historical = await assessment(document, { platform: "IPHONE", transactionCode: "-", ...rootChanges });
    const targetCreatedAt = new Date(historical.createdAt.getTime() + 60_000);
    let source = omitSource ? undefined : await draft(document, historical, {
      estado: "CERRADO", closedReason: sourceReason, closedAt: targetCreatedAt,
      ...(sourceReason === "EXPIRADA" ? { expiresAt: targetCreatedAt } : {}),
    });
    if (source) {
      [historical] = (await pool.query('UPDATE "DataCreditoAssessment" SET "percentageSolicitudId"=$2 WHERE id=$1 RETURNING *',
        [historical.id, source.id])).rows;
    }
    const canonical = await draft(document, historical, {
      dataCreditoAssessmentId: null, dataCreditoStatus: "NO_EVALUADO",
      dataCreditoErrorCode: "ASSESSMENT_REQUIRES_REVIEW", createdAt: targetCreatedAt, updatedAt: targetCreatedAt,
      payload: { solicitudOrigen: "DATACREDITO", clienteDocumento: document, clientePrimerApellido: "PRUEBA",
        plataformaDispositivo: "IPHONE", wizardStep: 1, dataCreditoStatus: "NO_EVALUADO",
        dataCreditoErrorCode: "ASSESSMENT_REQUIRES_REVIEW", ...payloadChanges }, ...targetChanges,
    });
    if (source && sourceReason === "DUPLICADA" && duplicateMarkers) {
      [source] = (await pool.query(`UPDATE "CreditoBorrador" SET payload=payload||jsonb_build_object(
        'supersededBySolicitudId',$2::integer,'supersededByUserId',$3::integer,'supersededBySellerId',$4::integer,
        'supersededReason','SAME_OWNER_LOWER_PRIORITY') WHERE id=$1 RETURNING *`,
        [source.id, canonical.id, canonical.usuarioId, canonical.vendedorId])).rows;
    }
    return { historical, source, canonical };
  }

  await t.test("la solicitud canónica única de revisión retoma la cédula con autorización ligada a su id", async () => {
    for (const [i, sourceReason] of ["DESISTIDA", "DUPLICADA", "EXPIRADA"].entries()) {
      const document = `90000007${i}`;
      const surname = i === 0 ? "CORREGIDO" : "PRUEBA";
      const { historical, source, canonical } = await canonicalCase(document, {
        sourceReason, payloadChanges: { clientePrimerApellido: surname },
      });
      await f.insert("AucoFactoryProcess", { draftId: canonical.id, state: "READY", revision: 0 });
      const candidate = await operations.lookupEarlyRequery(lookupInput(document));
      assert.equal(candidate.assessmentId, historical.id);
      assert.equal(candidate.eligible, true, sourceReason);
      assert.equal(candidate.requiresNewSolicitud, false);
      assert.equal(candidate.draftId, canonical.id);
      const input = authorizationInput(document, historical);
      const result = await operations.authorizeEarlyRequery(input);
      assert.equal(result.authorization.status, "AVAILABLE");
      assert.equal(result.authorization.targetSolicitudId, canonical.id);
      assert.deepEqual(await rows("CreditoBorrador", 'WHERE id=$1', [source.id]), [source]);
      const retired = await current(historical);
      assert.equal(retired.expiresAt.toISOString(), result.authorization.authorizedAt);
      assert.deepEqual({ ...retired, expiresAt: historical.expiresAt }, historical);
      const [reset] = await rows("CreditoBorrador", 'WHERE id=$1', [canonical.id]);
      assert.equal(reset.estado, "ABIERTO");
      assert.equal(reset.currentStep, 1);
      assert.equal(reset.dataCreditoStatus, "PENDING");
      assert.equal(reset.dataCreditoErrorCode, "ASSESSMENT_RETRY_AUTHORIZED");
      assert.equal(reset.dataCreditoAssessmentId, null);
      assert.equal(reset.payload.clientePrimerApellido, surname);
      assert.equal((await grant(historical)).consumedAt, null);
      const wrong = await storage.reserveDataCreditoAssessment(reserveInput(document, source));
      assert.notEqual(wrong.kind, "CREATED");
      assert.equal((await grant(historical)).consumedAt, null);
      const reservation = await storage.reserveDataCreditoAssessment(reserveInput(document, canonical, {
        ...storage.buildDataCreditoIdentityHashes({ documentNumber: document, firstSurname: surname }),
      }));
      assert.equal(reservation.kind, "CREATED");
      assert.equal((await grant(historical)).consumedSolicitudId, canonical.id);
      assert.equal((await grant(historical)).newAssessmentId, reservation.assessment.id);
      assert.ok(reservation.assessment.consentAt > historical.consentAt);
      assert.equal((await current(historical)).surnameHash, historical.surnameHash);
      if (surname !== "PRUEBA") assert.notEqual(reservation.assessment.surnameHash, historical.surnameHash);
      assert.deepEqual(await rows("CreditoBorrador", 'WHERE id=$1', [source.id]), [source]);
    }
  });

  await t.test("una canónica sólo es liberable si conserva dueño, identidad, etapa y trazabilidad segura", async () => {
    const blocked = [
      { targetChanges: { usuarioId: 10, vendedorId: 6, sedeId: 20 } },
      { targetChanges: { vendedorId: 6 } },
      { targetChanges: { plataforma: "ANDROID" } },
      { targetChanges: { currentStep: 2 } },
      { payloadChanges: { wizardStep: 2 } },
      { targetChanges: { imei: "TEST-ONLY" } },
      { payloadChanges: { clientePrimerApellido: "" } },
      { payloadChanges: { clienteDocumento: "900000999" } },
      { targetChanges: { dataCreditoErrorCode: "EVALUATION_ERROR" } },
      { payloadChanges: { dataCreditoErrorCode: "EVALUATION_ERROR" } },
      { targetChanges: { dataCreditoStatus: "PENDING" } },
      { sourceReason: "FINALIZADA" },
      { sourceReason: "DUPLICADA", duplicateMarkers: false },
      { omitSource: true },
      { rootChanges: approval },
      { targetChanges: { createdAt: new Date(Date.now() - 2 * 86400000) } },
    ];
    for (const [i, changes] of blocked.entries()) {
      const document = String(900000080 + i);
      const { historical, canonical } = await canonicalCase(document, changes);
      assert.equal((await operations.lookupEarlyRequery(lookupInput(document))).eligible, false, `caso ${i}`);
      await assert.rejects(operations.authorizeEarlyRequery(authorizationInput(document, historical)));
      assert.equal(await grant(historical), undefined);
      assert.deepEqual(await current(historical), historical);
      assert.deepEqual(await rows("CreditoBorrador", 'WHERE id=$1', [canonical.id]), [canonical]);
    }
    for (const [i, proof] of ["extraDraft", "advancedAuco", "activeVeriff", "priorAssessment"].entries()) {
      const document = String(900000100 + i);
      const { historical, canonical } = await canonicalCase(document);
      if (proof === "extraDraft") await draft(document, historical, { dataCreditoAssessmentId: null,
        payload: { ...canonical.payload } });
      if (proof === "advancedAuco") await f.insert("AucoFactoryProcess", { draftId: canonical.id, state: "READY", revision: 1 });
      if (proof === "activeVeriff") await f.insert("VeriffIdentityValidation", { draftId: canonical.id });
      if (proof === "priorAssessment") {
        const before = new Date(historical.createdAt.getTime() - 16 * 86400000);
        await assessment(document, { platform: "IPHONE", transactionCode: "-", percentageSolicitudId: canonical.id,
          createdAt: before, updatedAt: before, consentAt: before,
          expiresAt: new Date(before.getTime() + 15 * 86400000) });
      }
      assert.equal((await operations.lookupEarlyRequery(lookupInput(document))).eligible, false, proof);
      await assert.rejects(operations.authorizeEarlyRequery(authorizationInput(document, historical)));
      assert.equal(await grant(historical), undefined);
      assert.deepEqual(await current(historical), historical);
    }
  });

  await t.test("si desaparece la canónica entre la vista previa y la transacción, la autorización se cancela", async () => {
    const document = "900000120";
    const { historical, source, canonical } = await canonicalCase(document);
    assert.equal((await operations.lookupEarlyRequery(lookupInput(document))).draftId, canonical.id);
    // Simulate another committed operation after the service preview, before its
    // transactional locks are acquired. The service must revalidate the target.
    f.beforeTransaction(() => pool.query(`UPDATE "CreditoBorrador" SET estado='CERRADO',"closedReason"='DESISTIDA',
      "closedAt"=now() WHERE id=$1`, [canonical.id]));
    await assert.rejects(operations.authorizeEarlyRequery(authorizationInput(document, historical)),
      error => error.code === "STATE_CHANGED");
    assert.deepEqual(await current(historical), historical);
    assert.equal(await grant(historical), undefined);
    assert.deepEqual(await rows("CreditoBorrador", 'WHERE id=$1', [source.id]), [source]);
    assert.equal((await rows("CreditoBorrador", 'WHERE id=$1', [canonical.id]))[0].estado, "CERRADO");
  });

  await t.test("la canónica WAITING de TX01 conserva el porcentaje configurado y sólo consume si se reserva una consulta", async () => {
    for (const [i, queryPercentage] of [0, 100].entries()) {
      const document = String(900000110 + i);
      const { historical, source, canonical } = await canonicalCase(document, { rootChanges: { transactionCode: "01" } });
      const reserve = reserveInput(document, canonical, { percentageControlled: true });
      const identity = { ...reserve, actorUserId: canonical.usuarioId };
      await pool.query('UPDATE "DataCreditoPercentageControl" SET "queryPercentage"=$1,version=$2,"sequenceVersion"=$2 WHERE "allyId"=1',
        [queryPercentage, i + 2]);
      await f.tx(async db => {
        const intake = await f.percentage.readPercentageIntake(db, identity, 90);
        assert.equal(intake.active, true);
        await db.$executeRawUnsafe('UPDATE "CreditoBorrador" SET "percentageContext"=$2::jsonb WHERE id=$1', canonical.id, JSON.stringify(intake));
        await f.percentage.capturePercentageSettings(db, canonical.id, identity, intake);
        // The technical response marks the snapshot without assigning a slot.
        await db.$executeRawUnsafe(`UPDATE "DataCreditoPercentageDecision" SET result='NO_EVALUADO',
          reason='ASSESSMENT_REQUIRES_REVIEW' WHERE "solicitudId"=$1 AND decision='WAITING'`, canonical.id);
      });
      const [waiting] = await rows("DataCreditoPercentageDecision", 'WHERE "solicitudId"=$1', [canonical.id]);
      assert.equal(waiting.decision, "WAITING");
      assert.equal(waiting.assessmentId, null);
      assert.equal((await operations.lookupEarlyRequery(lookupInput(document))).eligible, true);
      const authorization = await operations.authorizeEarlyRequery(authorizationInput(document, historical));
      assert.equal(authorization.authorization.targetSolicitudId, canonical.id);
      assert.deepEqual(await rows("DataCreditoPercentageDecision", 'WHERE "solicitudId"=$1', [canonical.id]), [waiting]);
      const quotasBefore = await rows("DataCreditoDailyQuotaUsage", 'ORDER BY "allyId","businessDate"');
      const reservation = await storage.reserveDataCreditoAssessment(reserve);
      const [decision] = await rows("DataCreditoPercentageDecision", 'WHERE "solicitudId"=$1', [canonical.id]);
      if (queryPercentage === 0) {
        assert.equal(reservation.kind, "PERCENTAGE_REJECTED");
        assert.equal(decision.decision, "REJECT");
        assert.equal((await grant(historical)).consumedAt, null);
        assert.equal((await rows("DataCreditoPercentageAttempt", 'WHERE "solicitudId"=$1', [canonical.id])).length, 0);
        assert.deepEqual(await rows("DataCreditoDailyQuotaUsage", 'ORDER BY "allyId","businessDate"'), quotasBefore);
      } else {
        assert.equal(reservation.kind, "CREATED");
        assert.equal(reservation.tracked, true);
        assert.equal(decision.decision, "QUERY");
        assert.equal((await grant(historical)).newAssessmentId, reservation.assessment.id);
        assert.equal((await grant(historical)).consumedSolicitudId, canonical.id);
      }
      assert.deepEqual(await rows("CreditoBorrador", 'WHERE id=$1', [source.id]), [source]);
    }
  });
});
