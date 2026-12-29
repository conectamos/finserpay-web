import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash, randomBytes } from 'node:crypto'
import { request } from 'node:http'
import { mkdtemp, readdir, readFile, rm, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { openLedger } from '../src/ledger.mjs'
import { createAudioServer, requestSignature, responseSignature } from '../src/server.mjs'
import { AUDIO_LIMITS, ENGINE_VERSION } from '../src/transcriber.mjs'

const key = randomBytes(32)
const ledgerKey = randomBytes(32)
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const job = label => hash(label)
const fixturePhrase = 'Hola, quisiera conocer mis próximas cuotas.'
function wav(duration = 1000, amplitude = 1000) {
  const samples = duration * 16
  const output = Buffer.alloc(44 + samples * 2)
  output.write('RIFF', 0); output.writeUInt32LE(output.length - 8, 4); output.write('WAVEfmt ', 8)
  output.writeUInt32LE(16, 16); output.writeUInt16LE(1, 20); output.writeUInt16LE(1, 22)
  output.writeUInt32LE(16000, 24); output.writeUInt32LE(32000, 28); output.writeUInt16LE(2, 32); output.writeUInt16LE(16, 34)
  output.write('data', 36); output.writeUInt32LE(samples * 2, 40)
  for (let i = 0; i < samples; i++) output.writeInt16LE(Math.round(Math.sin(i / 12) * amplitude), 44 + i * 2)
  return output
}
const result = { status: 'transcribed', language: 'es', engineVersion: ENGINE_VERSION,
  durationMs: 1000, transcript: fixturePhrase, meanTokenProbability: 0.93 }
async function listen(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${server.address().port}`
}
async function stop(server) {
  await new Promise(resolve => { server.closeAllConnections(); server.close(resolve) })
}
function packet({ ref = job('fixture'), bytes = wav(), timestamp = Date.now(), mime = 'audio/wav', digest = hash(bytes), signingKey = key } = {}) {
  const identity = { ref, timestamp: String(timestamp), hash: digest, mime }
  return { bytes, identity, headers: { 'content-type': mime, 'x-movil-audio-job': ref,
    'x-movil-audio-timestamp': identity.timestamp, 'x-movil-audio-sha256': digest,
    'x-movil-audio-signature': requestSignature(signingKey, identity) } }
}
async function post(url, p) {
  const response = await fetch(`${url}/v1/transcribe`, { method: 'POST', headers: p.headers, body: p.bytes })
  const bytes = Buffer.from(await response.arrayBuffer())
  return { status: response.status, value: JSON.parse(bytes.toString('utf8')), bytes,
    signature: response.headers.get('x-movil-audio-response-signature') }
}
function verify(response, p) {
  assert.equal(response.signature, responseSignature(key, { ...p.identity, status: response.status, bytes: response.bytes }))
}
async function setup(t, options = {}) {
  const root = await realpath(tmpdir())
  const path = await mkdtemp(join(root, 'movil-audio-test-'))
  const filename = join(path, 'ledger.sqlite')
  let ledger = openLedger({ path: filename, key: ledgerKey, now: options.now, maxJobs: options.maxJobs })
  let calls = 0
  const provider = { async transcribe(audio) { calls++; return options.provider ? options.provider(audio) : result } }
  const server = createAudioServer({ enabled: true, key, ledger, provider, now: options.now })
  const url = await listen(server)
  let currentServer = server
  t.after(async () => {
    if (currentServer) await stop(currentServer)
    ledger.close()
    if (dirname(resolve(path)) === resolve(root) && path.startsWith(join(root, 'movil-audio-test-'))) await rm(path, { recursive: true, force: true })
  })
  return { url, path, ledger, calls: () => calls, async restart() {
    await stop(currentServer)
    ledger.close()
    ledger = openLedger({ path: filename, key: ledgerKey, now: options.now, maxJobs: options.maxJobs })
    currentServer = createAudioServer({ enabled: true, key, ledger, provider, now: options.now })
    return listen(currentServer)
  } }
}

test('default off starts health without credentials and rejects all jobs', async t => {
  const server = createAudioServer()
  t.after(() => stop(server))
  const url = await listen(server)
  const response = await fetch(`${url}/health`)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { status: 'disabled', busy: false })
  assert.equal((await post(url, packet())).status, 503)
})

test('enabled misconfiguration is unavailable and never processes jobs', async t => {
  const server = createAudioServer({ enabled: true })
  t.after(() => stop(server))
  const url = await listen(server)
  assert.equal((await fetch(`${url}/health`)).status, 503)
  assert.equal((await post(url, packet())).status, 503)
})

test('request authentication, timestamp and body integrity fail closed', async t => {
  const lab = await setup(t)
  const badKey = await post(lab.url, packet({ signingKey: randomBytes(32) }))
  assert.equal(badKey.status, 401); assert.equal(badKey.signature, null)
  assert.equal((await post(lab.url, packet({ timestamp: Date.now() - 61_000 }))).status, 401)
  assert.equal((await post(lab.url, packet({ ref: 'not-opaque' }))).status, 401)
  const p = packet({ digest: hash('tampered') })
  const changed = await post(lab.url, p)
  assert.equal(changed.status, 422); verify(changed, p)
  assert.equal((await post(lab.url, packet({ bytes: wav(30_100) }))).status, 422)
  assert.equal((await post(lab.url, packet({ mime: 'application/octet-stream' }))).status, 401)
  assert.equal(lab.calls(), 0)
})

test('size and duplicate authentication headers fail before reading media or running inference', async t => {
  const lab = await setup(t)
  const p = packet()
  const response = await new Promise((resolve, reject) => {
    const req = request(`${lab.url}/v1/transcribe`, { method: 'POST', headers: {
      ...p.headers, 'content-length': AUDIO_LIMITS.bytes + 1
    } }, res => { res.resume(); res.once('end', () => resolve(res)) })
    req.once('error', reject); req.end()
  })
  assert.equal(response.statusCode, 413)
  const duplicate = await new Promise((resolve, reject) => {
    const req = request(`${lab.url}/v1/transcribe`, { method: 'POST', headers: {
      ...p.headers, 'x-movil-audio-signature': [p.headers['x-movil-audio-signature'], p.headers['x-movil-audio-signature']],
      'content-length': p.bytes.length
    } }, res => { res.resume(); res.once('end', () => resolve(res.statusCode)) })
    req.once('error', reject); req.end(p.bytes)
  })
  assert.equal(duplicate, 401)
  assert.equal(lab.calls(), 0)
})

test('valid request returns signed result, exact retry replays, conflicting hash cannot rerun', async t => {
  const lab = await setup(t)
  const p = packet()
  const first = await post(lab.url, p)
  assert.equal(first.status, 200); verify(first, p)
  assert.deepEqual(first.value, { ...result, replayed: false })
  const replay = await post(lab.url, p)
  assert.equal(replay.status, 200); verify(replay, p)
  assert.deepEqual(replay.value, { ...result, replayed: true })
  const mismatchPacket = packet({ bytes: wav(1000, 1200) })
  const mismatch = await post(lab.url, mismatchPacket)
  assert.equal(mismatch.status, 409); verify(mismatch, mismatchPacket)
  assert.equal(lab.calls(), 1)
})

test('single concurrency holds competing claims and replay is encrypted across restart', async t => {
  let release, entered
  const started = new Promise(resolve => { entered = resolve })
  const pending = new Promise(resolve => { release = resolve })
  const lab = await setup(t, { provider: async () => { entered(); await pending; return result } })
  const p = packet()
  const first = post(lab.url, p)
  await started
  assert.deepEqual(await (await fetch(`${lab.url}/health`)).json(), { status: 'ready', busy: true })
  const same = await post(lab.url, p)
  assert.equal(same.status, 429); verify(same, p)
  assert.equal((await post(lab.url, packet({ ref: job('another') }))).status, 429)
  release()
  assert.equal((await first).status, 200)
  const url = await lab.restart()
  const replay = await post(url, p)
  assert.equal(replay.value.replayed, true); verify(replay, p)
  assert.equal(lab.calls(), 1)
  for (const name of await readdir(lab.path)) {
    const contents = await readFile(join(lab.path, name))
    assert.equal(contents.includes(Buffer.from(fixturePhrase)), false)
    assert.equal(contents.includes(p.bytes), false)
  }
})

test('uncertainty stays terminal, expired payload remains tombstoned, capacity is bounded', async t => {
  let clock = Date.now()
  const now = () => clock
  const lab = await setup(t, { now, maxJobs: 1, provider: async () => ({ ...result, meanTokenProbability: 0.7 }) })
  const p = packet({ timestamp: clock })
  const held = await post(lab.url, p)
  assert.equal(held.status, 422); assert.equal(held.value.reason, 'uncertain'); verify(held, p)
  clock += 15 * 60_000 + 1
  const replay = await post(lab.url, packet({ timestamp: clock }))
  assert.deepEqual(replay.value, { status: 'held', reason: 'expired', replayed: true })
  assert.equal((await post(lab.url, packet({ ref: job('new'), timestamp: clock }))).status, 503)
  assert.equal(lab.calls(), 1)
})

test('expired crashed lease cannot reprocess and another independent job may proceed', async t => {
  let clock = Date.now()
  const now = () => clock
  const lab = await setup(t, { now })
  const p = packet({ timestamp: clock })
  assert.equal(lab.ledger.claim(p.identity).kind, 'claimed')
  assert.equal((await post(lab.url, p)).status, 429)
  clock += 45_001
  const expired = await post(lab.url, packet({ timestamp: clock }))
  assert.equal(expired.value.reason, 'expired')
  assert.equal(lab.calls(), 0)
  assert.equal((await post(lab.url, packet({ ref: job('independent'), timestamp: clock }))).status, 200)
  assert.equal(lab.calls(), 1)
})
