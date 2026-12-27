import { constants, createCipheriv, createDecipheriv, createHmac, privateDecrypt, publicEncrypt, randomBytes, timingSafeEqual, type KeyObject } from 'node:crypto'

// Local fixture for the official Meta data exchange envelope. No network or live credentials.
// https://developers.facebook.com/documentation/business-messaging/whatsapp/flows/guides/implementingyourflowendpoint
export type FlowRequest = {
  version: '3.0' | '4.0'
  action: 'INIT' | 'BACK' | 'data_exchange' | 'ping'
  screen?: string
  flow_token?: string
  flow_token_signature?: string
  data?: Record<string, unknown>
}

export type FlowResponse = { screen?: string; data: Record<string, unknown> }
type Secret = string | Uint8Array
type Key = string | KeyObject
type FlowRequestHandler = (request: FlowRequest) => FlowResponse | Promise<FlowResponse>
type FlowHttpResult = { status: number; contentType: 'text/plain'; body: string }
export type FlowFixtureAuthStage = 'outer-signature-invalid' | 'token-signature-invalid' | 'token-signature-absent' | 'token-signature-valid' | 'token-scope-rejected'

const maximumBodyBytes = 64 * 1024
const maximumTokenLength = 256
const tagLength = 16
const validToken = (value: unknown): value is string => typeof value === 'string' && value.length >= 32 && value.length <= maximumTokenLength && /^[a-zA-Z0-9_-]+$/.test(value)
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

export class FlowLabRequestError extends Error {
  readonly status: number
  constructor(status: number = 400) {
    super('Solicitud del Flow no válida')
    this.status = status
  }
}

function exactKeys(value: Record<string, unknown>, allowed: readonly string[]) {
  return Object.keys(value).every(key => allowed.includes(key))
}

function sameBytes(actual: Uint8Array, expected: Uint8Array) {
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

function strictBase64(value: unknown, maximumBytes: number): Buffer {
  if (typeof value !== 'string' || value.length > Math.ceil(maximumBytes / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new Error('Codificación inválida')
  const bytes = Buffer.from(value, 'base64')
  if (bytes.length > maximumBytes || bytes.toString('base64') !== value) throw new Error('Codificación inválida')
  return bytes
}

function parseBase64Url(value: string): Buffer {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('JWT inválida')
  const bytes = Buffer.from(value, 'base64url')
  if (bytes.toString('base64url') !== value) throw new Error('JWT inválida')
  return bytes
}

function json(raw: Uint8Array): unknown {
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
}

function validateRequest(value: unknown): asserts value is FlowRequest {
  if (!isRecord(value) || !exactKeys(value, ['version', 'action', 'screen', 'flow_token', 'flow_token_signature', 'data']) ||
      (value.version !== '3.0' && value.version !== '4.0') ||
      typeof value.action !== 'string' || !['INIT', 'BACK', 'data_exchange', 'ping'].includes(value.action)) throw new FlowLabRequestError()
  if (Object.hasOwn(value, 'flow_token_signature') && typeof value.flow_token_signature !== 'string') throw new FlowLabRequestError(432)
  if (value.action === 'ping') return
  if (!validToken(value.flow_token)) throw new FlowLabRequestError(427)
  if ((value.screen !== undefined && typeof value.screen !== 'string') ||
      (value.data !== undefined && !isRecord(value.data))) throw new FlowLabRequestError()
  // Meta's error notification can omit `screen`; it must still pass raw request authentication and decryption.
  if (value.action === 'data_exchange' && (!isRecord(value.data) || (!value.screen && typeof value.data.error !== 'string'))) throw new FlowLabRequestError()
}

function validTokenSignature(token: string, signature: string, secret: Secret) {
  if (signature.length > 4096) return false
  try {
    const parts = signature.split('.')
    if (parts.length !== 3) return false
    const [header, payload, proof] = parts
    const digest = createHmac('sha256', secret).update(`${header}.${payload}`).digest()
    if (!sameBytes(parseBase64Url(proof), digest)) return false
    const decodedHeader = json(parseBase64Url(header))
    const decodedPayload = json(parseBase64Url(payload))
    return isRecord(decodedHeader) && decodedHeader.alg === 'HS256' && !('crit' in decodedHeader) &&
      isRecord(decodedPayload) && decodedPayload.flow_token === token
  } catch { return false }
}

function encrypt(value: unknown, key: Buffer, iv: Buffer): Buffer {
  const cipher = createCipheriv('aes-128-gcm', key, iv, { authTagLength: tagLength })
  return Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final(), cipher.getAuthTag()])
}

function decrypt(value: Buffer, key: Buffer, iv: Buffer): unknown {
  if (key.length !== 16 || iv.length !== 16 || value.length <= tagLength) throw new Error('Sobre inválido')
  const decipher = createDecipheriv('aes-128-gcm', key, iv, { authTagLength: tagLength })
  decipher.setAuthTag(value.subarray(-tagLength))
  return json(Buffer.concat([decipher.update(value.subarray(0, -tagLength)), decipher.final()]))
}

function responseVector(iv: Buffer) { return Buffer.from(iv.map(byte => byte ^ 0xff)) }

export const flowLabHeaderSignature = (secret: Secret, rawBody: Uint8Array) => `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`

function signedFlowToken(token: string, secret: Secret) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
  const payload = Buffer.from(JSON.stringify({ flow_token: token })).toString('base64url')
  const signature = createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url')
  return `${header}.${payload}.${signature}`
}

