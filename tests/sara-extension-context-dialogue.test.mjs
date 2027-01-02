import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {fileURLToPath} from 'node:url'
import {createJiti} from 'jiti'
import {applySaraContextualAbonoSchema,applySaraResumeContextSchema,applySaraImageHandoffSchema} from '../scripts/movil-ai-mfin/install-collections-live.mjs'
import {upgradeSaraDaptaPaymentReadTopics} from '../scripts/movil-ai-mfin/sara-dapta-context.mjs'
import {installSaraDaptaDialogue,grantSaraDaptaDialogueRuntime,saraDaptaDialogueLegacyPresentationBody,upgradeSaraDaptaExtensionContext,verifySaraDaptaExtensionContext,verifySaraDaptaExtensionStage,verifySaraHumanImageDialogue,verifySaraResumeDialogue,verifySaraDaptaDialogue,saraDaptaExtensionContextV1MessagesBody,saraDaptaExtensionContextV1AdmitBody,saraDaptaExtensionContextPresentationBody,saraDaptaExtensionContextSettleBody,upgradeSaraPersistedCreditDialogue} from '../scripts/movil-ai-mfin/sara-dapta-dialogue.mjs'

const fixtureUrl=new URL('./atencion-sara-payment-proof-context.test.mjs',import.meta.url).href
const hooks=registerHooks({load(location,options,next){
 const loaded=next(location,options)
 if(location!==fixtureUrl)return loaded
 return {...loaded,source:readFileSync(new URL(location),'utf8').replace("import test from 'node:test'","const test=()=>undefined")+'\nexport {contextFixture,install,owner}\n'}
}})
const {contextFixture,install,owner}=await import(fixtureUrl)
hooks.deregister()
const jiti=createJiti(import.meta.url,{alias:{'@':fileURLToPath(new URL('..',import.meta.url))}})
const {createSaraDaptaDialogueModel,saraDaptaDialogueCandidate}=await jiti.import('../lib/integraciones/movil-ai/collections-live/sara-dapta-dialogue-model.ts')
const {saraBirthyearOffer,saraBirthyearCopies,saraGeneralExtension}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts')
const {createVerifiedHolderCreditSource}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context.ts')
const {officialCreditPlanPorts}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context-native.ts')
const {collectionsAccountSummary}=await jiti.import('../lib/integraciones/movil-ai/collections-live/account-summary.ts')
const {paymentProofSummary}=await jiti.import('../lib/integraciones/movil-ai/collections-live/payment-proof.ts')
const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
const endpoint='https://api.dapta.ai/api/7496b9a3ee788b2c/finser-pay-motor-conversacional-movil-ai-produccion'
const flowUrl=endpoint+'?x-api-key=Il1GJ-'+'R'.repeat(38)

