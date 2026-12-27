import {createHash,createHmac,X509Certificate,timingSafeEqual} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {normalizeCaFingerprint,openVerifiedDatabaseTls} from './database-ca.mjs';
import {verifyInstalledConsentArchive} from './install-consent-archive-schema.mjs';
import {verifyArchiveRuntimeTls} from './activate-consent-archive.mjs';

const role='finser_movil_capture_runtime';
const functionRef='finser_movil_capture.read_c02_holder_imei_status(jsonb,text,text)';
const parent='b17514e0b649e1d37b02fe9ae77dcf549bb2c212';
const channels=['movil-holder-imei-status-to-finser','finser-holder-imei-status-to-movil'];
const disabled=['FINSER_MFIN_CAPTURE_ENABLED','FINSER_MFIN_INSTITUTION_BINDINGS_ENABLED','FINSER_MFIN_VERIFIED_RESULTS_ENABLED','FINSER_MFIN_CALLBACKS_ENABLED','FINSER_MFIN_OUTBOX_POLL_ENABLED','FINSER_MOVIL_CONTINUATION_ENABLED','FINSER_MOVIL_INDIVIDUAL_PROOF_ENABLED','FINSER_MFIN_PREEXISTING_RETURN_ENABLED','FINSER_MFIN_PREEXISTING_QUOTE_ENABLED','FINSER_MFIN_PREINQUIRY_CONSENT_ENABLED','FINSER_MFIN_SCHEMA_REGISTER_PRINCIPAL_ENABLED','FINSER_MFIN_ROLE_BOOTSTRAP_ENABLED','FINSER_MFIN_REUSE_SCHEMA_INSTALL_ENABLED','FINSER_MFIN_CONSENT_ARCHIVE_SCHEMA_INSTALL_ENABLED','FINSER_MFIN_PRINCIPAL_PROVISIONING_ENABLED','FINSER_MFIN_HOLDER_DATA_REVIEW_EXECUTE_ENABLED','FINSER_MFIN_HOLDER_DATA_REVIEW_RESOLUTION_EXECUTE_ENABLED'];
const exact=(v,keys)=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const canonical=v=>Array.isArray(v)?'['+v.map(canonical).join(',')+']':v!==null&&typeof v==='object'?'{'+Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,value])=>JSON.stringify(k)+':'+canonical(value)).join(',')+'}':JSON.stringify(v);
const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const ref=(k,v)=>typeof v==='string'&&new RegExp(`^MFIN-${k?k+'-':''}[a-f0-9]{32}$`).test(v);
const utc=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const keyId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(v);
const fail=stage=>Error(`No se acreditó la consulta de IMEI C02 (${stage}).`);
const secret=v=>{if(typeof v!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(v))throw fail('keys');const b=Buffer.from(v,'base64url');if(b.length!==32||b.toString('base64url')!==v||b.every(n=>n===0))throw fail('keys');return b};
const sha=v=>createHash('sha256').update(v,'utf8').digest('hex');
const hmac=(key,domain,v)=>createHmac('sha256',key).update(`${domain}\n${canonical(v)}`,'utf8').digest('hex');
const same=(a,b)=>hex(a)&&hex(b)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
const one=async(tx,sql,args,stage)=>{const {rows}=await tx.query(sql,args??[]);if(rows.length!==1)throw fail(stage);return rows[0]};

