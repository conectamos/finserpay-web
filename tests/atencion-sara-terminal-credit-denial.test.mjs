import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {upgradeSaraHypotheticalPayment} from '../scripts/movil-ai-mfin/sara-hypothetical-payment.mjs'
import {upgradeSaraResumeContext} from '../scripts/movil-ai-mfin/sara-resume-context.mjs'
import {upgradeSaraImageHandoff,upgradeSaraImageCourtesy,upgradeSaraConversationState,verifySaraConversationState,saraLegacyCreditDenial,saraTerminalCreditDenial} from '../scripts/movil-ai-mfin/sara-image-handoff.mjs'
import {upgradeSaraImageHandoffQueue} from '../scripts/movil-ai-mfin/sara-image-handoff-queue.mjs'
import {upgradeSaraExtensionRequestLanguage} from '../scripts/movil-ai-mfin/sara-extension-request-language.mjs'
import {upgradeSaraIdentityContinuity,verifySaraIdentityContinuity} from '../scripts/movil-ai-mfin/sara-identity-continuity.mjs'
import {upgradeSaraFinancingContext,verifySaraFinancingContext} from '../scripts/movil-ai-mfin/sara-financing-context.mjs'
import {upgradeSaraTerminalCreditDenial,verifySaraTerminalCreditDenial} from '../scripts/movil-ai-mfin/sara-terminal-credit-denial.mjs'
import {upgradeSaraReadContinuity} from '../scripts/movil-ai-mfin/sara-birthyear-auth.mjs'

const fixtureUrl=new URL('./atencion-sara-hypothetical-payment.test.mjs',import.meta.url).href
const hooks=registerHooks({load(location,options,next){
 const loaded=next(location,options)
 if(location!==fixtureUrl)return loaded
 return {...loaded,source:readFileSync(new URL(location),'utf8').replace("import test from 'node:test'","const test=()=>undefined")+'\nexport {contextFixture,install,owner}'}
}})
const {contextFixture,install,owner}=await import(fixtureUrl)
hooks.deregister()
const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]

test('terminal unverifiable credit uses an actionable neutral denial and cannot send the prior portal fallback',{timeout:240000},async()=>{
 const f=await contextFixture()
 try{
  await f.db.exec(`ALTER TABLE public."AttentionConversation" ADD COLUMN "closedAt" timestamptz;
   ALTER TABLE public."AttentionConversation" ADD COLUMN "assigneeName" text;`)
  await install(f)
  await f.q('BEGIN')
  for(const step of [upgradeSaraHypotheticalPayment,upgradeSaraResumeContext,upgradeSaraImageHandoff,upgradeSaraImageHandoffQueue,
   upgradeSaraImageCourtesy,upgradeSaraConversationState,upgradeSaraExtensionRequestLanguage,upgradeSaraIdentityContinuity,upgradeSaraFinancingContext])await step(f.db)
  await f.q('COMMIT')
  await f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
  const unknown=await f.chat(),firstUnknown=await unknown.input('Cuántas cuotas debo'),unknownPrompt=await f.candidate(firstUnknown)
  await f.send(firstUnknown,unknownPrompt.action_kind,unknownPrompt.reply_text)
  const unknownId=await unknown.input('900875141'),unknownBefore=await f.candidate(unknownId)
  assert.equal(unknownBefore?.action_kind,'clarification')
  assert.equal(await f.bundle(unknownId),null)
  async function balanceFixture(creditId,document){
   const chat=await f.chat(),first=await chat.input('Cuántas cuotas debo'),request=await f.candidate(first)
   assert.equal(request?.action_kind,'request-document')
   const due=new Date(Date.now()+14*86400000).toISOString().slice(0,10)
   await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
    "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
    VALUES($1,$2,'ACTIVO',300000,100000,3,'QUINCENAL',$3,$3,$4,$5,'CC','1980-01-01',240000,45000,15000)`,[creditId,'LAB-TERMINAL-'+creditId,due,chat.contact.slice(2),document])
   await f.send(first,request.action_kind,request.reply_text)
   const id=await chat.input(document),row=await f.candidate(id)
   assert.equal(row?.action_kind,'balance')
   assert.ok((await f.bundle(id))?.nativeDigest)
   return row
  }
  const old=await balanceFixture(987,'900875142'),current=await balanceFixture(988,'900875143')
  const before=await f.protectedCounts()
  const reserve=(row,copy)=>f.worker('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
   [...args,row.inbound_id,row.conversation_version,'TERMINAL-'+row.inbound_id,'e'.repeat(64),'clarification',copy,null,null])
  const [prior]=await reserve(old,saraLegacyCreditDenial)
  assert.equal(prior?.result,'reserved')
  await f.q('BEGIN')
  await upgradeSaraTerminalCreditDenial(f.db);await upgradeSaraTerminalCreditDenial(f.db)
  await f.q('COMMIT')
  await verifySaraTerminalCreditDenial(f.db)
  await verifySaraConversationState(f.db)
  await verifySaraIdentityContinuity(f.db)
  await verifySaraFinancingContext(f.db)
  await upgradeSaraReadContinuity(f.db)
  const unknownAfter=await f.candidate(unknownId)
  assert.equal(unknownAfter?.action_kind,'clarification')
  assert.equal(unknownAfter.reply_text,unknownBefore.reply_text===saraLegacyCreditDenial?saraTerminalCreditDenial:unknownBefore.reply_text)
  assert.notEqual(unknownAfter.reply_text,saraLegacyCreditDenial)
  assert.equal((await f.worker('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...args,prior.outbox_id,prior.lease_token]))[0].ok,false)
  assert.deepEqual(await reserve(current,saraLegacyCreditDenial),[])
  const [out]=await reserve(current,saraTerminalCreditDenial)
  assert.equal(out?.result,'reserved')
  assert.equal((await f.worker('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...args,out.outbox_id,out.lease_token]))[0].ok,true)
  const [saved]=await f.q('SELECT text FROM public."AttentionMetaOutbox" WHERE id=$1',[out.outbox_id])
  assert.equal(saved.text,saraTerminalCreditDenial)
  assert.doesNotMatch(saved.text,/https:|finserpay\.com|cuotas pendientes|Validar identidad/i)
  assert.deepEqual(await f.protectedCounts(),before)
 }finally{await f.db.close()}
})
