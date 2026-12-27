import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { checkServerIdentity } from 'node:tls';
import { createRequire } from 'node:module';

const prefix = 'FINSER_MFIN_DELIVERY_STATUS_';
const parent = 'ee5b8c8a23ebb0c73540ffda3fa125747c103a40';
const previousContextDigest='5ca10a8f464143505166101b1bb79b85a52fb1c497c3c8b072aa6f5cfab559ca';
const previousBoundaryDigest='0d9029e7d182218fe081f284184e1a1532b305f0b75b87630045007d3ca42546';
const previousAssetsDigest='fa63907ad8b8177429d486b0b128498c8c900d1fa2546fb3e3f8793d7253b400';
const readerRole = 'finser_mfin_delivery_reader_login';
const boundary = 'finser_delivery_read';
const pinTable = `${boundary}.scope_pin`;
const oldProbe = 'finser_movil_capture.read_c02_holder_imei_status(jsonb,text,text)';
const channels = ['movil-delivery-status-to-finser', 'finser-delivery-status-to-movil'];
const views = ['CreditoBorrador','DataCreditoAssessment','Credito','Usuario','Rol','Sede','Aliado','Vendedor','SedeVendedor','AucoFactoryProcess','AucoWebhookInbox','VeriffIdentityValidation','FirmaSeguroProcess','FirmaSeguroDraftDispatch','IphoneEnrollmentReview','preexisting_assessment_link','provider_proof_receipt'];
const functions = ['read_approved_context(jsonb, text, text, text, jsonb)','read_context()','owns_current_auco_hash(text)','receipt_rls_active()','read_bound_receipts()'];
const maxExpiry = '2027-01-01T20:30:31.036Z';
const plan = Object.freeze({device:'iPhone 13 128GB',price:2200000,initial:500000,installments:37,paymentPerInstallment:90850,acceptedAt:'2026-12-27T04:35:44.000Z',quoteObservedAt:'2026-12-27T04:33:18.000Z'});
const disabled = [
  'FINSER_MFIN_CAPTURE_ENABLED','FINSER_MFIN_INSTITUTION_BINDINGS_ENABLED','FINSER_MFIN_VERIFIED_RESULTS_ENABLED',
  'FINSER_MFIN_CALLBACKS_ENABLED','FINSER_MFIN_OUTBOX_POLL_ENABLED','FINSER_MOVIL_CONTINUATION_ENABLED','FINSER_MOVIL_INDIVIDUAL_PROOF_ENABLED',
  'FINSER_MFIN_PREEXISTING_RETURN_ENABLED','FINSER_MFIN_PREEXISTING_QUOTE_ENABLED','FINSER_MFIN_PREINQUIRY_CONSENT_ENABLED',
  'FINSER_MFIN_SCHEMA_REGISTER_PRINCIPAL_ENABLED','FINSER_MFIN_ROLE_BOOTSTRAP_ENABLED','FINSER_MFIN_REUSE_SCHEMA_INSTALL_ENABLED',
  'FINSER_MFIN_CONSENT_ARCHIVE_SCHEMA_INSTALL_ENABLED','FINSER_MFIN_PRINCIPAL_PROVISIONING_ENABLED',
  'FINSER_MFIN_HOLDER_DATA_REVIEW_EXECUTE_ENABLED','FINSER_MFIN_HOLDER_DATA_REVIEW_RESOLUTION_EXECUTE_ENABLED',
  'FINSER_MFIN_HOLDER_IMEI_STATUS_INSTALL_ENABLED','FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_ENABLED','FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_INSTALL_ENABLED',
];
const fail = stage => Error(`No se acreditó la lectura institucional de entrega (${stage}).`);
const exact = (v,k) => !!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(key=>Object.hasOwn(v,key));
const hex = v => typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const ref = (k,v) => typeof v==='string'&&new RegExp(`^MFIN-${k?k+'-':''}[a-f0-9]{32}$`).test(v);
const keyId = v => typeof v==='string'&&/^[a-zA-Z0-9_-]{1,64}$/.test(v);
const utc = v => typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const canonical = v => Array.isArray(v)?'['+v.map(canonical).join(',')+']':v!==null&&typeof v==='object'?'{'+Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,value])=>JSON.stringify(k)+':'+canonical(value)).join(',')+'}':JSON.stringify(v);
const sha = v => createHash('sha256').update(v,'utf8').digest('hex');
const normalizedFingerprint = v => typeof v==='string'&&/^(?:[a-f0-9]{64}|(?:[a-f0-9]{2}:){31}[a-f0-9]{2})$/i.test(v)?v.replaceAll(':','').toLowerCase():null;
const one = async(tx,sql,args,stage) => {const {rows}=await tx.query(sql,args??[]);if(rows.length!==1)throw fail(stage);return rows[0]};
const parse=(operation, stage) => {try{return operation()}catch{throw fail(stage)}};
const normalizeSql=value=>String(value).replace(/^\uFEFF/,'').replace(/\r\n/g,'\n');

