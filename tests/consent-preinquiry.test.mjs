import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import {createJiti} from 'jiti';
const jiti=createJiti(import.meta.url,{fsCache:false});
const { createPreInquiryConsentGate, createPreInquiryDispatchHook, riskAct, riskActDigest, internalAttestationHash, internalAttestationVersion, signingBytes }=await jiti.import('../lib/integraciones/movil-ai/preconsulta-consent/preinquiry-consent.ts');
const { createPreInquiryPostgresStore }=await jiti.import('../lib/integraciones/movil-ai/preconsulta-consent/preinquiry-postgres.ts');
const reference = (kind = '') => `MFIN-${kind ? kind + '-' : ''}${randomUUID().replaceAll('-', '')}`;
const stamp = (ms) => new Date(ms).toISOString();
const scope = { caseRef: reference(), draftRef: reference('B'), draftId: 201, holderRef: reference('H'), holderBindingDigest: 'a'.repeat(64), scope: { allyId: 31, sedeId: 21, userId: 9, sellerId: 7, role: 'seller' }, platform: 'IPHONE' };
const roleWriter = 'finser_mfin_preinquiry_writer', roleDispatcher = 'finser_mfin_preinquiry_dispatcher';
async function fixture() {
    const db = new PGlite(), keys = generateKeyPairSync('ed25519'), keyId = 'synthetic-institutional-issuer', base = Date.now() - 60_000;
    await db.exec(await readFile(new URL('../scripts/movil-ai-mfin/preinquiry-consent-schema.sql', import.meta.url), 'utf8'));
    // This is a disposable PGlite database. Synthetic issuer and holder references never leave this process.
    const pool = (role) => ({ connect: async () => {
            await db.exec(`SET ROLE ${role}`);
            return { query: async (sql, args = []) => { const result = await db.query(sql, [...args]); return { rows: result.rows }; }, release: () => { void db.exec('RESET ROLE'); } };
        } });
    const store = createPreInquiryPostgresStore({ writerPool: pool(roleWriter), dispatcherPool: pool(roleDispatcher) });
    const publicKeys = new Map([[keyId, keys.publicKey]]);
    let now = base + 5_000, custody = true;
    const gate = createPreInquiryConsentGate({ enabled: true, source: 'institutional-verified', publicKeys, store, clock: () => new Date(now), verifyCustody: async () => custody });
    const signed = (patch = {}) => {
        const p = { ...scope, schemaVersion: 1, source: 'institutional-verified', consentRef: reference('C'), eventRef: reference('E'), revision: 1, decision: 'granted', act: riskAct, actDigest: riskActDigest, authorizationDigest: 'b'.repeat(64), evidence: { kind: 'protected-holder-session', receiptRef: reference('E'), originalEvidenceDigest: 'c'.repeat(64) }, occurredAt: stamp(base), verifiedAt: stamp(base + 1_000), expiresAt: stamp(base + 60 * 60_000), holderVerified: true, authorizationVerified: true, ...patch };
        return { keyId, payload: p, signature: sign(null, signingBytes(p), keys.privateKey).toString('base64url') };
    };
    const official = () => ({ ...scope, assessmentId: randomUUID(), correlationId: randomUUID(), createdAt: stamp(base + 8_000), consentAt: stamp(base + 7_000), consentVersion: internalAttestationVersion, consentHash: internalAttestationHash, providerEnvironment: 'production', status: 'PENDING' });
    return { db, store, gate, publicKeys, signed, official, setTime: (ms) => { now = base + ms; }, setCustody: (verified) => { custody = verified; }, base, pool };
}
test('archiva evidencia original firmada y autoriza una única salida antes del proveedor, preservando la cronología', async () => {
    const f = await fixture();
    try {
        const first = f.signed(), id = first.payload.consentRef, assessment = f.official();
        assert.equal(await f.gate.register(scope, first), 'registered');
        assert.equal(await f.gate.register(scope, first), 'duplicate');
        assert.equal(await f.gate.check(scope, id), true);
        f.setTime(10_000);
        assert.equal(await f.gate.claimDispatch(scope, id, assessment), 'claimed');
        assert.equal(await f.gate.claimDispatch(scope, id, assessment), 'duplicate');
        assert.equal(await f.gate.claimDispatch(scope, id, f.official()), 'blocked');
        f.setTime(12_000);
        const history = await f.gate.historicalCandidate(scope, id, { ...assessment, status: 'APROBADO', completedAt: stamp(f.base + 11_000), expiresAt: stamp(f.base + 86_400_000) });
        assert.equal(history?.assessmentId, assessment.assessmentId);
        assert.equal(history?.originalEvidenceDigest, first.payload.evidence.originalEvidenceDigest);
        assert.equal(history?.occurredAt, first.payload.occurredAt);
        assert.equal(history?.purpose, 'evaluate-financial-risk');
        assert.equal(await f.gate.historicalCandidate(scope, id, { ...assessment, status: 'APROBADO', consentAt: stamp(f.base - 5_000), completedAt: stamp(f.base + 11_000), expiresAt: stamp(f.base + 86_400_000) }), null);
        const { rows } = await f.db.query('SELECT (SELECT count(*)::int FROM finser_preinquiry.holder_decision) AS decisions,(SELECT count(*)::int FROM finser_preinquiry.inquiry_dispatch) AS dispatches');
        assert.deepEqual(rows, [{ decisions: 1, dispatches: 1 }]);
    }
    finally {
        await f.db.close();
    }
});
test('rechaza declaración del asesor, otra finalidad, firma alterada, contexto ajeno, vencimiento y evidencia no disponible', async () => {
    const f = await fixture();
    try {
        const first = f.signed(), id = first.payload.consentRef;
        assert.equal(await f.gate.register(scope, { consentAccepted: true }), 'blocked');
        const changed = { ...first, payload: { ...first.payload, authorizationDigest: 'e'.repeat(64) } };
        assert.equal(await f.gate.register(scope, changed), 'blocked');
        assert.equal(await f.gate.register(scope, f.signed({ actDigest: 'e47283dc2cc237451c6aa4dc6f38a3c5881d64aacf6cc55c13272664e9128128' })), 'blocked');
        assert.equal(await f.gate.register(scope, f.signed({ authorizationDigest: internalAttestationHash })), 'blocked');
        assert.equal(await f.gate.register({ ...scope, holderRef: reference('H') }, first), 'blocked');
        assert.equal(await f.gate.register({ ...scope, scope: { ...scope.scope, allyId: 32 } }, first), 'blocked');
        assert.equal(await f.gate.register(scope, f.signed({ occurredAt: stamp(f.base + 20_000), verifiedAt: stamp(f.base + 20_000) })), 'blocked');
        f.setCustody(false);
        assert.equal(await f.gate.register(scope, first), 'blocked');
        f.setCustody(true);
        assert.equal(await f.gate.register(scope, first), 'registered');
        f.setTime(10_000);
        assert.equal(await f.gate.claimDispatch(scope, id, { ...f.official(), draftId: 202 }), 'blocked');
        f.setCustody(false);
        assert.equal(await f.gate.claimDispatch(scope, id, f.official()), 'blocked');
        f.setCustody(true);
        const disabled = createPreInquiryConsentGate({ source: 'institutional-verified', publicKeys: f.publicKeys, store: f.store, verifyCustody: async () => true });
        assert.equal(await disabled.claimDispatch(scope, id, f.official()), 'blocked');
        f.setTime(60 * 60_000);
        assert.equal(await f.gate.check(scope, id), false);
        assert.equal(await f.gate.claimDispatch(scope, id, f.official()), 'blocked');
    }
    finally {
        await f.db.close();
    }
});
test('decisión negativa/revocación y reenvío de consentimiento impiden iniciar consulta', async () => {
    const f = await fixture();
    try {
        const denied = f.signed({ decision: 'denied' }), grant = f.signed();
        assert.equal(await f.gate.register(scope, denied), 'registered');
        assert.equal(await f.gate.register(scope, grant), 'registered');
        f.setTime(10_000);
        const revoke = f.signed({ consentRef: grant.payload.consentRef, revision: 2, decision: 'revoked', occurredAt: stamp(f.base + 6_000), verifiedAt: stamp(f.base + 7_000) });
        assert.equal(await f.gate.register(scope, revoke), 'registered');
        assert.equal(await f.gate.register(scope, revoke), 'duplicate');
        assert.equal(await f.gate.register(scope, grant), 'blocked');
        assert.equal(await f.gate.claimDispatch(scope, denied.payload.consentRef, f.official()), 'blocked');
        assert.equal(await f.gate.claimDispatch(scope, grant.payload.consentRef, f.official()), 'blocked');
        const { rows } = await f.db.query('SELECT count(*)::int AS count FROM finser_preinquiry.inquiry_dispatch');
        assert.equal(rows[0].count, 0);
    }
    finally {
        await f.db.close();
    }
});
test('roles, RLS y restricciones SQL impiden escritura cruzada, alteración e intento sin autorización', async () => {
    const f = await fixture();
    try {
        const grant = f.signed(), id = grant.payload.consentRef, official = f.official();
        assert.equal(await f.gate.register(scope, grant), 'registered');
        await f.db.exec(`SET ROLE ${roleDispatcher};SELECT set_config('finser_preinquiry.ally_id','32',false);`);
        const invisible = await f.db.query('SELECT count(*)::int AS count FROM finser_preinquiry.holder_decision');
        assert.equal(invisible.rows[0].count, 0);
        await f.db.exec("SELECT set_config('finser_preinquiry.ally_id','31',false)");
        await assert.rejects(f.db.query('DELETE FROM finser_preinquiry.holder_decision'));
        await assert.rejects(f.db.query('INSERT INTO finser_preinquiry.holder_decision SELECT * FROM finser_preinquiry.holder_decision'));
        await assert.rejects(f.db.query('INSERT INTO finser_preinquiry.inquiry_dispatch(ally_id,consent_ref,assessment_id,correlation_id,consent_digest,official_binding_digest,marked_at) VALUES($1,$2,$3,$4,$5,$6,clock_timestamp())', [31, id, official.assessmentId, official.correlationId, 'f'.repeat(64), 'e'.repeat(64)]));
        await f.db.exec(`RESET ROLE;SET ROLE ${roleWriter};SELECT set_config('finser_preinquiry.ally_id','31',false);`);
        await assert.rejects(f.db.query('INSERT INTO finser_preinquiry.inquiry_dispatch(ally_id,consent_ref,assessment_id,correlation_id,consent_digest,official_binding_digest,marked_at) VALUES($1,$2,$3,$4,$5,$6,clock_timestamp())', [31, id, official.assessmentId, official.correlationId, 'f'.repeat(64), 'e'.repeat(64)]));
        await f.db.exec('RESET ROLE');
        await assert.rejects(f.db.query('UPDATE finser_preinquiry.holder_decision SET decision=decision'));
        await assert.rejects(f.db.query('TRUNCATE finser_preinquiry.holder_decision CASCADE'));
    }
    finally {
        await f.db.close();
    }
});
test('hook del proveedor impide reintento automático y conserva una salida incierta sin repetir', async () => {
    const f = await fixture();
    try {
        const grant = f.signed(), id = grant.payload.consentRef, assessment = f.official();
        assert.equal(await f.gate.register(scope, grant), 'registered');
        f.setTime(10_000);
        let providerPosts = 0, legacyAudit = 0;
        const guard = createPreInquiryDispatchHook({ gate: f.gate, expected: scope, consentRef: id, resolveOfficialPending: async () => assessment, recordExistingDispatch: async () => { legacyAudit++; } });
        const syntheticProvider = async () => { await guard(); providerPosts++; };
        await syntheticProvider();
        await assert.rejects(syntheticProvider());
        assert.equal(providerPosts, 1);
        assert.equal(legacyAudit, 1);
        const second = f.signed(), other = f.official();
        assert.equal(await f.gate.register(scope, second), 'registered');
        // This grant is archived at 10s. Its actual official pending row must follow it.
        other.consentAt = stamp(f.base + 11_000);
        other.createdAt = stamp(f.base + 12_000);
        f.setTime(13_000);
        const uncertain = createPreInquiryDispatchHook({ gate: f.gate, expected: scope, consentRef: second.payload.consentRef, resolveOfficialPending: async () => other, recordExistingDispatch: async () => { throw Error('fixture audit unavailable'); } });
        await assert.rejects(uncertain());
        await assert.rejects(uncertain());
        const { rows } = await f.db.query('SELECT count(*)::int AS count FROM finser_preinquiry.inquiry_dispatch');
        assert.equal(rows[0].count, 2);
        assert.equal(providerPosts, 1);
    }
    finally {
        await f.db.close();
    }
});
