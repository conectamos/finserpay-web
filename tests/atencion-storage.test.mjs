import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { PGlite } from "@electric-sql/pglite";

const root = path.resolve(import.meta.dirname, "..");
const jiti = createJiti(import.meta.url, { alias: { "@": root, "server-only": path.join(root, "node_modules/next/dist/compiled/server-only/empty.js") } });
const { createAttentionStore, readAttentionBoardCards } = await jiti.import("../lib/atencion-storage.ts");
const migration = readFileSync(path.join(root, "scripts/setup-atencion.sql"), "utf8");
const central = { userId: 1, sellerId: null, key: "admin:1", name: "Central", central: true, admin: true, analyst: false, supervisor: false, aliadoId: 1, sedeId: 10 };
const ally = { ...central, userId: 2, key: "user:2", name: "Aliado", central: false, aliadoId: 2, sedeId: 20 };
const seller = { ...ally, userId: 3, sellerId: 100, key: "seller:100", name: "Asesora", admin: false };
const otherSeller = { ...seller, sellerId: 101, key: "seller:101", name: "Otro asesor" };
const supervisor = { ...seller, sellerId: 102, key: "seller:102", name: "Supervisor", supervisor: true };
const analyst = { ...central, userId: 5, key: "analyst:5", name: "Analista A", central: false, admin: false, analyst: true };
const otherAnalyst = { ...analyst, userId: 6, key: "analyst:6", name: "Analista B" };
const filters = { search: "", filter: "all", page: 1 };
const fixtureSql = `
CREATE TABLE "Rol"(id integer PRIMARY KEY,nombre text);
CREATE TABLE "Aliado"(id integer PRIMARY KEY,codigo text,activo boolean DEFAULT true);
CREATE TABLE "Sede"(id integer PRIMARY KEY,nombre text,"aliadoId" integer,activa boolean DEFAULT true);
CREATE TABLE "Usuario"(id integer PRIMARY KEY,nombre text,activo boolean DEFAULT true,"sedeId" integer,"rolId" integer);
CREATE TABLE "Vendedor"(id integer PRIMARY KEY,nombre text,activo boolean DEFAULT true);
CREATE TABLE "SedeVendedor"("sedeId" integer,"vendedorId" integer,activo boolean DEFAULT true);
CREATE TABLE "Credito"(id integer PRIMARY KEY,folio text,"clienteNombre" text,"clienteDocumento" text,"clienteTelefono" text,
 "sedeId" integer,"vendedorId" integer,estado text,"referenciaEquipo" text,"equipoMarca" text,"equipoModelo" text,
 "montoCredito" float,"valorCuota" float,"plazoMeses" integer,"frecuenciaPago" text,"fechaPrimerPago" timestamp,"fechaProximoPago" timestamp,
 "pazYSalvoEmitidoAt" timestamp,"planCapitalVigente" jsonb,"contratoSnapshot" jsonb);
CREATE TABLE "CreditoAbono"(id integer PRIMARY KEY,"creditoId" integer,valor float,estado text,"anuladoAt" timestamp,"metodoPago" text,"fechaAbono" timestamp);
CREATE TABLE "DataCreditoAssessment"(id uuid PRIMARY KEY,"creditId" integer,status text,"createdAt" timestamp,"sedeId" integer,"aliadoId" integer,"sellerId" integer);
CREATE TABLE "CreditoBorrador"(id integer PRIMARY KEY,"creditoId" integer,"clienteNombre" text,"clienteDocumento" text,"clienteTelefono" text,
  "sedeId" integer,"vendedorId" integer,estado text,"dataCreditoAssessmentId" uuid,"createdAt" timestamp,payload jsonb);
INSERT INTO "Rol" VALUES(1,'ADMIN'),(2,'VENDEDOR'),(3,'ANALISTA_APROBACION');
INSERT INTO "Aliado" VALUES(1,'FINSERPAY',true),(2,'ALIADO',true),(3,'OTRO',true);
INSERT INTO "Sede" VALUES(10,'Central',1,true),(20,'Sede propia',2,true),(21,'Otra sede propia',2,true),(30,'Ajena',3,true);
INSERT INTO "Usuario" VALUES(1,'Central',true,10,1),(2,'Aliado',true,20,1),(3,'Acceso sede',true,20,2),(4,'Admin ajeno',true,30,1);
INSERT INTO "Usuario" VALUES(5,'Analista A',true,10,3),(6,'Analista B',true,10,3),(7,'Analista inactivo',false,10,3),(8,'Analista aliado',true,20,3);
INSERT INTO "Vendedor" VALUES(100,'Asesora',true),(101,'Otro asesor',true),(102,'Supervisor',true),(200,'Ajeno',true),(300,'Inactivo',false);
INSERT INTO "SedeVendedor" VALUES(20,100,true),(20,101,true),(20,102,true),(30,200,true),(20,300,true);
INSERT INTO "Credito"(id,folio,"clienteNombre","clienteDocumento","clienteTelefono","sedeId","vendedorId",estado,"referenciaEquipo","montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","contratoSnapshot") VALUES
 (1,'CR1','Persona uno','12345678','3001234567',20,100,'ACTIVO','Equipo A',300,100,3,'QUINCENAL','2026-11-02','{"secret":"DO_NOT_EXPOSE"}'),
 (2,'CR2','Persona uno','12345678','+573001234567',20,100,'ACTIVO','Equipo B',300,100,3,'QUINCENAL','2026-11-02','{}'),
 (3,'CR3','Persona ajena','9999','3001234567',30,200,'ACTIVO','Equipo C',300,100,3,'QUINCENAL','2026-11-02','{}'),
 (4,'CR4','Otro cliente','7777','3000000002',20,101,'ACTIVO','Equipo D',300,100,3,'QUINCENAL',null,'{}');
INSERT INTO "CreditoAbono" VALUES(1,1,100,'ACTIVO',null,'EFECTIVO','2026-10-30'),(2,1,100,'ANULADO','2026-10-30','EFECTIVO','2026-10-30');
INSERT INTO "DataCreditoAssessment" VALUES('00000000-0000-4000-8000-000000000001',1,'APROBADO','2026-10-30',20,2,100);
`;
function adapter(db, queries) {
  return { $queryRawUnsafe: async (sql, ...values) => { queries?.push({ sql, values }); return (await db.query(sql, values)).rows; },
    $transaction: (fn) => db.transaction(tx => fn(adapter(tx, queries))) };
}
async function fixture(t, install = true) {
  const db = new PGlite({ parsers: { 1114: value => new Date(`${value.replace(" ", "T")}Z`) } });
  t.after(() => db.close()); await db.exec(fixtureSql); if (install) await db.exec(migration);
  const store = createAttentionStore(adapter(db));
  const create = (actor = central, input = {}) => store.createAttentionCase(actor, { phone: "3001234567", name: "Contacto real", requestId: randomUUID(), ...input });
  const mutation = (action, data = {}) => ({ action, requestId: randomUUID(), version: 1, ...data });
  const act = async (actor, id, action, data = {}) => store.mutateAttentionConversation(actor, id, mutation(action, { version: (await store.getAttentionDetail(actor, id)).conversation.version, ...data }));
  const assign = (id, target = analyst) => act(central, id, "transfer", { assigneeKey: target.key });
  return { db, store, create, mutation, act, assign };
}

const snapshot = (data = {}) => ({ externalId: "provider-chat", phone: "+573001234567", name: "Contacto", mode: "ai",
  lastContactAt: null, historyTruncated: false, historyCursor: null, messages: [], ...data });
const message = (id, sentAt = new Date().toISOString()) => ({ id, direction: "inbound", text: "Consulta real", sentAt, author: null });

