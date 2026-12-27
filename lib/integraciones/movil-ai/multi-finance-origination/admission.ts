import {createHash,createHmac,randomBytes} from 'node:crypto'
import {boundedJsonBody} from '../holder-data-intake/transport'
import {verifyOriginationScopeGrant} from '../../../../scripts/movil-ai-mfin/register-origination-scope.mjs'
import type {OriginationSigningKey} from './transport'

export const originationAdmissionPath='/api/mfin/multi-finance-admit'
export const originationAdmissionReceiptChannel='finser-multi-finance-admission-receipt-to-movil'
export type AdmissionSettings={enabled:boolean;issuerKeyId:string;issuerPublicKeyPem:string;issuerPublicKeySha256:string;legacyExcludedCaseRefs:string[]}
type VerifiedGrant=ReturnType<typeof verifyOriginationScopeGrant>
export type AdmissionResult={status:'registered'|'conflict-reconcile'}
export type AdmissionReceipt={version:1;status:AdmissionResult['status'];caseRef:string;authorityDigest:string;receiptRef:string|null;checkedAt:string}
type Register=(grant:VerifiedGrant,now:Date)=>Promise<AdmissionResult>
const headers={'Cache-Control':'private, no-store, max-age=0','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','X-Robots-Tag':'noindex, nofollow','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"}
const deny=(status=404)=>Response.json({status:'unavailable'},{status,headers})
const sha=(data:string|Uint8Array)=>createHash('sha256').update(data).digest('hex')

function exactHost(value:string,expected:URL){
  if(!value||/[\s,\/\\?#@%]/.test(value))return false
  try{const host=new URL('https://'+value);return host.host===expected.host&&!host.username&&!host.password}catch{return false}
}
function matchesRoute(request:Request,expected:URL){
  try{
    const url=new URL(request.url)
    if(request.method!=='POST'||url.pathname!==originationAdmissionPath||url.search||url.hash||url.username||url.password||!['http:','https:'].includes(url.protocol))return false
    const host=request.headers.get('host'),forwardedHost=request.headers.get('x-forwarded-host'),forwardedProto=request.headers.get('x-forwarded-proto')
    if(host!==null&&!exactHost(host,expected)||forwardedHost!==null&&!exactHost(forwardedHost,expected)||forwardedProto!==null&&forwardedProto!=='https')return false
    return url.origin===expected.origin||host!==null&&exactHost(host,expected)&&forwardedProto==='https'
  }catch{return false}
}

export function admissionReceiptRef(caseRef:string,authorityDigest:string){
  return 'MFIN-E-'+sha('FINSER-MFIN-ORIGINATION-ADMISSION-REF-v1\0'+caseRef+'\0'+authorityDigest).slice(0,32)
}
export function admissionReceiptResponse(receipt:AdmissionReceipt,key:OriginationSigningKey,nonce=randomBytes(16).toString('hex')){
  if(!/^[A-Za-z0-9_-]{1,64}$/.test(key.id)||key.secret.length!==32||key.secret.every(value=>value===0)||!/^[a-f0-9]{32}$/.test(nonce))throw Error('Admisión no disponible.')
  const body=Buffer.from(JSON.stringify(receipt),'utf8')
  const signingBytes='FINSER-MFIN-ORIGINATION-ADMISSION-RECEIPT-v1\0'+['POST',originationAdmissionPath,originationAdmissionReceiptChannel,key.id,receipt.checkedAt,nonce,sha(body)].join('\n')
  const signature=createHmac('sha256',key.secret).update(signingBytes,'utf8').digest('hex')
  return new Response(new Uint8Array(body),{status:receipt.status==='registered'?200:409,headers:{...headers,'content-type':'application/json',
    'x-mfin-channel':originationAdmissionReceiptChannel,'x-mfin-key-id':key.id,'x-mfin-timestamp':receipt.checkedAt,'x-mfin-nonce':nonce,'x-mfin-signature':signature}})
}

export function disabledOriginationAdmission(){return async(_request:Request)=>deny()}
export function createOriginationAdmissionHandler(config:{enabled:boolean;origin:string;settings:AdmissionSettings;receiptKey:OriginationSigningKey;register:Register;clock?:()=>Date}){
  const now=config.clock??(()=>new Date()),expected=new URL(config.origin)
  if(expected.protocol!=='https:'||expected.origin!==config.origin)throw Error('Admisión no disponible.')
  return async(request:Request)=>{
    if(!config.enabled||!matchesRoute(request,expected))return deny()
    try{
      const bytes=await boundedJsonBody(request,8192)
      if(!bytes)return deny(400)
      const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes),envelope=JSON.parse(text)
      if(JSON.stringify(envelope)!==text)return deny(400)
      const grant=verifyOriginationScopeGrant(envelope,config.settings,now())
      const result=await config.register(grant,now())
      if(result?.status!=='registered'&&result?.status!=='conflict-reconcile')return deny(403)
      const receipt:AdmissionReceipt={version:1,status:result.status,caseRef:grant.caseRef,authorityDigest:grant.authorityDigest,
        receiptRef:result.status==='registered'?admissionReceiptRef(grant.caseRef,grant.authorityDigest):null,checkedAt:now().toISOString()}
      return admissionReceiptResponse(receipt,config.receiptKey)
    }catch{return deny(403)}
  }
}
