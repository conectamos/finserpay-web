import assert from 'node:assert/strict'
import {createHash,createHmac,generateKeyPairSync,sign,X509Certificate} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import {PGlite} from '@electric-sql/pglite'
import {createJiti} from 'jiti'

const jiti=createJiti(import.meta.url,{fsCache:false})
const {createOriginationAdmissionHandler,originationAdmissionPath,originationAdmissionReceiptChannel,admissionReceiptRef}=await jiti.import('../lib/integraciones/movil-ai/multi-finance-origination/admission.ts')
const {parseOriginationAdmissionConfiguration,createOriginationAdmissionRuntime,createOriginationRegistrarPool}=await jiti.import('../lib/integraciones/movil-ai/multi-finance-origination/admission-runtime.ts')
const {ORIGINATION_SCOPE_DOCUMENT_PINS:pins,originationScopeGrantDigest,originationScopeGrantSigningBytes,registerVerifiedOriginationScope}=await jiti.import('../scripts/movil-ai-mfin/register-origination-scope.mjs')
const {MULTI_FINANCE_INITIAL_ACT:act}=await jiti.import('../lib/integraciones/movil-ai/holder-data-intake/initial-multi-finance-consent.ts')
const {MULTI_FINANCE_PRIVACY_NOTICE:notice}=await jiti.import('../lib/integraciones/movil-ai/multi-finance-origination/privacy-notice.ts')
const {originationChannels}=await jiti.import('../lib/integraciones/movil-ai/multi-finance-origination/transport.ts')
const origin='https://fixture.invalid'
const sha=value=>createHash('sha256').update(value).digest('hex')
const issuer=generateKeyPairSync('ed25519')
const ref=(kind,c)=>'MFIN-'+(kind?kind+'-':'')+c.repeat(32)
const settings={enabled:true,issuerKeyId:'fixture-scope-issuer',issuerPublicKeyPem:issuer.publicKey.export({type:'spki',format:'pem'}),issuerPublicKeySha256:sha(issuer.publicKey.export({type:'spki',format:'der'})),legacyExcludedCaseRefs:[ref('','c')]}
const receiptKey={id:'fixture-status-receipt',secret:Buffer.alloc(32,5)}
const now=new Date(),issuedAt=new Date(now.valueOf()-60_000).toISOString(),validUntil=new Date(now.valueOf()+60*60_000).toISOString()
const base={version:1,purpose:'register-new-multi-finance-origination-scope',issuerKeyId:settings.issuerKeyId,issuedAt,caseRef:ref('','a'),scopeRef:ref('V','b'),actorRef:ref('O','a'),referralRef:'PILOT-FINANCE-REF-AUTO-TURN-'+'a'.repeat(32),sellerRef:ref('S','a'),allyRef:ref('A','b'),...pins,validFrom:issuedAt,validUntil}
function envelope(payload=base,privateKey=issuer.privateKey){
  const grant={...payload,authorityDigest:originationScopeGrantDigest(payload)}
  return {grant,signature:sign(null,originationScopeGrantSigningBytes(grant),privateKey).toString('base64url')}
}
const post=(body,url=origin+originationAdmissionPath,headers={})=>new Request(url,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)})
async function verifyReceipt(response,expected,status){
  const body=Buffer.from(await response.arrayBuffer()),parsed=JSON.parse(body.toString('utf8')),h=response.headers
  assert.equal(response.status,status==='registered'?200:409)
  assert.deepEqual(Object.keys(parsed),['version','status','caseRef','authorityDigest','receiptRef','checkedAt'])
  assert.equal(h.get('x-mfin-channel'),originationAdmissionReceiptChannel);assert.equal(h.get('x-mfin-key-id'),receiptKey.id);assert.equal(h.get('x-mfin-timestamp'),parsed.checkedAt)
  const nonce=h.get('x-mfin-nonce');assert.match(nonce,/^[a-f0-9]{32}$/)
  const input='FINSER-MFIN-ORIGINATION-ADMISSION-RECEIPT-v1\0'+['POST',originationAdmissionPath,originationAdmissionReceiptChannel,receiptKey.id,parsed.checkedAt,nonce,sha(body)].join('\n')
  assert.equal(h.get('x-mfin-signature'),createHmac('sha256',receiptKey.secret).update(input,'utf8').digest('hex'))
  assert.equal(parsed.version,1);assert.equal(parsed.status,status);assert.equal(parsed.caseRef,expected.caseRef);assert.equal(parsed.authorityDigest,expected.authorityDigest)
  assert.equal(parsed.receiptRef,status==='registered'?admissionReceiptRef(expected.caseRef,expected.authorityDigest):null)
  assert.equal(h.get('cache-control'),'private, no-store, max-age=0')
  return parsed
}

