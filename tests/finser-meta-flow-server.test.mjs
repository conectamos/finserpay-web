import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, createHmac, generateKeyPairSync } from 'node:crypto'
import { createJiti } from 'jiti'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const jiti = createJiti(import.meta.url, { fsCache: false })
const { createFixtureMetaFlowHandler, parseFixtureMetaConfiguration, fixtureMetaFlowPath } = await jiti.import('../lib/finser-meta-flow-server.ts')
const { encodeFlowLabRequest, decodeFlowLabResponse, flowLabHeaderSignature } = await jiti.import('../lib/finser-flow-fixture-transport.ts')
const { fixtureRequestOrigin, fixtureInstitutionPaths } = await jiti.import('../lib/finser-flow-fixture-institution.ts')
const require = createRequire(import.meta.url)
const { NextRequestAdapter } = require('next/dist/server/web/spec-extension/adapters/next-request')
const { setRequestMeta } = require('next/dist/server/request-meta')

const origin = 'https://finserpay.com'
const now = new Date('2026-12-27T06:00:00.000Z')
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const appSecret = '1'.repeat(32)
const env = {
  FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_ENABLED: 'true',
  FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_APPROVED: 'true',
  FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_ORIGIN: origin,
  FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_EXPIRES_AT: '2026-12-27T07:00:00.000Z',
  FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_META_APP_ID: '1128613623424831',
  WHATSAPP_ATTENTION_APP_SECRET: appSecret,
  FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_APP_SECRET: appSecret,
  FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_PRIVATE_KEY_PEM: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_PUBLIC_KEY_SHA256: createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex'),
}

const token = 'fixture-token-' + 'a'.repeat(43)
const quote = { id: 'LAB-QUOTE-DEMO', device: 'Teléfono de prueba', initial: 500000, installments: 24, paymentPerInstallment: 75000 }
const basicFields = [{ name: 'clienteDepartamento' }, { name: 'clienteCiudad' }]
const configuration = parseFixtureMetaConfiguration(env, now)
assert.ok(configuration)

function buildFixture() {
  let serviceCalls = 0
  let state = 'waiting'
  let submitted
  const authStages = []
  const service = {
    async describeFlow(actual) { return actual === token ? { quote, status: state, basicFields } : null },
    async submitFlow(actual, input) {
      assert.equal(actual, token)
      submitted = input
      state = input.decision === 'confirm' && input.consent ? 'accepted' : 'held'
      return { status: state, secureToken: 'not-for-meta' }
    },
  }
  const handler = createFixtureMetaFlowHandler({ configuration, getService: async () => { serviceCalls++; return service }, clock: () => now, reportAuthStage: stage => authStages.push(stage) })
  return { handler, authStages, get calls() { return serviceCalls }, get submitted() { return submitted } }
}

function encrypted(request, key = publicKey, includeTokenSignature = true) { return encodeFlowLabRequest({ publicKey: key, appSecret, request, includeTokenSignature }) }
function http(wire, url = origin + fixtureMetaFlowPath, extraHeaders = {}, body = wire.rawBody) {
  return new Request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': wire.signature, ...extraHeaders }, body })
}
function nextProxyRequest(path, body, extraHeaders = {}) {
  const hostname = process.env.HOSTNAME ?? '0.0.0.0', port = process.env.PORT ?? '3000'
  // Next's standalone router sets this initURL using the internal listener
  // and x-forwarded-proto even when the Host is the official public domain.
  const incoming = { method: 'POST', url: path, body, headers: {
    host: 'finserpay.com', 'x-forwarded-host': 'finserpay.com', 'x-forwarded-proto': 'https', 'content-type': 'application/json', ...extraHeaders,
  } }
  setRequestMeta(incoming, { initURL: `https://${hostname}:${port}${path}` })
  return NextRequestAdapter.fromNodeNextRequest(incoming, new AbortController().signal)
}
async function exchange(handler, request, url, headersOverride, includeTokenSignature = true) {
  const wire = encrypted(request, publicKey, includeTokenSignature)
  const response = await handler(http(wire, url, headersOverride))
  return { response, plain: response.status === 200 ? decodeFlowLabResponse({ body: await response.text(), responseKey: wire.responseKey, responseIv: wire.responseIv }) : null }
}

