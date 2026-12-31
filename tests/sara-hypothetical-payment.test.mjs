import test from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {createJiti} from 'jiti'

const jiti=createJiti(import.meta.url,{alias:{'@':fileURLToPath(new URL('..',import.meta.url))}})
const {parseHypotheticalPayment,projectHypotheticalPayment}=await jiti.import('../lib/integraciones/movil-ai/collections-live/hypothetical-payment.ts')
const {createVerifiedHolderCreditSource}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context.ts')
const {officialCreditPlanPorts:canonical}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context-native.ts')
const {collectionsAccountSummary}=await jiti.import('../lib/integraciones/movil-ai/collections-live/account-summary.ts')
const {createPrincipalPaymentQuote}=await jiti.import('../lib/credit-principal-payment.ts')

const at=new Date('2027-01-16T15:00:00Z')
const owner={scopeRef:'MCOL-S-'+'1'.repeat(32),ownerRevision:'OWNER-FIXTURE-0001',proofDigest:'a'.repeat(64)}
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const stamp=ms=>new Date(at.getTime()+ms).toISOString()
const terms={saldoBaseFinanciado:2000000,valorInteres:800000,valorFianza:400000}
const credit={id:1,folio:'LAB-HYP-0001',estado:'ACTIVO',montoCredito:3200000,valorCuota:160000,plazoMeses:20,frecuenciaPago:'QUINCENAL',
  fechaPrimerPago:'2027-01-17',fechaProximoPago:'2027-01-17',pazYSalvoEmitidoAt:null,planCapitalVigente:null,abonos:[],payoffTerms:terms}
const planInput={planCapitalVigente:null,montoCredito:credit.montoCredito,valorCuota:credit.valorCuota,plazoMeses:credit.plazoMeses,
  frecuenciaPago:credit.frecuenciaPago,fechaPrimerPago:credit.fechaPrimerPago,fechaProximoPago:credit.fechaProximoPago,abonos:[],today:at,settled:false}
const plan=canonical.build(planInput)
const capital=canonical.payoff({...planInput,...terms}).capitalPendiente
const project=(amount,kind='ordinary',source=planInput,baseTerms=terms)=>{
  const current=canonical.build(source),quote=canonical.payoff({...source,...terms})
  return projectHypotheticalPayment({amount,kind},source,current,baseTerms,quote.eligible?quote.capitalPendiente:null,canonical)
}
const bundle=payment=>({conversationId:id(2),inboundId:id(1),version:1,receivedAt:stamp(-1000),proofRef:'LAB-PROOF-0001',
  ownerObservedAt:stamp(-500),validUntil:stamp(60000),credits:[structuredClone(credit)],intent:'balance',supportTopic:'hypothetical-payment',
  nativeDigest:'b'.repeat(64),...(payment===undefined?{}:{hypotheticalPayment:payment})})
const read=payload=>createVerifiedHolderCreditSource({enabled:true,birthyearEnabled:true,reader:{read:async()=>payload},canonical,
  referenceKey:Buffer.alloc(32,5),clock:()=>at}).read(owner,id(1),'LAB-HYPOTHETICAL-REQUEST')
const reply=ready=>collectionsAccountSummary(ready.context.source.creditos,ready.contactAccess,ready.supportTopic).replace(/\u00a0/g,' ')

test('ordinary hypothetical allocation uses the official plan and payoff and never appends to the verified ledger',()=>{
  const before=structuredClone(planInput)
  assert.equal(plan.saldoPendiente,3200000)
  assert.equal(capital,2000000)
  assert.deepEqual(project(1000000),{amount:1000000,kind:'ordinary',outcome:'ordinary-estimate',remainingBalance:2200000,estimatedPayoff:1375000})
  assert.deepEqual(project(1000000,'unspecified'),{amount:1000000,kind:'unspecified',outcome:'ordinary-estimate',remainingBalance:2200000,estimatedPayoff:1375000})
  assert.deepEqual(project(3200000),{amount:3200000,kind:'ordinary',outcome:'ordinary-estimate',remainingBalance:0,estimatedPayoff:null})
  assert.equal(project(3200001).outcome,'exceeds-balance')
  assert.equal(project(1000,'ordinary',{...planInput,settled:true}).outcome,'already-paid')
  assert.equal(project(1000000,'ordinary',planInput,null).estimatedPayoff,null)
  assert.deepEqual(planInput,before)
  assert.equal(canonical.build(planInput).saldoPendiente,3200000)
})

test('direct capital arithmetic is distinguished from allocation to installments and refuses unverified capital',()=>{
  assert.deepEqual(project(1000000,'capital'),{amount:1000000,kind:'capital',outcome:'capital-estimate',remainingCapital:1000000})
  assert.equal(project(2000000,'capital').outcome,'equals-capital')
  assert.equal(project(2000001,'capital').outcome,'exceeds-capital')
  const late={...planInput,fechaPrimerPago:'2026-11-17',fechaProximoPago:'2026-11-17'}
  assert.equal(canonical.build(late).estadoPago,'MORA')
  assert.equal(project(1000000,'capital',late).outcome,'unavailable')
  for(const amount of [null,'1000000',-1,0,999,NaN,Infinity,1000.01,100000001,Number.MAX_SAFE_INTEGER]){
    assert.equal(parseHypotheticalPayment({amount,kind:'ordinary'}),null)
    assert.equal(project(amount).outcome,'unavailable')
  }
  assert.equal(parseHypotheticalPayment({amount:1000000,kind:'advance'}),null)
  assert.equal(parseHypotheticalPayment({amount:1000000,kind:'ordinary',unexpected:true}),null)
})

