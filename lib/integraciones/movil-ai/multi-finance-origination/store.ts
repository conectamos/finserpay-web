import {createHash} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import type {SqlClient,SqlPool} from '../postgres-store'

export type OriginationAuthority={caseRef:string;scopeRef:string;actorRef:string;referralRef:string;sellerRef:string;allyRef:string}
export type OriginationStoreScope=OriginationAuthority&{authorityDigest:string;actVersion:string;actDigest:string;noticeVersion:string;noticeDigest:string}
export type OriginationInvitation={requestRef:string;caseRef:string;scopeRef:string;actorRef:string;referralRef:string;issuedAt:string;expiresAt:string;tokenHash:string;inviteReceiptRef:string;authorityDigest:string}
export type OriginationDecision={decision:'granted'|'denied';actVersion:string;actDigest:string;receiptRef:string;recordedAt:string;noticeVersion:string;noticeDigest:string}
export type OriginationCapture={consentReceiptRef:string;receiptRef:string;fieldCount:number;receivedAt:string;keyId:string;iv:string;tag:string;ciphertext:string}
export type OriginationCaptureMetadata=Pick<OriginationCapture,'receiptRef'|'consentReceiptRef'|'fieldCount'|'receivedAt'>
export type OriginationStoredRow={invitation:OriginationInvitation;decision:OriginationDecision|null;capture:OriginationCaptureMetadata|null}
export interface OriginationStore{
  verifyAuthority(authorityDigest:string,now:string):Promise<boolean>
  invite(row:OriginationInvitation):Promise<'issued'|'duplicate'|null>
  readToken(tokenHash:string,now:string):Promise<OriginationStoredRow|null>
  recordDecision(tokenHash:string,decision:OriginationDecision,now:string):Promise<'recorded'|'duplicate'|null>
  capture(tokenHash:string,capture:OriginationCapture,now:string):Promise<'recorded'|'duplicate'|null>
  status(requestRef:string,inviteReceiptRef:string,now:string):Promise<OriginationStoredRow|null>
}
export interface OriginationScopeResolver{
  invite(caseRef:string,authorityDigest:string,now:string):Promise<OriginationStoreScope|null>
  token(tokenHash:string,now:string):Promise<OriginationStoreScope|null>
  status(caseRef:string,requestRef:string,inviteReceiptRef:string,now:string):Promise<OriginationStoreScope|null>
}

const schema='finser_movil_origination'
const writer='finser_movil_origination_writer',login='finser_movil_origination_writer_login'
const exact=(value:unknown,keys:readonly string[])=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key))
const hex=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
const receipt=(value:unknown):value is string=>typeof value==='string'&&/^MFIN-E-[a-f0-9]{32}$/.test(value)
const request=(value:unknown):value is string=>typeof value==='string'&&/^MFIN-[ER]-[a-f0-9]{32}$/.test(value)
const endRef=(value:unknown):value is string=>typeof value==='string'&&/^MFIN-[A-Z]-[a-f0-9]{32}$/.test(value)
const utc=(value:unknown):value is string=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value
const scopeKeys=['caseRef','scopeRef','actorRef','referralRef','sellerRef','allyRef','authorityDigest','actVersion','actDigest','noticeVersion','noticeDigest']
const inviteKeys=['requestRef','caseRef','scopeRef','actorRef','referralRef','issuedAt','expiresAt','tokenHash','inviteReceiptRef','authorityDigest']
const decisionKeys=['decision','actVersion','actDigest','receiptRef','recordedAt','noticeVersion','noticeDigest']
const captureKeys=['consentReceiptRef','receiptRef','fieldCount','receivedAt','keyId','iv','tag','ciphertext']
const canonicalBase64=(value:unknown,size?:number)=>{
  if(typeof value!=='string'||value.length<2||value.length>16384||!/^[A-Za-z0-9_-]+$/.test(value))return false
  const decoded=Buffer.from(value,'base64url')
  return decoded.length>0&&(size===undefined||decoded.length===size)&&decoded.toString('base64url')===value
}
const validScope=(s:OriginationStoreScope)=>exact(s,scopeKeys)&&/^MFIN-[a-f0-9]{32}$/.test(s.caseRef)&&/^MFIN-V-[a-f0-9]{32}$/.test(s.scopeRef)&&
  /^MFIN-O-[a-f0-9]{32}$/.test(s.actorRef)&&/^PILOT-FINANCE-REF-AUTO-TURN-[a-f0-9]{32}$/.test(s.referralRef)&&endRef(s.sellerRef)&&endRef(s.allyRef)&&
  hex(s.authorityDigest)&&s.actVersion==='finser-multientidad-v1'&&hex(s.actDigest)&&/^[a-z0-9-]{1,100}$/.test(s.noticeVersion)&&hex(s.noticeDigest)
