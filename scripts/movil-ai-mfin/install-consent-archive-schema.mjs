import { createHash, X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { checkServerIdentity } from 'node:tls';
import { createScramVerifier } from './provision-database-logins.mjs';

export const archiveLogin='finser_movil_consent_archive_writer_login';
const writer='finser_movil_consent_archive_writer';
const reader='finser_movil_consent_archive_reader';
const preWriter='finser_mfin_preinquiry_writer';
const preDispatcher='finser_mfin_preinquiry_dispatcher';
const baseManifest='a8ea59bd2e78a39b4999d47f5b5ae10c70d33bbca97877c68cbfdd33389383b9';
const reuseManifest='0b9eb9d77b4472aec7757ebb4c16bde6cc8d30304931b89dbe92037fe8b31be2';
const groups=[writer,reader,preWriter,preDispatcher];
const allowedTables=[['finser_movil_capture','consent_archive_entry'],['finser_preinquiry','holder_decision'],['finser_preinquiry','inquiry_dispatch']];
const migrations=['consent-archive-schema.sql','preinquiry-consent-schema.sql'];
const unavailable=()=>new Error('No se acreditó la instalación segregada del archivo de consentimientos.');
const sha=value=>createHash('sha256').update(value).digest('hex');
const fp=value=>value.replaceAll(':','').toLowerCase();

/** Separate, exact one-login plan. No password is logged, interpolated into SQL or retained in the plan. */
export function readArchiveLoginPlan(env,ownerUrl){
  if(env.FINSER_MFIN_CONSENT_ARCHIVE_SCHEMA_INSTALL_ENABLED!=='true'||env.FINSER_MFIN_CONSENT_ARCHIVE_ENABLED!=='false'||env.FINSER_MFIN_PREINQUIRY_CONSENT_ENABLED!=='false')throw unavailable();
  const {password}=validateArchiveLoginTarget(env,ownerUrl);
  return {login:archiveLogin,group:writer,verifier:createScramVerifier(password)};
}

/** A connection-only verifier shared by schema installation and read-only activation. */
function validateArchiveLoginTarget(env,ownerUrl){
  const owner=new URL(ownerUrl),target=new URL(env.FINSER_MFIN_ARCHIVE_WRITER_DATABASE_URL);
  if(!['postgres:','postgresql:'].includes(target.protocol)||!owner.hostname.endsWith('.railway.internal')||
    target.hostname!==owner.hostname||(target.port||'5432')!==(owner.port||'5432')||target.pathname!==owner.pathname||target.search||target.hash||
    env.FINSER_MFIN_ARCHIVE_WRITER_LOGIN_ROLE!==archiveLogin||decodeURIComponent(target.username)!==archiveLogin)throw unavailable();
  const password=decodeURIComponent(target.password);
  if(!/^[A-Za-z0-9_-]{43}$/.test(password)||password===decodeURIComponent(owner.password))throw unavailable();
  for(const prefix of ['FINSER_MFIN_RUNTIME','FINSER_MFIN_WRITER','FINSER_MFIN_PRINCIPAL_PROVISIONER','FINSER_MFIN_PROVIDER_RECEIPT_WRITER']){
    const other=env[prefix+'_DATABASE_URL'];
    if(other&&decodeURIComponent(new URL(other).password)===password)throw unavailable();
  }
  return {password,target};
}

async function confirmPriorInstallation(tx){
  const [state]=(await tx.query(`SELECT to_regclass('finser_movil_capture.install_manifest') IS NOT NULL AS base,
    to_regclass('finser_movil_capture.reuse_consent_install_manifest') IS NOT NULL AS reuse`)).rows;
  if(state?.base!==true||state?.reuse!==true)throw unavailable();
  const [base]=(await tx.query('SELECT manifest_sha256 FROM finser_movil_capture.install_manifest WHERE id=1')).rows;
  const [reuse]=(await tx.query('SELECT manifest_sha256 FROM finser_movil_capture.reuse_consent_install_manifest WHERE id=1')).rows;
  if(base?.manifest_sha256!==baseManifest||reuse?.manifest_sha256!==reuseManifest)throw unavailable();
}

async function verifyRolesAndGrants(tx){
  const roles=(await tx.query(`SELECT rolname,rolcanlogin,NOT (rolinherit OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication) AS restricted,
    (SELECT count(*)::int FROM pg_auth_members m WHERE m.member=r.oid) AS member_of,
    (SELECT count(*)::int FROM pg_auth_members m WHERE m.roleid=r.oid) AS members,
    pg_has_role($2,rolname,'MEMBER') AS writer_login_member
    FROM pg_roles r WHERE rolname=ANY($1::text[])`,[[...groups,archiveLogin],archiveLogin])).rows;
  if(roles.length!==groups.length+1)throw unavailable();
  for(const role of roles){
    if(role.restricted!==true)throw unavailable();
    if(role.rolname===archiveLogin){if(role.rolcanlogin!==true||role.member_of!==1||role.members!==0)throw unavailable();}
    else if(role.rolcanlogin!==false||role.member_of!==0||role.members!==(role.rolname===writer?1:0)||role.writer_login_member!==(role.rolname===writer))throw unavailable();
  }
  // Verify the exact allowed capabilities and FORCE RLS on the three new tables.
  const tables=(await tx.query(`SELECT n.nspname AS schema,c.relname AS table,c.relrowsecurity AND c.relforcerowsecurity AS rls,
    (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid=c.oid) AS policies,
    (SELECT count(*)::int FROM pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal AND t.tgenabled IN ('O','A')) AS triggers
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE (n.nspname,c.relname) IN (('finser_movil_capture','consent_archive_entry'),('finser_preinquiry','holder_decision'),('finser_preinquiry','inquiry_dispatch'))`)).rows;
  if(tables.length!==3||tables.some(t=>t.rls!==true||t.policies!==(t.table==='consent_archive_entry'?2:1)||t.triggers!==(t.table==='consent_archive_entry'?3:2)))throw unavailable();
  const grants=(await tx.query(`SELECT r.rolname,n.nspname,c.relname,
    has_table_privilege(r.oid,c.oid,'SELECT') AS read,
    has_table_privilege(r.oid,c.oid,'INSERT') AS append,
    (has_table_privilege(r.oid,c.oid,'UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES') OR has_any_column_privilege(r.oid,c.oid,'UPDATE,REFERENCES')) AS destructive
    FROM pg_roles r CROSS JOIN pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE r.rolname=ANY($1::text[]) AND (n.nspname,c.relname) IN (('finser_movil_capture','consent_archive_entry'),('finser_preinquiry','holder_decision'),('finser_preinquiry','inquiry_dispatch'))`,[groups])).rows;
  if(grants.length!==groups.length*allowedTables.length)throw unavailable();
  for(const g of grants){
    const read=g.relname==='consent_archive_entry'?[writer,reader].includes(g.rolname):g.relname==='holder_decision'?[preWriter,preDispatcher].includes(g.rolname):g.rolname===preDispatcher;
    const append=g.relname==='consent_archive_entry'?g.rolname===writer:g.relname==='holder_decision'?g.rolname===preWriter:g.rolname===preDispatcher;
    if(g.read!==read||g.append!==append||g.destructive!==false)throw unavailable();
  }
  const [outside]=(await tx.query(`SELECT EXISTS (SELECT 1 FROM pg_roles r CROSS JOIN pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE r.rolname=ANY($1::text[]) AND n.nspname IN ('public','finser_movil_capture','finser_preinquiry') AND c.relkind IN ('r','p')
    AND (n.nspname,c.relname) NOT IN (('finser_movil_capture','consent_archive_entry'),('finser_preinquiry','holder_decision'),('finser_preinquiry','inquiry_dispatch'))
    AND (has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES') OR has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) AS exposed`,[groups])).rows;
  if(outside?.exposed!==false)throw unavailable();
  const [definers]=(await tx.query(`SELECT EXISTS(SELECT 1 FROM pg_roles r CROSS JOIN pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE r.rolname=ANY($1::text[]) AND n.nspname IN ('public','finser_movil_capture','finser_preinquiry')
    AND p.prosecdef AND p.prorettype<>'trigger'::regtype AND has_function_privilege(r.oid,p.oid,'EXECUTE')) AS exposed`,[[...groups,archiveLogin]])).rows;
  if(definers?.exposed!==false)throw unavailable();
}

/** Must run in the transaction owned by the previously verified TLS installer. */
export async function installConsentArchiveSchema(tx,commit,plan){
  if(!/^[a-f0-9]{40}$/.test(commit??'')||plan?.login!==archiveLogin||plan.group!==writer||!/^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/.test(plan.verifier))throw unavailable();
  const artifacts=await Promise.all(migrations.map(async name=>({name,sql:(await readFile(new URL(name,import.meta.url),'utf8')).replace(/\r\n/g,'\n')})));
  const manifest=sha(JSON.stringify(artifacts.map(({name,sql})=>[name,sha(sql)])));
  await tx.query("SELECT pg_advisory_xact_lock(hashtext('finser-mfin-consent-archive-schema-v1'))");
  await confirmPriorInstallation(tx);
  const [state]=(await tx.query(`SELECT to_regclass('finser_movil_capture.consent_archive_install_manifest') IS NOT NULL AS document,
    to_regclass('finser_movil_capture.consent_archive_entry') IS NOT NULL AS archive,to_regnamespace('finser_preinquiry') IS NOT NULL AS prequery,
    EXISTS(SELECT 1 FROM pg_roles WHERE rolname=ANY($1::text[])) AS roles`,[[...groups,archiveLogin]])).rows;
  if(state?.document){
    const [previous]=(await tx.query('SELECT manifest_sha256 FROM finser_movil_capture.consent_archive_install_manifest WHERE id=1')).rows;
    if(previous?.manifest_sha256!==manifest||!state.archive||!state.prequery||!state.roles)throw unavailable();
    await verifyRolesAndGrants(tx);
    return {installed:false,verified:true,manifest,priorBaseManifest:baseManifest,archiveLoginCreated:false};
  }
  if(state?.archive!==false||state?.prequery!==false||state?.roles!==false)throw unavailable();
  const [authority]=(await tx.query('SELECT rolsuper OR rolcreaterole AS allowed FROM pg_roles WHERE rolname=current_user')).rows;
  if(authority?.allowed!==true)throw unavailable();
  for(const item of artifacts)await tx.exec(item.sql);
  await tx.exec(`CREATE ROLE "${archiveLogin}" LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${plan.verifier}'`);
  await tx.exec(`GRANT "${writer}" TO "${archiveLogin}"`);
  await verifyRolesAndGrants(tx);
  const [counts]=(await tx.query(`SELECT (SELECT count(*)::int FROM finser_movil_capture.consent_archive_entry) AS archive,
    (SELECT count(*)::int FROM finser_preinquiry.holder_decision) AS decisions,(SELECT count(*)::int FROM finser_preinquiry.inquiry_dispatch) AS dispatches`)).rows;
  if(!counts||Object.values(counts).some(value=>value!==0))throw unavailable();
  await confirmPriorInstallation(tx);
  await tx.exec(`CREATE TABLE finser_movil_capture.consent_archive_install_manifest(id integer PRIMARY KEY CHECK(id=1),manifest_sha256 text NOT NULL,release_commit text NOT NULL,installed_at timestamptz NOT NULL DEFAULT now()); REVOKE ALL ON finser_movil_capture.consent_archive_install_manifest FROM PUBLIC`);
  await tx.query('INSERT INTO finser_movil_capture.consent_archive_install_manifest(id,manifest_sha256,release_commit) VALUES(1,$1,$2)',[manifest,commit]);
  return {installed:true,verified:true,manifest,priorBaseManifest:baseManifest,archiveLoginCreated:true};
}

/** Post-commit login verification requires the very same authenticated public TLS chain. No receipt or customer write. */
export async function verifyArchiveWriterTls({env,ownerUrl,tls,createClient}){
  const {target}=validateArchiveLoginTarget(env,ownerUrl),database=decodeURIComponent(target.pathname.slice(1));
  if(!tls?.encrypted||!tls.hostnameVerified||!tls.caPem||!tls.leafFingerprint)throw unavailable();
  let peerVerified=false;
  const client=createClient({host:target.hostname,port:Number(target.port||'5432'),database,user:archiveLogin,password:decodeURIComponent(target.password),
    ssl:{ca:tls.caPem,rejectUnauthorized:true,checkServerIdentity:(hostname,certificate)=>{
      const error=checkServerIdentity(hostname,certificate);if(error)return error;
      try{if(hostname!==target.hostname||!certificate.raw||fp(new X509Certificate(certificate.raw).fingerprint256)!==fp(tls.leafFingerprint))return unavailable();peerVerified=true;return undefined;}catch{return unavailable();}
    }},application_name:'finser-mfin-consent-archive-login-verification',connectionTimeoutMillis:5000});
  try{
    await client.connect();if(!peerVerified)throw unavailable();
    const [before]=(await client.query(`SELECT session_user::text AS login,current_user::text AS effective,current_database() AS database,
      EXISTS(SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl) AS encrypted`)).rows;
    if(before?.login!==archiveLogin||before.effective!==archiveLogin||before.database!==database||before.encrypted!==true)throw unavailable();
    await client.query(`SET ROLE "${writer}"`);
    const [after]=(await client.query(`SELECT current_user::text AS effective,session_user::text AS login,
      (has_table_privilege(current_user,'finser_movil_capture.consent_archive_entry','SELECT') AND has_table_privilege(current_user,'finser_movil_capture.consent_archive_entry','INSERT')) AS access,
      NOT has_table_privilege(current_user,'finser_movil_capture.consent_archive_entry','UPDATE,DELETE,TRUNCATE') AS immutable`)).rows;
    if(after?.effective!==writer||after.login!==archiveLogin||after.access!==true||after.immutable!==true)throw unavailable();
    return {verified:true,encrypted:true,roleVerified:true};
  }finally{await client.end().catch(()=>{});}
}

/** Activation never installs or changes anything. Only verified existing release, roles, and the exact authorized case. */
export async function verifyInstalledConsentArchive(tx,approved){
  const installedRelease='5d5bb53211d9e61fb775e3912bb5195049796112';
  const installedManifest='e227dede6a6ee75adc6ada6c81d9a7b0bdedc9e033cb8feef8bfe021f8b215db';
  const artifacts=await Promise.all(migrations.map(async name=>({name,sql:(await readFile(new URL(name,import.meta.url),'utf8')).replace(/\r\n/g,'\n')})));
  const manifest=sha(JSON.stringify(artifacts.map(({name,sql})=>[name,sha(sql)])));
  if(manifest!==installedManifest)throw unavailable();
  await confirmPriorInstallation(tx);
  const [previous]=(await tx.query('SELECT manifest_sha256,release_commit FROM finser_movil_capture.consent_archive_install_manifest WHERE id=1')).rows;
  if(previous?.manifest_sha256!==manifest||previous?.release_commit!==installedRelease)throw unavailable();
  await verifyRolesAndGrants(tx);
  const [principal]=(await tx.query(`SELECT finser_movil_capture.current_institutional_principal($1,$2,$3,clock_timestamp()) AS value`,[approved.actorRef,approved.operatorKeyId,approved.caseRef])).rows;
  const p=principal?.value;
  if(!p||p.actorRef!==approved.actorRef||p.fingerprint!==approved.operatorFingerprint||p.scope?.role!=='seller'||
    ![p.scope.allyId,p.scope.sedeId,p.scope.userId,p.scope.sellerId].every(value=>Number.isSafeInteger(value)&&value>0))throw unavailable();
  const [counts]=(await tx.query(`SELECT
    (SELECT count(*)::int FROM finser_movil_capture.consent_archive_entry) AS archive,
    (SELECT count(*)::int FROM finser_preinquiry.holder_decision) AS decisions,
    (SELECT count(*)::int FROM finser_preinquiry.inquiry_dispatch) AS dispatches,
    (SELECT count(*)::int FROM finser_movil_capture.consent_archive_entry WHERE case_ref=$1 AND scope_ref=$2 AND ally_id=$3
      AND consent_ref=$4 AND source_event_ref=$5 AND phase='decision' AND decision='granted' AND prior_event_ref IS NULL
      AND record#>>'{submission,actorRef}'=$6 AND record#>>'{submission,referralRef}'=$7
      AND record#>>'{scope,sedeId}'=$8 AND record#>>'{scope,userId}'=$9 AND record#>>'{scope,sellerId}'=$10 AND record#>>'{scope,role}'='seller'
      AND record#>>'{event,consentVersion}'='reuse-finser-v1' AND record#>>'{event,actDigest}'='e47283dc2cc237451c6aa4dc6f38a3c5881d64aacf6cc55c13272664e9128128'
      AND record->'holderBinding'='null'::jsonb) AS authorized_archive`,[approved.caseRef,approved.scopeRef,p.scope.allyId,approved.consentRef,approved.eventRef,approved.actorRef,approved.referralRef,String(p.scope.sedeId),String(p.scope.userId),String(p.scope.sellerId)])).rows;
  if(!counts||counts.decisions!==0||counts.dispatches!==0||![0,1].includes(counts.archive)||counts.authorized_archive!==counts.archive)throw unavailable();
  return {verified:true,manifest,priorBaseManifest:baseManifest,priorReuseManifest:reuseManifest,principalVerified:true,archiveCount:counts.archive,preinquiryDecisionCount:0,preinquiryDispatchCount:0};
}
