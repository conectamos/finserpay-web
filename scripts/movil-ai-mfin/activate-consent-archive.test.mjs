import assert from 'node:assert/strict';
import {test} from 'node:test';
import {generateKeyPairSync,X509Certificate} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {activateConsentArchiveFromRailway,verifyConsentArchiveActivationEnvironment,verifyArchiveRuntimeTls} from './activate-consent-archive.mjs';
import {archiveLogin,installConsentArchiveSchema,readArchiveLoginPlan,verifyInstalledConsentArchive} from './install-consent-archive-schema.mjs';

const commit='9'.repeat(40),installCommit='5d5bb53211d9e61fb775e3912bb5195049796112',host='postgres.railway.internal',owner=`postgresql://owner:fixture@${host}/railway`;
const ref=(kind,digit)=>`MFIN-${kind?kind+'-':''}${digit.repeat(32)}`;
const actorRef=ref('O','3'),scope={role:'seller',allyId:10,sedeId:11,userId:12,sellerId:13};
const rootPem=await readFile(new URL('tls-ca-root-fixture.pem',import.meta.url),'utf8'),leafPem=await readFile(new URL('tls-ca-leaf-fixture.pem',import.meta.url),'utf8');
const root=new X509Certificate(rootPem),leaf=new X509Certificate(leafPem),keys=generateKeyPairSync('ed25519');
const env={FINSER_MFIN_CONSENT_ARCHIVE_ACTIVATE_COMMIT:commit,RAILWAY_GIT_COMMIT_SHA:commit,
  RAILWAY_PROJECT_ID:'553ba125-2eaa-426a-9dba-f410db05d70c',RAILWAY_ENVIRONMENT_ID:'80287179-736d-4d4e-85c1-69630c0ee732',RAILWAY_SERVICE_ID:'1c3af6e8-656e-4746-b097-9f046de1303e',
  FINSER_MFIN_CONSENT_ARCHIVE_ENABLED:'true',FINSER_MFIN_CONSENT_ARCHIVE_SCHEMA_INSTALL_ENABLED:'false',FINSER_MFIN_PREINQUIRY_CONSENT_ENABLED:'false',
  FINSER_CLAIMS_ONLY_PREDEPLOY_COMMIT:'a'.repeat(40),FINSER_AUCO_ADMIN_REVIEW_PREDEPLOY_COMMIT:'b'.repeat(40),FINSER_PERCENTAGE_AUTHORIZATION_PREDEPLOY_COMMIT:'c'.repeat(40),FINSER_AUCO_CONTACT_PREDEPLOY_COMMIT:'d'.repeat(40),FINSER_EARLY_REQUERY_PREDEPLOY_COMMIT:'e2367aa4a73669339538b9bff38c9115738452f5',
  FINSER_MFIN_ARCHIVE_CASE_REF:ref('','1'),FINSER_MFIN_ARCHIVE_SCOPE_REF:ref('V','2'),FINSER_MFIN_ARCHIVE_ACTOR_REF:actorRef,FINSER_MFIN_ARCHIVE_REFERRAL_REF:`PILOT-FINANCE-REF-AUTO-TURN-${'4'.repeat(32)}`,
  FINSER_MFIN_ARCHIVE_EXPECTED_CONSENT_REF:ref('C','5'),FINSER_MFIN_ARCHIVE_EXPECTED_EVENT_REF:ref('E','6'),FINSER_MFIN_ARCHIVE_OPERATOR_KEY_ID:'fixture-principal',FINSER_MFIN_ARCHIVE_OPERATOR_FINGERPRINT:'f'.repeat(64),
  FINSER_MFIN_PUBLIC_ORIGIN:'https://finserpay.com',FINSER_MFIN_ARCHIVE_ORIGIN_ISSUER_KEY_ID:'fixture-origin',FINSER_MFIN_ARCHIVE_ORIGIN_PUBLIC_KEY_PEM:keys.publicKey.export({format:'pem',type:'spki'}),
  FINSER_MFIN_ARCHIVE_TRANSPORT_KEY_ID:'fixture-transport',FINSER_MFIN_ARCHIVE_TRANSPORT_KEY:Buffer.alloc(32,9).toString('base64url'),DATABASE_URL:owner,
  FINSER_MFIN_EXPECTED_PG_CA_SHA256:root.fingerprint256,FINSER_MFIN_PG_CA_PEM:rootPem,
  FINSER_MFIN_ARCHIVE_WRITER_LOGIN_ROLE:archiveLogin,FINSER_MFIN_ARCHIVE_WRITER_DATABASE_URL:`postgresql://${archiveLogin}:${'q'.repeat(43)}@${host}/railway`,
  FINSER_MFIN_RUNTIME_LOGIN_ROLE:'finser_mfin_runtime_login',FINSER_MFIN_RUNTIME_DATABASE_URL:`postgresql://finser_mfin_runtime_login:${'r'.repeat(43)}@${host}/railway`};
