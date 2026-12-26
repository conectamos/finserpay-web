import { createPublicKey, X509Certificate } from 'node:crypto';
import { normalizeCaFingerprint, openVerifiedDatabaseTls } from './database-ca.mjs';
import { verifyArchiveWriterTls, verifyInstalledConsentArchive } from './install-consent-archive-schema.mjs';

const unavailable=()=>new Error('No se acreditó la activación de archivo de consentimientos en modo exclusivo.');
const commitPattern=/^[a-f0-9]{40}$/;
const opaque=(kind,value)=>new RegExp(`^MFIN-${kind?kind+'-':''}[a-f0-9]{32}$`).test(value??'');
const keyId=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(value);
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
  const result={gate:'archive-only',schemaOnly:false,readOnly:true,verified:true,publicDatabaseCaVerified:true,archive:report,archiveLoginVerification};
  console.log(JSON.stringify(result));
  return result;
}
