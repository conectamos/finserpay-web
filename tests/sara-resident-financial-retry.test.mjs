import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {X509Certificate} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import path from 'node:path'
import {createJiti} from 'jiti'

const base=fileURLToPath(new URL('..',import.meta.url))
const jiti=createJiti(import.meta.url,{alias:{'@':base,'server-only':path.join(base,'node_modules/next/dist/compiled/server-only/empty.js')}})
const {createCollectionsLiveRuntime}=await jiti.import('../lib/integraciones/movil-ai/collections-live/runtime.ts')
const {createVerifiedHolderCreditSource}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context.ts')
const {officialCreditPlanPorts}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context-native.ts')
const {collectionsAccountSummary}=await jiti.import('../lib/integraciones/movil-ai/collections-live/account-summary.ts')
const {saraReadDelayed,saraImageHandoff,saraPaymentImagePrompt,saraPaymentProofDocument,saraPayInstallmentNativeMarker,saraPayInstallmentPaid,saraPayInstallmentMultiple,saraPaymentHelp,isSaraPayInstallmentCopy}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts')
const {saraDaptaDialogueCandidate}=await jiti.import('../lib/integraciones/movil-ai/collections-live/sara-dapta-dialogue-model.ts')
const pem=readFileSync(new URL('../scripts/movil-ai-mfin/tls-ca-root-fixture.pem',import.meta.url),'utf8'),ca=new X509Certificate(pem)
const now=new Date(Date.parse(ca.validFrom)+10000)
const worker='movil_collections_live_worker',reader='movil_collections_identity_reader'
const live='FINSER_MOVIL_COLLECTIONS_LIVE_',identity='FINSER_MOVIL_COLLECTIONS_IDENTITY_'
const password=Buffer.alloc(32,5).toString('base64url')
const owner={scopeRef:'MCOL-S-'+'1'.repeat(32),ownerRevision:'OWNER-LAB-0001',proofDigest:'a'.repeat(64)}
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0')
const sourceDigest='b'.repeat(64),due=new Date(now.getTime()+14*86400000).toISOString().slice(0,10)
const roleRow=role=>({login:role,role,encrypted:true,restricted:true,no_memberships:true,no_tables:true,no_schema_create:true,no_other_definers:true})
const timeout=()=>Object.assign(Error('synthetic protected reader timeout'),{code:'57014'})
const settings={
  [live+'ENABLED']:'true',[live+'RESIDENT_ENABLED']:'true',[live+'DISPATCHER']:'finser-resident',[live+'PUBLIC_ONLY']:'false',[live+'FINANCIAL_ENABLED']:'true',
  [live+'SCOPE_REF']:owner.scopeRef,[live+'PG_ROLE']:worker,[live+'DATABASE_URL']:`postgresql://${worker}:${password}@postgres.railway.internal/railway`,
  [live+'PG_CA_PEM']:pem,[live+'PG_CA_SHA256']:ca.fingerprint256,[live+'REQUEST_KEY_ID']:'request-lab',[live+'REQUEST_KEY_HEX']:Buffer.alloc(32,1).toString('hex'),
  [live+'RESPONSE_KEY_ID']:'response-lab',[live+'RESPONSE_KEY_HEX']:Buffer.alloc(32,2).toString('hex'),[live+'REFERENCE_KEY_HEX']:Buffer.alloc(32,3).toString('hex'),
  [identity+'ENABLED']:'true',[identity+'APPROVED']:'true',[identity+'PG_ROLE']:reader,[identity+'SCOPE_REF']:owner.scopeRef,
  [identity+'DATABASE_URL']:`postgresql://${reader}:${password}@postgres.railway.internal/railway`,[identity+'PG_CA_PEM']:pem,[identity+'PG_CA_SHA256']:ca.fingerprint256,
  WHATSAPP_ATTENTION_PHONE_NUMBER_ID:'1162059967000416',WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:'2148284059050848',FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED:'true'
}

