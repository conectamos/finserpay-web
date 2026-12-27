import {createHash,X509Certificate} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {checkServerIdentity} from 'node:tls';
import {normalizeCaFingerprint,openVerifiedDatabaseTls} from './database-ca.mjs';
import {createScramVerifier} from './provision-database-logins.mjs';
import {verifyInstalledConsentArchive} from './install-consent-archive-schema.mjs';

const writer='finser_movil_holder_intake_writer',login='finser_movil_holder_intake_writer_login';
const schema='finser_movil_capture';
const invitation=`${schema}.holder_intake_invitation`,submission=`${schema}.holder_intake_submission`,manifestTable=`${schema}.holder_intake_install_manifest`;
const commitPattern=/^[a-f0-9]{40}$/;
// This schema was already installed and verified on this exact release. The
// corrective application release must never rewrite its installation proof.
export const holderInstalledSchemaCommit='14529d03ae8243cede6dee7af5d7ba74f2e8b4a5';
const keyName=/^[A-Za-z0-9_-]{1,64}$/;
const digest=/^[a-f0-9]{64}$/;
const opaque=(kind,value)=>new RegExp(`^MFIN-${kind?kind+'-':''}[a-f0-9]{32}$`).test(value??'');
const sha=value=>createHash('sha256').update(value).digest('hex');
const fail=()=>new Error('No se acreditó la instalación segregada de recopilación de datos.');
const disabledFlags=['FINSER_MFIN_CAPTURE_ENABLED','FINSER_MFIN_INSTITUTION_BINDINGS_ENABLED','FINSER_MFIN_VERIFIED_RESULTS_ENABLED','FINSER_MFIN_CALLBACKS_ENABLED',
  'FINSER_MFIN_OUTBOX_POLL_ENABLED','FINSER_MOVIL_CONTINUATION_ENABLED','FINSER_MOVIL_INDIVIDUAL_PROOF_ENABLED','FINSER_MFIN_PREEXISTING_RETURN_ENABLED',
  'FINSER_MFIN_PREEXISTING_QUOTE_ENABLED','FINSER_MFIN_PRINCIPAL_PROVISIONING_ENABLED','FINSER_MFIN_REUSE_SCHEMA_INSTALL_ENABLED','FINSER_MFIN_ROLE_BOOTSTRAP_ENABLED',
  'FINSER_MFIN_SCHEMA_REGISTER_PRINCIPAL_ENABLED','FINSER_MFIN_PREINQUIRY_CONSENT_ENABLED','FINSER_MFIN_CONSENT_ARCHIVE_SCHEMA_INSTALL_ENABLED'];
const channels=['movil-holder-data-invite-to-finser','finser-holder-data-invite-receipt-to-movil','movil-holder-data-status-to-finser','finser-holder-data-status-to-movil'];

