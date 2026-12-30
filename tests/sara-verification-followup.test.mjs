import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {createJiti} from 'jiti'
import {upgradeSaraVerificationFollowup,saraVerificationGuide} from '../scripts/movil-ai-mfin/sara-verification-followup.mjs'
import {upgradeSaraBirthyearBindings,upgradeSaraIdentifiedMenu,verifySaraBirthyearAuth} from '../scripts/movil-ai-mfin/sara-birthyear-auth.mjs'

// Preserve the complete voice, Dapta and identity fixture without running
// its other scenarios as part of this focused, entirely local regression.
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
const {saraMenuDocument,saraIdentifiedMenu,saraBirthyearOffer,saraBirthyearPrompt}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts')
const owner={scopeRef:'MCOL-S-'+'1'.repeat(32),ownerRevision:'OWNER-REV-0001',proofDigest:'a'.repeat(64)}
const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
const line='1162059967000416',waba='2148284059050848'

test('a real repeated-verification question preserves the original offered button and cannot extend or bypass the challenge',{timeout:180000},async()=>{
  const f=await contextFixture()
  try{
    await f.q('BEGIN')
    try{
      await upgradeSaraBirthyearBindings(f.db)
      await upgradeSaraIdentifiedMenu(f.db)
      await upgradeSaraVerificationFollowup(f.db)
      await upgradeSaraVerificationFollowup(f.db)
      await f.q('COMMIT')
    }catch(error){await f.q('ROLLBACK');throw error}
    await verifySaraBirthyearAuth(f.db,{access:'active'})
    const release=await import('../scripts/movil-ai-mfin/install-collections-live.mjs')
    await release.verifyVoiceOwnerRetryBoundary(f.db)

    const renew=async()=>{
      const [result]=await f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
      assert.deepEqual(result,{owner_revision:owner.ownerRevision,proof_digest:owner.proofDigest})
    }
    const due=new Date(Date.now()+14*86400000).toISOString().slice(0,10)
    let number=980
    const createOffer=async(alias=false)=>{
      await renew()
      const chat=await f.chat(),id=++number,document='900860'+String(id).padStart(3,'0')
      await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
        "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
        VALUES($1,$2,'ACTIVO',300000,100000,3,'QUINCENAL',$3,$3,'3000860999',$4,'CC','1980-01-01',240000,45000,15000)`,[id,'LAB-GUIDE-'+id,due,document])
      if(alias)await f.q('INSERT INTO public."AttentionMetaBinding" VALUES($1,$2,$3,$4)',[chat.conversation,line,waba,'CO.LabGuide'])
      const question=await chat.input('?')
      await f.send(question,'request-document',saraMenuDocument)
      const cc=await chat.input(document)
      assert.equal(await f.bundle(cc),null)
      assert.equal(await f.advance(cc),'offer')
      const offer=await f.send(cc,'clarification',saraBirthyearOffer)
      const [challenge]=await f.q('SELECT challenge_ref,source_inbound_id,document_key,origin_key,created_at,expires_at,consumed_at FROM movil_collections_identity.birth_challenge WHERE conversation_id=$1 AND consumed_at IS NULL',[chat.conversation])
      assert.equal(challenge.source_inbound_id,cc)
      return {chat,cc,offer,challenge}
    }
    const challengeRow=ref=>f.q('SELECT challenge_ref,source_inbound_id,document_key,origin_key,created_at,expires_at,consumed_at FROM movil_collections_identity.birth_challenge WHERE challenge_ref=$1',[ref])
    const guides=async({chat,offer,challenge},text='Otra vez?',quoted=false)=>{
      const question=await chat.input(text,quoted?offer:null)
      const row=await f.candidate(question)
      assert.equal(row.action_kind,'clarification')
      assert.equal(row.reply_text,saraVerificationGuide)
      assert.equal(await f.bundle(question),null)
      assert.equal(await f.advance(question),'none','the guidance must not create a new validation transition')
      const guide=await f.send(question,'clarification',saraVerificationGuide)
      assert.deepEqual(await challengeRow(challenge.challenge_ref),[challenge],'the original offer retains its exact expiry and is not consumed')
      return guide
    }
    const guideBlocked=async(inbound)=>{
      const row=await f.candidate(inbound)
      assert.notEqual(row?.reply_text,saraVerificationGuide)
      if(row)assert.deepEqual(await f.worker('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
        [...args,inbound,row.conversation_version,'LAB-FORGED-GUIDE-'+inbound,'e'.repeat(64),'clarification',saraVerificationGuide,null,null]),[])
    }

    const valid=await createOffer(true)
    const before=await f.protectedCounts(),guide=await guides(valid)
    assert.deepEqual(await f.protectedCounts(),before,'no credit, grant, counted attempt, or new session from explanation')
    assert.notEqual(guide,valid.offer)
    const click=await valid.chat.input('VALIDAR IDENTIDAD',valid.offer)
    assert.equal(await f.advance(click),'ask-year')
    await f.send(click,'clarification',saraBirthyearPrompt)
    const year=await valid.chat.input('1980')
    assert.equal(await f.advance(year),'verified')
    await f.send(year,'clarification',saraIdentifiedMenu)
    const after=await f.protectedCounts()
    assert.equal(after[0].session_count,before[0].session_count+1)
    assert.equal(after[0].credit_count,before[0].credit_count)
    assert.equal(after[0].payments,before[0].payments)
    assert.equal(after[0].grants,before[0].grants)
    assert.ok((await challengeRow(valid.challenge.challenge_ref))[0].consumed_at)

    // The guidance is not an authorization button, and another message
    // invalidates the exact old-offer continuity.
    const wrong=await createOffer()
    const wrongGuide=await guides(wrong,'¿Por qué otra vez?',true)
    const wrongClick=await wrong.chat.input('VALIDAR IDENTIDAD',wrongGuide)
    assert.notEqual(await f.advance(wrongClick),'ask-year')
    assert.equal(await f.bundle(wrongClick),null)
    const interrupted=await createOffer()
    await guides(interrupted,'¿Ya había validado?')
    await interrupted.chat.input('Gracias')
    const interruptedClick=await interrupted.chat.input('VALIDAR IDENTIDAD',interrupted.offer)
    assert.notEqual(await f.advance(interruptedClick),'ask-year')
    assert.equal(await f.bundle(interruptedClick),null)

    // Expiry, another preceding message, or absence of an offer cannot
    // fabricate the public guide and cannot establish a session.
    const expired=await createOffer()
    await f.q(`UPDATE movil_collections_identity.birth_challenge
      SET created_at=clock_timestamp()-interval '6 minutes',expires_at=clock_timestamp()-interval '1 minute'
      WHERE challenge_ref=$1`,[expired.challenge.challenge_ref])
    await guideBlocked(await expired.chat.input('Otra vez?'))
    const stale=await createOffer()
    await stale.chat.input('Gracias')
    await guideBlocked(await stale.chat.input('Otra vez?'))
    const unrelated=await f.chat()
    await guideBlocked(await unrelated.input('Otra vez?'))
    const final=await f.protectedCounts()
    assert.equal(final[0].session_count,after[0].session_count)
    assert.equal(final[0].grants,after[0].grants)
    assert.equal(await f.spend(),0)
    assert.deepEqual(await f.attempts(),[])
  }finally{await f.db.close()}
})
