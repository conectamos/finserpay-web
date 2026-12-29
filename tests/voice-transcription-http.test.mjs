import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash,createHmac} from 'node:crypto'
import {createJiti} from 'jiti'

const jiti=createJiti(import.meta.url)
const {createPrivateVoiceTranscriber}=await jiti.import('../lib/integraciones/movil-ai/collections-live/voice-transcription-http.ts')
const key=Buffer.alloc(32,47)
const bytes=Buffer.from('OggS synthetic fixture')
const sha256=createHash('sha256').update(bytes).digest('hex')
const time=Date.parse('2026-12-29T16:00:00Z')
const endpoint='http://movil-ai-audio.railway.internal:8080/v1/transcribe'
const job={jobRef:'a'.repeat(64),bytes,mimeType:'audio/ogg',sha256,signal:new AbortController().signal}
const sign=(value)=>createHmac('sha256',key).update(value).digest('hex')
const result={status:'transcribed',language:'es',engineVersion:'whisper.cpp/v1.8.3/base-q8_0',transcript:'Hola, quiero saber cómo pagar.',meanTokenProbability:.92,durationMs:2300}

function response(value=result,status=200,validSignature=true){
  const body=JSON.stringify(value)
  const signature=sign(['v1','RESPONSE',job.jobRef,String(time),String(status),createHash('sha256').update(body).digest('hex')].join('\n'))
  return new Response(body,{status,headers:{'content-type':'application/json','x-movil-audio-response-signature':validSignature?signature:'0'.repeat(64)}})
}

test('private voice client signs exact bytes and verifies the authenticated response',async()=>{
  const client=createPrivateVoiceTranscriber({endpoint,key,clock:()=>time,fetcher:async(url,init)=>{
    assert.equal(String(url),endpoint)
    assert.equal(init.method,'POST')
    assert.equal(init.redirect,'error')
    assert.equal(init.signal,job.signal)
    assert.deepEqual(Buffer.from(init.body),bytes)
    assert.equal(init.headers['content-type'],'audio/ogg; codecs=opus')
    assert.equal(init.headers['content-length'],String(bytes.length))
    assert.equal(init.headers['x-movil-audio-signature'],sign(['v1','POST','/v1/transcribe',job.jobRef,String(time),'audio/ogg; codecs=opus',sha256].join('\n')))
    assert.equal(init.headers['x-movil-audio-job'],job.jobRef)
    return response()
  }})
  assert.deepEqual(await client(job),{text:result.transcript,confidence:.92,durationMs:2300})
})

test('private voice client accepts both exact signed engines and their recorded replays',async()=>{
  for(const engineVersion of ['whisper.cpp/v1.8.3/base-q8_0','whisper.cpp/v1.8.3/small-q5_1']){
    for(const replayed of [false,true]){
      const client=createPrivateVoiceTranscriber({endpoint,key,clock:()=>time,
        fetcher:async()=>response({...result,engineVersion,replayed})})
      assert.deepEqual(await client(job),{text:result.transcript,confidence:.92,durationMs:2300})
    }
  }
})

test('unexpected network, signature, service status or hash is rejected without retry',async()=>{
  for(const endpoint of ['https://movil-ai-audio.railway.internal:8080/v1/transcribe','http://example.org:8080/v1/transcribe','http://movil-ai-audio.railway.internal:8080/v1/transcribe?x=1'])
    assert.throws(()=>createPrivateVoiceTranscriber({endpoint,key}),/Invalid private voice endpoint/)
  for(const reply of [response(result,200,false),response({status:'held'},409),response({...result,engineVersion:'other'}),
    response({...result,engineVersion:'whisper.cpp/v1.8.3/small-q5_0'}),
    response({...result,engineVersion:'whisper.cpp/v1.8.3/small-q5_1 '}),response({...result,transcript:'a'.repeat(9000)})]){
    let calls=0
    const client=createPrivateVoiceTranscriber({endpoint,key,clock:()=>time,fetcher:async()=>{calls++;return reply}})
    await assert.rejects(client(job))
    assert.equal(calls,1)
  }
  let calls=0
  const client=createPrivateVoiceTranscriber({endpoint,key,clock:()=>time,fetcher:async()=>{calls++;return response()}})
  await assert.rejects(client({...job,sha256:'0'.repeat(64)}),/Invalid voice request/)
  assert.equal(calls,0)
})
