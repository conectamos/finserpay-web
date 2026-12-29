import {createHash} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile} from 'node:fs/promises'
import {dirname, isAbsolute, join, resolve} from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'

export const AUDIO_LIMITS = Object.freeze({bytes:4*1024*1024, durationMs:30_000, minimumMs:200, timeoutMs:30_000, transcriptChars:1600})
export const ENGINE_VERSION = 'whisper.cpp/v1.8.3/base-q8_0'
export const MODEL_SHA = 'c577b9a86e7e048a0b7eada054f4dd79a56bbfa911fbdacf900ac5b567cbb7d9'
export const QUALITY_ENGINE_VERSION = 'whisper.cpp/v1.8.3/small-q5_1'
export const QUALITY_MODEL_SHA = 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb'
const execFileAsync = promisify(execFile)
const sha256 = value => createHash('sha256').update(value).digest('hex')
const hashPattern = /^[a-f0-9]{64}$/i
const failure = code => ({status:'held', reason:code})
class InvalidAudio extends Error { constructor(code){super(code);this.code=code} }
function validate(condition, code='format') { if (!condition) throw new InvalidAudio(code) }

function parseWav(data) {
  validate(data.length>=44 && data.toString('ascii',0,4)==='RIFF' && data.toString('ascii',8,12)==='WAVE')
  validate(data.readUInt32LE(4)+8===data.length)
  let format=false
  let sampleBytes=null
  let sampleOffset=0
  let offset=12
  while (offset<data.length) {
    validate(offset+8<=data.length)
    const kind=data.toString('ascii',offset,offset+4)
    const size=data.readUInt32LE(offset+4)
    const start=offset+8
    const end=start+size
    validate(end<=data.length && end+(size%2)<=data.length)
    if (kind==='fmt ') {
      validate(!format && sampleBytes===null && size>=16)
      // Exact WAV contract expected by the local Whisper CPU build.
      validate(data.readUInt16LE(start)===1 && data.readUInt16LE(start+2)===1 && data.readUInt32LE(start+4)===16000 &&
        data.readUInt32LE(start+8)===32000 && data.readUInt16LE(start+12)===2 && data.readUInt16LE(start+14)===16)
      format=true
    } else if (kind==='data') {
      validate(format && sampleBytes===null && size>0 && size%2===0)
      sampleBytes=size
      sampleOffset=start
    }
    offset=end+(size%2)
  }
  validate(format && sampleBytes!==null && offset===data.length)
  let energy=0
  for(let at=sampleOffset;at<sampleOffset+sampleBytes;at+=2){const sample=data.readInt16LE(at);energy+=sample*sample}
  return {durationMs:sampleBytes/32,audible:Math.sqrt(energy/(sampleBytes/2))>=40}
}

const crcTable=Uint32Array.from({length:256},(_,value)=>{
  let crc=value<<24
  for(let bit=0;bit<8;bit++)crc=crc&0x80000000?(crc<<1)^0x04c11db7:crc<<1
  return crc>>>0
})
function oggPageCrc(data,start,end) {
  let crc=0
  for(let at=start;at<end;at++) {
    const value=at>=start+22 && at<start+26?0:data[at]
    crc=((crc<<8)^crcTable[((crc>>>24)^value)&255])>>>0
  }
  return crc
}
const noGranule=0xffffffffffffffffn

function standaloneOpusTags(data,start,end,laces) {
  if(end-start<16||data.toString('ascii',start,start+8)!=='OpusTags'||laces[laces.length-1]===255||
    laces.subarray(0,-1).some(lace=>lace!==255))return false
  let offset=start+12+data.readUInt32LE(start+8)
  if(offset+4>end)return false
  const comments=data.readUInt32LE(offset)
  offset+=4
  if(comments>Math.floor((end-offset)/4))return false
  for(let i=0;i<comments;i++) {
    if(offset+4>end)return false
    offset+=4+data.readUInt32LE(offset)
    if(offset>end)return false
  }
  return true
}

