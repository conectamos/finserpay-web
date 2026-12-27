import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash,randomBytes,X509Certificate } from 'node:crypto'
import { execFileSync,spawn } from 'node:child_process'
import { existsSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync,copyFileSync,openSync,closeSync } from 'node:fs'
import { resolve,join } from 'node:path'
import { createServer } from 'node:net'
import pg from 'pg'
import { createJiti } from 'jiti'
const jiti=createJiti(import.meta.url,{fsCache:false})
const {createPersistentFinserFlowFixtureService,fixtureRequiredSample}=await jiti.import('../lib/finser-flow-fixture-service.ts')
const {createPgFixtureStore}=await jiti.import('../lib/finser-flow-fixture-store.ts')
const {parseFixtureDatabaseConfiguration}=await jiti.import('../lib/finser-flow-fixture-runtime.ts')
const pgBin='C:/Program Files/PostgreSQL/18/bin'
const openssl='C:/Program Files/Git/mingw64/bin/openssl.exe'
const possible=process.platform==='win32'&&existsSync(join(pgBin,'initdb.exe'))&&existsSync(openssl)
const exec=(file,args,options={})=>execFileSync(file,args,{windowsHide:true,stdio:'pipe',timeout:60_000,...options})
const pgCommand=(name,args)=>exec(join(pgBin,name+'.exe'),args)
const freePort=()=>new Promise((resolve,reject)=>{const server=createServer();server.on('error',reject);server.listen(0,'127.0.0.1',()=>{const port=server.address().port;server.close(()=>resolve(port))})})
const scope={version:1,fixtureOnly:true,caseRef:'LAB-WF-ABCDEF012345',requestRef:'LAB-FLOW-REQ-'+'1'.repeat(32),recipientRef:'LAB-RECIPIENT-'+'2'.repeat(32)}
test('real PostgreSQL18 dedicated fixture schema, pinned TLS, atomic replay and scoped persistence',{skip:!possible,timeout:180_000},async()=>{
  const base=resolve(process.cwd(),'test-results');mkdirSync(base,{recursive:true})
  const dir=mkdtempSync(join(base,'whatsapp-finser-fixture-pg18-')),data=join(dir,'data'),port=await freePort()
  const file=name=>join(dir,name),adminPassword=randomBytes(24).toString('hex'),runtimePassword=randomBytes(24).toString('hex')
  const ca=file('ca.crt')
  writeFileSync(file('pw.txt'),adminPassword+'\n')
  pgCommand('initdb',['-D',data,'-U','fixture_admin','-A','scram-sha-256','--pwfile',file('pw.txt'),'--no-locale','--encoding=UTF8'])
  exec(openssl,['req','-x509','-newkey','rsa:2048','-nodes','-keyout',file('ca.key'),'-out',ca,'-days','2','-subj','/CN=Fixture CA','-addext','basicConstraints=critical,CA:TRUE','-addext','keyUsage=critical,keyCertSign,cRLSign'])
  exec(openssl,['req','-newkey','rsa:2048','-nodes','-keyout',file('server.key'),'-out',file('server.csr'),'-subj','/CN=localhost'])
  writeFileSync(file('extensions.cnf'),'basicConstraints=critical,CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:localhost,IP:127.0.0.1\n')
  exec(openssl,['x509','-req','-in',file('server.csr'),'-CA',ca,'-CAkey',file('ca.key'),'-CAcreateserial','-out',file('server.crt'),'-days','2','-extfile',file('extensions.cnf')])
  copyFileSync(file('server.key'),join(data,'server.key'));copyFileSync(file('server.crt'),join(data,'server.crt'))
  writeFileSync(join(data,'postgresql.auto.conf'),"ssl=on\nlisten_addresses='127.0.0.1'\nport="+port+"\n")
  const rootPem=readFileSync(ca,'utf8'),ssl={ca:rootPem,rejectUnauthorized:true,servername:'localhost'}
  let server,admin,owner,pool
  try{
    const log=openSync(file('postgres.log'),'w')
    server=spawn(join(pgBin,'postgres.exe'),['-D',data],{windowsHide:true,stdio:['ignore',log,log]});closeSync(log)
    const adminOptions={host:'127.0.0.1',port,user:'fixture_admin',password:adminPassword,ssl,connectionTimeoutMillis:5000}
    for(let attempt=0;attempt<25;attempt++){
      admin=new pg.Client({...adminOptions,database:'postgres'})
      try{await admin.connect();break}catch(error){await admin.end();admin=null;if(attempt===24||server.exitCode!==null)throw error;await new Promise(resolve=>setTimeout(resolve,300))}
    }
    await admin.query('CREATE ROLE finser_flow_fixture_owner NOLOGIN')
    await admin.query("CREATE ROLE finser_flow_fixture_runtime LOGIN NOINHERIT PASSWORD '"+runtimePassword+"'")
    await assert.rejects(admin.query(readFileSync(new URL('../sql/finser-flow-fixture.sql',import.meta.url),'utf8')),/fixture database\/owner required/)
    await admin.query('ROLLBACK')
    await admin.query('CREATE DATABASE finser_flow_fixture_lab OWNER finser_flow_fixture_owner')
    await admin.query('REVOKE ALL ON DATABASE finser_flow_fixture_lab FROM PUBLIC')
    await admin.query('GRANT CONNECT ON DATABASE finser_flow_fixture_lab TO finser_flow_fixture_runtime')
    owner=new pg.Client({...adminOptions,database:'finser_flow_fixture_lab'});await owner.connect()
    await owner.query('SET ROLE finser_flow_fixture_owner')
    await owner.query(readFileSync(new URL('../sql/finser-flow-fixture.sql',import.meta.url),'utf8'))
    const current=new Date(),expiry=new Date(current.getTime()+18*60_000).toISOString()
    const pref='FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_'
    const env=Object.fromEntries(Object.entries({
      ENABLED:'true',APPROVED:'true',ORIGIN:'https://finserpay.com',EXPIRES_AT:new Date(current.getTime()+19*60_000).toISOString(),
      CASE_REF:scope.caseRef,REQUEST_REF:scope.requestRef,RECIPIENT_REF:scope.recipientRef,
      DATABASE_URL:'postgresql://finser_flow_fixture_runtime:'+runtimePassword+'@127.0.0.1:'+port+'/finser_flow_fixture_lab',
      PG_CA_PEM:rootPem,PG_CA_SHA256:createHash('sha256').update(new X509Certificate(rootPem).raw).digest('hex'),
      TOKEN_KEY:randomBytes(32).toString('base64url'),DATA_KEY:randomBytes(32).toString('base64url'),RECEIPT_KEY:randomBytes(32).toString('base64url'),
    }).map(([name,value])=>[pref+name,value]))
    const config=parseFixtureDatabaseConfiguration(env,current);assert.ok(config)
    assert.equal(parseFixtureDatabaseConfiguration({...env,[pref+'PG_CA_SHA256']:'f'.repeat(64)},current),null)
    pool=new pg.Pool(config.pg);pool.on('error',()=>{})
    const make=()=>createPersistentFinserFlowFixtureService({store:createPgFixtureStore(pool),keys:config.keys,allowedScope:scope})
    const [one,two]=await Promise.all([make().launch({...scope,expiresAt:expiry}),make().launch({...scope,expiresAt:expiry})]);assert.deepEqual(one,two)
    const accepted=await make().submitFlow(one.flowToken,{quoteId:'LAB-COT-001',decision:'confirm',consent:true,residenceConfirmed:true,clienteDepartamento:'ANTIOQUIA',clienteCiudad:'Medellín'})
    const submission={fields:fixtureRequiredSample,holderDeclared:true,referencesAuthorized:false}
    const [a,b]=await Promise.all([make().submitFinser(accepted.secureToken,submission),make().submitFinser(accepted.secureToken,submission)])
    assert.equal(a.receivedCount,14);assert.deepEqual(a,b)
    const {rows:[stored]}=await owner.query('SELECT sealed,status,flow_hash,secure_hash, count(*) OVER()::int AS records FROM flow_fixture.fixture_case')
    assert.equal(stored.status,'ready-for-review');assert.equal(stored.records,1)
    for(const marker of ['Luna','Demo','990000009999999','3000000000',one.flowToken,accepted.secureToken])assert.ok(!stored.sealed.includes(marker))
    assert.equal(await make().status(scope).then(row=>row.creditChecks),0)
    await assert.rejects(pool.query("DELETE FROM flow_fixture.fixture_case"),/permission denied/)
    await assert.rejects(pool.query("UPDATE flow_fixture.fixture_case SET case_ref='LAB-WF-000000000000'"),/permission denied/)
    // Independent scoped-schema mode in the same disposable process. Remove
    // only the just-created synthetic database/roles after closing their clients.
    await pool.end();pool=null;await owner.end();owner=null
    await admin.query('DROP DATABASE finser_flow_fixture_lab')
    await admin.query('DROP ROLE finser_flow_fixture_runtime,finser_flow_fixture_owner')
    await admin.query('CREATE DATABASE finser_fixture_scope_test')
    owner=new pg.Client({...adminOptions,database:'finser_fixture_scope_test'});await owner.connect()
    await owner.query('CREATE ROLE finser_flow_fixture_owner NOLOGIN NOINHERIT')
    await owner.query('CREATE ROLE finser_flow_fixture_runtime_group NOLOGIN NOINHERIT')
    await owner.query("CREATE ROLE finser_flow_fixture_runtime LOGIN NOINHERIT PASSWORD '"+runtimePassword+"'")
    await owner.query('GRANT finser_flow_fixture_runtime_group TO finser_flow_fixture_runtime WITH INHERIT FALSE, SET TRUE')
    await owner.query('CREATE SCHEMA flow_fixture AUTHORIZATION finser_flow_fixture_owner')
    const scopedSql=readFileSync(new URL('../sql/finser-flow-fixture-scoped.sql',import.meta.url),'utf8').replaceAll('__DATABASE__','finser_fixture_scope_test').replaceAll('__CASE__',scope.caseRef).replaceAll('__REQUEST__',scope.requestRef).replaceAll('__RECIPIENT__',scope.recipientRef)
    await owner.query('BEGIN');await owner.query('SET LOCAL ROLE finser_flow_fixture_owner');await owner.query(scopedSql);await owner.query('COMMIT')
    await owner.query('CREATE TABLE public.synthetic_unrelated(id integer)')
    pool=new pg.Pool({...config.pg,database:'finser_fixture_scope_test'})
    const scopedService=createPersistentFinserFlowFixtureService({store:createPgFixtureStore(pool,{database:'finser_fixture_scope_test',scoped:true}),keys:config.keys,allowedScope:scope})
    const scopedInvite=await scopedService.launch({...scope,expiresAt:expiry})
    const scopedAccepted=await scopedService.submitFlow(scopedInvite.flowToken,{quoteId:'LAB-COT-001',decision:'confirm',consent:true,residenceConfirmed:true,clienteDepartamento:'ANTIOQUIA',clienteCiudad:'Medellín'})
    assert.equal((await scopedService.submitFinser(scopedAccepted.secureToken,submission)).receivedCount,14)
    await assert.rejects(pool.query('SELECT * FROM flow_fixture.fixture_case'),/permission denied/)
    await assert.rejects(pool.query('SELECT * FROM public.synthetic_unrelated'),/permission denied/)
    const {rows:[scopedResult]}=await owner.query('SELECT c.relrowsecurity AND c.relforcerowsecurity AS forced,(SELECT count(*)::int FROM flow_fixture.fixture_case) AS records FROM pg_class c WHERE c.oid=\'flow_fixture.fixture_case\'::regclass')
    assert.equal(scopedResult.forced,true);assert.equal(scopedResult.records,1)
    writeFileSync(file('fixture-evidence.json'),JSON.stringify({database:'finser_flow_fixture_lab',strictTls:true,schemaInstalled:true,wrongDatabaseRejected:true,readonlyImmutableScope:true,storedRows:stored.records,completed:14,creditQueries:0,rawValuesInSealed:false,scopedRuntime:{forceRls:scopedResult.forced,storedRows:scopedResult.records,loginNoDirectAccess:true,unrelatedTableDenied:true,verifiedTlsBeforeRole:true}},null,2))
  }finally{
    if(pool)await pool.end()
    if(owner)await owner.end()
    if(admin)await admin.end()
    if(server&&server.exitCode===null){try{pgCommand('pg_ctl',['-D',data,'-m','fast','-w','stop'])}finally{if(server.exitCode===null)server.kill()}}
  }
})