function keyBytes(value){
  if(typeof value!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(value))throw fail();
  const bytes=Buffer.from(value,'base64url');
  if(bytes.length!==32||bytes.toString('base64url')!==value||bytes.every(byte=>byte===0))throw fail();
  return value;
}
export function verifyHolderIntakeRelease(env){
  const installCommit=env.FINSER_MFIN_HOLDER_DATA_INSTALL_COMMIT,activateCommit=env.FINSER_MFIN_HOLDER_DATA_ACTIVATE_COMMIT;
  const installing=!!installCommit,commit=installing?installCommit:activateCommit;
  if(!commitPattern.test(commit??'')||commit!==env.RAILWAY_GIT_COMMIT_SHA||installing&&(activateCommit||commit!==holderInstalledSchemaCommit)||
    env.RAILWAY_PROJECT_ID!=='553ba125-2eaa-426a-9dba-f410db05d70c'||env.RAILWAY_ENVIRONMENT_ID!=='80287179-736d-4d4e-85c1-69630c0ee732'||
    env.RAILWAY_SERVICE_ID!=='1c3af6e8-656e-4746-b097-9f046de1303e'||!(installing?['false']:['false','true']).includes(env.FINSER_MFIN_HOLDER_DATA_INTAKE_ENABLED)||
    env.FINSER_MFIN_CONSENT_ARCHIVE_ENABLED!=='true'||env.FINSER_MFIN_SCHEMA_INSTALL_COMMIT||disabledFlags.some(name=>![undefined,'','false'].includes(env[name])))throw fail();
  const approved={caseRef:env.FINSER_MFIN_ARCHIVE_CASE_REF,scopeRef:env.FINSER_MFIN_ARCHIVE_SCOPE_REF,actorRef:env.FINSER_MFIN_ARCHIVE_ACTOR_REF,
    referralRef:env.FINSER_MFIN_ARCHIVE_REFERRAL_REF,operatorKeyId:env.FINSER_MFIN_ARCHIVE_OPERATOR_KEY_ID,operatorFingerprint:env.FINSER_MFIN_ARCHIVE_OPERATOR_FINGERPRINT,
    consentRef:env.FINSER_MFIN_ARCHIVE_EXPECTED_CONSENT_REF,eventRef:env.FINSER_MFIN_ARCHIVE_EXPECTED_EVENT_REF};
  if(!opaque('',approved.caseRef)||!opaque('V',approved.scopeRef)||!opaque('O',approved.actorRef)||!opaque('C',approved.consentRef)||!opaque('E',approved.eventRef)||
    !/^PILOT-FINANCE-REF-AUTO-TURN-[a-f0-9]{32}$/.test(approved.referralRef??'')||!keyName.test(approved.operatorKeyId??'')||!digest.test(approved.operatorFingerprint??'')||
    env.FINSER_MFIN_PUBLIC_ORIGIN!=='https://finserpay.com')throw fail();
  if(!installing){
    const keys=JSON.parse(env.FINSER_MFIN_HOLDER_DATA_KEYS_JSON??'null');
    if(!keys||Object.keys(keys).length!==channels.length||!keyName.test(env.FINSER_MFIN_HOLDER_DATA_ENCRYPTION_KEY_ID??''))throw fail();
    const secrets=channels.map(channel=>{const key=keys[channel];if(!key||!keyName.test(key.id))throw fail();return keyBytes(key.secret);});
    const ids=channels.map(channel=>keys[channel].id);
    if(new Set(ids).size!==ids.length||new Set([...secrets,keyBytes(env.FINSER_MFIN_HOLDER_DATA_TOKEN_KEY),keyBytes(env.FINSER_MFIN_HOLDER_DATA_ENCRYPTION_KEY)]).size!==channels.length+2)throw fail();
  }
  return {installing,commit,schemaReleaseCommit:holderInstalledSchemaCommit,intakeEnabled:env.FINSER_MFIN_HOLDER_DATA_INTAKE_ENABLED==='true',approved};
}

function targetFor(env,ownerUrl){
  const owner=new URL(ownerUrl),target=new URL(env.FINSER_MFIN_HOLDER_DATA_DATABASE_URL);
  const password=keyBytes(decodeURIComponent(target.password));
  if(!['postgres:','postgresql:'].includes(target.protocol)||!owner.hostname.endsWith('.railway.internal')||target.hostname!==owner.hostname||
    (target.port||'5432')!==(owner.port||'5432')||target.pathname!==owner.pathname||target.search||target.hash||decodeURIComponent(target.username)!==login||password===decodeURIComponent(owner.password))throw fail();
  for(const variable of ['FINSER_MFIN_RUNTIME_DATABASE_URL','FINSER_MFIN_WRITER_DATABASE_URL','FINSER_MFIN_PRINCIPAL_PROVISIONER_DATABASE_URL','FINSER_MFIN_PROVIDER_RECEIPT_WRITER_DATABASE_URL','FINSER_MFIN_ARCHIVE_WRITER_DATABASE_URL']){
    if(env[variable]&&password===decodeURIComponent(new URL(env[variable]).password))throw fail();
  }
  return {target,password};
}

