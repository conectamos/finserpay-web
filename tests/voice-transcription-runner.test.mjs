import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createJiti} from 'jiti'
const jiti=createJiti(import.meta.url)
const {createVoiceTranscriptionRunner,createScopedVoiceStore,MAX_VOICE_BYTES}=await jiti.import('../lib/integraciones/movil-ai/collections-live/voice-transcription-runner.ts')
const now=Date.parse('2026-12-29T15:00:00.000Z')
const bytes=Buffer.from('OggS synthetic voice fixture, not a customer recording')
const claim={
  inboundId:'11111111-1111-4111-8111-111111111111',
  lease:'22222222-2222-4222-8222-222222222222',
  mediaId:'1234567890',mimeType:'audio/ogg',sha256:createHash('sha256').update(bytes).digest('hex'),
  deadline:new Date(now+45_000),
}
const transcript={text:'Hola, quiero saber cómo pagar mi cuota.',confidence:.93,durationMs:3200}
function fixture(overrides={}){
  const calls={claim:0,check:0,download:0,transcribe:0,complete:0,fail:[]}
  let available=true
  const deps={enabled:true,jobReferenceKey:Buffer.alloc(32,17),clock:()=>new Date(now),
    store:{
      async claim(){calls.claim++;if(!available)return null;available=false;return claim},
      async check(c){calls.check++;assert.equal(c,claim);return true},
      async complete(c,result,count){calls.complete++;assert.equal(c,claim);assert.deepEqual(result,transcript);assert.equal(count,bytes.length);return true},
      async fail(c,reason){assert.equal(c,claim);calls.fail.push(reason)},
    },
    async download(input){calls.download++;assert.deepEqual(input,{mediaId:claim.mediaId,maxBytes:MAX_VOICE_BYTES});return {bytes,mimeType:'audio/ogg',status:200}},
    async transcribe(input){calls.transcribe++;assert.deepEqual(Object.keys(input).sort(),['bytes','jobRef','mimeType','sha256','signal']);assert.match(input.jobRef,/^[a-f0-9]{64}$/);assert.notEqual(input.jobRef,claim.sha256);assert.equal(input.sha256,claim.sha256);return transcript},
    ...overrides,
  }
  return {deps,calls,runner:createVoiceTranscriptionRunner(deps)}
}
test('authorized synthetic audio is processed exactly once, and only audio is sent to the transcription port',async()=>{
  const f=fixture()
  assert.equal(await f.runner.tick(),'completed')
  assert.equal(await f.runner.tick(),'idle')
  assert.deepEqual(f.calls,{claim:2,check:1,download:1,transcribe:1,complete:1,fail:[]})
})
test('disabled and invalid claims never download any audio',async()=>{
  const disabled=fixture({enabled:false})
  assert.equal(await disabled.runner.tick(),'disabled')
  assert.equal(disabled.calls.claim,0)
  const invalid=fixture()
  invalid.deps.store.claim=async()=>({...claim,deadline:new Date(now-1)})
  assert.equal(await invalid.runner.tick(),'held')
  assert.equal(invalid.calls.download,0)
})
test('mismatched media and uncertain speech fail closed without commit or repeat',async()=>{
  const mismatch=fixture()
  mismatch.deps.download=async()=>({bytes:Buffer.from('OggS wrong'),mimeType:'audio/ogg',status:200})
  assert.equal(await mismatch.runner.tick(),'held')
  assert.deepEqual(mismatch.calls.fail,['invalid-media'])
  assert.equal(mismatch.calls.transcribe,0)
  const uncertain=fixture()
  uncertain.deps.transcribe=async()=>({...transcript,confidence:.61})
  uncertain.deps.store.complete=async(_claim,result)=>{assert.equal(result.confidence,.61);return false}
  assert.equal(await uncertain.runner.tick(),'stale')
  assert.deepEqual(uncertain.calls.fail,[])
  assert.equal(await uncertain.runner.tick(),'idle')
})
test('revocation/staleness at commit and overlapping ticks do not submit again',async()=>{
  const f=fixture()
  let release
  f.deps.transcribe=async()=>new Promise(resolve=>{release=resolve})
  f.deps.store.complete=async()=>false
  const first=f.runner.tick()
  while(!release)await new Promise(resolve=>setImmediate(resolve))
  assert.equal(await f.runner.tick(),'busy')
  release(transcript)
  assert.equal(await first,'stale')
  assert.equal(await f.runner.tick(),'idle')
  assert.deepEqual(f.calls.fail,[])
})
test('revocation during download prevents any transcription',async()=>{
  const f=fixture()
  f.deps.store.check=async()=>false
  assert.equal(await f.runner.tick(),'stale')
  assert.equal(f.calls.download,1)
  assert.equal(f.calls.transcribe,0)
})
test('scoped SQL adapter binds claim lease, digest, confidence and byte count to the same inbound',async()=>{
  const owner={scopeRef:'MCOL-S-'+'1'.repeat(32),ownerRevision:'revision-0001',proofDigest:'a'.repeat(64)}
  const calls=[]
  const store=createScopedVoiceStore({owner,inboundId:claim.inboundId,async query(sql,params){
    calls.push({sql,params})
    if(sql.includes('.claim('))return {rows:[{job_id:claim.inboundId,lease_token:params[4],media_id:claim.mediaId,mime_type:claim.mimeType,source_sha256:claim.sha256,lease_until:claim.deadline}]}
    if(sql.includes('.check_claim('))return {rows:[{valid:true}]}
    if(sql.includes('.complete('))return {rows:[{status:'ready'}]}
    throw Error('Unexpected SQL')
  }})
  const issued=await store.claim()
  assert.ok(issued)
  const base=[owner.scopeRef,owner.ownerRevision,owner.proofDigest,claim.inboundId]
  assert.deepEqual(calls[0].params,[...base,issued.lease])
  assert.equal(await store.check(issued),true)
  assert.deepEqual(calls[1].params,[...base,issued.lease])
  assert.equal(await store.complete(issued,transcript,bytes.length),true)
  assert.deepEqual(calls[2].params,[...base,issued.lease,claim.sha256,transcript.text,transcript.confidence,transcript.durationMs,bytes.length])
  assert.equal(await store.complete({...issued,inboundId:'99999999-9999-4999-8999-999999999999'},transcript,bytes.length),false)
  assert.equal(calls.length,3)
})
