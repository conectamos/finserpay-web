import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import test from 'node:test';
import {createJiti} from 'jiti';
import {PGlite} from '@electric-sql/pglite';
import {unrestrictedMetaRateLimitFixture} from './meta-rate-limit-legacy-fixture.mjs';
import {installWhatsAppAutomationMetaSchema} from '../scripts/whatsapp-automation-meta-schema.mjs';

const root=path.resolve(import.meta.dirname,'..'),workspace=path.resolve(root,'../..');
const base=path.resolve(root,'../finser-multientidad-initial-consent-candidate');
const pdfkit=createRequire(path.join(base,'package.json')).resolve('pdfkit');
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(workspace,'node_modules/next/dist/compiled/server-only/empty.js'),pdfkit}});
const {prepareNativeWelcomePlan,nativeWelcomePlanPayload,validateNativeWelcomePlanAuthority,sendNativeWelcomePlan}=await jiti.import('../lib/finser-native-welcome-plan.ts');
const {createWhatsAppAutomationMetaSender,verifyWhatsAppAutomationTemplateReady}=await jiti.import('../lib/whatsapp-automation-meta.ts');
const {isMetaAutomationConfigured,FINSER_WELCOME_PLAN_TEMPLATE,FINSER_WELCOME_PLAN_BODY,FINSER_WELCOME_PLAN_NAMES,FINSER_WELCOME_PLAN_BUTTON,META_AUTOMATION_SCOPE}=await jiti.import('../lib/whatsapp-automation-meta-config.ts');
const {validWelcomeWhatsAppGrant,WELCOME_WHATSAPP_OPT_IN}=await jiti.import('../lib/finser-native-welcome-authority.ts');
const proofNow=new Date('2026-12-28T00:50:00.000Z'),phone='573000000000';
test('welcome authority accepts only the latest exact native WhatsApp opt-in for this new credit',()=>{
  const createdAt='2026-12-28T00:38:00.000Z', pausedAt='2026-12-28T00:15:00.000Z';
  const grant={conversationId:'fixture-conversation',messageId:'fixture-message',metaWamid:'wamid.fixture-grant',
    sentAt:new Date('2026-12-28T00:35:00Z'),text:WELCOME_WHATSAPP_OPT_IN,direction:'inbound',metaPhoneNumberId:META_AUTOMATION_SCOPE.phoneNumberId};
  assert.equal(validWelcomeWhatsAppGrant([grant],createdAt,pausedAt,proofNow),grant.sentAt.toISOString());
  for(const invalid of [{...grant,text:'Sí'}, {...grant,direction:'outbound'}, {...grant,metaPhoneNumberId:'otro'},
    {...grant,metaWamid:'dapta.message'}, {...grant,sentAt:new Date('2026-12-28T00:40:00Z')}, {...grant,sentAt:new Date('2026-12-28T00:01:00Z')}])
    assert.equal(validWelcomeWhatsAppGrant([invalid],createdAt,pausedAt,proofNow),null);
  assert.equal(validWelcomeWhatsAppGrant([{...grant,text:'No deseo los mensajes',sentAt:new Date('2026-12-28T00:36:00Z')},grant],createdAt,pausedAt,proofNow),null);
  assert.equal(validWelcomeWhatsAppGrant([grant,{...grant,text:'Retiro mi permiso'}],createdAt,pausedAt,proofNow),null);
});
const source=()=>({scopeRef:'scope-ficticio-01',exclusiveWelcomeAuthority:true,ownerApprovedAt:'2026-12-28T00:00:00.000Z',cutoverAt:'2026-12-28T00:15:00.000Z',
  credit:{id:123,folio:'folio-ficticio',displayNumber:'credito-ficticio',customerName:'Cliente de prueba ficticio',document:'0000000000',phone,sede:'Sede de prueba',equipment:'Equipo de prueba',createdAt:'2026-12-28T00:38:00.000Z',activatedAt:'2026-12-28T00:42:00.000Z',formalizationVerifiedAt:'2026-12-28T00:40:00.000Z',contractAcceptedAt:'2026-12-28T00:39:00.000Z',pagareAcceptedAt:'2026-12-28T00:39:00.000Z',state:'ENTREGABLE',deliverableReady:true,origin:'individual-new-origination'},
  contact:{reference:'contacto-ficticio-01',creditId:123,phone,verifiedAt:'2026-12-28T00:41:00.000Z',validUntil:'2026-12-28T00:59:00.000Z',verified:true},
  consent:{reference:'consentimiento-ficticio-01',creditId:123,phone,grantedAt:'2026-12-28T00:39:00.000Z',validUntil:'2026-12-28T00:59:00.000Z',channel:'whatsapp',purpose:'credit-welcome-and-servicing',revoked:false},
  plan:{montoCredito:575400,valorCuota:143850,plazoMeses:4,frecuenciaPago:'QUINCENAL',fechaPrimerPago:'2027-01-02',fechaProximoPago:'2027-01-02',abonos:[],settled:false,today:'2026-12-27',revisionRef:'revision-ficticia-01'}});
