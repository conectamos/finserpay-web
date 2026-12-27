import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createJiti} from 'jiti';
test('record-only holder intake uses exact archived consent, isolated append grants and one submission',async()=>{
const db=new PGlite();
try{
 await db.exec(`CREATE SCHEMA finser_movil_capture; CREATE ROLE finser_movil_consent_archive_reader NOLOGIN NOINHERIT; GRANT USAGE ON SCHEMA finser_movil_capture TO finser_movil_consent_archive_reader;
 CREATE TABLE finser_movil_capture.consent_archive_entry (ally_id int,case_ref text,archive_ref text,source_event_ref text,consent_ref text,scope_ref text,submission_digest text,phase text,decision text,prior_event_ref text,archived_at timestamptz,record jsonb);
 ALTER TABLE finser_movil_capture.consent_archive_entry ENABLE ROW LEVEL SECURITY; ALTER TABLE finser_movil_capture.consent_archive_entry FORCE ROW LEVEL SECURITY;
 CREATE POLICY archive_scope ON finser_movil_capture.consent_archive_entry TO finser_movil_consent_archive_reader USING(ally_id::text=current_setting('finser_movil_capture.ally_id',true));
 GRANT SELECT ON finser_movil_capture.consent_archive_entry TO finser_movil_consent_archive_reader;
 CREATE FUNCTION finser_movil_capture.current_institutional_principal(p_actor text,p_key text,p_case text,p_at timestamptz) RETURNS jsonb LANGUAGE sql SECURITY DEFINER AS $$ SELECT jsonb_build_object('actorRef',p_actor,'fingerprint',repeat('a',64),'validUntil','2099-01-01T00:00:00.000Z','scope',jsonb_build_object('allyId',1,'sedeId',2,'userId',3,'sellerId',4,'role','seller')) WHERE p_key='test-key' $$; REVOKE ALL ON FUNCTION finser_movil_capture.current_institutional_principal(text,text,text,timestamptz) FROM PUBLIC;`);
 await db.exec(await readFile(new URL('../scripts/movil-ai-mfin/holder-data-intake-schema.sql',import.meta.url),'utf8'));
 const grants=(await db.query(`SELECT has_function_privilege('finser_movil_consent_archive_reader','finser_movil_capture.holder_intake_archive_matches(jsonb,jsonb)','EXECUTE') AS reader_execute,has_function_privilege('finser_movil_holder_intake_writer','finser_movil_capture.holder_intake_archive_matches(jsonb,jsonb)','EXECUTE') AS intake_execute`)).rows[0];
 assert.deepEqual(grants,{reader_execute:false,intake_execute:true});
 const m=(k,c)=>'MFIN-'+(k?k+'-':'')+c.repeat(32),scope={allyId:1,sedeId:2,userId:3,sellerId:4,role:'seller'};
 const authority={caseRef:m('','b'),scopeRef:m('V','d'),actorRef:m('O','e'),referralRef:'PILOT-FINANCE-REF-AUTO-TURN-'+'f'.repeat(32),operatorKeyId:'test-key',operatorFingerprint:'a'.repeat(64)};
 const consentRef=m('C','c'),consentEventRef=m('E','d'),archiveRef=m('E','e'),authorizationDigest='b'.repeat(64),archiveSubmissionDigest='d'.repeat(64),now=new Date(),issuedAt=now.toISOString(),expiresAt=new Date(now.getTime()+5*60_000).toISOString();
 const record={archiveRef,submissionDigest:archiveSubmissionDigest,scope,purpose:'continue-existing-financing',submission:{caseRef:authority.caseRef,scopeRef:authority.scopeRef,actorRef:authority.actorRef,referralRef:authority.referralRef,consentRef},event:{eventRef:consentEventRef,caseRef:authority.caseRef,consentRef,decision:'granted',consentVersion:'reuse-finser-v1',actDigest:'e47283dc2cc237451c6aa4dc6f38a3c5881d64aacf6cc55c13272664e9128128',authorizationDigest},act:{version:'reuse-finser-v1',purpose:'continue-existing-financing'}};
 await db.query(`INSERT INTO finser_movil_capture.consent_archive_entry VALUES(1,$1,$2,$3,$4,$5,$6,'decision','granted',NULL,clock_timestamp(),$7::jsonb)`,[authority.caseRef,archiveRef,consentEventRef,consentRef,authority.scopeRef,archiveSubmissionDigest,JSON.stringify(record)]);
 const invite={version:1,requestRef:m('E','f'),caseRef:authority.caseRef,scopeRef:authority.scopeRef,actorRef:authority.actorRef,referralRef:authority.referralRef,consentRef,consentEventRef,authorizationDigest,archiveRef,archiveSubmissionDigest,expiresAt};
 const pool={async connect(){await db.exec('SET ROLE finser_movil_holder_intake_writer');return {async query(sql,args){try{if(sql==='BEGIN'||sql==='BEGIN READ ONLY'||sql==='COMMIT'||sql==='ROLLBACK'){await db.exec(sql);return {rows:[],rowCount:null}}const r=await db.query(sql,args);return {rows:r.rows,rowCount:r.affectedRows??r.rows.length}}catch(e){throw e}},release(){}}}};
 const jiti=createJiti(import.meta.url);const {createPostgresIntakeStore}=jiti('../lib/integraciones/movil-ai/holder-data-intake/store.ts'),{parseInvite,validAuthority}=jiti('../lib/integraciones/movil-ai/holder-data-intake/service.ts');
 assert.ok(parseInvite(invite)&&validAuthority(authority));const store=createPostgresIntakeStore(pool,authority);
 const row={invite,inviteReceiptRef:m('E','7'),tokenHash:'a'.repeat(64),issuedAt,submission:null};
 const result=await store.invite(row);assert.equal(result,'issued');
 assert.equal(await store.invite({...row,issuedAt:new Date().toISOString()}),'duplicate');
 assert.equal((await store.readToken(row.tokenHash,new Date().toISOString()))?.submission,null);
 assert.equal(await store.invite({...row,invite:{...row.invite,requestRef:m('E','6')},inviteReceiptRef:m('E','5'),tokenHash:'8'.repeat(64)}),null);
 assert.equal(await store.invite({...row,invite:{...row.invite,archiveRef:m('E','6')}}),null);
 assert.equal(await store.readToken('0'.repeat(64),new Date().toISOString()),null);
 const sealed={receiptRef:m('E','8'),fieldCount:14,receivedAt:new Date().toISOString(),keyId:'fixture',iv:Buffer.alloc(12,1).toString('base64url'),tag:Buffer.alloc(16,2).toString('base64url'),ciphertext:Buffer.alloc(23,3).toString('base64url')};
 const submitted=await store.submit(row.tokenHash,sealed);assert.equal(submitted,true);assert.equal(await store.submit(row.tokenHash,sealed),false);assert.equal(await store.invite(row),null);
 const status=await store.status({version:1,requestRef:invite.requestRef,caseRef:invite.caseRef,inviteReceiptRef:row.inviteReceiptRef},new Date().toISOString());assert.deepEqual(status?.submission,{receiptRef:sealed.receiptRef,fieldCount:14,receivedAt:sealed.receivedAt});
 await assert.rejects(db.query('SELECT ciphertext FROM finser_movil_capture.holder_intake_submission'));
 await assert.rejects(db.query('SELECT record FROM finser_movil_capture.consent_archive_entry'));
 await assert.rejects(db.query('DELETE FROM finser_movil_capture.holder_intake_invitation'));
 await db.exec('RESET ROLE'); await db.query(`INSERT INTO finser_movil_capture.consent_archive_entry VALUES(1,$1,$2,$3,$4,$5,$6,'revocation','revoked',$7,clock_timestamp(),$8::jsonb)`,[authority.caseRef,m('E','2'),m('E','3'),consentRef,authority.scopeRef,archiveSubmissionDigest,consentEventRef,JSON.stringify(record)]);
 assert.equal(await store.status({version:1,requestRef:invite.requestRef,caseRef:invite.caseRef,inviteReceiptRef:row.inviteReceiptRef},new Date().toISOString()),null);
 assert.equal(await store.readToken(row.tokenHash,new Date().toISOString()),null);

 }finally{await db.close()}
});
