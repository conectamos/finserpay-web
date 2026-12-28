import assert from "node:assert/strict";
import {createHmac,randomUUID} from "node:crypto";
import {readFileSync} from "node:fs";
import path from "node:path";
import test from "node:test";
import {createJiti} from "jiti";
import {PGlite} from "@electric-sql/pglite";
import {installWhatsAppAutomationMetaSchema} from "../scripts/whatsapp-automation-meta-schema.mjs";
const root=path.resolve(import.meta.dirname,"..");
const jiti=createJiti(import.meta.url,{alias:{"@":root,"server-only":path.join(root,"node_modules/next/dist/compiled/server-only/empty.js")}});
const {createMetaAttentionAdapter,META_ATTENTION_LINE:scope}=await jiti.import("../lib/atencion-meta.ts");
const {createAttentionMetaStore}=await jiti.import("../lib/atencion-meta-storage.ts");
const {welcomePermissionButtons,loadVerifiedWelcomePermission,persistWelcomePermissionDecision,listWelcomePermissionResumeCandidates}=await jiti.import("../lib/finser-native-welcome-permission.ts");
const env={WHATSAPP_AUTOMATIONS_PROVIDER:"meta",WHATSAPP_ATTENTION_SEND_ENABLED:"true",WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED:"true",
  WHATSAPP_ATTENTION_PHONE_NUMBER_ID:scope.phoneNumberId,WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:scope.wabaId,
  WHATSAPP_ATTENTION_ACCESS_TOKEN:"fixture-only-meta-token",WHATSAPP_GRAPH_API_VERSION:"v25.0",WHATSAPP_ATTENTION_APP_SECRET:"fixture-only-app-secret",
  WHATSAPP_ATTENTION_VERIFY_TOKEN:"fixture-only-verify-token",WHATSAPP_FINSER_WELCOME_PLAN_ENABLED:"true",WHATSAPP_FINSER_WELCOME_PLAN_OWNER_CONFIRMED:"true",
  WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE:"finser_bienvenida_plan_v2",DAPTA_BIENVENIDA_ENABLED:"true"};
