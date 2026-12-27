import assert from 'node:assert/strict';
import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {holderInstalledSchemaCommit,installOrVerifyHolderIntake,verifyHolderIntakeRelease} from './install-holder-data-intake.mjs';
import {installConsentArchiveSchema,readArchiveLoginPlan,verifyInstalledConsentArchive} from './install-consent-archive-schema.mjs';
import {createScramVerifier} from './provision-database-logins.mjs';

const ref=(kind,c)=>`MFIN-${kind?kind+'-':''}${c.repeat(32)}`;
const commit=holderInstalledSchemaCommit,correctiveCommit='9'.repeat(40),archiveCommit='5d5bb53211d9e61fb775e3912bb5195049796112';
const approved={caseRef:ref('','1'),scopeRef:ref('V','2'),actorRef:ref('O','3'),referralRef:`PILOT-FINANCE-REF-AUTO-TURN-${'4'.repeat(32)}`,
  operatorKeyId:'fixture-principal',operatorFingerprint:'f'.repeat(64),consentRef:ref('C','5'),eventRef:ref('E','6')};
const scope={role:'seller',allyId:10,sedeId:11,userId:12,sellerId:13};
const owner='postgresql://owner:fixture@postgres.railway.internal/railway';
const archiveEnv={FINSER_MFIN_CONSENT_ARCHIVE_SCHEMA_INSTALL_ENABLED:'true',FINSER_MFIN_CONSENT_ARCHIVE_ENABLED:'false',FINSER_MFIN_PREINQUIRY_CONSENT_ENABLED:'false',
  FINSER_MFIN_ARCHIVE_WRITER_LOGIN_ROLE:'finser_movil_consent_archive_writer_login',FINSER_MFIN_ARCHIVE_WRITER_DATABASE_URL:`postgresql://finser_movil_consent_archive_writer_login:${'q'.repeat(43)}@postgres.railway.internal/railway`};
const env={RAILWAY_GIT_COMMIT_SHA:commit,RAILWAY_PROJECT_ID:'553ba125-2eaa-426a-9dba-f410db05d70c',RAILWAY_ENVIRONMENT_ID:'80287179-736d-4d4e-85c1-69630c0ee732',RAILWAY_SERVICE_ID:'1c3af6e8-656e-4746-b097-9f046de1303e',
  FINSER_MFIN_HOLDER_DATA_INSTALL_COMMIT:commit,FINSER_MFIN_HOLDER_DATA_INTAKE_ENABLED:'false',FINSER_MFIN_CONSENT_ARCHIVE_ENABLED:'true',FINSER_MFIN_PUBLIC_ORIGIN:'https://finserpay.com',
  FINSER_MFIN_ARCHIVE_CASE_REF:approved.caseRef,FINSER_MFIN_ARCHIVE_SCOPE_REF:approved.scopeRef,FINSER_MFIN_ARCHIVE_ACTOR_REF:approved.actorRef,FINSER_MFIN_ARCHIVE_REFERRAL_REF:approved.referralRef,
  FINSER_MFIN_ARCHIVE_OPERATOR_KEY_ID:approved.operatorKeyId,FINSER_MFIN_ARCHIVE_OPERATOR_FINGERPRINT:approved.operatorFingerprint,FINSER_MFIN_ARCHIVE_EXPECTED_CONSENT_REF:approved.consentRef,
  FINSER_MFIN_ARCHIVE_EXPECTED_EVENT_REF:approved.eventRef};
const channels=['movil-holder-data-invite-to-finser','finser-holder-data-invite-receipt-to-movil','movil-holder-data-status-to-finser','finser-holder-data-status-to-movil'];
const activation={...env,RAILWAY_GIT_COMMIT_SHA:correctiveCommit,FINSER_MFIN_HOLDER_DATA_INSTALL_COMMIT:'',FINSER_MFIN_HOLDER_DATA_ACTIVATE_COMMIT:correctiveCommit,FINSER_MFIN_HOLDER_DATA_INTAKE_ENABLED:'true',
  FINSER_MFIN_HOLDER_DATA_KEYS_JSON:JSON.stringify(Object.fromEntries(channels.map((c,i)=>[c,{id:`fixture-${i}`,secret:Buffer.alloc(32,i+1).toString('base64url')}]))),
  FINSER_MFIN_HOLDER_DATA_TOKEN_KEY:Buffer.alloc(32,7).toString('base64url'),FINSER_MFIN_HOLDER_DATA_ENCRYPTION_KEY:Buffer.alloc(32,8).toString('base64url'),FINSER_MFIN_HOLDER_DATA_ENCRYPTION_KEY_ID:'fixture-encryption'};

test('install and record-only activation pins are mutually exclusive and broad financial gates fail closed',()=>{
  assert.equal(verifyHolderIntakeRelease(env).installing,true);
  assert.equal(verifyHolderIntakeRelease(activation).installing,false);
  assert.equal(verifyHolderIntakeRelease(activation).commit,correctiveCommit);
  assert.equal(verifyHolderIntakeRelease(activation).schemaReleaseCommit,commit);
  assert.equal(verifyHolderIntakeRelease({...activation,FINSER_MFIN_HOLDER_DATA_INTAKE_ENABLED:'false'}).intakeEnabled,false);
  assert.throws(()=>verifyHolderIntakeRelease({...activation,FINSER_MFIN_HOLDER_DATA_ACTIVATE_COMMIT:commit}));
  assert.throws(()=>verifyHolderIntakeRelease({...env,RAILWAY_GIT_COMMIT_SHA:correctiveCommit,FINSER_MFIN_HOLDER_DATA_INSTALL_COMMIT:correctiveCommit}));
  for(const patch of [{FINSER_MFIN_HOLDER_DATA_INSTALL_COMMIT:'8'.repeat(40)},{FINSER_MFIN_HOLDER_DATA_INTAKE_ENABLED:'true'},{FINSER_MFIN_CAPTURE_ENABLED:'true'},
    {FINSER_MOVIL_CONTINUATION_ENABLED:'true'},{FINSER_MFIN_PREINQUIRY_CONSENT_ENABLED:'true'},{FINSER_MFIN_CONSENT_ARCHIVE_ENABLED:'false'},
    {FINSER_MFIN_HOLDER_DATA_ACTIVATE_COMMIT:commit},{FINSER_MFIN_ARCHIVE_EXPECTED_CONSENT_REF:'different'}])assert.throws(()=>verifyHolderIntakeRelease({...env,...patch}));
  assert.throws(()=>verifyHolderIntakeRelease({...activation,FINSER_MFIN_HOLDER_DATA_ENCRYPTION_KEY:activation.FINSER_MFIN_HOLDER_DATA_TOKEN_KEY}));
});

