import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { PGlite } from "@electric-sql/pglite";
import { installCreditReminderOptOutSchema } from "../scripts/credit-reminder-opt-out-schema.mjs";

const root=path.resolve(import.meta.dirname,"..");
const jiti=createJiti(import.meta.url,{alias:{"@":root,"server-only":path.join(root,"node_modules/next/dist/compiled/server-only/empty.js")}});
const {createMetaAttentionAdapter,META_ATTENTION_LINE}=await jiti.import("../lib/atencion-meta.ts");
const {createAttentionMetaStore}=await jiti.import("../lib/atencion-meta-storage.ts");
const {persistAttentionReminderOptOut}=await jiti.import("../lib/atencion-meta-service.ts");
const {createAttentionDaptaEventStore}=await jiti.import("../lib/atencion-dapta-event-storage.ts");
const {parseDaptaAttentionEvent}=await jiti.import("../lib/atencion-dapta-events.ts");
const {attentionDaptaEventConfig,createAttentionDaptaEventHandler,dispatchAttentionDaptaEvents}=await jiti.import("../lib/atencion-dapta-event-runtime.ts");
const scope={phoneNumberId:META_ATTENTION_LINE.phoneNumberId,wabaId:META_ATTENTION_LINE.wabaId};
const daptaScope={...scope,workspaceId:"00000000-0000-4000-8000-000000000001",agentId:"00000000-0000-4000-8000-000000000002",agentChannelId:"00000000-0000-4000-8000-000000000003"};
const now=new Date("2026-12-17T14:00:00Z"),phone="573001234567",secret="synthetic-native-signature-secret";
const wrap=(db,queries)=>({$queryRawUnsafe:async(sql,...args)=>{queries?.push({sql,args});return(await db.query(sql,args)).rows;},$transaction:run=>db.transaction(tx=>run(wrap(tx,queries)))});

async function fixture(t,hook=persistAttentionReminderOptOut,additionalOptions={}){
  const pg=new PGlite();t.after(()=>pg.close());
  await pg.exec(`CREATE TABLE "Usuario"(id integer PRIMARY KEY);CREATE TABLE "Sede"(id integer PRIMARY KEY);
    CREATE TABLE "Vendedor"(id integer PRIMARY KEY);CREATE TABLE "Credito"(id integer PRIMARY KEY);`);
  await pg.exec(readFileSync(path.join(root,"scripts/setup-atencion.sql"),"utf8"));
  await installCreditReminderOptOutSchema({query:(sql,args=[])=>pg.query(sql,args)});
  const queries=[],db=wrap(pg,queries),store=createAttentionMetaStore(db,{scope,sendingEnabled:false,cutoverConfirmed:false,now:()=>now,onReminderOptOut:hook,...additionalOptions});
  const adapter=createMetaAttentionAdapter({env:{WHATSAPP_ATTENTION_PHONE_NUMBER_ID:scope.phoneNumberId,WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:scope.wabaId,
    WHATSAPP_ATTENTION_APP_SECRET:secret,WHATSAPP_ATTENTION_SEND_ENABLED:"false",WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED:"false"},
    now:()=>+now,fetch:()=>assert.fail("native inbound must not send or read Graph")});
  const raw=(message,patch={})=>Buffer.from(JSON.stringify({object:"whatsapp_business_account",entry:[{id:scope.wabaId,changes:[{field:"messages",
    value:{messaging_product:"whatsapp",metadata:{phone_number_id:scope.phoneNumberId},contacts:[{wa_id:phone,profile:{name:"Contacto sintético"}}],messages:[message],...patch}}]}]}));
  const ingest=async(message,patch)=>{const bytes=raw(message,patch),signature=`sha256=${createHmac("sha256",secret).update(bytes).digest("hex")}`;
    const events=adapter.parseWebhook(bytes,signature);return store.ingest(events);};
  const rows=async()=>(await pg.query('SELECT source,phone,method,"sourceMessageId" FROM "CreditReminderOptOut"')).rows;
  return{pg,db,store,adapter,raw,ingest,rows,queries};
}
const native=(text="NO ENVIAR MENSAJES",patch={})=>({id:`wamid.${randomUUID()}`,from:phone,timestamp:String(+now/1000),type:"text",text:{body:text},...patch});

