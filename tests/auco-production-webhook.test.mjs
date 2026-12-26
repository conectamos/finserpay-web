import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { PGlite } from "@electric-sql/pglite";
import ts from "typescript";
import * as hooks from "../lib/auco/production-webhook.ts";

const secret = "q".repeat(43);
const config = Object.freeze({
  NODE_ENV:"production", RAILWAY_ENVIRONMENT_NAME:"production", RAILWAY_SERVICE_NAME:"finserpay-web",
  AUCO_PRODUCTION_ENABLED:"true", AUCO_PRODUCTION_WEBHOOKS_ENABLED:"true",
  AUCO_PRODUCTION_WEBHOOK_URL:hooks.AUCO_WEBHOOK_URL, AUCO_PRODUCTION_WEBHOOK_SECRET:secret,
});
const code = "TEST_DOC01";
const face = {type:"veriface",code:"TEST_PERSON_TEST",finish:true,status:"APPROVED"};
const signed = {code,status:"FINISH"};
const post = (body,opts={}) => new Request(hooks.AUCO_WEBHOOK_URL+(opts.suffix??""),{
  method:"POST",
  headers:{"Content-Type":"application/json",Authorization:"Bearer "+secret,...opts.headers},
  body:typeof body==="string"?body:JSON.stringify(body)
});
async function send(body,overrides={},opts={}){
  const events=[];
  const result=await hooks.receiveAucoWebhook(post(body,opts),{...config,...overrides},async e=>{events.push(e)});
  assert.equal(result.headers.get("Cache-Control"),"no-store");
  assert.deepEqual(await result.json(),{ok:result.status===200});
  assert.equal(events.length,result.status===200?1:0);
  return {status:result.status, event:events[0]};
}

test("desactivado por defecto, solo el servicio web con ambas banderas puede recibir avisos", async()=>{
  for(const settings of [
    {},{...config,AUCO_PRODUCTION_ENABLED:"false"},{...config,AUCO_PRODUCTION_WEBHOOKS_ENABLED:"false"},
    {...config,AUCO_STAGE_ENABLED:"true"},{...config,NODE_ENV:"test"},{...config,RAILWAY_ENVIRONMENT_NAME:"stage"},
    {...config,RAILWAY_SERVICE_NAME:"firma-portal-browser"},{...config,AUCO_PRODUCTION_WEBHOOK_URL:"https://example.invalid"}
  ]){
    const never=new Proxy({},{get(){throw Error("No se debe leer la solicitud") }});
    const response=await hooks.receiveAucoWebhook(never,settings,async()=>assert.fail());
    assert.equal(response.status,404);
  }
});
test("autenticación obligatoria, sin claves del proveedor ni secretos en la URL",async()=>{
  for(const authorization of ["","Bearer "+"x".repeat(43),"Basic "+secret,"Bearer "+secret+", Bearer "+secret]){
    assert.equal((await send(signed,{}, {headers:{Authorization:authorization}})).status,401);
  }
  for(const set of [{AUCO_PRODUCTION_WEBHOOK_SECRET:""},{AUCO_PRODUCTION_WEBHOOK_SECRET:"too-short"},
    {AUCO_PRODUCTION_PUBLIC_KEY:secret},{AUCO_PRODUCTION_PRIVATE_KEY:secret}])
    assert.equal((await send(signed,set)).status,503);
  assert.equal((await send(signed,{}, {suffix:"?token=x"})).status,400);
});
test("limita el cuerpo recibido, exige JSON y rechaza estados ambiguos",async()=>{
  assert.equal((await send(signed,{}, {headers:{"content-type":"text/plain"}})).status,415);
  assert.equal((await send(signed,{}, {headers:{"content-length":"1048577"}})).status,413);
  assert.equal((await send("x".repeat(1048577))).status,413);
  for(const bad of ["{",null,[],{...face,finish:"true"},{...face,status:"FINISH"},{...signed,type:"other"},
    {status:"APPROVED",code},{status:"FINISH"},{...signed,code:" "},{...signed,code:"x/y"}]){
    assert.equal((await send(bad)).status,400);
  }
});
test("separa avisos de identidad, firma individual y cierre sin permitir un dictamen del cliente",async()=>{
  const cases=[
    [face,false],[{...face,finish:false},true],[{...face,status:"VALIDATED"},true],
    [{...face,status:"INVALIDATED"},true],[{...face,status:"BLOCKED"},true],
    [signed,false],[{...signed,status:"CREATE"},false],[{...signed,status:"NOTIFICATION"},false],
    [{...signed,status:"EXPIRED"},true],[{...signed,status:"REJECT"},true],
    [{status:"BLOCKED"},true],[{status:"REJECTED"},true],
    [{...signed,signals:[{severity:"ALERT"}]},true],[{...face,signals:[{severity:"REPORT"}]},true],
    [{...face,signals:[{severity:"INFO"}]},false],[{...face,signals:"unexpected"},true],
    [{...face,alert:{code:"ALERT_FACE"}},true],[{...face,alerts:[{code:"ALERT_FACE"}]},true]
  ];
  for(const [input,flag] of cases){
    const {event}=await send({...input,canAdvance:true,approved:true});
    assert.equal(event.needsReview,flag);
    assert.equal(event.status,input.status);
    assert.equal(event.kind,input.type??"document");
    assert.equal(event.processHash,input.code?createHash("sha256").update(event.kind+":"+input.code).digest("hex"):null);
    assert.deepEqual(Object.keys(event).sort(),["eventKey","finished","kind","needsReview","processHash","status"]);
  }
  assert.notEqual((await send({...signed,status:"NOTIFICATION"})).event.eventKey,(await send(signed)).event.eventKey);
  assert.notEqual((await send(signed)).event.eventKey,(await send({...signed,signals:[{severity:"ALERT"}]})).event.eventKey);
});

