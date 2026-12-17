import { unrestrictedMetaRateLimitFixture } from "./meta-rate-limit-legacy-fixture.mjs";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { PGlite } from "@electric-sql/pglite";
import { installWhatsAppAutomationMetaSchema } from "../scripts/whatsapp-automation-meta-schema.mjs";
import { installCollectionMessagePauseSchema } from "../scripts/collection-message-pause-schema.mjs";

const root = path.resolve(import.meta.dirname, "..");
const jiti = createJiti(import.meta.url, { fsCache: false, alias: { "@": root,
  "server-only": path.join(root, "node_modules/next/dist/compiled/server-only/empty.js") } });
const { createMoraExtensionComplianceWhatsAppService } = await jiti.import("../lib/mora-extension-compliance-whatsapp.ts");
const { createWhatsAppAutomationMetaSender } = await jiti.import("../lib/whatsapp-automation-meta.ts");
const { createAttentionMetaStore } = await jiti.import("../lib/atencion-meta-storage.ts");
const config = await jiti.import("../lib/whatsapp-automation-meta-config.ts");
const scope = config.META_AUTOMATION_SCOPE;
const instant = "2026-12-03T15:00:00.000Z", recipient = "573001234567";
const response = (value, status = 200) => Response.json(value, { status });
function adapter(connection, onQuery) {
  return { $queryRawUnsafe: async (sql, ...params) => {
    onQuery?.(sql);
    return (await connection.query(sql, params)).rows;
  }, $transaction: fn => connection.transaction(tx => fn(adapter(tx, onQuery))) };
}
async function fixture(t, options = {}) {
  const db = new PGlite(); t.after(() => db.close());
  await db.exec(`CREATE TABLE "Sede"(id integer PRIMARY KEY); CREATE TABLE "Usuario"(id integer PRIMARY KEY);
    CREATE TABLE "Vendedor"(id integer PRIMARY KEY); CREATE TABLE "Credito"(id integer PRIMARY KEY,estado text,"clienteNombre" text,"clienteTelefono" text,"clienteDocumento" text);
    CREATE TABLE "CreditMoraExtensionCompliance"("requestId" uuid PRIMARY KEY,"creditoId" integer,"customerKey" text,state text,
      "breachedOn" date,"enabledOn" date,"restrictionDays" integer,notification jsonb);
    INSERT INTO "Credito" VALUES(1,'ACTIVO','Cliente sintético','3001234567','100000001');
    CREATE TABLE "CollectionVoiceAttempt"(id uuid PRIMARY KEY,"creditoId" integer,"debtorKey" text,"optOut" boolean,"testCall" boolean DEFAULT FALSE);`);
  await db.exec(readFileSync(path.join(root, "scripts/setup-atencion.sql"), "utf8"));
  await installCollectionMessagePauseSchema({ query: (sql, params) => db.query(sql, params) });
  await installWhatsAppAutomationMetaSchema({ query: async (sql, params) => sql.includes("pg_advisory_lock(") ? { rows: [] }
    : sql.startsWith("BEGIN;") ? (await db.exec(sql)).at(-1) : db.query(sql, params) });
  const startedAt = options.instant || instant;
  const database = adapter(db, options.onQuery), id = randomUUID(); let clock = Date.parse(startedAt), messages = 0;
  const env = { WHATSAPP_AUTOMATIONS_PROVIDER: "meta", WHATSAPP_ATTENTION_SEND_ENABLED: "true",
    WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED: "true", WHATSAPP_ATTENTION_PHONE_NUMBER_ID: scope.phoneNumberId,
    WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID: scope.wabaId, WHATSAPP_ATTENTION_ACCESS_TOKEN: `fixture-${randomUUID()}`,
    WHATSAPP_GRAPH_API_VERSION: "v25.0", ...options.env };
  const requests = [], sends = [];
  const fetcher = async (url, init) => {
    const endpoint = new URL(url); requests.push(endpoint.pathname);
    assert.equal(endpoint.origin, "https://graph.facebook.com", "every provider response is simulated");
    if (endpoint.pathname.endsWith("/message_templates")) {
      if (options.beforeMetadata) await options.beforeMetadata(db);
      const name = endpoint.searchParams.get("name");
      return response({ data: [{ id: "123456789012345", name, language: "es", status: "APPROVED", parameter_format: "POSITIONAL",
        components: [{ type: "BODY", text: options.templateText || config.PRORROGA_INCUMPLIDA_TEMPLATE_BODY }] }] });
    }
    if (endpoint.pathname.endsWith("/phone_numbers")) return response({ data: [{ id: scope.phoneNumberId, display_phone_number: "+573124085562" }] });
    if (endpoint.pathname.endsWith("/messages")) {
      const payload = JSON.parse(init.body); messages++; sends.push(payload);
      if (options.post) return options.post(payload, messages);
      return response({ messaging_product: "whatsapp", contacts: [{ input: payload.to, wa_id: payload.to }], messages: [{ id: `wamid.test-${payload.biz_opaque_callback_data}` }] });
    }
    return response({ id: scope.phoneNumberId, display_phone_number: "+573124085562" });
  };
  const sendMeta = (input, options) => createWhatsAppAutomationMetaSender({ rateLimitGuard: unrestrictedMetaRateLimitFixture, ...options, database, env, fetcher, now: () => clock })(input);
  const service = () => createMoraExtensionComplianceWhatsAppService({ database, env, sendMeta, now: () => new Date(clock) });
  const notification = { status: "PENDING", name: "Cliente sintético", phone: "3001234567", breachedOn: "2026-12-03", enabledOn: "2027-01-02",
    restrictionDays: 30, createdAt: startedAt, sentAt: null, error: null, attempts: 0, operationKey: null, nextAttemptAt: startedAt, leaseToken: null, leaseUntil: null,
    ...options.notification };
  await db.query(`INSERT INTO "CreditMoraExtensionCompliance" VALUES($1::uuid,1,'CC:100000001',$2,'2026-12-03','2027-01-02',30,$3::jsonb)`,
    [id, options.state || "BREACHED", JSON.stringify(notification)]);
  const meta = createAttentionMetaStore(database, { scope, now: () => new Date(clock) });
  const raw = async () => (await db.query('SELECT notification FROM "CreditMoraExtensionCompliance"')).rows[0].notification;
  return { db, id, database, env, service, requests, sends, raw, now: () => new Date(clock), advance(ms) { clock += ms; }, setTime(at) { clock = Date.parse(at); },
    get messages() { return messages; }, statuses: events => meta.ingest({ scope, messages: [], statuses: events, ignored: 0 }) };
}

