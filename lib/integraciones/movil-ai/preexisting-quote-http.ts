import {createHash,timingSafeEqual} from 'node:crypto'
import {signMfinDelivery,verifyMfinDelivery,type MfinEndpoint,type MfinSigningKey} from './authenticated-envelope'
import type {Conditions,Offer} from './capture-service'
import {digestOpaque} from './capture-service'
import type {PreexistingContinuationReturn} from './preexisting-institutional-reader'
import {quoteIndividualFinser,type IndividualOfficialQuoteInput,type OfficialIndividualQuoteEngine} from './individual-official-quote'

export const preexistingQuoteEndpoint={channel:'movil-individual-proof-to-finser',path:'/api/mfin/internal/preexisting-quote'} as const satisfies MfinEndpoint
export const preexistingQuoteReceiptEndpoint={channel:'finser-individual-proof-to-movil',path:preexistingQuoteEndpoint.path} as const satisfies MfinEndpoint
type Commercial=IndividualOfficialQuoteInput['commercial']
type Link={caseRef:string;consentRef:string;draftRef:string;continuationRef:string;resultRef:string;expedientRef:string;
  assessmentDigest:string;completionEvidenceDigest:string;continuationReceiptDigest:string}
export type PreexistingQuoteRequest=Link&{requestRef:string;commercial:Commercial;conditions:Conditions}
export type PreexistingQuoteProof=Link&{quoteProofRef:string;quoteEvidenceDigest:string;commercial:Commercial;conditions:Conditions;verifiedAt:string;expiresAt:string}&
  ({status:'compatible-offer';offer:Offer;reasonCode:null}|{status:'verified-no-compatible-offer';offer:null;reasonCode:'no-compatible-plan-under-confirmed-budget'})
/** Protected read-only projection. The implementation must read the linked assessment, exact current draft and authorized prices. */
export type TrustedPreexistingQuoteSource=Link&{input:Omit<IndividualOfficialQuoteInput,'checkedAt'>}
const keys=['caseRef','consentRef','draftRef','continuationRef','resultRef','expedientRef','assessmentDigest','completionEvidenceDigest','continuationReceiptDigest'] as const
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value)
const exact=(value:unknown,required:readonly string[],optional:readonly string[]=[]):value is Record<string,unknown>=>object(value)&&
  required.every(field=>Object.hasOwn(value,field))&&Object.keys(value).every(field=>required.includes(field)||optional.includes(field))
const ref=(value:unknown,kind='')=>typeof value==='string'&&new RegExp(`^MFIN-${kind?kind+'-':''}[a-f0-9]{32}$`).test(value)
const sha=(value:unknown)=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
const date=(value:unknown):value is string=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value
const integer=(value:unknown,min:number,max:number)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=min&&value<=max
const same=(a:unknown,b:unknown)=>digestOpaque(a)===digestOpaque(b)
const fail=(status:number)=>Response.json({ok:false},{status,headers:{'cache-control':'private, no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer'}})

