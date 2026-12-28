import {createHash, createHmac, timingSafeEqual} from 'node:crypto'

export const shadowPath='/api/mfin/collections/shadow'
export const shadowSender='+573124085562'
export const shadowPageSize=20
const requestDomain='finser-collections-shadow-request-v1'
const responseDomain='finser-collections-shadow-response-v1'
const maxAgeMs=120_000
const refPattern=/^[A-Za-z0-9_-]{8,128}$/
const keyPattern=/^[A-Za-z0-9_-]{1,64}$/
const hex=/^[a-f0-9]{64}$/
const noncePattern=/^[a-f0-9]{32}$/
const cursorPattern=/^[A-Za-z0-9_-]{15,512}$/
const baseFields=['version','operation','requestRef','scopeRef','issuedAt']

export type SigningKey={id:string;secret:Uint8Array}
type Common={version:1;requestRef:string;scopeRef:string;issuedAt:string}
export type ShadowRequest=Common & ({operation:'shadow-readiness'} | {operation:'shadow-turns';cursor:string|null})
export type ShadowTurn={inboundRef:string;conversationRef:string;receivedAt:string;eventDigest:string;ownership:'diana-or-native';kind:'text'|'media'|'button'|'unknown'}
export type ShadowResult=
  {status:'ready';mode:'shadow';sender:typeof shadowSender;owner:'diana-or-native';sendingEnabled:false;feedEnabled:boolean} |
  {status:'read';observedAt:string;cursor:string|null;turns:ShadowTurn[]} |
  {status:'blocked';reason:'AUTH'|'INVALID'|'SCOPE'|'MODE'|'UNAVAILABLE'}
export type ShadowScope={scopeRef:string;sender:string;phoneNumberId:string;wabaId:string;workspaceId:string;agentId:string;agentChannelId:string;mode:'shadow';owner:'diana-or-native';feedEnabled:boolean;approvedAt:string;validUntil:string;observeSince:string}
export type ShadowPorts={readScope(scopeRef:string):Promise<ShadowScope|null>;readTurns(scope:ShadowScope,cursor:string|null):Promise<Extract<ShadowResult,{status:'read'}>|null>}
type SignedRequest={method:string;path:string;headers:Headers;body:Uint8Array}
type Envelope={version:1;requestRef:string;scopeRef:string;requestDigest:string;issuedAt:string;result:ShadowResult}