test("dos workers notifican una sola vez con el texto exacto y snapshots de los 30 días", async t => {
  const f = await fixture(t);
  const before = (await f.db.query('SELECT to_jsonb(c) AS c FROM "Credito" c')).rows[0].c;
  const reports = await Promise.all([f.service().run(), f.service().run()]);
  assert.equal(f.messages, 1); assert.equal(reports.reduce((sum, row) => sum + row.sent, 0), 1);
  assert.equal((await f.raw()).status, "SENT"); assert.equal((await f.raw()).attempts, 1);
  assert.deepEqual(f.sends[0].template.components[0].parameters.map(p => p.text), ["Cliente sintético", "30", "02/01/2027"]);
  assert.equal((await f.db.query('SELECT text FROM "AttentionMessage"')).rows[0].text,
    "Hola, Cliente sintético. Hemos identificado que no cumpliste con el compromiso de pago de tu última prórroga.\n\nPor este motivo, la posibilidad de solicitar nuevas prórrogas estará restringida durante 30 días, hasta el 02/01/2027.\n\nRecuerda que el cumplimiento de tus compromisos de pago te permite continuar disfrutando de nuestros beneficios.\n\nFINSER PAY.");
  assert.equal((await f.service().run()).selected, 0); assert.equal(f.messages, 1);
  assert.deepEqual((await f.db.query('SELECT to_jsonb(c) AS c FROM "Credito" c')).rows[0].c, before);
});