function secret(value){
  if(typeof value!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(value))throw fail('keys');
  const decoded=Buffer.from(value,'base64url');
  if(decoded.byteLength!==32||decoded.toString('base64url')!==value||decoded.every(byte=>byte===0))throw fail('keys');
  return decoded;
}

/** Verify only the expressly approved release and exact case. No secret or
 * source material is ever interpolated into the diagnostics. */
export function verifyDeliveryStatusRelease(env, now=new Date()) {
  const commit=env[prefix+'RELEASE_COMMIT'],installing=env[prefix+'INSTALL_ENABLED']==='true',enabled=env[prefix+'ENABLED']==='true',upgrading=env[prefix+'STEP5_UPGRADE_ENABLED']==='true';
  if(!/^[a-f0-9]{40}$/.test(commit??'')||commit===parent||commit!==env.RAILWAY_GIT_COMMIT_SHA||
      !['true','false'].includes(env[prefix+'INSTALL_ENABLED'])||!['true','false'].includes(env[prefix+'ENABLED'])||
      ![undefined,'','false','true'].includes(env[prefix+'STEP5_UPGRADE_ENABLED'])||(upgrading&&(installing||commit==='bdd05fa2d1bda1d5692f891774066450935db0c1'))||
      env.RAILWAY_PROJECT_ID!=='553ba125-2eaa-426a-9dba-f410db05d70c'||env.RAILWAY_ENVIRONMENT_ID!=='80287179-736d-4d4e-85c1-69630c0ee732'||env.RAILWAY_SERVICE_ID!=='1c3af6e8-656e-4746-b097-9f046de1303e'||
      env.FINSER_MFIN_CONSENT_ARCHIVE_ENABLED!=='true'||env.FINSER_MFIN_PUBLIC_ORIGIN!=='https://finserpay.com'||
      env.FINSER_MFIN_SCHEMA_INSTALL_COMMIT||env.FINSER_MFIN_HOLDER_DATA_INSTALL_COMMIT||disabled.some(name=>![undefined,'','false'].includes(env[name])))throw fail('release');
  const expiresAt=env[prefix+'EXPIRES_AT'];
  if(!utc(expiresAt)||Date.parse(expiresAt)>Date.parse(maxExpiry)||Date.parse(expiresAt)<=now.getTime())throw fail('expiry');
  const binding=parse(()=>JSON.parse(env[prefix+'BINDING_JSON']),'configuration');
  const approval=parse(()=>JSON.parse(env[prefix+'APPROVAL_JSON']),'configuration');
  const holder=parse(()=>JSON.parse(env.FINSER_MFIN_HOLDER_DATA_REVIEW_BINDING_JSON),'configuration');
  const keys=parse(()=>JSON.parse(env[prefix+'KEYS_JSON']),'configuration');
  const oldHolderKeys=parse(()=>JSON.parse(env.FINSER_MFIN_HOLDER_DATA_KEYS_JSON),'configuration');
  const approved={caseRef:env.FINSER_MFIN_ARCHIVE_CASE_REF,scopeRef:env.FINSER_MFIN_ARCHIVE_SCOPE_REF,actorRef:env.FINSER_MFIN_ARCHIVE_ACTOR_REF,referralRef:env.FINSER_MFIN_ARCHIVE_REFERRAL_REF,operatorKeyId:env.FINSER_MFIN_ARCHIVE_OPERATOR_KEY_ID,operatorFingerprint:env.FINSER_MFIN_ARCHIVE_OPERATOR_FINGERPRINT,consentRef:env.FINSER_MFIN_ARCHIVE_EXPECTED_CONSENT_REF,eventRef:env.FINSER_MFIN_ARCHIVE_EXPECTED_EVENT_REF};
  if(!exact(binding,['caseRef','scopeRef','referralRef','planDigest'])||!holder||!ref('',approved.caseRef)||!ref('V',approved.scopeRef)||!ref('O',approved.actorRef)||!ref('C',approved.consentRef)||!ref('E',approved.eventRef)||
     !/^PILOT-FINANCE-REF-AUTO-TURN-[a-f0-9]{32}$/.test(approved.referralRef??'')||!keyId(approved.operatorKeyId)||!hex(approved.operatorFingerprint)||
     !ref('E',holder.archiveRef)||!hex(holder.authorizationDigest)||!hex(holder.archiveSubmissionDigest)||!hex(holder.holderStatusDigest)||
     ['caseRef','scopeRef','actorRef','referralRef','consentRef'].some(name=>holder[name]!==approved[name])||holder.consentEventRef!==approved.eventRef||
     ['caseRef','scopeRef','referralRef'].some(name=>binding[name]!==approved[name])||binding.planDigest!==sha(canonical(plan)))throw fail('binding');
  const holderBinding=Object.fromEntries(['caseRef','scopeRef','actorRef','referralRef','consentRef','consentEventRef','authorizationDigest','archiveRef','archiveSubmissionDigest','holderStatusDigest'].map(k=>[k,holder[k]]));
  // New explicit MOVIL approval is independent of the previous IMEI permit.
  // Its source digest is retained only as an immutable deployment binding,
  // never interpreted as a historic financial-authorization receipt.
  if(!exact(approval,['binding','acceptedPlan','previousImeiBinding','sourceProofDigest','maximumExpiry'])||
    canonical(approval.binding)!==canonical(binding)||canonical(approval.acceptedPlan)!==canonical(plan)||canonical(approval.previousImeiBinding)!==canonical(holderBinding)||
    !hex(approval.sourceProofDigest)||!utc(approval.maximumExpiry)||Date.parse(approval.maximumExpiry)>Date.parse(maxExpiry)||Date.parse(expiresAt)>Date.parse(approval.maximumExpiry))throw fail('approval');
  const oldStatus=oldHolderKeys?.['finser-holder-data-status-to-movil'];
  if(!exact(keys,channels)||!exact(oldStatus,['id','secret'])||!keyId(oldStatus.id))throw fail('keys');
  const fresh=channels.map(channel=>{const key=keys[channel];if(!exact(key,['id','secret'])||!keyId(key.id))throw fail('keys');return {id:key.id,secret:secret(key.secret).toString('base64url')}});
  const digestSecret=secret(env[prefix+'DIGEST_KEY']).toString('base64url');
  const prior=[...Object.values(oldHolderKeys)];
  for(const name of ['FINSER_MFIN_CHANNEL_KEYS_JSON','FINSER_MFIN_HOLDER_IMEI_STATUS_KEYS_JSON'])if(env[name])prior.push(...Object.values(parse(()=>JSON.parse(env[name]),'keys')));
  if(env.FINSER_MFIN_VAULT_KEYS_JSON)for(const [id,value] of Object.entries(parse(()=>JSON.parse(env.FINSER_MFIN_VAULT_KEYS_JSON),'keys').keys??{}))prior.push({id,secret:value});
  prior.push({id:env.FINSER_MFIN_ARCHIVE_TRANSPORT_KEY_ID,secret:env.FINSER_MFIN_ARCHIVE_TRANSPORT_KEY},{id:env.FINSER_MFIN_HOLDER_DATA_ENCRYPTION_KEY_ID,secret:env.FINSER_MFIN_HOLDER_DATA_ENCRYPTION_KEY},{secret:env.FINSER_MFIN_HOLDER_DATA_TOKEN_KEY},{secret:env.FINSER_MFIN_REFERENCE_SECRET},{secret:env.FINSER_MFIN_PROVIDER_RECEIPT_SEAL_KEY},{id:approved.operatorKeyId},{id:env.FINSER_MFIN_ARCHIVE_ORIGIN_ISSUER_KEY_ID});
  if(new Set([fresh[0].secret,fresh[1].secret,digestSecret]).size!==3||fresh[0].id===fresh[1].id||
     fresh.some(key=>prior.some(old=>old?.id===key.id||old?.secret===key.secret))||prior.some(old=>old?.secret===digestSecret))throw fail('keys');
  const ownerUrl=env.DATABASE_URL,owner=parse(()=>new URL(ownerUrl),'database'),target=parse(()=>new URL(env[prefix+'DATABASE_URL']),'database');
  const password=parse(()=>decodeURIComponent(target.password),'database');
  if(!['postgres:','postgresql:'].includes(owner.protocol)||!['postgres:','postgresql:'].includes(target.protocol)||
     !owner.hostname.endsWith('.railway.internal')||owner.hostname!==target.hostname||(owner.port||'5432')!==(target.port||'5432')||owner.pathname!==target.pathname||
     !/^\/[a-zA-Z0-9_-]{1,80}$/.test(target.pathname)||parse(()=>decodeURIComponent(target.username),'database')!==readerRole||target.search||target.hash||
     !/^[A-Za-z0-9_-]{43}$/.test(password)||secret(password).toString('base64url')!==password||
     password===parse(()=>decodeURIComponent(owner.password),'database'))throw fail('database');
  for(const [name,value] of Object.entries(env)){
    if(!name.endsWith('_DATABASE_URL')||name===prefix+'DATABASE_URL'||!value)continue;
    let existing;try{existing=decodeURIComponent(new URL(value).password)}catch{continue}
    if(existing===password)throw fail('database');
  }
  if([fresh[0].secret,fresh[1].secret,digestSecret].includes(password)||prior.some(old=>old?.secret===password))throw fail('database');
  const root=parse(()=>new X509Certificate(env.FINSER_MFIN_PG_CA_PEM??''),'tls');
  const caPin=normalizedFingerprint(env.FINSER_MFIN_EXPECTED_PG_CA_SHA256);
  if(!caPin||!root.ca||!root.verify(root.publicKey)||normalizedFingerprint(root.fingerprint256)!==caPin||now.getTime()<Date.parse(root.validFrom)||now.getTime()>=Date.parse(root.validTo))throw fail('tls');
  const request={version:1,requestRef:'MFIN-E-00000000000000000000000000000001',...holderBinding,quoteDigest:binding.planDigest,...plan};
  return {commit,installing,upgrading,enabled,expiresAt,approved,binding,holderBinding,request,plan,approvalDigest:sha(canonical(approval)),statusKey:{id:oldStatus.id,secret:secret(oldStatus.secret)},ownerUrl,target,password,caPin};
}

