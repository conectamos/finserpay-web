import { createHash, randomBytes } from 'node:crypto'
import { digestOpaque, type BusinessScope } from './capture-service'

export const continuationPath = '/precalificacion/movil-ai/continuar'
export const continuationTtlMs = 20 * 60_000

/** Step 1 fields of the accredited FINSER client-validation contract (644007aa1). */
export const creditFieldOrder = [
  'clientePrimerNombre', 'clientePrimerApellido', 'clienteTipoDocumento', 'clienteDocumento',
  'clienteFechaExpedicion', 'clienteFechaNacimiento', 'clienteTelefono', 'clienteCorreo',
  'clienteDepartamento', 'clienteCiudad', 'clienteGenero', 'clienteEstadoCivil', 'clienteEstrato', 'clienteDireccion',
  'referenciaFamiliar1Nombre', 'referenciaFamiliar1Parentesco', 'referenciaFamiliar1Telefono',
  'referenciaFamiliar2Nombre', 'referenciaFamiliar2Parentesco', 'referenciaFamiliar2Telefono',
] as const
export type CreditField = typeof creditFieldOrder[number]
type FieldSpec = { field: CreditField; label: string; type: 'date' | 'tel' | 'email' | 'text'; maxLength: number }

// Provider-locked document and names need FINSER's separate authorized identity review.
// A missing field is never permission to overwrite an identity obtained from DataCrédito.
const protectedIdentityFields = new Set<CreditField>(creditFieldOrder.slice(0, 4))
const catalogue: Record<Exclude<CreditField, 'clientePrimerNombre'|'clientePrimerApellido'|'clienteTipoDocumento'|'clienteDocumento'>, Omit<FieldSpec, 'field'>> = {
  clienteFechaExpedicion: { label: 'Fecha de expedición de la cédula', type: 'date', maxLength: 10 },
  clienteFechaNacimiento: { label: 'Fecha de nacimiento', type: 'date', maxLength: 10 },
  clienteTelefono: { label: 'Celular del titular', type: 'tel', maxLength: 10 },
  clienteCorreo: { label: 'Correo electrónico', type: 'email', maxLength: 180 },
  clienteDepartamento: { label: 'Departamento', type: 'text', maxLength: 90 },
  clienteCiudad: { label: 'Ciudad', type: 'text', maxLength: 90 },
  clienteGenero: { label: 'Género', type: 'text', maxLength: 40 },
  clienteEstadoCivil: { label: 'Estado civil', type: 'text', maxLength: 40 },
  clienteEstrato: { label: 'Estrato', type: 'text', maxLength: 20 },
  clienteDireccion: { label: 'Dirección completa', type: 'text', maxLength: 220 },
  referenciaFamiliar1Nombre: { label: 'Nombre de la primera referencia familiar', type: 'text', maxLength: 180 },
  referenciaFamiliar1Parentesco: { label: 'Parentesco de la primera referencia', type: 'text', maxLength: 80 },
  referenciaFamiliar1Telefono: { label: 'Teléfono de la primera referencia', type: 'tel', maxLength: 10 },
  referenciaFamiliar2Nombre: { label: 'Nombre de la segunda referencia familiar', type: 'text', maxLength: 180 },
  referenciaFamiliar2Parentesco: { label: 'Parentesco de la segunda referencia', type: 'text', maxLength: 80 },
  referenciaFamiliar2Telefono: { label: 'Teléfono de la segunda referencia', type: 'tel', maxLength: 10 },
}
export type ContinuationPatch = Partial<Record<CreditField, string>>
export type ContinuationRequest = { caseRef: string; draftRef: string; requestRef: string; continuationRef:string }
export type ContinuationGrant = {
  caseRef: string; consentRef: string; draftRef: string; authorityRef: string; actorRef: string;
  authorizationDigest: string; actDigest: string; holderRef: string; grantRevision: string;
  /** Internal service-key binding for the institution's transactional revocation guard. */
  operatorKeyId?:string; operatorKeyFingerprint?:string;
  /** Only within the FINSER backend and its protected storage. */
  draftId: number; assessmentId: string; scope: BusinessScope; platform: 'ANDROID'|'IPHONE';
  operatorVerified: true; specificConsentVerified: true; approvedAssessmentVerified: true;
  thirdPartyReferencesAuthorized: boolean; missingFields: CreditField[]; expiresAt: string;
}
export type ContinuationReceipt = {
  eventRef: string; caseRef: string; consentRef: string; draftRef: string; continuationRef: string;
  completedFields: CreditField[]; remainingFieldCount: number; clientDataComplete: boolean;
  occurredAt: string; evidenceDigest: string;
}
export type ContinuationDeliveryReceipt = { deliveryRef: string; deliveryStatus: 'accepted'|'delivered' }
export type ContinuationRecord = {
  request: ContinuationRequest; grant: ContinuationGrant; continuationRef: string; tokenHash: string|null;
  fields: CreditField[]; issuedAt: string; expiresAt: string; state: 'reserved'|'issued'|'uncertain'|'consumed';
  delivery: ContinuationDeliveryReceipt|null; receipt: ContinuationReceipt|null;
}
/** Internal protected FINSER values; never expose this object through either HTTP endpoint. */
export type LockedDraft = { updatedAt: string; payload: Record<string, unknown> }
export interface ContinuationTx {
  lockDraft(record: ContinuationRecord): Promise<LockedDraft|null>
  /** Atomic compare-and-patch of missing values and token/receipt consumption under the same transaction. */
  applyAndConsume(record: ContinuationRecord, draft: LockedDraft, patch: ContinuationPatch, receipt: ContinuationReceipt): Promise<boolean>
}
export interface ContinuationStore {
  reserve(record: ContinuationRecord): Promise<{ created: boolean; record: ContinuationRecord }|null>
  recordDelivery(record: ContinuationRecord, delivery: ContinuationDeliveryReceipt|null): Promise<boolean>
  withToken<T>(tokenHash: string, run: (tx: ContinuationTx, record: ContinuationRecord) => Promise<T>): Promise<T|null>
}
export interface ContinuationAuthority {
  /** Resolve current approved draft, specific consent, actual operator and missing requirements. */
  authorizeOperator(request: ContinuationRequest, principal: unknown): Promise<ContinuationGrant|null>
  /** Trusted FINSER holder verification. A forwarded token or checkbox alone is insufficient. */
  authorizeHolder(record: ContinuationRecord, holderPrincipal: unknown): Promise<ContinuationGrant|null>
  /** Apply official validateCreditClientForm, identity, catalog/location/contact and withdrawal/Veriff guards
   * to current locked data and the proposed merge; return all remaining missing/invalid field codes only. */
  validateLockedPatch(record: ContinuationRecord, draft: LockedDraft, patch: ContinuationPatch): Promise<CreditField[]|null>
}
export interface ContinuationDelivery {
  deliver(input: {caseRef:string;consentRef:string;continuationRef:string;draftRef:string;link:string;expiresAt:string}): Promise<ContinuationDeliveryReceipt>
}

