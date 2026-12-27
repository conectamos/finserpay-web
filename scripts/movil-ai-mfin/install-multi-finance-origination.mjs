import { createHash, X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { checkServerIdentity } from 'node:tls';
import { normalizeCaFingerprint, openVerifiedDatabaseTls } from './database-ca.mjs';
import { createScramVerifier } from './provision-database-logins.mjs';

const prefix = 'FINSER_MFIN_ORIGINATION_';
const baseCommit = 'fa3224dcceec9ad71c6fff95f03925842f16c8bd';
const schema = 'finser_movil_origination';
const owner = `${schema}_owner`;
const writer = `${schema}_writer`;
const scopeRegistrar = `${schema}_scope_registrar`;
const documentRegistrar = `${schema}_document_registrar`;
const roles = [owner, writer, scopeRegistrar, documentRegistrar];
const writerLogin = `${schema}_writer_login`;
const tables = ['scope_authority', 'scope_revocation', 'authorization_document', 'invitation', 'decision', 'capture'];
const registryTables = tables.slice(0, 3);
const manifestTable = `${schema}.install_manifest`;
const approvedDocuments = [
  {kind:'act',version:'finser-multientidad-v1',digest:'c67cc92ce5bec6200b5fea8e6ee30b7b9b2cbd73d5ce8097342a50571a978b6a'},
  {kind:'notice',version:'finser-originacion-multientidad-privacidad-v1',digest:'4fe3fd3c087285c5e833021726850025b5b6bbfbc928c7dd2b9792762a038923'},
];
const scopeReaders = ['resolve_invite_scope', 'resolve_token_scope', 'resolve_status_scope'];
const securityDefiners = ['scope_authorized', ...scopeReaders];
const writerFunctions = ['scope_authorized', 'scope_matches', ...scopeReaders];
const internalFunctions = ['resolve_scope', 'reject_mutation', 'lock_registry_append', 'validate_invitation', 'validate_decision', 'validate_capture'];
const captureMetadata = ['request_ref', 'consent_receipt_ref', 'receipt_ref', 'field_count', 'received_at', 'sealed_digest'];
const policyBoundary = [
  ['scope_authority','authority_owner_read','r',owner], ['scope_authority','authority_registrar_append','a',scopeRegistrar],
  ['scope_revocation','revocation_owner_read','r',owner], ['scope_revocation','revocation_registrar_append','a',scopeRegistrar],
  ['authorization_document','document_owner_read','r',owner], ['authorization_document','document_registrar_append','a',documentRegistrar],
  ['invitation','invitation_scope','*',writer], ['invitation','invitation_owner_resolve','r',owner],
  ['decision','decision_scope','*',writer], ['capture','capture_scope','*',writer],
];
const triggerBoundary = [
  ...tables.map(name=>[name,`${name}_immutable`,'reject_mutation',58]),
  ['scope_authority','scope_authority_append','lock_registry_append',7], ['scope_revocation','scope_revocation_append','lock_registry_append',7],
  ...['invitation','decision','capture'].map(name=>[name,`${name}_validate`,`validate_${name}`,7]),
];
const disabled = [
  'FINSER_MFIN_CAPTURE_ENABLED', 'FINSER_MFIN_INSTITUTION_BINDINGS_ENABLED', 'FINSER_MFIN_VERIFIED_RESULTS_ENABLED',
  'FINSER_MFIN_CALLBACKS_ENABLED', 'FINSER_MFIN_OUTBOX_POLL_ENABLED', 'FINSER_MOVIL_CONTINUATION_ENABLED',
  'FINSER_MOVIL_INDIVIDUAL_PROOF_ENABLED', 'FINSER_MFIN_PREEXISTING_RETURN_ENABLED', 'FINSER_MFIN_PREEXISTING_QUOTE_ENABLED',
  'FINSER_MFIN_PRINCIPAL_PROVISIONING_ENABLED', 'FINSER_MFIN_REUSE_SCHEMA_INSTALL_ENABLED', 'FINSER_MFIN_ROLE_BOOTSTRAP_ENABLED',
  'FINSER_MFIN_SCHEMA_REGISTER_PRINCIPAL_ENABLED', 'FINSER_MFIN_PREINQUIRY_CONSENT_ENABLED',
  'FINSER_MFIN_CONSENT_ARCHIVE_SCHEMA_INSTALL_ENABLED', 'FINSER_MFIN_HOLDER_DATA_REVIEW_EXECUTE_ENABLED',
  'FINSER_MFIN_HOLDER_DATA_REVIEW_RESOLUTION_EXECUTE_ENABLED', 'FINSER_MFIN_HOLDER_IMEI_STATUS_INSTALL_ENABLED',
  'FINSER_MFIN_DELIVERY_STATUS_INSTALL_ENABLED', 'FINSER_MFIN_DELIVERY_STATUS_STEP5_UPGRADE_ENABLED',
  'FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_INSTALL_ENABLED', 'FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_ENABLED',
];
const conflictingInstallCommits = ['FINSER_MFIN_SCHEMA_INSTALL_COMMIT', 'FINSER_MFIN_HOLDER_DATA_INSTALL_COMMIT'];
const commitPattern = /^[a-f0-9]{40}$/;
const safeValidationStages = new Set([
  'catalog','roles','writer-membership','schema-owner','schema-grants','schema-relations','table-boundary','policy-boundary',
  'trigger-boundary','table-grants','outside-grants','routine-boundary','outside-routines','pre-role-routines','authorization-documents',
  'schema-not-empty','release','writer-verifier','storage-provision-gate','database-owner','incomplete-install','manifest-mismatch',
  'database-target','official-ca','official-database-configuration','writer-target','writer-tls','writer-login',
]);
const safeExecutionPhases = new Set([
  'owner-tls','transaction-begin','transaction-setup','transaction-install','transaction-commit','owner-catalog','schema-lock',
  'schema-artifact','manifest-read','schema-ddl','manifest-write','preprovision-verification','writer-provision','document-seed',
  'postflight-verification','writer-tls-post-commit','writer-login-before-role','writer-login-role-assumption','writer-login-after-role',
]);
const safeErrors = new WeakSet();
const fail = stage => {
  const error=new Error(`Instalación aislada de originación multientidad no acreditada (${stage}).`);
  if(safeValidationStages.has(stage))safeErrors.add(error);
  return error;
};
function diagnostic(error,phase) {
  if(safeErrors.has(error))return error;
  const safePhase=safeExecutionPhases.has(phase)?phase:'transaction-install';
  const state=typeof error?.code==='string'&&/^[0-9A-Z]{5}$/.test(error.code)&&['ERROR','FATAL','PANIC'].includes(error.severity)?error.code:'unavailable';
  const safe=new Error(`Instalación aislada de originación multientidad no acreditada (${safePhase}, SQLSTATE=${state}).`);
  safeErrors.add(safe);
  return safe;
}
async function atPhase(phase,operation) {
  try{return await operation()}catch(error){throw diagnostic(error,phase)}
}
const sha = value => createHash('sha256').update(value, 'utf8').digest('hex');
const normalizedSql = value => value.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
const one = async (tx, sql, args = []) => {
  const { rows } = await tx.query(sql, args);
  if (rows.length !== 1) throw fail('catalog');
  return rows[0];
};

/** An exact release pin selects this schema-only branch. It cannot activate the originator. */
export function selectsMultiFinanceOriginationRelease(env) {
  return !!env[prefix+'SCHEMA_INSTALL_COMMIT'] ||
    ['SCHEMA_INSTALL_ENABLED', 'STORAGE_PROVISION_ENABLED', 'ENABLED', 'APPROVED'].some(key => ![undefined, '', 'false'].includes(env[prefix+key]));
}

export function verifyMultiFinanceOriginationRelease(env) {
  const commit = env[prefix+'SCHEMA_INSTALL_COMMIT'];
  const provisioning = env[prefix+'STORAGE_PROVISION_ENABLED']==='true';
  const checks = {
    'release-commit-format': commitPattern.test(commit ?? ''),
    'release-commit-match': commit === env.RAILWAY_GIT_COMMIT_SHA && commit !== baseCommit,
    'railway-project': env.RAILWAY_PROJECT_ID === '553ba125-2eaa-426a-9dba-f410db05d70c',
    'railway-environment': env.RAILWAY_ENVIRONMENT_ID === '80287179-736d-4d4e-85c1-69630c0ee732',
    'railway-service': env.RAILWAY_SERVICE_ID === '1c3af6e8-656e-4746-b097-9f046de1303e',
    'schema-only': env[prefix+'SCHEMA_INSTALL_ENABLED'] === 'true',
    'storage-provision-boolean': [undefined,'','false','true'].includes(env[prefix+'STORAGE_PROVISION_ENABLED']),
    'approved-document-pins': !provisioning || approvedDocuments.every(d=>env[prefix+'APPROVED_'+d.kind.toUpperCase()+'_VERSION']===d.version &&
      env[prefix+'APPROVED_'+d.kind.toUpperCase()+'_DIGEST']===d.digest),
    'originator-disabled': env[prefix+'ENABLED'] === 'false' && env[prefix+'APPROVED'] === 'false',
    'no-concurrent-install': conflictingInstallCommits.every(name => !env[name]),
    'financial-gates': disabled.every(name => [undefined, '', 'false'].includes(env[name])),
  };
  const rejected = Object.entries(checks).filter(([,pass]) => !pass).map(([name]) => name);
  if (rejected.length) throw fail(rejected.join(','));
  return provisioning ? {commit,provisioning:true} : {commit};
}

async function verifyRestrictedRoles(tx, provisioning) {
  const {rows} = await tx.query(`SELECT r.rolname, r.rolcanlogin,
    NOT(r.rolinherit OR r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication) AS limited,
    (SELECT count(*)::int FROM pg_auth_members m WHERE m.member=r.oid) AS member_of,
    (SELECT count(*)::int FROM pg_auth_members m WHERE m.roleid=r.oid) AS members
    FROM pg_roles r WHERE r.rolname=ANY($1::text[])`, [[...roles,writerLogin]]);
  const expectedRoles=provisioning?[...roles,writerLogin]:roles;
  if (rows.length !== expectedRoles.length || rows.some(r => !expectedRoles.includes(r.rolname) || r.rolcanlogin!==(r.rolname===writerLogin) ||
    r.limited !== true || r.member_of!==(r.rolname===writerLogin?1:0) || r.members!==(provisioning&&r.rolname===writer?1:0))) {
    throw fail('roles');
  }
  if(provisioning){
    const membership=await one(tx,`SELECT m.admin_option,m.inherit_option,m.set_option FROM pg_auth_members m
      JOIN pg_roles member ON member.oid=m.member JOIN pg_roles parent ON parent.oid=m.roleid
      WHERE member.rolname=$1 AND parent.rolname=$2`,[writerLogin,writer]);
    if(membership.admin_option||membership.inherit_option||!membership.set_option)throw fail('writer-membership');
  }
  const metadata = await one(tx, `SELECT pg_get_userbyid(n.nspowner) AS owner,
    NOT EXISTS(SELECT 1 FROM aclexplode(COALESCE(n.nspacl,acldefault('n',n.nspowner))) acl WHERE acl.grantee=0) AS private
    FROM pg_namespace n WHERE n.nspname=$1`, [schema]);
  if (metadata.owner !== owner || metadata.private !== true) throw fail('schema-owner');
  const {rows:grants} = await tx.query(`SELECT r.rolname,
    has_schema_privilege(r.oid,n.oid,'USAGE') AS usable,has_schema_privilege(r.oid,n.oid,'CREATE') AS creatable
    FROM pg_roles r CROSS JOIN pg_namespace n WHERE r.rolname=ANY($1::text[]) AND n.nspname=$2`, [expectedRoles.slice(1),schema]);
  if (grants.length !== expectedRoles.length-1 || grants.some(g => g.usable!==(g.rolname!==writerLogin) || g.creatable)) throw fail('schema-grants');
}

async function verifyTables(tx, provisioning) {
  const {rows:relations} = await tx.query(`SELECT c.relname,c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=$1 AND c.relkind IN ('r','p','v','m','f')`,[schema]);
  if (relations.length!==tables.length+1 || relations.some(r=>r.relkind!=='r' || ![...tables,'install_manifest'].includes(r.relname))) throw fail('schema-relations');
  const {rows} = await tx.query(`SELECT c.relname,pg_get_userbyid(c.relowner) AS owner,
    c.relrowsecurity AND c.relforcerowsecurity AS rls,
    (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid=c.oid) AS policies,
    (SELECT count(*)::int FROM pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal) AS triggers,
    (SELECT count(*)::int FROM pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal AND t.tgenabled IN ('O','A')) AS enabled,
    NOT row_security_active(c.oid::regclass) AS owner_can_count
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=$1 AND c.relname=ANY($2::text[]) AND c.relkind='r'`, [schema,tables]);
  if (rows.length !== tables.length || rows.some(t => t.owner !== owner || !t.rls || !t.owner_can_count ||
    t.policies !== (registryTables.includes(t.relname) || t.relname==='invitation' ? 2 : 1) ||
    t.triggers !== (t.relname==='authorization_document' ? 1 : 2) || t.enabled !== t.triggers)) {
    throw fail('table-boundary');
  }
  const {rows:policies} = await tx.query(`SELECT c.relname,p.polname,p.polcmd,p.polpermissive,
    ARRAY(SELECT pg_get_userbyid(role_id)::text FROM unnest(p.polroles) role_id) AS role_names,
    p.polqual IS NOT NULL AS has_using,p.polwithcheck IS NOT NULL AS has_check
    FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1`,[schema]);
  if (policies.length!==policyBoundary.length || policyBoundary.some(([name,policy,command,role])=>{
    const actual=policies.find(p=>p.relname===name&&p.polname===policy);
    return !actual || actual.polcmd!==command || !actual.polpermissive || actual.role_names?.length!==1 || actual.role_names[0]!==role ||
      actual.has_using!==(command!=='a') || actual.has_check!==(command!=='r');
  })) throw fail('policy-boundary');
  const {rows:triggers} = await tx.query(`SELECT c.relname,t.tgname,p.proname,ns.nspname AS routine_schema,t.tgtype::int AS trigger_type
    FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace ns ON ns.oid=p.pronamespace WHERE n.nspname=$1 AND NOT t.tgisinternal`,[schema]);
  if (triggers.length!==triggerBoundary.length || triggerBoundary.some(([name,trigger,routine,type])=>{
    const actual=triggers.find(t=>t.relname===name&&t.tgname===trigger);
    return !actual || actual.proname!==routine || actual.routine_schema!==schema || actual.trigger_type!==type;
  })) throw fail('trigger-boundary');
  const {rows:grants} = await tx.query(`SELECT r.rolname,c.relname,
    has_table_privilege(r.oid,c.oid,'SELECT') AS read,has_table_privilege(r.oid,c.oid,'INSERT') AS append,
    has_any_column_privilege(r.oid,c.oid,'INSERT') AS column_append,
    has_table_privilege(r.oid,c.oid,'UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES') OR has_any_column_privilege(r.oid,c.oid,'UPDATE,REFERENCES') AS destructive,
    ARRAY(SELECT a.attname::text FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
          AND has_column_privilege(r.oid,c.oid,a.attnum,'SELECT') ORDER BY a.attnum) AS readable_columns,
    (SELECT count(*)::int FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped) AS column_count
    FROM pg_roles r CROSS JOIN pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE r.rolname=ANY($1::text[]) AND n.nspname=$2 AND c.relname=ANY($3::text[])`,[provisioning?[...roles.slice(1),writerLogin]:roles.slice(1),schema,tables]);
  if (grants.length !== (roles.length-1+Number(provisioning))*tables.length) throw fail('table-grants');
  for (const g of grants) {
    const read = g.rolname === writer && ['invitation','decision'].includes(g.relname);
    const append = g.rolname === writer && !registryTables.includes(g.relname) ||
      g.rolname === scopeRegistrar && ['scope_authority','scope_revocation'].includes(g.relname) ||
      g.rolname === documentRegistrar && g.relname === 'authorization_document';
    const columnList = (g.readable_columns ?? []).slice().sort();
    const columnsMatch = read ? columnList.length === g.column_count :
      g.rolname === writer && g.relname === 'capture' ? JSON.stringify(columnList) === JSON.stringify(captureMetadata.slice().sort()) : columnList.length === 0;
    if (g.read !== read || g.append !== append || g.column_append !== append || g.destructive || !columnsMatch) throw fail('table-grants');
  }
}

async function verifyIsolation(tx, provisioning) {
  const allRoles=provisioning?[...roles,writerLogin]:roles;
  // The dedicated roles cannot reach any other application relation, including the
  // installation receipt. Public catalog metadata is intentionally excluded.
  const outside = await one(tx, `SELECT EXISTS(SELECT 1 FROM pg_roles r CROSS JOIN pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE r.rolname=ANY($1::text[]) AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%'
    AND n.nspname NOT LIKE 'pg_temp%' AND c.relkind IN ('r','p','v','m','f') AND (n.nspname<>$2 OR c.relname<>ALL($3::text[]))
    AND (has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES') OR
          has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) AS exposed`, [allRoles,schema,tables]);
  if (outside.exposed !== false) throw fail('outside-grants');
  const {rows:functions} = await tx.query(`SELECT p.proname,p.prosecdef,p.proconfig,pg_get_userbyid(p.proowner) AS owner,
    has_function_privilege($2,p.oid,'EXECUTE') AS writer_execute,has_function_privilege($3,p.oid,'EXECUTE') AS scope_execute,
    has_function_privilege($4,p.oid,'EXECUTE') AS document_execute
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1 AND p.prokind='f'`,[schema,writer,scopeRegistrar,documentRegistrar]);
  const expectedFunctions = [...writerFunctions,...internalFunctions];
  if (functions.length!==expectedFunctions.length || functions.some(f => f.owner !== owner || f.prosecdef !== securityDefiners.includes(f.proname) ||
    f.writer_execute !== writerFunctions.includes(f.proname) || f.scope_execute || f.document_execute ||
    !f.proconfig?.includes('search_path=pg_catalog, pg_temp')) || expectedFunctions.some(name => functions.filter(f => f.proname===name).length!==1)) {
    throw fail('routine-boundary');
  }
  const outsideDefiner = await one(tx, `SELECT EXISTS(SELECT 1 FROM pg_roles r CROSS JOIN pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE r.rolname=ANY($1::text[]) AND n.nspname<>$2 AND n.nspname NOT IN ('pg_catalog','information_schema') AND p.prosecdef
    AND p.prorettype<>'trigger'::regtype AND has_function_privilege(r.oid,p.oid,'EXECUTE')) AS exposed`,[allRoles,schema]);
  if (outsideDefiner.exposed !== false) throw fail('outside-routines');
  if(provisioning){
    const beforeRole=await one(tx,`SELECT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname=$1 AND has_function_privilege($2,p.oid,'EXECUTE')) AS exposed`,[schema,writerLogin]);
    if(beforeRole.exposed)throw fail('pre-role-routines');
  }
}

function verifyDocumentPayload(documents) {
  if(!Array.isArray(documents)||documents.length!==approvedDocuments.length)throw fail('authorization-documents');
  for(const expected of approvedDocuments){
    const doc=documents.find(d=>d?.kind===expected.kind);
    if(!doc||doc.version!==expected.version||doc.digest!==expected.digest||typeof doc.canonical_content!=='string'||sha(doc.canonical_content)!==doc.digest)throw fail('authorization-documents');
  }
  return approvedDocuments.map(expected=>documents.find(d=>d.kind===expected.kind));
}

async function verifyEmpty(tx,documents) {
  const counts = await one(tx, `SELECT ${tables.map(name=>`(SELECT count(*)::int FROM ${schema}.${name}) AS ${name}`).join(',')}`);
  if (Object.keys(counts).length !== tables.length || tables.some(name=>counts[name] !== (name==='authorization_document'?(documents?.length??0):0))) throw fail('schema-not-empty');
  if(documents){
    const stored=(await tx.query(`SELECT kind,version,digest,canonical_content FROM ${schema}.authorization_document ORDER BY kind`)).rows;
    verifyDocumentPayload(stored);
  }
  return counts;
}

/** Must run within the transaction on the exact authenticated owner TLS session. */
export async function installMultiFinanceOriginationSchema(tx, {commit,provisioning=false,documents,verifier}) {
  if (!commitPattern.test(commit??'') || commit===baseCommit) throw fail('release');
  if(provisioning){
    documents=verifyDocumentPayload(documents);
    if(!/^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/.test(verifier??''))throw fail('writer-verifier');
  }else if(documents||verifier)throw fail('storage-provision-gate');
  const privileges = await atPhase('owner-catalog',()=>one(tx, `SELECT current_user=session_user AND (rolsuper OR rolbypassrls) AND (rolsuper OR rolcreaterole) AS allowed
    FROM pg_roles WHERE rolname=current_user`));
  if (privileges.allowed !== true) throw fail('database-owner');
  await atPhase('schema-lock',()=>tx.query("SELECT pg_advisory_xact_lock(hashtext('finser-multi-finance-origination-schema-v1'))"));
  const sql = normalizedSql(await atPhase('schema-artifact',()=>readFile(new URL('./multi-finance-origination-schema.sql', import.meta.url),'utf8')));
  const manifest = sha(sql);
  const state = await atPhase('owner-catalog',()=>one(tx, `SELECT to_regnamespace($1) IS NOT NULL AS schema_exists,to_regclass($2) IS NOT NULL AS manifest_exists,
    EXISTS(SELECT 1 FROM pg_roles WHERE rolname=ANY($3::text[])) AS roles_exist`,[schema,manifestTable,[...roles,writerLogin]]));
  if (state.manifest_exists) {
    if (!state.schema_exists || !state.roles_exist) throw fail('incomplete-install');
    const previous = await atPhase('manifest-read',()=>one(tx, `SELECT manifest_sha256,release_commit FROM ${manifestTable} WHERE id=1`));
    if (previous.manifest_sha256!==manifest || previous.release_commit!==commit) throw fail('manifest-mismatch');
  } else {
    if (state.schema_exists || state.roles_exist) throw fail('incomplete-install');
    await atPhase('schema-ddl',()=>tx.exec(sql));
    await atPhase('manifest-write',async()=>{
      await tx.exec(`CREATE TABLE ${manifestTable}(id integer PRIMARY KEY CHECK(id=1),manifest_sha256 text NOT NULL,
        release_commit text NOT NULL,installed_at timestamptz NOT NULL DEFAULT now()); REVOKE ALL ON ${manifestTable} FROM PUBLIC`);
      await tx.query(`INSERT INTO ${manifestTable}(id,manifest_sha256,release_commit) VALUES(1,$1,$2)`,[manifest,commit]);
    });
  }
  const writerExists=(await atPhase('owner-catalog',()=>one(tx,'SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=$1) AS present',[writerLogin]))).present;
  if(provisioning&&!writerExists){
    await atPhase('preprovision-verification',async()=>{
      await verifyRestrictedRoles(tx,false);
      await verifyTables(tx,false);
      await verifyIsolation(tx,false);
      await verifyEmpty(tx,null);
    });
    await atPhase('writer-provision',async()=>{
      await tx.exec(`CREATE ROLE "${writerLogin}" LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${verifier}'`);
      await tx.exec(`GRANT "${writer}" TO "${writerLogin}" WITH INHERIT FALSE, SET TRUE`);
    });
    await atPhase('document-seed',async()=>{
      await tx.query(`SET LOCAL ROLE "${documentRegistrar}"`);
      for(const d of documents)await tx.query(`INSERT INTO ${schema}.authorization_document(kind,version,digest,canonical_content) VALUES($1,$2,$3,$4)`,
        [d.kind,d.version,d.digest,d.canonical_content]);
      await tx.query('RESET ROLE');
    });
  }
  const counts=await atPhase('postflight-verification',async()=>{
    await verifyRestrictedRoles(tx,provisioning);
    await verifyTables(tx,provisioning);
    await verifyIsolation(tx,provisioning);
    return verifyEmpty(tx,provisioning?documents:null);
  });
  return { installed: !state.manifest_exists, verified:true, manifest, counts, loginCreated:provisioning&&!writerExists,
    approvedDocumentsInstalled:provisioning };
}

function verifyOfficialDatabaseConfiguration(env, now) {
  try {
    const target = new URL(env.DATABASE_URL);
    if (!['postgres:','postgresql:'].includes(target.protocol) || !/^[a-z0-9.-]+\.railway\.internal$/i.test(target.hostname) ||
      !/^\/[a-zA-Z0-9_-]{1,80}$/.test(target.pathname) || !target.username || !target.password || target.hash) throw fail('database-target');
    const pin = normalizeCaFingerprint(env.FINSER_MFIN_EXPECTED_PG_CA_SHA256);
    const pem = env.FINSER_MFIN_PG_CA_PEM;
    if (typeof pem !== 'string' || /PRIVATE KEY|\0/i.test(pem) || (pem.match(/-----BEGIN CERTIFICATE-----/g)?.length ?? 0)!==1) throw fail('official-ca');
    const certificate = new X509Certificate(pem);
    if (!certificate.ca || !certificate.verify(certificate.publicKey) || normalizeCaFingerprint(certificate.fingerprint256) !== pin ||
      now < Date.parse(certificate.validFrom) || now >= Date.parse(certificate.validTo)) throw fail('official-ca');
    return { target, pin };
  } catch {
    throw fail('official-database-configuration');
  }
}

export function readOriginationStoragePlan(env,ownerUrl) {
  if(env[prefix+'STORAGE_PROVISION_ENABLED']!=='true'||env[prefix+'ENABLED']!=='false'||env[prefix+'APPROVED']!=='false')throw fail('storage-provision-gate');
  try{
    const ownerTarget=new URL(ownerUrl),target=new URL(env[prefix+'DATABASE_URL']);
    const password=decodeURIComponent(target.password),bytes=Buffer.from(password,'base64url');
    if(!['postgres:','postgresql:'].includes(target.protocol)||!ownerTarget.hostname.endsWith('.railway.internal')||
      target.hostname!==ownerTarget.hostname||(target.port||'5432')!==(ownerTarget.port||'5432')||target.pathname!==ownerTarget.pathname||target.search||target.hash||
      decodeURIComponent(target.username)!==writerLogin||!/^[A-Za-z0-9_-]{43}$/.test(password)||bytes.length!==32||bytes.toString('base64url')!==password||
      bytes.every(b=>b===0)||password===decodeURIComponent(ownerTarget.password))throw fail('writer-target');
    for(const [key,value] of Object.entries(env)){
      if(!key.endsWith('_DATABASE_URL')||key===prefix+'DATABASE_URL'||!value)continue;
      if(decodeURIComponent(new URL(value).password)===password)throw fail('writer-target');
    }
    return {target,password};
  }catch{throw fail('writer-target')}
}

async function verifyProvisionedWriterTls(plan,tls,createClient) {
  const {target,password}=plan;
  if(!tls.encrypted||!tls.hostnameVerified||!tls.caPem||!tls.leafFingerprint)throw fail('writer-tls');
  let peerVerified=false;
  const client=await atPhase('writer-tls-post-commit',()=>createClient({host:target.hostname,port:Number(target.port||5432),database:decodeURIComponent(target.pathname.slice(1)),
    user:writerLogin,password,connectionTimeoutMillis:5000,ssl:{ca:tls.caPem,rejectUnauthorized:true,checkServerIdentity:(host,certificate)=>{
      const error=checkServerIdentity(host,certificate);if(error)return error;
      try{
        if(host!==target.hostname||!certificate.raw||normalizeCaFingerprint(new X509Certificate(certificate.raw).fingerprint256)!==tls.leafFingerprint)throw fail('writer-tls');
        peerVerified=true;
      }catch{return fail('writer-tls')}
    }}}));
  try{
    await atPhase('writer-tls-post-commit',()=>client.connect());if(!peerVerified)throw fail('writer-tls');
    const before=await atPhase('writer-login-before-role',()=>one(client,`SELECT session_user::text AS login,current_user::text AS effective,current_database() AS database,
      EXISTS(SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl) AS encrypted,
      NOT has_schema_privilege(current_user,$1,'USAGE') AS requires_role`,[schema]));
    if(before.login!==writerLogin||before.effective!==writerLogin||before.database!==decodeURIComponent(target.pathname.slice(1))||!before.encrypted||!before.requires_role)throw fail('writer-login');
    await atPhase('writer-login-role-assumption',()=>client.query(`SET ROLE "${writer}"`));
    const after=await atPhase('writer-login-after-role',()=>one(client,`SELECT session_user::text AS login,current_user::text AS effective,
      row_security_active($1::regclass) AND row_security_active($2::regclass) AND row_security_active($3::regclass) AS rls,
      NOT has_column_privilege(current_user,$3,'ciphertext','SELECT') AS ciphertext_hidden,
      NOT has_table_privilege(current_user,$4,'SELECT,INSERT') AS document_hidden`,[`${schema}.invitation`,`${schema}.decision`,`${schema}.capture`,`${schema}.authorization_document`]));
    if(after.login!==writerLogin||after.effective!==writer||!after.rls||!after.ciphertext_hidden||!after.document_hidden)throw fail('writer-login');
    return {verified:true,encrypted:true,roleVerified:true,rlsVerified:true,ciphertextHidden:true};
  }catch(error){throw diagnostic(error,'writer-tls-post-commit')}
  finally{await client.end().catch(()=>{})}
}

/** No provider traffic, customer data read, runtime activation or LOGIN creation. */
export async function prepareMultiFinanceOriginationFromRailway(env=process.env,{createClient,now=Date.now(),
  readDocuments=async()=>JSON.parse(await readFile(new URL('./origination-documents.json',import.meta.url),'utf8'))}={}) {
  const release = verifyMultiFinanceOriginationRelease(env);
  const {target,pin} = verifyOfficialDatabaseConfiguration(env,now);
  let plan,documents;
  if(release.provisioning){
    plan=readOriginationStoragePlan(env,env.DATABASE_URL);
    try{documents=verifyDocumentPayload(await readDocuments())}
    catch{throw fail('authorization-documents')}
  }
  if (!createClient) {
    const { Client } = (await import('pg')).default;
    createClient = config => new Client(config);
  }
  const bootstrap = await atPhase('owner-tls',()=>createClient({host:target.hostname,port:Number(target.port||5432),database:decodeURIComponent(target.pathname.slice(1)),
    user:decodeURIComponent(target.username),password:decodeURIComponent(target.password),connectionTimeoutMillis:10_000}));
  let verified;
  try {
    await bootstrap.connect();
    verified = await openVerifiedDatabaseTls(bootstrap,env.DATABASE_URL,createClient,pin);
  } catch(error) {
    throw diagnostic(error,'owner-tls');
  } finally {
    await bootstrap.end().catch(()=>{});
  }
  const {client,...tls} = verified;
  let report;
  try {
    await atPhase('transaction-begin',()=>client.query('BEGIN'));
    try {
      await atPhase('transaction-setup',()=>client.query("SET LOCAL lock_timeout='5s'"));
      report = await atPhase('transaction-install',()=>installMultiFinanceOriginationSchema({query:(sql,args)=>client.query(sql,args),exec:sql=>client.query(sql)},
        plan?{...release,documents,verifier:createScramVerifier(plan.password)}:release));
      await atPhase('transaction-commit',()=>client.query('COMMIT'));
    } catch(error) {
      await client.query('ROLLBACK').catch(()=>{});
      throw diagnostic(error,'transaction-install');
    }
  } finally {
    await client.end().catch(()=>{});
  }
  const loginVerification=plan?await verifyProvisionedWriterTls(plan,tls,createClient):null;
  const result = {gate:'multi-finance-origination',schemaOnly:!release.provisioning,storageProvisioned:!!release.provisioning,enabled:false,approved:false,publicDatabaseCaVerified:true,
    hostnameVerified:tls.hostnameVerified,encrypted:tls.encrypted,...report,loginVerification};
  console.log(JSON.stringify(result));
  return result;
}