function lab({extensions=true,scanFailure=()=>false,readFailure=()=>false,changeVersion=()=>false,unclassifiedPrimary=false,birthyear=true,paymentMode=null,providerOffline=false,providerRateLimited=false,retiredCopy=null,retiredKind='clarification',paymentInstallment=null}={}){
  let cycle=0,version=3,status=null,reserved=null
  const events=[],posts=[],reservations=[]
  const row=()=>({inbound_id:id(1),conversation_id:id(2),conversation_version:version,action_kind:paymentMode==='handoff'?'handoff':paymentMode==='methods'?'payment-help':'balance',reply_text:paymentMode==='handoff'?saraImageHandoff:paymentMode==='methods'?saraPaymentHelp:paymentInstallment?saraPayInstallmentNativeMarker:'',
    inbound_at:new Date(now.getTime()-1000),observed_at:new Date(now.getTime()-500),valid_until:new Date(now.getTime()+60000),proof_ref:'LAB-PROOF-0001'})
  const staleRow=()=>({...row(),inbound_id:id(9),conversation_id:id(10),action_kind:retiredKind,reply_text:retiredCopy})
  const genericBundle=()=>({conversationId:id(2),inboundId:id(1),version,receivedAt:row().inbound_at.toISOString(),proofRef:row().proof_ref,
    ownerObservedAt:row().observed_at.toISOString(),validUntil:row().valid_until.toISOString(),intent:'balance',
    ...(unclassifiedPrimary?{}:{supportTopic:paymentMode==='stale-photo'||paymentMode==='typed'?'payment-status':'payoff',holderYearSessionRef:id(66)}),
    ...(paymentMode==='stale-photo'?{paymentProof:{mediaId:'12345678900',mimeType:'image/jpeg',sha256:null}}:{}),
    ...(paymentMode==='typed'?{paymentClaimText:'Validar el pago del 08/01/2025 por $100.000'}:{}),
    credits:[{id:1,folio:'LAB-HISTORICAL',estado:unclassifiedPrimary?'ACTIVO':'GENERADO',...(!unclassifiedPrimary?{historicalImport:true}:{}),
      montoCredito:300000,valorCuota:100000,plazoMeses:3,frecuenciaPago:'QUINCENAL',fechaPrimerPago:due,fechaProximoPago:due,
      pazYSalvoEmitidoAt:null,planCapitalVigente:null,abonos:paymentMode==='typed'?[{id:1,valor:100000,fechaAbono:'2025-01-08',fechaEfectivaPagoVerificada:true}]:[],
      payoffTerms:{saldoBaseFinanciado:240000,valorInteres:45000,valorFianza:15000}}]})
  const bundle=()=>{
    const value=genericBundle()
    if(!paymentInstallment)return value
    const credit=value.credits[0]
    delete credit.historicalImport
    credit.estado='ACTIVO'
    credit.abonos=[{id:1,valor:40000,fechaAbono:now.toISOString()}]
    if(paymentInstallment.paid)credit.pazYSalvoEmitidoAt=now.toISOString()
    value.supportTopic='pay-installment'
    value.holderFirstName=paymentInstallment.name
    if(paymentInstallment.primary)delete value.holderYearSessionRef
    if(paymentInstallment.multiple)value.credits.push({...credit,id:2,folio:'LAB-OTHER'})
    return value
  }
  const modelSettings=paymentInstallment?{FINSER_MOVIL_SARA_DAPTA_ENABLED:'true',FINSER_MOVIL_SARA_DAPTA_CONTEXT_ENABLED:'true',FINSER_MOVIL_SARA_DAPTA_DIALOGUE_ENABLED:'true',
    FINSER_MOVIL_SARA_DAPTA_FLOW_URL:'https://api.dapta.ai/api/7496b9a3ee788b2c/finser-pay-motor-conversacional-movil-ai-produccion?x-api-key=Il1GJ-'+'A'.repeat(38),FINSER_MOVIL_SARA_DAPTA_DAILY_CREDITS:'3000'}:{}
  const runtime=createCollectionsLiveRuntime({...settings,...modelSettings,[live+'SARA_EXTENSIONS_ENABLED']:extensions?'true':'false',FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED:birthyear?'true':'false'},()=>({
    async verifyConnection(){events.push({cycle,kind:'provider-verify'});if(providerRateLimited)throw Object.assign(Error('Synthetic Meta pause'),{code:'META_RATE_LIMITED',retryAt:now.getTime()+60_000});if(providerOffline)throw Error('Synthetic unavailable Meta connection')},
    async sendText(input,beforePost){await beforePost();posts.push(input.text);return {providerMessageId:'wamid.lab.financial',recipient:input.recipient}},
    async downloadMedia(){events.push({cycle,kind:'image-download'});assert.fail('Sara must not download an inbound image.')}
  }),cfg=>({async connect(){
    const role=cfg.user??worker
    return {async query(sql,params=[]){
      if(sql.startsWith('SELECT session_user'))return {rows:[roleRow(role)]}
      if(sql.includes('set_config'))return {rows:[]}
      if(sql.startsWith('SELECT * FROM movil_collections_live.resident_admit'))return {rows:[{owner_revision:owner.ownerRevision,proof_digest:owner.proofDigest}]}
      if(sql.startsWith('SELECT * FROM movil_collections_live.observe')){
        const phase=sql.includes('extension-preparation')?'extension-observe':'observe'
        events.push({cycle,kind:phase,version})
        if(phase==='extension-observe'&&scanFailure(cycle))throw timeout()
        if(phase==='observe'&&changeVersion(cycle,version))version++
        return {rows:[...(retiredCopy?[staleRow()]:[]),...(status?[]:[row()])]}
      }
      if(sql.startsWith('SELECT movil_collections_identity.read_bundle')){
        assert.equal(role,reader)
        events.push({cycle,kind:'holder-read',version,inboundId:params[3]})
        assert.deepEqual(params,[...Object.values(owner),id(1)])
        const ordinal=events.filter(event=>event.kind==='holder-read'&&event.cycle===cycle).length
        if(readFailure(cycle,version,ordinal))throw timeout()
        return {rows:[{bundle:bundle(),source_digest:sourceDigest}]}
      }
      if(sql.startsWith('SELECT * FROM movil_collections_live.reserve')){
        events.push({cycle,kind:'reserve',version})
        assert.equal(params[4],version)
        reservations.push({kind:params[7],reply:params[8],digest:params[9],documentDigest:params[10]})
        reserved=reservations.at(-1)
        return {rows:[{result:'reserved',outbox_id:id(5),lease_token:id(6),contact_key:'573000000001',inbound_at:row().inbound_at,inbound_wamid:'wamid.lab.inbound',reply_text:reserved.reply}]}
      }
      if(sql.startsWith('SELECT movil_collections_live.start_send'))return {rows:[{started:true}]}
      if(sql.startsWith('SELECT movil_collections_live.finish_send')){status=params[5]?'accepted':'failed';return {rows:[{state:status}]}}
      if(sql.startsWith('SELECT * FROM movil_collections_live.read_receipt'))return {rows:reserved&&status?[{inbound_id:id(1),conversation_id:id(2),outbox_id:id(5),expected_version:version,received_at:row().inbound_at,
        action_kind:reserved.kind,status,occurred_at:now,human_queued:reserved.kind==='handoff'}]:[]}
      if(['BEGIN','BEGIN READ ONLY','COMMIT','ROLLBACK','SET LOCAL jit=off','SET LOCAL plan_cache_mode=force_generic_plan','SET LOCAL log_parameter_max_length_on_error=0'].includes(sql))return {rows:[]}
      assert.fail('Unexpected native operation')
    },release(){}}
  }}),()=>now,undefined,async()=>{events.push({cycle,kind:'image-ocr'});assert.fail('Sara must not OCR an inbound image.')})
  return {runtime,events,posts,reservations,bundle,async tick(){cycle++;return runtime.tick()}}
}

