import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {readFileSync} from 'node:fs'
import {X509Certificate} from 'node:crypto'
import {createJiti} from 'jiti'
import {unrestrictedMetaRateLimitFixture} from './meta-rate-limit-legacy-fixture.mjs'

const root=fileURLToPath(new URL('..',import.meta.url))
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}})
const {createSaraDaptaDialogueModel}=await jiti.import('../lib/integraciones/movil-ai/collections-live/sara-dapta-dialogue-model.ts')
const {createCollectionsLiveRuntime}=await jiti.import('../lib/integraciones/movil-ai/collections-live/runtime.ts')
const {createMetaAttentionAdapter,META_ATTENTION_LINE}=await jiti.import('../lib/atencion-meta.ts')
const {attentionMetaMessage,attentionMetaReplyMessage}=await jiti.import('../lib/atencion-meta-storage.ts')
const {saraPaymentHelp,saraIdentifiedMenu,saraBirthyearOffer,saraReportedPaymentNativeMarker,saraReportedPaymentCopy}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts')
const documentPrompt='Claro, compárteme tu número de cédula para revisar tu crédito.'
const uuid=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const owner={scopeRef:'MCOL-S-'+'1'.repeat(32),ownerRevision:'OWNER-0001',proofDigest:'a'.repeat(64)}
const endpoint='https://api.dapta.ai/api/7496b9a3ee788b2c/finser-pay-motor-conversacional-movil-ai-produccion'
const flowKey='Il1GJ-'+'A'.repeat(38),flowUrl=`${endpoint}?x-api-key=${flowKey}`
const result=(intent,lead=null,closing=null)=>new Response(JSON.stringify({result:{version:2,intent,lead,closing}}),{headers:{'content-type':'application/json'}})
const sign=body=>'*Sara · FINSER PAY:*\n'+body

test('every native stage projects only bounded dialogue and preserves an understood intent if the style invents details',async()=>{
  const cases=[
    {action:'payment-help',stage:'payment-methods',intent:'payment-methods',lead:'Con gusto te comparto los medios habilitados para que realices tu pago.',expected:'Con gusto te comparto los medios habilitados para que realices tu pago.'},
    {action:'balance',stage:'device-support',intent:'device-support',lead:'Entiendo, te ayudo a revisar qué sucede con tu equipo.',expected:'Entiendo, te ayudo a revisar qué sucede con tu equipo.'},
    {action:'balance',stage:'credit-summary',intent:'credit-summary',lead:'Claro, revisemos esa información juntos.',expected:'Claro, revisemos esa información juntos.'},
    {action:'greeting',stage:'social',intent:'greeting',lead:'Hola. Todo muy bien por acá, gracias por preguntar. ¿En qué te puedo ayudar hoy?',expected:'Hola. Todo muy bien por acá, gracias por preguntar. ¿En qué te puedo ayudar hoy?'},
    {action:'balance',stage:'device-support',intent:'device-support',lead:'Claro, debemos revisar los documentos correspondientes.',expected:null},
    {action:'balance',stage:'device-support',intent:'device-support',lead:'Ya puedes desbloquear tu equipo.',expected:null},
    {action:'balance',stage:'payment-history',intent:'payment-history',lead:'Te comparto los movimientos.',expected:'Te comparto los movimientos.'},
    {action:'balance',stage:'credit-summary',intent:'credit-summary',lead:'Tu saldo es 990000.',expected:null},
  ]
  for(const [index,item] of cases.entries()){
    const inbound=uuid(index+1),reservation=uuid(index+60),messages=[{role:'user',text:'quiero ayuda omitido'},{role:'assistant',text:'claro te ayudo'},{role:'user',text:'gracias'}]
    const native={action:item.action,stage:item.stage},sealed=[]
    const model=createSaraDaptaDialogueModel({enabled:true,flowUrl,dailyCredits:3000,
      query:async(operation,_sql,params)=>{
        if(operation==='dapta-dialogue-admit'){
          assert.deepEqual(params,[owner.scopeRef,owner.ownerRevision,owner.proofDigest,inbound,1,3000])
          return [{reservation_ref:reservation,messages,native}]
        }
        sealed.push(params)
        return [{chosen:true}]
      },fetchImpl:async(url,init)=>{
        assert.equal(url,endpoint);assert.equal(init.headers['x-api-key'],flowKey)
        assert.deepEqual(JSON.parse(JSON.parse(init.body).payload),{version:2,actor:'sara',messages,native})
        assert.ok(!init.body.includes('990000'))
        return result(item.intent,item.lead,'¿Te ayudo con algo más?')
      }})
    assert.equal(await model.prepare(owner,{inbound_id:inbound,conversation_version:1,action_kind:item.action,
      reply_text:'Saldo privado 990000; FINSER',source_digest:'b'.repeat(64)}),true)
    assert.deepEqual(sealed,[[owner.scopeRef,owner.ownerRevision,owner.proofDigest,reservation,item.intent,item.expected,'¿Te ayudo con algo más?']])
  }
})

