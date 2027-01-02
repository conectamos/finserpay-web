import { unrestrictedMetaRateLimitFixture } from "./meta-rate-limit-legacy-fixture.mjs";
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { createJiti } from "jiti";
import sharp from "sharp";
import ExcelJS from "exceljs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const jiti = createJiti(import.meta.url, { alias: { "@": root, "server-only": path.join(root, "node_modules/next/dist/compiled/server-only/empty.js") } });
const { createMetaAttentionAdapter, getMetaAttentionScope, META_ATTENTION_LINE, SARA_MENU_CHOICES, validateMetaAttentionMedia } = await jiti.import("../lib/atencion-meta.ts");
const { readMetaManualTemplate } = await jiti.import("../lib/atencion-meta-templates.ts");
const now = Date.parse("2026-10-30T18:00:00Z");
const env = {
  WHATSAPP_ATTENTION_ACCESS_TOKEN: "test-only-attention-token", WHATSAPP_ATTENTION_APP_SECRET: "test-only-app-secret",
  WHATSAPP_ATTENTION_VERIFY_TOKEN: "test-only-verify-token", WHATSAPP_ATTENTION_PHONE_NUMBER_ID: META_ATTENTION_LINE.phoneNumberId,
  WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID: META_ATTENTION_LINE.wabaId, WHATSAPP_GRAPH_API_VERSION: "v25.0",
  WHATSAPP_ATTENTION_SEND_ENABLED: "true", WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED: "true",
};
const phone = "12025550100";
const input = { recipient: phone, attemptId: "00000000-0000-4000-8000-000000000001", cutoverConfirmed: true, lastInboundAt: "2026-10-30T17:00:00Z", text: "Consulta de prueba" };
const wamid = "wamid.TEST_MESSAGE";
const inbound = { id: wamid, from: phone, timestamp: String(now / 1000 - 60), type: "text", text: { body: "Consulta de prueba" } };
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
const pdf = Buffer.from("%PDF-1.7\nexample\n%%EOF\n");
const xlsxMime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const workbook = new ExcelJS.Workbook(); workbook.addWorksheet("Ventas").addRow(["Informe artificial", 215]);
const xlsx = Buffer.from(await workbook.xlsx.writeBuffer());
// Small stored ZIP fixtures exercise malicious package metadata without extracting any content.
function zipFixture(names = ["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/worksheets/sheet1.xml"]) {
  const locals = [], records = []; let offset = 0;
  for (const name of names) {
    const filename = Buffer.from(name), data = Buffer.from("<fixture/>"); let crc = 0xffffffff;
    for (const byte of data) { crc ^= byte; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); } crc = (crc ^ 0xffffffff) >>> 0;
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(filename.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(filename.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, filename, data); records.push(central, filename); offset += local.length + filename.length + data.length;
  }
  const directory = Buffer.concat(records), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(names.length, 8); end.writeUInt16LE(names.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
function envelope(messages = [inbound], statuses = []) {
  return { object: "whatsapp_business_account", entry: [{ id: META_ATTENTION_LINE.wabaId, changes: [{ field: "messages", value: {
    messaging_product: "whatsapp", metadata: { phone_number_id: META_ATTENTION_LINE.phoneNumberId },
    contacts: [{ wa_id: phone, profile: { name: "Persona de prueba" } }], messages, statuses,
  } }] }] };
}
const businessPhone = META_ATTENTION_LINE.displayPhone.slice(1);
const echo = { ...inbound, id: "wamid.APP_REPLY", from: businessPhone, to: phone, text: { body: "Respuesta desde la app" } };
function echoEnvelope(echoes = [echo]) {
  const body = envelope([], []), change = body.entry[0].changes[0];
  change.field = "smb_message_echoes";
  change.value.message_echoes = echoes;
  return body;
}
const bsuid = "CO.A1b2C3";
const bsuidContact = { user_id: bsuid, profile: { name: "Perfil de prueba", username: "usuario.prueba" } };
function userEnvelope(messages = [{ ...inbound, from: undefined, from_user_id: bsuid }], contacts = [bsuidContact], statuses = []) {
  const body = envelope(messages, statuses); body.entry[0].changes[0].value.contacts = contacts; return body;
}
function sign(body) { const raw = Buffer.from(typeof body === "string" ? body : JSON.stringify(body)); return [raw, `sha256=${createHmac("sha256", env.WHATSAPP_ATTENTION_APP_SECRET).update(raw).digest("hex")}`]; }
function adapter(overrides = {}) { return createMetaAttentionAdapter({ rateLimitGuard: unrestrictedMetaRateLimitFixture, env: { ...env }, now: () => now, fetch: async () => { throw new Error("Unexpected network request"); }, ...overrides }); }
function json(body, status = 200) { return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }); }

test("botón o frase exacta firmada solicita comprobante; otros textos, listas y payloads no autorizan pagos ni identidad",()=>{
  const a=adapter();
  const parse=message=>a.parseWebhook(...sign(envelope([{...inbound,...message}]))).messages[0];
  for(const message of [
    {type:"button",button:{text:"YA REALICE EL PAGO",payload:"credito:999:documento:11111111"}},
    {type:"interactive",interactive:{type:"button_reply",button_reply:{id:"untrusted",title:" Ya realicé el pago "}}},
    {type:"text",text:{body:"YA REALICE EL PAGO"}},
  ]){
    const result=parse(message);assert.equal(result.paymentReceiptRequested,true);
    assert.equal(result.from,phone);assert.equal(result.creditId,undefined);assert.equal(result.document,undefined);
  }
  for(const message of [
    {type:"text",text:{body:"Ya realicé el pago, necesito ayuda"},paymentReceiptRequested:true},
    {type:"button",button:{text:"Necesito ayuda",payload:"YA REALICE EL PAGO"}},
    {type:"interactive",interactive:{type:"list_reply",list_reply:{id:"x",title:"YA REALICE EL PAGO"}}},
  ])assert.equal(parse(message).paymentReceiptRequested,undefined);
  const [raw]=sign(envelope([{...inbound,type:"button",button:{text:"YA REALICE EL PAGO"}}]));
  assert.throws(()=>a.parseWebhook(raw,`sha256=${"0".repeat(64)}`),{status:401});
});
test("an authenticated supported or unsupported edit becomes a document correction candidate, never a financial action",()=>{
  const a=adapter(),original='wamid.document-original';
  const edit={...inbound,id:'wamid.document-edit',type:'edit',context:{id:'wamid.untrusted'},edit:{
    original_message_id:original,message:{type:'text',text:{body:'CC 800000002'}}}};
  const [candidate]=a.parseWebhook(...sign(envelope([edit]))).messages;
  assert.equal(candidate.text,'[Edición de mensaje pendiente de confirmación]');
  assert.deepEqual(candidate.messageEdit,{originalMessageId:original,correctedDocument:'800000002'});
  assert.equal(candidate.replyToId,undefined);
  assert.equal(candidate.paymentReceiptRequested,undefined);
  assert.equal(candidate.welcomePermission,undefined);
  for(const body of ['1985','1234567890123','YA REALICE EL PAGO','pago de 800000002','CC 800000002 y 800000003']){
    const [onlyPending]=a.parseWebhook(...sign(envelope([{...edit,edit:{...edit.edit,message:{type:'text',text:{body}}}}]))).messages;
    assert.deepEqual(onlyPending.messageEdit,{originalMessageId:original});
  }
  const unsupported={...edit,type:'unsupported',unsupported:{type:'edit'},errors:[{code:131051}]};
  const [withheld]=a.parseWebhook(...sign(envelope([unsupported]))).messages;
  assert.deepEqual(withheld.messageEdit,{});
  assert.equal(withheld.text,candidate.text);
  for(const invalid of [{...edit,edit:{}},{...edit,edit:{...edit.edit,original_message_id:edit.id}},
    {...unsupported,unsupported:{type:'unknown'}},{...unsupported,errors:[{code:99999}]},{...edit,group_id:'group'}])
    assert.deepEqual(a.parseWebhook(...sign(envelope([invalid]))).messages,[]);
  const [raw]=sign(envelope([edit]));
  assert.throws(()=>a.parseWebhook(raw,`sha256=${'0'.repeat(64)}`),{status:401});
  assert.deepEqual(a.parseWebhook(...sign(echoEnvelope([{...echo,type:'edit',edit:edit.edit}]))).messages,[]);
});

test("CRM imports a corrected cédula as a separate same-contact event and fences unavailable, foreign and ambiguous edits",async()=>{
 const {PGlite}=await import('@electric-sql/pglite');
 const {createAttentionMetaStore}=await jiti.import('../lib/atencion-meta-storage.ts');
 const db=new PGlite();
 try{
   await db.exec('CREATE TABLE "Usuario"(id integer PRIMARY KEY); CREATE TABLE "Vendedor"(id integer PRIMARY KEY); CREATE TABLE "Sede"(id integer PRIMARY KEY); CREATE TABLE "Credito"(id integer PRIMARY KEY);');
   await db.exec(readFileSync(new URL('../scripts/setup-atencion.sql',import.meta.url),'utf8'));
   await db.exec("SET TIME ZONE 'America/Bogota'");
   const database=sql=>({$queryRawUnsafe:async(query,...args)=>(await sql.query(query,args)).rows,$transaction:fn=>sql.transaction(tx=>fn(database(tx)))});
   const a=adapter(),scope=getMetaAttentionScope(env),owner='573000000010',other='573000000011',opaque='CO.EditFixture';
   const store=createAttentionMetaStore(database(db),{scope,
     onPaymentReceiptRequested:()=>assert.fail('A correction cannot authorize a receipt'),
     onReminderOptOut:(_db,event)=>assert.equal(event.message.messageEdit,undefined)});
   const time=delta=>String(now/1000+delta);
   const source=(from,id,text,delta=-120)=>({id,from,...(from===opaque?{from:undefined,from_user_id:opaque}:{}),timestamp:time(delta),type:'text',text:{body:text}});
   const edit=(from,id,original,document,delta=-70)=>({...source(from,id,'',delta),type:'edit',edit:{original_message_id:original,message:{type:'text',text:{body:document}}}});
   const parse=(from,messages)=>a.parseWebhook(...sign(userEnvelope(messages,[from===opaque?{user_id:from}:{wa_id:from}])));
   const row=async providerId=>(await db.query('SELECT "conversationId",text,"replyToWamid" FROM "AttentionMessage" WHERE "metaWamid"=$1',[providerId])).rows[0];
   const pending='[Edición de mensaje pendiente de confirmación]';
   const first=source(owner,'wamid.cc-original','800000001'),correction=edit(owner,'wamid.cc-edited',first.id,'800000002');
   // Delivery order in one signed batch may place the edit before its source.
   assert.equal((await store.ingest(parse(owner,[correction,first]))).messagesImported,2);
   assert.equal((await store.ingest(parse(owner,[correction]))).messagesImported,0);
   const original=await row(first.id),corrected=await row(correction.id);
   assert.equal(original.text,'800000001');
   const [epoch]=(await db.query('SELECT (extract(epoch FROM "sentAt")*1000)::bigint AS ms FROM "AttentionMessage" WHERE "metaWamid"=$1',[first.id])).rows;
   assert.equal(Number(epoch.ms),now-120000);
   assert.deepEqual(corrected,{conversationId:original.conversationId,text:'Cédula corregida: 800000002',replyToWamid:first.id});
   const newCorrection=edit(owner,'wamid.cc-edited-new',first.id,'800000003',-60);
   assert.equal((await store.ingest(parse(owner,[newCorrection]))).messagesImported,1);
   assert.equal((await row(newCorrection.id)).text,'Cédula corregida: 800000003');
   const stale=edit(owner,'wamid.cc-edited-stale',first.id,'800000004',-65);
   assert.equal((await store.ingest(parse(owner,[stale]))).messagesImported,0);
   assert.equal(await row(stale.id),undefined);
   const ambiguous=edit(owner,'wamid.cc-edited-tie',first.id,'800000005',-60);
   assert.equal((await store.ingest(parse(owner,[ambiguous]))).messagesImported,1);
   assert.equal((await row(ambiguous.id)).text,pending);
   const missing=edit(owner,'wamid.cc-missing','wamid.unknown','800000007',-50);
   const foreign=edit(other,'wamid.cc-foreign',first.id,'800000008',-45);
   for(const [from,event] of [[owner,missing],[other,foreign]]){
     assert.equal((await store.ingest(parse(from,[event]))).messagesImported,1);
     const stored=await row(event.id);
     assert.equal(stored.text,pending);assert.equal(stored.replyToWamid,null);
   }
   assert.notEqual((await row(foreign.id)).conversationId,original.conversationId);
   const withheld={...source(owner,'wamid.cc-withheld','',-40),type:'unsupported',unsupported:{type:'edit'},errors:[{code:131051}]};
   assert.equal((await store.ingest(parse(owner,[withheld]))).messagesImported,1);
   assert.equal((await store.ingest(parse(owner,[withheld]))).messagesImported,0);
   assert.equal((await row(withheld.id)).text,pending);
   const opaqueSource=source(opaque,'wamid.opaque-cc','800000009'),opaqueEdit=edit(opaque,'wamid.opaque-cc-edit',opaqueSource.id,'800000010');
   assert.equal((await store.ingest(parse(opaque,[opaqueSource,opaqueEdit]))).messagesImported,2);
   assert.deepEqual(await row(opaqueEdit.id),{conversationId:(await row(opaqueSource.id)).conversationId,text:'Cédula corregida: 800000010',replyToWamid:opaqueSource.id});
   assert.deepEqual((await db.query('SELECT phone FROM "AttentionConversation" WHERE id=$1',[(await row(opaqueSource.id)).conversationId])).rows,[{phone:null}]);
   const audits=(await db.query(`SELECT metadata FROM "AttentionAudit" WHERE action='META_MESSAGE_EDIT_RECEIVED'`)).rows;
   assert.equal(audits.length,7);assert.ok(audits.every(item=>Object.keys(item.metadata).sort().join(',')==='correctedDocumentAvailable,targetLinked'));
   assert.equal(audits.filter(item=>item.metadata.correctedDocumentAvailable).length,3);
 }finally{await db.close()}
});
test("legacy signed Sara rows retain their original meaning including logout at index five",()=>{
 const context={id:"wamid.sara-menu"},matches=["PAGAR CUOTA","MEDIOS DE PAGOS","LIQUIDAR DEUDA","COPIA DE RECIBO","EXTENSIÓN FECHA DE PAGO","CERRAR SESIÓN"];
 const a=adapter();
 const selected=(id,title,replyContext=context)=>({...inbound,type:"interactive",context:replyContext,
   interactive:{type:"list_reply",list_reply:{id,title,description:"untrusted description"}}});
 for(const [index,title] of matches.entries()){
   const id="sara."+input.attemptId+"."+index;
   const result=a.parseWebhook(...sign(envelope([selected(id,title)]))).messages[0];
   assert.equal(result.type,"text");
   assert.equal(result.text,title);
   assert.equal(result.replyToId,context.id);
   assert.deepEqual(result.saraMenuSelection,{id,title});
   assert.equal(result.paymentReceiptRequested,undefined);
   assert.equal(result.welcomePermission,undefined);
   assert.ok(!JSON.stringify(result).includes("untrusted description"));
 }
 for(const message of [selected("RUN_COMMAND",matches[0]),selected("sara."+input.attemptId+".4",matches[0]),
  selected("sara."+input.attemptId+".6",matches[0]),selected("sara."+input.attemptId+".0",matches[0],{})]){
   const result=a.parseWebhook(...sign(envelope([message]))).messages[0];
   assert.equal(result.text,matches[0]);assert.equal(result.saraMenuSelection,undefined);
 }
 for(const message of [selected("sara."+input.attemptId+".5",matches[0]),selected("sara."+input.attemptId+".0",matches[5]),
   selected("sara."+input.attemptId+".5",matches[5],{}),selected("RUN_COMMAND","Cerrar sesión"),selected("RUN_COMMAND","OLVIDAR ESTE WHATSAPP")]){
   assert.deepEqual(a.parseWebhook(...sign(envelope([message]))).messages,[]);
 }
 const [raw]=sign(envelope([selected("sara."+input.attemptId+".0",matches[0])]));
 assert.throws(()=>a.parseWebhook(raw,`sha256=${"0".repeat(64)}`),{status:401});
});
test("versioned Sara rows require the exact title, index, context and signature",()=>{
 const titles=["PAGAR CUOTA","MEDIOS DE PAGOS","RECOGER DEUDA","DESCARGAR ÚLTIMO RECIBO","EXTENSIÓN FECHA DE PAGO",
   "CUOTAS PENDIENTES","HISTORIAL DE PAGOS","ASESOR","CERRAR SESIÓN"];
 assert.deepEqual([...SARA_MENU_CHOICES],titles);
 const a=adapter(),prefix="sara-v2."+input.attemptId+".";
 const parse=(id,title,context={id:"wamid.menu-v2"},type="list_reply")=>{
   const message={...inbound,type:"interactive",context,interactive:{type,[type]:{id,title,description:"untrusted body"}}};
   return a.parseWebhook(...sign(envelope([message]))).messages;
 };
 for(const [i,title] of titles.entries()){
   const id=prefix+i;
   const [message]=parse(id,title);
   assert.deepEqual(message.saraMenuSelection,{id,title});
   assert.equal(message.text,title);
   assert.equal(message.replyToId,"wamid.menu-v2");
   assert.equal(message.paymentReceiptRequested,undefined);
   assert.equal(message.welcomePermission,undefined);
   assert.ok(!JSON.stringify(message).includes("untrusted body"));
   assert.deepEqual(parse(id,titles[(i+1)%titles.length]),[]);
   assert.deepEqual(parse(id,title,{}),[]);
   assert.deepEqual(parse(id,title,undefined,"button_reply"),[]);
 }
 for(const [id,title] of [[prefix+5,"CERRAR SESIÓN"],["sara."+input.attemptId+".5","CUOTAS PENDIENTES"],
   [prefix+9,"ASESOR"],[prefix+"01","MEDIOS DE PAGOS"],[prefix+"4.extra",titles[4]],
   ["sara-v2.invalid.6",titles[6]],["sara-v3."+input.attemptId+".7","ASESOR"],
   ["not-a-menu","CERRAR SESIÓN"],["not-a-menu","DESCARGAR ÚLTIMO RECIBO"]])assert.deepEqual(parse(id,title),[]);
});

