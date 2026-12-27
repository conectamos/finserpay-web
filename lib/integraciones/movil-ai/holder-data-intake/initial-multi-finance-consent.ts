import {createHash} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import type {IntakeInvite,IntakeStore,IntakeStoredInvitation} from './service'

const version='finser-multientidad-v1'
const purpose='gestionar-y-comparar-alternativas-de-financiacion-de-celular'
const text='Autorizo a FINSER PAY S.A.S., con apoyo comercial de CONECTAMOS y tecnológico de MOVIL AI, a recolectar y utilizar los datos personales necesarios de mi solicitud y compartirlos, para gestionar y comparar alternativas de financiación de la compra de mi celular, con FINSER PAY S.A.S., Intercrédito de Colombia S.A.S. (SUMAS) y Banco de Bogotá S.A. Esta autorización incluye solicitar a estas entidades la evaluación crediticia correspondiente y las consultas a centrales de riesgo que requiera el trámite, conforme a sus políticas y autorizaciones. Puedo elegir con qué entidad continuar. Puedo comunicar que deseo limitar los destinatarios antes de cualquier remisión o rechazar esta autorización. Mi decisión es voluntaria. Puedo conocer, acceder, actualizar y rectificar mis datos, solicitar prueba de esta autorización, conocer su uso, solicitar su supresión o revocación cuando proceda y presentar reclamos ante la entidad responsable o quejas ante la Superintendencia de Industria y Comercio. Los canales de privacidad se indican en este formulario. Cada entidad puede requerir que complete personalmente sus autorizaciones, verificaciones de identidad y firmas. Esta autorización por sí sola no contrata un crédito ni acepta una oferta.'
const recipients=Object.freeze([
  Object.freeze({id:'finser-pay',name:'FINSER PAY S.A.S.'}),
  Object.freeze({id:'sumas',name:'Intercrédito de Colombia S.A.S. (SUMAS)'}),
  Object.freeze({id:'banco-de-bogota',name:'Banco de Bogotá S.A.'}),
])
const privacyLinks=Object.freeze([
  Object.freeze({label:'FINSER PAY',href:'https://finserpay.com/politica-privacidad'}),
  Object.freeze({label:'CONECTAMOS',href:'https://conectamos.app/privacidad'}),
  Object.freeze({label:'SUMAS',href:'https://sumas.co/nuestraspoliticas/'}),
  Object.freeze({label:'Banco de Bogotá',href:'https://www.bancodebogota.com/atencion-al-cliente/proteccion-al-consumidor/proteccion-datos-personales'}),
])
const sha=(value:string)=>createHash('sha256').update(value,'utf8').digest('hex')
const actDigest=sha(JSON.stringify([version,purpose,text,recipients.map(recipient=>[recipient.id,recipient.name]),privacyLinks.map(link=>[link.label,link.href])]))

/** Exact candidate act; any change to its content produces a different digest. */
export const MULTI_FINANCE_INITIAL_ACT=Object.freeze({version,digest:actDigest,purpose,text,recipients,privacyLinks})
export type InitialMultiFinanceConsentDecision='granted'|'denied'
export type InitialMultiFinanceConsentBinding={
  invite:IntakeInvite
  inviteReceiptRef:string
  tokenHash:string
  issuedAt:string
}
export type InitialMultiFinanceConsentRecord=InitialMultiFinanceConsentBinding&{
  version:typeof version
  digest:string
  decision:InitialMultiFinanceConsentDecision
  receiptRef:string
  recordedAt:string
}

/**
 * The adapter must enforce a one-time immutable decision and verify that the
 * exact bound invitation is live in its transaction. Reads must not rebind a
 * consent record across links, invitations, or cases.
 */
export interface InitialMultiFinanceConsentStore{
  read(binding:InitialMultiFinanceConsentBinding,now:string):Promise<InitialMultiFinanceConsentRecord|null>
  record(row:InitialMultiFinanceConsentRecord,now:string):Promise<'recorded'|'duplicate'|null>
}

export function initialConsentBinding(row:IntakeStoredInvitation):InitialMultiFinanceConsentBinding{
  return {invite:{...row.invite},inviteReceiptRef:row.inviteReceiptRef,tokenHash:row.tokenHash,issuedAt:row.issuedAt}
}

