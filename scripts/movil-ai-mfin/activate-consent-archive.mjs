import { createPublicKey, X509Certificate } from 'node:crypto';
import { checkServerIdentity } from 'node:tls';
import { normalizeCaFingerprint, openVerifiedDatabaseTls } from './database-ca.mjs';
import { verifyArchiveWriterTls, verifyInstalledConsentArchive } from './install-consent-archive-schema.mjs';

const unavailable=()=>new Error('No se acreditó la activación de archivo de consentimientos en modo exclusivo.');
const commitPattern=/^[a-f0-9]{40}$/;
const opaque=(kind,value)=>new RegExp(`^MFIN-${kind?kind+'-':''}[a-f0-9]{32}$`).test(value??'');
const keyId=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(value);
const runtimeLogin='finser_mfin_runtime_login',runtimeRole='finser_movil_capture_runtime';
const fingerprint=value=>value.replaceAll(':','').toLowerCase();
const disabledFlags=[
  'FINSER_MFIN_CAPTURE_ENABLED','FINSER_MFIN_INSTITUTION_BINDINGS_ENABLED','FINSER_MFIN_VERIFIED_RESULTS_ENABLED',
  'FINSER_MFIN_CALLBACKS_ENABLED','FINSER_MFIN_OUTBOX_POLL_ENABLED','FINSER_MOVIL_CONTINUATION_ENABLED',
  'FINSER_MOVIL_INDIVIDUAL_PROOF_ENABLED','FINSER_MFIN_PREEXISTING_RETURN_ENABLED','FINSER_MFIN_PREEXISTING_QUOTE_ENABLED',
  'FINSER_MFIN_PRINCIPAL_PROVISIONING_ENABLED','FINSER_MFIN_REUSE_SCHEMA_INSTALL_ENABLED','FINSER_MFIN_ROLE_BOOTSTRAP_ENABLED',
  'FINSER_MFIN_SCHEMA_REGISTER_PRINCIPAL_ENABLED',
];

export function verifyConsentArchiveActivationEnvironment(env){
  const commit=env.FINSER_MFIN_CONSENT_ARCHIVE_ACTIVATE_COMMIT;
  if(!commitPattern.test(commit??'')||commit!==env.RAILWAY_GIT_COMMIT_SHA||
    env.RAILWAY_PROJECT_ID!=='553ba125-2eaa-426a-9dba-f410db05d70c'||env.RAILWAY_ENVIRONMENT_ID!=='80287179-736d-4d4e-85c1-69630c0ee732'||
    env.RAILWAY_SERVICE_ID!=='1c3af6e8-656e-4746-b097-9f046de1303e'||env.FINSER_MFIN_CONSENT_ARCHIVE_ENABLED!=='true'||
    env.FINSER_MFIN_CONSENT_ARCHIVE_SCHEMA_INSTALL_ENABLED!=='false'||env.FINSER_MFIN_PREINQUIRY_CONSENT_ENABLED!=='false'||
    env.FINSER_MFIN_SCHEMA_INSTALL_COMMIT||disabledFlags.some(name=>![undefined,'','false'].includes(env[name])))throw unavailable();
  // Preserve the prior release pins. This narrowly authorized branch performs only the installed archive checks.
  const previous=[env.FINSER_CLAIMS_ONLY_PREDEPLOY_COMMIT,env.FINSER_AUCO_ADMIN_REVIEW_PREDEPLOY_COMMIT,
    env.FINSER_PERCENTAGE_AUTHORIZATION_PREDEPLOY_COMMIT,env.FINSER_AUCO_CONTACT_PREDEPLOY_COMMIT,env.FINSER_EARLY_REQUERY_PREDEPLOY_COMMIT];
  if(previous.some(pin=>!commitPattern.test(pin??''))||!previous.includes('e2367aa4a73669339538b9bff38c9115738452f5'))throw unavailable();
  const approved={caseRef:env.FINSER_MFIN_ARCHIVE_CASE_REF,scopeRef:env.FINSER_MFIN_ARCHIVE_SCOPE_REF,actorRef:env.FINSER_MFIN_ARCHIVE_ACTOR_REF,
    referralRef:env.FINSER_MFIN_ARCHIVE_REFERRAL_REF,operatorKeyId:env.FINSER_MFIN_ARCHIVE_OPERATOR_KEY_ID,operatorFingerprint:env.FINSER_MFIN_ARCHIVE_OPERATOR_FINGERPRINT,
    consentRef:env.FINSER_MFIN_ARCHIVE_EXPECTED_CONSENT_REF,eventRef:env.FINSER_MFIN_ARCHIVE_EXPECTED_EVENT_REF};
  if(!opaque('',approved.caseRef)||!opaque('V',approved.scopeRef)||!opaque('O',approved.actorRef)||!opaque('C',approved.consentRef)||!opaque('E',approved.eventRef)||
    !/^PILOT-FINANCE-REF-AUTO-TURN-[a-f0-9]{32}$/.test(approved.referralRef??'')||!keyId(approved.operatorKeyId)||!/^[a-f0-9]{64}$/.test(approved.operatorFingerprint??''))throw unavailable();
  if(env.FINSER_MFIN_PUBLIC_ORIGIN!=='https://finserpay.com'||!keyId(env.FINSER_MFIN_ARCHIVE_ORIGIN_ISSUER_KEY_ID)||!keyId(env.FINSER_MFIN_ARCHIVE_TRANSPORT_KEY_ID)||
    !/^[A-Za-z0-9_-]{43}$/.test(env.FINSER_MFIN_ARCHIVE_TRANSPORT_KEY??''))throw unavailable();
  const transport=Buffer.from(env.FINSER_MFIN_ARCHIVE_TRANSPORT_KEY,'base64url');
  if(transport.length!==32||transport.toString('base64url')!==env.FINSER_MFIN_ARCHIVE_TRANSPORT_KEY||transport.every(byte=>byte===0))throw unavailable();
  try{if(createPublicKey(env.FINSER_MFIN_ARCHIVE_ORIGIN_PUBLIC_KEY_PEM).asymmetricKeyType!=='ed25519')throw unavailable()}catch{throw unavailable()}
  return {commit,approved};
}