test('an ordinary abono after an audited capital revision uses its component allocations, preserving the existing revision',()=>{
  // Create a fictional revised plan in memory, as the official principal engine would.
  const initial=createPrincipalPaymentQuote({plan,valor:1000000,capitalOriginal:2000000,cuotaHabitual:160000,abonos:[],
    conciliacion:{capitalPendiente:2000000,tasaPeriodo:0.05,cuotaCredito:135000,fianzaCuota:15000,seguroCuota:10000,numeroProximaCuota:1,fuente:'Plan ficticio de laboratorio'}})
  const snapshot=initial.planCapitalVigente
  snapshot.abonosAlCorte.push({id:1,valor:1000000})
  const revised={...planInput,montoCredito:initial.montoCreditoActualizado,planCapitalVigente:snapshot,abonos:[{valor:1000000,fechaAbono:'2027-01-15'}]}
  const before=structuredClone(revised),current=canonical.build(revised),quote=canonical.payoff({...revised,...terms})
  assert.equal(quote.eligible,true)
  const estimate=project(100000,'ordinary',revised)
  const separate={...revised,abonos:[...revised.abonos,{valor:100000,fechaAbono:at.toISOString()}]}
  assert.deepEqual(estimate,{amount:100000,kind:'ordinary',outcome:'ordinary-estimate',remainingBalance:canonical.build(separate).saldoPendiente,
    estimatedPayoff:canonical.payoff({...separate,...terms}).capitalPendiente})
  assert.equal(current.saldoPendiente-estimate.remainingBalance,100000)
  assert.notEqual(quote.capitalPendiente-estimate.estimatedPayoff,100000)
  assert.deepEqual(revised,before)
})

test('the verified context projects an estimate for exactly one authorized credit and provides a direct answer without document repetition',async()=>{
  const payload=bundle({amount:1000000,kind:'unspecified'})
  const before=structuredClone(payload)
  const ready=await read(payload)
  assert.equal(ready.status,'ready')
  assert.equal(ready.supportTopic,'hypothetical-payment')
  assert.equal(ready.context.source.creditos[0].saldoPendiente,3200000)
  assert.deepEqual(ready.context.source.creditos[0].pagos,[])
  assert.match(reply(ready),/Si abonas \$ ?1\.000\.000 a tus cuotas, te quedarían \$ ?2\.200\.000 en cuotas\./)
  assert.match(reply(ready),/liquidación estimada después del abono sería de \$ ?1\.375\.000/)
  assert.match(reply(ready),/¿Te refieres a pagar cuotas o a abonar directamente a capital\?/)
  assert.doesNotMatch(reply(ready),/cédula|pago registrado/i)
  assert.deepEqual(payload,before)
  const next=await read(bundle({amount:1000000,kind:'capital'}))
  assert.equal(next.status,'ready')
  assert.match(reply(next),/se aplicaran íntegramente a capital, quedarían \$ ?1\.000\.000 de capital/)
  assert.match(reply(next),/Es una estimación/)
  assert.doesNotMatch(reply(next),/liquidación estimada|en cuotas|cédula/i)
  assert.notEqual(ready.context.source.sourceDigest,next.context.source.sourceDigest)
  const session=await read({...payload,holderYearSessionRef:id(3)})
  assert.equal(session.status,'ready')
  assert.equal(session.contactAccess,'session')
  assert.equal(session.canExtend,false)
  assert.equal(reply(session),reply(ready))
})

test('missing amount prompts once, multiple credits require selection and malformed/different-topic scenarios are rejected',async()=>{
  const payload=bundle()
  const missing=await read(payload)
  assert.equal(missing.status,'ready')
  assert.equal(reply(missing),'Claro, ¿cuánto deseas abonar?')
  const many=await read({...payload,credits:[credit,{...credit,id:2,folio:'LAB-HYP-0002'}]})
  assert.equal(many.status,'ready')
  assert.equal(reply(many),'Tienes varios créditos. ¿En cuál quieres simular el abono?')
  for(const item of many.context.source.creditos)assert.equal(Object.hasOwn(item,'hypotheticalPayment'),false)
  const request=bundle({amount:1000000,kind:'ordinary'})
  for(const malformed of [
    {...request,nativeDigest:null},
    {...request,supportTopic:'balance'},
    {...request,hypotheticalPayment:{amount:-1,kind:'ordinary'}},
    {...request,hypotheticalPayment:{amount:1000000,kind:'payment'}},
    {...request,hypotheticalPayment:{amount:1000000,kind:'ordinary',extra:'unexpected'}},
    {...request,intent:'receipt'},
    {...request,validUntil:stamp(-1)},
    {...request,inboundId:id(9)},
  ])assert.equal((await read(malformed)).status,'blocked')
})
