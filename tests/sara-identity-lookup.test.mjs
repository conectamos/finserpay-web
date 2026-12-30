import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import {upgradeSaraBirthyearBindings,upgradeSaraIdentifiedMenu,upgradeSaraReadContinuity,readSessionPrompt,saraMenuCopy,birthYearCopy} from '../scripts/movil-ai-mfin/sara-birthyear-auth.mjs'
import {upgradeSaraVerificationFollowup} from '../scripts/movil-ai-mfin/sara-verification-followup.mjs'
import {upgradeSaraReadLogout} from '../scripts/movil-ai-mfin/sara-read-logout.mjs'
import {ensureSaraLookupIndexes,verifySaraLookupIndexes} from '../scripts/movil-ai-mfin/sara-lookup-indexes.mjs'
import {upgradeSaraIdentityLookup} from '../scripts/movil-ai-mfin/sara-identity-lookup.mjs'
import {verifySaraDaptaContext} from '../scripts/movil-ai-mfin/sara-dapta-context.mjs'
import {verifyVoiceOwnerRetryBoundary} from '../scripts/movil-ai-mfin/install-collections-live.mjs'

const fixtureUrl=new URL('./sara-dapta-context-integration.test.mjs',import.meta.url).href
const hook=registerHooks({load(location,options,next){
  const loaded=next(location,options)
  if(location!==fixtureUrl)return loaded
  const source=readFileSync(new URL(location),'utf8')
  const registration="import test from 'node:test'"
  assert.equal(source.split(registration).length,2)
  return {...loaded,source:source.replace(registration,'const test=()=>undefined')+'\nexport {contextFixture}\n'}
}})
const {contextFixture}=await import(fixtureUrl)
hook.deregister()
const ref='MCOL-S-'+'1'.repeat(32)
const due=new Date(Date.now()+14*86400000).toISOString().slice(0,10)
const native='movil_audio.native_candidate(text,text,text,uuid,uuid)'
const projection='OFFSET 0\n) AS base(inbound_id,conversation_id,conversation_version,inbound_at,contact_key,inbound_wamid,action_kind,reply_text)) base('
const digest=body=>createHash('sha256').update(body).digest('hex')
const nativeState=async f=>(await f.q(`SELECT p.prosrc AS body,pg_get_functiondef(p.oid) AS ddl,
  to_jsonb(p)-'prosrc' AS authority,p.xmin::text AS version FROM pg_proc p WHERE p.oid=$1::regprocedure`,[native]))[0]

// Reconstruct the previous release that already has the lookup indexes.
// Only the projection boundary and its three manifest digests differ.
async function restoreIndexedRelease(f,prior){
  assert.equal(prior.body.split(projection).length,2)
  const original=prior.body.replace(projection,projection.slice('OFFSET 0\n'.length))
  await f.q(prior.ddl.replace(prior.body,()=>original))
  const old=digest(original)
  await f.q(`UPDATE movil_collections_identity.birth_manifest SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false)
    WHERE singleton AND active`,[native,old])
  await f.q('UPDATE movil_audio.manifest SET native_sha=$1',[old])
  await f.q('UPDATE movil_audio.owner_retry_manifest SET function_sha=$1 WHERE signature=$2',[old,native])
  await verifyVoiceOwnerRetryBoundary(f.db)
}

