import 'server-only'
import {createMetaAttentionAdapter} from '@/lib/atencion-meta'
import {createCollectionsLiveRuntime} from './runtime'
import {createResidentRecovery,disabledResidentRecovery} from './resident-recovery'
import {FINSER_WELCOME_PERMISSION_TEMPLATE,isMetaAutomationConfigured} from '@/lib/whatsapp-automation-meta-config'

let runtime:ReturnType<typeof createCollectionsLiveRuntime>|undefined

export function residentCollectionsRuntime(){
  if(!runtime)runtime=createCollectionsLiveRuntime(process.env,()=>{
    const native=createMetaAttentionAdapter()
    return{verifyConnection:()=>native.verifyConnection(),sendText:(input,beforeSend)=>native.sendSaraMenu({...input,lastInboundAt:input.lastInboundAt.toISOString()},beforeSend),
      uploadMedia:input=>native.uploadMedia(input),sendMedia:(input,beforeSend)=>native.sendMedia({...input,lastInboundAt:input.lastInboundAt.toISOString()},beforeSend),downloadMedia:input=>native.downloadMedia(input)}
  },undefined,undefined,undefined,undefined,()=>globalThis.__finserCollectionsResident?.recovery.snapshot(residentConfigured())??disabledResidentRecovery,
    ()=>globalThis.__finserCollectionsResident?.readObservation?.())
  return runtime
}

type ResidentState={timer:ReturnType<typeof setInterval>;reviewTimer?:ReturnType<typeof setTimeout>;permissionTimer?:ReturnType<typeof setInterval>;recovery:ReturnType<typeof createResidentRecovery>;readObservation?:ReturnType<typeof createCollectionsLiveRuntime>['observationHealth']}
declare global {var __finserCollectionsResident:ResidentState|undefined}
const residentConfigured=()=>process.env.NODE_ENV==='production'&&process.env.NEXT_PHASE!=='phase-production-build'&&
  process.env.FINSER_MOVIL_COLLECTIONS_LIVE_ENABLED==='true'&&process.env.FINSER_MOVIL_COLLECTIONS_LIVE_RESIDENT_ENABLED==='true'&&
  process.env.FINSER_MOVIL_COLLECTIONS_LIVE_DISPATCHER==='finser-resident'

/** Production server worker, using only FINSER's configured Meta transport.
 * In disabled/shadow mode no client/financial/provider calls are made. */
export function startCollectionsResidentWorker(
  getRuntime:()=>Pick<ReturnType<typeof createCollectionsLiveRuntime>,'tick'|'refreshLearning'>&Partial<Pick<ReturnType<typeof createCollectionsLiveRuntime>,'checkObservationHealth'|'observationHealth'>>=residentCollectionsRuntime,
  resumePermissions:()=>Promise<unknown>=async()=>(await import('@/lib/finser-native-welcome-permission')).resumeWelcomePermissionGrants({env:process.env}),
  clock:()=>number=Date.now,
){
  if(!residentConfigured()||globalThis.__finserCollectionsResident)return
  const recovery=createResidentRecovery(clock)
  const tick=async()=>{
    const state=globalThis.__finserCollectionsResident
    if(state?.recovery!==recovery)return
    if(!residentConfigured()){
      try{getRuntime().checkObservationHealth?.()}catch{/* no work while disabled */}
      return
    }
    let active:ReturnType<typeof getRuntime>
    try{active=getRuntime()}catch{
      if(recovery.begin()){recovery.finish(false);console.warn('[collections-resident] pending; no duplicate send attempted')}
      return
    }
    // Check freshness even when a dispatch cycle is still waiting on a
    // dependency. The watchdog never starts another overlapping cycle.
    if(active.observationHealth)state.readObservation=()=>active.observationHealth!()
    try{active.checkObservationHealth?.()}catch{/* Keep the main cycle independent of monitoring. */}
    if(recovery.markStall())console.warn('[collections-resident] in-flight cycle stalled; waiting for settlement')
    if(!recovery.begin())return
    let healthy=false
    try{
      await active.tick()
      healthy=(active.observationHealth?.().consecutiveFailures??0)===0
    }
    catch{console.warn('[collections-resident] pending; no duplicate send attempted')}
    finally{recovery.finish(healthy)}
  }
  const timer=setInterval(()=>{void tick()},1000);timer.unref?.()
  const state:ResidentState={timer,recovery}
  globalThis.__finserCollectionsResident=state
  void tick()

  let reviewing=false
  const reviewEnabled=()=>process.env.FINSER_MOVIL_COLLECTIONS_LIVE_LEARNING_ENABLED==='true'&&globalThis.__finserCollectionsResident===state
  const review=async()=>{
    if(reviewing||!reviewEnabled())return
    reviewing=true
    let confirmed=false
    try{
      confirmed=await getRuntime().refreshLearning()
      if(!confirmed)console.warn('[collections-resident] revisión diaria sin confirmación')
    }catch{console.warn('[collections-resident] revisión diaria pendiente')}
    finally{
      reviewing=false
      if(reviewEnabled()){
        state.reviewTimer=setTimeout(()=>{void review()},(confirmed?30:5)*60_000)
        state.reviewTimer.unref?.()
      }
    }
  }
  void review()

  let resuming=false
  const permissionEnabled=()=>process.env.DAPTA_BIENVENIDA_ENABLED==='true'&&isMetaAutomationConfigured(process.env,FINSER_WELCOME_PERMISSION_TEMPLATE)
  const resume=async()=>{
    if(resuming||globalThis.__finserCollectionsResident!==state||!permissionEnabled())return
    resuming=true
    try{await resumePermissions()}catch{console.warn('[collections-resident] revisión de permisos pendiente')}
    finally{resuming=false}
  }
  if(permissionEnabled()){
    state.permissionTimer=setInterval(()=>{void resume()},20_000)
    state.permissionTimer.unref?.()
    void resume()
  }
}
