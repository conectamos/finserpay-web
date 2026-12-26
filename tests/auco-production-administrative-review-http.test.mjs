import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";

const path = "app/api/aprobaciones/centro/auco/[id]/revision-administrativa/route.ts";
const origin = "https://finserpay.com";
const proof = "1797977540000." + "a".repeat(64);
const portalCode = "X".repeat(16);
const authorized = { id: 7, rolNombre: "ADMIN", aliadoAccesoCodigo: "FINSERPAY" };
const context = id => ({ params: Promise.resolve({ id }) });

class CreditApprovalError extends Error {
  constructor(code, message, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function routes({ user = authorized, actor = { id: 7 }, available = true, approvedContact = false, historicalEmail=false, portal=false, signatureChannel, guardianReview, centralPortalReview, guardianPortalReview } = {}) {
  const calls = [];
  const loadedModule = { exports: {} };
  const routePath = portal ? path.replace("revision-administrativa","evidencia-portal") :
    historicalEmail ? path.replace("revision-administrativa","confirmar-firma-correo") :
    approvedContact ? path.replace("revision-administrativa", "confirmar-contacto-aprobado") : path;
  const source = readFileSync(new URL("../" + routePath, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const dependencies = {
    "@/lib/aliados": { isFinserPayCentralAlly: code => code === "FINSERPAY" },
    "@/lib/roles": { isAdminRole: role => role === "ADMIN" },
    "@/lib/auth": { getNominalApprovalWorkspaceSessionUser: async () => user },
    "@/lib/credit-approval-errors": { CreditApprovalError },
    "@/lib/auco/config": { origin },
    "@/lib/analyst-center-http": {
      analystCenterPrivateHeaders: { "Cache-Control": "private, no-store" },
      analystCenterErrorResponse: error => Response.json({ code: error.code }, { status: error.status ?? 500 }),
      requireAnalystCenterActor: async () => actor,
    },
    "@/lib/auco/portal-evidence": {
      inspectAucoPortalEvidence: async (...args) => {
        calls.push(["inspect", ...args]);
        return { available, suffix: "1234", proof, signatureChannel, email: "private@demo.local" };
      },
    },
    "@/lib/auco/admin-face-review": {
      inspectAucoAdministrativeReview: async (...args) => {
        calls.push(["inspect", ...args]);
        return { available, suffix: "1234", proof, signatureChannel, guardianReview, centralPortalReview, guardianPortalReview, email: "private@demo.local" };
      },
      confirmAucoAdministrativeReview: async (...args) => {
        calls.push(["confirm", ...args]);
        return { state: "SIGN_PENDING" };
      },
    },
    "@/lib/auco/approved-contact": {
      inspectAucoApprovedContact: async (...args) => {
        calls.push(["inspect", ...args]);
        return available ? { available: true, suffix: "1234", registeredSuffix: "5678", proof } : { available: false };
      },
      confirmAucoApprovedContact: async (...args) => {
        calls.push(["confirm", ...args]);
        return { state: "SIGN_PENDING" };
      },
    },
    "@/lib/auco/historical-email-signature": {
      inspectAucoHistoricalEmail: async (...args)=>{
        calls.push(["inspect",...args]);
        return available ? {available:true,emailMasked:"m***@demo.local",proof}:{available:false};
      },
      confirmAucoHistoricalEmail:async(...args)=>{
        calls.push(["confirm",...args]);
        return {state:"SIGNED",signed:true};
      },
    },
  };
  runInNewContext(compiled, { module: loadedModule, exports: loadedModule.exports, Request, Response, URL, Buffer, TextDecoder,
    require(name) {
      assert.ok(Object.hasOwn(dependencies, name), `Unexpected dependency: ${name}`);
      return dependencies[name];
    },
  }, { filename: routePath });
  return { ...loadedModule.exports, calls };
}

const request = (body, headers = {}, suffix = "") => new Request(origin + "/api/revision-administrativa" + suffix,
  body === undefined ? { method: "GET", headers } : {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json", origin, "sec-fetch-site": "same-origin", ...headers },
  });
const confirmation = { confirm: true, proof, portalCode, reason: "  Revisé las capturas originales.  " };

test("la oferta nominal comunica que el revisor de AUCO no está identificado", async () => {
  const eligible = routes({ centralPortalReview: true });
  const offered = await eligible.GET(request(), context("42"));
  assert.equal(offered.status, 200);
  assert.deepEqual(await offered.json(), { available: true, suffix: "1234", proof, centralPortalReview: true });
});

test("la revisión administrativa consulta solo para el administrador nominal de FINSER PAY", async () => {
  const eligible = routes();
  const offered = await eligible.GET(request(), context("8835"));
  assert.equal(offered.status, 200);
  assert.equal(offered.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await offered.json(), { available: true, suffix: "1234", proof });
  assert.deepEqual(eligible.calls, [["inspect", 8835, 7]]);

  const ineligible = routes({ available: false });
  assert.deepEqual(await (await ineligible.GET(request(), context("8835"))).json(), { available: false });
  assert.deepEqual(ineligible.calls, [["inspect", 8835, 7]]);

  for (const options of [
    { user: null },
    { user: { ...authorized, id: 8 } },
    { user: { ...authorized, rolNombre: "ANALISTA_APROBACION" } },
    { user: { ...authorized, aliadoAccesoCodigo: "OTRO" } },
  ]) {
    const restricted = routes(options);
    assert.equal((await restricted.GET(request(), context("8835"))).status, 403);
    assert.equal((await restricted.POST(request(confirmation), context("8835"))).status, 403);
    assert.deepEqual(restricted.calls, []);
  }
});

test("solo divulga el canal de firma por correo cuando es una oferta disponible de revisión o portal", async () => {
  for (const portal of [true, false]) {
    for (const signatureChannel of ["email", "otro", undefined]) {
      const api = routes({ portal, signatureChannel });
      const result = await api.GET(request(), context("42"));
      assert.deepEqual(await result.json(), {
        available: true, suffix: "1234", proof, ...(signatureChannel === "email" ? { signatureChannel } : {}),
      });
    }
    const blocked = routes({ portal, signatureChannel: "email", available: false });
    assert.deepEqual(await (await blocked.GET(request(),context("42"))).json(), { available: false });
    const denied = routes({ portal, user: null, signatureChannel: "email" });
    assert.equal((await denied.GET(request(),context("42"))).status,403);
    assert.deepEqual(denied.calls, []);
  }
});

test("la confirmación vincula el administrador, la prueba, el código del portal y el motivo", async () => {
  const api = routes();
  const result = await api.POST(request(confirmation), context("8835"));
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await result.json(), { state: "SIGN_PENDING" });
  assert.deepEqual(api.calls, [["confirm", 8835, 7, proof, portalCode, "Revisé las capturas originales."]]);
});

test("la revisión de Guardián entrega una oferta específica y exige confirmación expresa", async () => {
  const api = routes({ guardianReview: true });
  assert.equal((await (await api.GET(request(),context("42"))).json()).guardianReview,true);
  assert.equal((await api.POST(request({...confirmation,guardianAcknowledged:false}),context("42"))).status,400);
  assert.equal((await api.POST(request({...confirmation,guardianAcknowledged:true}),context("42"))).status,200);
  assert.deepEqual(api.calls.at(-1),["confirm",42,7,proof,portalCode,"Revisé las capturas originales.",true]);
});

test("la revisión de capturas en el portal exige ambas confirmaciones expresas", async () => {
  const api = routes({ guardianReview: true, guardianPortalReview: true });
  const offer = await (await api.GET(request(), context("42"))).json();
  assert.equal(offer.guardianPortalReview, true);
  assert.equal((await api.POST(request({...confirmation,guardianPortalAcknowledged:true}),context("42"))).status,400);
  assert.equal((await api.POST(request({...confirmation,guardianAcknowledged:true,guardianPortalAcknowledged:false}),context("42"))).status,400);
  assert.equal((await api.POST(request({...confirmation,guardianAcknowledged:true,guardianPortalAcknowledged:true}),context("42"))).status,200);
  assert.deepEqual(api.calls.at(-1),["confirm",42,7,proof,portalCode,"Revisé las capturas originales.",true,true]);
});

test("la revisión administrativa rechaza origen, identidad, confirmación y cuerpo inválidos antes de mutar", async () => {
  const api = routes();
  for (const req of [
    request(confirmation, { origin: "https://example.invalid" }),
    request(confirmation, { "sec-fetch-site": "cross-site" }),
  ]) assert.equal((await api.POST(req, context("8835"))).status, 403);

  for (const body of [
    { ...confirmation, confirm: false },
    { ...confirmation, proof: "invalido" },
    { ...confirmation, portalCode: "abc" },
    { ...confirmation, reason: "   corto   " },
    { ...confirmation, reason: "x".repeat(501) },
    { ...confirmation, reason: 123456789 },
    { ...confirmation, reason: "x".repeat(4097) },
    { ...confirmation, actorId: 7 },
    [],
    null,
  ]) assert.equal((await api.POST(request(body), context("8835"))).status, 400);

  for (const id of ["0", "08835", "2147483648", "8835/1"]) {
    assert.equal((await api.GET(request(), context(id))).status, 400);
  }
  assert.equal((await api.POST(request(confirmation, { "content-type": "text/plain" }), context("8835"))).status, 400);
  assert.equal((await api.POST(request(confirmation, {}, "?id=8835"), context("8835"))).status, 400);
  assert.deepEqual(api.calls, []);
});

test("el contacto aprobado requiere administrador nominal, consentimiento y número completo, sin revelar el teléfono", async () => {
  const body = { confirm: true, proof, phone: "3100001234", reason: "  Contacto confirmado por el titular.  " };
  const api = routes({ approvedContact: true });
  const offered = await api.GET(request(), context("8916"));
  assert.equal(offered.status, 200);
  assert.equal(offered.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await offered.json(), { available: true, suffix: "1234", registeredSuffix: "5678", proof });
  assert.deepEqual(api.calls, [["inspect", 8916, 7]]);
  const result = await api.POST(request(body), context("8916"));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { state: "SIGN_PENDING" });
  assert.deepEqual(api.calls.at(-1), ["confirm", 8916, 7, proof, "3100001234", "Contacto confirmado por el titular."]);

  for (const user of [null, { ...authorized, id: 8 }, { ...authorized, rolNombre: "ANALISTA_APROBACION" }, { ...authorized, aliadoAccesoCodigo: "OTRO" }]) {
    const restricted = routes({ approvedContact: true, user });
    assert.equal((await restricted.GET(request(), context("8916"))).status, 403);
    assert.equal((await restricted.POST(request(body), context("8916"))).status, 403);
    assert.deepEqual(restricted.calls, []);
  }
  const invalid = routes({ approvedContact: true });
  assert.equal((await invalid.POST(request(body, { origin: "https://example.invalid" }), context("8916"))).status, 403);
  assert.equal((await invalid.POST(request(body, { "sec-fetch-site": "cross-site" }), context("8916"))).status, 403);
  for (const data of [{ ...body, confirm: false }, { ...body, phone: "1234" }, { ...body, phone: "+573100001234" },
    { ...body, proof: "invalid" }, { ...body, reason: "corto" }, { ...body, actorId: 7 }]) {
    assert.equal((await invalid.POST(request(data), context("8916"))).status, 400);
  }
  assert.equal((await invalid.GET(request(undefined, {}, "?phone=3100001234"), context("8916"))).status, 400);
  assert.deepEqual(invalid.calls, []);
});

test("la firma histórica por correo exige administrador nominal y confirmación del correo original",async()=>{
  const body={confirm:true,proof,email:"mail@demo.local",reason:"  Cliente autorizó correo original.  "};
  const api=routes({historicalEmail:true});
  const offer=await api.GET(request(),context("8920"));
  assert.equal(offer.status,200);
  assert.deepEqual(await offer.json(),{available:true,emailMasked:"m***@demo.local",proof});
  const result=await api.POST(request(body),context("8920"));
  assert.deepEqual(await result.json(),{state:"SIGNED",signed:true});
  assert.deepEqual(api.calls,[["inspect",8920,7],["confirm",8920,7,proof,body.email,"Cliente autorizó correo original."]]);
  for(const user of [null,{...authorized,id:8},{...authorized,rolNombre:"ANALISTA_APROBACION"},
    {...authorized,aliadoAccesoCodigo:"OTRO"}]) {
    const restricted=routes({historicalEmail:true,user});
    assert.equal((await restricted.GET(request(),context("8920"))).status,403);
    assert.equal((await restricted.POST(request(body),context("8920"))).status,403);
    assert.deepEqual(restricted.calls,[]);
  }
  const invalid=routes({historicalEmail:true});
  assert.equal((await invalid.POST(request(body,{origin:"https://other.invalid"}),context("8920"))).status,403);
  for(const data of [{...body,confirm:false},{...body,email:"invalido"},{...body,proof:"invalido"},
    {...body,reason:"corto"},{...body,actorId:7}]) {
    assert.equal((await invalid.POST(request(data),context("8920"))).status,400);
  }
  assert.equal((await invalid.GET(request(undefined,{},"?email=mail@demo.local"),context("8920"))).status,400);
  assert.deepEqual(invalid.calls,[]);
});
