import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {fileURLToPath} from 'node:url'
import path from 'node:path'
import {X509Certificate} from 'node:crypto'
import {createJiti} from 'jiti'

const root=fileURLToPath(new URL('..',import.meta.url))
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}})
const {createSaraDaptaModel,saraDaptaSocialReply,sofiaDaptaSalesReply}=await jiti.import('../lib/integraciones/movil-ai/collections-live/sara-dapta-model.ts')
const {createCollectionsLiveExecutor}=await jiti.import('../lib/integraciones/movil-ai/collections-live/executor.ts')
const {createCollectionsLiveRuntime}=await jiti.import('../lib/integraciones/movil-ai/collections-live/runtime.ts')
const catalog=JSON.parse(readFileSync(new URL('../lib/integraciones/movil-ai/collections-live/sara-economic-copy.json',import.meta.url),'utf8'))
const sofiaCopy=JSON.parse(readFileSync(new URL('../lib/integraciones/movil-ai/collections-live/sofia-commercial-copy.json',import.meta.url),'utf8'))
const owner={scopeRef:'MCOL-S-'+'1'.repeat(32),ownerRevision:'OWNER-0001',proofDigest:'a'.repeat(64)}
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const entry=catalog.find(item=>item.descriptor==='morning_wellness')
const now=new Date('2026-12-29T12:00:00.000Z')
const native={inbound_id:id(1),conversation_id:id(2),conversation_version:1,action_kind:'greeting',reply_text:entry.baselines[0],
  inbound_at:new Date(now.getTime()-1000),observed_at:new Date(now.getTime()-500),valid_until:new Date(now.getTime()+60000),proof_ref:'LAB-PROOF'}
const reservation=id(3),reply='¡Hola! Con gusto te ayudo. ¿Qué necesitas?'
const intro='¡Hola! Qué gusto saludarte hoy.'
const endpoint='https://api.dapta.ai/api/7496b9a3ee788b2c/finser-pay-motor-conversacional-movil-ai-produccion',flowKey='Il1GJ-'+'A'.repeat(38),flowUrl=`${endpoint}?x-api-key=${flowKey}`
const projected=(intent='greeting',text=reply)=>({result:{version:1,intent,reply:text}})
const response=value=>new Response(JSON.stringify(value),{headers:{'content-type':'application/json'}})

test('typed descriptor uses the proven HTTP wrapper, reserves once and settles the actual public reply',async t=>{
  let admitted=false,calls=0,settled=null
  const server=createServer(async(incoming,outgoing)=>{
    const chunks=[];for await(const piece of incoming)chunks.push(piece)
    assert.equal(incoming.method,'POST');assert.equal(incoming.url,'/flow');assert.equal(incoming.headers['content-type'],'application/json')
    assert.equal(incoming.headers['x-api-key'],flowKey)
    const body=JSON.parse(Buffer.concat(chunks).toString())
    assert.deepEqual(Object.keys(body),['payload'])
    assert.deepEqual(JSON.parse(body.payload),{version:1,actor:'sara',messages:[{role:'user',text:'Buenos días, ¿cómo estás?'}]})
    outgoing.writeHead(200,{'content-type':'application/json'});outgoing.end(JSON.stringify(projected()))
  })
  server.listen(0,'127.0.0.1');await once(server,'listening')
  t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve))})
  const model=createSaraDaptaModel({enabled:true,flowUrl,dailyCredits:500,query:async(operation,sql,params)=>{
    assert.deepEqual(params.slice(0,3),Object.values(owner))
    if(operation==='dapta-admit'){
      assert.match(sql,/sara_dapta_admit/);assert.deepEqual(params.slice(3),[native.inbound_id,native.conversation_version,entry.descriptor,500])
      if(admitted)return [];admitted=true;return [{reservation_ref:reservation}]
    }
    assert.match(sql,/sara_dapta_settle/);settled=params.slice(3);return [{chosen:true}]
  },fetchImpl:async(url,init)=>{
    assert.equal(admitted,true);calls++;assert.equal(url,endpoint);assert.equal(init.headers['x-api-key'],flowKey);assert.equal(init.redirect,'error');assert.equal(init.cache,'no-store')
    for(const value of [...Object.values(owner),native.inbound_id,native.conversation_id,native.reply_text,flowKey])assert.ok(!init.body.includes(value))
    return fetch(`http://127.0.0.1:${server.address().port}/flow`,init)
  }})
  assert.equal(await model.prepare(owner,native),true)
  assert.deepEqual(settled,[reservation,reply]);assert.equal(await model.prepare(owner,native),false);assert.equal(calls,1)
})

