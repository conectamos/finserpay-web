import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

const MAX_BODY_BYTES = 16_384
const MAX_CLOCK_SKEW_MS = 5 * 60_000
const keyIdPattern = /^[a-zA-Z0-9_-]{1,64}$/
const noncePattern = /^[a-f0-9]{32}$/
const signaturePattern = /^[a-f0-9]{64}$/
const pathPattern = /^\/api\/[a-zA-Z0-9_/-]{1,180}$/

export type MfinChannel =
  | 'conectamos-consent-to-movil'
  | 'movil-case-to-finser'
  | 'finser-form-result-to-movil'
  | 'finser-link-to-conectamos'
  | 'movil-individual-proof-to-finser'
  | 'finser-individual-proof-to-movil'
  | 'movil-continuation-to-finser'
  | 'finser-continuation-receipt-to-movil'
  | 'movil-outbox-poll-to-finser'
  | 'finser-outbox-poll-to-movil'
  | 'finser-continuation-to-conectamos'
  | 'finser-assessment-internal'

export type MfinSigningKey = { id: string; secret: Uint8Array }
export type MfinEndpoint = { channel: MfinChannel; path: string }
export type MfinSignedDelivery = { headers: Headers; body: Uint8Array }
export type MfinVerifiedDelivery<T> = {
  payload: T; channel: MfinChannel; timestamp: string; nonce: string; payloadDigest: string
}

function validEndpoint(endpoint: MfinEndpoint): boolean {
  return ['conectamos-consent-to-movil', 'movil-case-to-finser',
    'finser-form-result-to-movil', 'finser-link-to-conectamos','finser-assessment-internal',
    'movil-individual-proof-to-finser','finser-individual-proof-to-movil','movil-continuation-to-finser','finser-continuation-receipt-to-movil','finser-continuation-to-conectamos',
    'movil-outbox-poll-to-finser','finser-outbox-poll-to-movil'].includes(endpoint.channel) &&
    pathPattern.test(endpoint.path) && !endpoint.path.includes('//') && !endpoint.path.endsWith('/')
}

function validKey(key: MfinSigningKey): boolean {
  return keyIdPattern.test(key.id) && key.secret instanceof Uint8Array && key.secret.byteLength === 32
}

function hash(body: Uint8Array): string {
  return createHash('sha256').update(body).digest('hex')
}

function mac(endpoint: MfinEndpoint, key: MfinSigningKey, timestamp: string, nonce: string, body: Uint8Array): string {
  const context = ['mfin-delivery-v1', 'POST', endpoint.path, endpoint.channel,
    key.id, timestamp, nonce, hash(body)].join('\n')
  return createHmac('sha256', key.secret).update(context).digest('hex')
}

/** Server-only. The caller must validate its channel-specific payload before signing. */
export function signMfinDelivery(endpoint: MfinEndpoint, key: MfinSigningKey, payload: unknown,
  now = new Date(), nonce = randomBytes(16).toString('hex')): MfinSignedDelivery {
  if (!validEndpoint(endpoint) || !validKey(key) || !noncePattern.test(nonce) || !Number.isFinite(now.getTime())) {
    throw Error('Configuración de entrega financiera inválida.')
  }
  const json = JSON.stringify(payload)
  if (!json) throw Error('Entrega financiera inválida.')
  const body = Buffer.from(json, 'utf8')
  if (body.length > MAX_BODY_BYTES) throw Error('Entrega financiera inválida.')
  const timestamp = now.toISOString()
  return { body, headers: new Headers({
    'content-type': 'application/json', 'x-mfin-channel': endpoint.channel,
    'x-mfin-key-id': key.id, 'x-mfin-timestamp': timestamp, 'x-mfin-nonce': nonce,
    'x-mfin-signature': mac(endpoint, key, timestamp, nonce, body),
  }) }
}

/**
 * Authenticate raw bytes and constrain sender, route, time and schema. No network or logging.
 * A verified delivery is not a state transition. The receiver must consume the opaque business
 * event reference and its semantic digest transactionally, before doing any external action.
 * A producer may re-sign the same business event for retry after an uncertain transport failure.
 */
export function verifyMfinDelivery<T>(endpoint: MfinEndpoint, input: {
  method: string; path: string; headers: Headers; body: Uint8Array
}, resolveKey: (channel: MfinChannel, keyId: string) => MfinSigningKey | null,
  validate: (value: unknown) => T | null, now = new Date()): MfinVerifiedDelivery<T> | null {
  if (!validEndpoint(endpoint) || input.method !== 'POST' || input.path !== endpoint.path ||
      input.body.length < 2 || input.body.length > MAX_BODY_BYTES || !Number.isFinite(now.getTime())) return null
  const header = (name: string) => input.headers.get(name) ?? ''
  if (header('content-type') !== 'application/json' || header('x-mfin-channel') !== endpoint.channel) return null
  const keyId = header('x-mfin-key-id'), timestamp = header('x-mfin-timestamp')
  const nonce = header('x-mfin-nonce'), signature = header('x-mfin-signature')
  if (!keyIdPattern.test(keyId) || !noncePattern.test(nonce) || !signaturePattern.test(signature)) return null
  const sentAt = Date.parse(timestamp)
  if (!Number.isFinite(sentAt) || new Date(sentAt).toISOString() !== timestamp ||
      Math.abs(now.getTime() - sentAt) > MAX_CLOCK_SKEW_MS) return null
  try {
    const key = resolveKey(endpoint.channel, keyId)
    if (!key || !validKey(key) || key.id !== keyId) return null
    const expected = mac(endpoint, key, timestamp, nonce, input.body)
    if (!timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(signature, 'hex'))) return null
    const json = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(input.body)
    const parsed: unknown = JSON.parse(json)
    // Signing uses a single JSON representation. Reject duplicate keys, escapes with ambiguous
    // representation and extra content instead of letting distinct raw messages share one meaning.
    if (JSON.stringify(parsed) !== json) return null
    const payload = validate(parsed)
    if (!payload) return null
    return { payload, channel: endpoint.channel, timestamp, nonce, payloadDigest: hash(input.body) }
  } catch {
    return null
  }
}
