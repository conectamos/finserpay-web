import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'
import { upgradeSaraHypotheticalPayment } from '../scripts/movil-ai-mfin/sara-hypothetical-payment.mjs'
import { upgradeSaraResumeContext } from '../scripts/movil-ai-mfin/sara-resume-context.mjs'
import { upgradeSaraImageHandoff, upgradeSaraImageCourtesy, upgradeSaraConversationState } from '../scripts/movil-ai-mfin/sara-image-handoff.mjs'
import { upgradeSaraImageHandoffQueue } from '../scripts/movil-ai-mfin/sara-image-handoff-queue.mjs'
import { upgradeSaraCreditReadPlanner } from '../scripts/movil-ai-mfin/sara-credit-read-planner.mjs'
import { upgradeSaraIdentityContinuity,verifySaraIdentityContinuity } from '../scripts/movil-ai-mfin/sara-identity-continuity.mjs'
import { upgradeSaraExtensionRequestLanguage } from '../scripts/movil-ai-mfin/sara-extension-request-language.mjs'
import { birthYearCopy,readSessionPrompt,saraMenuCopy } from '../scripts/movil-ai-mfin/sara-birthyear-auth.mjs'

const fixtureUrl=new URL('./atencion-sara-hypothetical-payment.test.mjs',import.meta.url).href
const hooks=registerHooks({load(location,options,next){
  const loaded=next(location,options)
  if(location!==fixtureUrl)return loaded
  return {...loaded,source:readFileSync(new URL(location),'utf8').replace("import test from 'node:test'",'const test=()=>undefined')+'\nexport {contextFixture,install,owner}'}
}})
const {contextFixture,install,owner}=await import(fixtureUrl)
hooks.deregister()
const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]

