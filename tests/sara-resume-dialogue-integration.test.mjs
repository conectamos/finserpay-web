import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {fileURLToPath} from 'node:url'
import {createJiti} from 'jiti'
import {upgradeSaraHypotheticalPayment} from '../scripts/movil-ai-mfin/sara-hypothetical-payment.mjs'
import {upgradeSaraResumeContext} from '../scripts/movil-ai-mfin/sara-resume-context.mjs'
import {installSaraDaptaDialogue,grantSaraDaptaDialogueRuntime,verifySaraDaptaDialogue,upgradeSaraDaptaDialoguePresentation,upgradeSaraResumeDialogue,verifySaraResumeDialogue} from '../scripts/movil-ai-mfin/sara-dapta-dialogue.mjs'

const sourcePath=new URL('./atencion-sara-hypothetical-payment.test.mjs',import.meta.url).href
const hooks=registerHooks({load(location,options,next){
 const loaded=next(location,options)
 if(location!==sourcePath)return loaded
 const source=readFileSync(new URL(location),'utf8'),registration="import test from 'node:test'"
 assert.ok(source.startsWith(registration+'\n')||source.startsWith(registration+'\r\n'))
 return {...loaded,source:source.replace(registration,'const test=()=>undefined')+'\nexport {contextFixture,install,owner}\n'}
}})
const {contextFixture,install,owner}=await import(sourcePath)
hooks.deregister()
const jiti=createJiti(import.meta.url,{alias:{'@':fileURLToPath(new URL('..',import.meta.url))}})
const {createSaraDaptaDialogueModel}=await jiti.import('../lib/integraciones/movil-ai/collections-live/sara-dapta-dialogue-model.ts')
const copies=JSON.parse(readFileSync(new URL('../lib/integraciones/movil-ai/collections-live/sara-resume-context-copies.json',import.meta.url),'utf8'))
const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
const line='1162059967000416',endpoint='https://api.dapta.ai/api/7496b9a3ee788b2c/finser-pay-motor-conversacional-movil-ai-produccion'
const fixtureKey='Il1GJ-'+'R'.repeat(38),flowUrl=endpoint+'?x-api-key='+fixtureKey

