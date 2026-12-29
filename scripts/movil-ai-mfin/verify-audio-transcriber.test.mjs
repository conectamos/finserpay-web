import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { verifyAudioTranscriber, verifyAudioTranscriberQuality, validateVoiceProbeEnvironment, runVoiceReleasePredeploy } from './verify-audio-transcriber.mjs';

const key = Buffer.alloc(32, 81);
const commit = 'a'.repeat(40);
const time = Date.parse('2026-12-29T16:00:00Z');
const endpoint = 'http://movil-ai-audio.railway.internal:8080/v1/transcribe';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const mac = message => createHmac('sha256', key).update(message, 'utf8').digest('hex');
const env = {
  RAILWAY_PROJECT_ID: '553ba125-2eaa-426a-9dba-f410db05d70c',
  RAILWAY_ENVIRONMENT_ID: '80287179-736d-4d4e-85c1-69630c0ee732',
  RAILWAY_SERVICE_ID: '1c3af6e8-656e-4746-b097-9f046de1303e',
  RAILWAY_GIT_COMMIT_SHA: commit,
  FINSER_MOVIL_COLLECTIONS_VOICE_RELEASE_COMMIT: commit,
  FINSER_MOVIL_COLLECTIONS_VOICE_ENABLED: 'false',
  FINSER_MOVIL_SARA_MODEL_ENABLED: 'false',
  FINSER_MOVIL_AUDIO_HMAC_KEY_HEX: key.toString('hex'),
  FINSER_MOVIL_AUDIO_JOB_REFERENCE_KEY_HEX: Buffer.alloc(32,82).toString('hex'),
  FINSER_MOVIL_AUDIO_TEST_RECIPIENT: '573000000000',
  FINSER_MOVIL_AUDIO_TEST_EXPIRES_AT: new Date(time+60*60_000).toISOString(),
  FINSER_MOVIL_AUDIO_ENDPOINT: endpoint
};
const value = {
  status: 'transcribed', language: 'es', engineVersion: 'whisper.cpp/v1.8.3/base-q8_0',
  durationMs: 6145, transcript: 'Hola, me interesa comprar un iPhone 13. ¿De cuánto sería la cuota inicial?',
  meanTokenProbability: .885, replayed: false
};
const qualityValue = {
  status: 'transcribed', language: 'es', engineVersion: 'whisper.cpp/v1.8.3/small-q5_1',
  durationMs: 2665, transcript: 'iPhone 13, por favor.', meanTokenProbability: .821, replayed: false
};
const qualitySha = 'aed24ee2286cccfc10ae69fac9114f31c0dac60339287c56a137f37d00cd8998';
const retryEnv = {
  ...env, FINSER_MOVIL_COLLECTIONS_VOICE_RELEASE_COMMIT: undefined,
  FINSER_MOVIL_COLLECTIONS_VOICE_RETRY_COMMIT: commit,
  FINSER_MOVIL_AUDIO_RETRY_PHASE: 'activate', FINSER_MOVIL_COLLECTIONS_VOICE_ENABLED: 'true'
};
function fakeService(options = {}) {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, method: init.method });
    assert.equal(init.redirect, 'error');
    if (url.endsWith('/health')) {
      if (options.networkError) throw Error('private; not diagnostic text');
      return Response.json(options.health ?? { status: 'ready', busy: false });
    }
    assert.equal(url, endpoint);
    const headers = init.headers;
    const ref = headers['x-movil-audio-job'];
    const timestamp = headers['x-movil-audio-timestamp'];
    const sha = headers['x-movil-audio-sha256'];
    assert.match(ref, /^[a-f0-9]{64}$/);
    assert.equal(timestamp, String(time));
    assert.equal(headers['content-type'], 'audio/wav');
    assert.equal(headers['content-length'], options.quality ? '85326' : '196686');
    assert.equal(hash(init.body), sha);
    assert.equal(sha, options.quality ? qualitySha : '2d6a17078963764d4195aa223da685a653cb52de2d5d15bf4806bec6781c25a0');
    assert.equal(headers['x-movil-audio-signature'], mac(['v1', 'POST', '/v1/transcribe', ref, timestamp, 'audio/wav', sha].join('\n')));
    calls.at(-1).ref = ref;
    const payload = JSON.stringify(options.result ?? (options.quality ? qualityValue : value));
    const status = options.status ?? 200;
    const signature = mac(['v1', 'RESPONSE', ref, timestamp, String(status), hash(payload)].join('\n'));
    return new Response(payload, { status, headers: { 'content-type': 'application/json',
      'x-movil-audio-response-signature': options.badSignature ? '0'.repeat(64) : signature } });
  };
  return { fetcher, calls };
}

