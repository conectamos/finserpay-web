import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { allHolderFields, basicFieldNames, optionalReferenceFields, requiredHolderFields, validFlowResidence, validateCompleteHolderData } from './whatsapp-finser-flow-fields'

export type FixtureScope = {version:1;fixtureOnly:true;caseRef:string;requestRef:string;recipientRef:string}
export type FixtureProvision = FixtureScope & {expiresAt:string}
type FixtureStatus = 'flow-waiting'|'protected-pending'|'ready-for-review'|'held'
type Source = 'existing'|'flow'|'finser'
type Data = {
  fields:Record<string,string>; sources:Record<string,Source>; referencesAuthorized:boolean
  delivery?:'tienda'|'domicilio';contact?:'whatsapp'|'llamada'
  flowDigest?:string;protectedDigest?:string
}
export type FixtureRow = {
  scope:FixtureScope; expiresAt:string; status:FixtureStatus;flowHash:string;secureHash:string|null;
  sealed:string
}
type Update<T>={row:FixtureRow;result:T}
export interface FixtureStore {
  provision<T>(scope:FixtureScope, create:()=>FixtureRow, operate:(row:FixtureRow)=>Update<T>):Promise<T>
  withScope<T>(scope:FixtureScope, operate:(row:FixtureRow)=>Update<T>):Promise<T>
  withToken<T>(stage:'flow'|'secure',hash:string, operate:(row:FixtureRow)=>Update<T>):Promise<T>
}
export class FixtureError extends Error{
  constructor(readonly code:'invalid'|'unavailable'|'conflict'|'expired'|'not-found'){super('Formulario ficticio no disponible.');this.name='FixtureError'}
}
const fail=(code:FixtureError['code']='invalid'):never=>{throw new FixtureError(code)}
export const fixtureQuote=Object.freeze({id:'LAB-COT-001',device:'iPhone 13 128GB (catálogo ficticio)',initial:500000,installments:24,paymentPerInstallment:98500})
export const fixtureRequiredSample=Object.freeze({
  clientePrimerApellido:'Demo',clienteTipoDocumento:'CEDULA_DE_CIUDADANIA',clienteDocumento:'990000009999999',
  clienteFechaExpedicion:'2020-06-12',clienteFechaNacimiento:'1996-05-15',clienteTelefono:'3000000000',
  clienteGenero:'PREFIERO_NO_DECIR',clienteEstadoCivil:'SOLTERO',clienteEstrato:'3',clienteDireccion:'Calle Ficticia 1-00 (LAB)',
})
export const fixtureReferenceSample=Object.freeze({
  referenciaFamiliar1Nombre:'Referencia Ficticia Uno',referenciaFamiliar1Parentesco:'Hermana',referenciaFamiliar1Telefono:'3000000001',
  referenciaFamiliar2Nombre:'Referencia Ficticia Dos',referenciaFamiliar2Parentesco:'Hermano',referenciaFamiliar2Telefono:'3000000002',
})
const validToken=/^[A-Za-z0-9_-]{43}$/
const TTL=20*60_000
const isRecord=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value)
const exact=(record:Record<string,unknown>,keys:readonly string[])=>Object.keys(record).length===keys.length&&keys.every(key=>Object.hasOwn(record,key))
export function canonicalFixture(value:unknown):string{
  if(isRecord(value))return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonicalFixture(value[key])).join(',')+'}'
  if(Array.isArray(value))return '['+value.map(canonicalFixture).join(',')+']'
  if(value===null||typeof value==='string'||typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value))return JSON.stringify(value)
  return fail()
}
const same=(left:string,right:string)=>{const a=Buffer.from(left),b=Buffer.from(right);return a.length===b.length&&timingSafeEqual(a,b)}
export function fixtureScope(value:unknown):FixtureScope{
  if(!isRecord(value)||!exact(value,['version','fixtureOnly','caseRef','requestRef','recipientRef'])||value.version!==1||value.fixtureOnly!==true||
    typeof value.caseRef!=='string'||!/^LAB-WF-[A-F0-9]{12}$/.test(value.caseRef)||
    typeof value.requestRef!=='string'||!/^LAB-FLOW-REQ-[a-f0-9]{32}$/.test(value.requestRef)||
    typeof value.recipientRef!=='string'||!/^LAB-RECIPIENT-[a-f0-9]{32}$/.test(value.recipientRef))return fail()
  return value as FixtureScope
}
export function parseFixtureProvision(value:unknown):FixtureProvision{
  if(!isRecord(value)||!Object.hasOwn(value,'expiresAt'))return fail()
  const {expiresAt,...rest}=value
  if(typeof expiresAt!=='string'||!Number.isFinite(Date.parse(expiresAt))||new Date(expiresAt).toISOString()!==expiresAt)return fail()
  return {...fixtureScope(rest),expiresAt}
}
const flowKeys=['quoteId','decision','consent','residenceConfirmed','clienteDepartamento','clienteCiudad','delivery','contact']
const resultSafety={creditChecks:0 as const,customerMessages:0 as const,identityVerified:false as const,creditApproved:false as const,saleClosed:false as const}
function fieldList(data:Data){return allHolderFields.filter(d=>Object.hasOwn(data.fields,d.name)).map(d=>({name:d.name,label:d.label,source:data.sources[d.name]}))}
function counts(data:Data){const requiredCount=data.referencesAuthorized?allHolderFields.length:requiredHolderFields.length,receivedCount=fieldList(data).length;return {requiredCount,receivedCount,remainingCount:requiredCount-receivedCount}}
function missing(data:Data){return requiredHolderFields.filter(d=>!Object.hasOwn(data.fields,d.name))}

