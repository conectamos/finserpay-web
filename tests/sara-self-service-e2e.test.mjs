import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import {createJiti} from 'jiti'
import {owner,inbound,sourceDigest,now,fixture,recentPayments} from './collections-live-receipt-fixture.mjs'

const root=path.resolve(import.meta.dirname,'..')
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}})
const {createVerifiedHolderCreditSource}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context.ts')
const {officialCreditPlanPorts}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context-native.ts')
const {collectionsAccountSummary,collectionsUnavailableCertificateReply}=await jiti.import('../lib/integraciones/movil-ai/collections-live/account-summary.ts')
const {createCollectionsDocumentSource}=await jiti.import('../lib/integraciones/movil-ai/collections-live/document-source.ts')
const {createCollectionsLiveExecutor}=await jiti.import('../lib/integraciones/movil-ai/collections-live/executor.ts')
const {saraPaymentHelp,saraPublicRecovery,saraGeneralExtension}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts')
const {extensionEligibility}=await jiti.import('../lib/atencion-financial-core.ts')
const {saraExtensionOptions}=await jiti.import('../lib/integraciones/movil-ai/collections-live/sara-extension.ts')

const grant='00000000-0000-4000-8000-000000000101'
const refKey=Buffer.alloc(32,9)
const safeReader=value=>createVerifiedHolderCreditSource({enabled:true,reader:{read:async()=>value},
  canonical:officialCreditPlanPorts,referenceKey:refKey,clock:()=>now}).read(owner,inbound,'LAB-SARA-SELF-SERVICE')
const documentReader=data=>createCollectionsDocumentSource({enabled:true,database:data.database,referenceKey:refKey,clock:()=>now})

function balanceFixture(){
  const {state}=fixture({intent:'balance'})
  const bundle={...state.bundle,nativeDigest:sourceDigest}
  const credit=bundle.credits[0]
  credit.fechaPrimerPago='2027-01-02'
  credit.payoffTerms={saldoBaseFinanciado:240000,valorInteres:45000,valorFianza:15000}
  return bundle
}

test('Sara explains an unavailable certificate using the verified source',async()=>{
  const verified=await safeReader(balanceFixture())
  assert.equal(verified.status,'ready')
  const [credit]=verified.context.source.creditos
  assert.match(collectionsUnavailableCertificateReply([credit],'primary'),/saldo pendiente/)
  const settled={...credit,saldoPendiente:0,pazYSalvoElegible:false}
  assert.match(collectionsUnavailableCertificateReply([settled],'primary'),/Aún no aparece disponible/)
  const eligible={...settled,pazYSalvoElegible:true}
  assert.match(collectionsUnavailableCertificateReply([eligible],'primary'),/no pude preparar/)
  assert.match(collectionsUnavailableCertificateReply([eligible],'session'),/finserpay\.com\/clientes/)
  assert.match(collectionsUnavailableCertificateReply([credit,eligible],'primary'),/cuál de tus créditos/)
})

test('verified collections menu answers with the pending schedule, every credited payment and Bre-B only for a live payoff',async()=>{
  const source=balanceFixture()
  source.credits[0].abonos=[10000,20000,30000,40000,10000].map((valor,index)=>({
    id:10+index,valor,fechaAbono:'2026-12-'+(17+index)
  }))
  for(const authorized of [source,{...source,alternateGrantRef:grant,alternateCanExtend:false}]){
    async function answer(supportTopic){
      const result=await safeReader({...authorized,supportTopic})
      assert.equal(result.status,'ready')
      const items=result.context.source.creditos
      assert.equal('planPendiente' in items[0],supportTopic==='installment-count')
      assert.equal('historialAbonos' in items[0],supportTopic==='payment-history')
      return collectionsAccountSummary(items,result.contactAccess,supportTopic).replaceAll('\u00a0',' ')
    }
    assert.equal(await answer('payment-history'),[
      '21/12/2026 · $ 10.000','20/12/2026 · $ 40.000','19/12/2026 · $ 30.000',
      '18/12/2026 · $ 20.000','17/12/2026 · $ 10.000'
    ].join('\n'))
    assert.equal(await answer('installment-count'),'Te quedan 2 cuotas pendientes.\n\n*Plan de pagos pendiente*\n17/01/2027 · $ 90.000\n02/02/2027 · $ 100.000')
    const payoff=await answer('payoff')
    assert.match(payoff,/hoy con \$ [\d.,]+\.\n💚 .*Bre-B.*902052909.*FINSER PAY/)
    assert.match(payoff,/https:\/\/finserpay\.com\/clientes/)
    assert.doesNotMatch(payoff,/LAB-|folio|abonos|pagos registrados/)
  }
  source.credits[0].abonos=[{id:32,valor:300000,fechaAbono:'2026-12-18'}]
  const paid=await safeReader({...source,supportTopic:'payoff'})
  assert.equal(paid.status,'ready')
  assert.equal(collectionsAccountSummary(paid.context.source.creditos,'primary','payoff'),'Tu crédito ya está pagado.')
})