test("un bloqueo técnico no oculta una alerta posterior de GUARDIAN ni un motivo desconocido", async () => {
  for (const finish of [true, false]) {
    const capture = { ...face, finish, status: "BLOCKED",
      message: finish ? "ERROR_IDENTIFICATION_NOT_IDENTIFICATION" : "ERROR_MULTIPLE_FACES" };
    const { event } = await send(capture);
    assert.equal(event.needsReview, true);
    assert.equal(event.eventKey, hooks.captureBlockKey(event.processHash, finish));
    for (const errorMessages of [[], [{ key: "FACE", error: "error_photo_not_face" }],
      [{ key: "ID_BACK", error: "error_identification_not_document" }]]) {
      const compatible = (await send({ ...capture, alerts: [], alert: null, errorMessages })).event;
      assert.equal(compatible.eventKey, event.eventKey);
    }
    for (const patch of [
      { message: "IDENTITY_GUARD_BLOCKED" }, { message: undefined },
      { signals: [{ severity: "ALERT", code: "ALERT_FACE" }] }, { signals: "unexpected" },
      { alert: { code: "ALERT_FACE" } }, { alerts: [{ code: "ALERT_FACE" }] }, { alerts: "unexpected" },
      { errorMessages: [{ key: "FACE", error: "error_face_mismatch" }] },
      { errorMessages: [{ key: "ID_BACK", error: "error_multiple_faces" }] },
      { errorMessages: [{ key: "FACE", error: "error_photo_not_face", alert: "ALERT_FACE" }] },
      { errorMessages: "unexpected" },
    ]) {
      const other = (await send({ ...capture, ...patch })).event;
      assert.notEqual(other.eventKey, event.eventKey);
      assert.equal(other.needsReview, true);
    }
  }
});

test("el aviso de validación manual conserva cualquier alerta concurrente", async () => {
  const manual = { ...face, finish:true, status:"VALIDATED" };
  const {event} = await send(manual);
  assert.equal(event.status,"VALIDATED");
  assert.equal(event.needsReview,true);
  assert.equal(event.eventKey,hooks.manualFaceKey(event.processHash));
  for(const diff of [{errorMessages:[]}, {signals:[{severity:"INFO",code:"NOTE"}],errorMessages:[]}]) {
    assert.equal((await send({...manual,...diff})).event.eventKey,event.eventKey);
  }
  for(const diff of [{ signals:[{severity:"ALERT"}] }, { signals:[{severity:"INFO"}] }, {finish:false},
    {signals:[{severity:"INFO",code:"NOTE",alerts:[{code:"GUARDIAN"}]}]},
    {signals:[{severity:"INFO",code:"NOTE",signals:[{severity:"ALERT"}]}]},
    {signals:[{severity:"OTHER",code:"NOTE"}]},{finished:false},
    {alert:{code:"ALERT_FACE"}}, {alerts:[{code:"ALERT_FACE"}]}, {alerts:"unexpected"},
    {message:"IDENTITY_GUARD_BLOCKED"}, {errorMessages:[{key:"FACE",error:"error_face_mismatch"}]}]) {
    const {event:other}=await send({...manual,...diff});
    assert.notEqual(other.eventKey,event.eventKey);
    assert.equal(other.needsReview,true);
  }
});

