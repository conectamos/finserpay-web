import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createJiti} from 'jiti'
const jiti=createJiti(import.meta.url)
const {createSaraEconomicModel,saraEconomicVariant,saraModelMaxCallNanos}=await jiti.import('../lib/integraciones/movil-ai/collections-live/sara-economic-model.ts')
const catalog=JSON.parse(readFileSync(new URL('../lib/integraciones/movil-ai/collections-live/sara-economic-copy.json',import.meta.url),'utf8'))
const entry=catalog.find(item=>item.descriptor==='morning_wellness')
const owner={scopeRef:'MCOL-S-'+'1'.repeat(32),ownerRevision:'OWNER-0001',proofDigest:'a'.repeat(64)}
const row={inbound_id:'00000000-0000-4000-8000-000000000001',conversation_id:'00000000-0000-4000-8000-000000000002',conversation_version:1,
  action_kind:'greeting',reply_text:entry.baselines[0],inbound_at:'2026-12-29T12:00:00.000Z',proof_ref:'LAB-PROOF'}
const reservation='00000000-0000-4000-8000-000000000003',apiKey='sk-test-only-synthetic-credential'
const result=(text='{"choice":"a"}',usage={input_tokens:100,output_tokens:30,total_tokens:130})=>({ok:true,json:async()=>({
  status:'completed',usage,output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text}]}],
})})

test('typed public provider sends no raw text, reserves before fetch and reconciles exact usage',async()=>{
  let calls=0,admitted=false
  const query=async(operation,sql,params)=>{
    assert.equal(params.slice(0,3).join('|'),Object.values(owner).join('|'))
    if(operation==='model-admit'){
      assert.match(sql,/sara_model_admit/)
      assert.deepEqual(params.slice(3),[row.inbound_id,row.conversation_version,entry.descriptor,1000000000])
      if(admitted)return []
      admitted=true
      return [{reservation_ref:reservation}]
    }
    assert.match(sql,/sara_model_settle/)
    assert.deepEqual(params.slice(3),[reservation,210000,'a'])
    return [{chosen:true}]
  }
  const engine=createSaraEconomicModel({enabled:true,apiKey,limitNanodollars:1000000000,query,fetchImpl:async(url,init)=>{
    assert.equal(admitted,true)
    calls++
    assert.equal(url,'https://api.openai.com/v1/responses')
    assert.equal(init.redirect,'error')
    const body=JSON.parse(init.body)
    assert.equal(body.model,'gpt-5.4-mini-2026-03-17')
    assert.equal(body.store,false)
    assert.deepEqual(body.reasoning,{effort:'none'})
    assert.equal(body.max_output_tokens,128)
    assert.equal(body.text.format.strict,true)
    assert.equal(body.tools,undefined)
    assert.deepEqual(JSON.parse(body.input[1].content),{descriptor:entry.descriptor,options:{a:entry.variants[0],b:entry.variants[1]}})
    for(const privateValue of [owner.scopeRef,owner.ownerRevision,owner.proofDigest,row.inbound_id,row.conversation_id,apiKey,'Ana Camila','diabetes'])
      assert.ok(!init.body.includes(privateValue))
    return result()
  }})
  assert.equal(await engine.prepare(owner,{...row,reply_text:'Ana Camila vive en la Floresta y tiene diabetes'}),false)
  assert.equal(await engine.prepare(owner,{...row,action_kind:'balance',source_digest:'a'.repeat(64)}),false)
  assert.equal(admitted,false)
  assert.equal(await engine.prepare(owner,row),true)
  assert.equal(await engine.prepare(owner,row),false)
  assert.equal(calls,1)
  assert.equal(saraEconomicVariant('greeting',entry.variants[0]),true)
  assert.equal(saraEconomicVariant('balance',entry.variants[0]),false)
})

test('off, missing dedicated key, invalid cap and nonpublic rows cannot acquire model budget',async()=>{
  let queries=0
  const query=async()=>{queries++;return []}
  const cfg={enabled:true,apiKey,limitNanodollars:1000000000,query,fetchImpl:async()=>{throw Error('unexpected')}}
  for(const changes of [{enabled:false},{apiKey:undefined},{apiKey:'other-service-key'},{limitNanodollars:1000000001},
    {limitNanodollars:saraModelMaxCallNanos-1}])assert.equal(createSaraEconomicModel({...cfg,...changes}),null)
  const engine=createSaraEconomicModel(cfg)
  for(const changes of [{action_kind:'sales'},{action_kind:'document'},{action_kind:'request-document'},{source_digest:'a'.repeat(64)},
    {document_digest:'b'.repeat(64)},{action_kind:'clarification',reply_text:'No pude confirmar un crédito de FINSER PAY con la cédula que compartiste. ¿Puedes revisar el número o decirme con qué entidad tienes tu financiación?'}])
    assert.equal(await engine.prepare(owner,{...row,...changes}),false)
  assert.equal(queries,0)
})

test('unknown usage, timeout and malformed choice settle conservatively with no retry',async()=>{
  for(const [fetchImpl,actual] of [
    [async()=>({ok:false}),null],
    [async()=>new Promise(()=>{}),null],
    [async()=>result('{"choice":"a","choice":"b"}'),210000],
    [async()=>result('{"choice":"arbitrary generated reply"}'),210000],
    [async()=>result('{"choice":"a"}',null),null],
    [async()=>result('{"choice":"a"}',{input_tokens:4097,output_tokens:128,total_tokens:4225}),saraModelMaxCallNanos+750],
  ]){
    let calls=0,admitted=false,settlement
    const query=async(operation,_sql,params)=>{
      if(operation==='model-admit'){if(admitted)return [];admitted=true;return [{reservation_ref:reservation}]}
      settlement=params.slice(3)
      return [{chosen:false}]
    }
    const engine=createSaraEconomicModel({enabled:true,apiKey,limitNanodollars:1000000000,query,timeoutMs:20,
      fetchImpl:async(...args)=>{calls++;return fetchImpl(...args)}})
    assert.equal(await engine.prepare(owner,row),false)
    assert.deepEqual(settlement,[reservation,actual,null])
    assert.equal(await engine.prepare(owner,row),false)
    assert.equal(calls,1)
  }
})