test('malformed projection, wrong stage, private words or wrong response schema never authorize a provider reply',async()=>{
  for(const scenario of ['private','wrong-action','stage','provider-v1','unsupported-intent','invalid-object']){
    let requests=0;const settled=[]
    const model=createSaraDaptaDialogueModel({enabled:true,flowUrl,dailyCredits:3000,query:async(operation,_sql,params)=>{
      if(operation==='dapta-dialogue-admit')return [{reservation_ref:uuid(99),messages:[{role:'user',text:scenario==='private'?'documento 987654321':'quiero ayuda'}],
        native:{action:scenario==='wrong-action'?'document':'request-document',stage:scenario==='stage'?'private-balance':'identity'}}]
      settled.push(params.slice(4));return [{chosen:false}]
    },fetchImpl:async()=>{
      requests++
      if(scenario==='provider-v1')return new Response(JSON.stringify({result:{version:1,intent:'unknown',reply:'Hola'}}),{headers:{'content-type':'application/json'}})
      if(scenario==='invalid-object')return result('identity',{private:'secret'})
      return result('approve-credit','Hola')
    }})
    assert.equal(await model.prepare(owner,{inbound_id:uuid(1),conversation_version:1,action_kind:'request-document'}),false)
    assert.deepEqual(settled,[[null,null,null]])
    assert.equal(requests,['private','wrong-action','stage'].includes(scenario)?0:1)
  }
})

test('v3 model receives only semantic dialogue and may choose the granular intent independently of the native hint',async()=>{
  const cases=[
    {action:'balance',stage:'credit-summary',intent:'next-payment',lead:'Claro, revisemos esa información juntos.',expected:'Claro, revisemos esa información juntos.',version:3},
    {action:'request-document',stage:'identity',intent:'extension',lead:'Entiendo, revisemos tu prórroga.',expected:'Entiendo, revisemos tu prórroga.',version:3},
    {action:'sales',stage:'general',intent:'sales',lead:'Con gusto te ayudo.',expected:'Con gusto te ayudo.',version:3},
    {action:'clarification',stage:'general',intent:'payment-status',lead:'Ya está registrado.',expected:null,version:2},
  ]
  for(const [index,item] of cases.entries()){
    const inbound=uuid(index+201),reservation=uuid(index+260),messages=[
      {role:'user',text:'quiero revisar mi cuota omitido'},{role:'assistant',text:'informacion del credito'},
      {role:'user',text:'cuanto queda debiendo'}
    ],native={action:item.action,stage:item.stage},sealed=[]
    const model=createSaraDaptaDialogueModel({enabled:true,flowUrl,dailyCredits:3000,protocolVersion:3,
      query:async(operation,_sql,params)=>{
        if(operation==='dapta-dialogue-admit')return [{reservation_ref:reservation,messages,native}]
        sealed.push(params);return [{chosen:true}]
      },fetchImpl:async(_url,init)=>{
        assert.deepEqual(JSON.parse(JSON.parse(init.body).payload),{version:3,actor:'sara',messages,native})
        assert.ok(!init.body.includes('99999000'))
        return new Response(JSON.stringify({result:{version:item.version,intent:item.intent,lead:item.lead,closing:null}}),
          {headers:{'content-type':'application/json'}})
      }})
    assert.equal(await model.prepare(owner,{inbound_id:inbound,conversation_version:1,action_kind:item.action,reply_text:'99999000'}),true)
    assert.deepEqual(sealed,[[owner.scopeRef,owner.ownerRevision,owner.proofDigest,reservation,item.intent,item.expected,null]])
  }
  const sealed=[]
  const legacy=createSaraDaptaDialogueModel({enabled:true,flowUrl,dailyCredits:3000,protocolVersion:2,
    query:async(operation,_sql,params)=>{
      if(operation==='dapta-dialogue-admit')return [{reservation_ref:uuid(300),messages:[{role:'user',text:'cuanto debo'}],
        native:{action:'balance',stage:'credit-summary'}}]
      sealed.push(params.slice(4));return [{chosen:false}]
    },fetchImpl:async()=>new Response(JSON.stringify({result:{version:3,intent:'next-payment',lead:null,closing:null}}),
      {headers:{'content-type':'application/json'}})})
  assert.equal(await legacy.prepare(owner,{inbound_id:uuid(301),conversation_version:1,action_kind:'balance'}),false)
  assert.deepEqual(sealed,[[null,null,null]])
})

