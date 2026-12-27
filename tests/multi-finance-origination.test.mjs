import assert from 'node:assert/strict'
import {createDecipheriv,X509Certificate} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import {createJiti} from 'jiti'

const jiti=createJiti(import.meta.url,{fsCache:false})
const {createOriginationService,originationTokenHash,originationPath,originationInvitePath,originationStatusPath}=await jiti.import('../lib/integraciones/movil-ai/multi-finance-origination/service.ts')
const {createOriginationHandlers}=await jiti.import('../lib/integraciones/movil-ai/multi-finance-origination/http.ts')
const {originationChannels,signOriginationDelivery,verifyOriginationDelivery}=await jiti.import('../lib/integraciones/movil-ai/multi-finance-origination/transport.ts')
const {MULTI_FINANCE_INITIAL_ACT:act}=await jiti.import('../lib/integraciones/movil-ai/holder-data-intake/initial-multi-finance-consent.ts')
const {MULTI_FINANCE_PRIVACY_NOTICE:notice}=await jiti.import('../lib/integraciones/movil-ai/multi-finance-origination/privacy-notice.ts')
const origin='https://finser.example.invalid'
const ref=(kind,letter)=>'MFIN-'+(kind?kind+'-':'')+letter.repeat(32)
const scope={caseRef:ref('','a'),scopeRef:ref('V','b'),actorRef:ref('O','c'),referralRef:'PILOT-FINANCE-REF-AUTO-TURN-'+'d'.repeat(32),sellerRef:ref('S','e'),allyRef:ref('A','f'),authorityDigest:'a'.repeat(64),actVersion:act.version,actDigest:act.digest,noticeVersion:notice.version,noticeDigest:notice.digest}
const fields={clientePrimerNombre:'Ejemplo',clientePrimerApellido:'Ficticio',clienteTipoDocumento:'CEDULA_DE_CIUDADANIA',clienteDocumento:'1234500001',clienteFechaNacimiento:'2000-01-01',clienteFechaExpedicion:'2020-01-01',clienteTelefono:'3000000001',clienteCorreo:'prueba@example.invalid',clienteDepartamento:'BOGOTA_DC',clienteCiudad:'Bogotá',clienteDireccion:'Calle ficticia 01',clienteGenero:'OTRO',clienteEstadoCivil:'SOLTERO',clienteEstrato:'3'}
const keys=Object.fromEntries(originationChannels.map((channel,index)=>[channel,{id:`fixture-${index+1}`,secret:Buffer.alloc(32,index+1)}]))
const tokenKey=Buffer.alloc(32,10),encryptionKey=Buffer.alloc(32,11)

function fixture(authority=scope,requestRef=ref('E','1')){
  let now=new Date('2026-12-27T13:00:00.000Z'),row=null,encrypted=null,revoked=false,calls=0
  const clock=()=>new Date(now)
  const projected=()=>row?structuredClone({invitation:row.invitation,decision:row.decision,capture:row.capture}):null
  const live=hash=>!revoked&&row?.invitation.tokenHash===hash&&row.invitation.expiresAt>now.toISOString()
  const store={
    async verifyAuthority(){return !revoked},
    async invite(invitation){calls++;if(revoked)return null;if(row)return JSON.stringify(row.invitation)===JSON.stringify(invitation)?'duplicate':null;row={invitation,decision:null,capture:null};return 'issued'},
    async readToken(hash){calls++;return live(hash)?projected():null},
    async recordDecision(hash,decision){calls++;if(!live(hash)||row.capture)return null;if(row.decision)return JSON.stringify(row.decision)===JSON.stringify(decision)?'duplicate':null;row.decision=decision;return 'recorded'},
    async capture(hash,capture){calls++;if(!live(hash)||row.decision?.decision!=='granted'||row.decision.receiptRef!==capture.consentReceiptRef||row.capture)return null;encrypted=capture;const {receiptRef,consentReceiptRef,receivedAt,fieldCount}=capture;row.capture={receiptRef,consentReceiptRef,receivedAt,fieldCount};return 'recorded'},
    async status(requestRef,inviteReceiptRef){calls++;return !revoked&&row?.invitation.requestRef===requestRef&&row.invitation.inviteReceiptRef===inviteReceiptRef?projected():null},
  }
  const service=createOriginationService({enabled:true,scope:authority,store,origin,tokenKey,encryptionKey,encryptionKeyId:'fixture-vault',clock})
  const handlers=createOriginationHandlers({enabled:true,origin,service,keys,clock})
  const invitation={version:1,requestRef,caseRef:authority.caseRef,scopeRef:authority.scopeRef,actorRef:authority.actorRef,referralRef:authority.referralRef,authorityDigest:authority.authorityDigest,issuedAt:now.toISOString(),expiresAt:new Date(now.getTime()+1_200_000).toISOString()}
  const machine=async(index,body,handler,path)=>{
    const channel=originationChannels[index],signed=signOriginationDelivery(channel,keys[channel],body,clock())
    return handler(new Request(origin+path,{method:'POST',headers:signed.headers,body:signed.body}))
  }
  const receive=async(response,index)=>{
    assert.equal(response.status,200)
    const channel=originationChannels[index],verified=verifyOriginationDelivery(channel,keys[channel],response.headers,new Uint8Array(await response.arrayBuffer()),v=>v,clock())
    assert.ok(verified);return verified
  }
  const invite=()=>machine(0,invitation,handlers.invitePOST,originationInvitePath)
  const status=value=>machine(2,{version:1,requestRef:value.requestRef,caseRef:authority.caseRef,inviteReceiptRef:value.inviteReceiptRef},handlers.statusPOST,originationStatusPath)
  const post=(body,source=origin)=>handlers.formPOST(new Request(origin+originationPath,{method:'POST',headers:{'content-type':'application/json',origin:source,'sec-fetch-site':'same-origin'},body:JSON.stringify(body)}))
  return {clock,service,handlers,invitation,machine,receive,invite,status,post,row:()=>row,encrypted:()=>encrypted,calls:()=>calls,revoke:()=>{revoked=true},advance:ms=>{now=new Date(now.getTime()+ms)}}
}

