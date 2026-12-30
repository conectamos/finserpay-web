import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { PGlite } from "@electric-sql/pglite";
import { unrestrictedMetaRateLimitFixture } from "./meta-rate-limit-legacy-fixture.mjs";
import { installWhatsAppAutomationMetaSchema, installWelcomeV2Template, installWelcomeV3Templates, installWelcomeV5Templates } from "../scripts/whatsapp-automation-meta-schema.mjs";
import { validateWelcomePlanV3Release } from "../scripts/movil-ai-mfin/install-collections-live.mjs";

const root = path.resolve(import.meta.dirname, "..");
const jiti = createJiti(import.meta.url, {alias:{"@":root,"server-only":path.join(root,"node_modules/next/dist/compiled/server-only/empty.js")}});
const {
  FINSER_WELCOME_PLAN_TEMPLATE, FINSER_WELCOME_PLAN_V2_TEMPLATE, FINSER_WELCOME_PLAN_V3_TEMPLATE, FINSER_WELCOME_PLAN_V5_TEMPLATE,
  FINSER_WELCOME_CONECTAMOS_TEMPLATE, FINSER_WELCOME_PERMISSION_TEMPLATE, FINSER_WELCOME_PLAN_BUTTON,
  WELCOME_PLAN_CONTENT, META_AUTOMATION_SCOPE, META_AUTOMATION_TEMPLATES,
  isMetaAutomationConfigured, selectedWelcomePlanTemplate, isWelcomePlanTemplate, isWelcomePlanSummaryTemplate,
} = await jiti.import("../lib/whatsapp-automation-meta-config.ts");
const { verifyWhatsAppAutomationTemplateReady } = await jiti.import("../lib/whatsapp-automation-meta.ts");
const ids = {
  [FINSER_WELCOME_PLAN_V3_TEMPLATE]:"123456789046001",
  [FINSER_WELCOME_CONECTAMOS_TEMPLATE]:"123456789046002",
  [FINSER_WELCOME_PLAN_V5_TEMPLATE]:"1848082876428300",
};
const env = () => ({
  WHATSAPP_AUTOMATIONS_PROVIDER:"meta", WHATSAPP_ATTENTION_SEND_ENABLED:"true", WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED:"true",
  WHATSAPP_GRAPH_API_VERSION:"v25.0", WHATSAPP_ATTENTION_PHONE_NUMBER_ID:META_AUTOMATION_SCOPE.phoneNumberId,
  WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:META_AUTOMATION_SCOPE.wabaId, WHATSAPP_ATTENTION_ACCESS_TOKEN:randomUUID(),
  WHATSAPP_FINSER_WELCOME_PLAN_ENABLED:"true", WHATSAPP_FINSER_WELCOME_PLAN_OWNER_CONFIRMED:"true",
  WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE:FINSER_WELCOME_PLAN_V3_TEMPLATE,
  WHATSAPP_FINSER_WELCOME_PLAN_V3_META_ID:ids[FINSER_WELCOME_PLAN_V3_TEMPLATE],
  WHATSAPP_FINSER_WELCOME_CONECTAMOS_META_ID:ids[FINSER_WELCOME_CONECTAMOS_TEMPLATE],
});
const newTemplates = [FINSER_WELCOME_PLAN_V3_TEMPLATE,FINSER_WELCOME_CONECTAMOS_TEMPLATE];
const v5env=()=>({...env(),WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE:FINSER_WELCOME_PLAN_V5_TEMPLATE,
  WHATSAPP_FINSER_WELCOME_PLAN_V5_META_ID:ids[FINSER_WELCOME_PLAN_V5_TEMPLATE]});
const abandonedGeneralTemplate = "finser_bienvenida_plan_v3"; // Superseded draft, never enabled.