test('candidate requires explicit short activation, official origin, real key type and pinned public key', () => {
  assert.equal(parseFixtureMetaConfiguration({}, now), null)
  for (const change of [
    { FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_APPROVED: 'false' },
    { FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_ENABLED: 'false' },
    { FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_ORIGIN: 'https://other.example' },
    { FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_EXPIRES_AT: now.toISOString() },
    { FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_EXPIRES_AT: '2026-12-29T06:00:00.000Z' },
    { FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_APP_SECRET: 'incomplete' },
    { FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_APP_SECRET: '2'.repeat(32) },
    { FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_META_APP_ID: 'another-app' },
    { WHATSAPP_ATTENTION_APP_SECRET: undefined },
    { FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_PUBLIC_KEY_SHA256: '2'.repeat(64) },
    { FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_PRIVATE_KEY_PEM: publicKey.export({ type: 'spki', format: 'pem' }) },
  ]) assert.equal(parseFixtureMetaConfiguration({ ...env, ...change }, now), null)
  for (const value of [undefined, '', '${{WHATSAPP_ATTENTION_APP_SECRET}}']) {
    const verified = parseFixtureMetaConfiguration({ ...env, FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_APP_SECRET: value }, now)
    assert.equal(verified?.appSecret, appSecret)
  }
})

test('off, expired, wrong host, wrong path or query fail without accessing fixture storage', async () => {
  const wire = encrypted({ version: '3.0', action: 'ping' })
  let reads = 0
  const off = createFixtureMetaFlowHandler({ configuration: null, getService: () => { reads++; return null }, clock: () => now })
  const expired = createFixtureMetaFlowHandler({ configuration, getService: () => { reads++; return null }, clock: () => new Date('2026-12-27T07:00:00.000Z') })
  assert.equal((await off(http(wire))).status, 404)
  assert.equal((await expired(http(wire))).status, 404)
  const fixture = buildFixture()
  for (const url of ['https://other.example' + fixtureMetaFlowPath, origin + fixtureMetaFlowPath + '?q=1', origin + '/other']) {
    assert.equal((await fixture.handler(http(wire, url))).status, 404)
  }
  assert.equal((await fixture.handler(http(wire, origin + fixtureMetaFlowPath, { 'X-Forwarded-Proto': 'http' }))).status, 404)
  assert.equal(reads + fixture.calls, 0)
})

test('Meta-compatible encrypted health checks for 3.0 and 4.0 do not open storage', async () => {
  const fixture = buildFixture()
  for (const version of ['3.0', '4.0']) {
    const result = await exchange(fixture.handler, { version, action: 'ping' })
    assert.equal(result.response.status, 200)
    assert.equal(result.response.headers.get('cache-control'), 'private, no-store, max-age=0')
    assert.equal(result.response.headers.get('content-type'), 'text/plain')
    assert.deepEqual(result.plain, { data: { status: 'active' } })
  }
  const proxy = await exchange(fixture.handler, { version: '3.0', action: 'ping' }, `http://${process.env.HOSTNAME ?? '0.0.0.0'}:${process.env.PORT ?? '3000'}` + fixtureMetaFlowPath, { Host: 'finserpay.com', 'X-Forwarded-Host': 'finserpay.com', 'X-Forwarded-Proto': 'https' })
  assert.equal(proxy.response.status, 200)
  assert.equal(fixture.calls, 0)
})

