import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {createJiti} from 'jiti'
import {createAudioLabFixture} from './voice-collections-fixture.mjs'
import {installSaraHistoricalCreditRead} from '../scripts/movil-ai-mfin/sara-natural-conversation.mjs'
import {installSaraBirthyearAuth,activateSaraBirthyearAuth,verifySaraBirthyearAuth} from '../scripts/movil-ai-mfin/sara-birthyear-auth.mjs'
import {installSaraPayoffContext} from '../scripts/movil-ai-mfin/sara-payoff-context.mjs'

const jiti=createJiti(import.meta.url,{alias:{'@':fileURLToPath(new URL('..',import.meta.url))}})
const {createVerifiedHolderCreditSource}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context.ts')
const {officialCreditPlanPorts}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context-native.ts')
const {collectionsAccountSummary}=await jiti.import('../lib/integraciones/movil-ai/collections-live/account-summary.ts')
const {saraDaptaCandidate}=await jiti.import('../lib/integraciones/movil-ai/collections-live/sara-dapta-model.ts')
const owner={scopeRef:'MCOL-S-'+'1'.repeat(32),ownerRevision:'OWNER-REV-0001',proofDigest:'a'.repeat(64)}
const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
const line='1162059967000416',waba='2148284059050848'
const texts={
  first:'Claro, te ayudo a revisar el valor para cancelar la deuda. Compárteme el número de cédula del titular del crédito.',
  imei:'Gracias por compartir el IMEI. Para revisar la liquidación necesito la cédula del titular.',
  second:'Recibí el segundo IMEI. Con la cédula del titular revisamos los créditos y el valor para liquidarlos.',
  pending:'Con gusto, te ayudo a encontrar la solución. Estoy pendiente de la cédula del titular para revisar la liquidación.',
  offer:'Para ayudarte con esa consulta desde este WhatsApp, podemos validar tu identidad. Pulsa VALIDAR IDENTIDAD para continuar.',
  year:'Escribe tu año de nacimiento con cuatro dígitos para continuar.'
}

