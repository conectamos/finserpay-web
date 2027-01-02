import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {registerHooks} from 'node:module'
import {applySaraContextualAbonoSchema,applySaraResumeContextSchema,applySaraImageHandoffSchema} from '../scripts/movil-ai-mfin/install-collections-live.mjs'
import {installSaraDaptaDialogue,grantSaraDaptaDialogueRuntime,saraDaptaDialogueLegacyPresentationBody} from '../scripts/movil-ai-mfin/sara-dapta-dialogue.mjs'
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

test('Sara recognizes a prórroga request and typed birth year from exact Meta alternate recipient variants',{timeout:360000},async t=>{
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
  const due=new Date(Date.now()+14*86400000).toISOString().slice(0,10)
  const identities=id=>f.q('SELECT contact_key FROM movil_collections_identity.birth_inbound($1,$2,$3,$4)',[...args,id])
  const context=id=>f.q('SELECT document FROM movil_collections_identity.birth_document_context($1,$2,$3,$4)',[...args,id])
  async function mark(id,status){
   const [out]=await f.q(`UPDATE public."AttentionMetaOutbox" o SET status=$1,"deliveryAt"=NULL FROM movil_collections_live.turn t WHERE t.outbox_id=o.id AND t.inbound_id=$2 RETURNING o."messageId" AS id`,[status,id])
   await f.q('UPDATE public."AttentionMessage" SET "deliveryStatus"=$1 WHERE id=$2',[status,out.id])
  }
  let creditId=992
  for(const [mode,status,coarse] of [['opaque','accepted',true],['mixed','delivered',true],['opaque','delivered'],['opaque','accepted'],['mixed','accepted'],['phone','sent']]){
   await t.test(mode+' '+status+(coarse?' same provider second':''),async()=>{
   await renew()
   creditId++
   const primary=await f.chat(),doc='900850'+creditId
   await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago","clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza") VALUES($1,$2,'ACTIVO',300000,100000,3,'QUINCENAL',$3,$3,$4,$5,'CC','1980-01-01',240000,45000,15000)`,[creditId,'LAB-OPAQUE-CONTINUITY-'+creditId,due,primary.contact.slice(2),doc])
   const chat=await f.chat(),opaque='CO.LabIdentity'+mode+status+(coarse?'Coarse':'')
   const [binding]=await f.q('SELECT "phoneNumberId","wabaId" FROM public."AttentionMetaBinding" WHERE "conversationId"=$1',[chat.conversation])
   if(mode==='opaque'){
    await f.q('UPDATE public."AttentionConversation" SET phone=NULL WHERE id=$1',[chat.conversation])
    await f.q('DELETE FROM public."AttentionMetaBinding" WHERE "conversationId"=$1',[chat.conversation])
   }
   if(mode!=='phone')await f.q('INSERT INTO public."AttentionMetaBinding" VALUES($1,$2,$3,$4)',[chat.conversation,binding.phoneNumberId,binding.wabaId,opaque])
   if(!coarse){
    const inquiryText='Una prórroga ósea una espera de mi pago hasta el 5'
    const inquiry=await chat.input(inquiryText),request=await f.candidate(inquiry)
    assert.equal(request?.action_kind,'request-document',mode+' '+status)
    await f.send(inquiry,request.action_kind,request.reply_text)
   }
   const second=await chat.input('Deseo una prórroga'),prompt=await f.candidate(second)
   assert.equal(prompt?.action_kind,'request-document',mode+' '+status)
   const documentPrompt=await f.send(second,prompt.action_kind,prompt.reply_text)
   await mark(second,status)
   const cc=await chat.input(doc,coarse?documentPrompt:null)
   if(coarse){
    const [base]=await f.q(`SELECT date_trunc('second',clock_timestamp())-interval '1 second' AS ts`)
    const [out]=await f.q(`UPDATE public."AttentionMetaOutbox" o SET "sendStartedAt"=$2::timestamptz+interval '200 milliseconds',"acceptedAt"=$2::timestamptz+interval '400 milliseconds',"deliveryAt"=CASE WHEN o.status='delivered' THEN $2::timestamptz ELSE NULL END FROM movil_collections_live.turn t WHERE t.outbox_id=o.id AND t.inbound_id=$1 RETURNING o."messageId" AS id`,[second,base.ts])
    await f.q('UPDATE public."AttentionMessage" SET "sentAt"=$1 WHERE id IN ($2,$3)',[base.ts,second,cc])
    await f.q(`UPDATE public."AttentionMessage" SET "sentAt"=$1::timestamptz+interval '200 milliseconds' WHERE id=$2`,[base.ts,out.id])
    await f.q('UPDATE public."AttentionConversation" SET "metaLastInboundAt"=$1 WHERE id=$2',[base.ts,chat.conversation])
    for(const direction of ['inbound','outbound']){
     const conflicting=randomUUID(),wamid='wamid.'+conflicting
     await f.q(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,"metaPhoneNumberId","metaWamid",text,"sentAt",author)
       VALUES($1,$2,'meta:'||$3,$4,$5,$3,'Otro mensaje',$6,CASE WHEN $4='outbound' THEN 'Asesor humano' ELSE NULL END)`,[conflicting,chat.conversation,wamid,direction,binding.phoneNumberId,base.ts])
     const [proof]=await f.q('SELECT movil_collections_identity.sara_identity_same_second($1,$2,$3,$4) AS value',[...args,cc])
     assert.equal(proof.value,null,'an ambiguous same-second message defeats the exception')
     assert.equal(await f.candidate(cc),undefined)
     await f.q('DELETE FROM public."AttentionMessage" WHERE id=$1',[conflicting])
    }
   }
   assert.deepEqual(await identities(cc),[{contact_key:mode==='opaque'?opaque:chat.contact}],mode+' '+status)
   assert.deepEqual(await context(cc),[{document:doc}],mode+' '+status)
   assert.equal(await f.advance(cc),'offer',mode+' '+status)
   const offered=await f.candidate(cc)
   assert.equal(offered?.reply_text,birthYearCopy.offer)
   const offer=await f.send(cc,offered.action_kind,offered.reply_text)
   await mark(cc,status)
   const click=await chat.input('VALIDAR IDENTIDAD',offer)
   assert.equal(await f.advance(click),'ask-year',mode+' '+status)
   const promptYear=await f.send(click,'clarification',readSessionPrompt)
   await mark(click,status)
   const year=await chat.input('1980',promptYear)
   assert.equal(await f.advance(year),'verified',mode+' '+status)
   assert.equal((await f.candidate(year))?.action_kind,'balance')
   const verified=await f.bundle(year)
   assert.equal(verified?.holderYearExtension,true,mode+' '+status)
   assert.deepEqual(verified.credits.map(credit=>credit.id),[creditId])
   assert.ok((await f.worker('SELECT * FROM movil_collections_live.observe($1,$2,$3)',args)).some(row=>row.inbound_id===year))
   const query=await chat.input('Liquidar deuda')
   const bundle=await f.bundle(query)
   assert.ok(bundle?.holderYearSessionRef,mode+' '+status)
   assert.deepEqual(bundle.credits.map(credit=>credit.id),[creditId],mode+' '+status)
   })
  }
 }finally{await f.db.close()}
})
