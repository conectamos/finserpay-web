import {randomBytes} from 'node:crypto'
import {digestOpaque,type Callback} from './capture-service'
import type {SqlClient,SqlPool} from './postgres-store'

export type CasePollScope={allyId:number;caseRef:string;consentRef:string}
export type CasePollLease={eventRef:string;kind:Callback['kind'];ordinal:number;payload:Callback['payload'];payloadDigest:string;leaseRef:string;expiresAt:string}
export type CasePollAck={eventRef:string;payloadDigest:string;leaseRef:string}
export interface CasePollStore{claim(scope:CasePollScope,now:Date,leaseMs:number):Promise<CasePollLease|null>;ack(scope:CasePollScope,ack:CasePollAck,now:Date):Promise<boolean>}
const invalid=()=>new Error('Recogida institucional de comprobantes no disponible.')
const ref=(value:string,prefix:string)=>new RegExp('^MFIN-'+(prefix?prefix+'-':'')+'[a-f0-9]{32}$').test(value)
export function createPostgresCasePollStore(pool:SqlPool):CasePollStore{
  async function scoped<T>(scope:CasePollScope,action:(db:SqlClient)=>Promise<T>):Promise<T>{
    if(!Number.isSafeInteger(scope.allyId)||scope.allyId<1||!ref(scope.caseRef,'')||!ref(scope.consentRef,'C'))throw invalid()
    const db=await pool.connect()
    try{await db.query('BEGIN');const r=await db.query<{outbox:boolean;delivery:boolean;ack:boolean}>(`SELECT row_security_active('finser_movil_capture.callback_outbox') AS outbox,row_security_active('finser_movil_capture.callback_delivery') AS delivery,row_security_active('finser_movil_capture.callback_poll_ack') AS ack`)
      if(r.rows[0]?.outbox!==true||r.rows[0]?.delivery!==true||r.rows[0]?.ack!==true)throw invalid()
      await db.query("SELECT set_config('finser_movil_capture.ally_id',$1,true)",[String(scope.allyId)])
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended('mfin-callback-claim:'||$1::text,0))",[String(scope.allyId)])
      const result=await action(db);await db.query('COMMIT');return result
    }catch{await db.query('ROLLBACK').catch(()=>{});throw invalid()}finally{db.release()}
  }
  return {
    claim:(scope,now,leaseMs)=>scoped(scope,async db=>{
      if(!Number.isFinite(now.getTime())||!Number.isSafeInteger(leaseMs)||leaseMs<1000||leaseMs>300_000)throw invalid()
      const row=(await db.query<{event_ref:string;kind:Callback['kind'];ordinal:number;payload:Callback['payload'];payload_digest:string|null;attempt_count:number|null}>(`
        SELECT o.event_ref,o.kind,o.ordinal,o.payload,d.payload_digest,d.attempt_count
        FROM finser_movil_capture.callback_outbox o LEFT JOIN finser_movil_capture.callback_delivery d ON d.event_ref=o.event_ref
        WHERE o.ally_id=$1 AND o.case_ref=$2 AND o.payload->>'consentRef'=$3
        AND (d.event_ref IS NULL OR d.state='uncertain' AND d.next_attempt_at<=$4::timestamptz OR d.state='leased' AND d.lease_until<=$4::timestamptz)
        AND NOT EXISTS(SELECT 1 FROM finser_movil_capture.callback_outbox p LEFT JOIN finser_movil_capture.callback_delivery q ON q.event_ref=p.event_ref
          WHERE p.ally_id=o.ally_id AND p.case_ref=o.case_ref AND p.ordinal<o.ordinal AND q.state IS DISTINCT FROM 'delivered')
        ORDER BY o.ordinal LIMIT 1`,[scope.allyId,scope.caseRef,scope.consentRef,now.toISOString()])).rows[0]
      if(!row)return null
      const payloadDigest=digestOpaque(row.payload);if(row.payload_digest!==null&&row.payload_digest!==payloadDigest)throw invalid()
      const leaseRef=randomBytes(16).toString('hex'),expiresAt=new Date(now.getTime()+leaseMs).toISOString()
      const claim=(await db.query<{changed:boolean}>('SELECT finser_movil_capture.claim_delivery($1,$2,$3::bigint,$4,$5::integer,$6,$7::timestamptz,$8::timestamptz) AS changed',
        [row.event_ref,scope.caseRef,scope.allyId,payloadDigest,(row.attempt_count??0)+1,leaseRef,expiresAt,now.toISOString()])).rows[0]
      return claim?.changed===true?{eventRef:row.event_ref,kind:row.kind,ordinal:row.ordinal,payload:row.payload,payloadDigest,leaseRef,expiresAt}:null
    }),
    ack:(scope,ack,now)=>scoped(scope,async db=>{
      if(!ref(ack.eventRef,'E')||!/^([a-f0-9]{64})$/.test(ack.payloadDigest)||!/^([a-f0-9]{32})$/.test(ack.leaseRef))return false
      const prior=(await db.query<{case_ref:string;consent_ref:string;payload_digest:string;lease_ref:string}>(`SELECT case_ref,consent_ref,payload_digest,lease_ref FROM finser_movil_capture.callback_poll_ack WHERE event_ref=$1`,[ack.eventRef])).rows[0]
      if(prior)return prior.case_ref===scope.caseRef&&prior.consent_ref===scope.consentRef&&prior.payload_digest===ack.payloadDigest&&prior.lease_ref===ack.leaseRef
      const source=(await db.query<{payload:Callback['payload']}>(`SELECT payload FROM finser_movil_capture.callback_outbox WHERE event_ref=$1 AND case_ref=$2 AND ally_id=$3 AND payload->>'consentRef'=$4`,
        [ack.eventRef,scope.caseRef,scope.allyId,scope.consentRef])).rows[0]
      if(!source||digestOpaque(source.payload)!==ack.payloadDigest)return false
      const changed=(await db.query<{changed:boolean}>('SELECT finser_movil_capture.confirm_delivery($1,$2::bigint,$3,$4,$5::timestamptz) AS changed',
        [ack.eventRef,scope.allyId,ack.payloadDigest,ack.leaseRef,now.toISOString()])).rows[0]?.changed
      if(changed!==true)return false
      await db.query('INSERT INTO finser_movil_capture.callback_poll_ack(event_ref,case_ref,consent_ref,ally_id,lease_ref,payload_digest,acknowledged_at) VALUES($1,$2,$3,$4,$5,$6,$7::timestamptz)',
        [ack.eventRef,scope.caseRef,scope.consentRef,scope.allyId,ack.leaseRef,ack.payloadDigest,now.toISOString()])
      return true
    }),
  }
}
