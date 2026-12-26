import {createJiti} from 'jiti';
const jiti=createJiti(import.meta.url,{fsCache:false});
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign, verify, X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
const { approvedFinserReuseAct, REUSE_CONSENT_DIGEST }=await jiti.import('../lib/integraciones/movil-ai/approved-financial-acts.ts');
const { signMfinDelivery }=await jiti.import('../lib/integraciones/movil-ai/authenticated-envelope.ts');
const { archiveDigest, createConsentArchiveHandler, parseArchiveSubmission, validArchiveRecordDigest }=await jiti.import('../lib/integraciones/movil-ai/consent-archive/consent-archive.ts');
const { createConsentArchiveOriginVerifier }=await jiti.import('../lib/integraciones/movil-ai/consent-archive/consent-archive-origin-attestation.ts');
const { createPostgresConsentArchiveReader, createPostgresConsentArchiveStore }=await jiti.import('../lib/integraciones/movil-ai/consent-archive/consent-archive-postgres-store.ts');
const { archiveEndpoint, signArchiveDelivery }=await jiti.import('../lib/integraciones/movil-ai/consent-archive/consent-archive-transport.ts');
const { createConsentArchivePost }=await jiti.import('../lib/integraciones/movil-ai/consent-archive/consent-archive-http.ts');
const { parseArchiveInstitutionConfiguration }=await jiti.import('../lib/integraciones/movil-ai/consent-archive/consent-archive-server-config.ts');
const { createArchiveInstitutionPost }=await jiti.import('../lib/integraciones/movil-ai/consent-archive/consent-archive-server-instance.ts');
const { createArchiveDiagnostic }=await jiti.import('../lib/integraciones/movil-ai/consent-archive/consent-archive-diagnostics.ts');
const now = new Date(), at = (offset) => new Date(now.getTime() + offset).toISOString();
const hash = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
const ref = (kind, c) => 'MFIN-' + (kind ? kind + '-' : '') + c.repeat(32);
const transportKey = { id: 'fixture-archive-transport', secret: Buffer.alloc(32, 7) };
const nativeKey = { id: 'fixture-original-con', secret: Buffer.alloc(32, 11) };
const originKeys = generateKeyPairSync('ed25519'), revocationKeys = generateKeyPairSync('ed25519');
const canonical = (value) => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']' :
    value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}' : JSON.stringify(value);
const scope = { allyId: 101, sedeId: 102, userId: 103, sellerId: 104, role: 'seller' };
const historicalEvent = { eventRef: ref('E', '1'), caseRef: ref('', '2'), consentRef: ref('C', '3'), consentVersion: approvedFinserReuseAct.version,
    decision: 'granted', occurredAt: at(-86_400_000), actDigest: REUSE_CONSENT_DIGEST, authorizationDigest: hash('fixture-authorization') };
const nativeDigest = hash('fixture-confirmed-receipt');
const original = signMfinDelivery({ channel: 'conectamos-consent-to-movil', path: '/api/mfin/conectamos-consent' }, nativeKey, historicalEvent, new Date(at(-86_399_000)));
const body = Buffer.from(original.body).toString('utf8');
const submission = { caseRef: historicalEvent.caseRef, scopeRef: ref('V', '4'), actorRef: ref('O', '5'), referralRef: 'PILOT-FINANCE-REF-AUTO-TURN-' + '6'.repeat(32),
    consentRef: historicalEvent.consentRef, receiptRef: 'MFIN-E-' + nativeDigest.slice(0, 32), source: { body, keyId: nativeKey.id, signedAt: original.headers.get('x-mfin-timestamp'),
        nonce: original.headers.get('x-mfin-nonce'), signature: original.headers.get('x-mfin-signature'), payloadDigest: hash(body), receivedAt: at(-86_398_000) },
    evidence: { nativeAttemptRef: ref('E', '7'), nativeReceiptDigest: nativeDigest } };
