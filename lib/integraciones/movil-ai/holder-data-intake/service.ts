import {createCipheriv,createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto'
import {CREDIT_CLIENT_FIELD_ORDER,validateCreditClientForm,type CreditClientFormValues} from '../../../credit-client-validation'
import {COLOMBIA_DEPARTMENT_OPTIONS} from '../../../colombia-locations'
import {initialConsentBinding,makeInitialConsentRecord,matchingInitialConsentRecord,MULTI_FINANCE_INITIAL_ACT,validInitialConsentAct,type InitialMultiFinanceConsentStore} from './initial-multi-finance-consent'

export const holderPath='/precalificacion/movil-ai/datos'
export const holderInvitePath='/api/mfin/holder-data-invite'
export const holderStatusPath='/api/mfin/holder-data-status'
export const holderTtlMs=20*60_000
export const holderFieldNames=[...CREDIT_CLIENT_FIELD_ORDER] as const
export type IntakeInvite={version:1;requestRef:string;caseRef:string;scopeRef:string;actorRef:string;referralRef:string;consentRef:string;consentEventRef:string;authorizationDigest:string;archiveRef:string;archiveSubmissionDigest:string;expiresAt:string}
export type IntakeStatusRequest={version:1;requestRef:string;caseRef:string;inviteReceiptRef:string}
export type IntakeAuthority={caseRef:string;scopeRef:string;actorRef:string;referralRef:string;operatorKeyId:string;operatorFingerprint:string}
export type IntakeSealedSubmission={receiptRef:string;fieldCount:number;receivedAt:string;keyId:string;iv:string;tag:string;ciphertext:string}
export type IntakeStoredInvitation={invite:IntakeInvite;inviteReceiptRef:string;tokenHash:string;issuedAt:string;submission:{receiptRef:string;fieldCount:number;receivedAt:string}|null}
export interface IntakeStore {
  invite(row:IntakeStoredInvitation):Promise<'issued'|'duplicate'|null>
  readToken(tokenHash:string,now:string):Promise<IntakeStoredInvitation|null>
  submit(tokenHash:string,sealed:IntakeSealedSubmission):Promise<boolean>
  status(request:IntakeStatusRequest,now:string):Promise<IntakeStoredInvitation|null>
}
const regex=(kind:string)=>new RegExp(`^MFIN-${kind?kind+'-':''}[a-f0-9]{32}$`)
export const hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
export const keyId=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(v)
export const utc=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v
export const base64Key=(v:unknown):Buffer|null=>{
  if(typeof v!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(v))return null
  const bytes=Buffer.from(v,'base64url');return bytes.length===32&&bytes.toString('base64url')===v&&!bytes.every(byte=>byte===0)?bytes:null
}
export const exact=(v:unknown,fields:readonly string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===fields.length&&fields.every(k=>Object.hasOwn(v,k))
const opaque=(v:unknown,k:string):v is string=>typeof v==='string'&&regex(k).test(v)
const referral=(v:unknown):v is string=>typeof v==='string'&&/^PILOT-FINANCE-REF-AUTO-TURN-[a-f0-9]{32}$/.test(v)
const sha=(v:string)=>createHash('sha256').update(v,'utf8').digest('hex')
const eventRef=(v:string)=>`MFIN-E-${v.slice(0,32)}`
const validKey=(v:Uint8Array)=>v.byteLength===32&&!v.every(byte=>byte===0)
const inviteKeys=['version','requestRef','caseRef','scopeRef','actorRef','referralRef','consentRef','consentEventRef','authorizationDigest','archiveRef','archiveSubmissionDigest','expiresAt'] as const
export function parseInvite(v:unknown):IntakeInvite|null {
  if(!exact(v,inviteKeys)||v.version!==1||!opaque(v.requestRef,'E')||!opaque(v.caseRef,'')||!opaque(v.scopeRef,'V')||!opaque(v.actorRef,'O')||!referral(v.referralRef)||!opaque(v.consentRef,'C')||!opaque(v.consentEventRef,'E')||!hex(v.authorizationDigest)||!opaque(v.archiveRef,'E')||!hex(v.archiveSubmissionDigest)||!utc(v.expiresAt))return null
  return Object.fromEntries(inviteKeys.map(k=>[k,v[k]])) as IntakeInvite
}
export function parseStatusRequest(v:unknown):IntakeStatusRequest|null{
  if(!exact(v,['version','requestRef','caseRef','inviteReceiptRef'])||v.version!==1||!opaque(v.requestRef,'E')||!opaque(v.caseRef,'')||!opaque(v.inviteReceiptRef,'E'))return null
  return {version:1,requestRef:v.requestRef,caseRef:v.caseRef,inviteReceiptRef:v.inviteReceiptRef}
}
export function validAuthority(a:IntakeAuthority){return opaque(a.caseRef,'')&&opaque(a.scopeRef,'V')&&opaque(a.actorRef,'O')&&referral(a.referralRef)&&keyId(a.operatorKeyId)&&hex(a.operatorFingerprint)}

// Unverified holder-supplied information only. Never infer identity or write the official draft.
const refFields=holderFieldNames.filter(field=>field.startsWith('referenciaFamiliar'))
const maxLengths:Record<string,number>={clientePrimerNombre:80,clientePrimerApellido:80,clienteTipoDocumento:40,clienteDocumento:15,clienteFechaExpedicion:10,clienteFechaNacimiento:10,clienteTelefono:10,clienteCorreo:180,clienteDepartamento:90,clienteCiudad:90,clienteGenero:40,clienteEstadoCivil:40,clienteEstrato:20,clienteDireccion:220,referenciaFamiliar1Nombre:180,referenciaFamiliar1Parentesco:80,referenciaFamiliar1Telefono:10,referenciaFamiliar2Nombre:180,referenciaFamiliar2Parentesco:80,referenciaFamiliar2Telefono:10}
const phoneFields=['clienteTelefono','referenciaFamiliar1Telefono','referenciaFamiliar2Telefono']
const personalChoices:Partial<Record<keyof CreditClientFormValues,readonly string[]>>={clienteTipoDocumento:['CEDULA_DE_CIUDADANIA','CEDULA_DE_EXTRANJERIA','PASAPORTE','PPT'],clienteGenero:['MASCULINO','FEMENINO','OTRO','PREFIERO_NO_DECIR'],clienteEstadoCivil:['SOLTERO','CASADO','UNION_LIBRE','SEPARADO','DIVORCIADO','VIUDO'],clienteEstrato:['1','2','3','4','5','6'],clienteDepartamento:COLOMBIA_DEPARTMENT_OPTIONS.map(option=>option.value)}
export function validateIntakeValues(raw:unknown,holderDeclared:unknown,referencesAuthorized:unknown,now:Date):{data:Record<string,string>;fieldCount:number;referencesAuthorized:boolean}|null{
  if(holderDeclared!==true||typeof referencesAuthorized!=='boolean')return null
  const fields=referencesAuthorized?holderFieldNames:holderFieldNames.filter(field=>!field.startsWith('referenciaFamiliar'))
  if(!exact(raw,fields))return null
  const values:Record<string,string>={}
  for(const field of fields){const v=raw[field];if(typeof v!=='string'||!v||v!==v.trim()||v!==v.normalize('NFC')||v.length>maxLengths[field]||/[\x00-\x1f\x7f]/.test(v)||phoneFields.includes(field)&&!/^\d{10}$/.test(v)||field==='clienteDocumento'&&!/^\d{5,15}$/.test(v)||personalChoices[field]&&!personalChoices[field]!.includes(v))return null;values[field]=v}
  const all=Object.fromEntries(holderFieldNames.map(field=>[field,values[field]??''])) as CreditClientFormValues
  const result=validateCreditClientForm(all,now)
  if(Object.keys(result.errors).some(field=>referencesAuthorized||!refFields.includes(field as keyof CreditClientFormValues)))return null
  return {data:values,fieldCount:fields.length,referencesAuthorized}
}

/** Isolation boundary: produces invitations and encrypted custody only. */
export function createHolderIntakeService(options:{enabled?:boolean;store:IntakeStore;authority:IntakeAuthority;expectedConsentRef:string;expectedConsentEventRef:string;origin:string;tokenKey:Uint8Array;dataKey:Uint8Array;dataKeyId:string;clock?:()=>Date;multiFinanceInitialConsentStore?:InitialMultiFinanceConsentStore}){
  const now=options.clock??(()=>new Date()),enabled=options.enabled===true&&validAuthority(options.authority)&&opaque(options.expectedConsentRef,'C')&&opaque(options.expectedConsentEventRef,'E')&&validKey(options.tokenKey)&&validKey(options.dataKey)&&!timingSafeEqual(options.tokenKey,options.dataKey)&&keyId(options.dataKeyId)
  const consentStore=options.multiFinanceInitialConsentStore
  const multiFinanceInitialConsentEnabled=consentStore!==undefined
  if(options.origin!=='https://finserpay.com'&& !/^https:\/\/[a-z0-9.-]+\.invalid$/.test(options.origin))throw Error('Custodia no disponible.')
  const scoped=(invite:IntakeInvite)=>invite.caseRef===options.authority.caseRef&&invite.scopeRef===options.authority.scopeRef&&invite.actorRef===options.authority.actorRef&&invite.referralRef===options.authority.referralRef&&invite.consentRef===options.expectedConsentRef&&invite.consentEventRef===options.expectedConsentEventRef
  const canonical=(invite:IntakeInvite)=>JSON.stringify(inviteKeys.map(key=>invite[key]))
  const tokenFor=(invite:IntakeInvite)=>createHmac('sha256',options.tokenKey).update('FINSER-HOLDER-DATA-INTAKE-TOKEN-V1\0'+canonical(invite)).digest('base64url')
  const tokenHashFor=(token:string)=>sha('FINSER-HOLDER-DATA-INTAKE-HASH-V1\0'+token)
  async function live(token:unknown){
    if(!enabled||!base64Key(token))return null
    const current=now(),hash=tokenHashFor(token as string),row=await options.store.readToken(hash,current.toISOString())
    if(!row||row.submission!==null||!scoped(row.invite)||row.tokenHash!==hash||tokenFor(row.invite)!==token||Date.parse(row.invite.expiresAt)<=current.getTime())return null
    if(multiFinanceInitialConsentEnabled&&(!parseInvite(row.invite)||row.inviteReceiptRef!==eventRef(sha('FINSER-HOLDER-DATA-INVITE-RECEIPT-V1\0'+canonical(row.invite)))||!utc(row.issuedAt)||Date.parse(row.issuedAt)>current.getTime()||Date.parse(row.invite.expiresAt)-Date.parse(row.issuedAt)>holderTtlMs))return null
    return {row,hash,current}
  }
  async function readInitialConsent(row:IntakeStoredInvitation){
    if(!consentStore)return null
    const binding=initialConsentBinding(row),observed=now().toISOString()
    const record=await consentStore.read(binding,observed)
    if(binding.invite.expiresAt<=now().toISOString())return null
    if(record===null)return {status:'pending' as const,receiptRef:null,binding}
    if(!matchingInitialConsentRecord(record,binding,now().toISOString()))return null
    return {status:record.decision,receiptRef:record.receiptRef,binding}
  }
  return {
    multiFinanceInitialConsentEnabled,
    async invite(invite:IntakeInvite){
      const current=now(),value=parseInvite(invite)
      if(!enabled||!value||!scoped(value)||Date.parse(value.expiresAt)<=current.getTime()||Date.parse(value.expiresAt)>current.getTime()+holderTtlMs)return null
      const token=tokenFor(value),inviteReceiptRef=eventRef(sha('FINSER-HOLDER-DATA-INVITE-RECEIPT-V1\0'+canonical(value)))
      const row:IntakeStoredInvitation={invite:value,inviteReceiptRef,tokenHash:tokenHashFor(token),issuedAt:current.toISOString(),submission:null}
      const status=await options.store.invite(row)
      return status?{status,requestRef:value.requestRef,inviteReceiptRef,link:options.origin+holderPath+'#'+token,expiresAt:value.expiresAt}:null
    },
    async describe(token:unknown){
      const value=await live(token);if(!value)return null
      if(!multiFinanceInitialConsentEnabled)return {status:'waiting' as const}
      const consent=await readInitialConsent(value.row)
      if(!consent)return null
      return {status:'waiting' as const,initialConsent:{status:consent.status,receiptRef:consent.receiptRef,version:MULTI_FINANCE_INITIAL_ACT.version,digest:MULTI_FINANCE_INITIAL_ACT.digest}}
    },
    async recordInitialConsent(token:unknown,version:unknown,decision:unknown,digest:unknown){
      if(!consentStore||!validInitialConsentAct(version,decision,digest))return null
      const value=await live(token);if(!value)return null
      const consent=await readInitialConsent(value.row)
      if(!consent)return null
      if(consent.status!=='pending')return consent.status===decision&&consent.receiptRef?{status:decision,receiptRef:consent.receiptRef}:null
      const recordedAt=now().toISOString(),record=makeInitialConsentRecord(consent.binding,decision,recordedAt)
      if(!matchingInitialConsentRecord(record,consent.binding,recordedAt))return null
      if(await consentStore.record(record,recordedAt)==='recorded')return {status:decision,receiptRef:record.receiptRef}
      const latest=await live(token)
      const prior=latest?await readInitialConsent(latest.row):null
      return prior?.status===decision&&prior.receiptRef?{status:decision,receiptRef:prior.receiptRef}:null
    },
    async submit(token:unknown,fields:unknown,declared:unknown,references:unknown){
      const current=await live(token);if(!current)return null
      if(multiFinanceInitialConsentEnabled){
        const consent=await readInitialConsent(current.row)
        if(!consent||consent.status!=='granted'||Date.parse(current.row.invite.expiresAt)<=now().getTime())return null
      }
      const valid=validateIntakeValues(fields,declared,references,current.current);if(!valid)return null
      const receivedAt=now().toISOString(),receiptRef='MFIN-E-'+randomBytes(16).toString('hex'),iv=randomBytes(12)
      const cipher=createCipheriv('aes-256-gcm',options.dataKey,iv)
      const aad=JSON.stringify(['finser-holder-data-custody-v1',canonical(current.row.invite),current.row.inviteReceiptRef,receiptRef,receivedAt,valid.fieldCount,options.dataKeyId])
      cipher.setAAD(Buffer.from(aad,'utf8'))
      const plaintext=Buffer.from(JSON.stringify({purpose:'record-only-holder-data',data:valid.data,holderDeclared:true,referencesAuthorized:valid.referencesAuthorized,identityVerified:false,receivedAt}),'utf8')
      let ciphertext:Buffer
      try{ciphertext=Buffer.concat([cipher.update(plaintext),cipher.final()])}finally{plaintext.fill(0)}
      const sealed:IntakeSealedSubmission={receiptRef,fieldCount:valid.fieldCount,receivedAt,keyId:options.dataKeyId,iv:iv.toString('base64url'),tag:cipher.getAuthTag().toString('base64url'),ciphertext:ciphertext.toString('base64url')}
      return await options.store.submit(current.hash,sealed)?{status:'received' as const,receiptRef,fieldCount:valid.fieldCount,receivedAt}:null
    },
    async status(input:IntakeStatusRequest){
      const p=parseStatusRequest(input),current=now();if(!enabled||!p||p.caseRef!==options.authority.caseRef)return null
      const row=await options.store.status(p,current.toISOString())
      if(!row||!scoped(row.invite)||row.invite.requestRef!==p.requestRef||row.inviteReceiptRef!==p.inviteReceiptRef)return null
      const status=row.submission?'received':Date.parse(row.invite.expiresAt)<=current.getTime()?'expired':'waiting'
      return {version:1,requestRef:p.requestRef,caseRef:p.caseRef,inviteReceiptRef:p.inviteReceiptRef,status,fieldCount:row.submission?.fieldCount??null,receivedAt:row.submission?.receivedAt??null}
    },
  }
}