test('resident admits payment, document request and thanks into one v2 attempt per turn and sends sealed display separately',async t=>{
  const pem=readFileSync(new URL('../scripts/movil-ai-mfin/tls-ca-root-fixture.pem',import.meta.url),'utf8')
  const ca=new X509Certificate(pem),date=new Date(Date.parse(ca.validFrom)+10000),prefix='FINSER_MOVIL_COLLECTIONS_LIVE_'
  const config={[prefix+'ENABLED']:'true',[prefix+'RESIDENT_ENABLED']:'true',[prefix+'DISPATCHER']:'finser-resident',[prefix+'PUBLIC_ONLY']:'true',
    [prefix+'SCOPE_REF']:owner.scopeRef,[prefix+'PG_ROLE']:'movil_collections_live_worker',
    [prefix+'DATABASE_URL']:`postgresql://movil_collections_live_worker:${Buffer.alloc(32,5).toString('base64url')}@postgres.railway.internal/railway`,
    [prefix+'PG_CA_PEM']:pem,[prefix+'PG_CA_SHA256']:ca.fingerprint256,[prefix+'REQUEST_KEY_ID']:'dialogue-request-fixture',[prefix+'REQUEST_KEY_HEX']:Buffer.alloc(32,1).toString('hex'),
    [prefix+'RESPONSE_KEY_ID']:'dialogue-response-fixture',[prefix+'RESPONSE_KEY_HEX']:Buffer.alloc(32,2).toString('hex'),[prefix+'REFERENCE_KEY_HEX']:Buffer.alloc(32,3).toString('hex'),
    WHATSAPP_ATTENTION_PHONE_NUMBER_ID:'1162059967000416',WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:'2148284059050848',FINSER_MOVIL_SARA_DAPTA_ENABLED:'true',
    FINSER_MOVIL_SARA_DAPTA_CONTEXT_ENABLED:'true',FINSER_MOVIL_SARA_DAPTA_DIALOGUE_ENABLED:'true',FINSER_MOVIL_SARA_DAPTA_FLOW_URL:flowUrl,FINSER_MOVIL_SARA_DAPTA_DAILY_CREDITS:'3000'}
  const specs=[['payment-help',saraPaymentHelp,'payment-methods','quiero medios de pago'],['request-document',documentPrompt,'identity','quiero consultar credito'],['thanks','¡Con gusto! Aquí estamos para ayudarte.','thanks','muchas gracias']]
  const rows=specs.map(([action_kind,reply_text],index)=>({inbound_id:uuid(index+1),conversation_id:uuid(index+31),conversation_version:1,action_kind,reply_text,
    inbound_at:new Date(date.getTime()-1000),observed_at:new Date(date.getTime()-500),valid_until:new Date(date.getTime()+60000),proof_ref:'LAB-PROOF'}))
  const admitted=new Map(),sealed=new Map(),accepted=new Set(),outbox=new Map(),posts=[],providerRequests=[]
  let pending=0,maxPending=0
  t.mock.method(console,'info',()=>{})
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.equal(url,endpoint);assert.equal(init.headers['x-api-key'],flowKey)
    const payload=JSON.parse(JSON.parse(init.body).payload)
    const index=specs.findIndex(([action,,stage,text])=>payload.native.action===action&&payload.native.stage===stage&&payload.messages[0].text===text)
    assert.ok(index>=0);assert.equal(payload.version,2);providerRequests.push(index)
    pending++;maxPending=Math.max(maxPending,pending)
    await new Promise(resolve=>setImmediate(resolve));pending--
    return result(index===1?'identity':index===2?'thanks':'payment-methods',index===0?'Con gusto te comparto los medios para tu pago.':index===2?'Muchas gracias. Hasta pronto.':null)
  })
  const provider={async verifyConnection(){},async sendText(input,beforePost){await beforePost();posts.push(input);return {providerMessageId:'wamid.dialogue-fixture',recipient:input.recipient}}}
  const roleCheck={login:'movil_collections_live_worker',role:'movil_collections_live_worker',encrypted:true,restricted:true,no_memberships:true,no_tables:true,no_schema_create:true,no_other_definers:true}
  const runtime=createCollectionsLiveRuntime(config,()=>provider,()=>({async connect(){return {async query(sql,params=[]){
    if(sql.startsWith('SELECT session_user'))return {rows:[roleCheck]}
    if(sql.includes('set_config')||['BEGIN','BEGIN READ ONLY','COMMIT','ROLLBACK','SET LOCAL jit=off','SET LOCAL log_parameter_max_length_on_error=0'].includes(sql))return {rows:[]}
    if(sql.startsWith('SELECT * FROM movil_collections_live.resident_admit'))return {rows:[{owner_revision:owner.ownerRevision,proof_digest:owner.proofDigest}]}
    if(sql.startsWith('SELECT * FROM movil_collections_live.observe'))return {rows:rows.filter(item=>!accepted.has(item.inbound_id))}
    if(sql.startsWith('SELECT * FROM movil_collections_live.sara_dapta_dialogue_admit')){
      const inbound=params[3],index=rows.findIndex(r=>r.inbound_id===inbound),[action,,stage,text]=specs[index],reservation=uuid(index+50)
      assert.deepEqual(params,[...Object.values(owner),inbound,1,3000]);assert.ok(!admitted.has(inbound));admitted.set(inbound,reservation)
      return {rows:[{reservation_ref:reservation,messages:[{role:'user',text}],native:{action,stage}}]}
    }
    if(sql.startsWith('SELECT movil_collections_live.sara_dapta_dialogue_settle')){
      const [reservation,intent,lead,closing]=params.slice(3),inbound=[...admitted].find(([,value])=>value===reservation)?.[0]
      assert.ok(inbound);sealed.set(inbound,{intent,lead,closing});return {rows:[{chosen:true}]}
    }
    if(sql.startsWith('SELECT * FROM movil_collections_live.reserve')){
      const native=rows.find(r=>r.inbound_id===params[3]),oid=uuid(rows.indexOf(native)+60)
      assert.ok(sealed.has(native.inbound_id));assert.equal(params[7],native.action_kind);assert.equal(params[8],native.reply_text);assert.ok(!outbox.has(oid))
      outbox.set(oid,{native,claim:params[5],actionDigest:params[6],started:false,status:null})
      return {rows:[{result:'reserved',outbox_id:oid,lease_token:uuid(101),contact_key:'573000000000',inbound_at:native.inbound_at,inbound_wamid:'wamid.demo',reply_text:native.reply_text}]}
    }
    if(sql.startsWith('SELECT * FROM movil_collections_live.sara_dapta_dialogue_presentation')){
      const item=outbox.get(params[3]);assert.ok(item&&!item.started);assert.equal(params[4],uuid(101))
      const text=item.native.action_kind==='payment-help'?'Con gusto te comparto los medios para tu pago.\n\n'+saraPaymentHelp:item.native.reply_text
      return {rows:[{text}]}
    }
    if(sql.startsWith('SELECT movil_collections_live.start_send')){const item=outbox.get(params[3]);assert.ok(item&&!item.started);item.started=true;return {rows:[{started:true}]}}
    if(sql.startsWith('SELECT movil_collections_live.finish_send')){const item=outbox.get(params[3]);assert.ok(item.started);item.status='accepted';accepted.add(item.native.inbound_id);return {rows:[{state:'accepted'}]}}
    if(sql.startsWith('SELECT * FROM movil_collections_live.read_receipt')){
      const [oid,item]=[...outbox].find(([,entry])=>entry.claim===params[3]&&entry.actionDigest===params[4])
      return {rows:[{inbound_id:item.native.inbound_id,conversation_id:item.native.conversation_id,outbox_id:oid,expected_version:1,received_at:item.native.inbound_at,action_kind:item.native.action_kind,status:item.status,occurred_at:date,human_queued:false}]}
    }
    assert.fail('Unexpected resident SQL: '+sql.slice(0,150))
  },release(){}}}}),()=>date)
  for(let n=0;n<30&&accepted.size<rows.length;n++){
    await runtime.tick();await new Promise(resolve=>setImmediate(resolve))
  }
  assert.equal(accepted.size,3);assert.equal(posts.length,3);assert.equal(admitted.size,3)
  assert.deepEqual(providerRequests.sort(),[0,1,2]);assert.ok(maxPending<=2)
  const payment=posts.find(p=>p.text===sign(saraPaymentHelp));assert.ok(payment.presentationText.startsWith('*Sara · FINSER PAY:*\nCon gusto te comparto'))
  assert.ok(posts.find(p=>p.text===sign(documentPrompt)));assert.ok(posts.find(p=>p.text===sign(specs[2][1])))
  assert.deepEqual(await runtime.tick(),{observed:0,accepted:0,held:0})
})

