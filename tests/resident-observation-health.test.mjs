import test from 'node:test'
import assert from 'node:assert/strict'
import {createJiti} from 'jiti'
const {createResidentHealth}=await createJiti(import.meta.url).import('../lib/integraciones/movil-ai/collections-live/resident-health.ts')

const healthy={healthy:true,observed:0,accepted:0,held:0,pendingCount:0,oldestPendingAt:null}
const failed={...healthy,healthy:false,held:1}
function lab(){
 let at=1_000_000
 const reports=[]
 const health=createResidentHealth({clock:()=>at,alert:(code,snapshot)=>reports.push({code,snapshot})})
 health.enable()
 return {health,reports,at:()=>at,advance:ms=>{at+=ms}}
}

test('healthy empty observations refresh the watchdog; an in-flight or missing cycle stalls and recovers once',()=>{
 const f=lab()
 f.health.record(healthy)
 f.advance(20_000);f.health.record(healthy)
 f.advance(20_000);f.health.check()
 assert.deepEqual(f.reports,[])
 assert.equal(f.health.snapshot().lastHealthyAgeMs,20_000)
 f.advance(10_000);f.health.check();f.health.check()
 assert.deepEqual(f.reports.map(row=>row.code),['observation-stalled'])
 f.advance(60_000);f.health.check()
 assert.equal(f.reports.length,1)
 f.health.record(healthy)
 assert.equal(f.health.snapshot().lastHealthyAgeMs,0)
 assert.deepEqual(f.reports.map(row=>row.code),['observation-stalled','observation-recovered'])
})

test('admission or observation failures remain unhealthy, respect startup grace and clear on intentional disable',()=>{
 const f=lab()
 f.health.record(failed);f.health.record(failed);f.health.record(failed)
 assert.equal(f.health.snapshot().consecutiveFailures,3)
 assert.deepEqual(f.reports,[])
 f.advance(29_999);f.health.check()
 assert.deepEqual(f.reports,[])
 f.advance(1);f.health.check()
 assert.equal(f.reports[0].code,'observation-stalled')
 f.health.disable();f.advance(120_000);f.health.check();f.health.record(failed)
 assert.deepEqual(f.health.snapshot(),{enabled:false,activeForMs:0,lastHealthyAgeMs:null,lastCycleAgeMs:null,
   consecutiveFailures:0,observed:0,accepted:0,held:0,pendingCount:0,oldestPendingAgeMs:null,pendingEvidenceFresh:false})
 assert.equal(f.reports.length,1)
 f.health.enable();f.advance(29_999);f.health.check()
 assert.equal(f.reports.length,1)
})

test('three consecutive failed cycles trigger after grace even with a recent successful observation',()=>{
 const f=lab()
 f.advance(31_000);f.health.record(healthy)
 f.advance(1_000);f.health.record(failed)
 f.advance(1_000);f.health.record(failed)
 assert.deepEqual(f.reports,[])
 f.advance(1_000);f.health.record(failed)
 assert.deepEqual(f.reports.map(row=>row.code),['observation-stalled'])
 assert.equal(f.reports[0].snapshot.lastHealthyAgeMs,3_000)
 f.health.record(healthy)
 assert.deepEqual(f.reports.map(row=>row.code),['observation-stalled','observation-recovered'])
})

test('aged unconfirmed work is reported only after consecutive healthy observations and clears when old work is gone',()=>{
 const f=lab()
 f.health.record(healthy)
 f.advance(30_000)
 const oldest=f.at()-121_000
 const pending={...healthy,observed:2,accepted:1,held:1,pendingCount:1,oldestPendingAt:oldest}
 f.health.record(pending)
 assert.deepEqual(f.reports,[])
 f.advance(1_000);f.health.record(pending)
 assert.deepEqual(f.reports.map(row=>row.code),['aged-pending'])
 assert.equal(f.reports[0].snapshot.pendingCount,1)
 assert.equal(f.reports[0].snapshot.oldestPendingAgeMs,122_000)
 f.advance(1_000);f.health.record(pending);f.health.check()
 assert.equal(f.reports.length,1)
 // New younger pending messages need not keep an old incident open.
 f.health.record({...pending,oldestPendingAt:f.at()})
 assert.deepEqual(f.reports.map(row=>row.code),['aged-pending','pending-recovered'])
})

test('stale pending evidence during observation outage never creates a false aged alert',()=>{
 const f=lab()
 f.health.record({...healthy,pendingCount:1,oldestPendingAt:f.at()-180_000})
 f.advance(30_000);f.health.record(failed);f.health.check()
 assert.deepEqual(f.reports.map(row=>row.code),['observation-stalled'])
 assert.equal(f.reports[0].snapshot.pendingEvidenceFresh,false)
 f.health.record(healthy)
 assert.deepEqual(f.reports.map(row=>row.code),['observation-stalled','observation-recovered'])
})

test('a diagnostic consumer error cannot interrupt a resident cycle',()=>{
 let at=1_000_000,calls=0
 const f=createResidentHealth({clock:()=>at,alert:()=>{calls++;throw Error('diagnostic offline')}})
 f.enable()
 at+=30_000
 assert.doesNotThrow(()=>f.check())
 assert.doesNotThrow(()=>f.record(healthy))
 assert.equal(calls,2)
})
