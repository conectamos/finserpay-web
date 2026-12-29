import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {createJiti} from 'jiti'
import {createAudioLabFixture} from './voice-collections-fixture.mjs'

const jiti=createJiti(import.meta.url)
const {createCollectionsLiveExecutor}=await jiti.import('../lib/integraciones/movil-ai/collections-live/executor.ts')
const {createScopedVoiceStore,createVoiceTranscriptionRunner}=await jiti.import('../lib/integraciones/movil-ai/collections-live/voice-transcription-runner.ts')
const bytes=Buffer.from('OggS synthetic bytes, not real audio')
const sha256=createHash('sha256').update(bytes).digest('hex')
const transcript='Hola, me interesa comprar un iPhone 13. De cuánto sería la cuota inicial.'
const reply='¡Claro! Para revisar la cuota inicial del iPhone 13, ¿qué capacidad de almacenamiento prefieres?'

test('initial dormant installation preserves incumbent permissions; proof-stage transition grants only exact audio functions',async()=>{
  const f=await createAudioLabFixture({sha256,grantRuntime:false,dormantModel:true})
  try{
    const voice=await import('../scripts/movil-ai-mfin/voice-collections-install.mjs')
    const release=await import('../scripts/movil-ai-mfin/install-collections-live.mjs')
    assert.equal(await voice.verifyVoiceWorkerAccess(f.db),'dormant')
    await release.verifyVoiceResidentBoundary(f.db,false)
    const worker=scoped(f.db,'movil_collections_live_worker')
    const observed=(await worker('SELECT * FROM movil_collections_live.observe($1,$2,$3)',f.ownerArgs)).rows
    assert.equal(observed[0].inbound_id,f.inboundId);assert.equal(observed[0].action_kind,'handoff')
    await assert.rejects(worker('SELECT * FROM movil_audio.discover($1,$2,$3)',f.ownerArgs))
    for(let i=0;i<2;i++){
      await f.db.query('BEGIN');await release.activateVoiceCollectionsAccessInTransaction(f.db,f.approval);await f.db.query('COMMIT')
    }
    assert.equal(await voice.verifyVoiceWorkerAccess(f.db),'active')
    await assert.rejects(release.verifyVoiceResidentBoundary(f.db,false),'the incumbent must be replaced before the grant')
    await (await import('../scripts/movil-ai-mfin/sara-economic-model.mjs')).verifySaraEconomicModel(f.db)
    await f.db.query("SELECT set_config('finser.movil_audio_mode','owner-test-v1',false)")
    assert.deepEqual((await worker('SELECT * FROM movil_audio.discover($1,$2,$3)',f.ownerArgs)).rows,[{inbound_id:f.inboundId}])
    assert.equal((await worker('SELECT * FROM movil_audio.claim($1,$2,$3,$4,$5)',[...f.ownerArgs,f.inboundId,'12345678-1234-4123-8123-123456789abc'])).rows.length,1)
    await f.db.query('BEGIN');await assert.rejects(release.activateVoiceCollectionsAccessInTransaction(f.db,f.approval));await f.db.query('ROLLBACK')
  }finally{await f.db.close()}
})