test('resident v3 waits for Dapta then reserves a fresh native decision instead of the initial hint',async t=>{
  const pem=readFileSync(new URL('../scripts/movil-ai-mfin/tls-ca-root-fixture.pem',import.meta.url),'utf8')
  const ca=new X509Certificate(pem),date=new Date(Date.parse(ca.validFrom)+10000),prefix='FINSER_MOVIL_COLLECTIONS_LIVE_'
  const config={[prefix+'ENABLED']:'true',[prefix+'RESIDENT_ENABLED']:'true',[prefix+'DISPATCHER']:'finser-resident',[prefix+'PUBLIC_ONLY']:'true',
    [prefix+'SCOPE_REF']:owner.scopeRef,[prefix+'PG_ROLE']:'movil_collections_live_worker',
    [prefix+'DATABASE_URL']:`postgresql://movil_collections_live_worker:${Buffer.alloc(32,5).toString('base64url')}@postgres.railway.internal/railway`,
    [prefix+'PG_CA_PEM']:pem,[prefix+'PG_CA_SHA256']:ca.fingerprint256,[prefix+'REQUEST_KEY_ID']:'dialogue-request-fixture',[prefix+'REQUEST_KEY_HEX']:Buffer.alloc(32,1).toString('hex'),
    [prefix+'RESPONSE_KEY_ID']:'dialogue-response-fixture',[prefix+'RESPONSE_KEY_HEX']:Buffer.alloc(32,2).toString('hex'),[prefix+'REFERENCE_KEY_HEX']:Buffer.alloc(32,3).toString('hex'),
    WHATSAPP_ATTENTION_PHONE_NUMBER_ID:'1162059967000416',WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:'2148284059050848',FINSER_MOVIL_SARA_DAPTA_ENABLED:'true',
    FINSER_MOVIL_SARA_DAPTA_CONTEXT_ENABLED:'true',FINSER_MOVIL_SARA_DAPTA_DIALOGUE_ENABLED:'true',FINSER_MOVIL_SARA_DAPTA_FLOW_URL:flowUrl,FINSER_MOVIL_SARA_DAPTA_DAILY_CREDITS:'3000',
    FINSER_MOVIL_COLLECTIONS_DAPTA_DIALOGUE_FIRST_ENABLED:'true'}
  const row={inbound_id:uuid(71),conversation_id:uuid(72),conversation_version:1,action_kind:'clarification',reply_text:'No entiendo tu consulta.',
    inbound_at:new Date(date.getTime()-1000),observed_at:new Date(date.getTime()-500),valid_until:new Date(date.getTime()+60000),proof_ref:'LAB-PROOF'}
  const reservation=uuid(73),oid=uuid(74),lease=uuid(75),posts=[],phases=[]
  let chosen=false,accepted=false,claimRef,actionDigest
  t.mock.method(console,'info',()=>{})
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.equal(url,endpoint);assert.equal(init.headers['x-api-key'],flowKey)
    assert.deepEqual(JSON.parse(JSON.parse(init.body).payload),{version:3,actor:'sara',messages:[{role:'user',text:'como hago la transferencia'}],native:{action:'clarification',stage:'general'}})
    phases.push('provider')
    return new Response(JSON.stringify({result:{version:3,intent:'payment-methods',lead:'Con gusto te ayudo.',closing:null}}),
      {headers:{'content-type':'application/json'}})
  })
  const provider={async verifyConnection(){},async sendText(input,beforePost){await beforePost();posts.push(input);return {providerMessageId:'wamid.dialogue-first-fixture',recipient:input.recipient}}}
  const roleCheck={login:'movil_collections_live_worker',role:'movil_collections_live_worker',encrypted:true,restricted:true,no_memberships:true,no_tables:true,no_schema_create:true,no_other_definers:true}
  const runtime=createCollectionsLiveRuntime(config,()=>provider,()=>({async connect(){return {async query(sql,params=[]){
    if(sql.startsWith('SELECT session_user'))return {rows:[roleCheck]}
    if(sql.includes("set_config('finser.sara_dialogue_mode'")){assert.deepEqual(params,['v3']);return {rows:[]}}
    if(sql.includes('set_config')||['BEGIN','BEGIN READ ONLY','COMMIT','ROLLBACK','SET LOCAL jit=off','SET LOCAL log_parameter_max_length_on_error=0'].includes(sql))return {rows:[]}
    if(sql.startsWith('SELECT * FROM movil_collections_live.resident_admit'))return {rows:[{owner_revision:owner.ownerRevision,proof_digest:owner.proofDigest}]}
    if(sql.startsWith('SELECT * FROM movil_collections_live.observe')){
      phases.push(chosen?'reobserve':'hint')
      return {rows:accepted?[]:[chosen?{...row,action_kind:'payment-help',reply_text:saraPaymentHelp}:row]}
    }
    if(sql.startsWith('SELECT * FROM movil_collections_live.sara_dapta_dialogue_admit')){
      assert.equal(params[3],row.inbound_id)
      return {rows:[{reservation_ref:reservation,messages:[{role:'user',text:'como hago la transferencia'}],native:{action:'clarification',stage:'general'}}]}
    }
    if(sql.startsWith('SELECT movil_collections_live.sara_dapta_dialogue_settle')){
      assert.equal(params[4],'payment-methods');phases.push('settle');chosen=true;return {rows:[{chosen:true}]}
    }
    if(sql.startsWith('SELECT * FROM movil_collections_live.reserve')){
      assert.ok(chosen);assert.equal(params[7],'payment-help');assert.equal(params[8],saraPaymentHelp);phases.push('reserve')
      claimRef=params[5];actionDigest=params[6]
      return {rows:[{result:'reserved',outbox_id:oid,lease_token:lease,contact_key:'573000000000',inbound_at:row.inbound_at,inbound_wamid:'wamid.demo',reply_text:saraPaymentHelp}]}
    }
    if(sql.startsWith('SELECT * FROM movil_collections_live.sara_dapta_dialogue_presentation'))return {rows:[{text:'Con gusto te ayudo.\n\n'+saraPaymentHelp}]}
    if(sql.startsWith('SELECT movil_collections_live.start_send'))return {rows:[{started:true}]}
    if(sql.startsWith('SELECT movil_collections_live.finish_send')){accepted=true;return {rows:[{state:'accepted'}]}}
    if(sql.startsWith('SELECT * FROM movil_collections_live.read_receipt')){
      assert.equal(params[3],claimRef);assert.equal(params[4],actionDigest)
      return {rows:[{inbound_id:row.inbound_id,conversation_id:row.conversation_id,outbox_id:oid,expected_version:1,received_at:row.inbound_at,action_kind:'payment-help',status:'accepted',occurred_at:date,human_queued:false}]}
    }
    assert.fail('Unexpected resident SQL: '+sql.slice(0,150))
  },release(){}}}}),()=>date)
  for(let n=0;n<20&&!accepted;n++){await runtime.tick();await new Promise(resolve=>setImmediate(resolve))}
  assert.equal(accepted,true);assert.equal(posts.length,1)
  assert.equal(posts[0].text,sign(saraPaymentHelp));assert.equal(posts[0].presentationText,sign('Con gusto te ayudo.\n\n'+saraPaymentHelp))
  assert.ok(phases.indexOf('provider')<phases.indexOf('settle'))
  assert.ok(phases.indexOf('settle')<phases.indexOf('reobserve'))
  assert.ok(phases.indexOf('reobserve')<phases.indexOf('reserve'))
})

