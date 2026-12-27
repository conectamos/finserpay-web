import {createHash,X509Certificate} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {checkServerIdentity} from 'node:tls'
import {normalizeCaFingerprint,openVerifiedDatabaseTls} from './database-ca.mjs'
import {createScramVerifier} from './provision-database-logins.mjs'
import {inspectFixtureMetaConfiguration,inspectFixtureOperationalKeys} from './fixture-flow-config.mjs'

const prefix='FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_'
const parent='1922cd4b0db3e2cd296d939742880aa1587508fb'
const database='finser_flow_fixture_lab',owner='finser_flow_fixture_owner',login='finser_flow_fixture_runtime',group='finser_flow_fixture_runtime_group'
const fail=stage=>Error('Instalación aislada de WhatsApp Flows no acreditada ('+stage+').')
const sha=value=>createHash('sha256').update(value).digest('hex')
const disabled=['FINSER_MFIN_CAPTURE_ENABLED','FINSER_MFIN_INSTITUTION_BINDINGS_ENABLED','FINSER_MFIN_VERIFIED_RESULTS_ENABLED',
  'FINSER_MFIN_CALLBACKS_ENABLED','FINSER_MFIN_OUTBOX_POLL_ENABLED','FINSER_MOVIL_CONTINUATION_ENABLED','FINSER_MOVIL_INDIVIDUAL_PROOF_ENABLED',
  'FINSER_MFIN_PREEXISTING_RETURN_ENABLED','FINSER_MFIN_PREEXISTING_QUOTE_ENABLED','FINSER_MFIN_PREINQUIRY_CONSENT_ENABLED',
  'FINSER_MFIN_SCHEMA_REGISTER_PRINCIPAL_ENABLED','FINSER_MFIN_ROLE_BOOTSTRAP_ENABLED','FINSER_MFIN_REUSE_SCHEMA_INSTALL_ENABLED',
  'FINSER_MFIN_CONSENT_ARCHIVE_SCHEMA_INSTALL_ENABLED','FINSER_MFIN_PRINCIPAL_PROVISIONING_ENABLED','FINSER_MFIN_HOLDER_DATA_REVIEW_EXECUTE_ENABLED',
  'FINSER_MFIN_HOLDER_DATA_REVIEW_RESOLUTION_EXECUTE_ENABLED','FINSER_MFIN_HOLDER_IMEI_STATUS_INSTALL_ENABLED']

/** Static condition labels only: no value, key material, scope identifier or
 * deployment metadata is interpolated into the diagnostic. */
export function diagnoseFixtureRelease(env){
  const commit=env[prefix+'RELEASE_COMMIT']
  const boolean=value=>value==='true'||value==='false'
  const checks={
    'release-commit-format':/^[a-f0-9]{40}$/.test(commit??''),
    'release-commit-not-base':commit!==parent,
    'release-commit-match':commit===env.RAILWAY_GIT_COMMIT_SHA,
    'railway-project':env.RAILWAY_PROJECT_ID==='553ba125-2eaa-426a-9dba-f410db05d70c',
    'railway-environment':env.RAILWAY_ENVIRONMENT_ID==='80287179-736d-4d4e-85c1-69630c0ee732',
    'railway-service':env.RAILWAY_SERVICE_ID==='1c3af6e8-656e-4746-b097-9f046de1303e',
    'fixture-install-boolean':boolean(env[prefix+'INSTALL_ENABLED']),
    'fixture-enabled-boolean':boolean(env[prefix+'ENABLED']),
    'fixture-approved-boolean':boolean(env[prefix+'APPROVED']),
    'fixture-institution-boolean':boolean(env[prefix+'INSTITUTION_ENABLED']),
    'fixture-origin':env[prefix+'ORIGIN']==='https://finserpay.com',
  }
  const failedChecks=Object.entries(checks).filter(([,passed])=>!passed).map(([label])=>label)
  const blockingFlags=disabled.filter(key=>![undefined,'','false'].includes(env[key]))
  return {passed:failedChecks.length===0&&blockingFlags.length===0,failedChecks,blockingFlags}
}
class FixtureReleaseDiagnostic extends Error{
  constructor(report){
    // The lists have been constructed exclusively from the constant labels
    // and disabled gate names above. Never include any environment value.
    super('Instalación aislada de WhatsApp Flows no acreditada (release). '+JSON.stringify({failedChecks:report.failedChecks,blockingFlags:report.blockingFlags}))
    this.name='FixtureReleaseDiagnostic'
  }
}