test("la bandeja compacta conserva datos y permisos sin ejecutar consultas del resumen", async t => {
  const f = await fixture(t), queries = [], store = createAttentionStore(adapter(f.db, queries));
  const own = await f.create(), other = await f.create(central, { phone: '3000000099' });
  await f.assign(own.id); await f.assign(other.id, otherAnalyst);
  await f.db.query('INSERT INTO "AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt") VALUES($1,$2,\'compact\',\'inbound\',\'Mensaje recibido\',now())', [randomUUID(), own.id]);
  queries.length = 0;
  const full = await store.getAttentionInbox(analyst, filters), fullQueries = queries.length;
  assert.ok(full.dashboard);
  queries.length = 0;
  const compact = await store.getAttentionInbox(analyst, { ...filters, includeDashboard: false });
  const { dashboard, ...expected } = full;
  assert.deepEqual(compact, expected);
  assert.equal(fullQueries - queries.length, 4, 'las cuatro lecturas exclusivas del resumen no se ejecutan');
  assert.equal(compact.total, 1); assert.equal(compact.operational.unread, 1);
  assert.deepEqual(compact.conversations.map(item => item.id), [own.id]);
  assert.equal(compact.conversations.some(item => item.id === other.id), false);
  await f.assign(own.id, otherAnalyst);
  assert.equal((await store.getAttentionInbox(analyst, { ...filters, includeDashboard: false })).total, 0);
  await f.db.exec('UPDATE "Usuario" SET activo=false WHERE id=5');
  await assert.rejects(store.getAttentionInbox(analyst, { ...filters, includeDashboard: false }), { status: 403 });
});

test("paginar sin filtro operativo limita las estadísticas a la página y conserva totales de no leídos", async t => {
  const f = await fixture(t), queries = [], store = createAttentionStore(adapter(f.db, queries));
  await f.db.exec(`INSERT INTO "AttentionConversation"(id,channel,name,phone,"lastContactAt")
    SELECT ('00000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,'whatsapp','Contacto '||i,'+573001000'||lpad(i::text,3,'0'),now()-i*interval '1 minute'
    FROM generate_series(1,45) i;
    INSERT INTO "AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt")
    SELECT gen_random_uuid(),id,'page-test','inbound','Mensaje',now() FROM "AttentionConversation";`);
  const first = await store.getAttentionInbox(central, { ...filters, includeDashboard: false });
  assert.equal(first.total, 45); assert.equal(first.conversations.length, 40); assert.equal(first.operational.unread, 45);
  const pageQuery = queries.find(item => item.sql.includes('AS preview') && item.sql.includes('LIMIT $8 OFFSET $9'));
  const plan = (await f.db.query(`EXPLAIN(ANALYZE,FORMAT JSON) ${pageQuery.sql}`, pageQuery.values)).rows[0]['QUERY PLAN'][0].Plan;
  const messageScans = [];
  const walk = node => { if (node['Relation Name'] === 'AttentionMessage') messageScans.push(node); for (const child of node.Plans || []) walk(child); };
  walk(plan);
  assert.ok(messageScans.length > 0);
  assert.ok(messageScans.every(node => node['Actual Loops'] <= 40), 'los escaneos correlacionados de mensajes solo consideran las 40 conversaciones de la página');
  const countQuery = queries.find(item => item.sql.startsWith('SELECT count(*)::integer AS total FROM "AttentionConversation" c'));
  const countPlan = (await f.db.query(`EXPLAIN(FORMAT JSON) ${countQuery.sql}`, countQuery.values)).rows[0]['QUERY PLAN'][0].Plan;
  const relations = [];
  const countWalk = node => { if (node['Relation Name']) relations.push(node['Relation Name']); for (const child of node.Plans || []) countWalk(child); };
  countWalk(countPlan);
  assert.equal(relations.includes('AttentionMessage'), false, 'contar todas las conversaciones no requiere recorrer mensajes');
  const second = await store.getAttentionInbox(central, { ...filters, page: 2, includeDashboard: false });
  assert.equal(second.conversations.length, 5); assert.equal(new Set([...first.conversations, ...second.conversations].map(item => item.id)).size, 45);
  assert.equal((await store.getAttentionInbox(central, { ...filters, filter: 'unread', includeDashboard: false })).total, 45);
});

test("la bandeja lee el estado de entrega y la clase de archivo sin convertir cada mensaje a JSON", async t => {
  const f = await fixture(t), { id } = await f.create(), queries = [], store = createAttentionStore(adapter(f.db, queries));
  await nativeMessage(f.db, id, { at: "2026-10-30T14:00:00Z" });
  const outgoing = await nativeMessage(f.db, id, { direction: "outbound", at: "2026-10-30T14:02:00Z", status: "failed" });
  await f.db.query(`UPDATE "AttentionMessage" SET text='',attachment=jsonb_build_object('kind','image','extra',repeat('private',5000)) WHERE id=$1`, [outgoing]);
  const inbox = await store.getAttentionInbox(central, { ...filters, filter: "unanswered" });
  assert.equal(inbox.operational.unanswered, 1);
  assert.equal(inbox.conversations[0].preview, "Imagen");
  assert.equal(inbox.conversations[0].waitingSince, "2026-10-30T14:00:00.000Z");
  const reads = queries.filter(item => item.sql.includes('FROM "AttentionMessage" o'));
  assert.ok(reads.length >= 4, "página, total, contadores y conversaciones activas");
  for (const query of reads) {
    assert.match(query.sql, /o\."deliveryStatus"/);
    assert.doesNotMatch(query.sql, /to_jsonb\((m|o)\)/);
  }
  await f.db.exec(`ALTER TABLE "AttentionMessage" DROP COLUMN attachment CASCADE`);
  const partial = await store.getAttentionInbox(central, filters);
  assert.equal(partial.conversations[0].preview, "");
  assert.equal(partial.operational.unanswered, 1);
  await f.db.exec(`ALTER TABLE "AttentionMessage" DROP COLUMN "deliveryStatus" CASCADE`);
  const legacy = await store.getAttentionInbox(central, filters);
  assert.equal(legacy.operational.unanswered, 0);
  assert.equal(legacy.conversations[0].waitingSince, null);
  assert.equal(legacy.conversations[0].unreadCount, 1);
});

test("la identidad consulta columnas concretas sin serializar soportes grandes del crédito", async t => {
  const f = await fixture(t), { id } = await f.create(), queries = [], store = createAttentionStore(adapter(f.db, queries));
  await f.db.exec(`DELETE FROM "Credito" WHERE id=3;
    ALTER TABLE "Credito" ADD COLUMN "clienteTipoDocumento" text;
    UPDATE "Credito" SET "clienteTipoDocumento"='CC',"contratoSnapshot"=jsonb_build_object('evidence',repeat('synthetic-private-data-',5000)) WHERE id IN(1,2);`);
  const inbox = await store.getAttentionInbox(central, { ...filters, includeDashboard: false });
  assert.deepEqual(inbox.conversations[0].customerIdentity, { name: 'Persona uno', document: '12345678', documentLabel: 'C.C.' });
  const detail = await store.getAttentionDetail(central, id);
  assert.equal(detail.customer.name, 'Persona uno'); assert.equal(detail.customer.credits.length, 2);
  assert.doesNotMatch(JSON.stringify({ inbox, detail }), /synthetic-private-data/);
  const creditReads = queries.filter(item => item.sql.includes('FROM "Credito" c WHERE') && item.sql.startsWith('SELECT c.id'));
  assert.ok(creditReads.length >= 3);
  for (const query of creditReads) {
    const plan = (await f.db.query(`EXPLAIN(VERBOSE,FORMAT JSON) ${query.sql}`, query.values)).rows[0]['QUERY PLAN'][0];
    assert.doesNotMatch(JSON.stringify(plan), /to_jsonb\(c\.\*\)|contratoSnapshot/, 'la proyección no debe descomprimir ni convertir el expediente completo para obtener la cédula');
  }
  await f.db.exec('ALTER TABLE "Credito" DROP COLUMN "clienteTipoDocumento"');
  assert.equal((await store.getAttentionInbox(central, { ...filters, includeDashboard: false })).conversations[0].customerIdentity.documentLabel, 'Documento', 'la compatibilidad con la columna opcional no se almacena entre transacciones');
});

