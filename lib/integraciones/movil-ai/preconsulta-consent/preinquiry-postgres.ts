import {inquiryScopeDigest,type SignedHolderDecision,type StoredHolderDecision,type InquiryAttempt,type InquiryDecisionStore} from './preinquiry-consent'

type QueryResult<Row>={rows:Row[];rowCount?:number|null}
export interface SqlSession{query<Row=Record<string,unknown>>(sql:string,parameters?:readonly unknown[]):Promise<QueryResult<Row>>;release():void}
export interface SqlPool{connect():Promise<SqlSession>}
type DbDecision={envelope:SignedHolderDecision;receipt_digest:string;received_at:Date|string}
type DbAttempt={consent_ref:string;assessment_id:string;correlation_id:string;consent_digest:string;official_binding_digest:string;marked_at:Date|string}
const asDecision=(row:DbDecision|undefined):StoredHolderDecision|null=>row?{envelope:row.envelope,digest:row.receipt_digest,receivedAt:new Date(row.received_at).toISOString()}:null
const asAttempt=(row:DbAttempt|undefined):InquiryAttempt|null=>row?{consentRef:row.consent_ref,assessmentId:row.assessment_id,correlationId:row.correlation_id,consentDigest:row.consent_digest,officialBindingDigest:row.official_binding_digest,markedAt:new Date(row.marked_at).toISOString()}:null

/** Role separation: the archive cannot start an inquiry, and the dispatcher cannot record a holder decision. */
export function createPreInquiryPostgresStore(options:{writerPool:SqlPool;dispatcherPool:SqlPool}):InquiryDecisionStore{
  async function transaction<T>(pool:SqlPool,role:string,allyId:number,work:(db:SqlSession)=>Promise<T>):Promise<T>{
    if(!Number.isSafeInteger(allyId)||allyId<=0)throw new Error('Ámbito de aliado inválido.')
    const db=await pool.connect()
    try{
      await db.query('BEGIN')
      const {rows}=await db.query<{role:string}>('SELECT current_user::text AS role')
      if(rows[0]?.role!==role)throw new Error('Rol de autorización financiera inválido.')
      await db.query("SELECT set_config('finser_preinquiry.ally_id',$1,true)",[String(allyId)])
      const result=await work(db)
      await db.query('COMMIT')
      return result
    }catch(error){await db.query('ROLLBACK').catch(()=>{});throw error}finally{db.release()}
  }
  const writer='finser_mfin_preinquiry_writer',dispatcher='finser_mfin_preinquiry_dispatcher'
  async function latest(db:SqlSession,ally:number,consentRef:string){
    const result=await db.query<DbDecision>('SELECT envelope,receipt_digest,received_at FROM finser_preinquiry.holder_decision WHERE ally_id=$1 AND consent_ref=$2 ORDER BY revision DESC LIMIT 1',[ally,consentRef])
    return asDecision(result.rows[0])
  }
  async function lock(db:SqlSession,ally:number,consentRef:string){await db.query('SELECT finser_preinquiry.lock_consent($1,$2)::text',[ally,consentRef])}
  async function readAttempt(db:SqlSession,ally:number,consentRef:string){
    const result=await db.query<DbAttempt>('SELECT consent_ref,assessment_id,correlation_id,consent_digest,official_binding_digest,marked_at FROM finser_preinquiry.inquiry_dispatch WHERE ally_id=$1 AND consent_ref=$2',[ally,consentRef]);return asAttempt(result.rows[0])
  }
  return {
    async append(record){
      const p=record.envelope.payload
      return transaction(options.writerPool,writer,p.scope.allyId,async db=>{
        await lock(db,p.scope.allyId,p.consentRef)
        const existing=await latest(db,p.scope.allyId,p.consentRef)
        if(existing?.digest===record.digest)return 'duplicate'
        if((p.revision===1&&existing)||(p.revision===2&&(!existing||existing.envelope.payload.revision!==1||existing.envelope.payload.decision!=='granted'||inquiryScopeDigest(existing.envelope.payload)!==inquiryScopeDigest(p))))return 'blocked'
        await db.query(`INSERT INTO finser_preinquiry.holder_decision(ally_id,consent_ref,event_ref,revision,decision,scope_digest,receipt_digest,envelope,occurred_at,verified_at,received_at,expires_at)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::timestamptz,$10::timestamptz,$11::timestamptz,$12::timestamptz)`,
        [p.scope.allyId,p.consentRef,p.eventRef,p.revision,p.decision,inquiryScopeDigest(p),record.digest,JSON.stringify(record.envelope),p.occurredAt,p.verifiedAt,record.receivedAt,p.expiresAt])
        return 'registered'
      }).catch(()=> 'blocked' as const)
    },
    latest:(ally,consentRef)=>transaction(options.dispatcherPool,dispatcher,ally,db=>latest(db,ally,consentRef)).catch(()=>null),
    original:(ally,consentRef)=>transaction(options.dispatcherPool,dispatcher,ally,async db=>{
      const result=await db.query<DbDecision>('SELECT envelope,receipt_digest,received_at FROM finser_preinquiry.holder_decision WHERE ally_id=$1 AND consent_ref=$2 AND revision=1',[ally,consentRef]);return asDecision(result.rows[0])
    }).catch(()=>null),
    attempt:(ally,consentRef)=>transaction(options.dispatcherPool,dispatcher,ally,db=>readAttempt(db,ally,consentRef)).catch(()=>null),
    async claim(ally,attempt){
      return transaction(options.dispatcherPool,dispatcher,ally,async db=>{
        await lock(db,ally,attempt.consentRef)
        const previous=await readAttempt(db,ally,attempt.consentRef)
        if(previous)return previous.assessmentId===attempt.assessmentId&&previous.correlationId===attempt.correlationId&&previous.consentDigest===attempt.consentDigest&&previous.officialBindingDigest===attempt.officialBindingDigest?'duplicate':'blocked'
        const current=await latest(db,ally,attempt.consentRef)
        if(!current||current.digest!==attempt.consentDigest||current.envelope.payload.decision!=='granted'||Date.parse(attempt.markedAt)>=Date.parse(current.envelope.payload.expiresAt))return 'blocked'
        await db.query(`INSERT INTO finser_preinquiry.inquiry_dispatch(ally_id,consent_ref,assessment_id,correlation_id,consent_digest,official_binding_digest,marked_at)
          VALUES($1,$2,$3::uuid,$4::uuid,$5,$6,$7::timestamptz)`,[ally,attempt.consentRef,attempt.assessmentId,attempt.correlationId,attempt.consentDigest,attempt.officialBindingDigest,attempt.markedAt])
        return 'claimed'
      }).catch(()=> 'blocked' as const)
    },
  }
}
