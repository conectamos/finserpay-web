import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {applySaraContextualAbonoSchema,applySaraResumeContextSchema,applySaraImageHandoffSchema} from '../scripts/movil-ai-mfin/install-collections-live.mjs'
import {installSaraDaptaDialogue,grantSaraDaptaDialogueRuntime,saraDaptaDialogueLegacyPresentationBody} from '../scripts/movil-ai-mfin/sara-dapta-dialogue.mjs'
import {saraMenuCopy,birthYearCopy,readSessionPrompt} from '../scripts/movil-ai-mfin/sara-birthyear-auth.mjs'
import {upgradeSaraEnrolledCreditEligibility,verifySaraEnrolledCreditEligibility} from '../scripts/movil-ai-mfin/sara-enrolled-credit-eligibility.mjs'

const fixtureUrl=new URL('./atencion-sara-payment-proof-context.test.mjs',import.meta.url).href
const hooks=registerHooks({load(location,options,next){
 const loaded=next(location,options)
 if(location!==fixtureUrl)return loaded
 return {...loaded,source:readFileSync(new URL(location),'utf8').replace("import test from 'node:test'","const test=()=>undefined")+'\nexport {contextFixture,install,owner}\n'}
}})
const {contextFixture,install,owner}=await import(fixtureUrl)
hooks.deregister()
const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]

