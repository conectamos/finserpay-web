import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash, randomBytes } from 'node:crypto'
import { request } from 'node:http'
import { mkdtemp, readdir, readFile, rm, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { openLedger } from '../src/ledger.mjs'
import { createAudioServer, requestSignature, responseSignature } from '../src/server.mjs'
import { AUDIO_LIMITS, ENGINE_VERSION, QUALITY_ENGINE_VERSION, parseWhisperTranscript, transcribeWhisperCandidates, validateAudio } from '../src/transcriber.mjs'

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

// Synthetic single-stream voice note: OpusHead, OpusTags, then Opus silence.
function oggPage(sequence, flags, granule, packets, serial = 0) {
  const laces = []
  for (const p of packets) {
    let size = p.length
    while (size >= 255) { laces.push(255); size -= 255 }
    laces.push(size)
  }
  const header = Buffer.alloc(27 + laces.length)
  header.write('OggS'); header[5] = flags; header.writeBigUInt64LE(granule, 6)
  header.writeUInt32LE(serial, 14); header.writeUInt32LE(sequence, 18); header[26] = laces.length
  Buffer.from(laces).copy(header, 27)
  return withPageCrc(Buffer.concat([header, ...packets]))
}

function withPageCrc(page) {
  page.writeUInt32LE(0, 22)
  let crc = 0
  for (const byte of page) {
    crc ^= byte << 24
    for (let bit = 0; bit < 8; bit++) crc = crc & 0x80000000 ? (crc << 1) ^ 0x04c11db7 : crc << 1
  }
  page.writeUInt32LE(crc >>> 0, 22)
  return page
}

function oggPages({ eos = true, granule = 48_312n, terminalSerial = 0, terminalSequence = 2, malformedTags = false } = {}) {
  const head = Buffer.alloc(19)
  head.write('OpusHead'); head[8] = 1; head[9] = 1; head.writeUInt16LE(312, 10); head.writeUInt32LE(48_000, 12)
  const vendor = Buffer.from('synthetic')
  const tags = Buffer.alloc(16 + vendor.length)
  tags.write('OpusTags'); tags.writeUInt32LE(malformedTags ? 1_000 : vendor.length, 8); vendor.copy(tags, 12)
  const packets = Array.from({ length: 51 }, () => Buffer.from([0xf8, 0xff, 0xfe]))
  return [oggPage(0, 2, 0n, [head]), oggPage(1, 0, 0n, [tags]), oggPage(terminalSequence, eos ? 4 : 0, granule, packets, terminalSerial)]
}

function checkOgg(bytes) {
  return validateAudio({ bytes, contentType: 'audio/ogg; codecs=opus', sha256: hash(bytes) })
}

const result = { status: 'transcribed', language: 'es', engineVersion: ENGINE_VERSION,
  durationMs: 1000, transcript: fixturePhrase, meanTokenProbability: 0.93 }

function whisperResult(modelType, text, probabilities, language = 'es') {
  return { model: { type: modelType, multilingual: true }, result: { language },
    transcription: [{ text, offsets: { from: 0, to: 1000 },
      tokens: probabilities.map((p, id) => ({ id, text: 'palabra', p })) }] }
}

test('quality fallback uses the stronger local model only for uncertain valid Spanish output', async () => {
  const calls = []
  const decode = responses => async type => { calls.push(type); return responses[type] }
  const high = whisperResult('base', 'Quiero un iPhone 13.', [0.89, 0.91])
  const weak = whisperResult('base', 'Ahí fue un 13.', [0.61, 0.69])
  const improved = whisperResult('small', 'iPhone 13, por favor.', [0.82, 0.90])
  assert.deepEqual(await transcribeWhisperCandidates({ durationMs: 1000, decode: decode({ base: high }) }),
    { transcript: 'Quiero un iPhone 13.', meanTokenProbability: 0.9, engineVersion: ENGINE_VERSION })
  assert.deepEqual(calls.splice(0), ['base'])
  assert.deepEqual(await transcribeWhisperCandidates({ durationMs: 1000, decode: decode({ base: weak, small: improved }) }),
    { transcript: improved.transcription[0].text, meanTokenProbability: 0.86, engineVersion: QUALITY_ENGINE_VERSION })
  assert.deepEqual(calls.splice(0), ['base', 'small'])
  assert.equal(await transcribeWhisperCandidates({ durationMs: 1000, decode: decode({ base: weak,
    small: whisperResult('small', 'Quiero pagar.', [0.77, 0.80]) }) }), null)
  assert.deepEqual(calls.splice(0), ['base', 'small'])
  for (const invalid of [null, whisperResult('small', 'iPhone.', [0.91]),
    whisperResult('base', 'English.', [0.91], 'en'), whisperResult('base', '[inaudible]', [0.91])]) {
    assert.equal(await transcribeWhisperCandidates({ durationMs: 1000, decode: decode({ base: invalid, small: improved }) }), null)
    assert.deepEqual(calls.splice(0), ['base'])
  }
  assert.equal(parseWhisperTranscript(whisperResult('small', 'Frase.', [0.24, 1, 1, 1]), 1000, 'small'), null)
  assert.equal(parseWhisperTranscript(improved, 1000), null)
})

test('signed quality result reports the true allowlisted version and replays identically', async t => {
  let engine = QUALITY_ENGINE_VERSION
  let confidence = 0.91
  const lab = await setup(t, { provider: async () => ({ ...result, engineVersion: engine, meanTokenProbability: confidence }) })
  const p = packet({ ref: job('quality-model') })
  const first = await post(lab.url, p)
  assert.equal(first.status, 200); assert.equal(first.value.engineVersion, QUALITY_ENGINE_VERSION); verify(first, p)
  engine = 'whisper.cpp/v1.8.3/unapproved'
  const invalid = packet({ ref: job('unknown-model') })
  const held = await post(lab.url, invalid)
  assert.equal(held.status, 422); assert.equal(held.value.reason, 'uncertain'); verify(held, invalid)
  engine = QUALITY_ENGINE_VERSION; confidence = 0.79
  const low = packet({ ref: job('uncertain-model') })
  const lowHeld = await post(lab.url, low)
  assert.equal(lowHeld.status, 422); verify(lowHeld, low)
  const replay = await post(await lab.restart(), p)
  assert.equal(replay.status, 200); assert.equal(replay.value.engineVersion, QUALITY_ENGINE_VERSION)
  assert.deepEqual(replay.value, { ...first.value, replayed: true }); verify(replay, p)
  assert.equal(lab.calls(), 3)
})

test('an uncertain possible opt-out or sensitive financial request cannot be retried into a commercial intent', async () => {
  const highSales=whisperResult('small','Quiero comprar un iPhone 13.',[0.92,0.94])
  for(const possible of ['No me escriban más.', 'No quiero que me envíen mensajes.', 'Mi cédula es 12345678.',
    'Mi crédito.', 'Quiero pagar mi cuota.', 'Solicito una prórroga.', 'Ya hice un pago.', 'Autorizo consultar.']) {
    const calls=[]
    const result=await transcribeWhisperCandidates({durationMs:1000,decode:async model=>{
      calls.push(model);return model==='base'?whisperResult('base',possible,[0.65,0.70]):highSales
    }})
    assert.equal(result,null);assert.deepEqual(calls,['base'])
  }
  for(const text of ['No me escriban más.', 'Quiero pagar mi cuota.','Mi cédula es 12345678.']) {
    const calls=[]
    const result=await transcribeWhisperCandidates({durationMs:1000,decode:async model=>{
      calls.push(model);return whisperResult('base',text,[0.91,0.93])
    }})
    assert.equal(result.transcript,text);assert.equal(result.engineVersion,ENGINE_VERSION);assert.deepEqual(calls,['base'])
  }
  const calls=[]
  const result=await transcribeWhisperCandidates({durationMs:1000,decode:async model=>{
    calls.push(model);return model==='base'?whisperResult('base','Quiero iPhone 13 de 128 GB.',[0.67,0.70]):highSales
  }})
  assert.equal(result.engineVersion,QUALITY_ENGINE_VERSION);assert.deepEqual(calls,['base','small'])
})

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

test('complete WhatsApp Ogg/Opus without the EOS flag reaches the signed transcriber once', async t => {
  const pages = oggPages()
  const ordinary = Buffer.concat(pages)
  const finalPageWithoutEos = Buffer.from(pages[2])
  finalPageWithoutEos[5] &= ~4
  const whatsapp = Buffer.concat([pages[0], pages[1], withPageCrc(finalPageWithoutEos)])
  assert.equal(checkOgg(ordinary).durationMs, 1000)
  assert.equal(checkOgg(whatsapp).durationMs, 1000)
  const lab = await setup(t, { provider: audio => {
    assert.equal(audio.format, 'ogg'); assert.equal(audio.durationMs, 1000)
    assert.deepEqual(audio.bytes, whatsapp)
    return result
  } })
  const p = packet({ bytes: whatsapp, mime: 'audio/ogg; codecs=opus' })
  const first = await post(lab.url, p)
  assert.equal(first.status, 200); verify(first, p)
  const replay = await post(lab.url, p)
  assert.equal(replay.status, 200); verify(replay, p)
  assert.equal(replay.value.replayed, true)
  assert.equal(lab.calls(), 1)
})

test('no-EOS compatibility preserves page integrity, packet boundaries and defined timing', async t => {
  const pages = oggPages({ eos: false })
  const complete = Buffer.concat(pages)
  const badCrc = Buffer.from(complete)
  badCrc[badCrc.length-1] ^= 1
  const unfinished = oggPage(2, 0, 48_312n, [Buffer.alloc(255)])
  // Remove the final zero lacing value from an exact 255-byte packet so the
  // last packet claims continuation; keep page CRC correct for this test.
  const partial = Buffer.concat([unfinished.subarray(0, 28), unfinished.subarray(29)])
  partial[26] = 1
  withPageCrc(partial)
  const invalid = [
    complete.subarray(0, -1), badCrc, Buffer.concat([pages[0], pages[1]]),
    Buffer.concat([pages[0], pages[1], partial]),
    Buffer.concat(oggPages({ eos: false, granule: 0xffffffffffffffffn })),
    Buffer.concat(oggPages({ eos: false, granule: 0n })),
    Buffer.concat(oggPages({ eos: false, granule: 48_000n * 31n })),
    Buffer.concat(oggPages({ eos: false, terminalSerial: 1 })),
    Buffer.concat(oggPages({ eos: false, terminalSequence: 3 })),
    Buffer.concat(oggPages({ eos: false, malformedTags: true })),
  ]
  const lab = await setup(t)
  for (let i = 0; i < invalid.length; i++) {
    assert.throws(() => checkOgg(invalid[i]))
    const p = packet({ ref: job(`invalid-ogg-${i}`), bytes: invalid[i], mime: 'audio/ogg; codecs=opus' })
    const response = await post(lab.url, p)
    assert.equal(response.status, 422); verify(response, p)
    assert.equal(response.value.reason, 'invalid-audio')
  }
  assert.equal(lab.calls(), 0)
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
