import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createJiti } from "jiti";
import { PGlite } from "@electric-sql/pglite";
import { installAttentionPaymentReceiptSchema } from "../scripts/atencion-payment-receipt-schema.mjs";

const root = path.resolve(import.meta.dirname, "..");
const jiti = createJiti(import.meta.url, { alias: { "@": root, "server-only": path.join(root, "node_modules/next/dist/compiled/server-only/empty.js") } });
const { enqueueAttentionPaymentReceipt, createAttentionPaymentReceiptStore, applyAttentionPaymentReceiptDelivery } = await jiti.import("../lib/atencion-payment-receipt-storage.ts");
const { createAttentionPaymentReceiptRunner } = await jiti.import("../lib/atencion-payment-receipt-runtime.ts");
const { ATTENTION_PAYMENT_RECEIPT_CLOSE_TEXT } = await jiti.import("../lib/atencion-payment-receipt-core.ts");
const { AttentionMetaError } = await jiti.import("../lib/atencion-meta.ts");
const scope = { phoneNumberId: "10000000001", wabaId: "20000000001" }, contactId = "573000000001";

async function fixture(t, settings = {}) {
  const pg = new PGlite(); t.after(() => pg.close()); const conversationId = randomUUID();
  await pg.exec(`CREATE TABLE "AttentionConversation"(id uuid PRIMARY KEY,phone text,"linkedCreditId" int,version int DEFAULT 1,
      channel text DEFAULT 'whatsapp',"metaManaged" boolean DEFAULT TRUE,mode text DEFAULT 'ai',status text DEFAULT 'pending',
      "assigneeKey" text,"assigneeUserId" int,"assigneeSellerId" int,"lastContactAt" timestamptz,"closedAt" timestamptz,"updatedAt" timestamptz DEFAULT now());
    CREATE TABLE "AttentionMessage"(id uuid PRIMARY KEY,"conversationId" uuid,"externalId" text,direction text,text text,"sentAt" timestamptz,
      author text,"metaWamid" text,"metaPhoneNumberId" text,attachment jsonb,"deliveryStatus" text,"deliveryAt" timestamptz,
      UNIQUE("metaPhoneNumberId","metaWamid"));
    CREATE TABLE "AttentionMetaBinding"(id uuid,"conversationId" uuid,"phoneNumberId" text,"wabaId" text,"contactId" text);
    CREATE TABLE "AttentionMetaOutbox"(id uuid,"conversationId" uuid,status text);
    CREATE TABLE "AttentionAudit"(id bigserial PRIMARY KEY,"conversationId" uuid,"actorKind" text,"actorKey" text,action text,metadata jsonb);
    CREATE TABLE "AttentionMetaDelivery"(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),"phoneNumberId" text,"wabaId" text,wamid text,recipient text,status text,"eventAt" timestamptz,"requestId" uuid,
      UNIQUE("phoneNumberId",wamid,status,"eventAt"));
    CREATE TABLE "Credito"(id int PRIMARY KEY,folio text,"clienteNombre" text,"clienteDocumento" text,"clienteTipoDocumento" text DEFAULT 'CC',"clienteTelefono" text,
      estado text DEFAULT 'ACTIVO',"montoCredito" numeric DEFAULT 400,"valorCuota" numeric DEFAULT 100,"plazoMeses" int DEFAULT 4,"frecuenciaPago" text DEFAULT 'QUINCENAL',
      "fechaPrimerPago" timestamp DEFAULT '2026-12-02 12:00:00',"fechaProximoPago" timestamp,"pazYSalvoEmitidoAt" timestamp,"planCapitalVigente" jsonb);
    CREATE TABLE "CreditoAbono"(id int PRIMARY KEY,"creditoId" int,valor numeric DEFAULT 100,"fechaAbono" timestamp DEFAULT '2026-12-03 12:00:00',
      "createdAt" timestamp DEFAULT '2026-12-03 12:00:00',"metodoPago" text DEFAULT 'EFECTIVO',observacion text,estado text DEFAULT 'ACTIVO',
      "anuladoAt" timestamp,"fechaEfectivaPagoVerificada" boolean DEFAULT TRUE);
    INSERT INTO "Credito"(id,folio,"clienteNombre","clienteDocumento","clienteTelefono") VALUES(101,'SYN-101','Persona sintética','9000012345','3000000001');`);
  await pg.query('INSERT INTO "AttentionConversation"(id,phone) VALUES($1,$2)', [conversationId, "+" + contactId]);
  await pg.query('INSERT INTO "AttentionMetaBinding" VALUES($1,$2,$3,$4,$5)', [randomUUID(), conversationId, scope.phoneNumberId, scope.wabaId, contactId]);
  await installAttentionPaymentReceiptSchema({ query: (sql, values) => pg.query(sql, values) });
  if (settings.payments !== 0) for (let i = 0; i < (settings.payments ?? 1); i++) await pg.query('INSERT INTO "CreditoAbono"(id,"creditoId") VALUES($1,101)', [401 + i]);
  let clock = new Date("2026-12-03T17:00:00Z"), failAck = false, rollbackCallback = null, depth = 0;
  const queries = [], posts = [], uploads = [], renders = [];
  const adapt = connection => ({ $queryRawUnsafe: async (sql, ...values) => {
    queries.push(sql);
    if (failAck && sql.includes("SET status='ACCEPTED'")) { failAck = false; throw new Error("Synthetic ACK persistence failure"); }
    return (await connection.query(sql, values)).rows;
  } });
  const db = { ...adapt(pg), $transaction: async fn => {
    try { return await pg.transaction(async tx => { depth++; try { return await fn(adapt(tx)); } finally { depth--; } }); }
    catch (error) { if (rollbackCallback) { const callback = rollbackCallback; rollbackCallback = null; await callback(); } throw error; }
  } };
  const store = createAttentionPaymentReceiptStore(db, { now: () => clock });
  let unknown = settings.unknownKind, reject = settings.rejectKind;
  const send = async (kind, input, before) => {
    await before(); assert.ok(depth > 0, "The provider POST must remain inside the final financial transaction");
    posts.push({ ...input, kind });
    if (unknown === kind) { unknown = null; throw new Error("Synthetic uncertain provider response"); }
    if (reject === kind) { reject = null; throw new AttentionMetaError("META_HTTP_ERROR", "Synthetic provider rejection", 502, false); }
    return { providerMessageId: `wamid.receipt-${input.attemptId}`, recipient: input.recipient };
  };
  const adapter = { status: () => ({ canSend: true }), uploadMedia: async input => { uploads.push(input); await settings.afterUpload?.(pg); return { mediaId: "123456789012345" }; },
    sendMedia: (input, before) => send("RECEIPT", input, before), sendText: (input, before) => send("CLOSE", input, before) };
  const run = createAttentionPaymentReceiptRunner({ database: db, adapter, scope, now: () => clock,
    env: { ATENCION_PAYMENT_RECEIPT_AUTOMATION_ENABLED: settings.enabled === false ? "false" : "true" },
    render: async input => { renders.push(input); return Buffer.from("%PDF-synthetic-worker-test"); } });
  const button = async (suffix = "a", enabled = true) => db.$transaction(async tx => {
    const message = { id: `wamid.button-${suffix}`, from: contactId, phone: "+" + contactId, name: null, timestamp: "2026-12-03T16:00:00Z",
      type: "text", text: "YA REALICÉ EL PAGO", ...(enabled ? { paymentReceiptRequested: true } : {}) };
    const inserted = await tx.$queryRawUnsafe('INSERT INTO "AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt","metaWamid","metaPhoneNumberId") VALUES($1,$2,$3,\'inbound\',$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING id',
      randomUUID(), conversationId, `meta:${message.id}`, message.text, message.timestamp, message.id, scope.phoneNumberId);
    if (inserted.length) await tx.$queryRawUnsafe('UPDATE "AttentionConversation" SET version=version+1 WHERE id=$1 RETURNING id', conversationId);
    const created = await enqueueAttentionPaymentReceipt(tx, { conversationId, message, scope });
    // Match the fixture's frozen worker clock, rather than PGlite's wall clock.
    if (created) await tx.$queryRawUnsafe('UPDATE "AttentionPaymentReceiptJob" SET "nextAttemptAt"=$3 WHERE "phoneNumberId"=$1 AND "inboundWamid"=$2 RETURNING id', scope.phoneNumberId, message.id, clock);
    return created;
  });
  const jobs = () => pg.query('SELECT *,day::text FROM "AttentionPaymentReceiptJob" ORDER BY "inboundVersion"').then(r => r.rows);
  const outboxes = () => pg.query('SELECT * FROM "AttentionPaymentReceiptOutbox" ORDER BY "createdAt",id').then(r => r.rows);
  const chat = () => pg.query('SELECT * FROM "AttentionConversation"').then(r => r.rows[0]);
  const pump = async (times = 4) => { for (let i = 0; i < times; i++) await run({ limit: 2 }); };
  const delivery = async (outbox, status = "delivered", patch = {}) => db.$transaction(tx => applyAttentionPaymentReceiptDelivery(tx,
    { id: outbox.wamid || `wamid.receipt-${outbox.id}`, recipient: contactId, timestamp: clock.toISOString(), status, errorCodes: [], requestId: outbox.id, ...patch }, scope));
  const human = async (text = "Nueva respuesta del asesor") => {
    await pg.query('INSERT INTO "AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt",author) VALUES($1,$2,$3,\'outbound\',$4,$5,\'Asesor real\')',
      [randomUUID(), conversationId, randomUUID(), text, clock]);
    await pg.query('UPDATE "AttentionConversation" SET version=version+1 WHERE id=$1', [conversationId]);
  };
  return { pg, db, store, run, pump, button, jobs, outboxes, chat, delivery, human, posts, uploads, renders, queries,
    setClock: value => { clock = new Date(value); },
    ackFailureWithCallback: () => { failAck = true; rollbackCallback = async () => delivery((await outboxes())[0]); } };
}

