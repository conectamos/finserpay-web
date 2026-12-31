import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {createJiti} from 'jiti'
import * as birth from '../scripts/movil-ai-mfin/sara-birthyear-auth.mjs'
import {upgradeSaraVerificationFollowup} from '../scripts/movil-ai-mfin/sara-verification-followup.mjs'
import {upgradeSaraReadLogout} from '../scripts/movil-ai-mfin/sara-read-logout.mjs'
import {ensureSaraLookupIndexes,verifySaraLookupIndexes} from '../scripts/movil-ai-mfin/sara-lookup-indexes.mjs'
import {upgradeSaraIdentityLookup} from '../scripts/movil-ai-mfin/sara-identity-lookup.mjs'
import {upgradeSaraWrittenMenu,upgradeSaraReviewQuestions} from '../scripts/movil-ai-mfin/sara-payoff-context.mjs'
import {upgradeSaraPaymentQuestions} from '../scripts/movil-ai-mfin/sara-payment-intent-recovery.mjs'
import {upgradeSaraPaymentLinkContext,upgradeSaraNativeConversation} from '../scripts/movil-ai-mfin/sara-payment-link-context.mjs'
import {upgradeSaraPaymentProofContext,verifySaraPaymentProofContext,upgradeSaraPaymentProofContinuation} from '../scripts/movil-ai-mfin/sara-payment-proof-context.mjs'
import {upgradeSaraHistoricalSessionExtension,verifySaraHistoricalSessionExtension} from '../scripts/movil-ai-mfin/sara-historical-session-extension.mjs'
import {upgradeSaraHypotheticalPayment,verifySaraHypotheticalPayment} from '../scripts/movil-ai-mfin/sara-hypothetical-payment.mjs'

const jiti=createJiti(import.meta.url,{alias:{'@':fileURLToPath(new URL('..',import.meta.url))}})
const {createVerifiedHolderCreditSource}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context.ts')
const {officialCreditPlanPorts}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context-native.ts')
const {collectionsAccountSummary,collectionsUnavailableCertificateReply}=await jiti.import('../lib/integraciones/movil-ai/collections-live/account-summary.ts')

const fixtures=new URL('./sara-dapta-context-integration.test.mjs',import.meta.url).href
const hooks=registerHooks({load(location,options,next){
 const loaded=next(location,options)
 if(location!==fixtures)return loaded
 return {...loaded,source:readFileSync(new URL(location),'utf8').replace("import test from 'node:test'","const test=()=>undefined")+'\nexport {contextFixture,owner}'}
}})
const {contextFixture,owner}=await import(fixtures)
hooks.deregister()
const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]

async function install(f){
 await ensureSaraLookupIndexes(f.db)
 await f.q('BEGIN')
 try{
   for(const upgrade of [birth.upgradeSaraBirthyearBindings,birth.upgradeSaraIdentifiedMenu,upgradeSaraVerificationFollowup,
     birth.upgradeSaraReadContinuity,upgradeSaraReadLogout,verifySaraLookupIndexes,upgradeSaraIdentityLookup,upgradeSaraWrittenMenu,
     upgradeSaraReviewQuestions,upgradeSaraPaymentQuestions,birth.upgradeSaraExtensionGrantPriority,birth.upgradeSaraSessionExtensions,
     upgradeSaraPaymentLinkContext,upgradeSaraNativeConversation,birth.upgradeSaraBirthyearOpaqueContacts,upgradeSaraPaymentProofContext,
     upgradeSaraPaymentProofContinuation,upgradeSaraHistoricalSessionExtension])await upgrade(f.db)
   await f.q('COMMIT')
 }catch(e){await f.q('ROLLBACK');throw Error(e.message)}
 await verifySaraPaymentProofContext(f.db)
 await verifySaraHistoricalSessionExtension(f.db)
}

