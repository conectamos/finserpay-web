import type {InstitutionBindings} from './server-runtime'
import {digestOpaque,type RiskResult} from './capture-service'
import {isApprovedContinuationActDigest,REUSE_CONSENT_DIGEST} from './approved-financial-acts'
import {createPostgresInstitutionalReaders,type TrustedInstitutionalProofs,type ExistingAssessmentRequest} from './institutional-reader'
import {createInstitutionalContinuationAuthority,accreditedContinuationRevision,currentApprovedDeploymentRevision,type TrustedContinuationProofs,type OfficialCreditClientValidator} from './continuation-institutional-reader'
import {accreditedQuoteSourceRevision} from './individual-official-quote'
import {createInstitutionScopedPool,parseInstitutionServerConfiguration,type InstitutionEnvironment,type InstitutionPoolFactory} from './institutional-server-config'
import {installedInstitutionProviderPorts} from './institution-provider-installation'
import {createPinnedHttpsTransport,createSignedContinuationDelivery} from './signed-transport'
import {verifyMfinDelivery,type MfinEndpoint} from './authenticated-envelope'
import {createPostgresNonceRegistry} from './callback-store'
import type {IndividualProofRequest} from './individual-proof-http'
import type {ContinuationRequest} from './continuation-service'
import {createPreexistingInstitutionalReader,type PreexistingProofReader,type PreexistingContinuationReturn} from './preexisting-institutional-reader'
import type {OfficialIndividualQuoteEngine} from './individual-official-quote'
import type {PreexistingQuoteRequest,TrustedPreexistingQuoteSource} from './preexisting-quote-http'

if(typeof window!=='undefined')throw Error('MFIN institutional binding is server-only')
type Source='institutional-verified'|'fixture'
export type ApprovedProof={source:Source;caseRef:string;resultRef:string;requestDigest:string;resultEvidenceDigest:string;configurationDigest:string;receiptDigest:string;decision:'exact-offer'|'no-compatible-plan';validUntil:string}
export type OperatorAuthentication={caseRef:string;draftRef:string;requestRef:string;continuationRef:string;keyId:string;nonce:string;signedDigest:string}
export interface InstitutionProviderPorts {
  source:Source
  installation:{accreditedSourceRevision:string;deploymentRevision:string;draftStorageCompatibilityVerified:true;authorizationActDigest:string;approvalDigest:string;artifactVerified:true;privacyAndRetention:true;institutionalOperatorVerified:true;protectedHolderVerified:true;officialDraftWriteApproved:true;officialCotizadorApproved:true;linkDeliveryApproved:true;callbackDeliveryApproved:true}
  institutional:TrustedInstitutionalProofs
  preexisting:PreexistingProofReader
  continuation:TrustedContinuationProofs
  validator:{revision:string;validateCreditClientForm:OfficialCreditClientValidator}
  /** Resolve a dedicated registered service principal bound to the exact actor/draft after signature verification. */
  authenticateContinuationOperator(input:OperatorAuthentication):Promise<unknown|null>
  /** Resolve FINSER's independently verified holder authority; do not trust an incoming token as identity. */
  authenticateHolder(request:Request):Promise<unknown|null>
  /** Read official individual-quote proof, including an independently evaluated absence of compatible offer. Never query the bureau. */
  verifyOfficialIndividualPlan(request:IndividualProofRequest,result:RiskResult):Promise<ApprovedProof|null>
  preexistingQuote?:{accreditedSourceRevision:string;engine:OfficialIndividualQuoteEngine;
    readQuoteSource:(request:PreexistingQuoteRequest,completion:PreexistingContinuationReturn)=>Promise<TrustedPreexistingQuoteSource|null>}
}
export type InstalledInstitutionBindings=InstitutionBindings&{registration:{recordAuthority:(caseRef:string)=>Promise<'recorded'|'already-recorded'|null>;linkExistingAssessment:(request:ExistingAssessmentRequest)=>Promise<'recorded'|'already-recorded'|null>;readLinkedResult:(request:ExistingAssessmentRequest)=>Promise<RiskResult|null>;registerDraft:(request:ContinuationRequest,principal:unknown)=>Promise<'recorded'|'already-recorded'|null>;readPreexistingReturn:(request:{caseRef:string;draftRef:string;continuationRef:string;consentRef:string})=>Promise<PreexistingContinuationReturn|null>}}
const continuationEndpoint={channel:'movil-continuation-to-finser',path:'/api/mfin/internal/continuation'} as const satisfies MfinEndpoint
const hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
const date=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v
const same=(a:unknown,b:unknown)=>digestOpaque(a)===digestOpaque(b)
function accredited(ports:InstitutionProviderPorts|null,source:Source,revision:string|undefined,deployment:string|undefined,runtimeRevision:string|undefined):ports is InstitutionProviderPorts{
  const a=ports?.installation;return !!ports&&ports.source===source&&ports.institutional?.source===source&&ports.continuation?.source===source&&!!ports.preexisting&&revision===accreditedContinuationRevision&&(a?.authorizationActDigest===REUSE_CONSENT_DIGEST?(/^[a-f0-9]{40}$/.test(runtimeRevision??'')&&deployment===runtimeRevision):deployment===currentApprovedDeploymentRevision)&&a?.accreditedSourceRevision===accreditedContinuationRevision&&a.deploymentRevision===deployment&&a.draftStorageCompatibilityVerified===true&&isApprovedContinuationActDigest(a.authorizationActDigest)&&hex(a.approvalDigest)&&a.artifactVerified===true&&a.privacyAndRetention===true&&a.institutionalOperatorVerified===true&&a.protectedHolderVerified===true&&a.officialDraftWriteApproved===true&&a.officialCotizadorApproved===true&&a.linkDeliveryApproved===true&&a.callbackDeliveryApproved===true&&ports.validator?.revision===accreditedContinuationRevision&&[ports.institutional.resolveCase,ports.institutional.resolveReview,ports.preexisting.resolvePreexistingReview,ports.preexisting.resolveDraftForRead,ports.continuation.resolveOperator,ports.continuation.resolveHolder,ports.continuation.validateOfficialContext,ports.validator.validateCreditClientForm,ports.authenticateContinuationOperator,ports.authenticateHolder,ports.verifyOfficialIndividualPlan].every(method=>typeof method==='function')
}
async function rawBody(request:Request):Promise<Uint8Array|null>{
  if(!request.body||request.headers.get('content-type')!=='application/json')return null
  const reader=request.body.getReader(),chunks:Uint8Array[]=[];let length=0
  try{while(true){const chunk=await reader.read();if(chunk.done)break;length+=chunk.value.byteLength;if(length>8192)return null;chunks.push(chunk.value)}return Buffer.concat(chunks)}finally{await reader.cancel().catch(()=>{})}
}