test("receipt polling limits the oldest unmatched events after scoped, duplicate-safe matching without spilling", async t => {
  const f = await fixture(t, { payments: 2 });
  await f.button();
  await f.run();
  await f.run();
  const poll = f.queries.find(sql => sql.includes('"AttentionMetaDelivery"') && sql.includes('"AttentionPaymentReceiptOutbox"'));
  assert.ok(poll);
  const [a, b] = await f.outboxes();
  const scopeValues = [scope.phoneNumberId, scope.wabaId, contactId];
  const reference = `SELECT d.wamid AS id,d.recipient,d.status,d."eventAt" AS timestamp,d."requestId",d."phoneNumberId",d."wabaId"
    FROM "AttentionMetaDelivery" d JOIN "AttentionPaymentReceiptOutbox" o ON o."phoneNumberId"=d."phoneNumberId" AND o."wabaId"=d."wabaId"
      AND (o.wamid=d.wamid OR o.id=d."requestId")
    WHERE o."sendStartedAt" IS NOT NULL AND NOT EXISTS(SELECT 1 FROM "AttentionPaymentReceiptDelivery" e
      WHERE e."outboxId"=o.id AND e.status=d.status AND e."eventAt"=d."eventAt") ORDER BY d."eventAt",d.id LIMIT 50`;
  const compare = async count => {
    const expected = (await f.pg.query(reference)).rows;
    assert.equal(expected.length, count);
    assert.deepEqual((await f.pg.query(poll)).rows, expected);
  };
  await f.pg.query(`INSERT INTO "AttentionMetaDelivery"("phoneNumberId","wabaId",recipient,wamid,status,"eventAt","requestId") VALUES
    ($1,$2,$3,$4,'sent','2026-12-03T17:00Z',NULL),
    ($1,$2,$3,$4,'read','2026-12-03T17:00Z',$5),
    ($1,$2,$3,$4,'delivered','2026-12-03T17:01Z',$5),
    ($1,$2,$3,'wamid.recovered','delivered','2026-12-03T17:02Z',$6),
    ($1,$2,$3,$4,'delivered','2026-12-03T17:03Z',$6),
    ('other',$2,$3,$4,'read','2026-12-03T17:04Z',$5),
    ($1,'other',$3,$4,'read','2026-12-03T17:05Z',$5)`, [...scopeValues, a.wamid, a.id, b.id]);
  await f.pg.query('UPDATE "AttentionPaymentReceiptOutbox" SET wamid=NULL WHERE id=$1', [b.id]);
  await f.pg.query(`INSERT INTO "AttentionPaymentReceiptDelivery" VALUES ($1,'sent','2026-12-03T17:00Z')`, [a.id]);
  // An ambiguous event retains both candidates for the existing rejection check.
  await compare(5);
  await f.pg.query('UPDATE "AttentionPaymentReceiptOutbox" SET "sendStartedAt"=NULL WHERE id=$1', [b.id]);
  await compare(3);

  await f.pg.query(`INSERT INTO "AttentionMetaDelivery"("phoneNumberId","wabaId",recipient,wamid,status,"eventAt","requestId")
    SELECT $1,$2,$3,CASE WHEN n<=60 THEN $4 ELSE 'wamid.' || repeat('x',64) || n END,'sent',
      '2026-12-04'::timestamptz + n * interval '1 second',NULL FROM generate_series(1,15000) n`, [...scopeValues, a.wamid]);
  await f.pg.exec(`ANALYZE "AttentionMetaDelivery"; ANALYZE "AttentionPaymentReceiptOutbox"; SET work_mem='256kB'`);
  await compare(50);
  const plan = (await f.pg.query("EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON) " + poll)).rows[0]["QUERY PLAN"][0].Plan;
  assert.equal(plan["Temp Written Blocks"], 0);
  assert.equal(f.posts.length, 2);
});