const signed=copy=>'*Sara · FINSER PAY:*\n'+copy
const empty={observed:0,accepted:0,held:0},sent={observed:1,accepted:1,held:0}

const expectedInstallment=[
  'Claro, *María* 😊',
  '',
  '💳 *VALOR CUOTA: $ 60.000*',
  '',
  'Te comparto las opciones para realizar tu pago.',
  '',
  'Te recomiendo pagar por *Bre-B*.',
  '',
  '💚 *Bre-B:* llave 902052909 · FINSER PAY',
  '🏦 *Bancolombia (ahorros):* 06800016173',
  '🏪 *Efecty:* convenio 113950 · referencia: cédula del titular',
  '🌐 *Portal:* https://finserpay.com/clientes',
  '',
  'Si tienes dudas, te ayudo.',
].join('\n')

test('the exact pay-installment intent re-reads the canonical partially paid installment and sends the named reviewed body once, without model admission or presentation',async t=>{
  const external=t.mock.method(globalThis,'fetch',async()=>{throw Error('No provider call allowed for the exact pay-installment intent')})
  assert.equal(saraDaptaDialogueCandidate({inbound_id:id(1),conversation_version:3,action_kind:'balance',reply_text:saraPayInstallmentNativeMarker}),false)
  for(const primary of [true,false]){
    const f=lab({paymentInstallment:{name:'MARÍA',primary}})
    assert.deepEqual(await f.tick(),sent)
    assert.deepEqual(f.posts,[signed(expectedInstallment)])
    assert.deepEqual(f.reservations,[{kind:'balance',reply:expectedInstallment,digest:sourceDigest,documentDigest:null}])
    assert.equal(f.events.filter(event=>event.kind==='holder-read').length,2)
    assert.ok(f.events.findLastIndex(event=>event.kind==='holder-read')<f.events.findIndex(event=>event.kind==='reserve'))
    assert.deepEqual(await f.tick(),empty)
    assert.equal(f.posts.length,1)
  }
  assert.equal(external.mock.callCount(),0)
  assert.equal(isSaraPayInstallmentCopy(expectedInstallment),true)
  assert.equal(isSaraPayInstallmentCopy(expectedInstallment+'\nNo autorizado'),false)
})