function scoped(db,role){return async(sql,params=[])=>{
  await db.query('SET ROLE '+role)
  try{return await db.query(sql,params)}finally{await db.query('RESET ROLE')}
}}
async function setup(options={}){
  const f=await createAudioLabFixture({sha256,...options})
  const {db,owner,ownerArgs,inboundId}=f
  await db.query("SELECT set_config('finser.sofia_commercial_mode','v1',false)")
  assert.deepEqual(f.markerCandidate,[],'Exact pinned signed marker creates no reply')
  const query=scoped(db,'movil_collections_live_worker')
  const one=async(sql,args)=>(await query(sql,args)).rows[0]??null
  const source={
    async observe(){return (await query('SELECT * FROM movil_collections_live.observe($1,$2,$3)',ownerArgs)).rows},
    async reserve(_owner,row,claim){return one('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4::uuid,$5,$6,$7,$8,$9,$10,$11)',[...ownerArgs,row.inbound_id,row.conversation_version,claim.claimRef,claim.actionDigest,row.action_kind,row.reply_text,null,null])},
    async start(_owner,id,lease){return (await one('SELECT movil_collections_live.start_send($1,$2,$3,$4::uuid,$5::uuid) AS started',[...ownerArgs,id,lease]))?.started===true},
    async finish(_owner,id,lease,providerId,uncertain){return (await one('SELECT movil_collections_live.finish_send($1,$2,$3,$4::uuid,$5::uuid,$6,$7) AS state',[...ownerArgs,id,lease,providerId,uncertain])).state},
    async receipt(_owner,claim){return one('SELECT * FROM movil_collections_live.read_receipt($1,$2,$3,$4,$5)',[...ownerArgs,claim.claimRef,claim.actionDigest])},
  }
  let calls=0
  const runner=(text=transcript,audio=bytes)=>createVoiceTranscriptionRunner({enabled:true,jobReferenceKey:Buffer.alloc(32,9),store:createScopedVoiceStore({query:scoped(db,'movil_collections_live_worker'),owner,inboundId}),
    async download(){return{bytes:audio,mimeType:'audio/ogg',status:200}},
    async transcribe(input){calls++;assert.equal(input.sha256,sha256);assert.equal(Object.hasOwn(input,'inboundId'),false);return{text,confidence:.9,durationMs:6000}},
  })
  const posts=[]
  const executor=(beforeReserve=async()=>{},beforeStart=async()=>{},voiceEnabled=true)=>createCollectionsLiveExecutor({enabled:true,commercialEnabled:true,voiceEnabled,source,referenceKey:Buffer.alloc(32,3),provider:{
    verifyConnection:beforeReserve,async sendText(input,beforePost){await beforeStart();await beforePost();posts.push(input);return{providerMessageId:posts.length===1?'wamid.labvoice':'wamid.labvoice'+posts.length,recipient:input.recipient}},
  }})
  const count=async(table)=>(await db.query('SELECT count(*)::int AS n FROM '+table)).rows[0].n
  return{...f,source,runner,executor,posts,count,calls:()=>calls}
}

async function assignToHumanQueue(f,minutes=25){
  await f.db.query(`UPDATE public."AttentionConversation" SET status='open',mode='human_requested',
    "assigneeKey"='analyst:51',"assigneeUserId"=51 WHERE id=$1`,[f.conversationId])
  await f.db.query(`INSERT INTO public."AttentionAudit"("conversationId",action,"createdAt","actorKind")
    VALUES($1,'CONVERSATION_HUMAN_REQUEST',clock_timestamp()-($2::int*interval '1 minute'),'system')`,[f.conversationId,minutes])
}

async function repairActiveVoice(f){
  const {activateVoiceCollectionsAccessInTransaction}=await import('../scripts/movil-ai-mfin/install-collections-live.mjs')
  await f.db.query('BEGIN')
  try{
    await activateVoiceCollectionsAccessInTransaction(f.db,f.approval)
    await f.db.query('COMMIT')
  }catch(error){await f.db.query('ROLLBACK');throw error}
}

async function discover(f){
  return (await scoped(f.db,'movil_collections_live_worker')('SELECT * FROM movil_audio.discover($1,$2,$3)',f.ownerArgs)).rows
}

