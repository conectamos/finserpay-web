import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { installMultiFinanceOriginationSchema, prepareMultiFinanceOriginationFromRailway,
  readOriginationStoragePlan,selectsMultiFinanceOriginationRelease, verifyMultiFinanceOriginationRelease } from './install-multi-finance-origination.mjs';
import { buildApprovedOriginationDocuments } from './build-origination-documents.mjs';
import { createScramVerifier } from './provision-database-logins.mjs';

const commit = '7'.repeat(40);
const baseCommit = 'fa3224dcceec9ad71c6fff95f03925842f16c8bd';
const env = {
  RAILWAY_GIT_COMMIT_SHA:commit, RAILWAY_PROJECT_ID:'553ba125-2eaa-426a-9dba-f410db05d70c',
  RAILWAY_ENVIRONMENT_ID:'80287179-736d-4d4e-85c1-69630c0ee732', RAILWAY_SERVICE_ID:'1c3af6e8-656e-4746-b097-9f046de1303e',
  FINSER_MFIN_ORIGINATION_SCHEMA_INSTALL_COMMIT:commit, FINSER_MFIN_ORIGINATION_SCHEMA_INSTALL_ENABLED:'true',
  FINSER_MFIN_ORIGINATION_ENABLED:'false', FINSER_MFIN_ORIGINATION_APPROVED:'false',
  FINSER_MFIN_DELIVERY_STATUS_ENABLED:'true', FINSER_MFIN_DELIVERY_STATUS_RELEASE_COMMIT:baseCommit,
};
const rootPem = await readFile(new URL('./tls-ca-root-fixture.pem',import.meta.url),'utf8');
const leafPem = await readFile(new URL('./tls-ca-leaf-fixture.pem',import.meta.url),'utf8');
const root = new X509Certificate(rootPem);
const leaf = new X509Certificate(leafPem);
const hostname = 'postgres.railway.internal';
const tlsEnv = {...env,DATABASE_URL:`postgresql://owner:fixture@${hostname}/railway?sslmode=disable`,
  FINSER_MFIN_EXPECTED_PG_CA_SHA256:root.fingerprint256,FINSER_MFIN_PG_CA_PEM:rootPem};
const documents=buildApprovedOriginationDocuments();
const storagePassword=Buffer.alloc(32,42).toString('base64url');
const storageEnv={...tlsEnv,FINSER_MFIN_ORIGINATION_STORAGE_PROVISION_ENABLED:'true',
  FINSER_MFIN_ORIGINATION_DATABASE_URL:`postgresql://finser_movil_origination_writer_login:${storagePassword}@${hostname}/railway`,
  ...Object.fromEntries(documents.flatMap(d=>[[`FINSER_MFIN_ORIGINATION_APPROVED_${d.kind.toUpperCase()}_VERSION`,d.version],
    [`FINSER_MFIN_ORIGINATION_APPROVED_${d.kind.toUpperCase()}_DIGEST`,d.digest]]))};

async function freshDb(t) {
  const db = new PGlite();
  t.after(()=>db.close());
  await db.exec(`CREATE TABLE public."DataCreditoAssessment"(id int PRIMARY KEY); INSERT INTO public."DataCreditoAssessment" VALUES(456);
    CREATE SCHEMA finser_movil_capture; CREATE TABLE finser_movil_capture.holder_intake_submission(id int PRIMARY KEY);
    INSERT INTO finser_movil_capture.holder_intake_submission VALUES(123);`);
  return db;
}