test('extension intent keeps the native workflow and fixed public meaning through a date-bearing follow-up',{timeout:300000},async t=>{
 const f=await contextFixture()
 try{
  await f.db.exec(`ALTER TABLE public."AttentionConversation" ADD COLUMN "closedAt" timestamptz;
   ALTER TABLE public."AttentionConversation" ADD COLUMN "assigneeName" text;`)
  await install(f)
  await f.q('BEGIN')
  await installSaraDaptaDialogue(f.db);await grantSaraDaptaDialogueRuntime(f.db)
  const [presentation]=await f.q("SELECT prosrc AS body,pg_get_functiondef(oid) AS ddl FROM pg_proc WHERE oid='movil_collections_live.sara_dapta_dialogue_presentation(text,text,text,uuid,uuid)'::regprocedure")
  await f.q(presentation.ddl.replace(presentation.body,()=>saraDaptaDialogueLegacyPresentationBody))
  await applySaraContextualAbonoSchema(f.db);await applySaraResumeContextSchema(f.db);await applySaraImageHandoffSchema(f.db)
  for(const [signature,body] of [
    ['movil_collections_model.dialogue_messages(text,text,text,uuid)',saraDaptaExtensionContextV1MessagesBody],
    ['movil_collections_live.sara_dapta_dialogue_admit(text,text,text,uuid,int,bigint)',saraDaptaExtensionContextV1AdmitBody],
    ['movil_collections_live.sara_dapta_dialogue_presentation(text,text,text,uuid,uuid)',saraDaptaExtensionContextPresentationBody],
    ['movil_collections_live.sara_dapta_dialogue_settle(text,text,text,uuid,text,text,text)',saraDaptaExtensionContextSettleBody]]){
    const [definition]=await f.q('SELECT prosrc AS body,pg_get_functiondef(oid) AS ddl FROM pg_proc WHERE oid=to_regprocedure($1)',[signature])
    await f.q(definition.ddl.replace(definition.body,()=>body))
  }
  await verifySaraDaptaExtensionContext(f.db,{access:'active'}) // Exact deployed V1 schema.
  await upgradeSaraDaptaExtensionContext(f.db)
  await upgradeSaraDaptaExtensionContext(f.db)
  await upgradeSaraPersistedCreditDialogue(f.db)
  await upgradeSaraPersistedCreditDialogue(f.db)
  await upgradeSaraDaptaPaymentReadTopics(f.db)
  await upgradeSaraDaptaPaymentReadTopics(f.db)
  await f.q('COMMIT')
  await verifySaraDaptaExtensionContext(f.db,{access:'active'});await verifySaraDaptaExtensionStage(f.db,{access:'active'})
  await verifySaraHumanImageDialogue(f.db,{access:'active'});await verifySaraResumeDialogue(f.db,{access:'active'});await verifySaraDaptaDialogue(f.db,{access:'active'})
  await f.q("SELECT set_config('finser.sara_dialogue_mode','v2',false)")
  const renew=()=>f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef]);await renew()
  const chat=await f.chat(),document='900850671',due=new Date(Date.now()+14*86400000).toISOString().slice(0,10)
  await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
   "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
   VALUES(976,'LAB-EXTENSION-CONTEXT','ACTIVO',300000,100000,3,'QUINCENAL',$1,$1,$2,$3,'CC','1980-01-01',240000,45000,15000)`,[due,chat.contact.slice(2),document])
  // The language provider may recover a specific read intent from an otherwise
  // generic turn, but the native request and verified holder still control it.
  await t.test('Dapta preserves payment history and payment status through verified native financial reads',async()=>{
  for(const [index,topic,text,synthetic] of [
   [1,'payment-history','Me revisan los pagos que llevo','Historial de pagos'],
   [2,'payment-status','Pueden verificar si les llegó la plata','Validar el pago']]){
   await renew()
   const customer=await f.chat(),cc=String(900850680+index),creditId=980+index
   const paidAt=new Date(Date.now()-86400000).toISOString().slice(0,10)
   await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
     "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
     VALUES($1,$2,'ACTIVO',300000,100000,3,'QUINCENAL',$3,$3,$4,$5,'CC','1980-01-01',240000,45000,15000)`,[creditId,'LAB-DAPTA-PAYMENT-'+index,due,customer.contact.slice(2),cc])
   await f.q(`INSERT INTO public."CreditoAbono"(id,"creditoId",valor,"fechaAbono",estado,"fechaEfectivaPagoVerificada","updatedAt") VALUES($1,$2,100000,$3,'ACTIVO',true,clock_timestamp())`,[creditId+10000,creditId,paidAt])
   const counts=await f.protectedCounts(),request=await customer.input(text),generic=await f.candidate(request)
   assert.equal(generic?.action_kind,'clarification',text)
   assert.equal(await f.bundle(request),null)
   const paymentModel=createSaraDaptaDialogueModel({enabled:true,flowUrl,dailyCredits:100,query:(_op,sql,params)=>f.worker(sql,params),fetchImpl:async(_url,init)=>{
    const body=JSON.parse(JSON.parse(init.body).payload)
    assert.doesNotMatch(JSON.stringify(body.messages),/\d|LAB-DAPTA|@/)
    return new Response(JSON.stringify({result:{version:2,intent:topic,lead:null,closing:null}}),{headers:{'content-type':'application/json'}})
   }})
   assert.equal(await paymentModel.prepare(owner,generic),true,topic)
   const prompt=await f.candidate(request)
   assert.equal(prompt?.action_kind,'request-document')
   const wamid=await f.send(request,prompt.action_kind,prompt.reply_text)
   const [pending]=await f.q('SELECT movil_collections_identity.sara_dapta_context_direct_request($1,$2,$3,$4) AS topic',[...args,request])
   assert.equal(pending.topic,synthetic)
   const supplied=await customer.input(cc,wamid),official=await f.bundle(supplied)
   assert.equal(official?.supportTopic,topic)
   assert.equal(official?.intent,'balance')
   assert.deepEqual(official?.credits.map(item=>item.id),[creditId])
   assert.equal((await f.candidate(supplied))?.action_kind,'balance')
   const holder=createVerifiedHolderCreditSource({enabled:true,birthyearEnabled:true,reader:{read:async()=>official},canonical:officialCreditPlanPorts,referenceKey:Buffer.alloc(32,4)})
   const verified=await holder.read(owner,supplied,'LAB-DAPTA-READ-'+index)
   assert.equal(verified.status,'ready')
   const records=verified.context.source.creditos,answer=collectionsAccountSummary(records,verified.contactAccess,topic)
   if(topic==='payment-history')assert.match(answer,/\$\s?100\.000/)
   else{
    assert.match(answer,/necesito la fecha y el valor/i)
    assert.match(paymentProofSummary(records,{day:paidAt,amountCents:10000000},'typed'),/encontré un pago registrado/i)
   }
   await f.send(supplied,'balance',answer,official.nativeDigest)
   assert.deepEqual(await f.protectedCounts(),counts,'read-only route cannot modify credit, payments or authorization')
  }
  })
  const protectedBefore=await f.protectedCounts()
  const observed=[],diagnostics=[]
  const model=createSaraDaptaDialogueModel({enabled:true,flowUrl,dailyCredits:100,report:stage=>diagnostics.push(stage),query:(_op,sql,params)=>f.worker(sql,params),fetchImpl:async(url,init)=>{
   assert.equal(url,endpoint)
   const body=JSON.parse(JSON.parse(init.body).payload)
   assert.equal(body.native.stage,'extension')
   assert.ok(body.messages.every(message=>!/\d/.test(message.text)))
   assert.doesNotMatch(JSON.stringify(body.messages),/900850671|LAB-EXTENSION-CONTEXT|PERSONA FICTICIA|100000|1980/)
   observed.push(body)
   return new Response(JSON.stringify({result:{version:2,intent:'extension',lead:null,closing:null}}),{headers:{'content-type':'application/json'}})
  }})
  const route=async id=>(await f.q('SELECT movil_collections_identity.sara_extension_conversation_context($1,$2,$3,$4) AS value',[...args,id]))[0].value
  async function askDocument(id){
   await renew()
   const row=await f.candidate(id)
   assert.equal(row?.action_kind,'request-document');assert.notEqual(row.reply_text,saraGeneralExtension)
   await f.send(id,row.action_kind,row.reply_text)
  }
  const greeting=await chat.input('Hola')
  await askDocument(greeting)
  const request=await chat.input('Para realizar una prórroga'),first=await f.candidate(request)
  assert.equal(first?.action_kind,'request-document')
  assert.equal(await model.prepare(owner,first),true)
  await askDocument(request)
  const followup=await chat.input('Si el 6 me pagan'),next=await f.candidate(followup)
  assert.equal(await route(followup),'quiero una prorroga')
  assert.equal(next?.action_kind,'request-document')
  assert.equal(await model.prepare(owner,next),true)
  const actual=observed.at(-1)
  assert.equal(actual.messages.at(-1).text,'quiero una prorroga necesito esperar para pagar')
  assert.ok(actual.messages.slice(0,-1).some(message=>message.text.includes('prorroga')))
  const [decision]=await f.q('SELECT legacy_route,native_stage FROM movil_collections_model.dialogue_attempt WHERE inbound_id=$1',[followup])
  assert.deepEqual(decision,{legacy_route:false,native_stage:'extension'})
  await askDocument(followup)
  const supplied=await chat.input(document),bundle=await f.bundle(supplied),verified=await f.candidate(supplied)
  assert.ok(bundle?.nativeDigest);assert.equal(bundle.intent,'balance');assert.equal(bundle.supportTopic??null,null)
  assert.equal(verified?.action_kind,'balance')
  assert.equal(await model.prepare(owner,verified),true)
  assert.equal(observed.at(-1).messages.at(-1).text,'dato omitido')

  const alternate=await f.chat()
  await askDocument(await alternate.input('Para realizar una prórroga'))
  await askDocument(await alternate.input('Si el 6 me pagan'))
  const alternateDoc=await alternate.input(document)
  assert.equal(await f.bundle(alternateDoc),null)
  assert.equal(await f.advance(alternateDoc),'offer')
  const challenge=await f.candidate(alternateDoc)
  assert.equal(challenge?.action_kind,'clarification');assert.equal(challenge.reply_text,saraBirthyearOffer)
  assert.ok(saraBirthyearCopies.includes(challenge.reply_text));assert.equal(saraDaptaDialogueCandidate(challenge),false)
  const calls=observed.length
  assert.equal(await model.prepare(owner,challenge),false)
  assert.equal(observed.length,calls)

  const unrelated=await f.chat(),dateOnly=await unrelated.input('Si el 6 me pagan')
  assert.equal(await route(dateOnly),null)
  const [projection]=await f.q('SELECT movil_collections_model.dialogue_messages($1,$2,$3,$4) AS messages',[...args,dateOnly])
  assert.ok(!projection.messages?.some(message=>message.text==='quiero una prorroga necesito esperar para pagar'))
  await renew()
  const direct=await f.chat(),prior=await direct.input('Hola')
  await askDocument(prior)
  const spellingAndInstallment=await direct.input('Quiero una prologa para la cuota 36')
  const directCandidate=await f.candidate(spellingAndInstallment)
  assert.equal(directCandidate?.action_kind,'request-document')
  assert.equal(await route(spellingAndInstallment),null,'a direct request does not depend on a previous extension')
  assert.equal(await model.prepare(owner,directCandidate),true,diagnostics.slice(-8).join(','))
  const directProjection=observed.at(-1)
  assert.equal(directProjection.native.stage,'extension')
  assert.equal(directProjection.messages.at(-1).text,'quiero una prorroga necesito esperar para pagar')
  assert.ok(directProjection.messages.slice(0,-1).some(message=>message.text.includes('hola')),'sanitized prior history remains available')
  assert.ok(directProjection.messages.every(message=>!/[0-9]/.test(message.text)))
  assert.equal(await f.bundle(spellingAndInstallment),null)
  assert.deepEqual(await f.protectedCounts(),[{...protectedBefore[0],event_count:protectedBefore[0].event_count+1}],
   'only the expected official birthyear offer event changes; no credit, grant, session or payment mutation')


 }finally{await f.db.close()}
})
