import 'server-only'
import { AttentionError, assertAttentionActor } from '@/lib/atencion-core'
import type { AttentionActor } from '@/lib/atencion-types'

export const saraLearningAlgorithm = 'copy-v1'
export const saraLearningTopics = ['greeting','clarification','document-request','payment-methods','extension-info'] as const
export type SaraLearningTopic = typeof saraLearningTopics[number]
export type SaraLearningSnapshot = {
  day:string; topic:SaraLearningTopic; weight:0|20|80
  baseline:{positive:number;negative:number;neutral:number}
  alternative:{positive:number;negative:number;neutral:number}
}
export type SaraLearningPendingReason = 'schema_missing'|'owner_inactive'|'no_snapshot'|'incomplete_snapshot'|'invalid_aggregate'|'read_unavailable'
export type SaraLearningReport = {
  state:'disabled'|'pending'|'no-sample'|'active'
  pendingReason:SaraLearningPendingReason|null
  currentTopicCount:number|null
  algorithm:typeof saraLearningAlgorithm
  today:string; from:string
  current: SaraLearningSnapshot[]
  history: SaraLearningSnapshot[]
}
type QueryPort = { query<T>(sql:string, values?:unknown[]):Promise<{rows:T[]}> }
type ReadResult = {status:'schema_missing'|'owner_inactive'; rows:[]} | {status:'ready';rows:unknown[]}
type ReportReader = (scopeRef:string, from:string, today:string)=>Promise<ReadResult>

const prefix='FINSER_MOVIL_COLLECTIONS_LIVE_'
const topics:readonly string[]=saraLearningTopics
const columns=['day','topic','weight','baseline_positive','baseline_negative','baseline_neutral','alternative_positive','alternative_negative','alternative_neutral']
const count=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0
const bogotaDay=(now:Date)=>new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Bogota',year:'numeric',month:'2-digit',day:'2-digit'}).format(now)
function monthRange(now:Date){
  const today=bogotaDay(now)
  const first=new Date(today+'T00:00:00Z')
  first.setUTCDate(first.getUTCDate()-13)
  return {today,from:first.toISOString().slice(0,10)}
}

/** The application owner reads aggregates only, in a read-only transaction.
 * The live scope and owner revision are resolved on the server, never accepted
 * from a route parameter, browser, or historical snapshot. */
export async function querySaraLearningRows(db:QueryPort,scopeRef:string,from:string,today:string):Promise<ReadResult>{
  const {rows:installed}=await db.query<{ready:boolean}>(`SELECT to_regclass('movil_collections_learning.daily_snapshot') IS NOT NULL
    AND to_regclass('movil_collections_live.scope') IS NOT NULL
    AND to_regprocedure('movil_collections_live.service_state(text)') IS NOT NULL AS ready`)
  if(installed.length!==1||typeof installed[0].ready!=='boolean')throw Error('Learning report schema check unavailable')
  if(!installed[0].ready)return {status:'schema_missing',rows:[]}
  const {rows}=await db.query<Record<string,unknown>>(`WITH current_owner AS (
    SELECT s.owner_revision FROM movil_collections_live.service_state($1::text) state
    JOIN movil_collections_live.scope s ON s.scope_ref=$1 AND s.owner_revision=state.owner_revision AND s.proof_digest=state.proof_digest
    WHERE state.mode='live' AND state.conflict IS FALSE AND s.revoked_at IS NULL
      AND s.observed_at<=clock_timestamp() AND s.valid_until>clock_timestamp()
  ) SELECT d.day::text AS day,d.topic,d.weight,d.baseline_positive,d.baseline_negative,d.baseline_neutral,
    d.alternative_positive,d.alternative_negative,d.alternative_neutral
    FROM current_owner o LEFT JOIN movil_collections_learning.daily_snapshot d ON d.scope_ref=$1 AND d.owner_revision=o.owner_revision
      AND d.algorithm=$2 AND d.day BETWEEN $3::date AND $4::date AND d.topic IN ('greeting','clarification','document-request','payment-methods','extension-info')
    ORDER BY d.day DESC,d.topic ASC LIMIT 70`,[scopeRef,saraLearningAlgorithm,from,today])
  if(!rows.length)return {status:'owner_inactive',rows:[]}
  if(rows.length===1&&columns.every(column=>rows[0][column]===null))return {status:'ready',rows:[]}
  return {status:'ready',rows}
}

