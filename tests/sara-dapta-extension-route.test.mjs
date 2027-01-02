import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {fileURLToPath} from 'node:url'
import path from 'node:path'
import {createJiti} from 'jiti'
import {installMoraExceptionRequestSchema} from '../scripts/mora-exception-requests-schema.mjs'
import {installAnalystMoraSchema} from '../scripts/analyst-mora-schema.mjs'
import {upgradeSaraDaptaPaymentReadTopics,upgradeSaraDaptaExtensionReadRoute,verifySaraDaptaContext} from '../scripts/movil-ai-mfin/sara-dapta-context.mjs'
import {installSaraDaptaDialogue,grantSaraDaptaDialogueRuntime} from '../scripts/movil-ai-mfin/sara-dapta-dialogue.mjs'

const fixtureUrl=new URL('./atencion-sara-payment-proof-context.test.mjs',import.meta.url).href
const hooks=registerHooks({load(location,options,next){
  const loaded=next(location,options)
  if(location!==fixtureUrl)return loaded
  return {...loaded,source:readFileSync(new URL(location),'utf8').replace("import test from 'node:test'","const test=()=>undefined")+'\nexport {contextFixture,install,owner}\n'}
}})
const {contextFixture,install,owner}=await import(fixtureUrl)
hooks.deregister()
const root=fileURLToPath(new URL('..',import.meta.url))
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}})
const {createSaraDaptaDialogueModel}=await jiti.import('../lib/integraciones/movil-ai/collections-live/sara-dapta-dialogue-model.ts')
const {saraExtensionTurn}=await jiti.import('../lib/atencion-financial-storage.ts')
const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
const endpoint='https://api.dapta.ai/api/7496b9a3ee788b2c/finser-pay-motor-conversacional-movil-ai-produccion'
const flowUrl=endpoint+'?x-api-key=Il1GJ-'+'R'.repeat(38)

