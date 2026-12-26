import assert from 'node:assert/strict';
import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {X509Certificate} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {archiveLogin,installConsentArchiveSchema,readArchiveLoginPlan,verifyArchiveWriterTls} from './install-consent-archive-schema.mjs';
import {verifySchemaInstallEnvironment} from './install-schema.mjs';

const commit='f'.repeat(40),owner='postgresql://test_owner:owner-only@fixture.railway.internal:5432/fixture';
const env={FINSER_MFIN_SCHEMA_INSTALL_COMMIT:commit,RAILWAY_GIT_COMMIT_SHA:commit,
  RAILWAY_PROJECT_ID:'553ba125-2eaa-426a-9dba-f410db05d70c',RAILWAY_ENVIRONMENT_ID:'80287179-736d-4d4e-85c1-69630c0ee732',RAILWAY_SERVICE_ID:'1c3af6e8-656e-4746-b097-9f046de1303e',
  FINSER_MFIN_CONSENT_ARCHIVE_SCHEMA_INSTALL_ENABLED:'true',FINSER_MFIN_CONSENT_ARCHIVE_ENABLED:'false',FINSER_MFIN_PREINQUIRY_CONSENT_ENABLED:'false',
  FINSER_MFIN_ARCHIVE_WRITER_LOGIN_ROLE:archiveLogin,FINSER_MFIN_ARCHIVE_WRITER_DATABASE_URL:`postgresql://${archiveLogin}:${'a'.repeat(43)}@fixture.railway.internal:5432/fixture`};
const fixture=`CREATE SCHEMA finser_movil_capture;
CREATE TABLE finser_movil_capture.install_manifest(id int PRIMARY KEY,manifest_sha256 text);
CREATE TABLE finser_movil_capture.reuse_consent_install_manifest(id int PRIMARY KEY,manifest_sha256 text);
INSERT INTO finser_movil_capture.install_manifest VALUES (1,'a8ea59bd2e78a39b4999d47f5b5ae10c70d33bbca97877c68cbfdd33389383b9');
INSERT INTO finser_movil_capture.reuse_consent_install_manifest VALUES (1,'0b9eb9d77b4472aec7757ebb4c16bde6cc8d30304931b89dbe92037fe8b31be2');
CREATE TABLE finser_movil_capture.institutional_principal(id integer PRIMARY KEY);
INSERT INTO finser_movil_capture.institutional_principal VALUES (123);
CREATE TABLE public."DataCreditoAssessment"(id integer PRIMARY KEY);
INSERT INTO public."DataCreditoAssessment" VALUES (456);`;

test('archive install is pinned to the exact release, gates off and independent single login',()=>{
  assert.equal(verifySchemaInstallEnvironment(env),commit);
  const plan=readArchiveLoginPlan(env,owner);
  assert.equal(plan.login,archiveLogin);assert.equal(plan.group,'finser_movil_consent_archive_writer');assert.match(plan.verifier,/^SCRAM-SHA-256\$4096:/);
  for(const patch of [{FINSER_MFIN_CONSENT_ARCHIVE_ENABLED:'true'},{FINSER_MFIN_PREINQUIRY_CONSENT_ENABLED:'true'},{FINSER_MFIN_REUSE_SCHEMA_INSTALL_ENABLED:'true'},{FINSER_MFIN_ROLE_BOOTSTRAP_ENABLED:'true'},
    {FINSER_MFIN_SCHEMA_REGISTER_PRINCIPAL_ENABLED:'true'},{FINSER_MFIN_PREINQUIRY_CONSENT_ENABLED:undefined},{RAILWAY_GIT_COMMIT_SHA:'c'.repeat(40)}])assert.throws(()=>verifySchemaInstallEnvironment({...env,...patch}));
  assert.throws(()=>readArchiveLoginPlan({...env,FINSER_MFIN_ARCHIVE_WRITER_LOGIN_ROLE:'another'},owner));
  assert.throws(()=>readArchiveLoginPlan({...env,FINSER_MFIN_ARCHIVE_WRITER_DATABASE_URL:env.FINSER_MFIN_ARCHIVE_WRITER_DATABASE_URL.replace('fixture.railway.internal','other.railway.internal')},owner));
  assert.throws(()=>readArchiveLoginPlan({...env,FINSER_MFIN_RUNTIME_DATABASE_URL:env.FINSER_MFIN_ARCHIVE_WRITER_DATABASE_URL},owner));
});