const phone="573001234567",op="bienvenida:permiso:credito:123",promptWamid="wamid.FIXTURE_PROMPT";
const creditCreated="2026-12-28T00:00:00.000Z",promptCreated="2026-12-28T00:01:00.000Z",started="2026-12-28T00:01:02.000Z",clickAt="2026-12-28T00:02:00.000Z";
const now=new Date("2026-12-28T00:03:00.000Z");
const buttons=welcomePermissionButtons({operationKey:op,phone},env);
const adapter=db=>({$queryRawUnsafe:async(sql,...params)=>(await db.query(sql,params)).rows,$transaction:fn=>db.transaction(tx=>fn(adapter(tx)))});
function event({number=phone,id=`wamid.${randomUUID()}`,at=clickAt,label="SÍ, ENVIAR MI PLAN",payload=buttons.yes,context=promptWamid,type="button"}={}){
  return {id,from:number,timestamp:String(Date.parse(at)/1000),type,
    ...(type==="text"?{text:{body:label}}:type==="interactive"?{interactive:{type:"button_reply",button_reply:{title:label,id:payload}}}:{button:{text:label,payload}}),
    ...(context?{context:{id:context}}:{})};
}
function parse(message,secret=env.WHATSAPP_ATTENTION_APP_SECRET) {
  const bytes=Buffer.from(JSON.stringify({object:"whatsapp_business_account",entry:[{id:scope.wabaId,changes:[{field:"messages",value:{
    messaging_product:"whatsapp",metadata:{phone_number_id:scope.phoneNumberId},contacts:[{wa_id:message.from}],messages:[message]}}]}]}));
  const signature="sha256="+createHmac("sha256",secret).update(bytes).digest("hex");
  return createMetaAttentionAdapter({env,now:()=>now.getTime(),fetch:async()=>{throw Error("No network")}}).parseWebhook(bytes,signature);
}
async function fixture(t,{early=false}={}) {
  const db=new PGlite();t.after(()=>db.close());
  await db.exec('CREATE TABLE "Sede"(id integer PRIMARY KEY); CREATE TABLE "Usuario"(id integer PRIMARY KEY); CREATE TABLE "Vendedor"(id integer PRIMARY KEY); CREATE TABLE "Credito"(id integer PRIMARY KEY)');
  await db.exec(readFileSync(path.join(root,"scripts/setup-atencion.sql"),"utf8"));
  await installWhatsAppAutomationMetaSchema({query:async(sql,params)=>sql.includes("pg_advisory_lock(")||sql.includes("pg_advisory_unlock(")?{rows:[]}:sql.startsWith("BEGIN;")?(await db.exec(sql)).at(-1):db.query(sql,params)},{welcomeV2Enabled:true});
  const database=adapter(db);
  const store=createAttentionMetaStore(database,{scope,sendingEnabled:true,cutoverConfirmed:true,now:()=>now,onWelcomePermission:(tx,input)=>persistWelcomePermissionDecision(tx,input,env,now)});
  const conv=randomUUID(),message=randomUUID(),outbox=randomUUID();
  await db.query(`INSERT INTO "AttentionConversation"(id,channel,phone,name,"metaManaged") VALUES($1,'whatsapp',$2,'Titular ficticio',true)`,[conv,"+"+phone]);
  await db.query(`INSERT INTO "AttentionMetaBinding"(id,"conversationId","phoneNumberId","wabaId","contactId") VALUES($1,$2,$3,$4,$5)`,[randomUUID(),conv,scope.phoneNumberId,scope.wabaId,phone]);
  await db.query(`INSERT INTO "AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt","metaPhoneNumberId","metaWamid") VALUES($1,$2,$3,'outbound','Permiso',$4,$5,$6)`,[message,conv,"automation:"+outbox,started,scope.phoneNumberId,early?null:promptWamid]);
  await db.query(`INSERT INTO "WhatsAppAutomationMetaOutbox"(id,"operationKey",provider,fingerprint,"templateName",language,"phoneNumberId","wabaId","contactId","bodyParameters","conversationId","messageId",status,wamid,"sendStartedAt","acceptedAt","createdAt")
    VALUES($1,$2,'meta',$3,'finser_permiso_plan_v1','es',$4,$5,$6,'[]',$7,$8,$9,$10,$11,$12,$13)`,
    [outbox,op,"a".repeat(64),scope.phoneNumberId,scope.wabaId,phone,conv,message,early?"sending":"accepted",early?null:promptWamid,started,early?null:started,promptCreated]);
  const ingest=async msg=>store.ingest(parse(msg));
  const grant=(patch={})=>loadVerifiedWelcomePermission(database,{creditId:123,phone,createdAt:creditCreated,now,env,lock:false,...patch});
  const audit=async()=>(await db.query(`SELECT metadata FROM "AttentionAudit" WHERE action='META_WELCOME_PERMISSION_DECISION' ORDER BY id`)).rows;
  return {db,store,ingest,grant,audit,outbox};
}
test("opaque quick reply is authenticated, ordinary text and wrong signatures cannot create it",()=>{
  assert.match(buttons.yes,/^fwp1_y_[A-Za-z0-9_-]{43}$/);
  assert.notEqual(buttons.yes,welcomePermissionButtons({operationKey:op,phone:"573001234568"},env).yes);
  assert.equal(parse(event()).messages[0].welcomePermission.decision,"granted");
  assert.equal(parse(event({type:"interactive",payload:buttons.no,label:"NO, GRACIAS"})).messages[0].welcomePermission.decision,"declined");
  assert.equal(parse(event({type:"text"})).messages[0].welcomePermission,undefined);
  assert.equal(parse(event({context:null})).messages[0].welcomePermission,undefined);
  assert.equal(parse(event({label:"NO, GRACIAS"})).messages[0].welcomePermission,undefined);
  assert.throws(()=>parse(event(),"incorrect-secret"));
});
test("Meta ingress persists a single receipt, permits benign subsequent text and blocks withdrawal or tampering",async t=>{
  const f=await fixture(t),click=event();
  await f.ingest(click);await f.ingest(click);
  const records=await f.audit();assert.equal(records.length,1);
  assert.ok(!JSON.stringify(records).includes(buttons.yes));
  const proof=await f.grant();assert.equal(proof.grantedAt,clickAt);assert.equal(proof.reservationFingerprint,"a".repeat(64));
  assert.equal(await f.grant({phone:"573001234568"}),null);
  assert.equal(await f.grant({creditId:124}),null);
  assert.equal(await f.grant({now:new Date("2026-12-29T00:00:01.000Z")}),null);
  await f.ingest(event({type:"text",label:"Gracias, ¿cómo hago para pagar?",at:"2026-12-28T00:02:12.000Z"}));
  assert.ok(await f.grant());
  await assert.rejects(f.db.query(`UPDATE "AttentionAudit" SET metadata=jsonb_set(metadata,'{mac}',to_jsonb($1::text)) WHERE action='META_WELCOME_PERMISSION_DECISION'`,["b".repeat(64)]),/append-only/);
  assert.equal(await f.grant({env:{...env,WHATSAPP_ATTENTION_APP_SECRET:"updated-fixture-secret"}}),null);
  await f.ingest(event({type:"text",label:"No me escriban, por favor",at:"2026-12-28T00:02:20.000Z"}));
  assert.equal(await f.grant(),null);
});
test("wrong number, token and context never authorize; a native decline is terminal",async t=>{
  const f=await fixture(t);
  await f.ingest(event({number:"573001234568"}));
  await f.ingest(event({context:"wamid.OTHER"}));
  await f.ingest(event({payload:welcomePermissionButtons({operationKey:"bienvenida:permiso:credito:124",phone},env).yes}));
  assert.equal((await f.audit()).length,0);assert.equal(await f.grant(),null);
  await f.ingest(event({label:"NO, GRACIAS",payload:buttons.no,at:"2026-12-28T00:02:05.000Z"}));
  assert.equal((await f.audit())[0].metadata.decision,"declined");
  await f.ingest(event({at:"2026-12-28T00:02:15.000Z"}));
  assert.equal(await f.grant(),null);
});
test("early authentic callback survives provider ACK, and cannot authorize before the exact ACK",async t=>{
  const f=await fixture(t,{early:true});await f.ingest(event());
  assert.equal((await f.audit()).length,1);assert.equal(await f.grant(),null);
  await f.db.query(`UPDATE "WhatsAppAutomationMetaOutbox" SET status='accepted',wamid=$1,"acceptedAt"=$2 WHERE id=$3`,["wamid.OTHER",clickAt,f.outbox]);
  assert.equal(await f.grant(),null);
  await f.db.query(`UPDATE "WhatsAppAutomationMetaOutbox" SET wamid=$1 WHERE id=$2`,[promptWamid,f.outbox]);
  assert.ok(await f.grant());
});