test("colección Clientes separa solicitudes globalmente y conserva potenciales, etiquetas y alcance", async t => {
  const f = await fixture(t);
  await f.db.exec('DELETE FROM "Credito" WHERE id=3');
  const client = await f.create(central, { name: "Cliente registrado" });
  const prospect = await f.create(central, { name: "Contacto potencial", phone: "3000000098" });
  const work = await f.create(central, { name: "Solicitud iPhone", phone: "3000000099" });
  await f.db.query('UPDATE "AttentionConversation" SET tags=$2 WHERE id=$1', [client.id, ["General"]]);
  await f.db.query('UPDATE "AttentionConversation" SET tags=$2 WHERE id=$1', [work.id, ["Solo solicitud"]]);
  await f.db.query('INSERT INTO "AttentionWorkRequest"(id,"conversationId",kind,"targetSource","targetId","sellerId","userId","sedeId","aliadoId") VALUES($1,$2,\'enrollment\',\'D\',901,100,3,20,2)', [randomUUID(), work.id]);
  for (const id of [client.id, work.id]) await f.db.query('INSERT INTO "AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt") VALUES($1,$2,\'client-fixture\',\'inbound\',\'Consulta recibida\',now())', [randomUUID(), id]);
  const legacy = await f.store.getAttentionInbox(central, filters);
  assert.equal(legacy.total, 3); assert.equal(legacy.operational.unread, 2);
  const clients = await f.store.getAttentionInbox(central, { ...filters, collection: "clients" });
  assert.equal(clients.total, 2); assert.equal(clients.metrics.pending, 2); assert.equal(clients.operational.unread, 1);
  assert.deepEqual(clients.conversations.map(item => item.id).sort(), [client.id, prospect.id].sort());
  assert.ok(clients.availableTags.includes("FINSERPAY")); assert.ok(clients.availableTags.includes("General"));
  assert.equal(clients.availableTags.includes("Solo solicitud"), false);
  assert.equal(clients.conversations.find(item => item.id === prospect.id).creditClassification.status, "no_credit");
  assert.equal((await f.store.getAttentionInbox(central, { ...filters, collection: "clients", search: "Solicitud iPhone" })).total, 0);
  assert.equal((await f.store.getAttentionInbox(central, { ...filters, collection: "clients", tag: "FINSERPAY" })).total, 1);
  await f.assign(client.id); await f.assign(work.id);
  assert.equal((await f.store.getAttentionInbox(analyst, filters)).total, 2);
  assert.equal((await f.store.getAttentionInbox(analyst, { ...filters, collection: "clients" })).total, 1);
  assert.equal((await f.store.getAttentionInbox(otherAnalyst, { ...filters, collection: "clients" })).total, 0);
});

test("identidad real de FINSERPAY muestra documento en bandeja, tablero y chat sin alterar el contacto", async t => {
  const f = await fixture(t), { id } = await f.create(central, { name: "+573001234567" });
  await f.db.exec(`DELETE FROM "Credito" WHERE id=3; ALTER TABLE "Credito" ADD COLUMN "clienteTipoDocumento" text;
    UPDATE "Credito" SET "clienteTipoDocumento"='CC',estado='PAGADO' WHERE id IN (1,2)`);
  const identity = { name: "Persona uno", document: "12345678", documentLabel: "C.C." };
  const inbox = await f.store.getAttentionInbox(central, filters);
  assert.deepEqual(inbox.conversations[0].customerIdentity, identity);
  assert.deepEqual(inbox.dashboard.activeConversations[0].customerIdentity, identity);
  assert.deepEqual((await f.store.getAttentionDetail(central, id)).conversation.customerIdentity, identity);
  const board = await readAttentionBoardCards(adapter(f.db), central, { sectionId: null, search: "", page: 1 });
  assert.deepEqual(board.conversations[0].customerIdentity, identity);
  assert.equal(inbox.conversations[0].phone, "+573001234567");
  assert.equal((await f.db.query('SELECT name FROM "AttentionConversation" WHERE id=$1', [id])).rows[0].name, "+573001234567");
  assert.doesNotMatch(JSON.stringify(inbox.conversations), /DO_NOT_EXPOSE|montoCredito|contratoSnapshot/);
});

test("documento nominal requiere ficha vinculada y se retira al desvincular o transferir el chat", async t => {
  const f = await fixture(t), { id } = await f.create(); await f.assign(id);
  await f.db.exec('DELETE FROM "Credito" WHERE id=3');
  assert.equal((await f.store.getAttentionInbox(analyst, filters)).conversations[0].customerIdentity, null);
  assert.equal((await f.store.getAttentionDetail(analyst, id)).conversation.customerIdentity, null);
  await f.act(central, id, "link", { creditId: 1 });
  assert.deepEqual((await f.store.getAttentionInbox(analyst, filters)).conversations[0].customerIdentity,
    { name: "Persona uno", document: "12345678", documentLabel: "Documento" });
  await f.act(central, id, "unlink");
  assert.equal((await f.store.getAttentionInbox(analyst, filters)).conversations[0].customerIdentity, null);
  await f.act(central, id, "link", { creditId: 1 }); await f.assign(id, otherAnalyst);
  assert.equal((await f.store.getAttentionInbox(analyst, filters)).conversations.length, 0);
  await assert.rejects(f.store.getAttentionDetail(analyst, id), { status: 404 });
  await f.db.exec('UPDATE "Usuario" SET activo=false WHERE id=6');
  await assert.rejects(f.store.getAttentionInbox(otherAnalyst, filters), { status: 403 });
});

test("teléfono ambiguo, crédito anulado o vínculo que perdió coincidencia no revela documento", async t => {
  const f = await fixture(t), { id } = await f.create();
  assert.equal((await f.store.getAttentionInbox(central, filters)).conversations[0].customerIdentity, null);
  await f.act(central, id, "link", { creditId: 1 });
  assert.equal((await f.store.getAttentionDetail(central, id)).conversation.customerIdentity.document, "12345678");
  await f.db.exec(`UPDATE "Credito" SET "clienteTelefono"='3000000009' WHERE id=1`);
  assert.equal((await f.store.getAttentionInbox(central, filters)).conversations[0].customerIdentity, null);
  await f.act(central, id, "unlink");
  await f.db.exec(`DELETE FROM "Credito" WHERE id=3; UPDATE "Credito" SET estado='ANULADO' WHERE id=2`);
  assert.equal((await f.store.getAttentionInbox(central, filters)).conversations[0].customerIdentity, null);
  await f.db.exec(`UPDATE "Credito" SET estado='ACTIVO',"clienteDocumento"=null WHERE id=2`);
  assert.equal((await f.store.getAttentionDetail(central, id)).conversation.customerIdentity, null);
});

