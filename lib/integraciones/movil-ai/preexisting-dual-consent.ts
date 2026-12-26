import { REUSE_CONSENT_DIGEST, REUSE_CONSENT_VERSION, approvedFinserReuseAct } from './approved-financial-acts'
import { digestOpaque, parseInstitutionalConsentEvent, type BusinessScope, type ConsentEvent } from './capture-service'
import { FINSER_INTERNAL_CONSENT_HASH } from './institutional-reader'

type Source = 'institutional-verified' | 'fixture'

type HolderBinding = {
  source: Source
  caseRef: string
  draftRef: string
  assessmentId: string
  draftId: number
  scope: BusinessScope
  holderRef: string
  holderBindingDigest: string
}

/** Verified payload of the separately signed historical-assessment-consent receipt.
 * Its issuer must authenticate the original holder evidence, not the operator's checkbox. */
export type HistoricalAssessmentConsentProof = HolderBinding & {
  purpose: 'evaluate-financial-risk'
  actDigest: string
  authorizationDigest: string
  originalEvidenceDigest: string
  decision: 'granted'
  occurredAt: string
  verifiedAt: string
  validUntil: string
  holderVerified: true
  authorizationVerified: true
}

/** Verified current holder/reuse binding, derived from independently authenticated case and review receipts. */
export type ReuseAssessmentConsentProof = HolderBinding & {
  purpose: typeof approvedFinserReuseAct.purpose
  consent: ConsentEvent
  verifiedAt: string
  validUntil: string
  holderVerified: true
  authorizationVerified: true
}

export type DualConsentExpected = HolderBinding & {
  // Supplied by the independently signed institutional review of the actual historical act.
  historicalActDigest: string
  historicalAuthorizationDigest: string
  currentConsent: ConsentEvent
}

export type HistoricalAssessmentSource = {
  consentVersion: string
  consentHash: string
  consentAt: string
  createdAt: string
  occurredAt: string
  expiresAt: string
}

export type VerifiedPreexistingDualConsent = {
  validUntil: string
  historicalEvidenceDigest: string
  currentAuthorizationDigest: string
  evidenceDigest: string
}

const hash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const ref = (value: unknown, kind = ''): value is string => typeof value === 'string' && new RegExp(`^MFIN-${kind ? kind + '-' : ''}[a-f0-9]{32}$`).test(value)
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const same = (a: unknown, b: unknown): boolean => digestOpaque(a) === digestOpaque(b)
const bindingKeys = ['source','caseRef','draftRef','assessmentId','draftId','scope','holderRef','holderBindingDigest']

function exact(value: unknown, keys: string[]): boolean {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

function timestamp(value: unknown): number {
  if (typeof value !== 'string') return NaN
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value ? parsed : NaN
}

function validScope(scope: BusinessScope): boolean {
  return exact(scope, ['allyId','sedeId','userId','sellerId','role']) && scope.role === 'seller' &&
    [scope.allyId, scope.sedeId, scope.userId, scope.sellerId].every(positive)
}

function sameBinding(proof: HolderBinding, expected: HolderBinding): boolean {
  return bindingKeys.every(key => same(proof[key as keyof HolderBinding], expected[key as keyof HolderBinding]))
}

/** Pure validation after verification of independent signed receipts. Never verifies a user's raw
 * assertion by itself, calls a credit provider, persists a result, or emits an authorization proof. */
export function validatePreexistingDualConsent(input: {
  historical: HistoricalAssessmentConsentProof | null | undefined
  current: ReuseAssessmentConsentProof | null | undefined
  expected: DualConsentExpected
  assessment: HistoricalAssessmentSource
  now: Date
}): VerifiedPreexistingDualConsent | null {
  try {
    const { historical, current, expected, assessment, now } = input
    if (!historical || !current || !expected || !assessment || !(now instanceof Date) || !Number.isFinite(now.getTime()) ||
      !exact(historical, [...bindingKeys,'purpose','actDigest','authorizationDigest','originalEvidenceDigest','decision','occurredAt','verifiedAt','validUntil','holderVerified','authorizationVerified']) ||
      !exact(current, [...bindingKeys,'purpose','consent','verifiedAt','validUntil','holderVerified','authorizationVerified']) ||
      !['institutional-verified','fixture'].includes(expected.source) || !ref(expected.caseRef) || !ref(expected.draftRef,'B') ||
      !uuid(expected.assessmentId) || !positive(expected.draftId) || !validScope(expected.scope) ||
      !ref(expected.holderRef,'H') || !hash(expected.holderBindingDigest) ||
      !hash(expected.historicalActDigest) || !hash(expected.historicalAuthorizationDigest) ||
      !sameBinding(historical, expected) || !sameBinding(current, expected)) return null

    if (historical.purpose !== 'evaluate-financial-risk' || historical.decision !== 'granted' ||
      historical.holderVerified !== true || historical.authorizationVerified !== true ||
      historical.actDigest !== expected.historicalActDigest || historical.authorizationDigest !== expected.historicalAuthorizationDigest ||
      !hash(historical.originalEvidenceDigest) ||
      [historical.actDigest, historical.authorizationDigest, historical.originalEvidenceDigest].includes(FINSER_INTERNAL_CONSENT_HASH)) return null

    const reuse = parseInstitutionalConsentEvent(current.consent)
    if (current.purpose !== approvedFinserReuseAct.purpose || current.holderVerified !== true || current.authorizationVerified !== true ||
      !same(reuse, expected.currentConsent) || reuse.caseRef !== expected.caseRef || reuse.decision !== 'granted' ||
      reuse.consentVersion !== REUSE_CONSENT_VERSION || reuse.actDigest !== REUSE_CONSENT_DIGEST ||
      reuse.authorizationDigest === historical.authorizationDigest || reuse.actDigest === historical.actDigest ||
      assessment.consentVersion !== 'v1' || assessment.consentHash !== FINSER_INTERNAL_CONSENT_HASH) return null

    const originalAt = timestamp(historical.occurredAt), originalReviewed = timestamp(historical.verifiedAt), originalUntil = timestamp(historical.validUntil)
    const declaredAt = timestamp(assessment.consentAt), createdAt = timestamp(assessment.createdAt), completedAt = timestamp(assessment.occurredAt)
    const reuseAt = timestamp(reuse.occurredAt), reuseReviewed = timestamp(current.verifiedAt), reuseUntil = timestamp(current.validUntil)
    const assessmentUntil = timestamp(assessment.expiresAt), instant = now.getTime()
    const validUntilMs = Math.min(originalUntil, reuseUntil, assessmentUntil)
    if (!(originalAt <= declaredAt && declaredAt <= createdAt && createdAt <= completedAt && completedAt <= reuseAt &&
      reuseAt <= reuseReviewed && reuseReviewed <= instant && originalAt <= originalReviewed && originalReviewed <= instant &&
      instant < validUntilMs)) return null

    const validUntil = new Date(validUntilMs).toISOString()
    const historicalEvidenceDigest = historical.originalEvidenceDigest
    const currentAuthorizationDigest = reuse.authorizationDigest
    const assessmentChronology = {
      consentVersion: assessment.consentVersion, consentHash: assessment.consentHash, consentAt: assessment.consentAt,
      createdAt: assessment.createdAt, occurredAt: assessment.occurredAt, expiresAt: assessment.expiresAt,
    }
    const evidenceDigest = digestOpaque({ purpose: 'finser-dual-preexisting-consent-v1', historical, current, assessment: assessmentChronology, validUntil })
    return { validUntil, historicalEvidenceDigest, currentAuthorizationDigest, evidenceDigest }
  } catch { return null }
}