const hash = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex')
const reference = (kind: string) => `MFIN-${kind}-${randomBytes(16).toString('hex')}`
const isRef = (value: unknown, kind: string) => typeof value === 'string' && new RegExp(`^MFIN-${kind ? kind+'-' : ''}[a-f0-9]{32}$`).test(value)
const isHash = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const tokenOK = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value) &&
  Buffer.from(value, 'base64url').length === 32 && Buffer.from(value, 'base64url').toString('base64url') === value
const tokenHash = (token: string) => hash('FINSER-MFIN-CONTINUATION-V1\0'+token)
const utc = (value: string) => typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value
const integer = (n: unknown): n is number => typeof n==='number'&&Number.isSafeInteger(n)&&n>0
const empty = (value: unknown) => value === undefined || value === null || value === ''
const exactList = (value: unknown): value is CreditField[] => Array.isArray(value) && value.length <= creditFieldOrder.length &&
  new Set(value).size === value.length && value.every(field => creditFieldOrder.includes(field)) &&
  value.every((field,index)=>!index||creditFieldOrder.indexOf(value[index-1])<creditFieldOrder.indexOf(field))
const same = (a: unknown, b: unknown) => digestOpaque(a)===digestOpaque(b)
const denied = () => new Error('La continuación protegida no está disponible.')