const date=(value:unknown):value is string=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value
const bindingKeys=['invite','inviteReceiptRef','tokenHash','issuedAt']
const recordKeys=[...bindingKeys,'version','digest','decision','receiptRef','recordedAt']
const exactKeys=(value:object,keys:readonly string[])=>Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key))
const canonicalInvite=(invite:IntakeInvite)=>[invite.version,invite.requestRef,invite.caseRef,invite.scopeRef,invite.actorRef,invite.referralRef,invite.consentRef,invite.consentEventRef,invite.authorizationDigest,invite.archiveRef,invite.archiveSubmissionDigest,invite.expiresAt]

function receiptRef(binding:InitialMultiFinanceConsentBinding,decision:InitialMultiFinanceConsentDecision,recordedAt:string){
  const material=['FINSER-HOLDER-DATA-INITIAL-CONSENT-V1',canonicalInvite(binding.invite),binding.inviteReceiptRef,binding.tokenHash,binding.issuedAt,version,actDigest,decision,recordedAt]
  return 'MFIN-E-'+sha(JSON.stringify(material)).slice(0,32)
}
export function validInitialConsentAct(actVersion:unknown,decision:unknown,digest:unknown):decision is InitialMultiFinanceConsentDecision{
  return actVersion===version&&(decision==='granted'||decision==='denied')&&digest===actDigest
}
export function makeInitialConsentRecord(binding:InitialMultiFinanceConsentBinding,decision:InitialMultiFinanceConsentDecision,recordedAt:string):InitialMultiFinanceConsentRecord{
  return {...structuredClone(binding),version,digest:actDigest,decision,receiptRef:receiptRef(binding,decision,recordedAt),recordedAt}
}
export function matchingInitialConsentRecord(row:unknown,binding:InitialMultiFinanceConsentBinding,now:string):row is InitialMultiFinanceConsentRecord{
  if(!row||typeof row!=='object'||Array.isArray(row)||!exactKeys(row,recordKeys))return false
  const record=row as InitialMultiFinanceConsentRecord
  if(!isDeepStrictEqual({invite:record.invite,inviteReceiptRef:record.inviteReceiptRef,tokenHash:record.tokenHash,issuedAt:record.issuedAt},binding))return false
  if(!validInitialConsentAct(record.version,record.decision,record.digest)||!date(binding.issuedAt)||!date(binding.invite.expiresAt)||!date(record.recordedAt)||!date(now))return false
  return binding.issuedAt<=record.recordedAt&&record.recordedAt<=now&&now<binding.invite.expiresAt&&record.receiptRef===receiptRef(binding,record.decision,record.recordedAt)
}

/** Disposable fixture for localhost tests. This adapter is never selected by runtime. */
export function createInitialMultiFinanceConsentStoreFixture(intakeStore:Pick<IntakeStore,'readToken'>):InitialMultiFinanceConsentStore{
  const rows=new Map<string,InitialMultiFinanceConsentRecord>()
  async function live(binding:InitialMultiFinanceConsentBinding,now:string){
    const invitation=await intakeStore.readToken(binding.tokenHash,now)
    return !!invitation&&invitation.submission===null&&date(now)&&date(binding.invite.expiresAt)&&now<binding.invite.expiresAt&&isDeepStrictEqual(initialConsentBinding(invitation),binding)
  }
  return {
    async read(binding,now){
      if(!await live(binding,now))return null
      const row=rows.get(binding.inviteReceiptRef)
      return row&&matchingInitialConsentRecord(row,binding,now)?structuredClone(row):null
    },
    async record(row,now){
      const binding={invite:row.invite,inviteReceiptRef:row.inviteReceiptRef,tokenHash:row.tokenHash,issuedAt:row.issuedAt}
      if(!matchingInitialConsentRecord(row,binding,now)||row.recordedAt!==now||!await live(binding,now))return null
      const previous=rows.get(binding.inviteReceiptRef)
      if(previous)return isDeepStrictEqual(previous,row)?'duplicate':null
      rows.set(binding.inviteReceiptRef,structuredClone(row))
      return 'recorded'
    },
  }
}
