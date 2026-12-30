import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {createJiti} from 'jiti'
import {upgradeSaraBirthyearBindings,upgradeSaraIdentifiedMenu,upgradeSaraReadContinuity,readSessionPrompt,verifySaraBirthyearAuth} from '../scripts/movil-ai-mfin/sara-birthyear-auth.mjs'
import {upgradeSaraVerificationFollowup} from '../scripts/movil-ai-mfin/sara-verification-followup.mjs'
import {upgradeSaraReadLogout,saraReadLogoutCopy} from '../scripts/movil-ai-mfin/sara-read-logout.mjs'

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
const {saraMenuDocument,saraIdentifiedMenu,saraBirthyearOffer,saraReadLogoutCopy:publicLogout,saraReadSessionPrompt}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts')
const {createVerifiedHolderCreditSource}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context.ts')
const {officialCreditPlanPorts}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context-native.ts')
const {collectionsAccountSummary}=await jiti.import('../lib/integraciones/movil-ai/collections-live/account-summary.ts')

const owner={scopeRef:'MCOL-S-'+'1'.repeat(32),ownerRevision:'OWNER-REV-0001',proofDigest:'a'.repeat(64)}
const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
const line='1162059967000416',waba='2148284059050848'
const absoluteLifetimeMs=60*24*60*60*1000

