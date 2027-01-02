import catalog from './sara-economic-copy.json'
import sofiaCopy from './sofia-commercial-copy.json'
import socialVocabulary from './dapta-social-words.json'
import type {NativeRow,OwnerContext} from './executor'

// Dapta receives only synthetic public descriptors. A model answer is never
// authority to disclose credit information, change an operation or send a turn.
const syntheticMessages:Record<string,string>={
  hello:'Hola',morning:'Buenos días',afternoon:'Buenas tardes',evening:'Buenas noches',
  hello_wellness:'Hola, ¿cómo estás?',morning_wellness:'Buenos días, ¿cómo estás?',
  afternoon_wellness:'Buenas tardes, ¿cómo estás?',evening_wellness:'Buenas noches, ¿cómo estás?',
  clarification:'No entiendo',clarification_again:'No entiendo qué hacer',
}
// Sofia's commercial question is kept verbatim. Dapta may only compose a
// short social introduction before these exact generic questions, never a
// price, product-specific answer, contact, stock or financial proposition.
const commercialOpenings={
  sales_ask_model:sofiaCopy.askModel,sales_ask_mode:sofiaCopy.askMode,
  sales_ask_variant:sofiaCopy.askVariant,sales_ask_condition:sofiaCopy.askCondition,
  sales_ask_capacity:sofiaCopy.askCapacity,
}

// Must be identical to the SQL admission/settlement vocabulary. No digits,
// financial terms, names, URLs, emoji, line breaks or unreviewed words.
const socialWords=new Set(socialVocabulary)
function socialText(value:unknown,maxLength:number):value is string{
  if(typeof value!=='string'||value.length<2||value.length>maxLength||
     value!==value.trim()||value!==value.normalize('NFC')||!/^[a-zA-ZáéíóúüñÁÉÍÓÚÜÑ ¿?¡!,.;'-]+$/.test(value))return false
  const words=value.toLowerCase().match(/[a-záéíóúüñ]+/g)
  return !!words?.length&&words.every(word=>socialWords.has(word))
}
export function saraDaptaSocialReply(kind:string,value:unknown):value is string{
  return (kind==='greeting'||kind==='clarification')&&socialText(value,160)
}
function sofiaDaptaPrefix(value:unknown):value is string{
  return socialText(value,80)&&!/[¿?]/.test(value)
}
export function sofiaDaptaSalesReply(value:unknown):value is string{
  if(typeof value!=='string')return false
  const parts=value.split('\n\n')
  return parts.length===2&&sofiaDaptaPrefix(parts[0])&&Object.values(commercialOpenings).includes(parts[1])
}
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const integer=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)
const exact=(value:unknown,keys:string[]):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key))
type ModelOperation='dapta-admit'|'dapta-settle'
type Query=(operation:ModelOperation,sql:string,params:unknown[])=>Promise<unknown[]>
type Input={enabled:boolean;flowUrl:string|undefined;dailyCredits:number;query:Query;fetchImpl?:typeof fetch;timeoutMs?:number}
const bodyLimit=2048
export const saraDaptaMaxCallCredits=10
export const saraDaptaMaxDailyCredits=10000

function approvedDescriptor(row:NativeRow){
  if(!uuid.test(row.inbound_id)||!integer(row.conversation_version)||row.conversation_version<1||
    row.source_digest!==undefined||row.document_digest!==undefined)return null
  if(row.action_kind==='sales'){
    const opening=Object.entries(commercialOpenings).find(([,baseline])=>baseline===row.reply_text)
    return opening?{descriptor:opening[0],actor:'sofia' as const,message:'Hola'}:null
  }
  const entry=catalog.find(item=>item.kind===row.action_kind&&item.baselines.includes(row.reply_text))
  if(!entry||!Object.hasOwn(syntheticMessages,entry.descriptor))return null
  return {descriptor:entry.descriptor,actor:'sara' as const,message:syntheticMessages[entry.descriptor]}
}
export const saraDaptaCandidate=(row:NativeRow)=>approvedDescriptor(row)!==null

type DaptaEnvelope={version:1;intent:string;reply:unknown}
type DaptaDialogueEnvelope={version:2|3;intent:string;lead:unknown;closing:unknown}
async function readDaptaJson(response:Response):Promise<unknown>{
  const media=response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  const length=response.headers.get('content-length')
  if(!response.ok||media!=='application/json'||length!==null&&(!/^\d+$/.test(length)||Number(length)>bodyLimit))return null
  const reader=response.body?.getReader()
  if(!reader)return null
  const chunks:Uint8Array[]=[];let total=0
  try{
    for(;;){
      const {done,value}=await reader.read()
      if(done)break
      total+=value.byteLength
      if(total>bodyLimit)return null
      chunks.push(value)
    }
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))) as unknown
  }finally{void reader.cancel().catch(()=>{})}
}
async function readDaptaEnvelope(response:Response):Promise<DaptaEnvelope|null>{
  const value=await readDaptaJson(response)
  if(!exact(value,['result'])||!exact(value.result,['version','intent','reply'])||value.result.version!==1||
     typeof value.result.intent!=='string')return null
  return {version:1,intent:value.result.intent,reply:value.result.reply}
}
async function readDaptaDialogueEnvelope(response:Response):Promise<DaptaDialogueEnvelope|null>{
  const value=await readDaptaJson(response)
  if(!exact(value,['result'])||!exact(value.result,['version','intent','lead','closing'])||(value.result.version!==2&&value.result.version!==3)||
     typeof value.result.intent!=='string')return null
  return {version:value.result.version,intent:value.result.intent,lead:value.result.lead,closing:value.result.closing}
}

