import assert from 'node:assert/strict'
import {installSaraPublicInfo,payment,recovery,generalExtension,menu,continueReply} from '../scripts/movil-ai-mfin/sara-public-info.mjs'
import {installSaraResumeAI} from '../scripts/movil-ai-mfin/sara-resume-ai.mjs'
import {installAdditionalWhatsapp} from '../scripts/movil-ai-mfin/sara-additional-whatsapp.mjs'
import {installSaraFriendlyQueries} from '../scripts/movil-ai-mfin/install-collections-live.mjs'
import {createJiti} from 'jiti'
const {saraPaymentHelp,saraPublicRecovery,saraGeneralExtension,saraPublicMenu,saraPublicContinue}=await createJiti(import.meta.url).import('../lib/integraciones/movil-ai/collections-live/public-copy.ts')

export async function testSaraPublicInfo({db,bundle,owner,row}) {
  const scope=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
  const query=async(sql,args=[])=>(await db.query(sql,args)).rows
  const definition=async signature=>(await query('SELECT pg_get_functiondef($1::regprocedure) AS ddl',[signature]))[0].ddl
  const reader='movil_collections_identity.read_bundle(text,text,text,uuid,uuid)'
  const identityPolicy=await definition(reader)
  await db.exec(`ALTER TABLE public."AttentionAudit" ADD COLUMN id bigserial, ADD COLUMN metadata jsonb,
    ADD COLUMN "userId" int, ADD COLUMN "sellerId" int, ADD COLUMN "actorKind" text;
    UPDATE public."AttentionConversation" SET mode='ai',"assigneeKey"=NULL,"assigneeUserId"=NULL,"assigneeSellerId"=NULL`)
  await installSaraResumeAI(db)
  await installSaraPublicInfo(db)
  const firstInstall=await definition('movil_collections_live.policy(text,jsonb)')
  await installAdditionalWhatsapp(db)
  await installSaraFriendlyQueries(db)
  await installSaraResumeAI(db)
  await installSaraPublicInfo(db)
  assert.equal(await definition('movil_collections_live.policy(text,jsonb)'),firstInstall)
  assert.equal(await definition(reader),identityPolicy)
  assert.equal(payment,saraPaymentHelp)
  assert.equal(recovery,saraPublicRecovery)
  assert.equal(generalExtension,saraGeneralExtension)
  assert.equal(menu,saraPublicMenu)
  assert.equal(continueReply,saraPublicContinue)
  const policy=async text=>(await query('SELECT * FROM movil_collections_live.policy($1,NULL)',[text]))[0]
  const support=async text=>(await query('SELECT movil_collections_live.support_intent($1) AS intent',[text]))[0].intent
  for(const input of ['¿Ya aplicaron mi pago?','¿Se aplicó mi pago?','Mi último pago','¿Tengo pagos registrados?',
    '¿Estoy en mora?','¿Tengo cuotas vencidas?','¿Cuánto es mi próxima cuota?','¿Cuándo vence mi próxima cuota?',
    '¿Cuántas cuotas tengo pendientes?','¿Cuál es mi saldo pendiente?','¿Cuánto me cuesta liquidar hoy?','¿Cómo está mi crédito?']){
    assert.equal(await support(input),'balance',input)
  }
  for(const input of ['Mis últimos 3 recibos','Quiero mi recibo']) assert.equal(await support(input),'receipt',input)
  assert.equal(await support('Mi paz y salvo'),'paz-y-salvo')
  assert.equal((await policy('No enviar mensajes')).action_kind,'native')
  assert.equal((await policy('ya realicé el pago')).action_kind,'native')
  assert.equal((await policy('Continuar')).reply_text,continueReply)
  for(const text of ['¿Cómo puedo pagar mi cuota?','¿Cuáles son los medios de pago?','Medios de pagos de FINSER PAY','¿Cómo pagar por Efecty?','Pagar cuota','Quiero pagar la cuota de otra persona']){
    const response=await policy(text)
    assert.equal(response.action_kind,'payment-help',text)
    assert.equal(response.reply_text,payment,text)
  }
  for(const input of ['¿Cómo funcionan las prórrogas?','¿Cuál es el plazo máximo de una prórroga?']){
    const response=await policy(input)
    assert.equal(response.action_kind,'clarification',input)
    assert.equal(response.reply_text,generalExtension,input)
  }
  assert.match((await policy('Quiero una prórroga de cinco días')).reply_text,/máximo son dos días/)
  assert.equal(await support('Quiero una prórroga de 2 días'),'balance')
  await checkCreditScope({db,bundle,query,scope,row})
}

