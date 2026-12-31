import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'
import { upgradeSaraHypotheticalPayment } from '../scripts/movil-ai-mfin/sara-hypothetical-payment.mjs'
import { upgradeSaraResumeContext } from '../scripts/movil-ai-mfin/sara-resume-context.mjs'
import {
  upgradeSaraImageHandoff, verifySaraImageHandoff,
  upgradeSaraImageCourtesy, verifySaraImageCourtesy,
  upgradeSaraConversationState, verifySaraConversationState, saraImageHandoffCopy
} from '../scripts/movil-ai-mfin/sara-image-handoff.mjs'
import { upgradeSaraImageHandoffQueue, verifySaraImageHandoffQueue } from '../scripts/movil-ai-mfin/sara-image-handoff-queue.mjs'

const fixtureUrl = new URL('./atencion-sara-hypothetical-payment.test.mjs', import.meta.url).href
const hooks = registerHooks({load(location, options, next) {
  const loaded = next(location, options)
  if (location !== fixtureUrl) return loaded
  return {...loaded, source: readFileSync(new URL(location),'utf8')
    .replace("import test from 'node:test'", 'const test=()=>undefined') + '\nexport {contextFixture,install,owner}'}
}})
const {contextFixture, install, owner} = await import(fixtureUrl)
hooks.deregister()
const args = [owner.scopeRef, owner.ownerRevision, owner.proofDigest]
const line = '1162059967000416'
const photo = {kind:'image', mimeType:'image/jpeg', mediaId:'123456700219', sha256:Buffer.alloc(32,29).toString('base64')}