test("Railway selects only the exact welcome release ahead of historical pins and refuses competing releases before imports",t=>{
  const dir=mkdtempSync(path.join(tmpdir(),"welcome-predeploy-"));
  const subdir=path.join(dir,"movil-ai-mfin");
  mkdirSync(subdir);
  const entry=path.join(dir,"railway-predeploy.mjs");
  const live=path.join(subdir,"install-collections-live.mjs");
  const seller=path.join(dir,"install-vendedor-chat.mjs");
  copyFileSync(path.join(root,"scripts/railway-predeploy.mjs"),entry);
  writeFileSync(live,`console.log("live imported");
    export async function upgradeWelcomePlanV3Templates(env) { console.log("welcome",env.WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE); }
    export async function upgradeSaraBirthyearAuth() { console.log("sara"); }`);
  writeFileSync(seller,`console.log("seller imported");export async function installSellerRelease() { console.log("seller"); }`);
  t.after(()=>{for(const file of [entry,live,seller])unlinkSync(file);rmdirSync(subdir);rmdirSync(dir)});
  const sha="a".repeat(40),old="b".repeat(40);
  const run=overrides=>spawnSync(process.execPath,[entry],{encoding:"utf8",env:{
    RAILWAY_GIT_COMMIT_SHA:sha,FINSER_WELCOME_PLAN_V3_RELEASE_COMMIT:sha,...overrides,
  }});
  for(const score of [old,""])for(const selected of [FINSER_WELCOME_PLAN_V3_TEMPLATE,FINSER_WELCOME_PLAN_V5_TEMPLATE]){
    const result=run({FINSER_DATACREDITO_SCORE_RANGE_RELEASE_COMMIT:score,FINSER_VENDEDOR_CHAT_RELEASE_COMMIT:old,
      FINSER_SARA_BIRTHYEAR_RELEASE_COMMIT:old,FINSER_CREDIT_HOLDER_AUTH_RELEASE_COMMIT:old,
      WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE:selected});
    assert.equal(result.status,0,result.stderr);
    assert.deepEqual(result.stdout.trim().split(/\r?\n/),["live imported","welcome "+selected]);
  }
  for(const name of ["FINSER_DATACREDITO_SCORE_RANGE_RELEASE_COMMIT","FINSER_VENDEDOR_CHAT_RELEASE_COMMIT",
    "FINSER_SARA_BIRTHYEAR_RELEASE_COMMIT","FINSER_CLAIMS_ONLY_PREDEPLOY_COMMIT","FINSER_MOVIL_COLLECTIONS_LIVE_ROUTING_COMMIT"]){
    const result=run({[name]:sha});
    assert.notEqual(result.status,0);
    assert.match(result.stderr,/FINSER_WELCOME_PLAN_V3_COMPETING_RELEASE/);
    assert.equal(result.stdout,"");
  }
  for(const invalid of [{FINSER_WELCOME_PLAN_V3_RELEASE_COMMIT:old},
    {FINSER_WELCOME_PLAN_V3_RELEASE_COMMIT:"invalid",RAILWAY_GIT_COMMIT_SHA:"invalid"}]){
    const result=run(invalid);
    assert.notEqual(result.status,0);
    assert.match(result.stderr,/FINSER_WELCOME_PLAN_V3_RELEASE_MISMATCH/);
    assert.equal(result.stdout,"");
  }
  const regular=run({FINSER_WELCOME_PLAN_V3_RELEASE_COMMIT:"",FINSER_VENDEDOR_CHAT_RELEASE_COMMIT:sha});
  assert.equal(regular.status,0,regular.stderr);
  assert.match(regular.stdout,/^seller imported\r?\nseller\r?\n/);
});

test("new welcome modes preserve the legacy selector and require both distinct provider IDs", () => {
  const config = env();
  for (const name of newTemplates) {
    assert.equal(isWelcomePlanTemplate(name),true);
    assert.equal(isWelcomePlanSummaryTemplate(name),true);
    assert.equal(isMetaAutomationConfigured(config,name),true);
    assert.equal(META_AUTOMATION_TEMPLATES[name].parameters,WELCOME_PLAN_CONTENT[name].names.length);
  }
  assert.equal(isMetaAutomationConfigured(config,FINSER_WELCOME_PERMISSION_TEMPLATE),true);
  assert.equal(isMetaAutomationConfigured(config,FINSER_WELCOME_PLAN_V2_TEMPLATE),true);
  assert.equal(isMetaAutomationConfigured(config,FINSER_WELCOME_PLAN_TEMPLATE),false);
  assert.equal(isWelcomePlanTemplate(abandonedGeneralTemplate),false);
  assert.equal(selectedWelcomePlanTemplate({...config,WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE:abandonedGeneralTemplate}),null);
  assert.equal(selectedWelcomePlanTemplate({...config,WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE:FINSER_WELCOME_CONECTAMOS_TEMPLATE}),null);
  for (const invalid of [undefined,"not numeric",ids[FINSER_WELCOME_PLAN_V3_TEMPLATE]]) {
    for (const name of newTemplates)
      assert.equal(isMetaAutomationConfigured({...config,WHATSAPP_FINSER_WELCOME_CONECTAMOS_META_ID:invalid},name),false);
  }
  const old = {...config,WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE:FINSER_WELCOME_PLAN_V2_TEMPLATE};
  assert.equal(isMetaAutomationConfigured(old,FINSER_WELCOME_PLAN_V2_TEMPLATE),true);
  assert.equal(isMetaAutomationConfigured(old,FINSER_WELCOME_PERMISSION_TEMPLATE),true);
  for (const name of newTemplates) assert.equal(isMetaAutomationConfigured(old,name),false);
});

