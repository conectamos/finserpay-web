import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {fileURLToPath} from 'node:url'
import {createJiti} from 'jiti'
import {owner,inbound,outbox,now,sourceDigest,recentPayments} from './collections-live-receipt-fixture.mjs'
import {upgradeSaraBirthyearBindings,upgradeSaraIdentifiedMenu,upgradeSaraReadContinuity,saraMenuCopy} from '../scripts/movil-ai-mfin/sara-birthyear-auth.mjs'
import {upgradeSaraVerificationFollowup} from '../scripts/movil-ai-mfin/sara-verification-followup.mjs'
import {upgradeSaraReadLogout} from '../scripts/movil-ai-mfin/sara-read-logout.mjs'
import {ensureSaraLookupIndexes} from '../scripts/movil-ai-mfin/sara-lookup-indexes.mjs'
import {upgradeSaraIdentityLookup} from '../scripts/movil-ai-mfin/sara-identity-lookup.mjs'
import {upgradeSaraWrittenMenu} from '../scripts/movil-ai-mfin/sara-payoff-context.mjs'

// Share the signed resident fixture without registering the unrelated context suite.
const fixtureUrl=new URL('./sara-dapta-context-integration.test.mjs',import.meta.url).href
const hooks=registerHooks({load(location,options,next){
  const loaded=next(location,options)
  if(location!==fixtureUrl)return loaded
  const source=readFileSync(new URL(location),'utf8')
  const registration="import test from 'node:test'"
  assert.equal(source.split(registration).length,2)
  return {...loaded,source:source.replace(registration,'const test=()=>undefined')+'\nexport {contextFixture}\n'}
}})
const {contextFixture}=await import(fixtureUrl)
hooks.deregister()
const jiti=createJiti(import.meta.url,{alias:{'@':fileURLToPath(new URL('..',import.meta.url)),'server-only':fileURLToPath(new URL('../node_modules/next/dist/compiled/server-only/empty.js',import.meta.url))}})
const {createCollectionsDocumentSource}=await jiti.import('../lib/integraciones/movil-ai/collections-live/document-source.ts')
const {buildClientPaymentReceiptPdf}=await jiti.import('../lib/client-payment-receipt-pdf.ts')
const {SARA_MENU_CHOICES,saraMenuChoice}=await jiti.import('../lib/atencion-meta.ts')
const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
const plural='Envíame los últimos 3 recibos'
const singleCaption='Comprobante del pago registrado en FINSER PAY.'

