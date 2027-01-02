import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {fileURLToPath} from 'node:url'
import {createJiti} from 'jiti'
import {applySaraContextualAbonoSchema,applySaraResumeContextSchema,applySaraImageHandoffSchema} from '../scripts/movil-ai-mfin/install-collections-live.mjs'
import {installSaraDaptaDialogue,grantSaraDaptaDialogueRuntime,saraDaptaDialogueLegacyPresentationBody} from '../scripts/movil-ai-mfin/sara-dapta-dialogue.mjs'

const jiti=createJiti(import.meta.url,{alias:{'@':fileURLToPath(new URL('..',import.meta.url))}})
const {createVerifiedHolderCreditSource}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context.ts')
const {officialCreditPlanPorts}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context-native.ts')
const {collectionsAccountSummary}=await jiti.import('../lib/integraciones/movil-ai/collections-live/account-summary.ts')
const fixtureUrl=new URL('./atencion-sara-payment-proof-context.test.mjs',import.meta.url).href
const hooks=registerHooks({load(location,options,next){
 const loaded=next(location,options)
 if(location!==fixtureUrl)return loaded
 return {...loaded,source:readFileSync(new URL(location),'utf8').replace("import test from 'node:test'","const test=()=>undefined")+'\nexport {contextFixture,install,owner}\n'}
}})
const {contextFixture,install,owner}=await import(fixtureUrl)
hooks.deregister()
const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]

