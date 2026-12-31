const stallLimitMs=120_000
const maximumDelayMs=30_000

export type ResidentRecoverySnapshot={
  state:'idle'|'running'|'retry-wait'|'in-flight-stalled'|'disabled'
  attempts:number
  lastAt:string|null
  nextAt:string|null
  inFlightAgeMs:number|null
}

export const disabledResidentRecovery:ResidentRecoverySnapshot={state:'disabled',attempts:0,lastAt:null,nextAt:null,inFlightAgeMs:null}

/** One attempt remains owned until it settles. A timeout is evidence of a
 * stall, never permission to start a parallel financial or transport turn. */
export function createResidentRecovery(clock:()=>number=Date.now){
  let startedAt:number|null=null,nextAt:number|null=null,lastAt:number|null=null
  let failures=0,attempts=0
  let stallReported=false
  const instant=(value:number|null)=>value===null?null:new Date(value).toISOString()
  const increment=(value:number)=>Math.min(value+1,Number.MAX_SAFE_INTEGER)

  function snapshot(enabled=true):ResidentRecoverySnapshot{
    const age=startedAt===null?null:Math.max(0,clock()-startedAt)
    const state=!enabled?'disabled':age!==null?(age>=stallLimitMs?'in-flight-stalled':'running'):nextAt!==null?'retry-wait':'idle'
    return {state,attempts,lastAt:instant(lastAt),nextAt:enabled?instant(nextAt):null,inFlightAgeMs:age}
  }

  function begin(){
    const at=clock()
    if(startedAt!==null||nextAt!==null&&at<nextAt)return false
    if(failures>0){attempts=increment(attempts);lastAt=at}
    startedAt=at;nextAt=null;stallReported=false
    return true
  }

  function finish(healthy:boolean){
    if(startedAt===null)return
    startedAt=null;stallReported=false
    if(healthy){failures=0;nextAt=null;return}
    failures=increment(failures)
    // Preserve the 1-second resident interval for brief outages. Once the
    // same cycle repeatedly fails, reopen its ordinary authority on a bounded
    // schedule; the scheduler never repeats a specific old send.
    const delay=failures<3?0:Math.min(maximumDelayMs,2000*2**Math.min(4,failures-3))
    nextAt=clock()+delay
  }

  function markStall(){
    if(stallReported||startedAt===null||clock()-startedAt<stallLimitMs)return false
    stallReported=true
    return true
  }

  return {snapshot,begin,finish,markStall}
}