function parseOggOpus(data) {
  let offset=0,sequence=0,lastGranule=0n,serial=null,preSkip=0,continued=false,closed=false
  let hasOpusTags=false,completeTerminalPageWithoutEos=false
  while(offset<data.length) {
    validate(!closed && offset+27<=data.length && data.toString('ascii',offset,offset+4)==='OggS' && data[offset+4]===0)
    const flags=data[offset+5],granule=data.readBigUInt64LE(offset+6),pageSerial=data.readUInt32LE(offset+14)
    const count=data[offset+26],payloadStart=offset+27+count
    validate((flags&~7)===0 && count>0 && payloadStart<=data.length && data.readUInt32LE(offset+18)===sequence)
    const laces=data.subarray(offset+27,payloadStart)
    const end=payloadStart+laces.reduce((sum,lace)=>sum+lace,0)
    validate(end<=data.length && oggPageCrc(data,offset,end)===data.readUInt32LE(offset+22))
    validate(Boolean(flags&1)===continued)
    if(sequence===0) {
      // One logical stream, version-one Opus identification packet.
      validate(flags===2 && count===1 && laces[0]===19 && data.toString('ascii',payloadStart,payloadStart+8)==='OpusHead' &&
        data[payloadStart+8]===1 && [1,2].includes(data[payloadStart+9]) && data[payloadStart+18]===0 && granule===0n)
      preSkip=data.readUInt16LE(payloadStart+10)
      serial=pageSerial
    } else {
      validate(!(flags&2) && pageSerial===serial)
    }
    if(sequence===1)hasOpusTags=flags===0&&granule===0n&&standaloneOpusTags(data,payloadStart,end,laces)
    // WhatsApp can omit the EOS bit on its final Opus page. Accept that
    // variant only at the authenticated file boundary, after valid headers,
    // with a complete packet and an advancing, finite audio granule.
    if(!(flags&4)&&end===data.length&&sequence>=2&&hasOpusTags) {
      completeTerminalPageWithoutEos=laces[laces.length-1]<255&&end>payloadStart&&granule!==noGranule&&granule>lastGranule
    }
    if(granule!==noGranule) {
      validate(granule>=lastGranule)
      validate(granule<=BigInt(preSkip+AUDIO_LIMITS.durationMs*48), 'duration')
      lastGranule=granule
    }
    continued=laces[laces.length-1]===255
    if(flags&4) {
      validate(!continued && granule!==noGranule && end===data.length)
      closed=true
    }
    offset=end
    sequence++
  }
  validate((closed||completeTerminalPageWithoutEos) && sequence>=3 && lastGranule>BigInt(preSkip))
  return Number(lastGranule-BigInt(preSkip))/48
}

export function validateAudio(input) {
  validate(input?.bytes instanceof Uint8Array && input.bytes.length>0 && input.bytes.length<=AUDIO_LIMITS.bytes,'size')
  validate(typeof input.sha256==='string' && hashPattern.test(input.sha256),'hash')
  validate(typeof input.contentType==='string','mime')
  const mime=input.contentType.trim().toLowerCase()
  const wav=mime==='audio/wav'||mime==='audio/x-wav'
  const ogg=mime==='audio/ogg'||/^audio\/ogg;\s*codecs=opus$/.test(mime)
  validate(wav||ogg,'mime')
  const bytes=Buffer.from(input.bytes)
  const digest=sha256(bytes)
  validate(digest===input.sha256.toLowerCase(),'hash')
  const wavInfo=wav?parseWav(bytes):null
  const durationMs=wavInfo?wavInfo.durationMs:parseOggOpus(bytes)
  validate(Number.isFinite(durationMs) && durationMs>=AUDIO_LIMITS.minimumMs && durationMs<=AUDIO_LIMITS.durationMs,'duration')
  return {bytes,sha256:digest,contentType:wav?'audio/wav':'audio/ogg; codecs=opus',format:wav?'wav':'ogg',durationMs,audible:wavInfo?.audible??null}
}

export function normalizeSpanish(value) {
  if (typeof value!=='string'||value.length>AUDIO_LIMITS.transcriptChars||/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFFFD]/u.test(value)) return null
  const transcript=value.normalize('NFC').replace(/\s+/gu,' ').trim()
  if(!/[\p{L}\p{N}]/u.test(transcript)||/\[.*(?:silencio|inaudible|ruido|music|música|blank_audio).*\]/iu.test(transcript))return null
  return transcript
}