const validCapture=(c:OriginationCapture)=>exact(c,captureKeys)&&receipt(c.consentReceiptRef)&&receipt(c.receiptRef)&&(c.fieldCount===14||c.fieldCount===20)&&utc(c.receivedAt)&&
  /^[A-Za-z0-9_-]{1,64}$/.test(c.keyId)&&canonicalBase64(c.iv,12)&&canonicalBase64(c.tag,16)&&canonicalBase64(c.ciphertext)
const digestCapture=(c:OriginationCapture)=>createHash('sha256').update([c.consentReceiptRef,c.receiptRef,c.fieldCount,c.receivedAt,c.keyId,c.iv,c.tag,c.ciphertext].join('|'),'utf8').digest('hex')
type InternalRow={row:OriginationStoredRow;sealedDigest:string|null;live:boolean}
type MetadataRow={
  invitation:OriginationInvitation;decision:OriginationDecision|null;capture:OriginationCaptureMetadata|null;sealed_digest:string|null;live:boolean
}

/** Resolve only an exact authenticated reference; the resulting store rechecks scope in every transaction. */
export function createPostgresOriginationScopeResolver(pool:SqlPool):OriginationScopeResolver{
  async function resolve(operation:'invite'|'token'|'status',parameters:string[]):Promise<OriginationStoreScope|null>{
    let db:SqlClient
    try{db=await pool.connect()}catch{return null}
    try{
      await db.query('BEGIN READ ONLY')
      const [roles]=(await db.query<{ready:boolean}>(`SELECT current_user=$1 AND session_user=$2
        AND EXISTS(SELECT 1 FROM pg_roles r WHERE r.rolname=current_user AND NOT(r.rolcanlogin OR r.rolinherit OR r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication))
        AND EXISTS(SELECT 1 FROM pg_roles r WHERE r.rolname=session_user AND r.rolcanlogin AND NOT(r.rolinherit OR r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication))
        AND (SELECT count(*)=1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname=session_user) AS ready`,[writer,login])).rows
      if(roles?.ready!==true)throw Error('Custodia no disponible.')
      const sql=operation==='invite'?`SELECT ${schema}.resolve_invite_scope($1,$2) AS scope`:
        operation==='token'?`SELECT ${schema}.resolve_token_scope($1) AS scope`:`SELECT ${schema}.resolve_status_scope($1,$2,$3) AS scope`
      const [result]=(await db.query<{scope:OriginationStoreScope|null}>(sql,parameters)).rows
      await db.query('COMMIT')
      return result?.scope&&validScope(result.scope)?result.scope:null
    }catch{await db.query('ROLLBACK').catch(()=>{});return null}
    finally{db.release()}
  }
  return {
    async invite(caseRef,authorityDigest,now){
      if(!/^MFIN-[a-f0-9]{32}$/.test(caseRef)||!hex(authorityDigest)||!utc(now))return null
      const result=await resolve('invite',[caseRef,authorityDigest])
      return result?.caseRef===caseRef&&result.authorityDigest===authorityDigest?result:null
    },
    async token(tokenHash,now){
      return hex(tokenHash)&&utc(now)?resolve('token',[tokenHash]):null
    },
    async status(caseRef,requestRef,inviteReceiptRef,now){
      if(!/^MFIN-[a-f0-9]{32}$/.test(caseRef)||!request(requestRef)||!receipt(inviteReceiptRef)||!utc(now))return null
      const result=await resolve('status',[caseRef,requestRef,inviteReceiptRef])
      return result?.caseRef===caseRef?result:null
    },
  }
}

