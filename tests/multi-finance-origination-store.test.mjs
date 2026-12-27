import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {PGlite} from '@electric-sql/pglite'
import {createJiti} from 'jiti'

const jiti=createJiti(import.meta.url,{fsCache:false})
const {createPostgresOriginationStore,createPostgresOriginationScopeResolver}=await jiti.import('../lib/integraciones/movil-ai/multi-finance-origination/store.ts')
const {MULTI_FINANCE_INITIAL_ACT:act}=await jiti.import('../lib/integraciones/movil-ai/holder-data-intake/initial-multi-finance-consent.ts')
const {MULTI_FINANCE_PRIVACY_NOTICE:notice}=await jiti.import('../lib/integraciones/movil-ai/multi-finance-origination/privacy-notice.ts')
const actMaterial=JSON.stringify([act.version,act.purpose,act.text,act.recipients.map(r=>[r.id,r.name]),act.privacyLinks.map(link=>[link.label,link.href])])
const noticeMaterial=JSON.stringify([notice.version,notice.purpose,notice.title,notice.summary,notice.sections.map(section=>[section.heading,section.text]),notice.privacyLinks.map(link=>[link.label,link.href]),notice.contacts.map(contact=>[contact.label,contact.value])])
const sha=value=>createHash('sha256').update(value,'utf8').digest('hex')
const refs=(kind,c)=>`MFIN-${kind?kind+'-':''}${c.repeat(32)}`
const login='finser_movil_origination_writer_login',group='finser_movil_origination_writer'
const schema='finser_movil_origination'
const iso=()=>new Date().toISOString()
const makeScope=(n)=>({caseRef:refs('',n),scopeRef:refs('V',n),actorRef:refs('O',n),referralRef:'PILOT-FINANCE-REF-AUTO-TURN-'+n.repeat(32),sellerRef:refs('S',n),allyRef:refs('A',n),authorityDigest:n.repeat(64),actVersion:act.version,actDigest:act.digest,noticeVersion:notice.version,noticeDigest:notice.digest})
const makeInvite=(scope,n,issuedAt=iso(),expiresAt=new Date(Date.parse(issuedAt)+5*60_000).toISOString())=>({
  requestRef:refs('E',n),caseRef:scope.caseRef,scopeRef:scope.scopeRef,actorRef:scope.actorRef,referralRef:scope.referralRef,
  issuedAt,expiresAt,tokenHash:n.repeat(64),inviteReceiptRef:refs('E',n==='1'?'a':n==='2'?'b':'c'),authorityDigest:scope.authorityDigest,
})
const makeDecision=(scope,n,decision='granted')=>({decision,actVersion:scope.actVersion,actDigest:scope.actDigest,receiptRef:refs('E',n),recordedAt:iso(),noticeVersion:scope.noticeVersion,noticeDigest:scope.noticeDigest})
const makeCapture=(decision,n)=>({consentReceiptRef:decision.receiptRef,receiptRef:refs('E',n),fieldCount:14,receivedAt:iso(),keyId:'synthetic-cipher',iv:Buffer.alloc(12,1).toString('base64url'),tag:Buffer.alloc(16,2).toString('base64url'),ciphertext:Buffer.alloc(30,3).toString('base64url')})
const sealedDigest=c=>sha([c.consentReceiptRef,c.receiptRef,c.fieldCount,c.receivedAt,c.keyId,c.iv,c.tag,c.ciphertext].join('|'))

async function admin(db){await db.exec('RESET ROLE; RESET SESSION AUTHORIZATION;')}
async function writer(db){await admin(db);await db.exec(`SET SESSION AUTHORIZATION ${login}; SET ROLE ${group};`)}
function fixturePool(db){
  let queue=Promise.resolve()
  return {async connect(){
    const previous=queue;let release
    queue=new Promise(resolve=>{release=resolve})
    await previous
    try{await writer(db)}catch(error){release();throw error}
    return {async query(sql,parameters){
      if(['BEGIN','BEGIN READ ONLY','COMMIT','ROLLBACK'].includes(sql)){await db.exec(sql);return {rows:[],rowCount:null}}
      const result=await db.query(sql,parameters)
      return {rows:result.rows,rowCount:result.affectedRows??result.rows.length}
    },release}
  }}
}
async function pin(db,scope){
  await admin(db);await db.exec('SET ROLE finser_movil_origination_scope_registrar;')
  const validFrom=new Date(Date.now()-60_000).toISOString(),validUntil=new Date(Date.now()+60*60_000).toISOString()
  await db.query(`INSERT INTO ${schema}.scope_authority(login_role,case_ref,scope_ref,actor_ref,referral_ref,seller_ref,ally_ref,authority_digest,act_version,act_digest,notice_version,notice_digest,valid_from,valid_until)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [login,scope.caseRef,scope.scopeRef,scope.actorRef,scope.referralRef,scope.sellerRef,scope.allyRef,scope.authorityDigest,scope.actVersion,scope.actDigest,scope.noticeVersion,scope.noticeDigest,validFrom,validUntil])
  await admin(db)
}
async function rawCase(db,scope,operation){
  await writer(db);await db.exec('BEGIN')
  try{
    await db.query("SELECT set_config('finser_movil_origination.scope',$1,true)",[JSON.stringify(scope)])
    const result=await operation()
    await db.exec('COMMIT');return result
  }catch(error){await db.exec('ROLLBACK');throw error}
  finally{await admin(db)}
}
async function rawCapture(db,scope,invite,capture){
  return rawCase(db,scope,()=>db.query(`INSERT INTO ${schema}.capture(request_ref,consent_receipt_ref,receipt_ref,field_count,received_at,key_id,iv,tag,ciphertext,sealed_digest)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [invite.requestRef,capture.consentReceiptRef,capture.receiptRef,capture.fieldCount,capture.receivedAt,capture.keyId,capture.iv,capture.tag,capture.ciphertext,sealedDigest(capture)]))
}