const consent=(token,decision='granted')=>({action:'initial-consent',token,version:act.version,digest:act.digest,decision,noticeVersion:notice.version,noticeDigest:notice.digest})
const submission=token=>({action:'submit',token,fields,holderDeclared:true,referencesAuthorized:false})

test('new branded form has notice and three named recipients; CSP and fragment-safe invitation only',async()=>{
  const f=fixture(),page=await f.handlers.formGET(new Request(origin+originationPath))
  assert.equal(page.status,200);assert.match(page.headers.get('content-security-policy'),/connect-src 'self'; form-action 'self'/);assert.equal(page.headers.get('referrer-policy'),'no-referrer')
  const html=await page.text();assert.match(html,/FINSER PAY/);assert.match(html,/SUMAS/);assert.match(html,/Banco de Bogotá/);assert.ok(html.includes(notice.title));assert.match(html,/<form id="form"[^>]+ hidden inert>/)
  const issued=await f.receive(await f.invite(),1),retry=await f.receive(await f.invite(),1)
  const token=new URL(issued.link).hash.slice(1);assert.match(token,/^[A-Za-z0-9_-]{43}$/);assert.equal(new URL(issued.link).pathname,originationPath);assert.equal(issued.status,'issued');assert.equal(retry.status,'duplicate');assert.equal(issued.link,retry.link);assert.equal(issued.inviteReceiptRef,retry.inviteReceiptRef);assert.equal(issued.noticeDigest,notice.digest);assert.equal(issued.actDigest,act.digest)
  const stored=f.row().invitation;assert.equal(stored.tokenHash.length,64);assert.doesNotMatch(JSON.stringify(stored),new RegExp(token));assert.equal(Object.hasOwn(stored,'consentRef'),false);assert.equal(Object.hasOwn(stored,'archiveRef'),false)
})