/** Durable candidate; only a dedicated verified TLS pool and approved case authority may be supplied. */
export function createPostgresOriginationStore(pool:SqlPool,providedScope:OriginationStoreScope):OriginationStore{
  const scope=structuredClone(providedScope)
  const validInvite=(r:OriginationInvitation)=>exact(r,inviteKeys)&&request(r.requestRef)&&receipt(r.inviteReceiptRef)&&hex(r.tokenHash)&&
    r.caseRef===scope.caseRef&&r.scopeRef===scope.scopeRef&&r.actorRef===scope.actorRef&&r.referralRef===scope.referralRef&&r.authorityDigest===scope.authorityDigest&&
    utc(r.issuedAt)&&utc(r.expiresAt)&&r.issuedAt<r.expiresAt&&Date.parse(r.expiresAt)-Date.parse(r.issuedAt)<=20*60_000
  const validDecision=(r:OriginationDecision)=>exact(r,decisionKeys)&&(r.decision==='granted'||r.decision==='denied')&&receipt(r.receiptRef)&&
    r.actVersion===scope.actVersion&&r.actDigest===scope.actDigest&&r.noticeVersion===scope.noticeVersion&&r.noticeDigest===scope.noticeDigest&&utc(r.recordedAt)

  async function transact<T>(readonly:boolean,operation:(db:SqlClient)=>Promise<T>):Promise<T|null>{
    if(!validScope(scope))return null
    let db:SqlClient
    try{db=await pool.connect()}catch{return null}
    try{
      await db.query(readonly?'BEGIN READ ONLY':'BEGIN')
      const [permissions]=(await db.query<{ready:boolean}>(`SELECT current_user=$1 AND session_user=$2
        AND EXISTS(SELECT 1 FROM pg_roles r WHERE r.rolname=current_user AND NOT(r.rolcanlogin OR r.rolinherit OR r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication))
        AND EXISTS(SELECT 1 FROM pg_roles r WHERE r.rolname=session_user AND r.rolcanlogin AND NOT(r.rolinherit OR r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication))
        AND (SELECT count(*)=1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname=session_user)
        AND count(c.oid)=3 AND bool_and(row_security_active(c.oid) AND c.relrowsecurity AND c.relforcerowsecurity
          AND has_table_privilege(current_user,c.oid,'INSERT') AND NOT has_table_privilege(current_user,c.oid,'UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
          AND (SELECT count(*)=2 FROM pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal AND t.tgenabled IN ('O','A') AND t.tgname IN (c.relname||'_validate',c.relname||'_immutable')))
        AND has_table_privilege(current_user,'${schema}.invitation','SELECT')
        AND has_table_privilege(current_user,'${schema}.decision','SELECT')
        AND NOT has_table_privilege(current_user,'${schema}.capture','SELECT')
        AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['request_ref','consent_receipt_ref','receipt_ref','field_count','received_at','sealed_digest']) col
          WHERE NOT has_column_privilege(current_user,'${schema}.capture',col,'SELECT'))
        AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['key_id','iv','tag','ciphertext']) col
          WHERE has_column_privilege(current_user,'${schema}.capture',col,'SELECT'))
        AND NOT EXISTS(SELECT 1 FROM pg_class t JOIN pg_namespace n ON n.oid=t.relnamespace
          WHERE n.nspname IN ('public','finser_movil_capture','finser_preinquiry','${schema}') AND t.relkind IN ('r','p')
            AND (n.nspname,t.relname) NOT IN (('${schema}','invitation'),('${schema}','decision'),('${schema}','capture'))
            AND (has_table_privilege(current_user,t.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES') OR has_any_column_privilege(current_user,t.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) AS ready
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='${schema}' AND c.relname IN ('invitation','decision','capture')`,[writer,login])).rows
      if(permissions?.ready!==true)throw Error('Custodia no disponible.')
      await db.query("SELECT set_config('finser_movil_origination.scope',$1,true)",[JSON.stringify(scope)])
      await db.query("SELECT pg_advisory_xact_lock(hashtext('finser-origination-case-v1'),hashtext($1))",[scope.caseRef])
      const [verified]=(await db.query<{ready:boolean}>(`SELECT ${schema}.scope_authorized(NULL) AS ready`)).rows
      if(verified?.ready!==true)throw Error('Custodia no disponible.')
      const result=await operation(db)
      await db.query('COMMIT');return result
    }catch{await db.query('ROLLBACK').catch(()=>{});return null}
    finally{db.release()}
  }
  async function read(db:SqlClient,kind:'token'|'request'|'case',value:string):Promise<InternalRow|null>{
    const filter=kind==='token'?'i.token_hash=$1':kind==='request'?'i.request_ref=$1':'i.case_ref=$1'
    const {rows}=await db.query<MetadataRow>(`SELECT jsonb_build_object('requestRef',i.request_ref,'caseRef',i.case_ref,'scopeRef',i.scope_ref,'actorRef',i.actor_ref,'referralRef',i.referral_ref,
      'issuedAt',to_char(i.issued_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'expiresAt',to_char(i.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'tokenHash',i.token_hash,'inviteReceiptRef',i.invite_receipt_ref,'authorityDigest',i.authority_digest) AS invitation,
      CASE WHEN d.receipt_ref IS NULL THEN NULL ELSE jsonb_build_object('decision',d.decision,'actVersion',d.act_version,'actDigest',d.act_digest,'receiptRef',d.receipt_ref,
      'recordedAt',to_char(d.recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'noticeVersion',d.notice_version,'noticeDigest',d.notice_digest) END AS decision,
      CASE WHEN c.receipt_ref IS NULL THEN NULL ELSE jsonb_build_object('receiptRef',c.receipt_ref,'consentReceiptRef',c.consent_receipt_ref,'fieldCount',c.field_count,
      'receivedAt',to_char(c.received_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) END AS capture,c.sealed_digest,i.expires_at>clock_timestamp() AS live
      FROM ${schema}.invitation i LEFT JOIN ${schema}.decision d USING(request_ref) LEFT JOIN ${schema}.capture c USING(request_ref)
      WHERE ${filter} AND i.case_ref=$2 AND i.scope_ref=$3 AND i.actor_ref=$4 AND i.referral_ref=$5 AND i.seller_ref=$6 AND i.ally_ref=$7 AND i.authority_digest=$8`,
      [value,scope.caseRef,scope.scopeRef,scope.actorRef,scope.referralRef,scope.sellerRef,scope.allyRef,scope.authorityDigest])
    if(rows.length!==1)return null
    const {invitation,decision,capture,sealed_digest,live}=rows[0]
    if(!validInvite(invitation)||(kind==='token'?invitation.tokenHash:kind==='request'?invitation.requestRef:invitation.caseRef)!==value)return null
    if(decision&&(!validDecision(decision)||decision.recordedAt<invitation.issuedAt||decision.recordedAt>=invitation.expiresAt))return null
    if(capture&&(decision?.decision!=='granted'||decision.receiptRef!==capture.consentReceiptRef||!receipt(capture.receiptRef)||!hex(sealed_digest)||
      (capture.fieldCount!==14&&capture.fieldCount!==20)||!utc(capture.receivedAt)||capture.receivedAt<decision.recordedAt||capture.receivedAt>=invitation.expiresAt))return null
    if(!capture&&sealed_digest!==null)return null
    return {row:{invitation,decision,capture},sealedDigest:sealed_digest,live:live===true}
  }
  return {
    async verifyAuthority(authorityDigest,now){
      return authorityDigest===scope.authorityDigest&&utc(now)&&await transact(true,async()=>true)===true
    },
    async invite(row){
      if(!validInvite(row))return null
      return transact<'issued'|'duplicate'|null>(false,async db=>{
        const previous=await read(db,'case',scope.caseRef)
        if(previous)return previous.live&&isDeepStrictEqual(previous.row.invitation,row)?'duplicate':null
        const inserted=await db.query<{request_ref:string}>(`INSERT INTO ${schema}.invitation(request_ref,case_ref,scope_ref,actor_ref,referral_ref,seller_ref,ally_ref,issued_at,expires_at,token_hash,invite_receipt_ref,authority_digest)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8::timestamptz,$9::timestamptz,$10,$11,$12) RETURNING request_ref`,
          [row.requestRef,row.caseRef,row.scopeRef,row.actorRef,row.referralRef,scope.sellerRef,scope.allyRef,row.issuedAt,row.expiresAt,row.tokenHash,row.inviteReceiptRef,row.authorityDigest])
        if(inserted.rowCount!==1||inserted.rows[0]?.request_ref!==row.requestRef)throw Error('Custodia no confirmada.')
        return 'issued'
      })
    },
    async readToken(tokenHash,now){
      if(!hex(tokenHash)||!utc(now))return null
      return transact(true,async db=>{
        const previous=await read(db,'token',tokenHash)
        return previous?.live&&previous.row.invitation.expiresAt>now?previous.row:null
      })
    },
    async recordDecision(tokenHash,decision,now){
      if(!hex(tokenHash)||!utc(now)||!validDecision(decision)||decision.recordedAt>now)return null
      return transact<'recorded'|'duplicate'|null>(false,async db=>{
        const previous=await read(db,'token',tokenHash)
        if(!previous?.live||previous.row.invitation.expiresAt<=now||decision.recordedAt<previous.row.invitation.issuedAt)return null
        if(previous.row.decision)return isDeepStrictEqual(previous.row.decision,decision)?'duplicate':null
        const inserted=await db.query<{receipt_ref:string}>(`INSERT INTO ${schema}.decision(request_ref,decision,act_version,act_digest,receipt_ref,recorded_at,notice_version,notice_digest)
          VALUES($1,$2,$3,$4,$5,$6::timestamptz,$7,$8) RETURNING receipt_ref`,
          [previous.row.invitation.requestRef,decision.decision,decision.actVersion,decision.actDigest,decision.receiptRef,decision.recordedAt,decision.noticeVersion,decision.noticeDigest])
        if(inserted.rowCount!==1||inserted.rows[0]?.receipt_ref!==decision.receiptRef)throw Error('Custodia no confirmada.')
        return 'recorded'
      })
    },
    async capture(tokenHash,capture,now){
      if(!hex(tokenHash)||!utc(now)||!validCapture(capture)||capture.receivedAt>now)return null
      return transact<'recorded'|'duplicate'|null>(false,async db=>{
        const previous=await read(db,'token',tokenHash),decision=previous?.row.decision
        if(!previous?.live||previous.row.invitation.expiresAt<=now||decision?.decision!=='granted'||decision.receiptRef!==capture.consentReceiptRef||capture.receivedAt<decision.recordedAt)return null
        const sealedDigest=digestCapture(capture)
        if(previous.row.capture)return previous.sealedDigest===sealedDigest?'duplicate':null
        const inserted=await db.query<{receipt_ref:string}>(`INSERT INTO ${schema}.capture(request_ref,consent_receipt_ref,receipt_ref,field_count,received_at,key_id,iv,tag,ciphertext,sealed_digest)
          VALUES($1,$2,$3,$4,$5::timestamptz,$6,$7,$8,$9,$10) RETURNING receipt_ref`,
          [previous.row.invitation.requestRef,capture.consentReceiptRef,capture.receiptRef,capture.fieldCount,capture.receivedAt,capture.keyId,capture.iv,capture.tag,capture.ciphertext,sealedDigest])
        if(inserted.rowCount!==1||inserted.rows[0]?.receipt_ref!==capture.receiptRef)throw Error('Custodia no confirmada.')
        return 'recorded'
      })
    },
    async status(requestRef,inviteReceiptRef,now){
      if(!request(requestRef)||!receipt(inviteReceiptRef)||!utc(now))return null
      return transact(true,async db=>{
        const previous=await read(db,'request',requestRef)
        return previous?.row.invitation.inviteReceiptRef===inviteReceiptRef?previous.row:null
      })
    },
  }
}
