import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {applySaraContextualAbonoSchema,applySaraResumeContextSchema,applySaraImageHandoffSchema} from '../scripts/movil-ai-mfin/install-collections-live.mjs'
import {installSaraDaptaDialogue,grantSaraDaptaDialogueRuntime,saraDaptaDialogueLegacyPresentationBody} from '../scripts/movil-ai-mfin/sara-dapta-dialogue.mjs'
import {saraMenuCopy,birthYearCopy,readSessionPrompt} from '../scripts/movil-ai-mfin/sara-birthyear-auth.mjs'
import {upgradeSaraEnrolledCreditEligibility,verifySaraEnrolledCreditEligibility} from '../scripts/movil-ai-mfin/sara-enrolled-credit-eligibility.mjs'

import {upgradeSaraPersistedCreditRecognition,verifySaraPersistedCreditRecognition} from '../scripts/movil-ai-mfin/sara-persisted-credit-recognition.mjs'
const statusCopies=JSON.parse(readFileSync(new URL('../lib/integraciones/movil-ai/collections-live/persisted-credit-status-copies.json',import.meta.url),'utf8'))

const fixtureUrl=new URL('./atencion-sara-payment-proof-context.test.mjs',import.meta.url).href
const hooks=registerHooks({load(location,options,next){
 const loaded=next(location,options)
 if(location!==fixtureUrl)return loaded
 return {...loaded,source:readFileSync(new URL(location),'utf8').replace("import test from 'node:test'","const test=()=>undefined")+'\nexport {contextFixture,install,owner}\n'}
}})
const {contextFixture,install,owner}=await import(fixtureUrl)
hooks.deregister()
const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]

