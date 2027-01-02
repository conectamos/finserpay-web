import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { PGlite } from "@electric-sql/pglite";
import { installWhatsAppAutomationMetaSchema } from "../scripts/whatsapp-automation-meta-schema.mjs";
import { whatsappMetaRateLimitSchemaStatements } from "../scripts/whatsapp-meta-rate-limit-schema.mjs";

const root=path.resolve(import.meta.dirname,"..");
const jiti=createJiti(import.meta.url,{alias:{"@":root,"server-only":path.join(root,"node_modules/next/dist/compiled/server-only/empty.js")}});
const {createWhatsAppAutomationMetaSender}=await jiti.import("../lib/whatsapp-automation-meta.ts");
const {AutomationError}=await jiti.import("../lib/whatsapp-automation-meta-storage.ts");
const {createMetaAttentionAdapter,META_ATTENTION_LINE,AttentionMetaError}=await jiti.import("../lib/atencion-meta.ts");
const {readMetaManualTemplate}=await jiti.import("../lib/atencion-meta-templates.ts");
const {createMetaRateLimitGuard,MetaRateLimitStorageError}=await jiti.import("../lib/whatsapp-meta-rate-limit.ts");
const phone="573001234567",start=Date.parse("2026-12-13T17:00:00.000Z");
const scope={phoneNumberId:META_ATTENTION_LINE.phoneNumberId,wabaId:META_ATTENTION_LINE.wabaId};
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{"Content-Type":"application/json"}});
const input=()=>({operationKey:`synthetic:${randomUUID()}`,template:"bienvenida",phone,body:["Persona de prueba"]});
const manualTemplate={id:"12345678901",name:"soporte",language:"es",category:"UTILITY",status:"APPROVED",parameter_format:"POSITIONAL",components:[{type:"BODY",text:"Consulta de soporte."}]};
function adapter(db){
  let transactions=Promise.resolve();
  return {$queryRawUnsafe:async(sql,...values)=>(await db.query(sql,values)).rows,$flushTransactions:()=>transactions,$transaction:run=>{
    const next=transactions.then(()=>db.transaction(tx=>run({$queryRawUnsafe:async(sql,...values)=>(await tx.query(sql,values)).rows})));
    transactions=next.catch(()=>undefined);return next;
  }};
}
async function fixture(t){
  const db=new PGlite();let database;t.after(async()=>{await new Promise(resolve=>setImmediate(resolve));await database?.$flushTransactions();await db.close();});
  await db.exec('CREATE TABLE "Sede"(id integer PRIMARY KEY);CREATE TABLE "Usuario"(id integer PRIMARY KEY);CREATE TABLE "Vendedor"(id integer PRIMARY KEY);CREATE TABLE "Credito"(id integer PRIMARY KEY);');
  await db.exec(readFileSync(path.join(root,"scripts/setup-atencion.sql"),"utf8"));
  const client={query:async(sql,values)=>sql.includes("pg_advisory_lock(")?{rows:[]}:sql.startsWith("BEGIN;")?(await db.exec(sql)).at(-1):db.query(sql,values)};
  await installWhatsAppAutomationMetaSchema(client);
  for(const sql of whatsappMetaRateLimitSchemaStatements)await db.exec(sql);
  database=adapter(db);let clock=start;
  const env={WHATSAPP_AUTOMATIONS_PROVIDER:"meta",WHATSAPP_ATTENTION_SEND_ENABLED:"true",WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED:"true",
    WHATSAPP_ATTENTION_PHONE_NUMBER_ID:scope.phoneNumberId,WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:scope.wabaId,
    WHATSAPP_ATTENTION_ACCESS_TOKEN:`synthetic-${randomUUID()}`,WHATSAPP_ATTENTION_APP_SECRET:"synthetic-app-secret",WHATSAPP_ATTENTION_VERIFY_TOKEN:"synthetic-verify-token",WHATSAPP_GRAPH_API_VERSION:"v25.0"};
  const guard=()=>createMetaRateLimitGuard(database,{now:()=>clock});
  const calls=[];
  const wire=(custom=()=>undefined)=>async(url,init)=>{
    const parsed=new URL(url);calls.push({url:parsed,init});
    assert.equal(parsed.origin,"https://graph.facebook.com");
    const changed=await custom(parsed,init);if(changed!==undefined)return changed;
    if(parsed.pathname.endsWith("/messages"))return json({messaging_product:"whatsapp",contacts:[{input:phone,wa_id:phone}],messages:[{id:`wamid.synthetic-${randomUUID()}`}]});
    if(parsed.pathname.endsWith("/media"))return json({id:"987654321987654"});
    if(parsed.pathname.endsWith("/phone_numbers"))return json({data:[{id:scope.phoneNumberId,display_phone_number:META_ATTENTION_LINE.displayPhone}]});
    if(parsed.pathname.endsWith("/message_templates"))return json({data:parsed.searchParams.get("name")==="soporte"?[manualTemplate]:[{id:"12345678901",name:"bienvenida",language:"es",status:"APPROVED",parameter_format:"POSITIONAL",components:[{type:"BODY",text:"Hola {{1}}."}]}]});
    return json({id:scope.phoneNumberId,display_phone_number:META_ATTENTION_LINE.displayPhone});
  };
  return {db,database,env,calls,wire,guard,now:()=>clock,advance:ms=>{clock+=ms;},
    native:(custom,extra={})=>createMetaAttentionAdapter({env,now:()=>clock,fetch:wire(custom),rateLimitGuard:guard(),...extra}),
    automatic:(custom,extra={})=>createWhatsAppAutomationMetaSender({env,database,now:()=>clock,fetcher:wire(custom),...extra}),
    manual:()=>({recipient:phone,attemptId:randomUUID(),cutoverConfirmed:true,lastInboundAt:new Date(clock-60_000).toISOString(),text:"Texto artificial"})};
}

