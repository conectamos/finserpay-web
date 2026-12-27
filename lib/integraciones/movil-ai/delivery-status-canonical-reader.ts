import {createHash,createHmac} from 'node:crypto'
import type {OfficialDeliveryRead} from './delivery-status'
import type {CanonicalProofReader,CanonicalDeliveryProofs,ApprovedDeliveryRead} from './delivery-status-source'

type Context=Parameters<CanonicalProofReader['read']>[2]
type Tx=Parameters<CanonicalProofReader['read']>[0]
type Scope=Context['scope']
type Proofs=OfficialDeliveryRead['proofs']
type Imei={imei:string;confirmedAt:string;confirmedByUserId:number;confirmedBySellerId:number|null}
type VerifiedAuco={draftId:number;creditoId:number|null;processUuid:string;revision:number;signed:boolean;identityApproved:boolean;identityApprovedAt:Date|null;completedAt:Date|null;signedHash:string|null;documentNumber:string;draftPayload:Record<string,unknown>}
type VerifiedEnrollment={id:string;solicitudId:number;decision:string;analystExternalId:string;checklistVersion:string;checklistHash:string;approvedAt:string;grantId:string|null}
type HistoricalReceipt={source:'institutional-verified';caseRef:string;scopeRef:string;referralRef:string;planDigest:string;draftId:number;draftRef:string;assessmentId:string;scope:Scope;proofDigest:string;originalAuthorizationVerified:true;chronologyVerified:true;verifiedUntil:string}
type PrivateCredit={id:number;draftId:number;assessmentId:string;scope:Scope;document:string;imei:string;status:string;deliverableReady:boolean;closedAt:string;enrollmentReviewId:string|null;aucoProcessUuid:string|null;folioSignedHash:string|null;photos:ReadonlyArray<string>}
type PrivateDraft={id:number;assessmentId:string;scope:Scope;document:string;imei:string;payload:Record<string,unknown>;credit:PrivateCredit|null;photos:ReadonlyArray<string>}

/** Bound to private FINSER canonical functions after review. The official
 * enrollment reader must be the no-DDL inner read-only function, never the
 * public wrapper that ensures schemas. The historical port must independently
 * open and verify original issuer receipts; DataCreditoAssessment booleans do
 * not satisfy it. The private material never leaves this module. */
export type CanonicalOfficialPorts={
  readPrivateDraft(tx:Tx,context:Context):Promise<PrivateDraft|null>
  readImeiConfirmation(payload:unknown,imei:string):Imei|null
  verifyImeiActor(tx:Tx,context:Context,confirmation:Imei):Promise<boolean>
  readAucoEvidence(tx:Tx,context:Context,expected:{document:string;imei:string}):Promise<VerifiedAuco|null>
  readEnrollmentReview(tx:Tx,input:{solicitudId:number;document:string;imei:string;creditId:number|null}):Promise<VerifiedEnrollment|null>
  verifyHistoricalReceipt(tx:Tx,context:Context,approval:ApprovedDeliveryRead):Promise<HistoricalReceipt|null>
  sanitizePhoto(data:unknown):Promise<string>
}
const hex=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
const id=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0
const utc=(value:unknown):value is string=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value
const sameScope=(a:Scope,b:Scope)=>a.allyId===b.allyId&&a.sedeId===b.sedeId&&a.userId===b.userId&&a.sellerId===b.sellerId&&a.role===b.role
const validImei=(value:unknown):value is string=>typeof value==='string'&&/^\d{15}$/.test(value)
const validDocument=(value:unknown):value is string=>typeof value==='string'&&/^\d{5,15}$/.test(value)
const validPrivate=(d:PrivateDraft,c:Context)=>d.id===c.draftId&&d.assessmentId===c.assessmentId&&sameScope(d.scope,c.scope)&&validImei(d.imei)&&validDocument(d.document)&&
  (c.creditId===null?d.credit===null:d.credit?.id===c.creditId&&d.credit.draftId===c.draftId&&d.credit.assessmentId===c.assessmentId&&sameScope(d.credit.scope,c.scope)&&d.credit.imei===d.imei&&d.credit.document===d.document)

/** All public proof values are HMACs using a server-only, separate evidence
 * key. Neither IMEI, identity, folio bytes, internal IDs nor photos are returned. */