test('durable originations preserve exact approved texts and scoped one-shot ciphertext across process-store reopen',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'finser-origination-db-'))
  let db=new PGlite(directory)
  try{
    await db.exec(await readFile(new URL('../scripts/movil-ai-mfin/multi-finance-origination-schema.sql',import.meta.url),'utf8'))
    await db.exec(`CREATE ROLE ${login} LOGIN NOINHERIT; GRANT ${group} TO ${login};
      CREATE SCHEMA finser_movil_capture; CREATE TABLE finser_movil_capture.legacy_fixture(secret text);
      SET ROLE finser_movil_origination_document_registrar;`)
    assert.equal(sha(actMaterial),act.digest)
    assert.equal(sha(noticeMaterial),notice.digest)
    await db.query(`INSERT INTO ${schema}.authorization_document VALUES ('act',$1,$2,$3),('notice',$4,$5,$6)`,
      [act.version,act.digest,actMaterial,notice.version,notice.digest,noticeMaterial])
    await assert.rejects(db.query(`INSERT INTO ${schema}.authorization_document VALUES('act','wrong-digest',$1,$2)`,['0'.repeat(64),actMaterial]))
    await admin(db)

    const a=makeScope('1'),b=makeScope('2'),unregistered=makeScope('9')
    await assert.rejects(pin(db,{...a,noticeDigest:'0'.repeat(64)}))
    await pin(db,a);await pin(db,b)
    let pool=fixturePool(db),resolver=createPostgresOriginationScopeResolver(pool)
    assert.deepEqual(await resolver.invite(a.caseRef,a.authorityDigest,iso()),a)
    assert.deepEqual(await resolver.invite(b.caseRef,b.authorityDigest,iso()),b)
    assert.equal(await resolver.invite(a.caseRef,b.authorityDigest,iso()),null)
    assert.equal(await resolver.invite(unregistered.caseRef,unregistered.authorityDigest,iso()),null)

    let first=createPostgresOriginationStore(pool,a),second=createPostgresOriginationStore(pool,b)
    assert.equal(await first.verifyAuthority(a.authorityDigest,iso()),true)
    assert.equal(await createPostgresOriginationStore(pool,{...a,sellerRef:b.sellerRef}).verifyAuthority(a.authorityDigest,iso()),false)
    assert.equal(await createPostgresOriginationStore(pool,{...a,allyRef:b.allyRef}).verifyAuthority(a.authorityDigest,iso()),false)
    const one=makeInvite(a,'1'),two=makeInvite(b,'2')
    assert.equal(await first.invite(one),'issued')
    assert.equal(await first.invite(one),'duplicate')
    assert.equal(await second.invite(two),'issued')
    assert.equal(await first.invite({...one,tokenHash:'f'.repeat(64)}),null)
    assert.equal(await resolver.status(a.caseRef,two.requestRef,two.inviteReceiptRef,iso()),null)
    assert.deepEqual(await resolver.token(two.tokenHash,iso()),b)
    assert.equal(await first.readToken(two.tokenHash,iso()),null)
    assert.equal(await first.status(two.requestRef,two.inviteReceiptRef,iso()),null)
    assert.equal(await first.recordDecision(two.tokenHash,makeDecision(a,'d'),iso()),null)
    const granted=makeDecision(a,'d'),denied=makeDecision(b,'e','denied'),sealed=makeCapture(granted,'f')
    assert.equal(await first.capture(one.tokenHash,sealed,iso()),null)
    await assert.rejects(rawCapture(db,a,one,sealed))
    assert.equal(await first.recordDecision(one.tokenHash,{...granted,actDigest:'f'.repeat(64)},iso()),null)
    assert.equal(await first.recordDecision(one.tokenHash,{...granted,noticeDigest:'f'.repeat(64)},iso()),null)
    assert.deepEqual(await Promise.all([first.recordDecision(one.tokenHash,granted,iso()),first.recordDecision(one.tokenHash,granted,iso())]),['recorded','duplicate'])
    assert.equal(await first.recordDecision(one.tokenHash,{...granted,decision:'denied'},iso()),null)
    assert.equal(await second.recordDecision(two.tokenHash,denied,iso()),'recorded')
    const refused=makeCapture(denied,'9')
    assert.equal(await second.capture(two.tokenHash,refused,iso()),null)
    await assert.rejects(rawCapture(db,b,two,refused))
    assert.equal(await first.capture(one.tokenHash,{...sealed,consentReceiptRef:denied.receiptRef},iso()),null)
    assert.deepEqual(await Promise.all([first.capture(one.tokenHash,sealed,iso()),first.capture(one.tokenHash,sealed,iso())]),['recorded','duplicate'])
    assert.equal(await first.capture(one.tokenHash,{...sealed,ciphertext:Buffer.alloc(30,4).toString('base64url')},iso()),null)
    await writer(db)
    await assert.rejects(db.query(`SELECT ciphertext FROM ${schema}.capture`))
    await assert.rejects(db.query(`SELECT canonical_content FROM ${schema}.authorization_document`))
    await assert.rejects(db.query(`SELECT * FROM ${schema}.scope_authority`))
    await assert.rejects(db.query('SELECT * FROM finser_movil_capture.legacy_fixture'))
    await assert.rejects(db.query(`DELETE FROM ${schema}.decision`))
    await admin(db)
    assert.deepEqual((await rawCase(db,a,()=>db.query(`SELECT case_ref FROM ${schema}.invitation ORDER BY case_ref`))).rows,[{case_ref:a.caseRef}])
    assert.deepEqual((await rawCase(db,{...a,allyRef:b.allyRef},()=>db.query(`SELECT case_ref FROM ${schema}.invitation`))).rows,[])
    await db.close()

    // Reopen the same files, re-create independent repository objects, and verify immutable custody.
    db=new PGlite(directory);pool=fixturePool(db);resolver=createPostgresOriginationScopeResolver(pool)
    first=createPostgresOriginationStore(pool,a);second=createPostgresOriginationStore(pool,b)
    assert.deepEqual(await resolver.status(a.caseRef,one.requestRef,one.inviteReceiptRef,iso()),a)
    const state=await first.status(one.requestRef,one.inviteReceiptRef,iso())
    assert.deepEqual(state.decision,granted)
    assert.deepEqual(state.capture,{receiptRef:sealed.receiptRef,consentReceiptRef:sealed.consentReceiptRef,fieldCount:14,receivedAt:sealed.receivedAt})
    assert.deepEqual((await second.readToken(two.tokenHash,iso())).decision,denied)
    assert.equal((await second.status(two.requestRef,two.inviteReceiptRef,iso())).capture,null)
    assert.equal(await first.readToken(one.tokenHash,new Date(Date.parse(one.expiresAt)+1000).toISOString()),null)
    assert.equal(await second.recordDecision(two.tokenHash,{...denied,decision:'granted'},new Date(Date.parse(two.expiresAt)+1000).toISOString()),null)
    await admin(db)
    const docs=(await db.query(`SELECT kind,version,digest,canonical_content FROM ${schema}.authorization_document ORDER BY kind`)).rows
    assert.deepEqual(docs,[{kind:'act',version:act.version,digest:act.digest,canonical_content:actMaterial},{kind:'notice',version:notice.version,digest:notice.digest,canonical_content:noticeMaterial}])
    assert.ok(docs.every(doc=>sha(doc.canonical_content)===doc.digest))
    assert.ok(docs[0].canonical_content.includes(act.text)&&docs[1].canonical_content.includes(notice.summary))
    const counts=(await db.query(`SELECT (SELECT count(*)::int FROM ${schema}.invitation) AS invites,(SELECT count(*)::int FROM ${schema}.decision) AS decisions,(SELECT count(*)::int FROM ${schema}.capture) AS captures`)).rows[0]
    assert.deepEqual(counts,{invites:2,decisions:2,captures:1})
    await db.exec('SET ROLE finser_movil_origination_scope_registrar;')
    await db.query(`INSERT INTO ${schema}.scope_revocation(login_role,case_ref,authority_digest,revoked_at) VALUES($1,$2,$3,$4)`,[login,a.caseRef,a.authorityDigest,iso()])
    await admin(db)
    assert.equal(await first.verifyAuthority(a.authorityDigest,iso()),false)
    assert.equal(await resolver.token(one.tokenHash,iso()),null)
    assert.equal(await resolver.status(a.caseRef,one.requestRef,one.inviteReceiptRef,iso()),null)
    assert.deepEqual(await resolver.invite(b.caseRef,b.authorityDigest,iso()),b)
  }finally{
    await db.close().catch(()=>{})
    if(directory.startsWith(join(tmpdir(),'finser-origination-db-')))await rm(directory,{recursive:true,force:true})
  }
})