test('an explicit signed logout ends the sixty-day read session and old document memory without revoking durable contact grants',{timeout:180000},async()=>{
  const f=await contextFixture()
  try{
    const upgrade=async()=>{
      await f.q('BEGIN')
      try{
        await upgradeSaraBirthyearBindings(f.db)
        await upgradeSaraIdentifiedMenu(f.db)
        await upgradeSaraVerificationFollowup(f.db)
        await upgradeSaraReadContinuity(f.db)
        await upgradeSaraReadLogout(f.db)
        await f.q('COMMIT')
      }catch(error){await f.q('ROLLBACK');throw error}
    }
    // The production sequence remains idempotent after the inner native
    // menu is changed, including its prior verification-followup wrapper.
    await upgrade();await upgrade()
    await verifySaraBirthyearAuth(f.db,{access:'active'})
    const release=await import('../scripts/movil-ai-mfin/install-collections-live.mjs')
    await release.verifyVoiceOwnerRetryBoundary(f.db)
    assert.equal(publicLogout,saraReadLogoutCopy)
    assert.equal(saraReadSessionPrompt,readSessionPrompt)

    const alternate=await f.chat(),granted=await f.chat()
    await f.q('INSERT INTO public."AttentionMetaBinding" VALUES($1,$2,$3,$4)',[alternate.conversation,line,waba,'CO.LogoutFixture'])
    const due=new Date(Date.now()+14*86400000).toISOString().slice(0,10)
    const document='900870001',primary='573000087999',grantCc='900870002',grantPrimary='573000087998'
    const credit=async(id,cc,number)=>f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
      "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
      VALUES($1,$2,'ACTIVO',300000,100000,3,'QUINCENAL',$3,$3,$4,$5,'CC','1980-01-01',240000,45000,15000)`,[id,'LAB-LOGOUT-'+id,due,number.slice(2),cc])
    await credit(991,document,primary);await credit(992,grantCc,grantPrimary)
    // A synthetic grant already exists independently of the temporary
    // birth-year session. Logout must never revoke or change it.
    await f.q('INSERT INTO public."Usuario"(id,nombre,activo) VALUES(991,\'Lab actor\',true)')
    await f.q(`INSERT INTO movil_collections_identity.additional_whatsapp(credit_id,phone,holder_binding,granted_by,evidence_ref,can_extend)
      VALUES(992,$1,movil_collections_identity.additional_holder_binding(992,'LAB-LOGOUT-992',$2,$3),991,'LAB-LOGOUT-GRANT',true)`,[granted.contact,grantCc,grantPrimary])
    const snapshot=async()=>f.q(`SELECT
      (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM public."Credito" c) AS credits,
      (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM public."CreditoAbono" p) AS payments,
      (SELECT jsonb_agg(to_jsonb(g) ORDER BY g.grant_id) FROM movil_collections_identity.additional_whatsapp g) AS grants`)
    const initialData=await snapshot()
    const renew=async()=>{
      const [admission]=await f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
      assert.deepEqual(admission,{owner_revision:owner.ownerRevision,proof_digest:owner.proofDigest})
    }
    const sessions=async()=>f.q(`SELECT session_ref,origin_key,document_key,document_inbound_id,created_at,expires_at
      FROM movil_collections_identity.birth_session WHERE conversation_id=$1 ORDER BY created_at`,[alternate.conversation])
    const menuPrompt=async()=>{
      const inbound=await alternate.input('menú')
      assert.equal(await f.bundle(inbound),null)
      await f.send(inbound,'request-document',saraMenuDocument)
    }
    const signIn=async()=>{
      await renew()
      await menuPrompt()
      const cc=await alternate.input(document)
      assert.equal(await f.bundle(cc),null)
      assert.equal(await f.advance(cc),'offer')
      const offer=await f.send(cc,'clarification',saraBirthyearOffer)
      const click=await alternate.input('VALIDAR IDENTIDAD',offer)
      assert.equal(await f.advance(click),'ask-year')
      const prompt=await f.send(click,'clarification',readSessionPrompt)
      const birth=await alternate.input('1980',prompt)
      assert.equal(await f.advance(birth),'verified')
      await f.send(birth,'clarification',saraIdentifiedMenu)
      const session=(await sessions()).at(-1)
      assert.equal(session.document_inbound_id,cc)
      assert.equal(new Date(session.expires_at)-new Date(session.created_at),absoluteLifetimeMs)
      return session
    }
    const queryPayoff=async(session,send=false)=>{
      await renew()
      const inbound=await alternate.input('liquidar deuda')
      const bundle=await f.bundle(inbound)
      assert.ok(bundle)
      assert.equal(bundle.holderYearSessionRef,session.session_ref)
      assert.equal(bundle.supportTopic,'payoff')
      assert.deepEqual(bundle.credits.map(item=>item.id),[991])
      assert.match(bundle.nativeDigest,/^[a-f0-9]{64}$/)
      if(send){
        const source=createVerifiedHolderCreditSource({enabled:true,birthyearEnabled:true,reader:{read:async()=>bundle},canonical:officialCreditPlanPorts,referenceKey:Buffer.alloc(32,7)})
        const actual=await source.read(owner,inbound,'LAB-LOGOUT-PAYOFF')
        assert.equal(actual.status,'ready')
        assert.equal(actual.contactAccess,'session')
        assert.equal(actual.canExtend,false)
        const copy=collectionsAccountSummary(actual.context.source.creditos,actual.contactAccess,actual.supportTopic)
        await f.send(inbound,'balance',copy,bundle.nativeDigest)
      }
    }
    const logOut=async(chat,text)=>{
      await renew()
      const inbound=await chat.input(text)
      assert.equal(await f.bundle(inbound),null)
      assert.equal(await f.advance(inbound),'none')
      await f.send(inbound,'clarification',saraReadLogoutCopy)
    }
    const blockedPayoff=async()=>{
      const inbound=await alternate.input('liquidar deuda')
      assert.equal(await f.bundle(inbound),null,'a logged-out session cannot authorize a later financial reply')
      const row=await f.candidate(inbound)
      assert.ok(row)
      assert.notEqual(row.reply_text,saraIdentifiedMenu)
    }

    const original=await signIn()
    await queryPayoff(original,true)
    // An unsigned or corrupted import cannot become a genuine logout signal.
    const forged=await alternate.input('Cerrar sesión')
    await f.q('UPDATE public."AttentionMessage" SET "externalId"=\'lab-invalid-origin\' WHERE id=$1',[forged])
    assert.notEqual((await f.candidate(forged))?.reply_text,saraReadLogoutCopy)
    await queryPayoff(original,true)

    // A logout in a different contact's chat does not affect this session or
    // that contact's preexisting permanent grant.
    await logOut(granted,'olvidar este WhatsApp')
    await queryPayoff(original,true)
    assert.deepEqual(await sessions(),[original],'activity and unrelated logout never extend the absolute read expiry')

    await logOut(alternate,'Cerrar sesión')
    await blockedPayoff()
    assert.deepEqual(await sessions(),[original],'logout preserves the audit record without reviving access')
    // The old document and session may not silently log the same chat back in.
    const renewed=await signIn()
    assert.notEqual(renewed.session_ref,original.session_ref)
    assert.notEqual(renewed.document_inbound_id,original.document_inbound_id)
    assert.equal(renewed.origin_key,original.origin_key)
    assert.equal(renewed.document_key,original.document_key)
    await queryPayoff(renewed,true)

    await logOut(alternate,'OLVIDAR ESTE WHATSAPP')
    await blockedPayoff()
    await menuPrompt()
    assert.deepEqual(await sessions(),[original,renewed])
    assert.deepEqual(await snapshot(),initialData)
    assert.equal(await f.spend(),0)
    assert.deepEqual(await f.attempts(),[])
  }finally{await f.db.close()}
})