export function createCanonicalDeliveryProofReader(options:{official:CanonicalOfficialPorts;digestKey:Uint8Array;clock?:()=>Date}):CanonicalProofReader{
  const clock=options.clock??(()=>new Date()),secret=options.digestKey
  if(!(secret instanceof Uint8Array)||secret.byteLength!==32||Buffer.from(secret).every(v=>v===0))throw Error('Llave de evidencia de entrega inválida.')
  const proof=(kind:string,approval:ApprovedDeliveryRead,value:unknown)=>createHmac('sha256',secret).update('finser-delivery-canonical-v1\n'+JSON.stringify({kind,binding:approval.binding,value}),'utf8').digest('hex')
  const empty=():Proofs=>({imei:null,identity:null,historicalConsent:null,contract:null,enrollment:null,evidence:null,delivery:null,finalization:null})
  return {async read(tx,approval,context){
    const p=empty(),now=clock(),draft=await options.official.readPrivateDraft(tx,context)
    if(!draft||!Number.isFinite(now.getTime())||!validPrivate(draft,context))return null
    const confirmation=options.official.readImeiConfirmation(draft.payload,draft.imei)
    if(confirmation&&confirmation.imei===draft.imei&&utc(confirmation.confirmedAt)&&Date.parse(confirmation.confirmedAt)>=Date.parse(approval.plan.acceptedAt)&&Date.parse(confirmation.confirmedAt)<=now.getTime()&&id(confirmation.confirmedByUserId)&&await options.official.verifyImeiActor(tx,context,confirmation))p.imei=proof('imei',approval,confirmation)
    const auco=await options.official.readAucoEvidence(tx,context,{document:draft.document,imei:draft.imei})
    if(p.imei&&auco&&auco.draftId===context.draftId&&auco.creditoId===context.creditId&&auco.signed===true&&auco.identityApproved===true&&auco.documentNumber===draft.document&&hex(auco.signedHash)&&auco.identityApprovedAt instanceof Date&&auco.completedAt instanceof Date&&Number.isFinite(auco.identityApprovedAt.getTime())&&Number.isFinite(auco.completedAt.getTime())&&
      auco.identityApprovedAt.getTime()>=Date.parse(approval.plan.acceptedAt)&&auco.identityApprovedAt<=auco.completedAt&&auco.completedAt<=now){
      p.identity=proof('identity',approval,{processUuid:auco.processUuid,revision:auco.revision,identityAt:auco.identityApprovedAt.toISOString()})
      p.contract=proof('contract',approval,{processUuid:auco.processUuid,revision:auco.revision,signedHash:auco.signedHash,signedAt:auco.completedAt.toISOString()})
    }
    const historic=await options.official.verifyHistoricalReceipt(tx,context,approval)
    if(historic&&historic.source==='institutional-verified'&&historic.caseRef===approval.binding.caseRef&&historic.scopeRef===approval.binding.scopeRef&&historic.referralRef===approval.binding.referralRef&&historic.planDigest===approval.binding.planDigest&&historic.draftId===context.draftId&&historic.draftRef===context.draftRef&&historic.assessmentId===context.assessmentId&&sameScope(historic.scope,context.scope)&&historic.originalAuthorizationVerified===true&&historic.chronologyVerified===true&&hex(historic.proofDigest)&&utc(historic.verifiedUntil)&&Date.parse(historic.verifiedUntil)>now.getTime())p.historicalConsent=proof('historical-consent',approval,historic.proofDigest)
    if(p.contract&&context.enrollmentReviewId){
      const review=await options.official.readEnrollmentReview(tx,{solicitudId:context.draftId,document:draft.document,imei:draft.imei,creditId:context.creditId})
      if(review&&review.id===context.enrollmentReviewId&&review.solicitudId===context.draftId&&review.decision==='APROBADO'&&/^FINSER-USER:[1-9]\d*$/.test(review.analystExternalId)&&review.grantId!==null&&hex(review.checklistHash)&&utc(review.approvedAt)&&Date.parse(review.approvedAt)>=auco!.completedAt!.getTime()&&Date.parse(review.approvedAt)<=now.getTime())p.enrollment=proof('enrollment',approval,{reviewId:review.id,analyst:review.analystExternalId,checklistHash:review.checklistHash,grant:review.grantId,approvedAt:review.approvedAt})
    }
    // All five evidence positions must be genuine distinct accepted images.
    // The official image decoder rejects corrupt/truncated or disallowed files.
    const photos=draft.credit?.photos??draft.photos,photoDigests:string[]=[]
    if(p.enrollment&&photos.length===5){
      for(const image of photos){const accepted=await options.official.sanitizePhoto(image);if(accepted){const h=createHash('sha256').update(accepted,'utf8').digest('hex');if(!photoDigests.includes(h))photoDigests.push(h)}}
    }
    const verifiedEvidenceCount=Math.min(photoDigests.length,context.evidenceCount)
    if(verifiedEvidenceCount>0)p.evidence=proof('evidence',approval,{count:verifiedEvidenceCount,digests:photoDigests})
    const credit=draft.credit
    if(credit&&context.officialFinalized&&context.officialDeliverable&&context.aucoLinked&&p.contract&&p.enrollment&&verifiedEvidenceCount===5&&credit.status==='ENTREGABLE'&&credit.deliverableReady===true&&credit.enrollmentReviewId===context.enrollmentReviewId&&credit.aucoProcessUuid===auco!.processUuid&&credit.folioSignedHash===auco!.signedHash&&utc(credit.closedAt)&&Date.parse(credit.closedAt)>=auco!.completedAt!.getTime()&&Date.parse(credit.closedAt)<=now.getTime()){
      p.delivery=proof('delivery',approval,{creditId:credit.id,enrollment:p.enrollment,evidence:p.evidence,closedAt:credit.closedAt})
      p.finalization=proof('finalization',approval,{creditId:credit.id,assessment:context.assessmentId,contract:p.contract,delivery:p.delivery})
    }
    const result:CanonicalDeliveryProofs={...approval.binding,draftId:context.draftId,assessmentId:context.assessmentId,creditId:context.creditId,source:'institutional-verified',proofs:p,enrollmentReviewId:context.enrollmentReviewId,verifiedEvidenceCount,blocked:context.officialFinalized&&!p.finalization}
    return result
  }}
}
