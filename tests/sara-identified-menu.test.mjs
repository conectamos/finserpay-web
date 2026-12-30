import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {createJiti} from 'jiti'

// Reuse the complete, simulated FINSER schema already exercised by the
// Dapta/voice/birth-year integration. Do not register that suite a second time.
const fixtureUrl=new URL('./sara-dapta-context-integration.test.mjs',import.meta.url).href
const hooks=registerHooks({load(location,options,next){
  const loaded=next(location,options)
  if(location!==fixtureUrl)return loaded
  const source=readFileSync(new URL(location),'utf8')
  const registration="import test from 'node:test'"
  assert.equal(source.split(registration).length,2)
  return {...loaded,source:source.replace(registration,'const test=()=>undefined')+'\nexport {contextFixture}\n'}
}})
const {contextFixture}=await import(fixtureUrl)
hooks.deregister()

const jiti=createJiti(import.meta.url,{alias:{'@':fileURLToPath(new URL('..',import.meta.url))}})
const {saraMenuDocument,saraIdentifiedMenu,saraVerifiedServiceCopies,saraBirthyearOffer,saraReadSessionPrompt,saraReadDelayed}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts')
const {createVerifiedHolderCreditSource}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context.ts')
const {officialCreditPlanPorts}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context-native.ts')
const {collectionsAccountSummary}=await jiti.import('../lib/integraciones/movil-ai/collections-live/account-summary.ts')

const owner={scopeRef:'MCOL-S-'+'1'.repeat(32),ownerRevision:'OWNER-REV-0001',proofDigest:'a'.repeat(64)}
const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
const line='1162059967000416',waba='2148284059050848'
const born='1980',due=new Date(Date.now()+14*86400000).toISOString().slice(0,10)

