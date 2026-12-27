import {createHash} from 'node:crypto'
import {type DeliveryBinding,type DeliveryFacts,type OfficialDeliveryRead,type OfficialDeliverySource,validDeliveryBinding} from './delivery-status'

export type AcceptedDeliveryPlan={device:string;price:number;initial:number;installments:number;paymentPerInstallment:number;acceptedAt:string;quoteObservedAt:string}
export type ApprovedDeliveryRead={binding:DeliveryBinding;actorRef:string;operatorKeyId:string;operatorFingerprint:string;plan:AcceptedDeliveryPlan;validUntil:string}
type Scope={allyId:number;sedeId:number;userId:number;sellerId:number;role:'seller'}
type Context={draftId:number;draftRef:string;assessmentId:string;creditId:number|null;scope:Scope;consentEventRef:string;open:boolean;planMatches:boolean;officialFinalized:boolean;officialDeliverable:boolean;evidenceCount:number;enrollmentReviewId:string|null;aucoLinked:boolean;readAt:string}
type Client={query<R>(sql:string,parameters?:readonly unknown[]):Promise<{rows:R[]}>;release():void}
type Pool={connect():Promise<Client>}

/** Canonical app verification ports, in the same read-only snapshot. The
 * bind proofs to the exact case, original assessment, draft, plan and credit.
 * A DB boolean cannot substitute for a sealed AUCO/analyst/historical proof. */
export type CanonicalDeliveryProofs={caseRef:string;scopeRef:string;referralRef:string;planDigest:string;draftId:number;assessmentId:string;creditId:number|null;source:'institutional-verified';proofs:OfficialDeliveryRead['proofs'];enrollmentReviewId:string|null;verifiedEvidenceCount:number;blocked:boolean}
export type CanonicalProofReader={read(tx:Client,approval:ApprovedDeliveryRead,context:Context):Promise<CanonicalDeliveryProofs|null>}

const exact=(value:unknown,keys:readonly string[]):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key))
const hex=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
const ref=(kind:string,value:unknown):boolean=>typeof value==='string'&&new RegExp(`^MFIN-${kind?kind+'-':''}[a-f0-9]{32}$`).test(value)
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value)
const positive=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>0
const iso=(value:unknown):value is string=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value
const canonical=(v:unknown):string=>Array.isArray(v)?'['+v.map(canonical).join(',')+']':v!==null&&typeof v==='object'?'{'+Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,value])=>JSON.stringify(k)+':'+canonical(value)).join(',')+'}':JSON.stringify(v)
const digest=(value:unknown)=>createHash('sha256').update(canonical(value),'utf8').digest('hex')
export const acceptedDeliveryPlanDigest=(plan:AcceptedDeliveryPlan)=>digest(plan)
const scopeOK=(v:unknown):v is Scope=>exact(v,['allyId','sedeId','userId','sellerId','role'])&&v.role==='seller'&&['allyId','sedeId','userId','sellerId'].every(k=>positive(v[k]))
const equalBinding=(a:DeliveryBinding,b:DeliveryBinding)=>a.caseRef===b.caseRef&&a.scopeRef===b.scopeRef&&a.referralRef===b.referralRef&&a.planDigest===b.planDigest
const planFields=['device','price','initial','installments','paymentPerInstallment','acceptedAt','quoteObservedAt']
function validApproval(a:ApprovedDeliveryRead,now:Date){return validDeliveryBinding(a.binding)&&ref('O',a.actorRef)&&/^[A-Za-z0-9_-]{1,64}$/.test(a.operatorKeyId)&&hex(a.operatorFingerprint)&&iso(a.validUntil)&&Date.parse(a.validUntil)>now.getTime()&&
  exact(a.plan,planFields)&&typeof a.plan.device==='string'&&a.plan.device.length>0&&a.plan.device.length<=120&&positive(a.plan.price)&&positive(a.plan.initial)&&a.plan.initial<a.plan.price&&positive(a.plan.installments)&&positive(a.plan.paymentPerInstallment)&&iso(a.plan.acceptedAt)&&iso(a.plan.quoteObservedAt)&&Date.parse(a.plan.quoteObservedAt)<=Date.parse(a.plan.acceptedAt)&&Date.parse(a.plan.acceptedAt)<=now.getTime()&&acceptedDeliveryPlanDigest(a.plan)===a.binding.planDigest}
