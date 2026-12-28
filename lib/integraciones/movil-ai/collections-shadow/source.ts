import {createCipheriv,createDecipheriv,createHmac,randomBytes} from 'node:crypto'
import {shadowPageSize,shadowUtc,type ShadowScope,type ShadowPorts,type ShadowTurn} from './protocol'

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const hex=/^[a-f0-9]{64}$/
type ScopeRow={scope_ref:string;sender:string;phone_number_id:string;waba_id:string;workspace_id:string;agent_id:string;agent_channel_id:string;mode:'shadow';owner:'diana-or-native';feed_enabled:boolean;approved_at:Date|string;valid_until:Date|string;observe_since:Date|string}
type EventRow={event_key:string;conversation_key:string;verified_at:Date|string;message_at:Date|string;fingerprint:string}
type Position={at:string;id:string}
export type ShadowReadSource={scope(ref:string):Promise<ScopeRow|null>;turns(scopeRef:string,afterAt:string|null,afterId:string|null,observedAt:string):Promise<EventRow[]>}
const iso=(v:Date|string)=>v instanceof Date?v.toISOString():v
const unavailable=()=>new Error('Shadow source unavailable.')
const positionValid=(v:unknown):v is Position=>!!v&&typeof v==='object'&&Object.keys(v).length===2&&'at' in v&&'id' in v&&shadowUtc(v.at)&&typeof v.id==='string'&&uuid.test(v.id)
function makeReference(key:Uint8Array,scope:ShadowScope,purpose:string,payload:string){
  return createHmac('sha256',key).update(JSON.stringify(['finser-shadow-ref-v1',scope.scopeRef,scope.phoneNumberId,purpose,payload])).digest('hex')
}
function aad(scope:ShadowScope){return Buffer.from(JSON.stringify(['finser-shadow-cursor-v1',scope.scopeRef,scope.observeSince,scope.phoneNumberId,scope.wabaId]),'utf8')}
function encodeCursor(key:Uint8Array,scope:ShadowScope,position:Position){
  const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,nonce)
  cipher.setAAD(aad(scope))
  const encrypted=Buffer.concat([cipher.update(JSON.stringify(position),'utf8'),cipher.final()])
  return Buffer.concat([nonce,cipher.getAuthTag(),encrypted]).toString('base64url')
}
function decodeCursor(key:Uint8Array,scope:ShadowScope,value:string){
  try{
    if(!/^[A-Za-z0-9_-]{15,512}$/.test(value))throw unavailable()
    const packed=Buffer.from(value,'base64url')
    if(packed.toString('base64url')!==value||packed.length<29)throw unavailable()
    const decipher=createDecipheriv('aes-256-gcm',key,packed.subarray(0,12))
    decipher.setAAD(aad(scope));decipher.setAuthTag(packed.subarray(12,28))
    const position:unknown=JSON.parse(Buffer.concat([decipher.update(packed.subarray(28)),decipher.final()]).toString('utf8'))
    if(!positionValid(position)||position.at<scope.observeSince)throw unavailable()
    return position
  }catch{throw unavailable()}
}

/** Source projects only verified inbound-event references. No text/PII, credit
 * record, conversation claim or delivery execution is exposed. Ciphertext cursor
 * binds the scope and prevents arbitrary seeks into other scopes. */
export function createShadowPorts(source:ShadowReadSource,key:Uint8Array,now:Date):ShadowPorts{
  if(key.byteLength!==32||key.every(value=>value===0))throw unavailable()
  return {
    async readScope(ref){
      const row=await source.scope(ref)
      if(!row||row.scope_ref!==ref)return null
      return{scopeRef:row.scope_ref,sender:row.sender,phoneNumberId:row.phone_number_id,wabaId:row.waba_id,workspaceId:row.workspace_id,agentId:row.agent_id,agentChannelId:row.agent_channel_id,mode:row.mode,owner:row.owner,feedEnabled:row.feed_enabled,approvedAt:iso(row.approved_at),validUntil:iso(row.valid_until),observeSince:iso(row.observe_since)}
    },
    async readTurns(scope,value){
      const after=value===null?null:decodeCursor(key,scope,value),observedAt=now.toISOString()
      if(after&&after.at>observedAt)throw unavailable()
      const rows=await source.turns(scope.scopeRef,after?.at??null,after?.id??null,observedAt)
      if(rows.length>shadowPageSize)throw unavailable()
      let position=after
      const turns:ShadowTurn[]=[]
      for(const row of rows){
        const at=iso(row.verified_at),receivedAt=iso(row.message_at)
        if(!uuid.test(row.event_key)||!uuid.test(row.conversation_key)||!hex.test(row.fingerprint)||!shadowUtc(at)||!shadowUtc(receivedAt)||at<scope.observeSince||at>observedAt||receivedAt<scope.observeSince||receivedAt>observedAt||position&&(position.at>at||position.at===at&&position.id>=row.event_key))throw unavailable()
        position={at,id:row.event_key}
        turns.push({inboundRef:makeReference(key,scope,'inbound',row.event_key),conversationRef:makeReference(key,scope,'conversation',row.conversation_key),receivedAt,eventDigest:makeReference(key,scope,'digest',JSON.stringify([row.event_key,row.fingerprint,receivedAt])),ownership:'diana-or-native',kind:'unknown'})
      }
      // Empty pages retain the exact cursor. No backfill or automatic replay.
      return{status:'read',observedAt,cursor:turns.length&&position?encodeCursor(key,scope,position):value,turns}
    }
  }
}