test("desvinculación entre descubrimiento de etiquetas y página visible retira la cédula anterior", async t => {
  const f = await fixture(t), { id } = await f.create(); await f.assign(id); await f.act(central, id, "link", { creditId: 1 });
  let changed = false;
  const store = createAttentionStore({ ...adapter(f.db), $transaction: fn => f.db.transaction(tx => fn({
    $queryRawUnsafe: async (sql, ...values) => {
      if (!changed && sql.includes("SELECT c.*") && sql.includes("AS preview")) {
        changed = true;
        await tx.query('UPDATE "AttentionConversation" SET "linkedCreditId"=null WHERE id=$1', [id]);
      }
      return (await tx.query(sql, values)).rows;
    },
  })) });
  const inbox = await store.getAttentionInbox(analyst, filters);
  assert.equal(changed, true);
  assert.equal(inbox.conversations[0].linkedCreditId, null);
  assert.equal(inbox.conversations[0].customerIdentity, null);
  assert.equal(inbox.dashboard.activeConversations[0].customerIdentity, null);
  assert.doesNotMatch(JSON.stringify(inbox.conversations), /12345678/);
});
async function nativeMessage(db,conversationId,{direction='inbound',at='2026-10-30T15:00:00Z',status=null}={}){
  const id=randomUUID();await db.query(`INSERT INTO "AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt","deliveryStatus") VALUES($1::uuid,$2,$1::text,$3,'Prueba',$4,$5)`,[id,conversationId,direction,at,status]);return id;
}

test("lectura nominal confirma solo IDs observados, conserva concurrentes y versión; audita/notifica solo cambios",async t=>{
  const f=await fixture(t),{id}=await f.create();await f.assign(id);
  const first=await nativeMessage(f.db,id),sameTime=await nativeMessage(f.db,id);
  const before=(await f.store.getAttentionDetail(analyst,id)).conversation;
  const laterHistory=await nativeMessage(f.db,id,{at:'2026-10-29T15:00:00Z'});
  const notifications=[];await f.db.listen('finserpay_attention_changes',value=>notifications.push(JSON.parse(value)));
  assert.deepEqual(await f.store.markAttentionRead(analyst,id,{messageIds:[first]}),{unreadCount:2,changed:true});
  assert.deepEqual(await f.store.markAttentionRead(analyst,id,{messageIds:[first]}),{unreadCount:2,changed:false});
  const after=(await f.store.getAttentionDetail(analyst,id)).conversation;
  assert.equal(after.version,before.version);assert.equal(after.unreadCount,2);
  assert.equal((await f.store.getAttentionDetail(central,id)).conversation.unreadCount,3);
  assert.equal((await f.db.query(`SELECT count(*)::int n FROM "AttentionAudit" WHERE action='MESSAGES_READ'`)).rows[0].n,1);
  assert.deepEqual(notifications.map(value=>value.readActorUserId),[analyst.userId]);
  assert.ok(!JSON.stringify(notifications).includes('Prueba'));
  assert.deepEqual(await f.store.markAttentionRead(analyst,id,{messageIds:[sameTime,laterHistory]}),{unreadCount:0,changed:true});
  const out=await nativeMessage(f.db,id,{direction:'outbound'});
  await assert.rejects(f.store.markAttentionRead(analyst,id,{messageIds:[out]}),{status:400});
  await f.assign(id,otherAnalyst);
  await assert.rejects(f.store.markAttentionRead(analyst,id,{messageIds:[first]}),{status:404});
  assert.equal((await f.store.getAttentionDetail(otherAnalyst,id)).conversation.unreadCount,3);
  await f.db.query('UPDATE "Usuario" SET activo=false WHERE id=6');
  await assert.rejects(f.store.markAttentionRead(otherAnalyst,id,{messageIds:[first]}),{status:403});
});

test("espera usa primer entrante posterior a respuesta confirmada; leer o fallar no responde",async t=>{
  const f=await fixture(t),{id}=await f.create();await f.assign(id);
  await nativeMessage(f.db,id,{at:'2026-10-30T14:00:00Z'});
  await nativeMessage(f.db,id,{direction:'outbound',at:'2026-10-30T14:01:00Z',status:'delivered'});
  const first=await nativeMessage(f.db,id,{at:'2026-10-30T14:02:00Z'});
  await nativeMessage(f.db,id,{at:'2026-10-30T14:03:00Z'});
  for(const status of ['queued','sending','uncertain','failed'])await nativeMessage(f.db,id,{direction:'outbound',at:'2026-10-30T14:04:00Z',status});
  await f.store.markAttentionRead(analyst,id,{messageIds:[first]});
  const get=async()=>(await f.store.getAttentionInbox(analyst,{...filters,filter:'unanswered'}));
  assert.equal((await get()).conversations[0].waitingSince,'2026-10-30T14:02:00.000Z');
  assert.equal((await get()).conversations[0].lastInboundAt,'2026-10-30T14:03:00.000Z');
  await nativeMessage(f.db,id,{direction:'outbound',at:'2026-10-30T14:05:00Z',status:'accepted'});
  assert.equal((await get()).total,0);
  await nativeMessage(f.db,id,{at:'2026-10-30T14:06:00Z'});
  assert.equal((await get()).conversations[0].waitingSince,'2026-10-30T14:06:00.000Z');
});

test("marcar para equipo cubre historial completo, conserva gestión y notifica a la asignación real",async t=>{
  const f=await fixture(t),{id}=await f.create();await f.assign(id);
  await f.db.query(`INSERT INTO "AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt")
    SELECT gen_random_uuid(),$1::uuid,'full-history-'||n,'inbound','Consulta','2026-10-30T14:00:00Z'::timestamptz+n*interval '1 second' FROM generate_series(1,502) n`,[id]);
  const before=(await f.store.getAttentionDetail(central,id)).conversation;
  const notices=[];await f.db.listen('finserpay_attention_changes',value=>notices.push(JSON.parse(value)));
  const input={version:before.version,requestId:randomUUID()};
  assert.deepEqual(await f.store.markAttentionTeamRead(central,id,input),{unreadCount:0,changed:true});
  assert.deepEqual(await f.store.markAttentionTeamRead(central,id,input),{unreadCount:0,changed:false});
  const after=(await f.store.getAttentionDetail(analyst,id)).conversation;
  for(const key of ['status','version','assigneeKey','lastContactAt','updatedAt'])assert.equal(after[key],before[key]);
  assert.equal(after.unreadCount,0);assert.equal((await f.store.getAttentionInbox(analyst,{...filters,filter:'unread'})).total,0);
  assert.equal((await f.db.query('SELECT count(*)::int n FROM "AttentionTeamReadState"')).rows[0].n,502);
  assert.equal((await f.db.query('SELECT count(*)::int n FROM "AttentionReadState"')).rows[0].n,0);
  assert.deepEqual(notices,[{conversationId:id,previousUserId:null,previousKey:null,previousSellerId:null,currentUserId:analyst.userId,currentKey:analyst.key,currentSellerId:null}]);
  assert.equal((await f.db.query(`SELECT count(*)::int n FROM "AttentionAudit" WHERE action='MESSAGES_TEAM_READ'`)).rows[0].n,1);
});

