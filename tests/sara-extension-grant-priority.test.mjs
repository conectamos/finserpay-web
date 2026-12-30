import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import * as birth from '../scripts/movil-ai-mfin/sara-birthyear-auth.mjs'
import {upgradeSaraVerificationFollowup} from '../scripts/movil-ai-mfin/sara-verification-followup.mjs'
import {upgradeSaraReadLogout} from '../scripts/movil-ai-mfin/sara-read-logout.mjs'
import {ensureSaraLookupIndexes,verifySaraLookupIndexes} from '../scripts/movil-ai-mfin/sara-lookup-indexes.mjs'
import {upgradeSaraIdentityLookup} from '../scripts/movil-ai-mfin/sara-identity-lookup.mjs'
import {upgradeSaraWrittenMenu,upgradeSaraReviewQuestions,verifySaraPayoffContext} from '../scripts/movil-ai-mfin/sara-payoff-context.mjs'
import {verifySaraDaptaContext} from '../scripts/movil-ai-mfin/sara-dapta-context.mjs'
import {upgradeSaraPaymentQuestions} from '../scripts/movil-ai-mfin/sara-payment-intent-recovery.mjs'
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
const {saraMenuCopy,birthYearCopy,readSessionPrompt}=birth
const extension='Me puede dar una prórroga ?'
const document='900880021'
const native='movil_audio.native_candidate(text,text,text,uuid,uuid)'
const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]

