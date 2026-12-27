import assert from 'node:assert/strict'
import {createHash,generateKeyPairSync,sign} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import {PGlite} from '@electric-sql/pglite'
import {createJiti} from 'jiti'
import {ORIGINATION_SCOPE_DOCUMENT_PINS,originationScopeGrantDigest,originationScopeGrantSigningBytes,verifyOriginationScopeGrant,registerVerifiedOriginationScope} from './register-origination-scope.mjs'

const sha=value=>createHash('sha256').update(value).digest('hex')
const keyPair=generateKeyPairSync('ed25519')
const now=new Date(),issuedAt=new Date(now.valueOf()-60_000).toISOString(),validUntil=new Date(now.valueOf()+60*60_000).toISOString()
const ref=(kind,c)=>`MFIN-${kind?kind+'-':''}${c.repeat(32)}`
const settings={enabled:true,issuerKeyId:'new-origination-approver',issuerPublicKeyPem:keyPair.publicKey.export({type:'spki',format:'pem'}),issuerPublicKeySha256:sha(keyPair.publicKey.export({type:'spki',format:'der'})),legacyExcludedCaseRefs:[ref('','c')]}
const base={version:1,purpose:'register-new-multi-finance-origination-scope',issuerKeyId:settings.issuerKeyId,issuedAt,caseRef:ref('','a'),scopeRef:ref('V','a'),actorRef:ref('O','a'),referralRef:'PILOT-FINANCE-REF-AUTO-TURN-'+'a'.repeat(32),sellerRef:ref('S','a'),allyRef:ref('A','b'),...ORIGINATION_SCOPE_DOCUMENT_PINS,validFrom:issuedAt,validUntil}
function envelope(payload=base,privateKey=keyPair.privateKey){
  const grant={...payload,authorityDigest:originationScopeGrantDigest(payload)}
  return {grant,signature:sign(null,originationScopeGrantSigningBytes(grant),privateKey).toString('base64url')}
}

test('exact signed prospective case scope, issuer and immutable document pins',()=>{
  const original=envelope(),verified=verifyOriginationScopeGrant(original,settings,now)
  assert.deepEqual(verified,original.grant)
  assert.ok(Object.isFrozen(verified))
  const reversed=Object.fromEntries(Object.entries(base).reverse())
  assert.equal(originationScopeGrantDigest(reversed),verified.authorityDigest)
  const forged=structuredClone(original);forged.grant.sellerRef=ref('S','9')
  assert.throws(()=>verifyOriginationScopeGrant(forged,settings,now))
  assert.throws(()=>verifyOriginationScopeGrant(envelope({...base,noticeDigest:'0'.repeat(64)}),settings,now))
  assert.throws(()=>verifyOriginationScopeGrant(envelope({...base,caseRef:settings.legacyExcludedCaseRefs[0]}),settings,now))
  assert.throws(()=>verifyOriginationScopeGrant(original,{...settings,enabled:false},now))
  assert.throws(()=>verifyOriginationScopeGrant(original,{...settings,legacyExcludedCaseRefs:[]},now))
  assert.throws(()=>verifyOriginationScopeGrant(original,{...settings,issuerPublicKeySha256:'0'.repeat(64)},now))
  assert.throws(()=>verifyOriginationScopeGrant(envelope(base,generateKeyPairSync('ed25519').privateKey),settings,now))
  assert.throws(()=>originationScopeGrantDigest({...base,customerDocument:'forbidden'}))
})

test('expired, future, stale, replayed-unsigned or altered grants cannot write',async()=>{
  const stale=new Date(now.valueOf()-16*60_000).toISOString()
  assert.throws(()=>verifyOriginationScopeGrant(envelope({...base,issuedAt:stale,validFrom:stale}),settings,now))
  assert.throws(()=>verifyOriginationScopeGrant(envelope({...base,validFrom:new Date(now.valueOf()+60_000).toISOString()}),settings,now))
  assert.throws(()=>verifyOriginationScopeGrant(envelope({...base,validUntil:new Date(now.valueOf()-500).toISOString()}),settings,now))
  let calls=0;const query=async()=>{calls++;throw Error('no DB allowed')}
  await assert.rejects(registerVerifiedOriginationScope(query,envelope().grant,now))
  const verified=verifyOriginationScopeGrant(envelope(),settings,now)
  await assert.rejects(registerVerifiedOriginationScope(query,verified,new Date(now.valueOf()+16*60_000)))
  assert.equal(calls,0)
})

