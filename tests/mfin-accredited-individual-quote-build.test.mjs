import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {copyFile, mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {compileFunction} from 'node:vm'
import test from 'node:test'
import {createJiti} from 'jiti'
import {buildOfficialIndividualQuoteArtifact, officialQuoteRevision} from '../scripts/movil-ai-mfin/build-finser-individual-quote-artifact.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const snapshotPath = 'scripts/movil-ai-mfin/accredited/528f0e2/datacredito-policy.ts.txt'
const historicalArtifactSha256 = '26ce56607e7b9e89e99d01e292c46342814d0834348dd1246a61ff0039c5ade5'
const sha = value => createHash('sha256').update(value).digest('hex')

test('preserves the accredited artifact and rejects source tampering', async t => {
  const artifact = buildOfficialIndividualQuoteArtifact(root)
  assert.equal(artifact.byteLength, 88_166)
  assert.equal(sha(artifact), historicalArtifactSha256)

  // An original accredited checkout without the new snapshot still builds.
  const historical = await mkdtemp(join(tmpdir(), 'mfin-accredited-quote-'))
  t.after(() => rm(historical, {recursive:true, force:true}))
  for (const name of ['credit-factory', 'credit-amortization', 'credit-policy-financial-settings',
    'credit-current-origination-terms', 'datacredito/policy', 'payment-methods', 'colombia-date']) {
    const relative = `lib/${name}.ts`
    const destination = join(historical, relative)
    await mkdir(dirname(destination), {recursive:true})
    await copyFile(join(root, name === 'datacredito/policy' ? snapshotPath : relative), destination)
  }
  assert.deepEqual(buildOfficialIndividualQuoteArtifact(historical), artifact)

  const snapshot = join(historical, snapshotPath)
  await mkdir(dirname(snapshot), {recursive:true})
  await writeFile(snapshot, '// tampered source\n')
  assert.throws(() => buildOfficialIndividualQuoteArtifact(historical), /revisión acreditada: datacredito\/policy/)
})

test('the unchanged accredited engine quotes offers evaluated by the live 951–1000 policy', async () => {
  const artifact = buildOfficialIndividualQuoteArtifact(root)
  const artifactModule = {exports:{}}
  compileFunction(artifact.toString('utf8'), ['exports', 'module'])(artifactModule.exports, artifactModule)
  assert.equal(artifactModule.exports.sourceRevision, officialQuoteRevision)

  const jiti = createJiti(import.meta.url, {alias:{'@':root}})
  const policyApi = await jiti.import('../lib/datacredito/policy.ts')
  const liveEngine = {
    ...await jiti.import('../lib/credit-factory.ts'),
    ...await jiti.import('../lib/credit-amortization.ts'),
    ...await jiti.import('../lib/credit-policy-financial-settings.ts'),
    ...await jiti.import('../lib/credit-current-origination-terms.ts'),
    ...policyApi,
  }
  const {quoteIndividualFinser} = await jiti.import('../lib/integraciones/movil-ai/individual-official-quote.ts')
  const {digestOpaque} = await jiti.import('../lib/integraciones/movil-ai/capture-service.ts')
  const financialSettings = {
    calculoVersion:'ARES_FRANCES_V2', tasaInteresEa:29.24,
    fianzaTotalPorcentaje:75, seguroCuotaPorcentaje:0.03, frecuenciaPago:'QUINCENAL',
    tasaPeriodoDecimales:6, redondeoComercial:{modo:'PISO', multiplo:50},
  }
  const policy = {version:15, financialSettings, bands:[
    {id:'android-951-1000', platform:'ANDROID', scoreMin:951, scoreMax:1000, decision:'APROBADO',
      initialPaymentPercentage:0, suretyPercentage:75, maxFinancedAmount:2_500_000, installmentCount:16, maxInstallmentAmount:null},
    {id:'iphone-951-1000', platform:'IPHONE', scoreMin:951, scoreMax:1000, decision:'APROBADO',
      initialPaymentPercentage:20, suretyPercentage:75, maxFinancedAmount:4_000_000, installmentCount:48, maxInstallmentAmount:160_000},
  ]}
  const checkedAt = '2026-12-29T12:00:00.000Z'
  const validUntil = '2027-01-05T12:00:00.000Z'
  const evidence = 'a'.repeat(64)
  const revision = '11111111-2222-4333-8444-555555555555'

  for (const platform of ['ANDROID', 'IPHONE']) {
    const iphone = platform === 'IPHONE'
    for (const score of [951, 1000]) {
      const assessment = policyApi.resolveDataCreditoDecision(policy, platform, score)
      assert.equal(assessment.decision, 'APROBADO')
      const {initialPaymentPercentage, maxFinancedAmount, installmentCount, maxInstallmentAmount} = assessment.offer
      const terms = {initialPaymentPercentage, maxFinancedAmount, installmentCount, maxInstallmentAmount, financialSettings}
      const price = iphone ? 2_500_000 : 1_000_000
      const brand = iphone ? 'Apple' : 'Samsung'
      const model = iphone ? 'iPhone 13' : 'Galaxy A55'
      const deviceReference = `${brand} ${model}`
      const input = {
        caseRef:'MFIN-'+'1'.repeat(32), resultRef:'MFIN-R-'+'2'.repeat(32),
        policyRevisionId:revision, policyVersion:policy.version, platform,
        configurationDigest:digestOpaque({purpose:'finser-individual-policy-v1', revision, version:policy.version, platform, terms}),
        assessment:{source:'fixture', approved:true, individualPolicyVerified:true, configurationVerified:true, usedLegacyFallback:false,
          approvalSource:'current-policy', sourceReceiptDigest:evidence, validUntil, terms},
        draft:{state:'unlocked', approvalBindingVerified:true, sourceDigest:evidence, validUntil},
        capitalLimit:{source:'policy', verified:true, policyMaxFinancedAmount:maxFinancedAmount, effectiveMaxFinancedAmount:maxFinancedAmount, evidenceDigest:evidence, validUntil},
        platformSettings:{verified:true, iphoneMaxFinancedAmount:iphone ? 4_000_000 : null, sourceDigest:evidence, validUntil},
        catalog:{verified:true, active:true, platform, id:1, brand, model, deviceReference, priceBase:price, commercialPrice:price,
          finserCatalogDigest:evidence, commercialPriceDigest:evidence, matchedAt:checkedAt, validUntil},
        commercial:{deviceReference, initial:price * initialPaymentPercentage / 100, paymentFrequency:'QUINCENAL'}, checkedAt,
      }
      const live = quoteIndividualFinser(input, liveEngine)
      assert.equal(live.status, 'compatible', `${platform} ${score}: ${JSON.stringify(live)}`)
      assert.deepEqual(quoteIndividualFinser(input, artifactModule.exports.engine), live)
    }
  }
})