function validGrant(grant: ContinuationGrant|null, request: ContinuationRequest, now: Date, approvedActDigest: string): grant is ContinuationGrant {
  return !!grant && grant.caseRef===request.caseRef && grant.draftRef===request.draftRef && isRef(grant.consentRef,'C') &&
    isRef(grant.authorityRef,'A') && isRef(grant.actorRef,'O') && isRef(grant.holderRef,'H') && isHash(grant.authorizationDigest) &&
    grant.actDigest===approvedActDigest && isHash(grant.grantRevision) && integer(grant.draftId) &&
    ((grant.operatorKeyId===undefined&&grant.operatorKeyFingerprint===undefined)||typeof grant.operatorKeyId==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(grant.operatorKeyId)&&isHash(grant.operatorKeyFingerprint)) &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(grant.assessmentId) &&
    grant.scope.role==='seller' && integer(grant.scope.allyId) && integer(grant.scope.sedeId) && integer(grant.scope.userId) && integer(grant.scope.sellerId) &&
    (grant.platform==='ANDROID'||grant.platform==='IPHONE') && grant.operatorVerified===true && grant.specificConsentVerified===true &&
    grant.approvedAssessmentVerified===true && typeof grant.thirdPartyReferencesAuthorized==='boolean' &&
    exactList(grant.missingFields) && utc(grant.expiresAt) && Date.parse(grant.expiresAt)>now.getTime()
}
function availableFields(grant: ContinuationGrant): CreditField[] {
  return grant.missingFields.filter(field=>!protectedIdentityFields.has(field)&&(!field.startsWith('referenciaFamiliar')||grant.thirdPartyReferencesAuthorized))
}
function spec(field: CreditField): FieldSpec {
  if (protectedIdentityFields.has(field)) throw denied()
  return {field, ...catalogue[field as keyof typeof catalogue]}
}
function validDates(patch: ContinuationPatch, current: Record<string,unknown>, today: string): boolean {
  const date = (v: unknown) => {
    if (typeof v!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(v)) return null
    const n = Date.parse(v+'T00:00:00.000Z')
    return Number.isFinite(n)&&new Date(n).toISOString().slice(0,10)===v&&v<=today ? v : null
  }
  const birth=patch.clienteFechaNacimiento??current.clienteFechaNacimiento, issue=patch.clienteFechaExpedicion??current.clienteFechaExpedicion
  if ((!empty(birth)&&!date(birth))||(!empty(issue)&&!date(issue))) return false
  return empty(birth)||empty(issue)||String(issue)>=String(birth)
}
function parsePatch(value: unknown, fields: CreditField[], current: Record<string,unknown>, now: Date): ContinuationPatch|null {
  if (!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==fields.length||
      !fields.every(field=>Object.hasOwn(value,field))) return null
  const patch:ContinuationPatch={}
  for (const field of fields) {
    const kind=spec(field), raw=(value as Record<string,unknown>)[field]
    if (typeof raw!=='string'||!empty(current[field])||raw!==raw.normalize('NFC')||raw!==raw.trim()||!raw||raw.length>kind.maxLength||/[\x00-\x1f\x7f]/.test(raw)) return null
    if (kind.type==='tel'&&!/^\d{10}$/.test(raw)||kind.type==='email'&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)||field==='clienteDireccion'&&raw.length<5) return null
    patch[field]=raw
  }
  if (!validDates(patch,current,now.toISOString().slice(0,10))) return null
  const phones=['clienteTelefono','referenciaFamiliar1Telefono','referenciaFamiliar2Telefono'] as const
  const present=phones.map(field=>patch[field]??current[field]).filter(value=>typeof value==='string'&&value!=='')
  if(new Set(present).size!==present.length) return null
  return patch
}