test('wrong role rolls back, and administrative conflict is never claimed as duplicate',async()=>{
  const verified=verifyOriginationScopeGrant(envelope(),settings,now)
  const queries=[]
  await assert.rejects(registerVerifiedOriginationScope(async(sql)=>{
    queries.push(sql);return {rows:sql.startsWith('SELECT')?[{ready:false}]:[],rowCount:0}
  },verified,now))
  assert.equal(queries[0],'BEGIN');assert.equal(queries.at(-1),'ROLLBACK');assert.ok(!queries.some(sql=>sql.startsWith('INSERT')))
  const statements=[]
  const conflict=await registerVerifiedOriginationScope(async(sql,args)=>{
    statements.push({sql,args});return {rows:sql.startsWith('SELECT')?[{ready:true}]:[],rowCount:0}
  },verified,now)
  assert.deepEqual(conflict,{status:'conflict-reconcile'})
  assert.equal(statements.filter(item=>item.sql.startsWith('INSERT')).length,1)
  assert.equal(statements.at(-1).sql,'COMMIT')
  assert.ok(!statements.some(item=>/UPDATE\s+finser|DELETE\s+FROM\s+finser/i.test(item.sql)))
})

test('disposable PostgreSQL schema accepts signed administrative INSERT-only registration and leaves exact prior row for owner reconciliation',async()=>{
  const db=new PGlite()
  try{
    await db.exec(await readFile(new URL('./multi-finance-origination-schema.sql',import.meta.url),'utf8'))
    await db.exec('CREATE ROLE finser_movil_origination_scope_registrar_login LOGIN NOINHERIT; GRANT finser_movil_origination_scope_registrar TO finser_movil_origination_scope_registrar_login; SET ROLE finser_movil_origination_document_registrar;')
    const jiti=createJiti(import.meta.url,{fsCache:false}),{MULTI_FINANCE_INITIAL_ACT:a}=await jiti.import('../../lib/integraciones/movil-ai/holder-data-intake/initial-multi-finance-consent.ts')
    const {MULTI_FINANCE_PRIVACY_NOTICE:n}=await jiti.import('../../lib/integraciones/movil-ai/multi-finance-origination/privacy-notice.ts')
    const act=JSON.stringify([a.version,a.purpose,a.text,a.recipients.map(r=>[r.id,r.name]),a.privacyLinks.map(link=>[link.label,link.href])])
    const notice=JSON.stringify([n.version,n.purpose,n.title,n.summary,n.sections.map(section=>[section.heading,section.text]),n.privacyLinks.map(link=>[link.label,link.href]),n.contacts.map(contact=>[contact.label,contact.value])])
    assert.deepEqual(ORIGINATION_SCOPE_DOCUMENT_PINS,{actVersion:a.version,actDigest:a.digest,noticeVersion:n.version,noticeDigest:n.digest})
    await db.query('INSERT INTO finser_movil_origination.authorization_document VALUES (\'act\',$1,$2,$3),(\'notice\',$4,$5,$6)',[a.version,a.digest,act,n.version,n.digest,notice])
    await db.exec('RESET ROLE; SET SESSION AUTHORIZATION finser_movil_origination_scope_registrar_login; SET ROLE finser_movil_origination_scope_registrar;')
    const query=async(sql,args)=>{
      if(['BEGIN','COMMIT','ROLLBACK'].includes(sql)){await db.exec(sql);return {rows:[],rowCount:null}}
      const result=await db.query(sql,args);return {rows:result.rows,rowCount:result.affectedRows??result.rows.length}
    }
    const verified=verifyOriginationScopeGrant(envelope(),settings,now)
    assert.deepEqual(await registerVerifiedOriginationScope(query,verified,now),{status:'registered'})
    assert.deepEqual(await registerVerifiedOriginationScope(query,verified,now),{status:'conflict-reconcile'})
    const incompatible=verifyOriginationScopeGrant(envelope({...base,allyRef:ref('A','f')}),settings,now)
    assert.deepEqual(await registerVerifiedOriginationScope(query,incompatible,now),{status:'conflict-reconcile'})
    await assert.rejects(db.query('SELECT authority_digest FROM finser_movil_origination.scope_authority'))
    await db.exec('RESET ROLE; RESET SESSION AUTHORIZATION;')
    const rows=(await db.query('SELECT case_ref,authority_digest,ally_ref,seller_ref FROM finser_movil_origination.scope_authority')).rows
    assert.deepEqual(rows,[{case_ref:verified.caseRef,authority_digest:verified.authorityDigest,ally_ref:verified.allyRef,seller_ref:verified.sellerRef}])
    const counts=(await db.query('SELECT (SELECT count(*)::int FROM finser_movil_origination.invitation) AS invitations,(SELECT count(*)::int FROM finser_movil_origination.decision) AS decisions,(SELECT count(*)::int FROM finser_movil_origination.capture) AS captures')).rows[0]
    assert.deepEqual(counts,{invitations:0,decisions:0,captures:0})
  }finally{await db.close()}
})