test('voice probe is exact FINSER release and bounded recipient pin with model always off', async () => {
  assert.equal(validateVoiceProbeEnvironment(env,time).mode, 'installation');
  assert.equal(validateVoiceProbeEnvironment({...env,FINSER_MOVIL_COLLECTIONS_VOICE_ENABLED:'true'},time).mode, 'activation');
  const cases = [
    { RAILWAY_GIT_COMMIT_SHA: 'b'.repeat(40) }, { RAILWAY_PROJECT_ID: 'foreign' },
    { RAILWAY_ENVIRONMENT_ID: 'foreign' }, { RAILWAY_SERVICE_ID: 'foreign' },
    { FINSER_MOVIL_COLLECTIONS_VOICE_ENABLED: 'yes' }, { FINSER_MOVIL_COLLECTIONS_VOICE_ENABLED: undefined },
    { FINSER_MOVIL_SARA_MODEL_ENABLED: 'true' }, { FINSER_MOVIL_SARA_MODEL_ENABLED: undefined },
    { FINSER_MOVIL_AUDIO_ENDPOINT: 'https://external.invalid' }, { FINSER_MOVIL_AUDIO_ENDPOINT: `${endpoint}?x=1` },
    { FINSER_MOVIL_AUDIO_HMAC_KEY_HEX: '0'.repeat(64) }, { FINSER_DATACREDITO_SCORE_RANGE_RELEASE_COMMIT: commit },
    { FINSER_MOVIL_AUDIO_JOB_REFERENCE_KEY_HEX: key.toString('hex') }, { FINSER_MOVIL_AUDIO_JOB_REFERENCE_KEY_HEX: undefined },
    { FINSER_MOVIL_AUDIO_TEST_RECIPIENT:'123' }, { FINSER_MOVIL_AUDIO_TEST_EXPIRES_AT:new Date(time-1).toISOString() },
    { FINSER_MOVIL_AUDIO_TEST_EXPIRES_AT:new Date(time+86_400_001).toISOString() }
  ];
  for (const patch of cases) {
    const fake = fakeService();
    await assert.rejects(verifyAudioTranscriber({ ...env, ...patch }, { fetcher: fake.fetcher, clock: () => time }), /FINSER_AUDIO_PROBE_CONFIGURATION/);
    assert.equal(fake.calls.length, 0);
  }
});

test('signed synthetic proof only publishes model and aggregate result, exact replay job reference', async () => {
  const first = fakeService();
  const proof = await verifyAudioTranscriber(env, { fetcher: first.fetcher, clock: () => time });
  assert.deepEqual(proof, { verified: true, mode:'installation', provider: 'private-whisper-cpu', engineVersion: value.engineVersion,
    language: 'es', durationMs: 6145, meanTokenProbability: .885, replayed: false, elapsedMs: 0 });
  assert.equal(first.calls.length, 2);
  assert.equal(first.calls[1].ref, createHmac('sha256', Buffer.alloc(32,82)).update(
    `finser-audio-predeploy-v1\ninstallation\n${commit}\n2d6a17078963764d4195aa223da685a653cb52de2d5d15bf4806bec6781c25a0`).digest('hex'));
  const second = fakeService({ result: { ...value, replayed: true } });
  assert.equal((await verifyAudioTranscriber(env, { fetcher: second.fetcher, clock: () => time })).replayed, true);
  assert.equal(first.calls[1].ref, second.calls[1].ref);
  const activation = fakeService();
  const activationEnv = {...env,FINSER_MOVIL_COLLECTIONS_VOICE_ENABLED:'true'};
  assert.equal((await verifyAudioTranscriber(activationEnv,{fetcher:activation.fetcher,clock:()=>time})).mode,'activation');
  assert.notEqual(activation.calls[1].ref,first.calls[1].ref);
  const activationReplay=fakeService({result:{...value,replayed:true}});
  assert.equal((await verifyAudioTranscriber(activationEnv,{fetcher:activationReplay.fetcher,clock:()=>time})).replayed,true);
  assert.equal(activation.calls[1].ref,activationReplay.calls[1].ref);
  assert.equal(JSON.stringify(proof).includes('transcript'), false);
});

