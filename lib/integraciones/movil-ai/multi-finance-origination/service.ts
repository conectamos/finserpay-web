import {createCipheriv,createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto'
import {base64Key,exact,hex,keyId,utc,validateIntakeValues} from '../holder-data-intake/service'
import {MULTI_FINANCE_INITIAL_ACT as act} from '../holder-data-intake/initial-multi-finance-consent'
import {MULTI_FINANCE_PRIVACY_NOTICE as notice} from './privacy-notice'
import type {OriginationAuthority,OriginationCapture,OriginationDecision,OriginationInvitation,OriginationStore,OriginationStoreScope} from './store'

export const originationPath='/precalificacion/movil-ai/inicio'
export const originationInvitePath='/api/mfin/multi-finance-invite'
export const originationStatusPath='/api/mfin/multi-finance-status'
export const originationTtlMs=20*60_000

const inviteKeys=['version','requestRef','caseRef','scopeRef','actorRef','referralRef','authorityDigest','issuedAt','expiresAt'] as const
export type OriginationInvite={version:1;requestRef:string;caseRef:string;scopeRef:string;actorRef:string;referralRef:string;authorityDigest:string;issuedAt:string;expiresAt:string}
export type OriginationStatusRequest={version:1;requestRef:string;caseRef:string;inviteReceiptRef:string}

const digest=(domain:string,value:unknown)=>createHash('sha256').update(domain).update('\0').update(JSON.stringify(value)).digest('hex')
export const originationTokenHash=(token:string)=>digest('FINSER-MULTI-FINANCE-ORIGINATION-TOKEN-HASH-V1',token)
const eventRef=(hash:string)=>'MFIN-E-'+hash.slice(0,32)
const event=(v:unknown):v is string=>typeof v==='string'&&/^MFIN-E-[a-f0-9]{32}$/.test(v)
const caseRef=(v:unknown):v is string=>typeof v==='string'&&/^MFIN-[a-f0-9]{32}$/.test(v)
const scopeRef=(v:unknown):v is string=>typeof v==='string'&&/^MFIN-V-[a-f0-9]{32}$/.test(v)
const actorRef=(v:unknown):v is string=>typeof v==='string'&&/^MFIN-O-[a-f0-9]{32}$/.test(v)
const referralRef=(v:unknown):v is string=>typeof v==='string'&&/^PILOT-FINANCE-REF-AUTO-TURN-[a-f0-9]{32}$/.test(v)
const opaqueDirectoryRef=(v:unknown):v is string=>typeof v==='string'&&/^MFIN-[A-Z]-[a-f0-9]{32}$/.test(v)
const validKey=(v:Uint8Array)=>v.byteLength===32&&!v.every(byte=>byte===0)

export function parseOriginationInvite(v:unknown):OriginationInvite|null{
  if(!exact(v,inviteKeys)||v.version!==1||!event(v.requestRef)||!caseRef(v.caseRef)||!scopeRef(v.scopeRef)||!actorRef(v.actorRef)||!referralRef(v.referralRef)||!hex(v.authorityDigest)||!utc(v.issuedAt)||!utc(v.expiresAt)||Date.parse(v.expiresAt)<=Date.parse(v.issuedAt)||Date.parse(v.expiresAt)-Date.parse(v.issuedAt)>originationTtlMs)return null
  return Object.fromEntries(inviteKeys.map(key=>[key,v[key]])) as OriginationInvite
}
export function parseOriginationStatusRequest(v:unknown):OriginationStatusRequest|null{
  if(!exact(v,['version','requestRef','caseRef','inviteReceiptRef'])||v.version!==1||!event(v.requestRef)||!caseRef(v.caseRef)||!event(v.inviteReceiptRef))return null
  return {version:1,requestRef:v.requestRef,caseRef:v.caseRef,inviteReceiptRef:v.inviteReceiptRef}
}
export const validOriginationAuthority=(v:OriginationAuthority)=>caseRef(v.caseRef)&&scopeRef(v.scopeRef)&&actorRef(v.actorRef)&&referralRef(v.referralRef)&&opaqueDirectoryRef(v.sellerRef)&&opaqueDirectoryRef(v.allyRef)
const canonical=(invite:OriginationInvite)=>inviteKeys.map(key=>invite[key])
const scopeMatches=(invite:OriginationInvite,scope:OriginationStoreScope)=>invite.caseRef===scope.caseRef&&invite.scopeRef===scope.scopeRef&&invite.actorRef===scope.actorRef&&invite.referralRef===scope.referralRef&&invite.authorityDigest===scope.authorityDigest
const currentPins={actVersion:act.version,actDigest:act.digest,noticeVersion:notice.version,noticeDigest:notice.digest}

/** Originación de datos únicamente. No tiene dependencias de un buró, cotizador, borrador o proveedor de financiación. */
export function createOriginationService(options:{enabled:boolean;scope:OriginationStoreScope;store:OriginationStore;origin:string;tokenKey:Uint8Array;encryptionKey:Uint8Array;encryptionKeyId:string;clock?:()=>Date}){
  const clock=options.clock??(()=>new Date())
  const enabled=options.enabled===true&&validOriginationAuthority(options.scope)&&hex(options.scope.authorityDigest)&&Object.entries(currentPins).every(([key,value])=>options.scope[key as keyof OriginationStoreScope]===value)&&validKey(options.tokenKey)&&validKey(options.encryptionKey)&&!timingSafeEqual(options.tokenKey,options.encryptionKey)&&keyId(options.encryptionKeyId)
  if(options.origin!=='https://finserpay.com'&&!/^https:\/\/[a-z0-9.-]+\.invalid$/.test(options.origin))throw Error('Origen no disponible.')
  const tokenFor=(invite:OriginationInvite)=>createHmac('sha256',options.tokenKey).update('FINSER-MULTI-FINANCE-ORIGINATION-TOKEN-V1\0').update(JSON.stringify(canonical(invite))).digest('base64url')
  const inviteReceiptFor=(invite:OriginationInvite)=>eventRef(digest('FINSER-MULTI-FINANCE-ORIGINATION-INVITE-V1',[canonical(invite),currentPins]))
  const signedDecisionRef=(invite:OriginationInvite,decision:'granted'|'denied',recordedAt:string)=>eventRef(digest('FINSER-MULTI-FINANCE-ORIGINATION-DECISION-V1',[canonical(invite),inviteReceiptFor(invite),currentPins,decision,recordedAt]))

  function checkedInvite(row:OriginationInvitation):OriginationInvite|null{
    const {requestRef,caseRef,scopeRef,actorRef,referralRef,authorityDigest,issuedAt,expiresAt}=row
    const invite=parseOriginationInvite({version:1,requestRef,caseRef,scopeRef,actorRef,referralRef,authorityDigest,issuedAt,expiresAt})
    if(!invite||!scopeMatches(invite,options.scope)||row.inviteReceiptRef!==inviteReceiptFor(invite)||row.tokenHash!==originationTokenHash(tokenFor(invite)))return null
    return invite
  }
  function checkedDecision(invite:OriginationInvite,decision:OriginationDecision|null,observedAt:string){
    if(decision===null)return null
    if(!['granted','denied'].includes(decision.decision)||!utc(decision.recordedAt)||decision.recordedAt<invite.issuedAt||decision.recordedAt>=invite.expiresAt||decision.recordedAt>observedAt||!Object.entries(currentPins).every(([key,value])=>decision[key as keyof OriginationDecision]===value)||decision.receiptRef!==signedDecisionRef(invite,decision.decision,decision.recordedAt))throw Error('Constancia no disponible.')
    return {decision:decision.decision,receiptRef:decision.receiptRef,recordedAt:decision.recordedAt,...currentPins}
  }
  async function live(token:unknown){
    if(!enabled||!base64Key(token))return null
    const now=clock(),observedAt=now.toISOString(),hash=originationTokenHash(token as string),row=await options.store.readToken(hash,observedAt)
    if(!row||row.capture!==null)return null
    const invite=checkedInvite(row.invitation)
    if(!invite||invite.issuedAt>observedAt||invite.expiresAt<=observedAt||tokenFor(invite)!==token)return null
    return {invite,hash,now,decision:checkedDecision(invite,row.decision,observedAt)}
  }
  return {
    async invite(raw:unknown){
      const invite=parseOriginationInvite(raw),now=clock(),observedAt=now.toISOString()
      if(!enabled||!invite||!scopeMatches(invite,options.scope)||invite.issuedAt>observedAt||invite.expiresAt<=observedAt||now.getTime()-Date.parse(invite.issuedAt)>120_000)return null
      const token=tokenFor(invite),inviteReceiptRef=inviteReceiptFor(invite)
      const {version,...metadata}=invite;void version
      const status=await options.store.invite({...metadata,tokenHash:originationTokenHash(token),inviteReceiptRef})
      if(!status)return null
      return {version:1 as const,status,requestRef:invite.requestRef,caseRef:invite.caseRef,inviteReceiptRef,link:options.origin+originationPath+'#'+token,expiresAt:invite.expiresAt,...currentPins}
    },
    async describe(token:unknown){
      const current=await live(token);if(!current)return null
      return {status:'waiting' as const,initialConsent:{status:current.decision?.decision??'pending',receiptRef:current.decision?.receiptRef??null,version:act.version,digest:act.digest,noticeVersion:notice.version,noticeDigest:notice.digest}}
    },
    async recordInitialConsent(token:unknown,version:unknown,decision:unknown,digest:unknown,noticeVersion:unknown,noticeDigest:unknown){
      if(version!==act.version||digest!==act.digest||noticeVersion!==notice.version||noticeDigest!==notice.digest||decision!=='granted'&&decision!=='denied')return null
      const current=await live(token);if(!current)return null
      if(current.decision)return current.decision.decision===decision?{status:decision,receiptRef:current.decision.receiptRef}:null
      const recordedAt=clock().toISOString(),receiptRef=signedDecisionRef(current.invite,decision,recordedAt)
      if(recordedAt>=current.invite.expiresAt)return null
      const status=await options.store.recordDecision(current.hash,{decision,receiptRef,recordedAt,...currentPins},recordedAt)
      if(status==='recorded')return {status:decision,receiptRef}
      const latest=await live(token)
      return latest?.decision?.decision===decision?{status:decision,receiptRef:latest.decision.receiptRef}:null
    },
    async submit(token:unknown,rawFields:unknown,holderDeclared:unknown,referencesAuthorized:unknown){
      const current=await live(token)
      if(!current||current.decision?.decision!=='granted')return null
      const valid=validateIntakeValues(rawFields,holderDeclared,referencesAuthorized,current.now);if(!valid)return null
      const receivedAt=clock().toISOString(),receiptRef='MFIN-E-'+randomBytes(16).toString('hex'),consentReceiptRef=current.decision.receiptRef
      if(receivedAt>=current.invite.expiresAt||receivedAt<current.decision.recordedAt)return null
      const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',options.encryptionKey,iv)
      const aad=JSON.stringify(['finser-multi-finance-origination-data-v1',canonical(current.invite),inviteReceiptFor(current.invite),currentPins,consentReceiptRef,receiptRef,receivedAt,valid.fieldCount,options.encryptionKeyId])
      cipher.setAAD(Buffer.from(aad,'utf8'))
      const plaintext=Buffer.from(JSON.stringify({purpose:'multi-finance-origination-record-only',data:valid.data,holderDeclared:true,referencesAuthorized:valid.referencesAuthorized,identityVerified:false,receivedAt,...currentPins,consentReceiptRef}),'utf8')
      let ciphertext:Buffer
      try{ciphertext=Buffer.concat([cipher.update(plaintext),cipher.final()])}finally{plaintext.fill(0)}
      const capture:OriginationCapture={receiptRef,consentReceiptRef,fieldCount:valid.fieldCount,receivedAt,keyId:options.encryptionKeyId,iv:iv.toString('base64url'),tag:cipher.getAuthTag().toString('base64url'),ciphertext:ciphertext.toString('base64url')}
      if(await options.store.capture(current.hash,capture,receivedAt)!=='recorded')return null
      return {status:'received' as const,receiptRef,consentReceiptRef,fieldCount:valid.fieldCount,receivedAt,...currentPins}
    },
    async status(raw:unknown){
      const request=parseOriginationStatusRequest(raw),observedAt=clock().toISOString()
      if(!enabled||!request||request.caseRef!==options.scope.caseRef)return null
      const row=await options.store.status(request.requestRef,request.inviteReceiptRef,observedAt)
      if(!row)return null
      const invite=checkedInvite(row.invitation)
      if(!invite||invite.requestRef!==request.requestRef||inviteReceiptFor(invite)!==request.inviteReceiptRef||invite.issuedAt>observedAt)return null
      const decision=checkedDecision(invite,row.decision,observedAt),value=row.capture
      if(value&&(!decision||decision.decision!=='granted'||value.consentReceiptRef!==decision.receiptRef||!event(value.receiptRef)||![14,20].includes(value.fieldCount)||!utc(value.receivedAt)||value.receivedAt<decision.recordedAt||value.receivedAt>=invite.expiresAt||value.receivedAt>observedAt))return null
      const capture=value?{receiptRef:value.receiptRef,consentReceiptRef:value.consentReceiptRef,fieldCount:value.fieldCount,receivedAt:value.receivedAt,...currentPins}:null
      const status=capture?'received':decision?.decision==='denied'?'denied':invite.expiresAt<=observedAt?'expired':'waiting'
      return {version:1 as const,requestRef:request.requestRef,caseRef:request.caseRef,inviteReceiptRef:request.inviteReceiptRef,status,decision,capture}
    },
  }
}
