import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash,generateKeyPairSync,randomBytes,X509Certificate} from 'node:crypto'
import {rootCertificates} from 'node:tls'
import {readFileSync} from 'node:fs'
import {PGlite} from '@electric-sql/pglite'
import {diagnoseFixtureRelease,prepareFlowFixtureFromRailway,verifyFixtureRelease,inspectFixtureCluster,inspectScopedFixture,installScopedFixture,verifyFixtureSchema,verifyScopedFixturePrivileges} from '../scripts/movil-ai-mfin/install-flow-fixture.mjs'

const fixtureScope={caseRef:'LAB-WF-ABCDEF012345',requestRef:'LAB-FLOW-REQ-'+'1'.repeat(32),recipientRef:'LAB-RECIPIENT-'+'2'.repeat(32)}
const rawSql=readFileSync(new URL('../sql/finser-flow-fixture-scoped.sql',import.meta.url),'utf8')
const prefix='FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_'
const releaseConditions={
  [prefix+'RELEASE_COMMIT']:'b'.repeat(40),RAILWAY_GIT_COMMIT_SHA:'b'.repeat(40),
  RAILWAY_PROJECT_ID:'553ba125-2eaa-426a-9dba-f410db05d70c',RAILWAY_ENVIRONMENT_ID:'80287179-736d-4d4e-85c1-69630c0ee732',
  RAILWAY_SERVICE_ID:'1c3af6e8-656e-4746-b097-9f046de1303e',[prefix+'INSTALL_ENABLED']:'true',[prefix+'ENABLED']:'false',
  [prefix+'APPROVED']:'false',[prefix+'INSTITUTION_ENABLED']:'false',[prefix+'ORIGIN']:'https://finserpay.com',
  FINSER_MFIN_HOLDER_IMEI_STATUS_ENABLED:'true',FINSER_MFIN_CONSENT_ARCHIVE_ENABLED:'true',
  FINSER_MFIN_HOLDER_IMEI_STATUS_INSTALL_ENABLED:'false',
}
test('release diagnostic accepts exact previous read-only gates and all explicit fixture gate values',()=>{
  assert.deepEqual(diagnoseFixtureRelease(releaseConditions),{passed:true,failedChecks:[],blockingFlags:[]})
})
test('release diagnostic exposes all static failed condition labels only and never arbitrary environment values',async()=>{
  const marker='fake-sensitive-marker-not-for-diagnostic'
  const env={...releaseConditions,RAILWAY_SERVICE_ID:marker,[prefix+'INSTITUTION_ENABLED']:undefined,
    RAILWAY_GIT_COMMIT_SHA:'c'.repeat(40),FINSER_MFIN_CAPTURE_ENABLED:marker,FINSER_MFIN_HOLDER_IMEI_STATUS_INSTALL_ENABLED:'true',
    DATABASE_URL:marker}
  const diagnostic=diagnoseFixtureRelease(env)
  assert.deepEqual(diagnostic,{passed:false,
    failedChecks:['release-commit-match','railway-service','fixture-institution-boolean'],
    blockingFlags:['FINSER_MFIN_CAPTURE_ENABLED','FINSER_MFIN_HOLDER_IMEI_STATUS_INSTALL_ENABLED']})
  const expected=error=>{assert.match(error.message,/release-commit-match/);assert.match(error.message,/FINSER_MFIN_CAPTURE_ENABLED/)
    assert.ok(!error.message.includes(marker));assert.ok(!error.message.includes('c'.repeat(40)));return true}
  assert.throws(()=>verifyFixtureRelease(env),expected)
  let connections=0
  await assert.rejects(prepareFlowFixtureFromRailway(env,{createClient:()=>{connections++;throw Error(marker)}}),expected)
  assert.equal(connections,0)
})
test('release diagnosis reports malformed, base, mismatched and missing conditions without changing strict policy',()=>{
  const missing=diagnoseFixtureRelease({})
  assert.ok(missing.failedChecks.includes('release-commit-format'))
  assert.ok(missing.failedChecks.includes('fixture-install-boolean'))
  assert.ok(missing.failedChecks.includes('railway-project'))
  const base=diagnoseFixtureRelease({...releaseConditions,[prefix+'RELEASE_COMMIT']:'1922cd4b0db3e2cd296d939742880aa1587508fb'})
  assert.deepEqual(base.failedChecks,['release-commit-not-base','release-commit-match'])
  const blocked=diagnoseFixtureRelease({...releaseConditions,FINSER_MFIN_PREEXISTING_RETURN_ENABLED:'0'})
  assert.deepEqual(blocked.blockingFlags,['FINSER_MFIN_PREEXISTING_RETURN_ENABLED'])
})