test("the isolated predeploy only accepts its exact approved SHA, two distinct IDs and the live welcome configuration",()=>{
  const release={...env(),FINSER_WELCOME_PLAN_V3_RELEASE_COMMIT:"a".repeat(40),RAILWAY_GIT_COMMIT_SHA:"a".repeat(40),
    FINSER_CREDIT_HOLDER_AUTH_RELEASE_COMMIT:"b".repeat(40),DAPTA_BIENVENIDA_ENABLED:"true",
    FINSER_MOVIL_COLLECTIONS_LIVE_RESIDENT_ENABLED:"true"};
  assert.doesNotThrow(()=>validateWelcomePlanV3Release(release));
  const v5Release={...release,...v5env()};
  assert.doesNotThrow(()=>validateWelcomePlanV3Release(v5Release));
  for(const invalid of [undefined,"not-numeric","123456789046003",ids[FINSER_WELCOME_PLAN_V3_TEMPLATE],ids[FINSER_WELCOME_CONECTAMOS_TEMPLATE],"2020158952294000"]){
    const changed={...v5Release,WHATSAPP_FINSER_WELCOME_PLAN_V5_META_ID:invalid};
    assert.throws(()=>validateWelcomePlanV3Release(changed),/welcome_v3_release/);
    assert.equal(isMetaAutomationConfigured(changed,FINSER_WELCOME_PLAN_V5_TEMPLATE),false);
  }
  for(const changed of [
    {RAILWAY_GIT_COMMIT_SHA:"c".repeat(40)}, {WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE:FINSER_WELCOME_PLAN_V2_TEMPLATE},
    {FINSER_MOVIL_COLLECTIONS_LIVE_ROUTING_COMMIT:"c".repeat(40)}, {FINSER_MOVIL_COLLECTIONS_LIVE_INSTALL_ENABLED:"true"},
    {WHATSAPP_FINSER_WELCOME_CONECTAMOS_META_ID:release.WHATSAPP_FINSER_WELCOME_PLAN_V3_META_ID},
    {WHATSAPP_FINSER_WELCOME_PLAN_V3_META_ID:"2020158952294000"}, {WHATSAPP_FINSER_WELCOME_PLAN_OWNER_CONFIRMED:"false"},
    {WHATSAPP_ATTENTION_PHONE_NUMBER_ID:"another"}, {DAPTA_BIENVENIDA_ENABLED:"false"}
  ]) assert.throws(()=>validateWelcomePlanV3Release({...release,...changed}),/welcome_v3_release/);
});

function providerTemplate(name,format="NAMED") {
  const content=WELCOME_PLAN_CONTENT[name];
  const body=format==="NAMED"?content.body:content.names.reduce((copy,key,index)=>copy.replace(`{{${key}}}`,`{{${index+1}}}`),content.body);
  return {id:ids[name],name,status:"APPROVED",language:"es",category:"UTILITY",parameter_format:format,
    components:[{type:"HEADER",format:"DOCUMENT"},{type:"BODY",text:body},{type:"BUTTONS",buttons:[FINSER_WELCOME_PLAN_BUTTON]}]};
}
async function ready(name,row,configuration=env()) {
  return verifyWhatsAppAutomationTemplateReady(name,{env:configuration,database:{},rateLimitGuard:unrestrictedMetaRateLimitFixture,
    fetcher:async()=>new Response(JSON.stringify({data:[row]}),{status:200,headers:{"content-type":"application/json"}})});
}
test("Meta approval must match each template ID, exact copy, PDF, language and app button",async()=>{
  for (const name of newTemplates) {
    for (const format of ["NAMED","POSITIONAL"]) {
      assert.deepEqual(await ready(name,providerTemplate(name,format)),{ready:true,code:"TEMPLATE_APPROVED"});
    }
    const row=providerTemplate(name);
    const wrongId=ids[newTemplates.find(candidate=>candidate!==name)];
    const badBody={...row,components:[row.components[0],{...row.components[1],text:row.components[1].text+" "},row.components[2]]};
    const badDoc={...row,components:[{type:"HEADER",format:"IMAGE"},...row.components.slice(1)]};
    const badButton={...row,components:[...row.components.slice(0,2),{type:"BUTTONS",buttons:[{...FINSER_WELCOME_PLAN_BUTTON,url:"https://example.com"}]}]};
    for (const invalid of [{...row,id:wrongId}, {...row,category:"MARKETING"}, {...row,language:"es_AR"}, {...row,status:"PENDING"}, badBody,badDoc,badButton]) {
      assert.equal((await ready(name,invalid)).ready,false);
    }
  }
});

