import { digestOpaque } from './capture-service'
import type { SqlClient, SqlPool } from './postgres-store'
import type { ContinuationRecord, ContinuationStore, ContinuationTx } from './continuation-service'

const unavailable=()=>new Error('La persistencia de continuación protegida no está disponible.')
const table='finser_movil_capture.draft_continuation'
const prefix='finser_movil_capture.'

export function createPostgresContinuationStore(pool: SqlPool): ContinuationStore {
  async function transaction<T>(action:(client:SqlClient)=>Promise<T>):Promise<T>{
    const db=await pool.connect()
    try{await db.query('BEGIN');const result=await action(db);await db.query('COMMIT');return result}
    catch{await db.query('ROLLBACK').catch(()=>{});throw unavailable()}
    finally{db.release()}
  }
  async function scope(db:SqlClient,allyId:number){
    if(!Number.isSafeInteger(allyId)||allyId<1)throw unavailable()
    const checked=await db.query<{active:boolean}>(`SELECT row_security_active('${table}') AS active`)
    if(checked.rows[0]?.active!==true)throw unavailable()
    await db.query("SELECT set_config('finser_movil_capture.ally_id',$1,true)",[String(allyId)])
  }
  return {
    async reserve(record){return transaction(async db=>{
      await scope(db,record.grant.scope.allyId)
      const inserted=await db.query<{data:ContinuationRecord}>(`INSERT INTO ${table}
        (continuation_ref,case_ref,draft_ref,request_ref,ally_id,grant_revision,token_hash,state,expires_at,data)
        VALUES($1,$2,$3,$4,$5,$6,$7,'reserved',$8::timestamptz,$9::jsonb) ON CONFLICT DO NOTHING RETURNING data`,
        [record.continuationRef,record.request.caseRef,record.request.draftRef,record.request.requestRef,record.grant.scope.allyId,
          record.grant.grantRevision,record.tokenHash,record.expiresAt,JSON.stringify(record)])
      if(inserted.rows.length===1)return {created:true,record:inserted.rows[0].data}
      const current=(await db.query<{data:ContinuationRecord}>(`SELECT data FROM ${table} WHERE request_ref=$1`,[record.request.requestRef])).rows[0]?.data
      if(!current||digestOpaque(current.request)!==digestOpaque(record.request)||digestOpaque(current.grant)!==digestOpaque(record.grant))return null
      return {created:false,record:current}
    })},
    async recordDelivery(record,delivery){return transaction(async db=>{
      await scope(db,record.grant.scope.allyId)
      const result=await db.query<{continuation_ref:string}>(`UPDATE ${table} SET state=$2,data=data||$3::jsonb
        WHERE continuation_ref=$1 AND state='reserved' AND token_hash=$4 RETURNING continuation_ref`,[record.continuationRef,delivery?'issued':'uncertain',
          JSON.stringify({state:delivery?'issued':'uncertain',delivery}),record.tokenHash])
      return result.rows.length===1
    })},
    async withToken(tokenHash,run){return transaction(async db=>{
      const found=(await db.query<{ally_id:number|null}>(`SELECT ${prefix}scope_for_continuation_token($1) AS ally_id`,[tokenHash])).rows[0]?.ally_id
      if(!found)return null
      await scope(db,Number(found))
      const record=(await db.query<{data:ContinuationRecord}>(`SELECT data FROM ${table} WHERE token_hash=$1 AND state='issued' FOR UPDATE`,[tokenHash])).rows[0]?.data
      if(!record)return null
      const tx:ContinuationTx={
        async lockDraft(current){
          if(current.continuationRef!==record.continuationRef)return null
          const row=(await db.query<{updated_at:Date|string,payload:Record<string,unknown>}>(`SELECT * FROM ${prefix}lock_continuation_draft($1)`,[record.continuationRef])).rows[0]
          return row?{updatedAt:new Date(row.updated_at).toISOString(),payload:row.payload}:null
        },
        async applyAndConsume(current,draft,patch,receipt){
          if(current.continuationRef!==record.continuationRef)return false
          const result=await db.query<{applied:boolean}>(`SELECT ${prefix}apply_continuation_patch($1,$2,$3::timestamptz,$4::jsonb,$5::jsonb) AS applied`,
            [record.continuationRef,tokenHash,draft.updatedAt,JSON.stringify(patch),JSON.stringify(receipt)])
          return result.rows[0]?.applied===true
        },
      }
      return run(tx,record)
    })},
  }
}