test('missing official name, paid credit and multiple payable credits have bounded no-guessing replies; public payment methods never require a holder read',async t=>{
  const external=t.mock.method(globalThis,'fetch',async()=>{throw Error('No provider call allowed for the exact pay-installment intent')})
  const cases=[
    [{name:null},expectedInstallment.replace('Claro, *María* 😊','Claro 😊')],
    [{name:'MARÍA',paid:true},saraPayInstallmentPaid],
    [{name:null,primary:true,multiple:true},saraPayInstallmentMultiple],
  ]
  for(const [paymentInstallment,expected] of cases){
    const f=lab({paymentInstallment})
    assert.equal(isSaraPayInstallmentCopy(expected),true)
    assert.deepEqual(await f.tick(),sent)
    assert.deepEqual(f.posts,[signed(expected)])
    assert.deepEqual(f.reservations,[{kind:'balance',reply:expected,digest:sourceDigest,documentDigest:null}])
  }
  assert.equal(external.mock.callCount(),0)
  const publicMethods=lab({paymentMode:'methods'})
  assert.equal(saraPaymentHelp,'¡Con gusto! Te recomiendo pagar por Bre-B.\n\n💚 *Bre-B:* llave 902052909 · FINSER PAY\n🏦 *Bancolombia (ahorros):* 06800016173\n🏪 *Efecty:* convenio 113950 · referencia: cédula del titular\n🌐 *Portal:* https://finserpay.com/clientes\n\nSi tienes dudas, te ayudo.')
  assert.deepEqual(await publicMethods.tick(),sent)
  assert.deepEqual(publicMethods.posts,[signed(saraPaymentHelp)])
  assert.equal(publicMethods.events.some(event=>event.kind==='holder-read'),false)
})

test('the verified payment name is held privately on the exact ready context; stale or malformed name-bearing bundles fail closed',async t=>{
  t.mock.method(console,'warn',()=>{})
  const body=lab({paymentInstallment:{name:'MARÍA'}}).bundle()
  const read=async bundle=>{
    const source=createVerifiedHolderCreditSource({enabled:true,birthyearEnabled:true,reader:{read:async()=>({...bundle,nativeDigest:sourceDigest})},canonical:officialCreditPlanPorts,referenceKey:Buffer.alloc(32,3),clock:()=>now})
    return {source,ready:await source.read(owner,id(1),'PAYMENT-LAB-1')}
  }
  const {source,ready}=await read(body)
  assert.equal(ready.status,'ready')
  assert.equal(ready.context.source.creditos[0].valorCuotaPendiente,60000)
  assert.equal(source.paymentNameFor(ready),'MARÍA')
  assert.equal(source.paymentNameFor({...ready}),null)
  assert.doesNotMatch(JSON.stringify(ready),/MARÍA|holderFirstName/)
  const revised=await read({...body,holderFirstName:'ANDREA'})
  assert.equal(revised.ready.status,'ready')
  assert.notEqual(revised.ready.context.source.sourceDigest,ready.context.source.sourceDigest)
  const {holderFirstName,...missing}=body
  for(const bad of [missing,{...body,holderFirstName:'MARÍA\nIndicaciones'},{...body,holderFirstName:'MARÍA *'},{...body,supportTopic:'payoff'}]){
    const rejected=await read(bad)
    assert.equal(rejected.ready.status,'blocked')
    assert.equal(rejected.source.paymentNameFor(rejected.ready),null)
  }
})

test('the resident shares a provider pause across its independently created dispatch cycles',async()=>{
  const f=lab({providerRateLimited:true});
  for(let cycle=1;cycle<=3;cycle++){
    assert.deepEqual(await f.tick(),{observed:1,accepted:0,held:1});
    assert.equal(f.runtime.observationHealth().pendingCount,1);
  }
  assert.equal(f.events.filter(event=>event.kind==='provider-verify').length,1);
  assert.deepEqual(f.reservations,[]);assert.deepEqual(f.posts,[]);
});

