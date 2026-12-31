import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {createJiti} from 'jiti'
import {upgradeSaraHypotheticalPayment} from '../scripts/movil-ai-mfin/sara-hypothetical-payment.mjs'
import {upgradeSaraResumeContext} from '../scripts/movil-ai-mfin/sara-resume-context.mjs'
import {upgradeSaraImageHandoff,verifySaraImageHandoff} from '../scripts/movil-ai-mfin/sara-image-handoff.mjs'
import {upgradeSaraImageHandoffQueue,verifySaraImageHandoffQueue} from '../scripts/movil-ai-mfin/sara-image-handoff-queue.mjs'

const fixtureUrl=new URL('./atencion-sara-hypothetical-payment.test.mjs',import.meta.url).href
const hooks=registerHooks({load(location,options,next){
  const loaded=next(location,options)
  if(location!==fixtureUrl)return loaded
  return {...loaded,source:readFileSync(new URL(location),'utf8').replace("import test from 'node:test'",'const test=()=>undefined')+'\nexport {contextFixture,install,owner}'}
}})
const {contextFixture,install,owner}=await import(fixtureUrl)
hooks.deregister()
const jiti=createJiti(import.meta.url)
const {createCollectionsLiveExecutor}=await jiti.import('../lib/integraciones/movil-ai/collections-live/executor.ts')
const {saraImageHandoff}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts')
const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
const image={kind:'image',mimeType:'image/jpeg',mediaId:'123456789000',sha256:'a'.repeat(64)}

