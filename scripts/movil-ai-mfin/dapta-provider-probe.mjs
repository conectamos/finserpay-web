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