test('additive consent archives and segregated login install exactly once with existing financial records unchanged',async t=>{
  const db=new PGlite();t.after(()=>db.close());await db.exec(fixture);
  const plan=readArchiveLoginPlan(env,owner),run=()=>db.transaction(tx=>installConsentArchiveSchema(tx,commit,plan));
  const result=await run();assert.equal(result.installed,true);assert.equal(result.archiveLoginCreated,true);
  const repeated=await run();assert.deepEqual(repeated,{...result,installed:false,archiveLoginCreated:false});
  assert.deepEqual((await db.query('SELECT id FROM finser_movil_capture.institutional_principal')).rows,[{id:123}]);
  assert.deepEqual((await db.query('SELECT id FROM public."DataCreditoAssessment"')).rows,[{id:456}]);
  const roles=(await db.query(`SELECT rolname,rolcanlogin FROM pg_roles WHERE rolname=ANY($1::text[]) ORDER BY rolname`,[['finser_mfin_preinquiry_writer','finser_mfin_preinquiry_dispatcher','finser_movil_consent_archive_writer','finser_movil_consent_archive_reader',archiveLogin]])).rows;
  assert.equal(roles.filter(role=>role.rolcanlogin).length,1);assert.equal(roles.find(role=>role.rolcanlogin)?.rolname,archiveLogin);
  await db.exec('GRANT UPDATE ON finser_movil_capture.consent_archive_entry TO finser_movil_consent_archive_writer');
  await assert.rejects(run());
});

test('unknown base manifest and partial archive installation fail closed with no new schema or login',async t=>{
  const db=new PGlite();t.after(()=>db.close());await db.exec(fixture);
  const plan=readArchiveLoginPlan(env,owner),run=()=>db.transaction(tx=>installConsentArchiveSchema(tx,commit,plan));
  await db.exec("UPDATE finser_movil_capture.reuse_consent_install_manifest SET manifest_sha256='unexpected'");
  await assert.rejects(run());
  assert.deepEqual((await db.query("SELECT to_regnamespace('finser_preinquiry') IS NULL AS missing")).rows,[{missing:true}]);
  assert.deepEqual((await db.query('SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=$1) AS present',[archiveLogin])).rows,[{present:false}]);
  await db.exec("UPDATE finser_movil_capture.reuse_consent_install_manifest SET manifest_sha256='0b9eb9d77b4472aec7757ebb4c16bde6cc8d30304931b89dbe92037fe8b31be2';CREATE SCHEMA finser_preinquiry");
  await assert.rejects(run());
  assert.deepEqual((await db.query("SELECT to_regclass('finser_movil_capture.consent_archive_entry') IS NULL AS missing")).rows,[{missing:true}]);
});

test('post-commit archive login authenticates through the pinned TLS leaf and assumes only its dedicated writer group',async()=>{
  const root=await readFile(new URL('tls-ca-root-fixture.pem',import.meta.url),'utf8');
  const leaf=new X509Certificate(await readFile(new URL('tls-ca-leaf-fixture.pem',import.meta.url),'utf8'));
  const target='postgres.railway.internal';
  const args={env:{...env,FINSER_MFIN_ARCHIVE_WRITER_DATABASE_URL:env.FINSER_MFIN_ARCHIVE_WRITER_DATABASE_URL.replace('fixture.railway.internal',target)},
    ownerUrl:owner.replace('fixture.railway.internal',target),tls:{encrypted:true,hostnameVerified:true,caPem:root,leafFingerprint:leaf.fingerprint256}};
  let resultRole='',closed=0;
  const fake=(config,scenario)=>({
    connect:async()=>{
      assert.equal(config.ssl.rejectUnauthorized,true);assert.equal(config.ssl.ca,root);assert.equal(config.user,archiveLogin);assert.equal('connectionString' in config,false);
      if(scenario==='missing-peer')return;
      const error=config.ssl.checkServerIdentity(scenario==='wrong-host'?'other.railway.internal':target,scenario==='wrong-leaf'?{...leaf.toLegacyObject(),raw:Buffer.from('synthetic invalid')} : leaf.toLegacyObject());
      if(error)throw error;
    },
    query:async sql=>{
      if(sql.startsWith('SET ROLE')){resultRole=sql;return {rows:[]};}
      if(sql.includes('pg_stat_ssl'))return {rows:[{login:archiveLogin,effective:archiveLogin,database:'fixture',encrypted:scenario!=='unencrypted'}]};
      assert.equal(resultRole,'SET ROLE "finser_movil_consent_archive_writer"');return {rows:[{effective:scenario==='wrong-role'?'other':'finser_movil_consent_archive_writer',login:archiveLogin,access:true,immutable:true}]};
    },
    end:async()=>{closed++;},
  });
  assert.deepEqual(await verifyArchiveWriterTls({...args,createClient:config=>fake(config,'ok')}),{verified:true,encrypted:true,roleVerified:true});
  for(const scenario of ['missing-peer','wrong-host','wrong-leaf','unencrypted','wrong-role'])await assert.rejects(verifyArchiveWriterTls({...args,createClient:config=>fake(config,scenario)}));
  assert.equal(closed,6);
});