/** Only the two deliberately reviewed source changes from the first installed
 * release are permitted. Reconstruct its exact original assets before deriving
 * CREATE OR REPLACE statements from the packaged canonical SQL. */
function deliveryStatusStep5Upgrade(contextDdl,boundaryDdl){
  const replaceOne=(text,from,to)=>{if(text.split(from).length!==2)throw fail('upgrade-assets');return text.replace(from,to)};
  const newOpen='draft."expiresAt">now_at\n      AND (draft."currentStep" IN (2,3,4) OR (draft."currentStep"=5 AND auco."draftId"=draft.id AND auco.state=\'SIGNED\' AND auco."completedAt" IS NOT NULL AND auco."creditoId" IS NULL))';
  const oldOpen='draft."expiresAt">now_at AND draft."currentStep" IN (2,3,4)';
  const oldContext=replaceOne(contextDdl,newOpen,oldOpen);
  const retainedLink='  AND l.assessment_id=((SELECT finser_delivery_read.read_context())->>\'assessmentId\')::uuid';
  let oldBoundary=replaceOne(boundaryDdl,retainedLink,'  AND l.draft_ref=(SELECT finser_delivery_read.read_context()->>\'draftRef\')\n'+retainedLink);
  oldBoundary=replaceOne(oldBoundary,"  AND l.consent_event_ref=(SELECT finser_delivery_read.read_context()->>'consentEventRef')\n  AND l.proof_source='institutional-verified';","  AND l.consent_event_ref=(SELECT finser_delivery_read.read_context()->>'consentEventRef');");
  if(sha(oldContext)!==previousContextDigest||sha(oldBoundary)!==previousBoundaryDigest||sha(canonical({context:sha(oldContext),boundary:sha(oldBoundary)}))!==previousAssetsDigest)throw fail('upgrade-assets');
  const context=replaceOne(contextDdl,'CREATE FUNCTION finser_movil_capture.read_c02_delivery_status_context(','CREATE OR REPLACE FUNCTION finser_movil_capture.read_c02_delivery_status_context(');
  const view=boundaryDdl.match(/CREATE VIEW finser_delivery_read\.preexisting_assessment_link WITH \(security_barrier=true\) AS[\s\S]*?;/g);
  if(view?.length!==1)throw fail('upgrade-assets');
  return [context,view[0].replace(/^CREATE VIEW/,'CREATE OR REPLACE VIEW')];
}

