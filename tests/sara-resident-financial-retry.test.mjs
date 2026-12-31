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
const {saraReadDelayed,saraImageHandoff,saraPaymentImagePrompt,saraPaymentProofDocument}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts')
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

function lab({extensions=true,scanFailure=()=>false,readFailure=()=>false,changeVersion=()=>false,unclassifiedPrimary=false,birthyear=true,paymentMode=null,providerOffline=false,retiredCopy=null,retiredKind='clarification'}={}){
  let cycle=0,version=3,status=null,reserved=null
  const events=[],posts=[],reservations=[]
  const row=()=>({inbound_id:id(1),conversation_id:id(2),conversation_version:version,action_kind:paymentMode==='handoff'?'handoff':'balance',reply_text:paymentMode==='handoff'?saraImageHandoff:'',
    inbound_at:new Date(now.getTime()-1000),observed_at:new Date(now.getTime()-500),valid_until:new Date(now.getTime()+60000),proof_ref:'LAB-PROOF-0001'})
  const staleRow=()=>({...row(),inbound_id:id(9),conversation_id:id(10),action_kind:retiredKind,reply_text:retiredCopy})
  const bundle=()=>({conversationId:id(2),inboundId:id(1),version,receivedAt:row().inbound_at.toISOString(),proofRef:row().proof_ref,
    ownerObservedAt:row().observed_at.toISOString(),validUntil:row().valid_until.toISOString(),intent:'balance',
    ...(unclassifiedPrimary?{}:{supportTopic:paymentMode==='stale-photo'||paymentMode==='typed'?'payment-status':'payoff',holderYearSessionRef:id(66)}),
    ...(paymentMode==='stale-photo'?{paymentProof:{mediaId:'12345678900',mimeType:'image/jpeg',sha256:null}}:{}),
    ...(paymentMode==='typed'?{paymentClaimText:'Validar el pago del 08/01/2025 por $100.000'}:{}),
    credits:[{id:1,folio:'LAB-HISTORICAL',estado:unclassifiedPrimary?'ACTIVO':'GENERADO',...(!unclassifiedPrimary?{historicalImport:true}:{}),
      montoCredito:300000,valorCuota:100000,plazoMeses:3,frecuenciaPago:'QUINCENAL',fechaPrimerPago:due,fechaProximoPago:due,
      pazYSalvoEmitidoAt:null,planCapitalVigente:null,abonos:paymentMode==='typed'?[{id:1,valor:100000,fechaAbono:'2025-01-08',fechaEfectivaPagoVerificada:true}]:[],
      payoffTerms:{saldoBaseFinanciado:240000,valorInteres:45000,valorFianza:15000}}]})
  const runtime=createCollectionsLiveRuntime({...settings,[live+'SARA_EXTENSIONS_ENABLED']:extensions?'true':'false',FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED:birthyear?'true':'false'},()=>({
    async verifyConnection(){events.push({cycle,kind:'provider-verify'});if(providerOffline)throw Error('Synthetic unavailable Meta connection')},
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
