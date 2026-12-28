import test from 'node:test';
import assert from 'node:assert/strict';
import {X509Certificate,randomBytes} from 'node:crypto';
import {execFileSync,spawn} from 'node:child_process';
import {existsSync,writeFileSync,readFileSync,copyFileSync,mkdtempSync,openSync,closeSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createServer} from 'node:net';
import pg from 'pg';
import {prepareCollectionsShadowFromRailway} from '../scripts/movil-ai-mfin/install-collections-shadow.mjs';

const pgBin='C:/Program Files/PostgreSQL/18/bin';
const openssl='C:/Program Files/Git/mingw64/bin/openssl.exe';
const available=process.platform==='win32'&&existsSync(join(pgBin,'initdb.exe'))&&existsSync(openssl);
const exec=(file,args)=>execFileSync(file,args,{windowsHide:true,stdio:'pipe',timeout:60_000});
const pgCommand=(name,args)=>exec(join(pgBin,name+'.exe'),args);
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const portForLab=()=>new Promise((resolve,reject)=>{const s=createServer();s.on('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
const prefix='FINSER_MOVIL_COLLECTIONS_SHADOW_';
const keys=[randomBytes(32).toString('hex'),randomBytes(32).toString('hex'),randomBytes(32).toString('hex')];
const scopeRef='MCOL-S-'+randomBytes(16).toString('hex');
const scope={scopeRef,sender:'+573124085562',phoneNumberId:'1162059967000416',wabaId:'2148284059050848',workspaceId:'lab-workspace',agentId:'lab-agent',agentChannelIdFromConfig:true,feedEnabled:true,ownerApprovalDigest:'b'.repeat(64)};

test('exact installation through the PG18 driver and pinned TLS, including role ACL verification and rollback diagnostics',{skip:!available,timeout:180_000},async()=>{
  const dir=mkdtempSync(resolve('test-results','shadow-diagnostic-pg18-')),data=join(dir,'data'),port=await portForLab();
  const file=name=>join(dir,name),ownerPassword=randomBytes(32).toString('base64url'),readerPassword=randomBytes(32).toString('base64url');
  writeFileSync(file('password.txt'),ownerPassword+'\n');
  pgCommand('initdb',['-D',data,'-U','postgres','-A','scram-sha-256','--pwfile',file('password.txt'),'--no-locale','--encoding=UTF8']);
  exec(openssl,['req','-x509','-newkey','rsa:2048','-nodes','-keyout',file('ca.key'),'-out',file('ca.crt'),'-days','2','-subj','/CN=Lab CA','-addext','basicConstraints=critical,CA:TRUE','-addext','keyUsage=critical,keyCertSign,cRLSign']);
  exec(openssl,['req','-newkey','rsa:2048','-nodes','-keyout',file('server.key'),'-out',file('server.csr'),'-subj','/CN=localhost']);
  writeFileSync(file('ext.cnf'),'basicConstraints=critical,CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1,DNS:localhost\n');
  exec(openssl,['x509','-req','-in',file('server.csr'),'-CA',file('ca.crt'),'-CAkey',file('ca.key'),'-CAcreateserial','-out',file('server.crt'),'-days','2','-extfile',file('ext.cnf')]);
  copyFileSync(file('server.key'),join(data,'server.key'));copyFileSync(file('server.crt'),join(data,'server.crt'));
  writeFileSync(join(data,'postgresql.auto.conf'),`ssl=on\nlisten_addresses='127.0.0.1'\nport=${port}\n`);
  const root=readFileSync(file('ca.crt'),'utf8');
  let server,admin;
  try{
    const fd=openSync(file('postgres.log'),'w');server=spawn(join(pgBin,'postgres.exe'),['-D',data],{windowsHide:true,stdio:['ignore',fd,fd]});closeSync(fd);
    const createClient=config=>new pg.Client({...config,host:'127.0.0.1',port,ssl:{...config.ssl,servername:'localhost'}});
    for(let attempt=0;attempt<40;attempt++){
      admin=createClient({user:'postgres',password:ownerPassword,database:'postgres',ssl:{rejectUnauthorized:true,ca:root}});
      try{await admin.connect();break;}catch(error){await admin.end();admin=null;if(attempt===39||server.exitCode!==null)throw error;await sleep(250);}
    }
    await admin.query(`CREATE TABLE public."AttentionConversation"(id uuid PRIMARY KEY,channel text,"metaManaged" boolean);
      CREATE TABLE public."AttentionMetaBinding"("conversationId" uuid,"phoneNumberId" text,"wabaId" text,"contactId" text);
      CREATE TABLE public."AttentionDaptaEvent"(id uuid PRIMARY KEY,"conversationId" uuid,event text,status text,"workspaceId" text,"agentId" text,"agentChannelId" text,"phoneNumberId" text,"wabaId" text,"contactId" text,"completedAt" timestamptz,"messageAt" timestamptz,fingerprint text)`);
    const date=new Date();const approval={...scope,approvedAt:new Date(date.getTime()-20_000).toISOString(),validUntil:new Date(date.getTime()+3600_000).toISOString(),observeSince:new Date(date.getTime()-20_000).toISOString()};
    const values={INSTALL_ENABLED:'true',REGISTER_SCOPE_ENABLED:'true',ACTIVATION_VERIFY_ENABLED:'true',ENABLED:'true',RELEASE_COMMIT:'1'.repeat(40),BASE_COMMIT:'848e30f1ae14d136a01ad263a1cd20fe44fc8f7b',
      SCOPE_APPROVAL_JSON:JSON.stringify(approval),SCOPE_REF:scopeRef,PG_ROLE:'movil_collections_shadow_reader',PG_CA_PEM:root,PG_CA_SHA256:new X509Certificate(root).fingerprint256,
      DATABASE_URL:`postgresql://movil_collections_shadow_reader:${readerPassword}@postgres.railway.internal:5432/postgres`,REQUEST_KEY_ID:'req',RESPONSE_KEY_ID:'res',REQUEST_KEY_HEX:keys[0],RESPONSE_KEY_HEX:keys[1],REFERENCE_KEY_HEX:keys[2]};
    const env={...Object.fromEntries(Object.entries(values).map(([k,v])=>[prefix+k,v])),DATABASE_URL:`postgresql://postgres:${ownerPassword}@postgres.railway.internal:5432/postgres`,RAILWAY_GIT_COMMIT_SHA:values.RELEASE_COMMIT,
      WHATSAPP_ATTENTION_PHONE_NUMBER_ID:scope.phoneNumberId,WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:scope.wabaId,DAPTA_ATTENTION_WORKSPACE_ID:scope.workspaceId,DAPTA_ATTENTION_AGENT_ID:scope.agentId,DAPTA_ATTENTION_AGENT_CHANNEL_ID:'lab-channel'};
    // Inject an actual database SQL error after the schema and before commit.
    // Ensure error message contains no SQL/credential text and transaction rolls back.
    const failingClient=config=>{const client=createClient(config);if(config.user==='postgres'){
      const query=client.query.bind(client);client.query=(sql,args)=>typeof sql==='string'&&sql.startsWith('INSERT INTO movil_collections_shadow.scope')?query('SELECT 1/0'):query(sql,args);
    }return client;};
    await assert.rejects(prepareCollectionsShadowFromRailway(env,{now:date,createClient:failingClient}),{message:'Instalación institucional de cartera en observación no acreditada (owner_scope_register_22012).'});
    assert.equal((await admin.query("SELECT to_regnamespace('movil_collections_shadow') AS schema,EXISTS(SELECT 1 FROM pg_roles WHERE rolname='movil_collections_shadow_reader') AS role")).rows[0].schema,null);
    assert.equal((await admin.query("SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='movil_collections_shadow_reader') AS role")).rows[0].role,false);
    const proof=await prepareCollectionsShadowFromRailway(env,{now:date,createClient});
    assert.equal(proof.readerTlsVerified,true);assert.equal(proof.scopeRows,1);assert.equal(proof.rawTableAccess,false);
    const reader=createClient({user:values.PG_ROLE,password:readerPassword,database:'postgres',ssl:{rejectUnauthorized:true,ca:root}});await reader.connect();
    try{await assert.rejects(reader.query('SELECT * FROM public."AttentionConversation"'),{code:'42501'});}finally{await reader.end();}
    const activation={...env,[prefix+'INSTALL_ENABLED']:'false',[prefix+'REGISTER_SCOPE_ENABLED']:'false'};
    assert.equal((await prepareCollectionsShadowFromRailway(activation,{now:date,createClient})).schemaInstalled,false);
  }finally{
    await admin?.end().catch(()=>{});
    if(server&&server.exitCode===null){try{pgCommand('pg_ctl',['-D',data,'stop','-m','fast','-w']);}catch{server.kill();}}
  }
});
