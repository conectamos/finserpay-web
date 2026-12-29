import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const endpoint = 'http://movil-ai-audio.railway.internal:8080/v1/transcribe';
const healthEndpoint = 'http://movil-ai-audio.railway.internal:8080/health';
const fixtureSha = '2d6a17078963764d4195aa223da685a653cb52de2d5d15bf4806bec6781c25a0';
const fixtureLength = 196_686;
const expectedDurationMs = 6145;
const supportedEngines = new Set(['whisper.cpp/v1.8.3/base-q8_0', 'whisper.cpp/v1.8.3/small-q5_1']);
const qualityEngine = 'whisper.cpp/v1.8.3/small-q5_1';
const qualityFixtureSha = 'aed24ee2286cccfc10ae69fac9114f31c0dac60339287c56a137f37d00cd8998';
const qualityFixtureLength = 85_326;
const qualityExpectedDurationMs = 2665;
const hex64 = /^[a-f0-9]{64}$/;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const hmac = (key, message) => createHmac('sha256', key).update(message, 'utf8').digest('hex');
const fail = stage => new Error(`FINSER_AUDIO_PROBE_${stage}`);

export function validateVoiceProbeEnvironment(env, now = Date.now()) {
  const commit = env.FINSER_MOVIL_COLLECTIONS_VOICE_RELEASE_COMMIT;
  const key = env.FINSER_MOVIL_AUDIO_HMAC_KEY_HEX;
  const jobKey = env.FINSER_MOVIL_AUDIO_JOB_REFERENCE_KEY_HEX;
  const voice = env.FINSER_MOVIL_COLLECTIONS_VOICE_ENABLED;
  const expiresAt = env.FINSER_MOVIL_AUDIO_TEST_EXPIRES_AT;
  const expires = Date.parse(expiresAt);
  const validExpiry = typeof expiresAt === 'string' && Number.isFinite(expires) &&
    new Date(expires).toISOString() === expiresAt && expires > now && expires - now <= 86_400_000;
  const competingRelease = Object.entries(env).some(([name, value]) => name.startsWith('FINSER_') &&
    name.endsWith('_COMMIT') && name !== 'FINSER_MOVIL_COLLECTIONS_VOICE_RELEASE_COMMIT' && value === commit);
  if (!/^[a-f0-9]{40}$/.test(commit ?? '') || env.RAILWAY_GIT_COMMIT_SHA !== commit ||
      env.RAILWAY_PROJECT_ID !== '553ba125-2eaa-426a-9dba-f410db05d70c' ||
      env.RAILWAY_ENVIRONMENT_ID !== '80287179-736d-4d4e-85c1-69630c0ee732' ||
      env.RAILWAY_SERVICE_ID !== '1c3af6e8-656e-4746-b097-9f046de1303e' ||
      !['false', 'true'].includes(voice) || env.FINSER_MOVIL_SARA_MODEL_ENABLED !== 'false' || competingRelease ||
      !/^573[0-9]{9}$/.test(env.FINSER_MOVIL_AUDIO_TEST_RECIPIENT ?? '') || !validExpiry ||
      env.FINSER_MOVIL_AUDIO_ENDPOINT !== endpoint || !hex64.test(key ?? '') || /^0+$/.test(key) ||
      !hex64.test(jobKey ?? '') || /^0+$/.test(jobKey) || key === jobKey) {
    throw fail('CONFIGURATION');
  }
  return { commit, mode: voice === 'true' ? 'activation' : 'installation',
    key: Buffer.from(key, 'hex'), jobKey: Buffer.from(jobKey, 'hex') };
}

/** Dormant installation leaves worker ACLs untouched. After the new application
 * is confirmed live, activation verifies installed state read-only, obtains its
 * independent synthetic proof and only then grants the narrow audio access. */
export async function runVoiceReleasePredeploy(env, { install, verifyActivation, activatePermissions, probe = verifyAudioTranscriber, clock = Date.now }) {
  const { mode } = validateVoiceProbeEnvironment(env, clock());
  if (mode === 'activation') {
    await verifyActivation(env);
    const proof = await probe(env);
    if (proof?.verified !== true || proof.mode !== mode) throw fail('PROOF');
    await activatePermissions(env);
    return proof;
  }
  const proof = await probe(env);
  if (proof?.verified !== true || proof.mode !== mode) throw fail('PROOF');
  await install(env);
  return proof;
}

async function boundedJsonBody(response, stage) {
  const reader = response.body?.getReader();
  if (!reader || !response.headers.get('content-type')?.toLowerCase().startsWith('application/json')) throw fail(stage);
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      length += next.value.byteLength;
      if (length > 8192) {
        await reader.cancel();
        throw fail(stage);
      }
      chunks.push(Buffer.from(next.value));
    }
    return Buffer.concat(chunks, length);
  } catch { throw fail(stage); }
  finally { reader.releaseLock(); }
}

function validSignature(expected, actual) {
  return hex64.test(actual ?? '') && timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(actual, 'hex'));
}

function expectedSpanish(text) {
  if (typeof text !== 'string' || text.length < 20 || text.length > 1600) return false;
  const normalized = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ');
  return /\biphone\s*(?:13|trece)\b/u.test(normalized) && /\bcuota inicial\b/u.test(normalized);
}

function expectedQualitySpanish(text) {
  if (typeof text !== 'string' || text.length > 1600) return false;
  const normalized = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return /^iphone\s*(?:13|trece) por favor$/u.test(normalized);
}

