import assert from 'node:assert/strict'
import {installSaraQuestionTopics} from '../scripts/movil-ai-mfin/sara-question-topics.mjs'
import {installAdditionalWhatsapp} from '../scripts/movil-ai-mfin/sara-additional-whatsapp.mjs'
import {installSaraFriendlyQueries} from '../scripts/movil-ai-mfin/install-collections-live.mjs'
import {installSaraResumeAI} from '../scripts/movil-ai-mfin/sara-resume-ai.mjs'
import {installSaraPublicInfo} from '../scripts/movil-ai-mfin/sara-public-info.mjs'
import {installSaraDeviceState} from '../scripts/movil-ai-mfin/sara-device-state.mjs'
import {installSaraNaturalLanguage} from '../scripts/movil-ai-mfin/sara-natural-language.mjs'

export async function testSaraQuestionTopics({db,owner,row,bundle}) {
  await db.query('SAVEPOINT sara_topics')
  try {
    await db.query('ALTER TABLE public."AttentionMessage" ADD COLUMN IF NOT EXISTS "replyToWamid" text')
    await installSaraQuestionTopics(db)
    await installAdditionalWhatsapp(db)
    await installSaraFriendlyQueries(db)
    await installSaraResumeAI(db)
    await installSaraPublicInfo(db)
    await installSaraDeviceState(db)
    await installSaraNaturalLanguage(db)
    await installSaraQuestionTopics(db)
    const {testSaraDailyLearning}=await import('./sara-daily-learning-fixture.mjs')
    await testSaraDailyLearning({db,owner,row})
    const scope=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
    const q=async(sql,args=[])=>(await db.query(sql,args)).rows
    const ask=async(question,doc='987654321')=>{
      await db.query('UPDATE public."AttentionMessage" SET text=$1,"sentAt"=clock_timestamp() WHERE id=$2',[question,row(9)])
      await db.query('UPDATE public."AttentionMessage" SET text=$1,"sentAt"=clock_timestamp() WHERE id=$2',[doc,row(10)])
      await db.query('UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1) WHERE id=$2',[row(10),row(11)])
    }
    for(const [message,topic] of [
      ['Cuántas cuotas debo','installment-count'],['¿Cuánto debo?','balance'],['Para cancelar completa la deuda en cuanto kedaria','payoff'],
      ['¿Cuándo vence mi próxima cuota?','next-payment'],['¿Ya aplicaron mi pago?','payment-history'],['¿Estoy en mora?','status'],['¿Qué créditos tengo?','credit-list']
    ]) {
      await ask(message)
      const result=await bundle()
      assert.equal(result.supportTopic,topic,message)
      assert.ok(!JSON.stringify(result).includes(message))
      await ask(message,'000000001')
      assert.equal(await bundle(),null)
    }
    await ask('¿Mi equipo está bloqueado?')
    assert.equal(await bundle(),null) // documented alternate finance scope
    await db.exec(`DELETE FROM public."Credito" WHERE id IN (2,3); UPDATE public."Credito" SET "clienteTelefono"='3000000001' WHERE id=1`)
    assert.equal((await bundle()).supportTopic,'device-lock')
    const text='Elige el plazo de tu prórroga para la cuota 2 del crédito de prueba.\n1 día · 3 de enero de 2027\n2 días · 4 de enero de 2027'
    await ask('Necesito una prórroga')
    await db.query('DELETE FROM movil_collections_live.turn WHERE inbound_id=$1',[row(10)])
    await db.query(`INSERT INTO public."AttentionMetaOutbox"(id,"conversationId","actorKey","authorName",status,wamid,"acceptedAt","messageId","phoneNumberId","wabaId","contactId",text)
      SELECT $1,c.id,'SYSTEM_MOVIL','Sara · MOVIL AI','delivered','wamid.test.offer',clock_timestamp(),$2,b."phoneNumberId",b."wabaId",b."contactId",$3
      FROM public."AttentionConversation" c JOIN public."AttentionMetaBinding" b ON b."conversationId"=c.id WHERE c.id=$4 AND b."contactId"='573000000001'`,
      [row(75),row(76),text,row(11)])
    await db.query(`INSERT INTO public."AttentionMessage"(id,"conversationId",direction,text,"sentAt","metaWamid","metaPhoneNumberId",author)
      SELECT "messageId","conversationId",'outbound',text,"acceptedAt",wamid,"phoneNumberId",'Sara · MOVIL AI' FROM public."AttentionMetaOutbox" WHERE id=$1`,[row(75)])
    await db.query(`INSERT INTO movil_collections_live.turn(inbound_id,conversation_id,scope_ref,owner_revision,proof_digest,claim_ref,action_digest,action_kind,source_digest,expected_version,outbox_id)
      VALUES($1,$2,$3,$4,$5,'TEST-EXTENSION-MENU',$5,'balance',$5,1,$6)`,[row(10),row(11),...scope,row(75)])
    await db.query(`INSERT INTO public."AttentionMessage"(id,"conversationId",direction,text,"sentAt","metaWamid","metaPhoneNumberId","replyToWamid")
      SELECT $1,"conversationId",'inbound','PRÓRROGA 1 DÍA',clock_timestamp(),'wamid.test.choice',"metaPhoneNumberId",'wamid.test.offer' FROM public."AttentionMessage" WHERE id=$2`,[row(77),row(10)])
    await db.query('UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1) WHERE id=$2',[row(77),row(11)])
    const parent=async()=>(await q('SELECT movil_collections_live.extension_button_parent($1,$2,$3,$4) AS id',[...scope,row(77)]))[0].id
    const candidate=async()=>(await q('SELECT action_kind FROM movil_collections_live.candidate($1,$2,$3,$4)',[...scope,row(77)]))[0]?.action_kind
    assert.equal(await parent(),row(75))
    assert.equal(await candidate(),'balance')
    assert.equal((await bundle(row(77))).intent,'balance')
    assert.equal((await bundle(row(77))).supportTopic,undefined)
    await db.query('SAVEPOINT alternate_menu')
    await db.exec(`UPDATE public."Credito" SET "clienteTelefono"='3000000002' WHERE id=1`)
    assert.ok((await bundle(row(77))).alternateCanExtend)
    await db.exec('UPDATE movil_collections_identity.additional_whatsapp SET can_extend=false WHERE revoked_at IS NULL')
    assert.equal(await bundle(row(77)),null)
    await db.query('ROLLBACK TO alternate_menu')
    const change=async(title,context)=>db.query('UPDATE public."AttentionMessage" SET text=$1,"replyToWamid"=$2 WHERE id=$3',[title,context,row(77)])
    await change('1 día',null);assert.equal(await parent(),row(75))
    await change('2 dias',null);assert.equal(await parent(),row(75))
    await change('Sí',null);assert.equal(await parent(),null)
    await change('2',null);assert.equal(await parent(),row(75))
    await change('2','wamid.foreign');assert.equal(await parent(),null)
    await change('PRÓRROGA 2 DÍAS',null);assert.equal(await parent(),null)
    await change('CONFIRMAR PRÓRROGA','wamid.test.offer');assert.equal(await parent(),null)
    const offerText=async copy=>{
      await db.query('UPDATE public."AttentionMetaOutbox" SET text=$1 WHERE id=$2',[copy,row(75)])
      await db.query('UPDATE public."AttentionMessage" SET text=$1 WHERE id=$2',[copy,row(76)])
    }
    await offerText('Vas a solicitar una prórroga de 1 día para la cuota de prueba. ¿Confirmas pagar $100.000 el 3 de enero de 2027?')
    assert.equal(await parent(),row(75))
    await change('Sí',null);assert.equal(await parent(),row(75))
    await change('si','wamid.oferta.distinta');assert.equal(await parent(),null)
    await change('PRÓRROGA 1 DÍA','wamid.test.offer')
    assert.equal(await parent(),null)
    await offerText(text.split('\n').slice(0,2).join('\n'))
    await change('2',null)
    assert.equal(await parent(),null)
    await offerText(text)
    await change('1',null)
    await db.query('SAVEPOINT intervening_turn')
    await db.query(`INSERT INTO public."AttentionMessage"(id,"conversationId",direction,text,"sentAt") SELECT $1,"conversationId",'outbound','Respuesta posterior',"sentAt" FROM public."AttentionMessage" WHERE id=$2`,[row(78),row(76)])
    assert.equal(await parent(),null)
    await db.query('ROLLBACK TO intervening_turn')
    await db.query('SAVEPOINT old_menu')
    await db.query(`UPDATE public."AttentionMetaOutbox" SET "acceptedAt"=clock_timestamp()-interval '11 minutes' WHERE id=$1`,[row(75)])
    assert.equal(await parent(),null)
    await db.query('ROLLBACK TO old_menu')
    assert.equal(await parent(),row(75))
    await db.query('UPDATE public."AttentionMetaOutbox" SET status=\'accepted\' WHERE id=$1',[row(75)])
    assert.equal(await parent(),null)
    assert.equal(await candidate(),'clarification')
    assert.equal(await bundle(row(77)),null)
  } finally {await db.query('ROLLBACK TO sara_topics')}
}
