import {verify,type KeyObject} from 'node:crypto'
import {archiveDigest,type ArchivedConsentEvent,type ConsentArchiveSubmission,type VerifiedArchiveSource} from './consent-archive'

const keyPattern=/^[A-Za-z0-9_-]{1,64}$/
const hex=/^[a-f0-9]{64}$/
const reference=(kind:string)=>new RegExp(`^MFIN-${kind?kind+'-':''}[a-f0-9]{32}$`)
const plain=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value)
const exact=(value:unknown,keys:string[]):value is Record<string,unknown>=>plain(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key))
function canonical(value:unknown):string{
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']'
  if(plain(value))return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}'
  return JSON.stringify(value)
}
const signingBytes=(payload:unknown)=>Buffer.from('movil-mfin-consent-archive-origin-v1\n'+canonical(payload),'utf8')

/** Verifies the independently authenticated MOVIL archive-source declaration, issued only after
 * revalidation of the original CON signature and native receipt. No CON secret is shared.
 * Case and holder association must still be separately verified by FINSER. */
export function createConsentArchiveOriginVerifier(config:{mode:'institutional'|'fixture';issuerKeyId:string;publicKey:KeyObject;now?:()=>Date}){
  const clock=config.now??(()=>new Date())
  if(!keyPattern.test(config.issuerKeyId)||config.publicKey.asymmetricKeyType!=='ed25519'||config.publicKey.type!=='public')throw Error('Archivo de consentimiento no disponible.')
  return async(submission:ConsentArchiveSubmission,event:ArchivedConsentEvent,attestation:unknown):Promise<VerifiedArchiveSource|null>=>{
    try{
      const now=clock()
      if(!Number.isFinite(now.getTime())||event.decision==='revoked'||!exact(attestation,['keyId','payload','signature'])||attestation.keyId!==config.issuerKeyId||
        typeof attestation.signature!=='string'||!/^[A-Za-z0-9_-]{86}$/.test(attestation.signature))return null
      const p=attestation.payload
      if(!exact(p,['version','purpose','caseRef','eventRef','submissionDigest','sourcePayloadDigest','nativeReceiptDigest','sourceSignatureVerified','nativeReceiptVerified','verifiedAt'])||
        p.version!==1||p.purpose!=='archive-authenticated-native-reuse-consent'||p.sourceSignatureVerified!==true||p.nativeReceiptVerified!==true||
        p.caseRef!==submission.caseRef||p.caseRef!==event.caseRef||typeof p.caseRef!=='string'||!reference('').test(p.caseRef)||p.eventRef!==event.eventRef||
        typeof p.eventRef!=='string'||!reference('E').test(p.eventRef)||event.consentVersion!=='reuse-finser-v1'||
        typeof p.submissionDigest!=='string'||!hex.test(p.submissionDigest)||p.submissionDigest!==archiveDigest(submission)||
        p.sourcePayloadDigest!==submission.source.payloadDigest||p.nativeReceiptDigest!==submission.evidence.nativeReceiptDigest||
        typeof p.verifiedAt!=='string'||!Number.isFinite(Date.parse(p.verifiedAt))||new Date(p.verifiedAt).toISOString()!==p.verifiedAt||
        Date.parse(p.verifiedAt)>now.getTime()+2_000||now.getTime()-Date.parse(p.verifiedAt)>300_000)return null
      const signed=Buffer.from(attestation.signature,'base64url')
      if(signed.length!==64||signed.toString('base64url')!==attestation.signature||!verify(null,signingBytes(p),config.publicKey,signed))return null
      return {source:config.mode==='institutional'?'institutional-verified':'fixture',submissionDigest:p.submissionDigest,verificationDigest:archiveDigest(attestation),
        eventRef:p.eventRef,verifiedAt:p.verifiedAt,originalSignatureVerified:true,nativeReceiptVerified:true}
    }catch{return null}
  }
}
