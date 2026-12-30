import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import test from 'node:test';
import {createJiti} from 'jiti';
import {PGlite} from '@electric-sql/pglite';
import {unrestrictedMetaRateLimitFixture} from './meta-rate-limit-legacy-fixture.mjs';
import {installWhatsAppAutomationMetaSchema,installWelcomeV3Templates,installWelcomeV5Templates} from '../scripts/whatsapp-automation-meta-schema.mjs';

const root=path.resolve(import.meta.dirname,'..');
const pdfkit=createRequire(import.meta.url).resolve('pdfkit');
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js'),pdfkit}});
const {prepareNativeWelcomePlan,prepareNativeWelcomePermission,nativeWelcomePlanPayload,validateNativeWelcomePlanAuthority,sendNativeWelcomePlan}=await jiti.import('../lib/finser-native-welcome-plan.ts');
const {createWhatsAppAutomationMetaSender,verifyWhatsAppAutomationTemplateReady}=await jiti.import('../lib/whatsapp-automation-meta.ts');
const {isMetaAutomationConfigured,selectedWelcomePlanTemplate,FINSER_WELCOME_PLAN_TEMPLATE,FINSER_WELCOME_PLAN_BODY,FINSER_WELCOME_PLAN_NAMES,FINSER_WELCOME_PLAN_BUTTON,FINSER_WELCOME_PLAN_V2_TEMPLATE,FINSER_WELCOME_PLAN_V2_NAMES,FINSER_WELCOME_PLAN_V2_BODY,META_AUTOMATION_SCOPE}=await jiti.import('../lib/whatsapp-automation-meta-config.ts');
const {applyWhatsAppAutomationDelivery,createWhatsAppAutomationMetaStore}=await jiti.import('../lib/whatsapp-automation-meta-storage.ts');
const {FINSER_WELCOME_PLAN_V3_TEMPLATE:v4,FINSER_WELCOME_PLAN_V5_TEMPLATE:v5,WELCOME_PLAN_CONTENT}=await jiti.import('../lib/whatsapp-automation-meta-config.ts');
const {FINSER_WELCOME_PERMISSION_TEMPLATE,FINSER_WELCOME_PERMISSION_BODY,FINSER_WELCOME_PERMISSION_BUTTONS,FINSER_WELCOME_PERMISSION_META_ID,FINSER_WELCOME_PLAN_V2_META_ID}=await jiti.import('../lib/whatsapp-automation-meta-config.ts');
const {sendDaptaWelcome}=await jiti.import('../lib/dapta-welcome.ts');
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
function summaryTemplate(format) {
  const template = newTemplate();
  template.name = FINSER_WELCOME_PLAN_V2_TEMPLATE;
  template.id = FINSER_WELCOME_PLAN_V2_META_ID;
  template.parameter_format = format;
  template.components[1].text = format === 'NAMED' ? FINSER_WELCOME_PLAN_V2_BODY :
    FINSER_WELCOME_PLAN_V2_NAMES.reduce((body,name,i)=>body.replace(`{{${name}}}`,`{{${i+1}}}`),FINSER_WELCOME_PLAN_V2_BODY);
  return template;
}
const oldTemplate=()=>({id:'234567890123456',name:'bienvenida',language:'es',category:'MARKETING',status:'APPROVED',parameter_format:'POSITIONAL',components:[{type:'BODY',text:'Hola {{1}}.'}]});
const config=(enabled=true)=>({WHATSAPP_AUTOMATIONS_PROVIDER:'meta',WHATSAPP_ATTENTION_SEND_ENABLED:'true',WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED:'true',WHATSAPP_ATTENTION_PHONE_NUMBER_ID:META_AUTOMATION_SCOPE.phoneNumberId,WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:META_AUTOMATION_SCOPE.wabaId,WHATSAPP_ATTENTION_ACCESS_TOKEN:`ficticio-${randomUUID()}`,WHATSAPP_GRAPH_API_VERSION:'v25.0',...(enabled?{WHATSAPP_FINSER_WELCOME_PLAN_ENABLED:'true',WHATSAPP_FINSER_WELCOME_PLAN_OWNER_CONFIRMED:'true'}:{})});
const render=async input=>{
  assert.equal(input.plan.installments.length,4);assert.equal(input.plan.installments[0].fechaVencimiento,'2027-01-02');assert.equal(input.plan.installments[3].fechaVencimiento,'2027-02-17');assert.equal(input.valorCuota,143850);
  return Buffer.from('%PDF-1.4\ncontenido estrictamente ficticio\n%%EOF\n');
};
const reply=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});
const permissionTemplate=()=>({id:FINSER_WELCOME_PERMISSION_META_ID,name:FINSER_WELCOME_PERMISSION_TEMPLATE,language:'es',category:'UTILITY',status:'APPROVED',parameter_format:'POSITIONAL',
  components:[{type:'BODY',text:FINSER_WELCOME_PERMISSION_BODY},{type:'BUTTONS',buttons:FINSER_WELCOME_PERMISSION_BUTTONS.map(text=>({type:'QUICK_REPLY',text}))}]});