/** Production installer dependencies are deliberately loaded only by predeploy;
 * the isolated guard tests do not import credentials or a database client. */
function productionPinHelper(){
  const require=createRequire(import.meta.url);
  return require('./delivery-status-c02-pin.cjs').prepareC02DeliveryPin;
}

export async function installOrVerifyDeliveryStatus(tx,release,dependencies={}){
  const verifyArchive=dependencies.verifyArchive??(await import('./install-consent-archive-schema.mjs')).verifyInstalledConsentArchive;
  const createScramVerifier=dependencies.createScramVerifier??(await import('./provision-database-logins.mjs')).createScramVerifier;
  const preparePin=dependencies.prepareC02DeliveryPin??productionPinHelper();
  const readSql=dependencies.readSql??(name=>readFile(new URL('./'+name,import.meta.url),'utf8'));
  const owner=await one(tx,`SELECT current_database() AS database,rolsuper AS administrator,
    NOT row_security_active('finser_movil_capture.holder_intake_date_resolution_manifest') AS manifest_unfiltered FROM pg_roles WHERE rolname=current_user`,[],'owner');
  if(owner.database!==decodeURIComponent(release.target.pathname.slice(1))||owner.administrator!==true||owner.manifest_unfiltered!==true)throw fail('owner');
  const archive=await verifyArchive(tx,release.approved);
  if(archive.archiveCount!==1||archive.preinquiryDecisionCount!==0||archive.preinquiryDispatchCount!==0)throw fail('archive');
  // Serialize the new installation; legacy archive/IMEI locks are preserved by their official SQL.
  await tx.query("SELECT pg_advisory_xact_lock(hashtext('finser-delivery-status-install-v1'))");
  const state=await one(tx,`SELECT to_regnamespace($1) IS NOT NULL AS installed,
    EXISTS(SELECT 1 FROM pg_roles WHERE rolname=$2) AS role_exists`,[boundary,readerRole],'installed');
  if(state.installed!==state.role_exists||(!state.installed&&!release.installing))throw fail('incomplete-installation');
  const contextDdl=normalizeSql(await readSql('delivery-status-c02-context.sql'));
  const boundaryDdl=normalizeSql(await readSql('delivery-status-read-boundary.sql'));
  const assetsDigest=sha(canonical({context:sha(contextDdl),boundary:sha(boundaryDdl)}));
  if(!state.installed){
    const probe=await one(tx,`SELECT ${oldProbe.split('(')[0]}($1::jsonb,$2,$3) AS value`,[JSON.stringify(release.request),release.approved.operatorKeyId,release.approved.operatorFingerprint],'source');
    const pin=preparePin({binding:release.binding,holderBinding:release.holderBinding,plan:release.plan,draftRef:'MFIN-B-'+randomBytes(16).toString('hex'),expiresAt:release.expiresAt,source:probe.value,statusKey:release.statusKey,now:new Date()});
    if(!pin)throw fail('signed-source');
    const verifier=createScramVerifier(release.password);
    if(!/^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/.test(verifier))throw fail('role');
    await tx.query(`CREATE ROLE "${readerRole}" LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${verifier}'`);
    await tx.query(contextDdl);
    await tx.query(boundaryDdl);
    await tx.query(`INSERT INTO ${pinTable}(reader_role,payload,operator_key,operator_fingerprint,expires_at) VALUES($1::name,$2::jsonb,$3,$4,$5::timestamptz)`,[readerRole,JSON.stringify(pin),release.approved.operatorKeyId,release.approved.operatorFingerprint,release.expiresAt]);
    await tx.query(`CREATE TABLE ${boundary}.installation_manifest(id integer PRIMARY KEY CHECK(id=1),assets_digest text NOT NULL CHECK(assets_digest ~ '^[a-f0-9]{64}$'),schema_digest text NOT NULL CHECK(schema_digest ~ '^[a-f0-9]{64}$'),approval_digest text NOT NULL CHECK(approval_digest ~ '^[a-f0-9]{64}$'),pin_digest text NOT NULL CHECK(pin_digest ~ '^[a-f0-9]{64}$'))`);
    await tx.query(`REVOKE ALL ON ${boundary}.installation_manifest FROM PUBLIC,${readerRole}`);
    const schemaDigest=await installedSchemaDigest(tx);
    await tx.query(`INSERT INTO ${boundary}.installation_manifest VALUES (1,$1,$2,$3,$4)`,[assetsDigest,schemaDigest,release.approvalDigest,sha(canonical(pin))]);
  }
  const manifest=await one(tx,`SELECT assets_digest,schema_digest,approval_digest,pin_digest FROM ${boundary}.installation_manifest WHERE id=1`,[],'manifest');
  const liveSchemaDigest=await installedSchemaDigest(tx);
  const needsUpgrade=state.installed&&manifest.assets_digest===previousAssetsDigest&&manifest.assets_digest!==assetsDigest;
  if((manifest.assets_digest!==assetsDigest&&(!needsUpgrade||!release.upgrading||release.installing))||
     manifest.schema_digest!==liveSchemaDigest||manifest.approval_digest!==release.approvalDigest)throw fail('manifest');
  const pin=await one(tx,`SELECT payload,operator_key,operator_fingerprint,expires_at FROM ${pinTable} WHERE reader_role=$1::name`,[readerRole],'pin');
  if(!pin.payload||manifest.pin_digest!==sha(canonical(pin.payload))||!exact(pin.payload,['caseRef','scopeRef','referralRef','planDigest','holderBinding','plan','draftRef','assessmentId','resolutionReceiptSignature','expiresAt'])||
     !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(pin.payload.assessmentId??'')||!hex(pin.payload.resolutionReceiptSignature)||
     pin.payload.caseRef!==release.binding.caseRef||pin.payload.scopeRef!==release.binding.scopeRef||pin.payload.referralRef!==release.binding.referralRef||pin.payload.planDigest!==release.binding.planDigest||
     canonical(pin.payload.holderBinding)!==canonical(release.holderBinding)||canonical(pin.payload.plan)!==canonical(release.plan)||pin.payload.expiresAt!==release.expiresAt||!ref('B',pin.payload.draftRef)||
     pin.operator_key!==release.approved.operatorKeyId||pin.operator_fingerprint!==release.approved.operatorFingerprint||new Date(pin.expires_at).toISOString()!==release.expiresAt)throw fail('pin');
  const role=await one(tx,`SELECT rolcanlogin AND NOT(rolsuper OR rolcreatedb OR rolcreaterole OR rolinherit OR rolreplication OR rolbypassrls) AS limited,
    NOT EXISTS(SELECT FROM pg_auth_members m WHERE m.member=r.oid OR m.roleid=r.oid) AS isolated FROM pg_roles r WHERE r.rolname=$1`,[readerRole],'role');
  if(role.limited!==true||role.isolated!==true)throw fail('role');
  const acl=await one(tx,`SELECT
    NOT EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','finser_movil_capture')
      AND ((c.relkind IN ('r','p','v','m','f') AND (has_table_privilege($1,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege($1,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) OR
      (c.relkind='S' AND has_sequence_privilege($1,c.oid,'USAGE,UPDATE,SELECT')))) AS no_direct_tables,
    NOT EXISTS(SELECT FROM pg_namespace n WHERE n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND has_schema_privilege($1,n.oid,'CREATE')) AS no_schema_create,
    has_schema_privilege($1,$2,'USAGE') AS boundary_usage,
    NOT has_table_privilege($1,$3,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AND NOT has_any_column_privilege($1,$3,'SELECT,INSERT,UPDATE,REFERENCES') AS pin_private,
    NOT has_table_privilege($1,$4,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AND NOT has_any_column_privilege($1,$4,'SELECT,INSERT,UPDATE,REFERENCES') AS manifest_private,
    NOT has_function_privilege($1,'finser_movil_capture.read_c02_delivery_status_context(jsonb,text,text)','EXECUTE') AS no_context_bypass,
    has_database_privilege($1,current_database(),'CONNECT') AND NOT has_database_privilege($1,current_database(),'CREATE') AS database_limited`,[readerRole,boundary,pinTable,`${boundary}.installation_manifest`],'acl');
  if([acl.no_direct_tables,acl.no_schema_create,acl.boundary_usage,acl.pin_private,acl.manifest_private,acl.no_context_bypass,acl.database_limited].some(value=>value!==true))throw fail('acl');
  const objects=await tx.query(`SELECT c.relname AS name,c.relkind AS kind,has_table_privilege($1,c.oid,'SELECT') AS readable,
    NOT has_table_privilege($1,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AND NOT has_any_column_privilege($1,c.oid,'INSERT,UPDATE,REFERENCES') AS no_write,
    COALESCE(c.reloptions @> ARRAY['security_barrier=true'],false) AS barrier
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$2 AND c.relkind IN ('r','p','v','m','f')`,[readerRole,boundary]);
  if(objects.rows.length!==views.length+2||objects.rows.some(row=>views.includes(row.name)?row.kind!=='v'||row.readable!==true||row.no_write!==true||row.barrier!==true:
    !['scope_pin','installation_manifest'].includes(row.name)||row.kind!=='r'||row.readable!==false||row.no_write!==true))throw fail('view-acl');
  const routines=await tx.query(`SELECT p.proname||'('||pg_catalog.oidvectortypes(p.proargtypes)||')' AS signature,has_function_privilege($1,p.oid,'EXECUTE') AS executable,
    NOT EXISTS(SELECT FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 OR a.grantee=(SELECT oid FROM pg_roles WHERE rolname=$1) AND a.is_grantable) AS private_acl,
    p.prosecdef AS definer FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$2`,[readerRole,boundary]);
  if(routines.rows.length!==functions.length+1||routines.rows.some(row=>row.private_acl!==true||row.definer!==true||
    (functions.includes(row.signature)?row.executable!==true:row.signature!=='bound_case_ref()'||row.executable!==false)))throw fail('function-acl');
  if(needsUpgrade){
    const replacements=deliveryStatusStep5Upgrade(contextDdl,boundaryDdl);
    // The old schema, approval, pin and effective ACLs have all been verified.
    // Both replacements and the conditional manifest update run in one transaction.
    for(const statement of replacements)await tx.query(statement);
    const upgradedSchemaDigest=await installedSchemaDigest(tx);
    if(upgradedSchemaDigest===liveSchemaDigest)throw fail('upgrade-schema');
    const updated=await tx.query(`UPDATE ${boundary}.installation_manifest SET assets_digest=$1,schema_digest=$2 WHERE id=1 AND assets_digest=$3 AND schema_digest=$4 AND approval_digest=$5 AND pin_digest=$6`,[assetsDigest,upgradedSchemaDigest,previousAssetsDigest,liveSchemaDigest,manifest.approval_digest,manifest.pin_digest]);
    if(updated.rowCount!==1)throw fail('upgrade-manifest');
    const migrated=await one(tx,`SELECT assets_digest,schema_digest,approval_digest,pin_digest FROM ${boundary}.installation_manifest WHERE id=1`,[],'manifest');
    if(migrated.assets_digest!==assetsDigest||migrated.schema_digest!==upgradedSchemaDigest||migrated.approval_digest!==manifest.approval_digest||migrated.pin_digest!==manifest.pin_digest)throw fail('upgrade-manifest');
  }
  return {verified:true,installed:!state.installed,exactPin:true,limitedRole:true,manifest:assetsDigest,...(needsUpgrade?{upgraded:true}:{})};
}

