import type {ApprovedDeliveryRead} from './delivery-status-source'

type Result<T>={rows:T[]}
type Connection={query<T>(sql:string,parameters?:readonly unknown[]):Promise<Result<T>>;release():void}
type Pool={connect():Promise<Connection>}
const tables=['CreditoBorrador','DataCreditoAssessment','Credito','Usuario','Rol','Sede','Aliado','Vendedor','SedeVendedor','AucoFactoryProcess','AucoWebhookInbox','VeriffIdentityValidation','FirmaSeguroProcess','FirmaSeguroDraftDispatch','IphoneEnrollmentReview']
const tableName=new RegExp(`\\b(FROM|JOIN)\\s+(?:public\\.)?"(${tables.join('|')})"`,'gi')
const scopedTables=new Set(tables)
const unavailable=()=>new Error('Lectura de entrega institucional no disponible.')
const canonical=(v:unknown):string=>v instanceof Date?JSON.stringify(v.toISOString()):Array.isArray(v)?'['+v.map(canonical).join(',')+']':v!==null&&typeof v==='object'?'{'+Object.entries(v).sort(([a],[b])=>a.localeCompare(b)).map(([k,value])=>JSON.stringify(k)+':'+canonical(value)).join(',')+'}':JSON.stringify(v)
const stableContext=(value:unknown)=>{if(!value||typeof value!=='object'||Array.isArray(value))throw unavailable();const {readAt:_,...rest}=value as Record<string,unknown>;return canonical(rest)}

/** Rewrite only official application SELECT statements to narrow SECURITY
 * BARRIER views. The DB login has no original table privileges even if this
 * adapter is bypassed. A retired AUCO hash cannot be interpreted as an empty
 * notice set: the adapter must prove every requested process hash is current
 * for the exact approved case or fail closed. */
export function scopedDeliverySql(statement:string):string{
  if(!/^\s*SELECT\b/i.test(statement)||/;|--|\/\*|\bFOR\s+(UPDATE|SHARE)\b/i.test(statement))throw unavailable()
  if(statement.trim()==="SELECT row_security_active('finser_movil_capture.provider_proof_receipt') AS active")return 'SELECT finser_delivery_read.receipt_rls_active() AS active'
  let seen=0
  const sql=statement.replace(tableName,(_match,kind:string,table:string)=>{if(!scopedTables.has(table))throw unavailable();seen++;return `${kind} finser_delivery_read."${table}"`})
    .replace(/\b(FROM|JOIN)\s+finser_movil_capture\.(preexisting_assessment_link|provider_proof_receipt)\b/g,(_match,kind:string,table:string)=>{seen++;return `${kind} finser_delivery_read.${table}`})
  // This special schema-presence probe is used only when AUCO is off, in
  // which case the canonical verifier produces no usable signed evidence.
  if(sql.trim()==='SELECT to_regclass(\'public."AucoFactoryProcess"\') IS NOT NULL AS "present"')return sql
  // Receipt helper sets its own ally using the approved DB pin; never let a
  // caller-settable GUC determine which case is visible.
  if(sql.trim()==="SELECT set_config('finser_movil_capture.ally_id',$1,true)")return 'SELECT finser_delivery_read.read_context() IS NOT NULL AS scoped'
  if(!seen)throw unavailable()
  return sql
}

const contextSql='SELECT finser_movil_capture.read_delivery_status_context($1::jsonb,$2,$3,$4) AS value'
const boundContextSql='SELECT finser_delivery_read.read_approved_context($1::jsonb,$2,$3,$4,$5::jsonb) AS value'
const aucoStateSql='SELECT "draftId","creditoId","processUuid",state,revision,"faceHash","docHash" FROM finser_delivery_read."AucoFactoryProcess"'
const historicStateSql='SELECT kind,subject_ref,issued_at,expires_at,state,payload_digest,signature FROM finser_delivery_read.provider_proof_receipt ORDER BY kind,subject_ref,issued_at'
const historicLinkStateSql='SELECT case_ref,ally_id,draft_ref,result_ref,assessment_id,draft_id,consent_event_ref,expedient_ref,review_digest,holder_evidence_digest,identity_binding_digest,draft_binding_digest,proof_source,verified_at,valid_until FROM finser_delivery_read.preexisting_assessment_link ORDER BY draft_ref,result_ref'