async function previousFallbackFixture({priorJob=true,legacyLookupCopy=false}={}){
  const f=await setup({dormantModel:true,legacyLookupCopy,...(priorJob?{}:{sha256:''})})
  if(priorJob)await assignToHumanQueue(f,25)
  await repairActiveVoice(f)
  if(priorJob)assert.equal(await f.runner(transcript,Buffer.from('invalid synthetic media')).tick(),'held')
  const first=await f.executor().tick(f.owner)
  assert.equal(first.accepted,1)
  assert.equal(f.posts.length,1)
  assert.match(f.posts[0].text,/Recibí tu audio, pero no lo pude entender/)
  const reply=(await f.db.query('SELECT o."messageId" AS id,o.id AS outbox FROM movil_collections_live.turn t JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id WHERE t.inbound_id=$1',[f.inboundId])).rows[0]
  await f.db.query(`UPDATE public."AttentionMetaOutbox" SET status='read',"deliveryAt"=clock_timestamp() WHERE id=$1`,[reply.outbox])
  await f.db.query(`UPDATE public."AttentionMessage" SET "deliveryStatus"='read' WHERE id=$1`,[reply.id])
  const targetId=randomUUID(),wamid='wamid.'+targetId
  await f.db.query(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt","metaWamid","metaPhoneNumberId",attachment)
    VALUES($1,$2,$3,'inbound','',clock_timestamp(),$4,'1162059967000416',$5::jsonb)`,[targetId,f.conversationId,'meta:'+wamid,wamid,
    JSON.stringify({kind:'audio',mediaId:'123456789002',mimeType:'audio/ogg',sha256})])
  await f.db.query(`UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$2),version=version+1 WHERE id=$1`,[f.conversationId,targetId])
  const approvedAt=(await f.db.query('SELECT clock_timestamp() AS now')).rows[0].now.toISOString()
  return {...f,reply,targetId,retryConfig:{...f.approval,markerId:f.markerId,previousAudioId:f.inboundId,previousReplyId:reply.id,targetId,
    approvedAt,retryExpiresAt:new Date(Date.parse(approvedAt)+600000).toISOString(),approvalDigest:'a'.repeat(64)}}
}

async function retryTransaction(f,action){
  await f.db.query('BEGIN')
  try{const result=await action(f.db,f.retryConfig);await f.db.query('COMMIT');return result}
  catch(error){await f.db.query('ROLLBACK');throw error}
}

test('exact owner retry remains dormant until a separate authority grants only the second note, then Sofía sends once',async()=>{
  const f=await previousFallbackFixture()
  try{
    const retry=await import('../scripts/movil-ai-mfin/voice-owner-retry.mjs')
    assert.equal(await f.count('movil_audio.job'),1)
    assert.equal(await f.count('movil_audio.consent'),1)
    const old=(await f.db.query('SELECT inbound_id,grant_ref,status,failure_code,finished_at FROM movil_audio.job')).rows[0]
    assert.equal(old.status,'rejected')
    assert.deepEqual(await discover(f),[])
    assert.deepEqual(await retryTransaction(f,retry.installOwnerRetrySchema),{priorJobs:1})
    await retry.verifyRetryDormant(f.db)
    assert.equal(await f.count('movil_audio.owner_retry_authority'),0)
    assert.deepEqual(await discover(f),[])
    assert.deepEqual(await retryTransaction(f,retry.activateOwnerRetry),{priorJobs:1,attemptSlot:2})
    await f.db.query("SET statement_timeout='3000ms'")
    await f.db.query(`UPDATE public."AttentionMessage" SET text='retirar autorización' WHERE id=$1`,[f.markerId])
    assert.deepEqual(await discover(f),[])
    await f.db.query(`UPDATE public."AttentionMessage" SET text='AUTORIZO PRUEBA DE AUDIO MOVIL AI' WHERE id=$1`,[f.markerId])
    await f.db.query(`UPDATE public."AttentionMetaOutbox" SET status='uncertain' WHERE id=$1`,[f.reply.outbox])
    assert.deepEqual(await discover(f),[])
    await f.db.query(`UPDATE public."AttentionMetaOutbox" SET status='read' WHERE id=$1`,[f.reply.outbox])
    assert.deepEqual(await discover(f),[{inbound_id:f.targetId}])
    const runner=createVoiceTranscriptionRunner({enabled:true,jobReferenceKey:Buffer.alloc(32,9),store:createScopedVoiceStore({query:scoped(f.db,'movil_collections_live_worker'),owner:f.owner,inboundId:f.targetId}),
      async download(){return {bytes,mimeType:'audio/ogg',status:200}},async transcribe(){return{text:transcript,confidence:.9,durationMs:6000}}})
    assert.equal(await runner.tick(),'completed')
    assert.equal((await f.executor().tick(f.owner)).accepted,1)
    assert.equal(f.posts.length,2)
    assert.match(f.posts[1].text,/Sofía/)
    assert.match(f.posts[1].text,/cuota inicial/)
    assert.deepEqual((await f.db.query('SELECT inbound_id,grant_ref,status,failure_code,finished_at FROM movil_audio.job WHERE attempt_slot=1')).rows[0],old)
    const grants=(await f.db.query('SELECT native_inbound_id,authority_kind,retry_authority_id FROM movil_audio.consent ORDER BY authority_kind')).rows
    assert.deepEqual(grants,[{native_inbound_id:f.markerId,authority_kind:'native-marker',retry_authority_id:null},
      {native_inbound_id:f.targetId,authority_kind:'owner-chat-retry',retry_authority_id:f.targetId}])
    assert.equal(await runner.tick(),'idle')
    assert.equal((await f.executor().tick(f.owner)).accepted,0)
    assert.equal(f.posts.length,2)
    assert.equal(await f.count('movil_audio.job'),2)
    const thirdMarker=randomUUID(),thirdAudio=randomUUID()
    for(const [id,text,attachment] of [[thirdMarker,'AUTORIZO PRUEBA DE AUDIO MOVIL AI',null],[thirdAudio,'',JSON.stringify({kind:'audio',mimeType:'audio/ogg',mediaId:'123456789003',sha256})]]){
      const wamid='wamid.'+id
      await f.db.query(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt","metaWamid","metaPhoneNumberId",attachment)
        VALUES($1,$2,$3,'inbound',$4,clock_timestamp(),$5,'1162059967000416',$6::jsonb)`,[id,f.conversationId,'meta:'+wamid,text,wamid,attachment])
    }
    await f.db.query(`UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$2) WHERE id=$1`,[f.conversationId,thirdAudio])
    assert.deepEqual(await discover(f),[])
  }finally{await f.db.close()}
})