test('holder intake installs only on the existing exact archive and leaves prior archive privileges intact',async t=>{
  const db=new PGlite();t.after(()=>db.close());
  await db.exec(`CREATE SCHEMA finser_movil_capture;
    CREATE TABLE finser_movil_capture.install_manifest(id int PRIMARY KEY,manifest_sha256 text);
    CREATE TABLE finser_movil_capture.reuse_consent_install_manifest(id int PRIMARY KEY,manifest_sha256 text);
    INSERT INTO finser_movil_capture.install_manifest VALUES (1,'a8ea59bd2e78a39b4999d47f5b5ae10c70d33bbca97877c68cbfdd33389383b9');
    INSERT INTO finser_movil_capture.reuse_consent_install_manifest VALUES (1,'0b9eb9d77b4472aec7757ebb4c16bde6cc8d30304931b89dbe92037fe8b31be2');
    CREATE FUNCTION finser_movil_capture.current_institutional_principal(text,text,text,timestamptz) RETURNS jsonb STABLE LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
      SELECT CASE WHEN $1='${approved.actorRef}' AND $2='fixture-principal' AND $3='${approved.caseRef}' THEN '${JSON.stringify({actorRef:approved.actorRef,scope,fingerprint:approved.operatorFingerprint})}'::jsonb ELSE NULL END $$;
    REVOKE ALL ON FUNCTION finser_movil_capture.current_institutional_principal(text,text,text,timestamptz) FROM PUBLIC;
    CREATE TABLE public."DataCreditoAssessment"(id int PRIMARY KEY); INSERT INTO public."DataCreditoAssessment" VALUES(456);`);
  const plan=readArchiveLoginPlan(archiveEnv,owner);
  await db.transaction(tx=>installConsentArchiveSchema(tx,archiveCommit,plan));
  const phase={...verifyHolderIntakeRelease(env),verifier:createScramVerifier(Buffer.alloc(32,42).toString('base64url'))};
  await assert.rejects(db.transaction(tx=>installOrVerifyHolderIntake(tx,phase)));
  const record={schemaVersion:1,purpose:'continue-existing-financing',event:{consentVersion:'reuse-finser-v1',actDigest:'e47283dc2cc237451c6aa4dc6f38a3c5881d64aacf6cc55c13272664e9128128'},submission:{actorRef:approved.actorRef,referralRef:approved.referralRef},scope,holderBinding:null};
  await db.exec('ALTER TABLE finser_movil_capture.consent_archive_entry DISABLE TRIGGER USER');
  await db.query(`INSERT INTO finser_movil_capture.consent_archive_entry(archive_ref,source_event_ref,case_ref,consent_ref,scope_ref,ally_id,phase,decision,occurred_at,source_received_at,archived_at,submission_digest,record_digest,record)
    VALUES($1,$2,$3,$4,$5,$6,'decision','granted',clock_timestamp(),clock_timestamp(),clock_timestamp(),$7,$8,$9::jsonb)`,[ref('E','7'),approved.eventRef,approved.caseRef,approved.consentRef,approved.scopeRef,scope.allyId,'a'.repeat(64),'b'.repeat(64),JSON.stringify(record)]);
  await db.exec('ALTER TABLE finser_movil_capture.consent_archive_entry ENABLE TRIGGER USER');
  const installed=await db.transaction(tx=>installOrVerifyHolderIntake(tx,phase));
  assert.equal(installed.installed,true);assert.equal(installed.archiveCount,1);assert.equal(installed.invitations,0);assert.equal(installed.submissions,0);
  assert.equal((await verifyInstalledConsentArchive(db,approved)).archiveCount,1);
  await db.exec('BEGIN READ ONLY');try{const ready=await installOrVerifyHolderIntake(db,verifyHolderIntakeRelease(activation));assert.equal(ready.installed,false);assert.equal(ready.manifest,installed.manifest);}finally{await db.exec('ROLLBACK')}
  await db.exec('BEGIN READ ONLY');try{const ready=await installOrVerifyHolderIntake(db,verifyHolderIntakeRelease({...activation,FINSER_MFIN_HOLDER_DATA_INTAKE_ENABLED:'false'}));assert.equal(ready.installed,false);assert.equal(ready.manifest,installed.manifest);}finally{await db.exec('ROLLBACK')}
  assert.deepEqual((await db.query('SELECT release_commit FROM finser_movil_capture.holder_intake_install_manifest')).rows,[{release_commit:commit}]);
  await assert.rejects(db.transaction(tx=>installOrVerifyHolderIntake(tx,{...verifyHolderIntakeRelease(activation),schemaReleaseCommit:correctiveCommit})));
  assert.deepEqual((await db.query('SELECT id FROM public."DataCreditoAssessment"')).rows,[{id:456}]);
});
