import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import path from 'node:path'
import {X509Certificate} from 'node:crypto'
import {createJiti} from 'jiti'

const root=fileURLToPath(new URL('..',import.meta.url))
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}})
const {createCollectionsLiveRuntime}=await jiti.import('../lib/integraciones/movil-ai/collections-live/runtime.ts')
const {createCollectionsLiveExecutor}=await jiti.import('../lib/integraciones/movil-ai/collections-live/executor.ts')
const {createSaraDaptaContextModel,saraDaptaContextCopies}=await jiti.import('../lib/integraciones/movil-ai/collections-live/sara-dapta-context-model.ts')
const {saraPaymentHelp,saraPayoffGuidance,saraGreetingDocument,saraMenuDocument}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts')
const pem=readFileSync(new URL('../scripts/movil-ai-mfin/tls-ca-root-fixture.pem',import.meta.url),'utf8')
const ca=new X509Certificate(pem),date=new Date(Date.parse(ca.validFrom)+10_000)
const owner={scopeRef:'MCOL-S-'+'1'.repeat(32),ownerRevision:'OWNER-0001',proofDigest:'a'.repeat(64)}
const uuid=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const flowKey='Il1GJ-'+'A'.repeat(38),endpoint='https://api.dapta.ai/api/7496b9a3ee788b2c/finser-pay-motor-conversacional-movil-ai-produccion'
const prefix='FINSER_MOVIL_COLLECTIONS_LIVE_'
const baseline='Claro, con gusto te ayudo. ¿Quieres consultar tu crédito o revisar algún pago?'
const row=(n,kind='clarification',reply=baseline)=>({inbound_id:uuid(n),conversation_id:uuid(n+20),conversation_version:1,action_kind:kind,reply_text:reply,
  inbound_at:new Date(date.getTime()-1000),observed_at:new Date(date.getTime()-500),valid_until:new Date(date.getTime()+60000),proof_ref:'LAB-PROOF'})
const roleCheck={login:'movil_collections_live_worker',role:'movil_collections_live_worker',encrypted:true,restricted:true,no_memberships:true,no_tables:true,no_schema_create:true,no_other_definers:true}
const config={[prefix+'ENABLED']:'true',[prefix+'RESIDENT_ENABLED']:'true',[prefix+'DISPATCHER']:'finser-resident',[prefix+'PUBLIC_ONLY']:'true',[prefix+'SCOPE_REF']:owner.scopeRef,[prefix+'PG_ROLE']:'movil_collections_live_worker',
  [prefix+'DATABASE_URL']:`postgresql://movil_collections_live_worker:${Buffer.alloc(32,5).toString('base64url')}@postgres.railway.internal/railway`,
  [prefix+'PG_CA_PEM']:pem,[prefix+'PG_CA_SHA256']:ca.fingerprint256,[prefix+'REQUEST_KEY_ID']:'context-request-fixture',[prefix+'REQUEST_KEY_HEX']:Buffer.alloc(32,1).toString('hex'),[prefix+'RESPONSE_KEY_ID']:'context-response-fixture',[prefix+'RESPONSE_KEY_HEX']:Buffer.alloc(32,2).toString('hex'),[prefix+'REFERENCE_KEY_HEX']:Buffer.alloc(32,3).toString('hex'),
  WHATSAPP_ATTENTION_PHONE_NUMBER_ID:'1162059967000416',WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:'2148284059050848',FINSER_MOVIL_SARA_DAPTA_ENABLED:'true',FINSER_MOVIL_SARA_DAPTA_CONTEXT_ENABLED:'true',FINSER_MOVIL_SARA_DAPTA_FLOW_URL:`${endpoint}?x-api-key=${flowKey}`,FINSER_MOVIL_SARA_DAPTA_DAILY_CREDITS:'500'}

const jsonReply=(intent,reply=null)=>new Response(JSON.stringify({result:{version:1,intent,reply}}),{headers:{'content-type':'application/json'}})
async function until(condition){
  for(let n=0;n<100;n++){if(condition()){await new Promise(resolve=>setImmediate(resolve));return}await new Promise(resolve=>setImmediate(resolve))}
  assert.fail('Background context attempt did not reach the expected phase')
}