test('Next standalone reconstructed HTTPS accepts only the exact public proxy authority and listener for all fixture POST routes', async () => {
  const fixture = buildFixture()
  const wire = encrypted({ version: '4.0', action: 'ping' })
  const path = fixtureMetaFlowPath
  const headers = { 'x-hub-signature-256': wire.signature }
  const valid = nextProxyRequest(path, wire.rawBody, headers)
  assert.equal(new URL(valid.url).hostname, process.env.HOSTNAME ?? '0.0.0.0')
  assert.equal(new URL(valid.url).protocol, 'https:')
  const result = await fixture.handler(valid)
  assert.equal(result.status, 200)
  assert.deepEqual(decodeFlowLabResponse({ body: await result.text(), responseKey: wire.responseKey, responseIv: wire.responseIv }), { data: { status: 'active' } })
  assert.equal((await fixture.handler(nextProxyRequest(path, Buffer.from('{}')))).status, 432)
  for (const changes of [
    { host: 'another.example' }, { 'x-forwarded-host': 'another.example' },
    { 'x-forwarded-host': 'finserpay.com, another.example' }, { 'x-forwarded-proto': 'http' }, { 'x-forwarded-proto': 'https,http' },
  ]) assert.equal((await fixture.handler(nextProxyRequest(path, wire.rawBody, { ...headers, ...changes }))).status, 404)
  assert.equal((await fixture.handler(http(wire, 'https://foreign-listener.example:3000' + path, { Host: 'finserpay.com', 'X-Forwarded-Host': 'finserpay.com', 'X-Forwarded-Proto': 'https' }))).status, 404)
  for (const route of [fixtureInstitutionPaths.provision, fixtureInstitutionPaths.status, '/api/mfin/flow-fixture/protected']) {
    assert.equal(fixtureRequestOrigin(nextProxyRequest(route, Buffer.from('{}')), route), true)
    assert.equal(fixtureRequestOrigin(nextProxyRequest(route, Buffer.from('{}'), { host: 'another.example' }), route), false)
    assert.equal(fixtureRequestOrigin(nextProxyRequest(route + '?q=1', Buffer.from('{}')), route), false)
  }
  assert.equal(fixture.calls, 0)
})

test('HMAC, ciphertext and signed token are verified before opening service', async () => {
  const fixture = buildFixture()
  const wire = encrypted({ version: '3.0', action: 'INIT', flow_token: token })
  assert.equal((await fixture.handler(http(wire, undefined, { 'X-Hub-Signature-256': 'sha256=' + '0'.repeat(64) }))).status, 432)
  const invalidTokenSignature = encrypted({ version: '4.0', action: 'INIT', flow_token: token, flow_token_signature: 'bad' })
  assert.equal((await fixture.handler(http(invalidTokenSignature))).status, 432)
  const foreignKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey
  assert.equal((await fixture.handler(http(encrypted({ version: '3.0', action: 'INIT', flow_token: token }, foreignKey)))).status, 421)
  const corrupted = JSON.parse(wire.rawBody.toString())
  const ciphertext = Buffer.from(corrupted.encrypted_flow_data, 'base64')
  ciphertext[0] ^= 0x01
  corrupted.encrypted_flow_data = ciphertext.toString('base64')
  const tampered = Buffer.from(JSON.stringify(corrupted))
  assert.equal((await fixture.handler(http({ ...wire, rawBody: tampered, signature: flowLabHeaderSignature(appSecret, tampered) }))).status, 421)
  assert.equal(fixture.calls, 0)
})