async function installedSchemaDigest(tx){
  const viewsResult=await tx.query(`SELECT c.relname AS name,pg_get_viewdef(c.oid,false) AS definition,c.reloptions AS options
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relkind='v' ORDER BY c.relname`,[boundary]);
  const routinesResult=await tx.query(`SELECT n.nspname AS schema,p.proname||'('||pg_catalog.oidvectortypes(p.proargtypes)||')' AS signature,
    pg_get_functiondef(p.oid) AS definition,pg_get_userbyid(p.proowner) AS owner
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=$1 OR p.oid=to_regprocedure($2) ORDER BY n.nspname,p.proname,p.proargtypes::text`,[boundary,'finser_movil_capture.read_c02_delivery_status_context(jsonb,text,text)']);
  if(viewsResult.rows.length!==views.length||routinesResult.rows.length!==functions.length+2)throw fail('manifest');
  return sha(canonical({views:viewsResult.rows,routines:routinesResult.rows}));
}

/** Probe using the newly installed dedicated login, never the owner or another
 * institutional runtime role. Check only scoped context and public TLS status. */
export async function verifyDeliveryReaderTls({release,tls,createClient,probe}){
  let peerVerified=false,transaction=false;
  const target=release.target;
  const client=createClient({host:target.hostname,port:Number(target.port||'5432'),database:decodeURIComponent(target.pathname.slice(1)),user:readerRole,password:release.password,
    ssl:{ca:tls.caPem,rejectUnauthorized:true,checkServerIdentity(hostname,certificate){
      const error=checkServerIdentity(hostname,certificate);if(error)return error;
      try{if(hostname!==target.hostname||!certificate.raw||normalizedFingerprint(new X509Certificate(certificate.raw).fingerprint256)!==normalizedFingerprint(tls.leafFingerprint))return fail('tls');peerVerified=true;return undefined;}catch{return fail('tls');}
    }},application_name:'finser-mfin-delivery-preflight',connectionTimeoutMillis:5000,options:'-c timezone=UTC -c statement_timeout=15000 -c lock_timeout=5000'});
  try{
    await client.connect();if(!peerVerified)throw fail('tls');
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY');transaction=true;
    const identity=await one(client,`SELECT session_user::text AS login,current_user::text AS effective,current_database() AS database,
      current_setting('transaction_read_only')='on' AS read_only,current_setting('transaction_isolation')='read committed' AS isolation,
      EXISTS(SELECT FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl) AS encrypted`,[],'reader');
    if(identity.login!==readerRole||identity.effective!==readerRole||identity.database!==decodeURIComponent(target.pathname.slice(1))||[identity.read_only,identity.isolation,identity.encrypted].some(value=>value!==true))throw fail('reader');
    if(await probe(client,release)!==true)throw fail('scoped-read');
    await client.query('COMMIT');transaction=false;
    return {verified:true,encrypted:true,readOnly:true,scopeVerified:true};
  }catch(error){if(transaction)await client.query('ROLLBACK').catch(()=>{});throw error;}finally{await client.end().catch(()=>{});}
}