const newTemplate=()=>({id:'123456789012345',name:FINSER_WELCOME_PLAN_TEMPLATE,language:'es',category:'UTILITY',status:'APPROVED',parameter_format:'NAMED',components:[{type:'HEADER',format:'DOCUMENT'},{type:'BODY',text:FINSER_WELCOME_PLAN_BODY},{type:'BUTTONS',buttons:[FINSER_WELCOME_PLAN_BUTTON]}]});
// Meta Graph's approved WABA representation differs from Dapta's named-slot
// display. Preserve every character and the exact variable order.
const positionalBody=FINSER_WELCOME_PLAN_NAMES.reduce((body,name,index)=>body.replace(`{{${name}}}`,`{{${index+1}}}`),FINSER_WELCOME_PLAN_BODY);
const positionalTemplate=()=>({...newTemplate(),parameter_format:'POSITIONAL',components:[{type:'HEADER',format:'DOCUMENT'},{type:'BODY',text:positionalBody},{type:'BUTTONS',buttons:[FINSER_WELCOME_PLAN_BUTTON]}]});
const oldTemplate=()=>({id:'234567890123456',name:'bienvenida',language:'es',category:'MARKETING',status:'APPROVED',parameter_format:'POSITIONAL',components:[{type:'BODY',text:'Hola {{1}}.'}]});
const config=(enabled=true)=>({WHATSAPP_AUTOMATIONS_PROVIDER:'meta',WHATSAPP_ATTENTION_SEND_ENABLED:'true',WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED:'true',WHATSAPP_ATTENTION_PHONE_NUMBER_ID:META_AUTOMATION_SCOPE.phoneNumberId,WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:META_AUTOMATION_SCOPE.wabaId,WHATSAPP_ATTENTION_ACCESS_TOKEN:`ficticio-${randomUUID()}`,WHATSAPP_GRAPH_API_VERSION:'v25.0',...(enabled?{WHATSAPP_FINSER_WELCOME_PLAN_ENABLED:'true',WHATSAPP_FINSER_WELCOME_PLAN_OWNER_CONFIRMED:'true'}:{})});
const render=async input=>{
  assert.equal(input.plan.installments.length,4);assert.equal(input.plan.installments[0].fechaVencimiento,'2027-01-02');assert.equal(input.plan.installments[3].fechaVencimiento,'2027-02-17');assert.equal(input.valorCuota,143850);
  return Buffer.from('%PDF-1.4\ncontenido estrictamente ficticio\n%%EOF\n');
};
const reply=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});
const adapter=db=>({$queryRawUnsafe:async(sql,...params)=>(await db.query(sql,params)).rows,$transaction:fn=>db.transaction(tx=>fn(adapter(tx)))});

