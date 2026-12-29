import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {createJiti} from 'jiti'
import {createAudioLabDatabase,createAudioLabFixture} from './voice-collections-fixture.mjs'
import {installSaraDocumentContext} from '../scripts/movil-ai-mfin/sara-document-context.mjs'
import {installSaraHistoricalCreditRead} from '../scripts/movil-ai-mfin/sara-natural-conversation.mjs'
import {installSaraBirthyearAuth,activateSaraBirthyearAuth,verifySaraBirthyearAuth} from '../scripts/movil-ai-mfin/sara-birthyear-auth.mjs'

const jiti=createJiti(import.meta.url,{alias:{'@':fileURLToPath(new URL('..',import.meta.url))}})
const {createVerifiedHolderCreditSource}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context.ts')
const {officialCreditPlanPorts}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context-native.ts')
const {collectionsAccountSummary}=await jiti.import('../lib/integraciones/movil-ai/collections-live/account-summary.ts')
const owner={scopeRef:'MCOL-S-'+'1'.repeat(32),ownerRevision:'OWNER-REV-0001',proofDigest:'a'.repeat(64)}
const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
const line='1162059967000416',waba='2148284059050848'
const texts={
  offer:'Para ayudarte con esa consulta desde este WhatsApp, podemos validar tu identidad. Pulsa VALIDAR IDENTIDAD para continuar.',
  'ask-year':'Escribe tu año de nacimiento con cuatro dígitos para continuar.',
  retry:'No pude validar tu acceso. Revisa el año e inténtalo nuevamente.',
  blocked:'No pude validar tu acceso. Puedes consultar la información en https://finserpay.com/clientes.'
}