test('Dapta extension request reaches the verified native holder after a real document prompt; provider cannot confer authority',{timeout:240000},async()=>{
  const f=await contextFixture()
  try{
    await install(f)
    await f.q('BEGIN')
    await installSaraDaptaDialogue(f.db);await grantSaraDaptaDialogueRuntime(f.db)
    await upgradeSaraDaptaPaymentReadTopics(f.db)
    await upgradeSaraDaptaExtensionReadRoute(f.db);await upgradeSaraDaptaExtensionReadRoute(f.db)
    await f.q('COMMIT')
    assert.equal(await verifySaraDaptaContext(f.db,{access:'active',requireExtensionReadRoute:true}),true)
    await f.db.exec(`ALTER TABLE public."Usuario" ADD COLUMN IF NOT EXISTS usuario text,ADD COLUMN IF NOT EXISTS "claveHash" text;
      ALTER TABLE public."Credito" ADD COLUMN IF NOT EXISTS "clienteNombre" text;
      ALTER TABLE public."CreditoAbono" ADD COLUMN IF NOT EXISTS "createdAt" timestamp,ADD COLUMN IF NOT EXISTS "metodoPago" text,ADD COLUMN IF NOT EXISTS observacion text;
      CREATE TABLE public."AttentionRequest"("actorKey" text,"requestId" uuid,fingerprint text,"resultId" uuid,PRIMARY KEY("actorKey","requestId"));
      INSERT INTO public."Aliado" VALUES(42,true,'FINSERPAY'); INSERT INTO public."Sede" VALUES(42,42,true);
      INSERT INTO public."Rol"(nombre) VALUES('SYSTEM_SARA_EXTENSION');
      INSERT INTO public."Usuario"(nombre,activo,"rolId","sedeId",usuario,"claveHash")
        SELECT 'Sara · MOVIL AI',false,id,42,'svc_sara_prorroga','!NO_LOGIN!' FROM public."Rol" WHERE nombre='SYSTEM_SARA_EXTENSION';`)
    await installMoraExceptionRequestSchema(f.db);await installAnalystMoraSchema(f.db)
    await f.q("SELECT set_config('finser.sara_dialogue_mode','v2',false)")
    await f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
    const chat=await f.chat(),doc='900852301',due='2026-10-02'
    await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
      "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
      VALUES(991,'LAB-DAPTA-EXTENSION','ACTIVO',400000,100000,4,'QUINCENAL',$1,$1,$2,$3,'CC','1980-01-01',400000,0,0)`,[due,chat.contact.slice(2),doc])
    const before=await f.protectedCounts(),request=await chat.input('Me pueden esperar al lunes para hacer el pago'),generic=await f.candidate(request)
    assert.equal(generic?.action_kind,'clarification')
    assert.equal(await f.bundle(request),null)
    const calls=[]
    const model=createSaraDaptaDialogueModel({enabled:true,flowUrl,dailyCredits:100,query:(_op,sql,params)=>f.worker(sql,params),fetchImpl:async(url,init)=>{
      assert.equal(url,endpoint)
      const body=JSON.parse(JSON.parse(init.body).payload)
      assert.doesNotMatch(JSON.stringify(body.messages),/\d|LAB-DAPTA|@/)
      calls.push(body)
      return new Response(JSON.stringify({result:{version:2,intent:'extension',lead:null,closing:null}}),{headers:{'content-type':'application/json'}})
    }})
    assert.equal(await model.prepare(owner,generic),true)
    assert.equal(calls.length,1)
    assert.match(calls[0].messages.at(-1).text,/esperar/)
    const prompt=await f.candidate(request)
    assert.equal(prompt?.action_kind,'request-document')
    assert.equal(prompt.reply_text,'Claro, compárteme tu número de cédula para revisar tu crédito.')
    const wamid=await f.send(request,prompt.action_kind,prompt.reply_text)
    const direct=async()=>(await f.q('SELECT movil_collections_identity.sara_dapta_context_direct_request($1,$2,$3,$4) AS topic',[...args,request]))[0].topic
    assert.equal(await direct(),'Quiero una prórroga')
    const [out]=await f.q('SELECT id,"messageId" FROM public."AttentionMetaOutbox" WHERE wamid=$1',[wamid])
    for(const status of ['accepted','sent']){
      await f.q('UPDATE public."AttentionMetaOutbox" SET status=$2 WHERE id=$1',[out.id,status])
      await f.q('UPDATE public."AttentionMessage" SET "deliveryStatus"=$2 WHERE id=$1',[out.messageId,status])
      assert.equal(await direct(),'Quiero una prórroga',status)
    }
    await f.q('UPDATE public."AttentionMessage" SET "externalId"=$2 WHERE id=$1',[out.messageId,'meta:forged'])
    assert.equal(await direct(),null,'accepted status alone is insufficient')
    await f.q('UPDATE public."AttentionMessage" SET "externalId"=$2,"deliveryStatus"=$3 WHERE id=$1',[out.messageId,'meta:'+wamid,'delivered'])
    await f.q('UPDATE public."AttentionMetaOutbox" SET status=$2 WHERE id=$1',[out.id,'delivered'])
    const supplied=await chat.input(doc,wamid),bundle=await f.bundle(supplied)
    assert.equal(bundle?.intent,'balance')
    assert.equal(bundle?.supportTopic??null,null,'native extension is an eligibility operation, not a read query')
    assert.deepEqual(bundle.credits.map(item=>item.id),[991])
    assert.equal((await f.candidate(supplied))?.action_kind,'balance')
    // Real financial eligibility engine, with permission to commit but no
    // confirmed commitment. It must only produce the official dated offer.
    await f.q('RESET finser.sara_birthyear_mode')
    const database={async $transaction(fn){
      await f.q('BEGIN')
      try{const result=await fn({$queryRawUnsafe:(sql,...params)=>f.q(sql,params)});await f.q('COMMIT');return result}
      catch(error){await f.q('ROLLBACK');throw error}
    }}
    let extensionOffer
    try{extensionOffer=await saraExtensionTurn(database,owner,supplied,true,()=>new Date('2026-10-02T17:00:00.000Z'),async()=>assert.fail('No commitment supplied'))}
    finally{await f.configure()}
    assert.match(extensionOffer,/1 día · 3 de octubre de 2026\n2 días · 4 de octubre de 2026$/)
    assert.equal((await f.q('SELECT count(*)::int AS count FROM "CreditMoraExceptionRequest"'))[0].count,0)
    for(const text of ['que es una prorroga','no quiero una prorroga','cuanto dura una extension','hola']){
      const [evidence]=await f.q('SELECT movil_collections_model.context_evidence($1,$2::jsonb) AS allowed',['extension',JSON.stringify([{role:'user',text}])])
      assert.equal(evidence.allowed,false,text)
    }
    assert.deepEqual(await f.protectedCounts(),before,'a model request cannot grant or modify a credit or payment')
  }finally{await f.db.close()}
})