function parseReleaseValue(stage,operation){
  try{return operation()}catch{throw fail(stage)}
}

export function verifyFixtureRelease(env,now=new Date()){
  const commit=env[prefix+'RELEASE_COMMIT'],installing=env[prefix+'INSTALL_ENABLED']==='true'
  const diagnostic=diagnoseFixtureRelease(env)
  if(!diagnostic.passed)throw new FixtureReleaseDiagnostic(diagnostic)
  const enabled=env[prefix+'ENABLED']==='true',approved=env[prefix+'APPROVED']==='true',institution=env[prefix+'INSTITUTION_ENABLED']==='true'
  if(installing&&(enabled||approved||institution)||enabled!==approved||!enabled&&institution)throw fail('gates')
  const expiresAt=env[prefix+'EXPIRES_AT'],until=Date.parse(expiresAt??'')
  if(!Number.isFinite(until)||new Date(until).toISOString()!==expiresAt||until<=now.getTime()||until-now.getTime()>86400_000)throw fail('expiry')
  if(enabled){
    const meta=inspectFixtureMetaConfiguration(env,now)
    if(!meta.configuration)throw fail(meta.reason)
    const keys=inspectFixtureOperationalKeys(env,institution)
    if(keys!=='verified')throw fail(keys)
  }
  if(!/^LAB-WF-[A-F0-9]{12}$/.test(env[prefix+'CASE_REF']??'')||!/^LAB-FLOW-REQ-[a-f0-9]{32}$/.test(env[prefix+'REQUEST_REF']??'')||
    !/^LAB-RECIPIENT-[a-f0-9]{32}$/.test(env[prefix+'RECIPIENT_REF']??''))throw fail('scope')
  const source=parseReleaseValue('source-url-format',()=>new URL(env.DATABASE_URL))
  const target=parseReleaseValue('fixture-url-format',()=>new URL(env[prefix+'DATABASE_URL']))
  const sourcePassword=parseReleaseValue('source-url-encoding',()=>decodeURIComponent(source.password))
  const targetUsername=parseReleaseValue('fixture-url-encoding',()=>decodeURIComponent(target.username))
  const password=parseReleaseValue('fixture-url-encoding',()=>decodeURIComponent(target.password))
  const mode=env[prefix+'DATABASE_MODE']??'dedicated-database',scoped=mode==='scoped-schema'
  const actualDatabase=scoped?env[prefix+'DATABASE_NAME']:database
  if(!['postgres:','postgresql:'].includes(source.protocol)||!['postgres:','postgresql:'].includes(target.protocol)||!source.hostname.endsWith('.railway.internal')||
      !['dedicated-database','scoped-schema'].includes(mode)||!/^[A-Za-z0-9_-]{1,80}$/.test(actualDatabase??'')||
      (scoped?(source.pathname!=='/'+actualDatabase||actualDatabase===database||env[prefix+'DATABASE_HOST']!==source.hostname):source.pathname==='/'+database)||
      target.pathname!=='/'+actualDatabase||target.hostname!==source.hostname||(target.port||'5432')!==(source.port||'5432')||
      targetUsername!==login||target.search||target.hash)throw fail('database')
  if(!/^[A-Za-z0-9_-]{43}$/.test(password)||Buffer.from(password,'base64url').length!==32||Buffer.from(password,'base64url').toString('base64url')!==password||
    password===sourcePassword)throw fail('password')
  for(const [key,value] of Object.entries(env)){
    if(!key.endsWith('_DATABASE_URL')||key===prefix+'DATABASE_URL'||!value)continue
    try{if(decodeURIComponent(new URL(value).password)===password)throw fail('password')}catch(error){if(error?.message?.startsWith('Instalación aislada'))throw error}
  }
  const pin=parseReleaseValue('official-ca-pin-format',()=>normalizeCaFingerprint(env.FINSER_MFIN_EXPECTED_PG_CA_SHA256))
  const configured=parseReleaseValue('official-ca-pem-format',()=>new X509Certificate(env.FINSER_MFIN_PG_CA_PEM??''))
  const officialCaVerified=parseReleaseValue('official-ca-verification',()=>configured.ca&&configured.verify(configured.publicKey)&&normalizeCaFingerprint(configured.fingerprint256)===pin&&
    now.getTime()>=Date.parse(configured.validFrom)&&now.getTime()<Date.parse(configured.validTo))
  if(!officialCaVerified)throw fail('official-ca-verification')
  const fixturePin=parseReleaseValue('fixture-ca-pin-format',()=>normalizeCaFingerprint(env[prefix+'PG_CA_SHA256']))
  const fixtureCa=parseReleaseValue('fixture-ca-pem-format',()=>new X509Certificate(env[prefix+'PG_CA_PEM']))
  if(fixturePin!==pin||fixtureCa.fingerprint256!==configured.fingerprint256)throw fail('fixture-ca-match')
  return {commit,installing,enabled,institution,source,target,pin,scoped,database:actualDatabase,
    scope:{caseRef:env[prefix+'CASE_REF'],requestRef:env[prefix+'REQUEST_REF'],recipientRef:env[prefix+'RECIPIENT_REF']}}
}

