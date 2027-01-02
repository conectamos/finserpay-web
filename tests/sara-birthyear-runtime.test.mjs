import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {X509Certificate} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import path from 'node:path'
import {createJiti} from 'jiti'

const base=fileURLToPath(new URL('..',import.meta.url))
const jiti=createJiti(import.meta.url,{alias:{'@':base,'server-only':path.join(base,'node_modules/next/dist/compiled/server-only/empty.js')}})
const {createVerifiedHolderCreditSource}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context.ts')
const {createIdentityReadPort,officialCreditPlanPorts}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context-native.ts')
const {collectionsAccountSummary}=await jiti.import('../lib/integraciones/movil-ai/collections-live/account-summary.ts')
const {createCollectionsLiveExecutor}=await jiti.import('../lib/integraciones/movil-ai/collections-live/executor.ts')
const {createCollectionsLiveRuntime}=await jiti.import('../lib/integraciones/movil-ai/collections-live/runtime.ts')
const {saraDaptaCandidate}=await jiti.import('../lib/integraciones/movil-ai/collections-live/sara-dapta-model.ts')
const {saraDaptaContextCandidate}=await jiti.import('../lib/integraciones/movil-ai/collections-live/sara-dapta-context-model.ts')
const {saraDaptaDialogueCandidate}=await jiti.import('../lib/integraciones/movil-ai/collections-live/sara-dapta-dialogue-model.ts')
const {saraBirthyearOffer,saraBirthyearRetry,saraBirthyearBlocked,saraCreditLookupUnverified,saraBirthyearCopies,
  saraGreetingDocument,saraMenuDocument,saraVerifiedServiceCopies,saraPersistedCreditStatusCopies,saraReadSessionPrompt,saraReadSessionRetry,
}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts')

const owner={scopeRef:'MCOL-S-'+'1'.repeat(32),ownerRevision:'OWNER-FIXTURE-0001',proofDigest:'a'.repeat(64)}
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const stamp=(date,offset=0)=>new Date(date.getTime()+offset).toISOString()
const date=new Date('2026-12-29T12:00:00.000Z')
const sourceDigest='b'.repeat(64)
const credit={id:1,folio:'LAB-0001',estado:'ACTIVO',montoCredito:300000,valorCuota:100000,plazoMeses:3,frecuenciaPago:'QUINCENAL',
  fechaPrimerPago:'2026-12-17',fechaProximoPago:'2027-01-02',pazYSalvoEmitidoAt:null,planCapitalVigente:null,
  abonos:[{id:1,valor:100000,fechaAbono:'2026-12-17'}]}
const bundle=(now=date,inboundId=id(1))=>({conversationId:id(2),inboundId,version:1,receivedAt:stamp(now,-1000),proofRef:'LAB-PROOF-0001',
 ownerObservedAt:stamp(now,-500),validUntil:stamp(now,60000),credits:[credit],intent:'balance',supportTopic:'installment-count',
 holderYearSessionRef:id(66),nativeDigest:sourceDigest})
const native=(now=date,body=saraBirthyearOffer,inboundId=id(1))=>({inbound_id:inboundId,conversation_id:id(2),conversation_version:1,
 action_kind:'clarification',reply_text:body,inbound_at:stamp(now,-1000),observed_at:stamp(now,-500),valid_until:stamp(now,60000),proof_ref:'LAB-PROOF-0001'})
const roleRow=role=>({login:role,role,encrypted:true,restricted:true,no_memberships:true,no_tables:true,no_schema_create:true,no_other_definers:true})