test("avisos de fraude y señales desconocidas no se deduplican como alertas revisables por una aprobación manual", async () => {
  for (const status of ["BLOCKED", "VALIDATED"]) {
    const received={...face,status,finish:true,signals:[{severity:"ALERT",code:"ALERT_DEVICE"}]};
    const reviewed=(await send(received)).event;
    for (const signals of [[{severity:"REPORT",code:"REPORT_FACE"}],[{severity:"ALERT",code:"ALERT_IDENTITY_MISMATCH"}],
      [{severity:"ALERT",code:"UNKNOWN"}],[{severity:"ALERT"}]]) {
      const adverse=(await send({...received,signals})).event;
      assert.notEqual(adverse.eventKey,reviewed.eventKey);
      assert.equal(adverse.needsReview,true);
    }
  }
});

test("una alerta anidada nunca se pierde al deduplicar una aprobación o invalidación",async()=>{
  for(const body of [face, {...face,status:"INVALIDATED"},signed]) {
    const clean = (await send(body)).event;
    for (const patch of [{signals:[{severity:"INFO",code:"NOTE",alert:"GUARDIAN"}]},
        {alert:"GUARDIAN"}, {errorMessages:[{key:"FACE",error:"unknown"}]}]) {
      const adverse=(await send({...body,...patch})).event;
      assert.notEqual(adverse.eventKey, clean.eventKey);
      assert.equal(adverse.needsReview,true);
    }
  }
});

test("un aviso de bloqueo genérico archivado no oculta una alerta posterior",async()=>{
  const blocked={...face,status:"BLOCKED",finish:true};
  const generic=(await send(blocked)).event;
  assert.equal(generic.eventKey,createHash("sha256").update(JSON.stringify(["auco-v1","veriface",generic.processHash,"BLOCKED",true,"",true])).digest("hex"));
  for(const patch of [{alert:{code:"GUARDIAN"}},{alerts:[{code:"GUARDIAN"}]},{signals:[{severity:"REPORT"}]},
    {signals:[{severity:"INFO",code:"ALERT_PHONE_CHANGED"}]},{errorMessages:[{key:"FACE",error:"flow_error_not_similarity",alert:"GUARDIAN"}]}]){
    const flagged=(await send({...blocked,...patch})).event;
    assert.notEqual(flagged.eventKey,generic.eventKey);
    assert.equal(flagged.needsReview,true);
    assert.equal(flagged.processHash,generic.processHash);
  }
});

test("distingue un vencimiento sin alertas de un evento ambiguo o con señales",async()=>{
  const body={code,status:"EXPIRED"};
  const clean=(await send(body)).event;
  assert.equal(clean.needsReview,true);
  assert.equal(clean.eventKey,createHash("sha256").update("finser.auco.expired-document.v1:"+clean.processHash).digest("hex"));
  for (const patch of [{signer:{id:"AA"}},{alert:"GUARDIAN"},{signals:[{severity:"REPORT"}]},{errorMessages:["alert"]}]) {
    const alternate=(await send({...body,...patch})).event;
    assert.notEqual(alternate.eventKey,clean.eventKey);
    assert.equal(alternate.needsReview,true);
  }
});

test("el rechazo histórico del folio conserva una alerta posterior con una clave distinta",async()=>{
  for(const status of ["REJECT","REJECTED"]) {
    const body={code,status,signer:{id:"AA"}};
    const original=(await send(body)).event;
    assert.equal(original.needsReview,true);
    assert.equal(original.eventKey,createHash("sha256").update(JSON.stringify(
      ["auco-v1","document",original.processHash,status,null,"AA",true])).digest("hex"));
    for(const diff of [{alert:{code:"GUARDIAN"}},{alerts:[{code:"GUARDIAN"}]},{signer:{id:"AA",alert:"GUARDIAN"}},
      {signals:[{severity:"REPORT"}]},{signals:[{severity:"INFO",code:"ADVERSE"}]}]) {
      const alert=(await send({...body,...diff})).event;
      assert.equal(alert.needsReview,true);
      assert.notEqual(alert.eventKey,original.eventKey);
      assert.equal(alert.processHash,original.processHash);
    }
  }
});