test("signed native inbound commits the permanent reminder opt-out without AI, sends or extension flags; replay is idempotent",async t=>{
  const f=await fixture(t),message=native();await f.ingest(message);await f.ingest(message);
  assert.deepEqual(await f.rows(),[{source:"META",phone,method:"META_SIGNED_INBOUND",sourceMessageId:message.id}]);
  assert.equal((await f.pg.query('SELECT count(*)::int n FROM "AttentionMessage"')).rows[0].n,1);
  assert.equal((await f.pg.query('SELECT count(*)::int n FROM "AttentionMetaOutbox"')).rows[0].n,0);
  const bytes=f.raw(native());assert.throws(()=>f.adapter.parseWebhook(bytes,`sha256=${"0".repeat(64)}`),{code:"INVALID_SIGNATURE"});
  assert.equal((await f.rows()).length,1);
});

test("the signed button label is recognized, but payload IDs, unrelated text and business echoes cannot opt a customer out",async t=>{
  const f=await fixture(t);
  await f.ingest(native("",{type:"button",button:{text:"No enviar mensajes",payload:"opaque-no-identity"}}));
  await f.ingest(native("",{type:"interactive",interactive:{type:"button_reply",button_reply:{id:"NO ENVIAR MENSAJES",title:"Consultar cuota"}}}));
  await f.ingest(native("No enviar mensajes por ahora"));
  await f.ingest(native("Hola"));
  const bytes=f.raw(native(),{metadata:{phone_number_id:"9999999999"}});
  const ignored=f.adapter.parseWebhook(bytes,`sha256=${createHmac("sha256",secret).update(bytes).digest("hex")}`);await f.store.ingest(ignored);
  await f.store.ingest({scope,messages:[],statuses:[],ignored:0,echoes:[{id:`wamid.${randomUUID()}`,from:META_ATTENTION_LINE.displayPhone.slice(1),to:phone,
    phone:`+${phone}`,name:null,timestamp:now.toISOString(),type:"text",text:"NO ENVIAR MENSAJES"}]});
  assert.equal((await f.rows()).length,1);
});

test("preference failure rolls back the native message so a provider replay can safely finish both",async t=>{
  const f=await fixture(t,async(db,input)=>{await persistAttentionReminderOptOut(db,input);throw new Error("synthetic rollback");});
  await assert.rejects(f.ingest(native()),/synthetic rollback/);
  assert.equal((await f.rows()).length,0);
  assert.equal((await f.pg.query('SELECT count(*)::int n FROM "AttentionMessage"')).rows[0].n,0);
});

test("the payment receipt button retains its own handler and never records a reminder refusal",async t=>{
  let receiptRequests=0;
  const f=await fixture(t,persistAttentionReminderOptOut,{onPaymentReceiptRequested:async()=>{receiptRequests++;}});
  await f.ingest(native("",{type:"button",button:{text:"YA REALICE EL PAGO",payload:"opaque"}}));
  assert.equal(receiptRequests,1);assert.equal((await f.rows()).length,0);
});

test("a BSUID reuses only its verified current-line phone binding and never invents a phone from its digits",async t=>{
  const f=await fixture(t),bsuid="CO.SYNTHETIC123456789";
  await f.ingest(native("Hola",{from_user_id:bsuid}));
  await f.ingest(native("NO ENVIAR MENSAJES",{from:undefined,from_user_id:bsuid}),{contacts:[{user_id:bsuid,profile:{name:"Perfil sintético"}}]});
  assert.equal((await f.rows()).length,1);assert.equal((await f.rows())[0].phone,phone);
  const unknown=await fixture(t);
  await unknown.ingest(native("NO ENVIAR MENSAJES",{from:undefined,from_user_id:bsuid}),{contacts:[{user_id:bsuid,profile:{name:"Perfil sintético"}}]});
  assert.equal((await unknown.rows()).length,0);
});