test('genuinely absent JWT is compatible with both Meta versions; malformed present JWT and bad outer HMAC never open storage', async () => {
  for (const version of ['3.0', '4.0']) {
    const fixture = buildFixture()
    const action = { version, action: 'INIT', flow_token: token }
    const legacyWire = encrypted(action, publicKey, false)
    const invalidOuter = await fixture.handler(http(legacyWire, undefined, { 'X-Hub-Signature-256': 'sha256=' + '0'.repeat(64) }))
    assert.equal(invalidOuter.status, 432)
    const malformedOuter = await fixture.handler(http(legacyWire, undefined, { 'X-Hub-Signature-256': 'malformed' }))
    assert.equal(malformedOuter.status, 432)

    const corrupt = JSON.parse(legacyWire.rawBody.toString())
    const ciphertext = Buffer.from(corrupt.encrypted_flow_data, 'base64')
    ciphertext[0] ^= 1
    corrupt.encrypted_flow_data = ciphertext.toString('base64')
    const tampered = Buffer.from(JSON.stringify(corrupt))
    assert.equal((await fixture.handler(http({ ...legacyWire, rawBody: tampered }))).status, 432)
    assert.equal((await fixture.handler(http({ ...legacyWire, rawBody: tampered, signature: flowLabHeaderSignature(appSecret, tampered) }))).status, 421)

    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
    const payload = Buffer.from(JSON.stringify({ flow_token: 'x'.repeat(43) })).toString('base64url')
    const wrongTokenJwt = `${header}.${payload}.${createHmac('sha256', appSecret).update(`${header}.${payload}`).digest('base64url')}`
    for (const signature of [null, 1, {}, '', 'bad', wrongTokenJwt]) {
      const wire = encrypted({ ...action, flow_token_signature: signature }, publicKey, false)
      assert.equal((await fixture.handler(http(wire))).status, 432)
    }
    const malformedPing = encrypted({ version, action: 'ping', flow_token_signature: 'bad' }, publicKey, false)
    assert.equal((await fixture.handler(http(malformedPing))).status, 432)
    assert.equal(fixture.calls, 0)
    assert.equal(fixture.submitted, undefined)

    const unknown = await exchange(fixture.handler, { ...action, flow_token: 'x'.repeat(43) }, undefined, undefined, false)
    assert.equal(unknown.response.status, 427)
    assert.equal(fixture.calls, 1)
    const accepted = await fixture.handler(http(legacyWire))
    assert.equal(accepted.status, 200)
    assert.equal(decodeFlowLabResponse({ body: await accepted.text(), responseKey: legacyWire.responseKey, responseIv: legacyWire.responseIv }).screen, 'QUOTE')
    assert.equal(fixture.calls, 2)
    assert.equal(fixture.submitted, undefined)
    assert.equal(fixture.authStages.filter(stage => stage === 'outer-signature-invalid').length, 3)
    assert.equal(fixture.authStages.filter(stage => stage === 'token-signature-invalid').length, 7)
    assert.equal(fixture.authStages.filter(stage => stage === 'token-signature-absent').length, 2)
    assert.equal(fixture.authStages.filter(stage => stage === 'token-scope-rejected').length, 1)
    assert.ok(!JSON.stringify(fixture.authStages).includes(token))
  }
})

test('body limits and invalid media types are rejected without parsing business input', async () => {
  const fixture = buildFixture()
  const wire = encrypted({ version: '3.0', action: 'ping' })
  assert.equal((await fixture.handler(http(wire, undefined, { 'Content-Type': 'text/plain' }))).status, 400)
  assert.equal((await fixture.handler(http(wire, undefined, { 'Content-Encoding': 'gzip' }))).status, 400)
  assert.equal((await fixture.handler(http(wire, undefined, { 'Content-Length': '65537' }))).status, 413)
  const oversized = Buffer.alloc(65537, 0)
  assert.equal((await fixture.handler(http({ rawBody: oversized, signature: flowLabHeaderSignature(appSecret, oversized) }))).status, 413)
  assert.equal(fixture.calls, 0)
})

test('authenticated error notifications receive a minimal encrypted acknowledgment without storage', async () => {
  const fixture = buildFixture()
  for (const version of ['3.0', '4.0']) {
    const result = await exchange(fixture.handler, { version, action: 'data_exchange', flow_token: token, data: { error: 'schema-error', error_message: 'private test detail' } })
    assert.equal(result.response.status, 200)
    assert.deepEqual(result.plain, { data: { acknowledged: true } })
  }
  assert.equal(fixture.calls, 0)
})

