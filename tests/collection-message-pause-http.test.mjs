import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { createJiti } from "jiti";
import ts from "typescript";
const root=path.resolve(import.meta.dirname,"..");
const jiti=createJiti(import.meta.url,{alias:{"@":root,"server-only":path.join(root,"node_modules/next/dist/compiled/server-only/empty.js")}});
const core=await jiti.import("../lib/collection-message-pause-core.ts");
const {createCollectionMessagePauseHandlers}=await jiti.import("../lib/collection-message-pause-http.ts");
const actor={id:1,name:"Administración",centralAdmin:true};
const base="https://finserpay.test/api/cartera/pausa-mensajes";
const request=(method="GET",body,headers={})=>new Request(base,{method,headers:{...(body!==undefined?{"content-type":"application/json"}:{}),...headers},...(body!==undefined?{body:typeof body==="string"?body:JSON.stringify(body)}:{})});
function fixture(overrides={}){
  const calls=[];
  const handlers=createCollectionMessagePauseHandlers({session:async()=>actor,sameOrigin:()=>true,store:{
    list:async(input,who)=>{calls.push({kind:"list",input,who});return{items:[],total:0,...input};},
    add:async(input,who)=>{calls.push({kind:"add",input,who});return{added:1,reactivated:0,unchanged:0};},
    remove:async(input,who)=>{calls.push({kind:"remove",input,who});return{removed:true};},
  },...overrides});
  return{calls,handlers};
}
test("GET es privado y sólo consulta; POST y PATCH respetan el contrato",async()=>{
  const f=fixture();const get=await f.handlers.GET(new Request(base+"?q=00.123&page=2&pageSize=25"));
  assert.equal(get.status,200);assert.match(get.headers.get("cache-control"),/private, no-store/);assert.equal(get.headers.get("vary"),"Cookie");
  const dto=await get.json();assert.equal(dto.ok,true);assert.equal(dto.page,2);assert.equal(f.calls[0].input.q,"00123");
  const post=await f.handlers.POST(request("POST",{documents:"00123"}));assert.deepEqual(await post.json(),{ok:true,added:1,reactivated:0,unchanged:0});
  const patch=await f.handlers.PATCH(request("PATCH",{id:"d59eb6ce-c6ce-47af-9382-7d8e3b28ed33",version:1}));
  assert.deepEqual(await patch.json(),{ok:true,removed:true});assert.deepEqual(f.calls.map(c=>c.kind),["list","add","remove"]);
});
test("sin sesión, no central o CSRF no llegan al store",async()=>{
  for(const session of [async()=>null,async()=>({...actor,centralAdmin:false})]){
    const f=fixture({session});for(const method of ["GET","POST","PATCH"]){const r=await f.handlers[method](request(method,method==="GET"?undefined:{documents:"00123"}));assert.ok([401,403].includes(r.status));}
    assert.equal(f.calls.length,0);
  }
  const f=fixture({sameOrigin:()=>false});assert.equal((await f.handlers.POST(request("POST",{documents:"00123"}))).status,403);
  assert.equal((await f.handlers.PATCH(request("PATCH",{}))).status,403);assert.equal(f.calls.length,0);
});
test("JSON, campos extra, lote inválido y cuerpo grande fallan antes de mutar",async()=>{
  const f=fixture();
  for(const value of ["{",{documents:"00123,no válida"},{documents:"00123",active:true},{documents:"00000"}])
    assert.equal((await f.handlers.POST(request("POST",value))).status,400);
  assert.equal((await f.handlers.POST(request("POST","x",{"content-type":"text/plain"}))).status,415);
  assert.equal((await f.handlers.POST(request("POST","x".repeat(24001)))).status,413);
  assert.equal(f.calls.length,0);
});
test("409 obsoleto se conserva y error SQL no expone datos ni se vuelve éxito",async()=>{
  const stale=fixture({store:{remove:async()=>{throw new core.CollectionMessagePauseError("STALE_VERSION","Actualiza la lista.",409);}}});
  assert.equal((await stale.handlers.PATCH(request("PATCH",{id:"d59eb6ce-c6ce-47af-9382-7d8e3b28ed33",version:1}))).status,409);
  const broken=fixture({store:{list:async()=>{throw new Error("private SQL payload secret-value");}}});
  const r=await broken.handlers.GET(request());assert.equal(r.status,503);assert.doesNotMatch(await r.text(),/SQL|secret-value/);
});

function route(session,shared=undefined){
  const source=readFileSync(new URL("../app/api/cartera/pausa-mensajes/route.ts",import.meta.url),"utf8");
  const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const mod={exports:{}},calls=[];
  const handlers=createCollectionMessagePauseHandlers;
  const dependencies={
    "@/lib/auth":{getSessionUser:async()=>session},"@/lib/approval-shared-session":{getApprovalSharedRequestActor:async()=>shared},
    "@/lib/aliados":{isFinserPayCentralAlly:value=>String(value).trim().toUpperCase()==="FINSERPAY"},
    "@/lib/roles":{isAdminRole:value=>String(value).trim().toUpperCase()==="ADMIN"},
    "@/lib/credit-approval-http":{isSameApprovalOrigin:()=>true},"@/lib/prisma":{default:{}},
    "@/lib/collection-message-pause-core":core,
    "@/lib/collection-message-pause-store":{createCollectionMessagePauseStore:()=>({list:async(_filters,who)=>{calls.push(who);return{items:[],total:0,page:1,pageSize:25};}})},
    "@/lib/collection-message-pause-http":{createCollectionMessagePauseHandlers:handlers},
  };
  runInNewContext(compiled,{module:mod,exports:mod.exports,require:name=>{assert.ok(name in dependencies,name);return dependencies[name];}});
  return{handlers:mod.exports,calls};
}
test("adaptador real exige sesión nominal ADMIN central y los tres estados activos",async()=>{
  const user={id:1,nombre:"Admin",activo:true,sedeAccesoActiva:true,aliadoAccesoActivo:true,rolNombre:"ADMIN",aliadoAccesoCodigo:"FINSERPAY"};
  const allowed=route(user);assert.equal((await allowed.handlers.GET(request())).status,200);assert.equal(allowed.calls.length,1);
  for(const patch of [{activo:false},{sedeAccesoActiva:false},{aliadoAccesoActivo:false},{rolNombre:"ANALISTA_APROBACION"},{aliadoAccesoCodigo:"OTRO"}]){
    const denied=route({...user,...patch});assert.equal((await denied.handlers.GET(request())).status,403);assert.equal(denied.calls.length,0);
  }
  for(const shared of [null,{kind:"SHARED_LINK"}]){
    const dual=route(user,shared);assert.equal((await dual.handlers.GET(request())).status,200);assert.equal(dual.calls.length,1);
    const sharedOnly=route(null,shared);assert.equal((await sharedOnly.handlers.GET(request())).status,401);assert.equal(sharedOnly.calls.length,0);
  }
  assert.equal((await route(null).handlers.GET(request())).status,401);
});
