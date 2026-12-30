import {readFileSync} from 'node:fs'

const providerPath='/api/7496b9a3ee788b2c/finser-pay-motor-conversacional-movil-ai-produccion'
const responseLimit=2048
const socialWords=new Set(JSON.parse(readFileSync(new URL('../../lib/integraciones/movil-ai/collections-live/dapta-social-words.json',import.meta.url),'utf8')))

function exact(value,keys){
  return value!==null&&typeof value==='object'&&!Array.isArray(value)&&
    Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key))
}

function validGreeting(value,actor){
  if(!exact(value,['result'])||!exact(value.result,['version','intent','reply'])||
    value.result.version!==1||value.result.intent!=='greeting')return false
  const text=value.result.reply
  if(typeof text!=='string'||text.length<2||text.length>(actor==='sofia'?80:160)||
    text!==text.trim()||text!==text.normalize('NFC')||!/^[a-zA-ZáéíóúüñÁÉÍÓÚÜÑ ¿?¡!,.;'-]+$/.test(text)||
    (actor==='sofia'&&/[¿?]/.test(text)))return false
  const words=text.toLowerCase().match(/[a-záéíóúüñ]+/g)
  return !!words?.length&&words.every(word=>socialWords.has(word))
}

async function readJson(response){
  const media=response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  const length=response.headers.get('content-length')
  if(!response.ok||media!=='application/json'||length!==null&&(!/^\d+$/.test(length)||Number(length)>responseLimit))return null
  const reader=response.body?.getReader()
  if(!reader)return null
  let size=0
  const chunks=[]
  try{
    for(;;){
      const {value,done}=await reader.read()
      if(done)break
      size+=value.byteLength
      if(size>responseLimit)return null
      chunks.push(value)
    }
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))
  }finally{void reader.cancel().catch(()=>{})}
}

// This deployment proof exercises the dedicated provider with fictitious,
// public greetings only, independently from the resident WhatsApp worker.
export async function verifyDaptaProvider({env=process.env,fetchImpl=fetch}={}){
  let endpoint
  try{endpoint=new URL(env.FINSER_MOVIL_SARA_DAPTA_FLOW_URL??'')}
  catch{throw Error('Dapta provider configuration unavailable')}
  const timeout=Number(env.FINSER_MOVIL_SARA_DAPTA_TIMEOUT_MS??6000)
  if(endpoint.origin!=='https://api.dapta.ai'||endpoint.pathname!==providerPath||endpoint.username||
    endpoint.password||endpoint.hash||!/^\?x-api-key=Il1GJ-[A-Za-z0-9-]{38}$/.test(endpoint.search)||
    !Number.isInteger(timeout)||timeout<1||timeout>8000)throw Error('Dapta provider configuration unavailable')
  const apiKey=endpoint.searchParams.get('x-api-key')
  endpoint.search=''

  async function probe(actor){
    const start=Date.now(),controller=new AbortController()
    let timer
    try{
      const deadline=new Promise(resolve=>{timer=setTimeout(()=>{controller.abort();resolve(null)},timeout)})
      const payload=JSON.stringify({version:1,actor,messages:[{role:'user',text:'Hola'}]})
      const request=(async()=>readJson(await fetchImpl(endpoint.toString(),{
        method:'POST',redirect:'error',cache:'no-store',signal:controller.signal,
        headers:{'content-type':'application/json',accept:'application/json','x-api-key':apiKey},
        body:JSON.stringify({payload}),
      })))()
      const value=await Promise.race([request,deadline])
      if(!validGreeting(value,actor))throw Error('Dapta provider greeting unavailable')
      return Date.now()-start
    }catch{throw Error('Dapta provider synthetic verification failed')}
    finally{if(timer)clearTimeout(timer);controller.abort()}
  }
  const actors=['sara','sofia']
  const times=await Promise.all(actors.map(probe))
  return {verified:true,actors,maxObservedMs:Math.max(...times)}
}

// Exercise the existing private provider contract before granting contextual routing.
// Every message is fictitious, public and independent of customer conversations.
export async function verifyDaptaContextProvider({env=process.env,fetchImpl=fetch}={}){
  let endpoint
  try{endpoint=new URL(env.FINSER_MOVIL_SARA_DAPTA_FLOW_URL??'')}
  catch{throw Error('Dapta context provider configuration unavailable')}
  const timeout=Number(env.FINSER_MOVIL_SARA_DAPTA_TIMEOUT_MS??6000)
  if(endpoint.origin!=='https://api.dapta.ai'||endpoint.pathname!==providerPath||endpoint.username||
    endpoint.password||endpoint.hash||!/^\?x-api-key=Il1GJ-[A-Za-z0-9-]{38}$/.test(endpoint.search)||
    !Number.isInteger(timeout)||timeout<1||timeout>8000)throw Error('Dapta context provider configuration unavailable')
  const apiKey=endpoint.searchParams.get('x-api-key')
  endpoint.search=''
  const cases=[
    {intent:'payoff',messages:[{role:'assistant',text:'Hola, con gusto te ayudo.'},{role:'user',text:'Quiero revisar mi crédito.'},{role:'assistant',text:'¿Quieres consultar las cuotas o liquidar el crédito?'},{role:'user',text:'Estoy pensando en pagar.'},{role:'assistant',text:'Puedo ayudarte a revisar el saldo o la liquidación.'},{role:'user',text:'¿Y cuánto sería para liquidar hoy?'}]},
    {intent:'payment-methods',messages:[{role:'assistant',text:'¿Quieres pagar la cuota o liquidar la deuda?'},{role:'user',text:'Voy a pagar cuota.'}]},
    {intent:'extension',messages:[{role:'user',text:'Quiero solicitar una prórroga.'},{role:'assistant',text:'¿Quieres solicitar una prórroga de uno o dos días?'},{role:'user',text:'Dos días por favor.'}]},
  ]
  async function probe({intent,messages}){
    const started=Date.now(),controller=new AbortController()
    let timer
    try{
      const deadline=new Promise(resolve=>{timer=setTimeout(()=>{controller.abort();resolve(null)},timeout)})
      const body=JSON.stringify({payload:JSON.stringify({version:1,actor:'sara',messages})})
      const response=(async()=>readJson(await fetchImpl(endpoint.toString(),{
        method:'POST',redirect:'error',cache:'no-store',signal:controller.signal,
        headers:{'content-type':'application/json',accept:'application/json','x-api-key':apiKey},body,
      })))()
      const value=await Promise.race([response,deadline])
      if(!exact(value,['result'])||!exact(value.result,['version','intent','reply'])||
        value.result.version!==1||value.result.intent!==intent||value.result.reply!==null)throw Error('Unexpected contextual intent')
      return Date.now()-started
    }catch{throw Error('Dapta context synthetic verification failed')}
    finally{if(timer)clearTimeout(timer);controller.abort()}
  }
  const times=await Promise.all(cases.map(probe))
  return {verified:true,intents:cases.map(item=>item.intent),maxObservedMs:Math.max(...times)}
}
