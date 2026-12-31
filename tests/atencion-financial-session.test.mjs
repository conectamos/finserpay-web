import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import path from 'node:path'
import test from 'node:test'
import {createJiti} from 'jiti'
import {installMoraExceptionRequestSchema} from '../scripts/mora-exception-requests-schema.mjs'
import {installAnalystMoraSchema} from '../scripts/analyst-mora-schema.mjs'
import * as birth from '../scripts/movil-ai-mfin/sara-birthyear-auth.mjs'
import {upgradeSaraVerificationFollowup} from '../scripts/movil-ai-mfin/sara-verification-followup.mjs'
import {upgradeSaraReadLogout} from '../scripts/movil-ai-mfin/sara-read-logout.mjs'
import {ensureSaraLookupIndexes,verifySaraLookupIndexes} from '../scripts/movil-ai-mfin/sara-lookup-indexes.mjs'
import {upgradeSaraIdentityLookup} from '../scripts/movil-ai-mfin/sara-identity-lookup.mjs'
import {upgradeSaraWrittenMenu,upgradeSaraReviewQuestions} from '../scripts/movil-ai-mfin/sara-payoff-context.mjs'
import {upgradeSaraPaymentQuestions} from '../scripts/movil-ai-mfin/sara-payment-intent-recovery.mjs'
import {upgradeSaraPaymentLinkContext} from '../scripts/movil-ai-mfin/sara-payment-link-context.mjs'
import {upgradeSaraHistoricalSessionExtension,verifySaraHistoricalSessionExtension} from '../scripts/movil-ai-mfin/sara-historical-session-extension.mjs'

// Use the same installed SQL, restricted reader and simulated Meta lifecycle as the resident tests.
const fixtureUrl=new URL('./sara-dapta-context-integration.test.mjs',import.meta.url).href
const hooks=registerHooks({load(location,options,next){
  const loaded=next(location,options)
  if(location!==fixtureUrl)return loaded
  const source=readFileSync(new URL(location),'utf8')
  const registration="import test from 'node:test'"
  assert.equal(source.split(registration).length,2)
  return {...loaded,source:source.replace(registration,'const test=()=>undefined')+'\nexport {contextFixture,owner}\n'}
}})
const {contextFixture,owner}=await import(fixtureUrl)
hooks.deregister()
const root=path.resolve(import.meta.dirname,'..')
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}})
const {saraExtensionTurn}=await jiti.import('../lib/atencion-financial-storage.ts')
const now=()=>new Date('2026-10-02T17:00:00.000Z')

async function install(f){
  await ensureSaraLookupIndexes(f.db)
  await f.q('BEGIN')
  try{
    for(const upgrade of [birth.upgradeSaraBirthyearBindings,birth.upgradeSaraIdentifiedMenu,upgradeSaraVerificationFollowup,
      birth.upgradeSaraReadContinuity,upgradeSaraReadLogout,verifySaraLookupIndexes,upgradeSaraIdentityLookup,upgradeSaraWrittenMenu,
      upgradeSaraReviewQuestions,upgradeSaraPaymentQuestions,birth.upgradeSaraExtensionGrantPriority,birth.upgradeSaraSessionExtensions,
      upgradeSaraPaymentLinkContext,birth.upgradeSaraBirthyearOpaqueContacts,upgradeSaraHistoricalSessionExtension,
      upgradeSaraHistoricalSessionExtension,verifySaraHistoricalSessionExtension])await upgrade(f.db)
    await f.q('COMMIT')
  }catch(error){await f.q('ROLLBACK');throw error}
  await f.db.exec(`
    ALTER TABLE public."Usuario" ADD COLUMN usuario text,ADD COLUMN "claveHash" text;
    ALTER TABLE public."Credito" ADD COLUMN "clienteNombre" text;
    ALTER TABLE public."CreditoAbono" ADD COLUMN "createdAt" timestamp,ADD COLUMN "metodoPago" text,ADD COLUMN observacion text;
    CREATE TABLE public."AttentionRequest"("actorKey" text,"requestId" uuid,fingerprint text,"resultId" uuid,PRIMARY KEY("actorKey","requestId"));
    INSERT INTO public."Aliado" VALUES(42,true,'FINSERPAY');
    INSERT INTO public."Sede" VALUES(42,42,true);
    INSERT INTO public."Rol"(nombre) VALUES('SYSTEM_SARA_EXTENSION');
    INSERT INTO public."Usuario"(nombre,activo,"rolId","sedeId",usuario,"claveHash")
      SELECT 'Sara · MOVIL AI',false,id,42,'svc_sara_prorroga','!NO_LOGIN!' FROM public."Rol" WHERE nombre='SYSTEM_SARA_EXTENSION';
  `)
  await installMoraExceptionRequestSchema(f.db)
  await installAnalystMoraSchema(f.db)
}