/** Reproduce the exact checkout checks of the archive's institutional case reader using its existing login. */
export async function verifyArchiveRuntimeTls({env,ownerUrl,tls,approved,createClient,readProbe}){
  let stage='configuration',client,transaction=false;
  try{
    const owner=new URL(ownerUrl),runtime=new URL(env.FINSER_MFIN_RUNTIME_DATABASE_URL),writer=new URL(env.FINSER_MFIN_ARCHIVE_WRITER_DATABASE_URL);
    if(env.FINSER_MFIN_RUNTIME_LOGIN_ROLE!==runtimeLogin||decodeURIComponent(runtime.username)!==runtimeLogin||!['postgres:','postgresql:'].includes(runtime.protocol)||
      !runtime.hostname.endsWith('.railway.internal')||runtime.hostname!==owner.hostname||(runtime.port||'5432')!==(owner.port||'5432')||runtime.pathname!==owner.pathname||
      !runtime.password||runtime.search||runtime.hash||decodeURIComponent(runtime.password)===decodeURIComponent(owner.password)||decodeURIComponent(runtime.password)===decodeURIComponent(writer.password)||
      !tls?.encrypted||!tls.hostnameVerified||!tls.caPem||!tls.leafFingerprint)throw unavailable();
    let peerVerified=false;
    stage='tls-connect';
    client=createClient({host:runtime.hostname,port:Number(runtime.port||'5432'),database:decodeURIComponent(runtime.pathname.slice(1)),user:runtimeLogin,password:decodeURIComponent(runtime.password),
      ssl:{ca:tls.caPem,rejectUnauthorized:true,checkServerIdentity:(hostname,certificate)=>{
        const error=checkServerIdentity(hostname,certificate);if(error)return error;
        try{if(hostname!==runtime.hostname||!certificate.raw||fingerprint(new X509Certificate(certificate.raw).fingerprint256)!==fingerprint(tls.leafFingerprint))return unavailable();peerVerified=true;return undefined;}catch{return unavailable();}
      }},application_name:'finser-mfin-archive-runtime-probe',connectionTimeoutMillis:5000,options:'-c timezone=UTC -c statement_timeout=10000 -c lock_timeout=5000'});
    await client.connect();if(!peerVerified)throw unavailable();
    await client.query('BEGIN READ ONLY');transaction=true;
    stage='login-identity';
    await client.query('RESET ROLE');
    const [login]=(await client.query(`SELECT session_user::text AS login,current_user::text AS effective,current_database() AS database,
      r.rolcanlogin AND NOT(r.rolinherit OR r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication) AS limited,
      EXISTS(SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl) AS encrypted,
      pg_has_role(session_user,'finser_movil_capture_runtime','MEMBER') AS allowed,
      pg_has_role(session_user,'finser_movil_institutional_writer','MEMBER') AS institutional_writer,
      pg_has_role(session_user,'finser_movil_consent_archive_writer','MEMBER') AS archive_writer,
      (SELECT count(*)=1 FROM pg_auth_members m WHERE m.member=r.oid) AS sole
      FROM pg_catalog.pg_roles r WHERE r.rolname=session_user`)).rows;
    if(login?.login!==runtimeLogin||login.effective!==runtimeLogin||login.database!==decodeURIComponent(runtime.pathname.slice(1))||
      login.limited!==true||login.encrypted!==true||login.allowed!==true||login.institutional_writer!==false||login.archive_writer!==false||login.sole!==true)throw unavailable();
    stage='role-switch';
    await client.query('SET ROLE finser_movil_capture_runtime');
    stage='role-rls';
    // TLS has already been pinned and attested while the effective role was the session LOGIN.
    // The restricted NOLOGIN role may lack visibility of that session in pg_stat_ssl after SET ROLE.
    const [active]=(await client.query(`SELECT current_user::text AS role,session_user::text AS login,NOT(r.rolsuper OR r.rolbypassrls) AS limited,
      pg_has_role(session_user,'finser_movil_consent_archive_writer','MEMBER') AS archive_writer,
      row_security_active('finser_movil_capture.institutional_case_authority') AS case_rls,
      row_security_active('finser_movil_capture.institutional_assessment_link') AS assessment_rls,
      row_security_active('finser_movil_capture.institutional_draft_link') AS draft_rls,
      row_security_active('finser_movil_capture.provider_proof_receipt') AS receipt_rls,
      row_security_active('finser_movil_capture.preexisting_assessment_link') AS preexisting_rls,
      to_regprocedure('finser_movil_capture.current_institutional_principal(text,text,text,timestamp with time zone)') IS NOT NULL AS principal_installed,
      has_function_privilege(current_user,'finser_movil_capture.current_institutional_principal(text,text,text,timestamp with time zone)','EXECUTE') AS principal_readable
      FROM pg_catalog.pg_roles r WHERE r.rolname=current_user`)).rows;
    if(active?.role!==runtimeRole||active.login!==runtimeLogin||active.limited!==true||active.archive_writer!==false||
      [active.case_rls,active.assessment_rls,active.draft_rls,active.receipt_rls,active.preexisting_rls,active.principal_installed,active.principal_readable].some(value=>value!==true))throw unavailable();
    stage='principal';
    const [principal]=(await client.query('SELECT finser_movil_capture.current_institutional_principal($1,$2,$3,clock_timestamp()) AS value',[approved.actorRef,approved.operatorKeyId,approved.caseRef])).rows;
    const p=principal?.value;
    if(!p||p.actorRef!==approved.actorRef||p.fingerprint!==approved.operatorFingerprint||p.scope?.role!=='seller'||
      ![p.scope.allyId,p.scope.sedeId,p.scope.userId,p.scope.sellerId].every(value=>Number.isSafeInteger(value)&&value>0)||
      typeof p.validUntil!=='string'||!Number.isFinite(Date.parse(p.validUntil))||new Date(p.validUntil).toISOString()!==p.validUntil||Date.parse(p.validUntil)<=Date.now())throw unavailable();
    if(readProbe){stage='read-probe';if(await readProbe(client)!==true)throw unavailable();}
    await client.query('COMMIT');transaction=false;
    return {verified:true,encrypted:true,roleVerified:true,rlsVerified:true,principalVerified:true,...(readProbe?{probeVerified:true}:{})};
  }catch{
    if(transaction)await client.query('ROLLBACK').catch(()=>{});
    throw new Error(`Verificación del lector institucional de archivo no acreditada (${stage}).`);
  }finally{if(client)await client.end().catch(()=>{})}
}

