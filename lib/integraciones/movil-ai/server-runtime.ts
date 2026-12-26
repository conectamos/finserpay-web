import {createFinserCaptureService,type CaptureKeyring} from './capture-service'
import {createCaptureHttpHandlers} from './capture-http'
import {createFinserCaptureInternalHandler} from './internal-http'
import {createPostgresCaptureStore,type SqlPool} from './postgres-store'
import {createInstitutionalAuthority,internalEndpoints,type InstitutionalDirectory,type AssessmentReader,type ResolveSigningKey} from './institutional-authority'
import {createPostgresCallbackStore,createPostgresNonceRegistry} from './callback-store'
import {createCallbackSender,createSignedCaptureDelivery,type SignedTransport,type SigningKeyProvider,type CallbackPollStatus} from './signed-transport'
import {createIndividualProofHandler,type IndividualProofRequest} from './individual-proof-http'
import {createContinuationService,type ContinuationAuthority,type ContinuationDelivery} from './continuation-service'
import {createPostgresContinuationStore} from './continuation-postgres-store'
import {createContinuationHttpHandlers,createContinuationIssueHandler} from './continuation-http'
import type {RiskResult} from './capture-service'
import {createPostgresCasePollStore} from './callback-poll-store'
import {createCasePollHandler} from './callback-poll-http'
import {createPreexistingReturnHandler} from './preexisting-return-http'
import {createPreexistingQuoteHandler} from './preexisting-quote-http'
import {accreditedQuoteSourceRevision} from './individual-official-quote'
import {isApprovedContinuationActDigest,RISK_CONSENT_DIGEST,REUSE_CONSENT_DIGEST} from './approved-financial-acts'

if(typeof window!=='undefined')throw Error('MFIN capture runtime is server-only')

export interface InstitutionBindings {
  pool:SqlPool;keyring:CaptureKeyring;directory:InstitutionalDirectory;assessments:AssessmentReader;
  approvedContinuationActDigest?:string;
  resolveIncomingKey:ResolveSigningKey;signingKey:SigningKeyProvider;referenceSecret:Uint8Array;transport:SignedTransport;
  individualProof?:{authorizeCase:(request:IndividualProofRequest)=>Promise<boolean>;readPublishedResult:(caseRef:string,resultRef:string)=>Promise<RiskResult|null>;
    verifyPublishedPlan:(request:IndividualProofRequest,result:RiskResult)=>Promise<{validUntil:string}|null>};
  continuation?:{authority:ContinuationAuthority;delivery:ContinuationDelivery;authenticateHolder:Parameters<typeof createContinuationHttpHandlers>[0]['authenticateHolder'];
    authenticateOperator:Parameters<typeof createContinuationIssueHandler>[0]['authenticateOperator']};
  preexistingReturn?:{readCompleted:Parameters<typeof createPreexistingReturnHandler>[0]['readCompleted']};
  preexistingQuote?:{accreditedSourceRevision:string;readQuoteSource:Parameters<typeof createPreexistingQuoteHandler>[0]['readQuoteSource'];engine:Parameters<typeof createPreexistingQuoteHandler>[0]['engine']};
  approvals:{capture:boolean;privacyAndRetention:boolean;institutionalAuthentication:boolean;linkDelivery:boolean;verifiedAssessmentResults:boolean;callbackDelivery:boolean;individualProof?:boolean;continuation?:boolean;callbackPolling?:boolean;preexistingQuote?:boolean}
}
export type RuntimeConfiguration={enabled?:boolean;resultsEnabled?:boolean;callbacksEnabled?:boolean;pollingEnabled?:boolean;proofEnabled?:boolean;continuationEnabled?:boolean;preexistingReturnEnabled?:boolean;preexistingQuoteEnabled?:boolean;mode?:'institutional'|'fixture';finserOrigin?:string;conectamosOrigin?:string;movilOrigin?:string;bindings?:InstitutionBindings|null;clock?:()=>Date}
function disabled(){return Response.json({status:'unavailable'},{status:404,headers:{'cache-control':'private, no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff'}})}
function disabledRuntime(){return {enabled:false as const,formGET:async(_request:Request)=>disabled(),formPOST:async(_request:Request)=>disabled(),consentPOST:async(_request:Request)=>disabled(),resultPOST:async(_request:Request)=>disabled(),individualProofPOST:async(_request:Request)=>disabled(),preexistingReturnPOST:async(_request:Request)=>disabled(),preexistingQuotePOST:async(_request:Request)=>disabled(),continuationGET:async(_request:Request)=>disabled(),continuationPOST:async(_request:Request)=>disabled(),continuationIssuePOST:async(_request:Request)=>disabled(),outboxPullPOST:async(_request:Request)=>disabled(),pollCallbacks:async(_allyId:number):Promise<CallbackPollStatus>=>'disabled'}}
function origin(value:string|undefined):string|null{try{if(!value)return null;const url=new URL(value);return url.protocol==='https:'&&url.pathname==='/'&&!url.username&&!url.password&&!url.search&&!url.hash?url.origin:null}catch{return null}}
function distinct(a:Uint8Array,b:Uint8Array){return !Buffer.from(a).equals(Buffer.from(b))}

