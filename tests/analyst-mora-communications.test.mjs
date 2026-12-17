import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";
import { PGlite } from "@electric-sql/pglite";
import { loadReissueModule } from "./credit-approval-reissue-fixture.mjs";
import { analystMoraSchemaStatements } from "../scripts/analyst-mora-schema.mjs";
import { creditDueReminderSchemaStatements } from "../scripts/credit-due-reminders-schema.mjs";
import { automationProtectionFixture } from "./whatsapp-automation-protection-fixture.mjs";
import { installCreditReminderOptOutSchema } from "../scripts/credit-reminder-opt-out-schema.mjs";

const jiti = createJiti(import.meta.url, { alias: { "@": new URL("../", import.meta.url).pathname.replace(/^\/(.:\/)/, "$1") } });
const reminderPolicy = await jiti.import("../lib/credit-due-reminder-policy.ts");
const datePolicy = await jiti.import("../lib/colombia-date.ts");
const collectionPolicy = await jiti.import("../lib/collection-voice-policy.ts");
const automation = await jiti.import("../lib/whatsapp-automation-provider.ts");
const automationConfig = await jiti.import("../lib/whatsapp-automation-meta-config.ts");
const reminderOptOut = loadReissueModule("lib/credit-reminder-opt-out.ts", { "./whatsapp-automation-meta-config": automationConfig });
const restriction = loadReissueModule("lib/collection-contact-restriction.ts");
const normalize = value => typeof value === "string" && /^(?:57)?3\d{9}$/.test(value) ? value.length === 10 ? "57" + value : value : null;
class BusinessError extends Error { constructor(code, message, status = 400) { super(message); this.code = code; this.status = status; } }
const key = "00000000-0000-4000-8000-000000000081";
const actor = { id: 51, nombre: "Analista sintético", centralAdmin: false };
const environment = {
  DAPTA_RECORDATORIO_1_DIA_ENABLED: "true", DAPTA_RECORDATORIO_1_DIA_WEBHOOK_URL: "https://api.dapta.ai/api/test-reminder-only",
  DAPTA_COBRANZA_ENABLED: "true", DAPTA_COBRANZA_LIVE_READY: "true", FINSERPAY_COBRANZA_API_TOKEN: "synthetic-test-secret-with-32-characters",
  FINSERPAY_COBRANZA_AGENT_ID: "synthetic-agent", FINSERPAY_COBRANZA_ACTOR_ID: "51", DAPTA_COBRANZA_CALL_WEBHOOK_URL: "https://api.dapta.ai/api/test-call-only",
};
async function fixture(t, options = {}) {
  const db = new PGlite(); t.after(() => db.close());
  await db.exec(`CREATE TABLE "Credito" ("id" INTEGER PRIMARY KEY,"clienteDocumento" TEXT,"data" JSONB NOT NULL);
    CREATE TABLE "Usuario" ("id" INTEGER PRIMARY KEY);
    INSERT INTO "Usuario" VALUES (51);
    CREATE TABLE "CollectionVoiceAttempt" ("id" uuid PRIMARY KEY,"creditoId" integer,"debtorKey" text,"status" text,"providerCallId" text,"optOut" boolean DEFAULT false,"contactedAt" timestamptz,"outcome" jsonb,"managementId" uuid);
    CREATE TABLE "CreditOverdueDataAttempt" ("creditoId" integer,"status" text,"claimedAt" timestamptz);
    CREATE TABLE "CreditWelcomeVoiceEvent" ("creditoId" integer,"status" text,"identityVerifiedAt" timestamptz);`);
  for (const sql of analystMoraSchemaStatements()) await db.exec(sql);
  for (const sql of creditDueReminderSchemaStatements) await db.exec(sql);
  await installCreditReminderOptOutSchema({query:(sql,args=[])=>db.query(sql,args)});
  const initial = { id: 81, clienteNombre: "CLIENTE SINTETICO", clienteDocumento: "100000081", clienteTelefono: "3001234567", folio: "TEST-81", estado: "INSCRITO",
    montoCredito: 300, valorCuota: 100, plazoMeses: 3, frecuenciaPago: "MENSUAL", fechaPrimerPago: "2026-10-14", fechaProximoPago: "2026-10-14", abonos: [], ...options.credit };
  for (const credit of [initial, { ...initial, id: 82, clienteDocumento: "100000082", clienteTelefono: "3007654321", folio: "TEST-82" }])
    await db.query(`INSERT INTO "Credito" VALUES($1,$2,$3::jsonb)`, [credit.id, credit.clienteDocumento, JSON.stringify(credit)]);
  let clock = new Date("2026-10-13T17:30:00Z"), active = true, extensionReads = 0;
  const sends = [], calls = [], assertions = [];
  function adapter(connection) {
    return {
      $queryRawUnsafe: async (sql, ...values) => (await connection.query(sql, values)).rows,
      $executeRawUnsafe: async (sql, ...values) => (await connection.query(sql, values)).affectedRows,
      credito: { findUnique: async ({ where }) => (await connection.query(`SELECT "data" FROM "Credito" WHERE "id"=$1`, [where.id])).rows[0]?.data || null },
    };
  }
  let transactions = 0, transactionDepth = 0;
  const database = { ...adapter(db), $transaction: async work => {
    transactions++;
    if (options.revokeAtTransaction === transactions) active = false;
    return db.transaction(async tx => {
      transactionDepth++;
      try { return await work(adapter(tx)); } finally { transactionDepth--; }
    });
  } };
  const transport = loadReissueModule("lib/credit-due-reminders.ts", {
    "@/lib/prisma": { default: database }, "@/lib/colombia-date": datePolicy,
    "@/lib/dapta-welcome": { normalizeColombianMobile: normalize }, "@/lib/credit-due-reminder-policy": reminderPolicy,
    "@/lib/whatsapp-automation-provider": automation,
    "@/lib/mora-message-protection": automationProtectionFixture(database),
    "@/lib/collection-contact-restriction": restriction,
    "@/lib/credit-reminder-opt-out": reminderOptOut,
    "@/lib/collection-message-pause-eligibility": {
      isCollectionMessagePaused: options.messagePause ?? (async () => false),
      COLLECTION_MESSAGE_PAUSE_REASON: "Pausa de mensajes de cobro hasta cinco días de mora.",
    },
  }, { AbortSignal, fetch: () => assert.fail("No real network in tests") });
  const modules = {
    "@/lib/prisma": { default: database },
    "@/lib/analyst-mora-access": { assertMoraActor: async (_db, candidate) => { assertions.push(candidate.id); if (!active) throw new BusinessError("FORBIDDEN", "Permiso revocado", 403); return candidate; } },
    "@/lib/analyst-mora-credit": { moraCreditSelect: {} },
    "@/lib/analyst-mora-management": { getCreditManagement: async id => {
      const credit = await database.credito.findUnique({ where: { id } });
      if (!credit) throw new BusinessError("CREDIT_NOT_FOUND", "No encontrado", 404);
      return { credit: { ...credit, numeroCreditoVisible: credit.folio,
        estadoCartera: credit.pazYSalvoEmitidoAt ? "PAGADO" : credit.estado === "ANULADO" ? "ANULADO" : options.overdue ? "EN_MORA" : "AL_DIA",
        enMora: options.overdue === true, prorrogaActiva: options.extension ? { id: "extension" } : null }, history: [] };
    } },
    "@/lib/analyst-mora-schema": { ensureAnalystMoraSchema: async () => {} },
    "@/lib/analyst-mora-extension": { readActiveMoraExtensions: async ids => {
      extensionReads++; return new Map(options.extensionAtRead && extensionReads >= options.extensionAtRead ? ids.map(id => [id, { id: "extension" }]) : []);
    } },
    "@/lib/credit-approval-errors": { CreditApprovalError: BusinessError },
    "@/lib/dapta-welcome": { normalizeColombianMobile: normalize },
    "@/lib/credit-due-reminder-policy": reminderPolicy,
    "@/lib/credit-due-reminders": transport,
    "@/lib/collection-message-pause-eligibility": {
      isCollectionMessagePaused: options.messagePause ?? (async () => false),
      COLLECTION_MESSAGE_PAUSE_REASON: "Pausa de mensajes de cobro hasta cinco días de mora.",
    },
    "@/lib/collection-contact-restriction": restriction,
    "@/lib/credit-reminder-opt-out": reminderOptOut,
    "@/lib/collection-voice-policy": collectionPolicy,
    "@/lib/collection-voice-runtime": { ensureCollectionVoiceSchema: async () => {}, runCollectionVoice: async input => {
      calls.push(input); await input.beforeDispatch();
      await db.query(`INSERT INTO "CollectionVoiceAttempt"("id","creditoId","status","providerCallId") VALUES($1,$2,'ACCEPTED','synthetic-provider-call')`, [input.requestId, input.creditId]);
      return { accepted: 1 };
    } },
  };
  const loaded = loadReissueModule("lib/credit-collection-communications.ts", modules, { AbortSignal, fetch: () => assert.fail("No real network in tests") });
  const runtimeEnv = { ...environment, ...options.env };
  const service = loaded.createCreditCommunicationService({ database, env: runtimeEnv, sendMeta: options.sendMeta, now: () => new Date(clock), schema: async () => {}, fetcher: async (url, init) => {
    sends.push({ url: String(url), body: JSON.parse(init.body), assertions: assertions.length });
    if (options.networkError) throw new Error("private transport detail must not leak");
    return new Response(options.rawResponse ?? JSON.stringify(options.providerResponse ?? { ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  } });
  return { db, service, loaded, sends, calls, assertions, env: runtimeEnv, inTransaction: () => transactionDepth > 0, setClock: value => { clock = new Date(value); },
    recordOptOut: () => database.$transaction(tx=>reminderOptOut.recordCreditReminderOptOut(tx,{source:"META",sourceMessageId:"wamid.synthetic-refusal",phone:"573001234567",messageAt:"2026-10-13T17:00:00Z"})),
    update: (id, values) => db.query(`UPDATE "Credito" SET "data"="data"||$2::jsonb WHERE "id"=$1`, [id, JSON.stringify(values)]),
    rows: () => db.query(`SELECT * FROM "CreditCollectionCommunicationEvent" ORDER BY "createdAt","id"`) };
}
const input = (overrides = {}) => ({ action: "REMINDER", expectedPhone: "573001234567", idempotencyKey: key, ...overrides });

test("la pausa de mensajes bloquea REMINDER y conserva CALL cuando existe mora",async t=>{
  const f=await fixture(t,{overdue:true,messagePause:async()=>true});
  const state=await f.service.state(81);
  assert.equal(state.capabilities.reminder.available,false);
  assert.match(state.capabilities.reminder.reason,/pausa/i);
  assert.equal(state.capabilities.whatsappHref,null);
  assert.equal(state.capabilities.call.available,true);
  await assert.rejects(f.service.dispatch(81,input(),actor),{code:"COLLECTION_MESSAGE_PAUSED",status:409});
  await f.service.dispatch(81,input({action:"CALL"}),actor);
  assert.equal(f.sends.length,0);assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].creditId,81);
});
const nativeEnvironment = { WHATSAPP_AUTOMATIONS_PROVIDER: "meta", WHATSAPP_ATTENTION_SEND_ENABLED: "true",
  WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED: "true", WHATSAPP_GRAPH_API_VERSION: "v25.0",
  WHATSAPP_ATTENTION_PHONE_NUMBER_ID: "1162059967000416", WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID: "2148284059050848",
  WHATSAPP_ATTENTION_ACCESS_TOKEN: "synthetic-not-a-real-token", DAPTA_RECORDATORIO_1_DIA_WEBHOOK_URL: "" };

test("la baja permanente de recordatorios se revalida antes de reservar y conserva la llamada de cobranza",async t=>{
  const f=await fixture(t,{overdue:true});await f.recordOptOut();
  const state=await f.service.state(81);
  assert.equal(state.capabilities.reminder.available,false);assert.match(state.capabilities.reminder.reason,/no recibir recordatorios/);
  assert.equal(state.capabilities.call.available,true);
  assert.equal((await f.service.state(82)).capabilities.reminder.available,true);
  await assert.rejects(f.service.dispatch(81,input(),actor),{code:"CREDIT_REMINDER_OPTED_OUT",status:409});
  assert.equal((await f.rows()).rows.length,0);assert.equal(f.sends.length,0);
  await f.service.dispatch(81,input({action:"CALL"}),actor);
  assert.equal(f.calls.length,1);assert.equal(f.calls[0].creditId,81);
  assert.equal((await f.db.query('SELECT count(*)::int n FROM "CreditDueReminder"')).rows[0].n,0);
});

test("la baja recibida después de reservar bloquea el POST manual y libera sólo la cuota conocida sin envío",async t=>{
  let f,posts=0;
  f=await fixture(t,{env:nativeEnvironment,sendMeta:async(_request,options)=>{
    await f.recordOptOut();
    await options.withSendGuard(async()=>{posts++;});
    return{status:"accepted",code:"META_ACCEPTED",providerMessageId:"wamid.must-not-send"};
  }});
  const result=await f.service.dispatch(81,input(),actor);
  assert.equal(posts,0);assert.equal(f.sends.length,0);
  assert.equal(result.state.history[0].status,"SKIPPED");assert.match(result.state.history[0].message,/no recibir recordatorios/);
  assert.equal((await f.db.query('SELECT count(*)::int n FROM "CreditDueReminder"')).rows[0].n,0);
  await f.service.dispatch(81,input(),actor);assert.equal(posts,0,"replaying the same request never resends");
});

test("contact restriction hides manual contact links and rejects both collection actions before booking", async t => {
  const f = await fixture(t, { overdue: true, env: { COLLECTION_CONTACT_EXCLUDED_DOCUMENTS: "100.000.081" } });
  const state = await f.service.state(81);
  assert.equal(state.capabilities.contactRestricted, true);
  assert.equal(state.capabilities.phone, null);
  assert.equal(state.capabilities.whatsappHref, null);
  assert.equal(state.capabilities.reminder.available, false);
  assert.equal(state.capabilities.call.available, false);
  assert.match(state.capabilities.call.reason, /restringidos/);
  for (const action of ["REMINDER", "CALL"]) await assert.rejects(f.service.dispatch(81, input({ action }), actor), { code: "COLLECTION_CONTACT_RESTRICTED", status: 409 });
  assert.equal(f.sends.length, 0); assert.equal(f.calls.length, 0);
  assert.equal((await f.rows()).rows.length, 0);
  assert.equal((await f.service.state(82)).capabilities.contactRestricted, false);
  const other = await f.service.dispatch(82, input({ expectedPhone: "573007654321" }), actor);
  assert.equal(other.state.history[0].status, "ACCEPTED");
  assert.equal(f.sends.length, 1);
});

test("a previously enabled contact button cannot bypass a newly activated document restriction", async t => {
  const f = await fixture(t);
  assert.equal((await f.service.state(81)).capabilities.reminder.available, true);
  f.env.COLLECTION_CONTACT_EXCLUDED_DOCUMENTS = "100000081";
  await assert.rejects(f.service.dispatch(81, input(), actor), { code: "COLLECTION_CONTACT_RESTRICTED" });
  assert.equal(f.sends.length, 0); assert.equal((await f.rows()).rows.length, 0);
});

test("pausa activada después de reservar el recordatorio manual impide el POST y libera sólo la reserva sin envío",async t=>{
  let paused=false,posts=0;
  const f=await fixture(t,{env:nativeEnvironment,messagePause:async()=>paused,sendMeta:async(_request,options)=>{
    paused=true;await options.withSendGuard(async()=>{posts++;});
    return {status:"accepted",code:"META_ACCEPTED",providerMessageId:"wamid.never-sent"};
  }});
  const result=await f.service.dispatch(81,input(),actor);
  assert.equal(posts,0);assert.equal(f.sends.length,0);
  assert.equal(result.state.history[0].status,"SKIPPED");assert.match(result.state.history[0].message,/pausa/i);
  assert.equal((await f.db.query('SELECT count(*)::int n FROM "CreditDueReminder"')).rows[0].n,0);
});

test("native reminder rechecks contact restriction at final HTTP guard and releases only its unsent claim", async t => {
  let f, posts = 0;
  f = await fixture(t, { env: nativeEnvironment, sendMeta: async (_request, options) => {
    f.env.COLLECTION_CONTACT_EXCLUDED_DOCUMENTS = "100000081";
    await options.withSendGuard(async () => { posts++; });
    return { status: "accepted", code: "META_ACCEPTED", providerMessageId: "wamid.never-sent" };
  } });
  const result = await f.service.dispatch(81, input(), actor);
  assert.equal(posts, 0); assert.equal(f.sends.length, 0);
  assert.equal(result.state.history[0].status, "SKIPPED");
  assert.match(result.state.history[0].message, /restringidos/);
  assert.equal((await f.db.query('SELECT count(*)::int n FROM "CreditDueReminder"')).rows[0].n, 0);
});

test("selected-credit native reminder keeps the same ledger and guards only HTTP under finance locks", async t => {
  const native = []; let f;
  f = await fixture(t, { env: nativeEnvironment, sendMeta: async (request, options) => {
    assert.equal(f.inTransaction(), false);
    await options.withSendGuard(async () => { assert.equal(f.inTransaction(), true); native.push(request); });
    return { status: "accepted", code: "META_ACCEPTED", providerMessageId: "wamid.synthetic-selected" };
  } });
  const response = await f.service.dispatch(81, input(), actor);
  assert.equal(response.state.history[0].status, "ACCEPTED");
  assert.match(response.state.history[0].message, /Meta aceptó/);
  assert.equal(native.length, 1); assert.equal(native[0].template, "1_dia_falta");
  assert.equal(native[0].phone, input().expectedPhone); assert.match(native[0].operationKey, /^reminder:/);
  assert.equal(f.sends.length, 0); assert.equal(f.calls.length, 0);
  await f.service.dispatch(81, input(), actor); assert.equal(native.length, 1);
});

test("selected-credit native guard stops a prórroga approved after the claim", async t => {
  let posts = 0;
  const f = await fixture(t, { env: nativeEnvironment, extensionAtRead: 2, sendMeta: async (_request, options) => {
    try { await options.withSendGuard(async () => { posts++; }); return { status: "accepted", code: "META_ACCEPTED" }; }
    catch { return { status: "failed", code: "REVALIDATION_FAILED" }; }
  } });
  await f.service.dispatch(81, input(), actor); assert.equal(posts, 0); assert.equal(f.sends.length, 0);
});

test("Abrir WhatsApp consulta el número vigente al pulsar y protege el acceso al destino", async t => {
  const f = await fixture(t);
  const http = loadReissueModule("lib/credit-approval-http.ts", {
    "next/server": { NextResponse: Response },
    "@/lib/auth": {},
    "@/lib/roles": {},
    "@/lib/approval-shared-session": {},
    "@/lib/credit-approval-actor": { ApprovalActorAccessError: BusinessError, ApprovalActorCreditAccessError: BusinessError },
    "@/lib/credit-approval": { CreditApprovalError: BusinessError },
  });
  let authorized = true;
  let reads = 0;
  const { GET } = loadReissueModule("app/api/aprobaciones/gestion-cartera/[id]/comunicaciones/route.ts", {
    "@/lib/analyst-mora-access": { getMoraActor: async () => {
      if (!authorized) throw new BusinessError("FORBIDDEN", "Sin acceso", 403);
      return actor;
    } },
    "@/lib/credit-approval-http": http,
    "@/lib/credit-collection-communications": { getCreditCommunicationState: id => {
      reads++;
      return f.service.state(id);
    } },
  });
  const baseUrl = "https://finser.test/api/aprobaciones/gestion-cartera/81/comunicaciones";
  const context = { params: Promise.resolve({ id: "81" }) };
  const before = await GET(new Request(baseUrl), context);
  assert.equal(new URL((await before.json()).capabilities.whatsappHref).pathname, "/573001234567");

  await f.update(81, { clienteTelefono: "3011234567" });
  const link = baseUrl + "?open=whatsapp&phone=573001234567";
  const opened = await GET(new Request(link, { headers: { "sec-fetch-site": "same-origin" } }), context);
  assert.equal(opened.status, 303);
  assert.equal(opened.headers.get("cache-control"), "private, no-store, max-age=0");
  assert.equal(opened.headers.get("referrer-policy"), "no-referrer");
  const destination = new URL(opened.headers.get("location"));
  assert.equal(destination.origin, "https://wa.me");
  assert.equal(destination.pathname, "/573011234567");

  const crossSite = await GET(new Request(link, { headers: { "sec-fetch-site": "cross-site" } }), context);
  assert.equal(crossSite.status, 403);
  assert.equal(crossSite.headers.get("location"), null);
  authorized = false;
  const forbidden = await GET(new Request(link), context);
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.headers.get("location"), null);
  assert.equal(reads, 2);

  authorized = true;
  await f.update(81, { estado: "ANULADO" });
  const inactive = await GET(new Request(link), context);
  assert.equal(inactive.status, 409);
  assert.equal(inactive.headers.get("location"), null);
  assert.equal(f.sends.length, 0);
  assert.equal(f.calls.length, 0);
});