test('active release preflight checks the same Meta config and seven distinct fixture keys before any database access',async()=>{
  const marker='sensitive-fictitious-invalid-value'
  const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048})
  const now=new Date()
  const env={...releaseConditions,[prefix+'INSTALL_ENABLED']:'false',[prefix+'ENABLED']:'true',[prefix+'APPROVED']:'true',[prefix+'INSTITUTION_ENABLED']:'true',
    [prefix+'ORIGIN']:'https://finserpay.com',[prefix+'EXPIRES_AT']:new Date(now.getTime()+3600_000).toISOString(),
    [prefix+'META_APP_ID']:'1128613623424831',WHATSAPP_ATTENTION_APP_SECRET:'1'.repeat(32),[prefix+'APP_SECRET']:'${{WHATSAPP_ATTENTION_APP_SECRET}}',
    [prefix+'PRIVATE_KEY_PEM']:privateKey.export({type:'pkcs8',format:'pem'}),
    [prefix+'PUBLIC_KEY_SHA256']:createHash('sha256').update(publicKey.export({type:'spki',format:'der'})).digest('hex'),
  }
  const names=['TOKEN','DATA','RECEIPT','PROVISION_REQUEST','PROVISION_RECEIPT','STATUS_REQUEST','STATUS_RECEIPT']
  for(const [index,name] of names.entries()){
    env[prefix+name+'_KEY']=Buffer.alloc(32,index+1).toString('base64url')
    if(index>=3)env[prefix+name+'_KEY_ID']='fixture-'+name
  }
  // Valid configuration reaches the existing scope gate: no real database is configured.
  assert.throws(()=>verifyFixtureRelease(env,now),/\(scope\)/)
  const scenarios=[
    ['meta-app',{[prefix+'META_APP_ID']:marker}],
    ['meta-secret',{WHATSAPP_ATTENTION_APP_SECRET:marker}],
    ['meta-secret',{[prefix+'APP_SECRET']:'2'.repeat(32)}],
    ['meta-secret',{[prefix+'APP_SECRET']:'${{Other.WRONG_SECRET}}'}],
    ['meta-key',{[prefix+'PRIVATE_KEY_PEM']:marker}],
    ['meta-key-pin',{[prefix+'PUBLIC_KEY_SHA256']:'a'.repeat(64)}],
    ['runtime-key',{[prefix+'TOKEN_KEY']:marker}],
    ['institution-key-id',{[prefix+'STATUS_REQUEST_KEY_ID']:marker+'\n'}],
    ['institution-key',{[prefix+'STATUS_RECEIPT_KEY']:marker}],
    ['reused-key',{[prefix+'STATUS_RECEIPT_KEY']:env[prefix+'TOKEN_KEY']}],
  ]
  for(const [stage,change] of scenarios)assert.throws(()=>verifyFixtureRelease({...env,...change},now),error=>{
    assert.equal(error.message,'Instalación aislada de WhatsApp Flows no acreditada ('+stage+').')
    assert.ok(!error.message.includes(marker));return true
  })
  let connections=0
  await assert.rejects(prepareFlowFixtureFromRailway({...env,[prefix+'APP_SECRET']:marker},{createClient:()=>{connections++;throw Error(marker)}}),/\(meta-secret\)/)
  assert.equal(connections,0)
})
test('post-release parsing errors identify only their exact format stage, before PostgreSQL access',async()=>{
  // A public CA bundled in Node is sufficient for parser tests. This fixture
  // authorizes no network connection and uses a fixed time within its validity.
  const pem=rootCertificates.find(value=>{
    const c=new X509Certificate(value)
    return c.ca&&c.verify(c.publicKey)&&Date.parse(c.validTo)-Date.parse(c.validFrom)>86400_000
  })
  assert.ok(pem)
  const certificate=new X509Certificate(pem),pin=certificate.fingerprint256.replaceAll(':','').toLowerCase()
  const now=new Date(Date.parse(certificate.validFrom)+3600_000),marker='synthetic-invalid-private-marker'
  const password=Buffer.alloc(32,7).toString('base64url')
  const env={...releaseConditions,
    [prefix+'EXPIRES_AT']:new Date(now.getTime()+3600_000).toISOString(),
    [prefix+'CASE_REF']:fixtureScope.caseRef,[prefix+'REQUEST_REF']:fixtureScope.requestRef,[prefix+'RECIPIENT_REF']:fixtureScope.recipientRef,
    DATABASE_URL:'postgresql://fixture_admin:synthetic@postgres.railway.internal:5432/railway',
    [prefix+'DATABASE_URL']:'postgresql://finser_flow_fixture_runtime:'+password+'@postgres.railway.internal:5432/railway',
    [prefix+'DATABASE_MODE']:'scoped-schema',[prefix+'DATABASE_NAME']:'railway',[prefix+'DATABASE_HOST']:'postgres.railway.internal',
    FINSER_MFIN_EXPECTED_PG_CA_SHA256:pin,FINSER_MFIN_PG_CA_PEM:pem,[prefix+'PG_CA_SHA256']:pin,[prefix+'PG_CA_PEM']:pem,
  }
  assert.equal(verifyFixtureRelease(env,now).scoped,true)
  const scenarios=[
    ['source-url-format',{DATABASE_URL:marker}],
    ['fixture-url-format',{[prefix+'DATABASE_URL']:marker}],
    ['source-url-encoding',{DATABASE_URL:'postgresql://fixture_admin:%ZZ@postgres.railway.internal:5432/railway'}],
    ['fixture-url-encoding',{[prefix+'DATABASE_URL']:'postgresql://finser_flow_fixture_runtime:%ZZ@postgres.railway.internal:5432/railway'}],
    ['official-ca-pin-format',{FINSER_MFIN_EXPECTED_PG_CA_SHA256:marker}],
    ['official-ca-pem-format',{FINSER_MFIN_PG_CA_PEM:marker}],
    ['official-ca-verification',{FINSER_MFIN_EXPECTED_PG_CA_SHA256:'f'.repeat(64)}],
    ['fixture-ca-pin-format',{[prefix+'PG_CA_SHA256']:marker}],
    ['fixture-ca-pem-format',{[prefix+'PG_CA_PEM']:marker}],
    ['fixture-ca-match',{[prefix+'PG_CA_SHA256']:'f'.repeat(64)}],
  ]
  for(const [stage,change] of scenarios){
    assert.throws(()=>verifyFixtureRelease({...env,...change},now),error=>{
      assert.equal(error.message,'Instalación aislada de WhatsApp Flows no acreditada ('+stage+').')
      assert.ok(!error.message.includes(marker));assert.ok(!error.message.includes(password));return true
    })
  }
  // Exercise the outer predeploy wrapper too, with a current valid scope TTL;
  // the invalid URL fails before any certificate or actual DB connection.
  let calls=0
  await assert.rejects(prepareFlowFixtureFromRailway({...env,[prefix+'EXPIRES_AT']:new Date(Date.now()+60_000).toISOString(),[prefix+'DATABASE_URL']:marker},
    {createClient:()=>{calls++;throw Error(marker)}}),/\(fixture-url-format\)/)
  assert.equal(calls,0)
})
test('missing runner SQL stops both installation modes before any PostgreSQL client or DDL',async()=>{
  const current=Date.now()
  const pem=rootCertificates.find(value=>{
    const c=new X509Certificate(value)
    return c.ca&&c.verify(c.publicKey)&&Date.parse(c.validFrom)<=current&&current<Date.parse(c.validTo)
  })
  assert.ok(pem)
  const pin=new X509Certificate(pem).fingerprint256.replaceAll(':','').toLowerCase(),password=Buffer.alloc(32,8).toString('base64url')
  const env={...releaseConditions,
    [prefix+'EXPIRES_AT']:new Date(current+3600_000).toISOString(),
    [prefix+'CASE_REF']:fixtureScope.caseRef,[prefix+'REQUEST_REF']:fixtureScope.requestRef,[prefix+'RECIPIENT_REF']:fixtureScope.recipientRef,
    DATABASE_URL:'postgresql://fixture_admin:synthetic@postgres.railway.internal:5432/railway',
    [prefix+'DATABASE_MODE']:'scoped-schema',[prefix+'DATABASE_NAME']:'railway',[prefix+'DATABASE_HOST']:'postgres.railway.internal',
    FINSER_MFIN_EXPECTED_PG_CA_SHA256:pin,FINSER_MFIN_PG_CA_PEM:pem,[prefix+'PG_CA_SHA256']:pin,[prefix+'PG_CA_PEM']:pem,
  }
  let connections=0
  const calls=[]
  for(const [mode,databaseName,schemaName] of [
    ['scoped-schema','railway','finser-flow-fixture-scoped.sql'],
    ['dedicated-database','finser_flow_fixture_lab','finser-flow-fixture.sql'],
  ]){
    const configured={...env,[prefix+'DATABASE_MODE']:mode,
      [prefix+'DATABASE_URL']:'postgresql://finser_flow_fixture_runtime:'+password+'@postgres.railway.internal:5432/'+databaseName}
    await assert.rejects(prepareFlowFixtureFromRailway(configured,{
      createClient:()=>{connections++;throw Error('unexpected-client')},
      readSchemaFile:async url=>{
        calls.push(url.pathname.split('/').pop())
        throw Object.assign(Error('synthetic-private-file-path-marker'),{code:'ENOENT'})
      },
    }),error=>{
      assert.equal(error.message,'Instalación aislada de WhatsApp Flows no acreditada (schema-file).')
      assert.ok(!error.message.includes('synthetic-private-file-path-marker'))
      return true
    })
    assert.equal(calls.at(-1),schemaName)
  }
  assert.equal(connections,0)
})
test('scoped schema refuses inherited PUBLIC app grants and rolls back all new roles/schema, then installs exact FORCE RLS in disposable PostgreSQL',async t=>{
  const db=new PGlite();t.after(()=>db.close())
  const query=(sql,args)=>db.query(sql,args)
  // PGlite allows multi-statements through exec; installer uses a pg.Client
  // compatible query surface, so use exec for the exact DDL batches only.
  const client={query:async(sql,args)=>args||!sql.includes(';\n')?query(sql,args):{rows:await db.exec(sql)}}
  const {rows:[state]}=await db.query('SELECT current_database() AS database')
  const release={database:state.database,scope:fixtureScope,target:new URL('postgres://finser_flow_fixture_runtime:'+randomBytes(32).toString('base64url')+'@localhost/'+state.database),commit:'a'.repeat(40)}
  const sql=rawSql.replaceAll('__DATABASE__',release.database).replaceAll('__CASE__',fixtureScope.caseRef).replaceAll('__REQUEST__',fixtureScope.requestRef).replaceAll('__RECIPIENT__',fixtureScope.recipientRef)
  const manifest=createHash('sha256').update(sql).digest('hex')
  await db.exec('CREATE TABLE public.synthetic_unrelated(id integer); GRANT SELECT ON public.synthetic_unrelated TO PUBLIC')
  assert.deepEqual(await inspectScopedFixture(client,release),{existing:false})
  await assert.rejects(installScopedFixture(client,release,sql,manifest),/scoped-outside-access/)
  assert.deepEqual(await inspectScopedFixture(client,release),{existing:false})
  await db.exec('REVOKE SELECT ON public.synthetic_unrelated FROM PUBLIC; REVOKE CREATE ON SCHEMA public FROM PUBLIC')
  await installScopedFixture(client,release,sql,manifest)
  assert.deepEqual(await inspectScopedFixture(client,release),{existing:true})
  await verifyScopedFixturePrivileges(client,release)
  assert.equal(await verifyFixtureSchema(client,manifest,'finser_flow_fixture_runtime_group'),0)
  const row=[fixtureScope.caseRef,fixtureScope.requestRef,fixtureScope.recipientRef,new Date(Date.now()+15*60_000).toISOString(),'flow-waiting','1'.repeat(64),'a'.repeat(60)]
  await db.query('SET ROLE finser_flow_fixture_runtime_group')
  await assert.rejects(db.query('SELECT * FROM public.synthetic_unrelated'),/permission denied/)
  await assert.rejects(db.query('INSERT INTO flow_fixture.fixture_case (case_ref,request_ref,recipient_ref,expires_at,status,flow_hash,sealed) VALUES ($1,$2,$3,$4,$5,$6,$7)',['LAB-WF-000000000000',...row.slice(1)]))
  await db.query('INSERT INTO flow_fixture.fixture_case (case_ref,request_ref,recipient_ref,expires_at,status,flow_hash,sealed) VALUES ($1,$2,$3,$4,$5,$6,$7)',row)
  await assert.rejects(db.query('DELETE FROM flow_fixture.fixture_case'),/permission denied/)
  assert.equal((await db.query('SELECT count(*)::int AS count FROM flow_fixture.fixture_case')).rows[0].count,1)
  await db.query('RESET ROLE')
  assert.equal(await verifyFixtureSchema(client,manifest,'finser_flow_fixture_runtime_group'),1)
  await assert.rejects(inspectFixtureCluster(client),/cluster-isolation|partial-installation/)
})