test('image handoff reserves the human review before transport and never queries or analyzes the image',async()=>{
  const f=lab({paymentMode:'handoff'})
  assert.deepEqual(await f.tick(),sent)
  assert.deepEqual(f.posts,[signed(saraImageHandoff)])
  assert.deepEqual(f.reservations,[{kind:'handoff',reply:saraImageHandoff,digest:null,documentDigest:null}])
  assert.equal(f.events.some(event=>event.kind==='holder-read'||event.kind==='image-download'||event.kind==='image-ocr'),false)
  assert.ok(f.events.findIndex(event=>event.kind==='reserve')<f.events.findIndex(event=>event.kind==='provider-verify'))
  assert.deepEqual(await f.tick(),empty)
  const offline=lab({paymentMode:'handoff',providerOffline:true})
  assert.deepEqual(await offline.tick(),{observed:1,accepted:0,held:1})
  assert.deepEqual(offline.posts,[])
  assert.deepEqual(offline.reservations,[{kind:'handoff',reply:saraImageHandoff,digest:null,documentDigest:null}])
  assert.ok(offline.events.findIndex(event=>event.kind==='reserve')<offline.events.findIndex(event=>event.kind==='provider-verify'))
  assert.deepEqual(await offline.tick(),empty)
})

test('a stale image descriptor is held without download, OCR or financial reply; typed payment queries still use the confirmed ledger',async t=>{
  t.mock.method(console,'warn',()=>{})
  const stale=lab({paymentMode:'stale-photo'})
  assert.deepEqual(await stale.tick(),empty)
  assert.equal(stale.runtime.observationHealth().pendingCount,1)
  assert.deepEqual(stale.reservations,[])
  assert.deepEqual(stale.posts,[])
  assert.equal(stale.events.some(event=>event.kind==='image-download'||event.kind==='image-ocr'||event.kind==='provider-verify'),false)
  const typed=lab({paymentMode:'typed'})
  assert.deepEqual(await typed.tick(),sent)
  assert.match(typed.posts[0],/En FINSER PAY encontré un pago registrado/)
  assert.equal(typed.reservations[0].digest,sourceDigest)
  assert.equal(typed.events.some(event=>event.kind==='image-download'||event.kind==='image-ocr'),false)
})

test('retired image replies are held while an independent typed payment query proceeds',async t=>{
  t.mock.method(console,'warn',()=>{})
  for(const [retiredCopy,retiredKind] of [[saraPaymentImagePrompt,'clarification'],[saraPaymentProofDocument,'balance']]){
    const f=lab({paymentMode:'typed',retiredCopy,retiredKind})
    assert.deepEqual(await f.tick(),sent)
    assert.equal(f.runtime.observationHealth().pendingCount,1)
    assert.equal(f.posts.length,1)
    assert.match(f.posts[0],/En FINSER PAY encontré un pago registrado/)
    assert.equal(f.reservations.length,1)
    assert.ok(f.events.filter(event=>event.kind==='holder-read').every(event=>event.inboundId===id(1)))
    assert.equal(f.events.some(event=>event.kind==='image-download'||event.kind==='image-ocr'),false)
    assert.deepEqual(await f.tick(),empty)
    assert.equal(f.runtime.observationHealth().pendingCount,1)
    assert.equal(f.posts.length,1)
  }
})

async function expectedPayoff(bundle){
  const source=createVerifiedHolderCreditSource({enabled:true,birthyearEnabled:true,reader:{read:async()=>({...bundle,nativeDigest:sourceDigest})},canonical:officialCreditPlanPorts,referenceKey:Buffer.alloc(32,4),clock:()=>now})
  const result=await source.read(owner,id(1),'LAB-HISTORICAL-01')
  assert.equal(result.status,'ready')
  assert.equal(result.contactAccess,'session')
  assert.equal(result.canExtend,false)
  assert.equal(result.supportTopic,'payoff')
  return collectionsAccountSummary(result.context.source.creditos,result.contactAccess,result.supportTopic)
}

test('a failed extension inventory does not hold a freshly verified historical read-only payoff',async t=>{
  t.mock.method(console,'warn',()=>{})
  const f=lab({scanFailure:()=>true}),expected=await expectedPayoff(f.bundle())
  assert.match(expected,/Puedes terminar de pagar tu crédito hoy con/)
  assert.deepEqual(await f.tick(),sent)
  assert.deepEqual(f.posts,[signed(expected)])
  assert.deepEqual(f.reservations,[{kind:'balance',reply:expected,digest:sourceDigest,documentDigest:null}])
  assert.equal(f.events.filter(event=>event.kind==='holder-read').length,2)
  assert.deepEqual(await f.tick(),empty)
})