test('birth-year session is an exact one-credit read-only projection and cannot acquire other financial permissions',async()=>{
 const read=async(data,enabled=true)=>createVerifiedHolderCreditSource({enabled:true,birthyearEnabled:enabled,nativeReceiptFlag:true,
   reader:{read:async()=>data},canonical:officialCreditPlanPorts,referenceKey:Buffer.alloc(32,4),clock:()=>date}).read(owner,id(1),'LAB-BIRTHYEAR-REQUEST')
 const good=await read(bundle())
 assert.equal(good.status,'ready');assert.equal(good.contactAccess,'session');assert.equal(good.canExtend,false)
 assert.equal(good.context.existingPaymentAutomation.active,false);assert.deepEqual(good.context.source.documents,[])
 assert.equal(collectionsAccountSummary(good.context.source.creditos,'session','installment-count'),expectedSchedule)
 assert.equal(collectionsAccountSummary(good.context.source.creditos,'session','credit-list'),'El crédito que puedes consultar está al día.')
 assert.doesNotMatch(JSON.stringify(good),/holderYearSessionRef|00000000-0000-4000/)
 const historical=await read({...bundle(),credits:[{...credit,estado:'GENERADO',historicalImport:true}]})
 assert.equal(historical.status,'ready');assert.equal(historical.canExtend,false)
 assert.equal((await read(bundle(),false)).status,'blocked')
 for(const malformed of [
   {...bundle(),holderYearSessionRef:'inventado'},
   {...bundle(),credits:[credit,{...credit,id:2,folio:'LAB-0002'}]},
   {...bundle(),alternateGrantRef:id(7),alternateCanExtend:true},
   {...bundle(),intent:'receipt'},
   {...bundle(),intent:'paz-y-salvo'},
   {...bundle(),supportTopic:'device-lock'},
   {...bundle(),supportTopic:'unsupported'},
   {...bundle(),nativeDigest:null},
   {...bundle(),validUntil:stamp(date,-1)},
 ])assert.equal((await read(malformed)).status,'blocked')
 const {supportTopic,...withoutTopic}=bundle()
 assert.equal(supportTopic,'installment-count')
 assert.equal((await read(withoutTopic)).status,'blocked')
 assert.equal(collectionsAccountSummary(good.context.source.creditos,'session','device-lock'),null)
 assert.equal(collectionsAccountSummary(good.context.source.creditos,'session',null),null)
 assert.equal(collectionsAccountSummary([...good.context.source.creditos,...good.context.source.creditos],'session','balance'),null)
 assert.doesNotMatch(collectionsAccountSummary(good.context.source.creditos,'session','payment-history'),/te envío|recibo/i)
})

test('an authenticated extension uses only the private binding of its own active single-credit projection',async()=>{
 const {supportTopic,...base}=bundle()
 const request={...base,holderYearExtension:true}
 const make=(enabled=true)=>createVerifiedHolderCreditSource({enabled:true,birthyearEnabled:enabled,nativeReceiptFlag:true,
   reader:{read:async()=>payload},canonical:officialCreditPlanPorts,referenceKey:Buffer.alloc(32,4),clock:()=>date})
 let payload=request
 const reader=make(),read=(source=reader)=>source.read(owner,id(1),'LAB-EXTENSION-REQUEST')
 const verified=await read()
 assert.equal(verified.status,'ready')
 assert.equal(verified.contactAccess,'session')
 assert.equal(verified.supportTopic,null)
 assert.equal(verified.canExtend,true)
 assert.equal(verified.context.existingPaymentAutomation.active,false)
 assert.deepEqual(verified.context.source.documents,[])
 assert.equal(reader.extensionSessionFor(verified),base.holderYearSessionRef)
 assert.equal(make().extensionSessionFor(verified),undefined)
 assert.equal(reader.extensionSessionFor({...verified}),undefined)
 assert.doesNotMatch(JSON.stringify(verified),/holderYearSessionRef|00000000-0000-4000/)
 assert.equal((await read(make(false))).status,'blocked')
 payload=bundle()
 const inquiry=await read()
 assert.equal(inquiry.canExtend,false)
 assert.equal(reader.extensionSessionFor(inquiry),undefined)
 assert.notEqual(inquiry.context.identity.proofRef,verified.context.identity.proofRef)
 const {holderYearSessionRef,...unbound}=request
 for(payload of [unbound,base,{...request,supportTopic},{...request,holderYearExtension:'true'},{...request,holderYearExtension:false},
    {...request,holderYearSessionRef:holderYearSessionRef.slice(1)},{...request,nativeDigest:null},{...request,inboundId:id(23)},
    {...request,alternateGrantRef:id(7),alternateCanExtend:true},{...request,intent:'receipt'},{...request,intent:'paz-y-salvo'},
    {...request,credits:[credit,{...credit,id:2,folio:'LAB-0002'}]},{...request,credits:[{...credit,estado:'GENERADO',historicalImport:true}]},
    {...request,validUntil:stamp(date,-1)}])assert.equal((await read()).status,'blocked')
})

