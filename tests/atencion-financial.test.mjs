import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { attentionTestDb } from "./helpers/atencion-pglite.mjs";
import { installMoraExceptionRequestSchema } from "../scripts/mora-exception-requests-schema.mjs";
import { installAnalystMoraSchema } from "../scripts/analyst-mora-schema.mjs";
import { loadReissueModule } from "./credit-approval-reissue-fixture.mjs";

const root = path.resolve(import.meta.dirname, "..");
const jiti = createJiti(import.meta.url, { alias: { "@": root, "server-only": path.join(root, "node_modules/next/dist/compiled/server-only/empty.js") } });
const { createAttentionFinancialStore } = await jiti.import("../lib/atencion-financial-storage.ts");
const { createAttentionFinancialReceiptSender } = await jiti.import("../lib/atencion-financial-runtime.ts");
const { createAttentionMetaStore } = await jiti.import("../lib/atencion-meta-storage.ts");
const { parseAttentionExtension, parseAttentionReceiptSend } = await jiti.import("../lib/atencion-financial-core.ts");
const { buildClientPaymentReceiptPdf } = await jiti.import("../lib/client-payment-receipt-pdf.ts");
const managementTypes = await jiti.import("../lib/analyst-mora-types.ts");
const approvalErrors = await jiti.import("../lib/credit-approval-errors.ts");
const colombiaDate = await jiti.import("../lib/colombia-date.ts");
const complianceModule = await jiti.import("../lib/mora-extension-compliance.ts");
const migration = readFileSync(path.join(root, "scripts/setup-atencion.sql"), "utf8");
const scope = { phoneNumberId: "1162059967000416", wabaId: "2148284059050848" };
const phone = "+573001234567", instant = "2026-10-03T17:00:00.000Z";
const central = { userId: 1, sellerId: null, key: "admin:1", name: "Untrusted client name", central: true, admin: true, analyst: false, supervisor: false, aliadoId: 1, sedeId: 10 };
const analyst = { ...central, userId: 5, key: "analyst:5", central: false, admin: false, analyst: true };
const other = { ...analyst, userId: 6, key: "analyst:6" };
const wrap = db => ({ $queryRawUnsafe: async (sql, ...values) => (await db.query(sql, values)).rows, $transaction: fn => db.transaction(tx => fn(wrap(tx))) });
async function fixture(t) {
  const db = attentionTestDb(t);
  await db.exec(`CREATE TABLE "Rol"(id int PRIMARY KEY,nombre text);
    CREATE TABLE "Aliado"(id int PRIMARY KEY,codigo text,activo boolean);
    CREATE TABLE "Sede"(id int PRIMARY KEY,nombre text,"aliadoId" int,activa boolean);
    CREATE TABLE "Usuario"(id int PRIMARY KEY,nombre text,activo boolean,"sedeId" int,"rolId" int);
    CREATE TABLE "Vendedor"(id int PRIMARY KEY);
    CREATE TABLE "Credito"(id int PRIMARY KEY,folio text,"clienteNombre" text,"clienteDocumento" text,"clienteTipoDocumento" text DEFAULT 'CC',"clienteTelefono" text,
      estado text DEFAULT 'ACTIVO',"montoCredito" float DEFAULT 400,"valorCuota" float DEFAULT 100,"plazoMeses" int DEFAULT 4,"frecuenciaPago" text DEFAULT 'QUINCENAL',
      "fechaPrimerPago" timestamp DEFAULT '2026-10-02 12:00:00',"fechaProximoPago" timestamp,"pazYSalvoEmitidoAt" timestamp,"planCapitalVigente" jsonb);
    CREATE TABLE "CreditoAbono"(id int PRIMARY KEY,"creditoId" int,valor float,"fechaAbono" timestamp,"createdAt" timestamp DEFAULT '2026-10-03 13:00:00',
      "metodoPago" text DEFAULT 'EFECTIVO',observacion text,estado text DEFAULT 'ACTIVO',"anuladoAt" timestamp);
    INSERT INTO "Rol" VALUES(1,'ADMIN'),(3,'ANALISTA_APROBACION');
    INSERT INTO "Aliado" VALUES(1,'FINSERPAY',true);
    INSERT INTO "Sede" VALUES(10,'Central',1,true);
    INSERT INTO "Usuario" VALUES(1,'Administrador real',true,10,1),(5,'Analista real',true,10,3),(6,'Otro analista',true,10,3);
    INSERT INTO "Credito"(id,folio,"clienteNombre","clienteDocumento","clienteTelefono") VALUES(77,'FC-77','Cliente sintético','100000077','3001234567');`);
  await db.exec(migration);
  await installMoraExceptionRequestSchema({ query: (sql, params = []) => db.query(sql, params) });
  // Keep the database creation date aligned with this pre-policy fixture's injected clock.
  await db.exec(`ALTER TABLE "CreditMoraExceptionRequest" ALTER COLUMN "createdAt" SET DEFAULT '${instant}'::timestamptz`);
  await installAnalystMoraSchema({ query: (sql, params = []) => db.query(sql, params) });
  let clock = new Date(instant); const database = wrap(db), now = () => clock;
  const meta = createAttentionMetaStore(database, { scope, sendingEnabled: true, cutoverConfirmed: true, now });
  await meta.ingest({ scope, messages: [{ id: "wamid.test-inbound", from: phone.slice(1), phone, name: "Cliente sintético", timestamp: instant, type: "text", text: "Solicitud" }], statuses: [], ignored: 0 });
  const id = (await db.query('SELECT id FROM "AttentionConversation"')).rows[0].id;
  await db.query('UPDATE "AttentionConversation" SET "assigneeUserId"=5,"assigneeKey"=\'analyst:5\',"assigneeName"=\'Analista real\' WHERE id=$1', [id]);
  const financial = createAttentionFinancialStore(database, { now });
  const input = async (patch = {}) => ({ creditId: 77, days: 4, version: (await db.query('SELECT version FROM "AttentionConversation" WHERE id=$1', [id])).rows[0].version,
    requestId: randomUUID(), installmentNumber: 1, installmentDueDate: "2026-10-02", reason: "Compromiso confirmado", observation: "Cliente confirma las condiciones", promiseAmount: 100, promiseDate: "2026-10-06", ...patch });
  const pay = async (paymentId = 1, patch = {}) => db.query(`INSERT INTO "CreditoAbono"(id,"creditoId",valor,"fechaAbono",estado,"anuladoAt") VALUES($1,77,$2,$3,$4,$5)`, [paymentId, patch.amount ?? 25, patch.at ?? "2026-10-03T12:00:00Z", patch.status ?? "ACTIVO", patch.annulled ?? null]);
  const sendInput = async (patch = {}) => ({ creditId: 77, paymentId: 1, version: (await financial.get(analyst, id)).version, requestId: randomUUID(), ...patch });
  const wall = loadReissueModule("lib/analyst-mora-management.ts", {
    "@/lib/prisma": { default: database }, "@/lib/credit-approval-errors": approvalErrors,
    "@/lib/analyst-mora-access": {},
    "@/lib/analyst-mora-credit": { readMoraCredit: async creditId => ({ id: creditId, estadoCartera: "EN_MORA" }), moraCreditSummary: credit => credit },
    "@/lib/analyst-mora-schema": { ensureAnalystMoraSchema: async () => {} },
    "@/lib/analyst-mora-types": managementTypes,
    "@/lib/analyst-mora-extension": { readActiveMoraExtensions: async () => new Map() },
    "@/lib/colombia-date": colombiaDate,
    "@/lib/mora-extension-compliance": complianceModule,
    "@/lib/mora-exception-schema": { ensureMoraExceptionRequestSchema: async () => {} },
  });
  return { db, database, meta, financial, wall, id, now, input, pay, sendInput, setNow: value => { clock = new Date(value); } };
}

