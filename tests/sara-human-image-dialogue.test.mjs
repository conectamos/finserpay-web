import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {fileURLToPath} from 'node:url'
import {createJiti} from 'jiti'
import {upgradeSaraHypotheticalPayment} from '../scripts/movil-ai-mfin/sara-hypothetical-payment.mjs'
import {upgradeSaraResumeContext} from '../scripts/movil-ai-mfin/sara-resume-context.mjs'
import {upgradeSaraImageHandoff,verifySaraImageHandoff,upgradeSaraImageCourtesy,verifySaraImageCourtesy,upgradeSaraConversationState,verifySaraConversationState} from '../scripts/movil-ai-mfin/sara-image-handoff.mjs'
import {upgradeSaraImageHandoffQueue} from '../scripts/movil-ai-mfin/sara-image-handoff-queue.mjs'
import {upgradeSaraExtensionRequestLanguage} from '../scripts/movil-ai-mfin/sara-extension-request-language.mjs'
import {installSaraDaptaDialogue,grantSaraDaptaDialogueRuntime,verifySaraDaptaDialogue,verifySaraResumeDialogue,upgradeSaraResumeDialogue,upgradeSaraHumanImageDialogue,verifySaraHumanImageDialogue,upgradeSaraDaptaExtensionStage,verifySaraDaptaExtensionStage} from '../scripts/movil-ai-mfin/sara-dapta-dialogue.mjs'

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
const {createSaraDaptaDialogueModel,saraDaptaDialogueCandidate}=await jiti.import('../lib/integraciones/movil-ai/collections-live/sara-dapta-dialogue-model.ts')
const {saraImageHandoff}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts')
const {saraDaptaContextCandidate}=await jiti.import('../lib/integraciones/movil-ai/collections-live/sara-dapta-context-model.ts')
const {saraExtensionOffer}=await jiti.import('../lib/integraciones/movil-ai/collections-live/sara-extension-copy.ts')
const copies=JSON.parse(readFileSync(new URL('../lib/integraciones/movil-ai/collections-live/sara-resume-context-copies.json',import.meta.url),'utf8'))
const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
const line='1162059967000416',endpoint='https://api.dapta.ai/api/7496b9a3ee788b2c/finser-pay-motor-conversacional-movil-ai-produccion'
const flowUrl=endpoint+'?x-api-key=Il1GJ-'+'R'.repeat(38)
const photo={kind:'image',mimeType:'image/jpeg',mediaId:'123456700097',sha256:Buffer.alloc(32,42).toString('base64')}

