import {archiveDigest,type ArchivedConsentEvent,type ConsentArchiveSubmission,type VerifiedArchiveCase} from './consent-archive'
import type {ArchiveDiagnostic} from './consent-archive-diagnostics'

type Reader={query<T>(sql:string,parameters:readonly unknown[]):Promise<{rows:T[]}>;release():void}
type ReaderPool={connect():Promise<Reader>}
type Scope={allyId:number;sedeId:number;userId:number;sellerId:number;role:'seller'}
type Principal={actorRef:string;scope:Scope;validUntil:string;fingerprint:string}
const ref=(kind:string)=>new RegExp(`^MFIN-${kind?kind+'-':''}[a-f0-9]{32}$`)
const hex=/^[a-f0-9]{64}$/
const keyId=/^[A-Za-z0-9_-]{1,64}$/
const referral=/^PILOT-FINANCE-REF-AUTO-TURN-[a-f0-9]{32}$/
const positive=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0

/** Case-level custody is attributed to the existing, restricted FINSER institutional operator.
 * The source is the already-installed current-principal function, accessed through its approved
 * reader pool. This verifier intentionally supplies no holder, draft or assessment binding. */
export function createConsentArchiveCaseVerifier(config:{mode:'institutional'|'fixture';enabled?:boolean;pool:ReaderPool;
  approved:{caseRef:string;scopeRef:string;actorRef:string;referralRef:string;operatorKeyId:string;operatorFingerprint:string};now?:()=>Date;diagnostic?:ArchiveDiagnostic}){
  const a=config.approved,clock=config.now??(()=>new Date())
  if(!ref('').test(a.caseRef)||!ref('V').test(a.scopeRef)||!ref('O').test(a.actorRef)||!referral.test(a.referralRef)||!keyId.test(a.operatorKeyId)||!hex.test(a.operatorFingerprint))throw Error('Alcance de archivo financiero inválido.')
  return async(submission:ConsentArchiveSubmission,event:ArchivedConsentEvent):Promise<VerifiedArchiveCase|null>=>{
    if(config.enabled!==true||submission.caseRef!==a.caseRef||event.caseRef!==a.caseRef||submission.scopeRef!==a.scopeRef||submission.actorRef!==a.actorRef||submission.referralRef!==a.referralRef){config.diagnostic?.('case-pins-rejected');return null}
    let db:Reader|undefined
    try{
      db=await config.pool.connect()
      const checkedAt=clock()
      if(!Number.isFinite(checkedAt.getTime()))return null
      const {rows}=await db.query<{value:Principal|null}>('SELECT finser_movil_capture.current_institutional_principal($1,$2,$3,$4::timestamptz) AS value',
        [a.actorRef,a.operatorKeyId,a.caseRef,checkedAt.toISOString()])
      const p=rows[0]?.value
      if(rows.length!==1||!p){config.diagnostic?.('principal-missing');return null}
      if(p.actorRef!==a.actorRef||p.fingerprint!==a.operatorFingerprint||p.scope?.role!=='seller'||
        ![p.scope.allyId,p.scope.sedeId,p.scope.userId,p.scope.sellerId].every(positive)||
        typeof p.validUntil!=='string'||!Number.isFinite(Date.parse(p.validUntil))||new Date(p.validUntil).toISOString()!==p.validUntil||Date.parse(p.validUntil)<=checkedAt.getTime()){config.diagnostic?.('principal-rejected');return null}
      config.diagnostic?.('principal-verified')
      const submissionDigest=archiveDigest(submission),verificationDigest=archiveDigest({purpose:'finser-consent-archive-case-v1',caseRef:a.caseRef,
        scopeRef:a.scopeRef,actorRef:a.actorRef,referralRef:a.referralRef,submissionDigest,principal:p,checkedAt:checkedAt.toISOString()})
      return {source:config.mode==='institutional'?'institutional-verified':'fixture',submissionDigest,verificationDigest,
        caseRef:a.caseRef,scopeRef:a.scopeRef,actorRef:a.actorRef,referralRef:a.referralRef,scope:p.scope,verifiedAt:checkedAt.toISOString()}
    }catch(error){config.diagnostic?.('case-lookup-error',error);return null}finally{db?.release()}
  }
}