async function checkCreditScope({db,bundle,query,scope,row}) {
  // The matching CC from an unbound chat gets exactly the public response
  // of an unknown CC. A verified holder still resolves the same ledger.
  await db.query('SAVEPOINT public_info_cases')
  try {
    await db.exec('DELETE FROM movil_collections_identity.additional_whatsapp')
    await db.query('SAVEPOINT anonymous_payment')
    await db.query(`UPDATE public."Credito" SET "clienteTelefono"='3000000099'`)
    await db.query(`UPDATE public."AttentionConversation" SET "linkedCreditId"=NULL`)
    await db.query(`UPDATE public."AttentionMessage" SET text='¿Cómo puedo pagar mi cuota?', "sentAt"=clock_timestamp() WHERE id=$1`,[row(10)])
    await db.query('UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1)',[row(10)])
    const publicTurn=(await query('SELECT * FROM movil_collections_live.candidate($1,$2,$3,$4)',[...scope,row(10)]))[0]
    assert.equal(publicTurn.action_kind,'payment-help')
    assert.equal(publicTurn.reply_text,payment)
    assert.equal(await bundle(),null)
    await db.query('ROLLBACK TO anonymous_payment')
    await db.query('UPDATE public."AttentionMessage" SET text=$1,"sentAt"=clock_timestamp() WHERE id=$2',['¿Ya aplicaron mi pago?',row(9)])
    const enter=async document=>{
      await db.query('UPDATE public."AttentionMessage" SET text=$1,"sentAt"=clock_timestamp() WHERE id=$2',[document,row(10)])
      await db.query('UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1) WHERE id=$2',[row(10),row(11)])
      return bundle()
    }
    await db.query('DELETE FROM movil_collections_live.turn WHERE inbound_id=$1',[row(10)])
    for(const doc of ['987654321','999999999']) {
      assert.equal(await enter(doc),null)
      await db.query('SAVEPOINT offer')
      try {
        const version=(await query('SELECT version FROM public."AttentionConversation" WHERE id=$1',[row(11)]))[0].version
        const reserve=async body=>query('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9)',[...scope,row(10),version,'DEMO-PUBLIC-INFO','f'.repeat(64),'clarification',body])
        assert.deepEqual(await reserve('Tu saldo es de prueba'),[])
        const [turn]=await reserve(recovery)
        assert.equal(turn.result,'reserved')
        assert.equal((await query('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...scope,turn.outbox_id,turn.lease_token]))[0].ok,true)
      } finally {await db.query('ROLLBACK TO offer')}
    }
    await db.exec(`DELETE FROM public."Credito" WHERE id IN (2,3); UPDATE public."Credito" SET "clienteTelefono"='3000000001' WHERE id=1`)
    const ready=await enter('987654321')
    assert.equal(ready.intent,'balance')
    assert.deepEqual(ready.credits.map(c=>c.id),[1])
    assert.equal(ready.credits[0].abonos.length,1)
    assert.ok((await query('SELECT movil_collections_identity.source_digest($1,$2,$3,$4) AS digest',[...scope,row(10)]))[0].digest)
  } finally {await db.query('ROLLBACK TO public_info_cases')}
}