export function createContinuationService(options:{enabled?:boolean;origin:string;approvedActDigest:string;store:ContinuationStore;
  authority:ContinuationAuthority;delivery:ContinuationDelivery;clock?:()=>Date}) {
  const origin=new URL(options.origin), clock=options.clock??(()=>new Date()), enabled=options.enabled===true
  if(origin.protocol!=='https:'||origin.origin!==options.origin||!isHash(options.approvedActDigest))throw denied()
  async function issue(request:ContinuationRequest,principal:unknown):Promise<{status:'issued'|'already-recorded'|'held'|'uncertain';continuationRef?:string;fields?:CreditField[];unsupportedFields?:CreditField[];delivery?:ContinuationDeliveryReceipt|null}>{
    if(!enabled||!request||Object.keys(request).length!==4||!isRef(request.caseRef,'')||!isRef(request.draftRef,'B')||!isRef(request.requestRef,'E')||!isRef(request.continuationRef,'N'))return {status:'held'}
    const now=clock(),grant=await options.authority.authorizeOperator(request,principal)
    if(!validGrant(grant,request,now,options.approvedActDigest))return {status:'held'}
    const fields=availableFields(grant),unsupportedFields=grant.missingFields.filter(field=>!fields.includes(field))
    if(!fields.length)return {status:'held',unsupportedFields}
    const token=randomBytes(32).toString('base64url'),continuationRef=request.continuationRef,expiresAt=new Date(Math.min(now.getTime()+continuationTtlMs,Date.parse(grant.expiresAt))).toISOString()
    const record:ContinuationRecord={request,grant,continuationRef,tokenHash:tokenHash(token),fields,issuedAt:now.toISOString(),expiresAt,state:'reserved',delivery:null,receipt:null}
    const reserved=await options.store.reserve(record)
    if(!reserved)return {status:'held'}
    if(!reserved.created)return {status:'already-recorded',continuationRef:reserved.record.continuationRef,fields:reserved.record.fields,delivery:reserved.record.delivery}
    try {
      const again=await options.authority.authorizeOperator(request,principal)
      if(!validGrant(again,request,clock(),options.approvedActDigest)||!same(grant,again)||clock().getTime()>=Date.parse(expiresAt))throw denied()
      const link=new URL(continuationPath,origin);link.hash=token
      const receipt=await options.delivery.deliver({caseRef:request.caseRef,consentRef:grant.consentRef,continuationRef,draftRef:request.draftRef,link:link.toString(),expiresAt})
      if(!isRef(receipt.deliveryRef,'D')||!['accepted','delivered'].includes(receipt.deliveryStatus)||!await options.store.recordDelivery(record,receipt))throw denied()
      return {status:'issued',continuationRef,fields,unsupportedFields,delivery:receipt}
    } catch { await options.store.recordDelivery(record,null).catch(()=>false);return {status:'uncertain'} }
  }
  async function withHolder<T>(token:unknown,principal:unknown,action:(tx:ContinuationTx,record:ContinuationRecord,draft:LockedDraft)=>Promise<T|null>):Promise<T|null>{
    if(!enabled||!tokenOK(token))return null
    return options.store.withToken(tokenHash(token),async(tx,record)=>{
      const now=clock();if(record.state!=='issued'||!record.delivery||Date.parse(record.expiresAt)<=now.getTime())return null
      const grant=await options.authority.authorizeHolder(record,principal)
      if(!validGrant(grant,record.request,now,options.approvedActDigest)||!same(grant,record.grant))return null
      const draft=await tx.lockDraft(record)
      if(!draft||record.fields.some(field=>!empty(draft.payload[field])))return null
      return action(tx,record,draft)
    })
  }
  return {
    issue,
    async describe(token:unknown,holderPrincipal:unknown):Promise<{fields:FieldSpec[]}|null>{
      return withHolder(token,holderPrincipal,async(_tx,record)=>({fields:record.fields.map(spec)}))
    },
    async submit(token:unknown,values:unknown,holderPrincipal:unknown):Promise<ContinuationReceipt|null>{
      return withHolder(token,holderPrincipal,async(tx,record,draft)=>{
        const patch=parsePatch(values,record.fields,draft.payload,clock());if(!patch)return null
        const remaining=await options.authority.validateLockedPatch(record,draft,patch)
        if(!exactList(remaining)||remaining.some(field=>record.fields.includes(field))||clock().getTime()>=Date.parse(record.expiresAt))return null
        const verified=await options.authority.authorizeHolder(record,holderPrincipal)
        if(!validGrant(verified,record.request,clock(),options.approvedActDigest)||!same(verified,record.grant))return null
        const base={eventRef:reference('E'),caseRef:record.request.caseRef,consentRef:record.grant.consentRef,draftRef:record.request.draftRef,
          continuationRef:record.continuationRef,completedFields:record.fields,remainingFieldCount:remaining.length,clientDataComplete:remaining.length===0,
          occurredAt:clock().toISOString()}
        // Only opaque evidence and field codes, never dates or other supplied values.
        const receipt={...base,evidenceDigest:hash(JSON.stringify([base,record.grant.authorizationDigest,record.grant.grantRevision,draft.updatedAt]))}
        return await tx.applyAndConsume(record,draft,patch,receipt)?receipt:null
      })
    },
  }
}