export function createPersistentFinserFlowFixtureService(deps:{store:FixtureStore;keys:{token:Buffer;data:Buffer;receipt:Buffer};allowedScope?:FixtureScope;clock?:()=>Date}){
  const {store,keys}=deps,now=deps.clock??(()=>new Date())
  for(const key of Object.values(keys))if(key.length!==32||key.every(b=>b===0))throw Error('Invalid fixture key')
  if(new Set(Object.values(keys).map(k=>k.toString('hex'))).size!==3)throw Error('Fixture key separation required')
  function token(row:FixtureRow,stage:'flow'|'secure'){return createHmac('sha256',keys.token).update(canonicalFixture(['fixture-token-v1',row.scope,row.expiresAt,stage])).digest('base64url')}
  function hashToken(value:unknown){
    if(typeof value!=='string'||!validToken.test(value))return fail()
    return createHmac('sha256',keys.receipt).update('fixture-token-index-v1\0'+value).digest('hex')
  }
  function digest(value:unknown){return createHmac('sha256',keys.receipt).update('fixture-submission-v1\0'+canonicalFixture(value)).digest('hex')}
  function aad(row:FixtureRow){return Buffer.from(canonicalFixture(['finser-flow-fixture-custody-v1',row.scope,row.expiresAt,row.status,row.flowHash,row.secureHash]),'utf8')}
  function seal(row:FixtureRow,data:Data){
    const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',keys.data,iv),plain=Buffer.from(canonicalFixture(data))
    cipher.setAAD(aad(row))
    try{return Buffer.concat([iv,cipher.update(plain),cipher.final(),cipher.getAuthTag()]).toString('base64url')}finally{plain.fill(0)}
  }
  function unseal(row:FixtureRow):Data{
    if(!row.sealed||row.sealed.length>30000)return fail('unavailable')
    const bytes=Buffer.from(row.sealed,'base64url')
    if(bytes.length<29)return fail('unavailable')
    const decipher=createDecipheriv('aes-256-gcm',keys.data,bytes.subarray(0,12));decipher.setAAD(aad(row));decipher.setAuthTag(bytes.subarray(-16))
    let plain:Buffer
    try{plain=Buffer.concat([decipher.update(bytes.subarray(12,-16)),decipher.final()])}catch{return fail('unavailable')}
    try{return JSON.parse(plain.toString('utf8')) as Data}finally{plain.fill(0)}
  }
  function verifyScope(scope:FixtureScope){if(deps.allowedScope&&canonicalFixture(deps.allowedScope)!==canonicalFixture(scope))return fail('unavailable')}
  function current(row:FixtureRow){verifyScope(row.scope);if(now().getTime()>=Date.parse(row.expiresAt))return fail('expired');return unseal(row)}
  function update<T>(row:FixtureRow,data:Data,result:T):Update<T>{return {row:{...row,sealed:seal(row,data)},result}}
  function unchanged<T>(row:FixtureRow,result:T):Update<T>{return {row,result}}
  function create(scope:FixtureScope,expiresAt:string):FixtureRow{
    const row:FixtureRow={scope,expiresAt,status:'flow-waiting',flowHash:'',secureHash:null,sealed:''}
    row.flowHash=hashToken(token(row,'flow'))
    row.sealed=seal(row,{fields:{clientePrimerNombre:'Luna',clienteCorreo:'luna.demo@example.invalid'},sources:{clientePrimerNombre:'existing',clienteCorreo:'existing'},referencesAuthorized:false})
    return row
  }
  async function launch(raw:unknown){
    const {expiresAt,...scope}=parseFixtureProvision(raw),time=Date.parse(expiresAt)-now().getTime()
    verifyScope(scope)
    if(time<=0||time>TTL)return fail('expired')
    return store.provision(scope,()=>create(scope,expiresAt),row=>{
      current(row)
      if(row.expiresAt!==expiresAt)return fail('conflict')
      return unchanged(row,{...scope,flowToken:token(row,'flow'),expiresAt,quote:fixtureQuote})
    })
  }
  async function describeFlow(value:unknown){
    return store.withToken('flow',hashToken(value),row=>{
      const data=current(row),bothMissing=basicFieldNames.every(name=>!Object.hasOwn(data.fields,name))
      return unchanged(row,{status:row.status==='held'?'held' as const:data.flowDigest?'accepted' as const:'waiting' as const,quote:fixtureQuote,basicFields:bothMissing?requiredHolderFields.filter(d=>(basicFieldNames as readonly string[]).includes(d.name)):[],receivedFields:fieldList(data),...counts(data)})
    })
  }
  async function submitFlow(value:unknown,raw:unknown){
    return store.withToken('flow',hashToken(value),row=>{
      const data=current(row),inputDigest=digest(raw)
      const response=()=>({status:row.status==='held'?'held' as const:'accepted' as const,...counts(data),...(row.secureHash?{secureToken:token(row,'secure')}:{})})
      if(data.flowDigest){if(!same(data.flowDigest,inputDigest))return fail('conflict');return unchanged(row,response())}
      if(row.status!=='flow-waiting'||!isRecord(raw)||Object.keys(raw).some(key=>!flowKeys.includes(key))||raw.quoteId!==fixtureQuote.id||!['confirm','change','human','decline'].includes(String(raw.decision))||typeof raw.decision!=='string'||typeof raw.consent!=='boolean')return fail()
      if(raw.decision!=='confirm'||!raw.consent){row={...row,status:'held'};data.flowDigest=inputDigest;return update(row,data,response())}
      const hasResidence=Object.hasOwn(raw,'clienteDepartamento')||Object.hasOwn(raw,'clienteCiudad')
      if(hasResidence){
        if(raw.residenceConfirmed!==true||raw.clienteDepartamento!=='ANTIOQUIA'||raw.clienteCiudad!=='Medellín'||!validFlowResidence(raw.clienteDepartamento,raw.clienteCiudad))return fail()
        if(Object.hasOwn(data.fields,'clienteDepartamento')||Object.hasOwn(data.fields,'clienteCiudad'))return fail('conflict')
        data.fields.clienteDepartamento=raw.clienteDepartamento as string;data.fields.clienteCiudad=raw.clienteCiudad as string
        data.sources.clienteDepartamento='flow';data.sources.clienteCiudad='flow'
      }else if(Object.hasOwn(raw,'residenceConfirmed')&&raw.residenceConfirmed!==false)return fail()
      if(Object.hasOwn(raw,'delivery')){if(raw.delivery!=='tienda'&&raw.delivery!=='domicilio')return fail();data.delivery=raw.delivery}
      if(Object.hasOwn(raw,'contact')){if(raw.contact!=='whatsapp'&&raw.contact!=='llamada')return fail();data.contact=raw.contact}
      data.flowDigest=inputDigest
      row={...row,status:'protected-pending',secureHash:hashToken(token(row,'secure'))}
      return update(row,data,response())
    })
  }
  async function describeFinser(value:unknown){
    return store.withToken('secure',hashToken(value),row=>{
      const data=current(row)
      if(row.status!=='protected-pending'&&row.status!=='ready-for-review')return fail('unavailable')
      return unchanged(row,{status:row.status==='ready-for-review'?'received' as const:'waiting' as const,fields:missing(data),optionalReferences:row.status==='ready-for-review'?[]:optionalReferenceFields,receivedFields:fieldList(data),...counts(data)})
    })
  }
  async function submitFinser(value:unknown,raw:unknown){
    return store.withToken('secure',hashToken(value),row=>{
      const data=current(row),inputDigest=digest(raw)
      if(data.protectedDigest){if(!same(data.protectedDigest,inputDigest))return fail('conflict');return unchanged(row,{status:'received' as const,...counts(data)})}
      if(row.status!=='protected-pending'||!isRecord(raw)||!exact(raw,['fields','holderDeclared','referencesAuthorized'])||!isRecord(raw.fields)||raw.holderDeclared!==true||typeof raw.referencesAuthorized!=='boolean')return fail()
      const allowed=[...missing(data),...(raw.referencesAuthorized?optionalReferenceFields:[])]
      if(Object.keys(raw.fields).some(key=>Object.hasOwn(data.fields,key)))return fail('conflict')
      if(!exact(raw.fields,allowed.map(d=>d.name)))return fail()
      const samples:Record<string,string>={...fixtureRequiredSample,...fixtureReferenceSample,clienteDepartamento:'ANTIOQUIA',clienteCiudad:'Medellín'}
      const merged={...data.fields}
      // This remote fixture accepts only predefined synthetic identity data.
      for(const d of allowed){if(raw.fields[d.name]!==samples[d.name])return fail();merged[d.name]=samples[d.name]}
      if(!validateCompleteHolderData(merged,raw.referencesAuthorized,now())||!validFlowResidence(merged.clienteDepartamento,merged.clienteCiudad))return fail()
      data.fields=merged;data.referencesAuthorized=raw.referencesAuthorized;data.protectedDigest=inputDigest
      for(const d of allowed)data.sources[d.name]='finser'
      return update({...row,status:'ready-for-review'},data,{status:'received' as const,...counts(data)})
    })
  }
  async function status(raw:unknown){
    const scope=fixtureScope(raw)
    verifyScope(scope)
    return store.withScope(scope,row=>{
      const data=current(row)
      return unchanged(row,{...scope,status:row.status,...counts(data),observedAt:now().toISOString(),...(row.status==='protected-pending'?{secureToken:token(row,'secure')}:{}) ,...resultSafety})
    })
  }
  return {launch,describeFlow,submitFlow,describeFinser,submitFinser,status}
}
export type FinserFlowFixtureService=ReturnType<typeof createPersistentFinserFlowFixtureService>
