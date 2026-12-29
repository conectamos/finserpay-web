import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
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
    verifyConnection:beforeReserve,async sendText(input,beforePost){await beforeStart();await beforePost();posts.push(input);return{providerMessageId:'wamid.labvoice',recipient:input.recipient}},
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
