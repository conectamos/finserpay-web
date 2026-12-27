import type { SqlClient,SqlPool } from '../postgres-store'
import {archiveDigest} from '../consent-archive/consent-archive'
import {exact,hex,keyId,parseInvite,parseStatusRequest,utc,validAuthority,type IntakeAuthority,type IntakeInvite,type IntakeSealedSubmission,type IntakeStatusRequest,type IntakeStore,type IntakeStoredInvitation} from './service'

const invitationTable='finser_movil_capture.holder_intake_invitation'
const submissionTable='finser_movil_capture.holder_intake_submission'
const writer='finser_movil_holder_intake_writer'
const receiptRef=(v:unknown):v is string=>typeof v==='string'&&/^MFIN-E-[a-f0-9]{32}$/.test(v)
const positive=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0
const fields=(v:unknown):v is number=>v===14||v===20
const canonicalBase64=(v:unknown,bytes?:number)=>{
  if(typeof v!=='string'||v.length<2||v.length>16384||!/^[A-Za-z0-9_-]+$/.test(v))return false
  const decoded=Buffer.from(v,'base64url')
  return decoded.length>0&&(bytes===undefined||decoded.length===bytes)&&decoded.toString('base64url')===v
}

type Principal={actorRef:string;fingerprint:string;validUntil:string;scope:{allyId:number;sedeId:number;userId:number;sellerId:number;role:'seller'}}
type StoreRow={invite:unknown;invite_digest:string;invite_receipt_ref:string;token_hash:string;issued_at:string;receipt_ref:string|null;field_count:number|null;received_at:string|null}