// Internal heuristic, not proof that spoken details are correct. A doubtful
// transcription must remain held for clarification, especially in finance.
function inspectWhisperTranscript(raw,durationMs,modelType) {
  if(!raw||raw.result?.language!=='es'||raw.model?.type!==modelType||raw.model?.multilingual!==true||
    !Array.isArray(raw.transcription)||raw.transcription.length<1||raw.transcription.length>100)return null
  const phrases=[]
  const probabilities=[]
  let lastStart=0
  for(const segment of raw.transcription) {
    const from=segment?.offsets?.from,to=segment?.offsets?.to
    if(typeof segment?.text!=='string'||!Number.isFinite(from)||!Number.isFinite(to)||from<lastStart||to<from||to>durationMs+1000||
      !Array.isArray(segment.tokens)||segment.tokens.length>2000)return null
    lastStart=from
    phrases.push(segment.text)
    for(const token of segment.tokens) {
      if(!Number.isSafeInteger(token?.id)||typeof token.text!=='string')return null
      if(token.id>=50257)continue // Whisper timestamps and other special tokens.
      if(!Number.isFinite(token.p)||token.p<0||token.p>1)return null
      probabilities.push(token.p)
    }
  }
  if(probabilities.length<1||probabilities.length>2000)return null
  const mean=probabilities.reduce((sum,p)=>sum+p,0)/probabilities.length
  const fractionLow=probabilities.filter(p=>p<0.25).length/probabilities.length
  const transcript=normalizeSpanish(phrases.join(' '))
  if(!transcript)return null
  return {transcript,meanTokenProbability:Math.round(mean*1000)/1000,accepted:mean>=0.80&&fractionLow<=0.20}
}

export function parseWhisperTranscript(raw,durationMs,modelType='base') {
  if(modelType!=='base'&&modelType!=='small')return null
  const parsed=inspectWhisperTranscript(raw,durationMs,modelType)
  if(!parsed?.accepted)return null
  return {transcript:parsed.transcript,meanTokenProbability:parsed.meanTokenProbability}
}

// Preserve the originating application's voice policy when the primary
// candidate is uncertain. A possible stop or sensitive/financial request
// cannot turn into a commercial request solely because a second model disagrees.
function uncertainSensitiveIntent(transcript) {
  const accents={'á':'a','é':'e','í':'i','ó':'o','ú':'u','ü':'u'}
  const message=transcript.toLowerCase().replace(/[áéíóúü]/g,letter=>accents[letter])
    .replace(/[\p{P}\p{White_Space}]+/gu,' ').trim()
  const stop=/(^| )(no (me )?(envien|envie|envies|manden|mande|mandes|escriban|escriba|escribas|contacten|contacte|llamen|llame|vuelvan a escribir|vuelva a escribir|vuelvas a escribir|volver a escribir)( mas)?( mensajes)?|no enviar mensajes|no quiero (mas )?mensajes|no quiero que me (manden|envien|escriban)|dejen de escribirme|deja de escribirme|dejen de contactarme|detener mensajes|stop)( |$)/
  const sensitive=/(^| )(cedula|documento|dni|identidad|identific[a-z]*|pin|otp|clave|autoriz[a-z]*|consent[a-z]*|consient[a-z]*|confirm[a-z]*|recibo(s)?|comprobante(s)?|paz y salvo|prorroga(s)?|extension|compromiso|ya (realice|hice|pague|abone)|pago realizado)( |$)/
  const financial=/(^| )(mi credito|mi cuota|mis cuotas|mi deuda|saldo|vencimiento|mora|deuda|pagar|pago(s)?|garantia|bloque[a-z]*|desbloque[a-z]*|no quiero|asesor humano)( |$)/
  const withoutCapacity=message.replace(/\b(?:32|64|128|256|512|1024) ?gb\b/g,' ')
  return stop.test(message)||sensitive.test(message)||financial.test(message)||/[0-9]{3,}/.test(withoutCapacity)
}

/** Retry a well-formed but uncertain base transcription with a stronger
 * local model. Do not use a prompt or change either confidence threshold.
 * Invalid output or ambiguous opt-outs and sensitive requests are held. */
export async function transcribeWhisperCandidates({decode,durationMs}) {
  const primary=inspectWhisperTranscript(await decode('base'),durationMs,'base')
  if(!primary)return null
  if(!primary.accepted&&uncertainSensitiveIntent(primary.transcript))return null
  const parsed=primary.accepted?primary:inspectWhisperTranscript(await decode('small'),durationMs,'small')
  if(!parsed?.accepted)return null
  return {transcript:parsed.transcript,meanTokenProbability:parsed.meanTokenProbability,
    engineVersion:primary.accepted?ENGINE_VERSION:QUALITY_ENGINE_VERSION}
}

