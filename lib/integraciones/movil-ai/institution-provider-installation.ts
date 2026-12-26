import {createHash,createPublicKey,verify} from 'node:crypto'
import {readFileSync,realpathSync} from 'node:fs'
import {compileFunction} from 'node:vm'
import {isAbsolute} from 'node:path'
import type {InstitutionProviderPorts} from './institution-installed-bindings'
import type {InstitutionEnvironment} from './institutional-server-config'
import type {SqlPool} from './postgres-store'
import {accreditedContinuationRevision,currentApprovedDeploymentRevision,type OfficialCreditClientValidator} from './continuation-institutional-reader'
import {createInstitutionalProviderRegistry,installationSigningBytes,parseProviderPublicKeys} from './institutional-provider-registry'
import {isApprovedContinuationActDigest,REUSE_CONSENT_DIGEST} from './approved-financial-acts'
import {accreditedQuoteSourceRevision} from './individual-official-quote'
import type {OfficialIndividualQuoteEngine} from './individual-official-quote'

type Approval={source:InstitutionProviderPorts['source'];installation:InstitutionProviderPorts['installation'];officialValidatorArtifactSha256:string;officialIndividualQuoteArtifactSha256?:string;expiresAt:string;receiptKeysDigest:string}
const hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
const exact=(v:unknown,fields:string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===fields.length&&fields.every(f=>Object.hasOwn(v,f))
export function providerKeysFingerprint(keys:NonNullable<ReturnType<typeof parseProviderPublicKeys>>):string{
  const data=[...keys.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([id,key])=>[id,key.export({type:'spki',format:'der'}).toString('base64')]);return createHash('sha256').update(JSON.stringify(data)).digest('hex')
}
function key(v:string|undefined):Uint8Array|null{if(!v||!/^[A-Za-z0-9_-]{43}$/.test(v))return null;const b=Buffer.from(v,'base64url');return b.byteLength===32&&b.toString('base64url')===v&&!b.every(n=>n===0)?b:null}
/** Load only the approved immutable official validator artifact. The installer builds it from the accredited source export. */
function validator(path:string|undefined,digest:string):OfficialCreditClientValidator|null{
  if(!path||!isAbsolute(path)||!path.endsWith('.cjs')||!hex(digest))return null
  const resolved=realpathSync(path),source=readFileSync(resolved);if(source.byteLength>2_000_000||createHash('sha256').update(source).digest('hex')!==digest)return null
  // Execute the hash-verified standalone bytes, with no require/loader or second filesystem read.
  const module:{exports:{validateCreditClientForm?:OfficialCreditClientValidator}}={exports:{}}
  compileFunction(source.toString('utf8'),['exports','module'],{filename:'accredited-credit-client-validation.cjs'})(module.exports,module)
  return typeof module.exports.validateCreditClientForm==='function'?module.exports.validateCreditClientForm:null
}
const quoteMethods=['resolveCreditEquipmentPlatform','resolveRequiredInitialPaymentByPlatform','resolveEffectiveDataCreditoFinancingLimit',
  'resolveDataCreditoOfferFinancingTerms','parseDataCreditoPolicyFinancialSettings','hasCurrentCreditOriginationTerms','resolveCreditPolicyFinancialSettings',
  'getDefaultFirstPaymentDate','validateIphoneInstallmentLimit','calculateFrenchAmortization'] as const satisfies readonly (keyof OfficialIndividualQuoteEngine)[]
/** The independent approval signs the exact standalone engine artifact hash and the production revision. */
function officialIndividualEngine(path:string|undefined,digest:string|undefined):OfficialIndividualQuoteEngine|null{
  if(!path||!isAbsolute(path)||!path.endsWith('.cjs')||!hex(digest))return null
  try{
    const source=readFileSync(realpathSync(path));if(source.byteLength>2_000_000||createHash('sha256').update(source).digest('hex')!==digest)return null
    const module:{exports:{sourceRevision?:string;engine?:OfficialIndividualQuoteEngine}}={exports:{}}
    compileFunction(source.toString('utf8'),['exports','module'],{filename:'accredited-individual-quote.cjs'})(module.exports,module)
    return module.exports.sourceRevision===accreditedQuoteSourceRevision&&module.exports.engine&&quoteMethods.every(method=>typeof module.exports.engine?.[method]==='function')?module.exports.engine:null
  }catch{return null}
}
/** Default installed provider reader. Receipt issuer is external to this candidate; no issuer private key or customer data in env. */
export function installedInstitutionProviderPorts(config:{environment:InstitutionEnvironment;pool:SqlPool;clock:()=>Date;mode:'institutional'|'fixture';continuationKey:{id:string;fingerprint:string}|null}):InstitutionProviderPorts|null{
  try{
    const env=config.environment,source=config.mode==='institutional'?'institutional-verified':'fixture',keys=parseProviderPublicKeys(env.FINSER_MFIN_PROVIDER_RECEIPT_PUBLIC_KEYS_JSON),sealKey=key(env.FINSER_MFIN_PROVIDER_RECEIPT_SEAL_KEY)
    const pem=env.FINSER_MFIN_INSTALL_APPROVER_PUBLIC_KEY_PEM,raw=env.FINSER_MFIN_INSTALL_APPROVAL_JSON;if(!keys||!sealKey||!pem||!raw||raw.length>12000)return null
    const approver=createPublicKey(pem);if(approver.asymmetricKeyType!=='ed25519'||[...keys.values()].some(v=>v.export({type:'spki',format:'der'}).equals(approver.export({type:'spki',format:'der'}))))return null
    const value:unknown=JSON.parse(raw);if(!exact(value,['payload','signature'])||typeof value.signature!=='string'||!/^[A-Za-z0-9_-]{86}$/.test(value.signature)||!verify(null,installationSigningBytes(value.payload),approver,Buffer.from(value.signature,'base64url')))return null
    const payload=value.payload as Approval,a=payload?.installation;if(!payload||payload.source!==source||!payload.expiresAt||!Number.isFinite(Date.parse(payload.expiresAt))||Date.parse(payload.expiresAt)<=config.clock().getTime()||payload.receiptKeysDigest!==providerKeysFingerprint(keys)||a?.accreditedSourceRevision!==accreditedContinuationRevision||!isApprovedContinuationActDigest(a.authorizationActDigest)||(a.authorizationActDigest===REUSE_CONSENT_DIGEST?(!/^[a-f0-9]{40}$/.test(env.RAILWAY_GIT_COMMIT_SHA??'')||env.FINSER_MFIN_APPROVED_DEPLOYMENT_REVISION!==env.RAILWAY_GIT_COMMIT_SHA||a.deploymentRevision!==env.RAILWAY_GIT_COMMIT_SHA):a.deploymentRevision!==currentApprovedDeploymentRevision)||!hex(payload.officialValidatorArtifactSha256))return null
    const official=validator(env.FINSER_MFIN_OFFICIAL_VALIDATOR_ARTIFACT_PATH,payload.officialValidatorArtifactSha256);if(!official)return null
    if(!config.continuationKey||!hex(config.continuationKey.fingerprint))return null
    const registry=createInstitutionalProviderRegistry({pool:config.pool,source,publicKeys:keys,sealKey,clock:config.clock,continuationKey:config.continuationKey,approvedConsentActDigest:a.authorizationActDigest,isApproved:()=>Date.parse(payload.expiresAt)>config.clock().getTime()})
    const quote=env.FINSER_MFIN_PREEXISTING_QUOTE_ENABLED==='true'&&a.officialCotizadorApproved===true?
      officialIndividualEngine(env.FINSER_MFIN_OFFICIAL_INDIVIDUAL_QUOTE_ARTIFACT_PATH,payload.officialIndividualQuoteArtifactSha256):null
    return {source,installation:a,institutional:registry.institutional,preexisting:registry.preexisting,continuation:registry.continuation,validator:{revision:accreditedContinuationRevision,validateCreditClientForm:official},authenticateContinuationOperator:registry.authenticateContinuationOperator,authenticateHolder:registry.authenticateHolder,verifyOfficialIndividualPlan:registry.verifyOfficialIndividualPlan,
      ...(quote?{preexistingQuote:{accreditedSourceRevision:accreditedQuoteSourceRevision,engine:quote,readQuoteSource:registry.readPreexistingQuoteSource}}:{})}
  }catch{return null}
}