export async function inspectFixtureCluster(client){
  // This contains catalog metadata only; no operational table is read.
  const {rows:[row]}=await client.query(`SELECT
    current_database()<>$1 AS source_database,
    EXISTS(SELECT FROM pg_roles WHERE rolname=current_user AND rolsuper) AS administrator,
    EXISTS(SELECT FROM pg_database WHERE datname=$1) AS fixture_database,
    (SELECT count(*)::int FROM pg_roles WHERE rolname=ANY($2::text[])) AS fixture_roles,
    (SELECT count(*)::int FROM pg_database d WHERE d.datallowconn AND d.datname<>$1
      AND EXISTS(SELECT 1 FROM aclexplode(COALESCE(d.datacl,acldefault('d',d.datdba))) a WHERE a.grantee=0 AND a.privilege_type='CONNECT')) AS outside_public_connect
    `,[database,[owner,login]])
  if(!row||row.source_database!==true||row.administrator!==true||row.outside_public_connect!==0)throw fail('cluster-isolation')
  if((row.fixture_database===true&&row.fixture_roles!==2)||(row.fixture_database===false&&row.fixture_roles!==0))throw fail('partial-installation')
  return {existing:row.fixture_database===true}
}
async function inspectRoles(client){
  const {rows}=await client.query(`SELECT rolname,rolcanlogin,
    NOT(rolsuper OR rolcreatedb OR rolcreaterole OR rolinherit OR rolreplication OR rolbypassrls) AS restricted,
    NOT EXISTS(SELECT FROM pg_auth_members WHERE roleid=r.oid OR member=r.oid) AS no_memberships
    FROM pg_roles r WHERE rolname=ANY($1::text[])`,[[owner,login]])
  if(rows.length!==2||rows.some(r=>r.restricted!==true||r.no_memberships!==true||r.rolcanlogin!==(r.rolname===login)))throw fail('roles')
  const {rows:[check]}=await client.query(`SELECT EXISTS (SELECT FROM pg_database WHERE datname=$1 AND datdba=(SELECT oid FROM pg_roles WHERE rolname=$2) AND datallowconn) AS correct_database,
    has_database_privilege($3,$1,'CONNECT') AS can_connect,
    NOT EXISTS(SELECT FROM pg_database d WHERE datallowconn AND datname<>$1 AND has_database_privilege($3,d.oid,'CONNECT')) AS no_outside_connection,
    NOT EXISTS(SELECT FROM pg_database d, LATERAL aclexplode(COALESCE(datacl,acldefault('d',datdba))) a WHERE datname=$1 AND (a.grantee NOT IN ((SELECT oid FROM pg_roles WHERE rolname=$2),(SELECT oid FROM pg_roles WHERE rolname=$3)) OR a.grantee=(SELECT oid FROM pg_roles WHERE rolname=$3) AND (a.privilege_type<>'CONNECT' OR a.is_grantable))) AS database_acl
    `,[database,owner,login])
  if(!check||Object.values(check).some(value=>value!==true))throw fail('database-acl')
}
export async function createDedicatedFixtureDatabase(client,release){
  // Preflight has already confirmed no other database grants PUBLIC CONNECT.
  const verifier=createScramVerifier(decodeURIComponent(release.target.password))
  if(!/^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/.test(verifier))throw fail('role-verifier')
  await client.query('BEGIN')
  try{
    await client.query('CREATE ROLE '+owner+' NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS')
    await client.query('CREATE ROLE '+login+" LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '"+verifier+"'")
    await client.query('COMMIT')
  }catch{await client.query('ROLLBACK').catch(()=>{});throw fail('role-transaction')}
  // CREATE DATABASE cannot be transactional. Initially no connections are allowed.
  try{
    await client.query('CREATE DATABASE '+database+' OWNER '+owner+' TEMPLATE template0 ALLOW_CONNECTIONS false')
    await client.query('BEGIN')
    await client.query('REVOKE ALL ON DATABASE '+database+' FROM PUBLIC')
    await client.query('GRANT CONNECT ON DATABASE '+database+' TO '+login)
    await client.query('ALTER DATABASE '+database+' ALLOW_CONNECTIONS true')
    await client.query('COMMIT')
  }catch{await client.query('ROLLBACK').catch(()=>{});throw fail('database-creation-partial')}
}
async function openFixtureClient(createClient,release,tls,asRuntime){
  const url=asRuntime?release.target:release.source,expectedUser=decodeURIComponent(url.username)
  let peer=false
  const client=createClient({host:url.hostname,port:Number(url.port||5432),database:release.database,user:expectedUser,password:decodeURIComponent(url.password),
    ssl:{ca:tls.caPem,rejectUnauthorized:true,checkServerIdentity:(host,certificate)=>{
      const nameError=checkServerIdentity(host,certificate)
      if(nameError||host!==url.hostname||!certificate.raw||normalizeCaFingerprint(new X509Certificate(certificate.raw).fingerprint256)!==tls.leafFingerprint)return fail('peer')
      peer=true
    }},application_name:'finser-flow-fixture-install',connectionTimeoutMillis:5000})
  try{
    await client.connect()
    const {rows:[actual]}=await client.query('SELECT current_database() AS database,current_user AS role,session_user AS session_role,EXISTS(SELECT FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl) AS encrypted')
    if(!peer||actual?.database!==release.database||actual.role!==expectedUser||actual.session_role!==expectedUser||actual.encrypted!==true)throw fail('fixture-tls')
    return client
  }catch(error){await client.end().catch(()=>{});throw error}
}
export async function verifyFixtureSchema(client,manifest,effectiveRole=login){
  const {rows:[row]}=await client.query(`SELECT
    EXISTS(SELECT FROM flow_fixture.install_manifest WHERE id=1 AND schema_sha256=$1 AND release_commit~'^[a-f0-9]{40}$') AS manifest,
    EXISTS(SELECT FROM pg_class c WHERE c.oid='flow_fixture.fixture_case'::regclass AND c.relowner=(SELECT oid FROM pg_roles WHERE rolname=$2)) AS ownership,
    has_table_privilege($3,'flow_fixture.fixture_case','SELECT') AND has_table_privilege($3,'flow_fixture.fixture_case','INSERT') AS read_insert,
    NOT has_table_privilege($3,'flow_fixture.fixture_case','UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES') AS no_table_update,
    has_column_privilege($3,'flow_fixture.fixture_case','status','UPDATE') AND has_column_privilege($3,'flow_fixture.fixture_case','secure_hash','UPDATE') AND has_column_privilege($3,'flow_fixture.fixture_case','sealed','UPDATE') AS update_exact,
    NOT EXISTS(SELECT FROM pg_attribute a WHERE a.attrelid='flow_fixture.fixture_case'::regclass AND a.attnum>0 AND NOT a.attisdropped AND a.attname NOT IN ('status','secure_hash','sealed') AND has_column_privilege($3,a.attrelid,a.attnum,'UPDATE')) AS immutable_columns,
    NOT has_table_privilege($3,'flow_fixture.install_manifest','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS manifest_private,
    (SELECT count(*)::int FROM flow_fixture.fixture_case) AS count
    `,[manifest,owner,effectiveRole])
  if(!row||Object.entries(row).some(([key,value])=>key!=='count'&&value!==true)||row.count<0||row.count>1)throw fail('schema')
  return row.count
}