test("only an authenticated list from Sara's delivered menu in this chat becomes a canonical CRM command",async()=>{
 const {PGlite}=await import('@electric-sql/pglite');
 const {createAttentionMetaStore}=await jiti.import('../lib/atencion-meta-storage.ts');
 const {saraIdentifiedMenu}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts');
 const db=new PGlite();
 try{
   await db.exec('CREATE TABLE "Usuario"(id integer PRIMARY KEY); CREATE TABLE "Vendedor"(id integer PRIMARY KEY); CREATE TABLE "Sede"(id integer PRIMARY KEY); CREATE TABLE "Credito"(id integer PRIMARY KEY);');
   await db.exec(readFileSync(new URL('../scripts/setup-atencion.sql',import.meta.url),'utf8'));
   await db.exec('ALTER TABLE "AttentionMetaOutbox" ALTER COLUMN "userId" DROP NOT NULL');
   const database=sql=>({$queryRawUnsafe:async(query,...args)=>(await sql.query(query,args)).rows,$transaction:fn=>sql.transaction(tx=>fn(database(tx)))});
   const scope=getMetaAttentionScope(env),a=adapter();
   const store=createAttentionMetaStore(database(db),{scope,onPaymentReceiptRequested:()=>assert.fail('An option cannot authorize sending a receipt')});
   const contact='573000000010',other='573000000011',prompt='wamid.menu-v2';
   const parse=(from,extra={})=>a.parseWebhook(...sign(userEnvelope(
     [{...inbound,id:'wamid.'+randomUUID(),from,...extra}],[{wa_id:from}])));
   for(const from of [contact,other])assert.equal((await store.ingest(parse(from))).messagesImported,1);
   const [{id:chat}]=(await db.query('SELECT id FROM "AttentionConversation" WHERE phone=$1',['+'+contact])).rows;
   const messageId=randomUUID(),sentAt=new Date(now-120000).toISOString();
   await db.query(`INSERT INTO "AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt",author,"metaWamid","metaPhoneNumberId","deliveryStatus")
     VALUES($1,$2,$3,'outbound',$4,$5,'Sara · MOVIL AI',$6,$7,'read')`,[messageId,chat,'meta:'+prompt,saraIdentifiedMenu,sentAt,prompt,scope.phoneNumberId]);
   await db.query(`INSERT INTO "AttentionMetaOutbox"(id,"conversationId","actorKey","authorName","requestId",fingerprint,"conversationVersion","phoneNumberId","wabaId","contactId",text,status,"sendStartedAt","acceptedAt",wamid,"messageId")
     VALUES($1,$2,'SYSTEM_MOVIL','Sara · MOVIL AI',$3,'test',1,$4,$5,$6,$7,'delivered',$8,$8,$9,$10)`,
     [input.attemptId,chat,randomUUID(),scope.phoneNumberId,scope.wabaId,contact,saraIdentifiedMenu,sentAt,prompt,messageId]);
   const select=(index,{from=contact,attempt=input.attemptId,reply=prompt,version='sara-v2',title=SARA_MENU_CHOICES[index]}={})=>
     parse(from,{type:'interactive',context:{id:reply},interactive:{type:'list_reply',list_reply:{id:version+'.'+attempt+'.'+index,title}}});
   const altered=select(3);altered.messages[0].text='CERRAR SESIÓN';
   for(const event of [select(5,{from:other}),select(3,{attempt:randomUUID()}),select(2,{reply:'wamid.other'}),altered])
     assert.equal((await store.ingest(event)).messagesImported,0);
   await db.query("UPDATE \"AttentionMetaOutbox\" SET status='failed'");
   assert.equal((await store.ingest(select(7))).messagesImported,0);
   await db.query("UPDATE \"AttentionMetaOutbox\" SET status='read'");
   const check=async(event,expected)=>{
     assert.equal((await store.ingest(event)).messagesImported,1);
     assert.equal((await store.ingest(event)).messagesImported,0);
     const rows=(await db.query('SELECT text,"replyToWamid" FROM "AttentionMessage" WHERE "conversationId"=$1 AND "metaWamid"=$2',[chat,event.messages[0].id])).rows;
     assert.deepEqual(rows,[{text:expected,replyToWamid:prompt}]);
   };
   const commands=['PAGAR CUOTA','MEDIOS DE PAGOS','LIQUIDAR DEUDA','COPIA DE RECIBO','Extensión fecha de pago',
     'Cuántas cuotas debo','Mis pagos','Quiero hablar con un asesor','Cerrar sesión'];
   for(const [i,expected] of commands.entries())await check(select(i),expected);
   await check(select(5,{version:'sara',title:'CERRAR SESIÓN'}),'Cerrar sesión');
 }finally{await db.close()}
});

test("Sara menu binds an opaque-only sender to its exact delivered prompt and rejects ambiguous identities",async()=>{
 const {PGlite}=await import('@electric-sql/pglite');
 const {createAttentionMetaStore}=await jiti.import('../lib/atencion-meta-storage.ts');
 const {saraIdentifiedMenu}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts');
 const db=new PGlite();
 try{
   await db.exec('CREATE TABLE "Usuario"(id integer PRIMARY KEY); CREATE TABLE "Vendedor"(id integer PRIMARY KEY); CREATE TABLE "Sede"(id integer PRIMARY KEY); CREATE TABLE "Credito"(id integer PRIMARY KEY);');
   await db.exec(readFileSync(new URL('../scripts/setup-atencion.sql',import.meta.url),'utf8'));
   await db.exec('ALTER TABLE "AttentionMetaOutbox" ALTER COLUMN "userId" DROP NOT NULL');
   const database=sql=>({$queryRawUnsafe:async(query,...args)=>(await sql.query(query,args)).rows,$transaction:fn=>sql.transaction(tx=>fn(database(tx)))});
   const scope=getMetaAttentionScope(env),a=adapter();
   const store=createAttentionMetaStore(database(db),{scope,onPaymentReceiptRequested:()=>assert.fail('A menu choice cannot authorize receipts')});
   const contact='CO.MenuFixture',other='CO.OtherFixture',prompt='wamid.opaque-menu';
   const parse=(from,extra={})=>a.parseWebhook(...sign(userEnvelope(
     [{...inbound,id:'wamid.'+randomUUID(),from:undefined,from_user_id:from,...extra}],[{user_id:from}])));
   for(const from of [contact,other])assert.equal((await store.ingest(parse(from))).messagesImported,1);
   const [{conversationId:chat}]=(await db.query('SELECT "conversationId" FROM "AttentionMetaBinding" WHERE "contactId"=$1',[contact])).rows;
   const [{conversationId:otherChat}]=(await db.query('SELECT "conversationId" FROM "AttentionMetaBinding" WHERE "contactId"=$1',[other])).rows;
   const messageId=randomUUID(),sentAt=new Date(now-120000).toISOString();
   await db.query(`INSERT INTO "AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt",author,"metaWamid","metaPhoneNumberId","deliveryStatus")
     VALUES($1,$2,$3,'outbound',$4,$5,'Sara · MOVIL AI',$6,$7,'read')`,[messageId,chat,'meta:'+prompt,saraIdentifiedMenu,sentAt,prompt,scope.phoneNumberId]);
   await db.query(`INSERT INTO "AttentionMetaOutbox"(id,"conversationId","actorKey","authorName","requestId",fingerprint,"conversationVersion","phoneNumberId","wabaId","contactId",text,status,"sendStartedAt","acceptedAt",wamid,"messageId")
     VALUES($1,$2,'SYSTEM_MOVIL','Sara · MOVIL AI',$3,'test',1,$4,$5,$6,$7,'delivered',$8,$8,$9,$10)`,
     [input.attemptId,chat,randomUUID(),scope.phoneNumberId,scope.wabaId,contact,saraIdentifiedMenu,sentAt,prompt,messageId]);
   const select=(index,{from=contact,attempt=input.attemptId,reply=prompt,title=SARA_MENU_CHOICES[index]}={})=>
     parse(from,{type:'interactive',context:{id:reply},interactive:{type:'list_reply',list_reply:{id:'sara-v2.'+attempt+'.'+index,title}}});
   const reject=async(event)=>assert.equal((await store.ingest(event)).messagesImported,0);
   for(const event of [select(3,{from:other}),select(2,{attempt:randomUUID()}),select(2,{reply:'wamid.wrong-context'})])await reject(event);
   await db.query(`UPDATE "AttentionMetaOutbox" SET status='accepted' WHERE id=$1`,[input.attemptId]);
   await reject(select(2));
   await db.query(`UPDATE "AttentionMetaOutbox" SET status='read' WHERE id=$1`,[input.attemptId]);
   const addBinding=async(conversation,contactId,phoneNumberId=scope.phoneNumberId,wabaId=scope.wabaId)=>{
     const id=randomUUID();
     await db.query(`INSERT INTO "AttentionMetaBinding"(id,"conversationId","phoneNumberId","wabaId","contactId") VALUES($1,$2,$3,$4,$5)`,[id,conversation,phoneNumberId,wabaId,contactId]);
     return id;
   };
   for(const candidate of [[chat,'CO.AmbiguousFixture'],[chat,'CO.ForeignFixture','99999999999','99999999999']]){
     const binding=await addBinding(...candidate);
     await reject(select(2));
     await db.query('DELETE FROM "AttentionMetaBinding" WHERE id=$1',[binding]);
   }
   // A distinct business line cannot be used to recover this chat's prompt.
   await addBinding(otherChat,contact,'99999999999','99999999999');
   for(const [index,command] of [[2,'LIQUIDAR DEUDA'],[4,'Extensión fecha de pago'],[8,'Cerrar sesión']]){
     const event=select(index);
     assert.equal((await store.ingest(event)).messagesImported,1);
     assert.equal((await store.ingest(event)).messagesImported,0);
     assert.deepEqual((await db.query(`SELECT text,"replyToWamid" FROM "AttentionMessage" WHERE "conversationId"=$1 AND "metaWamid"=$2`,[chat,event.messages[0].id])).rows,[{text:command,replyToWamid:prompt}]);
   }
   assert.deepEqual((await db.query('SELECT phone FROM "AttentionConversation" WHERE id=$1',[chat])).rows,[{phone:null}]);
 }finally{await db.close()}
});

