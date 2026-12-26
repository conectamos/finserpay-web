import type { SqlPool, SqlClient } from '../postgres-store'
import { parseArchiveSubmission, validArchiveRecordDigest, type ArchiveResult, type ConsentArchiveRecord, type ConsentArchiveStore } from './consent-archive'
import type { ArchiveDiagnostic } from './consent-archive-diagnostics'

const table='finser_movil_capture.consent_archive_entry'
const blocked=():ArchiveResult=>({status:'blocked'})
const isAlly=(id:number)=>Number.isSafeInteger(id)&&id>0

async function withScope<T>(pool:SqlPool,allyId:number,role:'writer'|'reader',run:(db:SqlClient)=>Promise<T>,diagnostic?:ArchiveDiagnostic):Promise<T|null>{
  if(!isAlly(allyId))return null
  let db:SqlClient
  try{db=await pool.connect()}catch(error){diagnostic?.('store-connect-error',error);return null}
  let committing=false
  try{
    await db.query(role==='reader'?'BEGIN READ ONLY':'BEGIN')
    const permission=await db.query<{ready:boolean}>(`SELECT current_user=$1 AND row_security_active(c.oid) AND c.relrowsecurity AND c.relforcerowsecurity
      AND has_table_privilege(current_user,c.oid,'SELECT') AND has_table_privilege(current_user,c.oid,'INSERT')=$2
      AND NOT has_table_privilege(current_user,c.oid,'UPDATE,DELETE,TRUNCATE')
      AND (SELECT count(*)=3 FROM pg_trigger WHERE tgrelid=c.oid AND NOT tgisinternal AND tgenabled IN ('O','A')
       AND tgname IN ('consent_archive_validate','consent_archive_immutable','consent_archive_no_truncate')) AS ready
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='finser_movil_capture' AND c.relname='consent_archive_entry'`,
      [`finser_movil_consent_archive_${role}`,role==='writer'])
    if(permission.rows[0]?.ready!==true){diagnostic?.('store-role-rejected');await db.query('ROLLBACK');return null}
    await db.query("SELECT set_config('finser_movil_capture.ally_id',$1,true)",[String(allyId)])
    const result=await run(db)
    committing=true
    await db.query('COMMIT')
    return result
  }catch(error){diagnostic?.(committing?'store-commit-error':'store-transaction-error',error);await db.query('ROLLBACK').catch(()=>{});return null}
  finally{db.release()}
}

export function createPostgresConsentArchiveStore(pool:SqlPool,diagnostic?:ArchiveDiagnostic):ConsentArchiveStore{
  return {async append(record:ConsentArchiveRecord):Promise<ArchiveResult>{
    if(!validArchiveRecordDigest(record)||!parseArchiveSubmission(record.submission)){diagnostic?.('store-record-rejected');return blocked()}
    const phase=record.event.decision==='revoked'?'revocation':'decision'
    try{
      return await withScope<ArchiveResult>(pool,record.scope.allyId,'writer',async db=>{
        await db.query("SELECT pg_advisory_xact_lock(hashtext('finser-consent-archive'),hashtext($1))",[record.event.caseRef])
        const existing=(await db.query<{record:ConsentArchiveRecord}>(`SELECT record FROM ${table}
          WHERE source_event_ref=$1 OR (case_ref=$2 AND consent_ref=$3 AND phase=$4)`,[record.event.eventRef,record.event.caseRef,record.event.consentRef,phase])).rows
        if(existing.length){
          const stored=existing[0].record
          if(existing.length===1&&validArchiveRecordDigest(stored)&&stored.submissionDigest===record.submissionDigest&&stored.scope.allyId===record.scope.allyId)return {status:'duplicate',archiveRef:stored.archiveRef}
          diagnostic?.('store-existing-rejected');return blocked()
        }
        if(phase==='revocation'){
          const prior=(await db.query<{record:ConsentArchiveRecord}>(`SELECT record FROM ${table} WHERE source_event_ref=$1`,[record.event.priorEventRef])).rows[0]?.record
          if(!prior||!validArchiveRecordDigest(prior)||prior.event.decision!=='granted'||prior.event.caseRef!==record.event.caseRef||prior.event.consentRef!==record.event.consentRef||prior.submission.scopeRef!==record.submission.scopeRef||
            prior.scope.allyId!==record.scope.allyId||Date.parse(prior.event.occurredAt)>=Date.parse(record.event.occurredAt)||prior.event.authorizationDigest===record.event.authorizationDigest){diagnostic?.('store-prior-rejected');return blocked()}
        }
        const inserted=await db.query<{archive_ref:string}>(`INSERT INTO ${table} (archive_ref,source_event_ref,case_ref,consent_ref,scope_ref,ally_id,phase,decision,
          prior_event_ref,occurred_at,source_received_at,archived_at,submission_digest,record_digest,record)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::timestamptz,$11::timestamptz,$12::timestamptz,$13,$14,$15::jsonb) RETURNING archive_ref`,
          [record.archiveRef,record.event.eventRef,record.event.caseRef,record.event.consentRef,record.submission.scopeRef,record.scope.allyId,phase,record.event.decision,
            record.event.priorEventRef??null,record.event.occurredAt,record.submission.source.receivedAt,record.archivedAt,record.submissionDigest,record.recordDigest,JSON.stringify(record)])
        if(inserted.rows[0]?.archive_ref===record.archiveRef)return {status:'registered',archiveRef:record.archiveRef}
        // Do not commit if RETURNING did not verify the exact row.
        diagnostic?.('store-insert-rejected');throw Error('Archivo de consentimiento no confirmado.')
      },diagnostic)??blocked()
    }catch(error){diagnostic?.('store-transaction-error',error);return blocked()}
  }}
}

/** Returns only aggregate consent status for an already authorized exact case and consent reference.
 * This is an archival reader; it cannot grant an entitlement or release a financial operation. */
export function createPostgresConsentArchiveReader(pool:SqlPool){
  return {async read(allyId:number,caseRef:string,consentRef:string){
    if(!/^MFIN-[a-f0-9]{32}$/.test(caseRef)||!/^MFIN-C-[a-f0-9]{32}$/.test(consentRef))return null
    try{return await withScope(pool,allyId,'reader',async db=>{
      const rows=(await db.query<{record:ConsentArchiveRecord}>(`SELECT record FROM ${table} WHERE case_ref=$1 AND consent_ref=$2 ORDER BY occurred_at DESC`,[caseRef,consentRef])).rows
      if(!rows.length||rows.some(row=>!validArchiveRecordDigest(row.record)))return null
      const record=rows[0].record
      return {archiveRef:record.archiveRef,consentVersion:record.event.consentVersion,purpose:record.purpose,decision:record.event.decision,occurredAt:record.event.occurredAt,
        sourceReceivedAt:record.submission.source.receivedAt,archivedAt:record.archivedAt,holderBindingVerified:record.holderBinding!==null}
    })}catch{return null}
  }}
}