const exact=(value:unknown,fields:string[]):value is Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===fields.length&&fields.every(field=>Object.hasOwn(value,field))
export const shadowUtc=(value:unknown):value is string=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value
const ref=(value:unknown):value is string=>typeof value==='string'&&refPattern.test(value)
const cursor=(value:unknown):value is string|null=>value===null||typeof value==='string'&&cursorPattern.test(value)
const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex')
const validKey=(key:SigningKey)=>keyPattern.test(key.id)&&key.secret.byteLength===32&&key.secret.some(value=>value!==0)
function parseRequest(value:unknown):ShadowRequest|null{
  if(!value||typeof value!=='object'||!('operation' in value)) return null
  const operation=value.operation
  if(operation!=='shadow-readiness'&&operation!=='shadow-turns') return null
  const row:Record<string,unknown>=value as Record<string,unknown>
  if(!exact(row,operation==='shadow-turns'?[...baseFields,'cursor']:baseFields)||row.version!==1||!ref(row.requestRef)||!ref(row.scopeRef)||!shadowUtc(row.issuedAt)) return null
  if(operation==='shadow-turns'&&!cursor(row.cursor)) return null
  return row as ShadowRequest
}
function parseResult(value:unknown):ShadowResult|null{
  if(exact(value,['status','reason'])&&value.status==='blocked'&&['AUTH','INVALID','SCOPE','MODE','UNAVAILABLE'].includes(String(value.reason)))return value as ShadowResult
  if(exact(value,['status','mode','sender','owner','sendingEnabled','feedEnabled'])&&value.status==='ready'&&value.mode==='shadow'&&value.sender===shadowSender&&value.owner==='diana-or-native'&&value.sendingEnabled===false&&typeof value.feedEnabled==='boolean') return value as ShadowResult
  if(!exact(value,['status','observedAt','cursor','turns'])||value.status!=='read'||!shadowUtc(value.observedAt)||!cursor(value.cursor)||!Array.isArray(value.turns)||value.turns.length>shadowPageSize) return null
  if(!value.turns.every(item=>exact(item,['inboundRef','conversationRef','receivedAt','eventDigest','ownership','kind'])&&ref(item.inboundRef)&&ref(item.conversationRef)&&shadowUtc(item.receivedAt)&&item.receivedAt<=String(value.observedAt)&&typeof item.eventDigest==='string'&&hex.test(item.eventDigest)&&item.ownership==='diana-or-native'&&['text','media','button','unknown'].includes(String(item.kind))))return null
  if(new Set(value.turns.map(item=>item.inboundRef)).size!==value.turns.length) return null
  return value as ShadowResult
}
function requestSignature(key:SigningKey,timestamp:string,nonce:string,body:Uint8Array){
  return createHmac('sha256',key.secret).update([requestDomain,'POST',shadowPath,key.id,timestamp,nonce,hash(body)].join('\n')).digest('hex')
}
export function signShadowRequest(request:ShadowRequest,key:SigningKey,now:Date,nonce:string){
  if(!parseRequest(request)||!validKey(key)||!noncePattern.test(nonce)||Math.abs(now.getTime()-Date.parse(request.issuedAt))>maxAgeMs||request.issuedAt>now.toISOString()) throw new Error('Invalid shadow request.')
  const body=new TextEncoder().encode(JSON.stringify(request)),timestamp=now.toISOString()
  return {body,headers:new Headers({'content-type':'application/json','x-mfin-collections-key-id':key.id,'x-mfin-collections-timestamp':timestamp,'x-mfin-collections-nonce':nonce,'x-mfin-collections-signature':requestSignature(key,timestamp,nonce,body)})}
}
export function verifyShadowRequest(input:SignedRequest,key:SigningKey,now:Date):ShadowRequest|null{
  const timestamp=input.headers.get('x-mfin-collections-timestamp'),nonce=input.headers.get('x-mfin-collections-nonce'),signature=input.headers.get('x-mfin-collections-signature')
  if(input.method!=='POST'||input.path!==shadowPath||input.body.length===0||input.body.length>4096||input.headers.get('content-type')!=='application/json'||input.headers.get('x-mfin-collections-key-id')!==key.id||!validKey(key)||!shadowUtc(timestamp)||Math.abs(now.getTime()-Date.parse(timestamp))>maxAgeMs||!nonce||!noncePattern.test(nonce)||!signature||!hex.test(signature))return null
  if(!timingSafeEqual(Buffer.from(signature,'hex'),Buffer.from(requestSignature(key,timestamp,nonce,input.body),'hex')))return null
  try{
    const request=parseRequest(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(input.body)))
    return request&&request.issuedAt<=timestamp&&Math.abs(now.getTime()-Date.parse(request.issuedAt))<=maxAgeMs?request:null
  }catch{return null}
}
export function signShadowResponse(requestBody:Uint8Array,result:ShadowResult,key:SigningKey,now:Date){
  const request=parseRequest(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(requestBody)))
  if(!request||!parseResult(result)||!validKey(key)) throw new Error('Invalid shadow response.')
  const envelope:Envelope={version:1,requestRef:request.requestRef,scopeRef:request.scopeRef,requestDigest:hash(requestBody),issuedAt:now.toISOString(),result}
  const body=new TextEncoder().encode(JSON.stringify(envelope))
  const signature=createHmac('sha256',key.secret).update([responseDomain,key.id,hash(body)].join('\n')).digest('hex')
  return{body,headers:new Headers({'content-type':'application/json','x-mfin-collections-response-key-id':key.id,'x-mfin-collections-response-signature':signature})}
}
export function verifyShadowResponse(input:{body:Uint8Array;headers:Headers},requestBody:Uint8Array,key:SigningKey,now:Date):ShadowResult|null{
  const signature=input.headers.get('x-mfin-collections-response-signature')
  if(input.body.length===0||input.body.length>65_536||!validKey(key)||input.headers.get('content-type')!=='application/json'||input.headers.get('x-mfin-collections-response-key-id')!==key.id||!signature||!hex.test(signature))return null
  const expected=createHmac('sha256',key.secret).update([responseDomain,key.id,hash(input.body)].join('\n')).digest('hex')
  if(!timingSafeEqual(Buffer.from(signature,'hex'),Buffer.from(expected,'hex')))return null
  try{
    const request=parseRequest(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(requestBody)))
    const envelope:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(input.body))
    if(!request||!exact(envelope,['version','requestRef','scopeRef','requestDigest','issuedAt','result'])||envelope.version!==1||envelope.requestRef!==request.requestRef||envelope.scopeRef!==request.scopeRef||envelope.requestDigest!==hash(requestBody)||!shadowUtc(envelope.issuedAt)||envelope.issuedAt<request.issuedAt||Math.abs(now.getTime()-Date.parse(envelope.issuedAt))>maxAgeMs)return null
    return parseResult(envelope.result)
  }catch{return null}
}
export async function handleVerifiedShadowRequest(request:ShadowRequest,ports:ShadowPorts,now:Date):Promise<ShadowResult>{
  try{
    const scope=await ports.readScope(request.scopeRef)
    if(!scope||scope.scopeRef!==request.scopeRef||scope.sender!==shadowSender||scope.mode!=='shadow'||scope.owner!=='diana-or-native'||!/^\d{5,32}$/.test(scope.phoneNumberId)||!/^\d{5,32}$/.test(scope.wabaId)||!ref(scope.workspaceId)||!ref(scope.agentId)||!ref(scope.agentChannelId)||!shadowUtc(scope.approvedAt)||!shadowUtc(scope.validUntil)||!shadowUtc(scope.observeSince)||scope.approvedAt>now.toISOString()||scope.validUntil<=now.toISOString()||scope.observeSince<scope.approvedAt||scope.observeSince>now.toISOString())return{status:'blocked',reason:'SCOPE'}
    if(request.operation==='shadow-readiness')return{status:'ready',mode:'shadow',sender:shadowSender,owner:'diana-or-native',sendingEnabled:false,feedEnabled:scope.feedEnabled}
    if(!scope.feedEnabled)return{status:'blocked',reason:'MODE'}
    const result=await ports.readTurns(scope,request.cursor)
    if(!result||result.observedAt<scope.observeSince||result.observedAt>now.toISOString()||result.turns.some(turn=>turn.receivedAt<scope.observeSince)||!parseResult(result))return{status:'blocked',reason:'UNAVAILABLE'}
    return result
  }catch{return{status:'blocked',reason:'UNAVAILABLE'}}
}