async function verifyPermissions(tx){
  const roleRows=(await tx.query(`SELECT r.rolname,r.rolcanlogin,NOT(r.rolinherit OR r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication) AS limited,
    (SELECT count(*)::int FROM pg_auth_members m WHERE m.member=r.oid) AS member_of,
    (SELECT count(*)::int FROM pg_auth_members m WHERE m.roleid=r.oid) AS members FROM pg_roles r WHERE r.rolname=ANY($1::text[])`,[[writer,login]])).rows;
  if(roleRows.length!==2||roleRows.some(r=>r.limited!==true||r.rolcanlogin!==(r.rolname===login)||r.member_of!==(r.rolname===login?1:0)||r.members!==(r.rolname===writer?1:0)))throw fail();
  const tables=(await tx.query(`SELECT c.relname,c.relrowsecurity AND c.relforcerowsecurity AS rls,
     (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid=c.oid) AS policies,
     (SELECT count(*)::int FROM pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal AND t.tgenabled IN ('O','A')) AS triggers,
     has_table_privilege($1,c.oid,'INSERT') AS insertable,has_table_privilege($1,c.oid,'SELECT') AS table_read,
     NOT has_table_privilege($1,c.oid,'UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES') AS immutable
     FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$2 AND c.relname=ANY($3::text[])`,[writer,schema,['holder_intake_invitation','holder_intake_submission']])).rows;
  if(tables.length!==2||tables.some(t=>t.rls!==true||t.policies!==1||t.triggers!==2||t.insertable!==true||t.immutable!==true||t.table_read!==(t.relname==='holder_intake_invitation')))throw fail();
  const [columns]=(await tx.query(`SELECT bool_and(has_column_privilege($1,$2,c,'SELECT')) AS aggregate_read,
    bool_and(NOT has_column_privilege($1,$2,c2,'SELECT')) AS ciphertext_hidden FROM unnest($3::text[]) c CROSS JOIN unnest($4::text[]) c2`,[writer,submission,['request_ref','case_ref','ally_id','receipt_ref','field_count','received_at'],['key_id','iv','tag','ciphertext']])).rows;
  if(columns?.aggregate_read!==true||columns.ciphertext_hidden!==true)throw fail();
  const [outside]=(await tx.query(`SELECT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','finser_movil_capture','finser_preinquiry') AND c.relkind IN ('r','p')
    AND (n.nspname,c.relname) NOT IN (('finser_movil_capture','holder_intake_invitation'),('finser_movil_capture','holder_intake_submission'))
    AND (has_table_privilege($1,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES') OR has_any_column_privilege($1,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) AS exposed`,[writer])).rows;
  if(outside?.exposed!==false)throw fail();
  const definers=(await tx.query(`SELECT n.nspname,p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE p.prosecdef AND p.prorettype<>'trigger'::regtype AND n.nspname IN ('public','finser_movil_capture','finser_preinquiry') AND has_function_privilege($1,p.oid,'EXECUTE') ORDER BY p.proname`,[writer])).rows;
  if(definers.length!==2||definers.some(p=>p.nspname!==schema||!['current_institutional_principal','holder_intake_archive_matches'].includes(p.proname)))throw fail();
}

export async function installOrVerifyHolderIntake(tx,{installing,commit,schemaReleaseCommit,approved,verifier}){
  if(schemaReleaseCommit!==holderInstalledSchemaCommit||!commitPattern.test(commit??'')||installing&&commit!==schemaReleaseCommit)throw fail();
  const [owner]=(await tx.query(`SELECT (rolsuper OR rolbypassrls) AND (rolsuper OR rolcreaterole) AS allowed FROM pg_roles WHERE rolname=current_user`)).rows;
  if(owner?.allowed!==true)throw fail();
  const archive=await verifyInstalledConsentArchive(tx,approved);
  if(archive.archiveCount!==1||archive.preinquiryDecisionCount!==0||archive.preinquiryDispatchCount!==0)throw fail();
  const sql=(await readFile(new URL('./holder-data-intake-schema.sql',import.meta.url),'utf8')).replace(/\r\n/g,'\n'),manifest=sha(sql);
  const [state]=(await tx.query(`SELECT to_regclass($1) IS NOT NULL AS document,to_regclass($2) IS NOT NULL AS invitation,to_regclass($3) IS NOT NULL AS submission,
    EXISTS(SELECT 1 FROM pg_roles WHERE rolname=ANY($4::text[])) AS roles`,[manifestTable,invitation,submission,[writer,login]])).rows;
  if(!state)throw fail();
  if(!state.document){
    if(!installing||state.invitation||state.submission||state.roles||!/^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/.test(verifier??''))throw fail();
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('finser-holder-data-intake-schema-v1'))");
    await tx.exec(sql);
    await tx.exec(`CREATE ROLE "${login}" LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${verifier}'`);
    await tx.exec(`GRANT "${writer}" TO "${login}"`);
    await tx.exec(`CREATE TABLE ${manifestTable}(id integer PRIMARY KEY CHECK(id=1),manifest_sha256 text NOT NULL,release_commit text NOT NULL,installed_at timestamptz NOT NULL DEFAULT now()); REVOKE ALL ON ${manifestTable} FROM PUBLIC`);
    await tx.query(`INSERT INTO ${manifestTable}(id,manifest_sha256,release_commit) VALUES(1,$1,$2)`,[manifest,commit]);
  }else{
    const [stored]=(await tx.query(`SELECT manifest_sha256,release_commit FROM ${manifestTable} WHERE id=1`)).rows;
    if(!state.invitation||!state.submission||!state.roles||stored?.manifest_sha256!==manifest||stored.release_commit!==schemaReleaseCommit)throw fail();
  }
  await verifyPermissions(tx);
  // The existing archive checks must still pass after the new isolated schema.
  const after=await verifyInstalledConsentArchive(tx,approved);
  if(after.archiveCount!==1||after.preinquiryDecisionCount!==0||after.preinquiryDispatchCount!==0)throw fail();
  const [counts]=(await tx.query(`SELECT (SELECT count(*)::int FROM ${invitation}) AS invitations,(SELECT count(*)::int FROM ${submission}) AS submissions`)).rows;
  if(!counts||counts.invitations!==0||counts.submissions!==0)throw fail();
  return {verified:true,installed:!state.document,manifest,archiveCount:after.archiveCount,invitations:counts.invitations,submissions:counts.submissions};
}