test('exact approved release only, with every origination/credit operation gate closed',()=>{
  assert.deepEqual(verifyMultiFinanceOriginationRelease(env),{commit});
  assert.equal(selectsMultiFinanceOriginationRelease(env),true);
  assert.equal(selectsMultiFinanceOriginationRelease({FINSER_MFIN_DELIVERY_STATUS_ENABLED:'true',FINSER_MFIN_ORIGINATION_ENABLED:'false',FINSER_MFIN_ORIGINATION_APPROVED:'false'}),false);
  assert.equal(selectsMultiFinanceOriginationRelease({FINSER_MFIN_ORIGINATION_ENABLED:'true'}),true);
  assert.equal(selectsMultiFinanceOriginationRelease({FINSER_MFIN_ORIGINATION_APPROVED:'malformed'}),true);
  for(const patch of [
    {RAILWAY_GIT_COMMIT_SHA:'8'.repeat(40)}, {RAILWAY_PROJECT_ID:'foreign'}, {RAILWAY_ENVIRONMENT_ID:'foreign'}, {RAILWAY_SERVICE_ID:'foreign'},
    {RAILWAY_GIT_COMMIT_SHA:baseCommit,FINSER_MFIN_ORIGINATION_SCHEMA_INSTALL_COMMIT:baseCommit},
    {FINSER_MFIN_ORIGINATION_SCHEMA_INSTALL_ENABLED:'false'}, {FINSER_MFIN_ORIGINATION_ENABLED:'true'},
    {FINSER_MFIN_ORIGINATION_APPROVED:'true'}, {FINSER_MFIN_ORIGINATION_ENABLED:undefined}, {FINSER_MFIN_ORIGINATION_APPROVED:undefined},
    {FINSER_MFIN_CAPTURE_ENABLED:'true'}, {FINSER_MFIN_PREINQUIRY_CONSENT_ENABLED:'true'}, {FINSER_MOVIL_CONTINUATION_ENABLED:'true'},
    {FINSER_MFIN_DELIVERY_STATUS_INSTALL_ENABLED:'true'}, {FINSER_MFIN_SCHEMA_INSTALL_COMMIT:commit},
    {FINSER_MFIN_HOLDER_DATA_INSTALL_COMMIT:commit}, {FINSER_MFIN_HOLDER_DATA_REVIEW_EXECUTE_ENABLED:'true'},
  ]) assert.throws(()=>verifyMultiFinanceOriginationRelease({...env,...patch}),/no acreditada/);
});

test('real pg parser decodes policy role names only when the array is explicitly text[]',async()=>{
  const wire='{finser_movil_origination_owner}';
  assert.equal(pg.types.getTypeParser(1003)(wire),wire);
  assert.deepEqual(pg.types.getTypeParser(1009)(wire),['finser_movil_origination_owner']);
  const installer=await readFile(new URL('./install-multi-finance-origination.mjs',import.meta.url),'utf8');
  assert.match(installer,/ARRAY\(SELECT pg_get_userbyid\(role_id\)::text FROM unnest\(p\.polroles\) role_id\) AS role_names/);
});

test('real disposable DB installs six empty tables, independent NOLOGIN roles and durable exact manifest',async t=>{
  const db=await freshDb(t);
  const installed=await db.transaction(tx=>installMultiFinanceOriginationSchema(tx,{commit}));
  assert.equal(installed.installed,true);
  assert.equal(installed.loginCreated,false);
  assert.equal(installed.verified,true);
  assert.deepEqual(installed.counts,{scope_authority:0,scope_revocation:0,authorization_document:0,invitation:0,decision:0,capture:0});
  const same=await db.transaction(tx=>installMultiFinanceOriginationSchema(tx,{commit}));
  assert.equal(same.installed,false);assert.equal(same.manifest,installed.manifest);
  assert.deepEqual((await db.query('SELECT release_commit,manifest_sha256 FROM finser_movil_origination.install_manifest')).rows,[{release_commit:commit,manifest_sha256:installed.manifest}]);
  const roles=(await db.query("SELECT rolname,rolcanlogin FROM pg_roles WHERE rolname LIKE 'finser_movil_origination_%' ORDER BY rolname")).rows;
  assert.equal(roles.length,4);assert.ok(roles.every(r=>!r.rolcanlogin));
  await assert.rejects(db.transaction(tx=>installMultiFinanceOriginationSchema(tx,{commit:'8'.repeat(40)})),/manifest-mismatch/);
  assert.deepEqual((await db.query('SELECT id FROM public."DataCreditoAssessment"')).rows,[{id:456}]);
  assert.deepEqual((await db.query('SELECT id FROM finser_movil_capture.holder_intake_submission')).rows,[{id:123}]);
});