export async function prepareDeliveryStatusFromRailway(env=process.env,dependencies={}){
  try{
    const release=verifyDeliveryStatusRelease(env),openTls=dependencies.openTls??(await import('./database-ca.mjs')).openVerifiedDatabaseTls;
    const createClient=dependencies.createClient??(config=>new (requirePg().Client)(config));
    const bootstrap=createClient({connectionString:release.ownerUrl,application_name:'finser-delivery-install-ca',connectionTimeoutMillis:10000});let tls;
    try{await bootstrap.connect();tls=await openTls(bootstrap,release.ownerUrl,createClient,release.caPin)}finally{await bootstrap.end().catch(()=>{});}
    if(!tls?.encrypted||!tls.hostnameVerified||!tls.caPem||!tls.leafFingerprint)throw fail('tls');
    let report;
    try{
      await tls.client.query(release.installing||release.upgrading?'BEGIN ISOLATION LEVEL READ COMMITTED':'BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY');
      try{report=await installOrVerifyDeliveryStatus(tls.client,release,dependencies);await tls.client.query('COMMIT');}catch(error){await tls.client.query('ROLLBACK').catch(()=>{});throw error;}
    }finally{await tls.client.end().catch(()=>{});}
    // The scoped runtime helper is intentionally used only after the owner
    // transaction commits and after dedicated login TLS is independently verified.
    const probe=dependencies.probe??(async(client,scope)=>{
      const {rows}=await client.query(`SELECT ${boundary}.read_approved_context($1::jsonb,$2,$3,$4,$5::jsonb) AS value, ${boundary}.receipt_rls_active() AS receipt_rls`,
        [JSON.stringify({caseRef:scope.binding.caseRef,plan:scope.plan}),scope.approved.actorRef,scope.approved.operatorKeyId,scope.approved.operatorFingerprint,JSON.stringify(scope.binding)]);
      return rows.length===1&&rows[0].receipt_rls===true&&rows[0].value?.planMatches===true&&ref('B',rows[0].value?.draftRef);
    });
    const runtime=await verifyDeliveryReaderTls({release,tls,createClient,probe});
    const summary={gate:'delivery-status-only',enabled:release.enabled,report,runtime,creditCheckPerformed:false};console.log(JSON.stringify(summary));return summary;
  }catch(error){
    // No PostgreSQL exception may interpolate private scope values into a log.
    if(/^No se acreditó la lectura institucional de entrega \([a-z-]+\)\.$/.test(error?.message??''))throw error;
    throw fail('installation');
  }
}

function requirePg(){return createRequire(import.meta.url)('pg')}