function attestation(input = submission) {
    const payload = { version: 1, purpose: 'archive-authenticated-native-reuse-consent', caseRef: input.caseRef, eventRef: JSON.parse(input.source.body).eventRef,
        submissionDigest: archiveDigest(input), sourcePayloadDigest: input.source.payloadDigest, nativeReceiptDigest: input.evidence.nativeReceiptDigest,
        sourceSignatureVerified: true, nativeReceiptVerified: true, verifiedAt: now.toISOString() };
    return { keyId: 'fixture-origin', payload, signature: sign(null, Buffer.from('movil-mfin-consent-archive-origin-v1\n' + canonical(payload)), originKeys.privateKey).toString('base64url') };
}
const originVerifier = createConsentArchiveOriginVerifier({ mode: 'fixture', issuerKeyId: 'fixture-origin', publicKey: originKeys.publicKey, now: () => now });
const authority = { verifyOriginal: originVerifier, async verifyCase(input) {
        if (input.caseRef !== submission.caseRef || input.scopeRef !== submission.scopeRef || input.actorRef !== submission.actorRef || input.referralRef !== submission.referralRef)
            return null;
        return { source: 'fixture', submissionDigest: archiveDigest(input), verificationDigest: hash('fixture-official-case-lookup'), caseRef: input.caseRef, scopeRef: input.scopeRef,
            actorRef: input.actorRef, referralRef: input.referralRef, scope, verifiedAt: now.toISOString() };
    } };
const envelope = (input = submission, proof = attestation(input)) => signArchiveDelivery(transportKey, { submission: input, attestation: proof }, now);
const handler = (store, overrides = {}) => createConsentArchiveHandler({ enabled: true, mode: 'fixture', store, authority,
    resolveTransportKey: id => id === transportKey.id ? transportKey : null, now: () => now, ...overrides });