test('only a registered token can progress through encrypted native screens and completion is minimal', async () => {
  const fixture = buildFixture()
  const unknown = await exchange(fixture.handler, { version: '3.0', action: 'INIT', flow_token: 'x'.repeat(43) })
  assert.equal(unknown.response.status, 427)
  assert.equal(fixture.calls, 1)
  const init = await exchange(fixture.handler, { version: '3.0', action: 'INIT', flow_token: token })
  assert.equal(init.plain.screen, 'QUOTE')
  assert.equal(init.plain.data.quoteId, quote.id)
  const basic = await exchange(fixture.handler, { version: '4.0', action: 'data_exchange', screen: 'QUOTE', flow_token: token, data: { operation: 'confirm_quote', quoteId: quote.id, decision: 'confirm' } })
  assert.deepEqual(basic.plain, { screen: 'BASIC', data: { quoteId: quote.id, showResidence: true } })
  const final = await exchange(fixture.handler, { version: '4.0', action: 'data_exchange', screen: 'BASIC', flow_token: token, data: { operation: 'submit_basic', quoteId: quote.id, decision: 'confirm', consent: true, residenceConfirmed: true, clienteDepartamento: 'ANTIOQUIA', clienteCiudad: 'Medellín' } })
  assert.deepEqual(final.plain, { screen: 'SUCCESS', data: { extension_message_response: { params: { flow_token: token, status: 'received' } } } })
  assert.deepEqual(fixture.submitted, { quoteId: quote.id, decision: 'confirm', consent: true, residenceConfirmed: true, clienteDepartamento: 'ANTIOQUIA', clienteCiudad: 'Medellín' })
  assert.equal(fixture.calls, 4)
})

test('actual candidate route imports and closes by default without evaluating credentials or opening a database', async () => {
  // Isolated test process only. This is never a mutation of application or Railway configuration.
  process.env.FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_ENABLED = 'false'
  const route = await jiti.import('../app/api/mfin/flow-fixture/meta/route.ts')
  assert.equal(route.runtime, 'nodejs')
  assert.equal(route.dynamic, 'force-dynamic')
  const result = await route.POST(http(encrypted({ version: '3.0', action: 'ping' })))
  assert.equal(result.status, 404)
})

