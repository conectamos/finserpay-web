import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {applySaraContextualAbonoSchema,applySaraResumeContextSchema,applySaraImageHandoffSchema} from '../scripts/movil-ai-mfin/install-collections-live.mjs'
import {installSaraDaptaDialogue,grantSaraDaptaDialogueRuntime,saraDaptaDialogueLegacyPresentationBody} from '../scripts/movil-ai-mfin/sara-dapta-dialogue.mjs'
import {birthYearCopy,readSessionPrompt,readSessionRetry} from '../scripts/movil-ai-mfin/sara-birthyear-auth.mjs'
import {upgradeSaraBirthyearTurnContinuity,verifySaraBirthyearTurnContinuity} from '../scripts/movil-ai-mfin/sara-birthyear-turn-continuity.mjs'

const fixtureUrl=new URL('./atencion-sara-payment-proof-context.test.mjs',import.meta.url).href
const hooks=registerHooks({load(location,options,next){
  const loaded=next(location,options)
  if(location!==fixtureUrl)return loaded
  return {...loaded,source:readFileSync(new URL(location),'utf8').replace("import test from 'node:test'","const test=()=>undefined")+'\nexport {contextFixture,install,owner}\n'}
}})
const {contextFixture,install,owner}=await import(fixtureUrl)
hooks.deregister()
const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]