test('grant required before collection, then encrypted capture and minimal exact signed CRM receipt',async()=>{
  const f=fixture(),issued=await f.receive(await f.invite(),1),token=new URL(issued.link).hash.slice(1)
  assert.deepEqual(await (await f.post({action:'describe',token})).json(),{status:'waiting',initialConsent:{status:'pending',receiptRef:null,version:act.version,digest:act.digest,noticeVersion:notice.version,noticeDigest:notice.digest}})
  assert.equal((await f.post(submission(token))).status,422);assert.equal(f.encrypted(),null)
  assert.equal((await f.post({...consent(token),noticeDigest:'b'.repeat(64)})).status,403);assert.equal(f.row().decision,null)
  assert.equal((await f.post(consent(token),'https://different.invalid')).status,403)
  const grant=await (await f.post(consent(token))).json();assert.equal(grant.status,'granted');assert.deepEqual(await (await f.post(consent(token))).json(),grant);assert.equal((await f.post(consent(token,'denied'))).status,403)
  const received=await (await f.post(submission(token))).json();assert.equal(received.status,'received');assert.equal(received.fieldCount,14);assert.equal(received.consentReceiptRef,grant.receiptRef);assert.equal(received.noticeDigest,notice.digest);assert.equal(received.actDigest,act.digest);assert.equal((await f.post(submission(token))).status,422)
  const encrypted=f.encrypted();assert.equal(encrypted.keyId,'fixture-vault');assert.doesNotMatch(JSON.stringify(encrypted),/Ficticio|1234500001|prueba@example/)
  const canonical=[f.invitation.version,f.invitation.requestRef,f.invitation.caseRef,f.invitation.scopeRef,f.invitation.actorRef,f.invitation.referralRef,f.invitation.authorityDigest,f.invitation.issuedAt,f.invitation.expiresAt]
  const decipher=createDecipheriv('aes-256-gcm',encryptionKey,Buffer.from(encrypted.iv,'base64url'));decipher.setAuthTag(Buffer.from(encrypted.tag,'base64url'))
  decipher.setAAD(Buffer.from(JSON.stringify(['finser-multi-finance-origination-data-v1',canonical,issued.inviteReceiptRef,{actVersion:act.version,actDigest:act.digest,noticeVersion:notice.version,noticeDigest:notice.digest},encrypted.consentReceiptRef,encrypted.receiptRef,encrypted.receivedAt,14,'fixture-vault']),'utf8'))
  const clear=JSON.parse(Buffer.concat([decipher.update(Buffer.from(encrypted.ciphertext,'base64url')),decipher.final()]).toString('utf8'));assert.deepEqual(clear.data,fields);assert.equal(clear.identityVerified,false)
  const result=await f.receive(await f.status(issued),3);assert.equal(result.status,'received');assert.equal(result.decision.receiptRef,grant.receiptRef);assert.equal(result.capture.receiptRef,received.receiptRef);assert.equal(result.capture.consentReceiptRef,grant.receiptRef);assert.equal(result.capture.noticeDigest,notice.digest)
  const serialized=JSON.stringify(result);assert.doesNotMatch(serialized,/Ficticio|1234500001|prueba@example|ciphertext|tokenHash|fixture-vault|identityVerified/)
})

test('explicit denial is immutable and produces a signed status without capture',async()=>{
  const f=fixture(),issued=await f.receive(await f.invite(),1),token=new URL(issued.link).hash.slice(1)
  const denied=await (await f.post(consent(token,'denied'))).json();assert.equal(denied.status,'denied');assert.equal((await f.post(consent(token))).status,403);assert.equal((await f.post(submission(token))).status,422);assert.equal(f.encrypted(),null)
  const described=await (await f.post({action:'describe',token})).json();assert.equal(described.initialConsent.status,'denied')
  const result=await f.receive(await f.status(issued),3);assert.equal(result.status,'denied');assert.equal(result.capture,null);assert.equal(result.decision.receiptRef,denied.receiptRef)
})

test('authority, stale, legacy fields and signature checks fail closed',async()=>{
  const f=fixture()
  const bad={...f.invitation,caseRef:ref('','9')};assert.equal((await f.machine(0,bad,f.handlers.invitePOST,originationInvitePath)).status,409)
  assert.equal((await f.machine(0,{...f.invitation,consentRef:ref('C','1')},f.handlers.invitePOST,originationInvitePath)).status,403)
  const unauthorized=new Request(origin+originationInvitePath,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(f.invitation)});assert.equal((await f.handlers.invitePOST(unauthorized)).status,403);assert.equal(f.calls(),0)
  const issued=await f.receive(await f.invite(),1),token=new URL(issued.link).hash.slice(1);f.advance(1_200_000)
  assert.equal((await f.post({action:'describe',token})).status,403);assert.equal((await f.post(consent(token))).status,403);assert.equal((await f.receive(await f.status(issued),3)).status,'expired');f.revoke();assert.equal((await f.status(issued)).status,409)
})

test('tampered and expired machine packets cannot create another invitation',async()=>{
  const f=fixture(),channel=originationChannels[0]
  const signed=signOriginationDelivery(channel,keys[channel],f.invitation,f.clock())
  const modified={...f.invitation,requestRef:ref('E','2')}
  const tampered=new Request(origin+originationInvitePath,{method:'POST',headers:signed.headers,body:JSON.stringify(modified)})
  assert.equal((await f.handlers.invitePOST(tampered)).status,403);assert.equal(f.calls(),0)
  const issued=await f.receive(await f.invite(),1)
  assert.equal((await f.machine(0,modified,f.handlers.invitePOST,originationInvitePath)).status,409)
  f.advance(121_000)
  const stale=new Request(origin+originationInvitePath,{method:'POST',headers:signed.headers,body:signed.body})
  assert.equal((await f.handlers.invitePOST(stale)).status,403);assert.equal(f.row().invitation.requestRef,issued.requestRef)
})

