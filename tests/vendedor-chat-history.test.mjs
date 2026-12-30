import assert from "node:assert/strict";
import test from "node:test";
import {randomBytes} from "node:crypto";
import {createJiti} from "jiti";

const {readSellerHistory:read,saveSellerHistory:save,verifySellerHistory:verify,pastStudy} =
  await createJiti(import.meta.url).import("../lib/vendedor-chat/history-client.ts");
const signal=()=>new AbortController().signal;
const seller="1.2.3.4.5",other="1.3.3.4.5";
const sample={
  messages:[{from:"seller",text:"Condiciones · CC ••• 9012",at:Date.now()},
    {from:"assistant",text:"Tu estudio de prueba",at:Date.now(),fields:[{label:"Inicial",value:"35%"}]}],
  documento:"900009012",draft:"¿Dónde está mi solicitud?",pending:"ubicacion",open:true,showMenu:false,unread:true
};

function fixture(t) {
  const original=Object.getOwnPropertyDescriptor(globalThis,"sessionStorage");
  let stored=null;
  const store={
    getItem(){return stored},
    removeItem(){stored=null},
    setItem(_name,value){stored=value},
  };
  Object.defineProperty(globalThis,"sessionStorage",{value:store,configurable:true});
  const keys=new Map([[seller,randomBytes(32).toString("hex")],[other,randomBytes(32).toString("hex")]]);
  const config={status:200,wait:null};
  const calls=t.mock.method(globalThis,"fetch",async(url,options)=>{
    assert.equal(url,"/api/ventas/asistente");
    assert.equal(options.cache,"no-store");
    assert.equal(options.credentials,"same-origin");
    assert.deepEqual(JSON.parse(options.body),{action:"chat-memory"});
    if(config.wait)await config.wait;
    return Response.json({key:keys.get(options.headers["x-finser-perfil"])},{status:config.status});
  });
  t.after(async()=>{
    await save(seller,null);
    if (original)Object.defineProperty(globalThis,"sessionStorage",original);
    else delete globalThis.sessionStorage;
  });
  return {store,keys,config,calls};
}

test("restaura el hilo y el borrador cifrados sin reactivar gestiones",async t=>{
  const {store,keys,calls}=fixture(t);
  await save(seller,{...sample,offer:"no-restaurar",selected:1,token:"oculto",agreed:true,choices:[{token:"ignorar"}]});
  const first=store.getItem();
  assert.ok(first && !first.includes(keys.get(seller)));
  assert.doesNotMatch(first,/900009012|Inicial|oculto|35%|solicitud/);
  assert.deepEqual(await read(seller,signal()),sample);
  await save(seller,sample);
  assert.notEqual(store.getItem(),first);
  await save(seller,{...sample,documento:"123",open:false});
  assert.deepEqual(await read(seller,signal()),{...sample,documento:"123",open:false});
  await save(seller,null);
  assert.equal(await read(seller,signal()),null);
  assert.equal(calls.mock.callCount(),3);
});

test("rechaza otra sesión, otro perfil, mensajes modificados o caducados",async t=>{
  const {store,keys,config}=fixture(t);
  await save(seller,sample);
  assert.equal(await read(other,signal()),null);
  assert.equal(store.getItem(),null);
  await save(seller,sample);
  keys.set(seller,randomBytes(32).toString("hex"));
  assert.equal(await verify(seller,signal()),false);
  assert.equal(store.getItem(),null);
  await save(seller,sample);
  const original=store.getItem();
  store.setItem("",original.slice(0,20)+(original[20]==="a"?"b":"a")+original.slice(21));
  assert.equal(await read(seller,signal()),null);
  await save(seller,sample);
  const ts=Date.now();
  t.mock.method(Date,"now",()=>ts+8*60*60*1000+1);
  assert.equal(await read(seller,signal()),null);
  await save(seller,sample);
  config.status=403;
  await assert.rejects(()=>read(seller,signal()),/PROFILE_CHANGED/);
  assert.equal(store.getItem(),null);
});

test("la última edición prevalece y nueva consulta cancela escrituras pendientes",async t=>{
  const {store,config}=fixture(t);
  let resolve;
  config.wait=new Promise(done=>{resolve=done});
  const previous=save(seller,sample);
  await save(seller,null);
  resolve();
  await previous;
  assert.equal(store.getItem(),null);
  await Promise.all([save(seller,sample),save(seller,{...sample,draft:"última edición"})]);
  assert.equal((await read(seller,signal())).draft,"última edición");
  store.setItem=()=>{throw Error("storage blocked")};
  await assert.rejects(()=>save(seller,sample),/HISTORY_UNAVAILABLE/);
  assert.equal(store.getItem(),null);
});

test("un error pasajero no elimina lo cifrado ni lo entrega sin sesión",async t=>{
  const {store,config}=fixture(t);
  await save(seller,sample);
  config.status=503;
  await assert.rejects(()=>read(seller,signal()),/HISTORY_UNAVAILABLE/);
  assert.ok(store.getItem());
  config.status=200;
  assert.equal(await verify(seller,signal()),true);
  assert.deepEqual(await read(seller,signal()),sample);
});

test("conserva el hilo, pero una consulta anterior nunca restituye condiciones ni la antigua restricción entre aliados",async t=>{
  const {calls}=fixture(t);
  const oldTerms={from:"assistant",text:"Estas son las condiciones vigentes del estudio.",at:Date.now(),
    fields:[{label:"Inicial",value:"27,5%"},{label:"Cupo máximo",value:"$1.800.000"}]};
  const terms={...oldTerms,fields:[...oldTerms.fields,{label:"Vigencia",value:"31/12/2030, 15:15 (hora Colombia)"}]};
  const former={...oldTerms,text:"La solicitud está asignada a otro perfil. Solo el vendedor titular puede ver la inicial y el cupo.",fields:[{label:"Sede",value:"Filtro"}]};
  const rejected={from:"assistant",text:"La solicitud se encuentra rechazada y no se puede continuar.",at:Date.now()};
  const location={...oldTerms,text:"Ubicación",fields:[{label:"Sede",value:"Centro"}]};
  for(const line of [oldTerms,terms,former,rejected]){
    const safe=pastStudy(line);
    assert.equal(safe.refreshStudy,true);
    assert.equal(safe.fields,undefined);
    assert.deepEqual(pastStudy(safe),safe);
    await save(seller,{...sample,messages:[location,line]});
    const restored=await read(seller,signal());
    assert.deepEqual(restored.messages,[location,safe]);
    assert.equal(restored.documento,sample.documento);
    assert.doesNotMatch(JSON.stringify(restored),/27,5%|1\.800\.000|2030|vendedor titular/);
  }
  assert.ok(calls.mock.calls.every(c=>JSON.parse(c.arguments[1].body).action==="chat-memory"));
});
