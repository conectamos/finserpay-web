import {createHash,createHmac,timingSafeEqual,X509Certificate} from 'node:crypto';
import {createRequire} from 'node:module';
import {normalizeCaFingerprint,openVerifiedDatabaseTls} from './database-ca.mjs';
import {verifyInstalledConsentArchive} from './install-consent-archive-schema.mjs';

const require=createRequire(import.meta.url),domain='finser-holder-data-review-v1';
const installedCommit='14529d03ae8243cede6dee7af5d7ba74f2e8b4a5',installedManifest='27245c851b2a0ed0e9c8b482453c53c462c35acc9920a9e7714346628a7fda21';
const originalReviewCommit='4ec64b719a9ec1704e47f5aefafcc70f0e5213a4',originalDiagnosticCommit='1e68ef2f24cdda451bd69ff695a70524b8aa1e76',diagnosticDomain='finser-holder-data-conflict-diagnostic-v1',resolutionDomain='finser-holder-data-date-resolution-v1';
const anchor={draftId:8956,platform:'IPHONE',assessmentCreatedAt:'2026-12-26T05:34:07.707Z',assessmentConsentAt:'2026-12-26T05:34:07.578Z',assessmentUpdatedAt:'2026-12-26T05:34:15.866Z',assessmentExpiresAt:'2027-01-10T05:34:07.707Z'};
const schema='finser_movil_capture',reviewTable=`${schema}.holder_intake_review_manifest`,resolutionTable=`${schema}.holder_intake_date_resolution_manifest`;
const disabledFlags=['FINSER_MFIN_CAPTURE_ENABLED','FINSER_MFIN_INSTITUTION_BINDINGS_ENABLED','FINSER_MFIN_VERIFIED_RESULTS_ENABLED','FINSER_MFIN_CALLBACKS_ENABLED','FINSER_MFIN_OUTBOX_POLL_ENABLED','FINSER_MOVIL_CONTINUATION_ENABLED','FINSER_MOVIL_INDIVIDUAL_PROOF_ENABLED','FINSER_MFIN_PREEXISTING_RETURN_ENABLED','FINSER_MFIN_PREEXISTING_QUOTE_ENABLED','FINSER_MFIN_PRINCIPAL_PROVISIONING_ENABLED','FINSER_MFIN_REUSE_SCHEMA_INSTALL_ENABLED','FINSER_MFIN_ROLE_BOOTSTRAP_ENABLED','FINSER_MFIN_SCHEMA_REGISTER_PRINCIPAL_ENABLED','FINSER_MFIN_PREINQUIRY_CONSENT_ENABLED','FINSER_MFIN_CONSENT_ARCHIVE_SCHEMA_INSTALL_ENABLED'];
const refs=['caseRef','scopeRef','actorRef','referralRef','consentRef','consentEventRef','authorizationDigest','archiveRef','archiveSubmissionDigest','requestRef','inviteReceiptRef','holderStatusDigest','holderReceivedAt','fieldCount'];
const receiptFields=['version','source','caseRef','requestRef','inviteReceiptRef','consentRef','consentEventRef','authorizationDigest','archiveRef','archiveSubmissionDigest','holderStatusDigest','holderReceivedAt','assessmentDigest','draftDigest','submissionReceiptDigest','fieldCount','matchedFieldCount','validFieldCount','conflictingFieldCount','importedMissingCount','remainingFieldCount','draftStep','newCreditCheck','identityVerified','historicalConsentVerified','observedAt','status'];
const diagnosticFields=['version','source','priorReviewDigest','conflictingFieldCount','conflicts','equivalenceDoesNotAuthorizeWrite','draftStep','newCreditCheck','identityVerified','historicalConsentVerified','observedAt'];
const decisionFields=['version','purpose','priorReviewDigest','diagnosticDigest','selectedSource','approvedAt','authorizationDigest','ownerDecisionDigest'];
const resolutionFields=[...receiptFields,'priorReviewDigest','diagnosticDigest','ownerDecisionDigest','selectedSource','resolvedConflictField','resolvedConflictCategory','correctedFieldCount'];
const ref=(k,v)=>typeof v==='string'&&new RegExp(`^MFIN-${k?k+'-':''}[a-f0-9]{32}$`).test(v),hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),keyId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(v),utc=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const exact=(v,keys)=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const fail=stage=>Error(`Revisión de datos protegidos no acreditada (${stage}).`);
const canon=v=>Array.isArray(v)?'['+v.map(canon).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canon(v[k])).join(',')+'}':JSON.stringify(v);
const sha=v=>createHash('sha256').update(v,'utf8').digest('hex');
const scopeOk=s=>s?.role==='seller'&&[s.allyId,s.sedeId,s.userId,s.sellerId].every(n=>Number.isSafeInteger(n)&&n>0);
const sameScope=(a,b)=>scopeOk(a)&&scopeOk(b)&&['allyId','sedeId','userId','sellerId','role'].every(k=>a[k]===b[k]);
const key=v=>{if(typeof v!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(v))throw fail('key');const bytes=Buffer.from(v,'base64url');if(bytes.length!==32||bytes.toString('base64url')!==v||bytes.every(x=>x===0))throw fail('key');return bytes;};
const one=async(tx,sql,params=[],stage='read')=>{const {rows}=await tx.query(sql,params);if(rows.length!==1)throw fail(stage);return rows[0];};
const format=(column)=>`to_char(${column},'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

export function verifyHolderReviewRelease(env){
  const reviewCommit=env.FINSER_MFIN_HOLDER_DATA_REVIEW_COMMIT,diagnosticCommit=env.FINSER_MFIN_HOLDER_DATA_REVIEW_DIAGNOSTIC_COMMIT,resolutionCommit=env.FINSER_MFIN_HOLDER_DATA_REVIEW_RESOLUTION_COMMIT,resolution=!!resolutionCommit,diagnostic=!resolution&&!!diagnosticCommit,commit=resolution?resolutionCommit:diagnostic?diagnosticCommit:reviewCommit,execute=env.FINSER_MFIN_HOLDER_DATA_REVIEW_EXECUTE_ENABLED,resolutionExecute=env.FINSER_MFIN_HOLDER_DATA_REVIEW_RESOLUTION_EXECUTE_ENABLED;
  if(resolution&&(reviewCommit!==originalReviewCommit||diagnosticCommit!==originalDiagnosticCommit||commit===originalReviewCommit||commit===originalDiagnosticCommit||execute!=='false'||!['true','false'].includes(resolutionExecute)))throw fail('resolution-release');
  if(diagnostic&&(reviewCommit!==originalReviewCommit||commit===originalReviewCommit||execute!=='false'))throw fail('diagnostic-release');
  if(typeof commit!=='string'||!/^[a-f0-9]{40}$/.test(commit)||commit!==env.RAILWAY_GIT_COMMIT_SHA||!['true','false'].includes(execute)||env.RAILWAY_PROJECT_ID!=='553ba125-2eaa-426a-9dba-f410db05d70c'||env.RAILWAY_ENVIRONMENT_ID!=='80287179-736d-4d4e-85c1-69630c0ee732'||env.RAILWAY_SERVICE_ID!=='1c3af6e8-656e-4746-b097-9f046de1303e'||env.FINSER_MFIN_CONSENT_ARCHIVE_ENABLED!=='true'||!['true','false'].includes(env.FINSER_MFIN_HOLDER_DATA_INTAKE_ENABLED)||env.FINSER_MFIN_HOLDER_DATA_INSTALL_COMMIT||env.FINSER_MFIN_SCHEMA_INSTALL_COMMIT||disabledFlags.some(name=>![undefined,'','false'].includes(env[name])))throw fail('release');
  let b,keys;try{b=JSON.parse(env.FINSER_MFIN_HOLDER_DATA_REVIEW_BINDING_JSON??'');keys=JSON.parse(env.FINSER_MFIN_HOLDER_DATA_KEYS_JSON??'')}catch{throw fail('binding');}
  if(!exact(b,refs)||!ref('',b.caseRef)||!ref('V',b.scopeRef)||!ref('O',b.actorRef)||!/^PILOT-FINANCE-REF-AUTO-TURN-[a-f0-9]{32}$/.test(b.referralRef)||!ref('C',b.consentRef)||!ref('E',b.consentEventRef)||!ref('E',b.archiveRef)||!ref('E',b.requestRef)||!ref('E',b.inviteReceiptRef)||!hash(b.authorizationDigest)||!hash(b.archiveSubmissionDigest)||!hash(b.holderStatusDigest)||!utc(b.holderReceivedAt)||b.fieldCount!==20)throw fail('binding');
  const approved={caseRef:env.FINSER_MFIN_ARCHIVE_CASE_REF,scopeRef:env.FINSER_MFIN_ARCHIVE_SCOPE_REF,actorRef:env.FINSER_MFIN_ARCHIVE_ACTOR_REF,referralRef:env.FINSER_MFIN_ARCHIVE_REFERRAL_REF,consentRef:env.FINSER_MFIN_ARCHIVE_EXPECTED_CONSENT_REF,eventRef:env.FINSER_MFIN_ARCHIVE_EXPECTED_EVENT_REF,operatorKeyId:env.FINSER_MFIN_ARCHIVE_OPERATOR_KEY_ID,operatorFingerprint:env.FINSER_MFIN_ARCHIVE_OPERATOR_FINGERPRINT};
  if(['caseRef','scopeRef','actorRef','referralRef','consentRef'].some(k=>b[k]!==approved[k])||b.consentEventRef!==approved.eventRef||!keyId(approved.operatorKeyId)||!hash(approved.operatorFingerprint)||env.FINSER_MFIN_PUBLIC_ORIGIN!=='https://finserpay.com')throw fail('scope');
  const status=keys?.['finser-holder-data-status-to-movil'];if(!exact(status,['id','secret'])||!keyId(status.id)||!keyId(env.FINSER_MFIN_HOLDER_DATA_ENCRYPTION_KEY_ID))throw fail('key');
  const statusKey={id:status.id,secret:key(status.secret)},encryptionKey=key(env.FINSER_MFIN_HOLDER_DATA_ENCRYPTION_KEY),providerEnvironment=String(env.DATACREDITO_ENVIRONMENT??'').trim().toLowerCase();if(timingSafeEqual(statusKey.secret,encryptionKey)||!['prod','production'].includes(providerEnvironment))throw fail('provider');
  let suppliedDiagnostic=null,ownerDecision=null;if(resolution){try{suppliedDiagnostic=JSON.parse(env.FINSER_MFIN_HOLDER_DATA_REVIEW_RESOLUTION_DIAGNOSTIC_JSON??'');ownerDecision=JSON.parse(env.FINSER_MFIN_HOLDER_DATA_REVIEW_RESOLUTION_DECISION_JSON??'')}catch{throw fail('resolution-proof');}if(!exact(suppliedDiagnostic,['payload','keyId','signature'])||!exact(suppliedDiagnostic.payload,diagnosticFields)||suppliedDiagnostic.keyId!==statusKey.id||!hash(suppliedDiagnostic.signature)||!exact(ownerDecision,decisionFields))throw fail('resolution-proof');}
  return {commit,diagnostic,resolution,execute:resolution?resolutionExecute==='true':execute==='true',suppliedDiagnostic,ownerDecision,binding:b,approved,statusKey,encryptionKey,encryptionKeyId:env.FINSER_MFIN_HOLDER_DATA_ENCRYPTION_KEY_ID,providerEnvironment};
}

function verifyEnvelope(value,b,statusKey){
  if(!exact(value,['payload','keyId','signature'])||value.keyId!==statusKey.id||!hash(value.signature)||!exact(value.payload,receiptFields)||value.payload.version!==1||value.payload.source!==domain||value.payload.requestRef!==b.requestRef||value.payload.caseRef!==b.caseRef||value.payload.holderStatusDigest!==b.holderStatusDigest||value.payload.holderReceivedAt!==b.holderReceivedAt||value.payload.identityVerified!==false||value.payload.newCreditCheck!==false||value.payload.historicalConsentVerified!==false||value.payload.draftStep!==1)return false;
  const p=value.payload;if(['inviteReceiptRef','consentRef','consentEventRef','authorizationDigest','archiveRef','archiveSubmissionDigest','fieldCount'].some(k=>p[k]!==b[k])||!['verified','imported'].includes(p.status)||!hash(p.assessmentDigest)||!hash(p.draftDigest)||!hash(p.submissionReceiptDigest)||!utc(p.observedAt))return false;
  if(![p.matchedFieldCount,p.validFieldCount,p.conflictingFieldCount,p.importedMissingCount,p.remainingFieldCount].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=p.fieldCount)||p.matchedFieldCount+p.conflictingFieldCount+p.importedMissingCount>p.validFieldCount||(p.status==='imported')!==(p.importedMissingCount>0)||p.status==='imported'&&p.conflictingFieldCount!==0)return false;
  const expected=createHmac('sha256',statusKey.secret).update(`${domain}\n${canon(p)}`,'utf8').digest('hex');return timingSafeEqual(Buffer.from(expected,'hex'),Buffer.from(value.signature,'hex'));
}
function finalizeConflictDiagnostic(plan,prior,updatedAt,statusKey,b){
  if(Object.keys(plan.patch).length!==0||prior.payload.status!=='verified'||prior.payload.importedMissingCount!==0||prior.payload.conflictingFieldCount<1||!Array.isArray(plan.conflicts)||plan.conflicts.length!==prior.payload.conflictingFieldCount)return null;
  const current=plan.finalize({fields:[],updatedAt});
  if(!current||!verifyEnvelope(current,b,statusKey)||receiptFields.filter(k=>k!=='observedAt').some(k=>canon(current.payload[k])!==canon(prior.payload[k])))return null;
  const fields=new Set(['clientePrimerNombre','clientePrimerApellido','clienteTipoDocumento','clienteDocumento','clienteFechaExpedicion','clienteFechaNacimiento','clienteTelefono','clienteCorreo','clienteDepartamento','clienteCiudad','clienteGenero','clienteEstadoCivil','clienteEstrato','clienteDireccion','referenciaFamiliar1Nombre','referenciaFamiliar1Parentesco','referenciaFamiliar1Telefono','referenciaFamiliar2Nombre','referenciaFamiliar2Parentesco','referenciaFamiliar2Telefono']);
  if(plan.conflicts.some(c=>!exact(c,['field','category'])||!fields.has(c.field)||!['normalization-equivalent','substantive'].includes(c.category))||new Set(plan.conflicts.map(c=>c.field)).size!==plan.conflicts.length)return null;
  // Bind this classification to the immutable previously accepted review. No
  // customer values, internal draft IDs, ref identifiers or prior signature are emitted.
  const priorReviewDigest=createHmac('sha256',statusKey.secret).update(`${diagnosticDomain}:prior\n${canon(prior)}`,'utf8').digest('hex');
  const payload={version:1,source:diagnosticDomain,priorReviewDigest,conflictingFieldCount:plan.conflicts.length,conflicts:plan.conflicts.map(({field,category})=>({field,category})),equivalenceDoesNotAuthorizeWrite:true,draftStep:1,newCreditCheck:false,identityVerified:false,historicalConsentVerified:false,observedAt:current.payload.observedAt};
  return {payload,keyId:statusKey.id,signature:createHmac('sha256',statusKey.secret).update(`${diagnosticDomain}\n${canon(payload)}`,'utf8').digest('hex')};
}
function verifyDateDiagnostic(value,prior,statusKey){
  if(!exact(value,['payload','keyId','signature'])||!exact(value.payload,diagnosticFields)||value.keyId!==statusKey.id||!hash(value.signature)||prior.payload.status!=='verified'||prior.payload.conflictingFieldCount!==1||prior.payload.importedMissingCount!==0)return null;
  const p=value.payload,priorReviewDigest=createHmac('sha256',statusKey.secret).update(`${diagnosticDomain}:prior\n${canon(prior)}`,'utf8').digest('hex');
  if(p.version!==1||p.source!==diagnosticDomain||p.priorReviewDigest!==priorReviewDigest||p.conflictingFieldCount!==1||!Array.isArray(p.conflicts)||p.conflicts.length!==1||!exact(p.conflicts[0],['field','category'])||p.conflicts[0].field!=='clienteFechaExpedicion'||p.conflicts[0].category!=='substantive'||p.equivalenceDoesNotAuthorizeWrite!==true||p.draftStep!==1||p.newCreditCheck!==false||p.identityVerified!==false||p.historicalConsentVerified!==false||!utc(p.observedAt)||Date.parse(p.observedAt)<Date.parse(prior.payload.observedAt)||Date.parse(p.observedAt)>Date.now())return null;
  const expected=createHmac('sha256',statusKey.secret).update(`${diagnosticDomain}\n${canon(p)}`,'utf8').digest('hex');if(!timingSafeEqual(Buffer.from(expected,'hex'),Buffer.from(value.signature,'hex')))return null;
  return {priorReviewDigest,diagnosticDigest:createHmac('sha256',statusKey.secret).update(`${resolutionDomain}:diagnostic\n${canon(value)}`,'utf8').digest('hex')};
}
function verifyOwnerDecision(decision,proof,diagnostic){
  if(!exact(decision,decisionFields)||decision.version!==1||decision.purpose!=='holder-date-source-selection-v1'||decision.priorReviewDigest!==proof.priorReviewDigest||decision.diagnosticDigest!==proof.diagnosticDigest||!['form','draft'].includes(decision.selectedSource)||!utc(decision.approvedAt)||Date.parse(decision.approvedAt)<Date.parse(diagnostic.payload.observedAt)||Date.parse(decision.approvedAt)>Date.now()||!hash(decision.authorizationDigest)||!hash(decision.ownerDecisionDigest))return null;
  const {ownerDecisionDigest,...approved}=decision;if(sha(canon(approved))!==ownerDecisionDigest)return null;
  return {...proof,ownerDecisionDigest,selectedSource:decision.selectedSource};
}
function verifyResolutionEnvelope(value,prior,proof,statusKey){
  if(!exact(value,['payload','keyId','signature'])||!exact(value.payload,resolutionFields)||value.keyId!==statusKey.id||!hash(value.signature))return false;
  const p=value.payload,old=prior.payload;
  if(p.version!==1||p.source!==resolutionDomain||p.status!=='imported'||p.priorReviewDigest!==proof.priorReviewDigest||p.diagnosticDigest!==proof.diagnosticDigest||p.ownerDecisionDigest!==proof.ownerDecisionDigest||p.selectedSource!==proof.selectedSource||p.resolvedConflictField!=='clienteFechaExpedicion'||p.resolvedConflictCategory!=='substantive'||p.correctedFieldCount!==(proof.selectedSource==='form'?1:0)||p.conflictingFieldCount!==0||p.importedMissingCount<1||!Number.isSafeInteger(p.importedMissingCount)||p.importedMissingCount+p.matchedFieldCount+1>p.validFieldCount||!Number.isSafeInteger(p.remainingFieldCount)||p.remainingFieldCount<0||p.remainingFieldCount>old.remainingFieldCount||!hash(p.draftDigest)||!utc(p.observedAt))return false;
  for(const k of receiptFields.filter(k=>!['source','status','conflictingFieldCount','importedMissingCount','remainingFieldCount','draftDigest','observedAt'].includes(k)))if(canon(p[k])!==canon(old[k]))return false;
  const expected=createHmac('sha256',statusKey.secret).update(`${resolutionDomain}\n${canon(p)}`,'utf8').digest('hex');return timingSafeEqual(Buffer.from(expected,'hex'),Buffer.from(value.signature,'hex'));
}

/** All operations occur inside the caller's pinned TLS transaction. No provider calls, no identity/signature or credit state changes. */
export async function reviewHolderIntakeTransaction(tx,release,{engine,verifyArchive=verifyInstalledConsentArchive,anchorOverride=anchor}={}){
  const b=release.binding,pin=release.approved,target=anchorOverride;
  if(release.diagnostic&&release.execute)throw fail('diagnostic-release');
  await tx.query("SET LOCAL timezone='UTC'");await tx.query("SET LOCAL lock_timeout='5s'");await tx.query("SET LOCAL statement_timeout='30s'");
  await tx.query("SELECT pg_advisory_xact_lock(hashtext('finser-holder-data-review-v1'))");
  const owner=await one(tx,`SELECT r.rolsuper OR r.rolbypassrls AS allowed,NOT row_security_active('${schema}.holder_intake_invitation') AND NOT row_security_active('${schema}.holder_intake_submission') AS unfiltered FROM pg_roles r WHERE r.rolname=current_user`,[],'owner');
  if(owner.allowed!==true||owner.unfiltered!==true)throw fail('owner');
  const archive=await verifyArchive(tx,pin);if(archive.archiveCount!==1||archive.preinquiryDecisionCount!==0||archive.preinquiryDispatchCount!==0)throw fail('archive');
  const install=await one(tx,`SELECT release_commit,manifest_sha256 FROM ${schema}.holder_intake_install_manifest WHERE id=1`,[],'manifest');if(install.release_commit!==installedCommit||install.manifest_sha256!==installedManifest)throw fail('manifest');
  const counts=await one(tx,`SELECT (SELECT count(*)::int FROM ${schema}.holder_intake_invitation) AS invitations,(SELECT count(*)::int FROM ${schema}.holder_intake_submission) AS submissions,to_regclass($1) IS NOT NULL AS reviewed,to_regclass($2) IS NOT NULL AS resolved`,[reviewTable,resolutionTable],'counts');if(counts.invitations!==1||counts.submissions!==1)throw fail('counts');
  const readPrincipal=async()=>{const p=(await one(tx,`SELECT ${schema}.current_institutional_principal($1,$2,$3,clock_timestamp()) AS current`,[pin.actorRef,pin.operatorKeyId,pin.caseRef],'principal')).current;if(!p||p.actorRef!==pin.actorRef||p.fingerprint!==pin.operatorFingerprint||!scopeOk(p.scope)||!utc(p.validUntil)||Date.parse(p.validUntil)<=Date.now())throw fail('principal');return p;};
  const principal=await readPrincipal();
  const scope=principal.scope;
  const intake=await one(tx,`SELECT i.invite,i.invite_receipt_ref AS "inviteReceiptRef",${format('i.issued_at')} AS "issuedAt",i.operator_key_id,i.operator_fingerprint,i.ally_id,
    jsonb_build_object('receiptRef',s.receipt_ref,'fieldCount',s.field_count,'receivedAt',${format('s.received_at')},'keyId',s.key_id,'iv',s.iv,'tag',s.tag,'ciphertext',s.ciphertext) AS submission
    FROM ${schema}.holder_intake_invitation i JOIN ${schema}.holder_intake_submission s USING(request_ref,case_ref,ally_id)
    WHERE i.request_ref=$1 AND i.case_ref=$2 AND i.invite_receipt_ref=$3 AND i.scope_ref=$4 AND i.actor_ref=$5 AND i.referral_ref=$6 AND i.ally_id=$7`,[b.requestRef,b.caseRef,b.inviteReceiptRef,b.scopeRef,b.actorRef,b.referralRef,scope.allyId],'intake');
  if(intake.operator_key_id!==pin.operatorKeyId||intake.operator_fingerprint!==pin.operatorFingerprint||intake.submission.fieldCount!==b.fieldCount||intake.submission.receivedAt!==b.holderReceivedAt||['caseRef','scopeRef','actorRef','referralRef','consentRef','consentEventRef','authorizationDigest','archiveRef','archiveSubmissionDigest','requestRef'].some(k=>intake.invite?.[k]!==b[k]))throw fail('intake');
  const currentGrant=await one(tx,`SELECT ${schema}.holder_intake_archive_matches($1::jsonb,$2::jsonb) AS active`,[JSON.stringify(intake.invite),JSON.stringify(scope)],'grant');if(currentGrant.active!==true)throw fail('grant');
  const bindingDigest=sha(canon(b));let previous=null;
  if(counts.reviewed){const stored=await one(tx,`SELECT release_commit,binding_digest,record FROM ${reviewTable} WHERE id=1`,[],'review-manifest');if(stored.release_commit!==(release.diagnostic||release.resolution?originalReviewCommit:release.commit)||stored.binding_digest!==bindingDigest||!verifyEnvelope(stored.record,b,release.statusKey))throw fail('review-manifest');if(!release.diagnostic&&!release.resolution)return {reviewEnvelope:stored.record,reused:true};previous=stored.record;}
  if((release.diagnostic||release.resolution)&&!previous)throw fail('diagnostic-manifest');
  let resolutionProof=null;if(release.resolution){const diagnosis=verifyDateDiagnostic(release.suppliedDiagnostic,previous,release.statusKey);if(!diagnosis)throw fail('resolution-diagnostic');resolutionProof=verifyOwnerDecision(release.ownerDecision,diagnosis,release.suppliedDiagnostic);if(!resolutionProof)throw fail('resolution-decision');if(counts.resolved){const stored=await one(tx,`SELECT release_commit,binding_digest,record FROM ${resolutionTable} WHERE id=1`,[],'resolution-manifest');if(stored.release_commit!==release.commit||stored.binding_digest!==bindingDigest||!verifyResolutionEnvelope(stored.record,previous,resolutionProof,release.statusKey))throw fail('resolution-manifest');return {resolutionEnvelope:stored.record,reused:true};}}
  if(!release.execute&&!release.diagnostic)throw fail('review-disabled');

  // Follow the official draft operation's lock order: blacklist → operation → document → row.
  const prelim=await one(tx,`SELECT b."clienteDocumento" AS document,b."payload"->>'clienteDocumento' AS payload_document FROM public."CreditoBorrador" b JOIN public."Sede" s ON s.id=b."sedeId" WHERE b.id=$1 AND b."usuarioId"=$2 AND b."vendedorId"=$3 AND b."sedeId"=$4 AND s."aliadoId"=$5 AND b."estado"='ABIERTO'`,[target.draftId,scope.userId,scope.sellerId,scope.sedeId,scope.allyId],'draft');
  const document=String(prelim.document??'').replace(/\D/g,'');const payloadDocument=String(prelim.payload_document??'').replace(/\D/g,'');if(!/^\d{5,15}$/.test(document)||payloadDocument&&payloadDocument!==document)throw fail('document');
  await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))",['DOCUMENT_BLACKLIST:'+document]);
  const blocked=await one(tx,`SELECT EXISTS(SELECT 1 FROM public."ListaNegraDocumento" WHERE "documento"=$1 AND "activa") AS blocked`,[document],'blacklist');if(blocked.blocked!==false)throw fail('blacklist');
  await tx.query('SELECT pg_advisory_xact_lock($1::int,$2::int)',[1179865177,target.draftId]);
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text,0::bigint))',['solicitud:'+sha('document:'+document)]);
  const row=await one(tx,`SELECT b."updatedAt"::text AS exact_updated_at,jsonb_build_object('id',b.id,'scope',jsonb_build_object('role','seller','allyId',s."aliadoId",'userId',b."usuarioId",'sellerId',b."vendedorId",'sedeId',b."sedeId"),'assessmentId',b."dataCreditoAssessmentId"::text,'platform',b."plataforma",'state',b."estado",'currentStep',b."currentStep",'updatedAt',${format('b."updatedAt"')},'expiresAt',${format('b."expiresAt"')},'document',b."clienteDocumento",'phone',b."clienteTelefono",'identitySigningReachedAt',${format('b."identitySigningReachedAt"')},'withdrawalRequestedAt',${format('b."withdrawalRequestedAt"')},'creditId',b."creditoId",'closedAt',${format('b."closedAt"')},'payload',b."payload") AS draft,
    jsonb_build_object('id',a.id::text,'scope',jsonb_build_object('role','seller','allyId',a."aliadoId",'userId',a."userId",'sellerId',a."sellerId",'sedeId',a."sedeId"),'providerEnvironment',a."providerEnvironment",'platform',a.platform,'status',a.status,'decision',a.decision,'createdAt',${format('a."createdAt"')},'consentAt',${format('a."consentAt"')},'updatedAt',${format('a."updatedAt"')},'expiresAt',${format('a."expiresAt"')},'retainedUntil',${format('a."retainedUntil"')},'documentHash',a."documentHash",'surnameHash',a."surnameHash",'consumedAt',${format('a."consumedAt"')},'claimedAt',${format('a."claimedAt"')},'claimTokenHash',a."claimTokenHash",'creditId',a."creditId",'reusedFromAssessmentId',a."reusedFromAssessmentId"::text) AS assessment
    FROM public."CreditoBorrador" b JOIN public."DataCreditoAssessment" a ON a.id=b."dataCreditoAssessmentId" JOIN public."Sede" s ON s.id=b."sedeId"
    WHERE b.id=$1 AND a."claimExpiresAt" IS NULL ${release.diagnostic?'':'FOR UPDATE OF b,a'}`,[target.draftId],'lock-draft');
  if(!row.draft||!row.assessment||String(row.draft.document??'').replace(/\D/g,'')!==document||!sameScope(row.draft.scope,scope)||!sameScope(row.assessment.scope,scope))throw fail('owner');
  const workflows=await one(tx,`SELECT EXISTS(SELECT 1 FROM public."FirmaSeguroProcess" WHERE "draftId"=$1) AS signature,
    EXISTS(SELECT 1 FROM public."FirmaSeguroDraftDispatch" WHERE "draftId"=$1) AS dispatch,
    EXISTS(SELECT 1 FROM public."VeriffIdentityValidation" WHERE "draftId"=$1) AS identity,
    EXISTS(SELECT 1 FROM public."AucoFactoryProcess" WHERE "draftId"=$1 AND NOT("state"='READY' AND "revision"=0 AND "faceHash" IS NULL AND "docHash" IS NULL AND "ticketHash" IS NULL AND "mobileHash" IS NULL AND "sealed" IS NULL AND "completedAt" IS NULL AND "creditoId" IS NULL)) AS auco,
    EXISTS(SELECT 1 FROM public."AucoFactoryAudit" WHERE "draftId"=$1) AS auco_audit`,[target.draftId],'workflow');
  if(Object.values(workflows).some(v=>v!==false)||Object.entries(row.draft.payload??{}).some(([k,v])=>/^firmaSeguro.*CorrectionPending$/.test(k)&&v===true))throw fail('workflow');
  const clock=await one(tx,'SELECT clock_timestamp() AS now',[],'clock');const now=new Date(clock.now);
  let reviewStage='match';const allowedStages=['configuration','assessment-context','intake-binding','intake-receipt','aad','field-schema','identity-hash','draft-merge'];
  const originalPlan=engine.planHolderRecordReview({binding:{...b,...target,scope,providerEnvironment:release.providerEnvironment},record:{invite:intake.invite,inviteReceiptRef:intake.inviteReceiptRef,issuedAt:intake.issuedAt,submission:intake.submission},draft:row.draft,assessment:row.assessment,encryptionKey:release.encryptionKey,encryptionKeyId:release.encryptionKeyId,statusKey:release.statusKey,hashIdentity:engine.hashIdentity,now,diagnostic:stage=>{if(allowedStages.includes(stage))reviewStage=stage;}});if(!originalPlan)throw fail('data-'+reviewStage);
  let updatedAt=row.draft.updatedAt;
  if(release.diagnostic){
    if(!sameScope((await readPrincipal()).scope,scope))throw fail('principal');
    const diagnosticEnvelope=finalizeConflictDiagnostic(originalPlan,previous,updatedAt,release.statusKey,b);if(!diagnosticEnvelope)throw fail('diagnostic-drift');
    return {diagnosticEnvelope,reused:true};
  }
  let plan=originalPlan;
  if(release.resolution){const current=finalizeConflictDiagnostic(originalPlan,previous,updatedAt,release.statusKey,b);if(!current||current.payload.priorReviewDigest!==resolutionProof.priorReviewDigest||canon(current.payload.conflicts)!==canon(release.suppliedDiagnostic.payload.conflicts))throw fail('resolution-drift');plan=originalPlan.resolveDateExpedition(resolutionProof);if(!plan)throw fail('resolution-plan');}
  const allowDateCorrection=release.resolution===true&&resolutionProof.selectedSource==='form',fields=Object.keys(plan.patch);
  if(release.resolution&&allowDateCorrection!==fields.includes('clienteFechaExpedicion'))throw fail('resolution-field');
  if(fields.length){
    if(!sameScope((await readPrincipal()).scope,scope))throw fail('principal');
    const patch=JSON.stringify(plan.patch),changed=await one(tx,`UPDATE public."CreditoBorrador" b SET "payload"=b."payload"||$2::jsonb,"clienteTelefono"=CASE WHEN $2::jsonb ? 'clienteTelefono' AND COALESCE(b."clienteTelefono",'')='' THEN $2::jsonb->>'clienteTelefono' ELSE b."clienteTelefono" END,"updatedAt"=clock_timestamp()
      WHERE b.id=$1 AND b."usuarioId"=$3 AND b."vendedorId"=$4 AND b."sedeId"=$5 AND b."dataCreditoAssessmentId"=$6::uuid AND b."currentStep"=1 AND b."estado"='ABIERTO' AND b."identitySigningReachedAt" IS NULL AND b."withdrawalRequestedAt" IS NULL AND b."creditoId" IS NULL AND b."closedAt" IS NULL AND b."expiresAt">clock_timestamp() AND b."updatedAt"=$7::timestamptz AND b."payload"=$8::jsonb
      AND NOT EXISTS(SELECT 1 FROM jsonb_object_keys($2::jsonb) k WHERE COALESCE(b."payload"->>k,'')<>'' AND NOT ($9::boolean AND k='clienteFechaExpedicion'))
      AND (NOT $9::boolean OR ($2::jsonb ? 'clienteFechaExpedicion' AND COALESCE(b."payload"->>'clienteFechaExpedicion','')<>'' AND b."payload"->>'clienteFechaExpedicion' IS DISTINCT FROM $2::jsonb->>'clienteFechaExpedicion'))
      AND (NOT ($2::jsonb ? 'clienteTelefono') OR regexp_replace(COALESCE(b."clienteTelefono",''),'[^0-9]','','g') IN ('',$2::jsonb->>'clienteTelefono'))
      RETURNING ${format('b."updatedAt"')} AS "updatedAt",b."payload",b."currentStep",b."clienteTelefono" AS phone`,[target.draftId,patch,scope.userId,scope.sellerId,scope.sedeId,row.assessment.id,row.exact_updated_at,JSON.stringify(row.draft.payload),allowDateCorrection],'patch');
    if(changed.currentStep!==1||canon(changed.payload)!==canon({...row.draft.payload,...plan.patch})||changed.phone!==(row.draft.phone||plan.patch.clienteTelefono||row.draft.phone))throw fail('patch');updatedAt=changed.updatedAt;
  }
  if(!sameScope((await readPrincipal()).scope,scope))throw fail('principal');
  const proof=plan.finalize({fields,updatedAt});if(!proof||!(release.resolution?verifyResolutionEnvelope(proof,previous,resolutionProof,release.statusKey):verifyEnvelope(proof,b,release.statusKey)))throw fail('receipt');
  const table=release.resolution?resolutionTable:reviewTable,immutable=release.resolution?'deny_holder_intake_date_resolution_mutation':'deny_holder_intake_review_mutation',trigger=release.resolution?'holder_intake_date_resolution_immutable':'holder_intake_review_immutable';
  await tx.exec(`CREATE TABLE ${table}(id integer PRIMARY KEY CHECK(id=1),release_commit text NOT NULL CHECK(release_commit ~ '^[a-f0-9]{40}$'),binding_digest text NOT NULL CHECK(binding_digest ~ '^[a-f0-9]{64}$'),record jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp()); ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY; ALTER TABLE ${table} FORCE ROW LEVEL SECURITY; REVOKE ALL ON ${table} FROM PUBLIC;
    CREATE FUNCTION ${schema}.${immutable}() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$BEGIN RAISE EXCEPTION 'La evidencia de revisión es inmutable.'; END$$;
    CREATE TRIGGER ${trigger} BEFORE UPDATE OR DELETE OR TRUNCATE ON ${table} FOR EACH STATEMENT EXECUTE FUNCTION ${schema}.${immutable}(); REVOKE ALL ON FUNCTION ${schema}.${immutable}() FROM PUBLIC;`);
  const acl=await one(tx,`SELECT c.relrowsecurity AND c.relforcerowsecurity AND NOT EXISTS(SELECT 1 FROM aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) a WHERE a.grantee<>c.relowner) AS private FROM pg_class c WHERE c.oid=$1::regclass`,[table],'review-manifest');if(acl.private!==true)throw fail('review-manifest');
  await tx.query(`INSERT INTO ${table}(id,release_commit,binding_digest,record) VALUES(1,$1,$2,$3::jsonb)`,[release.commit,bindingDigest,JSON.stringify(proof)]);
  return release.resolution?{resolutionEnvelope:proof,reused:false}:{reviewEnvelope:proof,reused:false};
}

async function reviewHolderRecordFromRailwayInternal(env,{createClient,engine}={}){
  const release=verifyHolderReviewRelease(env),ownerUrl=env.DATABASE_URL,pin=normalizeCaFingerprint(env.FINSER_MFIN_EXPECTED_PG_CA_SHA256),configured=new X509Certificate(env.FINSER_MFIN_PG_CA_PEM??'');if(!configured.ca||!configured.verify(configured.publicKey)||normalizeCaFingerprint(configured.fingerprint256)!==pin)throw fail('tls');
  if(!createClient){const {Client}=(await import('pg')).default;createClient=config=>new Client(config);}
  if(!engine)engine=require('./holder-record-review.cjs');
  const bootstrap=createClient({connectionString:ownerUrl,connectionTimeoutMillis:10_000});let verified;
  try{await bootstrap.connect();verified=await openVerifiedDatabaseTls(bootstrap,ownerUrl,createClient,pin)}finally{await bootstrap.end().catch(()=>{})}
  let result;const client=verified.client;
  try{await client.query(release.execute?'BEGIN':'BEGIN READ ONLY');try{result=await reviewHolderIntakeTransaction({query:(sql,params)=>client.query(sql,params),exec:sql=>client.query(sql)},release,{engine});await client.query('COMMIT');}catch(error){await client.query('ROLLBACK').catch(()=>{});if(/^Revisión de datos protegidos no acreditada \([a-z-]+\)\.$/.test(error?.message??''))throw error;throw fail('transaction');}}
  finally{await client.end().catch(()=>{})}
  console.log(JSON.stringify({gate:release.resolution?'holder-data-review-date-resolution':release.diagnostic?'holder-data-review-conflict-diagnostic':'holder-data-review-record-only',verified:true,publicDatabaseCaVerified:true,readOnly:!release.execute,...result}));return result;
}

export async function reviewHolderRecordFromRailway(env=process.env,options={}){
  try{return await reviewHolderRecordFromRailwayInternal(env,options)}catch(error){if(/^Revisión de datos protegidos no acreditada \([a-z-]+\)\.$/.test(error?.message??''))throw error;throw fail('connection');}
}