test('Sara follows split interest questions with official amounts and no generic loop',{timeout:240000},async()=>{
 const f=await contextFixture()
 try{
  await install(f)
  await f.q('BEGIN')
  await installSaraDaptaDialogue(f.db)
  await grantSaraDaptaDialogueRuntime(f.db)
  const [presentation]=await f.q("SELECT prosrc AS body,pg_get_functiondef(oid) AS ddl FROM pg_proc WHERE oid='movil_collections_live.sara_dapta_dialogue_presentation(text,text,text,uuid,uuid)'::regprocedure")
  await f.q(presentation.ddl.replace(presentation.body,()=>saraDaptaDialogueLegacyPresentationBody))
  await applySaraContextualAbonoSchema(f.db);await applySaraResumeContextSchema(f.db);await applySaraImageHandoffSchema(f.db)
  await f.q('COMMIT')
  const renew=()=>f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef]);await renew()
  const primary=await f.chat(),unrelated=await f.chat(),alternate=await f.chat(),document='900850416',due=new Date(Date.now()+14*86400000).toISOString().slice(0,10)
  await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
     "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
     VALUES(972,'LAB-FINANCING-COST','ACTIVO',3200000,160000,20,'QUINCENAL',$1,$1,$2,$3,'CC','1980-01-01',2000000,800000,400000)`,[due,primary.contact.slice(2),document])
  const protectedBefore=await f.protectedCounts()
  const route=async id=>(await f.q('SELECT movil_collections_identity.sara_financing_context($1,$2,$3,$4) AS value',[...args,id]))[0].value
  const reply=async (id,access='primary')=>{
    const native=await f.candidate(id);assert.equal(native?.action_kind,'balance')
    const bundle=await f.bundle(id);assert.ok(bundle?.nativeDigest)
    assert.deepEqual(bundle.credits.map(c=>c.id),[972]);assert.equal(bundle.supportTopic,'financing-cost')
    const holder=createVerifiedHolderCreditSource({enabled:true,birthyearEnabled:true,reader:{read:async()=>bundle},canonical:officialCreditPlanPorts,referenceKey:Buffer.alloc(32,5)})
    const ready=await holder.read(owner,id,'LAB-FINANCING-REQUEST');assert.equal(ready.status,'ready',ready.reason)
    assert.equal(ready.contactAccess,access)
    const message=collectionsAccountSummary(ready.context.source.creditos,ready.contactAccess,ready.supportTopic)
    assert.match(message,/costo de la financiación/);assert.match(message,/3\.200\.000/);assert.match(message,/2\.000\.000/)
    assert.doesNotMatch(message,/cédula|Cuéntame|Quieres consultar/i)
    await f.send(id,'balance',message,bundle.nativeDigest)
    return message
  }
  const inquiry=await primary.input('Cuánto debo en total')
  await f.send(inquiry,'request-document',(await f.candidate(inquiry)).reply_text)
  const cc=await primary.input(document),initial=await f.bundle(cc)
  assert.ok(initial?.nativeDigest)
  await f.send(cc,'balance','Te quedan 20 cuotas pendientes por un total de $3.200.000. También puedes liquidarlo hoy por $2.000.000.',initial.nativeDigest)
  // A complaint arrives in two WhatsApp messages before the next worker pass.
  await primary.input('No entiendo por qué se sube')
  const short=await primary.input('Tanto')
  assert.equal(await route(short),'por que tanto interes del credito')
  await reply(short)
  const typo=await primary.input('Ineteres')
  const [recognized]=await f.q("SELECT movil_collections_live.account_question_topic('Ineteres') AS topic")
  assert.equal(recognized.topic,'financing-cost')
  assert.equal(await route(typo),'silent')
  const solution=await primary.input('Qué solución')
  assert.equal(await route(solution),'por que tanto interes del credito')
  await reply(solution)
  for(const text of ['Si el celular','Estaba en 2.700']){
    const id=await primary.input(text);assert.equal(await route(id),'silent',text)
    assert.equal(await f.candidate(id),undefined);assert.equal(await f.bundle(id),null)
  }
  const question=await primary.input('No entiendo por qué tanto interés')
  await reply(question)
  const next=await primary.input('Fecha de pago');assert.equal(await route(next),null)
  assert.equal((await f.bundle(next))?.supportTopic,'next-payment')
  const isolated=await unrelated.input('Tanto')
  assert.equal(await route(isolated),null);assert.equal(await f.bundle(isolated),null)
  const unknown=await unrelated.input('No entiendo por qué tanto interés')
  assert.equal(await f.bundle(unknown),null);assert.equal((await f.candidate(unknown))?.action_kind,'request-document')
  await renew()
  const ask=await alternate.input('Cuánto debo en total')
  await f.send(ask,'request-document',(await f.candidate(ask)).reply_text)
  const alternateDocument=await alternate.input(document)
  assert.equal(await f.advance(alternateDocument),'offer')
  const offer=await f.send(alternateDocument,'clarification',(await f.candidate(alternateDocument)).reply_text)
  const click=await alternate.input('VALIDAR IDENTIDAD',offer)
  assert.equal(await f.advance(click),'ask-year')
  await f.send(click,'clarification',(await f.candidate(click)).reply_text)
  const year=await alternate.input('1980');assert.equal(await f.advance(year),'verified')
  const authorized=await f.bundle(year);assert.ok(authorized.holderYearSessionRef)
  await f.send(year,'balance','Te quedan 20 cuotas pendientes por un total de $3.200.000.',authorized.nativeDigest)
  await alternate.input('No entiendo por qué se sube')
  const alternateShort=await alternate.input('Tanto')
  assert.equal(await route(alternateShort),'por que tanto interes del credito')
  await reply(alternateShort,'session')
  const [stages]=await f.q(`SELECT movil_collections_model.dialogue_stage('balance','','¿Por qué cobran tanto interés en mi crédito?') AS finance,
    movil_collections_model.dialogue_stage('balance','','Necesitaba hasta el 5 para pagar la cuota') AS extension`)
  assert.deepEqual(stages,{finance:'credit-summary',extension:'extension'})
  assert.deepEqual(await f.protectedCounts(),protectedBefore.map(counts=>({...counts,event_count:counts.event_count+3,session_count:counts.session_count+1})))
 }finally{await f.db.close()}
})