test('postflight fails closed if a privilege, trigger or partially installed schema differs',async t=>{
  const db=await freshDb(t);
  await db.transaction(tx=>installMultiFinanceOriginationSchema(tx,{commit}));
  await db.exec('GRANT SELECT ON public."DataCreditoAssessment" TO finser_movil_origination_writer');
  await assert.rejects(db.transaction(tx=>installMultiFinanceOriginationSchema(tx,{commit})),/outside-grants/);
  await db.exec('REVOKE SELECT ON public."DataCreditoAssessment" FROM finser_movil_origination_writer');
  await db.exec('ALTER TABLE finser_movil_origination.capture DISABLE TRIGGER capture_immutable');
  await assert.rejects(db.transaction(tx=>installMultiFinanceOriginationSchema(tx,{commit})),/table-boundary/);
  await db.exec('ALTER TABLE finser_movil_origination.capture ENABLE TRIGGER capture_immutable');
  await db.exec('ALTER POLICY invitation_scope ON finser_movil_origination.invitation TO PUBLIC');
  await assert.rejects(db.transaction(tx=>installMultiFinanceOriginationSchema(tx,{commit})),/policy-boundary/);
  await db.exec('ALTER POLICY invitation_scope ON finser_movil_origination.invitation TO finser_movil_origination_writer');
  await db.exec('DROP TABLE finser_movil_origination.install_manifest');
  await assert.rejects(db.transaction(tx=>installMultiFinanceOriginationSchema(tx,{commit})),/incomplete-install/);
});

test('explicit consolidated storage option installs the exact approved documents and only the dedicated writer login',async t=>{
  assert.equal(verifyMultiFinanceOriginationRelease(storageEnv).provisioning,true);
  assert.throws(()=>verifyMultiFinanceOriginationRelease({...storageEnv,FINSER_MFIN_ORIGINATION_APPROVED_NOTICE_DIGEST:'0'.repeat(64)}));
  assert.equal(readOriginationStoragePlan(storageEnv,storageEnv.DATABASE_URL).target.username,'finser_movil_origination_writer_login');
  for(const url of [storageEnv.FINSER_MFIN_ORIGINATION_DATABASE_URL.replace(hostname,'foreign.railway.internal'),
    storageEnv.FINSER_MFIN_ORIGINATION_DATABASE_URL.replace('/railway','/other'),storageEnv.FINSER_MFIN_ORIGINATION_DATABASE_URL+'?sslmode=disable']){
    assert.throws(()=>readOriginationStoragePlan({...storageEnv,FINSER_MFIN_ORIGINATION_DATABASE_URL:url},storageEnv.DATABASE_URL));
  }
  const db=await freshDb(t),options={commit,provisioning:true,documents,verifier:createScramVerifier(storagePassword)};
  const malformed=structuredClone(documents);malformed[0].canonical_content+=' ';
  await assert.rejects(db.transaction(tx=>installMultiFinanceOriginationSchema(tx,{...options,documents:malformed})),/authorization-documents/);
  const result=await db.transaction(tx=>installMultiFinanceOriginationSchema(tx,options));
  assert.equal(result.loginCreated,true);assert.equal(result.approvedDocumentsInstalled,true);assert.equal(result.counts.authorization_document,2);
  assert.ok(Object.entries(result.counts).filter(([key])=>key!=='authorization_document').every(([,count])=>count===0));
  assert.deepEqual((await db.query('SELECT kind,version,digest,canonical_content FROM finser_movil_origination.authorization_document ORDER BY kind')).rows,documents);
  const repeated=await db.transaction(tx=>installMultiFinanceOriginationSchema(tx,options));
  assert.equal(repeated.loginCreated,false);assert.equal(repeated.counts.authorization_document,2);
  assert.deepEqual((await db.query('SELECT id FROM public."DataCreditoAssessment"')).rows,[{id:456}]);
});