test('indexed lookups preserve primary and verified historical reads, ambiguity checks, manifests and write isolation',{timeout:180000},async()=>{
  const f=await contextFixture()
  try{
    const release=async(useIndexes)=>{
      await f.q('BEGIN')
      try{
        await upgradeSaraBirthyearBindings(f.db)
        await upgradeSaraIdentifiedMenu(f.db)
        await upgradeSaraVerificationFollowup(f.db)
        await upgradeSaraReadContinuity(f.db)
        await upgradeSaraReadLogout(f.db)
        if(useIndexes){
          await verifySaraLookupIndexes(f.db)
          await upgradeSaraIdentityLookup(f.db)
        }
        await verifySaraDaptaContext(f.db,{access:'active'})
        await verifyVoiceOwnerRetryBoundary(f.db)
        await f.q('COMMIT')
      }catch(error){await f.q('ROLLBACK');throw error}
    }
    await release(false)
    const insert=(id,phone,document,kind='CC',historical=false)=>f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago","clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza","equalityService","contratoSnapshot")
      VALUES($1,$2,$3,300000,100000,3,'QUINCENAL',$4,$4,$5,$6,$7,'1980-01-01',240000,45000,15000,$8,$9::jsonb)`,
      [id,'LAB-LOOKUP-'+id,historical?'GENERADO':'ACTIVO',due,phone,document,kind,historical?'IMPORTACION_MASIVA':null,historical?'{"origen":{"tipo":"IMPORTACION_MASIVA"}}':null])
    const primary=await f.chat(),alternate=await f.chat()
    await insert(881,'00 57 ('+primary.contact.slice(2,5)+') '+primary.contact.slice(5),'900.850-001')
    await insert(882,'+57 300-009-9999','900 850.002','C.C.',true)
    // Same index values but different strict phone/document semantics.
    await insert(883,'+1'+primary.contact.slice(2),'900850001')
    await insert(884,'3000099998','900850002','PASAPORTE')
    await insert(885,'3000099997','900a850002')
    const renew=()=>f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[ref])
    const primaryPayoff=async()=>{
      await renew()
      await f.send(await primary.input('?'),'request-document',saraMenuCopy.prompt)
      await f.send(await primary.input('900850001'),'clarification',saraMenuCopy.menu)
      return primary.input('LIQUIDAR DEUDA')
    }
    const alternatePayoff=async()=>{
      await renew()
      await f.send(await alternate.input('?'),'request-document',saraMenuCopy.prompt)
      const id=await alternate.input('900850002')
      assert.equal(await f.advance(id),'offer')
      const offer=await f.send(id,'clarification',birthYearCopy.offer)
      const click=await alternate.input('VALIDAR IDENTIDAD',offer)
      assert.equal(await f.advance(click),'ask-year')
      const prompt=await f.send(click,'clarification',readSessionPrompt)
      const year=await alternate.input('1980',prompt)
      assert.equal(await f.advance(year),'verified')
      await f.send(year,'clarification',saraMenuCopy.menu)
      return alternate.input('LIQUIDAR DEUDA')
    }
    const primaryId=await primaryPayoff()
    const original=await f.bundle(primaryId)
    assert.deepEqual(original.credits.map(x=>x.id),[881])
    const before=await f.protectedCounts()
    assert.equal(await ensureSaraLookupIndexes(f.db),2)
    await release(true)
    const projected=await nativeState(f)
    await restoreIndexedRelease(f,projected)
    const indexed=await nativeState(f)
    assert.deepEqual(indexed.authority,projected.authority)
    assert.equal((await f.bundle(primaryId)).nativeDigest,original.nativeDigest)
    await release(true)
    const upgraded=await nativeState(f)
    assert.equal(upgraded.body,projected.body)
    assert.deepEqual(upgraded.authority,indexed.authority)
    assert.equal(await ensureSaraLookupIndexes(f.db),0)
    await release(true)
    assert.deepEqual(await nativeState(f),upgraded,'an idempotent rerun must not replace the candidate again')
    assert.deepEqual(await f.protectedCounts(),before)
    const fresh=await f.bundle(primaryId)
    assert.equal(fresh.nativeDigest,original.nativeDigest)
    assert.deepEqual(fresh.credits,original.credits)
    assert.equal(fresh.holderYearSessionRef,undefined)
    await f.q('BEGIN')
    try{
      await insert(886,primary.contact.slice(2),'900850006')
      assert.equal(await f.bundle(primaryId),null,'another real holder on the same phone must still block')
    }finally{await f.q('ROLLBACK')}
    const alternateId=await alternatePayoff()
    const exact=await f.bundle(alternateId)
    assert.ok(exact.holderYearSessionRef)
    assert.match(exact.nativeDigest,/^[a-f0-9]{64}$/)
    assert.equal(exact.supportTopic,'payoff')
    assert.deepEqual(exact.credits.map(x=>[x.id,x.historicalImport]),[[882,true]])
    await insert(887,'3000099996','900850002')
    assert.equal(await f.bundle(alternateId),null,'a second eligible credit must invalidate the read')
    await f.q('BEGIN')
    try{
      await f.q('CREATE ROLE lookup_credit_writer NOLOGIN')
      await f.q('GRANT INSERT ON public."Credito" TO lookup_credit_writer')
      await f.q('SET LOCAL ROLE lookup_credit_writer')
      await insert(888,'3000099995','900850008')
    }finally{await f.q('ROLLBACK')}
    assert.equal(await f.spend(),0)
    assert.deepEqual(await f.attempts(),[])
  }finally{await f.db.close()}
})