function transportMock(options = {}) {
  const requests = [];
  const transport = async (url, init) => {
    const parsed = new URL(url); requests.push({ url: parsed, init });
    assert.equal(init.redirect, "error"); assert.equal(init.cache, "no-store");
    assert.equal(init.headers.Authorization, `Bearer ${env.WHATSAPP_ATTENTION_ACCESS_TOKEN}`);
    assert.equal(parsed.searchParams.has("access_token"), false);
    if (options.custom) { const response = await options.custom(parsed, init); if (response) return response; }
    assert.equal(parsed.origin, "https://graph.facebook.com");
    if (parsed.pathname === `/v25.0/${META_ATTENTION_LINE.phoneNumberId}`) return json({ id: META_ATTENTION_LINE.phoneNumberId, display_phone_number: META_ATTENTION_LINE.displayPhone });
    if (parsed.pathname.endsWith("/phone_numbers")) return json({ data: [{ id: META_ATTENTION_LINE.phoneNumberId, display_phone_number: META_ATTENTION_LINE.displayPhone }] });
    if (parsed.pathname.endsWith("/messages")) return json({ messaging_product: "whatsapp", contacts: [{ input: phone, wa_id: phone }], messages: [{ id: wamid }] });
    if (parsed.pathname.endsWith("/media")) return json({ id: "1234567890" });
    throw new Error("Unexpected mock request");
  };
  return { requests, transport };
}
function mediaMock(overrides = {}) {
  const bytes = overrides.bytes ?? png; const type = overrides.type ?? "image/png";
  return transportMock({ custom: async (url, init) => {
    if (url.pathname === "/v25.0/1234567890") {
      assert.equal(url.searchParams.get("phone_number_id"), META_ATTENTION_LINE.phoneNumberId);
      return json({ id: "1234567890", mime_type: type, file_size: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"), url: "https://lookaside.fbsbx.com/whatsapp_business/attachments/?signed=private", ...overrides.metadata });
    }
    if (url.hostname === "lookaside.fbsbx.com") return overrides.binary?.(url, init) ?? new Response(bytes, { headers: { "content-type": type } });
  } });
}

test("dedicated configuration never falls back to OTP; safe status and scope", () => {
  assert.equal(adapter().status().canSend, true);
  const wrong = adapter({ env: { WHATSAPP_ACCESS_TOKEN: "test-only-other", WHATSAPP_PHONE_NUMBER_ID: META_ATTENTION_LINE.phoneNumberId } });
  assert.equal(wrong.status().configured, false); assert.equal(getMetaAttentionScope({}), null);
  assert.deepEqual(getMetaAttentionScope(env), { phoneNumberId: META_ATTENTION_LINE.phoneNumberId, wabaId: META_ATTENTION_LINE.wabaId });
  assert.equal(JSON.stringify(adapter().status()).includes(env.WHATSAPP_ATTENTION_ACCESS_TOKEN), false);
});
test("challenge requires exact mode, token and singular parameters", () => {
  const params = new URLSearchParams({ "hub.mode": "subscribe", "hub.verify_token": env.WHATSAPP_ATTENTION_VERIFY_TOKEN, "hub.challenge": "123456" });
  assert.equal(adapter().verifyWebhookChallenge(params), "123456");
  params.append("hub.challenge", "999"); assert.throws(() => adapter().verifyWebhookChallenge(params), { code: "INVALID_CHALLENGE" });
});
test("HMAC verifies exact raw bytes before parsing, no forged scope or invalid JSON", () => {
  const [raw, signature] = sign(envelope());
  assert.equal(adapter().parseWebhook(raw, signature).messages.length, 1);
  assert.throws(() => adapter().parseWebhook(Buffer.concat([raw, Buffer.from(" ")]), signature), { code: "INVALID_SIGNATURE" });
  assert.throws(() => adapter().parseWebhook(raw, null), { code: "INVALID_SIGNATURE" });
  assert.throws(() => adapter().parseWebhook(...sign("{")), { code: "INVALID_WEBHOOK" });
  assert.throws(() => adapter().parseWebhook(Buffer.alloc(1024 * 1024 + 1), signature), { code: "WEBHOOK_TOO_LARGE" });
});
test("webhooks import only expected WABA and phone, contacts matched by wa_id", () => {
  const body = envelope(); body.entry.unshift({ ...body.entry[0], id: "0000000000" });
  body.entry[1].changes.unshift({ field: "messages", value: { ...body.entry[1].changes[0].value, metadata: { phone_number_id: "0000000000" } } });
  const events = adapter().parseWebhook(...sign(body));
  assert.equal(events.messages.length, 1); assert.equal(events.ignored, 2);
  assert.equal(events.messages[0].phone, `+${phone}`); assert.equal(events.messages[0].name, "Persona de prueba");
  assert.equal(events.messages[0].timestamp, "2026-10-30T17:59:00.000Z");
});
test("media and delivery DTOs exclude URLs/payloads and preserve correlation UUID", () => {
  const body = envelope([{ ...inbound, type: "image", text: undefined, image: { id: "1234567890", mime_type: "image/png", caption: "Prueba", url: "https://untrusted.invalid/private" } }],
    [{ id: wamid, recipient_id: phone, timestamp: inbound.timestamp, status: "delivered", biz_opaque_callback_data: input.attemptId, errors: [{ code: 131000, message: "private provider payload" }] }]);
  const events = adapter().parseWebhook(...sign(body));
  assert.equal(events.messages[0].media.id, "1234567890"); assert.equal(events.statuses[0].requestId, input.attemptId);
  assert.deepEqual(events.statuses[0].errorCodes, [131000]); assert.equal(JSON.stringify(events).includes("private"), false);
});
test("BSUID-only inbound retains its opaque identifier, separate profile and username without fabricating a phone", () => {
  const body = userEnvelope([
    { ...inbound, from: undefined, from_user_id: bsuid },
    { ...inbound, id: "wamid.SECOND_USER", from: undefined, from_user_id: "US.SecondUser" },
  ], [
    { wa_id: "12025550199", user_id: "US.Unrelated", profile: { name: "No corresponde", username: "no.corresponde" } },
    { user_id: "US.SecondUser", profile: { name: "Segundo perfil", username: "segundo.usuario" } }, bsuidContact,
  ]);
  const events = adapter().parseWebhook(...sign(body));
  assert.equal(events.ignored, 0); assert.equal(events.messages.length, 2);
  assert.equal(events.messages[0].from, bsuid); assert.equal(events.messages[0].userId, bsuid); assert.equal(events.messages[0].phone, null);
  assert.equal(events.messages[0].name, "Perfil de prueba"); assert.equal(events.messages[0].username, "usuario.prueba");
  assert.equal(events.messages[1].from, "US.SecondUser"); assert.equal(events.messages[1].name, "Segundo perfil");
  const noContact = adapter().parseWebhook(...sign(userEnvelope(undefined, []))).messages[0];
  assert.equal(noContact.from, bsuid); assert.equal(noContact.phone, null); assert.equal(noContact.name, null); assert.equal(noContact.username, undefined);
});
test("coherent phone plus BSUID remains the phone conversation and never selects another contact by position", () => {
  const body = userEnvelope([{ ...inbound, from_user_id: bsuid }], [
    { wa_id: "12025550199", user_id: "US.Unrelated", profile: { name: "No corresponde" } },
    { ...bsuidContact, wa_id: phone },
  ]);
  const message = adapter().parseWebhook(...sign(body)).messages[0];
  assert.equal(message.from, phone); assert.equal(message.phone, `+${phone}`); assert.equal(message.userId, bsuid);
  assert.equal(message.name, bsuidContact.profile.name); assert.equal(message.username, bsuidContact.profile.username);
  const legacy = adapter().parseWebhook(...sign(userEnvelope([inbound], [{ ...bsuidContact, wa_id: phone }]))).messages[0];
  assert.equal(legacy.from, phone); assert.equal(legacy.userId, undefined, "a missing message-level BSUID does not learn a contact alias");
});
test("BSUID media retains the real attachment and caption for image, audio, video, document and sticker", () => {
  for (const [type, mime_type] of [["image", "image/png"], ["audio", "audio/ogg"], ["video", "video/mp4"], ["document", "application/pdf"], ["sticker", "image/webp"]]) {
    const body = userEnvelope([{ ...inbound, from: undefined, from_user_id: bsuid, type, text: undefined,
      [type]: { id: "1234567890", mime_type, caption: "Adjunto de prueba", url: "https://untrusted.invalid/file" } }]);
    const events = adapter().parseWebhook(...sign(body)), message = events.messages[0];
    assert.equal(events.ignored, 0); assert.equal(message.from, bsuid); assert.equal(message.phone, null);
    assert.equal(message.type, type); assert.equal(message.media.id, "1234567890"); assert.equal(message.media.url, undefined);
  }
});
test("ambiguous or contradictory contact pairs and malformed identifiers are ignored without guessing a phone", () => {
  const both = { ...inbound, from_user_id: bsuid }, hidden = { ...inbound, from: undefined, from_user_id: bsuid };
  for (const [message, contacts] of [
    [both, [{ wa_id: phone, user_id: "US.Other" }]],
    [both, [{ wa_id: "12025550199", user_id: bsuid }]],
    [both, [{ wa_id: phone, user_id: bsuid }, { wa_id: phone, user_id: "US.Other" }]],
    [inbound, [{ wa_id: phone, user_id: bsuid }, { wa_id: phone, user_id: "US.Other" }]],
    [hidden, [{ wa_id: phone, user_id: bsuid }, { wa_id: "12025550199", user_id: bsuid }]],
    [both, [{ wa_id: phone, user_id: "CO.invalid_id" }]],
    [hidden, [{ wa_id: "not-a-phone", user_id: bsuid }]],
    [{ ...hidden, from: "" }, []], [{ ...hidden, from_user_id: "+CO.A1" }, []],
    [{ ...hidden, from_user_id: "CO.ENT.A1" }, []], [{ ...hidden, from_user_id: `CO.${"a".repeat(129)}` }, []],
  ]) {
    const events = adapter().parseWebhook(...sign(userEnvelope([message], contacts)));
    assert.equal(events.messages.length, 0); assert.equal(events.ignored, 1);
  }
});
test("BSUID parsing preserves raw signatures and fixed scope and rejects group messages", () => {
  const body = userEnvelope(), signed = sign(body);
  assert.throws(() => adapter().parseWebhook(Buffer.concat([signed[0], Buffer.from(" ")]), signed[1]), { code: "INVALID_SIGNATURE" });
  for (const change of [
    b => { b.entry[0].id = "0000000000"; },
    b => { b.entry[0].changes[0].value.metadata.phone_number_id = "0000000000"; },
    b => { b.entry[0].changes[0].value.messages[0].group_id = "group"; },
    b => { b.entry[0].changes[0].value.group_id = "group"; },
  ]) {
    const other = structuredClone(body); change(other);
    const events = adapter().parseWebhook(...sign(other)); assert.equal(events.messages.length, 0); assert.equal(events.ignored, 1);
  }
});
test("BSUID app echoes and statuses remain outbound and do not manufacture a customer phone or author", () => {
  const echoBody = echoEnvelope([{ ...echo, to: undefined, to_user_id: bsuid }]);
  echoBody.entry[0].changes[0].value.contacts = [bsuidContact];
  const echoed = adapter().parseWebhook(...sign(echoBody));
  assert.deepEqual(echoed.messages, []); assert.equal(echoed.echoes[0].from, businessPhone); assert.equal(echoed.echoes[0].to, bsuid);
  assert.equal(echoed.echoes[0].phone, null); assert.equal(echoed.echoes[0].name, null); assert.equal(echoed.echoes[0].userId, bsuid);
  assert.equal(echoed.echoes[0].username, "usuario.prueba");
  const events = adapter().parseWebhook(...sign(userEnvelope([], [bsuidContact], [
    { id: wamid, recipient_user_id: bsuid, timestamp: inbound.timestamp, status: "read", biz_opaque_callback_data: input.attemptId },
  ])));
  assert.equal(events.ignored, 0); assert.deepEqual(events.messages, []); assert.equal(events.statuses[0].recipient, bsuid);
  assert.equal(events.statuses[0].userId, bsuid); assert.equal(events.statuses[0].requestId, input.attemptId);
  const failed = envelope([], [{ id: wamid, recipient_id: phone, timestamp: inbound.timestamp, status: "failed", errors: [{ code: 131000 }] }]);
  delete failed.entry[0].changes[0].value.contacts;
  assert.equal(adapter().parseWebhook(...sign(failed)).statuses[0].recipient, phone);
});
test("BSUID echo/status pairs remain coherent and a known self-contact cannot become a customer echo", () => {
  for (const contacts of [[{ wa_id: phone, user_id: "CO.OtherUser" }], [{ wa_id: "12025550199", user_id: bsuid }]]) {
    const echoBody = echoEnvelope([{ ...echo, to_user_id: bsuid }]); echoBody.entry[0].changes[0].value.contacts = contacts;
    const echoed = adapter().parseWebhook(...sign(echoBody)); assert.equal(echoed.echoes.length, 0); assert.equal(echoed.ignored, 1);
    const statuses = adapter().parseWebhook(...sign(userEnvelope([], contacts, [{ id: wamid, recipient_id: phone, recipient_user_id: bsuid, timestamp: inbound.timestamp, status: "read" }])));
    assert.equal(statuses.statuses.length, 0); assert.equal(statuses.ignored, 1);
  }
  const own = echoEnvelope([{ ...echo, to: undefined, to_user_id: bsuid }]);
  own.entry[0].changes[0].value.contacts = [{ user_id: bsuid, wa_id: businessPhone }];
  assert.equal(adapter().parseWebhook(...sign(own)).echoes.length, 0);
  const coherent = adapter().parseWebhook(...sign(userEnvelope([], [{ ...bsuidContact, wa_id: phone }], [{ id: wamid, recipient_id: phone, recipient_user_id: bsuid, timestamp: inbound.timestamp, status: "read" }])));
  assert.equal(coherent.statuses[0].recipient, phone); assert.equal(coherent.statuses[0].userId, bsuid);
});
test("unsupported identifiers, formats, timestamps and marked secrets are not exposed", () => {
  const events = adapter().parseWebhook(...sign(envelope([
    { ...inbound, text: { body: "OTP: 123456 contraseña: prueba123 bearer abc.def.ghi" } },
    { ...inbound, from: "US.0000000000000000" }, { ...inbound, timestamp: "bad" },
    { ...inbound, type: "document", document: { id: "1234567890", mime_type: "text/html" } },
  ])));
  assert.equal(events.messages.length, 2); assert.equal(events.ignored, 2);
  assert.equal(events.messages[0].text.includes("123456"), false); assert.equal(events.messages[0].text.includes("prueba123"), false);
  assert.match(events.messages[1].text, /Documento recibido no compatible/); assert.equal(events.messages[1].media, undefined);
});

test("Excel recibido conserva el documento y su caption tanto entrante como desde WhatsApp Business", () => {
  for (const [base, wrap, property] of [[inbound, envelope, "messages"], [echo, echoEnvelope, "echoes"]]) {
    const message = { ...base, type: "document", text: undefined, document: { id: "1234567890", mime_type: xlsxMime, filename: "VENTAS.xlsx", caption: "Informe artificial de cierre", url: "https://untrusted.invalid/private" } };
    const events = adapter().parseWebhook(...sign(wrap([message]))), received = events[property][0];
    assert.equal(events.ignored, 0); assert.equal(received.id, base.id); assert.equal(received.type, "document");
    assert.equal(received.media.fileName, "VENTAS.xlsx"); assert.equal(received.media.mimeType, xlsxMime);
    assert.equal(received.media.caption, message.document.caption); assert.equal(received.media.url, undefined);
  }
});

test("otros documentos conservan ID y texto con aviso real, sin inventar un adjunto descargable", () => {
  for (const [type, name] of [["application/vnd.ms-excel", "VENTAS.xls"], ["application/vnd.ms-excel.sheet.macroEnabled.12", "VENTAS.xlsm"], ["text/html", "pagina.html"], ["application/zip", "archivo.zip"], [xlsxMime, "VENTAS.xlsm"]]) {
    for (const [base, wrap, property] of [[inbound, envelope, "messages"], [echo, echoEnvelope, "echoes"]]) {
      const message = { ...base, type: "document", text: undefined, document: { id: "1234567890", mime_type: type, filename: name, caption: "Informe de cierre. OTP: 123456" } };
      const events = adapter().parseWebhook(...sign(wrap([message]))), received = events[property][0];
      assert.equal(events.ignored, 0); assert.equal(received.id, base.id); assert.equal(received.type, "text"); assert.equal(received.media, undefined);
      assert.match(received.text, /Informe de cierre/); assert.match(received.text, /Documento recibido no compatible/); assert.ok(received.text.includes(name)); assert.ok(!received.text.includes("123456"));
    }
  }
  const invalid = { ...inbound, type: "document", text: undefined, document: { id: "fake", mime_type: xlsxMime, filename: "VENTAS.xlsx", caption: "No crear identidad ficticia" } };
  assert.equal(adapter().parseWebhook(...sign(envelope([invalid]))).messages.length, 0);
});

test("signed quick replies and list replies become visible text without executing payloads or inventing sender",()=>{
  const content=[{type:"button",button:{text:"Continuar",payload:"RUN_COMMAND_ASSIGN_ADMIN"}},
    {type:"interactive",interactive:{type:"button_reply",button_reply:{id:"RUN_COMMAND_SEND_PAYMENT",title:"Necesito ayuda"}}},
    {type:"interactive",interactive:{type:"list_reply",list_reply:{id:"RUN_COMMAND_CLOSE_CHAT",title:"Otra consulta",description:"Private payload"}}}];
  const body=envelope(content.map((value,index)=>({...inbound,...value,id:`wamid.button-${index}`,context:{id:"wamid.template-origin"}})));
  const [bytes,signature]=sign(body),events=adapter().parseWebhook(bytes,signature);
  assert.deepEqual(events.messages.map(message=>message.text),["Continuar","Necesito ayuda","Otra consulta"]);
  assert.ok(events.messages.every(message=>message.type==="text"&&message.from===phone&&message.phone===`+${phone}`&&message.replyToId==="wamid.template-origin"));
  assert.ok(!JSON.stringify(events).includes("RUN_COMMAND"));assert.ok(!JSON.stringify(events).includes("Private payload"));
  assert.throws(()=>adapter().parseWebhook(Buffer.concat([bytes,Buffer.from(" ")]),signature),{code:"INVALID_SIGNATURE"});
  const invalid=adapter().parseWebhook(...sign(envelope([{...inbound,type:"button",button:{payload:"not text"}},
    {...inbound,type:"interactive",interactive:{type:"flow_reply",flow_reply:{title:"unsupported"}}},
    {...inbound,...content[0],from:"ADMIN"}])));
  assert.equal(invalid.messages.length,0);assert.equal(invalid.ignored,3);
});

test("business-app echoes are separate outbound content with recipient identity and no attributed name", () => {
  const events = adapter({ env: { ...env, WHATSAPP_ATTENTION_SEND_ENABLED: "false", WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED: "false" } })
    .parseWebhook(...sign(echoEnvelope([{ ...echo, context: { id: inbound.id }, author: "Untrusted operator" }])));
  assert.deepEqual(events.messages, []); assert.deepEqual(events.statuses, []); assert.equal(events.ignored, 0);
  assert.deepEqual(events.echoes, [{ id: echo.id, from: businessPhone, to: phone, phone: `+${phone}`, name: null,
    timestamp: "2026-10-30T17:59:00.000Z", type: "text", text: echo.text.body, replyToId: inbound.id }]);
});

test("echoes still require the exact raw-body signature, WABA, phone and WhatsApp product", () => {
  const [raw, signature] = sign(echoEnvelope());
  assert.throws(() => adapter().parseWebhook(Buffer.concat([raw, Buffer.from(" ")]), signature), { code: "INVALID_SIGNATURE" });
  assert.throws(() => adapter().parseWebhook(raw, null), { code: "INVALID_SIGNATURE" });
  assert.throws(() => adapter().parseWebhook(raw, `sha256=${"0".repeat(64)}`), { code: "INVALID_SIGNATURE" });
  for (const alter of [
    body => { body.entry[0].id = "9999999999999999"; },
    body => { body.entry[0].changes[0].value.metadata.phone_number_id = "9999999999999999"; },
    body => { body.entry[0].changes[0].value.messaging_product = "messenger"; },
    body => { body.entry[0].changes[0].field = "message_echoes"; },
  ]) {
    const body = echoEnvelope(); alter(body);
    const events = adapter().parseWebhook(...sign(body));
    assert.deepEqual(events.echoes, []); assert.deepEqual(events.messages, []); assert.equal(events.ignored, 1);
  }
});

test("echoes reject foreign senders, self recipients, groups and non-phone identities", () => {
  const invalid = [
    { from: phone }, { from: `+${businessPhone}` }, { from: Number(businessPhone) }, { from: undefined },
    { to: businessPhone }, { to: `+${phone}` }, { to: `${phone}@g.us` }, { to: `${phone}@s.whatsapp.net` },
    { to: "CO.12345678901234567" }, { to: "1234567890123456" }, { to: "0123456789" }, { to: undefined },
    { recipient_type: "group" }, { group_id: "123456789" },
  ];
  const events = adapter().parseWebhook(...sign(echoEnvelope(invalid.map(fields => ({ ...echo, ...fields })))));
  assert.deepEqual(events.echoes, []); assert.equal(events.ignored, invalid.length);
  const grouped = echoEnvelope(); grouped.entry[0].changes[0].value.group_id = "123456789";
  assert.equal(adapter().parseWebhook(...sign(grouped)).echoes.length, 0);
});

test("malformed echo IDs, timestamps and content are ignored without manufacturing inbound messages", () => {
  const invalid = [
    { id: "not-a-wamid" }, { id: "wamid." }, { timestamp: "bad" }, { timestamp: 1793383140 },
    { timestamp: String(now / 1000 + 301) }, { timestamp: "1577836799" },
    { type: "edit" }, { type: "revoke" }, { text: { body: " " } }, { text: { body: "x".repeat(16001) } },
    { type: "image", image: { id: "https://untrusted.invalid/image", mime_type: "image/png" } },
    { type: "image", image: { id: "123456789", mime_type: "image/svg+xml" } },
    { type: "audio", audio: { id: "123456789", mime_type: "video/mp4" } },
  ];
  const events = adapter().parseWebhook(...sign(echoEnvelope([null, [], ...invalid.map(fields => ({ ...echo, ...fields }))])));
  assert.deepEqual(events.echoes, []); assert.deepEqual(events.messages, []); assert.equal(events.ignored, invalid.length + 2);
  const wrongShape = echoEnvelope({ ...echo });
  assert.deepEqual(adapter().parseWebhook(...sign(wrongShape)).echoes, []);
});

test("echo media uses the same allowlist and strips external URLs and unsafe optional fields", () => {
  const cases = [["image", "image/png"], ["audio", "audio/ogg; codecs=opus"], ["video", "video/mp4"],
    ["document", "application/pdf"], ["sticker", "image/webp"]];
  const echoes = cases.map(([type, mimeType], i) => ({ ...echo, id: `${echo.id}_${i}`, type, text: undefined,
    context: { id: "not-a-wamid" }, [type]: { id: "1234567890", mime_type: mimeType, sha256: "a".repeat(64),
      filename: type === "document" ? "Recibo prueba.pdf" : "../unsafe", caption: "OTP: 123456", url: "https://untrusted.invalid/private" } }));
  const events = adapter().parseWebhook(...sign(echoEnvelope(echoes)));
  assert.equal(events.echoes.length, 5); assert.equal(events.ignored, 0); assert.deepEqual(events.messages, []);
  for (const [index, item] of events.echoes.entries()) {
    assert.equal(item.type, cases[index][0]); assert.equal(item.media.mimeType, cases[index][1].split(";")[0]);
    assert.equal(item.media.id, "1234567890"); assert.equal(item.media.sha256, "a".repeat(64));
    assert.equal(item.replyToId, undefined); assert.equal(item.media.fileName, item.type === "document" ? "Recibo prueba.pdf" : undefined);
    assert.equal(item.media.caption.includes("123456"), false); assert.equal(item.media.url, undefined);
  }
  assert.equal(JSON.stringify(events).includes("untrusted.invalid"), false);
});

test("mixed signed batches keep app echoes, customer inbound and API receipts distinct", () => {
  const body = envelope([inbound], [{ id: "wamid.CRM_REPLY", recipient_id: phone, timestamp: inbound.timestamp, status: "read", biz_opaque_callback_data: input.attemptId }]);
  body.entry[0].changes.unshift(echoEnvelope().entry[0].changes[0]);
  // Arrays under the wrong webhook field must never cross into another direction.
  body.entry[0].changes[0].value.messages = [{ ...inbound, id: "wamid.WRONG_INBOUND" }];
  body.entry[0].changes[0].value.statuses = [{ id: echo.id, recipient_id: phone, timestamp: inbound.timestamp, status: "read" }];
  body.entry[0].changes[1].value.message_echoes = [{ ...echo, id: "wamid.WRONG_ECHO" }];
  const events = adapter().parseWebhook(...sign(body));
  assert.deepEqual(events.messages.map(item => item.id), [inbound.id]);
  assert.deepEqual(events.echoes.map(item => item.id), [echo.id]);
  assert.deepEqual(events.statuses.map(item => item.id), ["wamid.CRM_REPLY"]);
  assert.equal(events.statuses[0].requestId, input.attemptId);
});

test("echo parsing preserves wamid across redelivery for storage deduplication and has no parser state", () => {
  const client = adapter(), signed = sign(echoEnvelope());
  const first = client.parseWebhook(...signed), replay = client.parseWebhook(...signed);
  assert.deepEqual(first, replay); assert.equal(replay.echoes[0].id, echo.id);
  const repeated = client.parseWebhook(...sign(echoEnvelope([echo, echo])));
  assert.deepEqual(repeated.echoes.map(item => item.id), [echo.id, echo.id]);
  assert.deepEqual(client.parseWebhook(...sign(envelope())).echoes, []);
});
test("send checks flags, cutover, 24-hour window, UUID and beforeSend before any network", async () => {
  for (const [key, code] of [["WHATSAPP_ATTENTION_SEND_ENABLED", "META_SEND_DISABLED"], ["WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED", "META_CUTOVER_REQUIRED"]]) {
    await assert.rejects(adapter({ env: { ...env, [key]: "false" } }).sendText(input, async () => {}), { code });
  }
  await assert.rejects(adapter().sendText({ ...input, cutoverConfirmed: false }, async () => {}), { code: "META_CUTOVER_REQUIRED" });
  for (const lastInboundAt of ["2026-10-29T18:00:00Z", "2026-10-30T19:00:00Z", "2026-10-30T17:00:00"]) await assert.rejects(adapter().sendText({ ...input, lastInboundAt }, async () => {}), { code: "SERVICE_WINDOW_CLOSED" });
  await assert.rejects(adapter().sendText(input), { code: "INVALID_ATTEMPT" });
  await assert.rejects(adapter({ env: { ...env, WHATSAPP_ATTENTION_APP_SECRET: undefined } }).sendText(input, async () => {}), { code: "META_NOT_CONFIGURED" });
});
test("verified sender and WABA precede persisted claim and single send", async () => {
  const mock = transportMock(); let claimed = false;
  const receipt = await adapter({ fetch: mock.transport }).sendText(input, async () => { assert.equal(mock.requests.length, 2); claimed = true; });
  assert.equal(claimed, true); assert.deepEqual(receipt, { providerMessageId: wamid, recipient: phone });
  assert.equal(mock.requests.length, 3);
  const payload = JSON.parse(mock.requests[2].init.body);
  assert.equal(payload.biz_opaque_callback_data, input.attemptId); assert.equal(payload.text.body, input.text);
});
test("configuration changed during the persisted claim cannot send with the earlier verified token", async () => {
  const cfg={...env},mock=transportMock(),client=adapter({env:cfg,fetch:mock.transport});
  await assert.rejects(client.sendText(input,async()=>{cfg.WHATSAPP_ATTENTION_ACCESS_TOKEN="test-only-rotated-during-claim"}),{code:"META_SCOPE_CONFIG",uncertain:false});
  assert.equal(mock.requests.filter(request=>request.init.method==="POST").length,0);
});
test("BSUID text and media use only recipient, verify scope and accept the exact user_id ACK", async () => {
  for (const media of [false, true]) {
    let claimed = false;
    const mock = transportMock({ custom: (url, init) => {
      if (url.pathname === "/v25.0/1234567890") return json({ id: "1234567890", mime_type: "image/png", file_size: png.length,
        url: "https://lookaside.fbsbx.com/whatsapp_business/attachments/?signed=private" });
      if (url.pathname.endsWith("/messages")) {
        assert.equal(claimed, true); const payload = JSON.parse(init.body);
        assert.equal(payload.recipient, bsuid); assert.equal(Object.hasOwn(payload, "to"), false);
        assert.equal(payload.type, media ? "image" : "text");
        return json({ messaging_product: "whatsapp", contacts: [{ input: bsuid, user_id: bsuid }], messages: [{ id: wamid }] });
      }
    } });
    const client = adapter({ fetch: mock.transport }), claim = async () => { claimed = true; };
    const receipt = media ? await client.sendMedia({ ...input, recipient: bsuid, kind: "image", mediaId: "1234567890" }, claim)
      : await client.sendText({ ...input, recipient: bsuid }, claim);
    assert.deepEqual(receipt, { providerMessageId: wamid, recipient: bsuid });
    assert.equal(mock.requests.filter(request => request.init.method === "POST").length, 1);
    assert.equal(mock.requests.filter(request => request.url.pathname.endsWith("/phone_numbers")).length, 1);
  }
});
test("BSUID templates use the same recipient contract and retain catalogue and persisted-send guards", async () => {
  const raw = { id: "12345678901", name: "atencion_prueba", language: "es", category: "UTILITY", status: "APPROVED", parameter_format: "POSITIONAL",
    components: [{ type: "BODY", text: "Hola {{1}}, recibimos tu consulta." }] };
  const definition = readMetaManualTemplate(raw); assert.equal(definition.available, true); let claims = 0;
  const mock = transportMock({ custom: (url, init) => {
    if (url.pathname.endsWith("/message_templates")) return json({ data: [raw] });
    if (url.pathname.endsWith("/messages")) {
      const payload = JSON.parse(init.body); assert.equal(claims, 1); assert.equal(payload.type, "template");
      assert.equal(payload.recipient, bsuid); assert.equal(Object.hasOwn(payload, "to"), false);
      return json({ messaging_product: "whatsapp", contacts: [{ input: bsuid, user_id: bsuid }], messages: [{ id: wamid }] });
    }
  } });
  const receipt = await adapter({ fetch: mock.transport }).sendTemplate({ ...input, recipient: bsuid, snapshot: { definition, parameters: { "body:1": "Perfil de prueba" } } }, async () => { claims++; });
  assert.deepEqual(receipt, { providerMessageId: wamid, recipient: bsuid });
  assert.equal(mock.requests.filter(request => request.init.method === "POST").length, 1);
});
test("legacy plus phone stays a phone send and malformed opaque recipients never reach Meta", async () => {
  const mock = transportMock();
  assert.deepEqual(await adapter({ fetch: mock.transport }).sendText({ ...input, recipient: `+${phone}` }, async () => {}), { providerMessageId: wamid, recipient: phone });
  const payload = JSON.parse(mock.requests.find(request => request.init.method === "POST").init.body);
  assert.equal(payload.to, phone); assert.equal(Object.hasOwn(payload, "recipient"), false);
  for (const value of ["+CO.A1", "CO.A_B", "CO.ENT.A1", "CO.", "co.A1", `CO.${"a".repeat(129)}`]) {
    await assert.rejects(adapter().sendText({ ...input, recipient: value }, async () => assert.fail("invalid recipient cannot claim")), { code: "INVALID_RECIPIENT" });
  }
  await assert.rejects(adapter().sendText({ ...input, recipient: bsuid, lastInboundAt: "2026-10-29T18:00:00Z" }, async () => assert.fail("closed service window cannot claim")), { code: "SERVICE_WINDOW_CLOSED" });
});
test("mismatched BSUID ACKs, transport errors and 5xx remain uncertain and never retry or fall back to phone", async () => {
  for (const mode of ["missing", "different", "input", "duplicate", "network", "server"]) {
    let posts = 0;
    const mock = transportMock({ custom: (url, init) => {
      if (!url.pathname.endsWith("/messages")) return;
      posts++; const payload = JSON.parse(init.body); assert.equal(payload.recipient, bsuid); assert.equal(Object.hasOwn(payload, "to"), false);
      if (mode === "network") throw new TypeError("test network failure");
      if (mode === "server") return json({ error: { code: 1 } }, 503);
      const contact = { input: mode === "input" ? "CO.OtherUser" : bsuid, ...(mode === "missing" ? { wa_id: phone } : { user_id: mode === "different" ? "CO.OtherUser" : bsuid }) };
      return json({ messaging_product: "whatsapp", contacts: mode === "duplicate" ? [contact, contact] : [contact], messages: [{ id: wamid }] });
    } });
    await assert.rejects(adapter({ fetch: mock.transport }).sendText({ ...input, recipient: bsuid }, async () => {}), error => error.uncertain === true && error.retryable === false);
    assert.equal(posts, 1, mode);
  }
});
test("verification starts independent phone and WABA reads together and shares concurrent work", async () => {
  const pending = [];
  const client = adapter({ fetch: (url) => new Promise(resolve => pending.push({ url: new URL(url), resolve })) });
  const first = client.verifyConnection(), second = client.verifyConnection();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(pending.length, 2, "both independent reads start before either one resolves; concurrent calls add no reads");
  pending.find(item => item.url.pathname.endsWith("/phone_numbers")).resolve(json({ data: [{ id: META_ATTENTION_LINE.phoneNumberId, display_phone_number: META_ATTENTION_LINE.displayPhone }] }));
  pending.find(item => !item.url.pathname.endsWith("/phone_numbers")).resolve(json({ id: META_ATTENTION_LINE.phoneNumberId, display_phone_number: META_ATTENTION_LINE.displayPhone }));
  assert.deepEqual(await first, await second);
});
test("successful verification is private to one adapter, expires after five seconds and binds token and Graph version", async () => {
  const cfg = { ...env }, requests = []; let clock = now;
  const fetch = async (url, init) => { const parsed = new URL(url); requests.push({ url: parsed, authorization: init.headers.Authorization }); return parsed.pathname.endsWith("/phone_numbers")
    ? json({ data: [{ id: META_ATTENTION_LINE.phoneNumberId, display_phone_number: META_ATTENTION_LINE.displayPhone }] })
    : json({ id: META_ATTENTION_LINE.phoneNumberId, display_phone_number: META_ATTENTION_LINE.displayPhone }); };
  const client = adapter({ env: cfg, fetch, now: () => clock });
  const returned = await client.verifyConnection(); returned.displayPhone = "must not mutate the cache";
  assert.equal((await client.verifyConnection()).displayPhone, META_ATTENTION_LINE.displayPhone); assert.equal(requests.length, 2);
  clock += 4_999; await client.verifyConnection(); assert.equal(requests.length, 2);
  clock++; await client.verifyConnection(); assert.equal(requests.length, 4);
  cfg.WHATSAPP_ATTENTION_ACCESS_TOKEN = "test-only-rotated-token"; await client.verifyConnection(); assert.equal(requests.length, 6);
  assert.equal(requests.at(-1).authorization, "Bearer test-only-rotated-token");
  cfg.WHATSAPP_GRAPH_API_VERSION = "v26.0"; await client.verifyConnection(); assert.equal(requests.length, 8); assert.match(requests.at(-1).url.pathname, /^\/v26\.0\//);
  await adapter({ env: cfg, fetch, now: () => clock }).verifyConnection(); assert.equal(requests.length, 10, "another HTTP runtime always verifies independently");
  cfg.WHATSAPP_ATTENTION_PHONE_NUMBER_ID = "99999999999";
  await assert.rejects(client.verifyConnection(), { code: "META_SCOPE_CONFIG" }); assert.equal(requests.length, 10);
});
test("verification failures and credential changes while pending never produce a cached success", async () => {
  let broken = true;
  const mock = transportMock({ custom: url => broken && url.pathname.endsWith("/phone_numbers") ? json({ data: [] }) : undefined });
  const client = adapter({ fetch: mock.transport });
  await assert.rejects(client.verifyConnection(), { code: "META_SCOPE_MISMATCH" });
  broken = false; await client.verifyConnection(); assert.equal(mock.requests.length, 4, "a failure must be retried against Meta");
  const cfg = { ...env }, pending = [];
  const changed = adapter({ env: cfg, fetch: url => new Promise(resolve => pending.push({ url: new URL(url), resolve })) });
  const first = changed.verifyConnection(); cfg.WHATSAPP_ATTENTION_ACCESS_TOKEN = "test-only-new-token";
  await new Promise(resolve=>setImmediate(resolve));
  for (const item of pending) item.resolve(json(item.url.pathname.endsWith("/phone_numbers")
    ? { data: [{ id: META_ATTENTION_LINE.phoneNumberId, display_phone_number: META_ATTENTION_LINE.displayPhone }] }
    : { id: META_ATTENTION_LINE.phoneNumberId, display_phone_number: META_ATTENTION_LINE.displayPhone }));
  await assert.rejects(first, { code: "META_SCOPE_CONFIG" });
  const next = changed.verifyConnection(); await new Promise(resolve=>setImmediate(resolve)); assert.equal(pending.length, 4, "changed credentials require a fresh pair of reads");
  for (const item of pending.slice(2)) item.resolve(json(item.url.pathname.endsWith("/phone_numbers")
    ? { data: [{ id: META_ATTENTION_LINE.phoneNumberId, display_phone_number: META_ATTENTION_LINE.displayPhone }] }
    : { id: META_ATTENTION_LINE.phoneNumberId, display_phone_number: META_ATTENTION_LINE.displayPhone }));
  await next;
});
test("upload and media send reuse their private short-lived upload proof and still require the transactional claim", async () => {
  const mock = mediaMock(), client = adapter({ fetch: mock.transport }); let claimed = false;
  await client.uploadMedia({ bytes: png, mimeType: "image/png", fileName: "image.png", kind: "image" });
  await client.sendMedia({ ...input, mediaId: "1234567890", kind: "image" }, async () => { claimed = true; });
  assert.equal(claimed, true);
  assert.equal(mock.requests.filter(item => item.url.pathname.endsWith("/phone_numbers")).length, 1);
  assert.equal(mock.requests.filter(item => item.url.pathname === `/v25.0/${META_ATTENTION_LINE.phoneNumberId}`).length, 1);
  assert.equal(mock.requests.filter(item => item.url.pathname === "/v25.0/1234567890").length, 0, "the same runtime already validated these uploaded bytes and received Meta's ID");
  assert.equal(mock.requests.filter(item => item.init.method === "POST").length, 2, "one upload and one send, without retries");
  const cfg = { ...env }, flagsMock = transportMock(), guarded = adapter({ env: cfg, fetch: flagsMock.transport });
  await guarded.verifyConnection(); cfg.WHATSAPP_ATTENTION_SEND_ENABLED = "false";
  await assert.rejects(guarded.sendText(input, async () => assert.fail("disabled sends cannot claim")), { code: "META_SEND_DISABLED" });
  assert.equal(flagsMock.requests.length, 2, "cached verification never bypasses fresh enablement guards");
});
test("different sender or missing WABA membership prevents claim and send", async () => {
  for (const mode of ["sender", "waba"]) {
    const mock = transportMock({ custom: (url) => {
      if (mode === "sender" && url.pathname === `/v25.0/${META_ATTENTION_LINE.phoneNumberId}`) return json({ id: META_ATTENTION_LINE.phoneNumberId, display_phone_number: "+12025550101" });
      if (mode === "waba" && url.pathname.endsWith("/phone_numbers")) return json({ data: [] });
    } });
    await assert.rejects(adapter({ fetch: mock.transport }).sendText(input, async () => assert.fail("Must not claim")), { code: "META_SCOPE_MISMATCH", uncertain: false });
    assert.equal(mock.requests.some(x => x.init.method === "POST"), false);
  }
});
test("WABA pagination rebuilds fixed Graph URLs and never follows provider next", async () => {
  const mock = transportMock({ custom: url => {
    if (url.pathname.endsWith("/phone_numbers") && !url.searchParams.has("after")) return json({ data: [], paging: { next: "https://attacker.invalid/?access_token=private", cursors: { after: "cursor-2" } } });
  } });
  await adapter({ fetch: mock.transport }).verifyConnection();
  assert.equal(mock.requests[2].url.searchParams.get("after"), "cursor-2");
  assert.equal(mock.requests.every(x => x.url.hostname === "graph.facebook.com"), true);
});
test("claim failure prevents POST and is not treated as ambiguous delivery", async () => {
  const mock = transportMock(); const conflict = new Error("outbox already claimed");
  await assert.rejects(adapter({ fetch: mock.transport }).sendText(input, async () => { throw conflict; }), error => error === conflict);
  assert.equal(mock.requests.length, 2);
});
test("ambiguous send timeout, 5xx and invalid receipts never retry", async () => {
  for (const mode of ["network", "server", "receipt"]) {
    const mock = transportMock({ custom: url => {
      if (!url.pathname.endsWith("/messages")) return;
      if (mode === "network") throw new Error("private token and URL");
      if (mode === "server") return json({ error: { code: 1, message: "private" } }, 503);
      return json({ messaging_product: "whatsapp", messages: [{ id: "invalid" }] });
    } });
    await assert.rejects(adapter({ fetch: mock.transport }).sendText(input, async () => {}), error => error.uncertain === true && error.retryable === false && !error.message.includes("private"));
    assert.equal(mock.requests.filter(x => x.init.method === "POST").length, 1);
  }
});
test("structured Graph rejection is definite, preflight timeout never ambiguous", async () => {
  const mock = transportMock({ custom: url => url.pathname.endsWith("/messages") ? json({ error: { code: 131047, message: "private" } }, 400) : undefined });
  await assert.rejects(adapter({ fetch: mock.transport }).sendText(input, async () => {}), { uncertain: false });
  await assert.rejects(adapter({ fetch: async () => { throw new Error("private"); } }).sendText(input, async () => {}), { uncertain: false });
});
test("upload validates size, extension, magic and category before network", async () => {
  for (const bad of [
    { bytes: Buffer.from("<svg/>"), mimeType: "image/svg+xml", fileName: "image.svg" },
    { bytes: png, mimeType: "__proto__", fileName: "image.png" },
    { bytes: png, mimeType: "image/png", fileName: "image.html" },
    { bytes: Buffer.from("<html/>"), mimeType: "image/png", fileName: "image.png" },
    { bytes: png, mimeType: "image/png", fileName: "image.png", kind: "audio" },
    { bytes: Buffer.alloc(5 * 1024 * 1024 + 1), mimeType: "image/png", fileName: "image.png" },
  ]) await assert.rejects(adapter().uploadMedia(bad));
  assert.equal(validateMetaAttentionMedia({ bytes: pdf, mimeType: "application/pdf", fileName: "test.pdf" }).kind, "document");
});
test("valid upload uses multipart, private header and verified phone", async () => {
  const mock = transportMock(); const result = await adapter({ fetch: mock.transport }).uploadMedia({ bytes: png, mimeType: "image/png", fileName: "test.png" });
  assert.deepEqual(result, { mediaId: "1234567890" });
  const form = mock.requests[2].init.body; assert.ok(form instanceof FormData);
  assert.equal(form.get("messaging_product"), "whatsapp"); assert.equal(form.get("file").type, "image/png");
});
test("media sends use ID, verified scope and callback correlation", async () => {
  const mock = mediaMock(); await adapter({ fetch: mock.transport }).sendMedia({ ...input, mediaId: "1234567890", kind: "image", caption: "Prueba" }, async () => {});
  const payload = JSON.parse(mock.requests.at(-1).init.body);
  assert.deepEqual(payload.image, { id: "1234567890", caption: "Prueba" }); assert.equal(payload.image.link, undefined);
});
test("download checks metadata, auth, magic and hash then supplies local byte range", async () => {
  const mock = mediaMock(); const result = await adapter({ fetch: mock.transport }).downloadMedia({ mediaId: "1234567890", range: "bytes=2-5" });
  assert.equal(result.status, 206); assert.deepEqual(Buffer.from(result.bytes), png.subarray(2, 6)); assert.equal(result.contentRange, `bytes 2-5/${png.length}`);
  assert.equal(mock.requests[1].init.headers.Range, undefined);
  const suffix = await adapter({ fetch: mediaMock().transport }).downloadMedia({ mediaId: "1234567890", range: "bytes=-3" });
  assert.deepEqual(Buffer.from(suffix.bytes), png.subarray(-3));
});
test("a caller-specific audio byte bound rejects before the private binary download", async () => {
  const oversized=mediaMock({metadata:{file_size:4*1024*1024+1}});
  await assert.rejects(adapter({fetch:oversized.transport}).downloadMedia({mediaId:"1234567890",maxBytes:4*1024*1024}),{code:"UNSUPPORTED_MEDIA"});
  assert.equal(oversized.requests.length,1);
  const bounded=await adapter({fetch:mediaMock().transport}).downloadMedia({mediaId:"1234567890",maxBytes:png.length});
  assert.deepEqual(Buffer.from(bounded.bytes),png);
});
test("download reports a missing Meta media object without retrying the scoped metadata read", async () => {
  const metaId = "1234567890";
  for (const [status, code, subcode, expected] of [
    [400, 100, 33, { code: "META_MEDIA_UNAVAILABLE", status: 404 }],
    [400, 100, 34, { code: "META_HTTP_ERROR", status: 502 }],
    [403, 100, 33, { code: "META_HTTP_ERROR", status: 503 }],
  ]) {
    const mock = transportMock({ custom: url => url.pathname.endsWith(`/${metaId}`)
      ? json({ error: { code, error_subcode: subcode, message: "private details" } }, status) : undefined });
    await assert.rejects(adapter({ fetch: mock.transport }).downloadMedia({ mediaId: metaId }), expected);
    assert.equal(mock.requests.length, 1);
    assert.equal(mock.requests[0].url.searchParams.get("phone_number_id"), META_ATTENTION_LINE.phoneNumberId);
  }
});
test("download refreshes a private CDN 404 once, even when its error body exceeds the media size", async () => {
  const metaId = "1234567890";
  for (const [firstStatus, secondStatus, expected] of [[404, 200, null], [404, 404, "META_MEDIA_UNAVAILABLE"], [403, 200, "META_HTTP_ERROR"]]) {
    let metadataReads = 0;
    const mock = transportMock({ custom: url => {
      if (url.origin === "https://graph.facebook.com" && url.pathname.endsWith(`/${metaId}`)) {
        assert.equal(url.searchParams.get("phone_number_id"), META_ATTENTION_LINE.phoneNumberId);
        return json({ id: metaId, mime_type: "image/png", file_size: png.length,
          url: `https://lookaside.fbsbx.com/whatsapp_business/attachments/?signed=${++metadataReads}` });
      }
      assert.equal(url.hostname, "lookaside.fbsbx.com");
      const status = url.searchParams.get("signed") === "1" ? firstStatus : secondStatus;
      return status === 200 ? new Response(png, { headers: { "content-type": "image/png" } }) : new Response("x".repeat(20_000), { status });
    } });
    const result = adapter({ fetch: mock.transport }).downloadMedia({ mediaId: metaId });
    if (expected) await assert.rejects(result, { code: expected });
    else assert.deepEqual(Buffer.from((await result).bytes), png);
    assert.deepEqual(mock.requests.map(({ url }) => url.searchParams.get("signed")), firstStatus === 403 ? [null, "1"] : [null, "1", null, "2"]);
  }
});
test("private media accepts documented text size and generic binary header with a valid hash and file signature", async () => {
  const binary = bytes => () => new Response(bytes, { headers: { "content-type": "application/octet-stream" } });
  const metaId = "1234567890";
  const actual = mediaMock({ metadata: { file_size: String(png.length) }, binary: binary(png) });
  const downloaded = await adapter({ fetch: actual.transport }).downloadMedia({ mediaId: metaId });
  assert.equal(downloaded.mimeType, "image/png");
  assert.deepEqual(Buffer.from(downloaded.bytes), png);
  for (const overrides of [
    { metadata: { file_size: ` ${png.length}` }, binary: binary(png) },
    { metadata: { sha256: undefined }, binary: binary(png) },
    { metadata: { sha256: "0".repeat(64) }, binary: binary(png) },
    { bytes: Buffer.alloc(png.length), binary: binary(Buffer.alloc(png.length)) },
  ]) await assert.rejects(adapter({ fetch: mediaMock(overrides).transport }).downloadMedia({ mediaId: metaId }));
});
test("XLSX real se descarga privado con autenticación, hash y rango sin habilitar envío de Office", async () => {
  const mock = mediaMock({ bytes: xlsx, type: xlsxMime }), result = await adapter({ fetch: mock.transport }).downloadMedia({ mediaId: "1234567890" });
  assert.equal(result.status, 200); assert.equal(result.mimeType, xlsxMime); assert.deepEqual(Buffer.from(result.bytes), xlsx);
  assert.equal(mock.requests.length, 2); assert.equal(mock.requests[1].init.headers.Authorization, `Bearer ${env.WHATSAPP_ATTENTION_ACCESS_TOKEN}`);
  const ranged = await adapter({ fetch: mediaMock({ bytes: xlsx, type: xlsxMime }).transport }).downloadMedia({ mediaId: "1234567890", range: "bytes=2-15" });
  assert.equal(ranged.status, 206); assert.deepEqual(Buffer.from(ranged.bytes), xlsx.subarray(2, 16));
  assert.throws(() => validateMetaAttentionMedia({ bytes: xlsx, mimeType: xlsxMime, fileName: "VENTAS.xlsx" }), { code: "UNSUPPORTED_MEDIA" });
  await assert.rejects(adapter({ fetch: mock.transport }).uploadMedia({ bytes: xlsx, mimeType: xlsxMime, fileName: "VENTAS.xlsx" }), { code: "UNSUPPORTED_MEDIA" });
  await assert.rejects(adapter({ fetch: mock.transport }).sendMedia({ ...input, mediaId: "1234567890", kind: "document", fileName: "VENTAS.xlsx" }, async () => {}), { code: "UNSUPPORTED_MEDIA" });
  const printable = zipFixture(["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/worksheets/sheet1.xml", "xl/printerSettings/printerSettings1.bin", "xl/media/image1.emf", "xl/media/image2.wmf", "xl/drawings/vmlDrawing1.vml"]);
  const printableResult = await adapter({ fetch: mediaMock({ bytes: printable, type: xlsxMime }).transport }).downloadMedia({ mediaId: "1234567890" });
  assert.deepEqual(Buffer.from(printableResult.bytes), printable, "printer settings and normal Office drawings stay opaque download-only parts");
});
test("recepción XLSX rechaza ZIP arbitrario, rutas peligrosas, macros, cifrado, solapamientos y expansión excesiva", async () => {
  const base = ["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/worksheets/sheet1.xml"];
  const encrypted = zipFixture(); encrypted.writeUInt16LE(1, 6); encrypted.writeUInt16LE(1, encrypted.readUInt32LE(encrypted.length - 6) + 8);
  const bomb = zipFixture(); bomb.writeUInt32LE(0x10000000, bomb.readUInt32LE(bomb.length - 6) + 24);
  const overlap = zipFixture(); overlap.writeUInt32LE(0, overlap.readUInt32LE(overlap.length - 6) + 46 + Buffer.byteLength(base[0]) + 42);
  const bad = [Buffer.from("<html>VENTAS.xlsx</html>"), zipFixture(["unrelated.txt"]), zipFixture(base.slice(0, -1)), encrypted, bomb, overlap, zipFixture([...base, "../archivo.xml"]), zipFixture([...base, "xl/vbaProject.bin"]), zipFixture([...base, "xl/macrosheets/sheet1.xml"]), zipFixture([...base, "xl/embeddings/oleObject1.bin"]), zipFixture([...base, "xl/printerSettings/payload.bin"]), zipFixture([...base, "xl/worksheets/SHEET1.XML"]), Buffer.concat([xlsx, Buffer.from("trailing")]), xlsx.subarray(0, xlsx.length - 2)];
  for (const bytes of bad) await assert.rejects(adapter({ fetch: mediaMock({ bytes, type: xlsxMime }).transport }).downloadMedia({ mediaId: "1234567890" }), { code: "INVALID_MEDIA_CONTENT" });
  const oversized = mediaMock({ bytes: xlsx, type: xlsxMime, metadata: { file_size: 16 * 1024 * 1024 + 1 } });
  await assert.rejects(adapter({ fetch: oversized.transport }).downloadMedia({ mediaId: "1234567890" }), { code: "UNSUPPORTED_MEDIA" }); assert.equal(oversized.requests.length, 1);
  await assert.rejects(adapter({ fetch: mediaMock({ bytes: xlsx, type: xlsxMime, metadata: { sha256: "0".repeat(64) } }).transport }).downloadMedia({ mediaId: "1234567890" }), { code: "INVALID_MEDIA_HASH" });
});
test("download rejects non-Meta URLs, redirects, mismatched metadata and excess bytes", async () => {
  for (const url of ["http://lookaside.fbsbx.com/whatsapp_business/attachments/", "https://lookaside.fbsbx.com.evil.invalid/whatsapp_business/attachments/", "https://127.0.0.1/whatsapp_business/attachments/", "https://lookaside.fbsbx.com:444/whatsapp_business/attachments/", "https://lookaside.fbsbx.com/other/"]) {
    const mock = mediaMock({ metadata: { url } }); await assert.rejects(adapter({ fetch: mock.transport }).downloadMedia({ mediaId: "1234567890" }), { code: "INVALID_MEDIA_URL" });
    assert.equal(mock.requests.length, 1);
  }
  for (const overrides of [
    { binary: () => new Response(null, { status: 302, headers: { location: "https://evil.invalid" } }) },
    { metadata: { sha256: "0".repeat(64) } },
    { binary: () => new Response(png, { headers: { "content-type": "text/html" } }) },
    { binary: () => new Response(Buffer.concat([png, png]), { headers: { "content-type": "image/png" } }) },
  ]) await assert.rejects(adapter({ fetch: mediaMock(overrides).transport }).downloadMedia({ mediaId: "1234567890" }));
});
test("ranges are single bounded byte ranges; impossible range returns 416", async () => {
  for (const range of ["bytes=0-1,3-4", "items=0-5", "bytes=-0", "bytes=999-", "bytes=5-2"]) await assert.rejects(adapter({ fetch: mediaMock().transport }).downloadMedia({ mediaId: "1234567890", range }), { status: 416 });
});
test("body streaming enforces byte limit even without content-length", async () => {
  const mock = transportMock({ custom: url => url.pathname === `/v25.0/${META_ATTENTION_LINE.phoneNumberId}` ? new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); controller.enqueue(new Uint8Array(1)); controller.close(); } })) : undefined });
  await assert.rejects(adapter({ fetch: mock.transport }).verifyConnection(), { code: "RESPONSE_TOO_LARGE", uncertain: false });
});
test("real AbortSignal deadline aborts one send and reports ambiguous without retry", async () => {
  const mock = transportMock({ custom: async (url, init) => {
    if (url.pathname.endsWith("/messages")) await new Promise((resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("transport timeout")), { once: true }));
  } });
  await assert.rejects(adapter({ fetch: mock.transport, timeoutMs: 100 }).sendText(input, async () => {}), { code: "META_UNAVAILABLE", uncertain: true, retryable: false });
  assert.equal(mock.requests.filter(x => x.init.method === "POST").length, 1);
});