const {approved}=verifyConsentArchiveActivationEnvironment(env);
const runtimeLogin='finser_mfin_runtime_login',runtimeRole='finser_movil_capture_runtime';
function runtimeRow(sql,scenario='ok'){
  if(sql.includes('r.rolcanlogin'))return {rows:[{login:runtimeLogin,effective:runtimeLogin,database:'railway',limited:true,encrypted:scenario!=='unencrypted',allowed:true,institutional_writer:false,archive_writer:scenario==='archive-membership',sole:true}]};
  if(sql.includes('row_security_active')){assert.ok(!sql.includes('pg_stat_ssl'));return {rows:[{role:scenario==='wrong-role'?'other':runtimeRole,login:runtimeLogin,limited:true,encrypted:null,archive_writer:false,case_rls:true,assessment_rls:true,draft_rls:true,receipt_rls:scenario!=='missing-rls',preexisting_rls:true,principal_installed:true,principal_readable:true}]};}
  if(sql.startsWith('SELECT finser_movil_capture.current_institutional_principal'))return {rows:[{value:scenario==='missing-principal'?null:{actorRef,scope,fingerprint:scenario==='wrong-fingerprint'?'a'.repeat(64):approved.operatorFingerprint,validUntil:new Date(Date.now()+(scenario==='expired'?-10_000:60_000)).toISOString()}}]};
  assert.match(sql,/^(BEGIN READ ONLY|RESET ROLE|SET ROLE finser_movil_capture_runtime|COMMIT|ROLLBACK)$/);return {rows:[]};
}
const fixture=`CREATE SCHEMA finser_movil_capture;
CREATE TABLE finser_movil_capture.install_manifest(id int PRIMARY KEY,manifest_sha256 text);
CREATE TABLE finser_movil_capture.reuse_consent_install_manifest(id int PRIMARY KEY,manifest_sha256 text);
INSERT INTO finser_movil_capture.install_manifest VALUES (1,'a8ea59bd2e78a39b4999d47f5b5ae10c70d33bbca97877c68cbfdd33389383b9');
INSERT INTO finser_movil_capture.reuse_consent_install_manifest VALUES (1,'0b9eb9d77b4472aec7757ebb4c16bde6cc8d30304931b89dbe92037fe8b31be2');
CREATE FUNCTION finser_movil_capture.current_institutional_principal(text,text,text,timestamptz) RETURNS jsonb STABLE LANGUAGE sql AS $$
  SELECT CASE WHEN $1='${actorRef}' AND $2='fixture-principal' AND $3='${approved.caseRef}' THEN '${JSON.stringify({actorRef,scope,fingerprint:approved.operatorFingerprint})}'::jsonb ELSE NULL END $$;
CREATE TABLE public."DataCreditoAssessment"(id int PRIMARY KEY); INSERT INTO public."DataCreditoAssessment" VALUES(456);`;

async function database(t){
  const db=new PGlite();t.after(()=>db.close());await db.exec(fixture);
  const plan=readArchiveLoginPlan({...env,FINSER_MFIN_CONSENT_ARCHIVE_SCHEMA_INSTALL_ENABLED:'true',FINSER_MFIN_CONSENT_ARCHIVE_ENABLED:'false'},owner);
  await db.transaction(tx=>installConsentArchiveSchema(tx,installCommit,plan));
  return db;
}

