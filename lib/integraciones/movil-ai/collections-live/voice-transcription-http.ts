import {createHash,createHmac,timingSafeEqual} from 'node:crypto'
import type {TranscriptionResult} from './voice-transcription-runner'

const PATH='/v1/transcribe'
const HOST='movil-ai-audio.railway.internal'
const MAX_RESPONSE_BYTES=8192
const MAX_INPUT_BYTES=4*1024*1024
const supportedEngines=new Set<string>(['whisper.cpp/v1.8.3/base-q8_0','whisper.cpp/v1.8.3/small-q5_1'])
const hex64=/^[a-f0-9]{64}$/
const hash=(value:Uint8Array)=>createHash('sha256').update(value).digest('hex')
const sign=(key:Uint8Array,canonical:string)=>createHmac('sha256',key).update(canonical,'utf8').digest('hex')

function equalSignature(expected:string,actual:string|null){
  return !!actual&&hex64.test(actual)&&timingSafeEqual(Buffer.from(expected,'hex'),Buffer.from(actual,'hex'))
}
function canonicalMime(value:string){
  const mime=value.trim().toLowerCase()
  if(mime==='audio/wav'||mime==='audio/x-wav')return 'audio/wav'
  if(mime==='audio/ogg'||/^audio\/ogg;\s*codecs=opus$/.test(mime))return 'audio/ogg; codecs=opus'
  return null
}
async function readBounded(response:Response){
  const reader=response.body?.getReader()
  if(!reader)throw Error('Voice response unavailable')
  const chunks:Uint8Array[]=[]
  let size=0
  try{
    for(;;){
      const next=await reader.read()
      if(next.done)break
      size+=next.value.byteLength
      if(size>MAX_RESPONSE_BYTES){await reader.cancel();throw Error('Voice response exceeds limit')}
      chunks.push(next.value)
    }
  }finally{reader.releaseLock()}
  return Buffer.concat(chunks.map(value=>Buffer.from(value)),size)
}

type Request={jobRef:string;bytes:Uint8Array;mimeType:string;sha256:string;signal:AbortSignal}

/** Laboratory client for the independently deployed private transcription
 * service. Only opaque job reference and audio bytes leave the application.
 * No redirects, retries, customer identifiers or credentials in request URL. */
export function createPrivateVoiceTranscriber(input:{endpoint:string;key:Uint8Array;fetcher?:typeof fetch;clock?:()=>number}){
  const url=new URL(input.endpoint)
  if(url.protocol!=='http:'||url.hostname!==HOST||url.port!=='8080'||url.pathname!==PATH||url.username||url.password||url.search||url.hash)
    throw Error('Invalid private voice endpoint')
  if(input.key.length!==32||input.key.every(byte=>byte===0))throw Error('Invalid voice transport key')
  const fetcher=input.fetcher??fetch,clock=input.clock??Date.now
  return async(job:Request):Promise<TranscriptionResult>=>{
    const mime=canonicalMime(job.mimeType)
    if(!hex64.test(job.jobRef)||!hex64.test(job.sha256)||!mime||
      !job.bytes.length||job.bytes.length>MAX_INPUT_BYTES||hash(job.bytes)!==job.sha256)throw Error('Invalid voice request')
    const timestamp=String(clock())
    if(!/^[0-9]{13}$/.test(timestamp))throw Error('Invalid voice timestamp')
    const canonical=['v1','POST',PATH,job.jobRef,timestamp,mime,job.sha256].join('\n')
    const response=await fetcher(url,{
      method:'POST',redirect:'error',cache:'no-store',signal:job.signal,
      body:new Uint8Array(job.bytes),
      headers:{
        'content-type':mime,'content-length':String(job.bytes.byteLength),'x-movil-audio-job':job.jobRef,'x-movil-audio-timestamp':timestamp,
        'x-movil-audio-sha256':job.sha256,'x-movil-audio-signature':sign(input.key,canonical),
      },
    })
    if(!response.headers.get('content-type')?.toLowerCase().startsWith('application/json'))throw Error('Invalid voice response')
    const bytes=await readBounded(response)
    const expected=sign(input.key,['v1','RESPONSE',job.jobRef,timestamp,String(response.status),hash(bytes)].join('\n'))
    if(!equalSignature(expected,response.headers.get('x-movil-audio-response-signature'))||response.status!==200)throw Error('Voice response unavailable')
    const value=JSON.parse(bytes.toString('utf8')) as Record<string,unknown>
    if(value.status!=='transcribed'||value.language!=='es'||typeof value.engineVersion!=='string'||!supportedEngines.has(value.engineVersion)||
      typeof value.transcript!=='string'||typeof value.meanTokenProbability!=='number'||typeof value.durationMs!=='number')
      throw Error('Voice result not confirmed')
    return{text:value.transcript,confidence:value.meanTokenProbability,durationMs:value.durationMs}
  }
}