test('exact owner retry can occupy the first slot if no prior job was created',async()=>{
  const f=await previousFallbackFixture({priorJob:false})
  try{
    const retry=await import('../scripts/movil-ai-mfin/voice-owner-retry.mjs')
    assert.equal(await f.count('movil_audio.job'),0)
    assert.equal(await f.count('movil_audio.consent'),0)
    assert.deepEqual(await retryTransaction(f,retry.installOwnerRetrySchema),{priorJobs:0})
    assert.deepEqual(await retryTransaction(f,retry.activateOwnerRetry),{priorJobs:0,attemptSlot:1})
    assert.deepEqual(await discover(f),[{inbound_id:f.targetId}])
    const runner=createVoiceTranscriptionRunner({enabled:true,jobReferenceKey:Buffer.alloc(32,9),store:createScopedVoiceStore({query:scoped(f.db,'movil_collections_live_worker'),owner:f.owner,inboundId:f.targetId}),
      async download(){return {bytes,mimeType:'audio/ogg',status:200}},async transcribe(){return{text:transcript,confidence:.9,durationMs:6000}}})
    assert.equal(await runner.tick(),'completed')
    assert.equal((await f.executor().tick(f.owner)).accepted,1)
    assert.match(f.posts[1].text,/Sofía/)
    assert.equal(await f.count('movil_audio.job'),1)
    assert.equal((await f.db.query('SELECT attempt_slot FROM movil_audio.job')).rows[0].attempt_slot,1)
  }finally{await f.db.close()}
})

