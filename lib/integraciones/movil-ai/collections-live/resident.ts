import 'server-only'
import {createMetaAttentionAdapter} from '@/lib/atencion-meta'
import {createCollectionsLiveRuntime} from './runtime'

let runtime:ReturnType<typeof createCollectionsLiveRuntime>|undefined

export function residentCollectionsRuntime(){
  if(!runtime)runtime=createCollectionsLiveRuntime(process.env,()=>{
    const native=createMetaAttentionAdapter()
    return{verifyConnection:()=>native.verifyConnection(),sendText:(input,beforeSend)=>native.sendSaraMenu({...input,lastInboundAt:input.lastInboundAt.toISOString()},beforeSend),
      uploadMedia:input=>native.uploadMedia(input),sendMedia:(input,beforeSend)=>native.sendMedia({...input,lastInboundAt:input.lastInboundAt.toISOString()},beforeSend)}
  })
  return runtime
}

declare global {var __finserCollectionsResident:{timer:ReturnType<typeof setInterval>;reviewTimer?:ReturnType<typeof setTimeout>;reviewRunning?:boolean;running:boolean}|undefined}

/** Production server worker, using only FINSER's configured Meta transport.
 * In disabled/shadow mode no client/financial/provider calls are made. */
export function startCollectionsResidentWorker(getRuntime:()=>Pick<ReturnType<typeof createCollectionsLiveRuntime>,'tick'|'refreshLearning'>=residentCollectionsRuntime){
  if(process.env.NODE_ENV!=='production'||process.env.NEXT_PHASE==='phase-production-build'||
    process.env.FINSER_MOVIL_COLLECTIONS_LIVE_ENABLED!=='true'||process.env.FINSER_MOVIL_COLLECTIONS_LIVE_RESIDENT_ENABLED!=='true'||
    process.env.FINSER_MOVIL_COLLECTIONS_LIVE_DISPATCHER!=='finser-resident'||globalThis.__finserCollectionsResident)return
  const tick=async()=>{
    const state=globalThis.__finserCollectionsResident;if(!state||state.running)return
    state.running=true
    try{
      const runtime=getRuntime()
      const result=await runtime.tick()
      if(process.env.FINSER_MOVIL_COLLECTIONS_LIVE_LEARNING_ENABLED==='true'&&!state.reviewRunning&&!state.reviewTimer&&(result.held===0||result.observed>0)){
        const review=async()=>{
          if(state.reviewRunning||globalThis.__finserCollectionsResident!==state||process.env.FINSER_MOVIL_COLLECTIONS_LIVE_LEARNING_ENABLED!=='true')return
          state.reviewRunning=true
          let confirmed=false
          try{
            confirmed=await runtime.refreshLearning()
            if(!confirmed)console.warn('[collections-resident] revisión diaria sin confirmación')
          }catch{console.warn('[collections-resident] revisión diaria pendiente')}
          finally{
            state.reviewRunning=false
            if(globalThis.__finserCollectionsResident===state&&process.env.FINSER_MOVIL_COLLECTIONS_LIVE_LEARNING_ENABLED==='true'){
              state.reviewTimer=setTimeout(()=>{void review()},(confirmed?30:5)*60_000)
              state.reviewTimer.unref?.()
            }
          }
        }
        void review()
      }
    }catch{console.warn('[collections-resident] pending; no duplicate send attempted')}
    finally{state.running=false}
  }
  const timer=setInterval(()=>{void tick()},1000);timer.unref?.()
  globalThis.__finserCollectionsResident={timer,running:false};void tick()
}
