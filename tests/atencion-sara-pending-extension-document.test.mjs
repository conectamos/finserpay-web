import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {applySaraContextualAbonoSchema,applySaraResumeContextSchema,applySaraImageHandoffSchema} from '../scripts/movil-ai-mfin/install-collections-live.mjs'
import {installSaraDaptaDialogue,grantSaraDaptaDialogueRuntime,saraDaptaDialogueLegacyPresentationBody} from '../scripts/movil-ai-mfin/sara-dapta-dialogue.mjs'
import {upgradeSaraExtensionPendingDocument,verifySaraExtensionPendingDocument} from '../scripts/movil-ai-mfin/sara-extension-conversation-context.mjs'

const fixtureUrl=new URL('./atencion-sara-payment-proof-context.test.mjs',import.meta.url).href
const hooks=registerHooks({load(location,options,next){
 const loaded=next(location,options)
 if(location!==fixtureUrl)return loaded
 return {...loaded,source:readFileSync(new URL(location),'utf8').replace("import test from 'node:test'","const test=()=>undefined")+'\nexport {contextFixture,install,owner}\n'}
}})
const {contextFixture,install,owner}=await import(fixtureUrl)
hooks.deregister()
const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
const request='Será que puedo pagar el día 6 de enero'
const followup='Si se puede pagar ese día'
const cc='900831671'

test('a rapid extension follow-up retains the document supplied to a signed, accepted prompt before the first financial reply',{timeout:300000},async()=>{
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
  await upgradeSaraExtensionPendingDocument(f.db);await upgradeSaraExtensionPendingDocument(f.db)
  assert.equal(await verifySaraExtensionPendingDocument(f.db),true)
  await f.q('COMMIT')
  await f.q("SELECT set_config('finser.sara_dialogue_mode','v2',false)")
  const renew=()=>f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
  const context=id=>f.q('SELECT * FROM movil_collections_identity.sara_pending_extension_document($1,$2,$3,$4)',[...args,id])
  const docContext=id=>f.q('SELECT * FROM movil_collections_identity.birth_document_context($1,$2,$3,$4)',[...args,id])
  const chat=await f.chat(),due=new Date(Date.now()+86400000).toISOString().slice(0,10)
  await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
   "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
   VALUES(973,'LAB-EXTENSION-BURST','ACTIVO',300000,100000,3,'QUINCENAL',$1,$1,$2,$3,'CC','1980-01-01',240000,45000,15000)`,[due,chat.contact.slice(2),cc])
  const prompt=async customer=>{
   await renew();const id=await customer.input(request),candidate=await f.candidate(id)
   assert.equal(candidate?.action_kind,'request-document')
   const wamid=await f.send(id,candidate.action_kind,candidate.reply_text)
   const [outbound]=await f.q(`UPDATE public."AttentionMetaOutbox" SET status='accepted' WHERE wamid=$1 RETURNING "messageId" AS id`,[wamid])
   await f.q(`UPDATE public."AttentionMessage" SET "deliveryStatus"='accepted' WHERE id=$1`,[outbound.id])
   return {id,wamid}
  }
  const original=await prompt(chat)
  await renew();const document=await chat.input(cc,original.wamid)
  // The document was received but the financial response is still pending.
  assert.equal((await f.bundle(document))?.credits[0].id,973)
  const later=await chat.input(followup)
  assert.deepEqual(await context(later),[{document:cc,document_inbound_id:document,request_inbound_id:original.id}])
  assert.deepEqual(await docContext(later),await context(later))
  assert.equal((await f.candidate(later))?.action_kind,'balance')
  const latest=await chat.input('??')
  assert.deepEqual(await context(latest),await context(later))
  assert.equal((await f.candidate(latest))?.action_kind,'balance')
  const verified=await f.bundle(latest)
  assert.equal(verified?.intent,'balance');assert.equal(verified?.supportTopic,undefined)
  assert.deepEqual(verified?.credits.map(credit=>credit.id),[973])
  assert.ok(verified?.nativeDigest)
  await f.send(latest,'balance','Consulta de plazo verificada en laboratorio.',verified.nativeDigest)
  const guest=await f.chat(),guestPrompt=await prompt(guest)
  await guest.input(cc,guestPrompt.wamid)
  const guestFollowup=await guest.input(followup)
  assert.equal((await context(guestFollowup)).length,1,'the document is remembered for authorization only')
  assert.equal(await f.bundle(guestFollowup),null,'unverified alternate phone cannot read the financial record')
  assert.equal((await f.candidate(guestFollowup))?.action_kind,'clarification')
  const refused=await f.chat(),refusedPrompt=await prompt(refused)
  await refused.input(cc,'wamid.wrong-native-reply')
  assert.deepEqual(await context(await refused.input('??')),[])
  const interrupted=await f.chat(),interruptedPrompt=await prompt(interrupted)
  await interrupted.input(cc,interruptedPrompt.wamid)
  await interrupted.input('Cambiar cédula')
  assert.deepEqual(await context(await interrupted.input('??')),[])
 }finally{await f.db.close()}
})