test("manual reminder sends exactly selected credit outside cron hour and preserves audit when paid", async t => {
  const f = await fixture(t);
  const state = await f.service.state(81);
  assert.equal(state.capabilities.reminder.available, true);
  assert.match(state.capabilities.whatsappHref, /^https:\/\/wa\.me\/573001234567\?text=/);
  assert.equal(reminderPolicy.isCreditDueReminderWindow(new Date("2026-10-13T17:30:00Z")), false);
  const result = await f.service.dispatch(81, input(), actor);
  assert.equal(result.state.history[0].status, "ACCEPTED");
  assert.match(result.state.history[0].message, /no confirma entrega/);
  assert.equal(f.sends.length, 1); assert.equal(f.sends[0].body.credito_id, "81");
  assert.equal(f.sends[0].body.telefono, "573001234567");
  assert.ok(f.sends[0].assertions >= 4, "actor revalidated before outbound side effect");
  await f.update(81, { pazYSalvoEmitidoAt: "2026-10-13T18:00:00Z" });
  const afterPayment = await f.service.state(81);
  assert.equal(afterPayment.capabilities.reminder.available, false);
  assert.equal(afterPayment.history[0].requestId, key);
  assert.equal(afterPayment.history[0].status, "ACCEPTED");
  assert.equal((await f.service.list(82)).length, 0);
  await assert.rejects(f.db.exec(`DELETE FROM "CreditCollectionCommunicationEvent"`), /inmutable/);
  await assert.rejects(f.db.exec(`UPDATE "CreditCollectionCommunicationEvent" SET "message"='changed'`), /inmutable/);
});
test("same idempotency key never resends including unknown network outcome", async t => {
  const f = await fixture(t, { networkError: true });
  const first = await f.service.dispatch(81, input(), actor);
  assert.equal(first.state.history[0].status, "UNKNOWN");
  const second = await f.service.dispatch(81, input(), actor);
  assert.equal(second.unchanged, true); assert.equal(f.sends.length, 1);
  const third = await f.service.dispatch(81, input({ idempotencyKey: "00000000-0000-4000-8000-000000000082" }), actor);
  assert.equal(third.state.history[0].status, "SKIPPED"); assert.equal(f.sends.length, 1);
  await assert.rejects(f.service.dispatch(82, input({ expectedPhone: "573007654321" }), actor), error => error.code === "IDEMPOTENCY_CONFLICT");
});
test("role revoked immediately before network prevents provider call", async t => {
  const f = await fixture(t, { revokeAtTransaction: 4 });
  const result = await f.service.dispatch(81, input(), actor);
  assert.equal(f.sends.length, 0); assert.equal(result.state.history[0].status, "SKIPPED");
});
test("extension approved after claim is checked under credit lock before HTTP", async t => {
  const f = await fixture(t, { extensionAtRead: 2 });
  const result = await f.service.dispatch(81, input(), actor);
  assert.equal(result.state.history[0].status, "SKIPPED"); assert.equal(f.sends.length, 0);
  assert.equal((await f.db.query(`SELECT * FROM "CreditDueReminder"`)).rows.length, 0);
});
test("another campaign's unknown attempt suppresses manual reminder", async t => {
  const f = await fixture(t);
  await f.db.exec(`INSERT INTO "CreditOverdueDataAttempt" VALUES(81,'UNKNOWN','2026-10-13T17:00:00Z')`);
  const result = await f.service.dispatch(81, input(), actor);
  assert.equal(result.state.history[0].status, "SKIPPED"); assert.equal(f.sends.length, 0);
});
test("paid, cancelled, wrong date, outside hours and disabled template never send", async t => {
  for (const options of [{ credit: { pazYSalvoEmitidoAt: "2026-10-12T18:00:00Z" } }, { credit: { estado: "ANULADO" } },
    { credit: { fechaPrimerPago: "2026-10-24", fechaProximoPago: "2026-10-24" } }, { env: { DAPTA_RECORDATORIO_1_DIA_ENABLED: "false" } }]) {
    const f = await fixture(t, options); await f.service.dispatch(81, input(), actor); assert.equal(f.sends.length, 0);
  }
  const f = await fixture(t); f.setClock("2026-10-13T02:00:00Z");
  await f.service.dispatch(81, input(), actor); assert.equal(f.sends.length, 0);
});
test("tampered destination is rejected and old provider rejection is never called delivery", async t => {
  const f = await fixture(t, { providerResponse: { ok: false, error: "synthetic provider rejected" } });
  await assert.rejects(f.service.dispatch(81, input({ expectedPhone: "573007654321" }), actor), error => error.code === "CONTACT_CHANGED");
  assert.equal(f.sends.length, 0);
  const result = await f.service.dispatch(81, input(), actor);
  assert.equal(result.state.history[0].status, "FAILED"); assert.equal(f.sends.length, 1);
  assert.equal(JSON.stringify(result).includes("private transport detail"), false);
});
test("call delegates exact credit and durable request id, never a full portfolio dispatch", async t => {
  const f = await fixture(t, { overdue: true });
  const result = await f.service.dispatch(81, input({ action: "CALL" }), actor);
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].creditId, 81); assert.equal(f.calls[0].requestId, key); assert.equal(f.calls[0].limit, 1);
  assert.equal(result.state.history[0].status, "ACCEPTED"); assert.equal(result.state.history[0].providerReference, "synthetic-provider-call");
  assert.equal(f.sends.length, 0);
});
test("body cannot inject financial values, arbitrary URL, actor or phone overrides", async t => {
  const f = await fixture(t);
  for (const value of [null, [], input({ montoCredito: 1 }), input({ url: "https://attacker.test" }), input({ actorUserId: 99 }), input({ expectedPhone: "+573001234567" }), input({ action: "BULK" })])
    assert.throws(() => f.loaded.parseCreditCommunication(value));
});