test("80008 automático persiste por WABA, bloquea CRM y otro sender/reinicio sin nuevo Graph; vence por reloj",async t=>{
  const f=await fixture(t),intent=input();
  const send=f.automatic(url=>url.pathname.endsWith("/messages")?json({error:{code:80008}},400):undefined);
  const result=await send(intent);assert.equal(result.status,"failed");assert.equal(result.code,"META_RATE_LIMITED");assert.equal(result.retryAt,start+3_600_000);
  const count=f.calls.length;
  assert.equal((await send(intent)).status,"failed");assert.equal(f.calls.length,count,"el mismo UUID no redespacha");
  let claimed=0;
  await assert.rejects(f.native().sendText(f.manual(),async()=>{claimed++;}),error=>error.code==="META_RATE_LIMITED"&&!error.uncertain&&error.retryAt===result.retryAt);
  assert.equal(claimed,0);assert.equal(f.calls.length,count);
  assert.equal((await f.automatic()(input())).code,"META_RATE_LIMITED");assert.equal(f.calls.length,count);
  assert.equal((await f.db.query('SELECT count(*)::int n FROM "WhatsAppMetaRateLimit"')).rows[0].n,1);
  f.advance(3_600_001);await f.native().sendText(f.manual(),async()=>{claimed++;});
  assert.equal(claimed,1);assert.equal(f.calls.filter(c=>c.url.pathname.endsWith("/messages")).length,2);
});

test("rechazo rate CRM abre guarda compartida y es definitivo; GET limitado no recupera mediante retry",async t=>{
  const f=await fixture(t);
  await assert.rejects(f.native(url=>url.pathname.endsWith("/messages")?json({error:{code:80008}},400):undefined).sendText(f.manual(),async()=>{}),error=>error.code==="META_RATE_LIMITED"&&!error.uncertain&&!error.retryable);
  const count=f.calls.length;
  assert.equal((await f.automatic()(input())).status,"failed");assert.equal(f.calls.length,count);
  f.advance(3_600_001);
  const before=f.calls.length;
  await assert.rejects(f.native(url=>url.pathname.endsWith("/phone_numbers")?json({error:{code:130429}},429):undefined).listManualTemplates(),error=>error.code==="META_RATE_LIMITED"&&!error.retryable);
  assert.ok(f.calls.length-before<=2,"sólo las lecturas paralelas iniciales, nunca retry después del rechazo");
});

test("alta entre preflight y POST falla sin marcar onPost ni UNKNOWN en manual y automatización",async t=>{
  const f=await fixture(t);
  const result=await f.automatic(undefined,{beforeSend:()=>f.guard().observe(scope,{status:400,code:80008})})(input());
  assert.equal(result.status,"failed");assert.equal(result.code,"META_RATE_LIMITED");assert.equal(f.calls.filter(c=>c.url.pathname.endsWith("/messages")).length,0);
  await f.db.exec('DELETE FROM "WhatsAppMetaRateLimit"');
  const native=f.native(),definition=readMetaManualTemplate(manualTemplate);let posted=0,guarded=0;
  await assert.rejects(native.sendTemplate({...f.manual(),snapshot:{definition,parameters:{}}},async()=>{await f.guard().observe(scope,{status:400,code:80008});},async send=>{
    guarded++;return send();
  },()=>{posted++;}),error=>error.code==="META_RATE_LIMITED"&&!error.uncertain);
  assert.equal(guarded,0);assert.equal(posted,0);assert.equal(f.calls.filter(c=>c.url.pathname.endsWith("/messages")).length,0);
});