/** One synthetic audio reference per exact release and purpose. No FINSER DB,
 * Meta Graph, real customer content, financial operation or external host. */
export async function verifyAudioTranscriber(env = process.env, { fetcher = fetch, clock = Date.now } = {}) {
  return verifySyntheticTranscription(validateVoiceProbeEnvironment(env, clock()), {
    file: './audio-transcriber-probe.wav', sha: fixtureSha, length: fixtureLength,
    durationMs: expectedDurationMs, engines: supportedEngines, expected: expectedSpanish,
    domain: 'finser-audio-predeploy-v1'
  }, { fetcher, clock });
}

/** Retry activation must prove the small fallback on a separate short, entirely
 * synthetic commercial fixture. The normal install/activation proof is unchanged. */
export async function verifyAudioTranscriberQuality(env = process.env, { fetcher = fetch, clock = Date.now } = {}) {
  const { FINSER_MOVIL_COLLECTIONS_VOICE_RETRY_COMMIT: retryCommit, ...baseEnv } = env;
  if (!/^[a-f0-9]{40}$/.test(retryCommit ?? '') || env.FINSER_MOVIL_COLLECTIONS_VOICE_RELEASE_COMMIT ||
      env.FINSER_MOVIL_AUDIO_RETRY_PHASE !== 'activate' || env.FINSER_MOVIL_COLLECTIONS_VOICE_ENABLED !== 'true') {
    throw fail('CONFIGURATION');
  }
  const config = validateVoiceProbeEnvironment({ ...baseEnv, FINSER_MOVIL_COLLECTIONS_VOICE_RELEASE_COMMIT: retryCommit }, clock());
  return verifySyntheticTranscription({ ...config, mode: 'retry' }, {
    file: './audio-transcriber-quality-probe.wav', sha: qualityFixtureSha, length: qualityFixtureLength,
    durationMs: qualityExpectedDurationMs, engines: new Set([qualityEngine]), expected: expectedQualitySpanish,
    domain: 'finser-audio-quality-retry-v1'
  }, { fetcher, clock });
}

async function verifySyntheticTranscription({ commit, mode, key, jobKey }, fixture, { fetcher, clock }) {
  const audio = await readFile(new URL(fixture.file, import.meta.url)).catch(() => { throw fail('FIXTURE'); });
  if (audio.byteLength !== fixture.length || digest(audio) !== fixture.sha) throw fail('FIXTURE');

  const health = await fetcher(healthEndpoint, { method: 'GET', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5000) })
    .catch(() => { throw fail('PRIVATE_NETWORK'); });
  if (health.status !== 200) throw fail('READINESS');
  let healthValue;
  try { healthValue = JSON.parse((await boundedJsonBody(health, 'READINESS')).toString('utf8')); }
  catch { throw fail('READINESS'); }
  if (healthValue?.status !== 'ready' || healthValue.busy !== false) throw fail('READINESS');

  // Each exact phase gets its own domain-bound synthetic job, and retries of
  // the same phase reconcile that existing entry instead of running again.
  const ref = hmac(jobKey, `${fixture.domain}\n${mode}\n${commit}\n${fixture.sha}`);
  const timestamp = String(clock());
  if (!/^[0-9]{13}$/.test(timestamp)) throw fail('TIMESTAMP');
  const mime = 'audio/wav';
  const signature = hmac(key, ['v1', 'POST', '/v1/transcribe', ref, timestamp, mime, fixture.sha].join('\n'));
  const started = clock();
  const response = await fetcher(endpoint, { method: 'POST', cache: 'no-store', redirect: 'error',
    signal: AbortSignal.timeout(40_000), body: audio,
    headers: { 'content-type': mime, 'content-length': String(fixture.length), 'x-movil-audio-job': ref,
      'x-movil-audio-timestamp': timestamp, 'x-movil-audio-sha256': fixture.sha, 'x-movil-audio-signature': signature }
  }).catch(() => { throw fail('TRANSCRIBE_NETWORK'); });
  const bytes = await boundedJsonBody(response, 'RESPONSE');
  const expected = hmac(key, ['v1', 'RESPONSE', ref, timestamp, String(response.status), digest(bytes)].join('\n'));
  if (!validSignature(expected, response.headers.get('x-movil-audio-response-signature'))) throw fail('RESPONSE_AUTH');
  if (response.status !== 200) throw fail('TRANSCRIBE_HELD');
  let result;
  try { result = JSON.parse(bytes.toString('utf8')); }
  catch { throw fail('RESPONSE'); }
  if (result?.status !== 'transcribed' || result.language !== 'es' || !fixture.engines.has(result.engineVersion) ||
      typeof result.replayed !== 'boolean' || !Number.isFinite(result.durationMs) ||
      Math.abs(result.durationMs - fixture.durationMs) > 100 || !Number.isFinite(result.meanTokenProbability) ||
      result.meanTokenProbability < .80 || result.meanTokenProbability > 1 || !fixture.expected(result.transcript)) {
    throw fail('RESULT');
  }
  // The returned evidence contains only synthetic execution facts, not text,
  // request signatures, bodies, paths or customer identifiers.
  return { verified: true, mode, provider: 'private-whisper-cpu', engineVersion: result.engineVersion, language: result.language,
    durationMs: result.durationMs, meanTokenProbability: result.meanTokenProbability,
    replayed: result.replayed, elapsedMs: Math.max(0, clock() - started) };
}
