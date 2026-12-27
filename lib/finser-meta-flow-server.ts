import { inspectFixtureMetaConfiguration, type FixtureEnvironment, type FixtureMetaConfiguration } from '../scripts/movil-ai-mfin/fixture-flow-config.mjs'
import { FixtureError } from './finser-flow-fixture-service'
import { fixtureRequestOrigin } from './finser-flow-fixture-institution'
import { createFlowLabTransport, createNativeFlowLabHandler, FlowLabRequestError, type FlowFixtureAuthStage } from './finser-flow-fixture-transport'
import type { NativeFlowSubmission } from './finser-flow-fixture-transport'

export const fixtureMetaFlowPath = '/api/mfin/flow-fixture/meta'
const maximumBodyBytes = 64 * 1024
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

export function parseFixtureMetaConfiguration(env: FixtureEnvironment, now: Date): FixtureMetaConfiguration | null {
  return inspectFixtureMetaConfiguration(env, now).configuration
}

const deny = (status: number) => new Response(null, { status, headers })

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
  configuration: FixtureMetaConfiguration | null
  getService: () => FixtureMetaService | null | Promise<FixtureMetaService | null>
  clock?: () => Date
  reportAuthStage?: (stage: FlowFixtureAuthStage) => void
}) {
  const config = options.configuration
  const clock = options.clock ?? (() => new Date())
  function report(stage: FlowFixtureAuthStage) {
    try { options.reportAuthStage?.(stage) } catch { /* Best-effort diagnostic. */ }
  }
  const transport = config ? createFlowLabTransport({ privateKey: config.privateKey, appSecret: config.appSecret, reportAuthStage: report, handle: async request => {
    // Reachable only after HMAC, decryption, strict envelope validation and verification of any present JWT.
    const service = await Promise.resolve().then(options.getService).catch(() => { throw new FlowLabRequestError(503) })
    if (!service) throw new FlowLabRequestError(503)
    const handler = createNativeFlowLabHandler({ describe: token => describeToken(service, token), submit: (token, input) => submitToken(service, token, input) })
    return handler(request)
  } }) : null
  return async function POST(request: Request): Promise<Response> {
    if (!config || !transport || clock().getTime() >= config.expiresAtMs || !fixtureRequestOrigin(request, fixtureMetaFlowPath)) return deny(404)
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return deny(400)
    const contentEncoding = request.headers.get('content-encoding')
    if (contentEncoding !== null && contentEncoding.toLowerCase() !== 'identity') return deny(400)
    const signature = request.headers.get('x-hub-signature-256')
    if (signature === null || !/^sha256=[a-f0-9]{64}$/.test(signature)) {
      report('outer-signature-invalid')
      return deny(432)
    }
    try {
      const body = await boundedBody(request)
      const result = await transport.receive(body, signature)
      return new Response(result.body || null, { status: result.status, headers })
    } catch (error) { return deny(error instanceof FlowLabRequestError ? error.status : 400) }
  }
}