test('activation is a separate exact-release gate and rejects installation, broad execution and unrelated case configuration',()=>{
  assert.equal(verifyConsentArchiveActivationEnvironment(env).commit,commit);
  for(const patch of [{FINSER_MFIN_CONSENT_ARCHIVE_ACTIVATE_COMMIT:'8'.repeat(40)},{FINSER_MFIN_CONSENT_ARCHIVE_ACTIVATE_COMMIT:undefined},{FINSER_MFIN_SCHEMA_INSTALL_COMMIT:commit},
    {FINSER_MFIN_CONSENT_ARCHIVE_ENABLED:'false'},{FINSER_MFIN_CAPTURE_ENABLED:'true'},{FINSER_MFIN_PREEXISTING_RETURN_ENABLED:'true'},
    {FINSER_MOVIL_CONTINUATION_ENABLED:'true'},{FINSER_MFIN_PREINQUIRY_CONSENT_ENABLED:'true'},{FINSER_MFIN_CONSENT_ARCHIVE_SCHEMA_INSTALL_ENABLED:'true'},
    {FINSER_MFIN_ROLE_BOOTSTRAP_ENABLED:'true'},{FINSER_MFIN_REUSE_SCHEMA_INSTALL_ENABLED:'true'},
    {FINSER_MFIN_ARCHIVE_EXPECTED_EVENT_REF:undefined},{FINSER_MFIN_ARCHIVE_EXPECTED_CONSENT_REF:'invalid'},{FINSER_EARLY_REQUERY_PREDEPLOY_COMMIT:'0'.repeat(40)}])assert.throws(()=>verifyConsentArchiveActivationEnvironment({...env,...patch}));
});

test('activation uses pinned TLS, read-only transaction, verified existing schemas and dedicated login without any write',async t=>{
  const db=await database(t),statements=[];let closed=0;
  const createClient=config=>{
    if(config.connectionString)return {connect:async()=>{},query:async sql=>{assert.match(sql,/pg_read_file/);assert.ok(!sql.includes('ssl_key_file'));return {rows:[{database:'railway',role:'owner',ssl:'on',certificate:leafPem,ca_certificate:rootPem}]};},end:async()=>{closed++}};
    const isOwner=config.user==='owner',isRuntime=config.user===runtimeLogin;
    return {connect:async()=>{const e=config.ssl.checkServerIdentity(host,leaf.toLegacyObject());if(e)throw e},query:async(sql,params=[])=>{
      statements.push(sql);
      if(isRuntime)return runtimeRow(sql);
      if(sql.includes('pg_stat_ssl'))return {rows:[isOwner?{database:'railway',role:'owner',encrypted:true}:{database:'railway',login:archiveLogin,effective:archiveLogin,encrypted:true}]};
      if(!isOwner){if(sql.startsWith('SET ROLE'))return {rows:[]};return {rows:[{login:archiveLogin,effective:'finser_movil_consent_archive_writer',access:true,immutable:true}]};}
      return db.query(sql,params);
    },end:async()=>{closed++}};
  };
  const result=await activateConsentArchiveFromRailway(env,{createClient});
  assert.equal(result.gate,'archive-only');assert.equal(result.archive.archiveCount,0);assert.equal(result.archive.principalVerified,true);assert.equal(result.archiveLoginVerification.roleVerified,true);assert.equal(result.runtimeLoginVerification.principalVerified,true);
  assert.equal(statements.filter(sql=>sql==='BEGIN READ ONLY').length,2);assert.ok(statements.includes('COMMIT'));assert.ok(!statements.some(sql=>/^(CREATE|ALTER|INSERT|UPDATE|DELETE|GRANT|TRUNCATE)\b/i.test(sql.trim())));assert.equal(closed,4);
  assert.deepEqual((await db.query('SELECT id FROM public."DataCreditoAssessment"')).rows,[{id:456}]);
});