// Synthetic client reproduces the wire format of Meta without calling its services.
export function encodeFlowLabRequest(options: { publicKey: Key; appSecret: Secret; request: FlowRequest; includeTokenSignature?: boolean }) {
  const aesKey = randomBytes(16)
  const iv = randomBytes(16)
  const request = { ...options.request }
  if (options.includeTokenSignature !== false && request.flow_token && request.flow_token_signature === undefined) request.flow_token_signature = signedFlowToken(request.flow_token, options.appSecret)
  const encryptedKey = publicEncrypt({ key: options.publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, aesKey)
  const rawBody = Buffer.from(JSON.stringify({
    encrypted_aes_key: encryptedKey.toString('base64'),
    encrypted_flow_data: encrypt(request, aesKey, iv).toString('base64'),
    initial_vector: iv.toString('base64'),
  }))
  return { rawBody, signature: flowLabHeaderSignature(options.appSecret, rawBody), responseKey: aesKey, responseIv: responseVector(iv) }
}

export function decodeFlowLabResponse(options: { body: string; responseKey: Buffer; responseIv: Buffer }): FlowResponse {
  const value = decrypt(strictBase64(options.body, maximumBodyBytes), options.responseKey, options.responseIv)
  if (!isRecord(value) || !isRecord(value.data) || (value.screen !== undefined && typeof value.screen !== 'string')) throw new Error('Respuesta de prueba inválida')
  return value as FlowResponse
}

export function createFlowLabTransport(options: { privateKey: Key; appSecret: Secret; handle: FlowRequestHandler; reportAuthStage?: (stage: FlowFixtureAuthStage) => void }) {
  const fail = (status: number): FlowHttpResult => ({ status, contentType: 'text/plain', body: '' })
  function report(stage: FlowFixtureAuthStage) {
    // Only closed, non-identifying stage values are reported. Diagnostics must
    // never change the result or include an exception, signature or token.
    try { options.reportAuthStage?.(stage) } catch { /* Best-effort diagnostic. */ }
  }
  return {
    async receive(rawBody: Uint8Array, signature: string | null): Promise<FlowHttpResult> {
      if (rawBody.length > maximumBodyBytes) return fail(413)
      // Always authenticate the original bytes, before parsing or decrypting.
      if (typeof signature !== 'string' || !/^sha256=[a-f0-9]{64}$/.test(signature) ||
          !sameBytes(Buffer.from(signature, 'utf8'), Buffer.from(flowLabHeaderSignature(options.appSecret, rawBody), 'utf8'))) {
        report('outer-signature-invalid')
        return fail(432)
      }
      let aesKey: Buffer, iv: Buffer, value: unknown
      try {
        const body = json(rawBody)
        if (!isRecord(body) || Object.keys(body).length !== 3 || !exactKeys(body, ['encrypted_aes_key', 'encrypted_flow_data', 'initial_vector'])) return fail(400)
        aesKey = privateDecrypt({ key: options.privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, strictBase64(body.encrypted_aes_key, 1024))
        iv = strictBase64(body.initial_vector, 16)
        value = decrypt(strictBase64(body.encrypted_flow_data, maximumBodyBytes), aesKey, iv)
      } catch { return fail(421) }
      try {
        validateRequest(value)
        // Meta documents flow_token_signature as an optional additional
        // verification. The mandatory outer HMAC and the scoped, expiring
        // provisioned token still secure a request with genuinely absent JWT.
        if (Object.hasOwn(value, 'flow_token_signature')) {
          if (!validToken(value.flow_token) || typeof value.flow_token_signature !== 'string' ||
              !validTokenSignature(value.flow_token, value.flow_token_signature, options.appSecret)) {
            report('token-signature-invalid')
            return fail(432)
          }
          report('token-signature-valid')
        } else if (value.action !== 'ping') report('token-signature-absent')
        // Error notifications are acknowledged without re-executing any business action.
        let response: FlowResponse
        if (value.action === 'ping') response = { data: { status: 'active' } }
        else if (value.data && typeof value.data.error === 'string') response = { data: { acknowledged: true } }
        else response = await options.handle(value)
        return { status: 200, contentType: 'text/plain', body: encrypt(response, aesKey, responseVector(iv)).toString('base64') }
      } catch (error) {
        const status = error instanceof FlowLabRequestError ? error.status : 500
        if (status === 432) report('token-signature-invalid')
        if (status === 427) report('token-scope-rejected')
        return fail(status)
      }
    },
  }
}

type NativeQuote = { id: string; device: string; initial: number; installments: number; paymentPerInstallment: number }
type NativeDescription = { status: string; quote: NativeQuote; basicFields: readonly { name: string }[] }
export type NativeFlowSubmission = {
  quoteId: string
  decision: 'confirm' | 'change' | 'human'
  consent: boolean
  residenceConfirmed?: boolean
  clienteDepartamento?: string
  clienteCiudad?: string
  delivery?: 'tienda' | 'domicilio'
  contact?: 'whatsapp' | 'llamada'
}

const currency = new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 })
const completion = (flow_token: string, status: 'received' | 'held'): FlowResponse => ({ screen: 'SUCCESS', data: { extension_message_response: { params: { flow_token, status } } } })