export async function inspectScopedFixture(client,release){
  const {rows:[state]}=await client.query(`SELECT current_database()=$1 AS exact_database,
    EXISTS(SELECT FROM pg_roles WHERE rolname=current_user AND rolsuper) AS administrator,
    to_regnamespace('flow_fixture') IS NOT NULL AS fixture_schema,
    (SELECT count(*)::int FROM pg_roles WHERE rolname=ANY($2::text[])) AS fixture_roles
    `,[release.database,[owner,group,login]])
  if(!state||state.exact_database!==true||state.administrator!==true||(state.fixture_schema?state.fixture_roles!==3:state.fixture_roles!==0))throw fail('scoped-preflight')
  return {existing:state.fixture_schema}
}
export async function verifyScopedFixturePrivileges(client,release){
  const {rows}=await client.query(`SELECT rolname,rolcanlogin,
    NOT(rolsuper OR rolcreatedb OR rolcreaterole OR rolinherit OR rolreplication OR rolbypassrls) AS restricted,
    (SELECT count(*)::int FROM pg_auth_members m WHERE m.member=r.oid) AS memberships,
    (SELECT count(*)::int FROM pg_auth_members m WHERE m.roleid=r.oid) AS members
    FROM pg_roles r WHERE rolname=ANY($1::text[])`,[[owner,group,login]])
  if(rows.length!==3||rows.some(row=>row.restricted!==true||row.rolcanlogin!==(row.rolname===login)||
    row.memberships!==(row.rolname===login?1:0)||row.members!==(row.rolname===group?1:0)))throw fail('scoped-roles')
  const {rows:[check]}=await client.query(`SELECT
    pg_has_role($1,$2,'MEMBER') AND NOT pg_has_role($1,$2,'USAGE') AS exact_membership,
    has_database_privilege($1,current_database(),'CONNECT') AND NOT has_database_privilege($1,current_database(),'CREATE') AS database_login,
    NOT EXISTS(SELECT FROM pg_roles r CROSS JOIN pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE r.rolname=ANY($3::text[]) AND n.nspname NOT IN ('information_schema','flow_fixture') AND n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\'
      AND ((c.relkind IN ('r','p','v','m','f') AND (has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
        OR (c.relkind='S' AND has_sequence_privilege(r.oid,c.oid,'USAGE,SELECT,UPDATE')))) AS no_app_data_access,
    NOT EXISTS(SELECT FROM pg_roles r CROSS JOIN pg_namespace n WHERE r.rolname=ANY($3::text[]) AND n.nspname NOT IN ('information_schema','flow_fixture') AND n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND has_schema_privilege(r.oid,n.oid,'CREATE')) AS no_app_schema_writes,
    NOT EXISTS(SELECT FROM pg_roles r CROSS JOIN pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE r.rolname=ANY($3::text[]) AND n.nspname NOT IN ('information_schema','flow_fixture') AND n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\'
      AND p.prosecdef AND p.prorettype<>'trigger'::regtype AND has_function_privilege(r.oid,p.oid,'EXECUTE')) AS no_app_definer_access,
    NOT EXISTS(SELECT FROM pg_database d WHERE d.datallowconn AND NOT d.datistemplate AND d.datname NOT IN (current_database(),'postgres') AND has_database_privilege($1,d.oid,'CONNECT')) AS no_other_app_database
    `,[login,group,[login,group]])
  if(!check||Object.values(check).some(value=>value!==true))throw fail('scoped-outside-access')
  const {rows:[rls]}=await client.query(`SELECT c.relrowsecurity AND c.relforcerowsecurity AS forced,
    (SELECT count(*)::int FROM pg_policy WHERE polrelid=c.oid) AS policies,
    EXISTS(SELECT FROM pg_policy p WHERE p.polrelid=c.oid AND p.polname='fixture_exact_scope' AND p.polroles=ARRAY[(SELECT oid FROM pg_roles WHERE rolname=$2)]
      AND pg_get_expr(p.polqual,c.oid)=pg_get_expr(p.polwithcheck,c.oid)
      AND position($3 IN pg_get_expr(p.polqual,c.oid))>0 AND position($4 IN pg_get_expr(p.polqual,c.oid))>0 AND position($5 IN pg_get_expr(p.polqual,c.oid))>0) AS scope_policy,
    NOT has_table_privilege($1,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      AND NOT has_any_column_privilege($1,c.oid,'SELECT,INSERT,UPDATE,REFERENCES') AS login_no_direct_access
    FROM pg_class c WHERE c.oid='flow_fixture.fixture_case'::regclass`,[login,group,release.scope.caseRef,release.scope.requestRef,release.scope.recipientRef])
  if(rls?.forced!==true||rls.policies!==1||rls.scope_policy!==true||rls.login_no_direct_access!==true)throw fail('scoped-rls')
}
export async function installScopedFixture(client,release,sql,manifest){
  const verifier=createScramVerifier(decodeURIComponent(release.target.password))
  if(!/^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/.test(verifier))throw fail('role-verifier')
  await client.query('BEGIN')
  try{
    await client.query('SELECT pg_advisory_xact_lock(hashtext(\'finser-whatsapp-flow-fixture-v1\'))')
    if((await inspectScopedFixture(client,release)).existing)throw fail('scope-race')
    for(const role of [owner,group])await client.query('CREATE ROLE '+role+' NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS')
    await client.query('CREATE ROLE '+login+" LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '"+verifier+"'")
    await client.query('GRANT '+group+' TO '+login+' WITH INHERIT FALSE, SET TRUE')
    await client.query('CREATE SCHEMA flow_fixture AUTHORIZATION '+owner)
    await client.query('SET LOCAL ROLE '+owner)
    await client.query(sql)
    await client.query('INSERT INTO flow_fixture.install_manifest(id,schema_sha256,release_commit) VALUES(1,$1,$2)',[manifest,release.commit])
    await client.query('RESET ROLE')
    await verifyScopedFixturePrivileges(client,release)
    if(await verifyFixtureSchema(client,manifest,group)!==0)throw fail('initial-count')
    await client.query('COMMIT')
  }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error}
}
export async function prepareFlowFixtureFromRailway(env=process.env,{createClient,readSchemaFile=readFile}={}){
  let primary,fixtureAdmin,runtime,bootstrap,stage='release'
  try{
    const release=verifyFixtureRelease(env)
    stage='schema-file'
    let sql=(await readSchemaFile(new URL(release.scoped?'../../sql/finser-flow-fixture-scoped.sql':'../../sql/finser-flow-fixture.sql',import.meta.url),'utf8')).replace(/^\uFEFF/,'').replace(/\r\n/g,'\n')
    if(release.scoped)sql=sql.replaceAll('__DATABASE__',release.database).replaceAll('__CASE__',release.scope.caseRef).replaceAll('__REQUEST__',release.scope.requestRef).replaceAll('__RECIPIENT__',release.scope.recipientRef)
    const manifest=sha(sql)
    if(!createClient){const {Client}=(await import('pg')).default;createClient=settings=>new Client(settings)}
    stage='official-ca';bootstrap=createClient({connectionString:env.DATABASE_URL,connectionTimeoutMillis:5000})
    await bootstrap.connect()
    const tls=await openVerifiedDatabaseTls(bootstrap,env.DATABASE_URL,createClient,release.pin);primary=tls.client
    await bootstrap.end();bootstrap=null
    if(release.scoped){
      stage='scoped-preflight';await primary.query('BEGIN READ ONLY')
      const result=await inspectScopedFixture(primary,release);await primary.query('COMMIT')
      if(!result.existing){if(!release.installing)throw fail('installation-disabled');stage='scoped-installation';await installScopedFixture(primary,release,sql,manifest)}
      stage='scoped-verification';await primary.query('BEGIN READ ONLY')
      await verifyScopedFixturePrivileges(primary,release)
      const count=await verifyFixtureSchema(primary,manifest,group);await primary.query('COMMIT')
      stage='runtime-probe';runtime=await openFixtureClient(createClient,release,tls,true)
      await runtime.query('BEGIN READ ONLY');await runtime.query('SET LOCAL ROLE '+group)
      const {rows:[effective]}=await runtime.query("SELECT current_user AS role,session_user AS session_role,row_security_active('flow_fixture.fixture_case') AS rls,(SELECT count(*)::int FROM flow_fixture.fixture_case) AS count")
      await runtime.query('COMMIT')
      if(effective?.role!==group||effective.session_role!==login||effective.rls!==true||effective.count!==count)throw fail('runtime-scoped')
      const report={gate:'whatsapp-flow-fixture-scoped-only',verified:true,installed:!result.existing,enabled:release.enabled,metaConfiguration:release.enabled?'verified':'disabled',runtimeKeys:release.enabled?'verified':'disabled',caVerified:true,encrypted:true,isolatedRole:true,forceRls:true,fixtureRows:count,schemaManifest:manifest,creditQueries:0}
      console.log(JSON.stringify(report));return report
    }
    stage='cluster-preflight';await primary.query('BEGIN READ ONLY')
    const result=await inspectFixtureCluster(primary);await primary.query('COMMIT')
    if(!result.existing){if(!release.installing)throw fail('installation-disabled');stage='database-creation';await createDedicatedFixtureDatabase(primary,release)}
    stage='role-verification';await inspectRoles(primary)
    stage='fixture-connection';fixtureAdmin=await openFixtureClient(createClient,release,tls,false)
    if(!result.existing){
      stage='fixture-schema';await fixtureAdmin.query('SET ROLE '+owner)
      try{
        // Exact script has BEGIN/COMMIT; append manifest before COMMIT in the same transaction.
        if(!/COMMIT;\s*$/.test(sql))throw fail('schema-script')
        await fixtureAdmin.query(sql.replace(/COMMIT;\s*$/,''))
        await fixtureAdmin.query('INSERT INTO flow_fixture.install_manifest(id,schema_sha256,release_commit) VALUES(1,$1,$2)',[manifest,release.commit])
        await fixtureAdmin.query('COMMIT')
      }catch(error){await fixtureAdmin.query('ROLLBACK').catch(()=>{});throw error}finally{await fixtureAdmin.query('RESET ROLE')}
    }
    stage='schema-verification';await fixtureAdmin.query('BEGIN READ ONLY')
    const count=await verifyFixtureSchema(fixtureAdmin,manifest);await fixtureAdmin.query('COMMIT')
    if(!result.existing&&count!==0)throw fail('initial-count')
    stage='runtime-probe';runtime=await openFixtureClient(createClient,release,tls,true)
    await runtime.query('BEGIN READ ONLY')
    const rows=(await runtime.query('SELECT count(*)::int AS count FROM flow_fixture.fixture_case')).rows
    await runtime.query('COMMIT')
    if(rows.length!==1||rows[0].count!==count)throw fail('runtime-count')
    const report={gate:'whatsapp-flow-fixture-only',verified:true,installed:!result.existing,enabled:release.enabled,metaConfiguration:release.enabled?'verified':'disabled',runtimeKeys:release.enabled?'verified':'disabled',caVerified:true,encrypted:true,isolatedRole:true,fixtureRows:count,schemaManifest:manifest,creditQueries:0}
    console.log(JSON.stringify(report));return report
  }catch(error){
    if(error instanceof FixtureReleaseDiagnostic)throw error
    if(/^Instalación aislada de WhatsApp Flows no acreditada \([a-z-]+\)\.$/.test(error?.message??''))throw error
    throw fail(stage)
  }finally{for(const client of [runtime,fixtureAdmin,primary,bootstrap])if(client)await client.end().catch(()=>{})}
}
