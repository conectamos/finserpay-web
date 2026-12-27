import assert from 'node:assert/strict';
import { createDecipheriv, X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {createJiti} from 'jiti';
const jiti=createJiti(import.meta.url,{fsCache:false});
const {createHolderIntakeService,holderPath,holderInvitePath,holderStatusPath,validateIntakeValues,parseInvite}=await jiti.import('../lib/integraciones/movil-ai/holder-data-intake/service.ts');
const {createHolderIntakeHandlers}=await jiti.import('../lib/integraciones/movil-ai/holder-data-intake/http.ts');
const {holderChannels,signHolderDelivery,verifyHolderDelivery}=await jiti.import('../lib/integraciones/movil-ai/holder-data-intake/transport.ts');
const {createHolderIntakeRuntime,parseHolderIntakeConfiguration}=await jiti.import('../lib/integraciones/movil-ai/holder-data-intake/runtime.ts');
const now=new Date('2026-12-27T00:00:00.000Z');
const ref=(kind,c)=>`MFIN-${kind?kind+'-':''}${c.repeat(32)}`;
const authority={caseRef:ref('','a'),scopeRef:ref('V','b'),actorRef:ref('O','c'),referralRef:'PILOT-FINANCE-REF-AUTO-TURN-'+'d'.repeat(32),operatorKeyId:'test-principal',operatorFingerprint:'e'.repeat(64)};
const invitation={version:1,requestRef:ref('E','1'),...Object.fromEntries(Object.entries(authority).slice(0,4)),consentRef:ref('C','2'),consentEventRef:ref('E','3'),authorizationDigest:'f'.repeat(64),archiveRef:ref('E','4'),archiveSubmissionDigest:'a'.repeat(64),expiresAt:new Date(now.valueOf()+10*60_000).toISOString()};
const keys=Object.fromEntries(holderChannels.map((channel,i)=>[channel,{id:`holder-key-${i}`,secret:Buffer.alloc(32,i+2)}]));
const origin='https://fixture.invalid';
const identity={clientePrimerNombre:'Ejemplo',clientePrimerApellido:'Ficticio',clienteTipoDocumento:'CEDULA_DE_CIUDADANIA',clienteDocumento:'1234500001',clienteFechaExpedicion:'2020-01-01',clienteFechaNacimiento:'2000-01-01',clienteTelefono:'3000000001',clienteCorreo:'prueba@example.invalid',clienteDepartamento:'BOGOTA_DC',clienteCiudad:'Bogotá',clienteGenero:'OTRO',clienteEstadoCivil:'SOLTERO',clienteEstrato:'3',clienteDireccion:'Calle ficticia 01'};
const references={referenciaFamiliar1Nombre:'Referencia Uno',referenciaFamiliar1Parentesco:'Prima',referenciaFamiliar1Telefono:'3000000002',referenciaFamiliar2Nombre:'Referencia Dos',referenciaFamiliar2Parentesco:'Hermano',referenciaFamiliar2Telefono:'3000000003'};
const dataKey=Buffer.alloc(32,22),tokenKey=Buffer.alloc(32,23),dataKeyId='synthetic-data';
function fixture(){
 const rows=[],sealed=[];let calls=0,clock=now.valueOf(),authorized=true;
 const store={async invite(row){calls++;if(!authorized)return null;const prior=rows.find(r=>r.invite.requestRef===row.invite.requestRef);if(prior)return !prior.submission&&JSON.stringify(prior.invite)===JSON.stringify(row.invite)&&prior.tokenHash===row.tokenHash?'duplicate':null;rows.push(row);return 'issued'},async readToken(hash){calls++;return authorized?rows.find(r=>r.tokenHash===hash)??null:null},async submit(hash,incoming){calls++;const row=rows.find(r=>r.tokenHash===hash);if(!row||row.submission||!authorized)return false;row.submission={receiptRef:incoming.receiptRef,fieldCount:incoming.fieldCount,receivedAt:incoming.receivedAt};sealed.push(incoming);return true},async status(input){calls++;return authorized?rows.find(r=>r.invite.requestRef===input.requestRef&&r.inviteReceiptRef===input.inviteReceiptRef)??null:null}};
 const service=createHolderIntakeService({enabled:true,origin,store,authority,expectedConsentRef:invitation.consentRef,expectedConsentEventRef:invitation.consentEventRef,tokenKey,dataKey,dataKeyId,clock:()=>new Date(clock)});
 const http=createHolderIntakeHandlers({enabled:true,origin,service,keys,clock:()=>new Date(clock)});
 return {store,service,http,rows,sealed,get calls(){return calls},advance(ms){clock+=ms},revoke(){authorized=false}};
}
function signedReq(channel,path,body,at=now){const signed=signHolderDelivery(channel,keys[channel],body,at);return new Request(origin+path,{method:'POST',headers:signed.headers,body:signed.body});}
const requestForm=(body,originHeader=origin)=>new Request(origin+holderPath,{method:'POST',headers:{'Content-Type':'application/json',Origin:originHeader,'Sec-Fetch-Site':'same-origin'},body:JSON.stringify(body)});
const statusBody=result=>({version:1,requestRef:result.requestRef,caseRef:authority.caseRef,inviteReceiptRef:result.inviteReceiptRef});
test('gate closed and unauthorized/expired/other case avoid persistence',async()=>{
 const f=fixture();const disabled=createHolderIntakeRuntime({});assert.equal((await disabled.invitePOST(new Request(origin+holderInvitePath))).status,404);
 assert.equal((await f.http.invitePOST(signedReq(holderChannels[0],holderInvitePath,{...invitation,caseRef:ref('','9')}))).status,409);
 assert.equal((await f.http.invitePOST(signedReq(holderChannels[0],holderInvitePath,{...invitation,consentRef:ref('C','9')}))).status,409);
 assert.equal((await f.http.invitePOST(signedReq(holderChannels[0],holderInvitePath,{...invitation,consentEventRef:ref('E','9')}))).status,409);
 const invalid=signedReq(holderChannels[0],holderInvitePath,invitation);invalid.headers.set('x-mfin-signature','a'.repeat(64));assert.equal((await f.http.invitePOST(invalid)).status,403);
 assert.equal((await f.http.invitePOST(signedReq(holderChannels[0],holderInvitePath,invitation,new Date(now.valueOf()-300001)))).status,403);
 assert.equal(f.calls,0);assert.equal(parseInvite({...invitation,rawIdentity:'never'}),null);
});
test('signed invitation/status are exact, independent keys and one stable invitation',async()=>{
 const f=fixture();const response=await f.http.invitePOST(signedReq(holderChannels[0],holderInvitePath,invitation));assert.equal(response.status,200);
 const body=Buffer.from(await response.arrayBuffer());const actual=verifyHolderDelivery(holderChannels[1],keys[holderChannels[1]],response.headers,body,v=>v,now);assert.equal(actual.status,'issued');assert.match(actual.link,/^https:\/\/fixture\.invalid\/precalificacion\/movil-ai\/datos#[A-Za-z0-9_-]{43}$/);assert.deepEqual(Object.keys(actual).sort(),['expiresAt','inviteReceiptRef','link','requestRef','status'].sort());
 assert.equal(verifyHolderDelivery(holderChannels[1],keys[holderChannels[0]],response.headers,body,v=>v,now),null);
 const duplicate=await f.service.invite(invitation);assert.equal(duplicate.status,'duplicate');assert.equal(duplicate.link,actual.link);assert.equal(f.rows.length,1);assert.equal(await f.service.invite({...invitation,archiveSubmissionDigest:'1'.repeat(64)}),null);
 const s=await f.http.statusPOST(signedReq(holderChannels[2],holderStatusPath,statusBody(actual)));assert.equal(s.status,200);const state=verifyHolderDelivery(holderChannels[3],keys[holderChannels[3]],s.headers,Buffer.from(await s.arrayBuffer()),v=>v,now);
 assert.deepEqual(state,{...statusBody(actual),status:'waiting',fieldCount:null,receivedAt:null});
});
test('protected form renders without holder data and rejects wrong origin',async()=>{
 const f=fixture(),issued=await f.service.invite(invitation),token=issued.link.split('#')[1];const page=await f.http.formGET(new Request(origin+holderPath));assert.equal(page.status,200);assert.match(page.headers.get('content-security-policy'),/frame-ancestors 'none'/);assert.match(page.headers.get('content-security-policy'),/img-src 'self'/);assert.equal(page.headers.get('referrer-policy'),'no-referrer');const html=await page.text();assert.ok(html.includes('Completa tus datos'));assert.ok(html.includes('history.replaceState'));assert.ok(!html.includes(token));assert.ok(!html.includes(identity.clienteDocumento));
 assert.match(html,/src="\/branding\/finserpay-wordmark-transparent\.png"/);assert.match(html,/id="form" autocomplete="off" novalidate hidden/);assert.match(html,/id="refs"[^>]*hidden disabled/);assert.equal((html.match(/data-step="[0-3]"/g)||[]).length,4);assert.match(html,/no realiza una nueva consulta a DataCrédito/);assert.doesNotMatch(html,/localStorage|sessionStorage|navigator\.sendBeacon/);
 assert.equal((await f.http.formPOST(requestForm({action:'describe',token},'https://evil.invalid'))).status,403);assert.equal((await f.http.formPOST(requestForm({action:'describe',token}))).status,200);assert.equal((await f.http.formGET(new Request(origin+holderPath+'?token='+token))).status,404);
});
test('Railway proxy listener URL is accepted only with canonical host and appropriate HTTPS transport',async()=>{
 const f=fixture(),publicHost='fixture.invalid',internal='http://0.0.0.0:3000';
 const proxyHeaders={host:publicHost,'x-forwarded-host':publicHost,'x-forwarded-proto':'https'};
 const proxyPage=await f.http.formGET(new Request(internal+holderPath,{headers:proxyHeaders}));assert.equal(proxyPage.status,200);
 const rejected=[{...proxyHeaders,host:'evil.invalid'},{...proxyHeaders,'x-forwarded-host':'evil.invalid'},{...proxyHeaders,'x-forwarded-proto':'http'},{...proxyHeaders,'x-forwarded-proto':'https, http'},{...proxyHeaders,host:'fixture.invalid,evil.invalid'},{'x-forwarded-host':publicHost,'x-forwarded-proto':'https'},{host:publicHost}];
 for(const headers of rejected)assert.equal((await f.http.formGET(new Request(internal+holderPath,{headers}))).status,404);
 assert.equal((await f.http.formGET(new Request('https://evil.invalid'+holderPath))).status,404);
 assert.equal((await f.http.formGET(new Request(origin+holderPath,{headers:{host:'evil.invalid'}}))).status,404);
 assert.equal((await f.http.formGET(new Request(internal+holderPath+'?invalid=1',{headers:proxyHeaders}))).status,404);
 const issued=await f.service.invite(invitation),token=issued.link.split('#')[1];
 const post=(headers)=>new Request(internal+holderPath,{method:'POST',headers:{...proxyHeaders,'Content-Type':'application/json',Origin:origin,'Sec-Fetch-Site':'same-origin',...headers},body:JSON.stringify({action:'describe',token})});
 assert.equal((await f.http.formPOST(post({}))).status,200);
 assert.equal((await f.http.formPOST(post({Origin:'https://evil.invalid'}))).status,403);
 assert.equal((await f.http.formPOST(post({'Sec-Fetch-Site':'cross-site'}))).status,403);
 assert.equal((await f.http.formPOST(post({'x-forwarded-proto':'http'}))).status,404);
});
test('internal listener request reaches scoped HMAC authentication, never trusting a forwarded host alone',async()=>{
 const f=fixture(),internal='http://localhost:3000',proxy={host:'fixture.invalid','x-forwarded-host':'fixture.invalid','x-forwarded-proto':'https'};
 const anonymous=new Request(internal+holderInvitePath,{method:'POST',headers:{...proxy,'Content-Type':'application/json'},body:'{}'});
 assert.equal((await f.http.invitePOST(anonymous)).status,403);assert.equal(f.calls,0);
 const unsignedStatus=new Request(internal+holderStatusPath,{method:'POST',headers:{...proxy,'Content-Type':'application/json'},body:'{}'});
 assert.equal((await f.http.statusPOST(unsignedStatus)).status,403);assert.equal(f.calls,0);
 const signed=()=>signHolderDelivery(holderChannels[0],keys[holderChannels[0]],invitation,now);
 for(const headers of [{...proxy,host:'evil.invalid'},{...proxy,'x-forwarded-host':'evil.invalid'},{'x-forwarded-host':'fixture.invalid','x-forwarded-proto':'https'},{...proxy,'x-forwarded-proto':'http'}]){
   const data=signed();for(const [name,value] of Object.entries(headers))data.headers.set(name,value);
   assert.equal((await f.http.invitePOST(new Request(internal+holderInvitePath,{method:'POST',headers:data.headers,body:data.body}))).status,404);
 }
 assert.equal(f.calls,0);
 const data=signed();for(const [name,value] of Object.entries(proxy))data.headers.set(name,value);
 assert.equal((await f.http.invitePOST(new Request(internal+holderInvitePath,{method:'POST',headers:data.headers,body:data.body}))).status,200);assert.equal(f.calls,1);
});
test('runtime recognizes equivalent default PostgreSQL ports without accepting a different endpoint',async()=>{
 const fixtureCa=await readFile(new URL('../scripts/movil-ai-mfin/tls-ca-root-fixture.pem',import.meta.url),'utf8');
 const pin=new X509Certificate(fixtureCa).fingerprint256.replaceAll(':','').toLowerCase();
 const writerPassword=Buffer.alloc(32,30).toString('base64url'),archivePassword=Buffer.alloc(32,31).toString('base64url');
 const base={FINSER_MFIN_HOLDER_DATA_INTAKE_ENABLED:'true',FINSER_MFIN_PUBLIC_ORIGIN:'https://finserpay.com',FINSER_MFIN_ARCHIVE_CASE_REF:authority.caseRef,FINSER_MFIN_ARCHIVE_SCOPE_REF:authority.scopeRef,FINSER_MFIN_ARCHIVE_ACTOR_REF:authority.actorRef,FINSER_MFIN_ARCHIVE_REFERRAL_REF:authority.referralRef,FINSER_MFIN_ARCHIVE_OPERATOR_KEY_ID:authority.operatorKeyId,FINSER_MFIN_ARCHIVE_OPERATOR_FINGERPRINT:authority.operatorFingerprint,FINSER_MFIN_ARCHIVE_EXPECTED_CONSENT_REF:invitation.consentRef,FINSER_MFIN_ARCHIVE_EXPECTED_EVENT_REF:invitation.consentEventRef,FINSER_MFIN_HOLDER_DATA_KEYS_JSON:JSON.stringify(Object.fromEntries(Object.entries(keys).map(([channel,key])=>[channel,{id:key.id,secret:key.secret.toString('base64url')}]))),FINSER_MFIN_HOLDER_DATA_TOKEN_KEY:tokenKey.toString('base64url'),FINSER_MFIN_HOLDER_DATA_ENCRYPTION_KEY:dataKey.toString('base64url'),FINSER_MFIN_HOLDER_DATA_ENCRYPTION_KEY_ID:dataKeyId,FINSER_MFIN_PG_CA_PEM:fixtureCa,FINSER_MFIN_EXPECTED_PG_CA_SHA256:pin,FINSER_MFIN_HOLDER_DATA_DATABASE_URL:`postgresql://finser_movil_holder_intake_writer_login:${writerPassword}@postgres.railway.internal:5432/railway`,FINSER_MFIN_ARCHIVE_WRITER_DATABASE_URL:`postgresql://finser_movil_consent_archive_writer_login:${archivePassword}@postgres.railway.internal/railway`};
 assert.ok(parseHolderIntakeConfiguration(base,now));
 assert.equal(parseHolderIntakeConfiguration({...base,FINSER_MFIN_HOLDER_DATA_DATABASE_URL:base.FINSER_MFIN_HOLDER_DATA_DATABASE_URL.replace(':5432',':5433')},now),null);
 assert.equal(parseHolderIntakeConfiguration({...base,FINSER_MFIN_HOLDER_DATA_DATABASE_URL:base.FINSER_MFIN_HOLDER_DATA_DATABASE_URL.replace('postgres.railway.internal','other.railway.internal')},now),null);
});
test('authoritative field validation, refs only by declared authorization',()=>{
 assert.equal(validateIntakeValues(identity,true,false,now)?.fieldCount,14);assert.equal(validateIntakeValues({...identity,...references},true,true,now)?.fieldCount,20);
 assert.equal(validateIntakeValues({...identity,...references},true,false,now),null);assert.equal(validateIntakeValues(identity,true,true,now),null);assert.equal(validateIntakeValues(identity,false,false,now),null);assert.equal(validateIntakeValues({...identity,clienteFechaExpedicion:'1990-01-01'},true,false,now),null);assert.equal(validateIntakeValues({...identity,...references,referenciaFamiliar2Telefono:identity.clienteTelefono},true,true,now),null);
});
test('form encrypts submission without identity verification, consumes token once and only returns metadata',async()=>{
 const f=fixture(),issued=await f.service.invite(invitation),token=issued.link.split('#')[1];const input={action:'submit',token,fields:{...identity,...references},holderDeclared:true,referencesAuthorized:true};const r=await f.http.formPOST(requestForm(input));assert.equal(r.status,200);const confirmation=await r.json();assert.equal(confirmation.status,'received');assert.equal(confirmation.fieldCount,20);assert.equal(f.sealed.length,1);assert.ok(!JSON.stringify(confirmation).includes(identity.clienteDocumento));const sealed=f.sealed[0];assert.ok(!JSON.stringify(sealed).includes(identity.clienteDocumento));
 const decipher=createDecipheriv('aes-256-gcm',dataKey,Buffer.from(sealed.iv,'base64url'));
 const canonical=JSON.stringify(Object.values(invitation));decipher.setAAD(Buffer.from(JSON.stringify(['finser-holder-data-custody-v1',canonical,issued.inviteReceiptRef,sealed.receiptRef,sealed.receivedAt,20,dataKeyId]),'utf8'));decipher.setAuthTag(Buffer.from(sealed.tag,'base64url'));const plain=JSON.parse(Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext,'base64url')),decipher.final()]).toString('utf8'));assert.equal(plain.identityVerified,false);assert.equal(plain.purpose,'record-only-holder-data');assert.equal(plain.data.clienteDocumento,identity.clienteDocumento);assert.equal(plain.referencesAuthorized,true);
 assert.equal((await f.http.formPOST(requestForm(input))).status,422);assert.equal(f.sealed.length,1);assert.equal(await f.service.describe(token),null);assert.equal((await f.service.status(statusBody(issued))).status,'received');
});
test('expired invitation and revoked authority block new submission',async()=>{
 const f=fixture(),issued=await f.service.invite(invitation),token=issued.link.split('#')[1];f.advance(11*60_000);assert.equal(await f.service.describe(token),null);assert.equal(await f.service.submit(token,identity,true,false),null);assert.equal((await f.service.status(statusBody(issued))).status,'expired');
 const other=fixture(),active=await other.service.invite(invitation);other.revoke();assert.equal(await other.service.describe(active.link.split('#')[1]),null);assert.equal(await other.service.status(statusBody(active)),null);
});
