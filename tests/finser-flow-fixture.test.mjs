import assert from 'node:assert/strict'
import test from 'node:test'
import { randomBytes } from 'node:crypto'
import { createJiti } from 'jiti'
const jiti=createJiti(import.meta.url,{fsCache:false})
const {createPersistentFinserFlowFixtureService,fixtureRequiredSample,fixtureReferenceSample,FixtureError}=await jiti.import('../lib/finser-flow-fixture-service.ts')
const {createMemoryFixtureStore}=await jiti.import('../lib/finser-flow-fixture-store.ts')
const {createFixtureInstitutionHandler,fixtureInstitutionPaths,fixtureInstitutionChannels,signFixtureEnvelope,verifyFixtureEnvelope}=await jiti.import('../lib/finser-flow-fixture-institution.ts')
const {createFixtureProtectedHandler,protectedFixturePage}=await jiti.import('../lib/finser-flow-fixture-protected.ts')
const {parseFixtureDatabaseConfiguration}=await jiti.import('../lib/finser-flow-fixture-runtime.ts')
const now=new Date('2026-12-27T06:00:00.000Z')
const scope={version:1,fixtureOnly:true,caseRef:'LAB-WF-ABCDEF012345',requestRef:'LAB-FLOW-REQ-'+'1'.repeat(32),recipientRef:'LAB-RECIPIENT-'+'2'.repeat(32)}
const request={...scope,expiresAt:new Date(now.getTime()+19*60_000).toISOString()}
const confirm={quoteId:'LAB-COT-001',decision:'confirm',consent:true,residenceConfirmed:true,clienteDepartamento:'ANTIOQUIA',clienteCiudad:'Medellín',delivery:'tienda',contact:'whatsapp'}
const protectedData={fields:fixtureRequiredSample,holderDeclared:true,referencesAuthorized:false}
function build(){
  const store=createMemoryFixtureStore(),keys={token:randomBytes(32),data:randomBytes(32),receipt:randomBytes(32)}
  let clock=now
  const make=()=>createPersistentFinserFlowFixtureService({store,keys,allowedScope:scope,clock:()=>clock})
  return {make,service:make(),advance:ms=>{clock=new Date(now.getTime()+ms)}}
}
test('service restarting on same store preserves 2 existing, 2 native and 10 missing; safe status only',async()=>{
  const {make,service}=build(),invite=await service.launch(request)
  assert.deepEqual(await make().launch(request),invite)
  assert.equal((await make().describeFlow(invite.flowToken)).remainingCount,12)
  const accepted=await make().submitFlow(invite.flowToken,confirm)
  const summary=await make().status(scope),fields=await make().describeFinser(accepted.secureToken)
  assert.equal(accepted.remainingCount,10);assert.deepEqual(fields.fields.map(field=>field.name),Object.keys(fixtureRequiredSample))
  assert.equal(summary.receivedCount,4);assert.equal(summary.identityVerified,false)
  assert.equal(await make().status(scope).then(s=>s.secureToken),accepted.secureToken)
  assert.deepEqual(await make().submitFinser(accepted.secureToken,protectedData),{status:'received',requiredCount:14,receivedCount:14,remainingCount:0})
  const final=await make().status(scope)
  assert.equal(final.status,'ready-for-review');assert.equal(final.secureToken,undefined);assert.equal(final.creditChecks,0);assert.equal(final.saleClosed,false)
  for(const value of Object.values(fixtureRequiredSample))if(String(value).length>6)assert.ok(!JSON.stringify(final).includes(value))
  assert.ok(!JSON.stringify(fields).includes('luna.demo@example.invalid'))
})
test('scope restrictions, arbitrary protected identity rejected, no overwrite, negative native residence',async()=>{
  const {service}=build()
  await assert.rejects(service.launch({...request,recipientRef:'LAB-RECIPIENT-'+'3'.repeat(32)}),FixtureError)
  const invite=await service.launch(request)
  await assert.rejects(service.submitFlow(invite.flowToken,{...confirm,clienteCiudad:'Bello'}),FixtureError)
  await assert.rejects(service.submitFlow(invite.flowToken,{...confirm,clienteDocumento:'other'}),FixtureError)
  const received=await service.submitFlow(invite.flowToken,confirm)
  await assert.rejects(service.submitFinser(received.secureToken,{...protectedData,fields:{...fixtureRequiredSample,clientePrimerApellido:'Other'}}),FixtureError)
  await assert.rejects(service.submitFinser(received.secureToken,{...protectedData,fields:{...fixtureRequiredSample,clienteCiudad:'Medellín'}}),FixtureError)
  assert.equal((await service.status(scope)).receivedCount,4)
})
test('atomic repeated submission and exact conflict; optional references only with explicit authorization',async()=>{
  const {service}=build(),invite=await service.launch(request)
  const [a,b]=await Promise.all([service.submitFlow(invite.flowToken,confirm),service.submitFlow(invite.flowToken,confirm)])
  assert.deepEqual(a,b)
  await assert.rejects(service.submitFlow(invite.flowToken,{...confirm,contact:'llamada'}),FixtureError)
  const optional={...protectedData,fields:{...fixtureRequiredSample,...fixtureReferenceSample},referencesAuthorized:true}
  await assert.rejects(service.submitFinser(a.secureToken,{...optional,referencesAuthorized:false}),FixtureError)
  const [one,two]=await Promise.all([service.submitFinser(a.secureToken,optional),service.submitFinser(a.secureToken,optional)])
  assert.deepEqual(one,two);assert.equal(one.receivedCount,20)
  await assert.rejects(service.submitFinser(a.secureToken,protectedData),FixtureError)
})
test('expiry shared across stages, cannot provision outside 20m, invalid tokens and decline create no form',async()=>{
  const {service,advance}=build()
  await assert.rejects(service.launch({...request,expiresAt:new Date(now.getTime()+21*60_000).toISOString()}),FixtureError)
  const invite=await service.launch(request)
  await assert.rejects(service.describeFlow('a'.repeat(43)),error=>error.code==='not-found')
  const held=await service.submitFlow(invite.flowToken,{...confirm,consent:false})
  assert.equal(held.status,'held');assert.equal(held.secureToken,undefined)
  advance(20*60_000)
  await assert.rejects(service.describeFlow(invite.flowToken),error=>error.code==='expired')
})
test('protected HTML uses fragment and body only; fields descriptor excludes collected values and POST is origin bound',async()=>{
  const {service}=build(),invite=await service.launch(request),initial=await service.submitFlow(invite.flowToken,confirm)
  const handler=createFixtureProtectedHandler({getService:async()=>service})
  const url='https://finserpay.com/api/mfin/flow-fixture/protected'
  const describe={operation:'describe',secureToken:initial.secureToken}
  const send=(body,origin='https://finserpay.com')=>handler(new Request(url,{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(body)}))
  assert.equal((await send(describe,'https://wrong.invalid')).status,404)
  const ok=await send(describe);assert.equal(ok.status,200)
  const response=await ok.json();assert.equal(response.fields.length,10)
  assert.equal(response.fields.some(field=>field.name==='clienteDepartamento'),false)
  const received=await send({operation:'submit',secureToken:initial.secureToken,...protectedData})
  assert.equal((await received.json()).remainingCount,0)
  const page=protectedFixturePage();assert.ok(page.headers.get('content-security-policy').includes('frame-ancestors'))
  const html=await page.text();assert.match(html,/location.hash.slice\(1\)/);assert.match(html,/history.replaceState/)
  assert.doesNotMatch(html,/localStorage|sessionStorage|document.cookie|\?secureToken/)
  assert.ok(!html.includes(initial.secureToken))
})
test('signed exact provision and status route verifies bytes, channel, age, replay scope and distinct keys',async()=>{
  const {service}=build(),path=fixtureInstitutionPaths.provision
  const keys={request:{channel:fixtureInstitutionChannels.provision,id:'test-request',key:randomBytes(32)},receipt:{channel:fixtureInstitutionChannels.provisionReceipt,id:'test-receipt',key:randomBytes(32)}}
  const handler=createFixtureInstitutionHandler({operation:'provision',keys,getService:async()=>service,clock:()=>now})
  const packet=signFixtureEnvelope(path,keys.request,request,now)
  const send=(body,headers)=>handler(new Request('https://finserpay.com'+path,{method:'POST',headers,body}))
  assert.equal((await send(Buffer.from('{}'),packet.headers)).status,403)
  const late=signFixtureEnvelope(path,keys.request,request,new Date(now.getTime()-360_000))
  assert.equal((await send(late.body,late.headers)).status,403)
  const good=await send(packet.body,packet.headers);assert.equal(good.status,200)
  const result=verifyFixtureEnvelope(path,keys.receipt,good.headers,new Uint8Array(await good.arrayBuffer()),now)
  assert.match(result.flowToken,/^[A-Za-z0-9_-]{43}$/)
  assert.equal(result.expiresAt,request.expiresAt)
  const badKeys={...keys,request:{...keys.request,channel:fixtureInstitutionChannels.status}}
  const negative=signFixtureEnvelope(path,badKeys.request,request,now)
  assert.equal((await send(negative.body,negative.headers)).status,403)
})
test('default off and unrelated DB URL config never reach a database',()=>{
  assert.equal(parseFixtureDatabaseConfiguration({},now),null)
  assert.equal(parseFixtureDatabaseConfiguration({FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_ENABLED:'true',FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_APPROVED:'true',FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_DATABASE_URL:'postgres://fake:fake@localhost/production'},now),null)
})