async function verifyWriterTls({env,ownerUrl,tls,createClient}){
  const {target,password}=targetFor(env,ownerUrl);let peerVerified=false,client;
  if(!tls.encrypted||!tls.hostnameVerified||!tls.caPem||!tls.leafFingerprint)throw fail();
  try{
    client=createClient({host:target.hostname,port:Number(target.port||'5432'),database:decodeURIComponent(target.pathname.slice(1)),user:login,password,
      ssl:{ca:tls.caPem,rejectUnauthorized:true,checkServerIdentity:(host,certificate)=>{const error=checkServerIdentity(host,certificate);if(error)return error;
        if(host!==target.hostname||!certificate.raw||normalizeCaFingerprint(new X509Certificate(certificate.raw).fingerprint256)!==normalizeCaFingerprint(tls.leafFingerprint))return fail();peerVerified=true;}},connectionTimeoutMillis:5000});
    await client.connect();if(!peerVerified)throw fail();
    const [before]=(await client.query(`SELECT session_user::text AS login,current_user::text AS role,EXISTS(SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl) AS encrypted`)).rows;
    if(before?.login!==login||before.role!==login||before.encrypted!==true)throw fail();
    await client.query(`SET ROLE "${writer}"`);
    const [after]=(await client.query(`SELECT session_user::text AS login,current_user::text AS role,
      row_security_active($1::regclass) AND row_security_active($2::regclass) AS rls,NOT has_column_privilege(current_user,$2,'ciphertext','SELECT') AS ciphertext_hidden`,[invitation,submission])).rows;
    if(after?.login!==login||after.role!==writer||after.rls!==true||after.ciphertext_hidden!==true)throw fail();
    return {encrypted:true,roleVerified:true,rlsVerified:true,ciphertextHidden:true};
  }catch{throw fail()}finally{if(client)await client.end().catch(()=>{})}
}

export async function prepareHolderIntakeFromRailway(env=process.env,{createClient}={}){
  const release=verifyHolderIntakeRelease(env),ownerUrl=env.DATABASE_URL,plan=targetFor(env,ownerUrl),pin=normalizeCaFingerprint(env.FINSER_MFIN_EXPECTED_PG_CA_SHA256);
  const configured=new X509Certificate(env.FINSER_MFIN_PG_CA_PEM??'');
  if(!configured.ca||!configured.verify(configured.publicKey)||normalizeCaFingerprint(configured.fingerprint256)!==pin)throw fail();
  if(!createClient){const {Client}=(await import('pg')).default;createClient=config=>new Client(config);}
  const bootstrap=createClient({connectionString:ownerUrl,connectionTimeoutMillis:10_000});let verified;
  try{await bootstrap.connect();verified=await openVerifiedDatabaseTls(bootstrap,ownerUrl,createClient,pin)}finally{await bootstrap.end().catch(()=>{})}
  const {client,...tls}=verified;let report;
  try{
    await client.query(release.installing?'BEGIN':'BEGIN READ ONLY');
    try{report=await installOrVerifyHolderIntake({query:(sql,params)=>client.query(sql,params),exec:sql=>client.query(sql)},{...release,verifier:release.installing?createScramVerifier(plan.password):null});await client.query('COMMIT');}
    catch{await client.query('ROLLBACK').catch(()=>{});throw fail()}
  }finally{await client.end().catch(()=>{})}
  const loginVerification=await verifyWriterTls({env,ownerUrl,tls,createClient});
  const result={gate:'holder-data-record-only',schemaOnly:release.installing,readOnly:!release.installing,intakeEnabled:release.intakeEnabled,installedSchemaReleaseCommit:release.schemaReleaseCommit,verified:true,publicDatabaseCaVerified:true,...report,loginVerification};
  console.log(JSON.stringify(result));return result;
}