/** Runs only read-only manifest/role/case checks in the pinned TLS session; no predeploy DDL or general hooks. */
export async function activateConsentArchiveFromRailway(env=process.env,{createClient}={}){
  const {approved}=verifyConsentArchiveActivationEnvironment(env),url=env.DATABASE_URL;
  if(!url||!env.FINSER_MFIN_PG_CA_PEM)throw unavailable();
  const pin=normalizeCaFingerprint(env.FINSER_MFIN_EXPECTED_PG_CA_SHA256);
  const configuredRoot=new X509Certificate(env.FINSER_MFIN_PG_CA_PEM);
  if(!configuredRoot.ca||configuredRoot.fingerprint256.replaceAll(':','').toLowerCase()!==pin||!configuredRoot.verify(configuredRoot.publicKey))throw unavailable();
  if(!createClient){const {Client}=(await import('pg')).default;createClient=config=>new Client(config);}
  // Like the schema installer, the bootstrap connection may only read the configured public TLS certificate material.
  const bootstrap=createClient({connectionString:url,application_name:'finser-consent-archive-activation-ca',connectionTimeoutMillis:10_000});
  let verified;
  try{await bootstrap.connect();verified=await openVerifiedDatabaseTls(bootstrap,url,createClient,pin)}
  finally{await bootstrap.end().catch(()=>{})}
  const {client,...tls}=verified;
  let report;
  try{
    await client.query('BEGIN READ ONLY');
    try{
      await client.query("SET LOCAL statement_timeout='30s'");
      report=await verifyInstalledConsentArchive({query:(sql,parameters)=>client.query(sql,parameters)},approved);
      await client.query('COMMIT');
    }catch{await client.query('ROLLBACK').catch(()=>{});throw unavailable()}
  }finally{await client.end().catch(()=>{})}
  const archiveLoginVerification=await verifyArchiveWriterTls({env,ownerUrl:url,tls,createClient});
  const runtimeLoginVerification=await verifyArchiveRuntimeTls({env,ownerUrl:url,tls,approved,createClient});
  const result={gate:'archive-only',schemaOnly:false,readOnly:true,verified:true,publicDatabaseCaVerified:true,archive:report,archiveLoginVerification,runtimeLoginVerification};
  console.log(JSON.stringify(result));
  return result;
}