async function readSaraLearningRows(scopeRef:string,from:string,today:string):Promise<ReadResult>{
  const {default:prisma}=await import('@/lib/prisma')
  return prisma.$transaction(async tx=>{
    await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY')
    const db:QueryPort={async query<T>(sql:string,values:unknown[]=[]){return {rows:await tx.$queryRawUnsafe<T[]>(sql,...values)}}}
    return querySaraLearningRows(db,scopeRef,from,today)
  })
}

function snapshot(value:unknown,from:string,today:string):SaraLearningSnapshot|null{
  if(!value||typeof value!=='object'||Array.isArray(value))return null
  const row=value as Record<string,unknown>
  if(Object.keys(row).length!==columns.length||columns.some(column=>!Object.hasOwn(row,column)))return null
  if(typeof row.day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(row.day)||row.day<from||row.day>today||
    typeof row.topic!=='string'||!topics.includes(row.topic)||(row.weight!==0&&row.weight!==20&&row.weight!==80))return null
  const date=new Date(row.day+'T00:00:00Z')
  if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==row.day)return null
  const {baseline_positive:bp,baseline_negative:bn,baseline_neutral:bz,alternative_positive:ap,alternative_negative:an,alternative_neutral:az}=row
  if(!count(bp)||!count(bn)||!count(bz)||!count(ap)||!count(an)||!count(az))return null
  return {day:row.day,topic:row.topic as SaraLearningTopic,weight:row.weight,
    baseline:{positive:bp,negative:bn,neutral:bz},alternative:{positive:ap,negative:an,neutral:az}}
}

export async function loadSaraLearningReport(actor:AttentionActor,options:{env?:NodeJS.ProcessEnv; now?:Date; read?:ReportReader}={}):Promise<SaraLearningReport>{
  assertAttentionActor(actor)
  if(!actor.central||!actor.admin)throw new AttentionError('El aprendizaje de Sara requiere administración central.',403)
  const env=options.env??process.env,{today,from}=monthRange(options.now??new Date())
  const empty=(state:'disabled'|'pending',pendingReason:SaraLearningPendingReason|null=null):SaraLearningReport=>({state,pendingReason,currentTopicCount:null,algorithm:saraLearningAlgorithm,today,from,current:[],history:[]})
  const enabled=env[prefix+'ENABLED']==='true'&&env[prefix+'RESIDENT_ENABLED']==='true'&&env[prefix+'DISPATCHER']==='finser-resident'&&env[prefix+'LEARNING_ENABLED']==='true'
  const scope=env[prefix+'SCOPE_REF']??''
  if(!enabled||!/^MCOL-S-[a-f0-9]{32}$/.test(scope))return empty('disabled')
  let result:ReadResult
  try{result=await (options.read??readSaraLearningRows)(scope,from,today)}catch{return empty('pending','read_unavailable')}
  if(result?.status==='schema_missing'||result?.status==='owner_inactive')return empty('pending',result.status)
  if(result?.status!=='ready'||!Array.isArray(result.rows)||result.rows.length>70)return empty('pending','invalid_aggregate')
  const history:SaraLearningSnapshot[]=[],keys=new Set<string>()
  for(const row of result.rows){
    const parsed=snapshot(row,from,today)
    if(!parsed||keys.has(parsed.day+':'+parsed.topic))return empty('pending','invalid_aggregate')
    keys.add(parsed.day+':'+parsed.topic)
    history.push(parsed)
  }
  history.sort((a,b)=>b.day.localeCompare(a.day)||topics.indexOf(a.topic)-topics.indexOf(b.topic))
  const current=history.filter(row=>row.day===today)
  const state=current.length<saraLearningTopics.length?'pending':current.every(row=>row.baseline.positive+row.baseline.negative+row.alternative.positive+row.alternative.negative===0)?'no-sample':'active'
  const pendingReason=state==='pending'?(current.length===0?'no_snapshot':'incomplete_snapshot'):null
  return {state,pendingReason,currentTopicCount:current.length,algorithm:saraLearningAlgorithm,today,from,current,history}
}

export function favorableRate(sample:SaraLearningSnapshot['baseline']):number|null{
  const known=sample.positive+sample.negative
  return known===0?null:sample.positive/known
}