test('human closure is silent and receipt fragments stay pending without trapping a new credit request', {timeout:300000}, async () => {
  const f=await contextFixture()
  try {
    await install(f)
    await f.db.exec(`ALTER TABLE public."AttentionConversation" ADD COLUMN "closedAt" timestamptz;
      ALTER TABLE public."AttentionConversation" ADD COLUMN "assigneeName" text;`)
    async function transaction(actions) {
      await f.q('BEGIN')
      try {
        for (const action of actions) await action(f.db)
        await f.q('COMMIT')
      } catch (error) {
        await f.q('ROLLBACK')
        throw error
      }
    }
    await transaction([upgradeSaraHypotheticalPayment,upgradeSaraResumeContext,upgradeSaraImageHandoff,
      upgradeSaraImageHandoffQueue,upgradeSaraImageCourtesy])
    await verifySaraImageCourtesy(f.db)
    const renew=()=>f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
    const route=async id=>(await f.q('SELECT movil_collections_identity.sara_image_handoff_route($1,$2,$3,$4) AS value',[...args,id]))[0].value
    const closed=async id=>(await f.q('SELECT movil_collections_identity.sara_human_closure_hold($1,$2,$3,$4) AS value',[...args,id]))[0].value
    const queueState=async chat=>(await f.q('SELECT mode,status FROM public."AttentionConversation" WHERE id=$1',[chat.conversation]))[0]
    async function age(chat,id,seconds) {
      await f.q(`UPDATE public."AttentionMessage" SET "sentAt"=clock_timestamp()-make_interval(secs=>$2) WHERE id=$1`,[id,seconds])
      await f.q(`UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1) WHERE id=$2`,[id,chat.conversation])
    }
    async function human(chat) {
      const prior=await chat.input('Cómo puedo pagar')
      await age(chat,prior,840)
      const id=randomUUID(),wamid='wamid.'+id
      await f.q(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,"metaPhoneNumberId","metaWamid",text,author,"deliveryStatus","sentAt")
       VALUES($1,$2,'meta:'||$3,'outbound',$4,$3,'Gracias, aquí tienes la información.','WhatsApp Business','delivered',clock_timestamp()-interval '11 minutes')`,[id,chat.conversation,wamid,line])
      return wamid
    }
    async function image(chat,text='') {
      const id=await chat.input(text)
      await f.q('UPDATE public."AttentionMessage" SET attachment=$1::jsonb WHERE id=$2',[JSON.stringify(photo),id])
      return id
    }
    async function assertSilent(id) {
      assert.equal(await f.candidate(id),undefined)
      assert.equal(await f.bundle(id),null)
      assert.deepEqual(await f.q('SELECT * FROM movil_audio.native_candidate($1,$2,$3,$4,NULL)',[...args,id]),[])
    }

    await renew()
    const pending=await f.chat(), attended=await f.chat()
    const document='900850191',due=new Date(Date.now()+14*86400000).toISOString().slice(0,10)
    await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
      "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
      VALUES(969,'LAB-CONVERSATION-STATE','ACTIVO',300000,100000,3,'QUINCENAL',$1,$1,$2,$3,'CC','1980-01-01',240000,45000,15000)`,[due,pending.contact.slice(2),document])
    const protectedBefore=await f.protectedCounts()
    const photoId=await image(pending,'Comprobante de pago')
    await f.send(photoId,'handoff',saraImageHandoffCopy)
    await f.q(`UPDATE public."AttentionMessage" SET "sentAt"="sentAt"-interval '20 minutes' WHERE "conversationId"=$1`,[pending.conversation])
    await f.q(`UPDATE public."AttentionMetaOutbox" SET "sendStartedAt"="sendStartedAt"-interval '20 minutes' WHERE "conversationId"=$1`,[pending.conversation])
    const complement=await pending.input('Pago 2 de enero')
    assert.equal(await route(complement),null)
    assert.ok(await f.candidate(complement),'V2 would reply to a pending receipt complement')
    const previousHuman=await human(attended)
    const thanks=await attended.input('Gracias')
    await age(attended,thanks,605)
    assert.equal((await f.candidate(thanks))?.action_kind,'thanks','V2 would reopen a completed human exchange')

    await transaction([upgradeSaraConversationState,upgradeSaraConversationState,upgradeSaraImageCourtesy,upgradeSaraImageHandoff])
    await verifySaraConversationState(f.db)
    await verifySaraImageCourtesy(f.db)
    await verifySaraImageHandoff(f.db)
    await verifySaraImageHandoffQueue(f.db)
    await renew()
    assert.equal(await route(complement),'pending')
    await assertSilent(complement)
    assert.deepEqual(await queueState(pending),{mode:'human_requested',status:'pending'})
    for (const text of ['2 de enero','$100.000','Es el comprobante','Lo hice ayer por la mañana']) {
      const id=await pending.input(text)
      assert.equal(await route(id),'pending',text)
      await assertSilent(id)
    }
    const request=await pending.input('Mi crédito')
    assert.equal(await route(request),null)
    const requestRow=await f.candidate(request)
    assert.equal(requestRow?.action_kind,'request-document')
    await f.send(request,'request-document',requestRow.reply_text)
    const identification=await pending.input(document)
    assert.equal(await route(identification),null)
    const bundle=await f.bundle(identification)
    assert.ok(bundle?.nativeDigest)
    assert.deepEqual(bundle.credits.map(credit=>credit.id),[969])
    assert.equal((await f.candidate(identification))?.action_kind,'balance')
    await f.send(identification,'balance','Te quedan 3 cuotas pendientes.',bundle.nativeDigest)
    assert.deepEqual(await queueState(pending),{mode:'human_requested',status:'pending'})

    await renew()
    assert.equal(await closed(thanks),true)
    await assertSilent(thanks)
    const automated=randomUUID(),automatedWamid='wamid.'+automated
    await f.q(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,"metaPhoneNumberId","metaWamid",text,author,"deliveryStatus","sentAt")
      VALUES($1,$2,'meta:'||$3,'outbound',$4,$3,'Aquí estamos.','Sara · MOVIL AI','delivered',clock_timestamp()-interval '10 minutes 50 seconds')`,[automated,attended.conversation,automatedWamid,line])
    for (const text of ['ok','Bendiciones','Con mucho gusto','Muchas gracias, feliz día','Sí','👍']) {
      const id=await attended.input(text,previousHuman)
      assert.equal(await closed(id),true,text)
      await assertSilent(id)
    }
    const actionable=await attended.input('Gracias, pero necesito consultar mi crédito')
    assert.equal(await closed(actionable),false)
    assert.ok(await f.candidate(actionable),'an acknowledgement combined with a new request is not a closure')
    const query=await attended.input('Mi crédito')
    assert.equal(await closed(query),false)
    assert.equal((await f.candidate(query))?.action_kind,'request-document')

    const noHuman=await f.chat(),ordinary=await noHuman.input('Gracias')
    assert.equal(await closed(ordinary),false)
    assert.equal((await f.candidate(ordinary))?.action_kind,'thanks')
    const afterHuman=await f.chat()
    await human(afterHuman)
    const ack=await afterHuman.input('Con mucho gusto')
    assert.equal(await closed(ack),true)
    const nextImage=await image(afterHuman,'Nuevo comprobante')
    assert.equal(await route(nextImage),'image')
    assert.equal((await f.candidate(nextImage))?.reply_text,saraImageHandoffCopy)
    assert.deepEqual(await f.protectedCounts(),protectedBefore)
  } catch (error) {
    throw Error(String(error.stack??error.message).slice(0,3200))
  } finally {
    await f.db.close()
  }
})