test('V2 seals contextual resume copies with public handover markers only',{timeout:300000},async()=>{
 const f=await contextFixture()
 try{
  await install(f)
  await f.q('BEGIN')
  await upgradeSaraHypotheticalPayment(f.db)
  await upgradeSaraResumeContext(f.db)
  await installSaraDaptaDialogue(f.db)
  await grantSaraDaptaDialogueRuntime(f.db)
  const workerGrants=()=>f.q(`SELECT p.oid::regprocedure::text AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname LIKE 'movil_%' AND has_schema_privilege('movil_collections_live_worker',n.oid,'USAGE')
      AND has_function_privilege('movil_collections_live_worker',p.oid,'EXECUTE') ORDER BY 1`)
  const grants=await workerGrants()
  await verifySaraDaptaDialogue(f.db,{access:'active'})
  await upgradeSaraResumeDialogue(f.db)
  await upgradeSaraResumeDialogue(f.db)
  await upgradeSaraDaptaDialoguePresentation(f.db)
  await f.q('COMMIT')
  await verifySaraResumeDialogue(f.db,{access:'active'})
  await verifySaraDaptaDialogue(f.db,{access:'active'})
  assert.deepEqual(await workerGrants(),grants)
  await f.q("SELECT set_config('finser.sara_dialogue_mode','v2',false)")
  await f.q("UPDATE movil_collections_live.control SET paused_at=clock_timestamp()-interval '4 hours' WHERE scope_ref=$1",[owner.scopeRef])
  await f.q("UPDATE movil_collections_live.scope SET paused_at=clock_timestamp()-interval '4 hours' WHERE scope_ref=$1",[owner.scopeRef])
  const renew=()=>f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
  const before=await f.protectedCounts(),cost=await f.spend()

  async function resumedChat(caption,latest,{held=false}={}){
   await renew()
   const chat=await f.chat(),photo=await chat.input(caption)
   const attachment={kind:'image',mimeType:'image/jpeg',mediaId:'123456700097',sha256:Buffer.alloc(32,42).toString('base64')}
   await f.q(`UPDATE public."AttentionMessage" SET attachment=$1::jsonb,"sentAt"=clock_timestamp()-interval '2 hours 31 minutes' WHERE id=$2`,[JSON.stringify(attachment),photo])
   const human=randomUUID(),wamid='wamid.'+human
   await f.q(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,"metaPhoneNumberId","metaWamid",text,author,"deliveryStatus",attachment,"sentAt")
     VALUES($1,$2,'meta:'||$3,'outbound',$4,$3,'Gracias PERSONA FICTICIA 9988776655','WhatsApp Business','delivered',$5::jsonb,clock_timestamp()-$6::interval)`,
    [human,chat.conversation,wamid,line,JSON.stringify({kind:'sticker',mimeType:'image/webp',mediaId:'123456700098'}),held?'30 seconds':'11 minutes'])
   const current=await chat.input(latest)
   if(!held){
    await f.q(`UPDATE public."AttentionMessage" SET "sentAt"=clock_timestamp()-interval '10 minutes 1 second' WHERE id=$1`,[current])
    await f.q(`UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1) WHERE id=$2`,[current,chat.conversation])
   }
   return {chat,current}
  }

  let providerCalls=0
  async function prepareAndSend(scene,topic,kind,expectedMessages,proposal){
   await renew()
   const row=await f.candidate(scene.current),canonical=copies[topic][kind]
   assert.equal(row?.action_kind,kind);assert.equal(row.reply_text,canonical)
   const model=createSaraDaptaDialogueModel({enabled:true,flowUrl,dailyCredits:100,
    query:(_operation,sql,params)=>f.worker(sql,params),fetchImpl:async(url,init)=>{
     assert.equal(url,endpoint);providerCalls++
     const payload=JSON.parse(JSON.parse(init.body).payload)
     assert.deepEqual(payload,{version:2,actor:'sara',native:{action:kind,stage:kind==='thanks'?'thanks':'general'},messages:expectedMessages})
     assert.doesNotMatch(init.body,/FICTICIA|9988776655|990000001|123456700097|123456700098|987654321|WhatsApp Business/)
     return new Response(JSON.stringify({result:{version:2,...proposal}}),{headers:{'content-type':'application/json'}})
    }})
   assert.equal(await model.prepare(owner,row),true)
   assert.equal(await model.prepare(owner,row),false,'one model admission per signed turn')
   const [out]=await f.worker('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
    [...args,scene.current,row.conversation_version,'RESUME-'+scene.current,'a'.repeat(64),kind,canonical,null,null])
   assert.equal(out?.result,'reserved')
   const render=()=>f.worker('SELECT * FROM movil_collections_live.sara_dapta_dialogue_presentation($1,$2,$3,$4,$5)',[...args,out.outbox_id,out.lease_token])
   const [rendered]=await render();assert.deepEqual(await render(),[rendered])
   assert.ok(rendered?.text.includes(canonical),'the exact contextual copy remains visible')
   assert.doesNotMatch(rendered.text,/Quieres consultar tu cr[eé]dito o revisar alg[uú]n pago|Por favor.+c[eé]dula/)
   const [queued]=await f.q('SELECT text,"presentationText" FROM public."AttentionMetaOutbox" WHERE id=$1',[out.outbox_id])
   assert.equal(queued.text,canonical)
   assert.equal((await f.worker('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...args,out.outbox_id,out.lease_token]))[0].ok,true)
   assert.equal((await f.worker('SELECT movil_collections_live.finish_send($1,$2,$3,$4,$5,$6,false) AS state',[...args,out.outbox_id,out.lease_token,'wamid.resume.'+scene.current]))[0].state,'accepted')
   const [sent]=await f.q('SELECT m.text,m."presentationText" FROM public."AttentionMetaOutbox" o JOIN public."AttentionMessage" m ON m.id=o."messageId" WHERE o.id=$1',[out.outbox_id])
   assert.equal(sent.text,canonical);assert.equal(sent.presentationText??sent.text,rendered.text)
   return rendered.text
  }

  const payment=await resumedChat('Envío comprobante de pago. PERSONA FICTICIA 990000001 por $987654321, gracias.','ok')
  const paymentReply=await prepareAndSend(payment,'payment-proof','thanks',[
   {role:'user',text:'comprobante de pago'},{role:'assistant',text:'respuesta de asesor'},{role:'user',text:'gracias'},
  ],{intent:'unknown',lead:'¡Hola! ¿Cómo puedo ayudarte?',closing:'Listo.'})
  assert.equal(paymentReply,copies['payment-proof'].thanks,'generic questions and risky completion language cannot replace the contextual body')

  const image=await resumedChat('PERSONA FICTICIA 990000001','Me confirmas')
  const imageReply=await prepareAndSend(image,'image','clarification',[
   {role:'user',text:'imagen recibida'},{role:'assistant',text:'respuesta de asesor'},{role:'user',text:'consulta pendiente'},
  ],{intent:'unknown',lead:'Entiendo.',closing:'Aquí estoy.'})
  assert.equal(imageReply,'Entiendo.\n\n'+copies.image.clarification,'neutral style may accompany the exact body but repeated closing is omitted')

  // An outstanding native identification step outranks a weak contextual nudge.
  const pending=await f.chat(),request=await pending.input('Revisar un pago')
  const requestRow=await f.candidate(request)
  assert.equal(requestRow.action_kind,'request-document')
  await f.send(request,'request-document',requestRow.reply_text)
  const weak=await pending.input('?')
  const [hint]=await f.q('SELECT movil_collections_identity.sara_resume_context($1,$2,$3,$4) AS resume',[...args,weak])
  assert.equal(hint.resume?.topic,'payment-status')
  const protectedRow=await f.candidate(weak)
  assert.equal(protectedRow?.action_kind,'request-document')
  assert.notEqual(protectedRow.reply_text,hint.resume.copy)
  const [bounded]=await f.q('SELECT movil_collections_model.dialogue_messages($1,$2,$3,$4) AS messages',[...args,weak])
  assert.notEqual(bounded.messages?.at(-1).text,'consulta pendiente','native identification is never projected as generic contextual nudge')

  const held=await resumedChat('Envío comprobante de pago.','ok',{held:true})
  assert.equal(await f.candidate(held.current),undefined)
  assert.deepEqual(await f.worker('SELECT * FROM movil_collections_live.sara_dapta_dialogue_admit($1,$2,$3,$4,2,100)',[...args,held.current]),[])
  assert.equal(providerCalls,2)
  assert.equal(await f.spend(),cost+20)
  assert.deepEqual(await f.protectedCounts(),before)
 }finally{await f.db.close()}
})
