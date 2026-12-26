import assert from 'node:assert/strict'
import test from 'node:test'
import { createJiti } from 'jiti'

const jiti = createJiti(import.meta.url, { fsCache: false })
const { validatePreexistingDualConsent } = await jiti.import('../lib/integraciones/movil-ai/preexisting-dual-consent.ts')
const { REUSE_CONSENT_VERSION, REUSE_CONSENT_DIGEST } = await jiti.import('../lib/integraciones/movil-ai/approved-financial-acts.ts')
const { FINSER_INTERNAL_CONSENT_HASH } = await jiti.import('../lib/integraciones/movil-ai/institutional-reader.ts')

function fixture() {
  const now = new Date('2026-12-26T12:00:00.000Z')
  const at = seconds => new Date(now.getTime() + seconds * 1000).toISOString()
  const binding = {
    source: 'fixture', caseRef: 'MFIN-' + 'a'.repeat(32), draftRef: 'MFIN-B-' + 'b'.repeat(32),
    assessmentId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', draftId: 1,
    scope: { allyId: 1, sedeId: 2, sellerId: 3, userId: 4, role: 'seller' },
    holderRef: 'MFIN-H-' + 'c'.repeat(32), holderBindingDigest: 'd'.repeat(64),
  }
  const reuse = {
    eventRef: 'MFIN-E-' + '1'.repeat(32), caseRef: binding.caseRef, consentRef: 'MFIN-C-' + '2'.repeat(32),
    consentVersion: REUSE_CONSENT_VERSION, decision: 'granted', occurredAt: at(-30),
    actDigest: REUSE_CONSENT_DIGEST, authorizationDigest: '3'.repeat(64),
  }
  const expected = { ...binding, historicalActDigest: '4'.repeat(64), historicalAuthorizationDigest: '5'.repeat(64), currentConsent: reuse }
  const historical = {
    ...binding, purpose: 'evaluate-financial-risk', actDigest: expected.historicalActDigest,
    authorizationDigest: expected.historicalAuthorizationDigest, originalEvidenceDigest: '6'.repeat(64),
    decision: 'granted', occurredAt: at(-1200), verifiedAt: at(-5), validUntil: at(500),
    holderVerified: true, authorizationVerified: true,
  }
  const current = { ...binding, purpose: 'continue-existing-financing', consent: reuse,
    verifiedAt: at(-5), validUntil: at(300), holderVerified: true, authorizationVerified: true }
  const assessment = { consentVersion: 'v1', consentHash: FINSER_INTERNAL_CONSENT_HASH, consentAt: at(-1000),
    createdAt: at(-999), occurredAt: at(-995), expiresAt: at(700) }
  return { historical: structuredClone(historical), current: structuredClone(current), expected: structuredClone(expected), assessment, now, at }
}

test('historical holder consent plus later distinct reuse act are bound to exact scope and chronology', () => {
  const f = fixture()
  const result = validatePreexistingDualConsent(f)
  assert.ok(result)
  assert.equal(result.validUntil, f.at(300))
  assert.equal(result.historicalEvidenceDigest, f.historical.originalEvidenceDigest)
  assert.equal(result.currentAuthorizationDigest, f.current.consent.authorizationDigest)
  assert.equal(result.evidenceDigest, validatePreexistingDualConsent(f).evidenceDigest)
  assert.ok(/^[a-f0-9]{64}$/.test(result.evidenceDigest))
  assert.deepEqual(Object.keys(result).sort(), ['currentAuthorizationDigest','evidenceDigest','historicalEvidenceDigest','validUntil'])
})

test('an existing assessment or later consent cannot replace historical proof or an authentic holder act', () => {
  for (const alter of [
    f => { f.historical = null },
    f => { f.current = null },
    f => { f.historical.holderVerified = false },
    f => { f.current.authorizationVerified = false },
    f => { f.historical.purpose = 'continue-existing-financing' },
    f => { f.current.purpose = 'evaluate-financial-risk' },
    f => { f.historical.originalEvidenceDigest = FINSER_INTERNAL_CONSENT_HASH },
    f => { f.historical.actDigest = f.expected.historicalActDigest = FINSER_INTERNAL_CONSENT_HASH },
    f => { f.current.consent.decision = f.expected.currentConsent.decision = 'denied' },
    f => { f.historical.decision = 'denied' },
    f => { f.assessment.consentHash = 'f'.repeat(64) },
    f => { f.assessment.consentVersion = 'v0' },
    f => { f.current.consent.authorizationDigest = f.expected.currentConsent.authorizationDigest = f.historical.authorizationDigest },
    f => { f.current.consent.actDigest = f.expected.currentConsent.actDigest = '7'.repeat(64) },
  ]) {
    const f = fixture(); alter(f)
    assert.equal(validatePreexistingDualConsent(f), null)
  }
})

test('both proofs must bind the same institutional source, holder, case, draft, assessment, ally, branch and seller', () => {
  for (const [key, replacement] of Object.entries({
    caseRef: 'MFIN-' + 'f'.repeat(32), draftRef: 'MFIN-B-' + 'f'.repeat(32), assessmentId: 'aaaaaaaa-bbbb-4ccc-8ddd-ffffffffffff',
    draftId: 2, holderRef: 'MFIN-H-' + 'f'.repeat(32), holderBindingDigest: 'f'.repeat(64), source: 'institutional-verified',
  })) {
    for (const proof of ['historical','current']) {
      const f = fixture(); f[proof][key] = replacement
      assert.equal(validatePreexistingDualConsent(f), null)
    }
  }
  for (const field of ['allyId','sedeId','sellerId','userId']) {
    const f = fixture(); f.current.scope[field]++
    assert.equal(validatePreexistingDualConsent(f), null)
  }
  const f = fixture()
  f.historical.originalEvidenceDigest = 'extra text'
  assert.equal(validatePreexistingDualConsent(f), null)
})

test('chronology rejects a retroactive historical act, invented review date or expired authorization', () => {
  for (const alter of [
    f => { f.historical.occurredAt = f.at(-990) },
    f => { f.assessment.createdAt = f.at(-1001) },
    f => { f.assessment.occurredAt = f.at(-1001) },
    f => { delete f.assessment.createdAt },
    f => { f.current.consent.occurredAt = f.expected.currentConsent.occurredAt = f.at(-996) },
    f => { f.current.verifiedAt = f.at(-31) },
    f => { f.historical.verifiedAt = f.at(-1201) },
    f => { f.historical.verifiedAt = f.at(1) },
    f => { f.current.verifiedAt = f.at(1) },
    f => { f.historical.validUntil = f.at(0) },
    f => { f.current.validUntil = f.at(0) },
    f => { f.assessment.expiresAt = f.at(0) },
  ]) {
    const f = fixture(); alter(f)
    assert.equal(validatePreexistingDualConsent(f), null)
  }
  const f = fixture(); f.assessment.expiresAt = f.at(50)
  assert.equal(validatePreexistingDualConsent(f).validUntil, f.at(50))
})
