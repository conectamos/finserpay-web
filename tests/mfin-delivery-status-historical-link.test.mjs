import assert from 'node:assert/strict';
import {createHash,createHmac} from 'node:crypto';
import test from 'node:test';
import {createJiti} from 'jiti';

const jiti=createJiti(import.meta.url,{fsCache:false});
const {createOfficialDeliveryCanonicalPorts}=await jiti.import('../lib/integraciones/movil-ai/delivery-status-official-ports.ts');
const {createDeliveryReadBoundaryPool}=await jiti.import('../lib/integraciones/movil-ai/delivery-status-read-pool.ts');
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value!==null&&typeof value==='object'?'{'+Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([key,item])=>JSON.stringify(key)+':'+canonical(item)).join(',')+'}':JSON.stringify(value);
const digestOpaque=value=>createHash('sha256').update(canonical(value),'utf8').digest('hex');
const ref=(kind,char)=>`MFIN-${kind?kind+'-':''}${char.repeat(32)}`,hash=char=>char.repeat(64);
const now=new Date('2026-12-27T06:00:00.000Z'),issuedAt='2026-12-27T05:00:00.000Z',validUntil='2026-12-28T05:00:00.000Z';
const binding={caseRef:ref('','a'),scopeRef:ref('V','b'),referralRef:'PILOT-FINANCE-REF-AUTO-TURN-'+'c'.repeat(32),planDigest:hash('d')};
const scope={allyId:1,sedeId:2,userId:3,sellerId:4,role:'seller'};
const context={draftId:17,draftRef:ref('B','e'),assessmentId:'11111111-1111-4111-8111-111111111111',scope,consentEventRef:ref('E','f')};
// Fresh opaque observation pin differs intentionally from official escrow ref.
const officialDraftRef=ref('B','1'),resultRef=ref('R','2');
const request={caseRef:binding.caseRef,draftRef:officialDraftRef,resultRef};
const consent={eventRef:context.consentEventRef,consentVersion:'reuse-finser-v1',actDigest:hash('3'),decision:'granted',authorizationDigest:hash('4')};
const historical={source:'institutional-verified',caseRef:binding.caseRef,draftRef:officialDraftRef,assessmentId:context.assessmentId,draftId:context.draftId,scope,holderRef:ref('H','5'),holderBindingDigest:hash('6'),purpose:'evaluate-financial-risk',decision:'granted',holderVerified:true,authorizationVerified:true,actDigest:hash('7'),authorizationDigest:hash('8'),originalEvidenceDigest:hash('9'),occurredAt:'2026-12-26T04:00:00.000Z',validUntil};
const verifiedReview={source:'institutional-verified',request,scope,consent,assessmentId:context.assessmentId,draftId:context.draftId,holderRef:historical.holderRef,expedientRef:ref('E','0'),holderEvidenceDigest:hash('a'),identityBindingDigest:historical.holderBindingDigest,assessmentEvidenceDigest:hash('b'),draftBindingDigest:hash('c'),verifiedAt:issuedAt,validUntil,holderBindingDigest:historical.holderBindingDigest,historicalActDigest:historical.actDigest,historicalAuthorizationDigest:historical.authorizationDigest,historicalConsent:historical,currentConsent:{consent,holderVerified:true,authorizationVerified:true,validUntil}};
const review={...verifiedReview,holderVerified:true,authorizationVerified:true,identityBindingVerified:true,assessmentEvidenceVerified:true};
const link={draft_ref:officialDraftRef,result_ref:resultRef,expedient_ref:review.expedientRef,review_digest:digestOpaque(verifiedReview),holder_evidence_digest:review.holderEvidenceDigest,identity_binding_digest:review.identityBindingDigest,draft_binding_digest:review.draftBindingDigest,verified_at:issuedAt,valid_until:validUntil,proof_source:'institutional-verified',consentAt:'2026-12-26T04:30:00.000Z',createdAt:'2026-12-26T04:31:00.000Z'};
const providerSubject=(kind,value)=>`${kind}:${digestOpaque(value)}`;
const testKey=Buffer.alloc(32,42),sign=(metadata,value)=>createHmac('sha256',testKey).update(canonical({metadata,value})).digest('hex');
function receipt(kind,subjectRef,value){
  const metadata={kind,caseRef:binding.caseRef,subjectRef,allyId:scope.allyId,issuedAt,expiresAt:validUntil,state:'active',source:'institutional-verified',keyId:'fixture-issuer',payloadDigest:digestOpaque(value)};
  return {kind,case_ref:metadata.caseRef,subject_ref:subjectRef,ally_id:scope.allyId,issued_at:issuedAt,expires_at:validUntil,state:metadata.state,proof_source:metadata.source,key_id:metadata.keyId,payload_digest:metadata.payloadDigest,signature:sign(metadata,value),sealed:value};
}
const reviewReceipt=receipt('preexisting-review',providerSubject('preexisting-review',request),review),historicReceipt=receipt('historical-assessment-consent',providerSubject('historical-assessment-consent',{caseRef:binding.caseRef,draftRef:officialDraftRef,assessmentId:context.assessmentId}),historical);