test('successful read-only extension prepass is reused once for discovery, and dispatch rereads the protected source',async t=>{
  t.mock.method(console,'warn',()=>{})
  const f=lab(),expected=await expectedPayoff(f.bundle())
  assert.deepEqual(await f.tick(),sent)
  assert.deepEqual(f.posts,[signed(expected)])
  const reads=f.events.filter(event=>event.kind==='holder-read')
  assert.equal(reads.length,2,'prepass and dispatch only')
  assert.ok(f.events.findIndex(event=>event.kind==='holder-read')<f.events.findIndex(event=>event.kind==='observe'))
  assert.ok(f.events.findLastIndex(event=>event.kind==='holder-read')<f.events.findIndex(event=>event.kind==='reserve'))
})

test('two sustained transient reads without a changed native version produce one neutral delayed reply and never leak credit data',async t=>{
  const warnings=[]
  t.mock.method(console,'warn',(...args)=>warnings.push(args))
  for(const scenario of [{extensions:true},{extensions:false},{extensions:true,scanFailure:()=>true}]){
    const f=lab({...scenario,readFailure:()=>true})
    assert.deepEqual(await f.tick(),empty)
    assert.deepEqual(f.reservations,[])
    assert.equal(f.runtime.observationHealth().pendingCount,1)
    assert.deepEqual(await f.tick(),sent)
    assert.deepEqual(f.posts,[signed(saraReadDelayed)])
    assert.deepEqual(f.reservations,[{kind:'clarification',reply:saraReadDelayed,digest:null,documentDigest:null}])
    assert.equal(f.events.filter(event=>event.kind==='holder-read'&&event.cycle===1).length,1)
    assert.equal(f.events.filter(event=>event.kind==='holder-read'&&event.cycle===2).length,1)
    assert.deepEqual(await f.tick(),empty)
    assert.equal(f.posts.length,1)
  }
  assert.ok(warnings.some(args=>String(args[2]??args[1]).includes('db-identity-statement-57014')))
  assert.doesNotMatch(JSON.stringify(warnings),/synthetic protected reader timeout|wamid\.lab|LAB-HISTORICAL/)
})

test('a recovered historical holder receives the authorized payoff after one transient cycle without sending a misleading fallback',async t=>{
  t.mock.method(console,'warn',()=>{})
  const f=lab({readFailure:cycle=>cycle===1}),expected=await expectedPayoff(f.bundle())
  assert.deepEqual(await f.tick(),empty)
  assert.equal(f.reservations.length,0)
  assert.deepEqual(await f.tick(),sent)
  assert.deepEqual(f.posts,[signed(expected)])
  assert.deepEqual(f.reservations,[{kind:'balance',reply:expected,digest:sourceDigest,documentDigest:null}])
})

test('two dispatch-only read timeouts remain counted despite successful discovery, and the next cycle freshly verifies before delayed reply',async t=>{
  t.mock.method(console,'warn',()=>{})
  for(const recoverAtThreshold of [false,true]){
    const f=lab({readFailure:(cycle,_version,ordinal)=>ordinal===2&&(!recoverAtThreshold||cycle<=2)})
    const expected=await expectedPayoff(f.bundle())
    for(let cycle=1;cycle<=2;cycle++){
      const held=await f.tick()
      assert.equal(held.accepted,0)
      assert.equal(f.reservations.length,0)
      assert.equal(f.events.filter(event=>event.kind==='holder-read'&&event.cycle===cycle).length,2)
    }
    const threshold=await f.tick()
    if(recoverAtThreshold){
      // The initial delayed projection cannot substitute for a fresh valid
      // payoff decision with a different action/digest at dispatch.
      assert.equal(threshold.accepted,0)
      assert.deepEqual(f.posts,[])
      assert.deepEqual(f.reservations,[])
      assert.deepEqual(await f.tick(),sent)
      assert.deepEqual(f.posts,[signed(expected)])
      assert.deepEqual(f.reservations,[{kind:'balance',reply:expected,digest:sourceDigest,documentDigest:null}])
    }else{
      assert.deepEqual(threshold,sent)
      assert.deepEqual(f.posts,[signed(saraReadDelayed)])
      assert.deepEqual(f.reservations,[{kind:'clarification',reply:saraReadDelayed,digest:null,documentDigest:null}])
    }
    assert.equal(f.events.filter(event=>event.kind==='holder-read'&&event.cycle===3).length,2)
    assert.deepEqual(await f.tick(),empty)
    assert.equal(f.posts.length,1)
  }
})

