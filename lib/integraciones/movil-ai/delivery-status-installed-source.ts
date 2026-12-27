import {X509Certificate} from 'node:crypto'
import {Pool} from 'pg'
import {getAucoEvidenceForDraft,getAucoEvidenceForCredit,type AucoEvidence} from '@/lib/auco/evidence'
import {verifiedAucoContract} from '@/lib/auco/credit-close'
import {readCreditImeiConfirmation} from '@/lib/credit-imei-confirmation'
import {sanitizeIphoneDeliveryEvidenceDataUrl} from '@/lib/iphone-delivery-evidence'
import {readIphoneEnrollmentReviewForDelivery} from '@/lib/iphone-enrollment-storage'
import {providerSubject,openVerifiedProviderReceipt,parseProviderPublicKeys,type ProviderReceiptKind} from './institutional-provider-registry'
import {digestOpaque} from './capture-service'
import {REUSE_CONSENT_VERSION,REUSE_CONSENT_DIGEST} from './approved-financial-acts'
import {acceptedDeliveryPlanDigest,createReadOnlyOfficialDeliverySource,type ApprovedDeliveryRead} from './delivery-status-source'
import {createCanonicalDeliveryProofReader} from './delivery-status-canonical-reader'
import {createOfficialDeliveryCanonicalPorts} from './delivery-status-official-ports'
import {createDeliveryReadBoundaryPool} from './delivery-status-read-pool'
import {createDeliveryStatusRoute} from './delivery-status-route'
import {validDeliveryBinding} from './delivery-status'