type DaptaTransportConfig={enabled:boolean;flowUrl:string|undefined;fetchImpl?:typeof fetch;timeoutMs?:number}
/** Exact provider endpoint and transport shared by all conversational contracts. */
function createDaptaTransport<T>(input:DaptaTransportConfig,decode:(response:Response)=>Promise<T|null>){
  const {enabled,flowUrl}=input,fetchImpl=input.fetchImpl??fetch,timeoutMs=input.timeoutMs??6000
  if(!enabled||typeof flowUrl!=='string'||flowUrl.length>2048||flowUrl!==flowUrl.trim()||
     !integer(timeoutMs)||timeoutMs<1||timeoutMs>8000||typeof fetchImpl!=='function')return null
  let endpoint:URL
  try{endpoint=new URL(flowUrl)}catch{return null}
  if(endpoint.origin!=='https://api.dapta.ai'||endpoint.username||endpoint.password||endpoint.hash||
     endpoint.pathname!=='/api/7496b9a3ee788b2c/finser-pay-motor-conversacional-movil-ai-produccion'||
     !/^\?x-api-key=Il1GJ-[A-Za-z0-9-]{38}$/.test(endpoint.search))return null
  // Dapta accepts the same flow key in its HTTP header. Avoid putting it in
  // the outbound URL, where transport and reverse-proxy logging can retain it.
  const apiKey=endpoint.searchParams.get('x-api-key')!
  endpoint.search=''
  return async (body:string):Promise<T|null>=>{
    if(typeof body!=='string'||Buffer.byteLength(body,'utf8')>bodyLimit)return null
    const controller=new AbortController()
    let timer:ReturnType<typeof setTimeout>|undefined
    try{
      const deadline=new Promise<null>(resolve=>{timer=setTimeout(()=>{controller.abort();resolve(null)},timeoutMs)})
      const send=(async()=>decode(await fetchImpl(endpoint.toString(),{method:'POST',redirect:'error',cache:'no-store',
        signal:controller.signal,headers:{'content-type':'application/json',accept:'application/json','x-api-key':apiKey},body})))()
      return await Promise.race([send,deadline])
    }catch{return null}
    finally{if(timer)clearTimeout(timer);controller.abort()}
  }
}
export function createSaraDaptaTransport(input:DaptaTransportConfig){
  return createDaptaTransport(input,readDaptaEnvelope)
}
export function createSaraDaptaDialogueTransport(input:DaptaTransportConfig){
  return createDaptaTransport(input,readDaptaDialogueEnvelope)
}

export function createSaraDaptaModel(input:Input){
  const {dailyCredits,query}=input
  if(!integer(dailyCredits)||dailyCredits<saraDaptaMaxCallCredits||dailyCredits>saraDaptaMaxDailyCredits||typeof query!=='function')return null
  const post=createSaraDaptaTransport(input)
  if(!post)return null
  return {
    async prepare(owner:OwnerContext,row:NativeRow):Promise<boolean>{
      const approved=approvedDescriptor(row)
      if(!approved)return false
      const {descriptor,actor,message}=approved
      const payload=JSON.stringify({version:1,actor,messages:[{role:'user',text:message}]})
      const body=JSON.stringify({payload})
      if(Buffer.byteLength(body,'utf8')>bodyLimit)return false
      const ownerArgs=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
      let reservation:string
      try{
        const result=await query('dapta-admit','SELECT * FROM movil_collections_live.sara_dapta_admit($1,$2,$3,$4::uuid,$5,$6,$7::bigint)',
          [...ownerArgs,row.inbound_id,row.conversation_version,descriptor,dailyCredits])
        const admitted=result.length===1?result[0]:null
        if(!exact(admitted,['reservation_ref'])||typeof admitted.reservation_ref!=='string'||!uuid.test(admitted.reservation_ref))return false
        reservation=admitted.reservation_ref
      }catch{return false}
      const answer=await post(body)
      const reply=answer&&answer.intent===(row.action_kind==='clarification'?'unknown':'greeting')&&
        (row.action_kind==='sales'?sofiaDaptaPrefix(answer.reply):saraDaptaSocialReply(row.action_kind,answer.reply))?answer.reply as string:null
      try{
        const result=await query('dapta-settle','SELECT movil_collections_live.sara_dapta_settle($1,$2,$3,$4::uuid,$5) AS chosen',
          [...ownerArgs,reservation,reply])
        return result.length===1&&exact(result[0],['chosen'])&&result[0].chosen===true
      }catch{return false}
    }
  }
}