test('Dapta upgrade and credit lookup correction preserve exact voice retry, commercial continuity and permissions',async()=>{
 const f=await previousFallbackFixture({priorJob:false,legacyLookupCopy:true})
 try{
  const retry=await import('../scripts/movil-ai-mfin/voice-owner-retry.mjs')
  const economic=await import('../scripts/movil-ai-mfin/sara-economic-model.mjs')
  const commercial=await import('../scripts/movil-ai-mfin/sara-commercial-routing.mjs')
  const release=await import('../scripts/movil-ai-mfin/install-collections-live.mjs')
  await retryTransaction(f,retry.installOwnerRetrySchema)
  await retryTransaction(f,retry.activateOwnerRetry)
  const manifest=async()=> (await f.db.query('SELECT signature,function_sha FROM movil_audio.owner_retry_manifest ORDER BY signature')).rows
  const voiceManifest=async()=> (await f.db.query('SELECT * FROM movil_audio.manifest')).rows
  const before=await manifest(),voiceBefore=await voiceManifest()
  await retryTransaction(f,async db=>{
   await economic.installSaraDaptaModel(db)
   await commercial.installSofiaDaptaContinuity(db)
  })
  await retry.verifyRetrySchema(f.db)
  await release.verifyVoiceResidentBoundary(f.db,true,false)
  await release.verifyVoiceOwnerRetryBoundary(f.db)
  const after=await manifest()
  assert.deepEqual(after.filter((item,index)=>item.function_sha!==before[index].function_sha).map(item=>item.signature),
    ['movil_collections_live.candidate(text,text,text,uuid,uuid)'])
  assert.deepEqual(await voiceManifest(),voiceBefore)
  await retryTransaction(f,economic.grantSaraDaptaModelRuntime)
  await release.verifyVoiceResidentBoundary(f.db,true,true)
  await release.verifyVoiceOwnerRetryBoundary(f.db)
  await retry.verifyRetrySchema(f.db)
  assert.deepEqual(await manifest(),after)
  const {installSaraCreditLookupCopy,installSaraHistoricalCreditRead}=await import('../scripts/movil-ai-mfin/sara-natural-conversation.mjs')
  const snapshot=async()=>(await f.db.query(`SELECT p.oid::regprocedure::text AS signature,p.prosrc AS body,p.proowner::text AS owner,p.proacl::text AS acl,
    p.procost AS cost,p.prorows AS estimate,p.provolatile AS volatility,p.prosecdef AS definer,p.proconfig::text AS config
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname IN ('movil_collections_live','movil_audio','movil_collections_identity','movil_collections_model') ORDER BY p.oid`)).rows
  const beforeLookup=await snapshot()
  const jobs=await f.count('movil_audio.job'),consents=await f.count('movil_audio.consent'),authority=await f.count('movil_audio.owner_retry_authority')
  const daptaAttempts=await f.count('movil_collections_model.dapta_attempt')
  const previous='No pude confirmar un crédito de FINSER PAY con la cédula que compartiste. ¿Puedes revisar el número o decirme con qué entidad tienes tu financiación?'
  const {saraCreditLookupUnverified:current}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts')
  assert.equal(beforeLookup.filter(row=>row.body.includes(previous)).length,3)
  await retryTransaction(f,installSaraCreditLookupCopy)
  await retryTransaction(f,installSaraCreditLookupCopy)
  assert.deepEqual(await snapshot(),beforeLookup.map(row=>({...row,body:row.body.replaceAll(previous,current)})))
  await f.db.query('ALTER TABLE public."Credito" ADD COLUMN "equalityService" text, ADD COLUMN "contratoSnapshot" jsonb')
  const beforeHistorical=await snapshot()
  await retryTransaction(f,installSaraHistoricalCreditRead)
  await retryTransaction(f,installSaraHistoricalCreditRead)
  const afterHistorical=await snapshot()
  assert.deepEqual(afterHistorical.filter((item,index)=>item.body!==beforeHistorical[index].body).map(item=>item.signature),
    ['movil_collections_identity.read_bundle(text,text,text,uuid,uuid)'])
  assert.deepEqual(afterHistorical.map(({body,...metadata})=>metadata),beforeHistorical.map(({body,...metadata})=>metadata))
  await retry.verifyRetrySchema(f.db)
  await economic.verifySaraDaptaModel(f.db,{access:'active'})
  await commercial.verifySofiaDaptaContinuity(f.db)
  await release.verifyVoiceResidentBoundary(f.db,true,true)
  assert.deepEqual((await manifest()).filter((item,index)=>item.function_sha!==after[index].function_sha).map(item=>item.signature),
    ['movil_audio.native_candidate(text,text,text,uuid,uuid)','movil_collections_live.start_send(text,text,text,uuid,uuid)'])
  assert.equal(await f.count('movil_audio.job'),jobs)
  assert.equal(await f.count('movil_audio.consent'),consents)
  assert.equal(await f.count('movil_audio.owner_retry_authority'),authority)
  assert.equal(await f.count('movil_collections_model.dapta_attempt'),daptaAttempts)
  assert.deepEqual(await discover(f),[{inbound_id:f.targetId}])
  const runner=createVoiceTranscriptionRunner({enabled:true,jobReferenceKey:Buffer.alloc(32,9),store:createScopedVoiceStore({query:scoped(f.db,'movil_collections_live_worker'),owner:f.owner,inboundId:f.targetId}),
    async download(){return {bytes,mimeType:'audio/ogg',status:200}},async transcribe(){return{text:transcript,confidence:.9,durationMs:6000}}})
  assert.equal(await runner.tick(),'completed')
  assert.equal((await f.executor().tick(f.owner)).accepted,1)
  assert.match(f.posts[1].text,/Sofía/)
  assert.equal(await runner.tick(),'idle')
  assert.equal((await f.executor().tick(f.owner)).accepted,0)
 }finally{await f.db.close()}
})

