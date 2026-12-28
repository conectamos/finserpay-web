import assert from 'node:assert/strict'
import {installSaraNaturalLanguage} from '../scripts/movil-ai-mfin/sara-natural-language.mjs'
import {generalExtension} from '../scripts/movil-ai-mfin/sara-public-info.mjs'
import {installAdditionalWhatsapp} from '../scripts/movil-ai-mfin/sara-additional-whatsapp.mjs'
import {installSaraFriendlyQueries} from '../scripts/movil-ai-mfin/install-collections-live.mjs'
import {installSaraResumeAI} from '../scripts/movil-ai-mfin/sara-resume-ai.mjs'
import {installSaraPublicInfo} from '../scripts/movil-ai-mfin/sara-public-info.mjs'
import {installSaraDeviceState} from '../scripts/movil-ai-mfin/sara-device-state.mjs'

export async function testSaraNaturalLanguage({db,owner,row,bundle}) {
  await installSaraNaturalLanguage(db)
  await installAdditionalWhatsapp(db)
  await installSaraFriendlyQueries(db)
  await installSaraResumeAI(db)
  await installSaraPublicInfo(db)
  await installSaraDeviceState(db)
  await installSaraNaturalLanguage(db)
  const sql=async(q,a)=>(await db.query(q,a)).rows
  const policy=async(text,attachment=null)=>(await sql('SELECT * FROM movil_collections_live.policy($1,$2::jsonb)',[text,attachment]))[0]
  const intent=async text=>(await sql('SELECT movil_collections_live.support_intent($1) AS intent',[text]))[0].intent
  for(const text of ['Buenos días Lucía espero esté bien','Buenos días Sara, espero que esté muy bien']){
    assert.deepEqual(await policy(text),{action_kind:'greeting',reply_text:'¡Buenos días! Cuéntame, ¿qué necesitas revisar de tu crédito?'})
  }
  for(const text of ['Para cancelar completa la deuda en cuanto kedaria','Hola Sara, ¿cuánto debo?', 'Quisiera saber cuánto debo de mi crédito','Quiero mi estado de crédito','¿En cuánto me quedaría liquidar toda la deuda hoy?','¿Cuánto me queda para cancelar todo?','¿Cuánto me quedaría para liquidar el crédito?']){
    assert.equal(await intent(text),'balance',text)
    assert.equal((await policy(text)).action_kind,'request-document',text)
  }
  for(const text of ['Como hago para pedir una prorroga','¿Cómo puedo solicitar una prórroga?', 'Buenas tardes Sara, ¿cómo hago para pedir una prórroga, por favor?']){
    assert.deepEqual(await policy(text),{action_kind:'clarification',reply_text:generalExtension},text)
    assert.equal(await intent(text),null)
  }
  for(const text of ['Me puedes dar una prórroga por favor','Necesito una prórroga de dos días','Quisiera una prórroga','¿Me regalas un plazo de dos días?']){
    assert.equal(await intent(text),'balance',text)
    assert.equal((await sql('SELECT movil_collections_live.natural_extension_request($1) AS ok',[text]))[0].ok,true)
  }
  for(const text of ['Eso era otra cosa','Necesito resolver una inquietud','No quiero hablar con un asesor']){
    assert.equal((await policy(text)).action_kind,'clarification',text)
    assert.equal(await intent(text),null)
  }
  for(const text of ['Quiero un asesor','Quiero hablar con un asesor humano','Pásame con Marcos, por favor','Quiero que María me atienda','¿Me puede pasar con la supervisora?','Necesito la factura del aliado']){
    assert.equal((await policy(text)).action_kind,'handoff',text)
  }
  assert.equal((await policy('Mira este archivo',JSON.stringify({kind:'document'}))).action_kind,'handoff')
  assert.equal((await policy('No enviar mensajes',JSON.stringify({kind:'image'}))).action_kind,'native')
  for(const text of ['No enviar mensajes','Ya realicé el pago']) assert.equal((await policy(text)).action_kind,'native')
  for(const text of ['Quiero una prórroga de 5 días','¿Cómo puedo pagar mi cuota?', 'Mis últimos tres recibos','Plazo']){
    assert.notEqual((await policy(text)).action_kind,'handoff',text)
    assert.equal((await sql('SELECT movil_collections_live.natural_extension_request($1) AS ok',[text]))[0].ok,false)
  }
  assert.equal((await sql('SELECT movil_collections_live.natural_extension_request($1) AS ok',['Confirmo prórroga 1 día por 100000 el 2027-01-04']))[0].ok,false)
  const scope=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
  await db.query('SAVEPOINT natural_tail')
  try {
    await db.query('DELETE FROM movil_collections_live.turn WHERE inbound_id=$1',[row(10)])
    await db.query('UPDATE movil_collections_identity.additional_whatsapp SET can_extend=false')
    await db.query(`UPDATE public."AttentionMessage" SET text='¿Me regalas un plazo de dos días?', "sentAt"=clock_timestamp() WHERE id=$1`,[row(9)])
    const enter=async text=>{
      await db.query('UPDATE public."AttentionMessage" SET text=$1,"sentAt"=clock_timestamp() WHERE id=$2',[text,row(10)])
      await db.query('UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1) WHERE id=$2',[row(10),row(11)])
    }
    await enter('987654321')
    assert.equal(await bundle(),null)
    await db.query('UPDATE movil_collections_identity.additional_whatsapp SET can_extend=true')
    assert.equal((await bundle()).alternateCanExtend,true)
    await enter('Este asunto no es el que busco')
    const [candidate]=await sql('SELECT * FROM movil_collections_live.candidate($1,$2,$3,$4)',[...scope,row(10)])
    assert.equal(candidate.action_kind,'clarification')
    const [reserved]=await sql('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9)',[...scope,row(10),candidate.conversation_version,'NATURAL-CLARIFY','b'.repeat(64),'clarification',candidate.reply_text])
    assert.equal(reserved.result,'reserved')
    assert.equal((await sql('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...scope,reserved.outbox_id,reserved.lease_token]))[0].ok,true)
  } finally {await db.query('ROLLBACK TO natural_tail')}
}