test('payoff conversation with two synthetic IMEIs preserves deployed controls and reaches only a verified official account',async()=>{
  const fixture=await createAudioLabFixture({dormantModel:true,sha256:''})
  const db=fixture.db
  const q=async(sql,params=[])=>(await db.query(sql,params)).rows
  const transaction=async fn=>{
    await db.query('BEGIN')
    try{await fn();await db.query('COMMIT')}
    catch(error){await db.query('ROLLBACK');throw error}
  }
  const release=await import('../scripts/movil-ai-mfin/install-collections-live.mjs')
  const retry=await import('../scripts/movil-ai-mfin/voice-owner-retry.mjs')
  const economic=await import('../scripts/movil-ai-mfin/sara-economic-model.mjs')
  const commercial=await import('../scripts/movil-ai-mfin/sara-commercial-routing.mjs')
  const workerExec=async()=>q(`SELECT p.oid::regprocedure::text AS signature
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE p.prosecdef AND n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname<>'information_schema'
      AND has_schema_privilege('movil_collections_live_worker',n.oid,'USAGE')
      AND has_function_privilege('movil_collections_live_worker',p.oid,'EXECUTE') ORDER BY 1`)
  const candidate=async id=>(await q('SELECT * FROM movil_collections_live.candidate($1,$2,$3,$4)',[...args,id]))[0]
  const advance=async id=>{
    await db.query('SET ROLE movil_collections_live_worker')
    try{return (await q('SELECT action FROM movil_collections_live.advance_birth_challenge($1,$2,$3,$4::uuid)',[...args,id]))[0]?.action??'none'}
    finally{await db.query('RESET ROLE')}
  }
  const bundle=async id=>{
    await db.query('SET ROLE movil_collections_identity_reader')
    try{
      const [result]=await q('SELECT movil_collections_identity.read_bundle($1,$2,$3,$4) AS bundle,movil_collections_identity.source_digest($1,$2,$3,$4) AS digest',[...args,id])
      return result.bundle?{...result.bundle,nativeDigest:result.digest}:null
    }finally{await db.query('RESET ROLE')}
  }
  const send=async(id,kind,reply,digest=null)=>{
    const row=await candidate(id)
    assert.ok(row)
    assert.equal(row.action_kind,kind)
    if(!digest)assert.equal(row.reply_text,reply)
    assert.equal(saraDaptaCandidate(row),false)
    const descriptor='clarification'
    const admitted=await q('SELECT * FROM movil_collections_live.sara_dapta_admit($1,$2,$3,$4,$5,$6,$7::bigint)',[...args,id,row.conversation_version,descriptor,30])
    assert.deepEqual(admitted,[])
    const [out]=await q('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',[...args,id,row.conversation_version,'PAYOFF-'+id,'e'.repeat(64),kind,reply,digest,null])
    assert.equal(out?.result,'reserved')
    assert.equal((await q('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...args,out.outbox_id,out.lease_token]))[0].ok,true)
    const wamid='wamid.payoff.'+id
    assert.equal((await q('SELECT movil_collections_live.finish_send($1,$2,$3,$4,$5,$6,false) AS state',[...args,out.outbox_id,out.lease_token,wamid]))[0].state,'accepted')
    const [record]=await q(`UPDATE public."AttentionMetaOutbox" SET status='delivered',"deliveryAt"=clock_timestamp() WHERE id=$1 RETURNING "messageId" AS id`,[out.outbox_id])
    await q(`UPDATE public."AttentionMessage" SET "deliveryStatus"='delivered' WHERE id=$1`,[record.id])
    return wamid
  }
  try{
    await transaction(()=>release.activateVoiceCollectionsAccessInTransaction(db,fixture.approval))
    await q("SELECT set_config('finser.sofia_commercial_mode','v1',false)")
    const fallback=await candidate(fixture.inboundId)
    assert.match(fallback.reply_text,/Recibí tu audio, pero no lo pude entender/)
    const [out]=await q('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9)',[...args,fixture.inboundId,fallback.conversation_version,'PAYOFF-VOICE-FALLBACK','d'.repeat(64),fallback.action_kind,fallback.reply_text])
    assert.equal(out.result,'reserved')
    assert.equal((await q('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...args,out.outbox_id,out.lease_token]))[0].ok,true)
    assert.equal((await q('SELECT movil_collections_live.finish_send($1,$2,$3,$4,$5,$6,false) AS state',[...args,out.outbox_id,out.lease_token,'wamid.payoff.voice.lab']))[0].state,'accepted')
    const [voiceReply]=await q(`UPDATE public."AttentionMetaOutbox" SET status='read',"deliveryAt"=clock_timestamp() WHERE id=$1 RETURNING "messageId" AS id`,[out.outbox_id])
    await q(`UPDATE public."AttentionMessage" SET "deliveryStatus"='read' WHERE id=$1`,[voiceReply.id])
    const targetId=randomUUID(),targetWamid='wamid.'+targetId
    await q(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt","metaWamid","metaPhoneNumberId",attachment)
      VALUES($1,$2,'meta:'||$3,'inbound','',clock_timestamp(),$3,$4,$5::jsonb)`,[targetId,fixture.conversationId,targetWamid,line,
      JSON.stringify({kind:'audio',mediaId:'123456789002',mimeType:'audio/ogg',sha256:'c'.repeat(64)})])
    await q(`UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1),version=version+1 WHERE id=$2`,[targetId,fixture.conversationId])
    await q('SELECT pg_sleep(0.02)')
    const approvedAt=new Date((await q('SELECT clock_timestamp() AS now'))[0].now).toISOString()
    const retryConfig={...fixture.approval,markerId:fixture.markerId,previousAudioId:fixture.inboundId,previousReplyId:voiceReply.id,targetId,approvedAt,
      retryExpiresAt:new Date(Date.parse(approvedAt)+600000).toISOString(),approvalDigest:'a'.repeat(64)}
    await transaction(()=>retry.installOwnerRetrySchema(db,retryConfig))
    await transaction(()=>retry.activateOwnerRetry(db,retryConfig))
    await transaction(async()=>{
      await economic.installSaraDaptaModel(db)
      await commercial.installSofiaDaptaContinuity(db)
      await economic.grantSaraDaptaModelRuntime(db)
    })
    await db.exec('ALTER TABLE public."Credito" ADD COLUMN "equalityService" text, ADD COLUMN "contratoSnapshot" jsonb, ADD COLUMN "clienteFechaNacimiento" timestamp')
    await transaction(()=>installSaraHistoricalCreditRead(db))
    await transaction(()=>installSaraBirthyearAuth(db))
    await transaction(()=>activateSaraBirthyearAuth(db))
    await verifySaraBirthyearAuth(db,{access:'active'})
    await retry.verifyRetrySchema(db)
    await economic.verifySaraDaptaModel(db,{access:'active'})
    await commercial.verifySofiaDaptaContinuity(db)
    await release.verifyVoiceOwnerRetryBoundary(db)
    const permissionBefore=await workerExec()
    await transaction(()=>installSaraPayoffContext(db))
    await transaction(()=>installSaraPayoffContext(db))
    await release.verifyVoiceResidentBoundary(db,true,true)
    await release.verifyVoiceOwnerRetryBoundary(db)
    await verifySaraBirthyearAuth(db,{access:'active'})
    await retry.verifyRetrySchema(db)
    await economic.verifySaraDaptaModel(db,{access:'active'})
    await commercial.verifySofiaDaptaContinuity(db)
    assert.deepEqual(await workerExec(),permissionBefore)
    await q("SELECT set_config('finser.sara_birthyear_mode','v1',false),set_config('finser.sara_model_mode','v1',false),set_config('finser.sara_model_provider','dapta-v1',false)")
    const conversation=randomUUID(),contact='573000083001',principal='573000083002',document='900830001'
    const imeiOne='000000000000001',imeiTwo='000000000000002'
    await q(`INSERT INTO public."AttentionConversation"(id,channel,"metaManaged",phone,status,mode,version) VALUES($1,'whatsapp',true,$2,'pending','ai',1)`,[conversation,'+'+contact])
    await q('INSERT INTO public."AttentionMetaBinding" VALUES($1,$2,$3,$4)',[conversation,line,waba,contact])
    const due=new Date(Date.now()+14*86400000).toISOString().slice(0,10)
    await q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
      "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
      VALUES(950,'LAB-PAYOFF','ACTIVO',300000,100000,3,'QUINCENAL',$1,$1,$2,$3,'CC','1980-01-01',240000,45000,15000)`,[due,principal.slice(2),document])
    const input=async(text,replyTo=null)=>{
      const inbound=randomUUID(),wamid='wamid.'+inbound
      await q(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,"metaPhoneNumberId","metaWamid",text,"sentAt","replyToWamid")
        VALUES($1,$2,'meta:'||$3,'inbound',$4,$3,$5,clock_timestamp(),$6)`,[inbound,conversation,wamid,line,text,replyTo])
      await q(`UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1),version=version+1 WHERE id=$2`,[inbound,conversation])
      return inbound
    }
    const protectedCounts=async()=>q(`SELECT (SELECT count(*)::int FROM movil_collections_identity.birth_event) AS event_count,
      (SELECT count(*)::int FROM movil_collections_identity.birth_session) AS session_count,
      (SELECT count(*)::int FROM movil_collections_identity.additional_whatsapp) AS grant_count`)
    const before=await protectedCounts()
    const chain=[
      ['Entonces como podemos cancelar la deuda pendiente',texts.first],
      ['Este es el primer IMEI '+imeiOne,texts.imei],
      ['2 IMEI '+imeiTwo,texts.second],
      ['Entonces amiga me avisas que solución puedes darme',texts.pending]
    ]
    for(const [incoming,reply] of chain){
      const inbound=await input(incoming)
      assert.equal(await bundle(inbound),null)
      assert.equal(await advance(inbound),'none')
      assert.equal((await q('SELECT movil_collections_identity.sara_document_text($1) AS doc',[incoming]))[0].doc,null)
      await send(inbound,'request-document',reply)
      assert.deepEqual(await protectedCounts(),before)
    }
    const cc=await input(document)
    assert.equal(await bundle(cc),null)
    assert.equal(await advance(cc),'offer')
    const offerReply=await send(cc,'clarification',texts.offer)
    const consent=await input('VALIDAR IDENTIDAD',offerReply)
    assert.equal(await advance(consent),'ask-year')
    assert.equal(await bundle(consent),null)
    const yearReply=await send(consent,'clarification',texts.year)
    const year=await input('1980',yearReply)
    assert.equal(await advance(year),'verified')
    const native=await bundle(year)
    assert.ok(native?.holderYearSessionRef)
    assert.equal(native.credits.length,1)
    assert.equal(native.credits[0].id,950)
    assert.equal(native.supportTopic,'payoff')
    const source=createVerifiedHolderCreditSource({enabled:true,birthyearEnabled:true,reader:{read:()=>bundle(year)},canonical:officialCreditPlanPorts,referenceKey:Buffer.alloc(32,9)})
    const verified=await source.read(owner,year,'PAYOFF-HOLDER-0001')
    assert.equal(verified.status,'ready')
    assert.equal(verified.contactAccess,'session')
    assert.equal(verified.canExtend,false)
    assert.equal(verified.supportTopic,'payoff')
    assert.equal(verified.context.source.creditos[0].capitalLiquidacion,240000)
    const reply=collectionsAccountSummary(verified.context.source.creditos,verified.contactAccess,verified.supportTopic)
    assert.match(reply,/Puedes terminar de pagar tu crédito hoy con/)
    assert.doesNotMatch(reply,/LAB-PAYOFF|900830001|1980|000000000000001|000000000000002/)
    await send(year,'balance',reply,native.nativeDigest)
    assert.equal((await protectedCounts())[0].session_count,before[0].session_count+1)
    assert.equal((await protectedCounts())[0].grant_count,before[0].grant_count)
  }finally{await db.close()}
})