function route(env,db,after,reconcileAuco) {
  const source=readFileSync(new URL("../app/api/auco/webhook/route.ts",import.meta.url),"utf8");
  const code=ts.transpileModule(source,{compilerOptions:{
    target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.CommonJS,esModuleInterop:true
  }}).outputText;
  const exports={};
  runInNewContext(code,{exports,process:{env},require(name){
    if(name==="@/lib/auco/production-webhook")return hooks;
    if(name==="@/lib/prisma")return db();
    if(name==="next/server")return {after};
    if(name==="@/lib/auco/server")return {reconcileAuco};
    throw Error("Unexpected dependency");
  }});
  return exports.POST;
}
test("solo un aviso VALIDATED nuevo y final lleva su clave autenticada a la conciliación",async()=>{
  const callbacks=[],wakes=[];
  const seen=new Set();
  const endpoint=route({...config,NEXT_RUNTIME:"nodejs"},()=>({$executeRaw:async(_parts,key)=>{
    if(seen.has(key)) return 0;
    seen.add(key);
    return 1;
  }}),callback=>callbacks.push(callback),(...args)=>wakes.push(args));
  const manual={...face,status:"VALIDATED"};
  const {event}=await send(manual);
  for(const notice of [face, {...manual,signals:[{severity:"ALERT",code:"ALERT_DEVICE"}]}, manual, manual, signed]) {
    assert.equal((await endpoint(post(notice))).status,200);
  }
  for(const callback of callbacks) await callback();
  assert.deepEqual(wakes,[
    [event.processHash,"veriface",false],
    [event.processHash,"veriface",false,hooks.guardianManualFaceKey(event.processHash)],
    [event.processHash,"veriface",false,hooks.manualFaceKey(event.processHash)],
    [(await send(signed)).event.processHash,"document",false],
  ]);
});
test("solo un duplicado de invalidación final permite volver a consultar sin iniciar envíos",async()=>{
  const callbacks=[],wakes=[];
  const endpoint=route({...config,NEXT_RUNTIME:"nodejs"},()=>({$executeRaw:async()=>0}),
    callback=>callbacks.push(callback),(...args)=>wakes.push(args));
  for(const event of [face,signed,{...face,status:"INVALIDATED",finish:false},{...face,status:"INVALIDATED",finish:true}]){
    assert.equal((await endpoint(post(event))).status,200);
  }
  assert.equal(callbacks.length,1);
  await callbacks[0]();
  assert.equal(wakes.length,1);
  assert.deepEqual(wakes[0].slice(1),["veriface",true]);
});
test("POST real con PostgreSQL efímero, sin red, datos de clientes ni cambios en tablas del negocio",async()=>{
  let connections=0;
  const disabled=route({...config,AUCO_PRODUCTION_WEBHOOKS_ENABLED:"false"},()=>{connections++;throw Error()});
  assert.equal((await disabled(post(signed))).status,404);
  assert.equal(connections,0);
  const db=new PGlite();
  try {
    const ddl=readFileSync(new URL("../scripts/setup-auco-webhook.sql",import.meta.url),"utf8");
    const endpoint=route(config,()=>({$executeRaw:async (parts,...values)=>{
      const sql=parts.map((part,i)=>i===0?part:"$"+i+part).join("");
      return db.query(sql,values);
    }}));
    const failed=await endpoint(post(signed));
    assert.equal(failed.status,503);
    assert.deepEqual(await failed.json(),{ok:false});
    await db.exec(ddl);
    await db.exec(ddl);
    const notices=[
      {...signed,url:"https://example.invalid/secret-link",signer:{name:"TESTNAME",email:"private@example.invalid"}},
      {...signed,url:"https://example.invalid/other-link"},face,{...face,data:{name:"TESTNAME",image:"photo-data"}},
      {...signed,status:"NOTIFICATION",signer:{id:"participant1"}},
      {...signed,status:"NOTIFICATION",signer:{id:"participant2"}},
      {status:"BLOCKED",signer:{id:"participant1"}}
    ];
    const receipts=await Promise.all(notices.map(body=>endpoint(post(body))));
    for(const r of receipts)assert.equal(r.status,200);
    const {rows}=await db.query('SELECT * FROM public."AucoWebhookInbox"');
    assert.equal(rows.length,5);
    assert.equal(rows.filter(r=>r.status==="NOTIFICATION").length,2);
    assert.equal(rows.filter(r=>r.processHash===null && r.needsReview===true).length,1);
    assert.doesNotMatch(JSON.stringify(rows),/TESTNAME|example\.invalid|secret-link|participant|photo-data|TEST_DOC01|TEST_PERSON_TEST/);
  }finally{await db.close()}
});
