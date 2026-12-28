import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { createJiti } from 'jiti'

const root=path.resolve(import.meta.dirname,'..')
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}})
const {loadSaraLearningReport,querySaraLearningRows,saraLearningTopics,favorableRate}=await jiti.import('../lib/integraciones/movil-ai/collections-live/sara-learning-report.ts')

const now=new Date('2026-12-28T18:00:00Z')
const scope='MCOL-S-'+'a'.repeat(32),other='MCOL-S-'+'b'.repeat(32)
const prefix='FINSER_MOVIL_COLLECTIONS_LIVE_'
const enabled={
  [prefix+'ENABLED']:'true',[prefix+'RESIDENT_ENABLED']:'true',[prefix+'DISPATCHER']:'finser-resident',
  [prefix+'LEARNING_ENABLED']:'true',[prefix+'SCOPE_REF']:scope,
}
const admin={userId:11,sellerId:null,key:'admin:11',name:'Administración ficticia',central:true,admin:true,supervisor:false,analyst:false,aliadoId:1,sedeId:1}
const analyst={...admin,key:'analyst:11',central:false,admin:false,analyst:true}
function row(topic='greeting',overrides={}){
  return {day:'2026-12-28',topic,weight:20,baseline_positive:8,baseline_negative:4,baseline_neutral:2,
    alternative_positive:9,alternative_negative:3,alternative_neutral:1,...overrides}
}
const results=rows=>async()=>({status:'ready',rows})

test('learning report checks central administrator and resident feature gate before any database read',async()=>{
  let reads=0
  const read=async()=>{reads++;return {status:'ready',rows:[]}}
  await assert.rejects(()=>loadSaraLearningReport(analyst,{env:enabled,now,read}),error=>error.status===403)
  await assert.rejects(()=>loadSaraLearningReport({...admin,key:'analyst:11'},{env:enabled,now,read}),error=>error.status===403)
  assert.equal(reads,0)
  for(const env of [{},{...enabled,[prefix+'LEARNING_ENABLED']:'false'},{...enabled,[prefix+'DISPATCHER']:'movil-local'},
    {...enabled,[prefix+'SCOPE_REF']:'unverified'},{...enabled,[prefix+'RESIDENT_ENABLED']:'false'}]){
    const report=await loadSaraLearningReport(admin,{env,now,read})
    assert.equal(report.state,'disabled')
    assert.equal(report.pendingReason,null)
    assert.equal(report.currentTopicCount,null)
  }
  assert.equal(reads,0)
})

test('learning report states separate the current revision, known results, neutral outcomes and invalid rows',async()=>{
  let requested
  const active=await loadSaraLearningReport(admin,{env:enabled,now,read:async(...params)=>{
    requested=params;return {status:'ready',rows:saraLearningTopics.map(topic=>row(topic))}
  }})
  assert.deepEqual(requested,[scope,'2026-12-15','2026-12-28'])
  assert.equal(active.state,'active')
  assert.equal(active.pendingReason,null)
  assert.equal(active.currentTopicCount,5)
  assert.equal(active.algorithm,'copy-v1')
  assert.equal(active.current.length,5)
  assert.equal(favorableRate(active.current[0].baseline),8/12)
  assert.equal(favorableRate(active.current[0].alternative),9/12)
  assert.doesNotMatch(JSON.stringify(active),/MCOL-S-|owner_revision|Administración ficticia/)
  const stale=await loadSaraLearningReport(admin,{env:enabled,now,read:results([row('greeting',{day:'2026-12-27',weight:80})])})
  assert.equal(stale.state,'pending')
  assert.equal(stale.pendingReason,'no_snapshot')
  assert.equal(stale.currentTopicCount,0)
  assert.deepEqual(stale.current,[])
  assert.equal(stale.history[0].weight,80)
  const empty=await loadSaraLearningReport(admin,{env:enabled,now,read:results([])})
  assert.equal(empty.pendingReason,'no_snapshot')
  assert.equal(empty.currentTopicCount,0)
  const incomplete=await loadSaraLearningReport(admin,{env:enabled,now,read:results([row()])})
  assert.equal(incomplete.pendingReason,'incomplete_snapshot')
  assert.equal(incomplete.currentTopicCount,1)
  const unknown=await loadSaraLearningReport(admin,{env:enabled,now,read:results(saraLearningTopics.map(topic=>row(topic,{
    baseline_positive:0,baseline_negative:0,baseline_neutral:5,alternative_positive:0,alternative_negative:0,alternative_neutral:3
  })))})
  assert.equal(unknown.state,'no-sample')
  assert.equal(unknown.pendingReason,null)
  assert.equal(unknown.currentTopicCount,5)
  assert.equal(favorableRate(unknown.current[0].baseline),null)
  const invalid=[row('unknown'),row('greeting',{weight:100}),row('greeting',{day:'2026-12-29'}),
    row('greeting',{baseline_positive:-1}),{...row(),message:'No mostrar contenido'}]
  for(const item of invalid){
    const report=await loadSaraLearningReport(admin,{env:enabled,now,read:results([item])})
    assert.equal(report.state,'pending')
    assert.equal(report.pendingReason,'invalid_aggregate')
    assert.equal(report.currentTopicCount,null)
    assert.deepEqual(report.history,[])
  }
  assert.equal((await loadSaraLearningReport(admin,{env:enabled,now,read:results([row(),row()])})).pendingReason,'invalid_aggregate')
  const driverFailure=await loadSaraLearningReport(admin,{env:enabled,now,read:async()=>{throw Error('private driver error')}})
  assert.equal(driverFailure.pendingReason,'read_unavailable')
  assert.equal(driverFailure.currentTopicCount,null)
  assert.doesNotMatch(JSON.stringify(driverFailure),/private driver error/)
  for(const status of ['schema_missing','owner_inactive']){
    const report=await loadSaraLearningReport(admin,{env:enabled,now,read:async()=>({status,rows:[]})})
    assert.equal(report.state,'pending')
    assert.equal(report.pendingReason,status)
    assert.equal(report.currentTopicCount,null)
  }
})

