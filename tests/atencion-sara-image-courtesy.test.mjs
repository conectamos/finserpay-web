import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import {upgradeSaraHypotheticalPayment} from '../scripts/movil-ai-mfin/sara-hypothetical-payment.mjs'
import {upgradeSaraResumeContext} from '../scripts/movil-ai-mfin/sara-resume-context.mjs'
import {upgradeSaraImageHandoff,verifySaraImageHandoff,upgradeSaraImageCourtesy,verifySaraImageCourtesy,saraImageHandoffCopy,saraImageReviewedCopy} from '../scripts/movil-ai-mfin/sara-image-handoff.mjs'
import {upgradeSaraImageHandoffQueue,verifySaraImageHandoffQueue} from '../scripts/movil-ai-mfin/sara-image-handoff-queue.mjs'
import {saraProofCopies,verifySaraPaymentProofContext,verifySaraPaymentProofContinuation} from '../scripts/movil-ai-mfin/sara-payment-proof-context.mjs'
import {saraMenuCopy} from '../scripts/movil-ai-mfin/sara-birthyear-auth.mjs'

const url=new URL('./atencion-sara-hypothetical-payment.test.mjs',import.meta.url).href
const hooks=registerHooks({load(location,options,next){
 const loaded=next(location,options)
 if(location!==url)return loaded
 return {...loaded,source:readFileSync(new URL(location),'utf8').replace("import test from 'node:test'","const test=()=>undefined")+'\nexport {contextFixture,install,owner}'}
}})
const {contextFixture,install,owner}=await import(url)
hooks.deregister()
const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
const line='1162059967000416'
const photo={kind:'image',mimeType:'image/jpeg',mediaId:'123456700301',sha256:Buffer.alloc(32,39).toString('base64')}