test('pending context calls never delay or replace native identity requests and public payment instructions',async t=>{
  const diagnostics=[]
  t.mock.method(console,'info',(...args)=>diagnostics.push(args))
  const rows=[row(1),row(2),row(3),row(4,'payment-help',saraPaymentHelp)]
  const contexts={
    [uuid(1)]:[{role:'user',text:'quiero saber cuanto debo'},{role:'assistant',text:'cuentame que necesitas revisar'},{role:'user',text:'entonces como podemos cancelar la deuda pendiente'}],
    [uuid(2)]:[{role:'user',text:'quiero ayuda'},{role:'user',text:'necesito hablar con una persona'}],
    [uuid(3)]:[{role:'user',text:'que hacemos ahora'}],
  }
  const admitted=new Map(),selected=new Map(),outbox=new Map(),accepted=new Set(),calls=[],settled=[],posts=[],sqlEvents=[]
  let concurrent=0,maxConcurrent=0
  const fakeFetch=t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.equal(url,endpoint);assert.equal(init.headers['x-api-key'],flowKey)
    const payload=JSON.parse(JSON.parse(init.body).payload)
    assert.equal(payload.version,1);assert.equal(payload.actor,'sara')
    const inbound=Object.keys(contexts).find(key=>JSON.stringify(contexts[key])===JSON.stringify(payload.messages))
    assert.ok(inbound,'provider received only the projected context')
    concurrent++;maxConcurrent=Math.max(maxConcurrent,concurrent)
    return new Promise(resolve=>calls.push({inbound,complete:(value)=>{concurrent--;resolve(value)}}))
  })
  const current=(id)=>({...rows.find(item=>item.inbound_id===id),...selected.get(id)})
  const provider={async verifyConnection(){},async sendText(input,beforePost){await beforePost();posts.push(input.text);return {providerMessageId:'wamid.context-test',recipient:input.recipient}}}
  const identity='FINSER_MOVIL_COLLECTIONS_IDENTITY_',reader='movil_collections_identity_reader'
  const settings={...config,[prefix+'PUBLIC_ONLY']:'false',[prefix+'FINANCIAL_ENABLED']:'true',FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED:'true',
    [identity+'ENABLED']:'true',[identity+'APPROVED']:'true',[identity+'PG_ROLE']:reader,[identity+'SCOPE_REF']:owner.scopeRef,
    [identity+'DATABASE_URL']:config[prefix+'DATABASE_URL'].replace(roleCheck.login,reader),
    [identity+'PG_CA_PEM']:pem,[identity+'PG_CA_SHA256']:ca.fingerprint256}
  const runtime=createCollectionsLiveRuntime(settings,()=>provider,options=>({async connect(){
    assert.notEqual(options.user,reader,'a document prompt cannot request a financial read')
    return {async query(sql,params=[]){
    if(sql.startsWith('SELECT session_user'))return {rows:[roleCheck]}
    if(sql.includes('set_config')){sqlEvents.push(sql);return {rows:[]}}
    if(sql.startsWith('SELECT * FROM movil_collections_live.resident_admit'))return {rows:[{owner_revision:owner.ownerRevision,proof_digest:owner.proofDigest}]}
    if(sql.startsWith('SELECT * FROM movil_collections_live.observe'))return {rows:rows.filter(item=>!accepted.has(item.inbound_id)).map(item=>current(item.inbound_id))}
    if(sql.startsWith('SELECT * FROM movil_collections_live.sara_dapta_context_admit')){
      const inbound=params[3],reservation=uuid(Number(inbound.slice(-2))+40)
      assert.deepEqual(params,[...Object.values(owner),inbound,1,500]);assert.ok(contexts[inbound]);assert.ok(!admitted.has(inbound))
      admitted.set(inbound,reservation);return {rows:[{reservation_ref:reservation,messages:contexts[inbound]}]}
    }
    if(sql.startsWith('SELECT movil_collections_live.sara_dapta_context_settle')){
      const [reservation,intent,reply]=params.slice(3),inbound=[...admitted].find(([,value])=>value===reservation)?.[0]
      assert.ok(inbound);settled.push({inbound,intent,reply})
      if(intent==='payoff')selected.set(inbound,{action_kind:'request-document',reply_text:saraPayoffGuidance.request})
      else if(intent==='human')selected.set(inbound,{action_kind:'clarification',reply_text:saraDaptaContextCopies.human})
      return {rows:[{chosen:intent!==null}]}
    }
    if(sql.startsWith('SELECT * FROM movil_collections_live.reserve')){
      const inbound=params[3],native=current(inbound),oid=uuid(Number(inbound.slice(-2))+60)
      assert.equal(params[7],native.action_kind);assert.equal(params[8],native.reply_text);assert.ok(!outbox.has(oid))
      outbox.set(oid,{native,claim:params[5],actionDigest:params[6],started:false,status:null})
      return {rows:[{result:'reserved',outbox_id:oid,lease_token:uuid(100),contact_key:'573000000000',inbound_at:native.inbound_at,inbound_wamid:'wamid.demo',reply_text:native.reply_text}]}
    }
    if(sql.startsWith('SELECT movil_collections_live.start_send')){const item=outbox.get(params[3]);assert.ok(item&&!item.started);item.started=true;return {rows:[{started:true}]}}
    if(sql.startsWith('SELECT movil_collections_live.finish_send')){const item=outbox.get(params[3]);assert.ok(item.started);item.status='accepted';accepted.add(item.native.inbound_id);return {rows:[{state:'accepted'}]}}
    if(sql.startsWith('SELECT * FROM movil_collections_live.read_receipt')){
      const entry=[...outbox].find(([,item])=>item.claim===params[3]&&item.actionDigest===params[4]);assert.ok(entry);const [oid,item]=entry
      return {rows:[{inbound_id:item.native.inbound_id,conversation_id:item.native.conversation_id,outbox_id:oid,expected_version:item.native.conversation_version,received_at:item.native.inbound_at,action_kind:item.native.action_kind,status:item.status,occurred_at:date,human_queued:false}]}
    }
    if(['BEGIN','BEGIN READ ONLY','COMMIT','ROLLBACK','SET LOCAL jit=off','SET LOCAL plan_cache_mode=force_generic_plan','SET LOCAL log_parameter_max_length_on_error=0'].includes(sql))return {rows:[]}
    assert.fail('Unexpected SQL')
  },release(){}}}}),()=>date)
  try{
    // The first tick must return even though both provider calls are unresolved.
    assert.deepEqual(await runtime.tick(),{observed:1,accepted:1,held:0})
    await until(()=>calls.length===2)
    assert.deepEqual(posts,['*Sara · FINSER PAY:*\n'+saraPaymentHelp]);assert.equal(maxConcurrent,2)
    assert.deepEqual(calls.map(item=>item.inbound).sort(),[uuid(1),uuid(2)])
    // Two consecutive turns of one conversation are classified in SQL.
    // Even with both model slots occupied the prompts can be sent immediately.
    const prompts=[saraGreetingDocument,saraMenuDocument]
    for(const [i,copy] of prompts.entries()){
      const inbound={...row(5+i,'request-document',copy),conversation_id:uuid(25),conversation_version:i+1}
      rows.push(inbound)
      assert.deepEqual(await runtime.tick(),{observed:1,accepted:1,held:0})
      assert.equal(posts.at(-1),'*Sara · FINSER PAY:*\n'+copy)
      assert.equal(admitted.has(inbound.inbound_id),false)
      assert.equal(concurrent,2)
    }
    calls.find(item=>item.inbound===uuid(1)).complete(jsonReply('payoff'))
    calls.find(item=>item.inbound===uuid(2)).complete(jsonReply('human'))
    await until(()=>settled.length===2)
    assert.deepEqual(await runtime.tick(),{observed:2,accepted:2,held:0})
    await until(()=>calls.length===3)
    assert.equal(calls[2].inbound,uuid(3));assert.equal(maxConcurrent,2)
    assert.deepEqual(posts,[saraPaymentHelp,...prompts,saraPayoffGuidance.request,saraDaptaContextCopies.human].map(body=>'*Sara · FINSER PAY:*\n'+body))
    calls[2].complete(new Response(null,{status:503}))
    await until(()=>settled.length===3)
    assert.deepEqual(await runtime.tick(),{observed:1,accepted:1,held:0})
    assert.equal(posts.at(-1),'*Sara · FINSER PAY:*\n'+baseline)
    assert.deepEqual(await runtime.tick(),{observed:0,accepted:0,held:0})
    assert.equal(calls.length,3);assert.equal(settled.find(item=>item.inbound===uuid(3)).intent,null)
    assert.ok(sqlEvents.some(sql=>sql.includes('finser.sara_context_mode')))
    const stages=diagnostics.map(([label,stage,...extra])=>{
      assert.equal(label,'[collections-resident] dapta-context')
      assert.equal(extra.length,0)
      return stage
    })
    for(const stage of ['configured','candidate-queued','admitted','provider-request','settled','provider-unavailable','settlement-declined'])assert.ok(stages.includes(stage),stage)
    assert.equal(new Set(stages).size,stages.length,'diagnostics are throttled by fixed stage')
  }finally{
    for(const pending of calls)if(concurrent>0)pending.complete(new Response(null,{status:503}))
    fakeFetch.mock.restore()
  }
})