test("bloquea el contacto del crédito antes del cumplimiento y conserva el bloqueo hasta el POST", async t => {
  const order = [];
  const f = await fixture(t, {
    onQuery(sql) {
      if (sql.includes('SELECT estado,"clienteNombre","clienteTelefono" FROM "Credito"') && sql.includes("FOR UPDATE")) order.push("credito");
      if (sql.includes("SELECT pg_advisory_xact_lock(hashtextextended($1,3042026))")) order.push("cliente");
      if (sql.includes('SELECT * FROM "CreditMoraExtensionCompliance"') && sql.includes('WHERE "requestId"=$1::uuid FOR UPDATE')) order.push("cumplimiento");
    },
    post(body) {
      order.push("post");
      return response({ messaging_product: "whatsapp", contacts: [{ input: body.to, wa_id: body.to }],
        messages: [{ id: "wamid.current-contact" }] });
    },
  });
  assert.equal((await f.service().run()).sent, 1);
  assert.deepEqual(order, ["credito", "cliente", "cumplimiento", "post"]);
});

test("un rechazo definitivo reintenta con backoff y una nueva operación", async t => {
  const f = await fixture(t, { post: (body, attempt) => attempt === 1 ? response({ error: { code: 131026 } }, 400)
    : response({ messaging_product: "whatsapp", contacts: [{ input: body.to, wa_id: body.to }], messages: [{ id: "wamid.retry-success" }] }) });
  assert.equal((await f.service().run()).failed, 1); assert.equal((await f.service().run()).selected, 0);
  f.advance(120_000); assert.equal((await f.service().run()).sent, 1); assert.equal(f.messages, 2);
  assert.equal((await f.raw()).attempts, 2);
  const rows = (await f.db.query('SELECT "operationKey",status FROM "WhatsAppAutomationMetaOutbox" ORDER BY "operationKey"')).rows;
  assert.equal(rows.length, 2); assert.deepEqual(rows.map(row => row.status), ["failed", "accepted"]);
});

test("la notificación respeta los días configurados congelados al otorgar la prórroga", async t => {
  const f = await fixture(t, { notification: { restrictionDays: 7, enabledOn: "2026-12-10" } });
  await f.db.exec(`UPDATE "CreditMoraExtensionCompliance" SET "restrictionDays"=7,"enabledOn"='2026-12-10'`);
  assert.equal((await f.service().run()).sent, 1);
  assert.deepEqual(f.sends[0].template.components[0].parameters.map(p => p.text), ["Cliente sintético", "7", "10/12/2026"]);
});

test("la exclusión vigente de cobro cancela antes de reclamar o consultar Meta, sin alterar la restricción financiera", async t => {
  const f = await fixture(t, { env: { COLLECTION_CONTACT_EXCLUDED_DOCUMENTS: "100.000-001" } });
  const before = (await f.db.query('SELECT state,"enabledOn" FROM "CreditMoraExtensionCompliance"')).rows[0];
  assert.equal((await f.service().run()).selected, 0); assert.equal(f.messages, 0); assert.equal(f.requests.length, 0);
  const notification = await f.raw();
  assert.equal(notification.status, "CANCELLED"); assert.equal(notification.error, "COLLECTION_CONTACT_RESTRICTED");
  assert.equal(notification.attempts, 0); assert.equal(notification.operationKey, null);
  assert.deepEqual((await f.db.query('SELECT state,"enabledOn" FROM "CreditMoraExtensionCompliance"')).rows[0], before);
});

test("un opt-out del mismo cliente en otro crédito impide la nueva notificación", async t => {
  const f = await fixture(t), debtorKey = createHash("sha256").update("100000001").digest("hex");
  await f.db.query('INSERT INTO "CollectionVoiceAttempt"(id,"creditoId","debtorKey","optOut") VALUES($1::uuid,2,$2,TRUE)', [randomUUID(), debtorKey]);
  assert.equal((await f.service().run()).selected, 0); assert.equal(f.messages, 0); assert.equal(f.requests.length, 0);
  assert.equal((await f.raw()).error, "COLLECTION_CONTACT_RESTRICTED");
});

