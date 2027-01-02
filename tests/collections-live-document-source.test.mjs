import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import {readFileSync} from 'node:fs'
import {X509Certificate} from 'node:crypto'
import {createJiti} from 'jiti'
import {PGlite} from '@electric-sql/pglite'

const root=path.resolve(import.meta.dirname,'..')
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}})
const {createCollectionsDocumentSource,createDocumentReadOnlyDatabase,readNativeDocumentDatabaseConfig}=await jiti.import('../lib/integraciones/movil-ai/collections-live/document-source.ts')
import {owner,inbound,outbox,sourceDigest,now,fixture,recentPayments} from './collections-live-receipt-fixture.mjs'
const referenceKey=Buffer.alloc(32,9)
const samplePdf=Buffer.from('%PDF-1.4\nsynthetic')
function create(data,overrides={}){return createCollectionsDocumentSource({enabled:true,database:data.database,referenceKey,clock:()=>new Date(now),...overrides})}

test('additional permission scopes one balance and optional extension while all documents stay on the primary WhatsApp',async()=>{
  const {createVerifiedHolderCreditSource}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context.ts')
  const {officialCreditPlanPorts}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context-native.ts')
  const grant='00000000-0000-4000-8000-000000000101'
  const {state}=fixture()
  const bundle={...state.bundle,intent:'balance',nativeDigest:sourceDigest,alternateGrantRef:grant,alternateCanExtend:false}
  const primary=structuredClone(bundle)
  delete primary.alternateGrantRef
  delete primary.alternateCanExtend
  const read=value=>createVerifiedHolderCreditSource({enabled:true,reader:{read:async()=>value},referenceKey,
    canonical:officialCreditPlanPorts,nativeReceiptFlag:true,clock:()=>now}).read(owner,inbound,'LAB-CONTACT-PERMIT')
  const direct=await read(primary)
  assert.equal(direct.status,'ready');assert.equal(direct.contactAccess,'primary')
  assert.equal(direct.canExtend,true)
  const authorized=await read(bundle)
  assert.equal(authorized.status,'ready');assert.equal(authorized.contactAccess,'additional')
  assert.equal(authorized.canExtend,false)
  const extension=await read({...bundle,alternateCanExtend:true})
  assert.equal(extension.canExtend,true)
  assert.notEqual(extension.context.identity.proofRef,authorized.context.identity.proofRef)
  assert.equal(authorized.context.source.creditos.length,1)
  assert.notEqual(authorized.context.identity.proofRef,direct.context.identity.proofRef)
  assert.equal(authorized.context.existingPaymentAutomation.active,false)
  assert.ok(!JSON.stringify(authorized).includes(grant))
  const renewed=await read({...bundle,alternateGrantRef:outbox})
  assert.notEqual(renewed.context.identity.proofRef,authorized.context.identity.proofRef)
  for(const override of [{alternateGrantRef:null},{alternateGrantRef:'invalid'},{nativeDigest:undefined},
    {alternateCanExtend:undefined},{alternateCanExtend:'true'},{credits:[...bundle.credits,...bundle.credits]},{intent:'paz-y-salvo'}]){
    assert.equal((await read({...bundle,...override})).status,'blocked')
  }
  assert.equal((await read({...bundle,intent:'receipt',receiptLimit:3})).status,'blocked')
  for(const data of [fixture({certificate:true,intent:'paz-y-salvo'}),fixture(),recentPayments(3)]){
    data.state.bundle.alternateGrantRef=grant
    data.state.bundle.alternateCanExtend=true
    assert.equal(await create(data).read(owner,inbound,null,sourceDigest),null)
    assert.equal(data.state.rawReads,0)
  }
})

test('free-form receipt uses the official latest verified payment and produces a real PDF without exposing identity in the plan',async()=>{
  const data=fixture(),client=create(data)
  const result=await client.read(owner,inbound,null,sourceDigest)
  assert.equal(result.kind,'receipt');assert.equal(result.sourceDigest,sourceDigest);assert.match(result.documentDigest,/^[0-9a-f]{64}$/)
  assert.equal(result.fileName,'recibo-pago-finser.pdf');assert.doesNotMatch(JSON.stringify(result),/Cliente Ficticio|1000000001|3000000001/)
  const bytes=await result.render();assert.equal(Buffer.from(bytes.slice(0,5)).toString(),'%PDF-');assert.ok(bytes.length>1000)
  const afterReserve=await client.read(owner,inbound,outbox,sourceDigest)
  assert.equal(afterReserve.documentDigest,result.documentDigest)
  assert.equal(data.state.reads.filter(item=>item.sql.includes('read_bundle')).at(-1).values[4],outbox)
})

