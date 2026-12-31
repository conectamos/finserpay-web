import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import {upgradeSaraHypotheticalPayment} from '../scripts/movil-ai-mfin/sara-hypothetical-payment.mjs'
import {upgradeSaraResumeContext,verifySaraResumeContext} from '../scripts/movil-ai-mfin/sara-resume-context.mjs'

const copies=JSON.parse(readFileSync(new URL('../lib/integraciones/movil-ai/collections-live/sara-resume-context-copies.json',import.meta.url),'utf8'))
const fixtureUrl=new URL('./atencion-sara-hypothetical-payment.test.mjs',import.meta.url).href
const hooks=registerHooks({load(location,options,next){
 const loaded=next(location,options)
 if(location!==fixtureUrl)return loaded
 return {...loaded,source:readFileSync(new URL(location),'utf8').replace("import test from 'node:test'","const test=()=>undefined")+'\nexport {contextFixture,install,owner}'}
}})
const {contextFixture,install,owner}=await import(fixtureUrl)
hooks.deregister()
const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
const line='1162059967000416'
const photo={kind:'image',mimeType:'image/jpeg',mediaId:'123456700101',sha256:Buffer.alloc(32,17).toString('base64')}
const sticker={kind:'sticker',mimeType:'image/webp',mediaId:'123456700102'}

test('Sara resumes a verified public payment topic after human activity without starting a new financial operation',{timeout:300000},async()=>{
 const f=await contextFixture()
 try{
   await install(f)
   const permissions=()=>f.q(`SELECT p.oid::regprocedure::text AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
     WHERE n.nspname LIKE 'movil_%' AND has_schema_privilege('movil_collections_live_worker',n.oid,'USAGE')
       AND has_function_privilege('movil_collections_live_worker',p.oid,'EXECUTE') ORDER BY 1`)
   const before=await permissions()
   await f.q('BEGIN')
   try{await upgradeSaraHypotheticalPayment(f.db);await upgradeSaraResumeContext(f.db);await upgradeSaraResumeContext(f.db);await f.q('COMMIT')}
   catch(e){await f.q('ROLLBACK');throw Error(e.message)}
   await verifySaraResumeContext(f.db)
   assert.deepEqual(await permissions(),before)
   const initialCounts=await f.protectedCounts()
   const renew=()=>f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
   await f.q("UPDATE movil_collections_live.control SET paused_at=clock_timestamp()-interval '4 hours' WHERE scope_ref=$1",[owner.scopeRef])
   await renew()
   const read=async id=>(await f.q('SELECT movil_collections_identity.sara_resume_context($1,$2,$3,$4) AS value',[...args,id]))[0].value
   const age=async(chat,id,interval,latest=false)=>{
     await f.q('UPDATE public."AttentionMessage" SET "sentAt"=clock_timestamp()-$2::interval WHERE id=$1',[id,interval])
     if(latest)await f.q('UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1) WHERE id=$2',[id,chat.conversation])
   }
   const outgoing=async(chat,author,text,media,interval)=>{
     const id=randomUUID(),wamid='wamid.'+id
     await f.q(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt",author,"metaWamid","metaPhoneNumberId",attachment,"deliveryStatus")
       VALUES($1,$2,'meta:'||$3,'outbound',$4,clock_timestamp()-$5::interval,$6,$3,$7,$8::jsonb,'delivered')`,
       [id,chat.conversation,wamid,text,interval,author,line,media===null?null:JSON.stringify(media)])
     return id
   }
   const picture=async(chat,text,interval)=>{
     const id=await chat.input(text)
     await f.q('UPDATE public."AttentionMessage" SET attachment=$1::jsonb WHERE id=$2',[JSON.stringify(photo),id])
     await age(chat,id,interval,true)
     return id
   }
   const expected=(topic,kind,humanReplied)=>({topic,kind,copy:copies[topic][kind],humanReplied})
   const chat=await f.chat()
   await picture(chat,'Envio comprobante de pago me hace el favor y me confirma el pago gracias','2 hours 31 minutes')
   await outgoing(chat,'Sara · MOVIL AI','¿En qué puedo ayudarte hoy?',null,'2 hours 30 minutes')
   const human=await outgoing(chat,'WhatsApp Business','',sticker,'9 minutes')
   await f.q('UPDATE public."AttentionConversation" SET mode=\'human\',"assigneeUserId"=53,"assigneeKey"=\'analyst:53\' WHERE id=$1',[chat.conversation])
   const ok=await chat.input('ok')
   await age(chat,ok,'8 minutes',true)
   assert.equal(await f.candidate(ok),undefined,'the human inactivity gate still blocks')
   await age(chat,human,'11 minutes 5 seconds')
   await age(chat,ok,'10 minutes 5 seconds',true)
   assert.deepEqual(await read(ok),expected('payment-proof','thanks',true))
   const candidate=await f.candidate(ok)
   assert.equal(candidate.action_kind,'thanks')
   assert.equal(candidate.reply_text,copies['payment-proof'].thanks)
   assert.equal(await f.bundle(ok),null,'no financial read for an acknowledgement')
   await f.send(ok,'thanks',candidate.reply_text)
   assert.equal(await f.candidate(ok),undefined,'a second automated response is blocked')
   const nudge=await chat.input('???')
   assert.deepEqual(await read(nudge),expected('payment-proof','clarification',true))
   const nudgeRow=await f.candidate(nudge)
   assert.equal(nudgeRow.action_kind,'clarification')
   assert.equal(nudgeRow.reply_text,copies['payment-proof'].clarification)
   await f.send(nudge,'clarification',nudgeRow.reply_text)
   const fresh=await chat.input('Quiero una prórroga')
   assert.equal(await read(fresh),null)
   assert.notEqual((await f.candidate(fresh)).action_kind,'thanks')
   const changed=await chat.input('ok')
   assert.deepEqual(await read(changed),expected('extension','thanks',false))
   assert.equal((await f.candidate(changed)).reply_text,copies.extension.thanks)

   await renew()
   const neutral=await f.chat(),request=await neutral.input('Revisar pago')
   const docPrompt=await f.send(request,'request-document',(await f.candidate(request)).reply_text)
   await neutral.input('CC 900850093',docPrompt)
   const noted=await neutral.input('ok')
   assert.deepEqual(await read(noted),expected('payment-status','thanks',false))
   await neutral.input('Cédula corregida: 900850094')
   const corrected=await neutral.input('ok')
   assert.deepEqual(await read(corrected),expected('general','thanks',false))

   const unrelated=await f.chat()
   await picture(unrelated,'Comprobante de pago','20 minutes')
   await outgoing(unrelated,'WhatsApp Business','Por favor actualiza tus datos personales.',null,'11 minutes')
   const unrelatedOk=await unrelated.input('ok')
   assert.deepEqual(await read(unrelatedOk),expected('general','thanks',true))
   const unsigned=await f.chat(),untrusted=await picture(unsigned,'Comprobante de pago','20 minutes')
   await f.q("UPDATE public.\"AttentionMessage\" SET \"externalId\"='unverified:synthetic' WHERE id=$1",[untrusted])
   const unsignedOk=await unsigned.input('ok')
   assert.deepEqual(await read(unsignedOk),expected('general','thanks',false))
   const unknown=await f.chat(),unknownOk=await unknown.input('ok')
   assert.equal((await f.candidate(unknownOk)).reply_text,copies.general.thanks)
   assert.deepEqual(await f.protectedCounts(),initialCounts,'no credit, consent, extension or payment changes')
 }catch(error){throw Error(String(error.stack??error.message).slice(0,2200))}finally{await f.db.close()}
})
