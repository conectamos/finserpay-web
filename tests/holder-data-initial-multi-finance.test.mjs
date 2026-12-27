import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {createJiti} from 'jiti';

const jiti=createJiti(import.meta.url,{fsCache:false});
const {createHolderIntakeService,holderPath}=await jiti.import('../lib/integraciones/movil-ai/holder-data-intake/service.ts');
const {createHolderIntakeHandlers}=await jiti.import('../lib/integraciones/movil-ai/holder-data-intake/http.ts');
const {holderChannels}=await jiti.import('../lib/integraciones/movil-ai/holder-data-intake/transport.ts');
const {MULTI_FINANCE_INITIAL_ACT:act,createInitialMultiFinanceConsentStoreFixture,initialConsentBinding,makeInitialConsentRecord}=await jiti.import('../lib/integraciones/movil-ai/holder-data-intake/initial-multi-finance-consent.ts');
const now=new Date('2026-12-27T00:00:00.000Z');
const ref=(kind,c)=>`MFIN-${kind?kind+'-':''}${c.repeat(32)}`;
const authority={caseRef:ref('','a'),scopeRef:ref('V','b'),actorRef:ref('O','c'),referralRef:'PILOT-FINANCE-REF-AUTO-TURN-'+'d'.repeat(32),operatorKeyId:'test-principal',operatorFingerprint:'e'.repeat(64)};
const invitation={version:1,requestRef:ref('E','1'),caseRef:authority.caseRef,scopeRef:authority.scopeRef,actorRef:authority.actorRef,referralRef:authority.referralRef,consentRef:ref('C','2'),consentEventRef:ref('E','3'),authorizationDigest:'f'.repeat(64),archiveRef:ref('E','4'),archiveSubmissionDigest:'a'.repeat(64),expiresAt:new Date(now.valueOf()+10*60_000).toISOString()};
const keys=Object.fromEntries(holderChannels.map((channel,i)=>[channel,{id:`initial-consent-key-${i}`,secret:Buffer.alloc(32,i+2)}]));
const origin='https://fixture.invalid';
const identity={clientePrimerNombre:'Ejemplo',clientePrimerApellido:'Ficticio',clienteTipoDocumento:'CEDULA_DE_CIUDADANIA',clienteDocumento:'1234500001',clienteFechaExpedicion:'2020-01-01',clienteFechaNacimiento:'2000-01-01',clienteTelefono:'3000000001',clienteCorreo:'prueba@example.invalid',clienteDepartamento:'BOGOTA_DC',clienteCiudad:'Bogotá',clienteGenero:'OTRO',clienteEstadoCivil:'SOLTERO',clienteEstrato:'3',clienteDireccion:'Calle ficticia 01'};

function fixture({enabled=true,overrideConsentStore}={}){
  let clock=now.valueOf(),authorized=true;
  const rows=[],sealed=[];
  const store={
    async invite(row){if(!authorized||rows.some(existing=>existing.invite.requestRef===row.invite.requestRef))return null;rows.push(structuredClone(row));return 'issued';},
    async readToken(hash){return authorized?structuredClone(rows.find(row=>row.tokenHash===hash)??null):null;},
    async submit(hash,incoming){
      const row=rows.find(candidate=>candidate.tokenHash===hash);
      if(!authorized||!row||row.submission||row.invite.expiresAt<=new Date(clock).toISOString())return false;
      row.submission={receiptRef:incoming.receiptRef,fieldCount:incoming.fieldCount,receivedAt:incoming.receivedAt};
      sealed.push(incoming);return true;
    },
    async status(request){return structuredClone(rows.find(row=>row.invite.requestRef===request.requestRef&&row.inviteReceiptRef===request.inviteReceiptRef)??null);},
  };
  const consentStore=overrideConsentStore?.(store)??createInitialMultiFinanceConsentStoreFixture(store);
  const service=createHolderIntakeService({enabled:true,origin,store,authority,expectedConsentRef:invitation.consentRef,expectedConsentEventRef:invitation.consentEventRef,tokenKey:Buffer.alloc(32,23),dataKey:Buffer.alloc(32,22),dataKeyId:'fictional-data',clock:()=>new Date(clock),...(enabled?{multiFinanceInitialConsentStore:consentStore}:{})});
  const http=createHolderIntakeHandlers({enabled:true,origin,service,keys,clock:()=>new Date(clock)});
  return {service,http,store,consentStore,rows,sealed,advance(ms){clock+=ms;},revoke(){authorized=false;}};
}
async function issue(f,invite=invitation){
  const result=await f.service.invite(invite);
  assert.ok(result);
  return result.link.split('#')[1];
}
const request=(body,source=origin)=>new Request(origin+holderPath,{method:'POST',headers:{Origin:source,'Content-Type':'application/json','Sec-Fetch-Site':'same-origin'},body:JSON.stringify(body)});
const decision=(token,value='granted',extra={})=>({action:'initial-consent',token,version:act.version,decision:value,digest:act.digest,...extra});
const submit=token=>({action:'submit',token,fields:identity,holderDeclared:true,referencesAuthorized:false});
const describe=token=>({action:'describe',token});