test('Sara keeps signed year challenges with direct and natural replies, precision, expiration and rate limits',{timeout:300000},async()=>{
 const f=await contextFixture()
 try{
  await install(f)
  await f.q('BEGIN')
  await installSaraDaptaDialogue(f.db)
  await grantSaraDaptaDialogueRuntime(f.db)
  const [presentation]=await f.q("SELECT prosrc AS body,pg_get_functiondef(oid) AS ddl FROM pg_proc WHERE oid='movil_collections_live.sara_dapta_dialogue_presentation(text,text,text,uuid,uuid)'::regprocedure")
  await f.q(presentation.ddl.replace(presentation.body,()=>saraDaptaDialogueLegacyPresentationBody))
  await applySaraContextualAbonoSchema(f.db);await applySaraResumeContextSchema(f.db);await applySaraImageHandoffSchema(f.db)
  await upgradeSaraBirthyearTurnContinuity(f.db)
  await upgradeSaraBirthyearTurnContinuity(f.db)
  await verifySaraBirthyearTurnContinuity(f.db)
  await f.q('COMMIT')
  const renew=()=>f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
  let credit=1000
  async function setup({opaque=false}={}){
   await renew()
   const primary=await f.chat(),chat=await f.chat(),id=++credit,doc='900850'+id,due=new Date(Date.now()+14*86400000).toISOString().slice(0,10)
   await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago","clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza") VALUES($1,$2,'ACTIVO',300000,100000,3,'QUINCENAL',$3,$3,$4,$5,'CC','1980-01-01',240000,45000,15000)`,[id,'LAB-BIRTH-TURN-'+id,due,primary.contact.slice(2),doc])
   if(opaque){
    await f.q('UPDATE public."AttentionConversation" SET phone=NULL WHERE id=$1',[chat.conversation])
    await f.q('UPDATE public."AttentionMetaBinding" SET "contactId"=$2 WHERE "conversationId"=$1',[chat.conversation,'CO.LabBirth'+id])
   }
   const inquiry=await chat.input('Cuántas cuotas debo'),row=await f.candidate(inquiry)
   assert.equal(row?.action_kind,'request-document')
   await f.send(inquiry,row.action_kind,row.reply_text)
   const document=await chat.input(doc)
   assert.equal(await f.advance(document),'offer')
   assert.equal((await f.candidate(document))?.reply_text,birthYearCopy.offer)
   const offer=await f.send(document,'clarification',birthYearCopy.offer)
   return {chat,id,doc,document,offer}
  }
  async function mark(id,status){
   const [out]=await f.q(`UPDATE public."AttentionMetaOutbox" o SET status=$1,"deliveryAt"=NULL FROM movil_collections_live.turn t WHERE t.outbox_id=o.id AND t.inbound_id=$2 RETURNING o."messageId" AS id`,[status,id])
   await f.q('UPDATE public."AttentionMessage" SET "deliveryStatus"=$1 WHERE id=$2',[status,out.id])
  }
  async function checkVerified(id,expected){
   assert.equal(await f.advance(id),'verified')
   assert.equal(await f.advance(id),'verified','same signed event is idempotent')
   const verified=await f.bundle(id);assert.ok(verified?.holderYearSessionRef)
   assert.deepEqual(verified.credits.map(item=>item.id),[expected.id])
   assert.ok((await f.worker('SELECT * FROM movil_collections_live.observe($1,$2,$3)',args)).some(row=>row.inbound_id===id),'verified turn remains visible to the resident worker')
   const [session]=await f.q('SELECT extract(epoch FROM expires_at-created_at)::int AS seconds FROM movil_collections_identity.birth_session WHERE verified_inbound_id=$1',[id])
   assert.equal(session.seconds,60*86400)
   const extension=await expected.chat.input('Quiero una prórroga')
   const context=await f.bundle(extension);assert.equal(context?.holderYearExtension,true)
   assert.deepEqual(context.credits.map(item=>item.id),[expected.id])
   await f.q('UPDATE public."AttentionConversation" SET status=\'closed\' WHERE id=$1',[expected.chat.conversation])
  }
  const direct=await setup({opaque:true});await mark(direct.document,'accepted')
  await checkVerified(await direct.chat.input('1980'),direct)
  const clicked=await setup();await mark(clicked.document,'sent')
  const click=await clicked.chat.input('VALIDAR IDENTIDAD');assert.equal(await f.advance(click),'ask-year')
  const ask=await f.send(click,'clarification',readSessionPrompt);await mark(click,'accepted')
  await checkVerified(await clicked.chat.input('Mi año de nacimiento es 1980.',ask),clicked)
  const expired=await setup();
  await f.q(`WITH time AS MATERIALIZED (SELECT clock_timestamp() AS at) UPDATE movil_collections_identity.birth_challenge SET created_at=time.at-interval '6 minutes',expires_at=time.at-interval '1 minute' FROM time WHERE source_inbound_id=$1`,[expired.document])
  const stale=await expired.chat.input('1980',expired.offer)
  assert.equal(await f.advance(stale),'offer');assert.equal(await f.bundle(stale),null)
  const freshOffer=await f.send(stale,'clarification',birthYearCopy.offer)
  await checkVerified(await expired.chat.input('año 1980',freshOffer),expired)
  const wrong=await setup();
  const unrelated=await wrong.chat.input('1980','wamid.unrelated.lab')
  assert.notEqual(await f.advance(unrelated),'verified');assert.equal(await f.bundle(unrelated),null)
  await f.q('UPDATE public."AttentionConversation" SET status=\'closed\' WHERE id=$1',[wrong.chat.conversation])
  const lone=await f.chat();const bare=await lone.input('1980');assert.notEqual(await f.advance(bare),'verified');assert.equal(await f.bundle(bare),null)
  await f.q('UPDATE public."AttentionConversation" SET status=\'closed\' WHERE id=$1',[lone.conversation])
  const limited=await setup();let reference=limited.offer
  for(let attempt=0;attempt<3;attempt++){
   const year=await limited.chat.input('1979',reference),action=await f.advance(year)
   assert.equal(action,attempt<2?'retry':'blocked')
   assert.equal(await f.bundle(year),null)
   if(attempt<2)reference=await f.send(year,'clarification',readSessionRetry)
  }
  const [counted]=await f.q(`SELECT count(*)::int AS n FROM movil_collections_identity.birth_event WHERE conversation_id=$1 AND counted`,[limited.chat.conversation]);assert.equal(counted.n,3)
  await f.q('UPDATE public."AttentionConversation" SET status=\'closed\' WHERE id=$1',[limited.chat.conversation])
  const sameSecond=await setup();
  const preciseClick=await sameSecond.chat.input('VALIDAR IDENTIDAD',sameSecond.offer);assert.equal(await f.advance(preciseClick),'ask-year')
  await f.q('SELECT pg_sleep(1.01)')
  const prompt=await f.send(preciseClick,'clarification',readSessionPrompt)
  // Preserve a genuine causal prompt, with FINSER acknowledgement inside the
  // second that Meta signs for the reply. Do not fabricate a second response.
  const [sent]=await f.q(`SELECT o."acceptedAt" AS at FROM movil_collections_live.turn t JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id WHERE t.inbound_id=$1`,[preciseClick])
  const typed=await sameSecond.chat.input('nací en 1980',prompt)
  await f.q(`UPDATE public."AttentionMessage" SET "sentAt"=date_trunc('second',$2::timestamptz) WHERE id=$1`,[typed,sent.at])
  await f.q(`UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1) WHERE id=$2`,[typed,sameSecond.chat.conversation])
  await checkVerified(typed,sameSecond)
 }finally{await f.db.close()}
})
