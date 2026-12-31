import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {createJiti} from 'jiti'
import {installSaraDaptaDialogue,grantSaraDaptaDialogueRuntime,verifySaraDaptaDialogue,saraDaptaDialogueWorkerSignatures,upgradeSaraDaptaDialoguePresentation,saraDaptaDialogueLegacyPresentationBody} from '../scripts/movil-ai-mfin/sara-dapta-dialogue.mjs'
const jiti=createJiti(import.meta.url,{alias:{'@':fileURLToPath(new URL('..',import.meta.url))}})
const {createVerifiedHolderCreditSource}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context.ts')
const {officialCreditPlanPorts}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context-native.ts')
const {collectionsAccountSummary}=await jiti.import('../lib/integraciones/movil-ai/collections-live/account-summary.ts')

const fixtureUrl=new URL('./sara-dapta-context-integration.test.mjs',import.meta.url).href
const hooks=registerHooks({load(location,options,next){
  const loaded=next(location,options)
  if(location!==fixtureUrl)return loaded
  const source=readFileSync(new URL(location),'utf8'),registration="import test from 'node:test'"
  assert.equal(source.split(registration).length,2)
  return {...loaded,source:source.replace(registration,'const test=()=>undefined')+'\nexport {contextFixture,owner}\n'}
}})
const {contextFixture,owner}=await import(fixtureUrl)
hooks.deregister()
const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]