test("the bounded polling query rotates past five held candidates and excludes a reserved plan",async t=>{
  const f=await fixture(t);await f.ingest(event());
  await f.db.query(`UPDATE "WhatsAppAutomationMetaOutbox" SET "createdAt"=now() WHERE id=$1`,[f.outbox]);
  const original=(await f.audit())[0].metadata;
  for (const creditId of [124,125,126,127,128]) {
    const id=randomUUID(),messageId=randomUUID(),key=`bienvenida:permiso:credito:${creditId}`;
    await f.db.query(`INSERT INTO "AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt") VALUES($1,$2,$3,'outbound','Permiso',now())`,[messageId,original.conversationId,"automation:"+id]);
    await f.db.query(`INSERT INTO "WhatsAppAutomationMetaOutbox"(id,"operationKey",provider,fingerprint,"templateName",language,"phoneNumberId","wabaId","contactId","bodyParameters","conversationId","messageId",status,wamid,"sendStartedAt","acceptedAt")
      VALUES($1,$2,'meta',$3,'finser_permiso_plan_v1','es',$4,$5,$6,'[]',$7,$8,'accepted',$9,now(),now())`,
      [id,key,"a".repeat(64),scope.phoneNumberId,scope.wabaId,phone,original.conversationId,messageId,`wamid.PROMPT_${creditId}`]);
    // Make synthetic held candidates to test scheduling; their altered MACs are rejected by the authority.
    await f.db.query(`INSERT INTO "AttentionAudit"("conversationId","actorKind","actorKey",action,metadata) VALUES($1,'system','SYSTEM_META','META_WELCOME_PERMISSION_DECISION',$2::jsonb)`,
      [original.conversationId,JSON.stringify({...original,promptId:id,operationKey:key})]);
  }
  const db=adapter(f.db),first=await listWelcomePermissionResumeCandidates(db,"");
  assert.equal(first.length,5);assert.equal(first.at(-1).operationKey,"bienvenida:permiso:credito:127");
  const second=await listWelcomePermissionResumeCandidates(db,first.at(-1).operationKey);
  assert.equal(second[0].operationKey,"bienvenida:permiso:credito:128");
  await f.db.query(`UPDATE "WhatsAppAutomationMetaOutbox" SET "operationKey"='bienvenida:credito:128',"templateName"='finser_bienvenida_plan_v2' WHERE "operationKey"='bienvenida:permiso:credito:128'`);
  const final=await listWelcomePermissionResumeCandidates(db,first.at(-1).operationKey);
  assert.equal(final[0].operationKey,"bienvenida:permiso:credito:123");
});
