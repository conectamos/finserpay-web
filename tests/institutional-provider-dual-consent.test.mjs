import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { createJiti } from 'jiti'

const jiti = createJiti(import.meta.url, { fsCache: false })
const { digestOpaque, parseConsentEvent, parseInstitutionalConsentEvent } = await jiti.import('../lib/integraciones/movil-ai/capture-service.ts')
const { RISK_CONSENT_DIGEST, RISK_CONSENT_VERSION, REUSE_CONSENT_DIGEST, REUSE_CONSENT_VERSION } = await jiti.import('../lib/integraciones/movil-ai/approved-financial-acts.ts')
const { createInstitutionalProviderRegistry, providerSubject, providerReceiptSigningBytes, sealVerifiedProviderReceipt } = await jiti.import('../lib/integraciones/movil-ai/institutional-provider-registry.ts')

const now = new Date('2026-12-26T12:00:00.000Z')
const at = seconds => new Date(now.getTime() + seconds * 1000).toISOString()
const opaque = (kind, n) => `MFIN-${kind ? kind + '-' : ''}${n.toString(16).padStart(32,'0')}`
const scope = { allyId: 101, sedeId: 102, userId: 103, sellerId: 104, role: 'seller' }

function fixture(index, reuse = true) {
  const request = { caseRef: opaque('', index), draftRef: opaque('B', index), resultRef: opaque('R', index) }
  const assessmentId = `aaaaaaaa-bbbb-4ccc-8ddd-${index.toString(16).padStart(12,'0')}`
  const consent = { eventRef: opaque('E', index), caseRef: request.caseRef, consentRef: opaque('C', index),
    consentVersion: reuse ? REUSE_CONSENT_VERSION : RISK_CONSENT_VERSION, decision: 'granted', occurredAt: at(-120),
    actDigest: reuse ? REUSE_CONSENT_DIGEST : RISK_CONSENT_DIGEST, authorizationDigest: '5'.repeat(64) }
  const binding = { source: 'fixture', caseRef: request.caseRef, draftRef: request.draftRef,
    assessmentId, draftId: index, scope: { ...scope }, holderRef: opaque('H', index), holderBindingDigest: 'd'.repeat(64) }
  const historical = { ...binding, purpose: 'evaluate-financial-risk', actDigest: 'a'.repeat(64), authorizationDigest: 'b'.repeat(64),
    originalEvidenceDigest: 'c'.repeat(64), decision: 'granted', occurredAt: at(-200), verifiedAt: at(-45), validUntil: at(150),
    holderVerified: true, authorizationVerified: true }
  const review = { source: 'fixture', request, scope: { ...scope }, consent, assessmentId, draftId: index,
    holderRef: binding.holderRef, holderBindingDigest: binding.holderBindingDigest, historicalActDigest: historical.actDigest,
    historicalAuthorizationDigest: historical.authorizationDigest, validUntil: at(150), verifiedAt: at(-30) }
  return { request, consent, historical, review }
}