test('off, unsafe URLs, invalid credit caps and unrelated or private rows do not acquire Dapta budget',async()=>{
  let queries=0
  const cfg={enabled:true,flowUrl,dailyCredits:500,query:async()=>{queries++;return []},fetchImpl:async()=>assert.fail('unexpected fetch')}
  for(const changes of [{enabled:false},{flowUrl:undefined},{flowUrl:flowUrl.replace('https:','http:')},
    {flowUrl:flowUrl.replace('api.dapta.ai','api.dapta.ai.invalid')},{flowUrl:flowUrl+'&foo=bar'},
    {flowUrl:endpoint+'?x-api-key=short'},{flowUrl:'https://api.dapta.ai/other?x-api-key=synthetic-only-key'},
    {flowUrl:flowUrl.replace('7496b9a3ee788b2c','1111111111111111')},
    {flowUrl:flowUrl.replace('Il1GJ-','ZZZZZ-')},{flowUrl:flowUrl.replace('finser-pay-motor-conversacional-movil-ai-produccion','other-flow')},
    {flowUrl:flowUrl+'#secret'},{dailyCredits:9},{dailyCredits:10001},{timeoutMs:8001}])assert.equal(createSaraDaptaModel({...cfg,...changes}),null)
  const model=createSaraDaptaModel(cfg)
  for(const changes of [{action_kind:'sales'},{action_kind:'document'},{action_kind:'payment-help'},{action_kind:'balance'},{action_kind:'handoff'},
    {source_digest:'a'.repeat(64)},{document_digest:'b'.repeat(64)},{reply_text:'Mi cédula es 1234567890'},
    {action_kind:'clarification',reply_text:'Gracias. Para consultar esa información necesito confirmar que tienes acceso al crédito. Puedes revisarla en https://finserpay.com/clientes.'}])assert.equal(await model.prepare(owner,{...native,...changes}),false)
  assert.equal(queries,0)
})

test('wrong intent, private replies, malformed wrappers, timeout and unavailable provider settle null without retry',async()=>{
  for(const fetchImpl of [async()=>response(projected('payoff',null)),async()=>response(projected('greeting','Hola, tu pago está confirmado')),
    async()=>response(projected('greeting','Hola, Ana')),async()=>response(projected('greeting','Visita https://example.test')),
    async()=>response({result:projected().result,extra:true}),async()=>response(projected().result),async()=>response(projected('unknown',reply)),
    async()=>new Response('invalid JSON',{headers:{'content-type':'application/json'}}),async()=>new Response('x'.repeat(2049),{headers:{'content-type':'application/json'}}),
    async()=>new Response(null,{status:503}),async()=>new Promise(()=>{}),async()=>{throw new Error('simulated failure')}]){
    let admitted=false,calls=0,settled=null
    const model=createSaraDaptaModel({enabled:true,flowUrl,dailyCredits:500,timeoutMs:25,query:async(operation,_sql,params)=>{
      if(operation==='dapta-admit'){if(admitted)return [];admitted=true;return [{reservation_ref:reservation}]}
      settled=params.slice(3);return [{chosen:false}]
    },fetchImpl:async(...args)=>{calls++;return fetchImpl(...args)}})
    assert.equal(await model.prepare(owner,native),false);assert.deepEqual(settled,[reservation,null])
    assert.equal(await model.prepare(owner,native),false);assert.equal(calls,1)
  }
})