test('image reservation queues human review before transport and keeps a later human claim authoritative',{timeout:300000},async()=>{
  const f=await contextFixture()
  const {q,worker}=f
  try{
    await install(f)
    await f.db.exec(`ALTER TABLE public."AttentionConversation" ADD COLUMN "closedAt" timestamptz;
      ALTER TABLE public."AttentionConversation" ADD COLUMN "assigneeName" text;
      INSERT INTO public."Rol"(id,nombre) VALUES(4501,'ANALISTA_APROBACION'),(4502,'ADMIN');
      INSERT INTO public."Aliado"(id,activo,codigo) VALUES(4510,true,'FINSERPAY');
      INSERT INTO public."Sede"(id,"aliadoId",activa) VALUES(4510,4510,true);
      INSERT INTO public."Usuario"(id,nombre,activo,"rolId","sedeId") VALUES
        (51,'Agente IA',true,4501,4510),(52,'Admin de laboratorio',true,4502,4510),(53,'Asesor de laboratorio',true,4501,4510);`)
    const capabilities=()=>q(`SELECT p.oid::regprocedure::text AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname LIKE 'movil_%' AND has_schema_privilege('movil_collections_live_worker',n.oid,'USAGE')
      AND has_function_privilege('movil_collections_live_worker',p.oid,'EXECUTE') ORDER BY 1`)
    const before=await capabilities()
    await q('BEGIN')
    try{
      await upgradeSaraHypotheticalPayment(f.db)
      await upgradeSaraResumeContext(f.db)
      await upgradeSaraImageHandoff(f.db)
      await upgradeSaraImageHandoffQueue(f.db)
      await upgradeSaraImageHandoffQueue(f.db)
      await q('COMMIT')
    }catch(error){await q('ROLLBACK');throw error}
    await verifySaraImageHandoff(f.db)
    await verifySaraImageHandoffQueue(f.db)
    assert.deepEqual(await capabilities(),before)
    const snapshot=async inbound=>(await q(`SELECT c.mode,c.status,c."assigneeKey",c."assigneeName",c."assigneeUserId",c."assigneeSellerId",c.version,
       t.expected_version,o."conversationVersion",o.status AS outbox_status,t.source_digest,t.document_digest
       FROM movil_collections_live.turn t JOIN public."AttentionConversation" c ON c.id=t.conversation_id
       JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id WHERE t.inbound_id=$1`,[inbound]))[0]
    const queueVisible=async inbound=>{
      const queued=await snapshot(inbound)
      assert.equal(queued.mode,'human_requested')
      assert.equal(queued.status,'pending')
      for(const key of ['assigneeKey','assigneeName','assigneeUserId','assigneeSellerId','source_digest','document_digest'])assert.equal(queued[key],null,key)
      assert.equal(queued.version,queued.expected_version)
      assert.equal(queued.version,queued.conversationVersion)
      assert.equal(queued.outbox_status,'queued')
    }
    const createImage=async chat=>{
      const inbound=await chat.input('Un comprobante de prueba')
      await q(`UPDATE public."AttentionMessage" SET attachment=$1::jsonb WHERE id=$2`,[JSON.stringify(image),inbound])
      const native=await f.candidate(inbound)
      assert.equal(native?.action_kind,'handoff')
      assert.equal(native.reply_text,saraImageHandoff)
      assert.equal(await f.bundle(inbound),null)
      return inbound
    }
    const run=async(inbound,{offline=false,human=null}={})=>{
      const events=[],posts=[]
      let reservation
      const source={
        async observe(){return (await worker('SELECT * FROM movil_collections_live.observe($1,$2,$3)',args)).filter(item=>item.inbound_id===inbound)},
        async reserve(_owner,row,claim){
          events.push('reserve')
          assert.equal(row.action_kind,'handoff')
          assert.equal(claim.actionKind,'handoff')
          const [result]=await worker('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
            [...args,inbound,row.conversation_version,claim.claimRef,claim.actionDigest,'handoff',saraImageHandoff,null,null])
          reservation=result
          return result
        },
        async start(_owner,oid,lease){events.push('start');return (await worker('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...args,oid,lease]))[0].ok},
        async finish(_owner,oid,lease,wamid,uncertain){events.push('finish');return (await worker('SELECT movil_collections_live.finish_send($1,$2,$3,$4,$5,$6,$7) AS state',[...args,oid,lease,wamid,uncertain]))[0].state},
        async receipt(_owner,claim){return (await worker('SELECT * FROM movil_collections_live.read_receipt($1,$2,$3,$4,$5)',[...args,claim.claimRef,claim.actionDigest]))[0]??null},
      }
      const provider={async verifyConnection(){
        events.push('verify');await queueVisible(inbound)
        if(human)await human()
        if(offline)throw Error('Synthetic disconnected provider')
      },async sendText(payload,beforePost){
        events.push('provider');await beforePost();posts.push(payload.text)
        return {providerMessageId:'wamid.image.'+inbound,recipient:payload.recipient}
      }}
      const executor=createCollectionsLiveExecutor({enabled:true,source,provider,referenceKey:Buffer.alloc(32,7)})
      const result=await executor.tick(owner)
      assert.ok(reservation)
      return {result,events,posts,reservation,executor}
    }
    await worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
    const offlineChat=await f.chat()
    await q(`UPDATE public."AttentionConversation" SET status='open' WHERE id=$1`,[offlineChat.conversation])
    const offlineInbound=await createImage(offlineChat),offline=await run(offlineInbound,{offline:true})
    assert.deepEqual(offline.events,['reserve','verify','finish'])
    assert.deepEqual(offline.posts,[])
    assert.deepEqual(offline.result,{observed:1,accepted:0,held:1})
    const offlineQueue=await snapshot(offlineInbound)
    assert.equal(offlineQueue.mode,'human_requested')
    assert.equal(offlineQueue.status,'pending')
    assert.equal(offlineQueue.outbox_status,'failed')
    assert.deepEqual(await offline.executor.tick(owner),{observed:0,accepted:0,held:0})

    await worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
    const institutional=await f.chat()
    await q(`UPDATE public."AttentionConversation" SET mode='human',status='open',"assigneeKey"='analyst:51',"assigneeName"='Agente IA',"assigneeUserId"=51 WHERE id=$1`,[institutional.conversation])
    await q(`INSERT INTO public."AttentionAudit"("conversationId",action,"createdAt",metadata,"userId","actorKind")
      VALUES($1,'CONVERSATION_TRANSFER',clock_timestamp(),'{"assigneeKey":"analyst:51"}',52,'user')`,[institutional.conversation])
    const imageInbound=await createImage(institutional),accepted=await run(imageInbound)
    assert.deepEqual(accepted.events,['reserve','verify','provider','start','finish'])
    assert.deepEqual(accepted.posts,['*Sara · FINSER PAY:*\n'+saraImageHandoff])
    assert.deepEqual(accepted.result,{observed:1,accepted:1,held:0})
    const final=await snapshot(imageInbound)
    assert.equal(final.mode,'human_requested')
    assert.equal(final.status,'pending')
    assert.equal(final.assigneeUserId,null)
    assert.equal(final.outbox_status,'accepted')

    await worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
    const claimed=await f.chat(),claimInbound=await createImage(claimed)
    const race=await run(claimInbound,{human:async()=>{
      await q(`UPDATE public."AttentionConversation" SET mode='human',status='open',"assigneeKey"='analyst:53',"assigneeName"='Asesor de laboratorio',"assigneeUserId"=53,version=version+1 WHERE id=$1`,[claimed.conversation])
      await q(`INSERT INTO public."AttentionAudit"("conversationId",action,"createdAt","userId","actorKind") VALUES($1,'CONVERSATION_CLAIM',clock_timestamp(),53,'user')`,[claimed.conversation])
    }})
    assert.deepEqual(race.events,['reserve','verify','provider','start','finish'])
    assert.deepEqual(race.posts,[])
    const real=await snapshot(claimInbound)
    assert.equal(real.mode,'human');assert.equal(real.status,'open');assert.equal(real.assigneeUserId,53)
    assert.equal(real.outbox_status,'failed')
  }finally{await f.db.close()}
})