test("V5 shortens only the four dividers and requires its own approved document template and pin",async()=>{
  const v4=FINSER_WELCOME_PLAN_V3_TEMPLATE,v5=FINSER_WELCOME_PLAN_V5_TEMPLATE;
  const old=WELCOME_PLAN_CONTENT[v4],next=WELCOME_PLAN_CONTENT[v5];
  assert.equal(v5,"finser_bienvenida_plan_v5");
  assert.equal(next.body,old.body.replaceAll("━".repeat(16),"━".repeat(9)));
  assert.deepEqual(next.body.split("\n").filter(line=>line.includes("━")),Array(4).fill("━━━━━━━━━"));
  assert.deepEqual(next.names,old.names);
  const config=v5env();
  assert.equal(selectedWelcomePlanTemplate(config),v5);
  for(const name of [v5,FINSER_WELCOME_CONECTAMOS_TEMPLATE,FINSER_WELCOME_PLAN_V2_TEMPLATE,FINSER_WELCOME_PERMISSION_TEMPLATE])
    assert.equal(isMetaAutomationConfigured(config,name),true);
  assert.equal(isMetaAutomationConfigured(config,v4),false);
  assert.equal(isMetaAutomationConfigured({...config,WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE:v4},v5),false);
  assert.equal(isMetaAutomationConfigured({...config,WHATSAPP_FINSER_WELCOME_PLAN_V3_META_ID:undefined},v5),false);
  for(const format of ["NAMED","POSITIONAL"])
    assert.deepEqual(await ready(v5,providerTemplate(v5,format),v5env()),{ready:true,code:"TEMPLATE_APPROVED"});
  const row=providerTemplate(v5);
  for(const invalid of [{...row,id:ids[v4]},{...row,status:"PENDING"},{...row,components:providerTemplate(v4).components},
    {...row,components:row.components.slice(1)},{...row,components:row.components.slice(0,2)}])
    assert.equal((await ready(v5,invalid,v5env())).ready,false);
});

test("separated formats expose only their ordered fields and retain the spaced sections",()=>{
  const general=WELCOME_PLAN_CONTENT[FINSER_WELCOME_PLAN_V3_TEMPLATE];
  const ally=WELCOME_PLAN_CONTENT[FINSER_WELCOME_CONECTAMOS_TEMPLATE];
  assert.deepEqual(general.names,["nombre","referencia","imei","inicial","valor_credito","valor_cuota","plazo","total_pagar","fechas_pago","primer_vencimiento"]);
  assert.deepEqual(ally.names,["nombre","fechas_pago","primer_vencimiento","referencia","inicial","valor_credito","valor_cuota","plazo"]);
  for(const content of [general,ally]){
    assert.deepEqual([...content.body.matchAll(/\{\{([a-z_]+)\}\}/g)].map(match=>match[1]),content.names);
  }
  assert.match(general.body,/\n\n▪️ Referencia: \*\{\{referencia\}\}\*/);
  assert.match(general.body,/▪️ IMEI: \*\{\{imei\}\}\*/);
  assert.match(general.body,/▪️ Total a pagar en cuotas: \*\{\{total_pagar\}\}\*/);
  assert.match(general.body,/━━━━━━━━━━━━━━━━\n💳 \*MEDIOS DE PAGO\*\n━━━━━━━━━━━━━━━━/);
  assert.match(general.body,/\n\n\*FINSER PAY\* 💚\nInnovación Financiera$/);
  assert.match(ally.body,/\n\n- \*Referencia:\* \{\{referencia\}\}/);
  assert.match(ally.body,/\n\nSi necesitas ayuda/);
  assert.doesNotMatch(ally.body,/IMEI|Total a pagar/);
});