function collectingStore() { const rows = []; return { rows, store: { async append(record) { rows.push(record); return { status: 'registered', archiveRef: record.archiveRef }; } } }; }
test('disabled and unauthenticated or altered deliveries never call verification or persistence', async () => {
    const { rows, store } = collectingStore(), calls = { source: 0, case: 0 };
    const counted = { async verifyOriginal(...args) { calls.source++; return authority.verifyOriginal(...args); }, async verifyCase(...args) { calls.case++; return authority.verifyCase(...args); } };
    const closed = handler(store, { enabled: false, authority: counted });
    assert.deepEqual(await closed.handle(envelope()), { status: 'disabled' });
    const open = handler(store, { authority: counted });
    const valid = envelope(), altered = { ...valid, body: Buffer.from(valid.body) };
    altered.body[0] = 0;
    assert.deepEqual(await open.handle(altered), { status: 'blocked' });
    assert.deepEqual(await open.handle({ ...valid, path: '/api/mfin/continuation' }), { status: 'blocked' });
    assert.deepEqual(await open.handle(signArchiveDelivery({ ...transportKey, secret: Buffer.alloc(32, 8) }, { submission, attestation: attestation() }, now)), { status: 'blocked' });
    assert.deepEqual(await open.handle(signArchiveDelivery(transportKey, submission, now)), { status: 'blocked' });
    assert.deepEqual(await open.handle(signArchiveDelivery(transportKey, { submission, attestation: attestation() }, new Date(at(-301_000)))), { status: 'blocked' });
    assert.equal(rows.length, 0);
    assert.deepEqual(calls, { source: 0, case: 0 });
});
test('archival service keeps the original exact signed source and explicit scope without claiming holder binding', async () => {
    const { rows, store } = collectingStore(), open = handler(store);
    assert.equal((await open.handle(envelope())).status, 'registered');
    const record = rows[0];
    assert.equal(record.purpose, 'continue-existing-financing');
    assert.deepEqual(record.act, approvedFinserReuseAct);
    assert.equal(record.event.occurredAt, historicalEvent.occurredAt);
    assert.equal(record.submission.source.receivedAt, submission.source.receivedAt);
    assert.equal(record.archivedAt, now.toISOString());
    assert.deepEqual(record.submission.source, submission.source);
    assert.equal(record.holderBinding, null);
    assert.deepEqual(record.scope, scope);
    assert.equal(validArchiveRecordDigest(record), true);
    assert.equal(parseArchiveSubmission({ ...submission, holderBinding: { holderIdentityVerified: true } }), null);
    const tampered = { ...submission, source: { ...submission.source, body: body.replace('granted', 'denied') } };
    assert.equal((await open.handle(envelope(tampered))).status, 'blocked');
    const alteredDigest = { ...tampered, source: { ...tampered.source, payloadDigest: hash(tampered.source.body) } };
    assert.equal((await open.handle(envelope(alteredDigest, attestation(submission)))).status, 'blocked');
    assert.equal((await open.handle(envelope({ ...submission, scopeRef: ref('V', '9') }))).status, 'blocked');
    assert.equal((await open.handle(envelope(submission, { ...attestation(), signature: 'A'.repeat(86) }))).status, 'blocked');
    const riskBody = JSON.stringify({ ...historicalEvent, consentVersion: 'risk-finser-v1' });
    assert.equal(parseArchiveSubmission({ ...submission, source: { ...submission.source, body: riskBody, payloadDigest: hash(riskBody) } }), null);
    assert.equal(rows.length, 1);
});
test('candidate HTTP route defaults closed and only accepts bounded, authenticated record-only requests', async () => {
    const { rows, store } = collectingStore(), service = handler(store), signed = envelope();
    const request = (url = 'https://fixture.invalid' + archiveEndpoint.path) => new Request(url, { method: 'POST', headers: signed.headers, body: Buffer.from(signed.body) });
    const closed = createConsentArchivePost({ handler: service });
    assert.equal((await closed(request())).status, 503);
    assert.equal(rows.length, 0);
    const open = createConsentArchivePost({ enabled: true, handler: service });
    assert.equal((await open(request('https://fixture.invalid' + archiveEndpoint.path + '?unexpected=true'))).status, 404);
    assert.equal((await open(new Request('https://fixture.invalid' + archiveEndpoint.path, { method: 'POST', body: 'x'.repeat(24_577) }))).status, 400);
    assert.equal(rows.length, 0);
    const response = await open(request());
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'registered', archiveRef: rows[0].archiveRef });
});
test('SQL archive enforces isolated append/replay, source and record integrity, and append-only separately authenticated revocation', async (t) => {
    const db = new PGlite();
    t.after(() => db.close());
    await db.exec(await readFile(new URL('../scripts/movil-ai-mfin/consent-archive-schema.sql', import.meta.url), 'utf8'));
    const pool = (role) => ({ async connect() { await db.exec(`SET ROLE finser_movil_consent_archive_${role}`); return { async query(sql, parameters = []) { const out = await db.query(sql, [...parameters]); return { rows: out.rows, rowCount: out.affectedRows ?? null }; }, release() { } }; } });
    const store = createPostgresConsentArchiveStore(pool('writer')), reader = createPostgresConsentArchiveReader(pool('reader')), open = handler(store);
    const first = await open.handle(envelope());
    assert.equal(first.status, 'registered');
    const duplicate = await open.handle(envelope());
    assert.deepEqual(duplicate, { ...first, status: 'duplicate' });
    assert.equal((await reader.read(scope.allyId, submission.caseRef, submission.consentRef))?.decision, 'granted');
    assert.equal(await reader.read(202, submission.caseRef, submission.consentRef), null);
    await db.exec('SET ROLE finser_movil_consent_archive_writer');
    await db.exec("SELECT set_config('finser_movil_capture.ally_id','101',false)");
    const { rows } = await db.query('SELECT record FROM finser_movil_capture.consent_archive_entry');
    assert.equal(rows.length, 1);
    assert.equal(validArchiveRecordDigest(rows[0].record), true);
    assert.equal(rows[0].record.holderBinding, null);
    await assert.rejects(() => db.exec("UPDATE finser_movil_capture.consent_archive_entry SET decision='denied'"));
    await assert.rejects(() => db.exec('DELETE FROM finser_movil_capture.consent_archive_entry'));
    await assert.rejects(() => db.exec('TRUNCATE finser_movil_capture.consent_archive_entry'));
    const forged = structuredClone(rows[0].record);
    forged.archiveRef = ref('E', 'b');
    forged.event.eventRef = ref('E', 'c');
    forged.event.caseRef = ref('', 'd');
    forged.event.consentRef = ref('C', 'e');
    forged.submission.caseRef = forged.event.caseRef;
    forged.submission.consentRef = forged.event.consentRef;
    const { recordDigest: _, ...forgedBody } = forged;
    forged.recordDigest = archiveDigest(forgedBody);
    await assert.rejects(() => db.query(`INSERT INTO finser_movil_capture.consent_archive_entry (archive_ref,source_event_ref,case_ref,consent_ref,scope_ref,ally_id,phase,decision,
    occurred_at,source_received_at,archived_at,submission_digest,record_digest,record)
    VALUES ($1,$2,$3,$4,$5,101,'decision','granted',$6::timestamptz,$7::timestamptz,$8::timestamptz,$9,$10,$11::jsonb)`, [forged.archiveRef, forged.event.eventRef, forged.event.caseRef, forged.event.consentRef, forged.submission.scopeRef, forged.event.occurredAt, forged.submission.source.receivedAt,
        forged.archivedAt, forged.submissionDigest, forged.recordDigest, JSON.stringify(forged)]));
    const secondEvent = { ...historicalEvent, eventRef: ref('E', '8'), decision: 'denied', authorizationDigest: hash('fixture-contradictory-decision') };
    const changedBody = JSON.stringify(secondEvent), contradiction = { ...submission, source: { ...submission.source, body: changedBody, payloadDigest: hash(changedBody) } };
    assert.equal((await open.handle(envelope(contradiction))).status, 'blocked');
    // Candidate revocation issuer is independent. The current native attestation deliberately blocks revocations.
    const revoked = { ...historicalEvent, eventRef: ref('E', '9'), priorEventRef: historicalEvent.eventRef, decision: 'revoked', occurredAt: at(-10_000), authorizationDigest: hash('fixture-separate-withdrawal') };
    const revokedBody = JSON.stringify(revoked);
    const revocation = { ...submission, kind: 'revocation', priorEventRef: historicalEvent.eventRef,
        source: { ...submission.source, body: revokedBody, payloadDigest: hash(revokedBody), signature: hash('fixture-revocation-source-signature'), signedAt: at(-9_000), receivedAt: at(-8_000) } };
    const revPayload = { purpose: 'fixture-authenticated-revocation', submissionDigest: archiveDigest(revocation), eventRef: revoked.eventRef };
    const revProof = { payload: revPayload, signature: sign(null, Buffer.from(canonical(revPayload)), revocationKeys.privateKey).toString('base64url') };
    assert.equal((await open.handle(envelope(revocation, revProof))).status, 'blocked');
    const revokeAuthority = { ...authority, async verifyOriginal(input, event, proof) {
            if (!('kind' in input) || event.decision !== 'revoked' || !proof || typeof proof !== 'object' || !('payload' in proof) || !('signature' in proof) || typeof proof.signature !== 'string' ||
                archiveDigest(proof.payload) !== archiveDigest(revPayload) || archiveDigest(input) !== revPayload.submissionDigest || !verify(null, Buffer.from(canonical(proof.payload)), revocationKeys.publicKey, Buffer.from(proof.signature, 'base64url')))
                return null;
            return { source: 'fixture', submissionDigest: archiveDigest(input), verificationDigest: archiveDigest(proof), eventRef: event.eventRef,
                originalSignatureVerified: true, nativeReceiptVerified: true, verifiedAt: now.toISOString() };
        } };
    const revoke = handler(store, { authority: revokeAuthority });
    assert.equal((await revoke.handle(envelope(revocation, revProof))).status, 'registered');
    assert.equal((await revoke.handle(envelope(revocation, revProof))).status, 'duplicate');
    assert.equal((await reader.read(scope.allyId, submission.caseRef, submission.consentRef))?.decision, 'revoked');
    await db.exec('SET ROLE finser_movil_consent_archive_writer');
    await db.exec("SELECT set_config('finser_movil_capture.ally_id','101',false)");
    const final = (await db.query('SELECT record FROM finser_movil_capture.consent_archive_entry ORDER BY occurred_at')).rows;
    assert.equal(final.length, 2);
    assert.deepEqual(final[0].record, rows[0].record);
    assert.ok(final.every(row => validArchiveRecordDigest(row.record)));
});