async function digestFile(path) {
  const digest=createHash('sha256')
  for await(const chunk of createReadStream(path))digest.update(chunk)
  return digest.digest('hex')
}
export async function verifiedFile(path,expectedHash) {
  if(typeof path!=='string'||!isAbsolute(path)||typeof expectedHash!=='string'||!hashPattern.test(expectedHash))throw new Error('integrity')
  const actual=await realpath(path)
  if(!(await stat(actual)).isFile()||await digestFile(actual)!==expectedHash.toLowerCase())throw new Error('integrity')
  return actual
}
function childEnv(path) {
  // Do not pass inherited API credentials or application configuration to
  // either child process. Both binaries use local files only.
  if(process.platform!=='win32')return {PATH:'/usr/bin:/bin',LANG:'C.UTF-8',OMP_NUM_THREADS:'2'}
  const root=process.env.SystemRoot??process.env.SYSTEMROOT??'C:\\Windows'
  return {SystemRoot:root,WINDIR:root,PATH:[dirname(path),join(root,'System32')].join(';')}
}
async function runTool(bin,args,{cwd,timeout}) {
  await execFileAsync(bin,args,{cwd,timeout,killSignal:'SIGKILL',maxBuffer:256*1024,windowsHide:true,shell:false,env:childEnv(bin),encoding:'utf8'})
}

export function createWhisperCpuProvider({cliPath,cliSha256,modelPath,qualityModelPath,ffmpegPath,ffmpegSha256,tempRoot,runner=runTool,timeoutMs=AUDIO_LIMITS.timeoutMs}) {
  if(!isAbsolute(tempRoot)||!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>AUDIO_LIMITS.timeoutMs)throw new Error('Invalid transcriber configuration')
  return {async transcribe(input){
    let root,dir
    const started=Date.now()
    const remaining=()=>Math.max(0,timeoutMs-(Date.now()-started))
    try {
      const audio=validateAudio(input)
      if(audio.audible===false)return failure('uncertain')
      const cli=await verifiedFile(cliPath,cliSha256)
      const model=await verifiedFile(modelPath,MODEL_SHA)
      await mkdir(tempRoot,{recursive:true})
      root=await realpath(tempRoot)
      dir=await mkdtemp(join(root,'movil-audio-'))
      if(dirname(resolve(dir))!==resolve(root))throw new Error('integrity')
      const incoming=join(dir,'source.'+audio.format)
      await writeFile(incoming,audio.bytes,{flag:'wx'})
      let wav=incoming
      if(audio.format==='ogg') {
        const ffmpeg=await verifiedFile(ffmpegPath,ffmpegSha256)
        wav=join(dir,'decoded.wav')
        const conversionBudget=remaining()
        if(conversionBudget===0)return failure('timeout')
        await runner(ffmpeg,['-nostdin','-v','error','-xerror','-n','-protocol_whitelist','file,pipe','-threads','1','-f','ogg','-i',incoming,
          '-map','0:a:0','-vn','-map_metadata','-1','-ac','1','-ar','16000','-c:a','pcm_s16le','-t','30.1','-f','wav',wav],{cwd:dir,timeout:conversionBudget})
        const wavStat=await stat(wav)
        if(wavStat.size>AUDIO_LIMITS.bytes)return failure('uncertain')
        const decoded=await readFile(wav)
        const decodedInfo=parseWav(decoded)
        if(!decodedInfo.audible||Math.abs(decodedInfo.durationMs-audio.durationMs)>100||decodedInfo.durationMs>AUDIO_LIMITS.durationMs)return failure('uncertain')
      }
      const parsed=await transcribeWhisperCandidates({durationMs:audio.durationMs,decode:async modelType=>{
        const selected=modelType==='base'?model:await verifiedFile(qualityModelPath,QUALITY_MODEL_SHA)
        const prefix=join(dir,'result-'+modelType)
        const decodingBudget=remaining()
        if(decodingBudget===0)return null
        await runner(cli,['-m',selected,'-f',wav,'-l','es','-ng','-t','2','-ojf','-of',prefix],{cwd:dir,timeout:decodingBudget})
        const output=prefix+'.json'
        const size=await stat(output).catch(()=>null)
        if(!size?.isFile()||size.size>512*1024)return null
        try{return JSON.parse(await readFile(output,'utf8'))}catch{return null}
      }})
      if(remaining()===0)return failure('timeout')
      if(!parsed)return failure('uncertain')
      return {status:'transcribed',language:'es',durationMs:Math.round(audio.durationMs),...parsed}
    } catch(error) {
      if(error instanceof InvalidAudio)return failure('uncertain')
      if(error?.killed||error?.code==='ETIMEDOUT'||remaining()===0)return failure('timeout')
      if(error?.message==='integrity')return failure('integrity')
      return failure('engine-failed')
    } finally {
      // Resolve and validate the generated directory before any recursive
      // deletion. No parent path or caller-supplied path is ever removed.
      if(root&&dir&&dirname(resolve(dir))===resolve(root)&&dir.startsWith(join(root,'movil-audio-')))
        await rm(dir,{recursive:true,force:true,maxRetries:2,retryDelay:100})
    }
  }}
}
