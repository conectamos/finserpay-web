import test from 'node:test'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {createJiti} from 'jiti'
import {fixture,owner,inbound,sourceDigest,now} from './collections-live-receipt-fixture.mjs'

const jiti=createJiti(import.meta.url,{alias:{'@':fileURLToPath(new URL('..',import.meta.url)),'server-only':fileURLToPath(new URL('../node_modules/next/dist/compiled/server-only/empty.js',import.meta.url))}})
const {createCollectionsDocumentSource}=await jiti.import('../lib/integraciones/movil-ai/collections-live/document-source.ts')
const {buildClientPaymentReceiptPdf}=await jiti.import('../lib/client-payment-receipt-pdf.ts')

// 01:00 UTC on December 28 is still December 27 in Colombia. These fixed
// dates exercise the local midnight boundary rather than elapsed 24h windows.
const cases=[
 {name:'today in Colombia',dates:['2026-12-27T23:00:00.000Z'],permitted:true},
 {name:'one Colombia calendar day earlier',dates:['2026-12-26T23:00:00.000Z'],permitted:true},
 {name:'exact lower limit of two Colombia calendar days',dates:['2026-12-25T05:00:00.000Z'],permitted:true},
 {name:'one millisecond beyond the two-day lower limit',dates:['2026-12-25T04:59:59.999Z'],permitted:false},
 {name:'future payment on the same Colombia date',dates:['2026-12-28T02:00:00.000Z'],permitted:false},
 {name:'future Colombia date',dates:['2026-12-28T05:00:00.000Z'],permitted:false},
 {name:'no applied payments',dates:[],permitted:false},
 {name:'newest active payment has unverified effective date',dates:['2026-12-26T23:00:00.000Z','2026-12-27T23:00:00.000Z'],unverifiedLatest:true,permitted:false},
 {name:'newest verified active payment is the receipt emitted',dates:['2026-12-25T07:00:00.000Z','2026-12-27T23:00:00.000Z'],permitted:true},
]

function documentCase({dates,unverifiedLatest=false,reported=true,processedAt=now,receivedAt}){
 const data=fixture(),sample=data.state.active[0]
 if(reported)data.state.bundle.reportedPayment=true
 if(receivedAt){
  data.state.bundle.receivedAt=new Date(receivedAt).toISOString()
  data.state.bundle.ownerObservedAt=new Date(new Date(processedAt).getTime()-10000).toISOString()
  data.state.bundle.validUntil=new Date(new Date(processedAt).getTime()+60000).toISOString()
 }
 data.state.active=dates.map((date,index)=>({...sample,id:7+index,valor:10000*(index+1),fechaAbono:new Date(date),createdAt:new Date(date),
  fechaEfectivaPagoVerificada:!(unverifiedLatest&&index===dates.length-1)}))
 data.state.bundle.credits[0].abonos=data.state.active.map(payment=>({id:payment.id,valor:payment.valor,fechaAbono:payment.fechaAbono.toISOString()}))
 const rendered=[]
 const source=createCollectionsDocumentSource({enabled:true,database:data.database,referenceKey:Buffer.alloc(32,8),clock:()=>new Date(processedAt),
  renderReceiptBatch:async()=>assert.fail('A reported payment is one latest receipt'),
  renderReceipt:async input=>{rendered.push(input.receiptNumber);return buildClientPaymentReceiptPdf(input)}})
 return {data,source,rendered}
}

test('a reported payment can produce only the latest verified receipt within the Colombia calendar window',async t=>{
 for(const scenario of cases)await t.test(scenario.name,async()=>{
  const {source,rendered}=documentCase(scenario)
  const plan=await source.read(owner,inbound,null,sourceDigest)
  if(!scenario.permitted){
   assert.equal(plan,null)
   assert.deepEqual(rendered,[])
   return
  }
  assert.equal(plan?.kind,'receipt')
  assert.equal(plan.fileName,'recibo-pago-finser.pdf')
  assert.equal(plan.sourceDigest,sourceDigest)
  assert.match(plan.documentDigest,/^[a-f0-9]{64}$/)
  const pdf=Buffer.from(await plan.render())
  assert.equal(pdf.subarray(0,5).toString(),'%PDF-')
  assert.deepEqual(rendered,['RP-LAB-CREDITO-001-'+(6+scenario.dates.length)])
 })
})

test('an explicit receipt copy is still available for an older verified payment',async()=>{
 const {source,rendered}=documentCase({dates:['2026-12-20T23:00:00.000Z'],reported:false})
 const plan=await source.read(owner,inbound,null,sourceDigest)
 assert.equal(plan?.kind,'receipt')
 await plan.render()
 assert.deepEqual(rendered,['RP-LAB-CREDITO-001-7'])
})

test('reported receipt date eligibility is anchored to the signed inbound across Colombia midnight',async()=>{
 const request={receivedAt:'2026-12-28T04:59:30.000Z',processedAt:'2026-12-28T05:00:30.000Z'}
 const prior=documentCase({...request,dates:['2026-12-25T05:00:00.000Z']})
 const priorPlan=await prior.source.read(owner,inbound,null,sourceDigest)
 assert.equal(priorPlan?.kind,'receipt','the second prior request calendar day remains eligible after processing crosses midnight')
 await priorPlan.render()
 assert.deepEqual(prior.rendered,['RP-LAB-CREDITO-001-7'])
 const following=documentCase({...request,dates:['2026-12-27T23:00:00.000Z','2026-12-28T05:00:10.000Z']})
 assert.equal(await following.source.read(owner,inbound,null,sourceDigest),null,'a latest payment on the calendar day after the signed request cannot replace its receipt')
 assert.deepEqual(following.rendered,[])
})