const fixtureCa=await readFile(new URL('../scripts/movil-ai-mfin/tls-ca-root-fixture.pem',import.meta.url),'utf8');
const fixturePin=new X509Certificate(fixtureCa).fingerprint256.replaceAll(':','').toLowerCase();
const fixtureFingerprint=hash('fixture-operator-registered-key');
function archiveEnvironment(overrides={}){
    return {FINSER_MFIN_CONSENT_ARCHIVE_ENABLED:'true',FINSER_MFIN_PUBLIC_ORIGIN:'https://finser.fixture.invalid',
        FINSER_MFIN_ARCHIVE_CASE_REF:submission.caseRef,FINSER_MFIN_ARCHIVE_SCOPE_REF:submission.scopeRef,FINSER_MFIN_ARCHIVE_ACTOR_REF:submission.actorRef,
        FINSER_MFIN_ARCHIVE_REFERRAL_REF:submission.referralRef,FINSER_MFIN_ARCHIVE_OPERATOR_KEY_ID:'fixture-operator',FINSER_MFIN_ARCHIVE_OPERATOR_FINGERPRINT:fixtureFingerprint,
        FINSER_MFIN_ARCHIVE_TRANSPORT_KEY_ID:transportKey.id,FINSER_MFIN_ARCHIVE_TRANSPORT_KEY:transportKey.secret.toString('base64url'),
        FINSER_MFIN_ARCHIVE_ORIGIN_ISSUER_KEY_ID:'fixture-origin',FINSER_MFIN_ARCHIVE_ORIGIN_PUBLIC_KEY_PEM:originKeys.publicKey.export({type:'spki',format:'pem'}),
        FINSER_MFIN_PG_CA_PEM:fixtureCa,FINSER_MFIN_EXPECTED_PG_CA_SHA256:fixturePin,
        FINSER_MFIN_RUNTIME_LOGIN_ROLE:'finser_mfin_runtime_login',FINSER_MFIN_RUNTIME_DATABASE_URL:`postgresql://finser_mfin_runtime_login:${'a'.repeat(43)}@pg.fixture.invalid/railway`,
        FINSER_MFIN_ARCHIVE_WRITER_LOGIN_ROLE:'finser_movil_consent_archive_writer_login',FINSER_MFIN_ARCHIVE_WRITER_DATABASE_URL:`postgresql://finser_movil_consent_archive_writer_login:${'b'.repeat(43)}@pg.fixture.invalid/railway`,
        ...overrides};
}

