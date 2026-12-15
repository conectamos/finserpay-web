import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
const require = createRequire(import.meta.url);
const source = '27d9c5c1-ed96-40c5-8a3c-bd409159c990';
const input = { documentNumber: '1234567', solicitudId: 7909, assessmentId: source, maxFinancedAmount: 1500000, reason: 'Habilitación individual aprobada por administrador', riskAcknowledged: true, mutationId: 'a67b4c11-5c1d-4e74-83fd-c1291b89a1a2' };
const responseMock = { json: (body, init) => Response.json(body, init) };
class RiskError extends Error { constructor(code) { super(code); this.code=code; } }
class StorageError extends Error { constructor(code) { super(code); this.code=code; } }
function harness(kind, options={}) {
  const calls=[];
  const auth=options.auth ?? {ok:true,user:{id:19}};
  const helpers={
    previewPaidCreditRiskException: async (...args) => {calls.push({kind:'preview',args});if(options.error)throw options.error;return options.preview??null;},
    createPaidCreditRiskException: async body => {calls.push({kind:'create',body});if(options.error)throw options.error;return {idempotent:options.idempotent===true,exception:{id:'grant',solicitudId:7909,offer:{maxFinancedAmount:1500000},expiresAt:new Date('2026-12-30T14:20:10Z'),documentHash:'secret-hash',reason:'private',actorUserId:19}};},
    CreditRiskExceptionError:RiskError,
    PaidCreditCaseAuthorizationError:RiskError,
  };
  const imports={
    'next/server':{NextResponse:responseMock},
    '@/lib/datacredito/admin-access':{getDataCreditoCentralAdmin:async()=>auth},
    '@/lib/datacredito/risk-exception':helpers,
    '@/lib/datacredito/paid-credit-case-authorization':helpers,
    '@/lib/datacredito/paid-credit-case-scope':{isPaidCreditCaseScope:x=>x.solicitudId===7909&&x.assessmentId===source},
    '@/lib/datacredito/storage':{DataCreditoStorageConfigurationError:StorageError},
    '@/lib/document-blacklist-response':{documentBlacklistErrorResponse:()=>null},
  };
  const load=file=>{
    const module={exports:{}};
    const code=ts.transpileModule(readFileSync(new URL(file,import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
    runInNewContext(code,{module,exports:module.exports,require:n=>imports[n]??require(n),Response,Request,Date,console:{error:()=>{}}});
    return module.exports;
  };
  const errors=load('../app/api/creditos/datacredito/autorizaciones-individuales/responses.ts');
  imports['./responses']=errors;imports['../responses']=errors;
  const route=load(`../app/api/creditos/datacredito/autorizaciones-individuales/${kind==='search'?'buscar/':''}route.ts`);
  return {route,calls};
}
const request=body=>new Request('https://finserpay.example/api', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
for(const kind of ['search','write']) {
  for(const status of [401,403])test(`${kind}: rechaza acceso antes de leer datos o usar autoridad`,async()=>{
    const h=harness(kind,{auth:{ok:false,status}});
    const forbidden=new Proxy({}, {get(){throw Error('No leer la solicitud sin permiso');}});
    const result=await h.route.POST(forbidden);
    assert.equal(result.status,status);assert.equal(h.calls.length,0);
    assert.match(result.headers.get('cache-control'),/no-store/);
  });
  test(`${kind}: sólo admite POST y rechaza JSON inválido`,async()=>{
    const h=harness(kind);assert.equal(h.route.GET,undefined);
    for(const value of [null,[],1])assert.equal((await h.route.POST(request(value))).status,400);
    assert.equal((await h.route.POST(new Request('https://finserpay.example/api',{method:'POST',body:'{bad'}))).status,400);
    assert.equal(h.calls.length,0);
  });
}
test('la búsqueda usa sólo el cuerpo y no crea una autorización',async()=>{
  const h=harness('search',{preview:{solicitudId:7909,assessmentId:source}});
  const response=await h.route.POST(request({documentNumber:'1234567',actorUserId:77}));
  assert.equal(response.status,200);
  assert.equal(h.calls.length,1);assert.equal(h.calls[0].kind,'preview');
  assert.deepEqual([...h.calls[0].args],['1234567',19]);
});
test('no entrega al backend otros casos ni evaluaciones de otro solicitante',async()=>{
  const h=harness('write');
  for(const changes of [{solicitudId:7908},{assessmentId:'otra'},{solicitudId:'7909'},{solicitudId:undefined}]) {
    const response=await h.route.POST(request({...input,...changes}));assert.equal(response.status,409);
    assert.equal((await response.json()).code,'CASE_NOT_AUTHORIZED');
  }
  assert.equal(h.calls.length,0);
});
test('la autorización exacta atribuye actor de sesión y devuelve datos mínimos',async()=>{
  const h=harness('write');
  const response=await h.route.POST(request({...input,actorUserId:999,active:true,offer:{maxFinancedAmount:5000000}}));
  assert.equal(response.status,201);const result=await response.json();
  assert.equal(h.calls[0].body.actorUserId,19);assert.equal(h.calls[0].body.offer,undefined);
  assert.equal(h.calls[0].body.maxFinancedAmount,1500000);assert.equal(h.calls[0].body.mutationId,input.mutationId);
  assert.deepEqual(result.authorization,{id:'grant',solicitudId:7909,maxFinancedAmount:1500000,expiresAt:'2026-12-30T14:20:10.000Z'});
  assert.equal(JSON.stringify(result).includes('secret-hash'),false);
});
test('reintento confirmado devuelve el mismo resultado sin declarar un nuevo permiso',async()=>{
  const h=harness('write',{idempotent:true});const response=await h.route.POST(request(input));
  assert.equal(response.status,200);assert.equal((await response.json()).idempotent,true);
});
test('errores de validación y de infraestructura fallan cerrados sin datos privados',async()=>{
  for(const [error,status,code] of [[new RiskError('RISK_EXCEPTION_CASE_NOT_AUTHORIZED'),409,'RISK_EXCEPTION_CASE_NOT_AUTHORIZED'],[new StorageError('SCHEMA_NOT_READY'),503,'SCHEMA_NOT_READY'],[new Error('private document1234567'),500,'INDIVIDUAL_AUTHORIZATION_ERROR']]) {
    const h=harness('write',{error});const response=await h.route.POST(request(input));const body=await response.json();
    assert.equal(response.status,status);assert.equal(body.code,code);assert.equal(JSON.stringify(body).includes('1234567'),false);
  }
});