async function fixture(t,{enabled=true,template=newTemplate,authority=true,revokeAfterUpload=false}={}){
  const db=new PGlite();t.after(()=>db.close());
  await db.exec('CREATE TABLE "Sede"(id integer PRIMARY KEY);CREATE TABLE "Usuario"(id integer PRIMARY KEY);CREATE TABLE "Vendedor"(id integer PRIMARY KEY);CREATE TABLE "Credito"(id integer PRIMARY KEY);INSERT INTO "Usuario" VALUES(5);');
  await db.exec(readFileSync(path.join(root,'scripts/setup-atencion.sql'),'utf8'));
  await installWhatsAppAutomationMetaSchema({query:async(sql,params)=>sql.includes('pg_advisory_lock(')?{rows:[]}:sql.startsWith('BEGIN;')?(await db.exec(sql)).at(-1):db.query(sql,params)});
  const requests=[],env=config(enabled);let guards=0,uploads=0,messages=0;
  const fetcher=async(url,init)=>{
    const u=new URL(url);assert.equal(u.origin,'https://graph.facebook.com');assert.equal(init.redirect,'error');requests.push(u.pathname);
    if(u.pathname.endsWith('/phone_numbers'))return reply({data:[{id:META_AUTOMATION_SCOPE.phoneNumberId,display_phone_number:'+573124085562'}]});
    if(u.pathname.endsWith('/message_templates'))return reply({data:[u.searchParams.get('name')===FINSER_WELCOME_PLAN_TEMPLATE?template():oldTemplate()]});
    if(u.pathname.endsWith('/media')){uploads++;assert.ok(init.body instanceof FormData);const file=init.body.get('file');assert.equal(file.type,'application/pdf');assert.equal(file.name,'plan-pagos.pdf');assert.equal(init.body.get('type'),'application/pdf');return reply({id:'927654321098765'})}
    if(u.pathname.endsWith('/messages')){messages++;const payload=JSON.parse(init.body);requests.push(payload);return reply({messaging_product:'whatsapp',contacts:[{wa_id:phone,input:phone}],messages:[{id:`wamid.fixture-${messages}`}]})}
    return reply({id:META_AUTOMATION_SCOPE.phoneNumberId,display_phone_number:'+573124085562'});
  };
  const send=createWhatsAppAutomationMetaSender({database:adapter(db),env,fetcher,now:()=>proofNow.getTime(),rateLimitGuard:unrestrictedMetaRateLimitFixture,
    withSendGuard:async work=>{guards++;if(!authority||revokeAfterUpload&&uploads>0)throw Error('consentimiento no vigente');return work()}});
  const proof=await prepareNativeWelcomePlan(source(),proofNow,render);assert.ok(proof);
  const body=['Cliente de prueba ficticio','4','quincenales',new Intl.NumberFormat('es-CO',{style:'currency',currency:'COP',maximumFractionDigits:2}).format(143850),new Intl.DateTimeFormat('es-CO',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'}).format(new Date('2027-01-02T12:00:00Z'))];
  const input={operationKey:'bienvenida:credito:123',template:FINSER_WELCOME_PLAN_TEMPLATE,phone,body,welcomePlanProof:proof};
  return {send,input,proof,db,requests,env,get uploads(){return uploads},get messages(){return messages},get guards(){return guards}};
}

test('legacy operation stays active, the document gate defaults off and no institutional ports are queried',async()=>{
  assert.equal(isMetaAutomationConfigured(config(false),'bienvenida'),true);assert.equal(isMetaAutomationConfigured(config(false),FINSER_WELCOME_PLAN_TEMPLATE),false);
  let read=0;const denied=await sendNativeWelcomePlan(123,{existingReservation:async()=>{read++;return 'absent'},loadSource:async()=>{read++;return source()},withAuthoritativeGuard:async()=>{read++;throw Error()}},{env:config(false)});
  assert.equal(denied.code,'WELCOME_PLAN_DISABLED');assert.equal(read,0);
});

test('new origination, exact current contact and opt-in are mandatory',async()=>{
  for(const mutate of [s=>{s.credit.origin='historical-import'},s=>{s.credit.createdAt='2026-12-27T00:00:00.000Z'},s=>{s.credit.deliverableReady=false},s=>{s.consent=null},s=>{s.consent.revoked=true},s=>{s.consent.phone='573000000001'},s=>{s.contact.validUntil=proofNow.toISOString()},s=>{s.exclusiveWelcomeAuthority=false},s=>{s.plan.fechaPrimerPago='invalid'}]){
    const s=source();mutate(s);assert.equal(await prepareNativeWelcomePlan(s,proofNow,render),null);
  }
  const s=source(),proof=await prepareNativeWelcomePlan(s,proofNow,render);assert.ok(proof);assert.ok(validateNativeWelcomePlanAuthority(s,proof.authority,proofNow));
  const changed=source();changed.credit.customerName='Otro cliente ficticio';assert.equal(validateNativeWelcomePlanAuthority(changed,proof.authority,proofNow),false);
  const revoked=source();revoked.consent.revoked=true;assert.equal(validateNativeWelcomePlanAuthority(revoked,proof.authority,proofNow),false);
  assert.equal(nativeWelcomePlanPayload({...proof},{operationKey:proof.authority.operationKey,phone,body:[]},proofNow),null);
});

test('the original FINSER PDF renderer prepares a protected in-memory artifact for the exact canonical plan',async()=>{
  const s=source(),proof=await prepareNativeWelcomePlan(s,proofNow);assert.ok(proof);
  const body=[s.credit.customerName,'4','quincenales',new Intl.NumberFormat('es-CO',{style:'currency',currency:'COP',maximumFractionDigits:2}).format(143850),new Intl.DateTimeFormat('es-CO',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'}).format(new Date('2027-01-02T12:00:00Z'))];
  const payload=nativeWelcomePlanPayload(proof,{operationKey:'bienvenida:credito:123',phone,body},proofNow);
  assert.ok(payload);assert.equal(payload.pdf.subarray(0,5).toString(),'%PDF-');assert.equal(payload.fileName,'plan-pagos.pdf');assert.ok(payload.pdf.length>1000);
  assert.match(payload.documentDigest,/^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(proof),/Cliente de prueba ficticio|%PDF-|0000000000/);
});

test('approved exact named document is uploaded privately and accepted once under both institutional guards',async t=>{
  const f=await fixture(t);assert.equal((await f.send(f.input)).status,'accepted');assert.equal(f.uploads,1);assert.equal(f.messages,1);assert.equal(f.guards,2);
  const sent=f.requests.find(item=>typeof item==='object');assert.equal(sent.template.name,FINSER_WELCOME_PLAN_TEMPLATE);assert.deepEqual(sent.template.language,{code:'es'});assert.equal(sent.template.components[0].parameters[0].document.id,'927654321098765');
  assert.deepEqual(sent.template.components[1].parameters.map(item=>item.parameter_name),FINSER_WELCOME_PLAN_NAMES);
  assert.equal(await f.send(f.input).then(result=>result.status),'accepted');assert.equal(f.uploads,1);assert.equal(f.messages,1);
  const rows=(await f.db.query('SELECT "operationKey","templateName","mediaMimeType",status FROM "WhatsAppAutomationMetaOutbox"')).rows;
  assert.deepEqual(rows,[{operationKey:'bienvenida:credito:123',templateName:FINSER_WELCOME_PLAN_TEMPLATE,mediaMimeType:'application/pdf',status:'accepted'}]);
  const attachment=(await f.db.query('SELECT attachment FROM "AttentionMessage"')).rows[0].attachment;assert.equal(attachment.kind,'document');assert.equal(attachment.fileName,'plan-pagos.pdf');
});

test('catalog drift blocks the welcome before reserving its native operation',async t=>{
  const f=await fixture(t,{template:()=>({...newTemplate(),parameter_format:'POSITIONAL'})});
  assert.equal((await f.send(f.input)).code,'TEMPLATE_CONTENT_CHANGED');assert.equal(f.uploads,0);assert.equal(f.messages,0);assert.equal((await f.db.query('SELECT count(*)::int AS n FROM "WhatsAppAutomationMetaOutbox"')).rows[0].n,0);
});

test('approved exact Graph positional welcome has ordered text parameters and identical visible content, one native send',async t=>{
  const f=await fixture(t,{template:positionalTemplate});const first=await f.send(f.input);
  assert.equal(first.status,'accepted');assert.equal(f.uploads,1);assert.equal(f.messages,1);assert.equal(f.guards,2);
  const sent=f.requests.find(item=>typeof item==='object');assert.equal(sent.template.name,FINSER_WELCOME_PLAN_TEMPLATE);
  assert.deepEqual(sent.template.components[1].parameters,f.input.body.map(text=>({type:'text',text})));
  assert.equal(sent.template.components[0].parameters[0].document.id,'927654321098765');
  const expected=FINSER_WELCOME_PLAN_NAMES.reduce((body,name,index)=>body.replace(`{{${name}}}`,f.input.body[index]),FINSER_WELCOME_PLAN_BODY)+'\nAPP FINSER PAY: https://finserpay.com/clientes';
  const stored=(await f.db.query('SELECT "renderedText",status FROM "WhatsAppAutomationMetaOutbox"')).rows[0];assert.equal(stored.renderedText,expected);assert.equal(stored.status,'accepted');
  assert.equal((await f.send(f.input)).status,'accepted');assert.equal(f.uploads,1);assert.equal(f.messages,1);
});

test('readiness accepts only the exact named or ordered numeric catalogue variants; all other transforms fail before sends',async()=>{
  const check=template=>verifyWhatsAppAutomationTemplateReady(FINSER_WELCOME_PLAN_TEMPLATE,{env:config(),database:{},rateLimitGuard:unrestrictedMetaRateLimitFixture,now:()=>proofNow.getTime(),fetcher:async()=>reply({data:[template]})});
  for(const template of [newTemplate(),positionalTemplate()])assert.deepEqual(await check(template),{ready:true,code:'TEMPLATE_APPROVED'});
  const body=value=>({...positionalTemplate(),components:[{type:'HEADER',format:'DOCUMENT'},{type:'BODY',text:value},{type:'BUTTONS',buttons:[FINSER_WELCOME_PLAN_BUTTON]}]});
  for(const template of [body(positionalBody.replace('{{1}}','{{2}}')),body(positionalBody.replace('{{3}}','{{frecuencia}}')),body(positionalBody+'!'),body(positionalBody.replace('{{5}}','{{6}}')),
    {...positionalTemplate(),category:'MARKETING'},{...positionalTemplate(),parameter_format:'OTHER'},{...newTemplate(),components:positionalTemplate().components}])assert.equal((await check(template)).ready,false);
});

test('the old welcome reservation wins over the new document for the same credit',async t=>{
  const f=await fixture(t);assert.equal((await f.send({operationKey:f.input.operationKey,template:'bienvenida',phone,body:['Cliente ficticio']})).status,'accepted');
  assert.equal((await f.send(f.input)).code,'AUTOMATION_OPERATION_CONFLICT');assert.equal(f.messages,1);assert.equal(f.uploads,0);
  assert.equal((await f.db.query('SELECT "templateName" FROM "WhatsAppAutomationMetaOutbox"')).rows[0].templateName,'bienvenida');
});

test('fresh consent is required again for media and final message, failures never retry via another provider',async t=>{
  const blocked=await fixture(t,{authority:false});assert.equal((await blocked.send(blocked.input)).status,'failed');assert.equal(blocked.uploads,0);assert.equal(blocked.messages,0);
  const revoked=await fixture(t,{revokeAfterUpload:true});assert.equal((await revoked.send(revoked.input)).status,'failed');assert.equal(revoked.uploads,1);assert.equal(revoked.messages,0);assert.equal((await revoked.send(revoked.input)).status,'failed');assert.equal(revoked.uploads,1);assert.equal(revoked.messages,0);
});