test('a birth-year read session cannot mask, grant or prolong an independent permission for extensions',{timeout:180000},async()=>{
  const f=await contextFixture()
  try{
    async function release(upgrade){
      await ensureSaraLookupIndexes(f.db)
      await f.q('BEGIN')
      try{
        await birth.upgradeSaraBirthyearBindings(f.db)
        await birth.upgradeSaraIdentifiedMenu(f.db)
        await upgradeSaraVerificationFollowup(f.db)
        await birth.upgradeSaraReadContinuity(f.db)
        await upgradeSaraReadLogout(f.db)
        await verifySaraLookupIndexes(f.db)
        await upgradeSaraIdentityLookup(f.db)
        await upgradeSaraWrittenMenu(f.db)
        await upgradeSaraReviewQuestions(f.db)
        await upgradeSaraPaymentQuestions(f.db)
        if(upgrade)await birth.upgradeSaraExtensionGrantPriority(f.db)
        await birth.verifySaraBirthyearAuth(f.db,{access:'active'})
        await verifySaraPayoffContext(f.db)
        await verifySaraDaptaContext(f.db,{access:'active'})
        await verifyVoiceOwnerRetryBoundary(f.db)
        await f.q('COMMIT')
      }catch(error){await f.q('ROLLBACK');throw error}
    }
    const definition=async()=> (await f.q("SELECT p.xmin::text AS version,to_jsonb(p)-'prosrc' AS authority FROM pg_proc p WHERE p.oid=$1::regprocedure",[native]))[0]
    const renew=()=>f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
    const scenario=async fn=>{
      await renew()
      await f.q('BEGIN')
      try{await fn()}finally{await f.q('ROLLBACK')}
    }
    const projected=async(id,bundle)=>{
      const source=createVerifiedHolderCreditSource({enabled:true,birthyearEnabled:true,reader:{read:async()=>bundle},canonical:officialCreditPlanPorts,referenceKey:Buffer.alloc(32,7)})
      const result=await source.read(owner,id,'LAB-EXTENSION-PRIORITY')
      assert.equal(result.status,'ready')
      return result
    }
    await release(false)
    const before=await definition()
    const primary=await f.chat(),alternate=await f.chat(),other=await f.chat()
    const due=new Date(Date.now()+14*86400000).toISOString().slice(0,10)
    await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
      "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
      VALUES(982,'LAB-EXTENSION-982','ACTIVO',300000,100000,3,'QUINCENAL',$1,$1,$2,$3,'CC','1980-01-01',240000,45000,15000)`,
      [due,primary.contact.slice(2),document])
    await f.q(`INSERT INTO public."Rol"(nombre) VALUES('ADMIN')`)
    await f.q(`INSERT INTO public."Aliado"(id,activo,codigo) VALUES(4567,true,'FINSERPAY')`)
    await f.q(`INSERT INTO public."Sede"(id,"aliadoId",activa) VALUES(4567,4567,true)`)
    const [{id:admin}]=await f.q(`INSERT INTO public."Usuario"(nombre,activo,"rolId","sedeId")
      SELECT 'Lab',true,id,4567 FROM public."Rol" WHERE nombre='ADMIN' LIMIT 1 RETURNING id`)
    const grant=async(chat,canExtend=true)=>(await f.q(`SELECT movil_collections_identity.set_additional_whatsapp(982,$1,$2,NULL,'LAB-EXTENSION',$3) AS id`,[admin,chat.contact,canExtend]))[0].id
    const revoke=id=>f.q('SELECT movil_collections_identity.set_additional_whatsapp(982,$1,NULL,$2,NULL,false)',[admin,id])
    const start=async chat=>{
      await f.send(await chat.input('?'),'request-document',saraMenuCopy.prompt)
      return chat.input(document)
    }
    await renew()
    const doc=await start(alternate)
    assert.equal(await f.advance(doc),'offer')
    const offer=await f.send(doc,'clarification',birthYearCopy.offer)
    const click=await alternate.input('VALIDAR IDENTIDAD',offer)
    assert.equal(await f.advance(click),'ask-year')
    const prompt=await f.send(click,'clarification',readSessionPrompt)
    const year=await alternate.input('1980',prompt)
    assert.equal(await f.advance(year),'verified')
    await f.send(year,'clarification',saraMenuCopy.menu)
    const protectedBefore=await f.protectedCounts()
    const session=async()=>f.q('SELECT * FROM movil_collections_identity.birth_session WHERE verified_inbound_id=$1',[year])
    const originalSession=await session()
    const denied=async id=>{
      const turn=await f.candidate(id)
      assert.equal(turn.action_kind,'clarification')
      assert.equal(turn.reply_text,saraMenuCopy.extension)
      assert.equal(await f.bundle(id),null)
    }
    const observe=async (chat,expected)=>{
      const id=await chat.input(extension)
      const turn=await f.candidate(id)
      const bundle=await f.bundle(id)
      assert.equal(bundle?.alternateCanExtend,true)
      assert.equal(bundle?.alternateGrantRef,expected)
      assert.equal(bundle?.holderYearSessionRef,undefined)
      const credit=await projected(id,bundle)
      assert.equal(credit.canExtend,true)
      assert.equal(credit.supportTopic,null)
      return {turn,id,bundle}
    }
    await scenario(async()=>{
      const {turn}=await observe(alternate,await grant(alternate))
      assert.equal(turn.action_kind,'clarification','reproduce the old denial even though the independent grant is valid')
      assert.equal(turn.reply_text,saraMenuCopy.extension)
    })
    await release(true)
    const first=await definition()
    assert.deepEqual(first.authority,before.authority)
    await release(true)
    assert.deepEqual(await definition(),first,'reinstallation leaves the same function untouched')
    assert.deepEqual(await session(),originalSession)
    await scenario(async()=>{
      await f.q("UPDATE movil_audio.owner_retry_manifest SET function_sha=repeat('1',64) WHERE signature=$1",[native])
      await assert.rejects(()=>birth.upgradeSaraExtensionGrantPriority(f.db),/extension priority manifest drift/)
    })
    await scenario(async()=>{
      const id=await alternate.input('Fecha de pago?')
      const bundle=await f.bundle(id)
      const credit=await projected(id,bundle)
      assert.equal(credit.contactAccess,'session')
      assert.equal(credit.canExtend,false)
      const copy=collectionsAccountSummary(credit.context.source.creditos,credit.contactAccess,credit.supportTopic)
      await f.send(id,'balance',copy,bundle.nativeDigest)
      const thanks=await alternate.input('Gracias')
      await f.send(thanks,'thanks',(await f.candidate(thanks)).reply_text)
      await denied(await alternate.input(extension))
    })
    await scenario(async()=>{
      const id=await grant(alternate)
      const {turn}=await observe(alternate,id)
      assert.equal(turn.action_kind,'balance')
      const member=await alternate.input('Quiero una prórroga')
      assert.equal((await f.candidate(member)).action_kind,'balance')
      assert.equal((await f.bundle(member))?.alternateGrantRef,id)
      const receipt=await alternate.input('COPIA DE RECIBO')
      assert.equal(await f.bundle(receipt),null)
      assert.equal((await f.candidate(receipt)).reply_text,saraMenuCopy.receipt)
      await revoke(id)
      await denied(await alternate.input(extension))
    })
    await scenario(async()=>{
      const id=await grant(other)
      const request=await other.input('Consultar crédito')
      await f.send(request,'request-document',(await f.candidate(request)).reply_text)
      const docId=await other.input(document)
      const bundle=await f.bundle(docId)
      const data=await projected(docId,bundle)
      await f.send(docId,'balance',collectionsAccountSummary(data.context.source.creditos,data.contactAccess,data.supportTopic),bundle.nativeDigest)
      assert.equal((await observe(other,id)).turn.action_kind,'balance')
      await denied(await alternate.input(extension))
    })
    await scenario(async()=>{
      await grant(alternate,false)
      await denied(await alternate.input(extension))
    })
    await scenario(async()=>{
      const id=await grant(alternate)
      await f.q("UPDATE movil_collections_identity.additional_whatsapp SET holder_binding=repeat('a',64) WHERE grant_id=$1",[id])
      await denied(await alternate.input(extension))
    })
    await scenario(async()=>{
      await grant(alternate)
      const id=await alternate.input(extension)
      await f.q('UPDATE public."AttentionMessage" SET attachment=$1::jsonb WHERE id=$2',[JSON.stringify({kind:'document'}),id])
      assert.equal(await f.bundle(id),null)
    })
    await scenario(async()=>{
      const old=await alternate.input(extension)
      await grant(alternate)
      await denied(old)
    })
    await scenario(async()=>{
      await grant(alternate)
      await f.q(`UPDATE public."Credito" SET "clienteDocumento"='900880022' WHERE id=982`)
      assert.equal(await f.bundle(await alternate.input(extension)),null)
    })
    await scenario(async()=>{
      await grant(alternate)
      await f.q('UPDATE public."AttentionConversation" SET "linkedCreditId"=999 WHERE id=$1',[alternate.conversation])
      assert.equal(await f.bundle(await alternate.input(extension)),null)
    })
    await scenario(async()=>{
      await f.q("UPDATE movil_collections_identity.birth_session SET created_at=created_at-interval '61 days',expires_at=expires_at-interval '61 days' WHERE verified_inbound_id=$1",[year])
      const id=await alternate.input(extension)
      assert.equal(await f.bundle(id),null)
      assert.notEqual((await f.candidate(id))?.reply_text,saraMenuCopy.extension)
    })
    await scenario(async()=>{
      await f.send(await start(primary),'clarification',saraMenuCopy.menu)
      const id=await primary.input(extension)
      const data=await projected(id,await f.bundle(id))
      assert.equal(data.contactAccess,'primary')
      assert.equal(data.canExtend,true)
      assert.equal((await f.candidate(id)).action_kind,'balance')
    })
    await scenario(async()=>{
      const permission=await grant(alternate)
      const {id,turn,bundle}=await observe(alternate,permission)
      const [claim]=await f.worker('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
        [...args,id,turn.conversation_version,'LAB-EXTENSION-'+id,'e'.repeat(64),'balance','Elige una opción de laboratorio.',bundle.nativeDigest,null])
      assert.equal(claim?.result,'reserved')
      await revoke(permission)
      const [checked]=await f.worker('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...args,claim.outbox_id,claim.lease_token])
      assert.equal(checked.ok,false)
    })
    assert.deepEqual(await f.protectedCounts(),protectedBefore)
    assert.deepEqual(await session(),originalSession)
    assert.equal(await f.spend(),0)
  }finally{await f.db.close()}
})