test("transport diagnostics expose only stage and allowlisted name/code without credentials or raw provider errors",async t=>{
  const logs=[];t.mock.method(console,"warn",(...args)=>logs.push(args));
  const failure=new TypeError("private token signed-url client information",{cause:Object.assign(new Error("private cause"),{code:"ECONNRESET"})});
  await assert.rejects(adapter({fetch:async()=>{throw failure;}}).verifyConnection(),{code:"META_UNAVAILABLE",uncertain:false});
  await new Promise(resolve=>setTimeout(resolve,5));
  assert.deepEqual(logs.filter(([name])=>name==="[attention-meta-transport]"),["phone","waba_phones","phone","waba_phones"].map(operation=>["[attention-meta-transport]",JSON.stringify({operation,error:"TypeError",cause:"ECONNRESET",aborted:false})]));
  assert.deepEqual(logs.filter(([name])=>name==="[attention-meta-read-retry]"),["phone","waba_phones"].map(operation=>["[attention-meta-read-retry]",JSON.stringify({operation,attempt:2,code:"META_UNAVAILABLE",delayMs:250})]));
  const count=logs.length;
  await assert.rejects(adapter({fetch:async()=>{throw {name:"secret name",code:"secret code",message:"private message"};}}).verifyConnection(),{code:"META_UNAVAILABLE"});
  await new Promise(resolve=>setTimeout(resolve,5));
  assert.deepEqual(logs.slice(count).filter(([name])=>name==="[attention-meta-transport]"),["phone","waba_phones","phone","waba_phones"].map(operation=>["[attention-meta-transport]",JSON.stringify({operation,error:"UnknownError",cause:"UNKNOWN",aborted:false})]));
  assert.ok(!JSON.stringify(logs).includes("private"));assert.ok(!JSON.stringify(logs).includes("secret"));assert.ok(!JSON.stringify(logs).includes(env.WHATSAPP_ATTENTION_ACCESS_TOKEN));
});