function quoteScreen(description: NativeDescription): FlowResponse {
  const { quote } = description
  return { screen: 'QUOTE', data: { quoteId: quote.id, device: quote.device, planSummary: `Inicial ${currency.format(quote.initial)} · ${quote.installments} cuotas quincenales de ${currency.format(quote.paymentPerInstallment)}` } }
}

function basicScreen(description: NativeDescription, error_message?: string): FlowResponse {
  const showResidence = ['clienteDepartamento', 'clienteCiudad'].every(name => description.basicFields.some(field => field.name === name))
  return { screen: 'BASIC', data: { quoteId: description.quote.id, showResidence, ...(error_message ? { error_message } : {}) } }
}

export function createNativeFlowLabHandler(options: {
  describe: (token: string) => NativeDescription | null | Promise<NativeDescription | null>
  submit: (token: string, input: NativeFlowSubmission) => { status: string } | null | Promise<{ status: string } | null>
}): FlowRequestHandler {
  return async request => {
    if (!request.flow_token) throw new FlowLabRequestError(427)
    const token = request.flow_token
    const description = await options.describe(token)
    if (!description) throw new FlowLabRequestError(427)
    if (request.action === 'INIT' || request.action === 'BACK') {
      if (description.status === 'accepted') return completion(token, 'received')
      if (description.status === 'held') return completion(token, 'held')
      return quoteScreen(description)
    }
    const data = request.data
    if (request.action !== 'data_exchange' || !data) throw new FlowLabRequestError()
    if (data.quoteId !== description.quote.id) throw new FlowLabRequestError(422)
    if (request.screen === 'QUOTE' && data.operation === 'confirm_quote') {
      if (Object.keys(data).length !== 3 || !exactKeys(data, ['operation', 'quoteId', 'decision'])) throw new FlowLabRequestError()
      if (data.decision === 'confirm' && description.status === 'waiting') return basicScreen(description)
      if (data.decision !== 'change' && data.decision !== 'human') throw new FlowLabRequestError(422)
      const result = await options.submit(token, { quoteId: description.quote.id, decision: data.decision, consent: false })
      if (result?.status !== 'held') throw new FlowLabRequestError(422)
      return { screen: 'HELP', data: { quoteId: description.quote.id } }
    }
    if (request.screen === 'HELP' && data.operation === 'finish_hold' && Object.keys(data).length === 2 && description.status === 'held') return completion(token, 'held')
    if (request.screen !== 'BASIC' || data.operation !== 'submit_basic' || !exactKeys(data, ['operation', 'quoteId', 'decision', 'consent', 'residenceConfirmed', 'clienteDepartamento', 'clienteCiudad', 'delivery', 'contact'])) throw new FlowLabRequestError()
    if (data.decision !== 'confirm' && data.decision !== 'change' && data.decision !== 'human') throw new FlowLabRequestError(422)
    if (typeof data.consent !== 'boolean' || (data.residenceConfirmed !== undefined && typeof data.residenceConfirmed !== 'boolean')) throw new FlowLabRequestError(422)
    if (data.decision !== 'confirm' || !data.consent) {
      const result = await options.submit(token, { quoteId: description.quote.id, decision: data.decision, consent: false })
      if (result?.status === 'held') return completion(token, 'held')
      return basicScreen(description, 'Confirma tu decisión o solicita atención humana.')
    }
    const submitted: NativeFlowSubmission = { quoteId: description.quote.id, decision: data.decision, consent: data.consent }
    for (const key of ['clienteDepartamento', 'clienteCiudad'] as const) {
      if (data[key] === undefined || data[key] === '') continue
      if (typeof data[key] !== 'string') throw new FlowLabRequestError(422)
      submitted[key] = data[key]
    }
    if (description.status === 'waiting' && (submitted.clienteDepartamento || submitted.clienteCiudad) &&
        !['clienteDepartamento', 'clienteCiudad'].every(name => description.basicFields.some(field => field.name === name))) throw new FlowLabRequestError(422)
    if (data.residenceConfirmed !== undefined && (data.residenceConfirmed || submitted.clienteCiudad || submitted.clienteDepartamento)) submitted.residenceConfirmed = data.residenceConfirmed
    if (data.delivery !== undefined && data.delivery !== '') {
      if (data.delivery !== 'tienda' && data.delivery !== 'domicilio') throw new FlowLabRequestError(422)
      submitted.delivery = data.delivery
    }
    if (data.contact !== undefined && data.contact !== '') {
      if (data.contact !== 'whatsapp' && data.contact !== 'llamada') throw new FlowLabRequestError(422)
      submitted.contact = data.contact
    }
    const result = await options.submit(token, submitted)
    if (!result || (result.status !== 'accepted' && result.status !== 'held')) return basicScreen(description, 'Revisa las selecciones y la autorización de los datos básicos.')
    return completion(token, result.status === 'accepted' ? 'received' : 'held')
  }
}