test('runtime reader probe reports only sanitized stage, requires pinned peer, scoped role/RLS and precise live principal',async()=>{
  const tls={encrypted:true,hostnameVerified:true,caPem:rootPem,leafFingerprint:leaf.fingerprint256};let closed=0;
  const factory=(config,scenario)=>({
    connect:async()=>{
      assert.equal(config.host,host);assert.equal(config.user,runtimeLogin);assert.equal(config.ssl.ca,rootPem);assert.equal(config.ssl.rejectUnauthorized,true);
      if(scenario==='missing-peer')return;
      const error=config.ssl.checkServerIdentity(scenario==='wrong-peer'?'different.railway.internal':host,leaf.toLegacyObject());if(error)throw Error('private connection detail');
    },query:async(sql,params)=>{if(sql.startsWith('SELECT finser_movil_capture.current_institutional_principal'))assert.deepEqual(params,[approved.actorRef,approved.operatorKeyId,approved.caseRef]);return runtimeRow(sql,scenario)},end:async()=>{closed++},
  });
  const args={env,ownerUrl:owner,tls,approved};
  assert.deepEqual(await verifyArchiveRuntimeTls({...args,createClient:c=>factory(c,'ok')}),{verified:true,encrypted:true,roleVerified:true,rlsVerified:true,principalVerified:true});
  const failures=[['missing-peer','tls-connect'],['wrong-peer','tls-connect'],['unencrypted','login-identity'],['archive-membership','login-identity'],['wrong-role','role-rls'],['missing-rls','role-rls'],['missing-principal','principal'],['wrong-fingerprint','principal'],['expired','principal']];
  for(const [scenario,stage] of failures)await assert.rejects(verifyArchiveRuntimeTls({...args,createClient:c=>factory(c,scenario)}),e=>e.message===`Verificación del lector institucional de archivo no acreditada (${stage}).`);
  await assert.rejects(verifyArchiveRuntimeTls({...args,env:{...env,FINSER_MFIN_RUNTIME_DATABASE_URL:env.FINSER_MFIN_RUNTIME_DATABASE_URL.replace(host,'other.railway.internal')},createClient:()=>{throw Error('unexpected connection')}}),/\(configuration\)/);
  assert.equal(closed,1+failures.length);
});

test('read-only rerun accepts only the pinned granted archive record and rejects every unrelated record or active preinquiry',async t=>{
  const db=await database(t);
  await db.exec('BEGIN READ ONLY');try{assert.equal((await verifyInstalledConsentArchive(db,approved)).archiveCount,0)}finally{await db.exec('ROLLBACK')}
  // Synthetic row supports a rerun fixture only; production insertion remains through the authenticated archive endpoint and triggers.
  const record={schemaVersion:1,purpose:'continue-existing-financing',event:{consentVersion:'reuse-finser-v1',actDigest:'e47283dc2cc237451c6aa4dc6f38a3c5881d64aacf6cc55c13272664e9128128'},submission:{actorRef:approved.actorRef,referralRef:approved.referralRef},scope,holderBinding:null};
  await db.exec('ALTER TABLE finser_movil_capture.consent_archive_entry DISABLE TRIGGER USER');
  await db.query(`INSERT INTO finser_movil_capture.consent_archive_entry(archive_ref,source_event_ref,case_ref,consent_ref,scope_ref,ally_id,phase,decision,occurred_at,source_received_at,archived_at,submission_digest,record_digest,record)
    VALUES($1,$2,$3,$4,$5,$6,'decision','granted',clock_timestamp(),clock_timestamp(),clock_timestamp(),$7,$8,$9::jsonb)`,[ref('E','7'),approved.eventRef,approved.caseRef,approved.consentRef,approved.scopeRef,scope.allyId,'a'.repeat(64),'b'.repeat(64),JSON.stringify(record)]);
  await db.exec('ALTER TABLE finser_movil_capture.consent_archive_entry ENABLE TRIGGER USER');
  await db.exec('BEGIN READ ONLY');try{assert.equal((await verifyInstalledConsentArchive(db,approved)).archiveCount,1)}finally{await db.exec('ROLLBACK')}
  await assert.rejects(verifyInstalledConsentArchive(db,{...approved,eventRef:ref('E','8')}));
  await assert.rejects(verifyInstalledConsentArchive(db,{...approved,consentRef:ref('C','8')}));
  await assert.rejects(verifyInstalledConsentArchive(db,{...approved,caseRef:ref('','8')}));
  await db.exec("UPDATE finser_movil_capture.consent_archive_install_manifest SET release_commit='different'");
  await assert.rejects(verifyInstalledConsentArchive(db,approved));
});