function daptaEvent(text="Untrusted callback text",channel="kapso_whatsapp"){
  const id=randomUUID(),messageId=randomUUID();return{event:"new_message_received",delivery_id:randomUUID(),created_at:now.toISOString(),
    workspace_id:daptaScope.workspaceId,agent_id:daptaScope.agentId,agent_channel_id:daptaScope.agentChannelId,phone_number:scope.phoneNumberId,
    conversation:{id,organization_id:daptaScope.workspaceId,text_agent_id:daptaScope.agentId,channel_type:channel,channel_identifier:phone,
      metadata:{organization_id:daptaScope.workspaceId,channel_id:daptaScope.agentChannelId,agent_channel_type:channel}},
    message:{id:messageId,conversation_id:id,direction:"inbound",content_type:"text",content:text,sender_identifier:phone,recipient_identifier:scope.phoneNumberId,
      status:"delivered",created_at:now.toISOString(),metadata:{}}};
}
const confirmed=(job,text="NO ENVIAR MENSAJES",patch={})=>({state:"confirmed",source:{workspaceId:daptaScope.workspaceId,agentId:daptaScope.agentId,
  externalConversationId:job.externalConversationId,contactId:job.contactId},verification:{fresh:true,kind:"lead"},
  message:{id:job.messageId,direction:"inbound",contentType:"text",status:"delivered",text,sentAt:now.toISOString()},...patch});

test("the scoped Kapso event only wakes a job; fresh exact customer evidence records opt-out with extensions off and no native binding",async t=>{
  const f=await fixture(t),token="synthetic-only-dedicated-event-token-1234567890";
  const config=attentionDaptaEventConfig({DAPTA_ATTENTION_EVENTS_ENABLED:"true",DAPTA_ATTENTION_EVENT_TOKEN:token,
    DAPTA_ATTENTION_WORKSPACE_ID:daptaScope.workspaceId,DAPTA_ATTENTION_AGENT_ID:daptaScope.agentId,DAPTA_ATTENTION_AGENT_CHANNEL_ID:daptaScope.agentChannelId,
    WHATSAPP_ATTENTION_PHONE_NUMBER_ID:scope.phoneNumberId,WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:scope.wabaId,
    DIANA_EXTENSIONS_ENABLED:"false",DIANA_REQUEST_EXTENSIONS_ENABLED:"false"});
  assert.equal(config.extensionsEnabled,undefined);
  const store=createAttentionDaptaEventStore(f.db,{scope:daptaScope,now:()=>now});
  const handler=createAttentionDaptaEventHandler({config:()=>config,now:()=>now,ingest:event=>store.ingest(event)});
  const event=daptaEvent("NO ENVIAR MENSAJES");
  const request=authorization=>new Request("https://finser.test/api/integraciones/atencion/dapta",{method:"POST",headers:{Authorization:authorization,"Content-Type":"application/json"},body:JSON.stringify(event)});
  assert.equal((await handler(request("Bearer wrong"))).status,401);
  assert.equal((await handler(request(`Bearer ${token}`))).status,200);assert.equal((await f.rows()).length,0,"forwarded text is not evidence");
  await dispatchAttentionDaptaEvents(store,async input=>{assert.equal(input.direction,"inbound");assert.equal(input.requireFresh,true);
    const [job]=(await f.pg.query('SELECT * FROM "AttentionDaptaEvent"')).rows;return confirmed(job);});
  assert.equal((await f.rows()).length,1);assert.equal((await f.rows())[0].source,"DAPTA");
  assert.equal((await f.pg.query('SELECT status FROM "AttentionDaptaEvent"')).rows[0].status,"complete");
  assert.equal((await f.pg.query('SELECT count(*)::int n FROM "AttentionMessage"')).rows[0].n,0,"does not invent native inbound history");
});