export function verifyHolderImeiRelease(env,now=new Date()){
  const commit=env.FINSER_MFIN_HOLDER_IMEI_STATUS_RELEASE_COMMIT,installing=env.FINSER_MFIN_HOLDER_IMEI_STATUS_INSTALL_ENABLED==='true',enabled=env.FINSER_MFIN_HOLDER_IMEI_STATUS_ENABLED==='true';
  if(!/^[a-f0-9]{40}$/.test(commit??'')||commit===parent||commit!==env.RAILWAY_GIT_COMMIT_SHA||!['true','false'].includes(env.FINSER_MFIN_HOLDER_IMEI_STATUS_INSTALL_ENABLED)||!['true','false'].includes(env.FINSER_MFIN_HOLDER_IMEI_STATUS_ENABLED)||
    env.RAILWAY_PROJECT_ID!=='553ba125-2eaa-426a-9dba-f410db05d70c'||env.RAILWAY_ENVIRONMENT_ID!=='80287179-736d-4d4e-85c1-69630c0ee732'||env.RAILWAY_SERVICE_ID!=='1c3af6e8-656e-4746-b097-9f046de1303e'||
    env.FINSER_MFIN_CONSENT_ARCHIVE_ENABLED!=='true'||env.FINSER_MFIN_PUBLIC_ORIGIN!=='https://finserpay.com'||env.FINSER_MFIN_SCHEMA_INSTALL_COMMIT||env.FINSER_MFIN_HOLDER_DATA_INSTALL_COMMIT||disabled.some(k=>![undefined,'','false'].includes(env[k])))throw fail('release');
  const expiresAt=env.FINSER_MFIN_HOLDER_IMEI_STATUS_EXPIRES_AT;if(!utc(expiresAt)||Date.parse(expiresAt)>Date.parse('2027-01-01T20:30:31.036Z')||Date.parse(expiresAt)<=now.getTime())throw fail('expiry');
  let binding,keys,oldKeys;try{binding=JSON.parse(env.FINSER_MFIN_HOLDER_DATA_REVIEW_BINDING_JSON);keys=JSON.parse(env.FINSER_MFIN_HOLDER_IMEI_STATUS_KEYS_JSON);oldKeys=JSON.parse(env.FINSER_MFIN_HOLDER_DATA_KEYS_JSON)}catch{throw fail('configuration');}
  const approved={caseRef:env.FINSER_MFIN_ARCHIVE_CASE_REF,scopeRef:env.FINSER_MFIN_ARCHIVE_SCOPE_REF,actorRef:env.FINSER_MFIN_ARCHIVE_ACTOR_REF,referralRef:env.FINSER_MFIN_ARCHIVE_REFERRAL_REF,operatorKeyId:env.FINSER_MFIN_ARCHIVE_OPERATOR_KEY_ID,operatorFingerprint:env.FINSER_MFIN_ARCHIVE_OPERATOR_FINGERPRINT,consentRef:env.FINSER_MFIN_ARCHIVE_EXPECTED_CONSENT_REF,eventRef:env.FINSER_MFIN_ARCHIVE_EXPECTED_EVENT_REF};
  if(!binding||!ref('',approved.caseRef)||!ref('V',approved.scopeRef)||!ref('O',approved.actorRef)||!ref('C',approved.consentRef)||!ref('E',approved.eventRef)||!ref('E',binding.archiveRef)||!hex(binding.archiveSubmissionDigest)||!hex(binding.authorizationDigest)||!hex(binding.holderStatusDigest)||!keyId(approved.operatorKeyId)||!hex(approved.operatorFingerprint)||!/^PILOT-FINANCE-REF-AUTO-TURN-[a-f0-9]{32}$/.test(approved.referralRef??'')||['caseRef','scopeRef','actorRef','referralRef','consentRef'].some(k=>approved[k]!==binding[k])||approved.eventRef!==binding.consentEventRef)throw fail('binding');
  if(!exact(keys,channels))throw fail('keys');
  const fresh=channels.map(c=>{const k=keys[c];if(!exact(k,['id','secret'])||!keyId(k.id))throw fail('keys');return {id:k.id,secret:secret(k.secret).toString('base64url')};});
  const oldStatus=oldKeys?.['finser-holder-data-status-to-movil'];if(!exact(oldStatus,['id','secret'])||!keyId(oldStatus.id))throw fail('keys');
  const prior=[...Object.values(oldKeys??{})];try{if(env.FINSER_MFIN_CHANNEL_KEYS_JSON)prior.push(...Object.values(JSON.parse(env.FINSER_MFIN_CHANNEL_KEYS_JSON)));if(env.FINSER_MFIN_VAULT_KEYS_JSON)for(const [id,value] of Object.entries(JSON.parse(env.FINSER_MFIN_VAULT_KEYS_JSON).keys))prior.push({id,secret:value});}catch{throw fail('keys');}
  prior.push({id:env.FINSER_MFIN_ARCHIVE_TRANSPORT_KEY_ID,secret:env.FINSER_MFIN_ARCHIVE_TRANSPORT_KEY},{id:env.FINSER_MFIN_HOLDER_DATA_ENCRYPTION_KEY_ID,secret:env.FINSER_MFIN_HOLDER_DATA_ENCRYPTION_KEY},{secret:env.FINSER_MFIN_HOLDER_DATA_TOKEN_KEY},{secret:env.FINSER_MFIN_REFERENCE_SECRET},{secret:env.FINSER_MFIN_PROVIDER_RECEIPT_SEAL_KEY},{id:approved.operatorKeyId},{id:env.FINSER_MFIN_ARCHIVE_ORIGIN_ISSUER_KEY_ID});
  if(fresh[0].id===fresh[1].id||fresh[0].secret===fresh[1].secret||fresh.some(k=>prior.some(old=>old?.id===k.id||old?.secret===k.secret)))throw fail('keys');
  const quote={device:'iPhone 13 128GB',price:2200000,initial:500000,installments:37,paymentPerInstallment:90850,acceptedAt:'2026-12-27T04:35:44.000Z',quoteObservedAt:'2026-12-27T04:33:18.000Z'};
  const request={version:1,requestRef:'MFIN-E-00000000000000000000000000000001',...Object.fromEntries(['caseRef','scopeRef','actorRef','referralRef','consentRef','consentEventRef','authorizationDigest','archiveRef','archiveSubmissionDigest','holderStatusDigest'].map(k=>[k,binding[k]])),quoteDigest:sha(canonical(quote)),...quote};
  return {commit,installing,enabled,expiresAt,approved,request,statusKey:{id:oldStatus.id,secret:secret(oldStatus.secret)}};
}