function executorObservation(rows,bundle){
  const native={conversation_id:bundle.conversationId,conversation_version:bundle.version,inbound_at:bundle.receivedAt,
    proof_ref:bundle.proofRef,observed_at:bundle.ownerObservedAt,valid_until:bundle.validUntil}
  const source={async observe(){return rows.map((row,index)=>({inbound_id:`00000000-0000-4000-8000-${String(201+index).padStart(12,'0')}`,...native,...row}))}}
  const provider={async sendText(){assert.fail('Only a synthetic observation is authorized in this fixture')}}
  return createCollectionsLiveExecutor({enabled:true,source,provider,referenceKey:refKey,clock:()=>now}).observe(owner)
}

test('Sara laboratory: payment and general extension guidance for anyone; account details depend on an existing authorization',async()=>{
  const bundle=balanceFixture()
  const unknown=await safeReader(null)
  assert.equal(unknown.status,'blocked')
  assert.equal('context' in unknown,false)
  const publicRows=[{action_kind:'payment-help',reply_text:saraPaymentHelp},
    {action_kind:'clarification',reply_text:saraGeneralExtension},
    {action_kind:'clarification',reply_text:saraPublicRecovery}]
  const publicResult=await executorObservation(publicRows,bundle)
  assert.equal(publicResult.status,'observed')
  assert.deepEqual(publicResult.turns.map(turn=>turn.decision.message),publicRows.map(row=>row.reply_text))
  assert.match(saraPaymentHelp,/Bre-B.*902052909/)
  assert.match(saraGeneralExtension,/uno o dos días/)

  const primary=await safeReader(bundle)
  const extra=await safeReader({...bundle,alternateGrantRef:grant,alternateCanExtend:true})
  const readOnly=await safeReader({...bundle,alternateGrantRef:grant,alternateCanExtend:false})
  for(const authorized of [primary,extra,readOnly]){
    assert.equal(authorized.status,'ready')
    const [credit]=authorized.context.source.creditos
    assert.equal(credit.cuotasPendientes,2)
    assert.equal(credit.saldoPendiente,200000)
    assert.equal(credit.capitalLiquidacion,160000)
    const reply=collectionsAccountSummary([credit],authorized.contactAccess,'balance').replaceAll('\u00a0',' ')
    assert.match(reply,/200\.000/)
    assert.match(reply,/160\.000/)
    assert.doesNotMatch(reply,/recibos|LAB-/)
    const history=collectionsAccountSummary([credit],authorized.contactAccess,'payment-history')
    assert.match(history,/^26\/12\/2026 · \$\s?100\.000$/)
  }
  assert.equal(primary.canExtend,true)
  assert.equal(extra.canExtend,true)
  assert.equal(readOnly.canExtend,false)
  const privateMessage=collectionsAccountSummary(primary.context.source.creditos,'primary')
  assert.equal((await executorObservation([{action_kind:'balance',reply_text:privateMessage}],bundle)).status,'blocked')
  assert.equal((await executorObservation([{action_kind:'balance',reply_text:privateMessage,source_digest:primary.nativeDigest}],bundle)).status,'observed')

  // The official ledger determines extension eligibility after scope permits it.
  const day=new Date('2027-01-02T16:00:00Z')
  const plan={montoCredito:300000,valorCuota:100000,plazoMeses:3,frecuenciaPago:'QUINCENAL',fechaPrimerPago:'2027-01-02',abonos:[],estado:'ACTIVO',pazYSalvoEmitidoAt:null}
  const account={version:1,blockedReason:null,credits:[{id:1,state:'AL_DIA',extension:{...extensionEligibility(plan,null,day),compliance:{phase:'NONE'}}}]}
  assert.deepEqual(saraExtensionOptions(account,1,day).map(option=>option.expiresOn),['2027-01-03','2027-01-04'])
  account.credits[0].extension.compliance={phase:'RESTRICTED'}
  assert.deepEqual(saraExtensionOptions(account,1,day),[])
})

test('Sara laboratory: receipts from the existing registered primary only, with a maximum of three',async()=>{
  const primary=recentPayments(4)
  const doc=await documentReader(primary).read(owner,inbound,null,sourceDigest)
  assert.equal(doc.kind,'receipt')
  const pdf=Buffer.from(await doc.render()).toString('latin1')
  assert.equal((pdf.match(/\/Type \/Page\b/g)||[]).length,3)

  const alternate=recentPayments(4)
  Object.assign(alternate.state.bundle,{alternateGrantRef:grant,alternateCanExtend:true})
  assert.equal(await documentReader(alternate).read(owner,inbound,null,sourceDigest),null)
  assert.equal(alternate.state.rawReads,0)
})

