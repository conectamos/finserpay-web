import {createHash,X509Certificate} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {normalizeCaFingerprint} from './database-ca.mjs';
import {createScramVerifier} from './provision-database-logins.mjs';
const prefix='FINSER_MOVIL_COLLECTIONS_LIVE_',base='1bba0b449da8f6932599448cb61b8d1572aaf532';
const officialCaPin='382f4fad47d483576d9f640e5221549362fc99299cdfa87fde4135bd0a2eee48';
const rolePlans=[['FINSER_MOVIL_COLLECTIONS_LIVE_','movil_collections_live_worker',['observe','reserve','start_send','finish_send','read_receipt','resident_admit','service_state','service_counts','attach_document']],['FINSER_MOVIL_COLLECTIONS_IDENTITY_','movil_collections_identity_reader',['read_bundle','source_digest']],['FINSER_MOVIL_COLLECTIONS_CONTROL_','movil_collections_control_writer',['change_control']]];
const sqlNames=['setup-movil-collections-live.sql','setup-movil-collections-identity-read.sql','setup-whatsapp-automation-meta.sql'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const fail=(stage,code)=>Error(`Instalación de cartera no acreditada (${stage}${code?'_'+code:''}).`);
const state=error=>/^[0-9A-Z]{5}$/.test(error?.code??'')?error.code:'UNKNOWN';
const utc=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
export function selectsCollectionsLiveRelease(env=process.env){return env[prefix+'INSTALL_ENABLED']==='true'||Boolean(env[prefix+'RELEASE_COMMIT']);}
function loginConfig(env,p,expected,owner,now){
 const url=new URL(env[p+'DATABASE_URL']),password=decodeURIComponent(url.password),ca=new X509Certificate(env[p+'PG_CA_PEM']);
 if(env[p+'PG_ROLE']!==expected||decodeURIComponent(url.username)!==expected||url.hostname!==owner.hostname||(url.port||'5432')!==(owner.port||'5432')||url.pathname!==owner.pathname||url.search||url.hash||!['postgres:','postgresql:'].includes(url.protocol)||!/^[A-Za-z0-9_-]{43}$/.test(password)||Buffer.from(password,'base64url').toString('base64url')!==password||password===decodeURIComponent(owner.password)||!ca.ca||ca.subject!==ca.issuer||!ca.verify(ca.publicKey)||normalizeCaFingerprint(ca.fingerprint256)!==normalizeCaFingerprint(env[p+'PG_CA_SHA256'])||+now<Date.parse(ca.validFrom)||+now>=Date.parse(ca.validTo))throw fail('database');
 return{url,password,ca:ca.toString(),pin:normalizeCaFingerprint(ca.fingerprint256)};
}
function connection(url,ca){return{host:url.hostname,port:Number(url.port||5432),user:decodeURIComponent(url.username),password:decodeURIComponent(url.password),database:decodeURIComponent(url.pathname.slice(1)),ssl:{rejectUnauthorized:true,ca},connectionTimeoutMillis:5000,statement_timeout:30000};}
async function roleVerified(client,name){const row=(await client.query('SELECT session_user::text AS login,current_user::text AS role,EXISTS(SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl) AS encrypted')).rows[0];if(row?.login!==name||row.role!==name||row.encrypted!==true)throw fail('tls_session');}
async function boundary(client,name,functions,schema){const row=(await client.query(`SELECT (SELECT rolcanlogin AND NOT(rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit) FROM pg_roles WHERE rolname=$1) AS restricted,
 NOT EXISTS(SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname=$1) AS no_memberships,
 NOT EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname<>'information_schema' AND c.relkind IN ('r','p','v','m','f') AND(has_table_privilege($1,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege($1,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) AS no_tables,
 NOT EXISTS(SELECT FROM pg_namespace n WHERE n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND has_schema_privilege($1,n.oid,'CREATE')) AS no_create,
 NOT EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE p.prosecdef AND n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname<>'information_schema' AND has_schema_privilege($1,n.oid,'USAGE') AND has_function_privilege($1,p.oid,'EXECUTE') AND NOT(n.nspname=$2 AND p.proname=ANY($3::text[]))) AS no_definers`,[name,schema,functions])).rows[0];if(!row||Object.values(row).some(v=>v!==true))throw fail('role_boundary');}
async function prepareCollectionsLiveInternal(env=process.env,deps={}){
 const now=deps.now??new Date(),commit=env[prefix+'RELEASE_COMMIT'];
 if(env[prefix+'INSTALL_ENABLED']!=='true'||env[prefix+'BASE_COMMIT']!==base||! /^[a-f0-9]{40}$/.test(commit??'')||commit===base||env.RAILWAY_GIT_COMMIT_SHA!==commit||env[prefix+'DISPATCHER']!=='finser-resident'||env[prefix+'PUBLIC_ONLY']!=='false'||
  [prefix+'ENABLED',prefix+'RESIDENT_ENABLED',prefix+'FINANCIAL_ENABLED',prefix+'DOCUMENTS_ENABLED','FINSER_MOVIL_COLLECTIONS_IDENTITY_ENABLED','FINSER_MOVIL_COLLECTIONS_IDENTITY_APPROVED','FINSER_MOVIL_COLLECTIONS_CONTROL_ENABLED','WHATSAPP_FINSER_WELCOME_PLAN_ENABLED','WHATSAPP_FINSER_WELCOME_PLAN_OWNER_CONFIRMED'].some(key=>env[key]!=='true'))throw fail('release');
 const a=JSON.parse(env[prefix+'CONTROL_APPROVAL_JSON']??'null'),fields=['scopeRef','sender','phoneNumberId','wabaId','workspaceId','agentId','agentChannelIdFromConfig','ownerApprovalDigest','approvedAt'];
 if(!a||Object.keys(a).length!==fields.length||fields.some(k=>!Object.hasOwn(a,k))||!/^MCOL-S-[a-f0-9]{32}$/.test(a.scopeRef)||a.sender!=='+573124085562'||a.phoneNumberId!=='1162059967000416'||a.wabaId!=='2148284059050848'||a.phoneNumberId!==env.WHATSAPP_ATTENTION_PHONE_NUMBER_ID||a.wabaId!==env.WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID||a.workspaceId!==env.DAPTA_ATTENTION_WORKSPACE_ID||a.agentId!==env.DAPTA_ATTENTION_AGENT_ID||a.agentChannelIdFromConfig!==true||!env.DAPTA_ATTENTION_AGENT_CHANNEL_ID||! /^[a-f0-9]{64}$/.test(a.ownerApprovalDigest)||!utc(a.approvedAt)||Date.parse(a.approvedAt)>+now||+now-Date.parse(a.approvedAt)>86400000)throw fail('scope_approval');
 const crypt=['REQUEST_KEY_HEX','RESPONSE_KEY_HEX','REFERENCE_KEY_HEX'].map(k=>env[prefix+k]);crypt.push(env.FINSER_MOVIL_COLLECTIONS_CONTROL_KEY_HEX);
 if(crypt.some(k=>! /^[a-f0-9]{64}$/.test(k??'')||/^0+$/.test(k))||new Set(crypt).size!==4||! /^[A-Za-z0-9_-]{1,64}$/.test(env[prefix+'REQUEST_KEY_ID']??'')||! /^[A-Za-z0-9_-]{1,64}$/.test(env[prefix+'RESPONSE_KEY_ID']??'')||! /^[A-Za-z0-9_-]{8,128}$/.test(env.FINSER_MOVIL_COLLECTIONS_CONTROL_KEY_ID??'')||env[prefix+'REQUEST_KEY_ID']===env[prefix+'RESPONSE_KEY_ID'])throw fail('keys');
 const owner=new URL(env.DATABASE_URL);if(!/^[a-z0-9.-]+\.railway\.internal$/i.test(owner.hostname)||!/^\/[A-Za-z0-9_-]{1,80}$/.test(owner.pathname)||!owner.password)throw fail('database');
 const plans=rolePlans.map(([p,name,functions])=>{if(env[p+'SCOPE_REF']!==a.scopeRef)throw fail('scope');return{name,functions,schema:name==='movil_collections_identity_reader'?'movil_collections_identity':'movil_collections_live',...loginConfig(env,p,name,owner,now)}});
 if(new Set(plans.map(p=>p.password)).size!==plans.length||plans.some(p=>p.pin!==(deps.expectedCaPin??officialCaPin)))throw fail('database');
 const contents=await Promise.all(sqlNames.map(name=>(deps.readFile??readFile)(new URL('../'+name,import.meta.url),'utf8').then(s=>s.replaceAll('\r\n','\n'))));
 const manifest=hash(JSON.stringify(sqlNames.map((name,i)=>[name,hash(contents[i])])));
 if(manifest!==env[prefix+'SCHEMA_MANIFEST_SHA256'])throw fail('schema_digest');
 const createClient=deps.createClient??(options=>new pg.Client(options));const client=createClient(connection(owner,plans[0].ca));let stage='owner_connection';
 try{
  await client.connect();await roleVerified(client,decodeURIComponent(owner.username));await client.query('BEGIN');
  try{
   stage='lock';await client.query("SET LOCAL lock_timeout='3000ms'");await client.query("SELECT pg_advisory_xact_lock(hashtextextended('finserpay:collections-live-install:v1',0))");
   stage='shadow_scope';const source=(await client.query(`SELECT EXISTS(SELECT 1 FROM movil_collections_shadow.scope WHERE scope_ref=$1 AND sender=$2 AND phone_number_id=$3 AND waba_id=$4 AND workspace_id=$5 AND agent_id=$6 AND agent_channel_id=$7 AND owner='diana-or-native' AND revoked_at IS NULL AND valid_until>clock_timestamp()) AS matched`,[a.scopeRef,a.sender,a.phoneNumberId,a.wabaId,a.workspaceId,a.agentId,env.DAPTA_ATTENTION_AGENT_CHANNEL_ID])).rows[0];if(source?.matched!==true)throw fail(stage);
   stage='schema';for(const sql of contents)await client.query(sql.replace(/^BEGIN;$/m,'').replace(/^COMMIT;$/m,''));
   for(const p of plans){stage='role';const old=(await client.query('SELECT rolcanlogin FROM pg_roles WHERE rolname=$1',[p.name])).rows[0];if(!old)throw fail(stage);if(!old.rolcanlogin)await client.query(`ALTER ROLE "${p.name}" LOGIN PASSWORD '${createScramVerifier(p.password)}'`);await boundary(client,p.name,p.functions,p.schema);}
   stage='control';const suffix=a.scopeRef.slice(-32);await client.query(`INSERT INTO movil_collections_live.control(scope_ref,mode,owner_revision,proof_ref,proof_digest,owner_approval_digest,workspace_id,agent_id,agent_channel_id) VALUES($1,'shadow',$2,$3,$4,$4,$5,$6,$7) ON CONFLICT(scope_ref) DO NOTHING`,[a.scopeRef,'SHADOW-'+suffix,'SHADOW-PROOF-'+suffix,a.ownerApprovalDigest,a.workspaceId,a.agentId,env.DAPTA_ATTENTION_AGENT_CHANNEL_ID]);
   const proof=(await client.query(`SELECT (SELECT count(*) FROM movil_collections_live.control)=1 AND EXISTS(SELECT FROM movil_collections_live.control WHERE scope_ref=$1 AND mode='shadow' AND owner_revision=$2 AND proof_digest=$3 AND paused_at IS NULL AND heartbeat_at IS NULL) AND NOT EXISTS(SELECT FROM movil_collections_live.scope) AND NOT EXISTS(SELECT FROM movil_collections_live.turn) AND NOT EXISTS(SELECT FROM movil_collections_live.control_event) AS verified`,[a.scopeRef,'SHADOW-'+suffix,a.ownerApprovalDigest])).rows[0];if(proof?.verified!==true)throw fail(stage);
   await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
 }catch(error){if(/^Instalación de cartera no acreditada/.test(error?.message??''))throw error;throw fail(stage,state(error));}finally{await client.end().catch(()=>{});}
 for(const p of plans){const reader=createClient(connection(p.url,p.ca));try{await reader.connect();await roleVerified(reader,p.name);await boundary(reader,p.name,p.functions,p.schema);}catch(error){throw fail('reader_probe_after_schema_commit',state(error));}finally{await reader.end().catch(()=>{});}}
 const result={schemaInstalled:true,manifest,controlMode:'shadow',liveOwners:0,restrictedLogins:3,encrypted:true,customerDataRead:false,messagesSent:0};console.log(JSON.stringify(result));return result;
}
export async function prepareCollectionsLiveFromRailway(env=process.env,deps={}){
 try{return await prepareCollectionsLiveInternal(env,deps);}catch(error){
  if(/^Instalación de cartera no acreditada \([a-z_]+(?:_[0-9A-Z]{5}|_UNKNOWN)?\)\.$/.test(error?.message??''))throw error;
  throw fail('configuration',state(error));
 }
}