export async function installOrVerifyImeiStatus(tx,release,{verifyArchive=verifyInstalledConsentArchive}={}){
  const owner=await one(tx,`SELECT (rolsuper OR rolbypassrls) AS allowed,NOT row_security_active('finser_movil_capture.holder_intake_date_resolution_manifest') AS unfiltered FROM pg_roles WHERE rolname=current_user`,[],'owner');
  if(owner.allowed!==true||owner.unfiltered!==true)throw fail('owner');
  const archive=await verifyArchive(tx,release.approved);if(archive.archiveCount!==1||archive.preinquiryDecisionCount!==0||archive.preinquiryDispatchCount!==0)throw fail('archive');
  const original=await one(tx,`SELECT release_commit FROM finser_movil_capture.holder_intake_date_resolution_manifest WHERE id=1`,[],'original');if(original.release_commit!==parent)throw fail('original');
  const ddl=(await readFile(new URL('./holder-imei-status.sql',import.meta.url),'utf8')).replace(/^\uFEFF/,'').replace(/\r\n/g,'\n');
  const source=ddl.split('AS $$\n')[1]?.split('\nEND $$;')[0];if(!source)throw fail('script');
  const actualSource='\n'+source+'\nEND ';
  const exists=(await one(tx,'SELECT to_regprocedure($1) IS NOT NULL AS exists',[functionRef],'installed')).exists;
  if(!exists){if(!release.installing)throw fail('install-disabled');await tx.query("SELECT pg_advisory_xact_lock(hashtext('finser-holder-imei-status-v1'))");await tx.query(ddl);}
  const verified=await one(tx,`SELECT p.prosecdef AS definer,p.prorettype='jsonb'::regtype AS returns_json,p.provolatile='v' AS volatile,
    p.prosrc AS source,p.proowner=(SELECT oid FROM pg_roles WHERE rolname=current_user) AS correct_owner,
    EXISTS(SELECT 1 FROM unnest(p.proconfig) c WHERE replace(c,' ','')='search_path=pg_catalog,pg_temp') AND EXISTS(SELECT 1 FROM unnest(p.proconfig) c WHERE lower(c)='timezone=utc') AS config,
    has_function_privilege($2,p.oid,'EXECUTE') AS runtime_exec,
    NOT EXISTS(SELECT 1 FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee<>p.proowner AND a.grantee<>(SELECT oid FROM pg_roles WHERE rolname=$2)) AS acl_only,
    NOT EXISTS(SELECT 1 FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=(SELECT oid FROM pg_roles WHERE rolname=$2) AND a.is_grantable) AS no_grant_option
    FROM pg_proc p WHERE p.oid=$1::regprocedure`,[functionRef,role],'permissions');
  if(verified.definer!==true||verified.returns_json!==true||verified.volatile!==true||verified.correct_owner!==true||verified.config!==true||verified.runtime_exec!==true||verified.acl_only!==true||verified.no_grant_option!==true||typeof verified.source!=='string'||verified.source.replace(/\r\n/g,'\n')!==actualSource)throw fail('function-proof');
  const noTables=await one(tx,`SELECT bool_and(NOT has_table_privilege($1,t,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') AND NOT has_any_column_privilege($1,t,'SELECT,INSERT,UPDATE,REFERENCES')) AS isolated FROM unnest($2::text[]) t`,[role,['public."CreditoBorrador"','public."DataCreditoAssessment"','finser_movil_capture.holder_intake_date_resolution_manifest']],'no-table-privilege');
  if(noTables.isolated!==true)throw fail('no-table-privilege');
  const s=await verifyImeiProbe(tx,release);
  return {verified:true,installed:!exists,manifest:sha(ddl),statusOnly:true,sourceBound:true,status:s.status,imeiConfirmed:s.imeiConfirmed};
}