test("all official PDFs are accepted before the exact closure text, and only then is the chat closed", async t => {
  const f = await fixture(t, { payments: 2 }); await f.button();
  await f.run(); assert.equal(f.posts.length, 1); assert.equal((await f.chat()).status, "pending");
  await f.run(); assert.equal(f.posts.length, 2); assert.equal((await f.chat()).status, "pending");
  await f.run(); assert.equal(f.posts[2].text, ATTENTION_PAYMENT_RECEIPT_CLOSE_TEXT); assert.equal((await f.chat()).status, "pending");
  await f.run(); assert.equal((await f.chat()).status, "closed"); await f.pump(); assert.equal(f.posts.length, 3);
  assert.deepEqual(f.renders.map(r => r.receiptNumber), ["RP-SYN-101-401", "RP-SYN-101-402"]);
  const messages = (await f.pg.query('SELECT * FROM "AttentionMessage" WHERE direction=\'outbound\'')).rows;
  assert.equal(messages.length, 3); assert.equal(messages.filter(m => m.attachment?.kind === "document").length, 2);
  assert.ok(messages.every(m => m.author === "Sistema FINSER PAY"));
  assert.equal((await f.pg.query('SELECT count(*)::int n FROM "CreditoAbono" WHERE estado=\'ACTIVO\'')).rows[0].n, 2);
});