test('Every unique persisted credit can be identified after current holder proof',{timeout:360000},async()=>{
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
  await upgradeSaraPersistedCreditRecognition(f.db); await upgradeSaraPersistedCreditRecognition(f.db)
  assert.equal(await verifySaraPersistedCreditRecognition(f.db),true)
  assert.equal(await verifySaraEnrolledCreditEligibility(f.db),true)
  await f.q('COMMIT')
  await f.q("SELECT set_config('finser.sara_dialogue_mode','v2',false)")
  const renew=()=>f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef]);await renew()
  const primary=await f.chat(),alternate=await f.chat(),unknown=await f.chat(),multiple=await f.chat(),document='900840671',due=new Date(Date.now()+14*86400000).toISOString().slice(0,10)
  await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
   "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
   VALUES(976,'LAB-GREETING-CONTEXT','APROBADO',300000,100000,3,'QUINCENAL',$1,$1,$2,$3,'CC','1980-01-01',240000,45000,15000)`,[due,primary.contact.slice(2),document])
  await f.q(`INSERT INTO public."CreditoAbono"(id,"creditoId",valor,"fechaAbono",estado,"fechaEfectivaPagoVerificada","updatedAt") VALUES(10976,976,100000,$1,'ACTIVO',true,clock_timestamp())`,[due])
  const counts=await f.protectedCounts()
  const greetingDocument=async(chat,status,doc)=>{
   await renew()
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
   await renew()
   const id=await chat.input('Cuántas cuotas pendientes tengo')
   const bundle=await f.bundle(id)
   assert.equal((await f.candidate(id))?.action_kind,'balance')
   assert.deepEqual(bundle.credits.map(c=>({id:c.id,estado:c.estado})),[{id:976,estado:'APROBADO'}])
   assert.ok(bundle.nativeDigest)
   await f.send(id,'balance','Resumen de crédito verificado en laboratorio.',bundle.nativeDigest)
   return bundle
  }
  assert.equal((await summary(primary)).holderYearSessionRef,undefined)
  // A historical closed row must not invalidate one currently eligible record.
  await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
    "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento")
     VALUES(978,'LAB-MIXED-CLOSED','ANULADO',300000,100000,3,'QUINCENAL',$1,$1,$2,$3,'CC','1980-01-01')`,[due,primary.contact.slice(2),document])
  const alternateDoc=await greetingDocument(alternate,'sent',document)
  const authenticate=async(chat,id,year='1980')=>{
   await renew()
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
  const unknownDoc=await greetingDocument(unknown,'accepted','900840672')
  const unverified=await authenticate(unknown,unknownDoc)
  assert.notEqual(unverified.outcome,'verified');assert.equal(await f.bundle(unverified.input),null)

  // Multiple eligible credits cannot be silently selected for an alternate
  // contact: the year-authentication rule still requires exactly one.
  await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
   "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
   VALUES(977,'LAB-GREETING-MULTIPLE','APROBADO',300000,100000,3,'QUINCENAL',$1,$1,$2,$3,'CC','1980-01-01',240000,45000,15000)`,[due,primary.contact.slice(2),document])
  const multipleDoc=await greetingDocument(multiple,'delivered',document)
  const ambiguous=await authenticate(multiple,multipleDoc)
  assert.notEqual(ambiguous.outcome,'verified');assert.equal(await f.bundle(ambiguous.input),null)
  const statusCases=[['GENERADO','pending'],['BORRADOR','pending'],['PENDIENTE','pending'],['ANULADO','cancelled'],['CANCELADA','cancelled'],['RECHAZADO','rejected'],['RECHAZADA','rejected'],['LAB_DESCONOCIDO','unknown']]
  let counter=980,verifiedStatuses=0
  for(const [state,key] of statusCases){
   await renew()
   const holder=await f.chat(),guest=await f.chat(),doc='900840'+String(counter),creditId=counter++
   await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
      "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
      VALUES($1,$2,$3,300000,100000,3,'QUINCENAL',$4,$4,$5,$6,'CC','1980-01-01',240000,45000,15000)`,[creditId,'LAB-STATUS-'+creditId,state,due,holder.contact.slice(2),doc])
   // A rapid query followed by the document is also valid context. Exercise
   // every state without making an unrelated greeting round trip for each.
   let known
   if(state==='GENERADO')known=await greetingDocument(holder,'delivered',doc)
   else{
    await holder.input('Cuántas cuotas pendientes tengo')
    known=await holder.input(doc)
   }
   const knownCandidate=await f.candidate(known)
   assert.equal(knownCandidate?.reply_text,statusCopies[key],state+' primary identity status')
   const modelAdmission=await f.worker('SELECT * FROM movil_collections_live.sara_dapta_dialogue_admit($1,$2,$3,$4,$5,$6)',[...args,known,knownCandidate.conversation_version,100])
   assert.equal(modelAdmission.length,0,state+' cannot be rewritten by dialogue model')
   if(state!=='GENERADO')continue
   await f.send(known,'clarification',statusCopies[key])
   const holderFollow=await holder.input('Cuántas cuotas pendientes tengo')
   assert.equal(await f.bundle(holderFollow),null)
   assert.equal((await f.candidate(holderFollow))?.reply_text,statusCopies[key],state+' retained document')
   await f.send(holderFollow,'clarification',statusCopies[key])
   const unbound=await greetingDocument(guest,'delivered',doc)
   assert.notEqual((await f.candidate(unbound))?.reply_text,statusCopies[key])
   const incorrect=await authenticate(guest,unbound,'1979')
   assert.equal(incorrect.outcome,'retry')
   assert.equal(await f.bundle(incorrect.input),null)
   const retry=await f.candidate(incorrect.input)
   assert.notEqual(retry?.reply_text,statusCopies[key])
   const retryWamid=await f.send(incorrect.input,retry.action_kind,retry.reply_text)
   const correctYear=await guest.input('1980',retryWamid)
   const proof={input:correctYear,outcome:await f.advance(correctYear)}
   assert.equal(proof.outcome,'verified',state+' alternate identity')
   verifiedStatuses++
   assert.equal(await f.bundle(proof.input),null)
   const exactSession=await f.q('SELECT * FROM movil_collections_identity.sara_persisted_status_session($1,$2,$3,$4)',[...args,proof.input])
   assert.equal(exactSession.length,1,state+' exact status session')
   const exactReply=await f.q('SELECT movil_collections_identity.sara_persisted_status_reply($1,$2,$3,$4) AS copy',[...args,proof.input])
   assert.equal(exactReply[0]?.copy,statusCopies[key],state+' exact status reply')
   assert.equal((await f.candidate(proof.input))?.reply_text,statusCopies[key],state+' verified state')
   await f.send(proof.input,'clarification',statusCopies[key])
   await renew()
   const following=await guest.input('Quiero una prórroga')
   assert.equal(await f.bundle(following),null)
   assert.equal((await f.candidate(following))?.reply_text,statusCopies[key],state+' verified status follows')
   await f.send(following,'clarification',statusCopies[key])
   const [sessionDates]=await f.q('SELECT created_at::text,expires_at::text FROM movil_collections_identity.birth_session WHERE credit_id=$1',[creditId])
   await f.q(`UPDATE movil_collections_identity.birth_session SET expires_at=clock_timestamp()-interval '1 minute',created_at=clock_timestamp()-interval '2 minutes' WHERE credit_id=$1`,[creditId])
   assert.deepEqual(await f.q('SELECT * FROM movil_collections_identity.sara_persisted_status_session($1,$2,$3,$4)',[...args,following]),[])
   await f.q('UPDATE movil_collections_identity.birth_session SET created_at=$2,expires_at=$3 WHERE credit_id=$1',[creditId,sessionDates.created_at,sessionDates.expires_at])
   const close=await guest.input('Cerrar sesión')
   assert.notEqual((await f.candidate(close))?.reply_text,statusCopies[key])
   const afterClose=await guest.input('Cuántas cuotas pendientes tengo')
   assert.notEqual((await f.candidate(afterClose))?.reply_text,statusCopies[key],state+' logout')
   assert.equal(await f.bundle(afterClose),null)
  }
  const after=await f.protectedCounts()
  assert.equal(after[0].credit_count,counts[0].credit_count+2+statusCases.length)
  assert.equal(after[0].payments,counts[0].payments)
  assert.equal(after[0].grants,counts[0].grants)
  assert.equal(after[0].session_count,counts[0].session_count+1+verifiedStatuses)
 }finally{await f.db.close()}
})
