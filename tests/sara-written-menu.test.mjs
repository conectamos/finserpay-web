import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import {upgradeSaraBirthyearBindings,upgradeSaraIdentifiedMenu,upgradeSaraReadContinuity,readSessionPrompt,saraMenuCopy,birthYearCopy} from '../scripts/movil-ai-mfin/sara-birthyear-auth.mjs'
import {upgradeSaraVerificationFollowup} from '../scripts/movil-ai-mfin/sara-verification-followup.mjs'
import {upgradeSaraReadLogout} from '../scripts/movil-ai-mfin/sara-read-logout.mjs'
import {ensureSaraLookupIndexes,verifySaraLookupIndexes} from '../scripts/movil-ai-mfin/sara-lookup-indexes.mjs'
import {upgradeSaraIdentityLookup} from '../scripts/movil-ai-mfin/sara-identity-lookup.mjs'
import {upgradeSaraWrittenMenu,verifySaraPayoffContext} from '../scripts/movil-ai-mfin/sara-payoff-context.mjs'
import {verifySaraDaptaContext} from '../scripts/movil-ai-mfin/sara-dapta-context.mjs'
import {verifyVoiceOwnerRetryBoundary} from '../scripts/movil-ai-mfin/install-collections-live.mjs'

const fixtureUrl=new URL('./sara-dapta-context-integration.test.mjs',import.meta.url).href
const hooks=registerHooks({load(location,options,next){
  const loaded=next(location,options)
  if(location!==fixtureUrl)return loaded
  const source=readFileSync(new URL(location),'utf8')
  const registration="import test from 'node:test'"
  assert.equal(source.split(registration).length,2)
  return {...loaded,source:source.replace(registration,'const test=()=>undefined')+
    '\nexport {contextFixture,owner,createVerifiedHolderCreditSource,officialCreditPlanPorts,collectionsAccountSummary}\n'}
}})
const {contextFixture,owner,createVerifiedHolderCreditSource,officialCreditPlanPorts,collectionsAccountSummary}=await import(fixtureUrl)
hooks.deregister()

const requests=[
  ['RECOGER DEUDA','payoff'],['Quiero recoger mi deuda','payoff'],['¿Cuánto para recoger la deuda hoy?','payoff'],
  ['CUOTAS PENDIENTES','installment-count'],['HISTORIAL DE PAGOS','payment-history'],
]
const receipt='DESCARGAR ÚLTIMO RECIBO'
const legacy=[['LIQUIDAR DEUDA','payoff'],['Cuántas cuotas debo','installment-count'],['Mis pagos','payment-history']]
const schema='movil_collections_live'
const definitions=async f=>f.q(`SELECT p.proname,p.xmin::text AS version,p.prosrc AS body,to_jsonb(p)-'prosrc' AS authority
  FROM pg_proc p WHERE p.oid IN ('movil_collections_live.support_intent(text)'::regprocedure,
    'movil_collections_live.account_question_topic(text)'::regprocedure) ORDER BY p.proname`)