test("lectura compartida valida alcance/versión; replay nunca absorbe entradas posteriores ni atribuye lectura personal",async t=>{
  const f=await fixture(t),{id}=await f.create();await f.assign(id);
  const observed=await nativeMessage(f.db,id),version=(await f.store.getAttentionDetail(analyst,id)).conversation.version;
  await f.store.markAttentionRead(analyst,id,{messageIds:[observed]});
  const input={version,requestId:randomUUID()};
  await assert.rejects(f.store.markAttentionTeamRead(otherAnalyst,id,input),{status:404});
  await assert.rejects(f.store.markAttentionTeamRead(seller,id,input),{status:403});
  await assert.rejects(f.store.markAttentionTeamRead(analyst,id,{...input,version:0}),{status:400});
  assert.deepEqual(await f.store.markAttentionTeamRead(analyst,id,input),{unreadCount:0,changed:true});
  const later=await nativeMessage(f.db,id,{at:'2026-10-30T15:01:00Z'});
  await f.db.query('UPDATE "AttentionConversation" SET version=version+1 WHERE id=$1',[id]);
  assert.deepEqual(await f.store.markAttentionTeamRead(analyst,id,input),{unreadCount:1,changed:false});
  const stale={version,requestId:randomUUID()};
  await assert.rejects(f.store.markAttentionTeamRead(analyst,id,stale),{status:409});
  assert.equal((await f.db.query('SELECT count(*)::int n FROM "AttentionRequest" WHERE "requestId"=$1',[stale.requestId])).rows[0].n,0);
  assert.equal((await f.db.query('SELECT count(*)::int n FROM "AttentionTeamReadState" WHERE "messageId"=$1',[later])).rows[0].n,0);
  assert.equal((await f.store.markAttentionRead(analyst,id,{messageIds:[observed]})).unreadCount,1);
  await f.assign(id,otherAnalyst);await assert.rejects(f.store.markAttentionTeamRead(analyst,id,input),{status:404});
  assert.equal((await f.store.getAttentionDetail(otherAnalyst,id)).conversation.unreadCount,1);
  assert.equal((await f.db.query('SELECT count(*)::int n FROM "AttentionReadState"')).rows[0].n,1);
});

test("filtros, totales y etiquetas operativas solo incluyen alcance nominal actual",async t=>{
  const f=await fixture(t),own=await f.create(),other=await f.create(),unassigned=await f.create();await f.assign(own.id);await f.assign(other.id,otherAnalyst);
  await f.act(analyst,own.id,'tags',{tags:['Consulta']});await f.act(otherAnalyst,other.id,'tags',{tags:['Privado']});
  await f.act(central,own.id,'link',{creditId:1});
  const first=await nativeMessage(f.db,own.id);await nativeMessage(f.db,other.id);await nativeMessage(f.db,unassigned.id);
  const scoped=await f.store.getAttentionInbox(analyst,filters);
  assert.deepEqual(scoped.operational,{unassigned:0,unread:1,unanswered:1});assert.deepEqual(scoped.availableTags,['Consulta','FINSERPAY']);
  assert.equal((await f.store.getAttentionInbox(analyst,{...filters,filter:'unassigned'})).total,0);
  assert.equal((await f.store.getAttentionInbox(central,{...filters,filter:'unassigned'})).total,1);
  assert.equal((await f.store.getAttentionInbox(analyst,{...filters,tag:'privado'})).total,0);
  assert.equal((await f.store.getAttentionInbox(analyst,{...filters,tag:'consulta'})).total,1);
  assert.equal((await f.store.getAttentionInbox(central,{...filters,tag:'FINSERPAY'})).total,1);
  await f.store.markAttentionRead(analyst,own.id,{messageIds:[first]});
  assert.equal((await f.store.getAttentionInbox(analyst,{...filters,filter:'unread'})).total,0);
  assert.equal((await f.store.getAttentionInbox(central,{...filters,filter:'unread'})).total,3);
  await assert.rejects(f.store.markAttentionRead(otherAnalyst,own.id,{messageIds:[first]}),{status:404});
});

test("agenda separa días Bogotá, omite completadas y pagina solo chats autorizados",async t=>{
  const f=await fixture(t),own=await f.create(),other=await f.create();await f.assign(own.id);await f.assign(other.id,otherAnalyst);
  const store=createAttentionStore(adapter(f.db),{now:()=>new Date('2026-10-30T17:00:00Z')});
  for(const [title,dueAt] of [['Vencida','2026-10-30T04:59:59Z'],['Hoy','2026-10-30T05:00:00Z'],['Hoy noche','2026-10-31T04:59:59Z'],['Próxima','2026-10-31T05:00:00Z'],['Sin fecha',null]])await f.act(analyst,own.id,'task',{text:title,dueAt});
  await f.act(otherAnalyst,other.id,'task',{text:'Privada',dueAt:'2026-10-30T17:00:00Z'});
  let agenda=await store.getAttentionAgenda(analyst,{filter:'today',page:1});
  assert.deepEqual(agenda.counts,{today:2,overdue:1,upcoming:1,undated:1,total:5});assert.equal(agenda.total,2);assert.equal(agenda.today,'2026-10-30');
  assert.ok(agenda.items.every(item=>item.conversation.id===own.id));
  assert.deepEqual((await store.getAttentionInbox(analyst,filters)).agendaCounts,agenda.counts);
  await f.act(analyst,own.id,'complete_task',{taskId:agenda.items[0].id});
  assert.equal((await store.getAttentionAgenda(analyst,{filter:'today',page:1})).total,1);
  await assert.rejects(f.act(otherAnalyst,own.id,'complete_task',{taskId:agenda.items[1].id}),{status:404});
  const rows=Array.from({length:42},(_,i)=>({id:randomUUID(),title:`Pendiente ${i}`}));
  await f.db.query(`INSERT INTO "AttentionTask"(id,"conversationId",title,author,"userId") SELECT r.id,$1,r.title,'Analista A',5 FROM jsonb_to_recordset($2::jsonb) r(id uuid,title text)`,[own.id,JSON.stringify(rows)]);
  agenda=await store.getAttentionAgenda(analyst,{filter:'all',page:2});assert.equal(agenda.items.length,6);assert.equal(agenda.total,46);
  await f.assign(own.id,otherAnalyst);assert.equal((await store.getAttentionAgenda(analyst,{filter:'all',page:1})).total,0);
});

test("sin esquema: bandeja pendiente y escrituras rechazadas sin DDL por solicitud", async t => {
  const { store, create } = await fixture(t, false);
  assert.equal((await store.getAttentionInbox(central, filters)).schemaReady, false);
  await assert.rejects(create(), { status: 503 });
});

test("central ve bandeja global; analista solo asignados y pierde acceso tras transferencia", async t => {
  const { store, create, assign, act } = await fixture(t);
  const own = await create(); const other = await create(); await create();
  await assign(own.id); await assign(other.id, otherAnalyst);
  assert.equal((await store.getAttentionInbox(central, filters)).total, 3);
  assert.equal((await store.getAttentionInbox(analyst, filters)).total, 1);
  await assert.rejects(store.getAttentionDetail(analyst, other.id), { status: 404 });
  await assert.rejects(act(analyst, own.id, "transfer", { assigneeKey: otherAnalyst.key }), { status: 403 });
  await assign(own.id, otherAnalyst);
  await assert.rejects(store.getAttentionDetail(analyst, own.id), { status: 404 });
  assert.equal((await store.getAttentionInbox(otherAnalyst, filters)).total, 2);
});

test("el administrador puede reanudar un chat ya asignado a Agente IA con una nueva constancia de transferencia", async t => {
  const {db,store,create,assign}=await fixture(t);
  await db.exec(`INSERT INTO "Usuario"(id,nombre,activo,"sedeId","rolId") VALUES(51,'Agente IA',true,10,3)`);
  const target={...analyst,key:"analyst:51",userId:51,name:"Agente IA"};
  const {id}=await create();
  await assign(id,target);
  const before=(await store.getAttentionDetail(central,id)).conversation.version;
  await assign(id,target);
  const after=(await store.getAttentionDetail(central,id)).conversation;
  assert.equal(after.assigneeKey,"analyst:51");
  assert.equal(after.version,before+1);
  const rows=(await db.query(`SELECT metadata->>'assigneeKey' AS target,"actorKind" FROM "AttentionAudit"
    WHERE "conversationId"=$1::uuid AND action='CONVERSATION_TRANSFER'`,[id])).rows;
  assert.equal(rows.length,2);
  assert.ok(rows.every(row=>row.target==="analyst:51"&&row.actorKind==="user"));
});