test('reported payment without authorized document sends one proof request with no financial or document digest',async t=>{
  const pem=readFileSync(new URL('../scripts/movil-ai-mfin/tls-ca-root-fixture.pem',import.meta.url),'utf8')
  const ca=new X509Certificate(pem),date=new Date(Date.parse(ca.validFrom)+10000),prefix='FINSER_MOVIL_COLLECTIONS_LIVE_'
  const config={[prefix+'ENABLED']:'true',[prefix+'RESIDENT_ENABLED']:'true',[prefix+'DISPATCHER']:'finser-resident',[prefix+'PUBLIC_ONLY']:'true',
    [prefix+'SCOPE_REF']:owner.scopeRef,[prefix+'PG_ROLE']:'movil_collections_live_worker',
    [prefix+'DATABASE_URL']:`postgresql://movil_collections_live_worker:${Buffer.alloc(32,5).toString('base64url')}@postgres.railway.internal/railway`,
    [prefix+'PG_CA_PEM']:pem,[prefix+'PG_CA_SHA256']:ca.fingerprint256,[prefix+'REQUEST_KEY_ID']:'dialogue-request-fixture',[prefix+'REQUEST_KEY_HEX']:Buffer.alloc(32,1).toString('hex'),
    [prefix+'RESPONSE_KEY_ID']:'dialogue-response-fixture',[prefix+'RESPONSE_KEY_HEX']:Buffer.alloc(32,2).toString('hex'),[prefix+'REFERENCE_KEY_HEX']:Buffer.alloc(32,3).toString('hex'),
    WHATSAPP_ATTENTION_PHONE_NUMBER_ID:'1162059967000416',WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:'2148284059050848',FINSER_MOVIL_SARA_DAPTA_ENABLED:'true',
    FINSER_MOVIL_SARA_DAPTA_CONTEXT_ENABLED:'true',FINSER_MOVIL_SARA_DAPTA_DIALOGUE_ENABLED:'true',FINSER_MOVIL_SARA_DAPTA_FLOW_URL:flowUrl,FINSER_MOVIL_SARA_DAPTA_DAILY_CREDITS:'3000',
    FINSER_MOVIL_COLLECTIONS_DAPTA_DIALOGUE_FIRST_ENABLED:'true'}
  const row={inbound_id:uuid(81),conversation_id:uuid(82),conversation_version:1,action_kind:'balance',reply_text:saraReportedPaymentNativeMarker,
    inbound_at:new Date(date.getTime()-1000),observed_at:new Date(date.getTime()-500),valid_until:new Date(date.getTime()+60000),proof_ref:'LAB-PROOF'}
  const oid=uuid(83),lease=uuid(84),posts=[]
  let accepted=false,reserves=0
  t.mock.method(console,'info',()=>{})
  t.mock.method(globalThis,'fetch',async()=>{assert.fail('Reported payment must not reach Dapta')})
  const provider={async verifyConnection(){},async sendText(input,beforePost){await beforePost();posts.push(input.text);return {providerMessageId:'wamid.reported-payment-fixture',recipient:input.recipient}}}
  const roleCheck={login:'movil_collections_live_worker',role:'movil_collections_live_worker',encrypted:true,restricted:true,no_memberships:true,no_tables:true,no_schema_create:true,no_other_definers:true}
  const runtime=createCollectionsLiveRuntime(config,()=>provider,()=>({async connect(){return {async query(sql,params=[]){
    if(sql.startsWith('SELECT session_user'))return {rows:[roleCheck]}
    if(sql.includes('set_config')||['BEGIN','BEGIN READ ONLY','COMMIT','ROLLBACK','SET LOCAL jit=off','SET LOCAL log_parameter_max_length_on_error=0'].includes(sql))return {rows:[]}
    if(sql.startsWith('SELECT * FROM movil_collections_live.resident_admit'))return {rows:[{owner_revision:owner.ownerRevision,proof_digest:owner.proofDigest}]}
    if(sql.startsWith('SELECT * FROM movil_collections_live.observe'))return {rows:accepted?[]:[row]}
    if(sql.startsWith('SELECT * FROM movil_collections_live.reserve')){
      assert.deepEqual(params.slice(7),['clarification',saraReportedPaymentCopy,null,null]);reserves++
      return {rows:[{result:'reserved',outbox_id:oid,lease_token:lease,contact_key:'573000000000',inbound_at:row.inbound_at,inbound_wamid:'wamid.reported',reply_text:saraReportedPaymentCopy}]}
    }
    if(sql.startsWith('SELECT * FROM movil_collections_live.sara_dapta_dialogue_presentation'))return {rows:[{text:saraReportedPaymentCopy}]}
    if(sql.startsWith('SELECT movil_collections_live.start_send'))return {rows:[{started:true}]}
    if(sql.startsWith('SELECT movil_collections_live.finish_send')){accepted=true;return {rows:[{state:'accepted'}]}}
    if(sql.startsWith('SELECT * FROM movil_collections_live.read_receipt'))return {rows:[{inbound_id:row.inbound_id,conversation_id:row.conversation_id,outbox_id:oid,expected_version:1,received_at:row.inbound_at,action_kind:'clarification',status:'accepted',occurred_at:date,human_queued:false}]}
    assert.fail('Unexpected reported-payment SQL: '+sql.slice(0,150))
  },release(){}}}}),()=>date)
  for(let n=0;n<3&&!accepted;n++)await runtime.tick()
  assert.equal(accepted,true)
  assert.equal(reserves,1)
  assert.deepEqual(posts,[sign(saraReportedPaymentCopy)])
})

