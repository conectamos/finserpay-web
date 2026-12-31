import test from 'node:test'
import assert from 'node:assert/strict'
import {createJiti} from 'jiti'
import {fileURLToPath} from 'node:url'
import path from 'node:path'
import {readFileSync} from 'node:fs'
import {X509Certificate} from 'node:crypto'
import {residentRole,residentRoleQuery,verifyResidentSupervisionRelease} from '../scripts/movil-ai-mfin/collections-resident-boundary.mjs'

const root=fileURLToPath(new URL('..',import.meta.url))
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}})
const {createResidentRecovery}=await jiti.import('../lib/integraciones/movil-ai/collections-live/resident-recovery.ts')
const {createRecoverableCollectionsPool}=await jiti.import('../lib/integraciones/movil-ai/collections-live/resident-pool.ts')

test('exact predeploy uses the existing live worker and only read-only boundary and aggregate owner queries',async()=>{
  const pem=readFileSync(new URL('../scripts/movil-ai-mfin/tls-ca-root-fixture.pem',import.meta.url),'utf8')
  const ca=new X509Certificate(pem),now=new Date(Date.parse(ca.validFrom)+1000),commit='a'.repeat(40),prefix='FINSER_MOVIL_COLLECTIONS_LIVE_'
  const env={FINSER_COLLECTIONS_RESIDENT_SUPERVISION_RELEASE_COMMIT:commit,RAILWAY_GIT_COMMIT_SHA:commit,FINSER_VENDEDOR_CHAT_RELEASE_COMMIT:'b'.repeat(40),
    [prefix+'ENABLED']:'true',[prefix+'RESIDENT_ENABLED']:'true',[prefix+'DISPATCHER']:'finser-resident',[prefix+'PG_ROLE']:residentRole,[prefix+'SCOPE_REF']:'TEST-SCOPE-0001',
    [prefix+'DATABASE_URL']:`postgresql://${residentRole}:${'c'.repeat(43)}@postgres.railway.internal/postgres`,[prefix+'PG_CA_PEM']:pem,[prefix+'PG_CA_SHA256']:ca.fingerprint256,
    [prefix+'REQUEST_KEY_ID']:'fixture-read',[prefix+'RESPONSE_KEY_ID']:'fixture-signed',[prefix+'REQUEST_KEY_HEX']:'1'.repeat(64),[prefix+'RESPONSE_KEY_HEX']:'2'.repeat(64),[prefix+'REFERENCE_KEY_HEX']:'3'.repeat(64)}
  const boundary={login:residentRole,role:residentRole,encrypted:true,restricted:true,no_memberships:true,no_tables:true,no_schema_create:true,no_other_definers:true}
  const owner={mode:'live',conflict:false,owner_revision:'TEST-OWNER-001',proof_digest:'d'.repeat(64)}
  const queries=[];let opened=0,closed=0,roleResult=boundary,ownerResult=owner
  const connect=async options=>{opened++;assert.equal(options.ssl.rejectUnauthorized,true);assert.equal(options.query_timeout,12000);return {async connect(){},async end(){closed++},async query(sql,args){queries.push(sql);if(sql===residentRoleQuery)return{rows:[roleResult]};if(sql.startsWith('SELECT * FROM movil_collections_live.service_state')){assert.deepEqual(args,['TEST-SCOPE-0001']);return{rows:[ownerResult]}}return{rows:[]}}}}
  for(const change of [{RAILWAY_GIT_COMMIT_SHA:'e'.repeat(40)},{FINSER_VENDEDOR_CHAT_RELEASE_COMMIT:commit},{[prefix+'RESIDENT_ENABLED']:'false'},{[prefix+'PG_CA_SHA256']:'f'.repeat(64)},{[prefix+'RESPONSE_KEY_HEX']:'1'.repeat(64)}])
    await assert.rejects(verifyResidentSupervisionRelease({...env,...change},{now,connect}),/FINSER_RESIDENT_SUPERVISION_/)
  assert.equal(opened,0)
  assert.deepEqual(await verifyResidentSupervisionRelease(env,{now,connect}),{readOnly:true,verified:true,encrypted:true,restricted:true,ownerMode:'live',messagesSent:0,customerDataRead:false})
  assert.deepEqual(queries,['BEGIN READ ONLY',residentRoleQuery,'SELECT * FROM movil_collections_live.service_state($1)','COMMIT'])
  queries.length=0;roleResult={...boundary,encrypted:false}
  await assert.rejects(verifyResidentSupervisionRelease(env,{now,connect}),/BOUNDARY/)
  assert.deepEqual(queries,['BEGIN READ ONLY',residentRoleQuery,'ROLLBACK'])
  queries.length=0;roleResult=boundary;ownerResult={...owner,conflict:true}
  await assert.rejects(verifyResidentSupervisionRelease(env,{now,connect}),/OWNER/)
  assert.deepEqual(queries,['BEGIN READ ONLY',residentRoleQuery,'SELECT * FROM movil_collections_live.service_state($1)','ROLLBACK'])
  assert.equal(opened,closed)
  const predeploy=readFileSync(new URL('../scripts/railway-predeploy.mjs',import.meta.url),'utf8')
  assert.ok(predeploy.indexOf('FINSER_COLLECTIONS_RESIDENT_SUPERVISION_RELEASE_COMMIT')<predeploy.indexOf('FINSER_SARA_PAYMENT_PROOF_RELEASE_COMMIT'))
})