test("la restricción de contacto añadida durante preparación impide el POST final", async t => {
  let f;
  f = await fixture(t, { beforeMetadata: async () => { f.env.COLLECTION_CONTACT_EXCLUDED_DOCUMENTS = "100000001"; } });
  assert.equal((await f.service().run()).cancelled, 1); assert.equal(f.messages, 0);
  assert.equal((await f.raw()).status, "CANCELLED"); assert.equal((await f.raw()).error, "COLLECTION_CONTACT_RESTRICTED");
  assert.equal((await f.service().run()).selected, 0);
});

test("un opt-out registrado entre la lectura inicial y el POST también se revalida", async t => {
  const f = await fixture(t, { beforeMetadata: db => db.query(
    'INSERT INTO "CollectionVoiceAttempt"(id,"creditoId","debtorKey","optOut") VALUES($1::uuid,1,$2,TRUE)', [randomUUID(), "other-key"]) });
  assert.equal((await f.service().run()).cancelled, 1); assert.equal(f.messages, 0);
  assert.equal((await f.raw()).error, "COLLECTION_CONTACT_RESTRICTED");
});

test("sin libro de llamadas instalado conserva el envío de clientes no excluidos", async t => {
  const f = await fixture(t); await f.db.exec('DROP TABLE "CollectionVoiceAttempt"');
  assert.equal((await f.service().run()).sent, 1); assert.equal(f.messages, 1);
});

test("exclusión posterior a un resultado incierto cancela reenvíos conservando la operación para conciliación", async t => {
  const f = await fixture(t, { post: () => { throw new Error("simulated ACK loss"); } });
  assert.equal((await f.service().run()).pending, 1); const key = (await f.raw()).operationKey;
  f.env.COLLECTION_CONTACT_EXCLUDED_DOCUMENTS = "100000001"; f.advance(60_000);
  assert.equal((await f.service().run()).cancelled, 1); assert.equal(f.messages, 1);
  assert.equal((await f.raw()).status, "CANCELLED"); assert.equal((await f.raw()).operationKey, key);
  assert.equal((await f.service().run()).selected, 0); assert.equal(f.messages, 1);
});

test("una respuesta incierta conserva identidad y concilia webhook sin duplicar el POST", async t => {
  const f = await fixture(t, { post: () => { throw new Error("simulated ACK loss"); } });
  assert.equal((await f.service().run()).pending, 1); assert.equal(f.messages, 1);
  const key = (await f.raw()).operationKey;
  f.advance(60_000); assert.equal((await f.service().run()).pending, 1); assert.equal(f.messages, 1);
  assert.equal((await f.raw()).operationKey, key);
  const [outbox] = (await f.db.query('SELECT id FROM "WhatsAppAutomationMetaOutbox"')).rows;
  await f.statuses([{ id: "wamid.late-ack", recipient, timestamp: f.now().toISOString(), status: "delivered", errorCodes: [], requestId: outbox.id }]);
  f.advance(60_000); assert.equal((await f.service().run()).sent, 1); assert.equal(f.messages, 1);
  assert.equal((await f.raw()).status, "SENT");
});

for (const state of ["FULFILLED", "WAIVED"]) {
  test(`estado ${state} cancela intención pendiente y no notifica`, async t => {
    const f = await fixture(t, { state });
    assert.equal((await f.service().run()).cancelled, 1); assert.equal(f.messages, 0); assert.equal((await f.raw()).status, "CANCELLED");
  });
  test(`${state} concurrente después de reservar el outbox impide el POST final`, async t => {
    const f = await fixture(t, { beforeMetadata: db => db.query('UPDATE "CreditMoraExtensionCompliance" SET state=$1', [state]) });
    assert.equal((await f.service().run()).cancelled, 1); assert.equal(f.messages, 0);
    assert.equal((await f.raw()).error, "COMPLIANCE_RESTRICTION_INACTIVE");
  });
}

