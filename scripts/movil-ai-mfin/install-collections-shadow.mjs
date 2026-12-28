import {createHash,X509Certificate} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {normalizeCaFingerprint} from './database-ca.mjs';
import {createScramVerifier} from './provision-database-logins.mjs';

const prefix='FINSER_MOVIL_COLLECTIONS_SHADOW_';
const role='movil_collections_shadow_reader';
const baseCommit='848e30f1ae14d136a01ad263a1cd20fe44fc8f7b';
const expectedSchemaHash='f7cff569372568c4ee16f1e539526cce32559b45de894e664e9ef81eb863cad9';
const fail=stage=>Error(`Instalación institucional de cartera en observación no acreditada (${stage}).`);
// Only fixed stage names and SQLSTATE are emitted. Never propagate SQL,
// parameters, connection details, native error messages or driver stacks.
const sqlState=error=>typeof error?.code==='string'&&/^[0-9A-Z]{5}$/.test(error.code)?error.code:'UNKNOWN';
const stageFailure=(stage,error)=>{
  if(/^Instalación institucional de cartera en observación no acreditada \([a-z_]+\)\.$/.test(error?.message??''))return error;
  return fail(`${stage}_${sqlState(error)}`);
};
const digest=value=>createHash('sha256').update(value).digest('hex');
const parse=(operation,stage)=>{try{return operation()}catch{throw fail(stage)}};
export function selectsCollectionsShadowRelease(env){
  return env[prefix+'INSTALL_ENABLED']==='true'||env[prefix+'ACTIVATION_VERIFY_ENABLED']==='true'||Boolean(env[prefix+'RELEASE_COMMIT']);
}
const utc=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const ref=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{8,128}$/.test(v);
function approval(env,now){
  const fields=['scopeRef','sender','phoneNumberId','wabaId','workspaceId','agentId','agentChannelIdFromConfig','approvedAt','validUntil','observeSince','feedEnabled','ownerApprovalDigest'];
  const value=parse(()=>JSON.parse(env[prefix+'SCOPE_APPROVAL_JSON']??''),'scope_approval');
  if(!value||Object.keys(value).length!==fields.length||fields.some(field=>!Object.hasOwn(value,field))||
     value.scopeRef!==env[prefix+'SCOPE_REF']||value.sender!=='+573124085562'||value.phoneNumberId!=='1162059967000416'||value.wabaId!=='2148284059050848'||
     value.phoneNumberId!==env.WHATSAPP_ATTENTION_PHONE_NUMBER_ID||value.wabaId!==env.WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID||
     !ref(value.workspaceId)||!ref(value.agentId)||value.workspaceId!==env.DAPTA_ATTENTION_WORKSPACE_ID||value.agentId!==env.DAPTA_ATTENTION_AGENT_ID||
     value.agentChannelIdFromConfig!==true||!ref(env.DAPTA_ATTENTION_AGENT_CHANNEL_ID)||
     !utc(value.approvedAt)||!utc(value.validUntil)||!utc(value.observeSince)||value.approvedAt>now.toISOString()||value.observeSince<value.approvedAt||
     value.observeSince>now.toISOString()||value.validUntil<=now.toISOString()||Date.parse(value.validUntil)-Date.parse(value.approvedAt)>86_400_000||
     typeof value.feedEnabled!=='boolean'||!/^[a-f0-9]{64}$/.test(value.ownerApprovalDigest))throw fail('scope_approval');
  return{...value,agentChannelId:env.DAPTA_ATTENTION_AGENT_CHANNEL_ID};
}
export function readCollectionsShadowRelease(env,now=new Date()){
  const commit=env[prefix+'RELEASE_COMMIT'];
  const installing=env[prefix+'INSTALL_ENABLED']==='true',register=env[prefix+'REGISTER_SCOPE_ENABLED']==='true',activating=env[prefix+'ACTIVATION_VERIFY_ENABLED']==='true';
  if(!/^[a-f0-9]{40}$/.test(commit??'')||commit===baseCommit||env.RAILWAY_GIT_COMMIT_SHA!==commit||
     env[prefix+'BASE_COMMIT']!==baseCommit||!installing&&!activating||register&&!installing||installing&&activating&&!register||
     activating!==(env[prefix+'ENABLED']==='true')||
     env[prefix+'PG_ROLE']!==role)throw fail('release');
  const owner=parse(()=>new URL(env.DATABASE_URL),'database'),target=parse(()=>new URL(env[prefix+'DATABASE_URL']),'database');
  const password=parse(()=>decodeURIComponent(target.password),'database');
  if(!['postgres:','postgresql:'].includes(owner.protocol)||!['postgres:','postgresql:'].includes(target.protocol)||
     !/^[a-z0-9.-]+\.railway\.internal$/i.test(owner.hostname)||owner.hostname!==target.hostname||(owner.port||'5432')!==(target.port||'5432')||
     owner.pathname!==target.pathname||!/^\/[A-Za-z0-9_-]{1,80}$/.test(target.pathname)||target.search||target.hash||
     decodeURIComponent(target.username)!==role||!password||!/^[A-Za-z0-9_-]{43}$/.test(password)||
     Buffer.from(password,'base64url').toString('base64url')!==password||password===decodeURIComponent(owner.password))throw fail('database');
  const ownerPassword=decodeURIComponent(owner.password);
  const pem=env[prefix+'PG_CA_PEM']??'',pin=parse(()=>normalizeCaFingerprint(env[prefix+'PG_CA_SHA256']),'tls');
  if(!pem||pem.length>65_536||!/^[\r\n]*-----BEGIN CERTIFICATE-----[\r\n]+[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----[\r\n]*$/.test(pem))throw fail('tls');
  const ca=parse(()=>new X509Certificate(pem),'tls');
  if(!ca.ca||ca.subject!==ca.issuer||!ca.verify(ca.publicKey)||normalizeCaFingerprint(ca.fingerprint256)!==pin||now.getTime()<Date.parse(ca.validFrom)||now.getTime()>=Date.parse(ca.validTo))throw fail('tls');
  for(const [name,value] of Object.entries(env)){
    if(!name.endsWith('_DATABASE_URL')||name===prefix+'DATABASE_URL'||!value)continue;
    let other;try{other=decodeURIComponent(new URL(value).password)}catch{continue}
    if(other===password)throw fail('database');
  }
  if(!ownerPassword)throw fail('database');
  const requestId=env[prefix+'REQUEST_KEY_ID'],responseId=env[prefix+'RESPONSE_KEY_ID'];
  const keys=['REQUEST_KEY_HEX','RESPONSE_KEY_HEX','REFERENCE_KEY_HEX'].map(name=>env[prefix+name]??'');
  if(!/^[A-Za-z0-9_-]{1,64}$/.test(requestId??'')||!/^[A-Za-z0-9_-]{1,64}$/.test(responseId??'')||requestId===responseId||
     keys.some(value=>!/^[a-f0-9]{64}$/.test(value)||/^0+$/.test(value))||new Set(keys).size!==3||
     !/^MCOL-S-[a-f0-9]{32}$/.test(env[prefix+'SCOPE_REF']??''))throw fail('keys');
  return {commit,owner,target,password,caPem:ca.toString(),caPin:pin,installing,register,activating,scope:register||activating?approval(env,now):null};
}
function tlsConfig(url,caPem){
  return {host:url.hostname,port:Number(url.port||5432),user:decodeURIComponent(url.username),
    password:decodeURIComponent(url.password),database:decodeURIComponent(url.pathname.slice(1)),
    ssl:{rejectUnauthorized:true,ca:caPem},application_name:'finser-movil-collections-shadow-install',connectionTimeoutMillis:5000,statement_timeout:15000};
}
async function encryptedSession(client,expectedRole){
  const {rows}=await client.query(`SELECT session_user::text AS login,current_user::text AS role,
    EXISTS(SELECT 1 FROM pg_catalog.pg_stat_ssl WHERE pid=pg_catalog.pg_backend_pid() AND ssl) AS encrypted`);
  if(rows.length!==1||rows[0].login!==expectedRole||rows[0].role!==expectedRole||rows[0].encrypted!==true)throw fail('tls_session');
}
const roleBoundarySql=`SELECT
  (SELECT rolcanlogin AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit)
     FROM pg_catalog.pg_roles WHERE rolname=$1) AS restricted,
  NOT EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles r ON r.oid=m.member WHERE r.rolname=$1) AS no_memberships,
  NOT EXISTS(SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname<>'information_schema' AND c.relkind IN ('r','p','v','m','f')
      AND (has_table_privilege($1,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege($1,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) AS no_tables,
  NOT EXISTS(SELECT 1 FROM pg_catalog.pg_namespace n WHERE n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND has_schema_privilege($1,n.oid,'CREATE')) AS no_schema_create,
  NOT EXISTS(SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    WHERE p.prosecdef AND n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname<>'information_schema'
      AND has_schema_privilege($1,n.oid,'USAGE') AND has_function_privilege($1,p.oid,'EXECUTE')
      AND NOT (n.nspname='movil_collections_shadow' AND p.proname IN ('read_scope','read_turns'))) AS no_other_definers`;
async function boundary(client){
  const row=(await client.query(roleBoundarySql,[role])).rows[0];
  if(!row||Object.values(row).some(value=>value!==true))throw fail('role_boundary');
  return true;
}
export async function prepareCollectionsShadowFromRailway(env=process.env,dependencies={}){
  const release=readCollectionsShadowRelease(env,dependencies.now??new Date());
  const content=(await (dependencies.readFile??readFile)(new URL('../setup-movil-collections-shadow.sql',import.meta.url),'utf8')).replaceAll('\r\n','\n');
  if(digest(content)!==expectedSchemaHash)throw fail('schema_digest');
  const sql=content.replace(/^BEGIN;$/m,'').replace(/^COMMIT;$/m,'');
  const makeClient=dependencies.createClient??(config=>new pg.Client(config));
  const ownerClient=makeClient(tlsConfig(release.owner,release.caPem));
  let readerCreated=false,stage='owner_connect';
  try{
    await ownerClient.connect();stage='owner_tls';await encryptedSession(ownerClient,decodeURIComponent(release.owner.username));
    stage='owner_begin';
    await ownerClient.query(release.installing?'BEGIN':'BEGIN READ ONLY');
    try{
      stage='owner_lock_timeout';
      await ownerClient.query("SET LOCAL lock_timeout='3000ms'");
      if(release.installing){
        stage='owner_schema_install';
        await ownerClient.query(sql);
        stage='owner_role_read';
        const existing=(await ownerClient.query('SELECT rolcanlogin FROM pg_catalog.pg_roles WHERE rolname=$1',[role])).rows[0];
        if(!existing)throw fail('role_missing');
        if(!existing.rolcanlogin){
          stage='owner_role_password';
          const verifier=createScramVerifier(release.password);
          if(!/^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/.test(verifier))throw fail('role_password');
          stage='owner_role_login';
          await ownerClient.query(`ALTER ROLE "${role}" LOGIN PASSWORD '${verifier}'`);
          readerCreated=true;
        }
        if(release.register){
          stage='owner_scope_register';
          const a=release.scope;
          await ownerClient.query(`INSERT INTO movil_collections_shadow.scope
            (scope_ref,sender,phone_number_id,waba_id,workspace_id,agent_id,agent_channel_id,feed_enabled,approved_at,valid_until,observe_since,owner_approval_digest)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::timestamptz,$10::timestamptz,$11::timestamptz,$12)
            ON CONFLICT (scope_ref) DO NOTHING`,[a.scopeRef,a.sender,a.phoneNumberId,a.wabaId,a.workspaceId,a.agentId,a.agentChannelId,a.feedEnabled,a.approvedAt,a.validUntil,a.observeSince,a.ownerApprovalDigest]);
        }
      }
      stage='owner_role_boundary';
      await boundary(ownerClient);
      stage='owner_scope_count';
      const scopeCount=(await ownerClient.query('SELECT count(*)::integer AS n FROM movil_collections_shadow.scope')).rows[0]?.n;
      if(scopeCount!==(release.scope?1:0))throw fail('scope_count');
      if(release.scope){
        stage='owner_scope_verify';
        const a=release.scope;
        const matches=(await ownerClient.query(`SELECT EXISTS(SELECT 1 FROM movil_collections_shadow.scope s WHERE
          s.scope_ref=$1 AND s.sender=$2 AND s.phone_number_id=$3 AND s.waba_id=$4 AND s.workspace_id=$5 AND s.agent_id=$6
          AND s.agent_channel_id=$7 AND s.feed_enabled=$8 AND s.approved_at=$9::timestamptz AND s.valid_until=$10::timestamptz
          AND s.observe_since=$11::timestamptz AND s.owner_approval_digest=$12 AND s.revoked_at IS NULL AND s.valid_until>clock_timestamp()) AS matched`,
          [a.scopeRef,a.sender,a.phoneNumberId,a.wabaId,a.workspaceId,a.agentId,a.agentChannelId,a.feedEnabled,a.approvedAt,a.validUntil,a.observeSince,a.ownerApprovalDigest])).rows[0]?.matched;
        if(matches!==true)throw fail('scope_mismatch');
      }
      stage='owner_commit';
      await ownerClient.query('COMMIT');
    }catch(error){await ownerClient.query('ROLLBACK').catch(()=>{});throw error}
  }catch(error){
    throw stageFailure(stage,error);
  }finally{await ownerClient.end().catch(()=>{})}
  const reader=makeClient(tlsConfig(release.target,release.caPem));
  try{
    stage='reader_connect';await reader.connect();stage='reader_tls';await encryptedSession(reader,role);stage='reader_role_boundary';await boundary(reader);
    stage='reader_scope_probe';
    const check=await reader.query('SELECT * FROM movil_collections_shadow.read_scope($1)',[release.scope?.scopeRef??'MCOL-S-00000000000000000000000000000000']);
    if(check.rows.length!==(release.scope?1:0)||release.scope&&check.rows[0]?.feed_enabled!==release.scope.feedEnabled)throw fail('unexpected_scope');
    // Probe an unregistered scope only; predeploy reads no real event metadata.
    const absentScope=release.scope?.scopeRef==='MCOL-S-00000000000000000000000000000000'?'MCOL-S-ffffffffffffffffffffffffffffffff':'MCOL-S-00000000000000000000000000000000';
    stage='reader_feed_probe';
    const feed=await reader.query('SELECT * FROM movil_collections_shadow.read_turns($1,NULL::timestamptz,NULL::uuid,clock_timestamp())',[absentScope]);
    if(feed.rows.length)throw fail('unexpected_scope');
  }catch(error){throw stageFailure(stage,error)}
  finally{await reader.end().catch(()=>{})}
  const summary={gate:'collections-shadow-only',enabled:release.activating,schemaInstalled:release.installing,schemaDigest:expectedSchemaHash,scopeRows:release.scope?1:0,readerCreated,readerTlsVerified:true,rawTableAccess:false,customerDataRead:false,messagesSent:0};
  console.log(JSON.stringify(summary));return summary;
}