test('bounded recovery only retries after the previous cycle settles and resets after success',()=>{
  let at=Date.parse('2026-12-30T12:00:00.000Z')
  const recovery=createResidentRecovery(()=>at)
  assert.deepEqual(recovery.snapshot(),{state:'idle',attempts:0,lastAt:null,nextAt:null,inFlightAgeMs:null})
  for(const delay of [0,0,2000,4000,8000,16000,30000,30000]){
    assert.equal(recovery.begin(),true)
    assert.equal(recovery.begin(),false)
    recovery.finish(false)
    assert.equal(recovery.snapshot().state,'retry-wait')
    assert.equal(Date.parse(recovery.snapshot().nextAt)-at,delay)
    if(delay){at+=delay-1;assert.equal(recovery.begin(),false);at++}
    else at+=1000
  }
  assert.equal(recovery.snapshot().attempts,7)
  assert.equal(recovery.begin(),true)
  recovery.finish(true)
  assert.equal(recovery.snapshot().state,'idle')
  assert.equal(recovery.snapshot().attempts,8)
  assert.equal(recovery.snapshot().nextAt,null)
  assert.equal(recovery.begin(),true)
  assert.equal(recovery.snapshot().attempts,8)
  recovery.finish(false)
  assert.equal(Date.parse(recovery.snapshot().nextAt),at)
  assert.equal(recovery.snapshot(false).state,'disabled')
  assert.equal(recovery.snapshot(false).nextAt,null)
})

test('a stalled cycle remains owned and cannot trigger another financial or delivery attempt',()=>{
  let at=0
  const recovery=createResidentRecovery(()=>at)
  assert.equal(recovery.begin(),true)
  at=119_999
  assert.equal(recovery.markStall(),false)
  assert.equal(recovery.snapshot().state,'running')
  at++
  assert.equal(recovery.markStall(),true)
  assert.equal(recovery.snapshot().state,'in-flight-stalled')
  assert.equal(recovery.snapshot().inFlightAgeMs,120_000)
  at+=600_000
  assert.equal(recovery.begin(),false)
  assert.equal(recovery.markStall(),false)
  recovery.finish(false)
  assert.equal(recovery.begin(),true)
  assert.equal(recovery.snapshot().attempts,1)
  recovery.finish(true)
  assert.equal(recovery.snapshot().state,'idle')
})