test('an identified menu uses the real credit and birth-year scope, including a co-accredited alternate WhatsApp',{timeout:180000},async()=>{
  const f=await contextFixture()
  try{
    const {upgradeSaraBirthyearBindings,upgradeSaraIdentifiedMenu,verifySaraBirthyearAuth}=await import('../scripts/movil-ai-mfin/sara-birthyear-auth.mjs')
    const migrate=async()=>{
      await f.q('BEGIN')
      try{
        await upgradeSaraBirthyearBindings(f.db)
        await upgradeSaraIdentifiedMenu(f.db)
        await (await import('../scripts/movil-ai-mfin/sara-verification-followup.mjs')).upgradeSaraVerificationFollowup(f.db)
        await (await import('../scripts/movil-ai-mfin/sara-birthyear-auth.mjs')).upgradeSaraReadContinuity(f.db)
        await (await import('../scripts/movil-ai-mfin/sara-read-logout.mjs')).upgradeSaraReadLogout(f.db)
        await f.q('COMMIT')
      }catch(error){
        await f.q('ROLLBACK')
        throw error
      }
    }
    await migrate();await migrate()
    await verifySaraBirthyearAuth(f.db,{access:'active'})
    const {verifySaraDaptaContext}=await import('../scripts/movil-ai-mfin/sara-dapta-context.mjs')
    await verifySaraDaptaContext(f.db,{access:'active'})

    const primary=await f.chat(),alternate=await f.chat(),receiptChat=await f.chat(),extensionChat=await f.chat(),unknown=await f.chat()
    const primaryCc='900850001',alternateCc='900850002',receiptCc='900850003',extensionCc='900850004',unknownCc='900850099'
    const credit=async(id,document,principal)=>f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
      "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
      VALUES($1,$2,'ACTIVO',300000,100000,3,'QUINCENAL',$3,$3,$4,$5,'CC','1980-01-01',240000,45000,15000)`,
      [id,'LAB-MENU-'+id,due,principal.slice(2),document])
    await credit(971,primaryCc,primary.contact)
    await credit(972,alternateCc,'573000085998')
    await credit(973,receiptCc,'573000085997')
    await credit(974,extensionCc,'573000085996')
    await f.q('INSERT INTO public."AttentionMetaBinding" VALUES($1,$2,$3,$4)',[alternate.conversation,line,waba,'CO.LabMenuAlias'])

    const before=await f.protectedCounts()
    const financialSnapshot=async()=>f.q(`SELECT coalesce((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM public."Credito" c),'[]'::jsonb) AS credits,
      coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM public."CreditoAbono" p),'[]'::jsonb) AS payments`)
    const financialBefore=await financialSnapshot()
    const renew=async()=>{
      const [admitted]=await f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
      assert.deepEqual(admitted,{owner_revision:owner.ownerRevision,proof_digest:owner.proofDigest})
    }
    const candidate=async(inbound,kind,copy)=>{
      const value=await f.candidate(inbound)
      assert.ok(value,'the exact latest signed inbound must be eligible')
      assert.equal(value.action_kind,kind)
      if(copy!==undefined)assert.equal(value.reply_text,copy)
      return value
    }
    const nativeSend=(inbound,kind,copy)=>f.send(inbound,kind,copy)
    const rejectedMenu=async(inbound,observed)=>{
      const row=observed??await f.candidate(inbound)
      assert.ok(row)
      assert.deepEqual(await f.worker('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
        [...args,inbound,row.conversation_version,'LAB-FORGED-MENU-'+inbound,'f'.repeat(64),'clarification',saraIdentifiedMenu,null,null]),[])
    }
    const requestMenuDocument=async(chat,text)=>{
      await renew()
      const inbound=await chat.input(text)
      assert.equal(await f.bundle(inbound),null)
      await rejectedMenu(inbound)
      await nativeSend(inbound,'request-document',saraMenuDocument)
    }
    const verifiedPayoff=async(chat,creditId,access)=>{
      await renew()
      const inbound=await chat.input('liquidar deuda')
      const row=await candidate(inbound,'balance')
      const bundle=await f.bundle(inbound)
      assert.ok(bundle,'the authenticated, remembered credit must supply a native bundle, without asking CC again')
      assert.equal(bundle.supportTopic,'payoff')
      assert.deepEqual(bundle.credits.map(item=>item.id),[creditId])
      assert.match(bundle.nativeDigest,/^[a-f0-9]{64}$/)
      const source=createVerifiedHolderCreditSource({enabled:true,birthyearEnabled:true,reader:{read:async()=>bundle},canonical:officialCreditPlanPorts,referenceKey:Buffer.alloc(32,7)})
      const actual=await source.read(owner,inbound,'LAB-MENU-VERIFIED-'+creditId)
      assert.equal(actual.status,'ready')
      assert.equal(actual.contactAccess,access)
      if(access==='session'){
        assert.ok(bundle.holderYearSessionRef)
        assert.equal(actual.canExtend,false)
      }else assert.equal(bundle.holderYearSessionRef,undefined)
      assert.equal(actual.context.source.creditos.length,1)
      assert.equal(actual.context.source.creditos[0].capitalLiquidacion,240000)
      const output=collectionsAccountSummary(actual.context.source.creditos,actual.contactAccess,actual.supportTopic)
      assert.match(output,/Puedes terminar de pagar tu crédito hoy con/)
      assert.doesNotMatch(output,/LAB-MENU-|90085000[1-4]|1980/)
      assert.deepEqual(await f.worker('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
        [...args,inbound,row.conversation_version,'LAB-FORGED-DIGEST-'+inbound,'f'.repeat(64),'balance',output,'0'.repeat(64),null]),[])
      await f.send(inbound,'balance',output,bundle.nativeDigest)
    }
    const challenge=async(chat,document,verifiedCopy)=>{
      await renew()
      const cc=await chat.input(document)
      assert.equal(await f.bundle(cc),null)
      const row=await candidate(cc,'clarification',saraBirthyearOffer)
      await rejectedMenu(cc,row)
      assert.equal(await f.advance(cc),'offer')
      const offerWamid=await f.send(cc,'clarification',saraBirthyearOffer)
      const click=await chat.input('VALIDAR IDENTIDAD',offerWamid)
      assert.equal(await f.advance(click),'ask-year')
      assert.equal(await f.bundle(click),null)
      const promptWamid=await nativeSend(click,'clarification',saraReadSessionPrompt)
      const year=await chat.input(born,promptWamid)
      assert.equal(await f.advance(year),'verified')
      await nativeSend(year,'clarification',verifiedCopy)
    }

    // A principal who has not supplied a document still has no menu.
    await requestMenuDocument(primary,'?')
    const principalDocument=await primary.input(primaryCc)
    assert.equal(await f.advance(principalDocument),'none','the known primary WhatsApp must not get an alternate-identity challenge')
    await nativeSend(principalDocument,'clarification',saraIdentifiedMenu)
    const secondMenu=await primary.input('?')
    assert.equal(await f.advance(secondMenu),'none')
    await nativeSend(secondMenu,'clarification',saraIdentifiedMenu)
    await verifiedPayoff(primary,971,'primary')
    // Verify the existing primary-contact service authority without sending a
    // document, committing a payment promise or granting any new permission.
    for(const [topic,intent] of [['Quiero mi recibo','receipt'],['Quiero una prórroga','balance']]){
      await renew()
      const inbound=await primary.input(topic)
      const bundle=await f.bundle(inbound)
      assert.ok(bundle,'the current primary request must retain its original credit authorization')
      assert.equal(bundle.intent,intent)
      assert.deepEqual(bundle.credits.map(item=>item.id),[971])
      assert.match(bundle.nativeDigest,/^[a-f0-9]{64}$/)
      assert.equal(bundle.holderYearSessionRef,undefined)
    }

    // Alternative contact: the canonical phone has a legitimate Meta BSUID,
    // but the identity must be proven against this specific credit.
    await requestMenuDocument(alternate,'?')
    await challenge(alternate,alternateCc,saraIdentifiedMenu)
    assert.match(saraReadSessionPrompt,/60 días.*Cerrar sesión/)
    const sessionLifetime=async()=>f.q('SELECT extract(epoch FROM (expires_at-created_at))::integer AS seconds FROM movil_collections_identity.birth_session WHERE conversation_id=$1',[alternate.conversation])
    assert.deepEqual(await sessionLifetime(),[{seconds:60*86400}])
    await f.q(`UPDATE movil_collections_identity.birth_session SET created_at=statement_timestamp()-interval '11 minutes',
      expires_at=statement_timestamp()+interval '1439 hours 49 minutes' WHERE conversation_id=$1`,[alternate.conversation])
    await verifiedPayoff(alternate,972,'session')
    // The old proof must remain usable when the original messages really
    // fall outside the 24-hour conversation history used for new challenges.
    await f.q(`UPDATE public."AttentionMessage" SET "sentAt"="sentAt"-interval '1439 hours' WHERE "conversationId"=$1`,[alternate.conversation])
    await f.q(`UPDATE movil_collections_identity.birth_session SET created_at=statement_timestamp()-interval '1439 hours',
      expires_at=statement_timestamp()+interval '1 hour' WHERE conversation_id=$1`,[alternate.conversation])
    const fixedEnd=async()=>f.q('SELECT extract(epoch FROM expires_at)::text AS expiry FROM movil_collections_identity.birth_session WHERE conversation_id=$1',[alternate.conversation])
    const absoluteDeadline=await fixedEnd()
    await renew()
    await f.q("SELECT set_config('finser.sofia_commercial_mode','v1',false)")
    const salesId=await alternate.input('Necesito el contacto del vendedor de Neiva')
    const sales=await candidate(salesId,'sales')
    await nativeSend(salesId,'sales',sales.reply_text)
    await nativeSend(await alternate.input('?'),'clarification',saraIdentifiedMenu)
    const delayed=await alternate.input('LIQUIDAR DEUDA')
    const observed=await candidate(delayed,'balance')
    const reserveDelayed=(copy,digest=null)=>f.worker('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
      [...args,delayed,observed.conversation_version,'CONTEXT-'+delayed,'e'.repeat(64),'clarification',copy,digest,null])
    assert.deepEqual(await reserveDelayed(saraReadDelayed+' $100'),[])
    assert.deepEqual(await reserveDelayed(saraReadDelayed,'0'.repeat(64)),[])
    const [out]=await reserveDelayed(saraReadDelayed)
    assert.equal(out?.result,'reserved')
    assert.equal((await f.worker('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...args,out.outbox_id,out.lease_token]))[0].ok,true)
    assert.equal((await f.worker('SELECT movil_collections_live.finish_send($1,$2,$3,$4,$5,$6,false) AS state',[...args,out.outbox_id,out.lease_token,'wamid.lab.delayed.'+delayed]))[0].state,'accepted')
    await verifiedPayoff(alternate,972,'session')
    assert.deepEqual(await fixedEnd(),absoluteDeadline,'a read never renews the authorization')
    await f.q('BEGIN')
    try{
      await f.q(`UPDATE public."AttentionMetaOutbox" SET status='failed' WHERE id=(SELECT outbox_id FROM movil_collections_live.turn WHERE inbound_id=$1)`,[salesId])
      assert.equal(await f.bundle(await alternate.input('LIQUIDAR DEUDA')),null,'an unverified agent name cannot preserve the session')
    }finally{await f.q('ROLLBACK')}
    await f.q(`UPDATE movil_collections_identity.birth_session SET created_at=statement_timestamp()-interval '1440 hours 1 second',
      expires_at=statement_timestamp()-interval '1 second' WHERE conversation_id=$1`,[alternate.conversation])
    await migrate()
    const expired=await alternate.input('LIQUIDAR DEUDA')
    assert.equal(await f.bundle(expired),null,'an expired session must not be revived by migration or by another request')
    assert.notEqual((await f.candidate(expired))?.action_kind,'balance')

    // Alternate contacts get safe explanations for the services which a
    // birth-year read session alone cannot operate.
    for(const [chat,document,topic,copy] of [
      [receiptChat,receiptCc,'Quiero mi recibo',saraVerifiedServiceCopies[1]],
      [extensionChat,extensionCc,'Quiero una prórroga',saraVerifiedServiceCopies[2]],
    ]){
      await renew()
      const inbound=await chat.input(topic)
      const row=await candidate(inbound,'request-document')
      assert.notEqual(row.reply_text,saraIdentifiedMenu)
      assert.equal(await f.bundle(inbound),null)
      await f.send(inbound,row.action_kind,row.reply_text)
      await challenge(chat,document,copy)
      const repeated=await chat.input(topic)
      assert.equal(await f.bundle(repeated),null,'birth-year read permission cannot turn the service into a protected write or document return')
      await nativeSend(repeated,'clarification',copy)
      await chat.input('Cambiar cédula')
      assert.equal(await f.bundle(await chat.input('LIQUIDAR DEUDA')),null,'changing the document invalidates the prior session')
    }

    // No account can produce no identified menu even with a plausible
    // document. A privacy-preserving identity prompt is allowed, when present.
    await requestMenuDocument(unknown,'menú')
    const unknownDocument=await unknown.input(unknownCc)
    const unknownRow=await f.candidate(unknownDocument)
    assert.ok(unknownRow)
    assert.notEqual(unknownRow.reply_text,saraIdentifiedMenu)
    assert.equal(await f.bundle(unknownDocument),null)
    await rejectedMenu(unknownDocument,unknownRow)
    if(unknownRow.reply_text===saraBirthyearOffer){
      assert.equal(await f.advance(unknownDocument),'offer')
      const unknownOffer=await f.send(unknownDocument,'clarification',saraBirthyearOffer)
      const click=await unknown.input('VALIDAR IDENTIDAD',unknownOffer)
      assert.equal(await f.advance(click),'ask-year')
      const prompt=await nativeSend(click,'clarification',saraReadSessionPrompt)
      const year=await unknown.input(born,prompt)
      assert.notEqual(await f.advance(year),'verified')
      assert.equal(await f.bundle(year),null)
      assert.notEqual((await f.candidate(year)).reply_text,saraIdentifiedMenu)
    }

    const after=await f.protectedCounts()
    assert.equal(after[0].session_count,before[0].session_count+3)
    assert.equal(after[0].credit_count,before[0].credit_count)
    assert.equal(after[0].payments,before[0].payments)
    assert.equal(after[0].grants,before[0].grants)
    assert.deepEqual(await financialSnapshot(),financialBefore)
    assert.equal(await f.spend(),0)
    assert.deepEqual(await f.attempts(),[])
  }finally{await f.db.close()}
})