function validContext(v:unknown,now:Date):v is Context{return exact(v,['draftId','draftRef','assessmentId','creditId','scope','consentEventRef','open','planMatches','officialFinalized','officialDeliverable','evidenceCount','enrollmentReviewId','aucoLinked','readAt'])&&positive(v.draftId)&&ref('B',v.draftRef)&&uuid(v.assessmentId)&&(v.creditId===null||positive(v.creditId))&&scopeOK(v.scope)&&ref('E',v.consentEventRef)&&
  ['open','planMatches','officialFinalized','officialDeliverable','aucoLinked'].every(k=>typeof v[k]==='boolean')&&typeof v.evidenceCount==='number'&&Number.isSafeInteger(v.evidenceCount)&&v.evidenceCount>=0&&v.evidenceCount<=5&&(v.enrollmentReviewId===null||uuid(v.enrollmentReviewId))&&iso(v.readAt)&&Date.parse(v.readAt)<=now.getTime()+2_000&&Date.parse(v.readAt)>=now.getTime()-90_000&&
  (v.open===true?v.creditId===null&&v.officialFinalized===false:v.creditId!==null&&v.officialFinalized===true)&&(v.officialDeliverable===false||v.officialFinalized===true)&&(v.aucoLinked===false||v.officialFinalized===true)}
const proofNames=['imei','identity','historicalConsent','contract','enrollment','evidence','delivery','finalization'] as const
function validProofs(v:unknown,a:ApprovedDeliveryRead,c:Context):v is CanonicalDeliveryProofs{
  if(!exact(v,['caseRef','scopeRef','referralRef','planDigest','draftId','assessmentId','creditId','source','proofs','enrollmentReviewId','verifiedEvidenceCount','blocked'])||!equalBinding(v as DeliveryBinding,a.binding)||v.draftId!==c.draftId||v.assessmentId!==c.assessmentId||v.creditId!==c.creditId||v.source!=='institutional-verified'||v.enrollmentReviewId!==c.enrollmentReviewId||typeof v.blocked!=='boolean'||!exact(v.proofs,proofNames)||typeof v.verifiedEvidenceCount!=='number'||!Number.isSafeInteger(v.verifiedEvidenceCount)||v.verifiedEvidenceCount<0||v.verifiedEvidenceCount>c.evidenceCount)return false
  const proofs=v.proofs as Record<string,unknown>
  return proofNames.every(k=>proofs[k]===null||hex(proofs[k]))
}

/** Only SQL function EXECUTE plus canonical proof readers in the same
 * snapshot. The source cannot query DataCrédito or mutate the official case. */
export function createReadOnlyOfficialDeliverySource(options:{pool:Pool;approval:ApprovedDeliveryRead;canonicalProofReader:CanonicalProofReader;clock?:()=>Date}):OfficialDeliverySource{
  const clock=options.clock??(()=>new Date())
  return {async read(binding,now){
    const a=options.approval
    if(!validApproval(a,now)||!equalBinding(binding,a.binding))return null
    const tx=await options.pool.connect()
    try{
      await tx.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
      const result=await tx.query<{value:unknown}>('SELECT finser_movil_capture.read_delivery_status_context($1::jsonb,$2,$3,$4) AS value',[JSON.stringify({caseRef:a.binding.caseRef,plan:a.plan}),a.actorRef,a.operatorKeyId,a.operatorFingerprint])
      const context=result.rows[0]?.value
      if(result.rows.length!==1||!validContext(context,now)||!context.planMatches){await tx.query('COMMIT');return null}
      // This callback must use the actual sealed canonical verification ports;
      // it is deliberately not synthesized from a row or from consentAt.
      const proof=await options.canonicalProofReader.read(tx,a,context)
      const observed=clock()
      if(!validProofs(proof,a,context)||Date.parse(a.validUntil)<=observed.getTime()){await tx.query('COMMIT');return null}
      const p=proof.proofs
      const facts:DeliveryFacts={imeiConfirmed:!!p.imei,identityVerified:!!p.identity,historicalConsentVerified:!!p.historicalConsent,contractSigned:!!p.contract,enrollmentConfirmed:!!p.enrollment&&context.enrollmentReviewId!==null,evidenceCount:proof.verifiedEvidenceCount,deliveryConfirmed:!!p.delivery&&context.officialDeliverable&&context.officialFinalized,creditFinalized:!!p.finalization&&context.officialFinalized&&context.aucoLinked,creditCheckPerformed:false}
      // Even an elevated canonical reader may not turn missing relation or
      // a mismatched credit into a public positive proof.
      if((!!p.enrollment!==facts.enrollmentConfirmed)||(!!p.delivery!==facts.deliveryConfirmed)||(!!p.finalization!==facts.creditFinalized)||(proof.verifiedEvidenceCount>0)!==!!p.evidence||context.officialFinalized&&(!facts.deliveryConfirmed||!facts.creditFinalized)){
        await tx.query('COMMIT');return null
      }
      await tx.query('COMMIT')
      return {binding:a.binding,source:'institutional-verified',observedAt:observed.toISOString(),facts,proofs:p,blocked:proof.blocked}
    }catch{await tx.query('ROLLBACK').catch(()=>{});return null}finally{tx.release()}
  }}
}
