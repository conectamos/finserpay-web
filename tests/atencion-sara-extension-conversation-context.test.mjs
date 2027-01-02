import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import path from 'node:path'
import {createJiti} from 'jiti'
import {installMoraExceptionRequestSchema} from '../scripts/mora-exception-requests-schema.mjs'
import {installAnalystMoraSchema} from '../scripts/analyst-mora-schema.mjs'
import {applySaraContextualAbonoSchema,applySaraResumeContextSchema,applySaraImageHandoffSchema} from '../scripts/movil-ai-mfin/install-collections-live.mjs'
import {installSaraDaptaDialogue,grantSaraDaptaDialogueRuntime,saraDaptaDialogueLegacyPresentationBody} from '../scripts/movil-ai-mfin/sara-dapta-dialogue.mjs'
import {saraExtensionRequestLanguageV2Body,upgradeSaraExtensionRequestLanguage} from '../scripts/movil-ai-mfin/sara-extension-request-language.mjs'
import {birthYearCopy,readSessionPrompt} from '../scripts/movil-ai-mfin/sara-birthyear-auth.mjs'

const fixtureUrl=new URL('./atencion-sara-payment-proof-context.test.mjs',import.meta.url).href
const hooks=registerHooks({load(location,options,next){
  const loaded=next(location,options)
  if(location!==fixtureUrl)return loaded
  return {...loaded,source:readFileSync(new URL(location),'utf8').replace("import test from 'node:test'","const test=()=>undefined")+'\nexport {contextFixture,install,owner}\n'}
}})
const {contextFixture,install,owner}=await import(fixtureUrl)
hooks.deregister()
const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
const oldExtensionInfo='Las prórrogas de FINSER PAY son de uno o dos días a partir del vencimiento original de la cuota, siempre que el crédito cumpla las condiciones. Si quieres solicitarla, dime que deseas una prórroga y revisamos.'
const oldGeneric='Claro, con gusto te ayudo. ¿Quieres consultar tu crédito o revisar algún pago?'
const legacyRequest='Para realizar una prórroga',fragment='Si el 6 me pagan',canonical='quiero una prorroga'
const root=path.resolve(import.meta.dirname,'..')
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}})
const {saraExtensionTurn}=await jiti.import('../lib/atencion-financial-storage.ts')
const now=()=>new Date('2026-10-02T17:00:00.000Z')