test('INSCRITO supports the authenticated menu and existing financial read scope after a greeting',{timeout:300000},async()=>{
 const f=await contextFixture()
 try{
  await install(f)
  await f.q('BEGIN')
  await installSaraDaptaDialogue(f.db);await grantSaraDaptaDialogueRuntime(f.db)
  const [presentation]=await f.q("SELECT prosrc AS body,pg_get_functiondef(oid) AS ddl FROM pg_proc WHERE oid='movil_collections_live.sara_dapta_dialogue_presentation(text,text,text,uuid,uuid)'::regprocedure")
  await f.q(presentation.ddl.replace(presentation.body,()=>saraDaptaDialogueLegacyPresentationBody))
  await applySaraContextualAbonoSchema(f.db);await applySaraResumeContextSchema(f.db);await applySaraImageHandoffSchema(f.db)
  await upgradeSaraEnrolledCreditEligibility(f.db);await upgradeSaraEnrolledCreditEligibility(f.db)
  assert.equal(await verifySaraEnrolledCreditEligibility(f.db),true)
  await f.q('COMMIT')
  await f.q("SELECT set_config('finser.sara_dialogue_mode','v2',false)")
  const renew=()=>f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef]);await renew()
  const primary=await f.chat(),alternate=await f.chat(),numericAlternate=await f.chat(),unknown=await f.chat(),multiple=await f.chat(),document='900840671',due=new Date(Date.now()+14*86400000).toISOString().slice(0,10)
  await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
   "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
   VALUES(976,'LAB-GREETING-CONTEXT','INSCRITO',300000,100000,3,'QUINCENAL',$1,$1,$2,$3,'CC','1980-01-01',240000,45000,15000)`,[due,primary.contact.slice(2),document])
  await f.q(`INSERT INTO public."CreditoAbono"(id,"creditoId",valor,"fechaAbono",estado,"fechaEfectivaPagoVerificada","updatedAt") VALUES(10976,976,100000,$1,'ACTIVO',true,clock_timestamp())`,[due])
  const counts=await f.protectedCounts()
  const greetingDocument=async(chat,status,doc)=>{
   await renew()
   const earlier=await chat.input('Hola')
   await f.q(`UPDATE public."AttentionMessage" SET "sentAt"=clock_timestamp()-interval '17 minutes' WHERE id=$1`,[earlier])
   const hello=await chat.input('Buenas'),greeting=await f.candidate(hello)
   assert.equal(greeting?.action_kind,'request-document')
   const wamid=await f.send(hello,greeting.action_kind,greeting.reply_text)
   const [prompt]=await f.q(`UPDATE public."AttentionMetaOutbox" SET status=$1,"presentationText"='Hola, qué gusto saludarte. ¿Me compartes la cédula del titular para ayudarte?' WHERE wamid=$2 RETURNING "messageId" AS id`,[status,wamid])
   await f.q(`UPDATE public."AttentionMessage" SET "deliveryStatus"=$1,"presentationText"='Hola, qué gusto saludarte. ¿Me compartes la cédula del titular para ayudarte?' WHERE id=$2`,[status,prompt.id])
   const id=await chat.input(doc)
   const dctx=await f.q('SELECT * FROM movil_collections_identity.birth_document_context($1,$2,$3,$4)',[...args,id])
   assert.equal(dctx.length,1);assert.equal(dctx[0].document,doc)
   assert.equal(await f.bundle(id),null,'the document alone is not an account query')
   return id
  }
  const primaryDoc=await greetingDocument(primary,'accepted',document)
  assert.equal((await f.candidate(primaryDoc))?.reply_text,saraMenuCopy.menu)
  assert.equal(await f.advance(primaryDoc),'none')
  await f.send(primaryDoc,'clarification',saraMenuCopy.menu)
  const summary=async(chat)=>{
   const id=await chat.input('Cuántas cuotas pendientes tengo')
   const bundle=await f.bundle(id)
   assert.equal((await f.candidate(id))?.action_kind,'balance')
   assert.deepEqual(bundle.credits.map(c=>({id:c.id,estado:c.estado})),[{id:976,estado:'INSCRITO'}])
   assert.ok(bundle.nativeDigest)
   await f.send(id,'balance','Resumen de crédito verificado en laboratorio.',bundle.nativeDigest)
   return bundle
  }
  assert.equal((await summary(primary)).holderYearSessionRef,undefined)
  const primaryReceipt=await primary.input('COPIA DE RECIBO')
  const receiptBundle=await f.bundle(primaryReceipt)
  assert.equal(receiptBundle.intent,'receipt')
  assert.deepEqual(receiptBundle.credits.map(c=>c.id),[976])
  const primaryExtension=await primary.input('Quiero una prórroga')
  const extensionBundle=await f.bundle(primaryExtension)
  assert.equal(extensionBundle.intent,'balance');assert.equal(extensionBundle.supportTopic,undefined)
  assert.deepEqual(extensionBundle.credits.map(c=>c.id),[976])

  const alternateDoc=await greetingDocument(alternate,'sent',document)
  const authenticate=async(chat,id,year='1980')=>{
   assert.equal((await f.candidate(id))?.reply_text,birthYearCopy.offer)
   assert.equal(await f.advance(id),'offer')
   const offer=await f.send(id,'clarification',birthYearCopy.offer)
   const click=await chat.input('VALIDAR IDENTIDAD',offer)
   assert.equal(await f.advance(click),'ask-year')
   const prompt=await f.send(click,'clarification',readSessionPrompt)
   const input=await chat.input(year,prompt)
   return {input,outcome:await f.advance(input)}
  }
  const verified=await authenticate(alternate,alternateDoc,'Nací en 1980')
  assert.equal(verified.outcome,'verified');assert.equal(await f.bundle(verified.input),null)
  await f.send(verified.input,'clarification',saraMenuCopy.menu)
  assert.ok((await summary(alternate)).holderYearSessionRef)
  const alternateReceipt=await alternate.input('COPIA DE RECIBO')
  assert.equal(await f.bundle(alternateReceipt),null)
  assert.equal((await f.candidate(alternateReceipt))?.reply_text,saraMenuCopy.receipt)
  await f.send(alternateReceipt,'clarification',saraMenuCopy.receipt)
  const alternateExtension=await alternate.input('Quiero una prórroga')
  const alternateBundle=await f.bundle(alternateExtension)
  assert.equal(alternateBundle.holderYearExtension,true)
  assert.deepEqual(alternateBundle.credits.map(c=>c.id),[976])

  const numericDoc=await greetingDocument(numericAlternate,'accepted',document)
  const numeric=await authenticate(numericAlternate,numericDoc)
  assert.equal(numeric.outcome,'verified');assert.equal(await f.bundle(numeric.input),null)
  await f.send(numeric.input,'clarification',saraMenuCopy.menu)

  const bare=await f.chat(),bareYear=await bare.input('Nací en 1980')
  assert.notEqual(await f.advance(bareYear),'verified')
  assert.equal(await f.bundle(bareYear),null)
  assert.notEqual((await f.candidate(bareYear))?.reply_text,saraMenuCopy.menu)

  const unknownDoc=await greetingDocument(unknown,'accepted','900840672')
  const unverified=await authenticate(unknown,unknownDoc)
  assert.notEqual(unverified.outcome,'verified');assert.equal(await f.bundle(unverified.input),null)

  // Multiple eligible credits cannot be silently selected for an alternate
  // contact: the year-authentication rule still requires exactly one.
  await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
   "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
   VALUES(977,'LAB-GREETING-MULTIPLE','INSCRITO',300000,100000,3,'QUINCENAL',$1,$1,$2,$3,'CC','1980-01-01',240000,45000,15000)`,[due,primary.contact.slice(2),document])
  const multipleDoc=await greetingDocument(multiple,'delivered',document)
  const ambiguous=await authenticate(multiple,multipleDoc)
  assert.notEqual(ambiguous.outcome,'verified');assert.equal(await f.bundle(ambiguous.input),null)
  const after=await f.protectedCounts()
  assert.equal(after[0].credit_count,counts[0].credit_count+1)
  assert.equal(after[0].payments,counts[0].payments)
  assert.equal(after[0].grants,counts[0].grants)
  assert.equal(after[0].session_count,counts[0].session_count+2)
 }finally{await f.db.close()}
})