test("vendedor, supervisor y aliado denegados; legacy seller/user no concede acceso al analista", async t => {
  const { store, create, db } = await fixture(t);
  for (const denied of [seller, otherSeller, supervisor, ally]) {
    await assert.rejects(store.getAttentionInbox(denied, filters), { status: 403 });
    await assert.rejects(create(denied), { status: 403 });
  }
  const { id } = await create();
  for (const key of ["user:5", "seller:100", null]) {
    await db.query('UPDATE "AttentionConversation" SET "assigneeUserId"=5,"assigneeKey"=$2 WHERE id=$1', [id,key]);
    await assert.rejects(store.getAttentionDetail(analyst,id), { status: 404 });
  }
  await db.query('UPDATE "AttentionConversation" SET "assigneeKey"=\'analyst:5\',"assigneeSellerId"=100 WHERE id=$1',[id]);
  await assert.rejects(store.getAttentionDetail(analyst,id), { status: 404 });
  assert.equal((await store.getAttentionInbox(central,filters)).total,1);
});

test("solo analistas nominales activos son asignables; revocación real invalida actores existentes", async t => {
  const { store, create, mutation, db, assign } = await fixture(t); const { id } = await create();
  const team = (await store.getAttentionInbox(central,filters)).team;
  assert.deepEqual(team.map(p=>p.key),["analyst:5","analyst:6"]);
  for (const key of ["analyst:1","analyst:2","analyst:7","analyst:8"]) await assert.rejects(store.mutateAttentionConversation(central,id,mutation("transfer",{assigneeKey:key})),{status:403});
  for (const key of ["user:1","seller:100"]) await assert.rejects(store.mutateAttentionConversation(central,id,mutation("transfer",{assigneeKey:key})),{status:400});
  await assign(id);
  await db.query('UPDATE "Usuario" SET activo=false WHERE id=5');
  await assert.rejects(store.getAttentionDetail(analyst,id),{status:403});
  await db.query('UPDATE "Usuario" SET activo=true,"rolId"=1 WHERE id=5');
  await assert.rejects(store.getAttentionInbox(analyst,filters),{status:403});
  await db.query('UPDATE "Aliado" SET activo=false WHERE id=1');
  await assert.rejects(store.getAttentionInbox(central,filters),{status:403});
});

test("crear/reintentar/notas son idempotentes y la versión evita sobrescribir cambios", async t => {
  const { store, create, mutation } = await fixture(t); const requestId = randomUUID();
  const first=await create(central,{requestId}); assert.deepEqual(await create(central,{requestId}),first);
  await assert.rejects(create(central,{requestId,name:"Alterado"}),{status:409});
  const note=mutation("note",{text:"Una sola nota"});
  await store.mutateAttentionConversation(central,first.id,note); await store.mutateAttentionConversation(central,first.id,note);
  const detail=await store.getAttentionDetail(central,first.id);
  assert.equal(detail.notes.length,1); assert.equal(detail.conversation.version,2);
  assert.equal(detail.conversation.sedeId,null); assert.equal(detail.conversation.assigneeKey,null);
  await assert.rejects(store.mutateAttentionConversation(central,first.id,mutation("close")),{status:409});
  await assert.rejects(create(analyst),{status:403});
});

test("vínculo exacto explícito central permite ficha del analista sin importes ni ampliar cartera", async t => {
  const { store, create, assign, act, db } = await fixture(t); const {id}=await create(); await assign(id);
  const before=(await db.query('SELECT * FROM "Credito" ORDER BY id')).rows;
  assert.equal((await store.getAttentionDetail(central,id)).customer.match,"ambiguous");
  const restricted=await store.getAttentionDetail(analyst,id);
  assert.equal(restricted.customer.match,"restricted"); assert.deepEqual(restricted.customer.candidates,[]);
  assert.equal((await store.getAttentionInbox(analyst,{...filters,search:"Persona uno"})).total,0);
  await assert.rejects(act(analyst,id,"link",{creditId:1}),{status:403});
  await assert.rejects(act(central,id,"link",{creditId:4}),{status:403});
  await act(central,id,"link",{creditId:1});
  const own=await store.getAttentionDetail(analyst,id);
  assert.deepEqual(own.customer.credits.map(c=>c.id),[1]); assert.deepEqual(own.customer.candidates,[]);
  assert.equal(own.customer.financialAllowed,false); assert.equal(own.customer.credits[0].balance,null);
  assert.deepEqual(own.customer.credits[0].payments,[]); assert.equal(own.customer.studies.length,1);
  assert.equal((await store.getAttentionInbox(analyst,{...filters,search:"Persona uno"})).total,1);
  const admin=await store.getAttentionDetail(central,id);
  assert.deepEqual(admin.customer.credits.map(c=>c.id),[2,1]); assert.equal(admin.customer.credits.find(c=>c.id===1).balance,200);
  assert.ok(!JSON.stringify(own).includes("DO_NOT_EXPOSE"));
  assert.deepEqual((await db.query('SELECT * FROM "Credito" ORDER BY id')).rows,before);
  await db.query('UPDATE "Credito" SET "clienteTelefono"=\'3009999999\' WHERE id=1');
  assert.equal((await store.getAttentionDetail(analyst,id)).customer.match,"restricted");
  await assert.rejects(db.query('DELETE FROM "AttentionAudit"'));
});

test("clasificación automática coherente en bandeja y chat, etiquetas manuales y vínculo seguro", async t => {
  const { store, create, assign, act, db } = await fixture(t);
  const { id } = await create(); await assign(id);
  const before = await store.getAttentionDetail(analyst, id);
  assert.equal(before.conversation.creditClassification.status, "ambiguous");
  assert.deepEqual(before.conversation.autoTags, []);
  await act(analyst, id, "tags", { tags: ["Consulta general"] });
  await act(central, id, "link", { creditId: 1 });
  await db.query('UPDATE "Credito" SET estado=\'PAGADO\' WHERE id=2');
  const detail = await store.getAttentionDetail(analyst, id);
  const inbox = await store.getAttentionInbox(analyst, filters);
  assert.deepEqual(detail.conversation.autoTags, ["FINSERPAY"]);
  assert.deepEqual(detail.conversation.creditClassification, { status: "finserpay", source: "manual_link", creditCount: 2 });
  assert.deepEqual(inbox.conversations[0].creditClassification, detail.conversation.creditClassification);
  assert.deepEqual(inbox.dashboard.activeConversations[0].autoTags, ["FINSERPAY"]);
  assert.deepEqual(detail.conversation.tags, ["Consulta general"]);
  assert.equal(detail.customer.financialAllowed, false);
  assert.deepEqual(detail.customer.credits[0].payments, []);
  await assert.rejects(act(analyst, id, "tags", { tags: ["FINSERPAY"] }), { status: 400 });
  await db.query('UPDATE "Credito" SET "clienteTelefono"=\'3009999999\' WHERE id=1');
  assert.equal((await store.getAttentionDetail(analyst, id)).conversation.creditClassification.status, "unverified");
});

test("clasificación nunca confunde un teléfono malformado o un borrador con un crédito", async t => {
  const { store, create, act, db } = await fixture(t);
  await db.query('UPDATE "Credito" SET "clienteTelefono"=\'abc3001234567\' WHERE id IN (1,2,3)');
  const { id } = await create();
  const detail = await store.getAttentionDetail(central, id);
  assert.equal(detail.customer.match, "none");
  assert.equal(detail.conversation.creditClassification.status, "no_credit");
  await assert.rejects(act(central, id, "link", { creditId: 1 }), { status: 403 });
  await db.query(`INSERT INTO "CreditoBorrador" VALUES(1,null,'Prospecto','12345678','3001234567',20,100,'ABIERTO',null,'2026-10-30','{}')`);
  assert.deepEqual((await store.getAttentionDetail(central, id)).conversation.autoTags, []);
});

