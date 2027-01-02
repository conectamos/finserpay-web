import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {applySaraContextualAbonoSchema,applySaraResumeContextSchema,applySaraImageHandoffSchema} from '../scripts/movil-ai-mfin/install-collections-live.mjs'
import {installSaraDaptaDialogue,grantSaraDaptaDialogueRuntime,saraDaptaDialogueLegacyPresentationBody} from '../scripts/movil-ai-mfin/sara-dapta-dialogue.mjs'
import {saraMenuCopy,birthYearCopy,readSessionPrompt} from '../scripts/movil-ai-mfin/sara-birthyear-auth.mjs'
import {upgradeSaraPayInstallment,verifySaraPayInstallment,saraPayInstallmentCandidateCopy} from '../scripts/movil-ai-mfin/sara-pay-installment.mjs'

const fixtureUrl=new URL('./atencion-sara-payment-proof-context.test.mjs',import.meta.url).href
const hooks=registerHooks({load(location,options,next){
 const loaded=next(location,options)
 if(location!==fixtureUrl)return loaded
 return {...loaded,source:readFileSync(new URL(location),'utf8').replace("import test from 'node:test'","const test=()=>undefined")+'\nexport {contextFixture,install,owner}\n'}
}})
const {contextFixture,install,owner}=await import(fixtureUrl)
hooks.deregister()
const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
const paymentReply=`Claro, *Lucía* 😊

💳 *VALOR CUOTA: $ 90.000*

Te comparto las opciones para realizar tu pago.

Te recomiendo pagar por *Bre-B*.

💚 *Bre-B:* llave 902052909 · FINSER PAY
🏦 *Bancolombia (ahorros):* 06800016173
🏪 *Efecty:* convenio 113950 · referencia: cédula del titular
🌐 *Portal:* https://finserpay.com/clientes

Si tienes dudas, te ayudo.`

