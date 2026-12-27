import { createHash, createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto'
import { FixtureError } from './finser-flow-fixture-service'
import { createFlowLabTransport, createNativeFlowLabHandler, FlowLabRequestError } from './finser-flow-fixture-transport'
import type { NativeFlowSubmission } from './finser-flow-fixture-transport'

export const fixtureMetaFlowPath = '/api/mfin/flow-fixture/meta'
const officialOrigin = 'https://finserpay.com'
const maximumBodyBytes = 64 * 1024
const maximumActivationMs = 24 * 60 * 60 * 1000
const prefix = 'FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_'
const headers = {
  'Cache-Control': 'private, no-store, max-age=0',
  'Content-Type': 'text/plain',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Robots-Tag': 'noindex, nofollow',
}

type Description = {
  status: string
  quote: { id: string; device: string; initial: number; installments: number; paymentPerInstallment: number }
  basicFields: readonly { name: string }[]
}

export type FixtureMetaService = {
  describeFlow(token: string): Description | null | Promise<Description | null>
  submitFlow(token: string, input: NativeFlowSubmission): { status: string } | null | Promise<{ status: string } | null>
}

function describeToken(service: FixtureMetaService, token: string) {
  return Promise.resolve().then(() => service.describeFlow(token)).catch(error => {
    if (error instanceof FixtureError) {
      if (error.code === 'invalid' || error.code === 'expired' || error.code === 'not-found') return null
      throw new FlowLabRequestError(503)
    }
    throw error
  })
}

function submitToken(service: FixtureMetaService, token: string, input: NativeFlowSubmission) {
  return Promise.resolve().then(() => service.submitFlow(token, input)).catch(error => {
    if (error instanceof FixtureError) {
      if (error.code === 'expired' || error.code === 'not-found') throw new FlowLabRequestError(427)
      if (error.code === 'invalid' || error.code === 'conflict') return null
      throw new FlowLabRequestError(503)
    }
    throw error
  })
}

type FixtureEnvironment = Record<string, string | undefined>
type Configuration = { origin: string; expiresAtMs: number; appSecret: string; privateKey: KeyObject }

export function parseFixtureMetaConfiguration(env: FixtureEnvironment, now: Date): Configuration | null {
  if (env[`${prefix}ENABLED`] !== 'true' || env[`${prefix}APPROVED`] !== 'true') return null
  const origin = env[`${prefix}ORIGIN`]
  const expiresAt = env[`${prefix}EXPIRES_AT`]
  const appSecret = env[`${prefix}APP_SECRET`]
  const privateKeyPem = env[`${prefix}PRIVATE_KEY_PEM`]
  const expectedFingerprint = env[`${prefix}PUBLIC_KEY_SHA256`]
  const passphrase = env[`${prefix}PRIVATE_KEY_PASSPHRASE`]
  if (origin !== officialOrigin || !expiresAt || !appSecret || !privateKeyPem || !expectedFingerprint ||
      !/^[a-fA-F0-9]{32}$/.test(appSecret) || !/^[a-fA-F0-9]{64}$/.test(expectedFingerprint) ||
      privateKeyPem.length > 16_384 || (passphrase !== undefined && passphrase.length > 1024)) return null
  const expiresAtMs = Date.parse(expiresAt)
  if (!Number.isFinite(expiresAtMs) || !Number.isFinite(now.getTime()) || new Date(expiresAtMs).toISOString() !== expiresAt ||
      expiresAtMs <= now.getTime() || expiresAtMs - now.getTime() > maximumActivationMs) return null
  try {
    const privateKey = createPrivateKey({ key: privateKeyPem, format: 'pem', ...(passphrase ? { passphrase } : {}) })
    if (privateKey.asymmetricKeyType !== 'rsa' || privateKey.asymmetricKeyDetails?.modulusLength !== 2048) return null
    const publicKey = createPublicKey(privateKey).export({ type: 'spki', format: 'der' })
    if (createHash('sha256').update(publicKey).digest('hex') !== expectedFingerprint.toLowerCase()) return null
    return { origin, expiresAtMs, appSecret, privateKey }
  } catch { return null }
}

const deny = (status: number) => new Response(null, { status, headers })

function correctRequest(request: Request, origin: string) {
  let url: URL
  try { url = new URL(request.url) } catch { return false }
  const expectedHost = new URL(origin).host
  const host = request.headers.get('host')
  const forwardedHost = request.headers.get('x-forwarded-host')
  const forwardedProto = request.headers.get('x-forwarded-proto')
  if (request.method !== 'POST' || url.pathname !== fixtureMetaFlowPath || url.search || url.hash || url.username || url.password ||
      (host !== null && host !== expectedHost) || (forwardedHost !== null && forwardedHost !== expectedHost) ||
      (forwardedProto !== null && forwardedProto !== 'https')) return false
  // Railway terminates TLS and may construct an internal HTTP request. Only the precise public host is accepted.
  return url.origin === origin || (url.protocol === 'http:' && host === expectedHost && forwardedProto === 'https')
}

async function boundedBody(request: Request): Promise<Uint8Array> {
  const length = request.headers.get('content-length')
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > maximumBodyBytes)) throw new FlowLabRequestError(413)
  const reader = request.body?.getReader()
  if (!reader) throw new FlowLabRequestError(400)
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maximumBodyBytes) {
        await reader.cancel().catch(() => {})
        throw new FlowLabRequestError(413)
      }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  if (total === 0) throw new FlowLabRequestError(400)
  const body = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength }
  return body
}

/** Candidate for a dedicated, explicitly authorized synthetic fixture. This handler has no database or provider credentials. */
export function createFixtureMetaFlowHandler(options: {
  configuration: Configuration | null
  getService: () => FixtureMetaService | null | Promise<FixtureMetaService | null>
  clock?: () => Date
}) {
  const config = options.configuration
  const clock = options.clock ?? (() => new Date())
  const transport = config ? createFlowLabTransport({ privateKey: config.privateKey, appSecret: config.appSecret, handle: async request => {
    // This callback is reachable only after signature, encryption, JWT and strict envelope validation.
    const service = await Promise.resolve().then(options.getService).catch(() => { throw new FlowLabRequestError(503) })
    if (!service) throw new FlowLabRequestError(503)
    const handler = createNativeFlowLabHandler({ describe: token => describeToken(service, token), submit: (token, input) => submitToken(service, token, input) })
    return handler(request)
  } }) : null
  return async function POST(request: Request): Promise<Response> {
    if (!config || !transport || clock().getTime() >= config.expiresAtMs || !correctRequest(request, config.origin)) return deny(404)
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return deny(400)
    const contentEncoding = request.headers.get('content-encoding')
    if (contentEncoding !== null && contentEncoding.toLowerCase() !== 'identity') return deny(400)
    const signature = request.headers.get('x-hub-signature-256')
    if (signature === null || !/^sha256=[a-f0-9]{64}$/.test(signature)) return deny(432)
    try {
      const body = await boundedBody(request)
      const result = await transport.receive(body, signature)
      return new Response(result.body || null, { status: result.status, headers })
    } catch (error) { return deny(error instanceof FlowLabRequestError ? error.status : 400) }
  }
}