test('actual runtime is disabled when environment gates are claimed without exact approval pins and credentials',async()=>{
  const {createOriginationRuntime}=await jiti.import('../lib/integraciones/movil-ai/multi-finance-origination/runtime.ts')
  let poolAttempts=0
  const disabled=createOriginationRuntime({FINSER_MFIN_ORIGINATION_ENABLED:'true',FINSER_MFIN_ORIGINATION_APPROVED:'true'},{factory(){poolAttempts++;throw Error('must never create a data pool')}})
  assert.equal((await disabled.formGET(new Request(origin+originationPath))).status,404)
  assert.equal((await disabled.invitePOST(new Request(origin+originationInvitePath,{method:'POST'}))).status,404)
  assert.equal((await disabled.statusPOST(new Request(origin+originationStatusPath,{method:'POST'}))).status,404)
  assert.equal(poolAttempts,0)
})

test('production configuration requires explicit exact content pins, disjoint keys and the verified CA; TLS is checked before the restricted role',async()=>{
  const {parseOriginationConfiguration,createOriginationPool}=await jiti.import('../lib/integraciones/movil-ai/multi-finance-origination/runtime.ts')
  const ca=await readFile(new URL('../scripts/movil-ai-mfin/tls-ca-root-fixture.pem',import.meta.url),'utf8'),fingerprint=new X509Certificate(ca).fingerprint256.replaceAll(':','').toLowerCase()
  const password=Buffer.alloc(32,20).toString('base64url'),databaseUrl=`postgresql://finser_movil_origination_writer_login:${password}@postgres.railway.internal:5432/railway`
  const env={FINSER_MFIN_ORIGINATION_ENABLED:'true',FINSER_MFIN_ORIGINATION_APPROVED:'true',FINSER_MFIN_ORIGINATION_APPROVED_ACT_VERSION:act.version,FINSER_MFIN_ORIGINATION_APPROVED_ACT_DIGEST:act.digest,FINSER_MFIN_ORIGINATION_APPROVED_NOTICE_VERSION:notice.version,FINSER_MFIN_ORIGINATION_APPROVED_NOTICE_DIGEST:notice.digest,FINSER_MFIN_PUBLIC_ORIGIN:'https://finserpay.com',FINSER_MFIN_ORIGINATION_KEYS_JSON:JSON.stringify(Object.fromEntries(Object.entries(keys).map(([channel,key])=>[channel,{id:key.id,secret:key.secret.toString('base64url')}]))),FINSER_MFIN_ORIGINATION_TOKEN_KEY:tokenKey.toString('base64url'),FINSER_MFIN_ORIGINATION_ENCRYPTION_KEY:encryptionKey.toString('base64url'),FINSER_MFIN_ORIGINATION_ENCRYPTION_KEY_ID:'fixture-data',FINSER_MFIN_ORIGINATION_DATABASE_URL:databaseUrl,FINSER_MFIN_PG_CA_PEM:ca,FINSER_MFIN_EXPECTED_PG_CA_SHA256:fingerprint}
  const now=new Date('2026-12-27T13:00:00.000Z'),config=parseOriginationConfiguration(env,now)
  assert.ok(config);assert.equal(config.databaseUrl,databaseUrl);assert.equal(config.ca,new X509Certificate(ca).toString())
  for(const overrides of [{FINSER_MFIN_ORIGINATION_APPROVED_NOTICE_DIGEST:'a'.repeat(64)},{FINSER_MFIN_ORIGINATION_APPROVED_ACT_VERSION:'otro'},{FINSER_MFIN_EXPECTED_PG_CA_SHA256:'b'.repeat(64)},{FINSER_MFIN_ORIGINATION_DATABASE_URL:databaseUrl+'?sslmode=disable'},{FINSER_MFIN_HOLDER_DATA_TOKEN_KEY:env.FINSER_MFIN_ORIGINATION_TOKEN_KEY},{FINSER_MFIN_ORIGINATION_ENCRYPTION_KEY:env.FINSER_MFIN_ORIGINATION_TOKEN_KEY}])assert.equal(parseOriginationConfiguration({...env,...overrides},now),null)
  const calls=[]
  const buildPool=(encrypted=true)=>createOriginationPool(config,options=>{
    assert.equal(options.ssl.rejectUnauthorized,true);assert.equal(options.ssl.ca,config.ca)
    return {async connect(){return {async query(sql){calls.push(sql);if(sql.includes('pg_stat_ssl'))return {rows:[{login:'finser_movil_origination_writer_login',limited:true,encrypted,member:true,sole:true}]};if(sql.includes('row_security_active'))return {rows:[{role:'finser_movil_origination_writer',limited:true,invitation_rls:true,decision_rls:true,capture_rls:true,no_authority:true,no_revocation:true,writer:true,no_ciphertext:true,immutable:true,no_legacy:true,no_credit:true}]};return {rows:[]}},release(destroy){calls.push(destroy?'destroy':'release')}}}}
  })
  const connection=await buildPool().connect();connection.release();assert.match(calls[0],/RESET ROLE/);assert.match(calls[1],/pg_stat_ssl/);assert.match(calls[2],/SET ROLE finser_movil_origination_writer/);assert.match(calls[3],/row_security_active/)
  assert.match(calls[3],/count\(\*\)=3 AND bool_and\(NOT has_table_privilege\(current_user,c\.oid/)
  assert.match(calls[3],/count\(\*\)=2 AND bool_and\(NOT has_table_privilege\(current_user,c\.oid/)
  assert.match(calls[3],/has_any_column_privilege\(current_user,c\.oid,'SELECT,INSERT,UPDATE,REFERENCES'\)/)
  assert.doesNotMatch(calls[3],/has_table_privilege\(current_user,'(?:finser_movil_capture\.|public\.)/)
  calls.length=0;await assert.rejects(buildPool(false).connect());assert.equal(calls.length,3);assert.equal(calls[2],'destroy')
})

test('one HTTP runtime resolves two independent registered cases; unauthorized scope and cross-case metadata cannot select a record',async()=>{
  const secondScope={...scope,caseRef:ref('','9'),scopeRef:ref('V','8'),actorRef:ref('O','7'),referralRef:'PILOT-FINANCE-REF-AUTO-TURN-'+'6'.repeat(32),authorityDigest:'5'.repeat(64)}
  const first=fixture(),second=fixture(secondScope,ref('E','2')),cases=[first,second]
  let resolutions=0
  const resolver={
    async invite(input){resolutions++;return cases.find(f=>f.invitation.caseRef===input.caseRef&&f.invitation.authorityDigest===input.authorityDigest)?.service??null},
    async token(token){resolutions++;return cases.find(f=>f.row()?.invitation.tokenHash===originationTokenHash(token))?.service??null},
    async status(input){resolutions++;return cases.find(f=>f.invitation.caseRef===input.caseRef&&f.invitation.requestRef===input.requestRef&&f.row()?.invitation.inviteReceiptRef===input.inviteReceiptRef)?.service??null},
  }
  const handlers=createOriginationHandlers({enabled:true,origin,resolver,keys,clock:first.clock})
  const invite=f=>f.machine(0,f.invitation,handlers.invitePOST,originationInvitePath)
  const poll=(f,value,caseRef=f.invitation.caseRef)=>f.machine(2,{version:1,caseRef,requestRef:value.requestRef,inviteReceiptRef:value.inviteReceiptRef},handlers.statusPOST,originationStatusPath)
  const post=body=>handlers.formPOST(new Request(origin+originationPath,{method:'POST',headers:{'content-type':'application/json',origin},body:JSON.stringify(body)}))
  const unsigned=new Request(origin+originationInvitePath,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(first.invitation)})
  assert.equal((await handlers.invitePOST(unsigned)).status,403);assert.equal(resolutions,0)
  assert.equal((await post({action:'describe',token:'invalid'})).status,403);assert.equal(resolutions,0)
  const issuedFirst=await first.receive(await invite(first),1),issuedSecond=await second.receive(await invite(second),1)
  const tokenFirst=new URL(issuedFirst.link).hash.slice(1),tokenSecond=new URL(issuedSecond.link).hash.slice(1);assert.notEqual(tokenFirst,tokenSecond)
  assert.equal((await post(consent(tokenFirst))).status,200);assert.equal((await post(consent(tokenSecond,'denied'))).status,200)
  assert.equal((await post(submission(tokenFirst))).status,200);assert.equal((await post(submission(tokenSecond))).status,422)
  assert.equal((await first.receive(await poll(first,issuedFirst),3)).status,'received')
  assert.equal((await second.receive(await poll(second,issuedSecond),3)).status,'denied')
  assert.equal((await poll(first,issuedSecond,first.invitation.caseRef)).status,409)
  assert.equal((await second.machine(0,{...second.invitation,authorityDigest:scope.authorityDigest},handlers.invitePOST,originationInvitePath)).status,409)
  assert.equal((await post({action:'describe',token:'A'.repeat(42)+'Q'})).status,403)
  assert.equal(first.row().decision.decision,'granted');assert.equal(second.row().decision.decision,'denied');assert.equal(second.encrypted(),null)
})