test('Sara retains a requested extension in split WhatsApp turns and stays inside the identity and selection workflow',{timeout:300000},async()=>{
 const f=await contextFixture()
 try{
  await install(f)
  await f.q('BEGIN')
  await installSaraDaptaDialogue(f.db)
  await grantSaraDaptaDialogueRuntime(f.db)
  const [presentation]=await f.q("SELECT prosrc AS body,pg_get_functiondef(oid) AS ddl FROM pg_proc WHERE oid='movil_collections_live.sara_dapta_dialogue_presentation(text,text,text,uuid,uuid)'::regprocedure")
  await f.q(presentation.ddl.replace(presentation.body,()=>saraDaptaDialogueLegacyPresentationBody))
  await applySaraContextualAbonoSchema(f.db);await applySaraResumeContextSchema(f.db);await applySaraImageHandoffSchema(f.db)
  await applySaraImageHandoffSchema(f.db)
  await f.q('COMMIT')
  await f.db.exec(`ALTER TABLE public."Usuario" ADD COLUMN usuario text,ADD COLUMN "claveHash" text;
    ALTER TABLE public."Credito" ADD COLUMN "clienteNombre" text;
    ALTER TABLE public."CreditoAbono" ADD COLUMN "createdAt" timestamp,ADD COLUMN "metodoPago" text,ADD COLUMN observacion text;
    CREATE TABLE public."AttentionRequest"("actorKey" text,"requestId" uuid,fingerprint text,"resultId" uuid,PRIMARY KEY("actorKey","requestId"));
    INSERT INTO public."Aliado" VALUES(42,true,'FINSERPAY'); INSERT INTO public."Sede" VALUES(42,42,true);
    INSERT INTO public."Rol"(nombre) VALUES('SYSTEM_SARA_EXTENSION');
    INSERT INTO public."Usuario"(nombre,activo,"rolId","sedeId",usuario,"claveHash")
      SELECT 'Sara · MOVIL AI',false,id,42,'svc_sara_prorroga','!NO_LOGIN!' FROM public."Rol" WHERE nombre='SYSTEM_SARA_EXTENSION';`)
  await installMoraExceptionRequestSchema(f.db)
  await installAnalystMoraSchema(f.db)
  const renew=()=>f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef]);await renew()
  const route=async id=>(await f.q('SELECT movil_collections_identity.sara_extension_conversation_context($1,$2,$3,$4) AS value',[...args,id]))[0].value
  const prompt=async id=>{
   const row=await f.candidate(id);assert.equal(row?.action_kind,'request-document')
   assert.match(row.reply_text,/cédula/i);assert.equal(await f.bundle(id),null)
   return f.send(id,'request-document',row.reply_text)
  }
  const due='2026-10-02'
  const primary=await f.chat(),alternate=await f.chat(),legacy=await f.chat()
  for(const [id,contact,doc] of [[1972,primary.contact,'900850412'],[1973,legacy.contact,'900850413']]){
   await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
    "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
    VALUES($1,$2,'ACTIVO',400000,100000,4,'QUINCENAL',$3,$3,$4,$5,'CC','1980-01-01',400000,0,0)`,[id,'LAB-EXT-CONTEXT-'+id,due,contact.slice(2),doc])
  }
  const counts=await f.protectedCounts()
  const engine=async(id,bundle)=>{
    await renew()
    await f.q('RESET finser.sara_birthyear_mode')
    const database={async $transaction(fn){
      await f.q('BEGIN')
      try{const response=await fn({$queryRawUnsafe:(sql,...params)=>f.q(sql,params)});await f.q('COMMIT');return response}
      catch(error){await f.q('ROLLBACK');throw error}
    }}
    let offer
    try{offer=await saraExtensionTurn(database,owner,id,true,now,async()=>assert.fail('No commitment was supplied'),bundle.holderYearSessionRef)}
    finally{assert.notEqual((await f.q("SELECT current_setting('finser.sara_birthyear_mode',true) AS mode"))[0].mode,'v1');await f.configure()}
    assert.match(offer,/1 día · 3 de octubre de 2026\n2 días · 4 de octubre de 2026$/)
    assert.equal((await f.q('SELECT count(*)::int AS count FROM "CreditMoraExceptionRequest"'))[0].count,0)
    await f.send(id,'balance',offer,bundle.nativeDigest)
  }
  // Reproduce the old deployed FAQ first. A previously sent response remains
  // valid evidence after the language fix, even though new requests route directly.
  const [natural]=await f.q(`SELECT prosrc AS body, pg_get_functiondef(oid) AS ddl FROM pg_proc WHERE oid='movil_collections_live.natural_extension_request(text)'::regprocedure`)
  await f.q(natural.ddl.replace(natural.body,()=>saraExtensionRequestLanguageV2Body))
  const oldHello=await legacy.input('Hola');await prompt(oldHello)
  const old=await legacy.input(legacyRequest)
  assert.equal((await f.candidate(old))?.action_kind,'clarification')
  const oldCopy=(await f.candidate(old))?.reply_text
  assert.ok([oldExtensionInfo,oldGeneric].includes(oldCopy))
  await f.send(old,'clarification',oldCopy)
  await upgradeSaraExtensionRequestLanguage(f.db)
  const continued=await legacy.input(fragment)
  assert.equal(await route(continued),canonical);await prompt(continued)
  const oldDoc=await legacy.input('900850413')
  const oldBundle=await f.bundle(oldDoc);assert.equal(oldBundle?.intent,'balance');assert.equal(oldBundle?.supportTopic,undefined)
  assert.deepEqual(oldBundle.credits.map(credit=>credit.id),[1973])
  await engine(oldDoc,oldBundle)
  // A contextual date after the official offer is a request to revisit
  // availability, never a selection of one of the two authorized days.
  const later=await legacy.input('Me pagan el 6')
  assert.equal(await route(later),canonical)
  const afterOffer=await f.bundle(later)
  assert.equal(afterOffer?.intent,'balance');assert.equal(afterOffer?.supportTopic,undefined)
  assert.deepEqual(afterOffer.credits.map(credit=>credit.id),[1973])
  await engine(later,afterOffer)
  // New flow: request, date in another message, document and authorized credit.
  await renew()
  const hello=await primary.input('Hola');await prompt(hello)
  const asked=await primary.input(legacyRequest);await prompt(asked)
  const salary=await primary.input(fragment)
  assert.equal(await route(salary),canonical);await prompt(salary)
  const supplied=await primary.input('900850412'),primaryBundle=await f.bundle(supplied)
  assert.equal((await f.candidate(supplied))?.action_kind,'balance')
  assert.equal(primaryBundle?.intent,'balance');assert.equal(primaryBundle?.supportTopic,undefined)
  assert.deepEqual(primaryBundle.credits.map(credit=>credit.id),[1972])
  await engine(supplied,primaryBundle)
  // Alternate origin: it must authenticate the holder; next year answer
  // resumes the contextual request, instead of a generic inquiry.
  await renew()
  await prompt(await alternate.input(legacyRequest))
  const hardship=await alternate.input('Me consignan el viernes');assert.equal(await route(hardship),canonical);await prompt(hardship)
  const doc=await alternate.input('900850412');assert.equal(await f.bundle(doc),null)
  assert.equal(await f.advance(doc),'offer')
  const offer=await f.send(doc,'clarification',birthYearCopy.offer)
  const click=await alternate.input('VALIDAR IDENTIDAD',offer);assert.equal(await f.advance(click),'ask-year')
  const yearPrompt=await f.send(click,'clarification',readSessionPrompt)
  const year=await alternate.input('Nací en 1980',yearPrompt);assert.equal(await f.advance(year),'verified')
  const verified=await f.bundle(year);assert.equal(verified?.holderYearExtension,true)
  assert.equal(verified?.supportTopic,undefined);assert.deepEqual(verified.credits.map(credit=>credit.id),[1972])
  assert.ok((await f.worker('SELECT * FROM movil_collections_live.observe($1,$2,$3)',args)).some(row=>row.inbound_id===year&&row.action_kind==='balance'))
  await engine(year,verified)
  const alreadyVerified=await alternate.input(legacyRequest),current=await f.bundle(alreadyVerified)
  assert.equal(current?.holderYearExtension,true)
  await engine(alreadyVerified,current)
  const confirmedContext=await alternate.input('Hasta el 8'),currentDate=await f.bundle(confirmedContext)
  assert.equal(await route(confirmedContext),canonical)
  assert.equal(currentDate?.holderYearExtension,true)
  assert.deepEqual(currentDate.credits.map(credit=>credit.id),[1972])
  await engine(confirmedContext,currentDate)
  // Fresh or switched subjects do not turn salary dates into requests.
  const other=await f.chat(),isolated=await other.input(fragment)
  assert.equal(await route(isolated),null);assert.equal(await f.bundle(isolated),null)
  await other.input(legacyRequest)
  await other.input('Quiero conocer mis cuotas pendientes')
  const unrelated=await other.input('Me pagan el viernes')
  assert.equal(await route(unrelated),null)
  const noConfirm=await other.input('CONFIRMAR PRÓRROGA')
  assert.equal(await route(noConfirm),null);assert.equal(await f.bundle(noConfirm),null)
  assert.deepEqual(await f.protectedCounts(),counts.map(row=>({...row,event_count:row.event_count+3,session_count:row.session_count+1})))
 }finally{await f.db.close()}
})
