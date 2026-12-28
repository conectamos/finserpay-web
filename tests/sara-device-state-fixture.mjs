import assert from 'node:assert/strict'
import {installSaraPublicInfo} from '../scripts/movil-ai-mfin/sara-public-info.mjs'
import {installSaraDeviceState} from '../scripts/movil-ai-mfin/sara-device-state.mjs'
import {installAdditionalWhatsapp} from '../scripts/movil-ai-mfin/sara-additional-whatsapp.mjs'
import {installSaraFriendlyQueries} from '../scripts/movil-ai-mfin/install-collections-live.mjs'
import {installSaraResumeAI} from '../scripts/movil-ai-mfin/sara-resume-ai.mjs'

export async function testSaraDeviceState({db,bundle,owner,row}) {
  await db.query('SAVEPOINT lab_device_query')
  try {
    await db.exec(`ALTER TABLE public."Credito" ADD COLUMN "bloqueoMora" boolean, ADD COLUMN "bloqueoRobo" boolean`)
    // Simulates deployment against the exact post-public-info schema, twice.
    await installSaraDeviceState(db)
    await installAdditionalWhatsapp(db)
    await installSaraFriendlyQueries(db)
    await installSaraResumeAI(db)
    await installSaraPublicInfo(db)
    await installSaraDeviceState(db)
    const {testSaraNaturalLanguage}=await import('./sara-natural-language-fixture.mjs')
    await testSaraNaturalLanguage({db,owner,row,bundle})
    const {testSaraQuestionTopics}=await import('./sara-question-topics-fixture.mjs')
    await testSaraQuestionTopics({db,owner,row,bundle})
    const scope=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
    const turn=[...scope,row(10)]
    const digest=async()=>(await db.query('SELECT movil_collections_identity.source_digest($1,$2,$3,$4) AS d',turn)).rows[0].d
    for(const text of ['¿Mi equipo está bloqueado?','¿Por qué me bloquearon el celular?','¿Ya desbloquearon mi teléfono?','¿Cuál es el estado del bloqueo?',
      'Consultar estado de bloqueo','¿Está bloqueado el equipo?','Mis créditos','¿Qué créditos tengo?','Consultar créditos asociados a mi cédula','¿Cuántos créditos tengo?','Mis créditos activos']){
      assert.equal((await db.query('SELECT movil_collections_live.support_intent($1) AS intent',[text])).rows[0].intent,'balance',text)
    }
    const say=async(text,document='987654321')=>{
      await db.query('UPDATE public."AttentionMessage" SET text=$1,"sentAt"=clock_timestamp() WHERE id=$2',[text,row(9)])
      await db.query('UPDATE public."AttentionMessage" SET text=$1,"sentAt"=clock_timestamp() WHERE id=$2',[document,row(10)])
      await db.query('UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1) WHERE id=$2',[row(10),row(11)])
      return bundle()
    }
    // A manually granted alternate from the baseline can ask for its balance.
    assert.ok((await say('Liquidar crédito')).alternateGrantRef)
    assert.equal(await say('¿Mi equipo está bloqueado?'),null)
    assert.equal(await say('¿Mi equipo está bloqueado?','999999999'),null)
    await db.exec(`DELETE FROM public."Credito" WHERE id IN (2,3); UPDATE public."Credito" SET "clienteTelefono"='3000000001' WHERE id=1`)
    const unknown=await say('¿Mi equipo está bloqueado?')
    assert.equal(unknown.supportTopic,'device-lock')
    assert.deepEqual(unknown.credits[0].deviceLock,{mora:null,robo:null})
    const setFlags=async(mora,robo)=>db.query('UPDATE public."Credito" SET "bloqueoMora"=$1,"bloqueoRobo"=$2 WHERE id=1',[mora,robo])
    const hashes=[]
    for(const [mora,robo] of [[true,false],[false,true],[true,true],[false,false]]) {
      await setFlags(mora,robo)
      assert.deepEqual((await bundle()).credits[0].deviceLock,{mora,robo})
      hashes.push(await digest())
    }
    assert.equal(new Set(hashes).size,4)
    const balance=await say('¿Cuál es mi saldo pendiente?')
    assert.ok(!Object.hasOwn(balance,'supportTopic') && !Object.hasOwn(balance.credits[0],'deviceLock'))
    const ownCredits=await say('¿Qué créditos tengo?')
    assert.deepEqual(ownCredits.credits.map(c=>c.id),[1])
    assert.ok(!Object.hasOwn(ownCredits,'supportTopic'))
    const receipt=await say('Quiero mi recibo')
    assert.ok(!Object.hasOwn(receipt,'supportTopic') && !Object.hasOwn(receipt.credits[0],'deviceLock'))
    await db.exec(`INSERT INTO public."Credito"(id,folio,estado,"clienteDocumento","clienteTipoDocumento","clienteTelefono","bloqueoMora","bloqueoRobo")
      SELECT n,'SYNTHETIC-DEVICE-'||n,'ACTIVO','987654321','CC','3000000001',false,true FROM generate_series(4,6) n`)
    const group=await say('Estado de mi dispositivo')
    assert.deepEqual(group.credits.map(c=>c.id),[1,4,5,6])
    assert.deepEqual(group.credits.map(c=>c.deviceLock.robo),[false,true,true,true])
    assert.doesNotMatch(JSON.stringify(group),/imei|deviceUid|remotePayload|987654321|3000000001/i)

    await db.query('DELETE FROM movil_collections_live.turn WHERE inbound_id=$1',[row(10)])
    const [reserved]=(await db.query('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
      [...turn,group.version,'LAB-DEVICE-STATUS','d'.repeat(64),'balance','Estado registrado de los equipos ficticios.',await digest()])).rows
    assert.equal(reserved.result,'reserved')
    await setFlags(true,false)
    assert.equal((await db.query('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...scope,reserved.outbox_id,reserved.lease_token])).rows[0].ok,false)
  } finally {await db.query('ROLLBACK TO lab_device_query')}
}