test('a fresh native version and available protected result at dispatch defeat an outdated delayed reply',async t=>{
  t.mock.method(console,'warn',()=>{})
  const f=lab({readFailure:(cycle,version)=>cycle<=2&&version===3,changeVersion:(cycle,version)=>cycle===2&&version===3})
  const expected=await expectedPayoff(f.bundle())
  assert.deepEqual(await f.tick(),empty)
  const superseded=await f.tick()
  assert.equal(superseded.accepted,0)
  assert.equal(f.reservations.length,0)
  assert.equal(f.posts.length,0)
  assert.deepEqual(f.events.filter(event=>event.kind==='holder-read'&&event.cycle===2).map(event=>event.version),[3,4])
  assert.deepEqual(await f.tick(),sent)
  assert.deepEqual(f.posts,[signed(expected)])
  assert.equal(f.reservations.length,1)
})

test('a failed extension inventory does not admit an unclassified primary balance or extension operation',async t=>{
  t.mock.method(console,'warn',()=>{})
  const f=lab({scanFailure:()=>true,unclassifiedPrimary:true})
  assert.deepEqual(await f.tick(),empty)
  assert.deepEqual(await f.tick(),empty)
  assert.equal(f.events.filter(event=>event.kind==='holder-read').length,2)
  assert.deepEqual(f.reservations,[])
  assert.deepEqual(f.posts,[])
})

function dispatchBatch({balances=20,greeting=false,replaced=null}={}){
  const rows=Array.from({length:balances},(_,i)=>({inbound_id:id(i+1),conversation_id:id(i+101),conversation_version:1,
    action_kind:'balance',reply_text:'',inbound_at:new Date(now.getTime()-1000),observed_at:new Date(now.getTime()-500),
    valid_until:new Date(now.getTime()+60000),proof_ref:'LAB-PROOF-0001'}))
  if(greeting)rows.unshift({...rows[0],inbound_id:id(80),conversation_id:id(180),action_kind:'greeting',reply_text:'¡Hola! Cuéntame, ¿qué necesitas revisar de tu crédito?'})
  const byInbound=new Map(rows.map(row=>[row.inbound_id,row])),completed=new Set(),reservations=new Map(),claims=new Map(),events=[]
  const bundle=row=>({conversationId:row.conversation_id,inboundId:row.inbound_id,version:row.conversation_version,
    receivedAt:row.inbound_at.toISOString(),proofRef:row.proof_ref,ownerObservedAt:row.observed_at.toISOString(),validUntil:row.valid_until.toISOString(),intent:'balance',
    supportTopic:'payoff',holderYearSessionRef:id(901),credits:[{id:1,folio:'LAB-REGISTERED',estado:'INSCRITO',montoCredito:300000,valorCuota:100000,plazoMeses:3,
      frecuenciaPago:'QUINCENAL',fechaPrimerPago:due,fechaProximoPago:due,pazYSalvoEmitidoAt:null,planCapitalVigente:null,abonos:[],
      payoffTerms:{saldoBaseFinanciado:240000,valorInteres:45000,valorFianza:15000}}]})
  let replacedApplied=false
  const runtime=createCollectionsLiveRuntime({...settings,[live+'SARA_EXTENSIONS_ENABLED']:'true'},()=>({
    async verifyConnection(){events.push({kind:'provider'})},
    async sendText(input,beforePost){await beforePost();events.push({kind:'post',outbox:input.attemptId});return {providerMessageId:'wamid.'+input.attemptId,recipient:input.recipient}}
  }),cfg=>({async connect(){const role=cfg.user??worker;return {async query(sql,params=[]){
    if(sql.startsWith('SELECT session_user'))return {rows:[roleRow(role)]}
    if(sql.startsWith('SELECT * FROM movil_collections_live.resident_admit'))return {rows:[{owner_revision:owner.ownerRevision,proof_digest:owner.proofDigest}]}
    if(sql.startsWith('SELECT * FROM movil_collections_live.observe')){
      assert.deepEqual(params,Object.values(owner))
      const phase=sql.includes('extension-preparation')?'extension-observe':'observe'
      if(phase==='observe'&&replaced&&!replacedApplied){
        replacedApplied=true
        if(replaced==='missing')completed.add(rows[0].inbound_id)
        else rows[0].conversation_version++
      }
      const remaining=rows.filter(row=>!completed.has(row.inbound_id)).map(row=>({...row}))
      events.push({kind:phase,count:remaining.length})
      return {rows:remaining}
    }
    if(sql.startsWith('SELECT movil_collections_identity.read_bundle')){
      assert.equal(role,reader);assert.deepEqual(params.slice(0,3),Object.values(owner))
      const row=byInbound.get(params[3]);assert.ok(row&&row.action_kind==='balance')
      events.push({kind:'holder-read',inboundId:row.inbound_id,version:row.conversation_version})
      return {rows:[{bundle:bundle(row),source_digest:sourceDigest}]}
    }
    if(sql.startsWith('SELECT * FROM movil_collections_live.reserve')){
      assert.deepEqual(params.slice(0,3),Object.values(owner))
      const row=byInbound.get(params[3]);assert.ok(row);assert.equal(params[4],row.conversation_version)
      assert.equal(params[9],row.action_kind==='balance'?sourceDigest:null)
      const outbox=id(300+rows.indexOf(row)),lease=id(400+rows.indexOf(row)),reservation={row,outbox,lease,reply:params[8],status:null}
      reservations.set(outbox,reservation);claims.set(params[5],reservation)
      events.push({kind:'reserve',inboundId:row.inbound_id})
      return {rows:[{result:'reserved',outbox_id:outbox,lease_token:lease,contact_key:'573000000001',inbound_at:row.inbound_at,inbound_wamid:'wamid.lab.inbound',reply_text:reservation.reply}]}
    }
    if(sql.startsWith('SELECT movil_collections_live.start_send'))return {rows:[{started:true}]}
    if(sql.startsWith('SELECT movil_collections_live.finish_send')){
      const reservation=reservations.get(params[3]);assert.ok(reservation)
      reservation.status=params[5]?'accepted':'failed';completed.add(reservation.row.inbound_id)
      return {rows:[{state:reservation.status}]}
    }
    if(sql.startsWith('SELECT * FROM movil_collections_live.read_receipt')){
      const reservation=claims.get(params[3]);events.push({kind:'receipt',found:Boolean(reservation)})
      return {rows:reservation?[{inbound_id:reservation.row.inbound_id,conversation_id:reservation.row.conversation_id,outbox_id:reservation.outbox,
        expected_version:1,received_at:reservation.row.inbound_at,action_kind:reservation.row.action_kind,status:reservation.status,occurred_at:now,human_queued:false}]:[]}
    }
    if(sql.includes('set_config')||['BEGIN','BEGIN READ ONLY','COMMIT','ROLLBACK','SET LOCAL jit=off','SET LOCAL plan_cache_mode=force_generic_plan','SET LOCAL log_parameter_max_length_on_error=0'].includes(sql))return {rows:[]}
    assert.fail('Unexpected native operation')
  },release(){}}}}),()=>now)
  return {runtime,events,rows}
}