test("freshness, exact scope and actual customer text remain mandatory; non-opt-out inbound does not activate extensions",async t=>{
  const f=await fixture(t),store=createAttentionDaptaEventStore(f.db,{scope:daptaScope,now:()=>now});
  const event=parseDaptaAttentionEvent(daptaEvent("NO ENVIAR MENSAJES"),daptaScope,now,{allowInbound:true});await store.ingest(event);const[job]=await store.claim(2);
  await assert.rejects(store.consumeVerifiedReminderOptOut(job,confirmed(job,"NO ENVIAR MENSAJES",{verification:{fresh:false,kind:"lead"}}),true),{code:"DAPTA_EVENT_SCOPE_MISMATCH"});
  const wrong=confirmed(job);wrong.message.id=randomUUID();await assert.rejects(store.consumeVerifiedReminderOptOut(job,wrong,true),{code:"DAPTA_EVENT_SCOPE_MISMATCH"});
  assert.equal((await f.rows()).length,0);
  assert.deepEqual(await store.consumeVerifiedReminderOptOut(job,confirmed(job,"CONFIRMO PR-0123456789ABCDEF"),true),{handled:true,optedOut:false});
  assert.equal((await f.rows()).length,0);assert.equal((await f.pg.query('SELECT status FROM "AttentionDaptaEvent"')).rows[0].status,"complete");
  const mismatch=daptaEvent();mismatch.conversation.metadata.agent_channel_type="meta_whatsapp";
  assert.throws(()=>parseDaptaAttentionEvent(mismatch,daptaScope,now,{allowInbound:true}),{code:"DAPTA_EVENT_SCOPE_MISMATCH"});
  const foreign=daptaEvent();foreign.agent_channel_id=randomUUID();
  assert.throws(()=>parseDaptaAttentionEvent(foreign,daptaScope,now,{allowInbound:true}),{code:"DAPTA_EVENT_SCOPE_MISMATCH"});
});

test("a bound Dapta refusal does not acquire a conversation audit FK after the opt-out fence",async t=>{
  const f=await fixture(t);await f.ingest(native("Hola"));
  const store=createAttentionDaptaEventStore(f.db,{scope:daptaScope,now:()=>now});
  const event=parseDaptaAttentionEvent(daptaEvent(),daptaScope,now,{allowInbound:true});await store.ingest(event);const[job]=await store.claim(2);
  assert.ok(job.conversationId,"the real native binding exists before the preference transaction");
  assert.deepEqual(await store.consumeVerifiedReminderOptOut(job,confirmed(job),true),{handled:true,optedOut:true});
  const [audit]=(await f.pg.query(`SELECT "conversationId",metadata FROM "AttentionAudit" WHERE action='DAPTA_REMINDER_OPT_OUT_VERIFIED'`)).rows;
  assert.equal(audit.conversationId,null);assert.equal(audit.metadata.eventId,job.id);
  assert.equal((await f.rows()).length,1);
});

test("a multi-contact native batch completes all CRM/status work before any opt-out fence, with atomic rollback",async t=>{
  for(const rollback of[false,true]){
    let f,hooks=0;
    f=await fixture(t,async(db,input)=>{
      if(hooks===0){
        assert.equal((await db.$queryRawUnsafe('SELECT count(*)::int n FROM "AttentionMessage"'))[0].n,2);
        assert.equal((await db.$queryRawUnsafe('SELECT count(*)::int n FROM "AttentionMetaDelivery"'))[0].n,1);
      }
      await persistAttentionReminderOptOut(db,input);hooks++;
      if(rollback&&hooks===2)throw new Error("synthetic late preference failure");
    });
    const first=native(),other="573009876543",second=native("NO ENVIAR MENSAJES",{from:other});
    const bytes=f.raw(first,{messages:[first,second],contacts:[{wa_id:phone},{wa_id:other}],statuses:[{
      id:"wamid.synthetic-unrelated-delivery",recipient_id:phone,timestamp:String(+now/1000),status:"delivered"}]});
    const events=f.adapter.parseWebhook(bytes,`sha256=${createHmac("sha256",secret).update(bytes).digest("hex")}`);
    if(rollback)await assert.rejects(f.store.ingest(events),/synthetic late preference failure/);
    else await f.store.ingest(events);
    const fence=f.queries.findIndex(q=>q.args.includes("finserpay:credit-reminder-opt-out:write"));assert.ok(fence>=0);
    assert.ok(f.queries.slice(fence).every(q=>!/(?:AttentionConversation|AttentionMetaBinding|AttentionMessage|AttentionAudit|AttentionMetaDelivery)/.test(q.sql)),
      "no conversation/binding/audit FK locks may follow the preference writer in the batch");
    assert.equal((await f.rows()).length,rollback?0:2);
    assert.equal((await f.pg.query('SELECT count(*)::int n FROM "AttentionMessage"')).rows[0].n,rollback?0:2);
    assert.equal((await f.pg.query('SELECT count(*)::int n FROM "AttentionMetaDelivery"')).rows[0].n,rollback?0:1);
  }
});