test('legacy image prompts are retired after actual human review without disabling typed payment self service',{timeout:300000},async()=>{
 const f=await contextFixture()
 try{
   await install(f)
   await f.db.exec(`ALTER TABLE public."AttentionConversation" ADD COLUMN "closedAt" timestamptz;
     ALTER TABLE public."AttentionConversation" ADD COLUMN "assigneeName" text;`)
   await f.q('BEGIN')
   try{
     for(const upgrade of [upgradeSaraHypotheticalPayment,upgradeSaraResumeContext,upgradeSaraImageHandoff,upgradeSaraImageHandoffQueue])await upgrade(f.db)
     await f.q('COMMIT')
   }catch(e){await f.q('ROLLBACK');throw Error(e.message)}
   await verifySaraImageHandoff(f.db)
   await verifySaraImageHandoffQueue(f.db)
   const renew=()=>f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
   await renew()
   const route=async id=>(await f.q('SELECT movil_collections_identity.sara_image_handoff_route($1,$2,$3,$4) AS value',[...args,id]))[0].value
   const picture=async chat=>{
     const id=await chat.input('')
     await f.q('UPDATE public."AttentionMessage" SET attachment=$1::jsonb WHERE id=$2',[JSON.stringify(photo),id])
     return id
   }
   const chat=await f.chat(),image=await picture(chat)
   await f.send(image,'handoff',saraImageHandoffCopy)
   await f.q("UPDATE public.\"AttentionMessage\" SET \"sentAt\"=clock_timestamp()-interval '14 minutes' WHERE id=$1",[image])
   await f.q(`UPDATE public."AttentionMessage" SET "sentAt"=clock_timestamp()-interval '12 minutes' WHERE "conversationId"=$1 AND direction='outbound'`,[chat.conversation])
   await f.q(`UPDATE public."AttentionMetaOutbox" SET "sendStartedAt"=clock_timestamp()-interval '12 minutes' WHERE "conversationId"=$1`,[chat.conversation])
   const human=randomUUID(),wamid='wamid.'+human
   await f.q(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt",author,"metaWamid","metaPhoneNumberId","deliveryStatus")
     VALUES($1,$2,'meta:'||$3,'outbound','Gracias',clock_timestamp()-interval '11 minutes','WhatsApp Business',$3,$4,'delivered')`,[human,chat.conversation,wamid,line])
   const courtesy=await chat.input('Con mucho gusto',wamid)
   await f.q("UPDATE public.\"AttentionMessage\" SET \"sentAt\"=clock_timestamp()-interval '10 minutes 2 seconds' WHERE id=$1",[courtesy])
   await f.q('UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1) WHERE id=$2',[courtesy,chat.conversation])
   assert.equal(await route(courtesy),null)
   assert.equal((await f.candidate(courtesy)).reply_text,saraProofCopies.image,'exact deployed bug reproduced before migration')
   // The original wrapper accepted any short alphabetic sentence. Reproduce
   // an unrelated courtesy while the same prior image is still in its window.
   const other=await f.chat(),otherImage=await picture(other)
   await f.send(otherImage,'handoff',saraImageHandoffCopy)
   await f.q("UPDATE public.\"AttentionMessage\" SET \"sentAt\"=clock_timestamp()-interval '14 minutes' WHERE id=$1",[otherImage])
   await f.q(`UPDATE public."AttentionMessage" SET "sentAt"=clock_timestamp()-interval '12 minutes' WHERE "conversationId"=$1 AND direction='outbound'`,[other.conversation])
   await f.q(`UPDATE public."AttentionMetaOutbox" SET "sendStartedAt"=clock_timestamp()-interval '12 minutes' WHERE "conversationId"=$1`,[other.conversation])
   const anotherHuman=randomUUID(),anotherWamid='wamid.'+anotherHuman
   await f.q(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt",author,"metaWamid","metaPhoneNumberId","deliveryStatus")
     VALUES($1,$2,'meta:'||$3,'outbound','Gracias',clock_timestamp()-interval '11 minutes','WhatsApp Business',$3,$4,'delivered')`,[anotherHuman,other.conversation,anotherWamid,line])
   const arbitrary=await other.input('Con enorme gusto',anotherWamid)
   await f.q("UPDATE public.\"AttentionMessage\" SET \"sentAt\"=clock_timestamp()-interval '10 minutes 2 seconds' WHERE id=$1",[arbitrary])
   await f.q('UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1) WHERE id=$2',[arbitrary,other.conversation])
   assert.equal((await f.candidate(arbitrary)).reply_text,saraProofCopies.image)
   const protectedBefore=await f.protectedCounts()
   await f.q('BEGIN')
   try{await upgradeSaraImageCourtesy(f.db);await upgradeSaraImageCourtesy(f.db);await upgradeSaraImageHandoff(f.db);await f.q('COMMIT')}
   catch(e){await f.q('ROLLBACK');throw Error(e.message)}
   await verifySaraImageHandoff(f.db)
   await verifySaraImageCourtesy(f.db)
   await verifySaraImageHandoffQueue(f.db)
   await verifySaraPaymentProofContext(f.db)
   await verifySaraPaymentProofContinuation(f.db)
   assert.equal(await route(courtesy),'reviewed-ack')
   const repaired=await f.candidate(courtesy)
   assert.equal(repaired.action_kind,'thanks')
   assert.equal(repaired.reply_text,saraImageReviewedCopy)
   assert.equal(await f.bundle(courtesy),null)
   await f.send(courtesy,'thanks',saraImageReviewedCopy)
   const candidate=await f.candidate(arbitrary)
   assert.ok(candidate)
   assert.notEqual(candidate.reply_text,saraProofCopies.image)
   assert.notEqual(candidate.reply_text,saraProofCopies.photo)
   const typed=await (await f.chat()).input('Validar el pago')
   const typedCandidate=await f.candidate(typed)
   assert.equal(typedCandidate.action_kind,'request-document')
   assert.ok([saraMenuCopy.prompt,'Claro, compárteme tu número de cédula para revisar tu crédito.'].includes(typedCandidate.reply_text))
   const unresolved=await f.chat(),newImage=await picture(unresolved)
   await f.send(newImage,'handoff',saraImageHandoffCopy)
   const pending=await unresolved.input('Con mucho gusto')
   assert.equal(await route(pending),'pending')
   assert.equal(await f.candidate(pending),undefined)
   assert.equal(await f.bundle(pending),null)
   assert.deepEqual(await f.protectedCounts(),protectedBefore)
 }catch(error){throw Error(String(error.stack??error.message).slice(0,2400))}finally{await f.db.close()}
})