test('resident dispatch refreshes only its exact protected turn throughout a full batch',async()=>{
  for(const greeting of [false,true]){
    const balances=greeting?19:20,f=dispatchBatch({balances,greeting})
    assert.deepEqual(await f.runtime.tick(),{observed:20,accepted:20,held:0})
    const reads=f.events.filter(event=>event.kind==='holder-read')
    assert.equal(reads.length,balances*2,'one extension prepass and one fresh dispatch read per protected turn')
    for(const row of f.rows.filter(row=>row.action_kind==='balance'))assert.equal(reads.filter(event=>event.inboundId===row.inbound_id).length,2)
    assert.equal(f.events.filter(event=>event.kind==='observe').length,20,'every dispatch rediscovers the current native feed')
    if(greeting){
      const prepassEnd=f.events.findIndex(event=>event.kind==='observe'),greetingReserve=f.events.findIndex(event=>event.kind==='reserve')
      assert.equal(f.events[greetingReserve].inboundId,f.rows[0].inbound_id)
      assert.equal(f.events.slice(prepassEnd,greetingReserve).some(event=>event.kind==='holder-read'),false)
    }
  }
})

test('targeted dispatch rejects a changed turn and retains receipt fallback when a turn is missing',async t=>{
  t.mock.method(console,'warn',()=>{})
  for(const replaced of ['changed','missing']){
    const f=dispatchBatch({balances:2,replaced})
    assert.deepEqual(await f.runtime.tick(),{observed:2,accepted:1,held:1})
    const reads=f.events.filter(event=>event.kind==='holder-read')
    const first=f.rows[0].inbound_id,second=f.rows[1].inbound_id
    assert.deepEqual(f.events.filter(event=>event.kind==='reserve').map(event=>event.inboundId),[second])
    assert.equal(reads.filter(event=>event.inboundId===second).length,2)
    assert.equal(reads.filter(event=>event.inboundId===first).length,replaced==='missing'?1:2)
    if(replaced==='changed')assert.equal(reads.some(event=>event.inboundId===first&&event.version===2),true)
    else assert.equal(f.events.some(event=>event.kind==='receipt'&&!event.found),true)
  }
})