/** Candidate server composition. With no flags, institutional wiring, keys or approvals, every endpoint is disabled. */
export function createFinserCaptureRuntime(config:RuntimeConfiguration={}){
  const bindings=config.bindings,mode=config.mode??'institutional',finserOrigin=origin(config.finserOrigin),conectamosOrigin=origin(config.conectamosOrigin),movilOrigin=origin(config.movilOrigin)
  const pullOnly=config.pollingEnabled===true&&config.callbacksEnabled!==true
  if(config.enabled!==true||!bindings||!finserOrigin||!conectamosOrigin||!movilOrigin&&!pullOnly||
    bindings.approvals.capture!==true||bindings.approvals.privacyAndRetention!==true||bindings.approvals.institutionalAuthentication!==true||bindings.approvals.linkDelivery!==true)return disabledRuntime()
  if(config.callbacksEnabled===true&&config.pollingEnabled===true)return disabledRuntime()
  const continuationActDigest=bindings.approvedContinuationActDigest??RISK_CONSENT_DIGEST
  if(!isApprovedContinuationActDigest(continuationActDigest))return disabledRuntime()
  const reuseOnly=continuationActDigest===REUSE_CONSENT_DIGEST
  if(mode==='institutional'&&(finserOrigin!=='https://finserpay.com'||conectamosOrigin!=='https://conectamos.app')||mode==='fixture'&&![finserOrigin,conectamosOrigin,...(movilOrigin?[movilOrigin]:[])].every(value=>new URL(value).hostname.endsWith('.invalid')))return disabledRuntime()
  try{
    const active=bindings.keyring.activeKey(),link=bindings.signingKey('finser-link-to-conectamos'),callback=bindings.signingKey('finser-form-result-to-movil')
    if(!/^[A-Za-z0-9._-]{1,32}$/.test(active.id)||active.key.byteLength!==32||bindings.referenceSecret.byteLength!==32||!link||!/^[A-Za-z0-9_-]{1,64}$/.test(link.id)||link.secret.byteLength!==32||!distinct(active.key,bindings.referenceSecret)||!distinct(link.secret,bindings.referenceSecret)||!distinct(link.secret,active.key)||callback&&(callback.secret.byteLength!==32||!/^[A-Za-z0-9_-]{1,64}$/.test(callback.id)||!distinct(callback.secret,link.secret)||!distinct(callback.secret,active.key)||!distinct(callback.secret,bindings.referenceSecret)))return disabledRuntime()
    const resultsEnabled=config.resultsEnabled===true&&bindings.approvals.verifiedAssessmentResults===true
    const callbacksEnabled=config.callbacksEnabled===true&&bindings.approvals.callbackDelivery===true&&!!callback
    const nonceRegistry=createPostgresNonceRegistry(bindings.pool),store=createPostgresCaptureStore(bindings.pool)
    const institution=createInstitutionalAuthority({directory:bindings.directory,assessments:bindings.assessments,nonceRegistry,resolveKey:bindings.resolveIncomingKey,referenceSecret:bindings.referenceSecret,mode,clock:config.clock})
    const delivery=createSignedCaptureDelivery({enabled:true,conectamosOrigin,finserOrigin,signingKey:bindings.signingKey,transport:bindings.transport,clock:config.clock})
    const service=createFinserCaptureService({store,authority:institution.authority,delivery,keyring:bindings.keyring,origin:finserOrigin,clock:config.clock})
    const form=createCaptureHttpHandlers(service,{origin:finserOrigin,enabled:true})
    const internal=createFinserCaptureInternalHandler({enabled:true,origin:finserOrigin,service,authenticate:institution.authenticate})
    const callbacks=movilOrigin?createCallbackSender({enabled:callbacksEnabled,movilOrigin,store:createPostgresCallbackStore(bindings.pool),signingKey:bindings.signingKey,transport:bindings.transport,authorize:institution.authorizeCallback,clock:config.clock}):null
    const proof=config.proofEnabled===true&&resultsEnabled&&bindings.approvals.individualProof===true&&bindings.individualProof?createIndividualProofHandler({enabled:true,origin:finserOrigin,
      resolveKey:id=>bindings.resolveIncomingKey('movil-individual-proof-to-finser',id),responseKey:()=>bindings.signingKey('finser-individual-proof-to-movil'),...bindings.individualProof,now:config.clock}):null
    const preexisting=config.preexistingReturnEnabled===true&&config.proofEnabled===true&&config.continuationEnabled===true&&bindings.approvals.verifiedAssessmentResults===true&&bindings.approvals.individualProof===true&&bindings.approvals.continuation===true&&bindings.preexistingReturn?createPreexistingReturnHandler({enabled:true,origin:finserOrigin,
      resolveKey:id=>bindings.resolveIncomingKey('movil-individual-proof-to-finser',id),responseKey:()=>bindings.signingKey('finser-individual-proof-to-movil'),...bindings.preexistingReturn,now:config.clock}):null
    const quote=config.preexistingQuoteEnabled===true&&preexisting&&bindings.preexistingReturn&&bindings.preexistingQuote&&bindings.approvals.preexistingQuote===true&&
      bindings.preexistingQuote.accreditedSourceRevision===accreditedQuoteSourceRevision?createPreexistingQuoteHandler({enabled:true,origin:finserOrigin,mode,
      resolveKey:id=>bindings.resolveIncomingKey('movil-individual-proof-to-finser',id),responseKey:()=>bindings.signingKey('finser-individual-proof-to-movil'),
      readCompleted:bindings.preexistingReturn.readCompleted,readQuoteSource:bindings.preexistingQuote.readQuoteSource,engine:bindings.preexistingQuote.engine,now:config.clock}):null
    const continuationService=config.continuationEnabled===true&&bindings.approvals.continuation===true&&bindings.continuation?createContinuationService({enabled:true,origin:finserOrigin,
      approvedActDigest:continuationActDigest,store:createPostgresContinuationStore(bindings.pool),
      authority:bindings.continuation.authority,delivery:bindings.continuation.delivery,clock:config.clock}):null
    const continued=continuationService&&bindings.continuation?createContinuationHttpHandlers({enabled:true,origin:finserOrigin,service:continuationService,authenticateHolder:bindings.continuation.authenticateHolder}):null
    const issue=continuationService&&bindings.continuation?createContinuationIssueHandler({enabled:true,origin:finserOrigin,service:continuationService,authenticateOperator:bindings.continuation.authenticateOperator,
      responseKey:()=>bindings.signingKey('finser-continuation-receipt-to-movil'),now:config.clock}):null
    const pull=config.pollingEnabled===true&&bindings.approvals.callbackPolling===true?createCasePollHandler({enabled:true,origin:finserOrigin,
      store:createPostgresCasePollStore(bindings.pool),resolveKey:id=>bindings.resolveIncomingKey('movil-outbox-poll-to-finser',id),
      responseKey:()=>bindings.signingKey('finser-outbox-poll-to-movil'),callbackSigningKey:()=>bindings.signingKey('finser-form-result-to-movil'),
      authorize:async(caseRef,consentRef)=>{const entry=await bindings.directory.lookupCase(caseRef)
        return entry&&await institution.authorizeCallback(entry.scope.allyId,{caseRef,consentRef})?{allyId:entry.scope.allyId,caseRef,consentRef}:null},now:config.clock}):null
    return {enabled:true as const,formGET:reuseOnly?async(_request:Request)=>disabled():form.GET,formPOST:reuseOnly?async(_request:Request)=>disabled():form.POST,consentPOST:(request:Request)=>!reuseOnly&&new URL(request.url).pathname===internalEndpoints.consent.path?internal(request):Promise.resolve(disabled()),resultPOST:(request:Request)=>!reuseOnly&&resultsEnabled&&new URL(request.url).pathname===internalEndpoints.result.path?internal(request):Promise.resolve(disabled()),individualProofPOST:(!reuseOnly?proof:null)??(async(_request:Request)=>disabled()),preexistingReturnPOST:preexisting??(async(_request:Request)=>disabled()),preexistingQuotePOST:quote??(async(_request:Request)=>disabled()),continuationGET:continued?.GET??(async(_request:Request)=>disabled()),continuationPOST:continued?.POST??(async(_request:Request)=>disabled()),continuationIssuePOST:issue??(async(_request:Request)=>disabled()),outboxPullPOST:pull??(async(_request:Request)=>disabled()),pollCallbacks:callbacks?.pollOnce??(async(_allyId:number):Promise<CallbackPollStatus>=>'disabled')}
  }catch{return disabledRuntime()}
}