test("bandeja y dashboard muestran el último archivo real y conservan su texto cuando existe", async t => {
  const { store, create, db } = await fixture(t); const { id } = await create();
  const messageId = randomUUID();
  await db.query(`INSERT INTO "AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt",attachment)
    VALUES($1,$2,'native-latest-media','inbound','','2026-10-30T16:00:00Z','{"kind":"image","id":"private-media"}')`, [messageId,id]);
  for (const [kind,label] of [["image","Imagen"],["audio","Audio"],["video","Video"],["document","Documento"],["sticker","Sticker"]]) {
    await db.query('UPDATE "AttentionMessage" SET attachment=$2::jsonb WHERE id=$1', [messageId,JSON.stringify({ kind,id:"private-media" })]);
    const inbox=await store.getAttentionInbox(central,filters);
    assert.equal(inbox.conversations[0].preview,label);
    assert.equal(inbox.dashboard.activeConversations[0].preview,label);
  }
  await db.query('UPDATE "AttentionMessage" SET text=\'Comprobante enviado por el cliente\' WHERE id=$1',[messageId]);
  assert.equal((await store.getAttentionInbox(central,filters)).conversations[0].preview,"Comprobante enviado por el cliente");
});

test("prospecto global existente resuelve para central sin duplicar ni exponer payload al analista", async t => {
  const {store,create,assign,db}=await fixture(t);
  await db.query(`INSERT INTO "CreditoBorrador" VALUES(1,null,'Prospecto oficial','123456','003001111111',20,100,'ABIERTO',null,'2026-10-30','{"secret":"DRAFT_PRIVATE"}')`);
  const {id}=await create(central,{phone:"3001111111",name:"+573001111111"}); await assign(id);
  const detail=await store.getAttentionDetail(central,id);
  assert.equal(detail.customer.match,"linked"); assert.equal(detail.customer.name,"Prospecto oficial");
  assert.equal(detail.conversation.name,"Prospecto oficial"); assert.equal(detail.customer.studies[0].id,"D-1");
  assert.ok(!JSON.stringify(detail).includes("DRAFT_PRIVATE"));
  assert.equal((await store.getAttentionInbox(central,{...filters,search:"Prospecto oficial"})).total,1);
  assert.equal((await store.getAttentionInbox(analyst,{...filters,search:"Prospecto oficial"})).total,0);
  assert.equal((await store.getAttentionDetail(analyst,id)).customer.match,"restricted");
  assert.equal((await db.query('SELECT count(*)::integer AS n FROM "CreditoBorrador"')).rows[0].n,1);
});

test("tareas, notas y solicitud humana son locales y no fabrican mensajes ni disponibilidad", async t => {
  const {store,create,assign,act}=await fixture(t); const {id}=await create(); await assign(id);
  await act(analyst,id,"claim"); await act(analyst,id,"task",{text:"Revisar documentación",dueAt:"2026-11-01T15:00:00Z"});
  const detail=await store.getAttentionDetail(analyst,id);
  await act(analyst,id,"complete_task",{taskId:detail.tasks[0].id}); await act(analyst,id,"human_request");
  const after=await store.getAttentionDetail(analyst,id);
  assert.equal(after.conversation.mode,"human_requested"); assert.equal(after.messages.length,0); assert.ok(after.tasks[0].completedAt);
  assert.equal(after.permissions.assign,false); assert.equal(after.permissions.canSend,false);
  await assert.rejects(act(central,id,"claim"),{status:403});
});

test("importación global solo central deduplica mensajes y conserva sede/asignación legacy sin inventar otra", async t => {
  const {store,db}=await fixture(t); const initial=[snapshot({messages:[message("first")]})];
  await assert.rejects(store.importAttentionSnapshots(analyst,initial),{status:403});
  assert.deepEqual(await store.importAttentionSnapshots(central,initial),{imported:1,messagesImported:1});
  const chat=(await store.getAttentionInbox(central,filters)).conversations[0];
  assert.equal(chat.sedeId,null); assert.equal(chat.assigneeKey,null);
  assert.equal((await store.getAttentionInbox(analyst,filters)).total,0);
  await db.query('UPDATE "AttentionConversation" SET "sedeId"=20,"assigneeKey"=\'seller:100\',"assigneeSellerId"=100 WHERE id=$1',[chat.id]);
  assert.deepEqual(await store.importAttentionSnapshots(central,initial),{imported:0,messagesImported:0});
  const after=(await store.getAttentionDetail(central,chat.id)).conversation;
  assert.equal(after.sedeId,20); assert.equal(after.assigneeKey,"seller:100");
  await assert.rejects(store.importAttentionSnapshots(central,[snapshot({phone:"3009999999"})]),{status:409});
});

test("bandeja ordena por contacto real: historial, cursor y notas no adelantan un chat antiguo", async t => {
  const {store,db,act,create}=await fixture(t);
  const recent=snapshot({externalId:"recent-chat",name:"Contacto reciente",lastContactAt:"2026-10-30T10:00:00Z",
    messages:[{...message("recent","2026-10-30T10:00:00Z"),text:"Último mensaje reciente"}]});
  const older=snapshot({externalId:"older-chat",name:"Contacto anterior",lastContactAt:"2026-10-29T10:00:00Z",
    messages:[{...message("older-latest","2026-10-29T10:00:00Z"),text:"Último mensaje anterior"}]});
  await store.importAttentionSnapshots(central,[recent,older]);
  const initial=(await store.getAttentionInbox(central,filters)).conversations;
  const oldId=initial.find(chat=>chat.name===older.name).id;
  await db.query(`UPDATE "AttentionConversation" SET "updatedAt"='2000-01-01T00:00:00Z' WHERE "externalId"=$1`,[recent.externalId]);
  const check=async()=>{
    const chats=(await store.getAttentionInbox(central,filters)).conversations;
    assert.deepEqual(chats.slice(0,2).map(chat=>chat.name),[recent.name,older.name]);
    assert.ok(new Date(chats[1].updatedAt)>new Date(chats[0].updatedAt),"la sincronización técnica del chat antiguo es más reciente");
    assert.equal(chats[1].lastContactAt,"2026-10-29T10:00:00.000Z");
    assert.equal(chats[1].preview,"Último mensaje anterior","una página histórica no reemplaza la vista previa más reciente");
  };
  await store.importAttentionSnapshots(central,[{...older,historyCursor:"historical-page",lastContactAt:"2026-10-01T10:00:00Z",
    messages:[{...message("historical","2026-10-01T10:00:00Z"),text:"Mensaje histórico"}]}]);
  await check();
  await store.importAttentionSnapshots(central,[{...older,historyCursor:"next-page",messages:[]}]);
  await check();
  await act(central,oldId,"note",{text:"Nota interna posterior"});
  await check();
  const internal=await create();
  await check();
  assert.equal((await store.getAttentionInbox(central,filters)).conversations.at(-1).id,internal.id);
});

