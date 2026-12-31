import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import * as birth from '../scripts/movil-ai-mfin/sara-birthyear-auth.mjs'
import {upgradeSaraVerificationFollowup} from '../scripts/movil-ai-mfin/sara-verification-followup.mjs'
import {upgradeSaraReadLogout} from '../scripts/movil-ai-mfin/sara-read-logout.mjs'
import {ensureSaraLookupIndexes,verifySaraLookupIndexes} from '../scripts/movil-ai-mfin/sara-lookup-indexes.mjs'
import {upgradeSaraIdentityLookup} from '../scripts/movil-ai-mfin/sara-identity-lookup.mjs'
import {upgradeSaraWrittenMenu,upgradeSaraReviewQuestions} from '../scripts/movil-ai-mfin/sara-payoff-context.mjs'
import {upgradeSaraPaymentQuestions} from '../scripts/movil-ai-mfin/sara-payment-intent-recovery.mjs'
import {upgradeSaraPaymentLinkContext,upgradeSaraNativeConversation,saraGreetingDocument} from '../scripts/movil-ai-mfin/sara-payment-link-context.mjs'
import {upgradeSaraPaymentProofContext,verifySaraPaymentProofContext,upgradeSaraPaymentProofContinuation,verifySaraPaymentProofContinuation,saraProofCopies} from '../scripts/movil-ai-mfin/sara-payment-proof-context.mjs'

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
const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
const photo={kind:'image',mimeType:'image/jpeg',mediaId:'123456700001',sha256:Buffer.alloc(32,42).toString('base64')}

async function install(f){
 await ensureSaraLookupIndexes(f.db)
 const permissions=()=>f.q(`SELECT p.oid::regprocedure::text AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname<>'information_schema' AND has_schema_privilege('movil_collections_live_worker',n.oid,'USAGE')
 AND has_function_privilege('movil_collections_live_worker',p.oid,'EXECUTE') ORDER BY 1`)
 const initial=await permissions()
 await f.q('BEGIN')
 try{
  for(const migration of [birth.upgradeSaraBirthyearBindings,birth.upgradeSaraIdentifiedMenu,upgradeSaraVerificationFollowup,
    birth.upgradeSaraReadContinuity,upgradeSaraReadLogout,verifySaraLookupIndexes,upgradeSaraIdentityLookup,upgradeSaraWrittenMenu,
    upgradeSaraReviewQuestions,upgradeSaraPaymentQuestions,birth.upgradeSaraExtensionGrantPriority,birth.upgradeSaraSessionExtensions,
    upgradeSaraPaymentLinkContext,upgradeSaraNativeConversation,birth.upgradeSaraBirthyearOpaqueContacts,upgradeSaraPaymentProofContext])await migration(f.db)
  await upgradeSaraPaymentProofContext(f.db)
  await birth.upgradeSaraBirthyearBindings(f.db)
  await birth.upgradeSaraBirthyearOpaqueContacts(f.db)
  await f.q('COMMIT')
 }catch(error){await f.q('ROLLBACK');throw error}
 assert.equal(await verifySaraPaymentProofContext(f.db),true)
 assert.deepEqual(await permissions(),initial,'no added worker function permission')
}
async function picture(f,chat,receipt=photo){
 const id=await chat.input('')
 await f.q('UPDATE public."AttentionMessage" SET attachment=$1::jsonb WHERE id=$2',[JSON.stringify(receipt),id])
 return id
}