test("parsers reject extra fields, invalid days/dates/money and mismatched request payloads", () => {
  const data = { creditId: 77, days: 4, version: 1, requestId: randomUUID(), reason: "Motivo válido", observation: "Observación válida", promiseAmount: 100, promiseDate: "2026-10-06" };
  assert.equal(parseAttentionExtension(data).days, 4);
  for (const patch of [{ days: 5 }, { days: "4" }, { promiseDate: "2026-02-30" }, { promiseAmount: 0 }, { promiseAmount: 1.001 }, { centralAdmin: true }, { observation: "" }, { installmentNumber: 1 }, { installmentDueDate: "2026-10-02" }, { installmentNumber: 0, installmentDueDate: "2026-10-02" }]) assert.throws(() => parseAttentionExtension({ ...data, ...patch }));
  assert.throws(() => parseAttentionReceiptSend({ creditId: 77, paymentId: 1, version: 1, requestId: randomUUID(), url: "https://example.com" }));
});

test("assigned nominal analyst reads verified exact-phone credits; other analyst, revoked role and ambiguous identity are denied", async t => {
  const f = await fixture(t);
  assert.equal((await f.financial.get(analyst, f.id)).credits[0].id, 77);
  await assert.rejects(f.financial.get(other, f.id), { status: 404 });
  await f.db.exec('UPDATE "Usuario" SET activo=false WHERE id=5');
  await assert.rejects(f.financial.get(analyst, f.id), { status: 403 });
  await f.db.exec('UPDATE "Usuario" SET activo=true WHERE id=5');
  await f.db.exec(`INSERT INTO "Credito"(id,folio,"clienteNombre","clienteDocumento","clienteTelefono") VALUES(78,'FC-78','Otra identidad','AB100000077','+573001234567')`);
  assert.deepEqual((await f.financial.get(analyst, f.id)).credits, []);
  await assert.rejects(f.financial.grant(analyst, f.id, await f.input()), { status: 404 });
  await f.db.query('UPDATE "AttentionConversation" SET "linkedCreditId"=77 WHERE id=$1', [f.id]);
  assert.equal((await f.financial.get(analyst, f.id)).credits.length, 1);
  await f.db.exec('UPDATE "Credito" SET "clienteTelefono"=\'3009999999\' WHERE id=77');
  assert.deepEqual((await f.financial.get(analyst, f.id)).credits, []);
});

test("Atención impide una nueva prórroga por incumplimiento tanto al analista como al central", async t => {
  const f = await fixture(t);
  await f.db.exec(`UPDATE "MoraExtensionCompliancePolicy" SET "effectiveFrom"='2026-10-01T00:00:00Z'`);
  await f.db.query(`INSERT INTO "CreditMoraExceptionRequest"(id,"creditoId",type,status,source,"installmentNumber","installmentDueDate","expiresOn","promiseAmount","promiseDate",reason,observation,"createdByUserId","createdByName","decidedByUserId","decidedByName","decidedAt","createIdempotencyKey","createRequestHash","createdAt")
    VALUES($1,77,'PRORROGA','APPROVED','ANALYST_REQUEST',1,'2026-10-02','2026-10-03',100,'2026-10-03','Compromiso sujeto a política','Seguimiento registrado',5,'Analista real',5,'Analista real','2026-10-01T17:00:00Z',$2,$3,'2026-10-01T17:00:00Z')`, [randomUUID(), randomUUID(), "a".repeat(64)]);
  f.setNow("2026-10-06T17:00:00Z");
  for (const actor of [analyst, central]) {
    const current = (await f.financial.get(actor, f.id)).credits[0];
    assert.equal(current.extension.canGrant, false); assert.equal(current.extension.compliance.phase, "RESTRICTED");
    assert.equal(current.extension.compliance.canRelease, actor.central);
    await assert.rejects(f.financial.grant(actor, f.id, await f.input()), error => error.status === 409 && /INCUMPLIMIENTO/.test(error.message));
  }
  assert.equal((await f.db.query('SELECT count(*)::int n FROM "CreditMoraExceptionRequest"')).rows[0].n, 1);
  assert.equal((await f.db.query('SELECT count(*)::int n FROM "CreditMoraManagementEvent"')).rows[0].n, 0);
});

test("analyst grants approved due+4, preserves loan terms, real actor, immutable audit and idempotency", async t => {
  const f = await fixture(t), input = await f.input();
  const original = (await f.db.query('SELECT * FROM "Credito" WHERE id=77')).rows[0];
  const result = await f.financial.grant(analyst, f.id, input);
  assert.equal(result.extension.status, "APPROVED"); assert.equal(result.extension.expiresOn, "2026-10-06");
  assert.equal(result.version, input.version + 1);
  const row = (await f.db.query('SELECT * FROM "CreditMoraExceptionRequest"')).rows[0];
  assert.equal(row.createdByUserId, 5); assert.equal(row.decidedByUserId, 5); assert.equal(row.decidedByName, "Analista real"); assert.equal(row.source, "ANALYST_REQUEST");
  assert.equal(row.activationWhatsApp.status, "PENDING");
  assert.equal(row.activationWhatsApp.templateName, "prorroga_activada_v2", "historical grants retain the pre-policy notification");
  assert.equal(row.activationWhatsApp.installmentDueDate, "2026-10-02");
  assert.equal(row.activationWhatsApp.approvedDays, 4, "WhatsApp conserva los cuatro días desde la cuota del 02 hasta el 06");
  assert.equal(new Date(row.activationWhatsApp.activatedAt).toISOString(), instant);
  assert.equal(row.activationWhatsApp.authorizedByName, "Analista real");
  assert.equal(row.activationWhatsApp.name, "Cliente sintético");
  assert.equal(row.activationWhatsApp.phone, "3001234567");
  assert.deepEqual((await f.db.query('SELECT * FROM "Credito" WHERE id=77')).rows[0], original);
  const replay = await f.financial.grant(analyst, f.id, input); assert.equal(replay.unchanged, true); assert.equal(replay.extension.id, result.extension.id);
  assert.deepEqual((await f.db.query('SELECT "activationWhatsApp" FROM "CreditMoraExceptionRequest" WHERE id=$1', [result.extension.id])).rows[0].activationWhatsApp, row.activationWhatsApp);
  await assert.rejects(f.financial.grant(analyst, f.id, { ...input, days: 3 }), { status: 409 });
  assert.equal((await f.db.query('SELECT count(*)::int n FROM "CreditMoraExceptionRequest"')).rows[0].n, 1);
  assert.equal((await f.db.query(`SELECT count(*)::int n FROM "AttentionAudit" WHERE action='EXTENSION_GRANTED'`)).rows[0].n, 1);
  await assert.rejects(f.db.exec('DELETE FROM "CreditMoraExceptionEvent"'));
  await assert.rejects(f.financial.grant(analyst, f.id, await f.input()), { status: 409 });
  await f.db.exec(`UPDATE "CreditMoraExceptionRequest" SET status='CANCELLED'`);
  assert.equal((await f.financial.grant(analyst, f.id, input)).extension.status, "CANCELLED", "replay reports current status, not a new approval");
});

