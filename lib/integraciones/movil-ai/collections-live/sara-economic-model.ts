import catalog from './sara-economic-copy.json'
import type {NativeRow,OwnerContext} from './executor'

export const saraModelMaxDailyNanos=1_000_000_000
export const saraModelMaxCallNanos=3_648_000
const inputLimit=4096,outputLimit=128,bodyLimit=3584
const endpoint='https://api.openai.com/v1/responses'
const model='gpt-5.4-mini-2026-03-17'
type Operation='model-admit'|'model-settle'
type Query=(operation:Operation,sql:string,params:unknown[])=>Promise<unknown[]>
type Entry=typeof catalog[number]
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const integer=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0
const plain=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value)
const exact=(value:unknown,keys:string[]):value is Record<string,unknown>=>plain(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key))

// Output remains a finite, reviewed local variant. No caller-supplied text,
// native identifiers, financial context, history or tools reach OpenAI.
const system='Elige el saludo o la pregunta más natural para un cliente colombiano. Recibes únicamente una categoría pública y dos frases ya aprobadas. Devuelve exactamente {"choice":"a"} o {"choice":"b"}. No redactes contenido nuevo ni tomes decisiones comerciales o financieras.'
const schema={type:'object',properties:{choice:{type:'string',enum:['a','b']}},required:['choice'],additionalProperties:false}
const cost=(input:number,output:number)=>input*750+output*4500
const find=(kind:string,body:string)=>catalog.find(entry=>entry.kind===kind&&entry.baselines.includes(body))
export const saraEconomicVariant=(kind:string,body:string)=>catalog.some(entry=>entry.kind===kind&&entry.variants.includes(body))

function modelResult(value:unknown):{actual:number|null;choice:string|null}{
  if(!plain(value)||!plain(value.usage))return {actual:null,choice:null}
  const {input_tokens:input,output_tokens:output,total_tokens:total}=value.usage
  if(!integer(input)||!integer(output)||!integer(total)||input+output!==total||!integer(cost(input,output)))return {actual:null,choice:null}
  const actual=cost(input,output)
  if(input>inputLimit||output>outputLimit||value.status!=='completed'||!Array.isArray(value.output)||value.output.length!==1)return {actual,choice:null}
  const message=value.output[0]
  if(!plain(message)||message.type!=='message'||message.role!=='assistant'||message.status!=='completed'||
     !Array.isArray(message.content)||message.content.length!==1)return {actual,choice:null}
  const item=message.content[0]
  if(!plain(item)||item.type!=='output_text'||typeof item.text!=='string'||!/^\s*\{\s*"choice"\s*:\s*"[ab]"\s*\}\s*$/.test(item.text))
    return {actual,choice:null}
  const decision:unknown=JSON.parse(item.text)
  return {actual,choice:exact(decision,['choice'])&&typeof decision.choice==='string'?decision.choice:null}
}

export function createSaraEconomicModel(input:{
  enabled:boolean;apiKey:string|undefined;limitNanodollars:number;query:Query;fetchImpl?:typeof fetch;timeoutMs?:number
}){
  const {enabled,apiKey,limitNanodollars,query}=input,fetchImpl=input.fetchImpl??fetch,timeoutMs=input.timeoutMs??4000
  if(!enabled||typeof apiKey!=='string'||!/^sk-[A-Za-z0-9_-]{12,500}$/.test(apiKey)||
    !integer(limitNanodollars)||limitNanodollars<saraModelMaxCallNanos||limitNanodollars>saraModelMaxDailyNanos||
    !integer(timeoutMs)||timeoutMs<1||timeoutMs>4000||typeof query!=='function'||typeof fetchImpl!=='function')return null
  function request(entry:Entry){
    const data=JSON.stringify({descriptor:entry.descriptor,options:{a:entry.variants[0],b:entry.variants[1]}})
    return JSON.stringify({model,reasoning:{effort:'none'},store:false,
      input:[{role:'system',content:system},{role:'user',content:data}],
      max_output_tokens:outputLimit,text:{format:{type:'json_schema',name:'sara_public_choice',strict:true,schema}}})
  }
  return {
    async prepare(owner:OwnerContext,row:NativeRow):Promise<boolean>{
      if(!uuid.test(row.inbound_id)||!integer(row.conversation_version)||row.conversation_version<1||
        row.source_digest!==undefined||row.document_digest!==undefined)return false
      const entry=find(row.action_kind,row.reply_text)
      if(!entry)return false
      const body=request(entry)
      if(Buffer.byteLength(body,'utf8')>bodyLimit)return false
      let reservation:string|null=null
      let actual:number|null=null,choice:string|null=null
      const ownerArgs=[owner.scopeRef,owner.ownerRevision,owner.proofDigest]
      try{
        const result=await query('model-admit','SELECT * FROM movil_collections_live.sara_model_admit($1,$2,$3,$4::uuid,$5,$6,$7::bigint)',
          [...ownerArgs,row.inbound_id,row.conversation_version,entry.descriptor,limitNanodollars])
        const admitted=result.length===1?result[0]:null
        if(!exact(admitted,['reservation_ref'])||typeof admitted.reservation_ref!=='string'||!uuid.test(admitted.reservation_ref))return false
        reservation=admitted.reservation_ref
      }catch{return false}
      const controller=new AbortController()
      let timer:ReturnType<typeof setTimeout>|undefined
      try{
        const deadline=new Promise<never>((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(Error('model-deadline'))},timeoutMs)})
        const send=(async()=>{
          const response=await fetchImpl(endpoint,{method:'POST',redirect:'error',signal:controller.signal,
            headers:{'content-type':'application/json',authorization:'Bearer '+apiKey},body})
          if(!response.ok)throw Error('model-unavailable')
          return response.json()
        })()
        const checked=modelResult(await Promise.race([send,deadline]))
        actual=checked.actual
        choice=checked.choice
      }catch{/* Preserve maximum reservation on uncertain provider usage. */}
      finally{if(timer)clearTimeout(timer)}
      try{
        const result=await query('model-settle','SELECT movil_collections_live.sara_model_settle($1,$2,$3,$4::uuid,$5::bigint,$6) AS chosen',
          [...ownerArgs,reservation,actual,choice])
        return result.length===1&&exact(result[0],['chosen'])&&result[0].chosen===true
      }catch{return false}
    }
  }
}