test('archive runtime configuration is independently gated, requires separate keys and exact pinned CA and credentials',()=>{
    assert.ok(parseArchiveInstitutionConfiguration(archiveEnvironment(),'fixture',now));
    for(const bad of [
        {FINSER_MFIN_CONSENT_ARCHIVE_ENABLED:'false'},
        {FINSER_MFIN_EXPECTED_PG_CA_SHA256:'f'.repeat(64)},
        {FINSER_MFIN_PG_CA_PEM:''},
        {FINSER_MFIN_ARCHIVE_WRITER_DATABASE_URL:`postgresql://finser_movil_consent_archive_writer_login:${'a'.repeat(43)}@pg.fixture.invalid/railway`},
        {FINSER_MFIN_ARCHIVE_WRITER_LOGIN_ROLE:'finser_mfin_runtime_login'},
        {FINSER_MFIN_ARCHIVE_WRITER_DATABASE_URL:`postgresql://finser_movil_consent_archive_writer_login:${'b'.repeat(43)}@elsewhere.fixture.invalid/railway`},
        {FINSER_MFIN_ARCHIVE_WRITER_DATABASE_URL:`postgresql://finser_movil_consent_archive_writer_login:${'b'.repeat(43)}@pg.fixture.invalid/railway?sslmode=disable`},
        {FINSER_MFIN_ARCHIVE_ORIGIN_PUBLIC_KEY_PEM:originKeys.privateKey.export({type:'pkcs8',format:'pem'})},
        {FINSER_MFIN_CHANNEL_KEYS_JSON:JSON.stringify({fixture:{id:transportKey.id,secret:'other-fixture'}})},
        {FINSER_MFIN_ARCHIVE_SCOPE_REF:'invalid'},
    ])assert.equal(parseArchiveInstitutionConfiguration(archiveEnvironment(bad),'fixture',now),null);
    let created=0;
    const disabled=createArchiveInstitutionPost(archiveEnvironment({FINSER_MFIN_CONSENT_ARCHIVE_ENABLED:'false'}),{mode:'fixture',now:()=>now,poolFactory(){created++;throw Error('Must remain cold');}});
    assert.equal(created,0);
    return disabled(new Request('https://fixture.invalid'+archiveEndpoint.path,{method:'POST',body:'{}'})).then(response=>{assert.equal(response.status,503);assert.equal(created,0);});
});