test('synthetic proof reports the actual approved signed engine, including replay',async()=>{
  for(const engineVersion of ['whisper.cpp/v1.8.3/base-q8_0','whisper.cpp/v1.8.3/small-q5_1']){
    for(const replayed of [false,true]){
      const fake=fakeService({result:{...value,engineVersion,replayed}});
      const proof=await verifyAudioTranscriber(env,{fetcher:fake.fetcher,clock:()=>time});
      assert.equal(proof.engineVersion,engineVersion);
      assert.equal(proof.replayed,replayed);
      assert.equal(JSON.stringify(proof).includes('transcript'),false);
    }
  }
});

test('quality retry activation proves the stronger engine on the separate signed short synthetic fixture', async () => {
  const first = fakeService({ quality: true });
  const proof = await verifyAudioTranscriberQuality(retryEnv, { fetcher: first.fetcher, clock: () => time });
  assert.deepEqual(proof, { verified: true, mode: 'retry', provider: 'private-whisper-cpu', engineVersion: qualityValue.engineVersion,
    language: 'es', durationMs: 2665, meanTokenProbability: .821, replayed: false, elapsedMs: 0 });
  assert.equal(first.calls.length, 2);
  assert.equal(first.calls[1].ref, createHmac('sha256', Buffer.alloc(32,82)).update(
    `finser-audio-quality-retry-v1\nretry\n${commit}\n${qualitySha}`).digest('hex'));
  const replay = fakeService({ quality: true, result: { ...qualityValue, replayed: true } });
  assert.equal((await verifyAudioTranscriberQuality(retryEnv, { fetcher: replay.fetcher, clock: () => time })).replayed, true);
  assert.equal(first.calls[1].ref, replay.calls[1].ref);
  const normal = fakeService();
  await verifyAudioTranscriber({ ...env,FINSER_MOVIL_COLLECTIONS_VOICE_ENABLED:'true' },{fetcher:normal.fetcher,clock:()=>time});
  assert.notEqual(first.calls[1].ref, normal.calls[1].ref);
  assert.equal(JSON.stringify(proof).includes('transcript'), false);
});

test('quality proof is activation-only on the exact retry release and rejects competing selectors before network access', async () => {
  const cases = [
    { FINSER_MOVIL_AUDIO_RETRY_PHASE:'install' }, { FINSER_MOVIL_AUDIO_RETRY_PHASE:undefined },
    { FINSER_MOVIL_COLLECTIONS_VOICE_RETRY_COMMIT:'b'.repeat(40) }, { FINSER_MOVIL_COLLECTIONS_VOICE_RETRY_COMMIT:undefined },
    { FINSER_MOVIL_COLLECTIONS_VOICE_RELEASE_COMMIT:commit }, { FINSER_MOVIL_COLLECTIONS_VOICE_RELEASE_COMMIT:'b'.repeat(40) },
    { FINSER_MOVIL_COLLECTIONS_VOICE_ENABLED:'false' }, { FINSER_MOVIL_SARA_MODEL_ENABLED:'true' },
    { FINSER_DATACREDITO_SCORE_RANGE_RELEASE_COMMIT:commit }, { RAILWAY_GIT_COMMIT_SHA:'c'.repeat(40) },
    { FINSER_MOVIL_AUDIO_ENDPOINT:'https://external.invalid' }
  ];
  for(const patch of cases){
    const fake=fakeService({quality:true});
    await assert.rejects(verifyAudioTranscriberQuality({...retryEnv,...patch},{fetcher:fake.fetcher,clock:()=>time}),/FINSER_AUDIO_PROBE_CONFIGURATION/);
    assert.equal(fake.calls.length,0);
  }
});

test('quality proof rejects base, unknown engines, invalid signature or ambiguous speech without retry', async () => {
  for(const options of [
    {badSignature:true}, {status:422,result:{status:'held',reason:'uncertain'}},
    {result:{...qualityValue,engineVersion:'whisper.cpp/v1.8.3/base-q8_0'}},
    {result:{...qualityValue,engineVersion:'whisper.cpp/v1.8.3/small-q5_0'}},
    {result:{...qualityValue,meanTokenProbability:.799}}, {result:{...qualityValue,durationMs:6145}},
    {result:{...qualityValue,transcript:'iPhone 13, cuota inicial.'}},
    {result:{...qualityValue,transcript:'iPhone 13, por favor, otro producto.'}}
  ]){
    const fake=fakeService({quality:true,...options});
    await assert.rejects(verifyAudioTranscriberQuality(retryEnv,{fetcher:fake.fetcher,clock:()=>time}),/FINSER_AUDIO_PROBE_/);
    assert.equal(fake.calls.length,2);
  }
});