async function authenticate(f,days,opaque,historical,primary=false){
  const chat=await f.chat(),document='90099000'+(primary?9:days),creditId=primary?979:970+days
  const amount=days===1?100:100.25
  if(opaque){
    await f.q('UPDATE public."AttentionConversation" SET phone=NULL WHERE id=$1',[chat.conversation])
    await f.q('UPDATE public."AttentionMetaBinding" SET "contactId"=$2 WHERE "conversationId"=$1',[chat.conversation,'CO.ExtensionFixture'+days])
  }
  await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
    "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
    VALUES($1,$2,'ACTIVO',$3,$4,4,'QUINCENAL','2026-10-02 12:00','2026-10-02 12:00',$5,$6,'CC','1980-01-01',$3,0,0)`,
    [creditId,primary?'LAB-0979':days===1?'0971':'LAB-0972',amount*4,amount,primary?chat.contact.slice(2):'300009900'+days,document])
  if(historical)await f.q(`UPDATE public."Credito" SET estado='GENERADO',"equalityService"='IMPORTACION_MASIVA',
    "contratoSnapshot"='{"origen":{"tipo":"IMPORTACION_MASIVA"}}' WHERE id=$1`,[creditId])
  await f.send(await chat.input('menú'),'request-document',birth.saraMenuCopy.prompt)
  const doc=await chat.input(document)
  if(primary){
    assert.equal(await f.advance(doc),'none')
    await f.send(doc,'clarification',birth.saraMenuCopy.menu)
    return {chat,creditId,sessionRef:undefined}
  }
  assert.equal(await f.advance(doc),'offer')
  const offer=await f.send(doc,'clarification',birth.birthYearCopy.offer)
  const click=await chat.input('VALIDAR IDENTIDAD',offer)
  assert.equal(await f.advance(click),'ask-year')
  const prompt=await f.send(click,'clarification',birth.readSessionPrompt)
  const year=await chat.input('1980',prompt)
  assert.equal(await f.advance(year),'verified')
  await f.send(year,'clarification',birth.saraMenuCopy.menu)
  const [session]=await f.q('SELECT session_ref FROM movil_collections_identity.birth_session WHERE verified_inbound_id=$1',[year])
  return {chat,creditId,sessionRef:session.session_ref}
}

for(const historical of [false,true])test(historical?'Sara accepts only eligible dual-marker historical credits through the exact verified 60-day extension session':'Sara requires the exact unexpired holder session and delivered commitment for one extension per confirmed installment',{timeout:300000},async()=>{
  const f=await contextFixture()
  try{
    await install(f)
    for(const days of [1,2]){
      await f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
      const opaque=days===2
      const {chat,creditId,sessionRef}=await authenticate(f,days,opaque,historical)
      const syncs=[]
      let commits=0
      const rows=()=>f.q(`SELECT "promiseAmount"::text AS amount,"promiseDate"::text AS promised,"expiresOn"::text AS expires
        FROM public."CreditMoraExceptionRequest" WHERE "creditoId"=$1 AND status='APPROVED'`,[creditId])
      const run=async(id,commit=false,ref=sessionRef,inject=null)=>{
        await f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
        // Simulate Prisma on a fresh connection with no session GUC inherited from the native reader.
        await f.q("RESET finser.sara_birthyear_mode")
        let sets=0
        const database={async $transaction(fn){
          await f.q('BEGIN')
          try{
            if(inject)await inject(f.db)
            const result=await fn({async $queryRawUnsafe(sql,...params){
              if(sql.includes('finser.sara_birthyear_mode'))sets++
              if(inject&&sql.includes('INSERT INTO "CreditMoraExceptionRequest"'))assert.fail('invalid confirmation reached the writer')
              return f.q(sql,params)
            }})
            await f.q(inject?'ROLLBACK':'COMMIT')
            return result
          }catch(error){await f.q('ROLLBACK');throw error}
        }}
        try{return await saraExtensionTurn(database,owner,id,commit,now,async credit=>syncs.push(credit),ref??undefined,()=>{commits++})}
        finally{
          assert.equal(sets,ref?1:0)
          assert.notEqual((await f.q("SELECT current_setting('finser.sara_birthyear_mode',true) AS mode"))[0].mode,'v1')
          await f.configure()
        }
      }
      const present=async(id,reply)=>{
        const bundle=await f.bundle(id)
        assert.equal(bundle?.holderYearSessionRef,sessionRef)
        assert.equal(bundle.holderYearExtension,true)
        assert.equal(bundle.historicalExtension,historical?true:undefined)
        assert.equal(bundle.supportTopic,undefined)
        assert.equal(bundle.alternateGrantRef,undefined)
        return f.send(id,'balance',reply,bundle.nativeDigest)
      }
      const balance=await chat.input('Fecha de pago?')
      assert.equal((await f.bundle(balance)).supportTopic,'next-payment')
      assert.equal((await f.bundle(balance)).historicalExtension,undefined)
      assert.equal(await run(balance,true),null)
      const request=await chat.input(days===1?'EXTENSIÓN FECHA DE PAGO':'Me puede dar una prórroga ?')
      assert.equal(await run(request,true,null),null)
      assert.equal(await run(request,true,randomUUID()),null)
      const offer=await run(request)
      const masked=days===1?'crédito ••••.\n':'crédito ••••0972.\n'
      assert.ok(offer?.includes(masked),offer)
      assert.match(offer,/1 día · 3 de octubre de 2026\n2 días · 4 de octubre de 2026$/)
      const parent=await present(request,offer)
      const selection=await chat.input(days===1?'PRÓRROGA 1 DÍA':'PRÓRROGA 2 DÍAS',parent)
      const promise=await run(selection,true)
      assert.ok(promise?.includes(masked),promise)
      const exact=days===1?'$100 el 3':'$100,25 el 4'
      assert.ok(promise?.endsWith('¿Confirmas pagar '+exact+' de octubre de 2026?'),promise)
      assert.deepEqual(await rows(),[])
      const prompt=await present(selection,promise)
      const confirm=await chat.input('CONFIRMAR PRÓRROGA',prompt)
      assert.match(await run(confirm),/pendiente de verificación/)
      assert.deepEqual(await rows(),[])
      if(days===2){
        const negative=async(sql,params=[])=>{
          await run(confirm,true,sessionRef,async tx=>{
            const result=await tx.query(sql,params)
            assert.equal(result.rowCount??result.affectedRows,1)
          })
          assert.deepEqual(await rows(),[])
        }
        await negative(`UPDATE public."AttentionMetaOutbox" SET status='failed' WHERE wamid=$1`,[prompt])
        await negative(`UPDATE movil_collections_live.control SET mode='draining' WHERE scope_ref=$1`,[owner.scopeRef])
        await negative(`UPDATE movil_collections_live.scope SET revoked_at=clock_timestamp() WHERE scope_ref=$1`,[owner.scopeRef])
        await negative(`UPDATE public."AttentionMessage" SET "replyToWamid"=$1 WHERE id=$2`,[parent,confirm])
        await negative(`UPDATE public."AttentionConversation" SET "linkedCreditId"=971 WHERE id=$1`,[chat.conversation])
        await negative(`UPDATE public."AttentionMetaBinding" SET "contactId"='573000000888' WHERE "conversationId"=$1`,[chat.conversation])
        await negative(`UPDATE public."Credito" SET "clienteDocumento"='900000001' WHERE id=$1`,[creditId])
        await negative(`UPDATE public."Credito" SET "valorCuota"=100.24 WHERE id=$1`,[creditId])
        await negative(`UPDATE public."Credito" SET "fechaPrimerPago"='2026-10-17' WHERE id=$1`,[creditId])
        if(historical){
          await negative(`UPDATE public."Credito" SET "equalityService"=NULL WHERE id=$1`,[creditId])
          await negative(`UPDATE public."Credito" SET "contratoSnapshot"=NULL WHERE id=$1`,[creditId])
          await negative(`UPDATE public."Credito" SET "fechaPrimerPago"=NULL WHERE id=$1`,[creditId])
        }
        await negative(`UPDATE movil_collections_live.turn SET birth_extension_session=NULL WHERE inbound_id=$1`,[selection])
        await negative(`UPDATE movil_collections_identity.birth_session SET created_at=created_at-interval '61 days',
          expires_at=expires_at-interval '61 days' WHERE session_ref=$1`,[sessionRef])
        await negative(`UPDATE public."AttentionMessage" SET text='Cerrar sesión' WHERE id=$1`,[balance])
        assert.deepEqual(syncs,[])
      }
      assert.equal(commits,0)
      await run(confirm,true)
      assert.equal(commits,1)
      const date='2026-10-0'+(2+days)
      assert.deepEqual(await rows(),[{amount:days===1?'100.00':'100.25',promised:date,expires:date}])
      assert.match(await run(confirm,true),/aprobada hasta el/)
      assert.equal(commits,1)
      assert.deepEqual(syncs,[creditId])
      if(opaque){
        assert.deepEqual(await f.q('SELECT phone FROM public."AttentionConversation" WHERE id=$1',[chat.conversation]),[{phone:null}])
        assert.deepEqual(await f.q('SELECT "clienteTelefono" AS phone FROM public."Credito" WHERE id=$1',[creditId]),[{phone:'300009900'+days}])
      }
      const audit=await f.q(`SELECT metadata->>'holderSessionDigest' AS digest,metadata->>'additionalWhatsAppGrant' AS grant
        FROM public."AttentionAudit" WHERE "conversationId"=$1 AND action='EXTENSION_GRANTED'`,[chat.conversation])
      assert.deepEqual(audit,[{digest:createHash('sha256').update(JSON.stringify(sessionRef)).digest('hex'),grant:null}])
      assert.equal((await f.q('SELECT count(*)::int n FROM public."CreditMoraManagementEvent" WHERE "creditoId"=$1',[creditId]))[0].n,1)
    }
    if(historical){
      await f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
      const {chat,creditId}=await authenticate(f,1,false,true,true)
      const balance=await chat.input('Fecha de pago?'),verified=await f.bundle(balance)
      assert.equal(verified?.credits[0]?.historicalImport,true)
      assert.equal(verified.historicalExtension,undefined)
      await f.send(balance,'balance','Tu próxima cuota es de $100 y vence el 2 de octubre de 2026.',verified.nativeDigest)
      const request=await chat.input('EXTENSIÓN FECHA DE PAGO')
      assert.equal((await f.bundle(request))?.historicalExtension,undefined)
      assert.deepEqual(await f.q('SELECT id FROM public."CreditMoraExceptionRequest" WHERE "creditoId"=$1',[creditId]),[])
    }
  }finally{await f.db.close()}
})