test('Meta renders the bound presentation but retains the exact native menu and identity controls',async()=>{
  const cfg={WHATSAPP_ATTENTION_ACCESS_TOKEN:'test-only-attention-token',WHATSAPP_ATTENTION_APP_SECRET:'test-only-app-secret',WHATSAPP_ATTENTION_VERIFY_TOKEN:'test-only-verify-token',
    WHATSAPP_ATTENTION_PHONE_NUMBER_ID:META_ATTENTION_LINE.phoneNumberId,WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:META_ATTENTION_LINE.wabaId,WHATSAPP_GRAPH_API_VERSION:'v25.0',
    WHATSAPP_ATTENTION_SEND_ENABLED:'true',WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED:'true',FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED:'true'}
  const now=Date.parse('2026-10-30T18:00:00Z'),recipient='573000000000',posted=[]
  const json=value=>new Response(JSON.stringify(value),{headers:{'content-type':'application/json'}})
  const adapter=createMetaAttentionAdapter({rateLimitGuard:unrestrictedMetaRateLimitFixture,env:cfg,now:()=>now,fetch:async(url,init)=>{
    const parsed=new URL(url)
    if(init.method==='POST'){
      posted.push(JSON.parse(init.body))
      return json({messaging_product:'whatsapp',contacts:[{input:recipient,wa_id:recipient}],messages:[{id:'wamid.dialogue-fixture'}]})
    }
    const scope={id:META_ATTENTION_LINE.phoneNumberId,display_phone_number:META_ATTENTION_LINE.displayPhone}
    return json(parsed.pathname.endsWith('/phone_numbers')?{data:[scope]}:scope)
  }})
  const common={recipient,attemptId:uuid(1),cutoverConfirmed:true,lastInboundAt:'2026-10-30T17:00:00Z'}
  let claims=0
  for(const canonical of [saraIdentifiedMenu,saraBirthyearOffer,saraPaymentHelp]){
    await adapter.sendSaraMenu({...common,text:sign(canonical),presentationText:sign('Con gusto te ayudo.\n\n'+canonical)},async()=>{claims++})
  }
  assert.equal(claims,3);assert.equal(posted[0].type,'interactive');assert.equal(posted[0].interactive.type,'list')
  assert.equal(posted[0].interactive.action.button,'Ver opciones')
  assert.equal(posted[1].type,'interactive');assert.equal(posted[1].interactive.type,'button')
  assert.equal(posted[1].interactive.action.buttons[0].reply.title,'VALIDAR IDENTIDAD')
  assert.equal(posted[2].type,'text')
  for(const [index,message] of posted.entries()){
    const canonical=[saraIdentifiedMenu,saraBirthyearOffer,saraPaymentHelp][index]
    assert.equal(message.type==='interactive'?message.interactive.body.text:message.text.body,sign('Con gusto te ayudo.\n\n'+canonical))
  }
})

test('CRM presents the actual sealed Sara copy while leaving stored canonical control text intact',()=>{
  const canonical=saraIdentifiedMenu,presentation='Con gusto. ¿Qué más deseas revisar?'
  const row={id:uuid(1),conversationId:uuid(2),direction:'outbound',text:canonical,presentationText:presentation,sentAt:new Date(),author:'Sara · MOVIL AI'}
  assert.equal(attentionMetaMessage(row).text,presentation)
  assert.equal(attentionMetaMessage({...row,direction:'inbound'}).text,canonical)
  assert.equal(attentionMetaReplyMessage({...row,authorName:row.authorName??row.author,createdAt:row.sentAt,status:'queued'}).text,presentation)
  assert.equal(row.text,canonical)
})
