import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import {upgradeSaraHypotheticalPayment} from '../scripts/movil-ai-mfin/sara-hypothetical-payment.mjs'
import {upgradeSaraResumeContext} from '../scripts/movil-ai-mfin/sara-resume-context.mjs'
import {upgradeSaraImageHandoff,verifySaraImageHandoff,saraImageHandoffCopy,saraImageReviewedCopy} from '../scripts/movil-ai-mfin/sara-image-handoff.mjs'
import {upgradeSaraImageHandoffQueue,verifySaraImageHandoffQueue} from '../scripts/movil-ai-mfin/sara-image-handoff-queue.mjs'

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
const photo={kind:'image',mimeType:'image/jpeg',mediaId:'123456700201',sha256:Buffer.alloc(32,29).toString('base64')}

test('signed images reach human review and verified typed payment status carries no image descriptor',{timeout:300000},async()=>{
 const f=await contextFixture()
 try{
   await install(f)
   await f.db.exec(`ALTER TABLE public."AttentionConversation" ADD COLUMN "closedAt" timestamptz;
     ALTER TABLE public."AttentionConversation" ADD COLUMN "assigneeName" text;`)
   await f.q('BEGIN')
   try{
     await upgradeSaraHypotheticalPayment(f.db)
     await upgradeSaraResumeContext(f.db)
     await upgradeSaraImageHandoff(f.db)
     await upgradeSaraImageHandoff(f.db)
     await upgradeSaraImageHandoffQueue(f.db)
     await f.q('COMMIT')
   }catch(e){await f.q('ROLLBACK');throw Error(e.message)}
   await verifySaraImageHandoff(f.db)
   await verifySaraImageHandoffQueue(f.db)
   await f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
   const route=async id=>(await f.q('SELECT movil_collections_identity.sara_image_handoff_route($1,$2,$3,$4) AS value',[...args,id]))[0].value
   const picture=async(chat,text='',attachment=photo)=>{
     const id=await chat.input(text)
     await f.q('UPDATE public."AttentionMessage" SET attachment=$1::jsonb WHERE id=$2',[JSON.stringify(attachment),id])
     return id
   }
   const assertHandoff=async(id,kind='image')=>{
     assert.equal(await route(id),kind)
     const row=await f.candidate(id)
     assert.equal(row?.action_kind,'handoff')
     assert.equal(row?.reply_text,saraImageHandoffCopy)
     assert.equal(await f.bundle(id),null)
   }
   const bare=await f.chat(),bareId=await picture(bare,'',{kind:'image',mimeType:'image/heic',mediaId:'123456700202'})
   await assertHandoff(bareId)
   const superseded=await f.chat(),earlier=await picture(superseded)
   const latest=await superseded.input('Sí es el comprobante de pago')
   assert.equal(await f.candidate(earlier),undefined)
   await assertHandoff(latest,'followup')
   await f.send(latest,'handoff',saraImageHandoffCopy)
   const after=await superseded.input('Gracias')
   assert.equal(await route(after),'pending')
   assert.equal(await f.candidate(after),undefined)
   assert.equal(await f.bundle(after),null)

   const primary=await f.chat(),document='900850091',due=new Date(Date.now()+14*86400000).toISOString().slice(0,10)
   await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
     "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
     VALUES(965,'LAB-IMAGE-HUMAN','ACTIVO',300000,100000,3,'QUINCENAL',$1,$1,$2,$3,'CC','1980-01-01',240000,45000,15000)`,[due,primary.contact.slice(2),document])
   const original=await f.protectedCounts(),balance=await primary.input('Cuánto debo en total')
   await f.send(balance,'request-document',(await f.candidate(balance)).reply_text)
   const cc=await primary.input(document),verified=await f.bundle(cc)
   assert.ok(verified?.nativeDigest)
   await f.send(cc,'balance','Te quedan 3 cuotas pendientes.',verified.nativeDigest)
   const caption=await picture(primary,'Envio comprobante de pago me hace el favor y me confirma el pago gracias')
   await assertHandoff(caption)
   await f.send(caption,'handoff',saraImageHandoffCopy)
   const pending=await primary.input('Validar el pago')
   assert.equal(await route(pending),'pending')
   assert.equal(await f.candidate(pending),undefined)
   assert.equal(await f.bundle(pending),null)

   await f.q('UPDATE public."AttentionMessage" SET "sentAt"="sentAt"-interval \'20 minutes\' WHERE "conversationId"=$1',[primary.conversation])
   await f.q('UPDATE public."AttentionMetaOutbox" SET "sendStartedAt"="sendStartedAt"-interval \'20 minutes\' WHERE "conversationId"=$1',[primary.conversation])
   const human=randomUUID(),wamid='wamid.'+human
   await f.q(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt",author,"metaWamid","metaPhoneNumberId","deliveryStatus")
     VALUES($1,$2,'meta:'||$3,'outbound','Recibimos tu comprobante.',clock_timestamp()-interval '11 minutes','WhatsApp Business',$3,$4,'delivered')`,[human,primary.conversation,wamid,line])
   const reviewed=await primary.input('ok')
   assert.equal(await route(reviewed),'reviewed-ack')
   assert.equal((await f.candidate(reviewed)).reply_text,saraImageReviewedCopy)
   const typed=await primary.input('Validar el pago del 20/12/2026 por $100000','wamid.'+caption)
   assert.equal(await route(typed),null)
   const official=await f.bundle(typed)
   assert.ok(official?.nativeDigest)
   assert.equal(official.supportTopic,'payment-status')
   assert.equal(official.paymentClaimText,'Validar el pago del 20/12/2026 por $100000')
   assert.equal(Object.hasOwn(official,'paymentProof'),false)
   assert.deepEqual(official.credits.map(c=>c.id),[965])
   assert.deepEqual(await f.protectedCounts(),original)
 }catch(error){throw Error(String(error.stack??error.message).slice(0,2400))}finally{await f.db.close()}
})