test('COPIA DE RECIBO and typed DESCARGAR ÚLTIMO RECIBO replace a plural request before or after identification',{timeout:180000},async()=>{
  const title='DESCARGAR ÚLTIMO RECIBO'
  const attempt='8d52ce1f-c9b2-46d9-89f9-120847ab2499'
  const command=saraMenuChoice('sara-v2.'+attempt+'.'+SARA_MENU_CHOICES.indexOf(title),title)?.command
  assert.equal(command,'COPIA DE RECIBO')
  assert.equal(saraMenuChoice('sara.'+attempt+'.3',command)?.command,command)
  const f=await contextFixture()
  try{
    await ensureSaraLookupIndexes(f.db)
    await f.q('BEGIN')
    try{
      await upgradeSaraBirthyearBindings(f.db)
      await upgradeSaraIdentifiedMenu(f.db)
      await upgradeSaraVerificationFollowup(f.db)
      await upgradeSaraReadContinuity(f.db)
      await upgradeSaraReadLogout(f.db)
      await upgradeSaraIdentityLookup(f.db)
      await upgradeSaraWrittenMenu(f.db)
      await f.q('COMMIT')
    }catch(error){await f.q('ROLLBACK');throw error}
    const due=new Date(Date.now()+14*86400000).toISOString().slice(0,10)
    const renew=()=>f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',[owner.scopeRef])
    const requests=[command,title,title+' DE PAGO'].flatMap(text=>[true,false].map(identified=>({text,identified})))
    for(const [index,{text,identified}] of requests.entries()){
      await renew()
      const id=981+index,cc='90086100'+index,chat=await f.chat()
      await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago",
        "clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
        VALUES($1,$2,'ACTIVO',300000,100000,3,'QUINCENAL',$3,$3,$4,$5,'CC','1980-01-01',240000,45000,15000)`,[id,'LAB-COPY-'+id,due,chat.contact.slice(2),cc])
      let menu
      if(identified){
        await f.send(await chat.input('?'),'request-document',saraMenuCopy.prompt)
        menu=await f.send(await chat.input(cc),'clarification',saraMenuCopy.menu)
      }
      const prior=await chat.input(plural)
      const earlier=await f.bundle(prior)
      if(identified)assert.equal(earlier.receiptLimit,3)
      else assert.equal(earlier,null)
      // Plain text has no list id or quoted prompt. It must override the
      // earlier batch just as a verified menu command would.
      const selected=await chat.input(text,text===command?menu:null)
      const [original]=await f.q(`SELECT text,"replyToWamid",movil_collections_live.support_intent(text) AS intent,
        movil_collections_live.wants_recent_receipts(text) AS batch FROM public."AttentionMessage" WHERE id=$1`,[selected])
      assert.deepEqual(original,{text,replyToWamid:text===command?menu??null:null,intent:'receipt',batch:false})
      let current=selected
      if(!identified){
        const row=await f.candidate(selected)
        assert.equal(row.action_kind,'request-document')
        await f.send(selected,'request-document',row.reply_text)
        current=await chat.input(cc)
      }
      const bundle=await f.bundle(current)
      assert.equal(bundle?.intent,'receipt')
      assert.equal(bundle.receiptLimit,undefined)
      assert.equal(bundle.credits[0].id,id)
      assert.match(bundle.nativeDigest,/^[0-9a-f]{64}$/)
      if(identified)assert.notEqual(bundle.nativeDigest,earlier.nativeDigest)
      const reserve=caption=>f.worker('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
        [...args,current,bundle.version,'LAB-COPY-'+current,'d'.repeat(64),'document',caption,bundle.nativeDigest,'e'.repeat(64)])
      assert.deepEqual(await reserve('Tus últimos recibos de pago registrados en FINSER PAY.'),[])
      const [allowed]=await reserve(singleCaption)
      assert.equal(allowed?.result,'reserved')
    }
    assert.deepEqual(await f.attempts(),[])
  }finally{await f.db.close()}
})

test('one copy renders only the latest verified payment, without falling back to older receipts',async()=>{
  const data=recentPayments(4)
  delete data.state.bundle.receiptLimit
  const projected=[]
  const source=createCollectionsDocumentSource({enabled:true,database:data.database,referenceKey:Buffer.alloc(32,8),clock:()=>new Date(now),
    renderReceiptBatch:async()=>assert.fail('The singular request must never render a batch'),
    renderReceipt:async input=>{projected.push(input.receiptNumber);return buildClientPaymentReceiptPdf(input)}})
  const plan=await source.read(owner,inbound,null,sourceDigest)
  assert.equal(plan?.caption,singleCaption)
  assert.equal(plan.fileName,'recibo-pago-finser.pdf')
  assert.equal((await source.read(owner,inbound,outbox,sourceDigest))?.documentDigest,plan.documentDigest)
  const pdf=Buffer.from(await plan.render())
  assert.equal(pdf.subarray(0,5).toString(),'%PDF-')
  assert.ok(pdf.length>1000)
  assert.deepEqual(projected,['RP-LAB-CREDITO-001-10'])
  data.state.active.at(-1).fechaEfectivaPagoVerificada=false
  assert.equal(await source.read(owner,inbound,outbox,sourceDigest),null)
  assert.equal(projected.length,1)
})