test('candidate authorization pins all and only the three named lenders with canonical version and links',()=>{
  assert.equal(act.version,'finser-multientidad-v1');
  assert.deepEqual(act.recipients.map(entity=>entity.name),['FINSER PAY S.A.S.','Intercrédito de Colombia S.A.S. (SUMAS)','Banco de Bogotá S.A.']);
  assert.equal(act.privacyLinks.length,4);
  assert.match(act.text,/limitar los destinatarios antes de cualquier remisión/);
  assert.match(act.text,/Superintendencia de Industria y Comercio/);
  assert.match(act.text,/no contrata un crédito ni acepta una oferta/);
  const canonical=JSON.stringify([act.version,act.purpose,act.text,act.recipients.map(entity=>[entity.id,entity.name]),act.privacyLinks.map(link=>[link.label,link.href])]);
  assert.equal(act.digest,createHash('sha256').update(canonical).digest('hex'));
  assert.ok(Object.isFrozen(act)&&Object.isFrozen(act.recipients)&&act.recipients.every(Object.isFrozen));
});

test('unified mode before grant blocks any data validation or custody, then grants exact once',async()=>{
  const f=fixture(),token=await issue(f);
  assert.equal(f.service.multiFinanceInitialConsentEnabled,true);
  assert.deepEqual(await (await f.http.formPOST(request(describe(token)))).json(),{status:'waiting',initialConsent:{status:'pending',receiptRef:null,version:act.version,digest:act.digest}});
  const page=await (await f.http.formGET(new Request(origin+holderPath))).text();
  assert.ok(page.includes(act.version));
  assert.ok(!page.includes(token));
  assert.equal(await f.service.submit(token,new Proxy({}, {ownKeys(){throw Error('fields evaluated before grant');}}),true,false),null);
  assert.equal((await f.http.formPOST(request(submit(token)))).status,422);
  assert.equal(f.sealed.length,0);

  const granted=await f.http.formPOST(request(decision(token)));
  assert.equal(granted.status,200);
  const receipt=await granted.json();
  assert.deepEqual(Object.keys(receipt).sort(),['receiptRef','status']);
  assert.equal(receipt.status,'granted');
  assert.match(receipt.receiptRef,/^MFIN-E-[a-f0-9]{32}$/);
  assert.deepEqual(await (await f.http.formPOST(request(describe(token)))).json(),{status:'waiting',initialConsent:{status:'granted',receiptRef:receipt.receiptRef,version:act.version,digest:act.digest}});
  const replay=await f.http.formPOST(request(decision(token)));
  assert.equal(replay.status,200);
  assert.deepEqual(await replay.json(),receipt);
  assert.equal((await f.http.formPOST(request(decision(token,'denied')))).status,403);
  const response=await f.http.formPOST(request(submit(token)));
  assert.equal(response.status,200);
  const summary=await response.json();
  assert.equal(summary.fieldCount,14);
  assert.equal(f.sealed.length,1);
  assert.ok(!JSON.stringify({receipt,summary,sealed:f.sealed}).includes(identity.clienteDocumento));
  assert.equal((await f.http.formPOST(request(submit(token)))).status,422);
});

test('wrong authorization version, tampered digest, unauthorized origin, and extra scope are rejected',async()=>{
  const f=fixture(),token=await issue(f);
  for(const attempt of [decision(token,'granted',{version:'finser-multientidad-v2'}),decision(token,'granted',{digest:'1'.repeat(64)}),decision(token,'maybe')]){
    assert.equal((await f.http.formPOST(request(attempt))).status,403);
  }
  assert.equal((await f.http.formPOST(request(decision(token,'granted',{recipients:['any-bank']})))).status,400);
  assert.equal((await f.http.formPOST(request(decision(token),'https://other.invalid'))).status,403);
  assert.equal((await f.http.formPOST(request(decision('x'.repeat(43))))).status,403);
  assert.equal((await f.service.describe(token)).initialConsent.status,'pending');
  assert.equal(await f.service.submit(token,identity,true,false),null);
});

test('denial is immutable and no subsequent grant or submission succeeds',async()=>{
  const f=fixture(),token=await issue(f);
  const denied=await f.http.formPOST(request(decision(token,'denied')));
  assert.equal(denied.status,200);
  const receipt=await denied.json();
  assert.equal(receipt.status,'denied');
  assert.equal((await f.service.describe(token)).initialConsent.status,'denied');
  assert.equal((await f.http.formPOST(request(decision(token)))).status,403);
  const retry=await f.http.formPOST(request(decision(token,'denied')));
  assert.equal(retry.status,200);
  assert.deepEqual(await retry.json(),receipt);
  assert.equal(await f.service.submit(token,new Proxy({}, {ownKeys(){throw Error('fields evaluated after denial');}}),true,false),null);
  assert.equal(f.sealed.length,0);
});