test("a transient WABA connection failure recovers once before the only message POST",async()=>{
  let reads=0,claims=0;
  const mock=transportMock({custom:url=>{
    if(url.pathname.endsWith("/phone_numbers")&&++reads===1)throw new TypeError("private transport failure",{cause:Object.assign(new Error("private"),{code:"UND_ERR_CONNECT_TIMEOUT"})});
  }});
  const receipt=await adapter({fetch:mock.transport}).sendText(input,async()=>{claims++;});
  assert.equal(receipt.providerMessageId,wamid);assert.equal(reads,2);assert.equal(claims,1);
  assert.equal(mock.requests.filter(item=>item.init.method==="POST").length,1);
  assert.equal(mock.requests.filter(item=>item.url.pathname===`/v25.0/${META_ATTENTION_LINE.phoneNumberId}`).length,1);
});

test("GET retries transient HTTP429/5xx but never authorization or validation rejections",async()=>{
  for(const status of[429,500,503,400,401,403]){
    let reads=0;
    const mock=transportMock({custom:url=>url.pathname.endsWith("/phone_numbers")&&++reads===1?json({error:{code:status,message:"private details"}},status):undefined});
    const call=adapter({fetch:mock.transport}).verifyConnection();
    if([429,500,503].includes(status)){await call;assert.equal(reads,2);}
    else{await assert.rejects(call,{code:"META_HTTP_ERROR",uncertain:false,retryable:false});assert.equal(reads,1);}
    assert.equal(mock.requests.some(item=>item.init.method==="POST"),false);
  }
});