function conditions(value:unknown):value is Conditions{
  return exact(value,['platform','policyRevision','configurationDigest','minDownPaymentBps','maxPrincipal','maxInstallments','maxInstallment','expiresAt'])&&
    ['ANDROID','IPHONE'].includes(String(value.platform))&&ref(value.policyRevision,'P')&&sha(value.configurationDigest)&&integer(value.minDownPaymentBps,0,10000)&&
    integer(value.maxPrincipal,1,100_000_000)&&integer(value.maxInstallments,1,60)&&integer(value.maxInstallment,1,100_000_000)&&date(value.expiresAt)
}
function commercial(value:unknown):value is Commercial{
  return exact(value,['deviceReference','initial','paymentFrequency'],['perPaymentLimit'])&&typeof value.deviceReference==='string'&&
    /^[\p{L}\p{M}0-9 +()./-]{2,80}$/u.test(value.deviceReference)&&!/\d{7,}/.test(value.deviceReference)&&
    integer(value.initial,0,100_000_000)&&value.paymentFrequency==='QUINCENAL'&&(!Object.hasOwn(value,'perPaymentLimit')||integer(value.perPaymentLimit,1,100_000_000))
}
function parse(value:unknown):PreexistingQuoteRequest|null{
  if(!exact(value,['requestRef',...keys,'commercial','conditions'])||!ref(value.requestRef,'E')||!ref(value.caseRef)||!ref(value.consentRef,'C')||
    !ref(value.draftRef,'B')||!ref(value.continuationRef,'N')||!ref(value.resultRef,'R')||!ref(value.expedientRef,'X')||
    ![value.assessmentDigest,value.completionEvidenceDigest,value.continuationReceiptDigest].every(sha)||!commercial(value.commercial)||!conditions(value.conditions))return null
  return value as PreexistingQuoteRequest
}
function matchesCompletion(value:PreexistingContinuationReturn|null,request:PreexistingQuoteRequest,now:Date):value is PreexistingContinuationReturn{
  if(!value||!exact(value,['source','caseRef','consentRef','resultRef','draftRef','expedientRef','holderReceiptDigest','assessmentDigest','status','conditions','offer',
    'occurredAt','expiresAt','evidenceDigest','continuationRef','continuationReceiptDigest','completedAt','remainingFieldCount','clientDataComplete'])||
    value.source!=='preexisting-finser-assessment'||value.status!=='eligible'||value.offer!==null||value.clientDataComplete!==true||value.remainingFieldCount!==0||
    !sha(value.holderReceiptDigest)||!date(value.occurredAt)||!date(value.completedAt)||!date(value.expiresAt)||Date.parse(value.occurredAt)>Date.parse(value.completedAt)||
    Date.parse(value.completedAt)>now.getTime()||Date.parse(value.expiresAt)<=now.getTime()||!conditions(value.conditions)||
    value.conditions.expiresAt!==value.expiresAt||!same(value.conditions,request.conditions))return false
  return keys.every(key=>key==='completionEvidenceDigest'?request[key]===value.evidenceDigest:request[key]===value[key])
}
function matchesSource(source:TrustedPreexistingQuoteSource|null,request:PreexistingQuoteRequest,mode:'fixture'|'institutional'):source is TrustedPreexistingQuoteSource{
  if(!source||!exact(source,[...keys,'input'])||!keys.every(key=>source[key]===request[key]))return false
  const input=source.input,c=request.conditions,terms=input?.assessment?.terms
  if(!input||!terms||input.assessment.source!==(mode==='institutional'?'institutional-verified':'fixture')||
    input.caseRef!==request.caseRef||input.resultRef!==request.resultRef||input.platform!==c.platform||input.configurationDigest!==c.configurationDigest||
    !same(input.commercial,request.commercial)||Math.abs(terms.initialPaymentPercentage*100-c.minDownPaymentBps)>1e-7||terms.maxFinancedAmount!==c.maxPrincipal||
    terms.installmentCount!==c.maxInstallments||terms.maxInstallmentAmount!==c.maxInstallment)return false
  return true
}
function withinConditions(offer:Offer,request:PreexistingQuoteRequest){
  const c=request.conditions,budget=request.commercial
  return offer.deviceReference===budget.deviceReference&&offer.downPayment===budget.initial&&offer.downPayment>0&&
    offer.downPayment>=Math.ceil(offer.commercialValue*c.minDownPaymentBps/10000)&&offer.commercialValue-offer.downPayment>0&&
    offer.commercialValue-offer.downPayment<=c.maxPrincipal&&offer.installments<=c.maxInstallments&&
    Math.max(offer.installmentValue,offer.lastInstallmentValue)<=c.maxInstallment&&
    (budget.perPaymentLimit===undefined||Math.max(offer.installmentValue,offer.lastInstallmentValue)<=budget.perPaymentLimit)&&
    offer.totalWithInitial<=100_000_000
}
async function body(request:Request):Promise<Uint8Array|null>{
  if(!request.body||request.headers.get('content-type')!=='application/json')return null
  const reader=request.body.getReader(),chunks:Uint8Array[]=[];let size=0
  try{while(true){const item=await reader.read();if(item.done)break;size+=item.value.byteLength;if(size>4096)return null;chunks.push(item.value)}return Buffer.concat(chunks)}
  finally{await reader.cancel().catch(()=>undefined)}
}

/** Mount only after the protected official source port is installed. No query to a credit bureau,
 * creation of financing, draft write, callback publication or outbound messaging takes place here. */