test('exact authenticated authority and response; bad issuer, legacy, expiry, domain or body never register',async()=>{
  let calls=0
  const handler=createOriginationAdmissionHandler({enabled:true,origin,settings,receiptKey,clock:()=>now,async register(grant){calls++;assert.equal(grant.caseRef,base.caseRef);return {status:'registered'}}})
  const valid=envelope(),old=new Date(now.valueOf()-16*60_000).toISOString(),forged=structuredClone(valid);forged.grant.allyRef=ref('A','f')
  for(const candidate of [forged,envelope(base,generateKeyPairSync('ed25519').privateKey),envelope({...base,caseRef:settings.legacyExcludedCaseRefs[0]}),
    envelope({...base,issuedAt:old,validFrom:old}),envelope({...base,noticeDigest:'0'.repeat(64)}),{...valid,identity:'forbidden'}]){
    assert.equal((await handler(post(candidate))).status,403)
  }
  assert.equal((await handler(post(valid,'https://other.invalid'+originationAdmissionPath))).status,404)
  assert.equal((await handler(post(valid,origin+originationAdmissionPath+'?leak=1'))).status,404)
  assert.equal((await handler(post(valid,'http://127.0.0.1:3000'+originationAdmissionPath,{host:'other.invalid','x-forwarded-proto':'https'}))).status,404)
  assert.equal((await handler(post(valid,'http://127.0.0.1:3000'+originationAdmissionPath,{host:'fixture.invalid'}))).status,404)
  assert.equal((await handler(new Request(origin+originationAdmissionPath,{method:'POST',headers:{'content-type':'application/json'},body:' '+JSON.stringify(valid)}))).status,400)
  assert.equal(calls,0)
  await verifyReceipt(await handler(post(valid)),valid.grant,'registered');assert.equal(calls,1)
  await verifyReceipt(await handler(post(valid,'http://127.0.0.1:3000'+originationAdmissionPath,{host:'fixture.invalid','x-forwarded-proto':'https'})),valid.grant,'registered')
})

test('disabled route never reaches registrar, conflict receipt cannot claim registered',async()=>{
  let calls=0
  const disabled=createOriginationAdmissionRuntime({FINSER_MFIN_ORIGINATION_ADMISSION_ENABLED:'true'},{factory(){calls++;throw Error('no DB')}})
  assert.equal((await disabled(post(envelope()))).status,404);assert.equal(calls,0)
  const config={enabled:true,origin,settings,receiptKey,clock:()=>now,async register(){return {status:'conflict-reconcile'}}}
  const response=await createOriginationAdmissionHandler(config)(post(envelope()))
  await verifyReceipt(response,envelope().grant,'conflict-reconcile')
})