test('archive server composes authenticated official case reader and distinct verified archive writer, then replays exact receipt',async t=>{
    const db=new PGlite();t.after(()=>db.close());
    await db.exec(await readFile(new URL('../scripts/movil-ai-mfin/consent-archive-schema.sql',import.meta.url),'utf8'));
    let readerConnections=0,writerConnections=0,readerChecks=0,writerChecks=0,forceWriterFailure=false,readerEncrypted=true;
    const observed=[],diagnostic=createArchiveDiagnostic(message=>observed.push(JSON.parse(message)));
    const answer=row=>({rows:[row],rowCount:1});
    const factory=config=>{
        assert.equal(config.ssl.rejectUnauthorized,true);assert.equal(new X509Certificate(config.ssl.ca).fingerprint256.replaceAll(':','').toLowerCase(),fixturePin);
        const reader=config.application_name==='finser_movil_capture_runtime';
        if(reader)assert.match(config.connectionString,/^postgresql:\/\/finser_mfin_runtime_login:/);
        else{assert.equal(config.application_name,'finser_movil_consent_archive_writer');assert.match(config.connectionString,/^postgresql:\/\/finser_movil_consent_archive_writer_login:/);}
        return {async connect(){
            if(reader)readerConnections++;else writerConnections++;
            let readerRole='finser_mfin_runtime_login';
            return {async query(sql,parameters=[]){
                if(reader){
                    if(sql==='RESET ROLE'){readerRole='finser_mfin_runtime_login';return {rows:[],rowCount:0};}
                    if(sql==='SET ROLE finser_movil_capture_runtime'){readerRole='finser_movil_capture_runtime';return {rows:[],rowCount:0};}
                    if(sql.includes('pg_stat_ssl')){
                        readerChecks++;assert.equal(readerRole,'finser_mfin_runtime_login');
                        return answer({encrypted:readerRole==='finser_mfin_runtime_login'?readerEncrypted:null,effective:readerRole,login:'finser_mfin_runtime_login'});
                    }
                    if(sql.includes('AS other_role'))return answer({login:'finser_mfin_runtime_login',limited:true,allowed:true,other_role:false});
                    if(sql.includes('principal_installed'))return answer({role:'finser_movil_capture_runtime',limited:true,case_rls:true,assessment_rls:true,draft_rls:true,receipt_rls:true,preexisting_rls:true,principal_installed:true});
                    if(sql.includes('archiveWriter'))return answer({role:readerRole,login:'finser_mfin_runtime_login',archiveWriter:false});
                    assert.match(sql,/current_institutional_principal/);assert.deepEqual(parameters,[submission.actorRef,'fixture-operator',submission.caseRef,now.toISOString()]);
                    return answer({value:{actorRef:submission.actorRef,fingerprint:fixtureFingerprint,scope,validUntil:at(120_000)}});
                }
                if(sql.includes('pg_stat_ssl')){writerChecks++;return answer({login:'finser_movil_consent_archive_writer_login',limited:true,encrypted:true,member:true,sole:true});}
                if(forceWriterFailure&&sql.includes('SELECT record FROM finser_movil_capture.consent_archive_entry'))throw Object.assign(Error('fixture secret from database'),{code:'42501'});
                const result=await db.query(sql,[...parameters]);return {rows:result.rows,rowCount:result.affectedRows??null};
            },release(){}};
        }};
    };
    const post=createArchiveInstitutionPost(archiveEnvironment(),{mode:'fixture',poolFactory:factory,now:()=>now,diagnostic});
    const send=async(input=submission)=>{const signed=envelope(input);const response=await post(new Request('https://fixture.invalid'+archiveEndpoint.path,{method:'POST',headers:signed.headers,body:Buffer.from(signed.body)}));return {http:response.status,payload:await response.json()};};
    const first=await send();assert.equal(first.http,200);assert.equal(first.payload.status,'registered');
    const replay=await send();assert.deepEqual(replay,{http:200,payload:{status:'duplicate',archiveRef:first.payload.archiveRef}});
    assert.equal(readerConnections,2);assert.equal(writerConnections,2);assert.equal(readerChecks,2);assert.equal(writerChecks,2);
    const foreign=await send({...submission,actorRef:ref('O','a')});assert.equal(foreign.http,403);assert.equal(writerConnections,2);
    assert.ok(observed.some(entry=>entry.stage==='transport-authenticated')&&observed.some(entry=>entry.stage==='principal-verified')&&observed.some(entry=>entry.stage==='store-registered')&&observed.some(entry=>entry.stage==='store-duplicate'));
    assert.ok(observed.some(entry=>entry.stage==='case-pins-rejected'));
    readerEncrypted=false;
    const insecure=await send();assert.equal(insecure.http,403);assert.equal(writerConnections,2);
    assert.ok(observed.some(entry=>entry.stage==='reader-tls-rejected'));
    readerEncrypted=true;
    forceWriterFailure=true;
    const failed=await send();assert.equal(failed.http,403);
    assert.ok(observed.some(entry=>entry.stage==='store-transaction-error'&&entry.sqlState==='42501'));
    assert.ok(!JSON.stringify(observed).includes('fixture secret'));
    assert.ok(!JSON.stringify(observed).includes(submission.caseRef));
    await db.exec('SET ROLE finser_movil_consent_archive_writer');await db.exec("SELECT set_config('finser_movil_capture.ally_id','101',false)");
    const {rows}=await db.query('SELECT archive_ref,record FROM finser_movil_capture.consent_archive_entry');
    assert.equal(rows.length,1);assert.equal(rows[0].archive_ref,first.payload.archiveRef);assert.equal(rows[0].record.holderBinding,null);assert.equal(validArchiveRecordDigest(rows[0].record),true);
});

test('anonymous diagnostic requests stay silent and an invalid signed origin never opens the case or writer',async()=>{
    const seen=[],diagnostic=createArchiveDiagnostic(message=>seen.push(JSON.parse(message))),{rows,store}=collectingStore();
    let caseLookups=0;
    const strict=handler(store,{diagnostic,authority:{...authority,async verifyCase(...args){caseLookups++;return authority.verifyCase(...args)}}});
    const post=createConsentArchivePost({enabled:true,handler:strict,diagnostic});
    const anonymous=await post(new Request('https://fixture.invalid'+archiveEndpoint.path,{method:'POST',body:'{}'}));
    assert.equal(anonymous.status,403);assert.equal(seen.length,0);
    const signed=envelope(submission,{...attestation(),signature:'A'.repeat(86)});
    assert.equal((await post(new Request('https://fixture.invalid'+archiveEndpoint.path,{method:'POST',headers:signed.headers,body:Buffer.from(signed.body)}))).status,403);
    assert.equal(caseLookups,0);assert.equal(rows.length,0);
    assert.deepEqual(seen.map(entry=>entry.stage),['transport-authenticated','origin-rejected']);
    assert.ok(!JSON.stringify(seen).includes(submission.caseRef));
});