test('historical extension capability is bound to a native single-credit session, never to a primary read topic or additional grant',async()=>{
 const {supportTopic,holderYearSessionRef,...primary}=bundle()
 const historical={...credit,estado:'GENERADO',historicalImport:true}
 const operation={...primary,credits:[historical],historicalExtension:true}
 const session={...operation,holderYearSessionRef,holderYearExtension:true}
 const read=payload=>createVerifiedHolderCreditSource({enabled:true,birthyearEnabled:true,reader:{read:async()=>payload},
   canonical:officialCreditPlanPorts,referenceKey:Buffer.alloc(32,4),clock:()=>date}).read(owner,id(1),'LAB-HISTORICAL-EXTENSION')
 const ready=await read(session)
 assert.equal(ready.status,'ready')
 assert.equal(ready.contactAccess,'session')
 assert.equal(ready.canExtend,true)
 assert.equal(ready.supportTopic,null)
 const {historicalExtension,...missing}=operation
 assert.equal((await read({...missing,supportTopic})).canExtend,false)
 for(const malformed of [operation,missing,{...operation,historicalExtension:false},{...operation,supportTopic},
   {...operation,nativeDigest:null},{...operation,credits:[credit]},
   {...operation,credits:[historical,{...historical,id:2,folio:'LAB-0002'}]},
   {...operation,alternateGrantRef:id(7),alternateCanExtend:true},
   {...session,holderYearExtension:false}])assert.equal((await read(malformed)).status,'blocked')
})

test('greeting and payment document prompts require the exact gated public action and remain outside Dapta',async()=>{
  assert.equal(saraGreetingDocument,'¡Hola! 😊 ¿Me compartes la cédula del titular para ayudarte?')
  for(const [kind,copy] of [['request-document',saraGreetingDocument],['request-document',saraMenuDocument],...saraVerifiedServiceCopies.map(copy=>['clarification',copy])]){
    const accepted={...native(date,copy),action_kind:kind}
    assert.equal(saraDaptaCandidate(accepted),false)
    assert.equal(saraDaptaContextCandidate(accepted),false)
    if(Object.values(saraPersistedCreditStatusCopies).includes(copy))assert.equal(saraDaptaDialogueCandidate(accepted),false)
    for(const [enabled,row,allowed] of [
      [true,accepted,true],
      [false,accepted,false],
      [true,{...accepted,action_kind:'greeting'},false],
      [true,{...accepted,action_kind:kind==='clarification'?'request-document':'clarification'},false],
      [true,{...accepted,source_digest:sourceDigest},false],
      [true,{...accepted,document_digest:sourceDigest},false],
      [true,{...accepted,reply_text:copy+' '},false]
    ]){
      const executor=createCollectionsLiveExecutor({enabled:true,birthyearEnabled:enabled,daptaEnabled:true,daptaContextEnabled:true,
        source:{observe:async()=>[row]},provider:{},referenceKey:Buffer.alloc(32,4),clock:()=>date})
      const result=await executor.observe(owner)
      assert.equal(result.status,allowed?'observed':'blocked',kind+' / '+copy)
      if(allowed){
        assert.equal(result.turns[0].decision.message,copy)
        if(kind==='request-document')assert.equal(result.turns[0].decision.type,'request-document')
      }
    }
  }
})