function fixtureClients(db,{failManifest=false,peerMismatch=false,storage=false,simulateWrongRoleArray=false}={}) {
  const trace=[];
  let session=0;
  const createClient=config=>{
    const id=++session;
    if(id===1){
      assert.equal(config.host,hostname);
      assert.equal('connectionString' in config,false);
      return {
        connect:async()=>trace.push('bootstrap-connect'),
        query:async sql=>{trace.push('bootstrap-public-certificate');assert.match(sql,/ssl_ca_file/);assert.doesNotMatch(sql,/ssl_key_file/);
          return {rows:[{database:'railway',role:'owner',ssl:'on',certificate:leafPem,ca_certificate:rootPem}]};},
        end:async()=>trace.push('bootstrap-end'),
      };
    }
    if(id===3&&storage){
      assert.equal(config.user,'finser_movil_origination_writer_login');
      assert.equal(config.ssl.rejectUnauthorized,true);
      assert.ok(trace.includes('COMMIT')&&trace.includes('tls-end'));
      let effective=false;
      return {
        connect:async()=>{trace.push('writer-tls-connect');assert.equal(config.ssl.checkServerIdentity(hostname,leaf.toLegacyObject()),undefined);},
        query:async sql=>{
          if(sql.startsWith('SET ROLE')){assert.ok(trace.includes('writer-before-role'));effective=true;trace.push('writer-set-role');return {rows:[]};}
          if(!effective){assert.match(sql,/pg_stat_ssl/);trace.push('writer-before-role');return {rows:[{login:'finser_movil_origination_writer_login',effective:'finser_movil_origination_writer_login',database:'railway',encrypted:true,requires_role:true}]};}
          trace.push('writer-after-role');return {rows:[{login:'finser_movil_origination_writer_login',effective:'finser_movil_origination_writer',rls:true,ciphertext_hidden:true,document_hidden:true}]};
        },
        end:async()=>trace.push('writer-end'),
      };
    }
    assert.equal(id,2);
    assert.equal(config.ssl.rejectUnauthorized,true);
    assert.equal(new X509Certificate(config.ssl.ca).fingerprint256,root.fingerprint256);
    return {
      connect:async()=>{
        trace.push('tls-connect');
        const error=config.ssl.checkServerIdentity(hostname,(peerMismatch?root:leaf).toLegacyObject());
        if(error)throw error;
      },
      query:async(sql,args)=>{
        if(/pg_stat_ssl/.test(sql)){
          trace.push('tls-identity');return {rows:[{database:'railway',role:'owner',encrypted:true}]};
        }
        trace.push(sql==='BEGIN'||sql==='COMMIT'||sql==='ROLLBACK'?sql:'tls-sql');
        assert.ok(trace.includes('bootstrap-end'));
        if(failManifest && /^INSERT INTO finser_movil_origination\.install_manifest/.test(sql)) throw Object.assign(Error('internal diagnostic fixture'),{code:'42501',severity:'ERROR'});
        if(sql.startsWith('-- Candidate') || /^CREATE TABLE finser_movil_origination\.install_manifest/.test(sql)) return db.exec(sql);
        if(simulateWrongRoleArray&&/AS role_names/.test(sql)){
          const result=await db.query(sql,args);
          return {...result,rows:result.rows.map(row=>({...row,role_names:`{${row.role_names.join(',')}}`}))};
        }
        return db.query(sql,args);
      },
      end:async()=>trace.push('tls-end'),
    };
  };
  return {trace,createClient};
}