/** C02's original archive matcher explicitly denies REPEATABLE READ (to
 * avoid stale revocation). Keep READ COMMITTED and the official advisory
 * locks in the same read-only transaction. The current AUCO notice locks
 * are held through the final context and evidence-source revalidation. */
export function createDeliveryReadBoundaryPool(pool:Pool,approval:ApprovedDeliveryRead):Pool{
  return {async connect(){
    const raw=await pool.connect();let active=false,contextArgs:readonly unknown[]|null=null,initialContext:string|null=null,initialAuco:string|null=null,initialHistoric:string|null=null,initialHistoricLinks:string|null=null
    return {async query<T>(statement:string,parameters:readonly unknown[]=[]):Promise<Result<T>>{
      const trimmed=statement.trim()
      if(trimmed==='BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'){
        if(active)throw unavailable();const result=await raw.query<T>('BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY');active=true;return result
      }
      if(trimmed==='ROLLBACK'){active=false;return raw.query<T>('ROLLBACK')}
      if(!active)throw unavailable()
      if(trimmed==='COMMIT'){
        // No response is allowed if context, process revision or latest
        // receipt material changed during the read. Never re-check credit.
        if(contextArgs&&initialContext!==null){
          const checked=(await raw.query<{value:unknown}>(boundContextSql,contextArgs)).rows[0]?.value
          if(stableContext(checked)!==initialContext||canonical((await raw.query(aucoStateSql)).rows)!==initialAuco||canonical((await raw.query(historicStateSql)).rows)!==initialHistoric||canonical((await raw.query(historicLinkStateSql)).rows)!==initialHistoricLinks)throw unavailable()
        }
        const result=await raw.query<T>('COMMIT');active=false;return result
      }
      if(trimmed===contextSql){
        if(contextArgs||parameters.length!==4)throw unavailable()
        contextArgs=[...parameters,JSON.stringify(approval.binding)]
        const result=await raw.query<{value:unknown}>(boundContextSql,contextArgs)
        if(result.rows.length!==1||!result.rows[0]?.value)return result as Result<T>
        initialContext=stableContext(result.rows[0].value)
        const auco=(await raw.query<{faceHash:string|null;docHash:string|null}>(aucoStateSql)).rows
        if(auco.length>1)throw unavailable()
        const hashes=[...new Set([auco[0]?.faceHash,auco[0]?.docHash].filter((hash):hash is string=>typeof hash==='string'))].sort()
        for(const hash of hashes){if(!/^[a-f0-9]{64}$/.test(hash))throw unavailable();await raw.query('SELECT 1 FROM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(\'auco:notice:\' || $1::text, 0))',[hash])}
        initialAuco=canonical(auco)
        if(canonical((await raw.query(aucoStateSql)).rows)!==initialAuco)throw unavailable()
        initialHistoric=canonical((await raw.query(historicStateSql)).rows)
        initialHistoricLinks=canonical((await raw.query(historicLinkStateSql)).rows)
        return result as Result<T>
      }
      if(initialContext===null)throw unavailable()
      const scoped=scopedDeliverySql(statement)
      if(scoped.includes('finser_delivery_read."AucoWebhookInbox"')){
        const hashes=/"processHash"\s+IN\s*\(\$1::text,\$2::text\)/i.test(scoped)?parameters.slice(0,2):parameters.slice(0,1)
        if(hashes.length===0)throw unavailable()
        for(const hash of hashes){
          if(hash===null)continue
          if(typeof hash!=='string'||!/^[a-f0-9]{64}$/.test(hash)||(await raw.query<{ok:boolean}>('SELECT finser_delivery_read.owns_current_auco_hash($1) AS ok',[hash])).rows[0]?.ok!==true)throw unavailable()
        }
      }
      if(scoped==='SELECT finser_delivery_read.read_context() IS NOT NULL AS scoped')return raw.query<T>(scoped)
      return raw.query<T>(scoped,parameters)
    },release(){raw.release()}}
  }}
}
