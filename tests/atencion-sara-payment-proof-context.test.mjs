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
import {upgradeSaraPaymentLinkContext,upgradeSaraNativeConversation} from '../scripts/movil-ai-mfin/sara-payment-link-context.mjs'
import {upgradeSaraPaymentProofContext,verifySaraPaymentProofContext,saraProofCopies} from '../scripts/movil-ai-mfin/sara-payment-proof-context.mjs'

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
  await f.send(first,'clarification',saraProofCopies.image)
  const verify=await unknown.input('Validar el pago','wamid.'+first)
  assert.equal((await f.candidate(verify)).action_kind,'request-document')
  assert.equal(await f.bundle(verify),null)
  await f.send(verify,'request-document',(await f.candidate(verify)).reply_text)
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