test('exact owner retry cannot activate if prior receipt changes or a newer message withdraws the target',async()=>{
  const f=await previousFallbackFixture()
  try{
    const retry=await import('../scripts/movil-ai-mfin/voice-owner-retry.mjs')
    await retryTransaction(f,retry.installOwnerRetrySchema)
    await f.db.query(`UPDATE public."AttentionMetaOutbox" SET status='uncertain' WHERE id=$1`,[f.reply.outbox])
    await assert.rejects(retryTransaction(f,retry.activateOwnerRetry),/FINSER_AUDIO_RETRY_SOURCE/)
    await f.db.query(`UPDATE public."AttentionMetaOutbox" SET status='read' WHERE id=$1`,[f.reply.outbox])
    const newer=randomUUID(),wamid='wamid.'+newer
    await f.db.query(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt","metaWamid","metaPhoneNumberId")
      VALUES($1,$2,$3,'inbound','no enviar mensajes',clock_timestamp(),$4,'1162059967000416')`,[newer,f.conversationId,'meta:'+wamid,wamid])
    await f.db.query(`UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$2) WHERE id=$1`,[f.conversationId,newer])
    await assert.rejects(retryTransaction(f,retry.activateOwnerRetry),/FINSER_AUDIO_RETRY_SOURCE/)
    assert.equal(await f.count('movil_audio.owner_retry_authority'),0)
    assert.equal(await f.count('movil_audio.job'),1)
  }finally{await f.db.close()}
})

test('active release repairs assigned, aged voice test without modifying other guards or duplicating Sofía dispatch',async()=>{
  const f=await setup({dormantModel:true})
  try{
    await assignToHumanQueue(f)
    assert.deepEqual(await discover(f),[],'reproduce the original human_requested audio exclusion')
    const manifest=async()=>(await f.db.query('SELECT * FROM movil_audio.manifest')).rows[0]
    const before=await manifest()
    await repairActiveVoice(f)
    const after=await manifest()
    assert.notEqual(after.native_sha,before.native_sha)
    assert.deepEqual({...after,native_sha:before.native_sha},before)
    await repairActiveVoice(f)
    assert.deepEqual(await manifest(),after)
    const {verifyVoiceWorkerAccess}=await import('../scripts/movil-ai-mfin/voice-collections-install.mjs')
    assert.equal(await verifyVoiceWorkerAccess(f.db),'active')
    assert.deepEqual(await discover(f),[{inbound_id:f.inboundId}])
    assert.equal(await f.runner().tick(),'completed')
    assert.deepEqual(await f.executor().tick(f.owner),{observed:1,accepted:1,held:0})
    assert.equal(f.posts[0].text,'*Sofía · MOVIL AI:*\n'+reply)
    assert.equal((await f.db.query('SELECT action_kind FROM movil_collections_live.turn')).rows[0].action_kind,'sales')
    assert.equal(await f.count('movil_audio.job'),1)
    assert.equal(await f.count('movil_audio.consent'),1)
    assert.deepEqual(await f.executor().tick(f.owner),{observed:0,accepted:0,held:0})
    assert.equal(f.posts.length,1)
    assert.equal(f.calls(),1)
  }finally{await f.db.close()}
})

test('assigned voice exception requires exact signed, fresh owner marker and native media; text remains subject to current resume policy',async()=>{
  const f=await setup({dormantModel:true})
  try{
    await assignToHumanQueue(f)
    await repairActiveVoice(f)
    const privateCandidate=async()=>(await f.db.query('SELECT * FROM movil_audio.native_candidate($1,$2,$3,$4,NULL)',[...f.ownerArgs,f.inboundId])).rows
    const assertBlocked=async()=>{
      assert.deepEqual(await discover(f),[])
      assert.deepEqual(await privateCandidate(),[])
      assert.equal(await f.count('movil_audio.job'),0)
      assert.equal(await f.count('movil_audio.consent'),0)
    }
    await f.db.query("SELECT set_config('finser.movil_audio_mode','',false)")
    await assertBlocked()
    await f.db.query("SELECT set_config('finser.movil_audio_mode','owner-test-v1',false)")
    await f.db.query('UPDATE public."AttentionMessage" SET text=$1 WHERE id=$2',['Hola',f.markerId])
    await assertBlocked()
    await f.db.query('UPDATE public."AttentionMessage" SET text=$1 WHERE id=$2',['AUTORIZO PRUEBA DE AUDIO MOVIL AI',f.markerId])
    await f.db.query('UPDATE public."AttentionMessage" SET "externalId"=$1 WHERE id=$2',['unverified-marker',f.markerId])
    await assertBlocked()
    await f.db.query('UPDATE public."AttentionMessage" SET "externalId"=\'meta:\'||"metaWamid" WHERE id=$1',[f.markerId])
    await f.db.query('UPDATE public."AttentionMessage" SET "metaPhoneNumberId"=$1 WHERE id=$2',['1234567890',f.markerId])
    await assertBlocked()
    await f.db.query('UPDATE public."AttentionMessage" SET "metaPhoneNumberId"=(SELECT "metaPhoneNumberId" FROM public."AttentionMessage" WHERE id=$1) WHERE id=$2',[f.inboundId,f.markerId])
    await f.db.query("UPDATE movil_audio.gate SET recipient_key='573000000002'")
    await assertBlocked()
    await f.db.query('UPDATE movil_audio.gate SET recipient_key=$1',[f.approval.recipient])
    const markerAt=(await f.db.query('SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1',[f.markerId])).rows[0].sentAt
    const approvedAt=(await f.db.query('SELECT approved_at FROM movil_audio.gate')).rows[0].approved_at
    await f.db.query("UPDATE movil_audio.gate SET approved_at=clock_timestamp()-interval '30 minutes'")
    await f.db.query('UPDATE public."AttentionMessage" SET "sentAt"=clock_timestamp()-interval \'21 minutes\' WHERE id=$1',[f.markerId])
    await assertBlocked()
    await f.db.query('UPDATE public."AttentionMessage" SET "sentAt"=$1 WHERE id=$2',[markerAt,f.markerId])
    await f.db.query('UPDATE movil_audio.gate SET approved_at=$1',[approvedAt])
    const audio=(await f.db.query('SELECT attachment FROM public."AttentionMessage" WHERE id=$1',[f.inboundId])).rows[0].attachment
    for(const attachment of [{...audio,kind:'image'},{...audio,mimeType:'audio/mp4'},{...audio,sha256:null}]){
      await f.db.query('UPDATE public."AttentionMessage" SET attachment=$1::jsonb WHERE id=$2',[JSON.stringify(attachment),f.inboundId])
      await assertBlocked()
    }
    await f.db.query('UPDATE public."AttentionMessage" SET attachment=NULL,text=$1 WHERE id=$2',['Hola',f.inboundId])
    assert.equal((await privateCandidate())[0].action_kind,'greeting','ordinary aged text uses the existing policy')
    assert.deepEqual(await discover(f),[])
    await f.db.query('UPDATE public."AttentionMessage" SET attachment=$1::jsonb,text=\'\' WHERE id=$2',[JSON.stringify(audio),f.inboundId])
    assert.deepEqual(await discover(f),[{inbound_id:f.inboundId}])
  }finally{await f.db.close()}
})

test('recent human activity blocks assigned audio until an authorized administrator explicitly returns it to institutional AI',async()=>{
  const f=await setup({dormantModel:true})
  try{
    await assignToHumanQueue(f,1)
    await repairActiveVoice(f)
    assert.deepEqual(await discover(f),[])
    await f.db.exec(`INSERT INTO public."Rol"(id,nombre) VALUES(1,'ADMIN'),(2,'ANALISTA_APROBACION');
      INSERT INTO public."Aliado"(id,activo,codigo) VALUES(1,true,'FINSERPAY');
      INSERT INTO public."Sede"(id,"aliadoId",activa) VALUES(1,1,true);
      INSERT INTO public."Usuario"(id,nombre,activo,"rolId","sedeId") VALUES(1,'Administrator',true,1,1),(51,'Agente IA',true,2,1)`)
    await f.db.query(`INSERT INTO public."AttentionAudit"("conversationId",action,"createdAt","actorKind","userId",metadata)
      VALUES($1,'CONVERSATION_TRANSFER',clock_timestamp(),'user',1,'{"assigneeKey":"analyst:51"}'::jsonb)`,[f.conversationId])
    assert.deepEqual(await discover(f),[{inbound_id:f.inboundId}])
    await f.db.query('UPDATE public."Usuario" SET activo=false WHERE id=1')
    assert.deepEqual(await discover(f),[],'inactive administrator cannot authorize an explicit return')
  }finally{await f.db.close()}
})

test('voice uses original native inbound, actual guarded reservation and accepted outbox once',async()=>{
  const f=await setup()
  try{
    const sql='SELECT text,attachment,"metaWamid" FROM public."AttentionMessage" WHERE id=$1'
    const original=(await f.db.query(sql,[f.inboundId])).rows[0]
    assert.equal(original.text,'')
    assert.deepEqual(await f.executor().tick(f.owner),{observed:0,accepted:0,held:0})
    assert.equal(await f.count('movil_audio.consent'),0)
    assert.deepEqual((await f.db.query('SELECT * FROM movil_audio.discover($1,$2,$3)',f.ownerArgs)).rows,[{inbound_id:f.inboundId}])
    assert.equal(await f.runner().tick(),'completed');assert.equal(await f.runner().tick(),'idle');assert.equal(f.calls(),1)
    const [row]=await f.source.observe();assert.equal(row.inbound_id,f.inboundId);assert.equal(row.reply_text,reply)
    assert.equal((await f.executor(undefined,undefined,false).observe(f.owner)).status,'blocked')
    assert.equal(await f.source.reserve(f.owner,{...row,reply_text:reply+' Crédito aprobado.'},{claimRef:'LAB-forged-claim',actionDigest:'d'.repeat(64)}),null)
    assert.deepEqual(await f.executor().tick(f.owner),{observed:1,accepted:1,held:0})
    assert.equal(f.posts[0].replyToId,original.metaWamid);assert.equal(f.posts[0].text,'*Sofía · MOVIL AI:*\n'+reply)
    const ledger=(await f.db.query('SELECT t.inbound_id,t.conversation_id,t.action_kind,o.id,o.status,o.text,o."authorName" FROM movil_collections_live.turn t JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id')).rows[0]
    assert.equal(ledger.inbound_id,f.inboundId);assert.equal(ledger.conversation_id,f.conversationId);assert.equal(ledger.action_kind,'sales');assert.equal(ledger.status,'accepted');assert.equal(ledger.text,reply);assert.equal(ledger.authorName,'Sofía · MOVIL AI');assert.equal(ledger.id,f.posts[0].attemptId)
    assert.equal(await f.count('movil_collections_live.turn'),1);assert.equal(await f.count('public."AttentionMetaOutbox"'),1);assert.equal(await f.count('public."AttentionMessage"'),3)
    assert.equal((await f.db.query('SELECT native_inbound_id FROM movil_audio.consent')).rows[0].native_inbound_id,f.markerId)
    assert.equal((await f.db.query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema='movil_audio' AND table_name='job' AND column_name='transcript'")).rows[0].n,0)
    assert.deepEqual((await f.db.query(sql,[f.inboundId])).rows[0],original)
    assert.deepEqual(await f.executor().tick(f.owner),{observed:0,accepted:0,held:0});assert.equal(f.posts.length,1)
  }finally{await f.db.close()}
})

test('revocation after native reserve prevents start, leaves one failed reservation and no outbound',async()=>{
  const f=await setup()
  try{
    assert.equal(await f.runner().tick(),'completed')
    const revoke=()=>f.db.query('UPDATE movil_audio.consent SET revoked_at=clock_timestamp()')
    const result=await f.executor(undefined,revoke).tick(f.owner)
    assert.equal(result.accepted,0);assert.equal(f.posts.length,0)
    assert.deepEqual((await f.db.query('SELECT status,"sendStartedAt" FROM public."AttentionMetaOutbox"')).rows,[{status:'failed',sendStartedAt:null}])
    assert.equal(await f.count('movil_collections_live.turn'),1)
    assert.equal(await f.count('public."AttentionMessage"'),2)
    assert.deepEqual(await f.executor().tick(f.owner),{observed:0,accepted:0,held:0})
  }finally{await f.db.close()}
})

test('only pinned recipient, exact preceding consent and signed media hash allow a voice claim',async()=>{
  for(const options of [{recipient:'573000000002'},{markerText:'Hola'},{sha256:null}]){
    const f=await createAudioLabFixture(options)
    try{
      const query=scoped(f.db,'movil_collections_live_worker')
      assert.deepEqual((await query('SELECT * FROM movil_audio.discover($1,$2,$3)',f.ownerArgs)).rows,[])
      assert.deepEqual((await query('SELECT * FROM movil_audio.claim($1,$2,$3,$4,$5)',[...f.ownerArgs,f.inboundId,'12345678-1234-4123-8123-123456789abc'])).rows,[])
      assert.equal((await f.db.query('SELECT count(*)::int AS n FROM movil_audio.job')).rows[0].n,0)
      assert.equal((await f.db.query('SELECT count(*)::int AS n FROM movil_audio.consent')).rows[0].n,0)
      const observed=(await query('SELECT * FROM movil_collections_live.observe($1,$2,$3)',f.ownerArgs)).rows
      assert.equal(observed.length,1)
      assert.equal(observed[0].action_kind,options.sha256===null?'clarification':'handoff')
    }finally{await f.db.close()}
  }
})

test('a spoken opt-out suppresses the voice response and revokes its native marker grant',async()=>{
  const f=await setup()
  try{
    assert.equal(await f.runner('Hola, no me envíen más mensajes.').tick(),'stale')
    assert.equal((await f.db.query('SELECT failure_code FROM movil_audio.job')).rows[0].failure_code,'stop')
    assert.equal((await f.db.query('SELECT revoked_at IS NOT NULL AS revoked FROM movil_audio.consent')).rows[0].revoked,true)
    assert.deepEqual(await f.executor().tick(f.owner),{observed:0,accepted:0,held:0})
    assert.equal(await f.count('public."AttentionMetaOutbox"'),0);assert.equal(f.posts.length,0)
  }finally{await f.db.close()}
})