test("same-WAMID replay and two distinct same-second button clicks never duplicate the receipt or closure", async t => {
  const f = await fixture(t); assert.equal(await f.button("a"), true); assert.equal(await f.button("a"), false); await f.button("b");
  await f.pump(6); assert.equal(f.posts.length, 2); assert.equal((await f.chat()).status, "closed");
  assert.equal((await f.jobs()).filter(j => j.status === "COMPLETED").length, 1);
  const second = await fixture(t); await second.button("plain", false); await second.pump(); assert.equal(second.posts.length, 0); assert.equal((await second.jobs()).length, 0);
});

test("missing current payment and ambiguous identity leave the chat open with no fabricated receipt", async t => {
  const empty = await fixture(t, { payments: 0 }); await empty.button(); await empty.pump(); assert.equal(empty.posts.length, 0); assert.equal((await empty.chat()).status, "pending");
  const ambiguous = await fixture(t); await ambiguous.pg.exec(`INSERT INTO "Credito"(id,folio,"clienteNombre","clienteDocumento","clienteTelefono") VALUES(102,'SYN-102','Otra persona sintética','9000099999','3000000001')`);
  await ambiguous.button(); await ambiguous.pump(); assert.equal(ambiguous.posts.length, 0); assert.equal((await ambiguous.jobs())[0].reason, "AMBIGUOUS_IDENTITY");
});

