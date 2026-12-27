import { createHash, createPrivateKey, createPublicKey } from 'node:crypto'

const prefix = 'FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_'
const origin = 'https://finserpay.com'
const appId = '1128613623424831'
const maximumActivationMs = 24 * 60 * 60 * 1000
const hexSecret = /^[a-fA-F0-9]{32}$/
const keyIdPattern = /^[A-Za-z0-9_-]{1,64}$/
const institutionalNames = ['PROVISION_REQUEST', 'PROVISION_RECEIPT', 'STATUS_REQUEST', 'STATUS_RECEIPT']

// One parser is used before deployment and by the application. Diagnostics
// identify only the failing condition; never include values or key material.
export function inspectFixtureMetaConfiguration(env, now) {
  const denied = reason => ({ configuration: null, reason })
  if (env[`${prefix}ENABLED`] !== 'true' || env[`${prefix}APPROVED`] !== 'true') return denied('disabled')
  if (env[`${prefix}ORIGIN`] !== origin) return denied('origin')
  if (env[`${prefix}META_APP_ID`] !== appId) return denied('meta-app')

  const expiresAt = env[`${prefix}EXPIRES_AT`]
  const expiresAtMs = Date.parse(expiresAt ?? '')
  if (!Number.isFinite(expiresAtMs) || !Number.isFinite(now.getTime()) || new Date(expiresAtMs).toISOString() !== expiresAt ||
      expiresAtMs <= now.getTime() || expiresAtMs - now.getTime() > maximumActivationMs) return denied('expiry')

  // The bound Meta app is FINSER PAY Atención. Its existing application secret
  // is already held by this service. Railway may leave a same-service alias
  // literal while resolving variables; never accept a different application's
  // secret or an arbitrary unresolved alias.
  const officialSecret = env.WHATSAPP_ATTENTION_APP_SECRET
  const configuredSecret = env[`${prefix}APP_SECRET`]
  if (!officialSecret || !hexSecret.test(officialSecret) ||
      (configuredSecret !== undefined && configuredSecret !== '' && configuredSecret !== '${{WHATSAPP_ATTENTION_APP_SECRET}}' && configuredSecret !== officialSecret)) {
    return denied('meta-secret')
  }

  const privateKeyPem = env[`${prefix}PRIVATE_KEY_PEM`]
  const fingerprint = env[`${prefix}PUBLIC_KEY_SHA256`]
  const passphrase = env[`${prefix}PRIVATE_KEY_PASSPHRASE`]
  if (!privateKeyPem || !fingerprint || !/^[a-fA-F0-9]{64}$/.test(fingerprint) ||
      privateKeyPem.length > 16_384 || (passphrase !== undefined && passphrase.length > 1024)) return denied('meta-key')
  try {
    const privateKey = createPrivateKey({ key: privateKeyPem, format: 'pem', ...(passphrase ? { passphrase } : {}) })
    if (privateKey.asymmetricKeyType !== 'rsa' || privateKey.asymmetricKeyDetails?.modulusLength !== 2048) return denied('meta-key')
    const publicKey = createPublicKey(privateKey).export({ type: 'spki', format: 'der' })
    if (createHash('sha256').update(publicKey).digest('hex') !== fingerprint.toLowerCase()) return denied('meta-key-pin')
    return { configuration: { origin, expiresAtMs, appSecret: officialSecret, privateKey }, reason: 'verified' }
  } catch { return denied('meta-key') }
}

export function fixtureKey(raw) {
  if (!raw || !/^[-_A-Za-z0-9]{43}$/.test(raw)) return null
  const bytes = Buffer.from(raw, 'base64url')
  return bytes.length === 32 && bytes.toString('base64url') === raw && !bytes.every(byte => byte === 0) ? bytes : null
}

export function inspectFixtureOperationalKeys(env, institution) {
  const keys = ['TOKEN', 'DATA', 'RECEIPT'].map(name => fixtureKey(env[`${prefix}${name}_KEY`]))
  if (keys.some(value => value === null)) return 'runtime-key'
  if (institution) {
    const ids = institutionalNames.map(name => env[`${prefix}${name}_KEY_ID`])
    if (ids.some(id => !id || !keyIdPattern.test(id)) || new Set(ids).size !== ids.length) return 'institution-key-id'
    const institutional = institutionalNames.map(name => fixtureKey(env[`${prefix}${name}_KEY`]))
    if (institutional.some(value => value === null)) return 'institution-key'
    keys.push(...institutional)
  }
  return new Set(keys.map(key => key.toString('hex'))).size === keys.length ? 'verified' : 'reused-key'
}
