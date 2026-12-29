import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {createJiti} from 'jiti'
import {createAudioLabFixture} from './voice-collections-fixture.mjs'
import {installSaraEconomicModel,verifySaraEconomicModel,saraEconomicCatalog} from '../scripts/movil-ai-mfin/sara-economic-model.mjs'
import {verifyVoiceCollections} from '../scripts/movil-ai-mfin/voice-collections-install.mjs'
import {verifySaraDocumentContext} from '../scripts/movil-ai-mfin/sara-document-context.mjs'
import {verifySaraPaymentIntentRecovery} from '../scripts/movil-ai-mfin/sara-payment-intent-recovery.mjs'

const jiti=createJiti(import.meta.url)
const {createSaraEconomicModel}=await jiti.import('../lib/integraciones/movil-ai/collections-live/sara-economic-model.ts')
const {createScopedVoiceStore,createVoiceTranscriptionRunner}=await jiti.import('../lib/integraciones/movil-ai/collections-live/voice-transcription-runner.ts')
const bytes=Buffer.from('OggS synthetic bytes for wrapper-composition only')
const sha256=createHash('sha256').update(bytes).digest('hex')

test('voice and economic model compose on the native candidate without exposing audio or changing financial guards',async()=>{
  const f=await createAudioLabFixture({sha256}),{db,owner,ownerArgs,inboundId}=f
  try{
    await db.query('BEGIN')
    await installSaraEconomicModel(db,{grantRuntime:true})
    await installSaraEconomicModel(db,{grantRuntime:true})
    await db.query('COMMIT')
    await db.query('BEGIN READ ONLY')
    try{
      assert.equal(await verifySaraEconomicModel(db,{grantRuntime:true}),true)
      assert.equal(await verifyVoiceCollections(db,{access:'active'}),true)
      assert.equal(await verifySaraDocumentContext(db),true)
      assert.equal(await verifySaraPaymentIntentRecovery(db),true)
    }finally{await db.query('ROLLBACK')}
    await db.query("SELECT set_config('finser.sofia_commercial_mode','v1',false)")
    await db.query("SELECT set_config('finser.sara_model_mode','v1',false)")
    await db.query("SELECT set_config('finser.movil_audio_mode','owner-test-v1',false)")
    const scoped=async(sql,params=[])=>{
      await db.query('SET ROLE movil_collections_live_worker')
      try{return await db.query(sql,params)}finally{await db.query('RESET ROLE')}
    }
    const observe=async()=>(await scoped('SELECT * FROM movil_collections_live.observe($1,$2,$3)',ownerArgs)).rows
    const count=async()=>(await db.query('SELECT count(*)::int n FROM movil_collections_model.attempt')).rows[0].n
    assert.deepEqual(await observe(),[],'pending audio still waits for native classification')
    assert.equal(await count(),0)
    const greeting=(await saraEconomicCatalog()).find(item=>item.descriptor==='morning_wellness')
    const runner=createVoiceTranscriptionRunner({enabled:true,jobReferenceKey:Buffer.alloc(32,9),store:createScopedVoiceStore({query:scoped,owner,inboundId}),
      async download(){return{bytes,mimeType:'audio/ogg',status:200}},
      async transcribe(){return{text:'Hola cómo estás buen día',confidence:.9,durationMs:6000}},
    })
    assert.equal(await runner.tick(),'completed')
    const [voice]=await observe()
    assert.equal(voice.inbound_id,inboundId)
    assert.equal(voice.action_kind,'greeting')
    // The voice-derived greeting may match a public catalog phrase, but
    // the native attachment guard must prevent any model reservation.
    let calls=0
    const engine=createSaraEconomicModel({enabled:true,apiKey:'sk-test-only-fake-credential',limitNanodollars:1000000000,
      query:async(_stage,sql,params)=>(await scoped(sql,params)).rows,
      fetchImpl:async(_url,init)=>{
        calls++
        const data=JSON.parse(JSON.parse(init.body).input[1].content)
        assert.equal(data.descriptor,greeting.descriptor)
        return {ok:true,json:async()=>({status:'completed',usage:{input_tokens:100,output_tokens:30,total_tokens:130},
          output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'{"choice":"a"}'}]}]})}
      }})
    assert.equal(await engine.prepare(owner,voice),false)
    assert.equal(calls,0)
    assert.equal(await count(),0)
    assert.equal((await observe()).find(row=>row.inbound_id===inboundId).reply_text,voice.reply_text)
    const conv=randomUUID(),id=randomUUID(),wamid='wamid.'+id,phone='1162059967000416',waba='2148284059050848',contact='573000000098'
    await db.query(`INSERT INTO public."AttentionConversation"(id,channel,"metaManaged",status,mode,version,phone)
      VALUES($1,'whatsapp',true,'pending','ai',1,$2)`,[conv,'+'+contact])
    await db.query('INSERT INTO public."AttentionMetaBinding" VALUES($1,$2,$3,$4)',[conv,phone,waba,contact])
    await db.query(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt","metaWamid","metaPhoneNumberId")
      VALUES($1,$2,$3,'inbound','Hola cómo estás buen día',clock_timestamp(),$4,$5)`,[id,conv,'meta:'+wamid,wamid,phone])
    await db.query(`UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$2) WHERE id=$1`,[conv,id])
    const ordinary=(await observe()).find(row=>row.inbound_id===id)
    assert.equal(ordinary.reply_text,greeting.baselines[0])
    assert.equal(await engine.prepare(owner,ordinary),true)
    const rows=await observe()
    assert.equal(rows.find(row=>row.inbound_id===id).reply_text,greeting.variants[0])
    assert.equal(rows.find(row=>row.inbound_id===inboundId).reply_text,voice.reply_text)
    assert.equal(calls,1)
    assert.equal(await count(),1)
    const reserved=(await scoped('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9)',[
      ...ownerArgs,id,1,'MODEL-COMPOSE-'+id,'c'.repeat(64),'greeting',greeting.variants[0],
    ])).rows[0]
    assert.equal(reserved.result,'reserved')
    assert.equal((await scoped('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...ownerArgs,reserved.outbox_id,reserved.lease_token])).rows[0].ok,true)
  }finally{await db.close()}
})
