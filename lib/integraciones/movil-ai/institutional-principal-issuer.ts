import type { KeyObject } from 'node:crypto'
import { digestOpaque, type BusinessScope } from './capture-service'
import { isApprovedContinuationActDigest,RISK_CONSENT_DIGEST } from './approved-financial-acts'
import {
  providerReceiptSigningBytes, providerSubject, sealVerifiedProviderReceipt,
  type ProviderReceiptMetadata, type ProviderReceiptRecord,
} from './institutional-provider-registry'

export type OperatorAccessRequest = { caseRef: string; draftRef: string; principalRef: string; keyId: string }
type SellerScope = BusinessScope & { role: 'seller'; sellerId: number }

export type VerifiedOperatorAdmission = {
  source: 'institutional-verified'
  request: OperatorAccessRequest
  /** The current SQL grant; resolve this independently of the signed request. */
  principal: { actorRef: string; scope: SellerScope; validUntil: string; fingerprint: string }
  /** The current institutional evidence for this case, draft, holder and existing assessment. */
  evidence: {
    scope: SellerScope
    actorRef: string
    actDigest: string
    authorizationDigest: string
    bindingDigest: string
    validUntil: string
    checkedAt: string
    holderVerified: true
    approvedAssessmentVerified: true
    specificConsentVerified: true
    draftBindingVerified: true
  }
}

export type OperatorAccessAppend = {
  admission: VerifiedOperatorAdmission
  record: ProviderReceiptRecord
  idempotencyKey: string
}

type IssuerOptions = {
  enabled?: boolean
  approvedActDigest?: string
  isApproved: () => boolean
  readVerifiedAdmission: (request: Readonly<OperatorAccessRequest>, at: Date) => Promise<VerifiedOperatorAdmission | null>
  signer: { keyId: string; sign: (message: Uint8Array) => Promise<Uint8Array | null> }
  publicKeys: Map<string, KeyObject>
  sealKey: Uint8Array
  /** In one transaction, lock the subject and live principal, revalidate the same admission and expiry,
   * reject any revocation, deduplicate the idempotency key and append once. No upsert or replacement. */
  appendCurrent: (input: OperatorAccessAppend) => Promise<'created' | 'replay' | 'blocked'>
  clock?: () => Date
}

type IssueOutcome = 'issued' | 'already-recorded' | 'held' | 'uncertain'
const maximumReceiptAgeMs = 5 * 60 * 1000
const keyPattern = /^[A-Za-z0-9_-]{1,64}$/
const hashPattern = /^[a-f0-9]{64}$/
const casePattern = /^MFIN-[a-f0-9]{32}$/
const draftPattern = /^MFIN-B-[a-f0-9]{32}$/
const principalPattern = /^MFIN-O-[a-f0-9]{32}$/

function matches(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && pattern.test(value)
}

function requestFields(value: unknown): OperatorAccessRequest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const request = value as Record<string, unknown>
  return Object.keys(request).length === 4 && matches(request.caseRef, casePattern) &&
    matches(request.draftRef, draftPattern) && matches(request.principalRef, principalPattern) &&
    matches(request.keyId, keyPattern) && ['caseRef', 'draftRef', 'principalRef', 'keyId'].every(key => Object.hasOwn(request, key))
    ? { caseRef: request.caseRef, draftRef: request.draftRef, principalRef: request.principalRef, keyId: request.keyId }
    : null
}

function expiry(value: unknown): number {
  if (typeof value !== 'string') return NaN
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value ? timestamp : NaN
}

function sameScope(principal: SellerScope, evidence: SellerScope): boolean {
  if (!principal || !evidence || principal.role !== 'seller' || evidence.role !== 'seller') return false
  return (['allyId', 'sedeId', 'userId', 'sellerId'] as const).every(key =>
    Number.isSafeInteger(principal[key]) && principal[key] > 0 && principal[key] === evidence[key])
}

