import test from 'node:test'
import assert from 'node:assert/strict'
import {createHmac,randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {createJiti} from 'jiti'
import {installSaraDaptaDialogue,grantSaraDaptaDialogueRuntime} from '../scripts/movil-ai-mfin/sara-dapta-dialogue.mjs'
import {unrestrictedMetaRateLimitFixture} from './meta-rate-limit-legacy-fixture.mjs'

const root=fileURLToPath(new URL('..',import.meta.url))
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}})
const {createMetaAttentionAdapter}=await jiti.import('../lib/atencion-meta.ts')
const {createAttentionMetaStore,attentionMetaMessage}=await jiti.import('../lib/atencion-meta-storage.ts')
const {saraIdentifiedMenu}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts')

// Reuse the real native package fixture and disable its own independent tests.
const fixtureUrl=new URL('./sara-dapta-context-integration.test.mjs',import.meta.url).href
const hooks=registerHooks({load(location,options,next){
  const loaded=next(location,options)
  if(location!==fixtureUrl)return loaded
  const source=readFileSync(new URL(location),'utf8'),registration="import test from 'node:test'"
  assert.equal(source.split(registration).length,2)
  return {...loaded,source:source.replace(registration,'const test=()=>undefined')+'\nexport {contextFixture,owner}\n'}
}})
const {contextFixture,owner}=await import(fixtureUrl)
hooks.deregister()
const scope={phoneNumberId:'1162059967000416',wabaId:'2148284059050848'}
const secret='test-dialogue-callback-signature'
const env={WHATSAPP_ATTENTION_ACCESS_TOKEN:'test-dialogue-token',WHATSAPP_ATTENTION_APP_SECRET:secret,WHATSAPP_ATTENTION_VERIFY_TOKEN:'test-dialogue-verify',
  WHATSAPP_ATTENTION_PHONE_NUMBER_ID:scope.phoneNumberId,WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:scope.wabaId,WHATSAPP_GRAPH_API_VERSION:'v25.0',
  WHATSAPP_ATTENTION_SEND_ENABLED:'true',WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED:'true'}
const adapter=createMetaAttentionAdapter({env,rateLimitGuard:unrestrictedMetaRateLimitFixture,fetch:async()=>assert.fail('No external request authorized')})
function signedStatus(wamid,outbox,recipient){
  const event={object:'whatsapp_business_account',entry:[{id:scope.wabaId,changes:[{field:'messages',value:{messaging_product:'whatsapp',
    metadata:{phone_number_id:scope.phoneNumberId},statuses:[{id:wamid,recipient_id:recipient,status:'delivered',timestamp:String(Math.floor(Date.now()/1000)),biz_opaque_callback_data:outbox}]}}]}]}
  const raw=Buffer.from(JSON.stringify(event)),signature='sha256='+createHmac('sha256',secret).update(raw).digest('hex')
  return adapter.parseWebhook(raw,signature)
}
function signedMenu(wamid,recipient,outbox,replyWamid){
  const event={object:'whatsapp_business_account',entry:[{id:scope.wabaId,changes:[{field:'messages',value:{messaging_product:'whatsapp',
    metadata:{phone_number_id:scope.phoneNumberId},contacts:[{wa_id:recipient,profile:{name:'Synthetic fixture'}}],messages:[{id:wamid,from:recipient,
      timestamp:String(Math.floor(Date.now()/1000)),type:'interactive',context:{id:replyWamid},interactive:{type:'list_reply',list_reply:{id:`sara-v2.${outbox}.0`,title:'PAGAR CUOTA'}}}]}}]}]}
  const raw=Buffer.from(JSON.stringify(event)),signature='sha256='+createHmac('sha256',secret).update(raw).digest('hex')
  return adapter.parseWebhook(raw,signature)
}