export function createPreexistingQuoteHandler(config:{enabled?:boolean;origin:string;mode:'institutional'|'fixture';resolveKey:(id:string)=>MfinSigningKey|null;
  responseKey:()=>MfinSigningKey|null;readCompleted:(input:{caseRef:string;consentRef:string;draftRef:string;continuationRef:string})=>Promise<PreexistingContinuationReturn|null>;
  readQuoteSource:(request:PreexistingQuoteRequest,completion:PreexistingContinuationReturn)=>Promise<TrustedPreexistingQuoteSource|null>;
  engine:OfficialIndividualQuoteEngine;now?:()=>Date}){
  const origin=new URL(config.origin),clock=config.now??(()=>new Date())
  if(origin.protocol!=='https:'||origin.origin!==config.origin||(config.mode==='institutional'?origin.origin!=='https://finserpay.com':!origin.hostname.endsWith('.invalid')))
    throw Error('Origen institucional inválido.')
  return async(request:Request):Promise<Response>=>{
    if(config.enabled!==true)return fail(404)
    try{
      const url=new URL(request.url)
      if(request.method!=='POST'||url.origin!==origin.origin||url.pathname!==preexistingQuoteEndpoint.path||url.search||url.hash)return fail(404)
      const raw=await body(request);if(!raw)return fail(401)
      const incoming=config.resolveKey(request.headers.get('x-mfin-key-id')??'')
      const signed=verifyMfinDelivery(preexistingQuoteEndpoint,{method:'POST',path:url.pathname,headers:request.headers,body:raw},(_channel,id)=>incoming?.id===id?incoming:null,parse,clock())
      if(!signed||!incoming)return fail(401)
      const outgoing=config.responseKey();if(!outgoing||incoming.secret.byteLength!==32||outgoing.secret.byteLength!==32||timingSafeEqual(incoming.secret,outgoing.secret))return fail(409)
      const query=signed.payload,{caseRef,consentRef,draftRef,continuationRef}=query,refs={caseRef,consentRef,draftRef,continuationRef}
      const completion=await config.readCompleted(refs)
      if(!matchesCompletion(completion,query,clock()))return fail(409)
      const source=await config.readQuoteSource(query,completion)
      if(!matchesSource(source,query,config.mode))return fail(409)
      const checkedAt=clock().toISOString(),result=quoteIndividualFinser({...source.input,checkedAt},config.engine)
      if(result.status==='blocked'||!result.proof.exhaustive||result.proof.assessmentSource!==(config.mode==='institutional'?'institutional-verified':'fixture'))return fail(409)
      // Reread the already-completed source after calculation. A simultaneous
      // expiry, withdrawal or different completion must never publish the quote.
      const latest=await config.readCompleted(refs),now=clock()
      if(!matchesCompletion(latest,query,now)||!same(latest,completion)||Date.parse(checkedAt)<Date.parse(latest.completedAt))return fail(409)
      const latestSource=await config.readQuoteSource(query,latest)
      if(!matchesSource(latestSource,query,config.mode)||!same(latestSource,source))return fail(409)
      const signedAt=clock()
      const expiresAt=new Date(Math.min(Date.parse(result.proof.expiresAt),Date.parse(latest.expiresAt))).toISOString()
      if(Date.parse(expiresAt)<=signedAt.getTime())return fail(409)
      const link=Object.fromEntries(keys.map(key=>[key,query[key]])) as Link
      const base={...link,quoteProofRef:'MFIN-Q-'+digestOpaque({purpose:'mfin-preexisting-quote-v1',caseRef,resultRef:query.resultRef,
        completionEvidenceDigest:query.completionEvidenceDigest,evidenceDigest:result.proof.evidenceDigest}).slice(0,32),quoteEvidenceDigest:result.proof.evidenceDigest,
        commercial:query.commercial,conditions:latest.conditions,verifiedAt:checkedAt,expiresAt}
      let proof:PreexistingQuoteProof
      if(result.status==='compatible'){
        if(!withinConditions(result.offer,query))return fail(409)
        proof={...base,status:'compatible-offer',offer:{...result.offer,expiresAt},reasonCode:null}
      }else{
        if(!result.proof.globalRejection&&(result.proof.evaluations.length!==result.proof.maximumInstallments||result.proof.evaluations.some(row=>row.status==='compatible')))return fail(409)
        proof={...base,status:'verified-no-compatible-offer',offer:null,reasonCode:'no-compatible-plan-under-confirmed-budget'}
      }
      const reply=signMfinDelivery(preexistingQuoteReceiptEndpoint,outgoing,{requestRef:query.requestRef,requestDigest:createHash('sha256').update(raw).digest('hex'),proof},signedAt)
      reply.headers.set('cache-control','private, no-store');reply.headers.set('x-content-type-options','nosniff');reply.headers.set('referrer-policy','no-referrer')
      return new Response(new Uint8Array(reply.body),{status:200,headers:reply.headers})
    }catch{return fail(409)}
  }
}
