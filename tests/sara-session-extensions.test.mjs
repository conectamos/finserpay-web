import test from 'node:test'
import assert from 'node:assert/strict'
import {createJiti} from 'jiti'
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

const {saraExtensionOffer,saraExtensionCommitment}=await createJiti(import.meta.url).import('../lib/integraciones/movil-ai/collections-live/sara-extension-copy.ts')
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

test('existing authenticated WhatsApp sessions bind extensions to the same eligible credit, verified sender and delivered offer',{timeout:300000},async()=>{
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
        await birth.upgradeSaraExtensionGrantPriority(f.db)
        if(upgrade)await birth.upgradeSaraSessionExtensions(f.db)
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
      const result=await source.read(owner,id,'LAB-EXTENSION-SESSION')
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
    const ref=originalSession[0].session_ref
    const authorized=async(id,parent=null,creditId=982,expected=ref)=>(await f.q(`SELECT movil_collections_identity.birth_extension_authorized($1,$2,$3,$4,$5,$6,$7) AS ok`,[...args,id,expected,creditId,parent]))[0].ok
    const outbox=async id=>(await f.q('SELECT outbox_id,birth_extension_session FROM movil_collections_live.turn WHERE inbound_id=$1',[id]))[0]
    const expire=()=>f.q("UPDATE movil_collections_identity.birth_session SET created_at=created_at-interval '61 days',expires_at=expires_at-interval '61 days' WHERE session_ref=$1",[ref])
    const choices=[{days:1,expiresOn:'2030-01-02',promiseAmount:100000},{days:2,expiresOn:'2030-01-03',promiseAmount:100000}]
    const menu=saraExtensionOffer(1,'LAB-EXTENSION-982','2030-01-01',choices)
    const confirmation=saraExtensionCommitment(1,'LAB-EXTENSION-982',choices[1])
    const observe=async(id,expected=ref)=>{
      const turn=await f.candidate(id),bundle=await f.bundle(id)
      assert.equal(turn?.action_kind,'balance',turn?.reply_text)
      assert.equal(bundle?.holderYearSessionRef,expected)
      assert.equal(bundle.holderYearExtension,true)
      assert.equal(bundle.supportTopic,undefined)
      assert.equal(bundle.alternateGrantRef,undefined)
      assert.equal(bundle.intent,'balance')
      assert.deepEqual(bundle.credits.map(c=>c.id),[982])
      const credit=await projected(id,bundle)
      assert.equal(credit.contactAccess,'session')
      assert.equal(credit.canExtend,true)
      assert.equal(credit.supportTopic,null)
      assert.equal(JSON.stringify(credit).includes(expected),false)
      return bundle
    }
    const deny=async id=>{
      assert.equal((await f.bundle(id))?.holderYearExtension,undefined)
      assert.equal(await authorized(id),false)
    }
    const offerFor=async(chat=alternate)=>{
      const id=await chat.input(extension)
      const bundle=await observe(id)
      const wamid=await f.send(id,'balance',menu,bundle.nativeDigest)
      const tx=await outbox(id)
      assert.equal(tx.birth_extension_session,ref)
      return {id,wamid,oid:tx.outbox_id}
    }
    await scenario(async()=>{
      const id=await alternate.input(extension)
      assert.equal((await f.candidate(id)).reply_text,saraMenuCopy.extension)
      assert.equal(await f.bundle(id),null)
    })
    await release(true)
    const installed=await definition()
    assert.deepEqual(installed.authority,before.authority)
    await release(true)
    assert.deepEqual(await definition(),installed)
    assert.deepEqual(await session(),originalSession)
    await scenario(async()=>{
      await f.q('GRANT SELECT (birth_extension_session) ON movil_collections_live.turn TO movil_collections_live_worker')
      await assert.rejects(()=>birth.verifySaraBirthyearAuth(f.db,{access:'active'}),/extension turn binding drift/)
    })
    await scenario(async()=>{
      await f.q('GRANT EXECUTE ON FUNCTION movil_collections_identity.birth_extension_authorized(text,text,text,uuid,uuid,integer,uuid) TO PUBLIC')
      await assert.rejects(()=>birth.upgradeSaraSessionExtensions(f.db),/function permissions changed/)
    })
    await scenario(async()=>{
      await f.q("UPDATE movil_collections_identity.birth_manifest SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb(repeat('d',64)))",['movil_collections_identity.birth_extension_parent(text,text,text,uuid,uuid)'])
      await assert.rejects(()=>birth.upgradeSaraSessionExtensions(f.db),/manifest drift/)
    })
    await scenario(async()=>{
      await f.q("UPDATE movil_collections_identity.birth_session SET created_at=created_at-interval '59 days 23 hours',expires_at=expires_at-interval '59 days 23 hours' WHERE session_ref=$1",[ref])
      const id=await alternate.input('Fecha de pago?'),read=await f.bundle(id)
      const credit=await projected(id,read)
      assert.equal(credit.canExtend,false)
      assert.equal(read.holderYearExtension,undefined)
      assert.equal(await authorized(id),false)
      await f.send(id,'balance',collectionsAccountSummary(credit.context.source.creditos,credit.contactAccess,credit.supportTopic),read.nativeDigest)
      assert.equal((await outbox(id)).birth_extension_session,null)
      const thanks=await alternate.input('Gracias')
      await f.send(thanks,'thanks',(await f.candidate(thanks)).reply_text)
      const {wamid,oid}=await offerFor()
      const reply=await alternate.input('PRÓRROGA 2 DÍAS',wamid)
      const selection=await observe(reply)
      assert.equal(await authorized(reply,oid),true)
      assert.equal(await authorized(reply,primary.conversation),false)
      const button=await f.send(reply,'balance',confirmation,selection.nativeDigest)
      const parent=await outbox(reply)
      const last=await alternate.input('CONFIRMAR PRÓRROGA',button)
      await observe(last)
      assert.equal(await authorized(last,parent.outbox_id),true)
      assert.equal(await authorized(last,oid),false)
      assert.equal(await authorized(last,parent.outbox_id,983),false)
      assert.equal(await authorized(last,parent.outbox_id,982,other.conversation),false)
      await f.q('SAVEPOINT before_repeat')
      await f.send(last,'balance','Tu prórroga quedó aprobada hasta el 3 de enero de 2030.',(await f.bundle(last)).nativeDigest)
      const repeated=await alternate.input('CONFIRMAR PRÓRROGA',button)
      await deny(repeated)
      assert.equal((await f.candidate(repeated)).reply_text,birth.staleExtensionCopy)
      await f.send(repeated,'clarification',birth.staleExtensionCopy)
      await f.q('ROLLBACK TO SAVEPOINT before_repeat')
      await expire()
      await deny(last)
    })
    await scenario(async()=>{
      const {oid}=await offerFor()
      const reply=await alternate.input('1 día')
      const selection=await observe(reply)
      assert.equal(await authorized(reply,oid),true)
      await f.send(reply,'balance',saraExtensionCommitment(1,'LAB-EXTENSION-982',choices[0]),selection.nativeDigest)
      const last=await alternate.input('Sí')
      await observe(last)
      assert.equal(await authorized(last,(await outbox(reply)).outbox_id),true)
      await alternate.input('Cerrar sesión')
      assert.equal(await authorized(last),false)
      await deny(await alternate.input(extension))
    })
    await scenario(async()=>{
      const {oid}=await offerFor()
      const id=await alternate.input('Confirmo prórroga 2 días por 100000 el 2030-01-03')
      await observe(id)
      assert.equal(await authorized(id,oid),true)
      await f.q('UPDATE public."AttentionMetaOutbox" SET status=\'accepted\' WHERE id=$1',[oid])
      await deny(id)
    })
    await scenario(async()=>{
      const {oid}=await offerFor()
      const reply=await alternate.input('2')
      assert.equal(await authorized(reply,oid),true)
      await f.q('UPDATE movil_collections_live.turn SET birth_extension_session=NULL WHERE outbox_id=$1',[oid])
      await deny(reply)
    })
    await scenario(async()=>{
      const {wamid}=await offerFor()
      await deny(await alternate.input('PRÓRROGA 1 DÍA','wamid.unrelated'))
      await deny(await other.input('PRÓRROGA 1 DÍA',wamid))
      await deny(await alternate.input('Sí'))
      await deny(await alternate.input('Confirmo prórroga 3 días por 100000 el 2030-01-04'))
    })
    await scenario(async()=>{
      const grantRef=await grant(alternate)
      const id=await alternate.input(extension)
      const bundle=await f.bundle(id)
      assert.equal(bundle.alternateGrantRef,grantRef)
      assert.equal(bundle.holderYearSessionRef,undefined)
      assert.equal((await projected(id,bundle)).canExtend,true)
      await f.send(id,'balance',menu,bundle.nativeDigest)
      assert.equal((await outbox(id)).birth_extension_session,null)
      await revoke(grantRef)
      await deny(await alternate.input('1'))
      await observe(await alternate.input(extension))
    })
    await scenario(async()=>{
      await grant(alternate,false)
      await observe(await alternate.input('EXTENSIÓN FECHA DE PAGO'))
      const receipt=await alternate.input('COPIA DE RECIBO')
      assert.equal((await f.candidate(receipt)).reply_text,saraMenuCopy.receipt)
      await deny(receipt)
    })
    await scenario(async()=>{
      await f.send(await start(primary),'clarification',saraMenuCopy.menu)
      const id=await primary.input(extension)
      const data=await projected(id,await f.bundle(id))
      assert.equal(data.contactAccess,'primary')
      assert.equal(data.canExtend,true)
      assert.equal(await authorized(id),false)
    })
    await scenario(async()=>{
      const request=await other.input(extension)
      await f.send(request,'request-document',(await f.candidate(request)).reply_text)
      const id=await other.input(document)
      assert.equal(await f.advance(id),'offer')
      const challenge=await f.send(id,'clarification',birthYearCopy.offer)
      const click=await other.input('VALIDAR IDENTIDAD',challenge)
      assert.equal(await f.advance(click),'ask-year')
      const prompt=await f.send(click,'clarification',readSessionPrompt)
      const year=await other.input('1980',prompt)
      assert.equal(await f.advance(year),'verified')
      const [{session_ref}]=await f.q('SELECT session_ref FROM movil_collections_identity.birth_session WHERE verified_inbound_id=$1',[year])
      await observe(year,session_ref)
      assert.equal(await authorized(year,null,982,session_ref),true)
      assert.equal(await authorized(year),false)
    })
    await scenario(async()=>{
      const id=await alternate.input(extension)
      const bundle=await observe(id)
      const [claim]=await f.worker('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
        [...args,id,bundle.version,'LAB-EXTENSION-'+id,'e'.repeat(64),'balance',menu,bundle.nativeDigest,null])
      assert.equal(claim?.result,'reserved')
      assert.equal(JSON.stringify(claim).includes(ref),false)
      await expire()
      const [start]=await f.worker('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...args,claim.outbox_id,claim.lease_token])
      assert.equal(start.ok,false)
    })
    await scenario(async()=>{
      await f.q(`UPDATE public."Credito" SET estado='GENERADO',"equalityService"='IMPORTACION_MASIVA',"contratoSnapshot"='{"origen":{"tipo":"IMPORTACION_MASIVA"}}' WHERE id=982`)
      const read=await f.bundle(await alternate.input('Fecha de pago?'))
      assert.equal(read.credits[0].historicalImport,true)
      assert.equal(read.holderYearExtension,undefined)
      const id=await alternate.input(extension)
      await deny(id)
      assert.equal((await f.candidate(id)).reply_text,birth.historicalExtensionCopy)
      await f.send(id,'clarification',birth.historicalExtensionCopy)
    })
    for(const mutation of [
      ()=>f.q("SELECT set_config('finser.sara_birthyear_mode','off',true)"),
      ()=>f.q("UPDATE movil_collections_identity.birth_session SET holder_binding=repeat('a',64) WHERE session_ref=$1",[ref]),
      ()=>f.q("UPDATE movil_collections_identity.birth_session SET expires_at=created_at+interval '10 minutes' WHERE session_ref=$1",[ref]),
      ()=>f.q('UPDATE public."AttentionConversation" SET "linkedCreditId"=983 WHERE id=$1',[alternate.conversation]),
      ()=>f.q(`UPDATE public."Credito" SET "clienteFechaNacimiento"='1981-01-01' WHERE id=982`),
      ()=>f.q(`UPDATE public."Credito" SET "clienteDocumento"='900880022' WHERE id=982`),
      ()=>alternate.input('Olvidar este WhatsApp'),
      ()=>alternate.input('Cambiar cédula'),
      ()=>alternate.input('900880022'),
    ])await scenario(async()=>{await mutation();await deny(await alternate.input(extension))})
    await scenario(async()=>{
      await expire()
      const id=await alternate.input(extension)
      await deny(id)
      assert.equal(await f.advance(id),'offer')
    })
    assert.deepEqual(await f.protectedCounts(),protectedBefore)
    assert.deepEqual(await session(),originalSession)
    assert.equal(await f.spend(),0)
  }finally{await f.db.close()}
})