test('Sara keeps verified credit and hypothetical amount across conversational turns without creating payments',{timeout:300000},async()=>{
 const f=await contextFixture()
 try{
   await install(f)
   const roleCapabilities=()=>f.q(`SELECT p.oid::regprocedure::text AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
     WHERE n.nspname LIKE 'movil_%' AND has_schema_privilege('movil_collections_live_worker',n.oid,'USAGE')
       AND has_function_privilege('movil_collections_live_worker',p.oid,'EXECUTE') ORDER BY 1`)
   const capabilities=await roleCapabilities()
   await f.q('BEGIN')
   try{
     await upgradeSaraHypotheticalPayment(f.db)
     await upgradeSaraHypotheticalPayment(f.db)
     await f.q('COMMIT')
   }catch(e){await f.q('ROLLBACK');throw Error(e.message)}
   await verifySaraHypotheticalPayment(f.db)
   await verifySaraHistoricalSessionExtension(f.db)
   assert.deepEqual(await roleCapabilities(),capabilities)
   const renew=()=>f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
   await renew()
   const primary=await f.chat(),alternate=await f.chat(),empty=await f.chat(),picture=await f.chat()
   const document='900850042',due=new Date(Date.now()+14*86400000).toISOString().slice(0,10)
   await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
      "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
      VALUES(967,'LAB-HYPOTHETICAL-FOLIO','ACTIVO',3200000,160000,20,'QUINCENAL',$1,$1,$2,$3,'CC','1980-01-01',2000000,800000,400000)`,[due,primary.contact.slice(2),document])
   const pictureDocument='900850043'
   await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
     "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
     VALUES(968,'LAB-PICTURE-PEACE','ACTIVO',300000,100000,3,'QUINCENAL',$1,$1,$2,$3,'CC','1980-01-01',240000,45000,15000)`,[due,picture.contact.slice(2),pictureDocument])
   const originalCounts=await f.protectedCounts()
   const reply='Te quedan 20 cuotas pendientes por un total de $3.200.000.'
   const markAccepted=async id=>{
     const [out]=await f.q(`UPDATE public."AttentionMetaOutbox" SET status='accepted',"deliveryAt"=NULL
       WHERE id=(SELECT outbox_id FROM movil_collections_live.turn WHERE inbound_id=$1) RETURNING "messageId" AS id`,[id])
     await f.q(`UPDATE public."AttentionMessage" SET "deliveryStatus"='accepted' WHERE id=$1`,[out.id])
   }
   let previousDigest
   const project=async(id,bundle)=>{
     const holder=createVerifiedHolderCreditSource({enabled:true,birthyearEnabled:true,reader:{read:async()=>bundle},canonical:officialCreditPlanPorts,referenceKey:Buffer.alloc(32,5)})
     const ready=await holder.read(owner,id,'LAB-HYPOTHETICAL-REQUEST')
     assert.equal(ready.status,'ready',ready.reason)
     return ready
   }
   const confirm=async(chat,id,expected,send=true)=>{
     const row=await f.candidate(id)
     assert.equal(row?.action_kind,'balance')
     const bundle=await f.bundle(id)
     assert.ok(bundle?.nativeDigest)
     assert.deepEqual(bundle.credits.map(credit=>credit.id),[967])
     assert.equal(bundle.supportTopic,'hypothetical-payment')
     assert.deepEqual(bundle.hypotheticalPayment,expected)
     assert.notEqual(bundle.nativeDigest,previousDigest)
     previousDigest=bundle.nativeDigest
     const ready=await project(id,bundle)
     const message=collectionsAccountSummary(ready.context.source.creditos,ready.contactAccess,ready.supportTopic)
     assert.doesNotMatch(message,/cédula|pago registrado/i)
     if(expected.kind==='unspecified'&&expected.amount===1000000){
       assert.match(message,/2\.200\.000/)
       assert.match(message,/1\.375\.000/)
     }
     if(expected.kind==='capital'&&expected.amount===1000000)assert.match(message,/1\.000\.000 de capital/)
     if(send){
       try{await f.send(id,'balance',message,bundle.nativeDigest)}
       catch(error){
         const [diagnostic]=await f.q(`SELECT t.source_digest=movil_collections_identity.source_digest($1,$2,$3,$4,t.outbox_id) AS same_source,
           o.status,o."leaseUntil">clock_timestamp() AS live_lease,
           movil_collections_identity.birth_ready_to_send($1,$2,$3,$4,o.text) AS birth_ready,
           EXISTS(SELECT FROM movil_collections_live.candidate($1,$2,$3,$4,t.outbox_id) c WHERE c.action_kind='balance' AND c.conversation_version=t.expected_version AND c.contact_key=o."contactId") AS same_candidate
           FROM movil_collections_live.turn t JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id WHERE t.inbound_id=$4`,[...args,id])
         throw Error(error.message+' '+JSON.stringify(diagnostic))
       }
     }
     return bundle
   }
   const supply=await primary.input('Cuánto debo en total')
   await f.send(supply,'request-document',(await f.candidate(supply)).reply_text)
   const cc=await primary.input(document),current=await f.bundle(cc)
   assert.equal((await f.candidate(cc)).action_kind,'balance')
   assert.ok(current?.nativeDigest)
   await f.send(cc,'balance',reply,current.nativeDigest)
   await markAccepted(cc)
   const amountTurn=await primary.input('Y abonando un millón'),original=(await f.bundle(amountTurn)).nativeDigest
   await f.q('UPDATE public."AttentionMessage" SET text=$1 WHERE id=$2',['Y abonando dos millones',amountTurn])
   assert.notEqual((await f.bundle(amountTurn)).nativeDigest,original)
   await f.q('UPDATE public."AttentionMessage" SET text=$1 WHERE id=$2',['Y abonando un millón',amountTurn])
   await confirm(primary,amountTurn,{amount:1000000,kind:'unspecified'})
   await markAccepted(amountTurn)
   await confirm(primary,await primary.input('Cuánto quedaría debiendo'),{amount:1000000,kind:'unspecified'})
   await confirm(primary,await primary.input('A capital'),{amount:1000000,kind:'capital'})
   await renew()
   await confirm(primary,await primary.input('Cuánto quedaría debiendo'),{amount:1000000,kind:'capital'})
   await confirm(primary,await primary.input('Si abono $150.000 en cuotas'),{amount:150000,kind:'ordinary'})
   const prior=await primary.input('Y abonando quinientos mil')
   // The next inbound can arrive before Sara has dispatched the prior one.
   await confirm(primary,await primary.input('Cuánto quedaría debiendo'),{amount:500000,kind:'unspecified'})
   assert.equal(await f.candidate(prior),undefined)
   const peace=await primary.input('Me dan paz y salvo')
   const peaceCandidate=await f.candidate(peace)
   assert.equal(peaceCandidate.action_kind,'balance')
   const peaceBundle=await f.bundle(peace)
   assert.equal(peaceBundle.intent,'paz-y-salvo')
   assert.deepEqual(peaceBundle.credits.map(c=>c.id),[967])
   assert.equal(peaceBundle.credits[0].pazYSalvoEmitidoAt,null)
   const peaceContext=await project(peace,peaceBundle)
   const peaceCopy=collectionsUnavailableCertificateReply(peaceContext.context.source.creditos,peaceContext.contactAccess)
   assert.match(peaceCopy,/saldo pendiente/)
   assert.deepEqual(await f.worker('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
     [...args,peace,peaceCandidate.conversation_version,'LAB-UNACCEPTED-PEACE','e'.repeat(64),'balance','Tu paz y salvo aprobado.',peaceBundle.nativeDigest,null]),[])
   let peaceWamid=await f.send(peace,'balance',peaceCopy,peaceBundle.nativeDigest)
   // Follow-ups retain the same document request and holder, including a
   // reply to the prior persisted, authorized native answer.
   for(const text of ['???','Sí','Crédito']){
     const request=await primary.input(text,peaceWamid)
     assert.equal((await f.candidate(request)).action_kind,'balance')
     const follow=await f.bundle(request)
     assert.equal(follow.intent,'paz-y-salvo')
     peaceWamid=await f.send(request,'balance',peaceCopy,follow.nativeDigest)
   }
   await renew()
   const image=await picture.input('Pago total del celular '+pictureDocument)
   await f.q(`UPDATE public."AttentionMessage" SET attachment=$1::jsonb WHERE id=$2`,
     [JSON.stringify({kind:'image',mimeType:'image/jpeg',mediaId:'123456700083',sha256:Buffer.alloc(32,42).toString('base64')}),image])
   const imageBundle=await f.bundle(image)
   assert.equal(imageBundle.supportTopic,'payment-status')
   assert.deepEqual(imageBundle.credits.map(c=>c.id),[968])
   await f.send(image,'balance','No figura un pago registrado.',imageBundle.nativeDigest)
   await markAccepted(image)
   const thanks=await picture.input('Gracias')
   await f.send(thanks,'thanks',(await f.candidate(thanks)).reply_text)
   const peaceAfterImage=await picture.input('Me dan paz y salvo')
   const certificate=await f.bundle(peaceAfterImage)
   assert.equal((await f.candidate(peaceAfterImage)).action_kind,'balance')
   assert.equal(certificate.intent,'paz-y-salvo')
   assert.deepEqual(certificate.credits.map(c=>c.id),[968])
   assert.equal(certificate.credits[0].pazYSalvoEmitidoAt,null)
   const afterImageContext=await project(peaceAfterImage,certificate)
   const afterImageCopy=collectionsUnavailableCertificateReply(afterImageContext.context.source.creditos,afterImageContext.contactAccess)
   await f.send(peaceAfterImage,'balance',afterImageCopy,certificate.nativeDigest)
   await picture.input('Cambiar cédula')
   assert.equal(await f.bundle(await picture.input('Me dan paz y salvo')),null)
   assert.equal((await f.candidate(await empty.input('Y abonando un millón'))).action_kind,'request-document')
   assert.equal(await f.bundle(await empty.input('Cuánto quedaría debiendo')),null)

   await renew()
   const alternateAsk=await alternate.input('Cuánto debo en total')
   await f.send(alternateAsk,'request-document',(await f.candidate(alternateAsk)).reply_text)
   const supplied=await alternate.input(document)
   assert.equal(await f.advance(supplied),'offer')
   const offer=await f.send(supplied,'clarification',birth.birthYearCopy.offer)
   const click=await alternate.input('VALIDAR IDENTIDAD',offer)
   assert.equal(await f.advance(click),'ask-year')
   await f.send(click,'clarification',birth.readSessionPrompt)
   const year=await alternate.input('1980')
   assert.equal(await f.advance(year),'verified')
   const verified=await f.bundle(year)
   assert.ok(verified?.holderYearSessionRef)
   await f.send(year,'balance',reply,verified.nativeDigest)
   await confirm(alternate,await alternate.input('Y abonando un millón'),{amount:1000000,kind:'unspecified'})
   const next=await confirm(alternate,await alternate.input('Cuánto quedaría debiendo'),{amount:1000000,kind:'unspecified'})
   assert.equal(next.holderYearSessionRef,verified.holderYearSessionRef)
   await f.q(`UPDATE public."AttentionMessage" SET "sentAt"=clock_timestamp()-interval '11 minutes'
     WHERE "conversationId"=$1 AND direction='inbound' AND (text='Y abonando un millón' OR text='Cuánto quedaría debiendo')`,[alternate.conversation])
   const aged=await f.bundle(await alternate.input('Cuánto quedaría debiendo'))
   assert.equal(aged.supportTopic,'hypothetical-payment')
   assert.equal(aged.hypotheticalPayment,undefined)
   const logout=await alternate.input('Cerrar sesión')
   await f.send(logout,'clarification',(await f.candidate(logout)).reply_text)
   assert.equal(await f.bundle(await alternate.input('Cuánto quedaría debiendo')),null)
   const count=await f.protectedCounts()
   assert.equal(count[0].payments,originalCounts[0].payments)
   assert.equal(count[0].credit_count,originalCounts[0].credit_count)
 }catch(e){throw Error(String(e.stack??e.message).slice(0,1800))}finally{await f.db.close()}
})