test('V2 uses one scoped contextual admission, preserves native canonical text and materializes only its sealed display',{timeout:300000},async()=>{
  const f=await contextFixture()
  try{
    const workerDefiners=async()=>f.q(`SELECT p.oid::regprocedure::text AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE p.prosecdef AND n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname<>'information_schema'
       AND has_schema_privilege('movil_collections_live_worker',n.oid,'USAGE') AND has_function_privilege('movil_collections_live_worker',p.oid,'EXECUTE') ORDER BY 1`)
    const before=await workerDefiners()
    await f.q('BEGIN');await installSaraDaptaDialogue(f.db);await f.q('COMMIT')
    await verifySaraDaptaDialogue(f.db,{access:'dormant'})
    assert.deepEqual(await workerDefiners(),before)
    await f.q('BEGIN');await grantSaraDaptaDialogueRuntime(f.db);await f.q('COMMIT')
    await verifySaraDaptaDialogue(f.db,{access:'active'})
    const after=await workerDefiners()
    assert.equal(after.length-before.length,saraDaptaDialogueWorkerSignatures.length)
    assert.equal(after.every(x=>before.some(y=>y.signature===x.signature)||x.signature.startsWith('movil_collections_live.sara_dapta_dialogue_')),true)
    await f.q('BEGIN');await installSaraDaptaDialogue(f.db);await f.q('COMMIT')
    await verifySaraDaptaDialogue(f.db,{access:'active'})
    await f.q("SELECT set_config('finser.sara_dialogue_mode','v2',false)")
    const privateBefore=await f.protectedCounts(),costBefore=await f.spend()
    const adm=async(id,row,cap=100)=>f.worker('SELECT * FROM movil_collections_live.sara_dapta_dialogue_admit($1,$2,$3,$4::uuid,$5,$6::bigint)',[...args,id,row.conversation_version,cap])
    const settle=async(ref,intent,lead,closing=null)=>(await f.worker('SELECT movil_collections_live.sara_dapta_dialogue_settle($1,$2,$3,$4::uuid,$5,$6,$7) AS ok',[...args,ref,intent,lead,closing]))[0].ok
    let sequence=0
    const withLead=(lead,canonical)=>{
      const facts=canonical.replace(/^(¡Con gusto! |Claro, )/,'')
      return lead+'\n\n'+(facts===canonical?facts:facts[0].toUpperCase()+facts.slice(1))
    }
    const deliver=async(id,row,expectedText,canonical=row.reply_text,sourceDigest=null,deliveryCallback=true)=>{
      const [out]=await f.worker('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',[...args,id,row.conversation_version,'DIALOGUE-'+id,'e'.repeat(64),row.action_kind,canonical,sourceDigest,null])
      assert.equal(out?.result,'reserved')
      const render=()=>f.worker('SELECT * FROM movil_collections_live.sara_dapta_dialogue_presentation($1,$2,$3,$4::uuid,$5::uuid)',[...args,out.outbox_id,out.lease_token])
      assert.deepEqual(await render(),[{text:expectedText}]);assert.deepEqual(await render(),[{text:expectedText}])
      const [pending]=await f.q('SELECT text,"presentationText" FROM public."AttentionMetaOutbox" WHERE id=$1',[out.outbox_id])
      assert.equal(pending.text,canonical);assert.equal(pending.presentationText,expectedText===canonical?null:expectedText)
      assert.equal((await f.worker('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[...args,out.outbox_id,out.lease_token]))[0].ok,true)
      assert.equal((await f.worker('SELECT movil_collections_live.finish_send($1,$2,$3,$4,$5,$6,false) AS state',[...args,out.outbox_id,out.lease_token,'wamid.dialogue.'+(++sequence)]))[0].state,'accepted')
      const [sent]=await f.q('SELECT m.text,m."presentationText",o.text AS canonical FROM public."AttentionMetaOutbox" o JOIN public."AttentionMessage" m ON m.id=o."messageId" WHERE o.id=$1',[out.outbox_id])
      assert.equal(sent.text,canonical);assert.equal(sent.canonical,canonical);assert.equal(sent.presentationText,expectedText===canonical?null:expectedText)
      if(deliveryCallback){
        const [record]=await f.q(`UPDATE public."AttentionMetaOutbox" SET status='delivered',"deliveryAt"=clock_timestamp() WHERE id=$1 RETURNING "messageId" AS id`,[out.outbox_id])
        await f.q(`UPDATE public."AttentionMessage" SET "deliveryStatus"='delivered' WHERE id=$1`,[record.id])
      }
    }

    const pay=await f.chat(),payId=await pay.input('Cómo pagar?'),payRow=await f.candidate(payId)
    assert.equal(payRow.action_kind,'payment-help')
    const [admitted]=await adm(payId,payRow)
    assert.deepEqual(admitted.native,{action:'payment-help',stage:'payment-methods'})
    assert.ok(admitted.messages.length);assert.doesNotMatch(JSON.stringify(admitted),/573000|902052909|06800016173|https:/)
    assert.deepEqual(await adm(payId,payRow),[])
    const lead='Con gusto te comparto los medios habilitados para que realices tu pago.'
    assert.equal(await settle(admitted.reservation_ref,'payment-methods',lead),true)
    assert.equal(await settle(admitted.reservation_ref,'payment-methods','Con gusto.'),false)
    await deliver(payId,payRow,withLead(lead,payRow.reply_text))
    assert.equal(await f.spend(),costBefore+10)

    const thanks=await f.chat(),thanksId=await thanks.input('Muchas gracias'),thanksRow=await f.candidate(thanksId),[thankAdmission]=await adm(thanksId,thanksRow)
    assert.equal(thanksRow.action_kind,'thanks');assert.deepEqual(thankAdmission.native,{action:'thanks',stage:'thanks'})
    const thanksLead='Qué gusto acompañarte. Estoy aquí para atenderte.'
    assert.equal(await settle(thankAdmission.reservation_ref,'thanks',thanksLead),true)
    await deliver(thanksId,thanksRow,thanksLead)

    const privateChat=await f.chat(),privateId=await privateChat.input('900880021'),privateRow=await f.candidate(privateId)
    if(privateRow)assert.deepEqual(await adm(privateId,privateRow),[])
    assert.equal(await f.spend(),costBefore+20)

    const bad=await f.chat(),badId=await bad.input('Cómo pagar?'),badRow=await f.candidate(badId),[badAdmission]=await adm(badId,badRow)
    assert.equal(await settle(badAdmission.reservation_ref,'payment-methods','Tu pago ya fue aprobado y registrado.',null),true)
    await deliver(badId,badRow,badRow.reply_text)
    assert.equal(await f.spend(),costBefore+30)
    assert.deepEqual(await f.protectedCounts(),privateBefore)
    const [ledger]=await f.q('SELECT count(*)::int AS n,count(*) FILTER(WHERE lead IS NOT NULL)::int AS leads FROM movil_collections_model.dialogue_attempt')
    assert.deepEqual(ledger,{n:3,leads:2})

    // The V2 call for a generic utterance must still use the original sealed
    // semantic routing, rather than merely decorate a generic reply.
    const customer=await f.chat(),document='900850001',due=new Date(Date.now()+14*86400000).toISOString().slice(0,10)
    await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
      "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
      VALUES(965,'LAB-DIALOGUE-FOLIO','ACTIVO',300000,100000,3,'QUINCENAL',$1,$1,$2,$3,'CC','1980-01-01',240000,45000,15000)`,[due,customer.contact.slice(2),document])
    const protectedBeforePayoff=await f.protectedCounts()
    const payoffId=await customer.input('Amiga, con esa deuda que tengo estoy buscando una manera de liquidar'),payoffRow=await f.candidate(payoffId)
    assert.equal(payoffRow.action_kind,'clarification')
    const [payoffAdmission]=await adm(payoffId,payoffRow)
    assert.deepEqual(payoffAdmission.native,{action:'clarification',stage:'payoff'})
    const payoffLead='Claro, revisemos esa información juntos.'
    assert.equal(await settle(payoffAdmission.reservation_ref,'payoff',payoffLead),true)
    const routed=await f.candidate(payoffId)
    assert.equal(routed.action_kind,'request-document')
    assert.match(routed.reply_text,/cancelar la deuda/)
    await deliver(payoffId,routed,withLead(payoffLead,routed.reply_text))
    // Upgrade precisely the previously deployed presentation body without
    // changing active authority or touching the accepted presentation proof.
    const restoreLegacy=body=>f.q(`CREATE OR REPLACE FUNCTION movil_collections_live.sara_dapta_dialogue_presentation(s text,rev text,proof text,oid uuid,lease uuid)
      RETURNS TABLE(text text) LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $dialogue$${body}$dialogue$`)
    await f.q('BEGIN')
    await restoreLegacy(saraDaptaDialogueLegacyPresentationBody.replace('rendered:=o.text;','rendered:=NULL;'))
    await assert.rejects(upgradeSaraDaptaDialoguePresentation(f.db),/baseline drift/)
    await f.q('ROLLBACK')
    const grantsBeforeMigration=await workerDefiners()
    const [proofBeforeMigration]=await f.q('SELECT presentation_sha,canonical_sha FROM movil_collections_model.dialogue_attempt WHERE inbound_id=$1',[payoffId])
    await f.q('BEGIN');await restoreLegacy(saraDaptaDialogueLegacyPresentationBody);await f.q('COMMIT')
    await assert.rejects(verifySaraDaptaDialogue(f.db,{access:'active'}),/function or authority drift/)
    await f.q('BEGIN');assert.equal(await upgradeSaraDaptaDialoguePresentation(f.db),true);await f.q('COMMIT')
    await verifySaraDaptaDialogue(f.db,{access:'active'})
    assert.equal(await upgradeSaraDaptaDialoguePresentation(f.db),true)
    assert.deepEqual(await workerDefiners(),grantsBeforeMigration)
    assert.deepEqual((await f.q('SELECT presentation_sha,canonical_sha FROM movil_collections_model.dialogue_attempt WHERE inbound_id=$1',[payoffId]))[0],proofBeforeMigration)
    await f.q('SELECT pg_sleep(0.005)')
    const ccId=await customer.input(document),ccRow=await f.candidate(ccId)
    assert.equal(ccRow.action_kind,'balance')
    const [ccAdmission]=await adm(ccId,ccRow)
    assert.ok(ccAdmission,'Known native financial turn can receive a safe marker with prior topic')
    assert.equal(ccAdmission.messages.at(-1).text,'dato omitido')
    assert.match(JSON.stringify(ccAdmission.messages),/liquidar/)
    assert.doesNotMatch(JSON.stringify(ccAdmission),/900850001|1980|240000|LAB-DIALOGUE-FOLIO/)
    // A punctuation-only change does not turn a stock opening into a fresh reply.
    assert.equal(await settle(ccAdmission.reservation_ref,'payoff','Claro revisemos esa información juntos'),true)
    const bundle=await f.bundle(ccId)
    assert.ok(bundle?.nativeDigest)
    const holder=createVerifiedHolderCreditSource({enabled:true,birthyearEnabled:true,reader:{read:()=>f.bundle(ccId)},canonical:officialCreditPlanPorts,referenceKey:Buffer.alloc(32,9)})
    const actual=await holder.read(owner,ccId,'DIALOGUE-HOLDER-0001')
    assert.equal(actual.status,'ready')
    const official=collectionsAccountSummary(actual.context.source.creditos,actual.contactAccess,actual.supportTopic)
    assert.match(official,/Puedes terminar de pagar tu crédito hoy con/)
    // The freshly proposed greeting is identical to the immediately prior
    // signed Sara message in this conversation. Render the exact official
    // financial block directly, preserving its full canonical amount and CTA.
    await deliver(ccId,ccRow,official,official,bundle.nativeDigest)
    assert.deepEqual(await f.protectedCounts(),protectedBeforePayoff)
    assert.equal(await f.spend(),costBefore+50)

    const historyChat=await f.chat()
    for(let i=0;i<12;i++){await historyChat.input('Hola como estás');await f.q('SELECT pg_sleep(0.002)')}
    const lastId=await historyChat.input('Cómo pagar?'),lastRow=await f.candidate(lastId),[lastAdmission]=await adm(lastId,lastRow)
    assert.equal(lastAdmission.messages.length,10)
    assert.equal(lastAdmission.messages.at(-1).role,'user')
    assert.match(lastAdmission.messages.at(-1).text,/pagar/)
    await f.q('SELECT pg_sleep(0.005)');await historyChat.input('Otra consulta')
    assert.equal(await settle(lastAdmission.reservation_ref,'payment-methods',lead),false)
    assert.deepEqual(await adm(lastId,lastRow),[])
    assert.equal(await f.spend(),costBefore+60)

    // Repetition suppression is scoped to the immediate previous Sara output
    // of this conversation, not her other customers or a global copy cache.
    const another=await f.chat(),anotherId=await another.input('Cómo pagar?'),anotherRow=await f.candidate(anotherId),[anotherAdmission]=await adm(anotherId,anotherRow)
    assert.equal(await settle(anotherAdmission.reservation_ref,'payment-methods',payoffLead),true)
    // The CRM's accepted record is already bound to the exact Meta WAMID,
    // even if the separate delivery callback has not arrived yet.
    await deliver(anotherId,anotherRow,withLead(payoffLead,anotherRow.reply_text),anotherRow.reply_text,null,false)
    assert.equal(await f.spend(),costBefore+70)
    await f.q('SELECT pg_sleep(0.005)')
    const rapidId=await another.input('Medios de pago'),rapidRow=await f.candidate(rapidId),[rapidAdmission]=await adm(rapidId,rapidRow)
    assert.equal(await settle(rapidAdmission.reservation_ref,'payment-methods',payoffLead),true)
    await deliver(rapidId,rapidRow,rapidRow.reply_text)
    assert.equal(await f.spend(),costBefore+80)
  }finally{await f.db.close()}
})