/** Synchronous composition only. No pool checkout, provider invocation or outbound request during construction. */
export function institutionInstalledBindings(options:{environment?:InstitutionEnvironment;mode?:'institutional'|'fixture';providerPorts?:InstitutionProviderPorts|null;poolFactory?:InstitutionPoolFactory;fetcher?:typeof fetch;clock?:()=>Date}={}):InstalledInstitutionBindings|null{
  const env=options.environment??process.env,mode=options.mode??'institutional',source=mode==='institutional'?'institutional-verified':'fixture',clock=options.clock??(()=>new Date())
  try{
    if(mode==='institutional'&&options.environment===undefined&&env.FINSER_MFIN_INSTITUTION_BINDINGS_ENABLED!=='true')return null
    const config=parseInstitutionServerConfiguration(env,mode);if(!config)return null
    if(mode==='institutional'&&options.providerPorts!==undefined)return null
    const pool=createInstitutionScopedPool(config.runtime,'finser_movil_capture_runtime',options.poolFactory),writerPool=createInstitutionScopedPool(config.writer,'finser_movil_institutional_writer',options.poolFactory)
    const ports=options.providerPorts===undefined?installedInstitutionProviderPorts({environment:env,pool,clock,mode,continuationKey:config.incomingKeyIdentity('movil-continuation-to-finser')}):options.providerPorts
    if(!accredited(ports,source,config.installedRevision,config.deploymentRevision,env.RAILWAY_GIT_COMMIT_SHA))return null
    const readers=createPostgresInstitutionalReaders({enabled:true,mode,pool,writerPool,writerReferenceSecret:config.referenceSecret,authority:ports.institutional,clock})
    const origins={ 'finser-link-to-conectamos':config.conectamosOrigin,'finser-continuation-to-conectamos':config.conectamosOrigin,...(config.movilOrigin?{'finser-form-result-to-movil':config.movilOrigin}:{}) }
    const transport=createPinnedHttpsTransport({enabled:true,origins,fetcher:options.fetcher??fetch})
    const readPublished=(input:{caseRef:string;resultRef:string})=>readers.readPublishedIndividualResult(input,config.referenceSecret)
    const preexisting=createPreexistingInstitutionalReader({enabled:true,mode,pool,writerPool,directory:readers.directory,proofs:ports.preexisting,referenceSecret:config.referenceSecret,clock})
    const quote=ports.preexistingQuote?.accreditedSourceRevision===accreditedQuoteSourceRevision&&typeof ports.preexistingQuote.readQuoteSource==='function'?ports.preexistingQuote:null
    const continuation=createInstitutionalContinuationAuthority({enabled:true,mode,pool,writerPool,directory:readers.directory,assessments:readers.assessments,readPublished,preexisting,proofs:ports.continuation,validator:ports.validator,installedSourceRevision:config.installedRevision,deploymentRevision:config.deploymentRevision,approvedReuseDeploymentRevision:ports.installation.authorizationActDigest===REUSE_CONSENT_DIGEST?env.RAILWAY_GIT_COMMIT_SHA:undefined,approvals:{verifiedDeploymentArtifact:true,draftStorageCompatibility:true,institutionalOperatorIdentity:true,protectedHolderVerification:true,privacyAndReferenceHandling:true,officialDraftWrite:true},clock})
    const nonces=createPostgresNonceRegistry(pool)
    async function authorizeCase(request:IndividualProofRequest):Promise<boolean>{
      try{const b=await readers.directory.lookupCase(request.caseRef);if(!b||b.source!==source||b.consent.decision!=='granted'||Date.parse(b.validUntil)<=clock().getTime())return false
        const expected={deviceReference:b.commercial.deviceReference,initial:b.commercial.initial,...(b.commercial.perPaymentLimit===undefined?{}:{perPaymentLimit:b.commercial.perPaymentLimit}),paymentFrequency:b.commercial.paymentFrequency};return same(request.commercial,expected)
      }catch{return false}
    }
    async function verifyPublishedPlan(request:IndividualProofRequest,result:RiskResult):Promise<{validUntil:string}|null>{
      try{if(!await authorizeCase(request))return null;const current=await readPublished({caseRef:request.caseRef,resultRef:request.resultRef});if(!current||!same(current,result)||result.status!=='eligible'||!result.conditions||!result.expiresAt||!same(request.offer,result.offer)||!same(request.conditions,result.conditions))return null
        const proof=await ports!.verifyOfficialIndividualPlan(request,result),decision=request.kind==='offer'&&request.offer?'exact-offer':request.kind==='conditions'&&!request.offer?'no-compatible-plan':null
        if(!proof||!decision||proof.source!==source||proof.caseRef!==request.caseRef||proof.resultRef!==request.resultRef||proof.requestDigest!==digestOpaque(request)||proof.resultEvidenceDigest!==result.evidenceDigest||proof.configurationDigest!==result.conditions.configurationDigest||!hex(proof.receiptDigest)||proof.decision!==decision||!date(proof.validUntil)||Date.parse(proof.validUntil)<=clock().getTime())return null
        return {validUntil:new Date(Math.min(Date.parse(proof.validUntil),Date.parse(result.expiresAt))).toISOString()}
      }catch{return null}
    }
    const continuationDelivery=createSignedContinuationDelivery({enabled:true,conectamosOrigin:config.conectamosOrigin,finserOrigin:config.finserOrigin,signingKey:config.signingKey,transport,clock})
    const bindings:InstalledInstitutionBindings={approvedContinuationActDigest:ports.installation.authorizationActDigest,pool,keyring:config.keyring,directory:readers.directory,assessments:readers.assessments,resolveIncomingKey:config.resolveIncomingKey,signingKey:config.signingKey,referenceSecret:config.referenceSecret,transport,
      approvals:{capture:true,privacyAndRetention:true,institutionalAuthentication:true,linkDelivery:true,verifiedAssessmentResults:true,callbackDelivery:true,individualProof:true,continuation:true,callbackPolling:true,preexistingQuote:!!quote},
      individualProof:{authorizeCase,readPublishedResult:(caseRef,resultRef)=>readPublished({caseRef,resultRef}),verifyPublishedPlan},
      preexistingReturn:{readCompleted:preexisting.readPreexistingReturn},
      ...(quote?{preexistingQuote:quote}:{}),
      continuation:{authority:continuation.authority,delivery:continuationDelivery,authenticateHolder:async request=>{try{return await ports!.authenticateHolder(request)}catch{return null}},authenticateOperator:async({request,payload})=>{
        try{const raw=await rawBody(request);if(!raw)return null
          const signed=verifyMfinDelivery(continuationEndpoint,{method:'POST',path:continuationEndpoint.path,headers:request.headers,body:raw},config.resolveIncomingKey,value=>same(value,payload)?payload:null,clock());if(!signed)return null
          const keyId=request.headers.get('x-mfin-key-id')??'',principal=await ports!.authenticateContinuationOperator({...signed.payload,keyId,nonce:signed.nonce,signedDigest:signed.payloadDigest});if(!principal)return null
          // A real registered source receipt can precede this lane's local immutable authority record. No capture events are created.
          if(!await readers.bindCase(payload.caseRef))return null
          const b=await readers.directory.lookupCase(payload.caseRef);if(!b||b.source!==source||b.consent.decision!=='granted')return null
          const claim=await nonces.claim({allyId:b.scope.allyId,channel:continuationEndpoint.channel,keyId,nonce:signed.nonce,payloadDigest:signed.payloadDigest,expiresAt:new Date(Date.parse(signed.timestamp)+300_000).toISOString()});if(claim==='conflict')return null
          const registered=await continuation.registerDraft(signed.payload,principal);return registered?principal:null
        }catch{return null}
      }},registration:{recordAuthority:readers.bindCase,linkExistingAssessment:readers.linkAssessment,readLinkedResult:request=>readers.readLinkedResult(request,config.referenceSecret),registerDraft:continuation.registerDraft,readPreexistingReturn:preexisting.readPreexistingReturn}
    }
    return bindings
  }catch{return null}
}
