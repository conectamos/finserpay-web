import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {installSaraDailyLearning} from '../scripts/movil-ai-mfin/sara-daily-learning.mjs'

export async function testSaraDailyLearning({db,owner,row}) {
  const scope=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
  const query=async(sql,args=[])=>(await db.query(sql,args)).rows
  const mode=async value=>query("SELECT set_config('finser.sara_learning_mode',$1,true)",[value])
  const catalog=JSON.parse(await readFile(new URL('../lib/integraciones/movil-ai/collections-live/sara-learning-catalog.json',import.meta.url),'utf8'))
  const greeting=catalog[0],payment=catalog.find(c=>c.topic==='payment-methods')
  await db.query('SAVEPOINT learning_fixture')
  try {
    await installSaraDailyLearning(db)
    // Replay the same prior-release routing stages the production installer would run.
    await (await import('../scripts/movil-ai-mfin/sara-additional-whatsapp.mjs')).installAdditionalWhatsapp(db)
    await (await import('../scripts/movil-ai-mfin/install-collections-live.mjs')).installSaraFriendlyQueries(db)
    await (await import('../scripts/movil-ai-mfin/sara-resume-ai.mjs')).installSaraResumeAI(db)
    await (await import('../scripts/movil-ai-mfin/sara-public-info.mjs')).installSaraPublicInfo(db)
    await (await import('../scripts/movil-ai-mfin/sara-device-state.mjs')).installSaraDeviceState(db)
    await (await import('../scripts/movil-ai-mfin/sara-natural-language.mjs')).installSaraNaturalLanguage(db)
    await (await import('../scripts/movil-ai-mfin/sara-question-topics.mjs')).installSaraQuestionTopics(db)
    await installSaraDailyLearning(db)
    const [acl]=await query(`SELECT
      has_schema_privilege('movil_collections_live_worker','movil_collections_learning','USAGE') access,
      has_table_privilege('movil_collections_live_worker','movil_collections_learning.daily_snapshot','INSERT') write,
      has_function_privilege('movil_collections_live_worker','movil_collections_live.refresh_sara_learning(text,text,text)','EXECUTE') refresh,
      has_function_privilege('movil_collections_identity_reader','movil_collections_live.sara_learning_copy(text,text,text,uuid,uuid,text,text)','EXECUTE') read`)
    assert.deepEqual(acl,{access:false,write:false,refresh:false,read:false})
    await (await import('./sofia-commercial-routing-fixture.mjs')).testSofiaRouting(db,owner)
    for(const change of [
      'ALTER TABLE movil_collections_learning.daily_snapshot ADD COLUMN unapproved text',
      'ALTER TABLE movil_collections_learning.daily_snapshot DISABLE TRIGGER immutable_snapshot',
      'GRANT SELECT ON movil_collections_learning.daily_snapshot TO movil_collections_live_worker',
      'ALTER TABLE movil_collections_learning.daily_snapshot DROP CONSTRAINT daily_snapshot_weight_check',
      'GRANT EXECUTE ON FUNCTION movil_collections_live.refresh_sara_learning(text,text,text) TO movil_collections_control_writer',
    ]) {
      await db.query('SAVEPOINT learning_drift')
      await db.query(change)
      await assert.rejects(installSaraDailyLearning(db),/Unexpected daily learning/)
      await db.query('ROLLBACK TO learning_drift')
    }
    await query("UPDATE movil_collections_live.scope SET paused_at=clock_timestamp()-interval '9 days',observed_at=clock_timestamp(),valid_until=clock_timestamp()+interval '115 seconds' WHERE scope_ref=$1",[scope[0]])
    await query("UPDATE movil_collections_live.control SET paused_at=clock_timestamp()-interval '9 days' WHERE scope_ref=$1",[scope[0]])
    await query(`CREATE TEMP TABLE learning_sample ON COMMIT DROP AS
      SELECT n,gen_random_uuid() conv,gen_random_uuid() incoming,gen_random_uuid() outgoing,gen_random_uuid() outbox,
      '57300'||lpad(n::text,7,'0') recipient,'wamid.lab-out.'||n outbound_wamid,'wamid.lab-in.'||n inbound_wamid,
      (statement_timestamp() AT TIME ZONE 'America/Bogota')::date::timestamp AT TIME ZONE 'America/Bogota'-interval '12 hours' stamp,
      n BETWEEN 29 AND 52 AS is_payment,
      CASE WHEN n<15 OR n>=53 THEN $1 WHEN n<29 THEN $2 WHEN n<=40 THEN $3 ELSE $4 END rendered
      FROM generate_series(1,60) n`,[greeting.baseline,greeting.alternative,payment.baseline,payment.alternative])
    await query(`INSERT INTO public."AttentionConversation"(id,channel,"metaManaged",phone) SELECT conv,'whatsapp',true,'+'||recipient FROM learning_sample`)
    await query(`INSERT INTO public."AttentionMetaBinding"("conversationId","contactId","phoneNumberId","wabaId")
      SELECT conv,recipient,a.phone_number_id,a.waba_id FROM learning_sample,movil_collections_live.scope a WHERE a.scope_ref=$1`,[scope[0]])
    await query(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",text,direction,"sentAt","metaWamid","metaPhoneNumberId")
      SELECT incoming,conv,'meta:'||inbound_wamid,CASE WHEN is_payment THEN 'Como puedo pagar' ELSE 'Hola' END,'inbound',stamp-interval '2 seconds',inbound_wamid,a.phone_number_id
      FROM learning_sample,movil_collections_live.scope a WHERE a.scope_ref=$1`,[scope[0]])
    await query(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",text,direction,author,"sentAt","metaWamid","metaPhoneNumberId","deliveryStatus")
      SELECT outgoing,conv,'meta:'||outbound_wamid,rendered,'outbound','Sara · MOVIL AI',stamp,outbound_wamid,a.phone_number_id,
        CASE WHEN n=60 THEN 'accepted' ELSE 'delivered' END
      FROM learning_sample,movil_collections_live.scope a WHERE a.scope_ref=$1`,[scope[0]])
    await query(`INSERT INTO public."AttentionMetaOutbox"(id,"conversationId","messageId","actorKey","authorName",status,wamid,"acceptedAt","phoneNumberId","wabaId","contactId",text)
      SELECT outbox,conv,outgoing,'SYSTEM_MOVIL','Sara · MOVIL AI',CASE WHEN n=60 THEN 'accepted' ELSE 'delivered' END,outbound_wamid,
        stamp+interval '1 second',a.phone_number_id,a.waba_id,recipient,rendered FROM learning_sample,movil_collections_live.scope a WHERE a.scope_ref=$1`,[scope[0]])
    await query(`INSERT INTO movil_collections_live.turn(inbound_id,conversation_id,scope_ref,owner_revision,proof_digest,claim_ref,action_digest,action_kind,expected_version,outbox_id,created_at)
      SELECT incoming,conv,$1,$2,$3,'LEARNING-LAB-'||n,$3,CASE WHEN is_payment THEN 'payment-help' ELSE 'greeting' END,1,outbox,stamp FROM learning_sample`,scope)
    // Known outcomes, wrong source, intervening agent, late reply, ambiguity and silence use only fictitious data.
    await query(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",text,direction,"sentAt","metaWamid","metaPhoneNumberId","replyToWamid")
      SELECT gen_random_uuid(),conv,CASE WHEN n=56 THEN 'invalid-origin' ELSE 'meta:wamid.lab-next.'||n END,
        CASE WHEN n<=14 THEN 'No entiendo' WHEN n BETWEEN 41 AND 52 THEN 'Como puedo pagar' WHEN n=59 THEN 'Lo pensaré' ELSE 'Gracias' END,
        'inbound',stamp+CASE WHEN n=57 THEN interval '31 minutes' ELSE interval '30 seconds' END,'wamid.lab-next.'||n,a.phone_number_id,
        CASE WHEN n=54 THEN 'wamid.other' ELSE outbound_wamid END
      FROM learning_sample,movil_collections_live.scope a WHERE a.scope_ref=$1 AND n<>58`,[scope[0]])
    await query(`INSERT INTO public."AttentionMessage"(id,"conversationId",text,direction,"sentAt",author)
      SELECT gen_random_uuid(),conv,'Atención humana','outbound',stamp+interval '15 seconds','Asesor de prueba' FROM learning_sample WHERE n=55`)
    await checkResults({db,query,scope,mode,greeting,row})
  } finally {await db.query('ROLLBACK TO learning_fixture')}
}

async function checkResults({db,query,scope,mode,greeting,row}) {
  const copy=async(inbound,outbox=null,text=greeting.baseline,kind='greeting')=>
    (await query('SELECT movil_collections_live.sara_learning_copy($1,$2,$3,$4,$5,$6,$7) AS value',[...scope,inbound,outbox,kind,text]))[0].value
  const refresh=async()=>(await query('SELECT movil_collections_live.refresh_sara_learning($1,$2,$3) AS done',scope))[0].done
  const admit=()=>query('SELECT * FROM movil_collections_live.resident_admit($1)',[scope[0]])
  const all=()=>query('SELECT * FROM movil_collections_learning.daily_snapshot ORDER BY topic')
  const sample=async n=>(await query('SELECT * FROM learning_sample WHERE n=$1',[n]))[0]
  assert.equal(await refresh(),false)
  await mode('copy-v1')
  assert.equal(await copy(row(10)),greeting.baseline)
  const scopeCounts=()=>query('SELECT (SELECT count(*) FROM public."Credito") AS credits,(SELECT count(*) FROM public."CreditoAbono") AS payments,(SELECT count(*) FROM public."AttentionMetaOutbox") AS messages')
  const before=await scopeCounts()
  await mode('refresh-v1')
  const mature=(await query("SELECT localtime_value >= '00:30'::time AS value FROM (SELECT (statement_timestamp() AT TIME ZONE 'America/Bogota')::time AS localtime_value) t"))[0].value
  if(!mature) {
    // Keep the real clock gate assertable and exercise the entire algorithm even just after midnight.
    assert.equal(await refresh(),false)
    const sig='movil_collections_live.refresh_sara_learning(text,text,text)'
    const [f]=await query("SELECT pg_get_functiondef($1::regprocedure) AS ddl",[sig])
    await db.query(f.ddl.replace("statement_timestamp()<cutoff+interval '30 minutes'","false"))
  }
  assert.equal((await admit()).length,1)
  assert.equal(await refresh(),false)
  assert.equal((await admit()).length,1)
  const snapshot=await all()
  assert.equal(snapshot.length,5)
  const counts=topic=>{
    const item=snapshot.find(v=>v.topic===topic)
    return [item.baseline_positive,item.baseline_negative,item.baseline_neutral,item.alternative_positive,item.alternative_negative,item.alternative_neutral,item.weight]
  }
  assert.deepEqual(counts('greeting'),[1,14,6,14,0,0,80])
  assert.deepEqual(counts('payment-methods'),[12,0,0,0,12,0,0])
  assert.deepEqual(counts('extension-info'),[0,0,0,0,0,0,20])
  assert.deepEqual(await scopeCounts(),before)
  for(const item of snapshot) assert.deepEqual(Object.keys(item).sort(),['algorithm','alternative_negative','alternative_neutral','alternative_positive','baseline_negative','baseline_neutral','baseline_positive','created_at','day','owner_revision','scope_ref','topic','weight'].sort())
  for(const command of ['UPDATE movil_collections_learning.daily_snapshot SET weight=80','DELETE FROM movil_collections_learning.daily_snapshot','TRUNCATE movil_collections_learning.daily_snapshot']) {
    await db.query('SAVEPOINT forbidden_learning')
    await assert.rejects(db.query(command),/immutable/i)
    await db.query('ROLLBACK TO forbidden_learning')
  }
  await mode('copy-v1')
  const same=await sample(15),other=await sample(16)
  assert.equal(await copy(same.incoming,same.outbox),greeting.alternative)
  assert.equal(await copy(same.incoming,other.outbox),greeting.baseline)
  assert.equal(await copy(same.incoming,null,'Importe oficial','balance'),'Importe oficial')
  const votes=async()=>query("SELECT movil_collections_live.sara_learning_copy($1,$2,$3,incoming,NULL,'greeting',$4) AS body FROM learning_sample ORDER BY n",[...scope,greeting.baseline])
  const outputs=await votes()
  assert.deepEqual(await votes(),outputs)
  assert.deepEqual(new Set(outputs.map(v=>v.body)),new Set([greeting.baseline,greeting.alternative]))
  await exerciseReservation({db,query,scope,mode,row})
  await mode('')
  assert.equal(await copy(same.incoming,same.outbox),greeting.baseline)
}

async function exerciseReservation({db,query,scope,mode,row}) {
  await query('DELETE FROM movil_collections_live.turn WHERE inbound_id=$1',[row(10)])
  await query(`UPDATE public."AttentionMessage" SET text='Hola',"sentAt"=clock_timestamp() WHERE id=$1`,[row(10)])
  await query(`UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1) WHERE id=$2`,[row(10),row(11)])
  await mode('')
  const candidate=async()=>(await query('SELECT * FROM movil_collections_live.candidate($1,$2,$3,$4)',[...scope,row(10)]))[0]
  const old=await candidate()
  assert.equal(old.action_kind,'greeting')
  await mode('copy-v1')
  const active=await candidate()
  assert.equal(active.action_kind,old.action_kind)
  const reserve=async text=>query("SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,'LAB-LEARNING-CLAIM',$6,'greeting',$7)",[...scope,row(10),active.conversation_version,'c'.repeat(64),text])
  assert.deepEqual(await reserve('Texto fuera de catálogo'),[])
  const [turn]=await reserve(active.reply_text)
  assert.equal(turn.result,'reserved')
  const [stored]=await query('SELECT reply_text FROM movil_collections_live.candidate($1,$2,$3,$4,$5)',[...scope,row(10),turn.outbox_id])
  assert.equal(stored.reply_text,active.reply_text)
  assert.equal((await query('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...scope,turn.outbox_id,turn.lease_token]))[0].ok,true)
}