for (const mode of ['jwt-present', '3.0', '4.0']) test(`native endpoint (${mode}) integrates with the isolated persistent service and preserves scope, replay and missing fields`, async () => {
  const { createPersistentFinserFlowFixtureService, fixtureRequiredSample, FixtureError } = await jiti.import('../lib/finser-flow-fixture-service.ts')
  const { createMemoryFixtureStore } = await jiti.import('../lib/finser-flow-fixture-store.ts')
  const scope = { version: 1, fixtureOnly: true, caseRef: 'LAB-WF-ABCDEF123456', requestRef: 'LAB-FLOW-REQ-' + 'a'.repeat(32), recipientRef: 'LAB-RECIPIENT-' + 'b'.repeat(32) }
  let simulatedNow = new Date(now)
  const clock = () => simulatedNow
  const store = createMemoryFixtureStore()
  const keys = { token: Buffer.alloc(32, 1), data: Buffer.alloc(32, 2), receipt: Buffer.alloc(32, 3) }
  const service = createPersistentFinserFlowFixtureService({ store, keys, allowedScope: scope, clock })
  const handler = createFixtureMetaFlowHandler({ configuration, getService: () => service, clock })
  const nativeExchange = (endpoint, request) => exchange(endpoint, mode === 'jwt-present' ? request : { ...request, version: mode }, undefined, undefined, mode === 'jwt-present')
  const launch = await service.launch({ ...scope, expiresAt: '2026-12-27T06:20:00.000Z' })
  const flowToken = launch.flowToken
  const initial = await service.status(scope)
  assert.equal((await nativeExchange(handler, { version: '3.0', action: 'INIT', flow_token: 'x'.repeat(43) })).response.status, 427)
  assert.equal((await nativeExchange(handler, { version: '4.0', action: 'INIT', flow_token: flowToken })).plain.screen, 'QUOTE')
  const basic = await nativeExchange(handler, { version: '3.0', action: 'data_exchange', flow_token: flowToken, screen: 'QUOTE', data: { operation: 'confirm_quote', quoteId: launch.quote.id, decision: 'confirm' } })
  assert.equal(basic.plain.data.showResidence, true)
  const input = { operation: 'submit_basic', quoteId: launch.quote.id, decision: 'confirm', consent: true, residenceConfirmed: true, clienteDepartamento: 'ANTIOQUIA', clienteCiudad: 'Medellín' }
  const request = { version: '4.0', action: 'data_exchange', flow_token: flowToken, screen: 'BASIC', data: input }
  const wire = encrypted(mode === 'jwt-present' ? request : { ...request, version: mode }, publicKey, mode === 'jwt-present')
  assert.equal((await handler(http(wire, undefined, { 'X-Hub-Signature-256': 'sha256=' + '0'.repeat(64) }))).status, 432)
  const invalid = await nativeExchange(handler, { ...request, data: { ...input, clienteCiudad: 'Bello' } })
  assert.equal(invalid.plain.screen, 'BASIC')
  assert.equal(typeof invalid.plain.data.error_message, 'string')
  assert.deepEqual(await service.status(scope), initial)
  const accepted = await nativeExchange(handler, request)
  assert.deepEqual(accepted.plain, { screen: 'SUCCESS', data: { extension_message_response: { params: { flow_token: flowToken, status: 'received' } } } })
  // The secure token is available exclusively to FINSER's authenticated fixture status method.
  const partial = await service.status(scope)
  assert.equal(partial.receivedCount, 4)
  assert.equal(partial.remainingCount, 10)
  const replay = await nativeExchange(handler, request)
  assert.deepEqual(replay.plain, accepted.plain)
  const conflict = await nativeExchange(handler, { ...request, data: { ...input, contact: 'llamada' } })
  assert.equal(conflict.plain.screen, 'BASIC')
  assert.deepEqual(await service.status(scope), partial)
  const protectedDescription = await service.describeFinser(partial.secureToken)
  assert.equal(protectedDescription.fields.length, 10)
  assert.ok(!protectedDescription.fields.some(field => ['clienteDepartamento', 'clienteCiudad', 'clientePrimerNombre', 'clienteCorreo'].includes(field.name)))
  await service.submitFinser(partial.secureToken, { fields: fixtureRequiredSample, holderDeclared: true, referencesAuthorized: false })
  const final = await service.status(scope)
  assert.equal(final.receivedCount, 14)
  assert.equal(final.remainingCount, 0)
  assert.equal(final.creditChecks, 0)
  assert.equal(final.saleClosed, false)
  assert.equal(final.secureToken, undefined)
  simulatedNow = new Date('2026-12-27T06:20:00.000Z')
  assert.equal((await nativeExchange(handler, { version: '3.0', action: 'INIT', flow_token: flowToken })).response.status, 427)
  const unavailable = createFixtureMetaFlowHandler({ configuration, clock, getService: () => ({ describeFlow: () => { throw new FixtureError('unavailable') }, submitFlow: () => null }) })
  assert.equal((await nativeExchange(unavailable, { version: '4.0', action: 'INIT', flow_token: flowToken })).response.status, 503)
})

test('the isolated fixture asset allows only selected synthetic residence, without free-text fields', () => {
  const asset = JSON.parse(readFileSync(new URL('../flow-fixture.json', import.meta.url), 'utf8'))
  const fields = asset.screens.flatMap(screen => screen.layout.children)
  assert.equal(asset.version, '7.3')
  assert.equal(asset.data_api_version, '4.0')
  assert.ok(!fields.some(field => field.type === 'TextInput' || field.type === 'TextArea'))
  assert.deepEqual(fields.find(field => field.name === 'clienteDepartamento')['data-source'].map(item => item.id), ['ANTIOQUIA'])
  assert.deepEqual(fields.find(field => field.name === 'clienteCiudad')['data-source'].map(item => item.id), ['Medellín'])
})