test('reported-payment receipt marker is accepted only for the native primary receipt bundle',async()=>{
  const {createVerifiedHolderCreditSource}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context.ts')
  const {officialCreditPlanPorts}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context-native.ts')
  const read=value=>createVerifiedHolderCreditSource({enabled:true,reader:{read:async()=>value},referenceKey,
    canonical:officialCreditPlanPorts,birthyearEnabled:true,clock:()=>now}).read(owner,inbound,'LAB-REPORTED-PAYMENT')
  const marked=fixture()
  marked.state.bundle.reportedPayment=true
  const primary=await read({...marked.state.bundle,nativeDigest:sourceDigest})
  assert.equal(primary.status,'ready')
  assert.equal(primary.contactAccess,'primary')
  assert.equal(primary.reportedPayment,true)
  for(const invalid of [{reportedPayment:false},{intent:'balance'},{receiptLimit:3},{holderYearSessionRef:outbox}]){
    assert.equal((await read({...marked.state.bundle,nativeDigest:sourceDigest,...invalid})).status,'blocked')
  }
  marked.state.bundle.holderYearSessionRef=outbox
  marked.state.rawReads=0
  assert.equal(await create(marked).read(owner,inbound,null,sourceDigest),null)
  assert.equal(marked.state.rawReads,0)
})

test('registered INSCRITO and APROBADO credits retain balance and verified receipt access while other state boundaries remain enforced',async()=>{
  const {createVerifiedHolderCreditSource}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context.ts')
  const {officialCreditPlanPorts}=await jiti.import('../lib/integraciones/movil-ai/collections-live/credit-context-native.ts')
  const read=value=>createVerifiedHolderCreditSource({enabled:true,reader:{read:async()=>value},referenceKey,
    canonical:officialCreditPlanPorts,birthyearEnabled:true,clock:()=>now}).read(owner,inbound,'LAB-REGISTERED-CREDIT')
  for(const state of ['INSCRITO','APROBADO']){
    const data=fixture()
    data.state.credit.estado=state
    data.state.bundle.credits[0].estado=state
    const balance={...data.state.bundle,intent:'balance',nativeDigest:sourceDigest,supportTopic:'installment-count'}
    const verified=await read(balance)
    assert.equal(verified.status,'ready',state)
    assert.equal(verified.contactAccess,'primary')
    assert.equal(verified.context.source.creditos[0].cuotasPendientes,2)
    assert.equal(verified.context.source.creditos[0].saldoPendiente,200000)
    const alternate={...balance,holderYearSessionRef:outbox}
    const signedIn=await read(alternate)
    assert.equal(signedIn.status,'ready',state)
    assert.equal(signedIn.contactAccess,'session')
    assert.equal(signedIn.canExtend,false)
    const receipt=await create(data).read(owner,inbound,null,sourceDigest)
    assert.equal(receipt.kind,'receipt')
    assert.match(Buffer.from(await receipt.render()).toString('latin1'),/^%PDF-/)
  }
  for(const state of ['GENERADO','ANULADO','CANCELADO','PENDIENTE','RECHAZADO','BORRADOR','ESTADO_NO_PUBLICADO']){
    const rejected=fixture()
    rejected.state.credit.estado=state
    rejected.state.bundle.credits[0].estado=state
    assert.equal((await read({...rejected.state.bundle,intent:'balance',nativeDigest:sourceDigest,supportTopic:'installment-count'})).status,'blocked')
    assert.equal(await create(rejected).read(owner,inbound,null,sourceDigest),null)
    assert.equal(rejected.state.rawReads,0)
  }
  const unsigned=fixture({intent:'paz-y-salvo',certificate:false,paid:300000})
  unsigned.state.credit.estado='INSCRITO'
  unsigned.state.bundle.credits[0].estado='INSCRITO'
  assert.equal(await create(unsigned).read(owner,inbound,null,sourceDigest),null)
})