test("an annulment after rendering but before the provider POST cancels without sending or closing", async t => {
  const f = await fixture(t, { afterUpload: pg => pg.exec('UPDATE "CreditoAbono" SET estado=\'ANULADO\'') });
  await f.button(); await f.pump(); assert.equal(f.posts.length, 0); assert.equal((await f.chat()).status, "pending"); assert.equal((await f.jobs())[0].status, "BLOCKED");
});

test("unknown PDF is never blindly repeated and a signed delivery resumes the remaining text and closure", async t => {
  const f = await fixture(t, { unknownKind: "RECEIPT" }); await f.button(); await f.pump();
  assert.equal(f.posts.length, 1); assert.equal((await f.jobs())[0].status, "UNKNOWN"); assert.equal((await f.chat()).status, "pending");
  await f.delivery((await f.outboxes())[0]); await f.pump(); assert.equal(f.posts.length, 2); assert.equal((await f.chat()).status, "closed");
  assert.equal(f.posts.filter(p => p.kind === "RECEIPT").length, 1);
});

test("unknown closure text remains open and is never resent until its delivery receipt resolves the outcome", async t => {
  const f = await fixture(t, { unknownKind: "CLOSE" }); await f.button(); await f.pump();
  assert.equal(f.posts.length, 2); assert.equal((await f.chat()).status, "pending");
  const close = (await f.outboxes()).find(o => o.kind === "CLOSE"); await f.delivery(close); await f.pump();
  assert.equal(f.posts.length, 2); assert.equal((await f.chat()).status, "closed");
});

test("new same-second inbound and a human's queued answer prevent automatic case closure", async t => {
  for (const kind of ["inbound", "queued"]) {
    const f = await fixture(t); await f.button(); await f.run();
    if (kind === "inbound") {
      await f.pg.query('INSERT INTO "AttentionMessage"(id,"conversationId",direction,text,"sentAt","metaWamid","metaPhoneNumberId") VALUES($1,$2,\'inbound\',\'Tengo otra consulta\',\'2026-12-03T16:00:00Z\',\'wamid.new-question\',$3)', [randomUUID(), (await f.chat()).id, scope.phoneNumberId]);
    } else await f.pg.query('INSERT INTO "AttentionMetaOutbox" VALUES($1,$2,\'queued\')', [randomUUID(), (await f.chat()).id]);
    await f.pump(); assert.equal(f.posts.length, 1); assert.equal((await f.chat()).status, "pending");
  }
});

test("a late ACK cannot absorb an intervening analyst response and close the chat", async t => {
  const f = await fixture(t, { unknownKind: "RECEIPT" }); await f.button(); await f.run();
  const previous = (await f.jobs())[0].expectedVersion; await f.human();
  await f.delivery((await f.outboxes())[0]); assert.equal((await f.jobs())[0].expectedVersion, previous);
  await f.pump(); assert.equal(f.posts.length, 1); assert.equal((await f.chat()).status, "pending");
});

test("a delivery racing ahead of ACK-error cleanup preserves the confirmed outcome instead of stranding UNKNOWN", async t => {
  const f = await fixture(t); await f.button(); f.ackFailureWithCallback(); await f.run();
  assert.equal((await f.outboxes())[0].status, "DELIVERED"); assert.equal((await f.jobs())[0].status, "PENDING");
  await f.pump(); assert.equal(f.posts.length, 2); assert.equal((await f.chat()).status, "closed");
});