// These fixtures intentionally install only the historical SQL revisions.
// Exercise the restricted legacy reservation lifecycle for the two retired
// public copies without passing them through the current production executor.
async function sendRetiredLegacyCopy(f,id,kind,copy){
 assert.ok([saraProofCopies.image,saraProofCopies.photo].includes(copy))
 const row=await f.candidate(id)
 assert.equal(row?.action_kind,kind)
 assert.equal(row.reply_text,copy)
 const observed=(await f.worker('SELECT * FROM movil_collections_live.observe($1,$2,$3)',args)).find(item=>item.inbound_id===id)
 assert.equal(observed?.reply_text,copy)
 const [out]=await f.worker('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
  [...args,id,row.conversation_version,'LEGACY-PROOF-'+id,'e'.repeat(64),kind,copy,null,null])
 assert.equal(out?.result,'reserved')
 assert.equal((await f.worker('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...args,out.outbox_id,out.lease_token]))[0].ok,true)
 const wamid='wamid.legacy-proof.'+id
 assert.equal((await f.worker('SELECT movil_collections_live.finish_send($1,$2,$3,$4,$5,$6,false) AS state',[...args,out.outbox_id,out.lease_token,wamid]))[0].state,'accepted')
 const [record]=await f.q(`UPDATE public."AttentionMetaOutbox" SET status='delivered',"deliveryAt"=clock_timestamp() WHERE id=$1 RETURNING "messageId" AS id`,[out.outbox_id])
 await f.q(`UPDATE public."AttentionMessage" SET "deliveryStatus"='delivered' WHERE id=$1`,[record.id])
 return wamid
}

test('Sara preserves signed corrected identity, verifies payment proof and fences unsupported edits',{timeout:180000},async()=>{
 const f=await contextFixture()
 try{
  await install(f)
  const customer=await f.chat(),document='998841234',wrong='998841235'
  await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
    "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
    VALUES(962,'LAB-PAYMENT','ACTIVO',300000,100000,3,'QUINCENAL','2027-01-02','2027-01-02',$1,$2,'CC','1980-01-01',240000,45000,15000)`,[customer.contact.slice(2),document])
  await f.q(`INSERT INTO public."CreditoAbono"(id,"creditoId",valor,"fechaAbono",estado,"fechaEfectivaPagoVerificada","updatedAt") VALUES(10962,962,100000,'2026-12-30','ACTIVO',true,clock_timestamp())`)
  const original=await customer.input(wrong),corrected=await customer.input('Cédula corregida: '+document,'wamid.'+original)
  await f.q(`UPDATE public."AttentionMessage" SET "sentAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1) WHERE id=$2`,[original,corrected])
  await f.q(`UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1) WHERE id=$2`,[corrected,customer.conversation])
  assert.equal(await f.candidate(original),undefined)
  assert.equal(await f.bundle(original),null)
  const feed=await f.worker('SELECT * FROM movil_collections_live.observe($1,$2,$3)',args)
  assert.ok(feed.some(row=>row.inbound_id===corrected),'signed edit wins equal timestamp')
  await f.send(corrected,'clarification',saraProofCopies.document)
  const proof=await picture(f,customer)
  assert.equal((await f.candidate(proof)).action_kind,'balance')
  const native=await f.bundle(proof)
  assert.equal(native.supportTopic,'payment-status')
  assert.deepEqual(native.paymentProof,{mediaId:photo.mediaId,mimeType:photo.mimeType,sha256:Buffer.alloc(32,42).toString('hex')})
  assert.deepEqual(native.credits.map(c=>c.id),[962])
  assert.equal(native.credits[0].abonos[0].fechaEfectivaPagoVerificada,true)
  await f.q(`UPDATE public."AttentionMessage" SET attachment=jsonb_set(attachment,ARRAY['sha256'],to_jsonb($1::text)) WHERE id=$2`,['c'.repeat(64),proof])
  assert.notEqual((await f.bundle(proof)).nativeDigest,native.nativeDigest)
  await f.send(proof,'balance','En FINSER PAY figura un pago registrado.',(await f.bundle(proof)).nativeDigest)
  const second=await picture(f,customer,{...photo,mediaId:'123456700002'})
  await f.q('UPDATE public."AttentionMessage" SET text=$1 WHERE id=$2',['Validar el pago',second])
  assert.equal((await f.bundle(second)).paymentProof.mediaId,'123456700002','current photo supersedes previous receipts')
  const marker=await customer.input('[Edición de mensaje pendiente de confirmación]')
  await f.send(marker,'request-document',saraProofCopies.edit)
  assert.equal(await f.bundle(await customer.input('Validar el pago','wamid.'+proof)),null)
  const unknown=await f.chat(),first=await picture(f,unknown)
  await sendRetiredLegacyCopy(f,first,'clarification',saraProofCopies.image)
  const verify=await unknown.input('Validar el pago','wamid.'+first)
  assert.equal((await f.candidate(verify)).action_kind,'request-document')
  assert.equal(await f.bundle(verify),null)
  const verifyCopy=(await f.candidate(verify)).reply_text
  if(verifyCopy===saraProofCopies.photo)await sendRetiredLegacyCopy(f,verify,'request-document',verifyCopy)
  else await f.send(verify,'request-document',verifyCopy)
  const alternateDocument='998841999'
  await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
    "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
    VALUES(963,'LAB-PAYMENT-ALT','ACTIVO',300000,100000,3,'QUINCENAL','2027-01-02','2027-01-02','3000099999',$1,'CC','1980-01-01',240000,45000,15000)`,[alternateDocument])
  const supplied=await unknown.input(alternateDocument)
  assert.equal(await f.advance(supplied),'offer')
  const offer=await f.send(supplied,'clarification',birth.birthYearCopy.offer)
  const click=await unknown.input('VALIDAR IDENTIDAD',offer)
  assert.equal(await f.advance(click),'ask-year','a payment photo cannot supersede the birth challenge')
  const yearPrompt=await f.send(click,'clarification',birth.readSessionPrompt)
  const year=await unknown.input('1980',yearPrompt)
  assert.equal(await f.advance(year),'verified')
  const verified=await f.bundle(year)
  assert.equal(verified.supportTopic,'payment-status')
  assert.deepEqual(verified.credits.map(c=>c.id),[963])
  assert.equal(verified.paymentProof?.mediaId,photo.mediaId)
  await f.send(year,'balance','No figura un pago registrado.',verified.nativeDigest)
  const sessionMarker=await unknown.input('[Edición de mensaje pendiente de confirmación]')
  await f.send(sessionMarker,'request-document',saraProofCopies.edit)
  assert.equal(await f.bundle(await unknown.input('Validar el pago')),null)
  assert.equal((await f.protectedCounts())[0].payments,1,'proof flow cannot create a payment')
 }finally{await f.db.close()}
})

test('Sara binds multiline receipt submissions and signed payment captions without leaking another credit',{timeout:300000},async()=>{
 const f=await contextFixture()
 try{
  await install(f)
  await f.q('BEGIN')
  await upgradeSaraPaymentProofContinuation(f.db)
  await upgradeSaraPaymentProofContinuation(f.db)
  await f.q('COMMIT')
  assert.equal(await verifySaraPaymentProofContinuation(f.db),true)
  const renew=()=>f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
  await renew()
  // A photo followed by a single message with the purpose, name and document.
  const holder=await f.chat(),holderDocument='1234567890'
  await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
    "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
    VALUES(964,'LAB-MULTILINE-PROOF','ACTIVO',300000,100000,3,'QUINCENAL','2027-01-02','2027-01-02',$1,$2,'CC','1980-01-01',240000,45000,15000)`,[holder.contact.slice(2),holderDocument])
  const multiline=`Le envío factura de pago\nNombre Ficticio\nCc ${holderDocument}`
  const [classification]=await f.q(`SELECT movil_collections_identity.sara_document_text($1) AS document,
    movil_collections_live.support_intent($1) AS intent, movil_collections_live.account_question_topic($1) AS topic`,[multiline])
  assert.deepEqual(classification,{document:holderDocument,intent:'balance',topic:'payment-status'})
  const holderPhoto={...photo,mediaId:'123456700003'}
  const holderImage=await picture(f,holder,holderPhoto)
  await sendRetiredLegacyCopy(f,holderImage,'clarification',saraProofCopies.image)
  const identified=await holder.input(multiline)
  assert.equal((await f.candidate(identified)).action_kind,'balance')
  const bound=await f.bundle(identified)
  assert.equal(bound?.supportTopic,'payment-status')
  assert.deepEqual(bound?.credits.map(c=>c.id),[964])
  assert.deepEqual(bound?.paymentProof,{mediaId:holderPhoto.mediaId,mimeType:holderPhoto.mimeType,sha256:Buffer.alloc(32,42).toString('hex')})
  await renew()
  await f.send(identified,'balance','No figura un pago registrado.',bound.nativeDigest)

  // Several eligible photos must not yield an arbitrarily selected descriptor.
  await picture(f,holder,{...photo,mediaId:'123456700004'})
  await picture(f,holder,{...photo,mediaId:'123456700005'})
  const ambiguous=await holder.input(multiline)
  const ambiguousBundle=await f.bundle(ambiguous)
  assert.equal(ambiguousBundle?.supportTopic,'payment-status')
  assert.deepEqual(ambiguousBundle?.credits.map(c=>c.id),[964])
  assert.equal(ambiguousBundle?.paymentProof,undefined)
  await renew()
  await f.send(ambiguous,'balance','No figura un pago registrado.',ambiguousBundle.nativeDigest)

  // A request for a copy of a receipt remains distinct from verifying a photo.
  const receiptCopy='DESCARGAR ULTIMO RECIBO DE PAGO'
  const [copyClassification]=await f.q('SELECT movil_collections_live.support_intent($1) AS intent,movil_collections_live.account_question_topic($1) AS topic',[receiptCopy])
  assert.equal(copyClassification.intent,'receipt')
  assert.notEqual(copyClassification.topic,'payment-status')
  const copyBundle=await f.bundle(await holder.input(receiptCopy))
  assert.equal(copyBundle?.intent,'receipt')
  assert.equal(copyBundle?.paymentProof,undefined)

  // The same document from an alternate chat still requires holder authorization.
  const other=await f.chat(),otherPhoto=await picture(f,other,{...photo,mediaId:'123456700006'})
  await sendRetiredLegacyCopy(f,otherPhoto,'clarification',saraProofCopies.image)
  const unauthorized=await other.input(multiline)
  assert.equal(await f.bundle(unauthorized),null)
  assert.equal(await f.advance(unauthorized),'offer')
  assert.equal(await f.bundle(unauthorized),null)
  await renew()
  const otherOffer=await f.send(unauthorized,'clarification',birth.birthYearCopy.offer)
  const otherClick=await other.input('VALIDAR IDENTIDAD',otherOffer)
  assert.equal(await f.advance(otherClick),'ask-year')
  const otherYearPrompt=await f.send(otherClick,'clarification',birth.readSessionPrompt)
  const otherYear=await other.input('1980',otherYearPrompt)
  assert.equal(await f.advance(otherYear),'verified')
  const otherVerified=await f.bundle(otherYear)
  assert.deepEqual(otherVerified?.credits.map(c=>c.id),[964])
  await f.send(otherYear,'balance','No figura un pago registrado.',otherVerified.nativeDigest)

  const captionHolder=await f.chat(),captionDocument='990000001',caption=`Pago total del celular ${captionDocument}`
  await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
    "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
    VALUES(966,'LAB-PAYMENT-CAPTION','ACTIVO',300000,100000,3,'QUINCENAL','2027-01-02','2027-01-02',$1,$2,'CC','1980-01-01',240000,45000,15000)`,[captionHolder.contact.slice(2),captionDocument])
  const captionPhoto={...photo,mediaId:'123456700007'}
  const signedCaption=await picture(f,captionHolder,captionPhoto)
  await f.q('UPDATE public."AttentionMessage" SET text=$1 WHERE id=$2',[caption,signedCaption])
  assert.equal((await f.candidate(signedCaption)).action_kind,'balance')
  const captionBundle=await f.bundle(signedCaption)
  assert.equal(captionBundle?.supportTopic,'payment-status')
  assert.deepEqual(captionBundle?.credits.map(c=>c.id),[966])
  assert.deepEqual(captionBundle?.paymentProof,{mediaId:captionPhoto.mediaId,mimeType:captionPhoto.mimeType,sha256:Buffer.alloc(32,42).toString('hex')})
  const textOnly=await f.chat(),plainCaption=await textOnly.input(caption)
  const [unlabeled]=await f.q('SELECT movil_collections_identity.sara_document_text($1) AS document',[caption])
  assert.equal(unlabeled.document,null,'an arbitrary text-only caption is not a document')
  assert.equal(await f.bundle(plainCaption),null)
  const differentCaption=await picture(f,other,{...captionPhoto,mediaId:'123456700008'})
  await f.q('UPDATE public."AttentionMessage" SET text=$1 WHERE id=$2',[caption,differentCaption])
  assert.equal(await f.bundle(differentCaption),null,'old holder session cannot authorize another document in a signed caption')
  assert.equal(await f.bundle(await other.input('Cuánto debo')),null,'old holder session does not resurrect after the new caption')
  assert.equal((await f.protectedCounts())[0].payments,0,'proof flow cannot create a payment')
 }finally{await f.db.close()}
})

test('Sara recognizes a mistyped greeting and retains payment review through the document response',{timeout:300000},async()=>{
 const f=await contextFixture()
 try{
  await install(f)
  await f.q('BEGIN');await upgradeSaraPaymentProofContinuation(f.db);await f.q('COMMIT')
  const renew=()=>f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
  await renew()
  const principal=await f.chat(),document='998842001'
  await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
    "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
    VALUES(967,'LAB-REVIEW-PAYMENT','ACTIVO',300000,100000,3,'QUINCENAL','2027-01-02','2027-01-02',$1,$2,'CC','1980-01-01',240000,45000,15000)`,[principal.contact.slice(2),document])
  const greetingText='Buenos diad',greeting=await principal.input(greetingText)
  const [route]=await f.q('SELECT movil_collections_identity.sara_payment_turn($1,$2,$3,$4,$5) AS info',[...args,greeting,greetingText])
  assert.equal(route.info.query,'?')
  const greetingRow=await f.candidate(greeting)
  assert.equal(greetingRow.action_kind,'request-document')
  assert.equal(greetingRow.reply_text,saraGreetingDocument)
  await f.send(greeting,'request-document',saraGreetingDocument)

  async function review(chat,text){
   await renew()
   const id=await chat.input(text)
   const [canonical]=await f.q('SELECT movil_collections_identity.sara_payment_turn($1,$2,$3,$4,$5) AS info',[...args,id,text])
   assert.equal(canonical.info.query,'Validar el pago')
   const row=await f.candidate(id)
   assert.equal(row.action_kind,'request-document')
   assert.equal(row.reply_text,birth.saraMenuCopy.prompt,'a text-only review must not acknowledge a nonexistent photo')
   await f.send(id,'request-document',row.reply_text)
  }
  await review(principal,'Revisar un pago')
  const principalDoc=await principal.input(document),primaryRow=await f.candidate(principalDoc)
  assert.equal(primaryRow.action_kind,'balance')
  const primary=await f.bundle(principalDoc)
  assert.equal(primary?.supportTopic,'payment-status')
  assert.equal(primary?.intent,'balance')
  assert.deepEqual(primary?.credits.map(item=>item.id),[967])
  assert.equal(primary?.paymentProof,undefined)
  await f.send(principalDoc,'balance','Para revisar ese pago, necesito la fecha y el valor.',primary.nativeDigest)

  const alternate=await f.chat()
  await review(alternate,'Revisar pago')
  const alternateDoc=await alternate.input(document)
  assert.equal(await f.bundle(alternateDoc),null)
  assert.equal(await f.advance(alternateDoc),'offer')
  const offerRow=await f.candidate(alternateDoc)
  assert.equal(offerRow.action_kind,'clarification')
  assert.equal(offerRow.reply_text,birth.birthYearCopy.offer)
  const offer=await f.send(alternateDoc,'clarification',offerRow.reply_text)
  const button=await alternate.input('VALIDAR IDENTIDAD',offer)
  assert.equal(await f.advance(button),'ask-year')
  const askYear=await f.send(button,'clarification',birth.readSessionPrompt)
  const year=await alternate.input('1980',askYear)
  assert.equal(await f.advance(year),'verified')
  const alternateBundle=await f.bundle(year)
  assert.equal(alternateBundle?.supportTopic,'payment-status')
  assert.deepEqual(alternateBundle?.credits.map(item=>item.id),[967])

  const unknown=await f.chat()
  await review(unknown,'Revisar si se aplicó el pago')
  const unknownDoc=await unknown.input('998842999')
  assert.equal(await f.bundle(unknownDoc),null)
  const unknownRow=await f.candidate(unknownDoc)
  assert.ok(['clarification','request-document'].includes(unknownRow?.action_kind))
  assert.equal(await f.bundle(unknownDoc),null)
  const [copy]=await f.q("SELECT movil_collections_live.support_intent('DESCARGAR ULTIMO RECIBO DE PAGO') AS intent")
  assert.equal(copy.intent,'receipt')
  assert.equal((await f.protectedCounts())[0].payments,0)
 }finally{await f.db.close()}
})