test("Attention grant appears in the existing portfolio wall with verified actor, original agreement and linked audit", async t => {
  const f = await fixture(t), input = await f.input();
  const result = await f.financial.grant(analyst, f.id, input);
  assert.equal(result.unchanged, false); assert.equal(result.management.creditId, 77);
  assert.equal(result.management.nextFollowUpAt, "2026-10-07T13:00:00.000Z");
  const wall = await f.wall.getCreditManagement(77, f.now());
  assert.equal(wall.history.length, 1); const event = wall.history[0];
  assert.equal(event.id, result.management.id); assert.equal(event.action, "MSJ_TEXTO");
  assert.equal(event.resultCode, "ACUERDO_PAGO"); assert.equal(event.managementStatus, "ACUERDO_PAGO");
  assert.equal(event.agreementAmount, input.promiseAmount); assert.equal(event.agreementDate, input.promiseDate);
  assert.equal(event.actorUserId, 5); assert.equal(event.responsibleUserId, 5);
  assert.equal(event.actorName, "Analista real"); assert.equal(event.responsibleName, "Analista real");
  assert.equal(event.actedAt, instant); assert.equal(event.nextFollowUpAt, result.management.nextFollowUpAt);
  assert.match(event.result, /^Prórroga aprobada · 4 días · cuota 1 · vencimiento 02\/10\/2026 · hasta 06\/10\/2026 · compromiso/);
  assert.match(event.result, /\$\s*100 el 06\/10\/2026$/);
  assert.equal(event.comment, `Desde Atención\nMotivo: ${input.reason}\nObservación: ${input.observation}`);
  assert.notEqual(event.idempotencyKey, input.requestId); assert.notEqual(event.idempotencyKey, result.extension.id);
  assert.match(event.idempotencyKey, /^[a-f0-9]{8}-[a-f0-9]{4}-5[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  const extensionEvent = (await f.db.query(`SELECT payload FROM "CreditMoraExceptionEvent" WHERE "requestId"=$1 AND action='APPROVED'`, [result.extension.id])).rows[0];
  const audit = (await f.db.query(`SELECT metadata FROM "AttentionAudit" WHERE action='EXTENSION_GRANTED'`)).rows[0];
  assert.equal(extensionEvent.payload.managementId, event.id); assert.equal(audit.metadata.managementId, event.id);
  assert.equal((await f.db.query('SELECT count(*)::int n FROM "AttentionMessage" WHERE direction=\'outbound\'')).rows[0].n, 0);
  await assert.rejects(f.db.exec('DELETE FROM "CreditMoraManagementEvent"'), /inmutable/);
});

test("concurrent grant replays return one portfolio entry and rejected new attempts never duplicate it", async t => {
  const f = await fixture(t), input = await f.input();
  const results = await Promise.all([f.financial.grant(analyst, f.id, input), f.financial.grant(analyst, f.id, input)]);
  assert.equal(results.filter(result => !result.unchanged).length, 1);
  assert.deepEqual(results[0].management, results[1].management);
  const replay = await f.financial.grant(analyst, f.id, input); assert.deepEqual(replay.management, results[0].management);
  await assert.rejects(f.financial.grant(analyst, f.id, { ...input, reason: "Otra intención" }), { status: 409 });
  await assert.rejects(f.financial.grant(other, f.id, await f.input()), { status: 404 });
  await assert.rejects(f.financial.grant(analyst, f.id, await f.input()), { status: 409 });
  assert.equal((await f.db.query('SELECT count(*)::int n FROM "CreditMoraManagementEvent"')).rows[0].n, 1);
  assert.equal((await f.db.query('SELECT count(*)::int n FROM "CreditMoraExceptionRequest"')).rows[0].n, 1);
});

test("failure inserting portfolio history rolls back the extension, UUID ledger, audit and conversation version", async t => {
  const f = await fixture(t), input = await f.input();
  await f.db.exec(`CREATE FUNCTION reject_management_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic management insert failure'; END $$;
    CREATE TRIGGER reject_management_insert BEFORE INSERT ON "CreditMoraManagementEvent" FOR EACH ROW EXECUTE FUNCTION reject_management_insert()`);
  await assert.rejects(f.financial.grant(analyst, f.id, input), /synthetic management insert failure/);
  for (const table of ["CreditMoraManagementEvent", "CreditMoraExceptionRequest", "CreditMoraExceptionEvent", "AttentionRequest"])
    assert.equal((await f.db.query(`SELECT count(*)::int n FROM "${table}"`)).rows[0].n, 0, table);
  assert.equal((await f.db.query(`SELECT count(*)::int n FROM "AttentionAudit" WHERE action='EXTENSION_GRANTED'`)).rows[0].n, 0);
  assert.equal((await f.db.query('SELECT version FROM "AttentionConversation" WHERE id=$1', [f.id])).rows[0].version, input.version);
  await f.db.exec('DROP TRIGGER reject_management_insert ON "CreditMoraManagementEvent"');
  assert.equal((await f.financial.grant(analyst, f.id, input)).unchanged, false, "the rolled-back intent can safely be submitted again");
});

test("full 500-character reason and 2000-character observation survive without expanding manual management limits", async t => {
  const f = await fixture(t), reason = "R".repeat(500), observation = "O".repeat(2000);
  const result = await f.financial.grant(central, f.id, await f.input({ reason, observation }));
  const row = (await f.db.query('SELECT * FROM "CreditMoraManagementEvent" WHERE id=$1', [result.management.id])).rows[0];
  assert.equal(row.comment, `Desde Atención\nMotivo: ${reason}\nObservación: ${observation}`);
  assert.ok(row.comment.length > 2500 && row.comment.length < 3000);
  assert.equal(row.actorUserId, 1); assert.equal(row.actorName, "Administrador real"); assert.equal(row.responsibleName, "Administrador real");
  const manual = { action: "MSJ_TEXTO", actedAt: instant, responsibleUserId: 1, result: "ACUERDO_PAGO",
    agreementDate: "2026-10-06", agreementAmount: 100, comment: "M".repeat(2001), nextFollowUpAt: result.management.nextFollowUpAt,
    managementStatus: "ACUERDO_PAGO", idempotencyKey: randomUUID() };
  assert.throws(() => f.wall.parseCreditManagement(manual, f.now()));
  assert.equal(f.wall.parseCreditManagement({ ...manual, comment: "M".repeat(2000) }, f.now()).comment.length, 2000);
});

test("portfolio follow-up is 08:00 Bogotá after the agreed payment date, independently of the extension end", async t => {
  const f = await fixture(t); f.setNow("2026-10-03T23:30:00Z");
  const result = await f.financial.grant(analyst, f.id, await f.input({ promiseDate: "2026-10-03" }));
  assert.equal(result.extension.expiresOn, "2026-10-06");
  assert.equal(result.management.nextFollowUpAt, "2026-10-04T13:00:00.000Z");
  const row = (await f.db.query('SELECT "actedAt",to_char("nextFollowUpAt" AT TIME ZONE \'America/Bogota\',\'YYYY-MM-DD HH24:MI\') AS local FROM "CreditMoraManagementEvent"')).rows[0];
  assert.equal(new Date(row.actedAt).toISOString(), "2026-10-03T23:30:00.000Z");
  assert.equal(row.local, "2026-10-04 08:00");
});

test("legacy replay returns its extension without manufacturing a historical portfolio entry", async t => {
  const f = await fixture(t), raw = await f.input(), extensionId = randomUUID();
  const input = parseAttentionExtension({ ...raw, installmentNumber: undefined, installmentDueDate: undefined });
  const fingerprint = createHash("sha256").update(JSON.stringify({ conversationId: f.id, input, actorKey: analyst.key })).digest("hex");
  await f.db.query(`INSERT INTO "CreditMoraExceptionRequest"(id,"creditoId",type,status,source,"installmentNumber","installmentDueDate","expiresOn","promiseAmount","promiseDate",reason,observation,"createdByUserId","createdByName","decidedAt","createIdempotencyKey","createRequestHash","createdAt")
    VALUES($1,77,'PRORROGA','APPROVED','ANALYST_REQUEST',1,'2026-10-02','2026-10-06',100,'2026-10-06','Histórico','Observación histórica',5,'Analista real',$2,$3,$4,$2)`, [extensionId, instant, input.requestId, fingerprint]);
  await f.db.query('INSERT INTO "AttentionRequest"("actorKey","requestId",fingerprint,"resultId") VALUES($1,$2,$3,$4)', [analyst.key, input.requestId, fingerprint, extensionId]);
  const replay = await f.financial.grant(analyst, f.id, input);
  assert.equal(replay.unchanged, true); assert.equal(replay.extension.id, extensionId); assert.equal(replay.management, undefined);
  assert.equal((await f.wall.getCreditManagement(77, f.now())).history.length, 0);
});

test("new grants fail with 503 before writing when portfolio history schema is missing or not upgraded", async t => {
  for (const alter of ['DROP TABLE "CreditMoraManagementEvent"', 'ALTER TABLE "CreditMoraManagementEvent" ALTER COLUMN comment TYPE VARCHAR(2000)', 'ALTER TABLE "CreditMoraManagementEvent" DROP COLUMN "agreementAmount"']) {
    await t.test(alter, async child => {
      const f = await fixture(child), input = await f.input(); await f.db.exec(alter);
      await assert.rejects(f.financial.grant(analyst, f.id, input), { status: 503 });
      assert.equal((await f.db.query('SELECT count(*)::int n FROM "CreditMoraExceptionRequest"')).rows[0].n, 0);
      assert.equal((await f.db.query('SELECT count(*)::int n FROM "AttentionRequest"')).rows[0].n, 0);
      assert.equal((await f.db.query('SELECT version FROM "AttentionConversation" WHERE id=$1', [f.id])).rows[0].version, input.version);
    });
  }
});

test("portfolio schema upgrade widens comment additively, preserves old rows and remains repeatable", async t => {
  const f = await fixture(t); await f.financial.grant(analyst, f.id, await f.input());
  const original = (await f.db.query('SELECT * FROM "CreditMoraManagementEvent"')).rows;
  await f.db.exec('ALTER TABLE "CreditMoraManagementEvent" ALTER COLUMN comment TYPE VARCHAR(2000)');
  const installer = { query: (sql, params = []) => f.db.query(sql, params) };
  await installAnalystMoraSchema(installer); await installAnalystMoraSchema(installer);
  assert.equal((await f.db.query(`SELECT character_maximum_length n FROM information_schema.columns WHERE table_name='CreditMoraManagementEvent' AND column_name='comment'`)).rows[0].n, 3000);
  assert.deepEqual((await f.db.query('SELECT * FROM "CreditMoraManagementEvent"')).rows, original);
  await f.db.exec('ALTER TABLE "CreditMoraManagementEvent" ALTER COLUMN comment TYPE VARCHAR(4000)'); await installAnalystMoraSchema(installer);
  assert.equal((await f.db.query(`SELECT character_maximum_length n FROM information_schema.columns WHERE table_name='CreditMoraManagementEvent' AND column_name='comment'`)).rows[0].n, 4000);
  await assert.rejects(f.db.exec('UPDATE "CreditMoraManagementEvent" SET comment=\'No modificar\''), /inmutable/);
});

test("02/06 and 17/21 boundaries apply equally to central and analyst, never four days from today", async t => {
  const f = await fixture(t);
  f.setNow("2026-10-02T17:00:00Z"); assert.equal((await f.financial.get(analyst, f.id)).credits[0].extension.canGrant, true);
  f.setNow("2026-10-05T17:00:00Z"); assert.deepEqual((await f.financial.get(central, f.id)).credits[0].extension.choices.map(c => c.days), [3, 4]);
  await assert.rejects(f.financial.grant(central, f.id, await f.input({ days: 1 })), { status: 409 });
  f.setNow("2026-10-07T17:00:00Z"); await assert.rejects(f.financial.grant(central, f.id, await f.input({ promiseDate: "2026-10-07" })), { status: 409 });
  await f.db.exec(`UPDATE "Credito" SET "fechaPrimerPago"='2026-10-17 12:00:00' WHERE id=77`);
  f.setNow("2026-10-21T17:00:00Z"); assert.deepEqual((await f.financial.get(analyst, f.id)).credits[0].extension.choices, [{ days: 4, expiresOn: "2026-10-21" }]);
  const result = await f.financial.grant(analyst, f.id, await f.input({ promiseDate: "2026-10-21", installmentDueDate: "2026-10-17" })); assert.equal(result.extension.expiresOn, "2026-10-21");
});

test("future and due-today pending installments can be extended from their regular due date", async t => {
  for (const [today, actor] of [["2026-10-01T17:00:00Z", analyst], ["2026-10-02T17:00:00Z", central]]) {
    await t.test(today, async child => {
      const f = await fixture(child); f.setNow(today);
      const before = (await f.financial.get(actor, f.id)).credits[0];
      assert.equal(before.state, "AL_DIA"); assert.equal(before.extension.canGrant, true);
      assert.deepEqual(before.extension.choices.map(c => c.expiresOn), ["2026-10-03", "2026-10-04", "2026-10-05", "2026-10-06"]);
      const result = await f.financial.grant(actor, f.id, await f.input({ days: 1, promiseDate: "2026-10-03" }));
      assert.equal(result.extension.installmentDueDate, "2026-10-02"); assert.equal(result.extension.expiresOn, "2026-10-03");
    });
  }
});

test("a newly paid installment cannot silently move a confirmed extension to the next future installment", async t => {
  const f = await fixture(t), input = await f.input();
  await f.pay(1, { amount: 100 });
  const next = (await f.financial.get(analyst, f.id)).credits[0].extension;
  assert.equal(next.installmentNumber, 2); assert.equal(next.dueDate, "2026-10-17"); assert.equal(next.canGrant, true);
  await assert.rejects(f.financial.grant(analyst, f.id, input), error => error.status === 409 && /cuota pendiente cambió/.test(error.message));
  assert.equal((await f.db.query('SELECT count(*)::int n FROM "CreditMoraExceptionRequest"')).rows[0].n, 0);
  const result = await f.financial.grant(analyst, f.id, await f.input({ installmentNumber: 2, installmentDueDate: "2026-10-17", promiseDate: "2026-10-21" }));
  assert.equal(result.extension.installmentNumber, 2); assert.equal(result.extension.expiresOn, "2026-10-21");
});

test("a paid or cancelled credit stays ineligible; a cancelled payment does not remove the pending installment", async t => {
  const f = await fixture(t); f.setNow("2026-10-01T17:00:00Z");
  await f.pay(1, { amount: 400, at: "2026-10-01T12:00:00Z" });
  assert.equal((await f.financial.get(analyst, f.id)).credits[0].extension.canGrant, false);
  await assert.rejects(f.financial.grant(analyst, f.id, await f.input()), { status: 409 });
  await f.db.exec(`UPDATE "CreditoAbono" SET estado='ANULADO',"anuladoAt"='2026-10-01' WHERE id=1`);
  assert.equal((await f.financial.get(analyst, f.id)).credits[0].extension.installmentNumber, 1);
  assert.equal((await f.financial.get(analyst, f.id)).credits[0].extension.canGrant, true);
  await f.db.exec(`UPDATE "Credito" SET estado='ANULADO' WHERE id=77`);
  assert.deepEqual((await f.financial.get(analyst, f.id)).credits, []);
  await assert.rejects(f.financial.grant(analyst, f.id, await f.input()), { status: 404 });
});

test("new grants require the reviewed installment, while an old recorded request can still be replayed", async t => {
  const f = await fixture(t), input = await f.input();
  const legacy = parseAttentionExtension({ ...input, installmentNumber: undefined, installmentDueDate: undefined });
  await assert.rejects(f.financial.grant(analyst, f.id, legacy), error => error.status === 409 && error.message === "Actualiza esta pestaña de Atención y revisa la cuota antes de confirmar la prórroga.");
  assert.equal((await f.db.query('SELECT count(*)::int n FROM "CreditMoraManagementEvent"')).rows[0].n, 0);
  const result = await f.financial.grant(analyst, f.id, input);
  // Model the fingerprint stored by the prior release without installment fields.
  const fingerprint = createHash("sha256").update(JSON.stringify({ conversationId: f.id, input: legacy, actorKey: analyst.key })).digest("hex");
  await f.db.query('UPDATE "AttentionRequest" SET fingerprint=$1 WHERE "actorKey"=$2 AND "requestId"=$3', [fingerprint, analyst.key, input.requestId]);
  const replay = await f.financial.grant(analyst, f.id, legacy);
  assert.equal(replay.unchanged, true); assert.equal(replay.extension.id, result.extension.id);
});

test("stale versions, unagreed promise dates/amounts, paid credits and incomplete calendars cannot grant", async t => {
  const f = await fixture(t);
  for (const patch of [{ version: 99 }, { promiseAmount: 401 }, { promiseDate: "2026-10-07" }, { promiseDate: "2026-10-02" }]) await assert.rejects(f.financial.grant(analyst, f.id, await f.input(patch)), { status: 409 });
  assert.equal((await f.db.query('SELECT count(*)::int n FROM "CreditMoraManagementEvent"')).rows[0].n, 0);
  assert.equal((await f.db.query('SELECT count(*)::int n FROM "AttentionRequest"')).rows[0].n, 0);
  await f.db.exec('UPDATE "Credito" SET "fechaPrimerPago"=NULL WHERE id=77');
  const incomplete = (await f.financial.get(analyst, f.id)).credits[0]; assert.equal(incomplete.state, "NO_VERIFICADO"); assert.equal(incomplete.extension.canGrant, false);
  await f.db.exec(`UPDATE "Credito" SET "planCapitalVigente"='{"broken":true}' WHERE id=77`);
  assert.equal((await f.financial.get(analyst, f.id)).credits[0].state, "NO_VERIFICADO");
  await f.db.exec('UPDATE "Credito" SET "planCapitalVigente"=NULL WHERE id=77');
  await f.db.exec(`UPDATE "Credito" SET "fechaPrimerPago"='2026-10-02',"pazYSalvoEmitidoAt"='2026-10-03' WHERE id=77`);
  const paid = (await f.financial.get(analyst, f.id)).credits[0]; assert.equal(paid.state, "PAGADO"); assert.equal(paid.extension.canGrant, false);
  await assert.rejects(f.financial.grant(analyst, f.id, await f.input()), { status: 409 });
});

test("expired approved protection is expired with audit before a new valid extension; pending blocks", async t => {
  const f = await fixture(t);
  await f.db.query(`INSERT INTO "CreditMoraExceptionRequest"(id,"creditoId",type,status,source,"expiresOn",reason,observation,"createdByUserId","createdByName","decidedAt","createIdempotencyKey","createRequestHash","createdAt") VALUES($1,77,'EXCEPCION','APPROVED','CENTRAL_DIRECT','2026-10-02','Anterior','Observación',1,'Administrador','2026-10-01T17:00:00Z',$2,$3,'2026-10-01T17:00:00Z')`, [randomUUID(), randomUUID(), "a".repeat(64)]);
  await f.financial.grant(analyst, f.id, await f.input());
  assert.equal((await f.db.query(`SELECT count(*)::int n FROM "CreditMoraExceptionEvent" WHERE action='EXPIRED'`)).rows[0].n, 1);
});

test("latest receipt excludes annulled payments, uses payment date then id, and remains valid for paid credits", async t => {
  const f = await fixture(t);
  await f.pay(1, { at: "2026-10-03T11:00:00Z" }); await f.pay(2, { at: "2026-10-03T12:00:00Z" });
  await f.pay(3, { at: "2026-10-03T13:00:00Z", status: "ANULADO" }); await f.pay(4, { at: "2026-10-03T14:00:00Z", annulled: "2026-10-03" });
  await f.pay(5, { at: "2026-10-03T10:00:00Z" });
  await f.db.exec(`UPDATE "Credito" SET "pazYSalvoEmitidoAt"='2026-10-03' WHERE id=77`);
  assert.equal((await f.financial.get(analyst, f.id)).credits[0].lastPayment.id, 2);
  const receipt = await f.financial.receipt(analyst, f.id, 77); assert.equal(receipt.paymentId, 2); assert.equal(receipt.pdf.paymentSequence, 3);
  assert.equal(receipt.pdf.totalPaidThroughPayment, 75); assert.equal(receipt.pdf.paymentType, "PAYMENT"); assert.equal(receipt.pdf.presentation, undefined);
  assert.equal(receipt.pdf.creditClosed, true); assert.equal(receipt.fileName, "recibo-pago-77-2.pdf");
  await assert.rejects(f.financial.receipt(analyst, f.id, 77, 1), { status: 409 });
  await assert.rejects(f.financial.receipt(other, f.id, 77), { status: 404 });
  const a = await buildClientPaymentReceiptPdf(receipt.pdf), b = await buildClientPaymentReceiptPdf(receipt.pdf); assert.deepEqual(a, b, "stable PDF metadata supports concurrent retry fingerprints");
});

test("principal receipt uses recorded allocation and rejects corrupt amounts rather than inventing principal", async t => {
  const f = await fixture(t); await f.pay();
  await f.db.exec('CREATE TABLE "CreditPrincipalPaymentRevision"("creditoId" int,"abonoId" int,resultado jsonb)');
  await f.db.query('INSERT INTO "CreditPrincipalPaymentRevision" VALUES(77,1,$1)', [JSON.stringify({ quote: { saldoCapitalAntes: 400, saldoCapitalDespues: 375, abonoCapital: 25, cuotasEliminadas: 0 } })]);
  const receipt = await f.financial.receipt(analyst, f.id, 77); assert.equal(receipt.pdf.paymentType, "PRINCIPAL"); assert.equal(receipt.pdf.principalPayment.capitalApplied, 25);
  await f.db.exec(`UPDATE "CreditPrincipalPaymentRevision" SET resultado='{"quote":{"saldoCapitalAntes":400,"saldoCapitalDespues":374,"abonoCapital":26,"cuotasEliminadas":0}}'`);
  await assert.rejects(f.financial.receipt(analyst, f.id, 77), { status: 409 });
});

function provider(f, beforeUpload) {
  const calls = { upload: 0, send: 0 };
  return { calls, adapter: { status: () => ({ canSend: true, cutoverConfirmed: true }),
    uploadMedia: async () => { calls.upload++; await beforeUpload?.(); return { mediaId: "123456789" }; },
    sendMedia: async (input, beforeSend) => { await beforeSend(); calls.send++; return { providerMessageId: `wamid.${input.attemptId}` }; },
  } };
}
test("server PDF sends once through real outbox; retries preserve intent, versions and receipt identity", async t => {
  const f = await fixture(t); await f.pay(); const input = await f.sendInput(), p = provider(f);
  const send = createAttentionFinancialReceiptSender(f.database, f.financial, p.adapter, { scope, now: f.now });
  const first = await send(analyst, f.id, input); assert.equal(first.message.deliveryStatus, "accepted"); assert.equal(first.message.attachment.fileName, "recibo-pago-77-1.pdf");
  const replay = await send(analyst, f.id, input); assert.equal(replay.message.id, first.message.id); assert.deepEqual(p.calls, { upload: 1, send: 1 });
  await assert.rejects(send(analyst, f.id, { ...input, paymentId: 2 }), { status: 409 });
  const audit = (await f.db.query(`SELECT metadata FROM "AttentionAudit" WHERE action='PAYMENT_RECEIPT_SENDING'`)).rows;
  assert.equal(audit.length, 1); assert.equal(audit[0].metadata.paymentId, 1);
});

test("concurrent identical receipt requests keep one outbox and one provider send", async t => {
  const f = await fixture(t); await f.pay(); const input = await f.sendInput(), p = provider(f);
  const send = createAttentionFinancialReceiptSender(f.database, f.financial, p.adapter, { scope, now: f.now });
  const results = await Promise.allSettled([send(analyst, f.id, input), send(analyst, f.id, input)]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 2);
  assert.equal(p.calls.send, 1);
  assert.equal((await f.db.query('SELECT count(*)::int n FROM "AttentionMetaOutbox"')).rows[0].n, 1);
});

test("after upload, revoked payment, changed phone or reassignment prevents the provider POST", async t => {
  for (const mutation of [
    `UPDATE "CreditoAbono" SET estado='ANULADO',"anuladoAt"=now() WHERE id=1`,
    `UPDATE "Credito" SET "clienteTelefono"='3009999999' WHERE id=77`,
    `UPDATE "AttentionConversation" SET "assigneeUserId"=6,"assigneeKey"='analyst:6'`,
  ]) {
    const f = await fixture(t); await f.pay(); const p = provider(f, () => f.db.exec(mutation));
    const send = createAttentionFinancialReceiptSender(f.database, f.financial, p.adapter, { scope, now: f.now });
    const result = await send(analyst, f.id, await f.sendInput()); assert.equal(result.message.deliveryStatus, "failed"); assert.equal(p.calls.send, 0);
    assert.equal((await f.db.query('SELECT "sendStartedAt" FROM "AttentionMetaOutbox"')).rows[0].sendStartedAt, null);
  }
});

test("new latest payment during upload blocks obsolete receipt; closed24h and gates cannot send", async t => {
  const f = await fixture(t); await f.pay(); const p = provider(f, () => f.pay(2, { at: "2026-10-03T14:00:00Z" }));
  const send = createAttentionFinancialReceiptSender(f.database, f.financial, p.adapter, { scope, now: f.now });
  assert.equal((await send(analyst, f.id, await f.sendInput())).message.deliveryStatus, "failed"); assert.equal(p.calls.send, 0);
  f.setNow("2026-10-05T17:00:00Z");
  await assert.rejects(send(analyst, f.id, await f.sendInput({ paymentId: 2 })), { status: 409 });
  f.setNow(instant); p.adapter.status = () => ({ canSend: false, cutoverConfirmed: false });
  await assert.rejects(send(analyst, f.id, await f.sendInput({ paymentId: 2 })), { status: 409 });
});
for (const [contact,mode] of [['primary','legacy'],['additional','exact'],['additional-revoked','exact'],['primary','buttons'],['additional','digit'],['additional-revoked','buttons'],['primary','typed'],['primary','prior-buttons'],['additional','prior-commitment']]) test('Sara verifies the confirmed extension through '+contact+' WhatsApp ('+mode+')',async t=>{
 const {saraExtensionTurn}=await jiti.import('../lib/atencion-financial-storage.ts')
 const {updateRoutingFunctions,installSaraProfile}=await import('../scripts/movil-ai-mfin/install-collections-live.mjs')
 const {db,database,id,now,pay}=await fixture(t)
 await db.exec(`ALTER TABLE "Rol" ADD COLUMN descripcion text,ADD COLUMN "updatedAt" timestamp, ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (START WITH 40);
 ALTER TABLE "Usuario" ADD COLUMN usuario text UNIQUE,ADD COLUMN "claveHash" text,ADD COLUMN "updatedAt" timestamp,ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (START WITH 40);
 CREATE TABLE public."AttentionPaymentReceiptJob"("conversationId" uuid,"phoneNumberId" text,"inboundWamid" text,status text);
 CREATE TABLE public."WhatsAppAutomationMetaOutbox"("conversationId" uuid,status text);`)
 for(const n of ['live','identity-read'])await db.exec(readFileSync(path.join(root,'scripts/setup-movil-collections-'+n+'.sql'),'utf8'))
 await updateRoutingFunctions(db);await updateRoutingFunctions(db,true);await updateRoutingFunctions(db,true,true)
 await installSaraProfile(db)
 const {installRecovery,installSaraRelease,installSaraQueries,installSaraFriendlyQueries}=await import('../scripts/movil-ai-mfin/install-collections-live.mjs')
 const {installAdditionalWhatsapp}=await import('../scripts/movil-ai-mfin/sara-additional-whatsapp.mjs')
 const {installSaraPublicInfo}=await import('../scripts/movil-ai-mfin/sara-public-info.mjs')
 const {installSaraNaturalLanguage}=await import('../scripts/movil-ai-mfin/sara-natural-language.mjs')
 await installRecovery(db)
 await db.exec(`CREATE TABLE "PaymentAppliedReceipt"(source text NOT NULL CHECK(source IN ('MANUAL','CAPITAL','WOMPI','EFECTY')));
   ALTER TABLE "Credito" ADD COLUMN "saldoBaseFinanciado" double precision DEFAULT 400,ADD COLUMN "valorInteres" double precision DEFAULT 0,ADD COLUMN "valorFianza" double precision DEFAULT 0,ADD COLUMN "bloqueoMora" boolean,ADD COLUMN "bloqueoRobo" boolean;`)
 await installSaraRelease(db)
 await installSaraQueries(db)
 await installAdditionalWhatsapp(db)
 await installSaraFriendlyQueries(db)
 await installSaraPublicInfo(db)
 await (await import('../scripts/movil-ai-mfin/sara-device-state.mjs')).installSaraDeviceState(db)
 await installSaraNaturalLanguage(db)
 await (await import('../scripts/movil-ai-mfin/sara-question-topics.mjs')).installSaraQuestionTopics(db)
 let permission
 if(contact!=='primary'){
   await db.exec(`UPDATE "Credito" SET "clienteTelefono"='3009876543' WHERE id=77`)
   permission=(await db.query('SELECT movil_collections_identity.set_additional_whatsapp(77,1,$1,NULL,$2,true) AS id',[phone.slice(1),'SYNTH-EXTEND'])).rows[0].id
   await db.query("UPDATE movil_collections_identity.additional_whatsapp SET granted_at=now()-interval '70 seconds' WHERE grant_id=$1",[permission])
 }
 const owner={scopeRef:'MCOL-S-'+'1'.repeat(32),ownerRevision:'OWNER-REV-0001',proofDigest:'a'.repeat(64)}
 await db.query(`INSERT INTO movil_collections_live.control(scope_ref,mode,owner_revision,proof_ref,proof_digest,owner_approval_digest,workspace_id,agent_id,agent_channel_id,paused_at,changed_at)
 VALUES($1,'live',$2,'OWNER-PROOF-0001',$3,$3,'lab-workspace','lab-agent','lab-channel',now()-interval '95 seconds',now()-interval '90 seconds')`,Object.values(owner))
 await db.query(`INSERT INTO movil_collections_live.scope VALUES($1,'+573124085562',$2,$3,$4,'OWNER-PROOF-0001',$5,now()-interval '95 seconds',now()-interval '15 seconds',now()+interval '90 seconds',NULL)`,[owner.scopeRef,scope.phoneNumberId,scope.wabaId,owner.ownerRevision,owner.proofDigest])
 const send=async(text,seconds,replyTo=null)=>{
 const mid=randomUUID()
 await db.query(`INSERT INTO "AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt","metaWamid","metaPhoneNumberId","replyToWamid") VALUES($1,$2,$3,'inbound',$4,now()-$5*interval '1 second',$3,$6,$7)`,[mid,id,'wamid.'+mid,text,seconds,scope.phoneNumberId,replyTo])
 await db.query(`UPDATE "AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM "AttentionMessage" WHERE id=$1) WHERE id=$2`,[mid,id])
 return mid}
 const syncs=[]
 const run=(mid,commit=false)=>saraExtensionTurn(database,owner,mid,commit,now,async credit=>syncs.push(credit))
 const requests={primary:'Necesito una prórroga de dos días',additional:'¿Me puedes dar una prórroga por favor?', 'additional-revoked':'Hola, quiero una prórroga de un día'}
 const initial=await send(requests[contact],60)
 assert.equal(await run(initial,true),null)
 const doc=await send('100000077',50)
 const offer=await run(doc)
 assert.match(offer,/Máximo 2 días después del vencimiento/)
 assert.match(offer,/1 día · 3 de octubre de 2026\n2 días · 4 de octubre de 2026$/)
 const persistReply=async(origin,text,seconds)=>{
   const out=randomUUID(),message=randomUUID(),wamid='wamid.'+out
   await db.query(`INSERT INTO "AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt",author,"metaWamid","metaPhoneNumberId","deliveryStatus") VALUES($1,$2,$3,'outbound',$4,now()-$5*interval '1 second','Sara · MOVIL AI',$3,$6,'read')`,[message,id,wamid,text,seconds,scope.phoneNumberId])
   await db.query(`INSERT INTO "AttentionMetaOutbox"(id,"conversationId","actorKey","authorName","requestId",fingerprint,"conversationVersion","phoneNumberId","wabaId","contactId",text,status,"acceptedAt",wamid,"messageId") VALUES($1,$2,'SYSTEM_MOVIL','Sara · MOVIL AI',$1,$3,1,$4,$5,$6,$7,'read',now()-$8*interval '1 second',$9,$10)`,[out,id,owner.proofDigest,scope.phoneNumberId,scope.wabaId,phone.slice(1),text,seconds,wamid,message])
   await db.query(`INSERT INTO movil_collections_live.turn(inbound_id,conversation_id,scope_ref,owner_revision,proof_digest,claim_ref,action_digest,action_kind,source_digest,expected_version,outbox_id) VALUES($1,$2,$3,$4,$5,$7,$5,'balance',$5,1,$6)`,[origin,id,...Object.values(owner),out,'CLAIM-'+out])
   return out
 }
 const oldOffer='Tu cuota 1 del crédito FC-77 vence el 2026-10-02. Si puedes comprometerte a pagar el valor indicado, responde con una de estas frases exactas:\nConfirmo prórroga 1 día por 100 el 2026-10-03\nConfirmo prórroga 2 días por 100 el 2026-10-04\nLa prórroga solo queda aprobada cuando recibas la confirmación.'
 const priorOffer='Elige el plazo de tu prórroga para la cuota 1 del crédito FC-77.\nValor de la cuota: $100. Vence el 2 de octubre de 2026.\n1 día · 3 de octubre de 2026\n2 días · 4 de octubre de 2026'
 const out=await persistReply(doc,mode==='legacy'?oldOffer:mode==='prior-buttons'?priorOffer:offer,45)
 for(const ambiguous of ['sí','Algún pago','2 días','No quiero prórroga','Confirmo prórroga dos días por 100 el 2026-10-04','Confirmo prórroga 3 días por 100 el 2026-10-05']){
   const unconfirmed=await send(ambiguous,11)
   await run(unconfirmed,true)
   assert.equal((await db.query('SELECT * FROM "CreditMoraExceptionRequest"')).rows.length,0,ambiguous)
   await db.query('DELETE FROM "AttentionMessage" WHERE id=$1',[unconfirmed])
 }
 const confirmOneDay=contact==='primary'
 const approvedDate=confirmOneDay?'3 de octubre de 2026':'4 de octubre de 2026'
 const confirmation=confirmOneDay?'Confirmo prórroga 1 día por 100 el 2026-10-03':'Confirmo prórroga 2 días por 100 el 2026-10-04'
 const buttons=['buttons','digit','typed','prior-buttons','prior-commitment'].includes(mode)
 let parent=out
 if(buttons){
   const title=confirmOneDay?'PRÓRROGA 1 DÍA':'PRÓRROGA 2 DÍAS'
   const day=confirmOneDay?'1':'2'
   const wrong=await send(title,35,'wamid.unrelated')
   assert.doesNotMatch((await run(wrong,true))??'',/Vas a solicitar una prórroga/)
   await db.query('DELETE FROM "AttentionMessage" WHERE id=$1',[wrong])
   const input=mode==='typed'?day+(day==='1'?' día':' días'):mode==='digit'?day:title
   const selection=await send(input,32,['buttons','prior-buttons','prior-commitment'].includes(mode)?'wamid.'+out:null)
   assert.equal((await db.query('SELECT movil_collections_live.extension_button_parent($1,$2,$3,$4::uuid) id',[...Object.values(owner),selection])).rows[0].id,out,'delivered menu belongs to exact conversation and click')
   assert.equal((await db.query('SELECT movil_collections_identity.read_bundle($1,$2,$3,$4::uuid)->>\'intent\' AS intent',[...Object.values(owner),selection])).rows[0].intent,'balance','selection retains current holder and extension permission')
   const prompt=await run(selection,true)
   assert.ok(prompt?.endsWith('¿Confirmas pagar $100 el '+(confirmOneDay?'3':'4')+' de octubre de 2026?'),prompt)
   assert.equal((await db.query('SELECT count(*)::int n FROM "CreditMoraExceptionRequest"')).rows[0].n,0)
   const priorCommitment='Vas a solicitar una prórroga de 2 días para la cuota 1 del crédito FC-77.\n¿Confirmas pagar $100 el 4 de octubre de 2026?'
   parent=await persistReply(selection,mode==='prior-commitment'?priorCommitment:prompt,26)
   for(const quote of [null,'wamid.'+out]){
     const wrongConfirmation=await send('CONFIRMAR PRÓRROGA',21,quote)
     await run(wrongConfirmation,true)
     assert.equal((await db.query('SELECT count(*)::int n FROM "CreditMoraExceptionRequest"')).rows[0].n,0)
     await db.query('DELETE FROM "AttentionMessage" WHERE id=$1',[wrongConfirmation])
   }
 }
 const isButtonConfirmation=buttons&&mode!=='typed'
 const confirm=await send(mode==='typed'?'Sí':isButtonConfirmation?'CONFIRMAR PRÓRROGA':confirmation,10,isButtonConfirmation?'wamid.'+parent:null)
 await db.query(`UPDATE "AttentionMetaOutbox" SET status='failed' WHERE id=$1`,[parent])
 await run(confirm,true)
 await db.query(`UPDATE "AttentionMetaOutbox" SET status='read' WHERE id=$1`,[parent])
 await run(confirm,false)
 assert.equal((await db.query('SELECT * FROM "CreditMoraExceptionRequest"')).rows.length,0)
 if(buttons){
   await pay(9,{amount:25})
   await run(confirm,true)
   assert.equal((await db.query('SELECT count(*)::int n FROM "CreditMoraExceptionRequest"')).rows[0].n,0,'a new payment invalidates the displayed commitment')
   await db.query('DELETE FROM "CreditoAbono" WHERE id=9')
 }
 if(contact==='additional-revoked'){
   await db.query('SELECT movil_collections_identity.set_additional_whatsapp(77,1,NULL,$1,NULL,false)',[permission])
   assert.equal(await run(confirm,true),null)
   await db.query('SELECT movil_collections_identity.set_additional_whatsapp(77,1,$1,NULL,$2,true)',[phone.slice(1),'SYNTH-NEW-GRANT'])
   assert.equal(await run(confirm,true),null)
   assert.equal((await db.query('SELECT * FROM "CreditMoraExceptionRequest"')).rows.length,0)
   assert.deepEqual(syncs,[])
   return
 }
 await run(confirm,true)
 assert.ok((await run(confirm,true)).includes('aprobada hasta el '+approvedDate))
 assert.deepEqual(syncs,[77])
 assert.equal((await db.query('SELECT * FROM "CreditMoraExceptionRequest"')).rows.length,1)
 if(contact==='additional'){
   assert.equal((await db.query(`SELECT metadata->>'additionalWhatsAppGrant' AS permitted FROM "AttentionAudit" WHERE action='EXTENSION_GRANTED'`)).rows[0].permitted,permission)
   assert.equal((await db.query('SELECT "clienteTelefono" FROM "Credito" WHERE id=77')).rows[0].clienteTelefono,'3009876543')
 }
})