test("a repeated transient read failure stops after two attempts and never claims a send",async()=>{
  let reads=0;
  const mock=transportMock({custom:url=>{if(url.pathname.endsWith("/phone_numbers")){reads++;throw new TypeError("private transport failure");}}});
  await assert.rejects(adapter({fetch:mock.transport}).sendText(input,async()=>assert.fail("No claim before verification")),{code:"META_UNAVAILABLE",uncertain:false,retryable:true});
  assert.equal(reads,2);assert.equal(mock.requests.some(item=>item.init.method==="POST"),false);
});

test("uploads are never retried for transport loss, HTTP429 or HTTP5xx",async()=>{
  for(const status of[0,429,503]){
    const mock=transportMock({custom:url=>{
      if(!url.pathname.endsWith("/media"))return;
      if(!status)throw new TypeError("private upload failure");
      return json({error:{code:status,message:"private details"}},status);
    }});
    await assert.rejects(adapter({fetch:mock.transport}).uploadMedia({bytes:pdf,mimeType:"application/pdf",fileName:"receipt.pdf"}),{uncertain:false});
    assert.equal(mock.requests.filter(item=>item.init.method==="POST").length,1);
  }
});

test("a stalled GET body is cancelled within the total read budget and is not retried after expiry",async()=>{
  let cancelled=false,signal,reads=0;
  const mock=transportMock({custom:(url,init)=>{
    if(!url.pathname.endsWith("/phone_numbers"))return;
    reads++;signal=init.signal;
    return new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('{"data":['));},cancel(){cancelled=true;}}));
  }});
  await assert.rejects(adapter({fetch:mock.transport,timeoutMs:100}).verifyConnection(),{code:"META_UNAVAILABLE",uncertain:false});
  assert.equal(cancelled,true);assert.equal(signal.aborted,true);assert.equal(reads,1);
});
test("send window is rechecked after a delayed transactional claim", async () => {
  const mock = transportMock(); let current = now;
  const client = adapter({ fetch: mock.transport, now: () => current });
  await assert.rejects(client.sendText(input, async () => { current += 24 * 60 * 60_000; }), { code: "SERVICE_WINDOW_CLOSED", uncertain: false });
  assert.equal(mock.requests.filter(x => x.init.method === "POST").length, 0);
});
test("audio/video MP4 requires corresponding container track, not just filename", () => {
  const box = (type, data) => { const out = Buffer.alloc(8 + data.length); out.writeUInt32BE(out.length); out.write(type, 4); data.copy(out, 8); return out; };
  const ftyp = box("ftyp", Buffer.from("isom0000"));
  const track = kind => { const hdlr = Buffer.alloc(12); hdlr.write(kind, 8); return Buffer.concat([ftyp, box("moov", box("trak", box("mdia", box("hdlr", hdlr))))]); };
  assert.equal(validateMetaAttentionMedia({ bytes: track("soun"), mimeType: "audio/mp4", fileName: "audio.m4a" }).kind, "audio");
  assert.equal(validateMetaAttentionMedia({ bytes: track("vide"), mimeType: "video/mp4", fileName: "video.mp4" }).kind, "video");
  assert.throws(() => validateMetaAttentionMedia({ bytes: track("vide"), mimeType: "audio/mp4", fileName: "audio.m4a" }), { code: "INVALID_MEDIA_CONTENT" });
});