test('runtime claims exact document pins, dedicated DSN, official CA and explicit C02 exclusion; TLS checked before SET ROLE',async()=>{
  const certPem=await readFile(new URL('../scripts/movil-ai-mfin/tls-ca-root-fixture.pem',import.meta.url),'utf8')
  const fingerprint=new X509Certificate(certPem).fingerprint256.replaceAll(':','').toLowerCase()
  const keyValues=Object.fromEntries(originationChannels.map((channel,i)=>[channel,{id:`fixture-channel-${i}`,secret:Buffer.alloc(32,i+1).toString('base64url')}]))
  const url=(role,n)=>`postgresql://${role}:${Buffer.alloc(32,n).toString('base64url')}@postgres.railway.internal:5432/railway`
  const env={FINSER_MFIN_ORIGINATION_ENABLED:'true',FINSER_MFIN_ORIGINATION_APPROVED:'true',FINSER_MFIN_ORIGINATION_ADMISSION_ENABLED:'true',
    FINSER_MFIN_ORIGINATION_APPROVED_ACT_VERSION:act.version,FINSER_MFIN_ORIGINATION_APPROVED_ACT_DIGEST:act.digest,
    FINSER_MFIN_ORIGINATION_APPROVED_NOTICE_VERSION:notice.version,FINSER_MFIN_ORIGINATION_APPROVED_NOTICE_DIGEST:notice.digest,FINSER_MFIN_PUBLIC_ORIGIN:'https://finserpay.com',
    FINSER_MFIN_ORIGINATION_KEYS_JSON:JSON.stringify(keyValues),FINSER_MFIN_ORIGINATION_TOKEN_KEY:Buffer.alloc(32,10).toString('base64url'),
    FINSER_MFIN_ORIGINATION_ENCRYPTION_KEY:Buffer.alloc(32,11).toString('base64url'),FINSER_MFIN_ORIGINATION_ENCRYPTION_KEY_ID:'fixture-data',
    FINSER_MFIN_ORIGINATION_DATABASE_URL:url('finser_movil_origination_writer_login',20),
    FINSER_MFIN_ORIGINATION_SCOPE_REGISTRAR_DATABASE_URL:url('finser_movil_origination_scope_registrar_login',21),
    FINSER_MFIN_PG_CA_PEM:certPem,FINSER_MFIN_EXPECTED_PG_CA_SHA256:fingerprint,
    FINSER_MFIN_ORIGINATION_SCOPE_ISSUER_KEY_ID:settings.issuerKeyId,FINSER_MFIN_ORIGINATION_SCOPE_ISSUER_PUBLIC_KEY_PEM:settings.issuerPublicKeyPem,
    FINSER_MFIN_ORIGINATION_SCOPE_ISSUER_PUBLIC_KEY_SHA256:settings.issuerPublicKeySha256,
    FINSER_MFIN_ARCHIVE_CASE_REF:settings.legacyExcludedCaseRefs[0],
    FINSER_MFIN_ORIGINATION_LEGACY_EXCLUDED_CASE_REFS_JSON:JSON.stringify(settings.legacyExcludedCaseRefs)}
  const configured=parseOriginationAdmissionConfiguration(env,new Date('2026-12-27T13:00:00.000Z'));assert.ok(configured)
  assert.deepEqual(configured.settings.legacyExcludedCaseRefs,settings.legacyExcludedCaseRefs)
  for(const changes of [{FINSER_MFIN_ORIGINATION_ADMISSION_ENABLED:'false'},{FINSER_MFIN_ORIGINATION_APPROVED:'false'},
    {FINSER_MFIN_ORIGINATION_LEGACY_EXCLUDED_CASE_REFS_JSON:JSON.stringify([ref('','e')])},
    {FINSER_MFIN_ORIGINATION_SCOPE_ISSUER_PUBLIC_KEY_SHA256:'0'.repeat(64)},
    {FINSER_MFIN_ORIGINATION_SCOPE_REGISTRAR_DATABASE_URL:url('finser_movil_origination_scope_registrar_login',20)},
    {FINSER_MFIN_ORIGINATION_SCOPE_REGISTRAR_DATABASE_URL:env.FINSER_MFIN_ORIGINATION_SCOPE_REGISTRAR_DATABASE_URL+'?sslmode=disable'}]){
    assert.equal(parseOriginationAdmissionConfiguration({...env,...changes},new Date('2026-12-27T13:00:00.000Z')),null)
  }
  const calls=[]
  const factory=encrypted=>options=>{
    assert.equal(options.ssl.rejectUnauthorized,true);assert.equal(options.ssl.ca,configured.ca)
    return {async connect(){return {async query(sql){calls.push(sql);if(sql.includes('pg_stat_ssl'))return {rows:[{login:'finser_movil_origination_scope_registrar_login',effective:'finser_movil_origination_scope_registrar_login',limited:true,encrypted,membership:true,requires_role:true}]};return {rows:[]}},release(destroy){calls.push(destroy?'destroy':'release')}}}}
  }
  const connected=await createOriginationRegistrarPool(configured,factory(true)).connect();connected.release()
  assert.deepEqual(calls.map(c=>c.includes('pg_stat_ssl')?'tls':c),['RESET ROLE','tls','SET ROLE finser_movil_origination_scope_registrar','release'])
  calls.length=0;await assert.rejects(createOriginationRegistrarPool(configured,factory(false)).connect());assert.equal(calls.at(-1),'destroy');assert.ok(!calls.some(c=>c.startsWith('SET ROLE')))
})

