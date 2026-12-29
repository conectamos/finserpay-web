import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {createAudioLabFixture} from './voice-collections-fixture.mjs'
import {installSaraDaptaModel,verifySaraDaptaModel,grantSaraDaptaModelRuntime,saraDaptaModelAccess} from '../scripts/movil-ai-mfin/sara-economic-model.mjs'
import {verifyVoiceResidentBoundary,saraDaptaRelease} from '../scripts/movil-ai-mfin/install-collections-live.mjs'
import {verifyVoiceCollections} from '../scripts/movil-ai-mfin/voice-collections-install.mjs'

const owner=['MCOL-S-'+'1'.repeat(32),'OWNER-REV-0001','a'.repeat(64)]
const phone='1162059967000416',waba='2148284059050848'
const catalog=JSON.parse(readFileSync(new URL('../lib/integraciones/movil-ai/collections-live/sara-economic-copy.json',import.meta.url),'utf8'))
const sales=JSON.parse(readFileSync(new URL('../lib/integraciones/movil-ai/collections-live/sofia-commercial-copy.json',import.meta.url),'utf8'))
const sarareply='¡Hola! Con gusto te ayudo. ¿Qué necesitas?'
const sofiaprefix='¡Hola! Qué gusto saludarte hoy.'

test('Dapta exact release separates dormant install from activation and rejects competing release pins',()=>{
 const sha='d'.repeat(40)
 const env={FINSER_MOVIL_SARA_DAPTA_RELEASE_COMMIT:sha,FINSER_MOVIL_SARA_DAPTA_RELEASE_PHASE:'install',
  RAILWAY_GIT_COMMIT_SHA:sha,FINSER_MOVIL_SARA_MODEL_ENABLED:'false',FINSER_MOVIL_SARA_DAPTA_ENABLED:'false',
  FINSER_MOVIL_COLLECTIONS_LIVE_ENABLED:'true',FINSER_MOVIL_COLLECTIONS_LIVE_RESIDENT_ENABLED:'true',
  FINSER_MOVIL_COLLECTIONS_LIVE_DISPATCHER:'finser-resident',FINSER_MOVIL_COLLECTIONS_LIVE_SCOPE_REF:owner[0],
  WHATSAPP_ATTENTION_SEND_ENABLED:'true',WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED:'true',
  WHATSAPP_ATTENTION_PHONE_NUMBER_ID:phone,WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:waba}
 assert.equal(saraDaptaRelease(env),'install')
 assert.throws(()=>saraDaptaRelease({...env,FINSER_MOVIL_SARA_DAPTA_ENABLED:'true'}),/dapta_release/)
 assert.throws(()=>saraDaptaRelease({...env,FINSER_MOVIL_COLLECTIONS_VOICE_RETRY_COMMIT:sha}),/dapta_release/)
 assert.throws(()=>saraDaptaRelease({...env,FINSER_DATACREDITO_SCORE_RANGE_RELEASE_COMMIT:sha}),/dapta_release/)
 assert.throws(()=>saraDaptaRelease({...env,FINSER_AUCO_CAPTURE_RECOVERY_RELEASE_COMMIT:sha}),/dapta_release/)
 assert.equal(saraDaptaRelease({...env,FINSER_DATACREDITO_SCORE_RANGE_RELEASE_COMMIT:'e'.repeat(40)}),'install')
 const endpoint='https://api.dapta.ai/api/7496b9a3ee788b2c/finser-pay-motor-conversacional-movil-ai-produccion'
 const key='Il1GJ-'+'x'.repeat(38)
 const enabled={...env,FINSER_MOVIL_SARA_DAPTA_RELEASE_PHASE:'activate',FINSER_MOVIL_SARA_DAPTA_ENABLED:'true',
  FINSER_MOVIL_SARA_DAPTA_DAILY_CREDITS:'1000',FINSER_MOVIL_SARA_DAPTA_FLOW_URL:endpoint+'?x-api-key='+key}
 assert.equal(saraDaptaRelease(enabled),'activate')
 for(const url of [endpoint+'?x-api-key='+key+'&extra=yes',endpoint,endpoint.replace('7496b9a3ee788b2c','wrong-workspace')+'?x-api-key='+key])
  assert.throws(()=>saraDaptaRelease({...enabled,FINSER_MOVIL_SARA_DAPTA_FLOW_URL:url}),/dapta_flow/)
 assert.throws(()=>saraDaptaRelease({...enabled,FINSER_MOVIL_SARA_DAPTA_DAILY_CREDITS:'10001'}),/dapta_flow/)
})