test("stickers reales WEBP512 requieren estructura válida y límites diferenciados100/500KB",async()=>{
  const staticWebp=await sharp({create:{width:512,height:512,channels:4,background:{r:12,g:180,b:70,alpha:0.5}}}).webp({lossless:true}).toBuffer();
  const pixels=Buffer.alloc(512*1024*4);for(let i=0;i<pixels.length;i+=4){pixels[i]=i<512*512*4?255:0;pixels[i+1]=i<512*512*4?0:255;pixels[i+3]=255;}
  const animated=await sharp(pixels,{raw:{width:512,height:1024,channels:4,pageHeight:512}}).webp({lossless:true,delay:[150,150],loop:0}).toBuffer();
  const check=bytes=>validateMetaAttentionMedia({bytes,mimeType:"image/webp",fileName:"prueba.webp",kind:"sticker"});
  assert.equal(check(staticWebp).kind,"sticker");assert.equal(check(animated).kind,"sticker");
  const padding=(bytes,size)=>{const length=size-bytes.length-8;const chunk=Buffer.alloc(length+8);chunk.write("JUNK");chunk.writeUInt32LE(length,4);chunk.write("ANIM",8);const out=Buffer.concat([bytes,chunk]);out.writeUInt32LE(out.length-8,4);return out;};
  assert.equal(check(padding(staticWebp,100*1024)).size,100*1024);
  assert.throws(()=>check(padding(staticWebp,100*1024+2)),{code:"MEDIA_TOO_LARGE"});
  assert.equal(check(padding(animated,500*1024)).size,500*1024);
  assert.throws(()=>check(padding(animated,500*1024+2)),{code:"MEDIA_TOO_LARGE"});
  const wrongSize=await sharp({create:{width:128,height:512,channels:3,background:"red"}}).webp().toBuffer();
  assert.throws(()=>check(wrongSize),{code:"INVALID_STICKER_DIMENSIONS"});
  assert.throws(()=>check(Buffer.from("RIFF0000WEBPVP8 fake ANIM")),{code:"INVALID_MEDIA_CONTENT"});
  const truncated=staticWebp.subarray(0,staticWebp.length-2);assert.throws(()=>check(truncated),{code:"INVALID_MEDIA_CONTENT"});
  const corrupted=Buffer.from(animated);corrupted[20]&=~2;assert.throws(()=>check(corrupted),{code:"INVALID_MEDIA_CONTENT"});
});

test("tipos habituales de audio se normalizan sin aceptar archivo incompatible",()=>{
  assert.equal(validateMetaAttentionMedia({bytes:Buffer.from("ID3synthetic"),mimeType:"audio/mp3",fileName:"audio.mp3"}).mimeType,"audio/mpeg");
  assert.equal(validateMetaAttentionMedia({bytes:Buffer.from("OggS synthetic OpusHead"),mimeType:"application/ogg",fileName:"audio.ogg"}).mimeType,"audio/ogg");
  assert.throws(()=>validateMetaAttentionMedia({bytes:Buffer.from("not opus"),mimeType:"application/ogg",fileName:"audio.ogg"}),{code:"INVALID_MEDIA_CONTENT"});
});
test("Sara sends eight services and logout only with the exact identified-credit reply",async()=>{
 const {saraIdentifiedMenu}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts');
 assert.equal(saraIdentifiedMenu,'¡Listo! ¿Qué quieres revisar de tu crédito?');
 const mock=transportMock();let claims=0;
 const text="*Sara · FINSER PAY:*\n"+saraIdentifiedMenu;
 await adapter({fetch:mock.transport}).sendSaraMenu({...input,text},async()=>{claims++});
 const payload=JSON.parse(mock.requests[2].init.body);
 assert.equal(claims,1);assert.equal(payload.type,"interactive");
 assert.equal(payload.interactive.type,"list");
 assert.equal(payload.interactive.body.text,text);
 assert.equal(payload.interactive.action.button,"Ver opciones");
 assert.equal(payload.interactive.action.sections.length,1);
 const rows=payload.interactive.action.sections[0].rows;
 assert.deepEqual(rows,SARA_MENU_CHOICES.map((title,i)=>({id:"sara-v2."+input.attemptId+"."+i,title,...(i===3?{description:"De pago · PDF"}:{})})));
 assert.equal(rows.length,9);assert.equal(new Set(rows.map(row=>row.id)).size,9);
 assert.ok(rows.every(row=>row.title.length<=24));
 assert.equal(payload.interactive.action.buttons,undefined);
 assert.equal(mock.requests.filter(request=>request.url.pathname.endsWith("/messages")).length,1);
});

test("a greeting, clarification, partial or unsigned identified-credit text never opens the five-option list",async()=>{
 const {saraIdentifiedMenu}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts');
 const signature='*Sara · FINSER PAY:*\n';
 for(const text of [
   signature+'?',
   signature+'¡Aquí estoy! Cuéntame, ¿qué necesitas revisar de tu crédito?',
   signature+'¡Hola! Cuéntame, ¿qué necesitas revisar de tu crédito?',
   signature+'Ya revisé tu información en FINSER PAY.',
   signature+'¿Qué quieres revisar de tu crédito?',
   signature+saraIdentifiedMenu+' ¡Cuéntame!',
   signature+' '+saraIdentifiedMenu,
   signature+saraIdentifiedMenu+'\n',
   saraIdentifiedMenu,
   '*Sofía · MOVIL AI:*\n'+saraIdentifiedMenu,
   '*Sara · MOVIL AI:*\n'+saraIdentifiedMenu,
 ]){
   const mock=transportMock();let claims=0;
   await adapter({fetch:mock.transport}).sendSaraMenu({...input,text},async()=>{claims++});
   const payload=JSON.parse(mock.requests[2].init.body);
   assert.equal(claims,1);assert.equal(payload.type,'text');assert.equal(payload.text.body,text);
   assert.equal(payload.interactive,undefined);
   assert.equal(mock.requests.filter(request=>request.url.pathname.endsWith('/messages')).length,1);
 }
});

test("explicit legacy two-choice payment prompt retains reply buttons",async()=>{
 const mock=transportMock();let claims=0;
 const text="*Sara · FINSER PAY:*\nSi solo quieres pagar, elige Pagar cuota.";
 await adapter({fetch:mock.transport}).sendSaraMenu({...input,text},async()=>{claims++});
 const payload=JSON.parse(mock.requests[2].init.body);
 assert.equal(payload.interactive.type,"button");assert.equal(claims,1);
 assert.deepEqual(payload.interactive.action.buttons.map(x=>x.reply.title),["Pagar cuota","Cambiar cédula"]);
});

test("Sara does not add payment buttons after a credit lookup without confirmed authorization",async()=>{
 const {saraCreditLookupUnverified,saraPublicRecovery,saraPublicMenu,saraPaymentHelp}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts');
 assert.doesNotMatch(saraCreditLookupUnverified,/Bre-B|Bancolombia|Efecty|Pagar cuota/);
 assert.deepEqual(saraCreditLookupUnverified.match(/https?:\/\/[^\s]+/g),['https://finserpay.com/clientes.']);
 for(const body of [saraCreditLookupUnverified,saraPublicRecovery,saraPublicMenu,saraPaymentHelp]){
   const mock=transportMock();let claimed=0;
   const text='*Sara · FINSER PAY:*\n'+body;
   await adapter({fetch:mock.transport}).sendSaraMenu({...input,text},async()=>{claimed++});
   const payload=JSON.parse(mock.requests[2].init.body);
   assert.equal(payload.type,'text');assert.equal(payload.text.body,text);
   assert.equal(payload.interactive,undefined);assert.equal(claimed,1);
 }
});

test("Sara asks for identity with one explicit native button only when the birth-year feature is enabled",async()=>{
 const {saraBirthyearOffer,saraBirthyearPrompt,saraBirthyearRetry,saraBirthyearBlocked}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts');
 for(const [enabled,body,button] of [[true,saraBirthyearOffer,true],[false,saraBirthyearOffer,false],
   [true,saraBirthyearPrompt,false],[true,saraBirthyearRetry,false],[true,saraBirthyearBlocked,false]]){
   const mock=transportMock();let claims=0;
   const text='*Sara · FINSER PAY:*\n'+body;
   await adapter({env:{...env,FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED:enabled?'true':'false'},fetch:mock.transport}).sendSaraMenu({...input,text},async()=>{claims++});
   const payload=JSON.parse(mock.requests[2].init.body);
   assert.equal(claims,1);
   if(button){
     assert.equal(payload.type,'interactive');assert.equal(payload.interactive.type,'button');assert.equal(payload.interactive.body.text,text);
     assert.deepEqual(payload.interactive.action.buttons,[{type:'reply',reply:{id:'sara-holder.'+input.attemptId+'.0',title:'VALIDAR IDENTIDAD'}}]);
   }else{assert.equal(payload.type,'text');assert.equal(payload.text.body,text)}
   assert.equal(mock.requests.filter(request=>request.url.pathname.endsWith('/messages')).length,1);
 }
});

test("a scoped birth-year Flow opens only on the two verified prompts and its signed reply cannot cross contacts, flows or time limits",async()=>{
 const {saraReadSessionPrompt,saraReadSessionRetry,saraIdentifiedMenu}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts');
 const settings={...env,FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED:'true',FINSER_SARA_YEAR_FLOW_ENABLED:'true',FINSER_SARA_YEAR_FLOW_ID:'12345098765'};
 const recipient='573000000000';
 for(const [copy,config,kind] of [[saraReadSessionPrompt,settings,'flow'],[saraReadSessionRetry,settings,'flow'],
    [saraReadSessionPrompt,{...settings,FINSER_SARA_YEAR_FLOW_ENABLED:'false'},'text'],
    [saraReadSessionPrompt,{...settings,FINSER_SARA_YEAR_FLOW_ID:''},'text'],
    [saraReadSessionPrompt,{...settings,FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED:'false'},'text'],
    [saraReadSessionPrompt+'!',settings,'text'],[saraIdentifiedMenu,settings,'list']]){
   const mock=transportMock({custom:async url=>url.pathname.endsWith('/messages')?json({messaging_product:'whatsapp',
     contacts:[{input:recipient,wa_id:recipient}],messages:[{id:wamid}]}):undefined});
   const a=adapter({env:config,fetch:mock.transport}),text='*Sara · FINSER PAY:*\n'+copy;
   let claimed=0;
   await a.sendSaraMenu({...input,recipient,text,replyToId:'wamid.initiator'},async()=>{claimed++});
   const payload=JSON.parse(mock.requests.at(-1).init.body);
   assert.equal(claimed,1);assert.equal(mock.requests.filter(r=>r.url.pathname.endsWith('/messages')).length,1);
   assert.equal(payload.interactive?.type??payload.type,kind);
   if(kind!=='flow')continue;
   const {name,parameters:p}=payload.interactive.action;
   assert.equal(name,'flow');assert.equal(p.flow_action,'navigate');assert.equal(p.flow_message_version,'3');
   assert.deepEqual(p.flow_action_payload,{screen:'SARA_YEAR'});assert.equal(p.flow_cta,'Ingresar año');
   assert.equal(p.mode,'published');assert.equal(p.flow_id,settings.FINSER_SARA_YEAR_FLOW_ID);
   assert.ok(!p.flow_token.includes(recipient));
   const encode=(data,from=recipient,ctx=wamid)=>({...inbound,id:'wamid.year',from,type:'interactive',context:{id:ctx},
     interactive:{type:'nfm_reply',nfm_reply:{name:'flow',body:'not the year',response_json:typeof data==='string'?data:JSON.stringify(data)}}});
   const valid={birth_year:'1980',flow_token:p.flow_token};
   const parse=(msg,adapterInstance=a)=>adapterInstance.parseWebhook(...sign(envelope([msg]))).messages;
   const [parsed]=parse(encode(valid));
   assert.equal(parsed.text,'1980');assert.equal(parsed.replyToId,wamid);assert.equal(parsed.saraYearAttemptId,input.attemptId);
   assert.ok(!JSON.stringify(parsed).includes(p.flow_token));
   for(const msg of [encode(valid,'573000000001'),encode(valid,recipient,'bad'),encode({...valid,flow_token:p.flow_token+'x'}),
     encode({...valid,cc:'12345678'}),encode({...valid,birth_year:'1980x'}),encode({...valid,birth_year:1980}),
     encode('{"birth_year":"1981","birth_year":"1980","flow_token":"'+p.flow_token+'"}')])assert.deepEqual(parse(msg),[]);
   for(const modified of [{env:{...settings,FINSER_SARA_YEAR_FLOW_ID:'2345678901'}},{env:env},{env:settings,now:()=>now+300000}])
     assert.deepEqual(parse(encode(valid),adapter(modified)),[]);
 }
});