test("definitive provider rejection is failed, and late delivery failure reopens only an untouched automation closure", async t => {
  const rejected = await fixture(t, { rejectKind: "RECEIPT" }); await rejected.button(); await rejected.pump();
  assert.equal((await rejected.outboxes())[0].status, "FAILED"); assert.equal((await rejected.chat()).status, "pending");
  const f = await fixture(t); await f.button(); await f.pump(); assert.equal((await f.chat()).status, "closed");
  await f.delivery((await f.outboxes())[0], "failed"); assert.equal((await f.chat()).status, "pending");
  const owned = await fixture(t); await owned.button(); await owned.pump();
  await owned.pg.exec('UPDATE "AttentionConversation" SET version=version+1'); await owned.delivery((await owned.outboxes())[0], "failed");
  assert.equal((await owned.chat()).status, "closed", "A subsequent human state cannot be overwritten");
  const separate = await fixture(t); await separate.button(); await separate.pump(); const oldReceipt = (await separate.outboxes()).find(o => o.kind === "RECEIPT");
  await separate.pg.exec(`UPDATE "CreditoAbono" SET estado='ANULADO'; INSERT INTO "CreditoAbono"(id,"creditoId") VALUES(402,101);
    UPDATE "AttentionConversation" SET status='pending',"closedAt"=NULL,version=version+1`);
  await separate.button("new-payment"); await separate.pump(); assert.equal((await separate.chat()).status, "closed");
  await separate.delivery(oldReceipt, "failed");
  assert.equal((await separate.chat()).status, "closed", "An old receipt cannot reopen a later case for different payments");
});

test("disabled worker, midnight and concurrent runners do not create duplicate or stale sends", async t => {
  const disabled = await fixture(t, { enabled: false }); await disabled.button(); await disabled.pump(); assert.equal(disabled.posts.length, 0);
  const stale = await fixture(t); await stale.button(); stale.setClock("2026-12-04T05:00:00Z"); await stale.pump(); assert.equal(stale.posts.length, 0);
  const f = await fixture(t); await f.button(); await Promise.all([f.run(), f.run()]); await f.pump();
  assert.equal(f.posts.length, 2); assert.equal((await f.chat()).status, "closed");
});

test("expired leases preserve uncertain send history, while a never-started preparation may be safely reclaimed", async t => {
  const f = await fixture(t); await f.button(); const [claim] = await f.store.claim(); await f.store.stage(claim);
  f.setClock("2026-12-03T17:03:00Z"); await f.pump(); assert.equal(f.posts.length, 2);
  const pending = await fixture(t); await pending.button(); const [leased] = await pending.store.claim(); const staged = await pending.store.stage(leased);
  await pending.store.begin(leased, staged.outbox.id, { mediaId: "123456789012345", attachment: { kind: "document", fileName: "recibo.pdf" } });
  pending.setClock("2026-12-03T17:03:00Z"); await pending.pump(); assert.equal(pending.posts.length, 0);
  assert.equal((await pending.jobs())[0].status, "UNKNOWN");
  assert.ok(pending.queries.some(sql => /AttentionConversation[\s\S]*FOR UPDATE SKIP LOCKED/.test(sql)), "Recovery takes the conversation first without waiting on an active sender");
});

test("stored native delivery evidence reconciles an UNKNOWN through a verified alias without another PDF or duplicate evidence", async t => {
  const f = await fixture(t, { unknownKind: "RECEIPT" }); await f.button(); await f.run(); const outbox = (await f.outboxes())[0];
  await f.pg.query('INSERT INTO "AttentionMetaBinding" VALUES($1,$2,$3,$4,\'CO.synthetic-alias\')', [randomUUID(), (await f.chat()).id, scope.phoneNumberId, scope.wabaId]);
  await f.pg.query('INSERT INTO "AttentionMetaDelivery"("phoneNumberId","wabaId",wamid,recipient,status,"eventAt","requestId") VALUES($1,$2,$3,\'CO.synthetic-alias\',\'delivered\',\'2026-12-03T17:00:00Z\',$4)',
    [scope.phoneNumberId, scope.wabaId, `wamid.receipt-${outbox.id}`, outbox.id]);
  await f.pump(); assert.equal(f.posts.length, 2); assert.equal((await f.chat()).status, "closed");
  assert.equal((await f.pg.query('SELECT count(*)::int n FROM "AttentionPaymentReceiptDelivery"')).rows[0].n, 1);
  await installAttentionPaymentReceiptSchema({ query: (sql, values) => f.pg.query(sql, values) });
  await f.pump(); assert.equal(f.posts.length, 2); assert.equal((await f.jobs())[0].status, "COMPLETED");
});