test("Meta opaco sin teléfono sigue siendo chat real sin identificar cliente y acepta teléfono verificable posterior", async t => {
  const {store,assign,act}=await fixture(t);
  await store.importAttentionSnapshots(central,[snapshot({phone:null,name:null,messages:[message("meta-inbound")]})]);
  const {id}=(await store.getAttentionInbox(central,filters)).conversations[0]; await assign(id);
  const detail=await store.getAttentionDetail(analyst,id);
  assert.equal(detail.conversation.phone,null); assert.equal(detail.conversation.name,"Contacto de WhatsApp");
  assert.equal(detail.customer.match,"none"); assert.equal(detail.messages.length,1);
  await assert.rejects(act(central,id,"link",{creditId:1}),{status:403});
  await store.importAttentionSnapshots(central,[snapshot()]);
  assert.equal((await store.getAttentionDetail(central,id)).conversation.phone,"+573001234567");
  await store.importAttentionSnapshots(central,[snapshot({phone:null})]);
  assert.equal((await store.getAttentionDetail(central,id)).conversation.phone,"+573001234567");
});

test("modo desconocido nuevo no deja una etiqueta IA obsoleta", async t => {
  const {store}=await fixture(t);
  await store.importAttentionSnapshots(central,[snapshot({mode:"ai"})]);
  const {id}=(await store.getAttentionInbox(central,filters)).conversations[0];
  await store.importAttentionSnapshots(central,[snapshot({mode:"unknown"})]);
  assert.equal((await store.getAttentionDetail(central,id)).conversation.mode,"unknown");
});

test("respuestas rápidas requieren aprobación central y reintentos no duplican", async t => {
  const {store}=await fixture(t); const input={title:"Saludo",text:"Texto aprobado",requestId:randomUUID()};
  await assert.rejects(store.saveAttentionQuickReply(analyst,input),{status:403});
  await store.saveAttentionQuickReply(central,input); await store.saveAttentionQuickReply(central,input);
  assert.equal((await store.getAttentionInbox(analyst,filters)).quickReplies.length,1);
});

test("batch reabre por nuevo inbound posterior a closedAt incluso si notas cambiaron updatedAt", async t => {
  const {store,assign,act,db}=await fixture(t);
  await store.importAttentionSnapshots(central,[snapshot()]);
  const {id}=(await store.getAttentionInbox(central,filters)).conversations[0]; await assign(id);
  await act(analyst,id,"human_request"); await act(analyst,id,"close");
  await db.query(`UPDATE "AttentionConversation" SET "closedAt"='2026-10-30T10:00:00Z' WHERE id=$1`,[id]);
  await act(analyst,id,"note",{text:"Nota tras cerrar"});
  await db.query(`UPDATE "AttentionConversation" SET "updatedAt"='2026-10-30T10:06:00Z' WHERE id=$1`,[id]);
  await store.importAttentionSnapshots(central,[snapshot({messages:[message("old","2026-10-30T09:59:00Z")]})]);
  assert.equal((await store.getAttentionDetail(analyst,id)).conversation.status,"closed");
  const messages=Array.from({length:300},(_,i)=>message(`new-${i}`,"2026-10-30T10:05:00Z"));
  assert.equal((await store.importAttentionSnapshots(central,[snapshot({mode:"human",messages})])).messagesImported,300);
  const after=await store.getAttentionDetail(analyst,id);
  assert.equal(after.conversation.status,"pending"); assert.equal(after.conversation.mode,"human_requested"); assert.equal(after.messages.length,301);
  assert.equal((await store.importAttentionSnapshots(central,[snapshot({mode:"human",messages})])).messagesImported,0);
});

test("notas recientes y tareas pendientes tienen prioridad con truncamiento visible", async t => {
  const {store,create,act,db}=await fixture(t); const {id}=await create();
  const notes=Array.from({length:300},(_,i)=>({id:randomUUID(),text:`Nota ${i}`,createdAt:new Date(Date.UTC(2026,0,1,0,i)).toISOString()}));
  await db.query(`INSERT INTO "AttentionNote"(id,"conversationId",text,author,"userId","createdAt")
    SELECT n.id,$1::uuid,n.text,'Central',1,n."createdAt" FROM jsonb_to_recordset($2::jsonb) AS n(id uuid,text text,"createdAt" timestamptz)`,[id,JSON.stringify(notes)]);
  await act(central,id,"note",{text:"Nota reciente"});
  const tasks=Array.from({length:300},(_,i)=>({id:randomUUID(),title:`Finalizada ${i}`}));
  await db.query(`INSERT INTO "AttentionTask"(id,"conversationId",title,author,"userId","completedAt")
    SELECT t.id,$1::uuid,t.title,'Central',1,now() FROM jsonb_to_recordset($2::jsonb) AS t(id uuid,title text)`,[id,JSON.stringify(tasks)]);
  await act(central,id,"task",{text:"Pendiente",dueAt:"2026-11-01T15:00:00Z"});
  const detail=await store.getAttentionDetail(central,id);
  assert.equal(detail.notesTruncated,true); assert.equal(detail.tasksTruncated,true); assert.equal(detail.notes.length,300);
  assert.equal(detail.notes.at(-1).text,"Nota reciente"); assert.equal(detail.tasks[0].title,"Pendiente");
});

test("checkpoint es global, transaccional y privado de central; errores revierten batch", async t => {
  const {store}=await fixture(t);
  await store.importAttentionSnapshots(central,[snapshot({historyCursor:"opaque-300"}),snapshot({externalId:"other-chat",historyCursor:"other-cursor"})]);
  await assert.rejects(store.getAttentionHistoryCursors(analyst),{status:403});
  const original={"provider-chat":"opaque-300","other-chat":"other-cursor"};
  assert.deepEqual(await store.getAttentionHistoryCursors(central),original);
  await assert.rejects(store.importAttentionSnapshots(central,[snapshot({historyCursor:"opaque-600"}),snapshot({externalId:"zz-invalid",historyCursor:"bad cursor"})]),{status:400});
  assert.deepEqual(await store.getAttentionHistoryCursors(central),original);
  await store.importAttentionSnapshots(central,[snapshot({historyCursor:"opaque-600"})]);
  assert.equal((await store.getAttentionHistoryCursors(central))["provider-chat"],"opaque-600");
  const inbox=await store.getAttentionInbox(central,filters); const detail=await store.getAttentionDetail(central,inbox.conversations[0].id);
  for(const output of [inbox,detail]) assert.ok(!JSON.stringify(output).includes("opaque-")&&!JSON.stringify(output).includes("daptaMessagesCursor"));
});

test("dashboard usa conversaciones inbound únicas por día Bogotá y respeta asignación en todo dato", async t => {
  const {store,assign,act}=await fixture(t);
  const today=(new Date()).toLocaleDateString("en-CA",{timeZone:"America/Bogota"}); const midday=`${today}T17:00:00Z`;
  await store.importAttentionSnapshots(central,[snapshot({messages:[message("a",midday),message("b",midday)]}),snapshot({externalId:"other-chat",messages:[message("c",midday)]})]);
  const chats=(await store.getAttentionInbox(central,filters)).conversations;
  const own=chats.find(c=>c.externalId==="provider-chat"); const other=chats.find(c=>c.externalId==="other-chat");
  await assign(own.id); await assign(other.id,otherAnalyst); await act(analyst,own.id,"note",{text:"Seguimiento"});
  const full=await store.getAttentionInbox(central,{...filters,search:"No existe"});
  assert.equal(full.total,0); assert.equal(full.dashboard.daily.find(d=>d.date===today).count,2);
  assert.equal(full.dashboard.team.find(p=>p.key===analyst.key).assigned,1);
  const scoped=await store.getAttentionInbox(analyst,filters);
  assert.equal(scoped.dashboard.daily.find(d=>d.date===today).count,1); assert.equal(scoped.dashboard.daily.length,7);
  assert.deepEqual(scoped.dashboard.team.map(p=>p.key),[analyst.key]);
  assert.ok(scoped.dashboard.activity.every(a=>a.conversationId===own.id));
  assert.ok(scoped.dashboard.activeConversations.every(c=>c.id===own.id));
});