test('a recognized persisted credit status is dispatched unchanged even if a presentation provider exists',async()=>{
  for(const copy of Object.values(saraPersistedCreditStatusCopies)){
    const row=native(date,copy)
    let posts=0,accepted=false
    const source={
      async observe(){return accepted?[]:[row]},
      async reserve(_owner,current){assert.equal(current.reply_text,copy);return {result:'reserved',outbox_id:id(5),lease_token:id(6),contact_key:'573000000000',
        inbound_at:row.inbound_at,inbound_wamid:'wamid.demo',reply_text:copy}},
      async presentation(){assert.fail('Lifecycle notices must bypass conversational presentation')},
      async start(){return true},
      async finish(_owner,_outbox,_lease,providerId,uncertain){assert.equal(providerId,'wamid.status');assert.equal(uncertain,false);accepted=true;return 'accepted'},
      async receipt(){return {inbound_id:row.inbound_id,conversation_id:row.conversation_id,outbox_id:id(5),expected_version:1,received_at:row.inbound_at,
        action_kind:'clarification',status:accepted?'accepted':'queued',occurred_at:date,human_queued:false}},
    }
    const provider={async verifyConnection(){},async sendText(payload,start){assert.equal(payload.text,'*Sara · FINSER PAY:*\n'+copy);assert.equal(payload.presentationText,undefined);await start();posts++;return {providerMessageId:'wamid.status',recipient:payload.recipient}}}
    const executor=createCollectionsLiveExecutor({enabled:true,birthyearEnabled:true,daptaEnabled:true,daptaContextEnabled:true,source,provider,referenceKey:Buffer.alloc(32,4),clock:()=>date})
    assert.deepEqual(await executor.tick(owner),{observed:1,accepted:1,held:0})
    assert.deepEqual(await executor.tick(owner),{observed:0,accepted:0,held:0})
    assert.equal(posts,1)
  }
})

test('the verified next installment includes one official payment portal, without changing other credit answers',async()=>{
  const reader=createVerifiedHolderCreditSource({enabled:true,birthyearEnabled:true,nativeReceiptFlag:true,
    reader:{read:async()=>({...bundle(),supportTopic:'next-payment'})},canonical:officialCreditPlanPorts,
    referenceKey:Buffer.alloc(32,4),clock:()=>date})
  const result=await reader.read(owner,id(1),'LAB-PAYMENT-REQUEST')
  assert.equal(result.status,'ready')
  assert.equal(result.supportTopic,'next-payment')
  const [item]=result.context.source.creditos
  const footer='Puedes pagar en https://finserpay.com/clientes.'
  const reply=(record,contact='session',topic='next-payment')=>collectionsAccountSummary([record],contact,topic)?.replaceAll('\u00a0',' ')
  for(const contact of ['primary','additional','session']){
    assert.equal(reply(item,contact),'Tu próxima cuota es de $ 100.000 y vence el 2 de enero de 2027.\n'+footer)
    assert.equal(reply({...item,estado:'MORA',fechaVencimiento:'2026-12-17',valorCuotaPendiente:50000},contact),
      'Tu cuota pendiente de $ 50.000 venció el 17 de diciembre de 2026.\n'+footer)
    assert.equal(reply({...item,estado:'PAGADO'},contact),'Tu crédito está pagado. No tienes cuotas pendientes.')
    assert.doesNotMatch(reply({...item,fechaVencimiento:null},contact),/https:/)
    assert.doesNotMatch(reply(item,contact,'balance'),/https:/)
  }
  for(const count of [2,100]){
    const many=Array.from({length:count},(_,n)=>({...item,folio:'LAB-'+n}))
    const answer=collectionsAccountSummary(many,'primary','next-payment')
    assert.ok(answer.length<=2000)
    assert.deepEqual(answer.match(/https?:\/\/\S+/g),['https://finserpay.com/clientes.'])
    assert.equal(collectionsAccountSummary(many,'session','next-payment'),null)
  }
})