test('scoped pg pools bound connection responses and contain idle errors without leaking details',async t=>{
  const logs=[]
  t.mock.method(console,'warn',(...args)=>logs.push(args.join(' ')))
  const resident=createRecoverableCollectionsPool({statement_timeout:8000})
  const documents=createRecoverableCollectionsPool({statement_timeout:12000})
  try{
    assert.equal(resident.options.query_timeout,12000)
    assert.equal(documents.options.query_timeout,16000)
    assert.equal(resident.options.keepAlive,true)
    assert.equal(resident.options.keepAliveInitialDelayMillis,5000)
    resident.emit('error',new Error('simulated secret or identifier'))
    resident.emit('error',new Error('another simulated secret'))
    assert.deepEqual(logs,['[collections-resident] idle connection lost; pool will replace it'])
  }finally{await resident.end();await documents.end()}
})

test('resident scheduler backs off unavailable observations, recovers and does not restart an in-flight turn',async t=>{
  const {startCollectionsResidentWorker}=await jiti.import('../lib/integraciones/movil-ai/collections-live/resident.ts')
  const settings={NODE_ENV:'production',NEXT_PHASE:'',FINSER_MOVIL_COLLECTIONS_LIVE_ENABLED:'true',FINSER_MOVIL_COLLECTIONS_LIVE_RESIDENT_ENABLED:'true',FINSER_MOVIL_COLLECTIONS_LIVE_DISPATCHER:'finser-resident',FINSER_MOVIL_COLLECTIONS_LIVE_LEARNING_ENABLED:'false',DAPTA_BIENVENIDA_ENABLED:'false'}
  const oldEnv=Object.fromEntries(Object.keys(settings).map(key=>[key,process.env[key]]))
  const priorState=globalThis.__finserCollectionsResident
  Object.assign(process.env,settings);delete globalThis.__finserCollectionsResident
  t.after(()=>{
    for(const [key,value] of Object.entries(oldEnv))if(value===undefined)delete process.env[key];else process.env[key]=value
    if(priorState)globalThis.__finserCollectionsResident=priorState;else delete globalThis.__finserCollectionsResident
  })
  const timers=[],logs=[]
  t.mock.method(globalThis,'setInterval',(run,ms)=>{const timer={ms,run,unref(){}};timers.push(timer);return timer})
  t.mock.method(console,'warn',(...args)=>logs.push(args.join(' ')))
  let at=0,ticks=0,checks=0,failures=0,release
  const held=new Promise(resolve=>{release=resolve})
  const runtime={checkObservationHealth(){checks++},observationHealth(){return{consecutiveFailures:failures}},
    async tick(){ticks++;if(ticks===4){await held;failures=0}else if(ticks<=3)failures++;return {observed:0,accepted:0,held:0}},async refreshLearning(){return false}}
  const settle=()=>new Promise(resolve=>setImmediate(resolve))
  startCollectionsResidentWorker(()=>runtime,undefined,()=>at)
  await settle()
  assert.equal(timers.length,1)
  const run=async(ms)=>{at+=ms;timers[0].run();await settle()}
  await run(1000);await run(1000)
  assert.equal(ticks,3)
  assert.equal(globalThis.__finserCollectionsResident.recovery.snapshot().state,'retry-wait')
  await run(1000);assert.equal(ticks,3)
  await run(1000);assert.equal(ticks,4)
  await run(120_000);assert.equal(ticks,4)
  await run(120_000);assert.equal(ticks,4)
  assert.equal(globalThis.__finserCollectionsResident.recovery.snapshot().state,'in-flight-stalled')
  assert.equal(logs.filter(log=>log.includes('in-flight cycle stalled')).length,1)
  release();await settle()
  await run(1000);assert.equal(ticks,5)
  assert.equal(globalThis.__finserCollectionsResident.recovery.snapshot().state,'idle')
  assert.equal(globalThis.__finserCollectionsResident.recovery.snapshot().attempts,3)
  assert.equal(checks,8)
  process.env.FINSER_MOVIL_COLLECTIONS_LIVE_RESIDENT_ENABLED='false'
  await run(1000);assert.equal(ticks,5)
})
