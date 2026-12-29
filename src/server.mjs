import { createServer } from 'node:http'
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { AUDIO_LIMITS, ENGINE_VERSION, QUALITY_ENGINE_VERSION, normalizeSpanish, validateAudio } from './transcriber.mjs'

const ROUTE = '/v1/transcribe'
const TIMESTAMP_WINDOW = 60_000
const hashPattern = /^[a-f0-9]{64}$/
const holdReasons = new Set(['timeout', 'uncertain', 'integrity', 'engine-failed'])
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const mac = (key, value) => createHmac('sha256', key).update(value).digest('hex')
export const requestSignature = (key, { ref, timestamp, mime, hash }) =>
  mac(key, `v1\nPOST\n${ROUTE}\n${ref}\n${timestamp}\n${mime}\n${hash}`)
export const responseSignature = (key, { ref, timestamp, status, bytes }) =>
  mac(key, `v1\nRESPONSE\n${ref}\n${timestamp}\n${status}\n${sha256(bytes)}`)

function uniqueHeader(req, name) {
  return req.headersDistinct[name]?.length === 1 ? req.headersDistinct[name][0] : null
}
function canonicalMime(raw) {
  const mime = raw?.trim().toLowerCase()
  if (mime === 'audio/wav' || mime === 'audio/x-wav') return 'audio/wav'
  if (mime === 'audio/ogg' || /^audio\/ogg;\s*codecs=opus$/.test(mime ?? '')) return 'audio/ogg; codecs=opus'
  return null
}
function authenticate(req, key, now) {
  const ref = uniqueHeader(req, 'x-movil-audio-job')
  const timestamp = uniqueHeader(req, 'x-movil-audio-timestamp')
  const hash = uniqueHeader(req, 'x-movil-audio-sha256')
  const supplied = uniqueHeader(req, 'x-movil-audio-signature')
  const mime = canonicalMime(uniqueHeader(req, 'content-type'))
  if (!hashPattern.test(ref ?? '') || !/^[0-9]{13}$/.test(timestamp ?? '') ||
      Math.abs(now() - Number(timestamp)) > TIMESTAMP_WINDOW || !mime ||
      !hashPattern.test(hash ?? '') || !hashPattern.test(supplied ?? '')) return null
  const identity = { ref, timestamp, hash, mime }
  const expected = requestSignature(key, identity)
  return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(supplied, 'hex')) ? identity : null
}
function send(res, status, value, key, identity) {
  const bytes = Buffer.from(JSON.stringify(value))
  const headers = { 'content-type': 'application/json; charset=utf-8', 'content-length': bytes.length,
    'cache-control': 'no-store', 'x-content-type-options': 'nosniff', connection: 'close' }
  if (identity) headers['x-movil-audio-response-signature'] = responseSignature(key, { ...identity, status, bytes })
  res.writeHead(status, headers)
  res.end(bytes)
}
async function readBody(req, length) {
  const bytes = Buffer.allocUnsafe(length)
  let offset = 0
  for await (const chunk of req) {
    if (offset + chunk.length > length) throw new Error('size')
    chunk.copy(bytes, offset)
    offset += chunk.length
  }
  if (offset !== length) throw new Error('size')
  return bytes
}
function normalizeResult(result, audio) {
  if (result?.status === 'transcribed') {
    const transcript = normalizeSpanish(result.transcript)
    if (transcript && result.language === 'es' && [ENGINE_VERSION, QUALITY_ENGINE_VERSION].includes(result.engineVersion) &&
        result.durationMs === Math.round(audio.durationMs) && Number.isFinite(result.meanTokenProbability) &&
        result.meanTokenProbability >= 0.80 && result.meanTokenProbability <= 1) {
      return { status: 'transcribed', language: 'es', engineVersion: result.engineVersion, durationMs: result.durationMs,
        transcript, meanTokenProbability: result.meanTokenProbability }
    }
  }
  const reason = result?.status === 'held' && holdReasons.has(result.reason) ? result.reason : 'uncertain'
  return { status: 'held', reason }
}

export function createAudioServer({ enabled = false, key, provider, ledger, now = Date.now } = {}) {
  const ready = enabled && Buffer.isBuffer(key) && key.length === 32 && provider && ledger
  let busy = false
  const server = createServer({ maxHeaderSize: 8192 }, async (req, res) => {
    let identity
    const reply = (status, data) => send(res, status, data, key, identity)
    try {
      if (req.method === 'GET' && req.url === '/health') {
        return reply(enabled && !ready ? 503 : 200, { status: ready ? 'ready' : enabled ? 'unavailable' : 'disabled', busy })
      }
      if (req.method !== 'POST' || req.url !== ROUTE) return reply(404, { status: 'not-found' })
      if (!ready) return reply(503, { status: 'unavailable' })
      identity = authenticate(req, key, now)
      if (!identity) return reply(401, { status: 'unauthorized' })
      const lengthHeader = uniqueHeader(req, 'content-length')
      if (req.headersDistinct['transfer-encoding'] || req.headersDistinct['content-encoding'] ||
          !/^[1-9][0-9]{0,8}$/.test(lengthHeader ?? '')) return reply(400, { status: 'rejected', reason: 'size' })
      const length = Number(lengthHeader)
      if (length > AUDIO_LIMITS.bytes) return reply(413, { status: 'rejected', reason: 'size' })
      const bytes = await readBody(req, length)
      let audio
      try { audio = validateAudio({ bytes, contentType: identity.mime, sha256: identity.hash }) }
      catch { return reply(422, { status: 'rejected', reason: 'invalid-audio' }) }

      const claim = ledger.claim(identity)
      if (claim.kind === 'mismatch') return reply(409, { status: 'rejected', reason: 'replay-mismatch' })
      if (claim.kind === 'busy') return reply(429, { status: 'busy' })
      if (claim.kind === 'capacity') return reply(503, { status: 'unavailable' })
      if (claim.kind === 'replay') return reply(claim.result.status === 'transcribed' ? 200 : 422, { ...claim.result, replayed: true })

      busy = true
      try {
        let result
        try { result = normalizeResult(await provider.transcribe(audio), audio) }
        catch { result = { status: 'held', reason: 'engine-failed' } }
        if (!ledger.complete({ ref: identity.ref, lease: claim.lease, result })) {
          return reply(422, { status: 'held', reason: 'integrity', replayed: false })
        }
        return reply(result.status === 'transcribed' ? 200 : 422, { ...result, replayed: false })
      } finally { busy = false }
    } catch {
      if (!res.headersSent && !res.destroyed) reply(503, { status: 'unavailable' })
    }
  })
  server.headersTimeout = 5_000
  server.requestTimeout = 10_000
  server.keepAliveTimeout = 1_000
  server.maxHeadersCount = 24
  server.maxConnections = 8
  // Bound a stalled body/connection while allowing the 30-second CPU operation.
  server.setTimeout(40_000, socket => socket.destroy())
  server.on('clientError', (_error, socket) => socket.destroy())
  return server
}