test('real disposable custodian registration sends one signed committed receipt only, replay conflict, no form or credit records',async()=>{
  const db=new PGlite()
  try{
    await db.exec(await readFile(new URL('../scripts/movil-ai-mfin/multi-finance-origination-schema.sql',import.meta.url),'utf8'))
    await db.exec('CREATE ROLE finser_movil_origination_scope_registrar_login LOGIN NOINHERIT; GRANT finser_movil_origination_scope_registrar TO finser_movil_origination_scope_registrar_login; SET ROLE finser_movil_origination_document_registrar;')
    const canonicalAct=JSON.stringify([act.version,act.purpose,act.text,act.recipients.map(r=>[r.id,r.name]),act.privacyLinks.map(link=>[link.label,link.href])])
    const canonicalNotice=JSON.stringify([notice.version,notice.purpose,notice.title,notice.summary,notice.sections.map(s=>[s.heading,s.text]),notice.privacyLinks.map(link=>[link.label,link.href]),notice.contacts.map(c=>[c.label,c.value])])
    await db.query("INSERT INTO finser_movil_origination.authorization_document VALUES ('act',$1,$2,$3),('notice',$4,$5,$6)",[act.version,act.digest,canonicalAct,notice.version,notice.digest,canonicalNotice])
    await db.exec('RESET ROLE; SET SESSION AUTHORIZATION finser_movil_origination_scope_registrar_login; SET ROLE finser_movil_origination_scope_registrar;')
    const query=async(sql,args)=>{
      if(['BEGIN','COMMIT','ROLLBACK'].includes(sql)){await db.exec(sql);return {rows:[],rowCount:null}}
      const result=await db.query(sql,args);return {rows:result.rows,rowCount:result.affectedRows??result.rows.length}
    }
    const handler=createOriginationAdmissionHandler({enabled:true,origin,settings,receiptKey,clock:()=>new Date(),register:(grant,at)=>registerVerifiedOriginationScope(query,grant,at)})
    const valid=envelope()
    await verifyReceipt(await handler(post(valid)),valid.grant,'registered')
    await verifyReceipt(await handler(post(valid)),valid.grant,'conflict-reconcile')
    const other=envelope({...base,sellerRef:ref('S','8')})
    await verifyReceipt(await handler(post(other)),other.grant,'conflict-reconcile')
    await assert.rejects(db.query('SELECT * FROM finser_movil_origination.scope_authority'))
    await assert.rejects(db.query('SELECT * FROM finser_movil_origination.capture'))
    await db.exec('RESET ROLE; RESET SESSION AUTHORIZATION;')
    const rows=(await db.query('SELECT case_ref,authority_digest FROM finser_movil_origination.scope_authority')).rows
    assert.deepEqual(rows,[{case_ref:valid.grant.caseRef,authority_digest:valid.grant.authorityDigest}])
    const counts=(await db.query('SELECT (SELECT count(*)::int FROM finser_movil_origination.invitation) AS invitations,(SELECT count(*)::int FROM finser_movil_origination.decision) AS decisions,(SELECT count(*)::int FROM finser_movil_origination.capture) AS captures')).rows[0]
    assert.deepEqual(counts,{invitations:0,decisions:0,captures:0})
  }finally{await db.close()}
})