test("pago tardío no anula la notificación ni la restricción vigente", async t => {
  const f = await fixture(t); await f.db.exec(`UPDATE "Credito" SET estado='PAGADO'`);
  assert.equal((await f.service().run()).sent, 1); assert.equal(f.messages, 1);
  assert.equal((await f.db.query('SELECT state FROM "CreditMoraExtensionCompliance"')).rows[0].state, "BREACHED");
});

test("fin del período o contacto cambiado impiden notificar información obsoleta", async t => {
  const expired = await fixture(t); expired.advance(30 * 86_400_000);
  assert.equal((await expired.service().run()).cancelled, 1); assert.equal(expired.messages, 0);
  const changed = await fixture(t, { beforeMetadata: db => db.exec(`UPDATE "Credito" SET "clienteTelefono"='3009999999'`) });
  assert.equal((await changed.service().run()).failed, 1); assert.equal(changed.messages, 0);
  assert.equal((await changed.raw()).error, "EXTENSION_CONTACT_CHANGED");
});

test("aceptación persistida se concilia incluso después de levantar la restricción", async t => {
  const f = await fixture(t);
  assert.equal((await f.service().run()).sent, 1);
  await f.db.query(`UPDATE "CreditMoraExtensionCompliance" SET state='WAIVED',notification=notification||$1::jsonb`,
    [JSON.stringify({ status: "PENDING", nextAttemptAt: f.now().toISOString() })]);
  assert.equal((await f.service().run()).sent, 1); assert.equal(f.messages, 1); assert.equal((await f.raw()).status, "SENT");
});

test("sin configuración, nombre/teléfono válidos o plantilla exacta no sale ningún mensaje", async t => {
  const disabled = await fixture(t, { env: { WHATSAPP_ATTENTION_SEND_ENABLED: "false" } });
  assert.equal((await disabled.service().run()).configured, false); assert.equal(disabled.requests.length, 0);
  for (const notification of [{ name: "" }, { phone: "12345" }, { enabledOn: "2027-02-31" }]) {
    const invalid = await fixture(t, { notification });
    assert.equal((await invalid.service().run()).failed, 1); assert.equal(invalid.messages, 0);
  }
  const changed = await fixture(t, { templateText: config.PRORROGA_INCUMPLIDA_TEMPLATE_BODY.replace("{{2}} días", "90 días") });
  assert.equal((await changed.service().run()).failed, 1); assert.equal(changed.messages, 0);
  assert.equal((await changed.raw()).error, "TEMPLATE_CONTENT_CHANGED");
});

test("activar a las 22h difiere pendientes legacy hasta las próximas 10AM sin consumir intento", async t => {
  const f = await fixture(t, { instant: "2026-12-12T03:00:00.000Z" });
  assert.equal((await f.service().run()).selected, 0);
  assert.equal(f.requests.length, 0); assert.equal(f.messages, 0);
  const queued = await f.raw();
  assert.equal(queued.nextAttemptAt, "2026-12-12T15:00:00.000Z");
  assert.equal(queued.operationKey, null); assert.equal(queued.attempts, 0);
  f.setTime("2026-12-12T14:59:59.999Z"); assert.equal((await f.service().run()).selected, 0);
  f.setTime("2026-12-12T15:00:00.000Z"); assert.equal((await f.service().run()).sent, 1);
  assert.equal(f.messages, 1); assert.equal((await f.raw()).attempts, 1);
  assert.equal((await f.service().run()).selected, 0); assert.equal(f.messages, 1);
});