function permissionInput(env){
  const {consent,...candidate}=source();
  Object.assign(candidate.plan,{cuotaInicial:100000,saldoBaseFinanciado:500000});
  const proof=prepareNativeWelcomePermission(candidate,proofNow,env);
  assert.ok(proof);
  return {operationKey:'bienvenida:permiso:credito:123',template:FINSER_WELCOME_PERMISSION_TEMPLATE,phone,body:[],welcomePermissionProof:proof};
}
const adapter=db=>({$queryRawUnsafe:async(sql,...params)=>(await db.query(sql,params)).rows,$transaction:fn=>db.transaction(tx=>fn(adapter(tx)))});

async function installSchema(db,welcomeV2Enabled=false){
  const client={query:async(sql,params)=>sql.includes('pg_advisory_lock(')?{rows:[]}:sql.startsWith('BEGIN;')?(await db.exec(sql)).at(-1):db.query(sql,params)};
  return installWhatsAppAutomationMetaSchema(client,{welcomeV2Enabled});
}
async function fixture(t,{enabled=true,template=newTemplate,version=FINSER_WELCOME_PLAN_TEMPLATE,upgrade=version===FINSER_WELCOME_PLAN_V2_TEMPLATE,authority=true,revokeAfterUpload=false,loseAck=false}={}){
  const db=new PGlite();t.after(()=>db.close());
  await db.exec('CREATE TABLE "Sede"(id integer PRIMARY KEY);CREATE TABLE "Usuario"(id integer PRIMARY KEY);CREATE TABLE "Vendedor"(id integer PRIMARY KEY);CREATE TABLE "Credito"(id integer PRIMARY KEY);INSERT INTO "Usuario" VALUES(5);');
  await db.exec(readFileSync(path.join(root,'scripts/setup-atencion.sql'),'utf8'));
  await installSchema(db,upgrade);
  const requests=[],env=config(enabled);let guards=0,uploads=0,messages=0;
  if(version===FINSER_WELCOME_PLAN_V2_TEMPLATE){
    env.WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE=version;
    env.WHATSAPP_ATTENTION_APP_SECRET='a'.repeat(32);
  }
  const fetcher=async(url,init)=>{
    const u=new URL(url);assert.equal(u.origin,'https://graph.facebook.com');assert.equal(init.redirect,'error');requests.push(u.pathname);
    if(u.pathname.endsWith('/phone_numbers'))return reply({data:[{id:META_AUTOMATION_SCOPE.phoneNumberId,display_phone_number:'+573124085562'}]});
    if(u.pathname.endsWith('/message_templates')){
      const name=u.searchParams.get('name');
      return reply({data:[name===version?template():name===FINSER_WELCOME_PLAN_TEMPLATE?newTemplate():name===FINSER_WELCOME_PERMISSION_TEMPLATE?permissionTemplate():oldTemplate()]});
    }
    if(u.pathname.endsWith('/media')){uploads++;assert.ok(init.body instanceof FormData);const file=init.body.get('file');assert.equal(file.type,'application/pdf');assert.equal(file.name,'plan-pagos.pdf');assert.equal(init.body.get('type'),'application/pdf');return reply({id:'927654321098765'})}
    if(u.pathname.endsWith('/messages')){messages++;const payload=JSON.parse(init.body);requests.push(payload);if(loseAck)throw Error('fixture: acknowledgement lost');return reply({messaging_product:'whatsapp',contacts:[{wa_id:phone,input:phone}],messages:[{id:`wamid.fixture-${messages}`}]})}
    return reply({id:META_AUTOMATION_SCOPE.phoneNumberId,display_phone_number:'+573124085562'});
  };
  const send=createWhatsAppAutomationMetaSender({database:adapter(db),env,fetcher,now:()=>proofNow.getTime(),rateLimitGuard:unrestrictedMetaRateLimitFixture,
    withSendGuard:async work=>{guards++;if(!authority||revokeAfterUpload&&uploads>0)throw Error('consentimiento no vigente');return work()}});
  const data=source();
  Object.assign(data.plan,{cuotaInicial:100000,saldoBaseFinanciado:500000});
  const proof=await prepareNativeWelcomePlan(data,proofNow,render,version);assert.ok(proof);
  const cop=new Intl.NumberFormat('es-CO',{style:'currency',currency:'COP',maximumFractionDigits:2});
  const firstDate=new Intl.DateTimeFormat('es-CO',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'}).format(new Date('2027-01-02T12:00:00Z'));
  const body=version===FINSER_WELCOME_PLAN_V2_TEMPLATE
    ? [data.credit.customerName,cop.format(100000),cop.format(500000),cop.format(143850),'4 cuotas quincenales · Fechas de pago: 02 y 17 de cada mes',cop.format(575400),firstDate]
    : [data.credit.customerName,'4','quincenales',cop.format(143850),firstDate];
  const input={operationKey:'bienvenida:credito:123',template:version,phone,body,welcomePlanProof:proof};
  return {send,input,proof,db,requests,env,fetcher,get uploads(){return uploads},get messages(){return messages},get guards(){return guards}};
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

test('welcome selection defaults to v1, pins an explicit v2 and rejects unknown revisions',()=>{
  const env=config();
  assert.equal(selectedWelcomePlanTemplate(env),FINSER_WELCOME_PLAN_TEMPLATE);
  assert.equal(isMetaAutomationConfigured(env,FINSER_WELCOME_PLAN_V2_TEMPLATE),false);
  env.WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE=FINSER_WELCOME_PLAN_V2_TEMPLATE;
  assert.equal(isMetaAutomationConfigured(env,FINSER_WELCOME_PLAN_V2_TEMPLATE),true);
  assert.equal(isMetaAutomationConfigured(env,FINSER_WELCOME_PLAN_TEMPLATE),false);
  env.WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE='unknown';
  assert.equal(selectedWelcomePlanTemplate(env),null);
  assert.equal(isMetaAutomationConfigured(env,FINSER_WELCOME_PLAN_V2_TEMPLATE),false);
});

test('a v2 origination without current authority is held without using the plain template or the old provider',async()=>{
  let calls=0;
  const credit={creditId:123,name:'Cliente ficticio',phone};
  const env={...config(),WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE:FINSER_WELCOME_PLAN_V2_TEMPLATE};
  const options={enabled:true,env,sendMeta:async()=>{calls++;throw Error('unexpected legacy send')},fetcher:async()=>{calls++;throw Error('unexpected provider request')}};
  assert.equal(await sendDaptaWelcome(credit,options),'pending_authority');
  assert.equal(await sendDaptaWelcome(credit,{...options,env:{...env,WHATSAPP_FINSER_WELCOME_PLAN_ENABLED:'false'}}),'disabled');
  assert.equal(await sendDaptaWelcome(credit,{...options,env:{...env,WHATSAPP_AUTOMATIONS_PROVIDER:'dapta'},webhookUrl:'https://api.dapta.ai/example'}),'disabled');
  assert.equal(calls,0);
});

test('v2 verifies the approved body, seven ordered parameters, DOCUMENT and clients CTA before a reservation',async()=>{
  const check=template=>verifyWhatsAppAutomationTemplateReady(FINSER_WELCOME_PLAN_V2_TEMPLATE,{
    env:{...config(),WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE:FINSER_WELCOME_PLAN_V2_TEMPLATE},
    database:{},rateLimitGuard:unrestrictedMetaRateLimitFixture,fetcher:async()=>reply({data:[template]})
  });
  for(const format of ['NAMED','POSITIONAL'])assert.equal((await check(summaryTemplate(format))).ready,true);
  for(const mutate of [
    t=>{t.status='PENDING'},t=>{t.id=FINSER_WELCOME_PERMISSION_META_ID},t=>{t.language='en'},t=>{t.category='MARKETING'},t=>{t.name=FINSER_WELCOME_PLAN_TEMPLATE},
    t=>{t.components[0].format='IMAGE'},t=>{t.components[1].text=FINSER_WELCOME_PLAN_BODY},
    t=>{t.components[1].text=t.components[1].text.replace('{{inicial}}','{{total_pagar}}')},
    t=>{t.components[2].buttons=[{...FINSER_WELCOME_PLAN_BUTTON,url:'https://example.invalid/'}]}
  ]){
    const template=summaryTemplate('NAMED');mutate(template);
    assert.equal((await check(template)).ready,false);
  }
});

for(const format of ['NAMED','POSITIONAL']){
  test(`v2 ${format} delivers the exact credit summary and PDF in a single message and projects the receipt in CRM`,async t=>{
    const f=await fixture(t,{version:FINSER_WELCOME_PLAN_V2_TEMPLATE,template:()=>summaryTemplate(format)});
    const invalid=await f.send({...f.input,welcomePlanProof:undefined});
    assert.equal(invalid.code,'WELCOME_PLAN_AUTHORITY_UNAVAILABLE');
    const wrongBody=await f.send({...f.input,body:[...f.input.body.slice(0,5),'$ 675.400',f.input.body[6]]});
    assert.equal(wrongBody.code,'WELCOME_PLAN_AUTHORITY_UNAVAILABLE');
    assert.equal(f.requests.length,0);

    const accepted=await f.send(f.input);
    assert.equal(accepted.status,'accepted',accepted.code);
    const sent=f.requests.find(x=>typeof x==='object');
    assert.equal(sent.template.name,FINSER_WELCOME_PLAN_V2_TEMPLATE);
    const [header,body]=sent.template.components;
    assert.deepEqual(header.parameters,[{type:'document',document:{id:'927654321098765',filename:'plan-pagos.pdf'}}]);
    assert.deepEqual(body.parameters,f.input.body.map((text,i)=>({type:'text',...(format==='NAMED'?{parameter_name:FINSER_WELCOME_PLAN_V2_NAMES[i]}:{}),text})));
    const rendered=FINSER_WELCOME_PLAN_V2_NAMES.reduce((s,name,i)=>s.replace(`{{${name}}}`,f.input.body[i]),FINSER_WELCOME_PLAN_V2_BODY);
    const crm=async()=>(await f.db.query('SELECT m.text,m.attachment,m."deliveryStatus",o.status FROM "AttentionMessage" m JOIN "WhatsAppAutomationMetaOutbox" o ON o."messageId"=m.id')).rows;
    const before=await crm();assert.equal(before.length,1);
    assert.equal(before[0].text,rendered+'\nAPP FINSER PAY: https://finserpay.com/clientes');
    assert.equal(before[0].attachment.fileName,'plan-pagos.pdf');assert.equal(before[0].attachment.mimeType,'application/pdf');
    assert.equal(before[0].deliveryStatus,'accepted');
    const event={id:accepted.providerMessageId,requestId:accepted.outboxId,recipient:phone,timestamp:proofNow.toISOString(),status:'delivered'};
    assert.equal(await f.db.transaction(tx=>applyWhatsAppAutomationDelivery(adapter(tx),META_AUTOMATION_SCOPE,event)),true);
    assert.equal((await crm())[0].deliveryStatus,'delivered');
    // A subsequent ordinary predeploy still recognizes this upgraded outbox.
    await installSchema(f.db);
    await installSchema(f.db,true);
    assert.equal((await crm())[0].deliveryStatus,'delivered');
    await assert.rejects(f.db.query('UPDATE "WhatsAppAutomationMetaOutbox" SET "templateName"=$1',['unreviewed_template']),{code:'23514'});
    assert.equal((await f.send(f.input)).status,'accepted');
    assert.equal(f.uploads,1);assert.equal(f.messages,1);assert.equal(f.guards,2);
  });
}

async function generalWelcome(t,version){
  const f=await fixture(t);
  const env={...f.env,WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE:version,WHATSAPP_FINSER_WELCOME_PLAN_V3_META_ID:'111111111111111',
    WHATSAPP_FINSER_WELCOME_CONECTAMOS_META_ID:'222222222222222',WHATSAPP_FINSER_WELCOME_PLAN_V5_META_ID:'1848082876428300'};
  await f.db.transaction(tx=>installWelcomeV3Templates(tx));
  if(version===v5)await f.db.transaction(tx=>installWelcomeV5Templates(tx));
  const fetcher=async(url,init)=>{
    if(!new URL(url).pathname.endsWith('/message_templates'))return f.fetcher(url,init);
    const name=new URL(url).searchParams.get('name');
    assert.equal(name,env.WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE);
    const row=newTemplate();
    row.name=name;
    row.id=name===v5?env.WHATSAPP_FINSER_WELCOME_PLAN_V5_META_ID:env.WHATSAPP_FINSER_WELCOME_PLAN_V3_META_ID;
    row.components[1].text=WELCOME_PLAN_CONTENT[name].body;
    return reply({data:[row]});
  };
  const send=createWhatsAppAutomationMetaSender({database:adapter(f.db),env,fetcher,now:()=>proofNow.getTime(),
    rateLimitGuard:unrestrictedMetaRateLimitFixture,withSendGuard:work=>work()});
  const input=async (template,legacy=false)=>{
    const data=source(),model='IPHONE 17 PRO MAX 256 GB';
    data.credit.equipment='IPHONE '+model;
    if(!legacy)data.credit.signedModel=model;
    Object.assign(data.plan,{cuotaInicial:100000,saldoBaseFinanciado:500000});
    data.welcomeVariant={kind:'general',allyId:9,reference:legacy?data.credit.equipment:model,imei:'000000000000001'};
    const proof=await prepareNativeWelcomePlan(data,proofNow,render,template);
    assert.ok(proof);
    const cop=new Intl.NumberFormat('es-CO',{style:'currency',currency:'COP',maximumFractionDigits:2});
    const body=[data.credit.customerName,data.welcomeVariant.reference,data.welcomeVariant.imei,...[100000,500000,143850].map(n=>cop.format(n)),
      '4 cuotas quincenales',cop.format(575400),'Días 02 y 17 de cada mes','2 de enero de 2027'];
    return {operationKey:'bienvenida:credito:123',template,phone,body,welcomePlanProof:proof};
  };
  return {f,env,send,input};
}

for(const version of [v4,v5])test(version+' sends the model alone, one document and ten named fields, preserving the exact CRM preview and CTA',async t=>{
  const {f,send,input}=await generalWelcome(t,version);
  const request=await input(version);
  const result=await send(request);
  assert.equal(result.status,'accepted',result.code);
  const sent=f.requests.find(item=>typeof item==='object');
  assert.equal(sent.template.name,version);
  const [header,body]=sent.template.components;
  assert.deepEqual(header.parameters,[{type:'document',document:{id:'927654321098765',filename:'plan-pagos.pdf'}}]);
  const content=WELCOME_PLAN_CONTENT[version];
  assert.deepEqual(body.parameters,request.body.map((text,i)=>({type:'text',parameter_name:content.names[i],text})));
  const saved=(await f.db.query('SELECT m.text,m.attachment,o."templateName" FROM "AttentionMessage" m JOIN "WhatsAppAutomationMetaOutbox" o ON o."messageId"=m.id')).rows;
  assert.equal(saved.length,1);assert.equal(saved[0].templateName,version);
  assert.equal(saved[0].attachment.fileName,'plan-pagos.pdf');
  assert.deepEqual(saved[0].text.split('\n').filter(line=>line.includes('━')),Array(4).fill('━'.repeat(version===v5?9:16)));
  assert.ok(saved[0].text.includes('▪️ Referencia: *IPHONE 17 PRO MAX 256 GB*'));
  assert.ok(!saved[0].text.includes('IPHONE IPHONE'));
  assert.ok(saved[0].text.endsWith('APP FINSER PAY: https://finserpay.com/clientes'));
  assert.equal((await send(request)).status,'accepted');
  assert.equal(f.uploads,1);assert.equal(f.messages,1);
});

test('upgrading V4 to V5 never rewrites an existing delivery, PDF or operation',async t=>{
  const {f,env,send,input}=await generalWelcome(t,v4);
  const prior=await input(v4,true);
  assert.equal((await send(prior)).status,'accepted');
  const snapshots=async()=>(await f.db.query('SELECT o.*,m.text,m.attachment FROM "WhatsAppAutomationMetaOutbox" o JOIN "AttentionMessage" m ON m.id=o."messageId"')).rows;
  const before=await snapshots();assert.equal(before.length,1);assert.equal(before[0].templateName,v4);
  assert.ok(before[0].text.includes('IPHONE IPHONE 17 PRO MAX'));
  const modelOnly=await input(v4);
  assert.equal((await send(modelOnly)).code,'AUTOMATION_OPERATION_CONFLICT');
  assert.deepEqual(await snapshots(),before);
  assert.equal(f.messages,1);assert.equal(f.uploads,1);
  await f.db.transaction(tx=>installWelcomeV5Templates(tx));
  env.WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE=v5;
  const next=await input(v5);
  assert.equal((await send({...next,welcomePlanProof:prior.welcomePlanProof})).code,'WELCOME_PLAN_AUTHORITY_UNAVAILABLE');
  assert.equal((await send(next)).code,'AUTOMATION_OPERATION_CONFLICT');
  assert.deepEqual(await snapshots(),before);
  assert.equal(f.uploads,1);assert.equal(f.messages,1);
});

test('a V4 reservation in flight remains owned by V4 and can reconcile after V5 activation without retry',async t=>{
  const {f,env,send,input}=await generalWelcome(t,v4);
  const store=createWhatsAppAutomationMetaStore(adapter(f.db),{now:()=>proofNow});
  const reserved=await store.reserve(await input(v4,true));
  assert.ok(reserved.claimed);
  const {id,leaseToken}=reserved.row;
  const snapshots=async()=>(await f.db.query('SELECT o.*,m.text,m.attachment,m."deliveryStatus" FROM "WhatsAppAutomationMetaOutbox" o JOIN "AttentionMessage" m ON m.id=o."messageId"')).rows;
  const queued=await snapshots();
  assert.equal((await send(await input(v4))).code,'AUTOMATION_OPERATION_CONFLICT');
  assert.deepEqual(await snapshots(),queued);
  assert.equal(f.messages,0);assert.equal(f.uploads,0);
  await f.db.transaction(tx=>installWelcomeV5Templates(tx));
  env.WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE=v5;
  assert.deepEqual(await snapshots(),queued);
  const next=await input(v5);
  const untouched=async status=>{
    const before=await snapshots();
    assert.equal(before.length,1);assert.equal(before[0].templateName,v4);assert.equal(before[0].status,status);
    const guard=await sendNativeWelcomePlan(123,{
      existingReservation:async key=>(await f.db.query('SELECT 1 FROM "WhatsAppAutomationMetaOutbox" WHERE "operationKey"=$1',[key])).rows.length?'existing':'absent',
      loadSource:async()=>assert.fail('regenerated prior plan'),withAuthoritativeGuard:async()=>assert.fail('tried to resend')
    },{env,template:v5});
    assert.equal(guard.code,'WELCOME_PLAN_EXISTING_RESERVATION');
    assert.equal((await send(next)).code,'AUTOMATION_OPERATION_CONFLICT');
    assert.deepEqual(await snapshots(),before);
    assert.equal(f.uploads,0);assert.equal(f.messages,0);
  };
  await untouched('queued');
  await store.prepare(id,leaseToken,{text:'Plan V4 ficticio',metadata:{},mediaId:'927654321098765',mimeType:'application/pdf'});
  await store.start(id,leaseToken);
  await untouched('sending');
  await store.fail(id,leaseToken,true,'LOST_ACK');
  await untouched('uncertain');
  const event={id:'wamid.v4-reconciled',requestId:id,recipient:phone,timestamp:proofNow.toISOString(),status:'delivered'};
  assert.equal(await f.db.transaction(tx=>applyWhatsAppAutomationDelivery(adapter(tx),META_AUTOMATION_SCOPE,event)),true);
  await untouched('delivered');
});

test('v2 holds an uncertain PDF send, accepts a later matching delivery callback and never sends the operation again',async t=>{
  const f=await fixture(t,{version:FINSER_WELCOME_PLAN_V2_TEMPLATE,template:()=>summaryTemplate('NAMED'),loseAck:true});
  const first=await f.send(f.input);
  assert.equal(first.status,'unknown');assert.equal((await f.send(f.input)).status,'unknown');
  const event={id:'wamid.fixture-reconciled',requestId:first.outboxId,recipient:phone,timestamp:proofNow.toISOString(),status:'delivered'};
  assert.equal(await f.db.transaction(tx=>applyWhatsAppAutomationDelivery(adapter(tx),META_AUTOMATION_SCOPE,event)),true);
  assert.equal((await f.send(f.input)).status,'accepted');
  assert.equal(f.messages,1);assert.equal(f.uploads,1);
});

test('selecting v2 after an existing v1 welcome never rewrites the PDF or sends a second welcome',async t=>{
  const f=await fixture(t,{version:FINSER_WELCOME_PLAN_V2_TEMPLATE,upgrade:false,template:()=>summaryTemplate('NAMED')});
  delete f.env.WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE;
  const oldProof=await prepareNativeWelcomePlan(source(),proofNow,render);
  const old={...f.input,template:FINSER_WELCOME_PLAN_TEMPLATE,welcomePlanProof:oldProof,
    body:[f.input.body[0],'4','quincenales',f.input.body[3],f.input.body[6]]};
  assert.equal((await f.send(old)).status,'accepted');
  await installSchema(f.db,true);
  f.env.WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE=FINSER_WELCOME_PLAN_V2_TEMPLATE;
  assert.equal((await f.send({...f.input,welcomePlanProof:oldProof})).code,'WELCOME_PLAN_AUTHORITY_UNAVAILABLE');
  assert.equal((await f.send(f.input)).code,'AUTOMATION_OPERATION_CONFLICT');
  assert.equal(f.messages,1);assert.equal(f.uploads,1);
  const rows=(await f.db.query('SELECT "templateName",status FROM "WhatsAppAutomationMetaOutbox"')).rows;
  assert.deepEqual(rows,[{templateName:FINSER_WELCOME_PLAN_TEMPLATE,status:'accepted'}]);
});

test('the permission template accepts only the exact neutral copy and both approved quick replies, before any reservation',async()=>{
  const check=template=>verifyWhatsAppAutomationTemplateReady(FINSER_WELCOME_PERMISSION_TEMPLATE,{
    env:{...config(),WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE:FINSER_WELCOME_PLAN_V2_TEMPLATE},
    database:{},rateLimitGuard:unrestrictedMetaRateLimitFixture,fetcher:async()=>reply({data:[template]})
  });
  assert.equal((await check(permissionTemplate())).ready,true);
  for(const change of [
    t=>{t.status='PENDING'},t=>{t.id=FINSER_WELCOME_PLAN_V2_META_ID},t=>{t.category='MARKETING'},t=>{t.language='en'},t=>{t.components[0].text+=' {{1}}'},
    t=>{t.components.push({type:'HEADER',format:'DOCUMENT'})},t=>{t.components[1].buttons.reverse()},
    t=>{t.components[1].buttons.pop()},t=>{t.components[1].buttons[0].type='URL'}
  ]){
    const template=permissionTemplate();change(template);assert.equal((await check(template)).ready,false);
  }
});

test('the permission prompt requires a live authority and sends exactly two bound buttons without money, document or exposed tokens in the CRM',async t=>{
  const f=await fixture(t,{version:FINSER_WELCOME_PLAN_V2_TEMPLATE,template:()=>summaryTemplate('NAMED')});
  const input=permissionInput(f.env);
  for(const invalid of [{...input,welcomePermissionProof:{...input.welcomePermissionProof}}, {...input,body:['$1']},
    {...input,phone:'573000000001'}, {...input,operationKey:'bienvenida:permiso:credito:777'}]){
    assert.equal((await f.send(invalid)).code,'WELCOME_PERMISSION_AUTHORITY_UNAVAILABLE');
  }
  assert.equal(f.requests.length,0);
  const accepted=await f.send(input);
  assert.equal(accepted.status,'accepted',accepted.code);
  assert.equal((await f.send(input)).status,'accepted');
  assert.equal(f.messages,1);assert.equal(f.uploads,0);assert.equal(f.guards,1);
  const outbound=f.requests.find(value=>typeof value==='object');
  assert.equal(outbound.template.name,FINSER_WELCOME_PERMISSION_TEMPLATE);
  assert.equal(outbound.template.components.length,2);
  for(const [i,button] of outbound.template.components.entries()){
    assert.equal(button.type,'button');assert.equal(button.sub_type,'quick_reply');assert.equal(button.index,String(i));
    assert.equal(button.parameters.length,1);assert.equal(button.parameters[0].type,'payload');
    assert.match(button.parameters[0].payload,i===0?/^fwp1_y_[A-Za-z0-9_-]{43}$/:/^fwp1_n_[A-Za-z0-9_-]{43}$/);
  }
  const row=(await f.db.query('SELECT m.text,m.attachment,o."uploadedMediaId",o."bodyParameters",o."templateMetadata" FROM "AttentionMessage" m JOIN "WhatsAppAutomationMetaOutbox" o ON m.id=o."messageId"')).rows[0];
  assert.equal(row.text,[FINSER_WELCOME_PERMISSION_BODY,...FINSER_WELCOME_PERMISSION_BUTTONS].join('\n'));
  assert.equal(row.attachment,null);assert.equal(row.uploadedMediaId,null);assert.deepEqual(row.bodyParameters,[]);
  assert.doesNotMatch(JSON.stringify(row),/fwp1_|100000|575400|Cliente de prueba/);
});

test('a prior full welcome of any delivery state blocks permission, and an ambiguous prompt cannot be sent twice',async t=>{
  const ordinary=await fixture(t,{version:FINSER_WELCOME_PLAN_V2_TEMPLATE,template:()=>summaryTemplate('NAMED'),loseAck:true});
  assert.equal((await ordinary.send(ordinary.input)).status,'unknown');
  assert.equal((await ordinary.send(permissionInput(ordinary.env))).code,'WELCOME_ALREADY_RESERVED');
  assert.equal(ordinary.messages,1);assert.equal(ordinary.uploads,1);

  const f=await fixture(t,{version:FINSER_WELCOME_PLAN_V2_TEMPLATE,template:()=>summaryTemplate('NAMED'),loseAck:true});
  const input=permissionInput(f.env);
  const first=await f.send(input);assert.equal(first.status,'unknown');
  assert.equal((await f.send(input)).status,'unknown');
  const event={id:'wamid.permission-reconciled',requestId:first.outboxId,recipient:phone,timestamp:proofNow.toISOString(),status:'delivered'};
  assert.equal(await f.db.transaction(tx=>applyWhatsAppAutomationDelivery(adapter(tx),META_AUTOMATION_SCOPE,event)),true);
  assert.equal((await f.send(input)).status,'accepted');assert.equal(f.messages,1);assert.equal(f.uploads,0);
});