test('strict CA and peer verification gate a rollback-safe real schema transaction',async t=>{
  const db=await freshDb(t);
  let attempted=false;
  await assert.rejects(prepareMultiFinanceOriginationFromRailway({...tlsEnv,FINSER_MFIN_EXPECTED_PG_CA_SHA256:'0'.repeat(64)},
    {createClient:()=>{attempted=true;throw Error('unexpected connection');}}),/official-database-configuration/);
  assert.equal(attempted,false);
  const rejected=fixtureClients(db,{peerMismatch:true});
  await assert.rejects(prepareMultiFinanceOriginationFromRailway(tlsEnv,rejected),/tls/);
  assert.ok(!rejected.trace.includes('BEGIN'));
  const rollback=fixtureClients(db,{failManifest:true});
  await assert.rejects(prepareMultiFinanceOriginationFromRailway(tlsEnv,rollback),error=>error.message.includes('manifest-write, SQLSTATE=42501')&&!error.message.includes('internal diagnostic fixture'));
  assert.ok(rollback.trace.includes('tls-identity')&&rollback.trace.includes('ROLLBACK')&&!rollback.trace.includes('COMMIT'));
  assert.equal((await db.query("SELECT to_regnamespace('finser_movil_origination') IS NULL AS absent")).rows[0].absent,true);
  assert.equal((await db.query("SELECT count(*)::int AS roles FROM pg_roles WHERE rolname LIKE 'finser_movil_origination_%'")).rows[0].roles,0);
  const wrongArray=fixtureClients(db,{simulateWrongRoleArray:true});
  await assert.rejects(prepareMultiFinanceOriginationFromRailway(tlsEnv,wrongArray),/\(policy-boundary\)/);
  assert.ok(wrongArray.trace.includes('ROLLBACK')&&!wrongArray.trace.includes('COMMIT'));
  const successful=fixtureClients(db);
  const result=await prepareMultiFinanceOriginationFromRailway(tlsEnv,successful);
  assert.equal(result.schemaOnly,true);assert.equal(result.enabled,false);assert.equal(result.approved,false);assert.equal(result.loginCreated,false);
  assert.ok(successful.trace.indexOf('tls-identity')<successful.trace.indexOf('BEGIN'));
  assert.ok(successful.trace.includes('COMMIT')&&!successful.trace.includes('ROLLBACK'));
});

test('consolidated provision verifies dedicated writer TLS while login is effective, before assuming its restricted role',async t=>{
  const db=await freshDb(t),fixture=fixtureClients(db,{storage:true});
  const result=await prepareMultiFinanceOriginationFromRailway(storageEnv,{...fixture,readDocuments:async()=>documents});
  assert.equal(result.storageProvisioned,true);assert.equal(result.schemaOnly,false);assert.equal(result.enabled,false);
  assert.ok(result.loginVerification.verified&&result.loginVerification.encrypted&&result.loginVerification.rlsVerified);
  assert.ok(fixture.trace.indexOf('COMMIT')<fixture.trace.indexOf('writer-tls-connect'));assert.ok(fixture.trace.indexOf('writer-before-role')<fixture.trace.indexOf('writer-set-role'));
  assert.ok(fixture.trace.indexOf('writer-set-role')<fixture.trace.indexOf('writer-after-role'));
});

test('runtime image includes installer, SQL and CA helper and does not intercept the previous delivery path when disabled',async()=>{
  const docker=await readFile(new URL('../../Dockerfile',import.meta.url),'utf8');
  const entrypoint=await readFile(new URL('../railway-predeploy.mjs',import.meta.url),'utf8');
  for(const asset of ['install-multi-finance-origination.mjs','multi-finance-origination-schema.sql','database-ca.mjs','origination-documents.json','register-origination-scope.mjs']){
    assert.ok(docker.includes(`/app/scripts/movil-ai-mfin/${asset}`));
  }
  assert.ok(docker.includes('RUN node scripts/movil-ai-mfin/build-origination-documents.mjs'));
  assert.ok(entrypoint.indexOf('if (selectsMultiFinanceOriginationRelease(process.env))')<entrypoint.indexOf('if (process.env.FINSER_MFIN_DELIVERY_STATUS_RELEASE_COMMIT'));
  assert.equal(selectsMultiFinanceOriginationRelease({FINSER_MFIN_DELIVERY_STATUS_ENABLED:'true'}),false);
});