test('the receipt renderer receives only the official payment projection and changes digest if audited source fields change',async()=>{
  const data=fixture();let projected
  const client=create(data,{renderReceipt:async pdf=>{projected=pdf;return samplePdf}})
  const first=await client.read(owner,inbound,null,sourceDigest);await first.render()
  assert.equal(projected.paymentAmount,100000);assert.equal(projected.paymentSequence,1);assert.equal(projected.receiptNumber,'RP-LAB-CREDITO-001-7')
  assert.equal(projected.clientName,'Cliente Ficticio Documento');assert.equal(projected.totalPaidThroughPayment,100000)
  data.state.active[0].metodoPago='TRANSFERENCIA'
  const changed=await client.read(owner,inbound,outbox,sourceDigest)
  assert.notEqual(changed.documentDigest,first.documentDigest)
})

test('plural request builds one official PDF in newest-first order with at most three distinct receipts, including date ties',async()=>{
  assert.equal(await create(recentPayments(0)).read(owner,inbound,null,sourceDigest),null)
  for(const count of [1,2,3,4]){
    const data=recentPayments(count)
    let projections
    const client=create(data,{renderReceiptBatch:async receipts=>{projections=receipts;return samplePdf}})
    const plan=await client.read(owner,inbound,null,sourceDigest)
    assert.equal(plan.kind,'receipt');assert.equal(plan.fileName,'recibos-pago-finser.pdf')
    assert.equal(plan.caption,'Tus últimos recibos de pago registrados en FINSER PAY.')
    await plan.render()
    const newest=data.state.active.slice(-3).reverse()
    assert.deepEqual(projections.map(p=>p.receiptNumber),newest.map(p=>'RP-LAB-CREDITO-001-'+p.id))
    assert.deepEqual(projections.map(p=>p.paymentSequence),newest.map(p=>p.id-6))
    assert.deepEqual(projections.map(p=>p.totalPaidThroughPayment),newest.map(p=>data.state.active.filter(x=>x.id<=p.id).reduce((sum,x)=>sum+x.valor,0)))
    const reserved=await create(data).read(owner,inbound,outbox,sourceDigest)
    assert.equal(reserved.documentDigest,plan.documentDigest)
    const bytes=Buffer.from(await reserved.render()).toString('latin1')
    assert.match(bytes,/^%PDF-/);assert.equal((bytes.match(/\/Type \/Page\b/g)||[]).length,newest.length)
  }
})

test('batch binds each projected receipt to the snapshot and blocks an unverifiable payment or credit mismatch',async()=>{
  const data=recentPayments(4),client=create(data)
  const first=await client.read(owner,inbound,null,sourceDigest)
  data.state.active[1].metodoPago='BANCOLOMBIA'
  assert.notEqual((await client.read(owner,inbound,outbox,sourceDigest)).documentDigest,first.documentDigest)
  data.state.active[1].fechaEfectivaPagoVerificada=false
  assert.equal(await client.read(owner,inbound,outbox,sourceDigest),null)
  data.state.active[1].fechaEfectivaPagoVerificada=true
  data.state.active[2].creditoId=2
  assert.equal(await client.read(owner,inbound,outbox,sourceDigest),null)
  data.state.bundle.receiptLimit=4
  assert.equal(await client.read(owner,inbound,null,sourceDigest),null)
})

test('mismatch, expiry or multiple eligible credits blocks before any sensitive credit query',async()=>{
  const mismatch=fixture();mismatch.state.sourceDigest='c'.repeat(64)
  const expired=fixture();expired.state.bundle.validUntil='2026-12-28T00:59:59.000Z'
  for(const data of [fixture({multiple:true}),mismatch,expired]){
    assert.equal(await create(data).read(owner,inbound,null,sourceDigest),null)
    assert.equal(data.state.rawReads,0)
  }
})