async function verifyImeiProbe(client,release){
  const probe=await one(client,'SELECT finser_movil_capture.read_c02_holder_imei_status($1::jsonb,$2,$3) AS value',[JSON.stringify(release.request),release.approved.operatorKeyId,release.approved.operatorFingerprint],'probe');
  const s=probe.value,r=s?.resolutionReceipt;
  if(!s||!['waiting-imei','imei-confirmed','blocked'].includes(s.status)||s.imeiConfirmed!==(s.status==='imei-confirmed')||r?.keyId!==release.statusKey.id||!same(r?.signature,hmac(release.statusKey.secret,'finser-holder-data-date-resolution-v1',r?.payload))||!same(r?.payload?.assessmentDigest,hmac(release.statusKey.secret,'finser-holder-data-review-v1:assessment',s.assessmentBinding)))throw fail('assessed-source');
  return s;
}

async function prepareHolderImeiStatusFromRailwayInternal(env,{createClient}={}){
  const release=verifyHolderImeiRelease(env),ownerUrl=env.DATABASE_URL,pin=normalizeCaFingerprint(env.FINSER_MFIN_EXPECTED_PG_CA_SHA256),root=new X509Certificate(env.FINSER_MFIN_PG_CA_PEM??'');
  if(!root.ca||!root.verify(root.publicKey)||normalizeCaFingerprint(root.fingerprint256)!==pin||Date.now()<Date.parse(root.validFrom)||Date.now()>=Date.parse(root.validTo))throw fail('tls');
  if(!createClient){const {Client}=(await import('pg')).default;createClient=config=>new Client(config)}
  const bootstrap=createClient({connectionString:ownerUrl,connectionTimeoutMillis:10000});let tls;
  try{await bootstrap.connect();tls=await openVerifiedDatabaseTls(bootstrap,ownerUrl,createClient,pin)}finally{await bootstrap.end().catch(()=>{})}
  let report;
  try{await tls.client.query(release.installing?'BEGIN':'BEGIN READ ONLY');try{report=await installOrVerifyImeiStatus(tls.client,release);await tls.client.query('COMMIT')}catch(error){await tls.client.query('ROLLBACK').catch(()=>{});if(/^No se acreditó la consulta de IMEI C02 \([a-z-]+\)\.$/.test(error?.message??''))throw error;throw fail('transaction')}}finally{await tls.client.end().catch(()=>{})}
  const runtime=await verifyArchiveRuntimeTls({env,ownerUrl,tls,approved:release.approved,createClient,readProbe:async client=>!!(await verifyImeiProbe(client,release))});
  if(runtime.verified!==true||runtime.encrypted!==true||runtime.roleVerified!==true||runtime.rlsVerified!==true||runtime.principalVerified!==true||runtime.probeVerified!==true)throw fail('runtime');
  const result={gate:'holder-imei-status-only',publicDatabaseCaVerified:true,readOnly:!release.installing,enabled:release.enabled,report,runtime,identityVerified:false,historicalConsentVerified:false,creditCheckPerformed:false};console.log(JSON.stringify(result));return result;
}

export async function prepareHolderImeiStatusFromRailway(env=process.env,options={}){
  try{return await prepareHolderImeiStatusFromRailwayInternal(env,options)}catch(error){
    if(/^No se acreditó la consulta de IMEI C02 \([a-z-]+\)\.$/.test(error?.message??''))throw error;
    throw fail('connection');
  }
}