test('identity SQL gate and public challenge copies are fixed, and Dapta never receives these turns',async()=>{
 for(const enabled of [false,true]){
  const calls=[]
  const reader=createIdentityReadPort({async connect(){return {async query(sql,params){calls.push({sql,params});
   if(sql.startsWith('SELECT session_user'))return {rows:[roleRow('movil_collections_identity_reader')]}
   if(sql.startsWith('SELECT movil_collections_identity'))return {rows:[{bundle:{fixture:true},source_digest:sourceDigest}]}
   return {rows:[]}
  },release(){}}}},owner.scopeRef,enabled)
  assert.deepEqual(await reader.read(owner,id(1)),{fixture:true,nativeDigest:sourceDigest})
  assert.equal(calls.filter(call=>call.sql.includes('finser.sara_birthyear_mode')).length,enabled?1:0)
  if(enabled)assert.deepEqual(calls.find(call=>call.sql.includes('finser.sara_birthyear_mode')).params,['v1'])
  for(const body of saraBirthyearCopies){
    const row=native(date,body)
    const execution=createCollectionsLiveExecutor({enabled:true,birthyearEnabled:enabled,daptaEnabled:true,source:{observe:async()=>[row]},provider:{},referenceKey:Buffer.alloc(32,4),clock:()=>date})
    const result=await execution.observe(owner)
    if(enabled){assert.equal(result.status,'observed');assert.equal(result.turns[0].decision.message,body);assert.equal(result.turns[0].decision.agent,'Sara')}
    else assert.deepEqual(result,{status:'blocked',reason:'source-invalid'})
    assert.equal(saraDaptaCandidate(row),false)
    assert.equal(saraDaptaDialogueCandidate(row),false)
  }
 }
})