test('no stale receipt is rendered when the latest payment is unverified or no longer matches the official bundle',async()=>{
  const unverified=fixture({currentVerified:false})
  const older={...unverified.state.active[0],id:6,valor:20000,fechaAbono:new Date('2026-12-25T12:00:00.000Z'),fechaEfectivaPagoVerificada:true}
  unverified.state.active.unshift(older)
  unverified.state.bundle.credits[0].abonos.unshift({id:older.id,valor:older.valor,fechaAbono:older.fechaAbono.toISOString()})
  const unverifiedClient=create(unverified)
  assert.equal(await unverifiedClient.read(owner,inbound,null,sourceDigest),null)
  const changed=fixture();changed.state.active[0].valor+=10000
  assert.equal(await create(changed).read(owner,inbound,outbox,sourceDigest),null)
  assert.equal(await create(fixture(),{enabled:false}).read(owner,inbound,null,sourceDigest),null)
})

test('paz y salvo is rendered from an existing official certificate and exact zero balance without an issuance update',async()=>{
  const data=fixture({intent:'paz-y-salvo',certificate:true,paid:300000}),client=create(data)
  const result=await client.read(owner,inbound,null,sourceDigest)
  assert.equal(result.kind,'paz-y-salvo');assert.match(result.documentDigest,/^[0-9a-f]{64}$/)
  assert.equal(result.fileName,'paz-y-salvo-finser.pdf');assert.doesNotMatch(JSON.stringify(result),/Cliente Ficticio|1000000001|LAB-DEVICE/)
  const bytes=await result.render();assert.equal(Buffer.from(bytes.subarray(0,5)).toString(),'%PDF-');assert.ok(bytes.length>1000)
  assert.ok(data.state.reads.every(row=>!/(UPDATE|INSERT|DELETE)\s/.test(row.sql)))
})

test('issuance timestamp cannot settle a partial balance and no new paz y salvo can be issued by the reader',async()=>{
  for(const data of [fixture({intent:'paz-y-salvo',certificate:true,paid:100000}),fixture({intent:'paz-y-salvo',certificate:false,paid:300000}),fixture({intent:'paz-y-salvo',certificate:true,paid:300000,currentVerified:false})]){
    assert.equal(await create(data).read(owner,inbound,null,sourceDigest),null)
    assert.ok(data.state.reads.every(row=>!/(UPDATE|INSERT|DELETE)\s/.test(row.sql)))
  }
})

test('a renderer cannot return a non-PDF or a stale source document silently',async()=>{
  const data=fixture(),client=create(data,{renderReceipt:async()=>Buffer.from('not-pdf')})
  const prepared=await client.read(owner,inbound,null,sourceDigest)
  await assert.rejects(prepared.render(),/Official document unavailable/)
  data.state.sourceDigest='d'.repeat(64)
  assert.equal(await client.read(owner,inbound,outbox,sourceDigest),null)
})

test('document capability requires the read-only encrypted app session and exact scoped functions',async()=>{
  const data=fixture(),client=create(data)
  assert.equal(await client.verify(),true);assert.equal(data.state.rawReads,0)
  for(const permission of ['encrypted','read_only','scoped_functions','schema_usage','required_reads','optional_reads']){
    const denied=fixture();denied.state.permission[permission]=false
    assert.equal(await create(denied).verify(),false)
    assert.equal(await create(denied).read(owner,inbound,null,sourceDigest),null)
    assert.equal(denied.state.rawReads,0)
  }
  assert.equal(await create(data,{enabled:false}).verify(),false)
})

test('the real catalog query recognizes exact installed definer signatures and rejects a non-TLS local fixture',async()=>{
  const db=new PGlite()
  try{
    await db.exec(`CREATE SCHEMA movil_collections_identity;
      CREATE TABLE public."Credito"(id int); CREATE TABLE public."CreditoAbono"(id int); CREATE TABLE public."Sede"(id int);
      CREATE FUNCTION movil_collections_identity.read_bundle(text,text,text,uuid,uuid) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$ SELECT NULL::jsonb $$;
      CREATE FUNCTION movil_collections_identity.source_digest(text,text,text,uuid,uuid) RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$ SELECT NULL::text $$;`)
    let catalog,error
    const database={async readOnly(operation){await db.exec('BEGIN READ ONLY');try{
      return await operation({async $queryRawUnsafe(sql,...values){try{const result=await db.query(sql,values);catalog=result.rows[0];return result.rows}catch(failure){error=failure;throw failure}}})
    }finally{await db.exec('ROLLBACK')}}}
    const client=createCollectionsDocumentSource({enabled:true,database,referenceKey})
    assert.equal(await client.verify(),false)
    assert.equal(error,undefined);assert.equal(catalog.read_only,true);assert.equal(catalog.scoped_functions,true);assert.equal(catalog.required_reads,true);assert.equal(catalog.optional_reads,true);assert.equal(catalog.encrypted,false)
  }finally{await db.close()}
})