test('admission-empty, malformed projection and model rejection have only fixed stage diagnostics and preserve the fallback',async()=>{
  for(const scenario of ['empty','invalid','bad-projection','provider-error','bad-proposal','declined','accepted']){
    const stages=[],sealed=[]
    let requests=0
    const model=createSaraDaptaContextModel({enabled:true,flowUrl:config.FINSER_MOVIL_SARA_DAPTA_FLOW_URL,dailyCredits:500,
      report(stage){stages.push(stage);if(scenario==='accepted'&&stage==='provider-request')throw Error('diagnostic unavailable')},
      async query(kind,sql,params){
        if(kind==='dapta-context-admit'){
          if(scenario==='empty')return []
          if(scenario==='invalid')return [{unexpected:'fixture'}]
          const messages=[{role:'user',text:scenario==='bad-projection'?'private fixture 12345':'omitido pago'}]
          return [{reservation_ref:uuid(50),messages}]
        }
        sealed.push(params.slice(3))
        return [{chosen:scenario==='accepted'}]
      },
      async fetchImpl(){
        requests++
        if(scenario==='provider-error')return new Response(null,{status:503})
        if(scenario==='bad-proposal')return jsonReply('payment-methods','unexpected reply')
        return jsonReply('payment-methods')
      }})
    assert.ok(model)
    assert.equal(await model.prepare(owner,row(1)),scenario==='accepted')
    const expected={
      empty:['admission-empty'],
      invalid:['admission-invalid'],
      'bad-projection':['admitted','projection-invalid','settlement-declined'],
      'provider-error':['admitted','provider-request','provider-unavailable','settlement-declined'],
      'bad-proposal':['admitted','provider-request','proposal-invalid','settlement-declined'],
      declined:['admitted','provider-request','settlement-declined'],
      accepted:['admitted','provider-request','settled'],
    }
    assert.deepEqual(stages,expected[scenario])
    assert.equal(requests,['empty','invalid','bad-projection'].includes(scenario)?0:1)
    if(scenario==='empty'||scenario==='invalid')assert.equal(sealed.length,0)
    else assert.deepEqual(sealed,[[uuid(50),scenario==='accepted'||scenario==='declined'?'payment-methods':null,null]])
  }
})