test("fallo del almacenamiento antes de Graph no llama ni convierte el bloqueo en resultado incierto",async t=>{
  const f=await fixture(t),broken={assertAllowed:async()=>{throw new MetaRateLimitStorageError();},observe:async()=>assert.fail("no response to observe")};
  await assert.rejects(f.native(undefined,{rateLimitGuard:broken}).sendText(f.manual(),async()=>assert.fail("preflight blocked")),error=>error.code==="META_RATE_LIMIT_STORAGE_FAILED"&&!error.uncertain);
  assert.equal((await f.automatic(undefined,{rateLimitGuard:broken})(input())).code,"META_RATE_LIMIT_STORAGE_FAILED");assert.equal(f.calls.length,0);
});

test("red y5xx después del POST siguen UNKNOWN sin reenvío y no fabrican cooldown",async t=>{
  const f=await fixture(t);
  for(const failure of [()=>{throw new TypeError("synthetic network loss");},()=>json({error:{code:80008}},503)]){
    const intent=input(),send=f.automatic(url=>url.pathname.endsWith("/messages")?failure():undefined),before=f.calls.filter(c=>c.url.pathname.endsWith("/messages")).length;
    assert.equal((await send(intent)).status,"unknown");assert.equal((await send(intent)).status,"unknown");
    assert.equal(f.calls.filter(c=>c.url.pathname.endsWith("/messages")).length-before,1);
  }
  await assert.rejects(f.native(url=>url.pathname.endsWith("/messages")?json({error:{code:80008}},503):undefined).sendText(f.manual(),async()=>{}),error=>error.uncertain&&!error.retryable);
  assert.equal((await f.db.query('SELECT count(*)::int n FROM "WhatsAppMetaRateLimit"')).rows[0].n,0);
});

test("HTTP429 no JSON bloquea durablemente incluso sin código Graph y no reintenta mensajes",async t=>{
  const f=await fixture(t);
  const result=await f.automatic(url=>url.pathname.endsWith("/messages")?new Response("Rate limited",{status:429}):undefined)(input());
  assert.equal(result.status,"failed");assert.equal(result.code,"META_RATE_LIMITED");
  const count=f.calls.length;await assert.rejects(f.native().verifyConnection(),{code:"META_RATE_LIMITED"});assert.equal(f.calls.length,count);
});

test("guarda bloquea uploads y lecturas metadata aunque la conexión esté verificada en cache",async t=>{
  const f=await fixture(t),native=f.native();
  await native.verifyConnection();await f.guard().observe(scope,{status:400,code:80008});const count=f.calls.length;
  await assert.rejects(native.verifyConnection(),{code:"META_RATE_LIMITED"});
  await assert.rejects(native.sendText(f.manual(),async()=>assert.fail("no outbox claim while paused")),{code:"META_RATE_LIMITED"});
  await assert.rejects(native.uploadMedia({bytes:Buffer.from("%PDF-1.7\nexample\n%%EOF\n"),mimeType:"application/pdf",fileName:"recibo.pdf",kind:"document"}),{code:"META_RATE_LIMITED"});
  await assert.rejects(native.downloadMedia({mediaId:"12345678901"}),{code:"META_RATE_LIMITED"});assert.equal(f.calls.length,count);
});

test("una pausa de Meta que empieza tras la verificación cacheada impide avanzar el outbox",async t=>{
  const f=await fixture(t),real=f.guard();let armed=false,checks=0,claimed=0;
  const native=f.native(undefined,{rateLimitGuard:{...real,assertAllowed:async selected=>{
    if(armed&&++checks===2)await real.observe(selected,{status:400,code:80008});
    await real.assertAllowed(selected);
  }}});
  await native.verifyConnection();armed=true;const before=f.calls.length;
  await assert.rejects(native.sendText(f.manual(),async()=>{claimed++;}),{code:"META_RATE_LIMITED",uncertain:false});
  assert.equal(checks,2);assert.equal(claimed,0);assert.equal(f.calls.length,before);
});

test("cada Graph lleva consulta fresca; descargar la imagen pública no consulta el cooldown",async t=>{
  const f=await fixture(t),real=f.guard();let checks=0,assets=0;
  const graphWire=f.wire(url=>url.pathname.endsWith("/message_templates")?json({data:[{id:"12345678901",name:"2dias",language:"es",status:"APPROVED",parameter_format:"POSITIONAL",components:[{type:"BODY",text:"Hola {{1}}."},{type:"HEADER",format:"IMAGE"}]}]}):undefined);
  const sender=f.automatic(undefined,{rateLimitGuard:{...real,assertAllowed:async scope=>{checks++;await real.assertAllowed(scope);}},fetcher:async(url,init)=>{
    if(new URL(url).origin==="https://finserpay.com"){
      assets++;assert.equal(new Headers(init.headers).has("Authorization"),false);
      return new Response(Buffer.from([137,80,78,71,13,10,26,10]),{headers:{"Content-Type":"image/png"}});
    }
    return graphWire(url,init);
  }});
  const sent=await sender({...input(),template:"2dias",headerImageUrl:"https://finserpay.com/whatsapp/templates/2dias.png"});
  assert.equal(sent.status,"accepted");assert.equal(assets,1);assert.equal(checks,f.calls.length);assert.equal(checks,5);
});