test('clarification requires the unknown intent; Dapta replies are only admitted by the new executor gate',async()=>{
  const social={...native,action_kind:'clarification',reply_text:catalog.find(item=>item.descriptor==='clarification').baselines[0]}
  const model=createSaraDaptaModel({enabled:true,flowUrl,dailyCredits:500,query:async(operation)=>operation==='dapta-admit'?[{reservation_ref:reservation}]:[{chosen:true}],
    fetchImpl:async(_url,init)=>{assert.deepEqual(JSON.parse(JSON.parse(init.body).payload).messages,[{role:'user',text:'No entiendo'}]);return response(projected('unknown','Claro, cuéntame un poco más y te ayudo.'))}})
  assert.equal(await model.prepare(owner,social),true)
  assert.equal(saraDaptaSocialReply('greeting',reply),true)
  for(const bad of [' Hola','Hola\n','Hola 123','Hola, Ana','Hola, pago confirmado','Hola\u200B','Hola 😊','x'.repeat(161)])assert.equal(saraDaptaSocialReply('greeting',bad),false)
  const executor=(row,gate)=>createCollectionsLiveExecutor({enabled:true,daptaEnabled:gate,commercialEnabled:true,source:{observe:async()=>[row]},provider:{},referenceKey:Buffer.alloc(32,4),clock:()=>now})
  assert.equal((await executor({...native,reply_text:reply},false).observe(owner)).status,'blocked')
  assert.equal((await executor({...native,reply_text:reply},true).observe(owner)).turns[0].decision.message,reply)
  for(const changes of [{action_kind:'sales'},{action_kind:'payment-help'},{action_kind:'document'},{source_digest:'a'.repeat(64)},{document_digest:'b'.repeat(64)}])
    assert.equal((await executor({...native,reply_text:reply,...changes},true).observe(owner)).status,'blocked')
  const price='El precio base del iPhone 13 de 128 GB en FINSER PAY es $1.234.567.'
  const observed=await executor({...native,action_kind:'sales',reply_text:price},true).observe(owner)
  assert.equal(observed.turns[0].decision.agent,'Sofía');assert.equal(observed.turns[0].decision.message,price)
})

test('Sofía receives only a Dapta social prefix before an exact approved local commercial question',async()=>{
  const allowed={sales_ask_model:sofiaCopy.askModel,sales_ask_mode:sofiaCopy.askMode,sales_ask_variant:sofiaCopy.askVariant,
    sales_ask_condition:sofiaCopy.askCondition,sales_ask_capacity:sofiaCopy.askCapacity}
  for(const [descriptor,baseline] of Object.entries(allowed)){
    let settled=null
    const model=createSaraDaptaModel({enabled:true,flowUrl,dailyCredits:500,query:async(operation,_sql,params)=>{
      if(operation==='dapta-admit'){assert.deepEqual(params.slice(3),[native.inbound_id,1,descriptor,500]);return [{reservation_ref:reservation}]}
      settled=params.slice(3);return [{chosen:true}]
    },fetchImpl:async(url,init)=>{
      assert.equal(url,endpoint);assert.deepEqual(JSON.parse(JSON.parse(init.body).payload),{version:1,actor:'sofia',messages:[{role:'user',text:'Hola'}]})
      return response(projected('greeting',intro))
    }})
    assert.equal(await model.prepare(owner,{...native,action_kind:'sales',reply_text:baseline}),true)
    assert.deepEqual(settled,[reservation,intro]);assert.equal(sofiaDaptaSalesReply(intro+'\n\n'+baseline),true)
  }
  assert.equal(sofiaDaptaSalesReply(reply+'\n\n'+sofiaCopy.askModel),false)
  assert.equal(sofiaDaptaSalesReply(intro+'\n\n'+sofiaCopy.askModeIphone13),false)
  assert.equal(sofiaDaptaSalesReply(intro+'\n\nEl precio es $100.'),false)
  assert.equal(sofiaDaptaSalesReply(intro+'\n\n'+sofiaCopy.askModel+'\n\n'+sofiaCopy.askCondition),false)
  assert.equal(sofiaDaptaSalesReply('Hola '.repeat(20).trim()+'\n\n'+sofiaCopy.askModel),false)
  for(const bad of [reply,'Hola María','Hola te aprobamos el crédito','Hola, escribe a alguien']){
    let settled=null
    const model=createSaraDaptaModel({enabled:true,flowUrl,dailyCredits:500,query:async(operation,_sql,params)=>{
      if(operation==='dapta-admit')return [{reservation_ref:reservation}];settled=params[4];return [{chosen:false}]
    },fetchImpl:async()=>response(projected('greeting',bad))})
    assert.equal(await model.prepare(owner,{...native,action_kind:'sales',reply_text:sofiaCopy.askModel}),false);assert.equal(settled,null)
  }
  const dynamic=intro+'\n\n'+sofiaCopy.askModel
  for(const [daptaEnabled,commercialEnabled] of [[true,true],[true,false],[false,true]]){
    const observed=await createCollectionsLiveExecutor({enabled:true,daptaEnabled,commercialEnabled,source:{observe:async()=>[{...native,action_kind:'sales',reply_text:dynamic}]},provider:{},referenceKey:Buffer.alloc(32,4),clock:()=>now}).observe(owner)
    if(daptaEnabled&&commercialEnabled){assert.equal(observed.turns[0].decision.agent,'Sofía');assert.equal(observed.turns[0].decision.message,dynamic)}
    else assert.equal(observed.status,'blocked')
  }
})