test('dormant installation has no grant; same-commit activation verifies read-only and proof before narrow grant', async()=>{
  const order=[];
  const hooks={clock:()=>time,install:async()=>{order.push('install')},verifyActivation:async()=>{order.push('read-only')},
    activatePermissions:async()=>{order.push('grant')},
    probe:async input=>{order.push('probe');return {verified:true,mode:validateVoiceProbeEnvironment(input,time).mode}}};
  assert.deepEqual(await runVoiceReleasePredeploy(env,hooks),{verified:true,mode:'installation'});
  assert.deepEqual(order.splice(0),['probe','install']);
  const active={...env,FINSER_MOVIL_COLLECTIONS_VOICE_ENABLED:'true'};
  assert.deepEqual(await runVoiceReleasePredeploy(active,hooks),{verified:true,mode:'activation'});
  assert.deepEqual(order.splice(0),['read-only','probe','grant']);
  await assert.rejects(runVoiceReleasePredeploy(active,{...hooks,verifyActivation:async()=>{throw Error('schema mismatch')}}),/schema mismatch/);
  assert.deepEqual(order,[]);
  await assert.rejects(runVoiceReleasePredeploy(active,{...hooks,probe:async()=>{throw Error('private probe unavailable')}}),/private probe unavailable/);
  assert.deepEqual(order.splice(0),['read-only']);
  await assert.rejects(runVoiceReleasePredeploy(active,{...hooks,probe:async()=>({verified:false,mode:'activation'})}),/FINSER_AUDIO_PROBE_PROOF/);
  assert.deepEqual(order.splice(0),['read-only']);
  await assert.rejects(runVoiceReleasePredeploy(active,{...hooks,probe:async()=>({verified:true,mode:'installation'})}),/FINSER_AUDIO_PROBE_PROOF/);
  assert.deepEqual(order.splice(0),['read-only']);
  await assert.rejects(runVoiceReleasePredeploy(env,{...hooks,probe:async()=>{throw Error('private probe unavailable')}}),/private probe unavailable/);
  assert.deepEqual(order,[]);
  await assert.rejects(runVoiceReleasePredeploy(env,{...hooks,probe:async()=>({verified:false,mode:'installation'})}),/FINSER_AUDIO_PROBE_PROOF/);
  assert.deepEqual(order,[]);
  await assert.rejects(runVoiceReleasePredeploy({...active,FINSER_MOVIL_SARA_MODEL_ENABLED:'true'},hooks),/FINSER_AUDIO_PROBE_CONFIGURATION/);
  assert.deepEqual(order,[]);
});

test('unavailable or busy private service never receives synthetic POST', async () => {
  for (const health of [{ status: 'disabled', busy: false }, { status: 'ready', busy: true }, { status: 'unavailable', busy: false }]) {
    const fake = fakeService({ health });
    await assert.rejects(verifyAudioTranscriber(env, { fetcher: fake.fetcher, clock: () => time }), /FINSER_AUDIO_PROBE_READINESS/);
    assert.equal(fake.calls.length, 1);
  }
  const offline = fakeService({ networkError: true });
  await assert.rejects(verifyAudioTranscriber(env, { fetcher: offline.fetcher, clock: () => time }), /FINSER_AUDIO_PROBE_PRIVATE_NETWORK/);
});

test('signature, confidence, exact model, semantic anchors and bounds fail closed without retry', async () => {
  for (const options of [
    { badSignature: true }, { status: 422, result: { status: 'held', reason: 'uncertain' } },
    { result: { ...value, meanTokenProbability: .7 } }, { result: { ...value, engineVersion: 'other' } },
    { result: { ...value, engineVersion: 'whisper.cpp/v1.8.3/small-q5_0' } },
    { result: { ...value, engineVersion: 'whisper.cpp/v1.8.3/small-q5_1 ' } },
    { result: { ...value, transcript: 'Hola, este texto no tiene las palabras verificadas.' } },
    { result: { ...value, durationMs: 4000 } }, { result: { ...value, transcript: 'a'.repeat(9000) } }
  ]) {
    const fake = fakeService(options);
    await assert.rejects(verifyAudioTranscriber(env, { fetcher: fake.fetcher, clock: () => time }), /FINSER_AUDIO_PROBE_/);
    assert.equal(fake.calls.length, 2);
  }
});