function admissionExpiry(admission: VerifiedOperatorAdmission | null, request: OperatorAccessRequest, at: Date, approvedActDigest:string): number {
  if (admission?.source !== 'institutional-verified' ||
      digestOpaque(requestFields(admission.request)) !== digestOpaque(request)) return NaN
  const { principal, evidence } = admission
  if (!principal || !evidence || !sameScope(principal.scope, evidence.scope) ||
      principal.actorRef !== request.principalRef || evidence.actorRef !== principal.actorRef ||
      !matches(principal.fingerprint, hashPattern) || !matches(evidence.bindingDigest, hashPattern) ||
      evidence.actDigest !== approvedActDigest || !matches(evidence.authorizationDigest, hashPattern) ||
      evidence.holderVerified !== true || evidence.approvedAssessmentVerified !== true ||
      evidence.specificConsentVerified !== true || evidence.draftBindingVerified !== true ||
      evidence.checkedAt !== at.toISOString()) return NaN
  return Math.min(expiry(principal.validUntil), expiry(evidence.validUntil), at.getTime() + maximumReceiptAgeMs)
}

/** Server-only issuer for the operator-access receipt. This does not expose a signing endpoint. */
export function createInstitutionalPrincipalIssuer(options: IssuerOptions) {
  const clock = options.clock ?? (() => new Date())
  const approvedActDigest=options.approvedActDigest??RISK_CONSENT_DIGEST
  return async function issueOperatorAccess(input: unknown): Promise<IssueOutcome> {
    let appendAttempted = false
    try {
      if (options.enabled !== true || options.isApproved() !== true || !isApprovedContinuationActDigest(approvedActDigest) || options.sealKey.byteLength !== 32) return 'held'
      const request = requestFields(input)
      const signingKeyId = options.signer.keyId
      if (!request || !matches(signingKeyId, keyPattern) || options.publicKeys.get(signingKeyId)?.asymmetricKeyType !== 'ed25519') return 'held'

      const issuedAt = clock()
      const admission = await options.readVerifiedAdmission(Object.freeze(request), new Date(issuedAt))
      const expiresAt = admissionExpiry(admission, request, issuedAt, approvedActDigest)
      if (!admission || !(expiresAt > issuedAt.getTime()) || !(expiresAt > clock().getTime())) return 'held'

      const { caseRef, draftRef, keyId } = request
      const subjectRef = providerSubject('operator-access', { caseRef, draftRef, keyId })
      const metadata: ProviderReceiptMetadata = {
        kind: 'operator-access', caseRef, subjectRef, allyId: admission.principal.scope.allyId,
        issuedAt: issuedAt.toISOString(), expiresAt: new Date(expiresAt).toISOString(), state: 'active',
        source: 'institutional-verified', keyId: signingKeyId, payloadDigest: digestOpaque(request),
      }
      const signature = await options.signer.sign(providerReceiptSigningBytes(metadata))
      if (!(signature instanceof Uint8Array) || signature.byteLength !== 64 ||
          options.isApproved() !== true || !(expiresAt > clock().getTime())) return 'held'
      const record = sealVerifiedProviderReceipt(metadata, request, Buffer.from(signature).toString('base64url'), options.publicKeys, options.sealKey)
      const idempotencyKey = digestOpaque({
        purpose: 'finser-mfin-operator-access-admission-v1', subjectRef, payloadDigest: metadata.payloadDigest,
        principalFingerprint: admission.principal.fingerprint, bindingDigest: admission.evidence.bindingDigest,
        authorizationDigest: admission.evidence.authorizationDigest,
      })
      appendAttempted = true
      const result = await options.appendCurrent({ record, admission, idempotencyKey })
      return result === 'created' ? 'issued' : result === 'replay' ? 'already-recorded' : 'held'
    } catch {
      return appendAttempted ? 'uncertain' : 'held'
    }
  }
}