test('accepted identity prompts, contiguous requests and inline documents retain the canonical extension context', {timeout:300000},async()=>{
  const f=await contextFixture()
  try{
    await install(f)
    await f.db.exec(`ALTER TABLE public."AttentionConversation" ADD COLUMN "closedAt" timestamptz; ALTER TABLE public."AttentionConversation" ADD COLUMN "assigneeName" text;`)
    await f.q('BEGIN')
    for(const upgrade of [upgradeSaraHypotheticalPayment,upgradeSaraResumeContext,upgradeSaraImageHandoff,upgradeSaraImageHandoffQueue,upgradeSaraImageCourtesy,upgradeSaraConversationState,upgradeSaraCreditReadPlanner])await upgrade(f.db)
    await f.q('COMMIT')
    const primary=await f.chat(),doc='900851102',due=new Date(Date.now()+14*86400000).toISOString().slice(0,10)
    await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago","clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza") VALUES(978,'LAB-CONTINUITY','ACTIVO',300000,100000,3,'QUINCENAL',$1,$1,$2,$3,'CC','1980-01-01',240000,45000,15000)`,[due,primary.contact.slice(2),doc])
    async function renew(){await f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])}
    async function markStatus(inbound,status){
      const [record]=await f.q(`UPDATE public."AttentionMetaOutbox" o SET status=$1 FROM movil_collections_live.turn t WHERE t.outbox_id=o.id AND t.inbound_id=$2 RETURNING o."messageId" AS id`,[status,inbound]);
      await f.q('UPDATE public."AttentionMessage" SET "deliveryStatus"=$1 WHERE id=$2',[status,record.id])
    }
    async function prompt(chat,status){
      const id=await chat.input('Hola'),row=await f.candidate(id)
      assert.equal(row?.action_kind,'request-document')
      await f.send(id,row.action_kind,row.reply_text)
      await markStatus(id,status)
      return id
    }
    async function offered(id){
      assert.equal((await f.candidate(id))?.reply_text,birthYearCopy.offer)
      assert.equal(await f.bundle(id),null)
      assert.equal(await f.advance(id),'offer')
      const wamid=await f.send(id,'clarification',birthYearCopy.offer)
      await markStatus(id,'accepted')
      return wamid
    }
    await renew()
    const legacy=await f.chat()
    await prompt(legacy,'accepted')
    const legacyDoc=await legacy.input(doc)
    assert.equal((await f.candidate(legacyDoc))?.action_kind,'balance','77798bfc incorrectly routed the document to an unauthenticated balance')
    assert.equal(await f.bundle(legacyDoc),null)
    const [legacyContext]=await f.q('SELECT * FROM movil_collections_identity.birth_document_context($1,$2,$3,$4)',[...args,legacyDoc])
    assert.equal(legacyContext,undefined)
    const legacyAnswered=await f.chat()
    await prompt(legacyAnswered,'accepted')
    const oldDocument=await legacyAnswered.input(doc),oldRow=await f.candidate(oldDocument)
    assert.equal(oldRow?.action_kind,'balance')
    const oldCopy='Gracias. Para consultar esa información necesito confirmar que tienes acceso al crédito. Puedes revisarla en https://finserpay.com/clientes.'
    const [out]=await f.worker('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',[...args,oldDocument,oldRow.conversation_version,'IDENTITY-LEGACY-'+oldDocument,'e'.repeat(64),'clarification',oldCopy,null,null])
    assert.equal(out?.result,'reserved')
    assert.equal((await f.worker('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...args,out.outbox_id,out.lease_token]))[0].ok,true)
    assert.equal((await f.worker('SELECT movil_collections_live.finish_send($1,$2,$3,$4,$5,$6,false) AS state',[...args,out.outbox_id,out.lease_token,'wamid.identity.legacy.lab']))[0].state,'accepted')
    await f.q('BEGIN')
    await upgradeSaraExtensionRequestLanguage(f.db)
    await upgradeSaraIdentityContinuity(f.db)
    await upgradeSaraIdentityContinuity(f.db)
    await verifySaraIdentityContinuity(f.db)
    await f.q('COMMIT')
    await renew()
    await offered(await legacyAnswered.input('Sara es que necesitaba hasta el 5 para poder pagar la cuota del teléfono ya que me toca mañana y me pagan el 5'))
    const offer=await offered(legacyDoc)
    const click=await legacy.input('VALIDAR IDENTIDAD',offer)
    assert.equal(await f.advance(click),'ask-year')
    const yearPrompt=await f.send(click,'clarification',readSessionPrompt)
    await markStatus(click,'sent')
    const year=await legacy.input('1980',yearPrompt)
    assert.equal(await f.advance(year),'verified')
    const menu=await f.candidate(year)
    assert.equal(menu?.reply_text,saraMenuCopy.menu)
    await f.send(year,'clarification',menu.reply_text)
    const extension=await legacy.input('Quiero una prórroga')
    assert.equal((await f.candidate(extension))?.action_kind,'balance')
    assert.match((await f.bundle(extension))?.holderYearSessionRef??'',/^[0-9a-f-]{36}$/)

    await renew()
    await prompt(primary,'sent')
    const primaryDoc=await primary.input(doc)
    assert.equal((await f.candidate(primaryDoc))?.reply_text,saraMenuCopy.menu)
    assert.equal(await f.advance(primaryDoc),'none')
    await f.send(primaryDoc,'clarification',saraMenuCopy.menu)
    await markStatus(primaryDoc,'accepted')
    const primaryExtension=await primary.input('Quiero una prórroga')
    assert.equal((await f.candidate(primaryExtension))?.action_kind,'balance')
    assert.deepEqual((await f.bundle(primaryExtension))?.credits.map(credit=>credit.id),[978])

    await renew()
    const fast=await f.chat()
    await fast.input('Quiero prórroga por favor')
    await offered(await fast.input(doc))
    const inlineChat=await f.chat(),inlineText='Hola, hoy vence mi cuota si Porfavor me dan una porroga hoy festivo y mañana domingo no tengo donde pagar adicional a eso mis pagos se corrieron en mi trabajo como lo he manifestado Porfavor lo agradezco de corazón para que no me suspendan ya que desde acá trabajo\n'+doc+'\nNombre Ficticio'
    const [parsed]=await f.q('SELECT movil_collections_identity.sara_document_text($1) AS document',[inlineText])
    assert.equal(parsed.document,doc)
    await offered(await inlineChat.input(inlineText))
    for(const text of ['Quiero una prórroga\n'+doc+'\n123456789012345\nNombre Ficticio','Quiero una prórroga\n3001234567\nNombre Ficticio','Gracias\n'+doc+'\nNombre Ficticio']){
      assert.equal((await f.q('SELECT movil_collections_identity.sara_document_text($1) AS document',[text]))[0].document,null)
    }
    await renew()
    const inlinePrimary=await primary.input(inlineText)
    assert.equal((await f.candidate(inlinePrimary))?.action_kind,'balance')
    assert.deepEqual((await f.bundle(inlinePrimary))?.credits.map(credit=>credit.id),[978])
  }finally{await f.db.close()}
})