test("rechazo conocido al final de la ventana espera el siguiente día, conservando el backoff", async t => {
  const f = await fixture(t, { instant: "2026-12-03T15:59:30.000Z", post: (body, attempt) => attempt === 1
    ? response({ error: { code: 131026 } }, 400)
    : response({ messaging_product: "whatsapp", contacts: [{ input: body.to, wa_id: body.to }], messages: [{ id: "wamid.next-morning" }] }) });
  assert.equal((await f.service().run()).failed, 1);
  assert.equal((await f.raw()).nextAttemptAt, "2026-12-04T15:00:00.000Z");
  f.advance(120_000); assert.equal((await f.service().run()).selected, 0); assert.equal(f.messages, 1);
  f.setTime("2026-12-04T15:00:00.000Z"); assert.equal((await f.service().run()).sent, 1);
  assert.equal(f.messages, 2); assert.equal((await f.raw()).attempts, 2);
});

test("si la preparación termina después de las 11 el guard final no hace POST y agenda la mañana siguiente", async t => {
  let f, crossed = false;
  f = await fixture(t, { instant: "2026-12-03T15:59:50.000Z", beforeMetadata: () => { if (!crossed) { crossed = true; f.advance(11_000); } } });
  assert.equal((await f.service().run()).pending, 1); assert.equal(f.messages, 0);
  const deferred = await f.raw(); assert.equal(deferred.status, "PENDING"); assert.equal(deferred.operationKey, null);
  assert.equal(deferred.nextAttemptAt, "2026-12-04T15:00:00.000Z");
  assert.equal((await f.service().run()).selected, 0);
  f.setTime("2026-12-04T15:00:00.000Z"); assert.equal((await f.service().run()).sent, 1);
  assert.equal(f.messages, 1);
});

test("fuera de hora un incierto sólo consulta recibos y adopta el ACK tardío sin otro POST", async t => {
  const f = await fixture(t, { instant: "2026-12-03T15:59:50.000Z", post: () => { throw new Error("simulated ACK loss"); } });
  assert.equal((await f.service().run()).pending, 1);
  const key = (await f.raw()).operationKey, providerReads = f.requests.length;
  f.advance(60_000); assert.equal((await f.service().run()).pending, 1);
  assert.equal(f.messages, 1); assert.equal(f.requests.length, providerReads); assert.equal((await f.raw()).operationKey, key);
  const [outbox] = (await f.db.query('SELECT id FROM "WhatsAppAutomationMetaOutbox"')).rows;
  await f.statuses([{ id: "wamid.night-reconciliation", recipient, timestamp: f.now().toISOString(), status: "delivered", errorCodes: [], requestId: outbox.id }]);
  f.advance(60_000); assert.equal((await f.service().run()).sent, 1);
  assert.equal(f.messages, 1); assert.equal((await f.raw()).status, "SENT"); assert.equal((await f.raw()).attempts, 1);
});

test("un lease ajeno vigente se conserva de noche; expirado se difiere sin crear otra operación", async t => {
  const f = await fixture(t, { instant: "2026-12-12T03:00:00.000Z", notification: { leaseToken: "other-worker", leaseUntil: "2026-12-12T03:02:00.000Z" } });
  assert.equal((await f.service().run()).selected, 0); assert.equal((await f.raw()).leaseToken, "other-worker");
  f.advance(120_000); assert.equal((await f.service().run()).selected, 0);
  assert.equal((await f.raw()).nextAttemptAt, "2026-12-12T15:00:00.000Z");
  assert.equal((await f.raw()).attempts, 0); assert.equal(f.requests.length, 0);
});

test("cumplimiento conciliado mientras espera la mañana cancela el aviso sin contactar Meta", async t => {
  const f = await fixture(t, { instant: "2026-12-12T03:00:00.000Z" });
  await f.service().run(); await f.db.exec(`UPDATE "CreditMoraExtensionCompliance" SET state='FULFILLED'`);
  f.setTime("2026-12-12T15:00:00.000Z");
  assert.equal((await f.service().run()).cancelled, 1);
  assert.equal((await f.raw()).status, "CANCELLED"); assert.equal(f.messages, 0); assert.equal(f.requests.length, 0);
});