/** This store only keeps an invitation and an immutable encrypted submission, never a credit or identity decision. */
export function createPostgresIntakeStore(pool:SqlPool,authority:IntakeAuthority):IntakeStore{
  const scoped=(invite:IntakeInvite)=>invite.caseRef===authority.caseRef&&invite.scopeRef===authority.scopeRef&&invite.actorRef===authority.actorRef&&invite.referralRef===authority.referralRef

  async function transact<T>(readonly:boolean,operation:(db:SqlClient,allyId:number)=>Promise<T>):Promise<T|null>{
    if(!validAuthority(authority))return null
    let db:SqlClient
    try{db=await pool.connect()}catch{return null}
    try{
      await db.query(readonly?'BEGIN READ ONLY':'BEGIN')
      const [permission]=(await db.query<{ready:boolean}>(`SELECT current_user=$1
        AND EXISTS(SELECT 1 FROM pg_roles r WHERE r.rolname=current_user AND NOT(r.rolcanlogin OR r.rolinherit OR r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication))
        AND count(c.oid)=2 AND bool_and(row_security_active(c.oid) AND c.relrowsecurity AND c.relforcerowsecurity
          AND has_table_privilege(current_user,c.oid,'INSERT') AND NOT has_table_privilege(current_user,c.oid,'UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
          AND (SELECT count(*)=2 FROM pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal AND t.tgenabled IN ('O','A')
            AND t.tgname IN ('holder_intake_invitation_validate','holder_intake_invitation_immutable','holder_intake_submission_validate','holder_intake_submission_immutable')))
        AND has_table_privilege(current_user,'finser_movil_capture.holder_intake_invitation','SELECT')
        AND NOT has_table_privilege(current_user,'finser_movil_capture.holder_intake_submission','SELECT')
        AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['request_ref','case_ref','ally_id','receipt_ref','field_count','received_at']) col
          WHERE NOT has_column_privilege(current_user,'finser_movil_capture.holder_intake_submission',col,'SELECT'))
        AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['key_id','iv','tag','ciphertext']) col
          WHERE has_column_privilege(current_user,'finser_movil_capture.holder_intake_submission',col,'SELECT'))
        AND NOT EXISTS(SELECT 1 FROM pg_class t JOIN pg_namespace n ON n.oid=t.relnamespace
          WHERE n.nspname IN ('public','finser_movil_capture','finser_preinquiry') AND t.relkind IN ('r','p')
            AND (n.nspname,t.relname) NOT IN (('finser_movil_capture','holder_intake_invitation'),('finser_movil_capture','holder_intake_submission'))
            AND (has_table_privilege(current_user,t.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES') OR has_any_column_privilege(current_user,t.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) AS ready
        FROM pg_class c JOIN pg_namespace ns ON ns.oid=c.relnamespace
        WHERE ns.nspname='finser_movil_capture' AND c.relname IN ('holder_intake_invitation','holder_intake_submission')`,[writer])).rows
      if(permission?.ready!==true)throw Error('Custodia no disponible.')
      const [verified]=(await db.query<{principal:Principal|null}>(`SELECT finser_movil_capture.current_institutional_principal($1,$2,$3,clock_timestamp()) AS principal`,
        [authority.actorRef,authority.operatorKeyId,authority.caseRef])).rows
      const principal=verified?.principal
      if(!principal||principal.actorRef!==authority.actorRef||principal.fingerprint!==authority.operatorFingerprint||principal.scope?.role!=='seller'||!utc(principal.validUntil)||
        ![principal.scope.allyId,principal.scope.sedeId,principal.scope.userId,principal.scope.sellerId].every(positive))throw Error('Custodia no disponible.')
      const allyId=principal.scope.allyId
      await db.query("SELECT set_config('finser_movil_capture.holder_intake_ally_id',$1,true),set_config('finser_movil_capture.holder_intake_case_ref',$2,true)",[String(allyId),authority.caseRef])
      const value=await operation(db,allyId)
      await db.query('COMMIT')
      return value
    }catch{await db.query('ROLLBACK').catch(()=>{});return null}
    finally{db.release()}
  }

  async function grantMatches(db:SqlClient,allyId:number,invite:IntakeInvite){
    if(!scoped(invite))return false
    const [row]=(await db.query<{ally_id:number|null}>(`SELECT finser_movil_capture.holder_intake_authorized_ally($1::jsonb,$2,$3) AS ally_id`,
      [JSON.stringify(invite),authority.operatorKeyId,authority.operatorFingerprint])).rows
    return row?.ally_id===allyId
  }
  async function read(db:SqlClient,allyId:number,kind:'token'|'request',value:string):Promise<IntakeStoredInvitation|null>{
    const where=kind==='token'?'i.token_hash=$7':'i.request_ref=$7'
    const {rows}=await db.query<StoreRow>(`SELECT i.invite,i.invite_digest,i.invite_receipt_ref,i.token_hash,
      to_char(i.issued_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS issued_at,
      s.receipt_ref,s.field_count,to_char(s.received_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS received_at
      FROM ${invitationTable} i LEFT JOIN ${submissionTable} s USING(request_ref,case_ref,ally_id)
      WHERE i.ally_id=$1 AND i.case_ref=$2 AND i.scope_ref=$3 AND i.actor_ref=$4 AND i.referral_ref=$5
        AND i.operator_key_id=$6 AND ${where} AND i.operator_fingerprint=$8`,
      [allyId,authority.caseRef,authority.scopeRef,authority.actorRef,authority.referralRef,authority.operatorKeyId,value,authority.operatorFingerprint])
    if(rows.length!==1)return null
    const r=rows[0],invite=parseInvite(r.invite)
    if(!invite||!scoped(invite)||r.invite_digest!==archiveDigest(invite)||!receiptRef(r.invite_receipt_ref)||!hex(r.token_hash)||!utc(r.issued_at)||
      (kind==='token'?r.token_hash:invite.requestRef)!==value||Date.parse(r.issued_at)>=Date.parse(invite.expiresAt)||Date.parse(invite.expiresAt)-Date.parse(r.issued_at)>20*60_000)return null
    const submitted=r.receipt_ref!==null
    if(submitted?(!receiptRef(r.receipt_ref)||!fields(r.field_count)||!utc(r.received_at)||Date.parse(r.received_at)<Date.parse(r.issued_at)||Date.parse(r.received_at)>=Date.parse(invite.expiresAt)):r.field_count!==null||r.received_at!==null)return null
    return {invite,inviteReceiptRef:r.invite_receipt_ref,tokenHash:r.token_hash,issuedAt:r.issued_at,
      submission:submitted?{receiptRef:r.receipt_ref!,fieldCount:r.field_count!,receivedAt:r.received_at!}:null}
  }
  async function verifiedRead(db:SqlClient,allyId:number,kind:'token'|'request',value:string){
    const prior=await read(db,allyId,kind,value)
    if(!prior||!await grantMatches(db,allyId,prior.invite))return null
    // The grant check holds the archive revocation lock until commit. Re-read after locking to observe any preceding append.
    const current=await read(db,allyId,kind,value)
    return current&&archiveDigest(current.invite)===archiveDigest(prior.invite)?current:null
  }
  async function live(db:SqlClient,row:IntakeStoredInvitation){
    const [value]=(await db.query<{live:boolean}>('SELECT clock_timestamp()<$1::timestamptz AS live',[row.invite.expiresAt])).rows
    return value?.live===true
  }

  return {
    async invite(row:IntakeStoredInvitation){
      const invite=parseInvite(row.invite)
      if(!invite||!scoped(invite)||!receiptRef(row.inviteReceiptRef)||!hex(row.tokenHash)||!utc(row.issuedAt)||row.submission!==null||
        Date.parse(row.issuedAt)>=Date.parse(invite.expiresAt)||Date.parse(invite.expiresAt)-Date.parse(row.issuedAt)>20*60_000)return null
      return transact<'issued'|'duplicate'|null>(false,async(db,allyId)=>{
        if(!await grantMatches(db,allyId,invite))return null
        const existing=await read(db,allyId,'request',invite.requestRef)
        if(existing)return existing.submission===null&&existing.inviteReceiptRef===row.inviteReceiptRef&&existing.tokenHash===row.tokenHash&&
          archiveDigest(existing.invite)===archiveDigest(invite)&&await live(db,existing)?'duplicate':null
        const inserted=await db.query<{request_ref:string}>(`INSERT INTO ${invitationTable}(request_ref,case_ref,scope_ref,actor_ref,referral_ref,ally_id,
          operator_key_id,operator_fingerprint,invite_receipt_ref,token_hash,issued_at,expires_at,invite,invite_digest)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::timestamptz,$12::timestamptz,$13::jsonb,$14) RETURNING request_ref`,
          [invite.requestRef,invite.caseRef,invite.scopeRef,invite.actorRef,invite.referralRef,allyId,authority.operatorKeyId,authority.operatorFingerprint,
            row.inviteReceiptRef,row.tokenHash,row.issuedAt,invite.expiresAt,JSON.stringify(invite),archiveDigest(invite)])
        if(inserted.rowCount!==1||inserted.rows[0]?.request_ref!==invite.requestRef)throw Error('Custodia no confirmada.')
        return 'issued'
      })
    },
    async readToken(tokenHash:string,now:string){
      if(!hex(tokenHash)||!utc(now))return null
      return transact(true,async(db,allyId)=>{
        const row=await verifiedRead(db,allyId,'token',tokenHash)
        return row&&Date.parse(row.invite.expiresAt)>Date.parse(now)&&await live(db,row)?row:null
      })
    },
    async submit(tokenHash:string,sealed:IntakeSealedSubmission){
      if(!hex(tokenHash)||!exact(sealed,['receiptRef','fieldCount','receivedAt','keyId','iv','tag','ciphertext'])||!receiptRef(sealed.receiptRef)||!fields(sealed.fieldCount)||
        !utc(sealed.receivedAt)||!keyId(sealed.keyId)||!canonicalBase64(sealed.iv,12)||!canonicalBase64(sealed.tag,16)||!canonicalBase64(sealed.ciphertext))return false
      return await transact(false,async(db,allyId)=>{
        const row=await verifiedRead(db,allyId,'token',tokenHash)
        if(!row||row.submission!==null||Date.parse(sealed.receivedAt)<Date.parse(row.issuedAt)||Date.parse(sealed.receivedAt)>=Date.parse(row.invite.expiresAt)||!await live(db,row))return false
        const inserted=await db.query<{receipt_ref:string}>(`INSERT INTO ${submissionTable}(request_ref,case_ref,ally_id,receipt_ref,field_count,received_at,key_id,iv,tag,ciphertext)
          VALUES($1,$2,$3,$4,$5,$6::timestamptz,$7,$8,$9,$10) RETURNING receipt_ref`,
          [row.invite.requestRef,row.invite.caseRef,allyId,sealed.receiptRef,sealed.fieldCount,sealed.receivedAt,sealed.keyId,sealed.iv,sealed.tag,sealed.ciphertext])
        if(inserted.rowCount!==1||inserted.rows[0]?.receipt_ref!==sealed.receiptRef)throw Error('Custodia no confirmada.')
        return true
      })===true
    },
    async status(request:IntakeStatusRequest,now:string){
      const value=parseStatusRequest(request)
      if(!value||value.caseRef!==authority.caseRef||!utc(now))return null
      return transact(true,async(db,allyId)=>{
        const row=await verifiedRead(db,allyId,'request',value.requestRef)
        return row&&row.inviteReceiptRef===value.inviteReceiptRef?row:null
      })
    },
  }
}