const login='finser_mfin_delivery_reader_login'
const invalid=()=>Error('Lectura oficial de entrega no disponible.')
const exact=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k))
function secret(v:unknown){
  if(typeof v!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(v))throw invalid()
  const b=Buffer.from(v,'base64url');if(b.length!==32||b.toString('base64url')!==v||b.every(x=>x===0))throw invalid();return b
}
function databaseConfig(env:NodeJS.ProcessEnv,now:Date){
  const url=new URL(env.FINSER_MFIN_DELIVERY_STATUS_DATABASE_URL??'')
  if(!['postgres:','postgresql:'].includes(url.protocol)||decodeURIComponent(url.username)!==login||!/^[A-Za-z0-9_-]{43}$/.test(decodeURIComponent(url.password))||
    !/^[a-z0-9.-]+\.railway\.internal$/i.test(url.hostname)||!/^\/[A-Za-z0-9_-]{1,80}$/.test(url.pathname)||url.hash||url.search)throw invalid()
  const pem=env.FINSER_MFIN_PG_CA_PEM??'',expected=(env.FINSER_MFIN_EXPECTED_PG_CA_SHA256??'').replaceAll(':','').toLowerCase()
  if(!/^[a-f0-9]{64}$/.test(expected)||pem.length>65_536||!/^-----BEGIN CERTIFICATE-----[\r\n]+[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----$/.test(pem.trim()))throw invalid()
  const root=new X509Certificate(pem)
  if(root.fingerprint256.replaceAll(':','').toLowerCase()!==expected||!root.ca||root.subject!==root.issuer||!root.verify(root.publicKey)||now.getTime()<Date.parse(root.validFrom)||now.getTime()>=Date.parse(root.validTo))throw invalid()
  return {connectionString:url.toString(),ssl:{rejectUnauthorized:true,ca:root.toString()},max:2,connectionTimeoutMillis:5_000,idleTimeoutMillis:30_000,statement_timeout:20_000}
}
function approval(env:NodeJS.ProcessEnv):ApprovedDeliveryRead{
  const raw:unknown=JSON.parse(env.FINSER_MFIN_DELIVERY_STATUS_APPROVAL_JSON??'null'),binding:unknown=JSON.parse(env.FINSER_MFIN_DELIVERY_STATUS_BINDING_JSON??'null')
  if(!exact(raw,['binding','acceptedPlan','previousImeiBinding','sourceProofDigest','maximumExpiry'])||!validDeliveryBinding(raw.binding)||!validDeliveryBinding(binding)||digestOpaque(binding)!==digestOpaque(raw.binding)||
    !exact(raw.acceptedPlan,['device','price','initial','installments','paymentPerInstallment','acceptedAt','quoteObservedAt'])||acceptedDeliveryPlanDigest(raw.acceptedPlan as unknown as ApprovedDeliveryRead['plan'])!==binding.planDigest||
    !exact(raw.previousImeiBinding,['caseRef','scopeRef','actorRef','referralRef','consentRef','consentEventRef','archiveRef','authorizationDigest','archiveSubmissionDigest','holderStatusDigest'])||
    raw.previousImeiBinding.caseRef!==binding.caseRef||raw.previousImeiBinding.scopeRef!==binding.scopeRef||raw.previousImeiBinding.referralRef!==binding.referralRef||
    typeof raw.previousImeiBinding.actorRef!=='string'||!/^MFIN-O-[a-f0-9]{32}$/.test(raw.previousImeiBinding.actorRef)||typeof raw.sourceProofDigest!=='string'||!/^[a-f0-9]{64}$/.test(raw.sourceProofDigest))throw invalid()
  const operatorKeyId=env.FINSER_MFIN_ARCHIVE_OPERATOR_KEY_ID,operatorFingerprint=env.FINSER_MFIN_ARCHIVE_OPERATOR_FINGERPRINT,validUntil=env.FINSER_MFIN_DELIVERY_STATUS_EXPIRES_AT
  if(!operatorKeyId||!/^[A-Za-z0-9_-]{1,64}$/.test(operatorKeyId)||!operatorFingerprint||!/^[a-f0-9]{64}$/.test(operatorFingerprint)||!validUntil||typeof raw.maximumExpiry!=='string'||
    !Number.isFinite(Date.parse(validUntil))||!Number.isFinite(Date.parse(raw.maximumExpiry))||Date.parse(validUntil)>Date.parse(raw.maximumExpiry))throw invalid()
  return {binding,actorRef:raw.previousImeiBinding.actorRef,operatorKeyId,operatorFingerprint,plan:raw.acceptedPlan as ApprovedDeliveryRead['plan'],validUntil}
}

/** The historic receipt verifier is independent from current AUCO evidence.
 * Only an absent issuer registry allows waiting/assignment observation without
 * historical proof. A configured but invalid registry is a deployment error. */
export function deliveryHistoricalReceiptOpener(registry:string|undefined,sealKey:Uint8Array){
  if(registry===undefined)return (_record:Parameters<typeof openVerifiedProviderReceipt>[0],_now:Date):unknown|null=>null
  const keys=parseProviderPublicKeys(registry)
  if(!keys)throw invalid()
  return (record:Parameters<typeof openVerifiedProviderReceipt>[0],now:Date)=>openVerifiedProviderReceipt(record,keys,sealKey,'institutional-verified',now)
}

/** Construct only a fixed dedicated read-login source. The owner of the DB
 * views is not a web runtime credential; no request-supplied source or DSN
 * exists. All readiness/auth checks fail closed before transport is enabled. */
export function installedDeliveryStatusRoute(env:NodeJS.ProcessEnv=process.env){
  if(env.FINSER_MFIN_DELIVERY_STATUS_ENABLED!=='true')return createDeliveryStatusRoute(env)
  try{
    const scope=approval(env),evidenceKey=secret(env.FINSER_MFIN_DELIVERY_STATUS_DIGEST_KEY),sealKey=secret(env.FINSER_MFIN_PROVIDER_RECEIPT_SEAL_KEY)
    const openHistoricalReceipt=deliveryHistoricalReceiptOpener(env.FINSER_MFIN_PROVIDER_RECEIPT_PUBLIC_KEYS_JSON,sealKey)
    if(evidenceKey.equals(sealKey)||env.FINSER_MFIN_REFERENCE_SECRET===evidenceKey.toString('base64url')||
      env.FINSER_MFIN_DELIVERY_STATUS_KEYS_JSON?.includes(evidenceKey.toString('base64url'))||
      env.FINSER_MFIN_CHANNEL_KEYS_JSON?.includes(evidenceKey.toString('base64url'))||env.FINSER_MFIN_VAULT_KEYS_JSON?.includes(evidenceKey.toString('base64url')))throw invalid()
    const pool=new Pool(databaseConfig(env,new Date()))
    const restricted=createDeliveryReadBoundaryPool({async connect(){
      const client=await pool.connect()
      try{
        const role=(await client.query<{login:string;role:string;encrypted:boolean}>(`SELECT session_user::text AS login,current_user::text AS role,
          COALESCE((SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid=pg_catalog.pg_backend_pid()),false) AS encrypted`)).rows[0]
        if(role?.login!==login||role.role!==login||role.encrypted!==true)throw invalid()
        return {async query<T>(sql:string,parameters:readonly unknown[]=[]){const res=await client.query(sql,[...parameters]);return {rows:res.rows as T[]}},release(){client.release()}}
      }catch(error){client.release(true);throw error}
    }},scope)
    const official=createOfficialDeliveryCanonicalPorts({readCreditImeiConfirmation,
      getAucoEvidenceForDraft:(id,db)=>getAucoEvidenceForDraft(id,db as Parameters<typeof getAucoEvidenceForDraft>[1]),
      getAucoEvidenceForCredit:(id,db)=>getAucoEvidenceForCredit(id,db as Parameters<typeof getAucoEvidenceForCredit>[1]),
      verifyAucoContract:(evidence,expected)=>{
        const verified=verifiedAucoContract(evidence as AucoEvidence|null,expected),terms=verified?.seal.snapshot
        const device=(v:string)=>v.trim().replace(/\s+/g,' ').toUpperCase()
        return !!terms&&device(terms.equipoModelo)===device(scope.plan.device)&&Number(terms.valorVenta)===scope.plan.price&&Number(terms.cuotaInicial)===scope.plan.initial&&
          terms.numeroCuotas===scope.plan.installments&&terms.frecuenciaPago==='QUINCENAL'&&Number(terms.cuotaPactada??terms.cuotaComercial)===scope.plan.paymentPerInstallment
      },
      readIphoneEnrollmentReviewForDelivery:(input,db)=>readIphoneEnrollmentReviewForDelivery(input,db as Parameters<typeof readIphoneEnrollmentReviewForDelivery>[1]),sanitizeIphoneDeliveryEvidenceDataUrl,
      providerSubject:(kind,value)=>providerSubject(kind as ProviderReceiptKind,value),
      openVerifiedProviderReceipt:(record,now)=>openHistoricalReceipt(record as Parameters<typeof openVerifiedProviderReceipt>[0],now),
      digestOpaque,reuseConsentVersion:REUSE_CONSENT_VERSION,reuseConsentDigest:REUSE_CONSENT_DIGEST})
    const canonicalProofReader=createCanonicalDeliveryProofReader({official,digestKey:evidenceKey})
    return createDeliveryStatusRoute(env,createReadOnlyOfficialDeliverySource({pool:restricted,approval:scope,canonicalProofReader}))
  }catch{return createDeliveryStatusRoute(env)}
}