test('Sara laboratory: authorized credit list and registered device restriction, without claiming live device status',async()=>{
  const primary=balanceFixture()
  const [template]=primary.credits
  const listed=await safeReader({...primary,credits:Array.from({length:4},(_,index)=>({...template,id:index+1,folio:`LAB-CREDITO-00${index+1}`}))})
  assert.equal(listed.status,'ready')
  const listReply=collectionsAccountSummary(listed.context.source.creditos,'primary','credit-list')
  assert.match(listReply,/figuran 4 créditos/)
  for(let index=1;index<=4;index++)assert.match(listReply,new RegExp(`LAB-CREDITO-00${index}`))
  assert.equal((await safeReader({...primary,credits:primary.credits.concat({...template,id:2,folio:'LAB-OTHER'}),alternateGrantRef:grant,alternateCanExtend:true})).status,'blocked')
  const large=await safeReader({...primary,credits:Array.from({length:50},(_,index)=>({...template,id:index+1,folio:`LAB-CREDITO-${String(index+1).padStart(3,'0')}-${'A'.repeat(45)}`}))})
  assert.equal(large.status,'ready')
  const short=collectionsAccountSummary(large.context.source.creditos,'primary','credit-list')
  assert.ok(short.length<=2000)
  assert.match(short,/figuran 50 créditos/)
  const shown=(short.match(/LAB-CREDITO-/g)||[]).length
  assert.match(short,new RegExp(`Quedan ${50-shown} créditos por mostrar`))

  const deviceBundle={...primary,supportTopic:'device-lock',credits:[{...template,deviceLock:{mora:true,robo:false}}]}
  const device=await safeReader(deviceBundle)
  assert.equal(device.status,'ready')
  const locked=collectionsAccountSummary(device.context.source.creditos,'primary')
  assert.match(locked,/registra un bloqueo por mora/)
  assert.match(locked,/en tiempo real puede variar/)
  assert.equal(collectionsAccountSummary(device.context.source.creditos,'additional'),null)
  assert.equal((await safeReader({...deviceBundle,alternateGrantRef:grant,alternateCanExtend:true})).status,'blocked')
  const unknown=await safeReader({...deviceBundle,credits:[{...template,deviceLock:{mora:null,robo:null}}]})
  assert.match(collectionsAccountSummary(unknown.context.source.creditos,'primary'),/no permite confirmar/)
  const malformed=await safeReader({...deviceBundle,credits:[{...template,deviceLock:{mora:'true',robo:false}}]})
  assert.equal(malformed.status,'blocked')
})

test('Sara laboratory: verified balance topics are specific and never accepted from an unbound or document request',async()=>{
  const bundle=balanceFixture()
  const examples={
    'installment-count':/^Te quedan 2 cuotas pendientes\.\n\n\*Plan de pagos pendiente\*\n/,
    payoff:/Puedes terminar de pagar tu crédito hoy con \$\s?160\.000/,
    'next-payment':/Tu próxima cuota es de \$\s?100\.000 y vence el /,
    'payment-history':/^26\/12\/2026 · \$\s?100\.000$/,
    balance:/Te quedan 2 cuotas pendientes por un total de \$\s?200\.000/,
    status:/Tu crédito está al día\.$/,
    'credit-list':/Tienes 1 crédito registrado, al día\.$/,
  }
  const digests=[]
  for(const [topic,pattern] of Object.entries(examples)){
    const result=await safeReader({...bundle,supportTopic:topic})
    assert.equal(result.status,'ready',topic)
    assert.equal(result.supportTopic,topic)
    digests.push(result.context.source.sourceDigest)
    const reply=collectionsAccountSummary(result.context.source.creditos,result.contactAccess,result.supportTopic)
    assert.match(reply,pattern)
    assert.doesNotMatch(reply,/LAB-CREDITO|folio/)
    if(topic==='installment-count')assert.equal(reply.split('\n').length,5)
    else assert.ok(reply.split('\n').length<=3)
  }
  assert.equal(new Set(digests).size,digests.length)
  assert.equal((await safeReader({...bundle,supportTopic:'unknown'})).status,'blocked')
  assert.equal((await safeReader({...bundle,supportTopic:'balance',nativeDigest:undefined})).status,'blocked')
  assert.equal((await safeReader({...bundle,supportTopic:'payoff',intent:'receipt'})).status,'blocked')
  const legacy=await safeReader(bundle)
  assert.equal(legacy.supportTopic,null)
  assert.match(collectionsAccountSummary(legacy.context.source.creditos,legacy.contactAccess,legacy.supportTopic),/200\.000/)
})