test("consulta rate que cruza las11AM termina antes del guard financiero final y no hace POST",async t=>{
  const f=await fixture(t),end=Date.parse("2026-12-13T16:00:00.000Z"),real=f.guard(),steps=[];
  f.advance(end-500-f.now());let prepared=false;
  const send=f.automatic(undefined,{beforeSend:async()=>{prepared=true;},rateLimitGuard:{...real,assertAllowed:async scope=>{
    await real.assertAllowed(scope);
    if(prepared){await Promise.resolve();f.advance(1000);steps.push("rate-preflight");}
  }},withSendGuard:async network=>{
    steps.push("financial-guard");
    if(f.now()>=end)throw new AutomationError("BUSINESS_WINDOW_CLOSED");
    return network();
  }});
  const result=await send(input());
  assert.equal(result.status,"failed");assert.equal(result.code,"BUSINESS_WINDOW_CLOSED");
  assert.deepEqual(steps,["rate-preflight","financial-guard"]);
  assert.equal(f.calls.filter(c=>c.url.pathname.endsWith("/messages")).length,0);
});

test("el callback de guard repetido conserva un único POST tras la consulta rate",async t=>{
  const f=await fixture(t);
  const result=await f.automatic(undefined,{withSendGuard:async network=>{
    const receipt=await network();
    await assert.rejects(network(),{code:"SEND_ALREADY_STARTED"});
    return receipt;
  }})(input());
  assert.equal(result.status,"accepted");assert.equal(f.calls.filter(c=>c.url.pathname.endsWith("/messages")).length,1);
});

test("plantilla CRM ejecuta su guard financiero después de rate, sin POST al cruzar las11AM",async t=>{
  const f=await fixture(t),end=Date.parse("2026-12-13T16:00:00.000Z"),real=f.guard(),steps=[];
  f.advance(end-500-f.now());let prepared=false,posted=0;
  const native=f.native(undefined,{rateLimitGuard:{...real,assertAllowed:async scope=>{
    await real.assertAllowed(scope);
    if(prepared){await Promise.resolve();f.advance(1000);steps.push("rate-preflight");}
  }}});
  await assert.rejects(native.sendTemplate({...f.manual(),snapshot:{definition:readMetaManualTemplate(manualTemplate),parameters:{}}},async()=>{prepared=true;},async network=>{
    steps.push("financial-guard");
    if(f.now()>=end)throw new AttentionMetaError("BUSINESS_WINDOW_CLOSED","Horario cerrado.",409);
    return network();
  },()=>{posted++;}),error=>error.code==="BUSINESS_WINDOW_CLOSED"&&!error.uncertain);
  assert.deepEqual(steps,["rate-preflight","financial-guard"]);assert.equal(posted,0);
  assert.equal(f.calls.filter(c=>c.url.pathname.endsWith("/messages")).length,0);
});

test("guard CRM que supera el timeout no hace POST aunque libere su callback más tarde",async t=>{
  const f=await fixture(t);let release,entered,finished,posted=0;
  const gate=new Promise(resolve=>{release=resolve;}),ready=new Promise(resolve=>{entered=resolve;}),done=new Promise(resolve=>{finished=resolve;});
  const pending=f.native(undefined,{timeoutMs:100}).sendTemplate({...f.manual(),snapshot:{definition:readMetaManualTemplate(manualTemplate),parameters:{}}},async()=>{},async network=>{
    entered();await gate;
    try{return await network();}finally{finished();}
  },()=>{posted++;});
  await ready;await assert.rejects(pending,error=>error.code==="META_UNAVAILABLE"&&!error.uncertain);
  release();await done;assert.equal(posted,0);assert.equal(f.calls.filter(c=>c.url.pathname.endsWith("/messages")).length,0);
});

test("guard CRM que repite callback conserva un único POST y un único onPost",async t=>{
  const f=await fixture(t);let posted=0;
  await f.native().sendTemplate({...f.manual(),snapshot:{definition:readMetaManualTemplate(manualTemplate),parameters:{}}},async()=>{},async network=>{
    const receipt=await network();await assert.rejects(network(),{code:"SEND_ALREADY_STARTED"});return receipt;
  },()=>{posted++;});
  assert.equal(posted,1);assert.equal(f.calls.filter(c=>c.url.pathname.endsWith("/messages")).length,1);
});