test('signed Meta delivery before ACK materializes exactly one canonical message plus the sealed customer presentation', {timeout:300000},async()=>{
  const f=await contextFixture(),args=Object.values(owner)
  try{
    const chat=await f.chat()
    await f.db.exec(`ALTER TABLE public."AttentionMetaOutbox" ADD COLUMN "messageContext" jsonb;
      ALTER TABLE public."AttentionMessage" ADD COLUMN "teamReadReply" boolean NOT NULL DEFAULT false,ADD COLUMN "deliveryAt" timestamptz;
      ALTER TABLE public."AttentionConversation" ADD COLUMN name text NOT NULL DEFAULT 'Synthetic fixture',ADD COLUMN "closedAt" timestamptz;
      ALTER TABLE public."AttentionMetaBinding" ADD COLUMN id uuid DEFAULT gen_random_uuid();
      CREATE TABLE public."AttentionMetaDelivery"(id uuid PRIMARY KEY,"phoneNumberId" text,"wabaId" text,wamid text,recipient text,status text,
        "eventAt" timestamptz,"errorCode" text,"requestId" uuid,UNIQUE("phoneNumberId",wamid,status,"eventAt"));
      CREATE TABLE public."AttentionTeamReadState"("messageId" uuid PRIMARY KEY,"conversationId" uuid,source text,"replyMessageId" uuid);`)
    await f.q('BEGIN')
    try{await installSaraDaptaDialogue(f.db);await grantSaraDaptaDialogueRuntime(f.db);await f.q('COMMIT')}
    catch(error){await f.q('ROLLBACK');throw error}
    await f.q("SELECT set_config('finser.sara_dialogue_mode','v2',false)")
    await f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
    const id=await chat.input('PAGAR CUOTA'),native=await f.candidate(id)
    assert.equal(native.action_kind,'payment-help')
    const [attempt]=await f.worker('SELECT * FROM movil_collections_live.sara_dapta_dialogue_admit($1,$2,$3,$4::uuid,$5,$6::bigint)',[...args,id,native.conversation_version,100])
    assert.ok(attempt?.reservation_ref)
    assert.equal((await f.worker('SELECT movil_collections_live.sara_dapta_dialogue_settle($1,$2,$3,$4::uuid,$5,$6,$7) AS chosen',[
      ...args,attempt.reservation_ref,'payment-methods','Con gusto te comparto los medios habilitados para que realices tu pago.',null]))[0]?.chosen,true)
    const [out]=await f.worker('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',[
      ...args,id,native.conversation_version,'DIALOGUE-CALLBACK-'+id,'e'.repeat(64),native.action_kind,native.reply_text,null,null])
    assert.equal(out?.result,'reserved')
    const [visible]=await f.worker('SELECT * FROM movil_collections_live.sara_dapta_dialogue_presentation($1,$2,$3,$4::uuid,$5::uuid)',[...args,out.outbox_id,out.lease_token])
    assert.ok(visible.text.startsWith('Con gusto te comparto los medios'))
    assert.notEqual(visible.text,native.reply_text)
    assert.equal((await f.worker('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...args,out.outbox_id,out.lease_token]))[0].ok,true)
    const database=port=>({$queryRawUnsafe:async(sql,...values)=>(await port.query(sql,values)).rows,
      $transaction:async fn=>f.db.transaction(tx=>fn(database(tx)))})
    const store=createAttentionMetaStore(database(f.db),{scope,sendingEnabled:true,cutoverConfirmed:true})
    const wamid='wamid.dialogue.callback.'+id,delivery=signedStatus(wamid,out.outbox_id,chat.contact)
    assert.equal(delivery.statuses.length,1)
    assert.equal((await store.ingest(delivery)).statusesApplied,1)
    const [stored]=await f.q(`SELECT o.text AS canonical,o."presentationText" AS display,o.status,o."messageId",
      m.text AS "messageCanonical",m."presentationText" AS "messageDisplay",m.id,m."conversationId",m.direction,m."sentAt",m.author
      FROM public."AttentionMetaOutbox" o JOIN public."AttentionMessage" m ON m.id=o."messageId" WHERE o.id=$1`,[out.outbox_id])
    assert.equal(stored.status,'delivered');assert.equal(stored.canonical,native.reply_text);assert.equal(stored.messageCanonical,native.reply_text)
    assert.equal(stored.display,visible.text);assert.equal(stored.messageDisplay,visible.text)
    assert.equal(attentionMetaMessage({...stored,text:stored.messageCanonical,presentationText:stored.messageDisplay}).text,visible.text)
    // A later HTTP ACK, or a replayed signed callback, cannot materialize a
    // second message or replace the sealed customer wording.
    assert.equal((await f.worker('SELECT movil_collections_live.finish_send($1,$2,$3,$4,$5,$6,false) AS state',[
      ...args,out.outbox_id,out.lease_token,wamid]))[0].state,'delivered')
    assert.equal((await store.ingest(delivery)).statusesApplied,0)
    assert.equal((await f.q('SELECT count(*)::int AS n FROM public."AttentionMessage" WHERE "metaWamid"=$1',[wamid]))[0].n,1)
    assert.equal((await f.worker('SELECT movil_collections_live.finish_send($1,$2,$3,$4,$5,$6,false) AS state',[
      ...args,out.outbox_id,out.lease_token,'wamid.wrong-ack']))[0].state,'blocked')

    // A synthetic, already delivered native menu demonstrates that webhook
    // command authentication binds canonical outbox/message text, not the
    // optional rendered wording. Selecting a menu still only imports a
    // customer command; it cannot itself disclose data or perform an action.
    const menuOutbox=randomUUID(),menuMessage=randomUUID(),menuWamid='wamid.menu.'+menuMessage
    const menuDisplay='Con gusto. Elige lo que necesitas revisar.'
    await f.q(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,text,"presentationText","sentAt",author,"metaWamid","metaPhoneNumberId","deliveryStatus")
      VALUES($1,$2,'meta:'||$3,'outbound',$4,$5,clock_timestamp()-interval '2 seconds','Sara · MOVIL AI',$3,$6,'delivered')`,
    [menuMessage,chat.conversation,menuWamid,saraIdentifiedMenu,menuDisplay,scope.phoneNumberId])
    await f.q(`INSERT INTO public."AttentionMetaOutbox"(id,"conversationId","actorKey","authorName",text,"presentationText",status,"messageId",wamid,"phoneNumberId","wabaId","contactId","acceptedAt","sendStartedAt")
      VALUES($1,$2,'SYSTEM_MOVIL','Sara · MOVIL AI',$3,$4,'delivered',$5,$6,$7,$8,$9,clock_timestamp()-interval '2 seconds',clock_timestamp()-interval '2 seconds')`,
    [menuOutbox,chat.conversation,saraIdentifiedMenu,menuDisplay,menuMessage,menuWamid,scope.phoneNumberId,scope.wabaId,chat.contact])
    const wrongReply=signedMenu('wamid.wrong.menu.'+id,chat.contact,menuOutbox,'wamid.wrong.menu-origin')
    assert.equal((await store.ingest(wrongReply)).messagesImported,0)
    const choiceId='wamid.correct.menu.'+id,validReply=signedMenu(choiceId,chat.contact,menuOutbox,menuWamid)
    assert.equal(validReply.messages.length,1)
    assert.equal((await store.ingest(validReply)).messagesImported,1)
    assert.equal((await store.ingest(validReply)).messagesImported,0)
    const [command]=await f.q(`SELECT text,direction FROM public."AttentionMessage" WHERE "metaWamid"=$1`,[choiceId])
    assert.deepEqual(command,{text:'PAGAR CUOTA',direction:'inbound'})
    await f.q(`UPDATE public."AttentionMessage" SET text="presentationText" WHERE id=$1`,[menuMessage])
    assert.equal((await store.ingest(signedMenu('wamid.tampered.menu.'+id,chat.contact,menuOutbox,menuWamid))).messagesImported,0)
  }finally{await f.db.close()}
})
