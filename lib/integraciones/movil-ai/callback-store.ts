import {randomBytes} from 'node:crypto'
import {digestOpaque,type Callback} from './capture-service'
import type {NonceRegistry} from './institutional-authority'
import type {SqlClient,SqlPool} from './postgres-store'

export type CallbackLease=Callback&{allyId:number;eventRef:string;leaseRef:string;payloadDigest:string;attemptCount:number}
export interface CallbackDeliveryStore {
  claimNext(allyId:number,now:Date,leaseMs:number):Promise<CallbackLease|null>
  confirm(lease:CallbackLease,now:Date):Promise<boolean>
  uncertain(lease:CallbackLease,nextAttempt:Date,retire:boolean):Promise<boolean>
}
const unavailable=()=>new Error('La persistencia de entrega financiera no está disponible.')
function ally(value:number){if(!Number.isSafeInteger(value)||value<1)throw unavailable()}

function scopedPool(pool:SqlPool){return async <T>(allyId:number,work:(client:SqlClient)=>Promise<T>):Promise<T>=>{
  ally(allyId);const client=await pool.connect()
  try{
    await client.query('BEGIN')
    const [row]=(await client.query<{nonce:boolean;delivery:boolean;outbox:boolean}>("SELECT row_security_active('finser_movil_capture.inbound_nonce') AS nonce,row_security_active('finser_movil_capture.callback_delivery') AS delivery,row_security_active('finser_movil_capture.callback_outbox') AS outbox")).rows
    if(row?.nonce!==true||row.delivery!==true||row.outbox!==true)throw unavailable()
    await client.query("SELECT set_config('finser_movil_capture.ally_id',$1,true)",[String(allyId)])
    const result=await work(client);await client.query('COMMIT');return result
  }catch{await client.query('ROLLBACK').catch(()=>{});throw unavailable()}finally{client.release()}
}}

export function createPostgresNonceRegistry(pool:SqlPool):NonceRegistry{
  const transact=scopedPool(pool)
  return {claim:input=>transact(input.allyId,async client=>{
    const inserted=await client.query('INSERT INTO finser_movil_capture.inbound_nonce(channel,key_id,nonce,ally_id,payload_digest,expires_at) VALUES($1,$2,$3,$4,$5,$6::timestamptz) ON CONFLICT DO NOTHING',[input.channel,input.keyId,input.nonce,input.allyId,input.payloadDigest,input.expiresAt]);if(inserted.rowCount===1)return 'new'
    const existing=(await client.query<{payload_digest:string}>('SELECT payload_digest FROM finser_movil_capture.inbound_nonce WHERE channel=$1 AND key_id=$2 AND nonce=$3 AND ally_id=$4',[input.channel,input.keyId,input.nonce,input.allyId])).rows[0]
    return existing?.payload_digest===input.payloadDigest?'same':'conflict'
  })}
}

export function createPostgresCallbackStore(pool:SqlPool):CallbackDeliveryStore{
  const transact=scopedPool(pool)
  return {
    claimNext:(allyId,now,leaseMs)=>transact(allyId,async client=>{
      if(!Number.isFinite(now.getTime())||!Number.isSafeInteger(leaseMs)||leaseMs<1000||leaseMs>300_000)throw unavailable()
      // Serialize claimers without requiring UPDATE privilege on the immutable callback_outbox.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('mfin-callback-claim:'||$1::text,0))",[String(allyId)])
      const row=(await client.query<{event_ref:string;case_ref:string;kind:Callback['kind'];ordinal:number;payload:Callback['payload'];payload_digest:string|null;attempt_count:number|null}>(`
        SELECT o.event_ref,o.case_ref,o.kind,o.ordinal,o.payload,d.payload_digest,d.attempt_count
        FROM finser_movil_capture.callback_outbox o LEFT JOIN finser_movil_capture.callback_delivery d ON d.event_ref=o.event_ref
        WHERE o.ally_id=$1 AND (d.event_ref IS NULL OR d.state='uncertain' AND d.next_attempt_at<=$2::timestamptz OR d.state='leased' AND d.lease_until<=$2::timestamptz)
        AND NOT EXISTS (SELECT 1 FROM finser_movil_capture.callback_outbox p LEFT JOIN finser_movil_capture.callback_delivery pd ON pd.event_ref=p.event_ref
          WHERE p.ally_id=o.ally_id AND p.case_ref=o.case_ref AND p.ordinal<o.ordinal AND pd.state IS DISTINCT FROM 'delivered')
        ORDER BY (o.payload->>'occurredAt')::timestamptz,o.case_ref,o.ordinal LIMIT 1`,[allyId,now.toISOString()])).rows[0]
      if(!row)return null
      const payloadDigest=digestOpaque(row.payload);if(row.payload_digest!==null&&row.payload_digest!==payloadDigest)throw unavailable()
      const leaseRef=randomBytes(16).toString('hex'),leaseUntil=new Date(now.getTime()+leaseMs).toISOString(),attemptCount=(row.attempt_count??0)+1
      const claimed=(await client.query<{changed:boolean}>('SELECT finser_movil_capture.claim_delivery($1,$2,$3::bigint,$4,$5::integer,$6,$7::timestamptz,$8::timestamptz) AS changed',[row.event_ref,row.case_ref,allyId,payloadDigest,attemptCount,leaseRef,leaseUntil,now.toISOString()])).rows[0]
      if(claimed?.changed!==true)return null
      return {eventRef:row.event_ref,allyId,kind:row.kind,ordinal:row.ordinal,payload:row.payload,payloadDigest,leaseRef,attemptCount}
    }),
    confirm:(lease,now)=>transact(lease.allyId,async client=>{const row=(await client.query<{changed:boolean}>('SELECT finser_movil_capture.confirm_delivery($1,$2::bigint,$3,$4,$5::timestamptz) AS changed',[lease.eventRef,lease.allyId,lease.payloadDigest,lease.leaseRef,now.toISOString()])).rows[0];return row?.changed===true}),
    uncertain:(lease,nextAttempt,retire)=>transact(lease.allyId,async client=>{const row=(await client.query<{changed:boolean}>('SELECT finser_movil_capture.uncertain_delivery($1,$2::bigint,$3,$4,$5::timestamptz,$6::boolean) AS changed',[lease.eventRef,lease.allyId,lease.payloadDigest,lease.leaseRef,nextAttempt.toISOString(),retire])).rows[0];return row?.changed===true}),
  }
}