test('receipt registry independently authenticates historical payload and maintains the legacy risk lane', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  const migrate = async filename => db.exec(await readFile(new URL('../scripts/movil-ai-mfin/' + filename, import.meta.url), 'utf8'))
  await migrate('capture-schema.sql')
  await migrate('capture-dispatch-schema.sql')
  // Isolated registry-only fixture: the other institutional writer exists in production's preceding migration.
  await db.exec('CREATE ROLE finser_movil_institutional_writer NOLOGIN;')
  await migrate('institutional-installation-schema.sql')
  // The full reuse migration also updates unrelated institutional authority tables. Here only its receipt-kind
  // constraint is needed; the production registry, RLS, append guard and scope resolver remain unmodified.
  const reuseMigration = await readFile(new URL('../scripts/movil-ai-mfin/preexisting-reuse-consent-schema.sql', import.meta.url), 'utf8')
  const constraint = reuseMigration.match(/ALTER TABLE finser_movil_capture.provider_proof_receipt DROP CONSTRAINT provider_proof_receipt_kind_check;\r?\nALTER TABLE finser_movil_capture.provider_proof_receipt ADD CONSTRAINT provider_proof_receipt_kind_check\s+CHECK\(kind IN \([^;]+\)\);/)
  assert.ok(constraint)
  await db.exec(constraint[0])

  const keyId = 'fixture-independent-provider'
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const publicKeys = new Map([[keyId, publicKey]]), sealKey = randomBytes(32)
  const pool = { connect: async () => ({ query: async (sql, parameters) => {
    const result = await db.query(sql, parameters)
    return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length }
  }, release() {} }) }
  const reuseRegistry = createInstitutionalProviderRegistry({ pool, source: 'fixture', publicKeys, sealKey, clock: () => now, approvedConsentActDigest: REUSE_CONSENT_DIGEST })
  const riskRegistry = createInstitutionalProviderRegistry({ pool, source: 'fixture', publicKeys, sealKey, clock: () => now })

  async function seed(kind, caseRef, subjectRef, payload, overrides = {}, tamper = false) {
    const metadata = { kind, caseRef, subjectRef, allyId: scope.allyId, issuedAt: at(-20), expiresAt: at(200),
      state: 'active', source: 'fixture', keyId, payloadDigest: digestOpaque(payload), ...overrides }
    const record = sealVerifiedProviderReceipt(metadata, payload, sign(null, providerReceiptSigningBytes(metadata), privateKey).toString('base64url'), publicKeys, sealKey)
    await db.exec('RESET ROLE')
    try {
      await db.query(`INSERT INTO finser_movil_capture.provider_proof_receipt(kind,case_ref,subject_ref,ally_id,issued_at,expires_at,state,proof_source,key_id,payload_digest,signature,sealed)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb)`,
        [kind,caseRef,subjectRef,metadata.allyId,metadata.issuedAt,metadata.expiresAt,metadata.state,metadata.source,keyId,
          metadata.payloadDigest,tamper ? 'a'.repeat(86) : record.signature,JSON.stringify(record.sealed)])
    } finally { await db.exec('SET ROLE finser_movil_capture_runtime') }
  }
  async function seedReview(f, review = f.review) {
    const caseRef = f.request.caseRef
    await seed('case', caseRef, providerSubject('case',{caseRef}), { caseRef, scope: f.review.scope, consent: f.consent, validUntil: at(150) })
    await seed('preexisting-review', caseRef, providerSubject('preexisting-review',f.request), review)
  }
  async function seedHistorical(f, payload = f.historical, overrides = {}, subjectOverride, tamper = false) {
    const { caseRef, draftRef } = f.request
    const subject = subjectOverride ?? providerSubject('historical-assessment-consent',{caseRef,draftRef,assessmentId:f.review.assessmentId})
    await seed('historical-assessment-consent',caseRef,subject,payload,overrides,tamper)
  }

  await t.test('reuse must load a separate valid receipt even if the review asserts a historical consent', async () => {
    const f = fixture(1), embedded = { ...f.historical, originalEvidenceDigest: 'f'.repeat(64) }
    await seedReview(f, { ...f.review, historicalConsent: embedded })
    assert.equal(await reuseRegistry.preexisting.resolvePreexistingReview(f.request), null)
    await seedHistorical(f)
    const result = await reuseRegistry.preexisting.resolvePreexistingReview(f.request)
    assert.ok(result)
    assert.deepEqual(result.historicalConsent, f.historical)
    assert.notDeepEqual(result.historicalConsent, embedded)
  })

  await t.test('cross-holder, cross-seller, wrong draft, wrong subject and tampered signatures fail closed', async () => {
    const alterations = [
      h => { h.holderRef = opaque('H', 999) },
      h => { h.scope.sellerId++ },
      h => { h.caseRef = opaque('', 999) },
      h => { h.draftId++ },
      h => { h.holderBindingDigest = 'f'.repeat(64) },
      h => { h.validUntil = at(300) },
      h => { h.verifiedAt = at(-1) },
    ]
    for (const [offset, alter] of alterations.entries()) {
      const f = fixture(10 + offset)
      await seedReview(f)
      const h = structuredClone(f.historical); alter(h)
      await seedHistorical(f,h)
      assert.equal(await reuseRegistry.preexisting.resolvePreexistingReview(f.request), null)
    }
    const wrong = fixture(30); await seedReview(wrong)
    await seedHistorical(wrong,wrong.historical,{},providerSubject('historical-assessment-consent',{caseRef:wrong.request.caseRef,draftRef:opaque('B',999),assessmentId:wrong.review.assessmentId}))
    assert.equal(await reuseRegistry.preexisting.resolvePreexistingReview(wrong.request), null)
    const signedWrong = fixture(31); await seedReview(signedWrong)
    await seedHistorical(signedWrong,signedWrong.historical,{},undefined,true)
    assert.equal(await reuseRegistry.preexisting.resolvePreexistingReview(signedWrong.request), null)
  })

  await t.test('latest revoked or unauthentic receipt never falls back to the earlier valid receipt', async () => {
    const revoked = fixture(40); await seedReview(revoked); await seedHistorical(revoked)
    assert.ok(await reuseRegistry.preexisting.resolvePreexistingReview(revoked.request))
    await seedHistorical(revoked,revoked.historical,{ issuedAt:at(-10), state:'revoked' })
    assert.equal(await reuseRegistry.preexisting.resolvePreexistingReview(revoked.request),null)
    const tampered = fixture(41); await seedReview(tampered); await seedHistorical(tampered)
    assert.ok(await reuseRegistry.preexisting.resolvePreexistingReview(tampered.request))
    await seedHistorical(tampered,tampered.historical,{ issuedAt:at(-10) },undefined,true)
    assert.equal(await reuseRegistry.preexisting.resolvePreexistingReview(tampered.request),null)
  })

  await t.test('the legacy risk lane still resolves a risk review without historical receipt and cannot cross into reuse', async () => {
    const risk = fixture(50,false); await seedReview(risk)
    assert.deepEqual(await riskRegistry.preexisting.resolvePreexistingReview(risk.request),risk.review)
    assert.equal(await reuseRegistry.preexisting.resolvePreexistingReview(risk.request),null)
    const reuse = fixture(51); await seedReview(reuse); await seedHistorical(reuse)
    assert.equal(await riskRegistry.preexisting.resolvePreexistingReview(reuse.request),null)
    assert.ok(await reuseRegistry.preexisting.resolvePreexistingReview(reuse.request))
  })
})

test('reuse is allowed only by the institutional consent parser with the exact act digest', () => {
  const reuse = fixture(90).consent
  assert.throws(() => parseConsentEvent(reuse))
  assert.deepEqual(parseInstitutionalConsentEvent(reuse), reuse)
  assert.throws(() => parseInstitutionalConsentEvent({ ...reuse, actDigest: RISK_CONSENT_DIGEST }))
  assert.throws(() => parseInstitutionalConsentEvent({ ...reuse, consentVersion: RISK_CONSENT_VERSION }))
  assert.throws(() => parseInstitutionalConsentEvent({ ...reuse, holderVerified: true }))
  const risk = fixture(91,false).consent
  assert.deepEqual(parseConsentEvent(risk),risk)
  assert.deepEqual(parseInstitutionalConsentEvent(risk),risk)
})
