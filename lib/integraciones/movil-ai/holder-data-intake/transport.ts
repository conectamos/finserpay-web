import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto'
import {holderInvitePath,holderStatusPath,hex,keyId,utc} from './service'

export const holderChannels=['movil-holder-data-invite-to-finser','finser-holder-data-invite-receipt-to-movil','movil-holder-data-status-to-finser','finser-holder-data-status-to-movil'] as const
export type HolderChannel=typeof holderChannels[number]
export type HolderSigningKey={id:string;secret:Uint8Array}
export type HolderKeys=Record<HolderChannel,HolderSigningKey>
const maxBody=16_384
const channelPath=(channel:HolderChannel)=>channel===holderChannels[0]||channel===holderChannels[1]?holderInvitePath:holderStatusPath
const noncePattern=/^[a-f0-9]{32}$/
const validKey=(key:HolderSigningKey)=>keyId(key.id)&&key.secret.byteLength===32&&!key.secret.every(x=>x===0)
function signature(channel:HolderChannel,key:HolderSigningKey,timestamp:string,nonce:string,body:Uint8Array){
  return createHmac('sha256',key.secret).update(['mfin-delivery-v1','POST',channelPath(channel),channel,key.id,timestamp,nonce,createHash('sha256').update(body).digest('hex')].join('\n')).digest('hex')
}
export async function boundedJsonBody(request:Request,max=maxBody):Promise<Uint8Array|null>{
  const length=request.headers.get('content-length');if(request.headers.get('content-type')!=='application/json'||length!==null&&(!/^\d+$/.test(length)||Number(length)>max))return null
  const reader=request.body?.getReader();if(!reader)return null
  try{const chunks:Uint8Array[]=[];let total=0;for(;;){const next=await reader.read();if(next.done)break;total+=next.value.byteLength;if(total>max){await reader.cancel();return null}chunks.push(next.value)}return total>=2&&(length===null||Number(length)===total)?Buffer.concat(chunks,total):null}
  catch{return null}finally{reader.releaseLock()}
}
export function signHolderDelivery(channel:HolderChannel,key:HolderSigningKey,payload:unknown,now=new Date(),nonce=randomBytes(16).toString('hex')){
  if(!holderChannels.includes(channel)||!validKey(key)||!noncePattern.test(nonce)||!Number.isFinite(now.getTime()))throw Error('Transporte no disponible.')
  const data=JSON.stringify(payload);if(!data)throw Error('Transporte no disponible.')
  const body=Buffer.from(data,'utf8');if(body.length>maxBody)throw Error('Transporte no disponible.')
  const timestamp=now.toISOString()
  return {body,headers:new Headers({'content-type':'application/json','x-mfin-channel':channel,'x-mfin-key-id':key.id,'x-mfin-timestamp':timestamp,'x-mfin-nonce':nonce,'x-mfin-signature':signature(channel,key,timestamp,nonce,body)})}
}
export function verifyHolderDelivery<T>(channel:HolderChannel,key:HolderSigningKey,headers:Headers,body:Uint8Array,parse:(v:unknown)=>T|null,now=new Date()):T|null{
  if(!holderChannels.includes(channel)||!validKey(key)||headers.get('content-type')!=='application/json'||headers.get('x-mfin-channel')!==channel||headers.get('x-mfin-key-id')!==key.id||body.length<2||body.length>maxBody)return null
  const timestamp=headers.get('x-mfin-timestamp'),nonce=headers.get('x-mfin-nonce')??'',mac=headers.get('x-mfin-signature')
  if(!utc(timestamp)||!Number.isFinite(now.getTime())||Math.abs(Date.parse(timestamp)-now.getTime())>300_000||!noncePattern.test(nonce)||!hex(mac))return null
  try{if(!timingSafeEqual(Buffer.from(mac,'hex'),Buffer.from(signature(channel,key,timestamp,nonce,body),'hex')))return null
    const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(body),decoded=JSON.parse(raw)
    return JSON.stringify(decoded)===raw?parse(decoded):null
  }catch{return null}
}