test("opaque-only contacts receive the identity button and a recipient-bound year Flow",async()=>{
 const {saraBirthyearOffer,saraReadSessionPrompt,saraReadSessionRetry}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts');
 const settings={...env,FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED:'true',FINSER_SARA_YEAR_FLOW_ENABLED:'true',FINSER_SARA_YEAR_FLOW_ID:'12345098765'};
 const mock=transportMock({custom:async url=>url.pathname.endsWith('/messages')?json({messaging_product:'whatsapp',
   contacts:[{input:bsuid,user_id:bsuid}],messages:[{id:wamid}]}):undefined});
 const a=adapter({env:settings,fetch:mock.transport});
 for(const [copy,kind] of [[saraBirthyearOffer,'button'],[saraReadSessionPrompt,'flow'],[saraReadSessionRetry,'flow']]){
   const text='*Sara · FINSER PAY:*\n'+copy;
   await a.sendSaraMenu({...input,recipient:bsuid,text,replyToId:'wamid.initiator'},async()=>{});
   const payload=JSON.parse(mock.requests.at(-1).init.body);
   assert.equal(payload.recipient,bsuid);assert.equal(payload.to,undefined);
   assert.equal(payload.interactive?.type??payload.type,kind);
   if(kind==='button')assert.equal(payload.interactive.action.buttons[0].reply.title,'VALIDAR IDENTIDAD');
   else {
     assert.equal(payload.interactive.body.text,text);
     assert.equal(payload.interactive.action.parameters.flow_cta,'Ingresar año');
     const token=payload.interactive.action.parameters.flow_token;
     assert.ok(!token.includes(bsuid));
     const reply=(recipient=bsuid,flowToken=token)=>({...inbound,id:'wamid.year-opaque',from:undefined,from_user_id:recipient,
       type:'interactive',context:{id:wamid},interactive:{type:'nfm_reply',nfm_reply:{name:'flow',response_json:JSON.stringify({birth_year:'1980',flow_token:flowToken})}}});
     const [result]=a.parseWebhook(...sign(userEnvelope([reply()]))).messages;
     assert.equal(result.from,bsuid);assert.equal(result.phone,null);assert.equal(result.text,'1980');
     assert.equal(result.saraYearAttemptId,input.attemptId);
     assert.deepEqual(a.parseWebhook(...sign(userEnvelope([reply('CO.OtherUser')],[{user_id:'CO.OtherUser'}]))).messages,[]);
     assert.deepEqual(a.parseWebhook(...sign(userEnvelope([reply(bsuid,token+'x')]))).messages,[]);
   }
 }
 const disabled=adapter({env:{...settings,FINSER_SARA_YEAR_FLOW_ENABLED:'false'},fetch:mock.transport});
 await disabled.sendSaraMenu({...input,recipient:bsuid,text:'*Sara · FINSER PAY:*\n'+saraReadSessionPrompt,replyToId:'wamid.initiator'},async()=>{});
 assert.equal(JSON.parse(mock.requests.at(-1).init.body).type,'text');
 const body=userEnvelope([{...inbound,from:undefined,from_user_id:bsuid,text:{body:'1980'}}]);
 const [message]=a.parseWebhook(...sign(body)).messages;
 assert.equal(message.from,bsuid);assert.equal(message.phone,null);assert.equal(message.text,'1980');
 assert.equal(message.saraYearAttemptId,undefined);
});

test("the opaque year Flow is imported only from its unique accepted native prompt, once",async()=>{
 const {PGlite}=await import('@electric-sql/pglite');
 const {createAttentionMetaStore}=await jiti.import('../lib/atencion-meta-storage.ts');
 const {saraReadSessionPrompt}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts');
 const db=new PGlite(),currentAt=Date.now();
 try{
   await db.exec('CREATE TABLE "Usuario"(id integer PRIMARY KEY); CREATE TABLE "Vendedor"(id integer PRIMARY KEY); CREATE TABLE "Sede"(id integer PRIMARY KEY); CREATE TABLE "Credito"(id integer PRIMARY KEY);');
   await db.exec(readFileSync(new URL('../scripts/setup-atencion.sql',import.meta.url),'utf8'));
   await db.exec('ALTER TABLE "AttentionMetaOutbox" ALTER COLUMN "userId" DROP NOT NULL');
   const database=sql=>({$queryRawUnsafe:async(query,...args)=>(await sql.query(query,args)).rows,$transaction:fn=>sql.transaction(tx=>fn(database(tx)))});
   const settings={...env,FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED:'true',FINSER_SARA_YEAR_FLOW_ENABLED:'true',FINSER_SARA_YEAR_FLOW_ID:'12345098765'};
   const mock=transportMock({custom:async url=>url.pathname.endsWith('/messages')?json({messaging_product:'whatsapp',contacts:[{input:bsuid,user_id:bsuid}],messages:[{id:wamid}]}):undefined});
   const a=adapter({env:settings,now:()=>currentAt,fetch:mock.transport}),scope=getMetaAttentionScope(settings),store=createAttentionMetaStore(database(db),{scope});
   const parse=(message,contact=bsuid)=>a.parseWebhook(...sign(userEnvelope([message],[{user_id:contact}])));
   const prior={...inbound,id:'wamid.before-year',from:undefined,from_user_id:bsuid,timestamp:String(Math.floor((currentAt-120000)/1000)),type:'text',text:{body:'VALIDAR IDENTIDAD'}};
   assert.equal((await store.ingest(parse(prior))).messagesImported,1);
   const [{conversationId:chat}]=(await db.query('SELECT "conversationId" FROM "AttentionMetaBinding" WHERE "contactId"=$1',[bsuid])).rows;
   const attempt=randomUUID(),messageId=randomUUID(),sentAt=new Date(currentAt-10000).toISOString();
   await a.sendSaraMenu({...input,attemptId:attempt,recipient:bsuid,lastInboundAt:new Date(currentAt-120000).toISOString(),text:'*Sara · FINSER PAY:*\n'+saraReadSessionPrompt,replyToId:prior.id},async()=>{});
   const token=JSON.parse(mock.requests.at(-1).init.body).interactive.action.parameters.flow_token;
   await db.query(`INSERT INTO "AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt",author,"metaWamid","metaPhoneNumberId","deliveryStatus")
     VALUES($1,$2,$3,'outbound',$4,$5,'Sara · MOVIL AI',$6,$7,'accepted')`,[messageId,chat,'meta:'+wamid,saraReadSessionPrompt,sentAt,wamid,scope.phoneNumberId]);
   await db.query(`INSERT INTO "AttentionMetaOutbox"(id,"conversationId","actorKey","authorName","requestId",fingerprint,"conversationVersion","phoneNumberId","wabaId","contactId",text,status,"sendStartedAt","acceptedAt",wamid,"messageId")
     VALUES($1,$2,'SYSTEM_MOVIL','Sara · MOVIL AI',$3,'test',1,$4,$5,$6,$7,'accepted',$8,$8,$9,$10)`,
     [attempt,chat,randomUUID(),scope.phoneNumberId,scope.wabaId,bsuid,saraReadSessionPrompt,sentAt,wamid,messageId]);
   const reply=(id='wamid.year-submission',recipient=bsuid,context=wamid)=>({...inbound,id,from:undefined,from_user_id:recipient,
     timestamp:String(Math.floor(currentAt/1000)),type:'interactive',context:{id:context},interactive:{type:'nfm_reply',nfm_reply:{name:'flow',response_json:JSON.stringify({birth_year:'1980',flow_token:token})}}});
   assert.equal(parse(reply('wamid.wrong-sender','CO.OtherUser'),'CO.OtherUser').messages.length,0);
   assert.equal((await store.ingest(parse(reply('wamid.wrong-context',bsuid,'wamid.wrong')))).messagesImported,0);
   const alias=randomUUID();
   await db.query('INSERT INTO "AttentionMetaBinding"(id,"conversationId","phoneNumberId","wabaId","contactId") VALUES($1,$2,$3,$4,$5)',[alias,chat,scope.phoneNumberId,scope.wabaId,'CO.ExtraAlias']);
   assert.equal((await store.ingest(parse(reply('wamid.ambiguous')))).messagesImported,0);
   await db.query('DELETE FROM "AttentionMetaBinding" WHERE id=$1',[alias]);
   const event=parse(reply());
   assert.equal((await store.ingest(event)).messagesImported,1);
   assert.equal((await store.ingest(event)).messagesImported,0);
   assert.equal((await store.ingest(parse(reply('wamid.replayed-new-id')))).messagesImported,0);
   assert.deepEqual((await db.query('SELECT text,"replyToWamid" FROM "AttentionMessage" WHERE "conversationId"=$1 AND "metaWamid"=$2',[chat,event.messages[0].id])).rows,[{text:'1980',replyToWamid:wamid}]);
   assert.deepEqual((await db.query('SELECT phone FROM "AttentionConversation" WHERE id=$1',[chat])).rows,[{phone:null}]);
 }finally{await db.close()}
});

test("Sara discloses extension access on both year entry paths, only when active",async()=>{
 const {saraReadSessionPrompt,saraReadSessionRetry}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts');
 for(const enabled of [false,true])for(const flow of [false,true]){
   const config={...env,FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED:'true',FINSER_SARA_YEAR_FLOW_ENABLED:String(flow),FINSER_SARA_YEAR_FLOW_ID:'12345098765',
     FINSER_MOVIL_COLLECTIONS_LIVE_SARA_EXTENSIONS_ENABLED:String(enabled)};
   const recipient='573000000000';
   const mock=transportMock({custom:async url=>url.pathname.endsWith('/messages')?json({messaging_product:'whatsapp',
     contacts:[{input:recipient,wa_id:recipient}],messages:[{id:wamid}]}):undefined});
   const a=adapter({env:config,fetch:mock.transport});
   const text='*Sara · FINSER PAY:*\n'+(flow?saraReadSessionPrompt:saraReadSessionRetry);
   await a.sendSaraMenu({...input,text,recipient,replyToId:'wamid.initiator'},async()=>{});
   const payload=JSON.parse(mock.requests.at(-1).init.body);
   assert.equal(payload.interactive?.type??payload.type,flow?'flow':'text');
   const shown=flow?payload.interactive.body.text:payload.text.body;
   assert.match(shown,/60 días.*Cerrar sesión/);
   assert.equal(shown.includes('confirmar prórrogas si tu crédito aplica'),enabled);
 }
});

test("Sara renders only the offered days and the specific commitment as native WhatsApp replies",async()=>{
 const {saraExtensionOffer,saraExtensionCommitment}=await jiti.import('../lib/integraciones/movil-ai/collections-live/sara-extension-copy.ts');
 const one={days:1,expiresOn:'2026-10-03',promiseAmount:107800};
 const two={days:2,expiresOn:'2026-10-04',promiseAmount:107800};
 for(const [body,labels] of [
   [saraExtensionOffer(7,'FC-77','2026-10-02',[one,two]),['PRÓRROGA 1 DÍA','PRÓRROGA 2 DÍAS']],
   [saraExtensionOffer(7,'FC-77','2026-10-02',[two]),['PRÓRROGA 2 DÍAS']],
   [saraExtensionCommitment(7,'FC-77',one),['CONFIRMAR PRÓRROGA']],
   [saraExtensionOffer(7,'••77','2026-10-02',[one]),['PRÓRROGA 1 DÍA']],
   [saraExtensionCommitment(7,'••77',{...two,promiseAmount:107800.36}),['CONFIRMAR PRÓRROGA']],
 ]){
   const mock=transportMock();let claims=0;
   await adapter({fetch:mock.transport}).sendSaraMenu({...input,text:'*Sara · FINSER PAY:*\n'+body},async()=>{claims++});
   const payload=JSON.parse(mock.requests[2].init.body);
   assert.equal(claims,1);
   assert.equal(payload.type,'interactive');
   assert.match(payload.interactive.body.text,/\$107\.800/);
   assert.equal(payload.interactive.body.text,'*Sara · FINSER PAY:*\n'+body);
   assert.deepEqual(payload.interactive.action.buttons.map(x=>x.reply.title),labels);
   assert.deepEqual(payload.interactive.action.buttons.map(x=>x.reply.id),labels.map((_,i)=>'sara.'+input.attemptId+'.'+i));
 }
});

test("each public conversation alternative retains the selected plain text without an identified-credit menu",async()=>{
 const catalog=JSON.parse(readFileSync(new URL('../lib/integraciones/movil-ai/collections-live/sara-learning-catalog.json',import.meta.url),'utf8'));
 const economic=JSON.parse(readFileSync(new URL('../lib/integraciones/movil-ai/collections-live/sara-economic-copy.json',import.meta.url),'utf8'));
 const payload=async(body)=>{
   const mock=transportMock();let claims=0;
   await adapter({fetch:mock.transport}).sendSaraMenu({...input,text:'*Sara · FINSER PAY:*\n'+body},async()=>{claims++});
   assert.equal(claims,1);
   return JSON.parse(mock.requests[2].init.body);
 };
 for(const entry of catalog){
   const baseline=await payload(entry.baseline),alternative=await payload(entry.alternative);
   for(const [result,body] of [[baseline,entry.baseline],[alternative,entry.alternative]]){
     assert.equal(result.type,'text');assert.equal(result.interactive,undefined);
     assert.equal(result.text.body,'*Sara · FINSER PAY:*\n'+body);
   }
 }
 for(const entry of economic)for(const body of [...entry.baselines,...entry.variants]){
   const result=await payload(body);
   assert.equal(result.type,'text');assert.equal(result.interactive,undefined);
   assert.equal(result.text.body,'*Sara · FINSER PAY:*\n'+body);
 }
});

test("all natural greetings remain plain text before identification",async()=>{
 const {saraNaturalGreetings}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts');
 for(const body of saraNaturalGreetings){
   const mock=transportMock();let claimed=0;
   const text='*Sara · FINSER PAY:*\n'+body;
   await adapter({fetch:mock.transport}).sendSaraMenu({...input,text},async()=>{claimed++});
   const payload=JSON.parse(mock.requests[2].init.body);
   assert.equal(payload.type,'text');assert.equal(payload.text.body,text);
   assert.equal(payload.interactive,undefined);
   assert.equal(claimed,1);
 }
});

test("the resident text adapter delivers every signed Sofía reply without Sara's financial menu",async()=>{
 const catalog=JSON.parse(readFileSync(new URL('../lib/integraciones/movil-ai/collections-live/sofia-commercial-copy.json',import.meta.url),'utf8'));
 const price='El precio base del iPhone 13 de 128 GB en FINSER PAY es $1.234.567.';
 const variants='Precios base de FINSER PAY para iPhone 13:\n• iPhone 13 de 128 GB: $1.234.567\n• iPhone 13 CPO: $1.111.000\n¿Cuál te interesa?';
 for(const reply of [...Object.values(catalog),price,variants]){
   const mock=transportMock();let claimed=0;
   const text='*Sofía · MOVIL AI:*\n'+reply;
   await adapter({fetch:mock.transport}).sendSaraMenu({...input,text},async()=>{claimed++});
   const payload=JSON.parse(mock.requests[2].init.body);
   assert.equal(payload.type,'text');assert.equal(payload.text.body,text);assert.equal(payload.interactive,undefined);
   assert.equal(claimed,1);
 }
});
