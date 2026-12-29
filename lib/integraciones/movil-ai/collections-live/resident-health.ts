type CycleResult={healthy:boolean;observed:number;accepted:number;held:number;pendingCount:number;oldestPendingAt:number|null}
type HealthCode='observation-stalled'|'aged-pending'|'observation-recovered'|'pending-recovered'
export type ResidentHealthSnapshot={enabled:boolean;activeForMs:number;lastHealthyAgeMs:number|null;lastCycleAgeMs:number|null;consecutiveFailures:number;observed:number;accepted:number;held:number;pendingCount:number;oldestPendingAgeMs:number|null;pendingEvidenceFresh:boolean}

const startupGrace=30_000
const observationLimit=30_000
const pendingLimit=120_000
const warningCooldown=60_000

/** Local, bounded watchdog. It consumes only counts/timestamps from the
 * existing resident cycle. It neither probes a provider nor enqueues work. */
export function createResidentHealth(input:{clock?:()=>number;alert?:(code:HealthCode,snapshot:ResidentHealthSnapshot)=>void}={}){
  const now=input.clock??Date.now
  const alert=input.alert??((code,snapshot)=>console.warn('[collections-resident-health]',code,snapshot))
  let startedAt:number|null=null,lastHealthyAt:number|null=null,lastCycleAt:number|null=null
  let failures=0,pendingCycles=0,observed=0,accepted=0,held=0,pendingCount=0,oldestPendingAt:number|null=null
  let observationAlerted=false,pendingAlerted=false
  let lastObservationAlertAt=-Infinity,lastPendingAlertAt=-Infinity
  const age=(value:number|null,at:number)=>value===null?null:Math.max(0,at-value)
  function snapshot(at=now()):ResidentHealthSnapshot{
    return {enabled:startedAt!==null,activeForMs:age(startedAt,at)??0,lastHealthyAgeMs:age(lastHealthyAt,at),lastCycleAgeMs:age(lastCycleAt,at),
      consecutiveFailures:failures,observed,accepted,held,pendingCount,oldestPendingAgeMs:age(oldestPendingAt,at),
      pendingEvidenceFresh:lastHealthyAt!==null&&failures===0&&at-lastHealthyAt<observationLimit}
  }
  const report=(code:HealthCode,at:number)=>{try{alert(code,snapshot(at))}catch{/* Health reporting cannot interrupt the worker. */}}
  function enable(){if(startedAt===null)startedAt=now()}
  function disable(){
    startedAt=null;lastHealthyAt=null;lastCycleAt=null;failures=0;pendingCycles=0
    observed=0;accepted=0;held=0;pendingCount=0;oldestPendingAt=null
    observationAlerted=false;pendingAlerted=false;lastObservationAlertAt=-Infinity;lastPendingAlertAt=-Infinity
  }
  function check(){
    const at=now()
    if(startedAt===null||at-startedAt<startupGrace)return
    const stalled=failures>=3||at-(lastHealthyAt??startedAt)>=observationLimit
    if(stalled){
      if(!observationAlerted&&at-lastObservationAlertAt>=warningCooldown){observationAlerted=true;lastObservationAlertAt=at;report('observation-stalled',at)}
    }else if(observationAlerted){observationAlerted=false;report('observation-recovered',at)}
    // During observation failure the pending data is stale. Warn about aged
    // unconfirmed work only when repeatedly observed by healthy cycles.
    const overdue=!stalled&&failures===0&&pendingCycles>=2&&pendingCount>0&&oldestPendingAt!==null&&at-oldestPendingAt>=pendingLimit
    if(overdue){
      if(!pendingAlerted&&at-lastPendingAlertAt>=warningCooldown){pendingAlerted=true;lastPendingAlertAt=at;report('aged-pending',at)}
    }else if(pendingAlerted&&!stalled&&failures===0&&(pendingCount===0||oldestPendingAt!==null&&at-oldestPendingAt<pendingLimit)){
      pendingAlerted=false;report('pending-recovered',at)
    }
  }
  function record(cycle:CycleResult){
    if(startedAt===null)return
    const at=now()
    lastCycleAt=at;observed=cycle.observed;accepted=cycle.accepted;held=cycle.held
    if(cycle.healthy){
      lastHealthyAt=at;failures=0
      pendingCount=cycle.pendingCount
      oldestPendingAt=pendingCount>0&&cycle.oldestPendingAt!==null&&Number.isFinite(cycle.oldestPendingAt)&&cycle.oldestPendingAt<=at?cycle.oldestPendingAt:null
      pendingCycles=pendingCount>0?Math.min(pendingCycles+1,2):0
    }else{
      failures=Math.min(failures+1,Number.MAX_SAFE_INTEGER)
      pendingCycles=0
    }
    check()
  }
  return {enable,disable,check,record,snapshot}
}