test('resident distinguishes its actual enabled configuration from a valid provider-only probe',async t=>{
  const diagnostics=[]
  t.mock.method(console,'info',(...args)=>diagnostics.push(args))
  t.mock.method(console,'warn',()=>{})
  const cases=[
    ['configured',{}],
    ['configuration-disabled',{FINSER_MOVIL_SARA_DAPTA_CONTEXT_ENABLED:'false'}],
    ['provider-gate-conflict',{FINSER_MOVIL_SARA_MODEL_ENABLED:'true'}],
    ['configuration-budget-invalid',{FINSER_MOVIL_SARA_DAPTA_DAILY_CREDITS:undefined}],
    ['configuration-unavailable',{FINSER_MOVIL_SARA_DAPTA_FLOW_URL:' '+config.FINSER_MOVIL_SARA_DAPTA_FLOW_URL}],
  ]
  for(const [stage,override] of cases){
    diagnostics.length=0
    const runtime=createCollectionsLiveRuntime({...config,...override},()=>({}),()=>({async connect(){return{
      async query(sql){return {rows:sql.startsWith('SELECT session_user')?[roleCheck]:[]}},release(){},
    }}}),()=>date)
    assert.deepEqual(await runtime.tick(),{observed:0,accepted:0,held:1})
    assert.deepEqual(diagnostics,[['[collections-resident] dapta-context',stage]])
  }
})

test('context-only clarification copies are rejected with the contextual gate off',async()=>{
  for(const copy of Object.values(saraDaptaContextCopies))for(const enabled of [false,true]){
    const candidate={...row(1),reply_text:copy}
    const executor=createCollectionsLiveExecutor({enabled:true,daptaEnabled:true,daptaContextEnabled:enabled,source:{observe:async()=>[candidate]},provider:{},referenceKey:Buffer.alloc(32,3),clock:()=>date})
    const result=await executor.observe(owner)
    assert.equal(result.status,enabled?'observed':'blocked')
    if(enabled)assert.equal(result.turns[0].decision.message,copy)
  }
})

test('every SQL contextual guidance copy is accepted as its exact authoritative public action',async()=>{
  const {saraContextGuidance}=await import('../scripts/movil-ai-mfin/sara-dapta-context.mjs')
  const actions={
    'credit-summary':'request-document',payoff:'request-document','payment-methods':'payment-help',
    extension:'clarification',receipt:'clarification',human:'clarification',sales:'clarification',
  }
  assert.deepEqual(Object.keys(saraContextGuidance).sort(),Object.keys(actions).sort())
  for(const [intent,action] of Object.entries(actions)){
    const copy=saraContextGuidance[intent]
    const executor=createCollectionsLiveExecutor({enabled:true,daptaEnabled:true,daptaContextEnabled:true,
      source:{observe:async()=>[row(1,action,copy)]},provider:{},referenceKey:Buffer.alloc(32,3),clock:()=>date})
    const result=await executor.observe(owner)
    assert.equal(result.status,'observed',intent)
    assert.equal(result.turns[0].decision.message,copy)
    const expected=action==='request-document'?'request-document':action==='payment-help'?'show-payment-instructions':'public-clarification'
    assert.equal(result.turns[0].decision.type,expected)
  }
})