test('written menu labels keep CRM text and require the same primary or active read-only authorization as list selections',{timeout:180000},async()=>{
  const f=await contextFixture()
  try{
    const release=async aliases=>{
      await ensureSaraLookupIndexes(f.db)
      await f.q('BEGIN')
      try{
        await upgradeSaraBirthyearBindings(f.db)
        await upgradeSaraIdentifiedMenu(f.db)
        await upgradeSaraVerificationFollowup(f.db)
        await upgradeSaraReadContinuity(f.db)
        await upgradeSaraReadLogout(f.db)
        await verifySaraLookupIndexes(f.db)
        await upgradeSaraIdentityLookup(f.db)
        if(aliases)await upgradeSaraWrittenMenu(f.db)
        await verifySaraPayoffContext(f.db)
        await verifySaraDaptaContext(f.db,{access:'active'})
        await verifyVoiceOwnerRetryBoundary(f.db)
        await f.q('COMMIT')
      }catch(error){await f.q('ROLLBACK');throw error}
    }
    await release(false)
    const baseline=await definitions(f)
    const route=async text=>(await f.q(`SELECT ${schema}.support_intent($1) AS intent,
      ${schema}.account_question_topic($1) AS topic,${schema}.wants_recent_receipts($1) AS multiple,
      p.action_kind FROM ${schema}.policy($1,NULL::jsonb) p`,[text]))[0]
    assert.equal((await route('RECOGER DEUDA')).intent,null)
    await release(true)
    const changed=await definitions(f)
    assert.equal(changed.length,2)
    assert.deepEqual(changed.map(x=>x.authority),baseline.map(x=>x.authority))
    await release(true)
    assert.deepEqual(await definitions(f),changed,'rerun must not replace either function again')
    for(const [text,topic] of [...requests,...legacy]){
      const result=await route(text)
      assert.equal(result.intent,'balance',text)
      assert.equal(result.topic,topic,text)
      assert.equal(result.action_kind,'request-document',text)
    }
    for(const text of [receipt,'COPIA DE RECIBO']){
      const result=await route(text)
      assert.equal(result.intent,'receipt',text)
      assert.equal(result.multiple,false,text)
    }
    for(const text of ['RECOGER DEUDA de mi vecino','No quiero recoger mi deuda','Recoger dinero de mi cuenta','Historial de pagos de otra persona','Recoger deuda y cambiar teléfono']){
      const result=await route(text)
      assert.equal(result.intent,null,text)
      assert.notEqual(result.topic,'payoff',text)
    }
    const primary=await f.chat(),alternate=await f.chat(),stranger=await f.chat()
    const document='900880001',due=new Date(Date.now()+14*86400000).toISOString().slice(0,10)
    await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
      "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
      VALUES(981,'LAB-WRITTEN-981','ACTIVO',300000,100000,3,'QUINCENAL',$1,$1,$2,$3,'CC','1980-01-01',240000,45000,15000)`,
      [due,primary.contact.slice(2),document])
    const renew=()=>f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
    const isolated=async fn=>{
      await renew()
      await f.q('BEGIN')
      try{await fn()}finally{await f.q('ROLLBACK')}
    }
    const literal=async(chat,text)=>{
      const id=await chat.input(text)
      const [stored]=await f.q('SELECT text,"replyToWamid" FROM public."AttentionMessage" WHERE id=$1 AND "conversationId"=$2',[id,chat.conversation])
      assert.deepEqual(stored,{text,replyToWamid:null})
      return id
    }
    const checkRead=async(chat,text,topic,session)=>{
      const id=await literal(chat,text)
      const row=await f.candidate(id)
      assert.equal(row?.action_kind,'balance',text)
      const bundle=await f.bundle(id)
      assert.equal(bundle?.supportTopic,topic,text)
      assert.equal(bundle.holderYearSessionRef,session)
      assert.deepEqual(bundle.credits.map(x=>x.id),[981])
      assert.match(bundle.nativeDigest,/^[a-f0-9]{64}$/)
      return {id,bundle}
    }
    await isolated(async()=>{
      const id=await literal(alternate,'RECOGER DEUDA')
      assert.equal((await f.candidate(id))?.action_kind,'request-document')
      assert.equal(await f.bundle(id),null)
    })
    const start=async chat=>{
      await renew()
      await f.send(await chat.input('?'),'request-document',saraMenuCopy.prompt)
      return chat.input(document)
    }
    await f.send(await start(primary),'clarification',saraMenuCopy.menu)
    for(const [text,topic] of requests)await isolated(()=>checkRead(primary,text,topic))
    await isolated(async()=>{
      const bundle=await f.bundle(await literal(primary,receipt))
      assert.equal(bundle?.intent,'receipt')
      assert.equal(bundle.receiptLimit,undefined)
    })
    const docId=await start(alternate)
    assert.equal(await f.bundle(docId),null)
    assert.equal(await f.advance(docId),'offer')
    const offer=await f.send(docId,'clarification',birthYearCopy.offer)
    await isolated(async()=>assert.equal(await f.bundle(await literal(alternate,'RECOGER DEUDA')),null))
    const click=await alternate.input('VALIDAR IDENTIDAD',offer)
    assert.equal(await f.advance(click),'ask-year')
    const prompt=await f.send(click,'clarification',readSessionPrompt)
    const year=await alternate.input('1980',prompt)
    assert.equal(await f.advance(year),'verified')
    await f.send(year,'clarification',saraMenuCopy.menu)
    const [session]=await f.q('SELECT session_ref FROM movil_collections_identity.birth_session WHERE verified_inbound_id=$1',[year])
    assert.ok(session?.session_ref)
    const before=await f.protectedCounts()
    for(const [text,topic] of requests)await isolated(()=>checkRead(alternate,text,topic,session.session_ref))
    await isolated(async()=>{
      const id=await literal(alternate,receipt)
      assert.equal(await f.bundle(id),null)
      assert.equal((await f.candidate(id))?.reply_text,saraMenuCopy.receipt)
    })
    await isolated(async()=>assert.equal(await f.bundle(await literal(stranger,'RECOGER DEUDA')),null))
    await isolated(async()=>{
      await f.q('UPDATE public."AttentionConversation" SET "linkedCreditId"=989 WHERE id=$1',[alternate.conversation])
      assert.equal(await f.bundle(await literal(alternate,'RECOGER DEUDA')),null)
    })
    await renew()
    const {id,bundle}=await checkRead(alternate,'RECOGER DEUDA','payoff',session.session_ref)
    const source=createVerifiedHolderCreditSource({enabled:true,birthyearEnabled:true,reader:{read:async()=>bundle},canonical:officialCreditPlanPorts,referenceKey:Buffer.alloc(32,7)})
    const credit=await source.read(owner,id,'LAB-WRITTEN-PAYOFF')
    assert.equal(credit.status,'ready')
    assert.equal(credit.contactAccess,'session')
    assert.equal(credit.canExtend,false)
    const copy=collectionsAccountSummary(credit.context.source.creditos,credit.contactAccess,credit.supportTopic)
    assert.match(copy,/Puedes terminar de pagar tu crédito hoy/)
    assert.match(copy,/Bre-B.*902052909.*FINSER PAY/)
    await f.send(id,'balance',copy,bundle.nativeDigest)
    assert.deepEqual(await f.protectedCounts(),before)
    assert.equal(await f.spend(),0)
    assert.deepEqual(await f.attempts(),[])
  }finally{await f.db.close()}
})