test('fixed human image handoffs and confirmed human review bypass Dapta without blocking ordinary courtesy',{timeout:300000},async()=>{
 const f=await contextFixture()
 try{
  // The historical shared fixture predates these production CRM columns.
  await f.db.exec(`ALTER TABLE public."AttentionConversation" ADD COLUMN "closedAt" timestamptz;
   ALTER TABLE public."AttentionConversation" ADD COLUMN "assigneeName" text;`)
  await install(f)
  await f.q('BEGIN')
  await upgradeSaraHypotheticalPayment(f.db);await upgradeSaraResumeContext(f.db)
  await installSaraDaptaDialogue(f.db);await grantSaraDaptaDialogueRuntime(f.db);await upgradeSaraResumeDialogue(f.db)
  await upgradeSaraImageHandoff(f.db);await upgradeSaraImageHandoffQueue(f.db)
  await verifySaraResumeDialogue(f.db,{access:'active'})
  const grants=()=>f.q(`SELECT p.oid::regprocedure::text AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname LIKE 'movil_%' AND has_schema_privilege('movil_collections_live_worker',n.oid,'USAGE')
     AND has_function_privilege('movil_collections_live_worker',p.oid,'EXECUTE') ORDER BY 1`)
  const priorGrants=await grants()
  await upgradeSaraHumanImageDialogue(f.db);await upgradeSaraHumanImageDialogue(f.db)
  await verifySaraImageHandoff(f.db)
  await upgradeSaraImageCourtesy(f.db);await upgradeSaraImageCourtesy(f.db)
  await verifySaraImageCourtesy(f.db);await verifySaraImageHandoff(f.db)
  await f.q('COMMIT')
  await verifySaraHumanImageDialogue(f.db,{access:'active'})
  await verifySaraDaptaDialogue(f.db,{access:'active'})
  await verifySaraResumeDialogue(f.db,{access:'active'})
  assert.deepEqual(await grants(),priorGrants)
  await f.q("SELECT set_config('finser.sara_dialogue_mode','v2',false)")
  await f.q("UPDATE movil_collections_live.control SET paused_at=clock_timestamp()-interval '4 hours' WHERE scope_ref=$1",[owner.scopeRef])
  await f.q("UPDATE movil_collections_live.scope SET paused_at=clock_timestamp()-interval '4 hours' WHERE scope_ref=$1",[owner.scopeRef])
  await f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
  const before=await f.protectedCounts(),budget=await f.spend()
  let providerCalls=0,modelQueries=0
  const model=createSaraDaptaDialogueModel({enabled:true,flowUrl,dailyCredits:100,
   query:(_operation,sql,params)=>{modelQueries++;return f.worker(sql,params)},fetchImpl:async(_url,init)=>{
    providerCalls++
    const body=JSON.parse(JSON.parse(init.body).payload)
    assert.deepEqual(body.messages,[{role:'user',text:'gracias'}])
    return new Response(JSON.stringify({result:{version:2,intent:'thanks',lead:null,closing:null}}),{headers:{'content-type':'application/json'}})
   }})
  async function picture(chat,caption){
   const id=await chat.input(caption)
   await f.q('UPDATE public."AttentionMessage" SET attachment=$1::jsonb WHERE id=$2',[JSON.stringify(photo),id])
   return id
  }
  async function noAdmission(id,row){
   assert.deepEqual(await f.worker('SELECT * FROM movil_collections_live.sara_dapta_dialogue_admit($1,$2,$3,$4,$5,100)',[...args,id,row.conversation_version]),[])
   assert.equal(await model.prepare(owner,row),false)
  }
  async function fixedHandoff(id){
   const row=await f.candidate(id)
   assert.equal(row?.action_kind,'handoff');assert.equal(row.reply_text,saraImageHandoff)
   assert.equal(saraDaptaDialogueCandidate(row),false,'fixed image copy bypasses the Dapta scheduler')
   assert.equal(saraDaptaContextCandidate(row),false)
   assert.equal(await f.bundle(id),null)
   const previousQueries=modelQueries
   await noAdmission(id,row)
   assert.equal(modelQueries,previousQueries,'the model does not even query admission for fixed handoffs')
  }
  const fresh=await f.chat()
  await fixedHandoff(await picture(fresh,'Pago total del celular 1234567890'))
  const superseded=await f.chat()
  await picture(superseded,'Comprobante de pago')
  await fixedHandoff(await superseded.input('Sí es el comprobante de pago'))

  const reviewed=await f.chat(),reviewedPhoto=await picture(reviewed,'Comprobante de pago')
  await f.send(reviewedPhoto,'handoff',saraImageHandoff)
  await f.q(`UPDATE public."AttentionMessage" SET "sentAt"="sentAt"-interval '20 minutes' WHERE "conversationId"=$1`,[reviewed.conversation])
  await f.q(`UPDATE public."AttentionMetaOutbox" SET "sendStartedAt"="sendStartedAt"-interval '20 minutes' WHERE "conversationId"=$1`,[reviewed.conversation])
  const human=randomUUID(),wamid='wamid.'+human
  await f.q(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,"metaPhoneNumberId","metaWamid",text,author,"deliveryStatus",attachment,"sentAt")
    VALUES($1,$2,'meta:'||$3,'outbound',$4,$3,'','WhatsApp Business','delivered',$5::jsonb,clock_timestamp()-interval '11 minutes')`,
   [human,reviewed.conversation,wamid,line,JSON.stringify({kind:'sticker',mimeType:'image/webp',mediaId:'123456700098'})])
  const ack=await reviewed.input('Con mucho gusto')
  await f.q(`UPDATE public."AttentionMessage" SET "sentAt"=clock_timestamp()-interval '10 minutes 1 second' WHERE id=$1`,[ack])
  await f.q(`UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1) WHERE id=$2`,[ack,reviewed.conversation])
  await f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
  const [classified]=await f.q('SELECT movil_collections_identity.sara_image_handoff_route($1,$2,$3,$4) AS route',[...args,ack])
  assert.equal(classified.route,'reviewed-ack')
  const [nativeDefinition]=await f.q("SELECT prosrc AS body FROM pg_proc WHERE oid=to_regprocedure('movil_audio.native_candidate(text,text,text,uuid,uuid)')")
  assert.ok(!nativeDefinition.body.includes('image_context')&&!nativeDefinition.body.includes('Recibí tu imagen. Si es un comprobante')&&!nativeDefinition.body.includes('Recibí tu comprobante. Para verificar si el pago fue aplicado'))
  const ackRow=await f.candidate(ack)
  assert.equal(ackRow?.action_kind,'thanks');assert.equal(ackRow.reply_text,copies.general.thanks)
  await noAdmission(ack,ackRow)
  assert.equal(providerCalls,0);assert.equal(await f.spend(),budget)

  const courtesy=await f.chat(),thanks=await courtesy.input('Gracias'),normal=await f.candidate(thanks)
  assert.equal(normal?.action_kind,'thanks')
  assert.equal(normal.reply_text,copies.general.thanks)
  assert.equal(saraDaptaDialogueCandidate(normal),true,'ordinary courtesy with the same copy is still eligible')
  assert.equal(await model.prepare(owner,normal),true)
  assert.equal(providerCalls,1);assert.equal(await f.spend(),budget+10)
  assert.deepEqual(await f.protectedCounts(),before)
 }finally{await f.db.close()}
})

test('human closure and pending image complements do not reopen AI, while a new credit request remains eligible',{timeout:300000},async()=>{
 const f=await contextFixture()
 try{
  await f.db.exec(`ALTER TABLE public."AttentionConversation" ADD COLUMN "closedAt" timestamptz;
   ALTER TABLE public."AttentionConversation" ADD COLUMN "assigneeName" text;`)
  await install(f)
  await f.q('BEGIN')
  await upgradeSaraHypotheticalPayment(f.db);await upgradeSaraResumeContext(f.db)
  await installSaraDaptaDialogue(f.db);await grantSaraDaptaDialogueRuntime(f.db);await upgradeSaraResumeDialogue(f.db)
  await upgradeSaraImageHandoff(f.db);await upgradeSaraImageHandoffQueue(f.db);await upgradeSaraHumanImageDialogue(f.db)
  await upgradeSaraImageCourtesy(f.db)
  await f.q('COMMIT')
  await f.q("SELECT set_config('finser.sara_dialogue_mode','v2',false)")
  await f.q("UPDATE movil_collections_live.control SET paused_at=clock_timestamp()-interval '4 hours' WHERE scope_ref=$1",[owner.scopeRef])
  await f.q("UPDATE movil_collections_live.scope SET paused_at=clock_timestamp()-interval '4 hours' WHERE scope_ref=$1",[owner.scopeRef])
  const renew=()=>f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
  await renew()
  async function oldCourtesy(){
   const chat=await f.chat(),prior=await chat.input('Necesito ayuda con mi crédito')
   await f.q(`UPDATE public."AttentionMessage" SET "sentAt"=clock_timestamp()-interval '14 minutes' WHERE id=$1`,[prior])
   const human=randomUUID()
   await f.q(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,"metaPhoneNumberId","metaWamid",text,author,"deliveryStatus","sentAt")
    VALUES($1,$2,'meta:'||$3,'outbound',$4,$3,'Gracias','WhatsApp Business','delivered',clock_timestamp()-interval '11 minutes')`,[human,chat.conversation,'wamid.'+human,line])
   const inbound=await chat.input('Gracias')
   await f.q(`UPDATE public."AttentionMessage" SET "sentAt"=clock_timestamp()-interval '10 minutes 1 second' WHERE id=$1`,[inbound])
   await f.q('UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1) WHERE id=$2',[inbound,chat.conversation])
   const row=await f.candidate(inbound)
   assert.equal(row?.action_kind,'thanks')
   return row
  }
  const previouslyAdmitted=await oldCourtesy()
  const [attempt]=await f.worker('SELECT * FROM movil_collections_live.sara_dapta_dialogue_admit($1,$2,$3,$4,$5,100)',[...args,previouslyAdmitted.inbound_id,previouslyAdmitted.conversation_version])
  assert.ok(attempt?.reservation_ref)
  const previouslyReserved=await oldCourtesy()
  const [reservation]=await f.worker('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
   [...args,previouslyReserved.inbound_id,previouslyReserved.conversation_version,'OLD-CLOSURE-'+previouslyReserved.inbound_id,'f'.repeat(64),'thanks',previouslyReserved.reply_text,null,null])
  assert.equal(reservation?.result,'reserved')
  await f.q('BEGIN');await upgradeSaraConversationState(f.db);await upgradeSaraConversationState(f.db);await f.q('COMMIT')
  await verifySaraConversationState(f.db);await verifySaraImageCourtesy(f.db);await verifySaraHumanImageDialogue(f.db,{access:'active'})
  const [settled]=await f.worker('SELECT movil_collections_live.sara_dapta_dialogue_settle($1,$2,$3,$4,$5,$6,$7) AS ok',[...args,attempt.reservation_ref,'thanks','Con gusto.',null])
  assert.equal(settled.ok,false,'an old provider proposal cannot revive a suppressed native turn')
  const [started]=await f.worker('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...args,reservation.outbox_id,reservation.lease_token])
  assert.equal(started.ok,false,'an old reserved courtesy cannot start a new external send')
  const budget=await f.spend(),protectedBefore=await f.protectedCounts()
  const state=async chat=>(await f.q(`SELECT mode,status,"assigneeKey","assigneeUserId","assigneeSellerId","assigneeName","closedAt"
   FROM public."AttentionConversation" WHERE id=$1`,[chat.conversation]))[0]
  const outboxes=async chat=>(await f.q('SELECT count(*)::int AS n FROM public."AttentionMetaOutbox" WHERE "conversationId"=$1',[chat.conversation]))[0].n
  const version=async chat=>(await f.q('SELECT version FROM public."AttentionConversation" WHERE id=$1',[chat.conversation]))[0].version
  async function assertSilent(chat,inbound){
   await renew()
   const previousState=await state(chat),previousOutboxes=await outboxes(chat),v=await version(chat)
   assert.deepEqual(await f.q('SELECT * FROM movil_audio.native_candidate($1,$2,$3,$4,NULL)',[...args,inbound]),[])
   assert.equal(await f.candidate(inbound),undefined)
   assert.ok(!(await f.worker('SELECT * FROM movil_collections_live.observe($1,$2,$3)',args)).some(row=>row.inbound_id===inbound))
   assert.deepEqual(await f.worker('SELECT * FROM movil_collections_live.sara_dapta_context_admit($1,$2,$3,$4,$5,100)',[...args,inbound,v]),[])
   assert.deepEqual(await f.worker('SELECT * FROM movil_collections_live.sara_dapta_dialogue_admit($1,$2,$3,$4,$5,100)',[...args,inbound,v]),[])
   assert.equal(await f.bundle(inbound),null)
   assert.deepEqual(await state(chat),previousState)
   assert.equal(await outboxes(chat),previousOutboxes)
  }

  const pending=await f.chat(),image=await pending.input('Comprobante de pago')
  await f.q('UPDATE public."AttentionMessage" SET attachment=$1::jsonb WHERE id=$2',[JSON.stringify(photo),image])
  await f.send(image,'handoff',saraImageHandoff)
  await f.q(`UPDATE public."AttentionMessage" SET "sentAt"="sentAt"-interval '20 minutes' WHERE "conversationId"=$1`,[pending.conversation])
  await f.q(`UPDATE public."AttentionMetaOutbox" SET "sendStartedAt"="sendStartedAt"-interval '20 minutes' WHERE "conversationId"=$1`,[pending.conversation])
  const complement=await pending.input('Pago 2 de enero')
  const queueState=await state(pending)
  assert.equal(queueState.mode,'human_requested');assert.equal(queueState.status,'pending')
  assert.equal(await outboxes(pending),1)
  await assertSilent(pending,complement)
  const pendingNew=await pending.input('Mi crédito'),pendingRow=await f.candidate(pendingNew)
  assert.equal(pendingRow?.action_kind,'request-document','unrelated new credit inquiry is not trapped by the pending image')
  assert.deepEqual(await state(pending),queueState)
  assert.equal(await outboxes(pending),1)

  const closed=await f.chat(),prior=await closed.input('Necesito ayuda con mi crédito')
  await f.q(`UPDATE public."AttentionMessage" SET "sentAt"=clock_timestamp()-interval '14 minutes' WHERE id=$1`,[prior])
  const human=randomUUID(),wamid='wamid.'+human
  await f.q(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,"metaPhoneNumberId","metaWamid",text,author,"deliveryStatus","sentAt")
    VALUES($1,$2,'meta:'||$3,'outbound',$4,$3,'Gracias','WhatsApp Business','delivered',clock_timestamp()-interval '11 minutes')`,[human,closed.conversation,wamid,line])
  await f.q(`UPDATE public."AttentionConversation" SET mode='human',status='closed',"closedAt"=clock_timestamp()-interval '10 minutes 50 seconds'
    WHERE id=$1`,[closed.conversation])
  const acknowledgement=await closed.input('Con mucho gusto')
  // Mirror the persisted inbound webhook's reopen rule for a manually closed thread.
  await f.q(`UPDATE public."AttentionMessage" SET "sentAt"=clock_timestamp()-interval '10 minutes 1 second' WHERE id=$1`,[acknowledgement])
  await f.q(`UPDATE public."AttentionConversation" c SET "metaLastInboundAt"=m."sentAt",
    status=CASE WHEN c.status='closed' AND m."sentAt">COALESCE(c."closedAt",c."updatedAt") THEN 'pending' ELSE c.status END,
    "closedAt"=CASE WHEN c.status='closed' AND m."sentAt">COALESCE(c."closedAt",c."updatedAt") THEN NULL ELSE c."closedAt" END
    FROM public."AttentionMessage" m WHERE m.id=$1 AND c.id=$2`,[acknowledgement,closed.conversation])
  const reopened=await state(closed)
  assert.equal(reopened.mode,'human');assert.equal(reopened.status,'pending');assert.equal(reopened.closedAt,null)
  await assertSilent(closed,acknowledgement)
  assert.equal(await outboxes(closed),0)
  assert.equal(await f.spend(),budget)

  const newRequest=await closed.input('Mi crédito'),row=await f.candidate(newRequest)
  assert.ok(row,'a new substantive request must remain eligible')
  assert.equal(row.action_kind,'request-document')
  assert.ok(saraDaptaDialogueCandidate(row))
  let providerCalls=0
  const model=createSaraDaptaDialogueModel({enabled:true,flowUrl,dailyCredits:100,query:(_operation,sql,params)=>f.worker(sql,params),fetchImpl:async(_url,init)=>{
   providerCalls++
   const body=JSON.parse(JSON.parse(init.body).payload)
   assert.equal(body.messages.at(-1).text,'mi credito')
   return new Response(JSON.stringify({result:{version:2,intent:'credit-summary',lead:null,closing:null}}),{headers:{'content-type':'application/json'}})
  }})
  assert.equal(await model.prepare(owner,row),true)
  assert.equal(providerCalls,1)
  assert.equal(await f.spend(),budget+10)
  assert.equal((await f.candidate(newRequest)).action_kind,'request-document')
  assert.deepEqual(await f.protectedCounts(),protectedBefore)
 }finally{await f.db.close()}
})

test('natural installment extension reaches the native financial stage and keeps its exact offer and official cost explanation',{timeout:300000},async()=>{
 const f=await contextFixture()
 try{
  await f.db.exec(`ALTER TABLE public."AttentionConversation" ADD COLUMN "closedAt" timestamptz;
   ALTER TABLE public."AttentionConversation" ADD COLUMN "assigneeName" text;`)
  await install(f)
  await f.q('BEGIN')
  await upgradeSaraHypotheticalPayment(f.db);await upgradeSaraResumeContext(f.db)
  await installSaraDaptaDialogue(f.db);await grantSaraDaptaDialogueRuntime(f.db);await upgradeSaraResumeDialogue(f.db)
  await upgradeSaraImageHandoff(f.db);await upgradeSaraImageHandoffQueue(f.db);await upgradeSaraHumanImageDialogue(f.db)
  await upgradeSaraImageCourtesy(f.db);await upgradeSaraConversationState(f.db)
  await upgradeSaraExtensionRequestLanguage(f.db)
  const grants=()=>f.q(`SELECT p.oid::regprocedure::text AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname LIKE 'movil_%' AND has_schema_privilege('movil_collections_live_worker',n.oid,'USAGE')
     AND has_function_privilege('movil_collections_live_worker',p.oid,'EXECUTE') ORDER BY 1`)
  const priorGrants=await grants()
  await upgradeSaraDaptaExtensionStage(f.db);await upgradeSaraDaptaExtensionStage(f.db)
  await f.q('COMMIT')
  await verifySaraDaptaExtensionStage(f.db,{access:'active'})
  await verifySaraHumanImageDialogue(f.db,{access:'active'})
  await verifySaraDaptaDialogue(f.db,{access:'active'})
  assert.deepEqual(await grants(),priorGrants)
  await f.q("SELECT set_config('finser.sara_dialogue_mode','v2',false)")
  await f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
  const natural='Sara es que necesitaba hasta el 5 para poder pagar la cuota del teléfono ya que me toca mañana y me pagan el 5'
  const stage=async raw=>(await f.q("SELECT movil_collections_model.dialogue_stage('balance','',$1) AS value",[raw]))[0].value
  assert.equal(await stage(natural),'extension')
  assert.notEqual(await stage('Pagué la cuota el 5'),'extension')
  const chat=await f.chat(),document='900850141',due=new Date(Date.now()+14*86400000).toISOString().slice(0,10)
  await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
    "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
    VALUES(972,'LAB-DIALOGUE-EXTENSION','ACTIVO',300000,100000,3,'QUINCENAL',$1,$1,$2,$3,'CC','1980-01-01',240000,45000,15000)`,[due,chat.contact.slice(2),document])
  const before=await f.protectedCounts(),budget=await f.spend()
  const first=await chat.input('Mi crédito'),prompt=await f.candidate(first)
  assert.equal(prompt?.action_kind,'request-document')
  await f.send(first,prompt.action_kind,prompt.reply_text)
  const identity=await chat.input(document),initial=await f.bundle(identity)
  assert.ok(initial?.nativeDigest)
  await f.send(identity,'balance','Te quedan 3 cuotas pendientes.',initial.nativeDigest)

  async function presentExact(request,canonical,intent,expectedStage){
   const id=await chat.input(request),row=await f.candidate(id),bundle=await f.bundle(id)
   assert.equal(row?.action_kind,'balance')
   assert.ok(bundle?.nativeDigest)
   const [admitted]=await f.worker('SELECT * FROM movil_collections_live.sara_dapta_dialogue_admit($1,$2,$3,$4,$5,100)',[...args,id,row.conversation_version])
   assert.equal(admitted?.native?.stage,expectedStage)
   assert.doesNotMatch(JSON.stringify(admitted.messages),/900850141|LAB-DIALOGUE-EXTENSION|100000|2027-01-04/)
   const [settled]=await f.worker('SELECT movil_collections_live.sara_dapta_dialogue_settle($1,$2,$3,$4,$5,$6,$7) AS ok',[...args,admitted.reservation_ref,intent,'Con gusto te ayudo.',null])
   assert.equal(settled.ok,true)
   const [out]=await f.worker('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
    [...args,id,row.conversation_version,'EXTENSION-DIALOGUE-'+id,'e'.repeat(64),'balance',canonical,bundle.nativeDigest,null])
   assert.equal(out?.result,'reserved')
   const rendered=await f.worker('SELECT * FROM movil_collections_live.sara_dapta_dialogue_presentation($1,$2,$3,$4,$5)',[...args,out.outbox_id,out.lease_token])
   assert.deepEqual(rendered,[{text:canonical}])
   const [saved]=await f.q('SELECT text,"presentationText" FROM public."AttentionMetaOutbox" WHERE id=$1',[out.outbox_id])
   assert.equal(saved.text,canonical);assert.equal(saved.presentationText,null)
   assert.equal((await f.worker('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...args,out.outbox_id,out.lease_token]))[0].ok,true)
   const receipt='wamid.extension-dialogue.'+id
   assert.equal((await f.worker('SELECT movil_collections_live.finish_send($1,$2,$3,$4,$5,$6,false) AS state',[...args,out.outbox_id,out.lease_token,receipt]))[0].state,'accepted')
   const [message]=await f.q(`UPDATE public."AttentionMetaOutbox" SET status='delivered',"deliveryAt"=clock_timestamp() WHERE id=$1 RETURNING "messageId" AS id`,[out.outbox_id])
   await f.q(`UPDATE public."AttentionMessage" SET "deliveryStatus"='delivered' WHERE id=$1`,[message.id])
  }
  const offer=saraExtensionOffer(1,'LAB-DIALOGUE-EXTENSION','2027-01-02',[{days:1,expiresOn:'2027-01-03',promiseAmount:100000},{days:2,expiresOn:'2027-01-04',promiseAmount:100000}])
  await presentExact(natural,offer,'extension','extension')
  // Presentation cannot add conversational filler to this canonical financial
  // explanation even when the provider's stage is ordinary credit-summary.
  const cost='Entiendo tu duda. El total de las cuotas pendientes incluye el costo de la financiación. El saldo de cuotas es $300.000.'
  await presentExact('Cuántas cuotas debo',cost,'credit-summary','credit-summary')
  assert.equal(await f.spend(),budget+20)
  assert.deepEqual(await f.protectedCounts(),before)
 }finally{await f.db.close()}
})
