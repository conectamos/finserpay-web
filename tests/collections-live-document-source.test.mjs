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
const owner={scopeRef:'MCOL-S-'+'1'.repeat(32),ownerRevision:'OWNER-REV-0001',proofDigest:'a'.repeat(64)}
const inbound='00000000-0000-4000-8000-000000000112',outbox='00000000-0000-4000-8000-000000000113'
const sourceDigest='b'.repeat(64),now=new Date('2026-12-28T01:00:00.000Z')
const referenceKey=Buffer.alloc(32,9)
const samplePdf=Buffer.from('%PDF-1.4\nsynthetic')

function fixture({intent='receipt',certificate=false,paid=100000,currentVerified=true,multiple=false}={}){
  const settled=certificate?'2026-12-27T18:00:00.000Z':null
  const credit={id:1,folio:'LAB-CREDITO-001',estado:certificate?'PAZ_Y_SALVO':'ENTREGADO',clienteNombre:'Cliente Ficticio Documento',clienteDocumento:'1000000001',clienteTipoDocumento:'CC',clienteTelefono:'3000000001',
    montoCredito:300000,valorCuota:100000,plazoMeses:3,frecuenciaPago:'QUINCENAL',fechaPrimerPago:new Date('2026-11-17T00:00:00Z'),fechaProximoPago:null,pazYSalvoEmitidoAt:settled?new Date(settled):null,planCapitalVigente:null,
    cuotaInicial:100000,deliverableLabel:'Equipo ficticio',deviceUid:'LAB-DEVICE',referenciaEquipo:'LAB PHONE',imei:'350000000000031',sedeNombre:'Sede de laboratorio'}
  const active=[{id:7,creditoId:1,valor:paid,fechaAbono:new Date('2026-12-26T12:00:00.000Z'),createdAt:new Date('2026-12-26T12:00:01.000Z'),metodoPago:'EFECTIVO',observacion:null,fechaEfectivaPagoVerificada:currentVerified}]
  const subject={id:credit.id,folio:credit.folio,estado:credit.estado,montoCredito:credit.montoCredito,valorCuota:credit.valorCuota,plazoMeses:credit.plazoMeses,frecuenciaPago:credit.frecuenciaPago,
    fechaPrimerPago:credit.fechaPrimerPago.toISOString(),fechaProximoPago:null,pazYSalvoEmitidoAt:settled,planCapitalVigente:null,abonos:active.map(row=>({id:row.id,valor:row.valor,fechaAbono:row.fechaAbono.toISOString().slice(0,-1)}))}
  const bundle={conversationId:'00000000-0000-4000-8000-000000000111',inboundId:inbound,version:2,receivedAt:'2026-12-28T00:59:00.000Z',proofRef:'OWNER-PROOF-0001',ownerObservedAt:'2026-12-28T00:59:45.000Z',validUntil:'2026-12-28T01:01:00.000Z',intent,credits:multiple?[subject,{...subject,id:2,folio:'LAB-CREDITO-002'}]:[subject]}
  const state={bundle,sourceDigest,credit,active,reads:[],rawReads:0,transactions:0,permission:{role:'app_fixture',login:'app_fixture',read_only:true,encrypted:true,login_role:true,schema_usage:true,scoped_functions:true,required_reads:true,optional_reads:true}}
  const database={async readOnly(operation){
    state.transactions++
    return operation({async $queryRawUnsafe(sql,...values){
      state.reads.push({sql,values})
      if(sql.includes('WITH procedures AS'))return [state.permission]
      if(sql.includes('movil_collections_identity.read_bundle')){
        assert.deepEqual(values.slice(0,4),[owner.scopeRef,owner.ownerRevision,owner.proofDigest,inbound])
        return [{bundle:state.bundle,source_digest:state.sourceDigest}]
      }
      if(sql.includes('FROM public."Credito" c')){state.rawReads++;assert.deepEqual(values,[state.credit.id,state.credit.folio,state.credit.estado,state.bundle.intent==='paz-y-salvo']);return [state.credit]}
      if(sql.includes('FROM public."CreditoAbono"')){state.rawReads++;assert.deepEqual(values,[state.credit.id]);return state.active}
      if(sql.includes('to_regclass'))return [{ready:false,name:null}]
      throw Error('Unexpected query in synthetic read-only fixture.')
    }})
  }}
  return {state,database}
}
function create(data,overrides={}){return createCollectionsDocumentSource({enabled:true,database:data.database,referenceKey,clock:()=>new Date(now),...overrides})}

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