test('resident advances gated challenge and reobserves before reading the verified financial turn',async t=>{
 const pem=readFileSync(new URL('../scripts/movil-ai-mfin/tls-ca-root-fixture.pem',import.meta.url),'utf8')
 const ca=new X509Certificate(pem),now=new Date(Date.parse(ca.validFrom)+10_000)
 const workerRole='movil_collections_live_worker',identityRole='movil_collections_identity_reader'
 const live='FINSER_MOVIL_COLLECTIONS_LIVE_',identity='FINSER_MOVIL_COLLECTIONS_IDENTITY_'
 const password=Buffer.alloc(32,5).toString('base64url')
 const settings={
  [live+'ENABLED']:'true',[live+'RESIDENT_ENABLED']:'true',[live+'DISPATCHER']:'finser-resident',[live+'PUBLIC_ONLY']:'false',[live+'FINANCIAL_ENABLED']:'true',
  [live+'SARA_EXTENSIONS_ENABLED']:'true',[live+'SCOPE_REF']:owner.scopeRef,[live+'PG_ROLE']:workerRole,
  [live+'DATABASE_URL']:`postgresql://${workerRole}:${password}@postgres.railway.internal/railway`,[live+'PG_CA_PEM']:pem,[live+'PG_CA_SHA256']:ca.fingerprint256,
  [live+'REQUEST_KEY_ID']:'request-fixture',[live+'REQUEST_KEY_HEX']:Buffer.alloc(32,1).toString('hex'),[live+'RESPONSE_KEY_ID']:'response-fixture',[live+'RESPONSE_KEY_HEX']:Buffer.alloc(32,2).toString('hex'),[live+'REFERENCE_KEY_HEX']:Buffer.alloc(32,3).toString('hex'),
  [identity+'ENABLED']:'true',[identity+'APPROVED']:'true',[identity+'PG_ROLE']:identityRole,[identity+'SCOPE_REF']:owner.scopeRef,
  [identity+'DATABASE_URL']:`postgresql://${identityRole}:${password}@postgres.railway.internal/railway`,[identity+'PG_CA_PEM']:pem,[identity+'PG_CA_SHA256']:ca.fingerprint256,
  WHATSAPP_ATTENTION_PHONE_NUMBER_ID:'1162059967000416',WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:'2148284059050848',
  FINSER_MOVIL_SARA_DAPTA_ENABLED:'true',FINSER_MOVIL_SARA_DAPTA_DAILY_CREDITS:'500',
  FINSER_MOVIL_SARA_DAPTA_FLOW_URL:'https://api.dapta.ai/api/7496b9a3ee788b2c/finser-pay-motor-conversacional-movil-ai-produccion?x-api-key=Il1GJ-'+'A'.repeat(38)
 }
 const transport=t.mock.method(globalThis,'fetch',async()=>{assert.fail('Challenge must never be sent to Dapta')})
 try{
  for(const enabled of [false,true]){
   const events=[],posts=[];let current=1,verified=false,status=null,reserved=null
   const row=()=>verified?{...native(now,'',id(current)),action_kind:'balance'}:native(now,
      enabled?[saraBirthyearOffer,saraReadSessionPrompt,saraReadSessionRetry,saraBirthyearBlocked][current-1]:saraCreditLookupUnverified,id(current))
   const runtime=createCollectionsLiveRuntime({...settings,FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED:enabled?'true':'false'},()=>({
    async verifyConnection(){},async sendText(input,beforePost){await beforePost();posts.push(input.text);return {providerMessageId:'wamid.birthyear-fixture',recipient:input.recipient}}
   }),config=>({async connect(){const role=config.user??workerRole;return {async query(sql,params){
    if(sql.startsWith('SELECT session_user'))return {rows:[roleRow(role)]}
    if(sql.includes('set_config')){events.push({role,sql,params});return {rows:[]}}
    if(sql.startsWith('SELECT * FROM movil_collections_live.resident_admit'))return {rows:[{owner_revision:owner.ownerRevision,proof_digest:owner.proofDigest}]}
    if(sql.startsWith('SELECT * FROM movil_collections_live.observe')){events.push({kind:'observe',verified});return {rows:status?[]:[row()]}}
    if(sql.startsWith('SELECT action FROM movil_collections_live.advance_birth_challenge')){
     assert.equal(role,workerRole);assert.deepEqual(params,[...Object.values(owner),id(current)])
     events.push({kind:'advance',current});if(current===3)verified=true
     return {rows:[{action:['offer','ask-year','verified','blocked'][current-1]}]}
    }
    if(sql.startsWith('SELECT movil_collections_identity.read_bundle')){
     assert.equal(verified,true);assert.deepEqual(params,[...Object.values(owner),id(current)]);assert.equal(role,identityRole)
     events.push({kind:'holder',current});const {nativeDigest,...value}=bundle(now,id(current))
     return {rows:[{bundle:value,source_digest:nativeDigest}]}
    }
    if(sql.startsWith('SELECT * FROM movil_collections_live.reserve')){
     events.push({kind:'reserve',current});reserved={kind:params[7],text:params[8]}
     assert.equal(params[9],verified?sourceDigest:null)
     return {rows:[{result:'reserved',outbox_id:id(5),lease_token:id(6),contact_key:'573000000000',inbound_at:row().inbound_at,inbound_wamid:'wamid.demo',reply_text:reserved.text}]}
    }
    if(sql.startsWith('SELECT movil_collections_live.start_send'))return {rows:[{started:true}]}
    if(sql.startsWith('SELECT movil_collections_live.finish_send')){status='accepted';return {rows:[{state:status}]}}
    if(sql.startsWith('SELECT * FROM movil_collections_live.read_receipt'))return {rows:[{inbound_id:id(current),conversation_id:id(2),outbox_id:id(5),expected_version:1,received_at:row().inbound_at,action_kind:reserved.kind,status,occurred_at:now,human_queued:false}]}
    if(['BEGIN','BEGIN READ ONLY','COMMIT','ROLLBACK','SET LOCAL jit=off','SET LOCAL plan_cache_mode=force_generic_plan','SET LOCAL log_parameter_max_length_on_error=0'].includes(sql))return {rows:[]}
    assert.fail('Unexpected database statement')
   },release(){}}}}),()=>now)
   for(const state of enabled?[1,2,3]:[1]){
    current=state;status=null;reserved=null;verified=false
    assert.deepEqual(await runtime.tick(),{observed:1,accepted:1,held:0})
    assert.deepEqual(await runtime.tick(),{observed:0,accepted:0,held:0})
   }
   const expected=enabled?[saraBirthyearOffer,saraReadSessionPrompt,expectedSchedule]:[saraCreditLookupUnverified]
   assert.deepEqual(posts,expected.map(body=>'*Sara · FINSER PAY:*\n'+body))
   assert.equal(events.some(event=>event.sql?.includes('finser.sara_birthyear_mode')),enabled)
   assert.equal(events.some(event=>event.kind==='advance'),enabled)
   if(enabled)assert.ok(events.findIndex(event=>event.kind==='advance'&&event.current===3)<events.findIndex(event=>event.kind==='holder'&&event.current===3))
  }
  assert.equal(transport.mock.callCount(),0)
 }finally{transport.mock.restore()}
})