function fixture({links=[link],receipts=[reviewReceipt,historicReceipt],keys=true,activeRls=true}={}){
  const subjects=[],queries=[];
  const ports=createOfficialDeliveryCanonicalPorts({
    readCreditImeiConfirmation:()=>null,getAucoEvidenceForDraft:async()=>null,getAucoEvidenceForCredit:async()=>null,
    verifyAucoContract:()=>false,readIphoneEnrollmentReviewForDelivery:async()=>null,sanitizeIphoneDeliveryEvidenceDataUrl:async()=>'',
    providerSubject,digestOpaque,reuseConsentVersion:consent.consentVersion,reuseConsentDigest:consent.actDigest,
    openVerifiedProviderReceipt({metadata,signature,sealed},clock){
      if(!keys||metadata.payloadDigest!==digestOpaque(sealed)||metadata.expiresAt<=clock.toISOString()||signature!==sign(metadata,sealed))return null;
      return sealed;
    }
  },()=>now);
  const tx={async query(sql,params){
    queries.push({sql,params});
    if(sql.includes('FROM finser_movil_capture.preexisting_assessment_link')){
      assert.deepEqual(params,[binding.caseRef,scope.allyId,context.draftId,context.assessmentId,context.consentEventRef]);
      assert.match(sql,/l\.draft_ref,.*l\.case_ref=\$1.*l\.ally_id=\$2.*l\.draft_id=\$3.*l\.assessment_id=\$4::uuid.*l\.consent_event_ref=\$5/);
      assert.doesNotMatch(sql,/l\.draft_ref=\$/);
      return {rows:links};
    }
    if(sql.startsWith('SELECT row_security_active('))return {rows:[{active:activeRls}]};
    if(sql.startsWith("SELECT set_config('finser_movil_capture.ally_id'")){assert.deepEqual(params,['1']);return {rows:[]};}
    if(sql.includes('FROM finser_movil_capture.provider_proof_receipt')){
      subjects.push(params[1]);assert.equal(params[2],binding.caseRef);assert.equal(params[3],scope.allyId);
      return {rows:receipts.filter(r=>r.kind===params[0]&&r.subject_ref===params[1])};
    }
    throw Error('Unexpected query');
  }};
  return {subjects,queries,verify:()=>ports.verifyHistoricalReceipt(tx,context,{binding})};
}

test('authentic historical escrow with a different draftRef binds to exact observation only after both issuer receipts verify',async()=>{
  const f=fixture(),result=await f.verify();assert.ok(result);
  assert.equal(result.draftRef,context.draftRef);assert.equal(result.draftId,context.draftId);assert.equal(result.assessmentId,context.assessmentId);
  assert.equal(result.originalAuthorizationVerified,true);assert.equal(result.chronologyVerified,true);
  assert.equal(result.proofDigest,digestOpaque({review:link.review_digest,historical:historicReceipt.payload_digest,officialDraftRef,observationDraftRef:context.draftRef,draftId:context.draftId,assessmentId:context.assessmentId}));
  assert.deepEqual(f.subjects,[reviewReceipt.subject_ref,historicReceipt.subject_ref]);
  assert.ok(!f.subjects.some(subject=>subject.includes(context.draftRef)));
});

test('missing, duplicate, unverified or unrelated historical proof cannot authorize closure',async()=>{
  for(const variant of [{links:[]},{links:[link,{...link,draft_ref:ref('B','8')}]},{links:[{...link,draft_ref:'unrecognized'}]},{links:[{...link,proof_source:'fixture'}]},{receipts:[reviewReceipt]},{keys:false},{activeRls:false}])assert.equal(await fixture(variant).verify(),null);
  const wrongHistorical={...historical,draftRef:context.draftRef},wrongReceipt=receipt('historical-assessment-consent',historicReceipt.subject_ref,wrongHistorical);
  assert.equal(await fixture({receipts:[reviewReceipt,wrongReceipt]}).verify(),null);
  const wrongAssessment={...historical,assessmentId:'22222222-2222-4222-8222-222222222222'};
  assert.equal(await fixture({receipts:[reviewReceipt,receipt('historical-assessment-consent',historicReceipt.subject_ref,wrongAssessment)]}).verify(),null);
  assert.equal(await fixture({links:[{...link,review_digest:hash('5') }]}).verify(),null);
});

test('read-only boundary rejects a newly ambiguous escrow link before releasing a proof',async()=>{
  const contextSql='SELECT finser_movil_capture.read_delivery_status_context($1::jsonb,$2,$3,$4) AS value';
  const approvals={binding};
  let links=[{...link,case_ref:binding.caseRef,ally_id:scope.allyId,draft_id:context.draftId,assessment_id:context.assessmentId,consent_event_ref:context.consentEventRef}];
  let commits=0,snapshots=0,rollbacks=0;
  const raw={async query(sql){
    if(sql==='BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY')return {rows:[]};
    if(sql==='COMMIT'){commits++;return {rows:[]};}
    if(sql==='ROLLBACK'){rollbacks++;return {rows:[]};}
    if(sql.includes('read_approved_context'))return {rows:[{value:{...context,readAt:now.toISOString()}}]};
    if(sql.includes('FROM finser_delivery_read."AucoFactoryProcess"')||sql.includes('FROM finser_delivery_read.provider_proof_receipt'))return {rows:[]};
    if(sql.includes('FROM finser_delivery_read.preexisting_assessment_link')){
      snapshots++;
      assert.match(sql,/ORDER BY draft_ref,result_ref$/);
      return {rows:links};
    }
    throw Error('Unexpected query');
  },release(){}};
  const pool=createDeliveryReadBoundaryPool({connect:async()=>raw},approvals);
  const begin=async()=>{const tx=await pool.connect();await tx.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');await tx.query(contextSql,[JSON.stringify({caseRef:binding.caseRef}),'actor','key','fp']);return tx};
  let tx=await begin();await tx.query('COMMIT');assert.equal(commits,1);assert.equal(snapshots,2);
  tx=await begin();links=[...links,{...links[0],draft_ref:ref('B','8'),result_ref:ref('R','9')}];
  await assert.rejects(()=>tx.query('COMMIT'));assert.equal(commits,1);assert.equal(snapshots,4);
  await tx.query('ROLLBACK');assert.equal(rollbacks,1);
});