test('Exact pay-installment action reads only a verified current credit and protects name and amount',{timeout:300000},async()=>{
 const f=await contextFixture()
 try{
  await f.db.exec('ALTER TABLE public."Credito" ADD COLUMN "clientePrimerNombre" text, ADD COLUMN "clienteNombre" text')
  await install(f)
  await f.q('BEGIN')
  await installSaraDaptaDialogue(f.db);await grantSaraDaptaDialogueRuntime(f.db)
  const [presentation]=await f.q("SELECT prosrc AS body,pg_get_functiondef(oid) AS ddl FROM pg_proc WHERE oid='movil_collections_live.sara_dapta_dialogue_presentation(text,text,text,uuid,uuid)'::regprocedure")
  await f.q(presentation.ddl.replace(presentation.body,()=>saraDaptaDialogueLegacyPresentationBody))
  await applySaraContextualAbonoSchema(f.db);await applySaraResumeContextSchema(f.db);await applySaraImageHandoffSchema(f.db)
  await upgradeSaraPayInstallment(f.db);await verifySaraPayInstallment(f.db)
  await f.q('COMMIT')
  await f.q("SELECT set_config('finser.sara_dialogue_mode','v2',false)")
  const renew=()=>f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef]);await renew()
  const primary=await f.chat(),other=await f.chat(),unknown=await f.chat(),document='900870671',due=new Date(Date.now()+14*86400000).toISOString().slice(0,10)
  await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
   "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza","clientePrimerNombre","clienteNombre")
   VALUES(986,'LAB-PAY-INSTALLMENT','ACTIVO',300000,100000,3,'QUINCENAL',$1,$1,$2,$3,'CC','1980-01-01',240000,45000,15000,'María','Ficticia Ejemplo María')`,[due,primary.contact.slice(2),document])
  const counts=await f.protectedCounts()
  const hello=await primary.input('Buenas'),greeting=await f.candidate(hello)
  assert.equal(greeting?.action_kind,'request-document')
  const prompt=await f.send(hello,greeting.action_kind,greeting.reply_text)
  const supplied=await primary.input(document,prompt)
  const menu=await f.candidate(supplied)
  assert.equal(menu?.reply_text,saraMenuCopy.menu)
  const menuWamid=await f.send(supplied,'clarification',saraMenuCopy.menu)
  const payment=await primary.input('PAGAR CUOTA',menuWamid)
  const row=await f.candidate(payment)
  assert.equal(row?.action_kind,'balance')
  assert.equal(row?.reply_text,saraPayInstallmentCandidateCopy)
  const initial=await f.bundle(payment)
  assert.equal(initial?.supportTopic,'pay-installment');assert.equal(initial?.intent,'balance')
  assert.equal(initial?.holderFirstName,'María');assert.deepEqual(initial?.credits.map(c=>c.id),[986]);assert.equal(Number(initial?.credits[0]?.valorCuota),100000)
  const deniedModel=await f.worker('SELECT * FROM movil_collections_live.sara_dapta_dialogue_admit($1,$2,$3,$4,$5,$6)',[...args,payment,row.conversation_version,100])
  assert.deepEqual(deniedModel,[])
  await f.q(`UPDATE public."Credito" SET "clientePrimerNombre"='Lucía' WHERE id=986`)
  const renamed=await f.bundle(payment)
  assert.equal(renamed?.holderFirstName,'Lucía');assert.notEqual(renamed?.nativeDigest,initial.nativeDigest)
  await f.q(`UPDATE public."Credito" SET "valorCuota"=90000 WHERE id=986`)
  const fresh=await f.bundle(payment)
  assert.equal(Number(fresh?.credits[0]?.valorCuota),90000);assert.notEqual(fresh?.nativeDigest,renamed.nativeDigest)
  await renew()
  const stale=await f.worker('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
   [...args,payment,row.conversation_version,'STALE-PAY-INSTALLMENT','e'.repeat(64),'balance',paymentReply,initial.nativeDigest,null])
  assert.ok(!stale.some(item=>item.result==='reserved'),'old name or installment digest cannot reserve a send')
  await f.send(payment,'balance',paymentReply,fresh.nativeDigest)
  assert.deepEqual(await f.protectedCounts(),counts)

  // Payment channels are still available without asking for a document.
  const methods=await unknown.input('MEDIOS DE PAGOS')
  assert.equal((await f.candidate(methods))?.action_kind,'payment-help')
  assert.equal(await f.bundle(methods),null)
  const ask=await other.input('PAGAR CUOTA')
  assert.equal((await f.candidate(ask))?.action_kind,'request-document')
  assert.equal(await f.bundle(ask),null)
  const askWamid=await f.send(ask,'request-document',(await f.candidate(ask)).reply_text)
  const otherDocument=await other.input(document,askWamid)
  assert.equal(await f.bundle(otherDocument),null)
  assert.equal(await f.advance(otherDocument),'offer')
  const verification=await f.send(otherDocument,'clarification',birthYearCopy.offer)
  const click=await other.input('VALIDAR IDENTIDAD',verification)
  assert.equal(await f.advance(click),'ask-year')
  const yearPrompt=await f.send(click,'clarification',readSessionPrompt)
  const year=await other.input('1980',yearPrompt)
  assert.equal(await f.advance(year),'verified')
  const verified=await f.bundle(year)
  assert.equal(verified?.supportTopic,'pay-installment');assert.equal(verified?.holderFirstName,'Lucía');assert.ok(verified?.holderYearSessionRef)
  assert.equal((await f.candidate(year))?.reply_text,saraPayInstallmentCandidateCopy)
  await renew()
  await f.send(year,'balance',paymentReply,verified.nativeDigest)
  await renew()
  const normal=await other.input('¿Cuándo vence mi próxima cuota?')
  const next=await f.bundle(normal)
  assert.equal(next?.supportTopic,'next-payment');assert.ok(!Object.hasOwn(next,'holderFirstName'))
  assert.equal((await f.protectedCounts())[0].payments,counts[0].payments,'an information request does not create a payment')
 }finally{await f.db.close()}
})