test("outbox upgrade installs both new template names without weakening legacy allowlist and permission index",async t=>{
  const db=new PGlite();t.after(()=>db.close());
  await db.exec('CREATE TABLE "Sede"(id integer PRIMARY KEY); CREATE TABLE "Usuario"(id integer PRIMARY KEY); CREATE TABLE "Vendedor"(id integer PRIMARY KEY); CREATE TABLE "Credito"(id integer PRIMARY KEY);');
  await db.exec(readFileSync(path.join(root,"scripts/setup-atencion.sql"),"utf8"));
  const client={query:async(sql,params)=>sql.includes("pg_advisory_lock(")?{rows:[]}:sql.startsWith("BEGIN;")?(await db.exec(sql)).at(-1):db.query(sql,params)};
  await installWhatsAppAutomationMetaSchema(client,{welcomeV2Enabled:true});
  const definition=async()=>(await db.query("SELECT oid,pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname='WhatsAppAutomationMetaOutbox_templateName_check'")).rows[0];
  const index=async()=>(await db.query("SELECT oid FROM pg_class WHERE relname='WhatsAppAutomationMetaOutbox_welcome_permission'")).rows[0];
  const before=await definition(),indexBefore=await index();
  const allowed=definition=>[...definition.def.matchAll(/'([^']+)'/g)].map(match=>match[1]).sort();
  await db.transaction(tx=>installWelcomeV3Templates(tx));
  const upgraded=await definition();
  assert.notEqual(upgraded.oid,before.oid);
  assert.deepEqual(allowed(upgraded),[...allowed(before),...newTemplates].sort());
  assert.ok(!allowed(upgraded).includes(abandonedGeneralTemplate));
  for(const name of [...newTemplates,FINSER_WELCOME_PLAN_TEMPLATE,FINSER_WELCOME_PLAN_V2_TEMPLATE,FINSER_WELCOME_PERMISSION_TEMPLATE]) assert.ok(upgraded.def.includes(`'${name}'`));
  assert.equal((await index()).oid,indexBefore.oid);
  await db.transaction(tx=>installWelcomeV3Templates(tx));
  await db.transaction(tx=>installWelcomeV2Template(tx));
  await installWhatsAppAutomationMetaSchema(client);
  assert.deepEqual(await definition(),upgraded);
  assert.equal((await index()).oid,indexBefore.oid);
  await db.transaction(tx=>installWelcomeV5Templates(tx));
  const latest=await definition();
  assert.deepEqual(allowed(latest),[...allowed(upgraded),FINSER_WELCOME_PLAN_V5_TEMPLATE].sort());
  await db.transaction(tx=>installWelcomeV5Templates(tx));
  await db.transaction(tx=>installWelcomeV3Templates(tx));
  await db.transaction(tx=>installWelcomeV2Template(tx));
  await installWhatsAppAutomationMetaSchema(client,{welcomeV5Enabled:true});
  await installWhatsAppAutomationMetaSchema(client,{welcomeV3Enabled:true});
  await installWhatsAppAutomationMetaSchema(client);
  assert.deepEqual(await definition(),latest);
  assert.equal((await index()).oid,indexBefore.oid);
  await db.exec(`ALTER TABLE "WhatsAppAutomationMetaOutbox" DROP CONSTRAINT "WhatsAppAutomationMetaOutbox_templateName_check";
    ALTER TABLE "WhatsAppAutomationMetaOutbox" ADD CONSTRAINT "WhatsAppAutomationMetaOutbox_templateName_check"
    CHECK("templateName" IN ('bienvenida','${FINSER_WELCOME_CONECTAMOS_TEMPLATE}'));`);
  const incomplete=await definition();
  await assert.rejects(installWhatsAppAutomationMetaSchema(client),/WHATSAPP_AUTOMATION_SCHEMA_TEMPLATES/);
  await assert.rejects(db.transaction(tx=>installWelcomeV5Templates(tx)),/WHATSAPP_AUTOMATION_SCHEMA_TEMPLATES/);
  assert.deepEqual(await definition(),incomplete);
});