test('birth year challenge isolates chats, caps real concurrent guesses, rejects replay and expires without granting financial operations',async t=>{
  const db=await createAudioLabDatabase()
  const q=async(sql,params=[],port=db)=>(await port.query(sql,params)).rows
  let creditId=0,contactId=0
  const contact=()=>`57300007${String(++contactId).padStart(4,'0')}`
  const nextDocument=()=>`900700${String(++creditId).padStart(3,'0')}`
  const mode=port=>q("SELECT set_config('finser.sara_birthyear_mode','v1',false)",[],port)
  const count=async()=>Number((await q('SELECT count(*)::int AS n FROM movil_collections_identity.birth_event WHERE counted'))[0].n)
  const grants=async()=>Number((await q('SELECT count(*)::int AS n FROM movil_collections_identity.additional_whatsapp'))[0].n)
  const sessions=async()=>Number((await q('SELECT count(*)::int AS n FROM movil_collections_identity.birth_session'))[0].n)
  const addCredit=async({document=nextDocument(),birth='1980-01-01',state='ACTIVO',historical=false}={})=>{
    const id=creditId+100
    const main=contact(),due=new Date(Date.now()+14*86400000).toISOString().slice(0,10)
    await q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
      "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza","equalityService","contratoSnapshot")
      VALUES($1,$2,$3,300000,100000,3,'QUINCENAL',$4,$4,$5,$6,'CC',$7,240000,45000,15000,$8,$9::jsonb)`,
      [id,'LAB-BIRTH-'+id,state,due,main.slice(2),document,birth,historical?'IMPORTACION_MASIVA':null,historical?JSON.stringify({origen:{tipo:'IMPORTACION_MASIVA'}}):null])
    return {id,document,main}
  }
  const chat=async(recipient=contact())=>{
    const id=randomUUID()
    await q(`INSERT INTO public."AttentionConversation"(id,channel,"metaManaged",phone,status,mode,version) VALUES($1,'whatsapp',true,$2,'pending','ai',1)`,[id,'+'+recipient])
    await q('INSERT INTO public."AttentionMetaBinding" VALUES($1,$2,$3,$4)',[id,line,waba,recipient])
    const input=async(text,reply=null)=>{
      const inbound=randomUUID(),wamid='wamid.'+inbound
      await q(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,"metaPhoneNumberId","metaWamid",text,"sentAt","replyToWamid")
        VALUES($1,$2,'meta:'||$3,'inbound',$4,$3,$5,clock_timestamp(),$6)`,[inbound,id,wamid,line,text,reply])
      await q(`UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1),version=version+1 WHERE id=$2`,[inbound,id])
      return inbound
    }
    return {id,recipient,input}
  }
  const advance=async(inbound,port=db)=>{
    await port.query('SET ROLE movil_collections_live_worker')
    try{return (await q('SELECT action FROM movil_collections_live.advance_birth_challenge($1,$2,$3,$4::uuid)',[...args,inbound],port))[0]?.action??'none'}
    finally{await port.query('RESET ROLE')}
  }
  const candidate=async inbound=>(await q('SELECT * FROM movil_collections_live.candidate($1,$2,$3,$4)',[...args,inbound]))[0]
  const bundle=async inbound=>{
    await db.query('SET ROLE movil_collections_identity_reader')
    try{
      const [result]=await q('SELECT movil_collections_identity.read_bundle($1,$2,$3,$4) AS bundle,movil_collections_identity.source_digest($1,$2,$3,$4) AS digest',[...args,inbound])
      return result.bundle?{...result.bundle,nativeDigest:result.digest}:null
    }finally{await db.query('RESET ROLE')}
  }
  const deliver=async(inbound,{expected,kind,digest=null}={})=>{
    const row=await candidate(inbound)
    assert.ok(row,'native candidate expected')
    const reply=expected??row.reply_text
    if(kind)assert.equal(row.action_kind,kind)
    if(!digest)assert.equal(row.reply_text,reply)
    const [out]=await q('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',[...args,inbound,row.conversation_version,'BIRTH-'+inbound,'e'.repeat(64),row.action_kind,reply,digest,null])
    assert.equal(out?.result,'reserved')
    assert.equal((await q('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...args,out.outbox_id,out.lease_token]))[0].ok,true)
    const wamid='wamid.delivery.'+inbound
    assert.equal((await q('SELECT movil_collections_live.finish_send($1,$2,$3,$4,$5,$6,false) AS state',[...args,out.outbox_id,out.lease_token,wamid]))[0].state,'accepted')
    const [sent]=await q(`UPDATE public."AttentionMetaOutbox" SET status='delivered' WHERE id=$1 RETURNING "messageId" AS id`,[out.outbox_id])
    await q(`UPDATE public."AttentionMessage" SET "deliveryStatus"='delivered' WHERE id=$1`,[sent.id])
    return wamid
  }
  const offer=async(c,document)=>{
    await deliver(await c.input('Quiero saber mi saldo'),{kind:'request-document'})
    const inbound=await c.input(document)
    assert.equal(await advance(inbound),'offer')
    assert.equal(await bundle(inbound),null)
    return deliver(inbound,{kind:'clarification',expected:texts.offer})
  }
  const prompt=async(c,offerWamid)=>{
    const inbound=await c.input('VALIDAR IDENTIDAD',offerWamid)
    assert.equal(await advance(inbound),'ask-year')
    return deliver(inbound,{kind:'clarification',expected:texts['ask-year']})
  }
  const challenge=async(c,document)=>prompt(c,await offer(c,document))
  const guesses=async(inbounds)=>{
    if(db.fork){
      const clients=await Promise.all(inbounds.map(()=>db.fork()))
      try{await Promise.all(clients.map(mode));return await Promise.all(inbounds.map((inbound,index)=>advance(inbound,clients[index])))}
      finally{await Promise.all(clients.map(client=>client.close()))}
    }
    const result=[]
    for(const inbound of inbounds)result.push(await advance(inbound))
    return result
  }
  const holder=async inbound=>{
    const source=createVerifiedHolderCreditSource({enabled:true,birthyearEnabled:true,reader:{read:()=>bundle(inbound)},canonical:officialCreditPlanPorts,referenceKey:Buffer.alloc(32,8)})
    return source.read(owner,inbound,'BIRTH-HOLDER-0001')
  }

  try{
    await db.exec('ALTER TABLE public."Credito" ADD COLUMN "equalityService" text, ADD COLUMN "contratoSnapshot" jsonb, ADD COLUMN "clienteFechaNacimiento" timestamp')
    await installSaraDocumentContext(db)
    await installSaraHistoricalCreditRead(db)
    await installSaraBirthyearAuth(db)
    await verifySaraBirthyearAuth(db,{access:'dormant'})
    await activateSaraBirthyearAuth(db)
    await verifySaraBirthyearAuth(db,{access:'active'})
    await mode(db)
    const beforeGrants=await grants()

    // Principal path still works with its ordinary native entitlement and
    // document context; it does not consume the alternate challenge budget.
    const primary=await addCredit(),primaryChat=await chat(primary.main)
    await deliver(await primaryChat.input('Quiero mi recibo'),{kind:'request-document'})
    const primaryDoc=await primaryChat.input(primary.document)
    assert.equal(await advance(primaryDoc),'none')
    assert.equal((await bundle(primaryDoc)).intent,'receipt')
    assert.equal(await count(),0)

    // An existing document and an invented one follow the same public flow,
    // even when the supplied years fail. Neither produces private data.
    const known=await addCredit(),knownChat=await chat(),unknownChat=await chat()
    const knownYear=await knownChat.input('1979',await challenge(knownChat,known.document))
    const unknownYear=await unknownChat.input('1979',await challenge(unknownChat,'999000001'))
    assert.deepEqual(await guesses([knownYear,unknownYear]),['retry','retry'])
    assert.equal(await bundle(knownYear),null)
    assert.equal(await bundle(unknownYear),null)
    const beforeReplay=await count()
    assert.deepEqual(await guesses([knownYear,knownYear]),['retry','retry'])
    assert.equal(await count(),beforeReplay,'replayed inbound must not consume another attempt')
    for(const inbound of [knownYear,unknownYear])assert.equal((await candidate(inbound)).reply_text,texts.retry)

    // Clicking another chat's legitimate delivered prompt is not possession
    // of this chat's challenge, despite using the exact button title.
    const target=await addCredit(),a=await chat(),b=await chat()
    const offerA=await offer(a,target.document)
    await offer(b,target.document)
    const crossed=await b.input('VALIDAR IDENTIDAD',offerA)
    const crossResult=await advance(crossed)
    assert.ok(!['ask-year','verified'].includes(crossResult))
    assert.equal(await bundle(crossed),null)
    const c=await chat(),d=await chat(),promptC=await challenge(c,target.document)
    await challenge(d,target.document)
    const crossedYear=await d.input('1980',promptC)
    assert.notEqual(await advance(crossedYear),'verified')
    assert.equal(await bundle(crossedYear),null)

    const beforeMalformed=await sessions()
    for(const invalid of ['01980','1980.0','+1980','１９８０','1980 1981']){
      const malformed=await addCredit(),invalidChat=await chat(),invalidPrompt=await challenge(invalidChat,malformed.document)
      const inbound=await invalidChat.input(invalid,invalidPrompt)
      assert.notEqual(await advance(inbound),'verified')
      assert.equal(await bundle(inbound),null)
    }
    for(const [birth,year] of [['0001-01-01','0001'],['2999-01-01','2999'],[null,'1980']]){
      const malformed=await addCredit({birth}),invalidChat=await chat(),invalidPrompt=await challenge(invalidChat,malformed.document)
      const inbound=await invalidChat.input(year,invalidPrompt)
      assert.notEqual(await advance(inbound),'verified')
      assert.equal(await bundle(inbound),null)
    }
    assert.equal(await sessions(),beforeMalformed)

    const expiredCredit=await addCredit(),expiredChat=await chat()
    await deliver(await expiredChat.input('Quiero saber mi saldo'),{kind:'request-document'})
    const expiredDoc=await expiredChat.input(expiredCredit.document)
    assert.equal(await advance(expiredDoc),'offer')
    const pending=await candidate(expiredDoc)
    const [pendingOut]=await q('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9)',[...args,expiredDoc,pending.conversation_version,'BIRTH-EXPIRED-'+expiredDoc,'e'.repeat(64),pending.action_kind,pending.reply_text])
    assert.equal(pendingOut.result,'reserved')
    await q(`UPDATE movil_collections_identity.birth_challenge SET created_at=clock_timestamp()-interval '2 minutes',expires_at=clock_timestamp()-interval '1 minute' WHERE source_inbound_id=$1`,[expiredDoc])
    assert.equal((await q('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...args,pendingOut.outbox_id,pendingOut.lease_token]))[0].ok,false)

    // Four distinct phones attack one document in parallel. Each finishes
    // the challenge before the race, so only the shared ledger can enforce
    // the cap. PGlite exercises the sequence; real PG uses db.fork().
    const victim=await addCredit(),parallel=[]
    for(let n=0;n<4;n++){
      const c=await chat(),wamid=await challenge(c,victim.document)
      parallel.push(await c.input('1979',wamid))
    }
    const beforeDocRace=await count()
    const outcomes=await guesses(parallel)
    assert.equal(outcomes.filter(result=>result==='retry').length,2)
    assert.equal(outcomes.filter(result=>result==='blocked').length,2)
    assert.equal(await count()-beforeDocRace,3,'one shared document budget under concurrent attempts')
    for(const inbound of parallel)assert.equal(await bundle(inbound),null)

    // A single chat cycles documents. It must never obtain a new phone
    // budget merely by restarting the conversation or changing document.
    const phoneChat=await chat(),beforePhone=await count()
    for(let n=0;n<3;n++){
      if(n>0)await deliver(await phoneChat.input('Cambiar cédula'),{kind:'request-document'})
      const credit=await addCredit(),wamid=await challenge(phoneChat,credit.document)
      const inbound=await phoneChat.input('1979',wamid)
      const outcome=await advance(inbound)
      assert.equal(outcome,n<2?'retry':'blocked')
      assert.equal(await bundle(inbound),null)
      await deliver(inbound,{expected:texts[outcome],kind:'clarification'})
    }
    assert.equal(await count()-beforePhone,3)
    const afterPhone=await count()
    const fourth=await addCredit()
    await deliver(await phoneChat.input('Cambiar cédula'),{kind:'request-document'})
    await deliver(await phoneChat.input('Quiero saber mi saldo'),{kind:'request-document'})
    const fourthDoc=await phoneChat.input(fourth.document)
    const fourthStage=await advance(fourthDoc)
    if(fourthStage==='offer'){
      const fourthPrompt=await prompt(phoneChat,await deliver(fourthDoc,{kind:'clarification',expected:texts.offer}))
      const inbound=await phoneChat.input('1980',fourthPrompt)
      assert.equal(await advance(inbound),'blocked')
      assert.equal(await bundle(inbound),null)
    }else assert.equal(fourthStage,'blocked')
    assert.equal(await count(),afterPhone,'changing document must not reset phone budget')

    // Correct year for a committed historical credit uses its official
    // payment plan. It never creates a permanent WhatsApp grant.
    const historic=await addCredit({state:'GENERADO',historical:true}),verifiedChat=await chat()
    const verified=await verifiedChat.input('1980',await challenge(verifiedChat,historic.document))
    const beforeSessions=await sessions()
    assert.equal(await advance(verified),'verified')
    const first=await bundle(verified)
    assert.match(first.holderYearSessionRef,/^[a-f0-9-]{36}$/i)
    assert.equal(first.credits.length,1)
    assert.equal(first.credits[0].id,historic.id)
    assert.equal(first.credits[0].historicalImport,true)
    assert.doesNotMatch(JSON.stringify(first),/1980-01-01|clienteFechaNacimiento|900700\d{3}|57300007\d{4}/)
    assert.equal(await sessions(),beforeSessions+1)
    assert.equal(await advance(verified),'verified')
    assert.equal(await sessions(),beforeSessions+1,'verified inbound replay must not extend or duplicate the session')
    const ready=await holder(verified)
    assert.equal(ready.status,'ready')
    assert.equal(ready.contactAccess,'session')
    assert.equal(ready.canExtend,false)
    assert.equal(ready.context.existingPaymentAutomation.active,false)
    assert.equal(ready.context.source.creditos[0].saldoPendiente,300000)
    const summary=collectionsAccountSummary(ready.context.source.creditos,ready.contactAccess,ready.supportTopic)
    await deliver(verified,{kind:'balance',expected:summary,digest:first.nativeDigest})
    for(const text of ['Quiero mi recibo','Necesito paz y salvo','Quiero una prórroga','Está bloqueado mi equipo']){
      const inbound=await verifiedChat.input(text)
      assert.equal(await bundle(inbound),null,'year session cannot authorize protected operations')
      const row=await candidate(inbound)
      if(row&&row.action_kind!=='balance'&&row.action_kind!=='document')await deliver(inbound)
    }
    assert.equal(await grants(),beforeGrants)
    const again=await verifiedChat.input('Quiero saber mi saldo')
    assert.equal((await bundle(again)).holderYearSessionRef,first.holderYearSessionRef,'informational session may be reused')
    await q('UPDATE public."Credito" SET "clienteFechaNacimiento"=$2 WHERE id=$1',[historic.id,'1981-01-01'])
    assert.equal(await bundle(again),null,'current holder binding must be rechecked')
    await q('UPDATE public."Credito" SET "clienteFechaNacimiento"=$2 WHERE id=$1',[historic.id,'1980-01-01'])
    await q(`UPDATE movil_collections_identity.birth_session SET expires_at=clock_timestamp()-interval '1 millisecond' WHERE session_ref=$1`,[first.holderYearSessionRef])
    assert.equal(await bundle(again),null,'expiration must be rechecked before reserve or dispatch')
    assert.equal(await grants(),beforeGrants)
    t.diagnostic(db.fork?'Independent PostgreSQL TLS sessions exercised concurrently.':'Sequential compatible fixture, concurrent PG run performed separately.')
  }finally{await db.close()}
})

test('active birth year migration preserves deployed voice retry, Dapta and exact worker permissions',async()=>{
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
  try{
    await transaction(()=>release.activateVoiceCollectionsAccessInTransaction(db,fixture.approval))
    await q("SELECT set_config('finser.sofia_commercial_mode','v1',false)")
    const [fallback]=await q('SELECT * FROM movil_collections_live.candidate($1,$2,$3,$4)',[...args,fixture.inboundId])
    assert.match(fallback.reply_text,/Recibí tu audio, pero no lo pude entender/)
    const [reserved]=await q('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9)',[...args,fixture.inboundId,fallback.conversation_version,'BIRTH-VOICE-FALLBACK','d'.repeat(64),fallback.action_kind,fallback.reply_text])
    assert.equal(reserved.result,'reserved')
    assert.equal((await q('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...args,reserved.outbox_id,reserved.lease_token]))[0].ok,true)
    assert.equal((await q('SELECT movil_collections_live.finish_send($1,$2,$3,$4,$5,$6,false) AS state',[...args,reserved.outbox_id,reserved.lease_token,'wamid.birthyear-lab-fallback']))[0].state,'accepted')
    const [reply]=await q(`UPDATE public."AttentionMetaOutbox" SET status='read',"deliveryAt"=clock_timestamp() WHERE id=$1 RETURNING "messageId" AS id`,[reserved.outbox_id])
    await q(`UPDATE public."AttentionMessage" SET "deliveryStatus"='read' WHERE id=$1`,[reply.id])
    const targetId=randomUUID(),wamid='wamid.'+targetId
    await q(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt","metaWamid","metaPhoneNumberId",attachment)
      VALUES($1,$2,'meta:'||$3,'inbound','',clock_timestamp(),$3,$4,$5::jsonb)`,[targetId,fixture.conversationId,wamid,line,
      JSON.stringify({kind:'audio',mediaId:'123456789002',mimeType:'audio/ogg',sha256:'c'.repeat(64)})])
    await q(`UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1),version=version+1 WHERE id=$2`,[targetId,fixture.conversationId])
    // PostgreSQL stores microseconds while the owner config uses ISO millis.
    // Ensure the synthetic approval is genuinely after the target inbound.
    await q('SELECT pg_sleep(0.02)')
    const [time]=await q('SELECT clock_timestamp() AS now')
    const approvedAt=new Date(time.now).toISOString()
    const retryConfig={...fixture.approval,markerId:fixture.markerId,previousAudioId:fixture.inboundId,previousReplyId:reply.id,targetId,approvedAt,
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
    await retry.verifyRetrySchema(db)
    await economic.verifySaraDaptaModel(db,{access:'active'})
    await commercial.verifySofiaDaptaContinuity(db)
    await release.verifyVoiceResidentBoundary(db,true,true)
    await release.verifyVoiceOwnerRetryBoundary(db)
    const before=await workerExec()
    await transaction(()=>installSaraBirthyearAuth(db))
    await verifySaraBirthyearAuth(db,{access:'dormant'})
    assert.deepEqual(await workerExec(),before)
    await release.verifyVoiceOwnerRetryBoundary(db)
    await transaction(()=>activateSaraBirthyearAuth(db))
    await verifySaraBirthyearAuth(db,{access:'active'})
    await retry.verifyRetrySchema(db)
    await economic.verifySaraDaptaModel(db,{access:'active'})
    await commercial.verifySofiaDaptaContinuity(db)
    await release.verifyVoiceResidentBoundary(db,true,true)
    await release.verifyVoiceOwnerRetryBoundary(db)
    const active=await workerExec()
    assert.deepEqual(active.filter(row=>!before.some(old=>old.signature===row.signature)),[
      {signature:'movil_collections_live.advance_birth_challenge(text,text,text,uuid)'}
    ])
    assert.deepEqual(active.filter(row=>before.some(old=>old.signature===row.signature)),before)
  }finally{await db.close()}
})
