import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {fileURLToPath} from 'node:url'
import {createJiti} from 'jiti'
import {applySaraContextualAbonoSchema,applySaraResumeContextSchema,applySaraImageHandoffSchema} from '../scripts/movil-ai-mfin/install-collections-live.mjs'
import {installSaraDaptaDialogue,grantSaraDaptaDialogueRuntime,saraDaptaDialogueLegacyPresentationBody,upgradeSaraDaptaExtensionContext,verifySaraDaptaExtensionContext,verifySaraDaptaExtensionStage,verifySaraHumanImageDialogue,verifySaraResumeDialogue,verifySaraDaptaDialogue,saraDaptaExtensionContextV1MessagesBody,saraDaptaExtensionContextV1AdmitBody} from '../scripts/movil-ai-mfin/sara-dapta-dialogue.mjs'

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
const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
const endpoint='https://api.dapta.ai/api/7496b9a3ee788b2c/finser-pay-motor-conversacional-movil-ai-produccion'
const flowUrl=endpoint+'?x-api-key=Il1GJ-'+'R'.repeat(38)

test('extension intent keeps the native workflow and fixed public meaning through a date-bearing follow-up',{timeout:300000},async()=>{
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
    ['movil_collections_live.sara_dapta_dialogue_admit(text,text,text,uuid,int,bigint)',saraDaptaExtensionContextV1AdmitBody]]){
    const [definition]=await f.q('SELECT prosrc AS body,pg_get_functiondef(oid) AS ddl FROM pg_proc WHERE oid=to_regprocedure($1)',[signature])
    await f.q(definition.ddl.replace(definition.body,()=>body))
  }
  await verifySaraDaptaExtensionContext(f.db,{access:'active'}) // Exact deployed V1 schema.
  await upgradeSaraDaptaExtensionContext(f.db)
  await upgradeSaraDaptaExtensionContext(f.db)
  await f.q('COMMIT')
  await verifySaraDaptaExtensionContext(f.db,{access:'active'});await verifySaraDaptaExtensionStage(f.db,{access:'active'})
  await verifySaraHumanImageDialogue(f.db,{access:'active'});await verifySaraResumeDialogue(f.db,{access:'active'});await verifySaraDaptaDialogue(f.db,{access:'active'})
  await f.q("SELECT set_config('finser.sara_dialogue_mode','v2',false)")
  const renew=()=>f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef]);await renew()
  const chat=await f.chat(),document='900850671',due=new Date(Date.now()+14*86400000).toISOString().slice(0,10)
  await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
   "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
   VALUES(976,'LAB-EXTENSION-CONTEXT','ACTIVO',300000,100000,3,'QUINCENAL',$1,$1,$2,$3,'CC','1980-01-01',240000,45000,15000)`,[due,chat.contact.slice(2),document])
  const protectedBefore=await f.protectedCounts()
  const observed=[]
  const model=createSaraDaptaDialogueModel({enabled:true,flowUrl,dailyCredits:100,query:(_op,sql,params)=>f.worker(sql,params),fetchImpl:async(url,init)=>{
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
  const direct=await f.chat(),prior=await direct.input('Hola')
  await askDocument(prior)
  const spellingAndInstallment=await direct.input('Quiero una prologa para la cuota 36')
  const directCandidate=await f.candidate(spellingAndInstallment)
  assert.equal(directCandidate?.action_kind,'request-document')
  assert.equal(await route(spellingAndInstallment),null,'a direct request does not depend on a previous extension')
  assert.equal(await model.prepare(owner,directCandidate),true)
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