const expectedSchedule='Te quedan 2 cuotas pendientes.\n\n*Plan de pagos pendiente*\n02/01/2027 · $\u00a0100.000\n17/01/2027 · $\u00a0100.000'

test('resident reobserves a verified birth-year service turn and accepts only its approved public service result',async t=>{
  const pem=readFileSync(new URL('../scripts/movil-ai-mfin/tls-ca-root-fixture.pem',import.meta.url),'utf8')
  const ca=new X509Certificate(pem),now=new Date(Date.parse(ca.validFrom)+10_000)
  const workerRole='movil_collections_live_worker',identityRole='movil_collections_identity_reader'
  const live='FINSER_MOVIL_COLLECTIONS_LIVE_',identity='FINSER_MOVIL_COLLECTIONS_IDENTITY_'
  const password=Buffer.alloc(32,5).toString('base64url')
  const settings={
    [live+'ENABLED']:'true',[live+'RESIDENT_ENABLED']:'true',[live+'DISPATCHER']:'finser-resident',[live+'PUBLIC_ONLY']:'false',[live+'FINANCIAL_ENABLED']:'true',
    [live+'SARA_EXTENSIONS_ENABLED']:'true',[live+'SCOPE_REF']:owner.scopeRef,[live+'PG_ROLE']:workerRole,
    [live+'DATABASE_URL']:`postgresql://${workerRole}:${password}@postgres.railway.internal/railway`,[live+'PG_CA_PEM']:pem,[live+'PG_CA_SHA256']:ca.fingerprint256,
    [live+'REQUEST_KEY_ID']:'request-fixture',[live+'REQUEST_KEY_HEX']:Buffer.alloc(32,1).toString('hex'),[live+'RESPONSE_KEY_ID']:'response-fixture',[live+'RESPONSE_KEY_HEX']:Buffer.alloc(32,2).toString('hex'),[live+'REFERENCE_KEY_HEX']:Buffer.alloc(32,3).toString('hex'),
    [identity+'ENABLED']:'true',[identity+'APPROVED']:'true',[identity+'PG_ROLE']:identityRole,[identity+'SCOPE_REF']:owner.scopeRef,
    [identity+'DATABASE_URL']:`postgresql://${identityRole}:${password}@postgres.railway.internal/railway`,[identity+'PG_CA_PEM']:pem,[identity+'PG_CA_SHA256']:ca.fingerprint256,
    WHATSAPP_ATTENTION_PHONE_NUMBER_ID:'1162059967000416',WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:'2148284059050848',
    FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED:'true',FINSER_MOVIL_SARA_DAPTA_ENABLED:'true',
    FINSER_MOVIL_SARA_DAPTA_CONTEXT_ENABLED:'true',FINSER_MOVIL_SARA_DAPTA_DAILY_CREDITS:'500',
    FINSER_MOVIL_SARA_DAPTA_FLOW_URL:'https://api.dapta.ai/api/7496b9a3ee788b2c/finser-pay-motor-conversacional-movil-ai-produccion?x-api-key=Il1GJ-'+'A'.repeat(38)
  }
  const unexpected='Saldo privado no validado $999999'
  const cases=[
    ...saraVerifiedServiceCopies.map(copy=>({transition:'verified',copy,allowed:true})),
    {transition:'verified',copy:saraBirthyearRetry,allowed:false},
    {transition:'verified',copy:saraCreditLookupUnverified,allowed:false},
    {transition:'verified',copy:unexpected,allowed:false},
    {transition:'retry',copy:saraVerifiedServiceCopies[0],allowed:false},
    {transition:'blocked',copy:saraVerifiedServiceCopies[1],allowed:false},
    {transition:'ask-year',copy:saraVerifiedServiceCopies[2],allowed:false},
  ]
  const transport=t.mock.method(globalThis,'fetch',async()=>{assert.fail('The identity and verified service paths must never call Dapta or another provider')})
  try{
    for(const scenario of cases){
      const events=[],posts=[]
      let transitioned=false,status=null,reserved=null
      const row=()=>native(now,transitioned?scenario.copy:saraBirthyearRetry,id(10))
      const runtime=createCollectionsLiveRuntime(settings,()=>({
        async verifyConnection(){events.push('provider-verify')},
        async sendText(input,beforePost){
          assert.equal(transitioned,true)
          await beforePost()
          posts.push(input.text)
          return {providerMessageId:'wamid.birthyear-service',recipient:input.recipient}
        }
      }),config=>({async connect(){
        const role=config.user??workerRole
        return {async query(sql,params=[]){
          if(sql.startsWith('SELECT session_user'))return {rows:[roleRow(role)]}
          if(sql.includes('set_config'))return {rows:[]}
          if(sql.startsWith('SELECT * FROM movil_collections_live.resident_admit'))return {rows:[{owner_revision:owner.ownerRevision,proof_digest:owner.proofDigest}]}
          if(sql.startsWith('SELECT * FROM movil_collections_live.observe')){
            events.push(transitioned?'observe-after':'observe-before')
            return {rows:status?[]:[row()]}
          }
          if(sql.startsWith('SELECT action FROM movil_collections_live.advance_birth_challenge')){
            assert.equal(role,workerRole)
            assert.deepEqual(params,[...Object.values(owner),id(10)])
            events.push('advance')
            transitioned=true
            return {rows:[{action:scenario.transition}]}
          }
          if(sql.startsWith('SELECT movil_collections_identity.read_bundle'))assert.fail('A public service result must not read a financial bundle')
          if(sql.startsWith('SELECT * FROM movil_collections_live.reserve')){
            assert.equal(scenario.allowed,true,'unexpected service result must not reserve')
            assert.equal(transitioned,true)
            assert.deepEqual(params.slice(7),['clarification',scenario.copy,null,null])
            assert.equal(reserved,null)
            events.push('reserve')
            reserved={kind:params[7],text:params[8]}
            return {rows:[{result:'reserved',outbox_id:id(5),lease_token:id(6),contact_key:'573000000000',inbound_at:row().inbound_at,inbound_wamid:'wamid.demo',reply_text:reserved.text}]}
          }
          if(sql.startsWith('SELECT movil_collections_live.start_send')){
            assert.ok(reserved)
            events.push('start')
            return {rows:[{started:true}]}
          }
          if(sql.startsWith('SELECT movil_collections_live.finish_send')){
            events.push('finish')
            status='accepted'
            return {rows:[{state:status}]}
          }
          if(sql.startsWith('SELECT * FROM movil_collections_live.read_receipt'))return {rows:[{inbound_id:id(10),conversation_id:id(2),outbox_id:id(5),expected_version:1,received_at:row().inbound_at,action_kind:reserved.kind,status,occurred_at:now,human_queued:false}]}
          if(['BEGIN','BEGIN READ ONLY','COMMIT','ROLLBACK','SET LOCAL jit=off','SET LOCAL plan_cache_mode=force_generic_plan','SET LOCAL log_parameter_max_length_on_error=0'].includes(sql))return {rows:[]}
          assert.fail('Unexpected database statement')
        },release(){}}
      }}),()=>now)
      const result=await runtime.tick()
      assert.ok(events.includes('advance'),scenario.copy)
      assert.ok(events.indexOf('advance')<events.indexOf('observe-after'),scenario.copy)
      if(scenario.allowed){
        assert.deepEqual(result,{observed:1,accepted:1,held:0})
        assert.deepEqual(posts,['*Sara · FINSER PAY:*\n'+scenario.copy])
        assert.ok(events.indexOf('observe-after')<events.indexOf('reserve'))
        assert.ok(events.indexOf('reserve')<events.indexOf('start'))
        assert.ok(events.indexOf('start')<events.indexOf('finish'))
        assert.equal(events.filter(event=>event==='advance').length,1)
        assert.deepEqual(await runtime.tick(),{observed:0,accepted:0,held:0})
        assert.equal(posts.length,1,'one accepted turn must not be dispatched again')
      }else{
        assert.equal(result.accepted,0)
        assert.equal(result.observed,0,'an answer outside this transition must not reach the executor batch')
        assert.deepEqual(posts,[])
        assert.ok(!events.includes('reserve')&&!events.includes('provider-verify')&&!events.includes('start'))
      }
    }
    assert.equal(transport.mock.callCount(),0)
  }finally{transport.mock.restore()}
})