test('prior consent cannot transfer to an unrelated invitation, or survive expiration and revocation',async()=>{
  const f=fixture(),token=await issue(f);
  assert.ok(await f.service.recordInitialConsent(token,act.version,'granted',act.digest));
  const other=await issue(f,{...invitation,requestRef:ref('E','6')});
  assert.equal((await f.service.describe(other)).initialConsent.status,'pending');
  assert.equal(await f.service.submit(other,identity,true,false),null);
  const existing=await f.consentStore.read(initialConsentBinding(f.rows[0]),now.toISOString());
  const invalid={...existing,invite:{...existing.invite,requestRef:ref('E','6')}};
  assert.equal(await f.consentStore.record(invalid,now.toISOString()),null);
  f.advance(11*60_000);
  assert.equal(await f.service.describe(token),null);
  assert.equal(await f.service.submit(token,identity,true,false),null);
  assert.equal(await f.service.recordInitialConsent(other,act.version,'granted',act.digest),null);
  const revoked=fixture(),revokedToken=await issue(revoked);
  assert.ok(await revoked.service.recordInitialConsent(revokedToken,act.version,'granted',act.digest));
  revoked.revoke();
  assert.equal(await revoked.service.submit(revokedToken,identity,true,false),null);
  assert.equal(revoked.sealed.length,0);
});

test('an altered original invitation receipt or impossible issuance time cannot obtain consent',async()=>{
  const f=fixture(),token=await issue(f);
  const original=structuredClone(f.rows[0]);
  f.rows[0].inviteReceiptRef=ref('E','9');
  assert.equal(await f.service.describe(token),null);
  assert.equal(await f.service.recordInitialConsent(token,act.version,'granted',act.digest),null);
  f.rows[0]=structuredClone(original);
  f.rows[0].issuedAt=new Date(now.valueOf()+1000).toISOString();
  assert.equal(await f.service.recordInitialConsent(token,act.version,'granted',act.digest),null);
  f.rows[0]=original;
  assert.ok(await f.service.recordInitialConsent(token,act.version,'granted',act.digest));
});

test('concurrent decisions yield exactly one immutable outcome',async()=>{
  const f=fixture(),token=await issue(f);
  const results=await Promise.all([f.service.recordInitialConsent(token,act.version,'granted',act.digest),f.service.recordInitialConsent(token,act.version,'denied',act.digest)]);
  assert.equal(results.filter(Boolean).length,1);
  const winner=results.find(Boolean);
  assert.equal((await f.service.describe(token)).initialConsent.status,winner.status);
  const persisted=await f.consentStore.read(initialConsentBinding(f.rows[0]),now.toISOString());
  assert.equal(persisted.receiptRef,winner.receiptRef);
});

test('concurrent same decision retries return the same receipt and produce one record',async()=>{
  let records=0;
  const f=fixture({overrideConsentStore:store=>{
    const underlying=createInitialMultiFinanceConsentStoreFixture(store);
    return {read:underlying.read,async record(row,at){
      const result=await underlying.record(row,at);
      if(result==='recorded')records++;
      return result;
    }};
  }});
  const token=await issue(f);
  const outcomes=await Promise.all([f.service.recordInitialConsent(token,act.version,'granted',act.digest),f.service.recordInitialConsent(token,act.version,'granted',act.digest)]);
  assert.ok(outcomes[0]);
  assert.deepEqual(outcomes[0],outcomes[1]);
  assert.equal(records,1);
  assert.deepEqual(await f.service.recordInitialConsent(token,act.version,'granted',act.digest),outcomes[0]);
  assert.equal(records,1);
});

test('mismatched persisted grant is fail-closed before fields, and mutable reads cannot alter the fixture',async()=>{
  const corrupt=fixture({overrideConsentStore:()=>({
    async read(binding){return {...makeInitialConsentRecord(binding,'granted',now.toISOString()),digest:'0'.repeat(64)};},
    async record(){throw Error('must reject corrupted grant before attempting record');},
  })});
  const token=await issue(corrupt);
  assert.equal(await corrupt.service.describe(token),null);
  assert.equal(await corrupt.service.submit(token,identity,true,false),null);
  assert.equal(await corrupt.service.recordInitialConsent(token,act.version,'granted',act.digest),null);
  const clean=fixture(),fresh=await issue(clean);
  assert.ok(await clean.service.recordInitialConsent(fresh,act.version,'granted',act.digest));
  const binding=initialConsentBinding(clean.rows[0]);
  const copy=await clean.consentStore.read(binding,now.toISOString());
  copy.decision='denied';
  copy.invite.caseRef=ref('','9');
  assert.equal((await clean.consentStore.read(binding,now.toISOString())).decision,'granted');
});

test('legacy V2 route remains independent when no initial-consent store is injected',async()=>{
  const f=fixture({enabled:false}),token=await issue(f);
  assert.equal(f.service.multiFinanceInitialConsentEnabled,false);
  assert.deepEqual(await f.service.describe(token),{status:'waiting'});
  assert.equal((await f.http.formPOST(request(decision(token)))).status,400);
  const html=await (await f.http.formGET(new Request(origin+holderPath))).text();
  assert.ok(!html.includes(act.version));
  assert.equal((await f.http.formPOST(request(submit(token)))).status,200);
});
