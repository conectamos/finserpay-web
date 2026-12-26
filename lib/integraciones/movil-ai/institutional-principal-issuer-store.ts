import type { KeyObject } from 'node:crypto'
import { digestOpaque } from './capture-service'
import { APPROVED_INSTITUTIONAL_ACT_DIGEST } from './institutional-authority'
import { openVerifiedProviderReceipt, providerSubject } from './institutional-provider-registry'
import type { OperatorAccessAppend, OperatorAccessRequest, VerifiedOperatorAdmission } from './institutional-principal-issuer'
import type { SqlClient, SqlPool } from './postgres-store'

type StoreOptions = {
  enabled?: boolean
  pool: SqlPool
  publicKeys: Map<string, KeyObject>
  sealKey: Uint8Array
  /** Trusted, transaction-bound source adapter. Re-read and lock the official case, draft,
   * assessment, identity and consent evidence against concurrent withdrawal or modification. */
  recheckAdmission: (tx: SqlClient, request: Readonly<OperatorAccessRequest>, at: Date) => Promise<VerifiedOperatorAdmission | null>
  clock?: () => Date
}

const writerRole = 'finser_movil_provider_receipt_writer'
const same = (a: unknown, b: unknown) => digestOpaque(a) === digestOpaque(b)
const hasDigest = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const expiry = (value: string) => Date.parse(value)

function sameAdmission(current: VerifiedOperatorAdmission | null, expected: VerifiedOperatorAdmission, at: Date): boolean {
  if (!current || current.source !== 'institutional-verified' || current.evidence.checkedAt !== at.toISOString()) return false
  const { checkedAt: _currentCheckedAt, ...currentEvidence } = current.evidence
  const { checkedAt: _expectedCheckedAt, ...expectedEvidence } = expected.evidence
  return same(current.request, expected.request) && same(current.principal, expected.principal) &&
    same(currentEvidence, expectedEvidence) && current.evidence.actDigest === APPROVED_INSTITUTIONAL_ACT_DIGEST &&
    current.evidence.holderVerified === true && current.evidence.approvedAssessmentVerified === true &&
    current.evidence.specificConsentVerified === true && current.evidence.draftBindingVerified === true &&
    expiry(current.principal.validUntil) > at.getTime() && expiry(current.evidence.validUntil) > at.getTime()
}

/** Dedicated receipt-writer pool. The SQL definer returns only an append disposition, never other receipts. */
export function createPostgresInstitutionalPrincipalIssuerStore(options: StoreOptions) {
  const clock = options.clock ?? (() => new Date())
  async function appendCurrent(input: OperatorAccessAppend): Promise<'created' | 'replay' | 'blocked'> {
    if (options.enabled !== true || options.sealKey.byteLength !== 32) return 'blocked'
    const { record, admission, idempotencyKey } = input
    const request = admission?.request, metadata = record?.metadata
    const now = clock()
    if (!request || !metadata || metadata.kind !== 'operator-access' || metadata.state !== 'active' ||
        metadata.source !== 'institutional-verified' || admission.source !== 'institutional-verified' ||
        metadata.caseRef !== request.caseRef || metadata.allyId !== admission.principal.scope.allyId ||
        admission.principal.actorRef !== request.principalRef || admission.evidence.actorRef !== request.principalRef ||
        !same(admission.principal.scope, admission.evidence.scope) || admission.principal.scope.role !== 'seller' ||
        !hasDigest(admission.principal.fingerprint) || !hasDigest(admission.evidence.bindingDigest) ||
        !hasDigest(admission.evidence.authorizationDigest) ||
        metadata.subjectRef !== providerSubject('operator-access', { caseRef: request.caseRef, draftRef: request.draftRef, keyId: request.keyId }) ||
        expiry(metadata.expiresAt) > Math.min(expiry(admission.principal.validUntil), expiry(admission.evidence.validUntil), expiry(metadata.issuedAt) + 300_000) ||
        !same(openVerifiedProviderReceipt(record, options.publicKeys, options.sealKey, 'institutional-verified', now), request) ||
        !same(idempotencyKey, digestOpaque({ purpose: 'finser-mfin-operator-access-admission-v1', subjectRef: metadata.subjectRef,
          payloadDigest: metadata.payloadDigest, principalFingerprint: admission.principal.fingerprint,
          bindingDigest: admission.evidence.bindingDigest, authorizationDigest: admission.evidence.authorizationDigest }))) return 'blocked'

    const tx = await options.pool.connect()
    let commitAttempted = false
    try {
      await tx.query('BEGIN ISOLATION LEVEL READ COMMITTED')
      await tx.query('SET LOCAL ROLE ' + writerRole)
      const [role] = (await tx.query<{ valid: boolean }>(`SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_roles
        WHERE rolname=current_user AND rolname=$1 AND NOT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls
          AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication)
        AND EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=session_user AND NOT rolsuper AND NOT rolbypassrls)
        AND row_security_active('finser_movil_capture.provider_proof_receipt')
        AND NOT has_table_privilege(session_user,'finser_movil_capture.provider_proof_receipt','SELECT,UPDATE,DELETE,TRUNCATE')
        AND NOT has_table_privilege(current_user,'finser_movil_capture.provider_proof_receipt','SELECT,UPDATE,DELETE,TRUNCATE') AS valid`, [writerRole])).rows
      let result: 'created' | 'replay' | 'blocked' = 'blocked'
      if (role?.valid === true) {
        await tx.query("SELECT set_config('finser_movil_capture.ally_id',$1,true)", [String(metadata.allyId)])
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['operator-access:' + metadata.subjectRef])
        const at = clock()
        const [grant] = (await tx.query<{ value: unknown }>('SELECT finser_movil_capture.current_institutional_principal($1,$2,$3,$4::timestamptz) AS value',
          [request.principalRef, request.keyId, request.caseRef, at.toISOString()])).rows
        if (same(grant?.value ?? null, admission.principal) && expiry(metadata.expiresAt) > at.getTime()) {
          const current = await options.recheckAdmission(tx, Object.freeze({ ...request }), at)
          if (sameAdmission(current, admission, at) && expiry(metadata.expiresAt) > clock().getTime()) {
            const [written] = (await tx.query<{ value: string }>('SELECT finser_movil_capture.append_operator_access_receipt($1::jsonb,$2::jsonb,$3::text,$4::text,$5::timestamptz,$6::text,$7::jsonb) AS value',
              [JSON.stringify(request), JSON.stringify(admission.principal), admission.evidence.authorizationDigest,
                admission.evidence.bindingDigest, admission.evidence.validUntil, idempotencyKey, JSON.stringify(record)])).rows
            if (written?.value === 'created' || written?.value === 'replay') result = written.value
          }
        }
      }
      commitAttempted = true
      await tx.query('COMMIT')
      return result
    } catch {
      await tx.query('ROLLBACK').catch(() => undefined)
      if (commitAttempted) throw new Error('La escritura protegida no se pudo confirmar.')
      return 'blocked'
    } finally { tx.release() }
  }
  return { appendCurrent }
}
