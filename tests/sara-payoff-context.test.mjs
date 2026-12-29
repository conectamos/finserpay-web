import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {createAudioLabDatabase} from './voice-collections-fixture.mjs'
import {installSaraDocumentContext} from '../scripts/movil-ai-mfin/sara-document-context.mjs'
import {installSaraHistoricalCreditRead} from '../scripts/movil-ai-mfin/sara-natural-conversation.mjs'
import {installSaraBirthyearAuth,activateSaraBirthyearAuth} from '../scripts/movil-ai-mfin/sara-birthyear-auth.mjs'
import {installSaraPayoffContext,saraPayoffGuidance} from '../scripts/movil-ai-mfin/sara-payoff-context.mjs'

const args=['MCOL-S-'+'1'.repeat(32),'OWNER-REV-0001','a'.repeat(64)]
const line='1162059967000416',waba='2148284059050848'
const payoff='Entonces como podemos cancelar la deuda pendiente'
const imei='Este es el primer IMEI 000000000000001'
const follow='Entonces amiga me avisas que solución puedes darme'

test('payoff guidance distinguishes requests and references, including a prior generic conversation',async()=>{
  const db=await createAudioLabDatabase()
  const q=async(sql,params=[])=>(await db.query(sql,params)).rows
  let contactSequence=0
  const candidate=async inbound=>(await q('SELECT * FROM movil_collections_live.candidate($1,$2,$3,$4)',[...args,inbound]))[0]
  const reader=async inbound=>(await q('SELECT movil_collections_identity.read_bundle($1,$2,$3,$4) AS result',[...args,inbound]))[0].result
  const chat=async()=>{
    const conversation=randomUUID(),contact='57300009'+String(++contactSequence).padStart(4,'0')
    await q(`INSERT INTO public."AttentionConversation"(id,channel,"metaManaged",phone,status,mode,version) VALUES($1,'whatsapp',true,$2,'pending','ai',1)`,[conversation,'+'+contact])
    await q('INSERT INTO public."AttentionMetaBinding" VALUES($1,$2,$3,$4)',[conversation,line,waba,contact])
    const input=async text=>{
      await q('SELECT pg_sleep(0.01)')
      const inbound=randomUUID(),wamid='wamid.'+inbound
      await q(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,"metaPhoneNumberId","metaWamid",text,"sentAt") VALUES($1,$2,'meta:'||$3,'inbound',$4,$3,$5,clock_timestamp())`,[inbound,conversation,wamid,line,text])
      await q(`UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1),version=version+1 WHERE id=$2`,[inbound,conversation])
      return inbound
    }
    const oldReply=async(author='Sara · MOVIL AI')=>{
      await q('SELECT pg_sleep(0.01)')
      const id=randomUUID(),wamid='wamid.'+id
      await q(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,"metaPhoneNumberId","metaWamid",text,"sentAt",author,"deliveryStatus") VALUES($1,$2,'meta:'||$3,'outbound',$4,$3,'Claro, cuéntame un poco más y te ayudo.',clock_timestamp(),$5,'delivered')`,[id,conversation,wamid,line,author])
    }
    return {input,oldReply}
  }
  const deliver=async(inbound,expected)=>{
    const row=await candidate(inbound);assert.equal(row.action_kind,'request-document');assert.equal(row.reply_text,expected)
    const [out]=await q('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',[...args,inbound,row.conversation_version,'PAYOFF-'+inbound,'e'.repeat(64),row.action_kind,row.reply_text,null,null])
    assert.equal(out.result,'reserved')
    assert.equal((await q('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...args,out.outbox_id,out.lease_token]))[0].ok,true)
    assert.equal((await q('SELECT movil_collections_live.finish_send($1,$2,$3,$4,$5,$6,false) AS state',[...args,out.outbox_id,out.lease_token,'wamid.payoff.'+inbound]))[0].state,'accepted')
    const [message]=await q(`UPDATE public."AttentionMetaOutbox" SET status='delivered',"deliveryAt"=clock_timestamp() WHERE id=$1 RETURNING "messageId" AS id`,[out.outbox_id])
    await q(`UPDATE public."AttentionMessage" SET "deliveryStatus"='delivered' WHERE id=$1`,[message.id])
  }
  try{
    await db.exec('ALTER TABLE public."Credito" ADD COLUMN "equalityService" text, ADD COLUMN "contratoSnapshot" jsonb, ADD COLUMN "clienteFechaNacimiento" timestamp')
    await installSaraDocumentContext(db);await installSaraHistoricalCreditRead(db);await installSaraBirthyearAuth(db);await activateSaraBirthyearAuth(db)
    await installSaraPayoffContext(db);await installSaraPayoffContext(db)
    await q("SELECT set_config('finser.sara_birthyear_mode','v1',false)")
    for(const text of [payoff,'¿Cómo puedo cancelar mi deuda?', 'Cómo podemos pagar toda la deuda','¿Qué debo hacer para liquidar el crédito?']){
      const [row]=await q('SELECT movil_collections_live.support_intent($1) AS intent,movil_collections_live.account_question_topic($1) AS topic',[text]);assert.deepEqual(row,{intent:'balance',topic:'payoff'})
    }
    for(const text of ['No quiero cancelar la deuda','Cancelar una compra','¿Cómo puedo cancelar una solicitud?','¿Cómo puedo cancelar una cuota?','Pagar cuota','Quiero una prórroga']){
      const [row]=await q('SELECT movil_collections_live.support_intent($1) AS intent,movil_collections_live.account_question_topic($1) AS topic',[text]);assert.ok(row.intent!=='balance'||row.topic!=='payoff',text)
    }
    assert.equal((await q('SELECT movil_collections_identity.sara_document_text($1) AS document',[imei]))[0].document,null)
    assert.equal((await q('SELECT movil_collections_identity.sara_document_text($1) AS document',['000000000000001']))[0].document,'000000000000001')
    const old=await chat();await old.input(payoff);await old.oldReply();await old.input(imei);await old.oldReply()
    await old.input('2 IMEI 000000000000002');await old.oldReply()
    const oldFollow=await old.input(follow)
    assert.equal((await candidate(oldFollow)).reply_text,saraPayoffGuidance.followUp)
    assert.equal(await reader(oldFollow),null)

    const unrelated=await chat();await unrelated.input(payoff);await unrelated.oldReply();await unrelated.input('¿Venden iPhone?');await unrelated.oldReply()
    const unrelatedFollow=await unrelated.input(follow)
    assert.notEqual((await candidate(unrelatedFollow)).reply_text,saraPayoffGuidance.followUp)

    const human=await chat();await human.input(payoff);await human.oldReply('Supervisor de prueba')
    const humanFollow=await human.input(follow)
    assert.notEqual((await candidate(humanFollow))?.reply_text,saraPayoffGuidance.followUp)

    const burst=await chat();await burst.input(payoff);await burst.input(imei)
    const burstBare=await burst.input('000000000000002')
    assert.equal((await candidate(burstBare)).reply_text,saraPayoffGuidance.device)
    assert.equal(await reader(burstBare),null)
    assert.equal((await q('SELECT action FROM movil_collections_live.advance_birth_challenge($1,$2,$3,$4::uuid)',[...args,burstBare]))[0].action,'none')

    // After the native request, the same shape is a possible legitimate document.
    const legitimate=await chat();await deliver(await legitimate.input(payoff),saraPayoffGuidance.request)
    await deliver(await legitimate.input(imei),saraPayoffGuidance.device)
    const doc=await legitimate.input('900000000000015')
    assert.equal((await q('SELECT action FROM movil_collections_live.advance_birth_challenge($1,$2,$3,$4::uuid)',[...args,doc]))[0].action,'offer')
    assert.equal((await candidate(doc)).action_kind,'clarification')
    assert.equal(await reader(doc),null)
  }finally{await db.close()}
})