test('native document connection rejects unapproved CAs and never delegates SSL parameters from the application URL',()=>{
  const pem=readFileSync(new URL('../scripts/movil-ai-mfin/tls-ca-root-fixture.pem',import.meta.url),'utf8')
  const ca=new X509Certificate(pem),pin=ca.fingerprint256.replaceAll(':','').toLowerCase(),at=new Date(Date.parse(ca.validFrom)+1000)
  const env={DATABASE_URL:'postgresql://app_fixture:fixture%40pw@postgres.railway.internal:5432/railway?sslmode=disable',FINSER_MOVIL_COLLECTIONS_LIVE_PG_CA_PEM:pem,FINSER_MOVIL_COLLECTIONS_LIVE_PG_CA_SHA256:pin}
  assert.throws(()=>readNativeDocumentDatabaseConfig(env,at),/^Error: Official document unavailable\.$/)
  const config=readNativeDocumentDatabaseConfig(env,at,pin)
  assert.equal(config.user,'app_fixture');assert.equal(config.password,'fixture@pw');assert.equal(config.host,'postgres.railway.internal');assert.equal(config.database,'railway');assert.equal(config.max,1);assert.equal(config.connectionString,undefined)
  assert.equal(config.ssl.rejectUnauthorized,true);assert.equal(config.ssl.servername,'postgres.railway.internal');assert.ok(config.ssl.checkServerIdentity('wrong.railway.internal',{}) instanceof Error)
  assert.equal(config.types.getTypeParser(1114,'text')('2026-12-26 12:30:00').toISOString(),'2026-12-26T12:30:00.000Z')
  const malformed={...env,DATABASE_URL:'credential-fixture-not-a-URL'}
  assert.throws(()=>readNativeDocumentDatabaseConfig(malformed,at,pin),error=>error.message==='Official document unavailable.'&&!String(error.stack).includes('credential-fixture'))
  assert.throws(()=>readNativeDocumentDatabaseConfig({...env,FINSER_MOVIL_COLLECTIONS_LIVE_PG_CA_SHA256:'a'.repeat(64)},at,pin))
})

test('narrow driver starts read-only repeatable-read, verifies TLS and exact login before queries, and rolls back safely',async()=>{
  const events=[],config={user:'app_fixture',host:'postgres.railway.internal',ssl:{rejectUnauthorized:true},max:1}
  let session={login:'app_fixture',role:'app_fixture',read_only:true,encrypted:true}
  const database=createDocumentReadOnlyDatabase(()=>config,supplied=>{assert.equal(supplied,config);return{async connect(){return{
    async query(sql,values){events.push(sql);if(sql.includes('SELECT session_user'))return{rows:[session]};if(sql==='SELECT restricted_fixture')return{rows:[{ok:values[0]===42}]};return{rows:[]}},
    release(destroy){events.push(destroy?'destroy':'release')}
  }}}})
  assert.deepEqual(await database.readOnly(async tx=>tx.$queryRawUnsafe('SELECT restricted_fixture',42)),[{ok:true}])
  assert.equal(events[0],'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');assert.match(events[1],/SELECT session_user/);assert.deepEqual(events.slice(-3),['SELECT restricted_fixture','COMMIT','release'])
  events.length=0;session={...session,encrypted:false};let sensitive=false
  await assert.rejects(database.readOnly(async()=>{sensitive=true}),/Official document unavailable/)
  assert.equal(sensitive,false);assert.deepEqual(events.slice(-2),['ROLLBACK','destroy'])
  events.length=0;session={...session,encrypted:true,role:'another_role'}
  await assert.rejects(database.readOnly(async()=>{sensitive=true}),/Official document unavailable/);assert.equal(sensitive,false)
})
