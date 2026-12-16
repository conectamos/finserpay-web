import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { createJiti } from "jiti";
import { loadReissueModule as load } from "./credit-approval-reissue-fixture.mjs";
import * as core from "../lib/datacredito/percentage-control.ts";

const { permitsInquiry, parseChange, nextSettings } = core;
const { ControlError, validRange } = createJiti(import.meta.url, {fsCache:false})("../lib/datacredito/percentage-control-report.ts");
const change = { enabled: true, queryPercentage: 50, unitPriceCop: null, expectedVersion: 0,
  mutationId: randomUUID(), reason: "Prueba" };
const initial = { enabled: false, version: 0, sequenceVersion: 0, queryPercentage: 100, unitPriceCop: null };

test("101 porcentajes, cada prefijo de 1.000 solicitudes y posiciones mayores que MAX_SAFE_INTEGER", () => {
  for (let p=0; p<=100; p++) {
    let queries=0;
    for (let n=1; n<=1000; n++) {
      queries += Number(permitsInquiry(BigInt(n),p));
      assert.equal(queries,Math.ceil(n*p/100));
    }
    assert.equal(queries,p*10);
    assert.equal(permitsInquiry(9007199254740993001n,p),permitsInquiry(1n,p));
  }
  for (const [percent,expected] of [[0,"0000"],[25,"1000"],[50,"1010"],[75,"1110"],[90,"1111111110"],[100,"1111"]]) {
    assert.equal(Array.from(expected,(_,i)=>Number(permitsInquiry(BigInt(i+1),percent))).join(""),expected);
  }
});

test("validación estricta de configuración, confirmación de cero, revisión y fechas", () => {
  for (const values of [{enabled:1},{queryPercentage:-1},{queryPercentage:101},{queryPercentage:7.1},
    {queryPercentage:0},{queryPercentage:"90"},{expectedVersion:-1},{unitPriceCop:-8},
    {unitPriceCop:"-8"},{unitPriceCop:"1.100"},{reason:" "},{mutationId:"invalid"}]) {
    assert.equal(parseChange({...change,...values}),null);
  }
  assert.ok(parseChange({...change,queryPercentage:0,confirmZero:true}));
  const active=nextSettings(initial,change);
  assert.equal(active.sequenceVersion,1);
  assert.equal(nextSettings(active,change),active);
  const tariff=nextSettings(active,{...change,unitPriceCop:"240.55"});
  assert.equal(tariff.sequenceVersion,1);
  assert.equal(tariff.version,2);
  assert.equal(validRange("2026-02-29","2026-03-01"),false);
  assert.equal(validRange("2026-06-02","2026-06-01"),false);
  assert.equal(validRange("2026-06-02","2026-06-02"),true);
});

test("cambiar el porcentaje o desactivar sin tarifa mantiene el valor guardado", () => {
  const input = { ...change };
  delete input.unitPriceCop;
  const parsed = parseChange(input);
  assert.ok(parsed);
  for (const unitPriceCop of [null, "1325.75"]) {
    const configured = nextSettings({ ...initial, unitPriceCop }, parsed);
    assert.equal(configured.unitPriceCop, unitPriceCop);
    assert.equal(configured.queryPercentage, 50);
    assert.equal(nextSettings(configured, parsed), configured);
    const reset = nextSettings(configured, { ...parsed, enabled: false });
    assert.equal(reset.enabled, false);
    assert.equal(reset.unitPriceCop, unitPriceCop);
  }
});

test("GET y PATCH requieren administrador central antes de tocar datos. El actor proviene de sesión", async () => {
  let user=null;
  const events=[];
  const access=load("lib/datacredito/admin-access.ts", {
    "@/lib/aliados":{isFinserPayCentralAlly:code=>code==="FINSERPAY"},
    "@/lib/roles":{isAdminRole:role=>role==="ADMIN"},
    "@/lib/auth":{getSessionUser:async()=>user},
  });
  const route=load("app/api/creditos/datacredito/admin/control-consultas/[allyId]/route.ts", {
    "@/lib/datacredito/admin-access":access,
    "@/lib/datacredito/config":{getDataCreditoPublicConfig:()=>({environment:"mock"})},
    "@/lib/datacredito/percentage-control":core,
    "@/lib/datacredito/percentage-control-report":{
      ControlError, getSettings:async()=>{ events.push("read");return initial; },
      percentageReport:async()=>({received:0}),
      changeSettings:async(_,ally,actor,input)=>{ events.push([ally,actor,input]); return initial; },
    },
    "@/lib/prisma":{default:{$transaction:async callback=>callback({})}},
  });
  const context={params:Promise.resolve({allyId:"17"})};
  const url="https://test.invalid/?from=2026-01-01&to=2026-01-12";
  const write = (extra={},headers={})=>route.PATCH(new Request(url,{method:"PATCH",
    headers:{"Content-Type":"application/json",...headers},
    body:JSON.stringify({...change,actorUserId:123,allyId:28,...extra})}),context);
  for (user of [null,{rolNombre:"ADMIN",aliadoAccesoCodigo:"ALLY"}, ...["ANALISTA","SUPERVISOR","VENDEDOR"]
    .map(rolNombre=>({rolNombre,aliadoAccesoCodigo:"FINSERPAY"}))]) {
    assert.equal((await write()).status,user?403:401);
    assert.equal((await route.GET(new Request(url),context)).status,user?403:401);
  }
  user={id:5,rolNombre:"ADMIN",aliadoAccesoCodigo:"FINSERPAY"};
  assert.equal((await write({queryPercentage:0})).status,400);
  assert.equal((await write({},{"sec-fetch-site":"cross-site"})).status,403);
  assert.deepEqual(events,[]);
  assert.equal((await write()).status,200);
  assert.deepEqual(events[0],[17,5,change]);
  assert.equal((await write({unitPriceCop:undefined})).status,200);
  assert.equal(events[1][2].unitPriceCop,undefined);
  const invalid = await write({unitPriceCop:undefined,queryPercentage:0});
  assert.equal(invalid.status,400);
  assert.doesNotMatch((await invalid.json()).error,/tarifa/i);
  const read=await route.GET(new Request(url),context);
  assert.equal(read.status,200);
  assert.match(read.headers.get("cache-control"),/no-store/);
});