test('resident integration reserves and settles before reobservation, sends once, and falls back on failure or conflicting provider gates',async t=>{
  const pem=readFileSync(new URL('../scripts/movil-ai-mfin/tls-ca-root-fixture.pem',import.meta.url),'utf8')
  const ca=new X509Certificate(pem),date=new Date(Date.parse(ca.validFrom)+10_000),prefix='FINSER_MOVIL_COLLECTIONS_LIVE_'
  const config={[prefix+'ENABLED']:'true',[prefix+'RESIDENT_ENABLED']:'true',[prefix+'DISPATCHER']:'finser-resident',[prefix+'PUBLIC_ONLY']:'true',[prefix+'SCOPE_REF']:owner.scopeRef,[prefix+'PG_ROLE']:'movil_collections_live_worker',
    [prefix+'DATABASE_URL']:`postgresql://movil_collections_live_worker:${Buffer.alloc(32,5).toString('base64url')}@postgres.railway.internal/railway`,
    [prefix+'PG_CA_PEM']:pem,[prefix+'PG_CA_SHA256']:ca.fingerprint256,
    [prefix+'REQUEST_KEY_ID']:'dapta-request-fixture',[prefix+'REQUEST_KEY_HEX']:Buffer.alloc(32,1).toString('hex'),[prefix+'RESPONSE_KEY_ID']:'dapta-response-fixture',[prefix+'RESPONSE_KEY_HEX']:Buffer.alloc(32,2).toString('hex'),[prefix+'REFERENCE_KEY_HEX']:Buffer.alloc(32,3).toString('hex'),
    WHATSAPP_ATTENTION_PHONE_NUMBER_ID:'1162059967000416',WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:'2148284059050848',
    FINSER_MOVIL_SARA_DAPTA_ENABLED:'true',FINSER_MOVIL_SARA_DAPTA_FLOW_URL:flowUrl,FINSER_MOVIL_SARA_DAPTA_DAILY_CREDITS:'500'}
  for(const mode of ['success','sofia-success','provider-failure','off','conflicting','invalid-config']){
    const events=[],posts=[];let modelAdmitted=false,selected=null,prepared=null,started=false,status=null
    const isSofia=mode==='sofia-success'
    const row={...native,inbound_at:new Date(date.getTime()-1000),observed_at:new Date(date.getTime()-500),valid_until:new Date(date.getTime()+60000),
      ...(isSofia?{action_kind:'sales',reply_text:sofiaCopy.askModel}:{})}
    const env={...config,...(mode==='off'?{FINSER_MOVIL_SARA_DAPTA_ENABLED:'false'}:mode==='conflicting'?{FINSER_MOVIL_SARA_MODEL_ENABLED:'true'}:mode==='invalid-config'?{FINSER_MOVIL_SARA_DAPTA_DAILY_CREDITS:'0'}:isSofia?{[prefix+'SOFIA_COMMERCIAL_ENABLED']:'true'}:{})}
    const mock=t.mock.method(globalThis,'fetch',async(url,init)=>{
      events.push('dapta-post');assert.equal(url,endpoint);assert.equal(init.headers['x-api-key'],flowKey);assert.equal(modelAdmitted,true)
      if(isSofia)assert.deepEqual(JSON.parse(JSON.parse(init.body).payload),{version:1,actor:'sofia',messages:[{role:'user',text:'Hola'}]})
      return mode==='provider-failure'?new Response(null,{status:503}):response(projected('greeting',isSofia?intro:reply))
    })
    try{
      const runtime=createCollectionsLiveRuntime(env,()=>({async verifyConnection(){events.push('verify')},
        async sendText(input,beforePost){assert.ok(prepared);await beforePost();posts.push(input.text);return {providerMessageId:'wamid.dapta-test',recipient:input.recipient}}}),()=>({async connect(){return {async query(sql,params){
          if(sql.startsWith('SELECT session_user'))return {rows:[{login:'movil_collections_live_worker',role:'movil_collections_live_worker',encrypted:true,restricted:true,no_memberships:true,no_tables:true,no_schema_create:true,no_other_definers:true}]}
          if(sql.includes('set_config')){events.push(params?.[0]);return {rows:[]}}
          if(sql.startsWith('SELECT * FROM movil_collections_live.resident_admit'))return {rows:[{owner_revision:owner.ownerRevision,proof_digest:owner.proofDigest}]}
          if(sql.startsWith('SELECT * FROM movil_collections_live.observe'))return {rows:status?[]:[{...row,reply_text:selected??row.reply_text}]}
          if(sql.startsWith('SELECT * FROM movil_collections_live.sara_dapta_admit')){assert.deepEqual(params,[...Object.values(owner),row.inbound_id,1,isSofia?'sales_ask_model':entry.descriptor,500]);modelAdmitted=true;events.push('model-admit');return {rows:[{reservation_ref:reservation}]}}
          if(sql.startsWith('SELECT movil_collections_live.sara_dapta_settle')){events.push('model-settle');assert.deepEqual(params,[...Object.values(owner),reservation,isSofia?intro:mode==='success'?reply:null]);selected=isSofia&&params[4]?params[4]+'\n\n'+row.reply_text:params[4];return {rows:[{chosen:!!selected}]}}
          if(sql.startsWith('SELECT * FROM movil_collections_live.reserve')){assert.equal(params[8],selected??row.reply_text);events.push('reserve');prepared=params[8];return {rows:[{result:'reserved',outbox_id:id(5),lease_token:id(6),contact_key:'573000000000',inbound_at:row.inbound_at,inbound_wamid:'wamid.demo',reply_text:prepared}]}}
          if(sql.startsWith('SELECT movil_collections_live.start_send')){assert.equal(started,false);started=true;events.push('start');return {rows:[{started:true}]}}
          if(sql.startsWith('SELECT movil_collections_live.finish_send')){events.push('finish');status='accepted';return {rows:[{state:status}]}}
          if(sql.startsWith('SELECT * FROM movil_collections_live.read_receipt'))return {rows:[{inbound_id:row.inbound_id,conversation_id:row.conversation_id,outbox_id:id(5),expected_version:1,received_at:row.inbound_at,action_kind:row.action_kind,status,occurred_at:date,human_queued:false}]}
          if(['BEGIN','BEGIN READ ONLY','COMMIT','ROLLBACK','SET LOCAL jit=off','SET LOCAL plan_cache_mode=force_generic_plan','SET LOCAL log_parameter_max_length_on_error=0'].includes(sql))return {rows:[]}
          assert.fail('Unexpected database statement')
        },release(){}}}}),()=>date)
      assert.deepEqual(await runtime.tick(),{observed:1,accepted:1,held:0})
      assert.deepEqual(await runtime.tick(),{observed:0,accepted:0,held:0})
      assert.deepEqual(posts,[isSofia?'*Sofía · MOVIL AI:*\n'+intro+'\n\n'+row.reply_text:'*Sara · FINSER PAY:*\n'+(mode==='success'?reply:row.reply_text)])
      if(['success','sofia-success','provider-failure'].includes(mode)){
        assert.equal(mock.mock.callCount(),1);assert.ok(events.includes('dapta-v1'));assert.ok(events.indexOf('model-admit')<events.indexOf('dapta-post'));assert.ok(events.indexOf('model-settle')<events.indexOf('reserve'))
      }else{assert.equal(mock.mock.callCount(),0);assert.ok(!events.includes('dapta-v1'));assert.ok(!events.includes('model-admit'))}
    }finally{mock.mock.restore()}
  }
})