test('Dapta native ledger enforces cost, actor, provider gate, protected topics and sealed replies',async()=>{
 const {db}=await createAudioLabFixture({dormantModel:true})
 try{
  const q=async(sql,params=[])=> (await db.query(sql,params)).rows
  const hashes=async()=>q(`SELECT n.nspname,p.proname,encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') AS body,
    p.proacl::text,p.proowner::text,p.prosecdef,p.proconfig::text,p.provolatile
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE (n.nspname='movil_audio' AND p.proname='native_candidate')
       OR (n.nspname='movil_collections_live' AND p.proname IN ('reserve','start_send','finish_send','read_receipt')) ORDER BY 1,2`)
  const before=await hashes()
  await db.query('BEGIN')
  await installSaraDaptaModel(db)
  await installSaraDaptaModel(db)
  await verifySaraDaptaModel(db,{access:'dormant'})
  await verifyVoiceCollections(db,{access:'active'})
  await verifyVoiceResidentBoundary(db,true,false)
  await db.query('COMMIT')
  assert.deepEqual(await hashes(),before)
  assert.equal(await saraDaptaModelAccess(db),'dormant')
  await db.query('SET ROLE movil_collections_live_worker')
  await assert.rejects(q('SELECT * FROM movil_collections_live.sara_dapta_admit($1,$2,$3,$4,2,$5,30)',[...owner,randomUUID(),'morning_wellness']),{code:'42501'})
  await db.query('RESET ROLE')
  await db.query('BEGIN')
  await grantSaraDaptaModelRuntime(db)
  await grantSaraDaptaModelRuntime(db)
  await verifySaraDaptaModel(db,{access:'active'})
  await verifyVoiceResidentBoundary(db,true,true)
  await db.query('COMMIT')
  await verifyVoiceCollections(db,{access:'active'})
  assert.deepEqual(await hashes(),before)
  assert.equal((await q("SELECT movil_collections_model.dapta_is_social_copy($1) AS allowed",[sarareply]))[0].allowed,true)
  assert.equal((await q("SELECT movil_collections_model.dapta_is_social_copy($1) AS allowed",[sofiaprefix]))[0].allowed,true)
  for(const bad of ['Ana vive aquí','Paga $100','https://ejemplo.test','\nHola','Hola '])assert.equal((await q("SELECT movil_collections_model.dapta_is_social_copy($1) AS allowed",[bad]))[0].allowed,false)
  const add=async(text,attachment=null)=>{
   const id=randomUUID(),conv=randomUUID(),wamid='wamid.'+id,contact='573000000099'
   await q(`INSERT INTO public."AttentionConversation"(id,channel,"metaManaged",phone,status,mode,version)
      VALUES($1,'whatsapp',true,$2,'pending','ai',1)`,[conv,'+'+contact])
   await q('INSERT INTO public."AttentionMetaBinding" VALUES($1,$2,$3,$4)',[conv,phone,waba,contact])
   await q(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,"metaPhoneNumberId","metaWamid",text,"sentAt",attachment)
      VALUES($1,$2,'meta:'||$3,'inbound',$4,$3,$5,clock_timestamp(),$6::jsonb)`,[id,conv,wamid,phone,text,JSON.stringify(attachment)])
   await q(`UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1),version=version+1 WHERE id=$2`,[id,conv])
   return {id,conv,wamid}
  }
  const first=await add('Hola cómo estás buen día'),second=await add('Cuánto cuesta un celular'),third=await add('Cuánto cuesta un celular')
  const protectedRows=[]
  for(const [text,attachment] of [['¿Cuánto debo de mi cuota?',null],['Quiero mi recibo',null],['Necesito una prórroga',null],
    ['Hola',{kind:'audio'}],['No enviar mensajes',null],['Cuánto cuesta iPhone 13',null]])protectedRows.push(await add(text,attachment))
  await q("SELECT set_config('finser.sofia_commercial_mode','v1',false)")
  await db.query('SET ROLE movil_collections_live_worker')
  try{
   const observe=async(row)=>(await q('SELECT * FROM movil_collections_live.observe($1,$2,$3)',owner)).find(item=>item.inbound_id===row.id)
   const entry=catalog.find(item=>item.descriptor==='morning_wellness')
   const mode=async(value,provider)=>q("SELECT set_config('finser.sara_model_mode',$1,false),set_config('finser.sara_model_provider',$2,false)",[value,provider])
   const admit=async(row,descriptor,version=2,cap=30,proof=owner[2])=>q('SELECT * FROM movil_collections_live.sara_dapta_admit($1,$2,$3,$4,$5,$6,$7::bigint)',[owner[0],owner[1],proof,row.id,version,descriptor,cap])
   const settle=async(ref,text,proof=owner[2])=>(await q('SELECT movil_collections_live.sara_dapta_settle($1,$2,$3,$4,$5) AS chosen',[owner[0],owner[1],proof,ref,text]))[0].chosen
   const reserve=async(row,kind,text)=>q('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',[...owner,row.id,2,'DAPTA-'+row.id,'d'.repeat(64),kind,text,null,null])
   await mode('v1','')
   assert.deepEqual(await admit(first,entry.descriptor),[])
   await mode('v1','dapta-v1')
   assert.deepEqual(await admit(first,entry.descriptor,1),[])
   assert.deepEqual(await admit(first,entry.descriptor,2,30,'f'.repeat(64)),[])
   for(const row of protectedRows){
    assert.deepEqual(await admit(row,entry.descriptor),[])
    assert.deepEqual(await admit(row,'sales_ask_model'),[])
   }
   const [one]=await admit(first,entry.descriptor)
   assert.ok(one.reservation_ref)
   assert.deepEqual(await admit(first,entry.descriptor),[])
   assert.equal(await settle(one.reservation_ref,sarareply,'f'.repeat(64)),false)
   assert.equal(await settle(one.reservation_ref,sarareply),true)
   assert.equal(await settle(one.reservation_ref,sarareply),false)
   assert.equal((await observe(first)).reply_text,sarareply)
   assert.deepEqual(await reserve(first,'greeting','Hola, otra respuesta'),[])
   const [out]=await reserve(first,'greeting',sarareply)
   assert.equal(out.result,'reserved')
   await mode('','')
   assert.equal((await q('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS started',[...owner,out.outbox_id,out.lease_token]))[0].started,true)
   assert.equal((await q('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS started',[...owner,out.outbox_id,out.lease_token]))[0].started,false)
   await mode('v1','dapta-v1')
   assert.equal((await observe(second)).action_kind,'sales')
   assert.equal((await observe(second)).reply_text,sales.askModel)
   const [two]=await admit(second,'sales_ask_model')
   assert.ok(two.reservation_ref)
   assert.equal(await settle(two.reservation_ref,sofiaprefix),true)
   const full=sofiaprefix+'\n\n'+sales.askModel
   assert.equal((await observe(second)).reply_text,full)
   assert.deepEqual(await reserve(second,'sales',sofiaprefix),[])
   const [outSale]=await reserve(second,'sales',full)
   assert.equal(outSale.result,'reserved')
   await mode('','')
   assert.equal((await q('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS started',[...owner,outSale.outbox_id,outSale.lease_token]))[0].started,true)
   await mode('v1','dapta-v1')
   const [three]=await admit(third,'sales_ask_model')
   assert.ok(three.reservation_ref)
   assert.equal(await settle(three.reservation_ref,'¿Qué necesitas?'),false)
   assert.deepEqual(await admit(third,'sales_ask_model'),[])
   assert.equal((await observe(third)).reply_text,sales.askModel)
   await assert.rejects(q('SELECT * FROM movil_collections_model.dapta_attempt'),{code:'42501'})
  }finally{await db.query('RESET ROLE')}
  const [total]=await q('SELECT limit_credits::int,spent_credits::int FROM movil_collections_model.dapta_daily_budget')
  assert.deepEqual(total,{limit_credits:30,spent_credits:30})
  const [attempts]=await q('SELECT count(*)::int n FROM movil_collections_model.dapta_attempt')
  assert.equal(attempts.n,3)
  const [old]=await q('SELECT count(*)::int n FROM movil_collections_model.attempt')
  assert.equal(old.n,0)
  const sale=(await q('SELECT "authorName",text FROM public."AttentionMetaOutbox" WHERE "conversationId"=$1',[second.conv]))[0]
  assert.deepEqual(sale,{authorName:'Sofía · MOVIL AI',text:sofiaprefix+'\n\n'+sales.askModel})
 }finally{await db.close()}
})