test('read-only aggregate SQL exposes only the exact live owner, algorithm and previous fourteen activation days',async()=>{
  const db=new PGlite()
  try{
    assert.deepEqual(await querySaraLearningRows(db,scope,'2026-12-15','2026-12-28'),{status:'schema_missing',rows:[]})
    await db.exec(`CREATE SCHEMA movil_collections_live; CREATE SCHEMA movil_collections_learning;
      CREATE TABLE movil_collections_live.scope(scope_ref text PRIMARY KEY,owner_revision text,proof_digest text,observed_at timestamptz,valid_until timestamptz,revoked_at timestamptz);
      CREATE TABLE movil_collections_live.fixture_control(scope_ref text PRIMARY KEY,mode text,owner_revision text,proof_digest text,conflict boolean);
      CREATE FUNCTION movil_collections_live.service_state(s text) RETURNS TABLE(mode text,owner_revision text,proof_digest text,conflict boolean)
        LANGUAGE sql STABLE AS $$SELECT mode,owner_revision,proof_digest,conflict FROM movil_collections_live.fixture_control WHERE scope_ref=s$$;
      CREATE TABLE movil_collections_learning.daily_snapshot(scope_ref text,owner_revision text,algorithm text,day date,topic text,
        baseline_positive integer,baseline_negative integer,baseline_neutral integer,alternative_positive integer,alternative_negative integer,alternative_neutral integer,weight integer,created_at timestamptz DEFAULT now(),
        PRIMARY KEY(scope_ref,owner_revision,algorithm,day,topic));`)
    for(const id of [scope,other]){
      await db.query(`INSERT INTO movil_collections_live.scope VALUES($1,'current-revision','proof-digest',now()-interval '1 minute',now()+interval '10 minutes',NULL)`,[id])
      await db.query(`INSERT INTO movil_collections_live.fixture_control VALUES($1,'live','current-revision','proof-digest',false)`,[id])
    }
    const insert=async(s,revision,algorithm,day,topic,positive)=>db.query(`INSERT INTO movil_collections_learning.daily_snapshot
      (scope_ref,owner_revision,algorithm,day,topic,baseline_positive,baseline_negative,baseline_neutral,alternative_positive,alternative_negative,alternative_neutral,weight)
      VALUES($1,$2,$3,$4::date,$5,$6,4,2,9,3,1,20)`,[s,revision,algorithm,day,topic,positive])
    await insert(scope,'current-revision','copy-v1','2026-12-28','greeting',8)
    await insert(scope,'current-revision','copy-v1','2026-12-27','clarification',10)
    await insert(scope,'old-revision','copy-v1','2026-12-28','greeting',111)
    await insert(other,'current-revision','copy-v1','2026-12-28','greeting',222)
    await insert(scope,'current-revision','other-algorithm','2026-12-28','greeting',333)
    await insert(scope,'current-revision','copy-v1','2026-12-14','greeting',444)
    await insert(scope,'current-revision','copy-v1','2026-12-29','greeting',555)
    const statements=[]
    const read=async(ref,from,today)=>{
      await db.query('BEGIN READ ONLY')
      try{return await querySaraLearningRows({async query(sql,params){statements.push(sql);return db.query(sql,params)}},ref,from,today)}
      finally{await db.query('ROLLBACK')}
    }
    const scoped=await loadSaraLearningReport(admin,{env:enabled,now,read})
    assert.equal(scoped.state,'pending') // only two synthetic snapshots, not the complete current day
    assert.equal(scoped.pendingReason,'incomplete_snapshot')
    assert.equal(scoped.currentTopicCount,1)
    assert.deepEqual(scoped.history.map(r=>[r.day,r.topic,r.baseline.positive]),[['2026-12-28','greeting',8],['2026-12-27','clarification',10]])
    assert.ok(statements.every(sql=>/^\s*(SELECT|WITH)\b/.test(sql)))
    assert.doesNotMatch(JSON.stringify(scoped),/current-revision|proof-digest|MCOL-S-|111|222|333|444|555/)
    await db.query(`UPDATE movil_collections_live.fixture_control SET conflict=true WHERE scope_ref=$1`,[scope])
    const conflict=await loadSaraLearningReport(admin,{env:enabled,now,read})
    assert.equal(conflict.pendingReason,'owner_inactive')
    assert.equal(conflict.currentTopicCount,null)
    assert.deepEqual(conflict.history,[])
    await db.query(`UPDATE movil_collections_live.fixture_control SET conflict=false WHERE scope_ref=$1`,[scope])
    await db.query(`UPDATE movil_collections_live.scope SET revoked_at=now() WHERE scope_ref=$1`,[scope])
    const revoked=await loadSaraLearningReport(admin,{env:enabled,now,read})
    assert.equal(revoked.pendingReason,'owner_inactive')
    assert.equal(revoked.currentTopicCount,null)
    assert.deepEqual(revoked.history,[])
  }finally{await db.close()}
})
