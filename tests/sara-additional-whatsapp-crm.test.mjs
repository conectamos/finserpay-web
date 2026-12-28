import assert from "node:assert/strict";
import test from "node:test";
import { loadReissueModule as load } from "./credit-approval-reissue-fixture.mjs";
import { nodes, text, ui } from "./cartera-ui-harness.mjs";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
const require = createRequire(import.meta.url);
const errors = load("lib/credit-approval-errors.ts");
const phones = load("lib/credit-contact-phones.ts");
const server = { NextResponse: Response };
const http = load("lib/credit-approval-http.ts", {
  "next/server": server, "@/lib/auth": {}, "@/lib/roles": {}, "@/lib/approval-shared-session": {},
  "@/lib/credit-approval-actor": {}, "@/lib/credit-approval": errors,
});
const owner = { id: 7, rolNombre: "ADMIN", aliadoAccesoCodigo: "CENTRAL" };
const grant = { phone: "+57 300 000 0002", evidenceRef: "TEST-12", holderAuthorizationConfirmed: true, canExtend: false };
const uuid = "00000000-0000-4000-8000-000000000001";
function fixture(actor = owner) {
  let events = [];
  const calls = [];
  const prisma = { async $queryRaw(parts, ...args) {
    calls.push(args);
    if (parts.join("").includes("additional_whatsapp_events")) return events;
    const [, , phone, expected, , canExtend] = args;
    if (phone) events = [{ id: uuid, phone, grantedAt: "2026-01-01T00:00Z", revokedAt: null, usable: true, canExtend }];
    else if (expected === uuid) events = events.map(e => ({ ...e, revokedAt: "2026-01-02T00:00Z", usable: false }));
    return [{ id: uuid }];
  }};
  const api = load("app/api/clientes/creditos/[id]/whatsapp-adicional/route.ts", {
    "next/server": server, "@/lib/auth": { getSessionUser: () => actor },
    "@/lib/aliados": { isFinserPayCentralAlly: code=>code==="CENTRAL" }, "@/lib/roles": { isAdminRole: role=>role==="ADMIN" },
    "@/lib/credit-approval-errors": errors, "@/lib/credit-approval-http": http,
    "@/lib/credit-contact-phones": phones, "@/lib/prisma": { default: prisma },
  });
  return { calls, run(method, body, id = "12", origin = "https://fixture.invalid") {
    const request = new Request("https://fixture.invalid/api", { method, headers: { origin }, body: JSON.stringify(body) });
    return api[method](request, { params: Promise.resolve({ id }) });
  }};
}

test("requiere administrador central, crédito exacto, autorización específica y origen local", async () => {
  for (const [who, status] of [[null,401], [{...owner,rolNombre:"ALIADO"},403], [{...owner,aliadoAccesoCodigo:"OTRO"},403]]) {
    const f = fixture(who);
    assert.equal((await f.run("GET")).status,status);
    assert.equal(f.calls.length,0);
  }
  const f = fixture();
  assert.equal((await f.run("GET",undefined,"12.1")).status,400);
  assert.equal((await f.run("POST", grant, "12", "https://other.invalid")).status,403);
  for (const body of [{...grant, holderAuthorizationConfirmed:false}, {...grant, canExtend:undefined}, {...grant, canExtend:"sí"}, {...grant, actor:1}, {...grant,evidenceRef:"sin soporte"}]) {
    assert.equal((await f.run("POST", body)).status,400);
  }
  assert.equal(f.calls.length,0);
});

test("el alcance de prórroga se conserva por decisión y el actor se obtiene de la sesión", async () => {
  for (const value of [false,true]) {
    const f = fixture();
    assert.equal((await f.run("POST",{...grant,canExtend:value})).status,200);
    assert.deepEqual(f.calls[0],[12,7,"573000000002",null,"TEST-12",value]);
    const read = await f.run("GET");
    assert.match(read.headers.get("cache-control"),/private, no-store/);
    assert.equal((await read.json()).events[0].canExtend,value);
    assert.equal((await f.run("DELETE",{grantId:uuid})).status,200);
    assert.deepEqual(f.calls.at(-1),[12,7,null,uuid,null,false]);
  }
});

test("panel real conectado a la ruta: principal, permisos independientes, alta y revocación", async () => {
  const f = fixture();
  const states = [];
  let cursor = 0;
  const react = { useId: () => "crm", useState(initial) {
    const i = cursor++;
    if (!(i in states)) states[i] = initial;
    return [states[i], next => { states[i] = next; }];
  }};
  const path = "../app/dashboard/clientes/client-additional-whatsapp.tsx";
  const { outputText } = ts.transpileModule(readFileSync(new URL(path,import.meta.url),"utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const loaded = { exports: {} };
  const deps = { react, "@/app/_components/finser-side-panel": { default: () => null }, "@/app/_components/finser-ui": ui, "@/lib/credit-contact-phones":phones };
  runInNewContext(outputText, { module: loaded, exports:loaded.exports, require: n=>deps[n] ?? require(n),
    fetch: (path, opts) => {
      assert.equal(path, "/api/clientes/creditos/12/whatsapp-adicional");
      return f.run(opts.method || "GET", opts.body ? JSON.parse(opts.body) : undefined);
    },
  });
  const render = () => {
    cursor = 0;
    return loaded.exports.default({ creditId:12, folio:"TEST-12", clientName:"Persona Ficticia", primaryPhone:"3000000001" });
  };
  const select = (predicate) => nodes(render(), predicate)[0];
  select(n=>n.type===ui.Button && text(n)==="WhatsApp adicional").props.onClick();
  await new Promise(resolve => setImmediate(resolve));
  const checks = () => nodes(render(), n=>n.type==="input" && n.props.type==="checkbox");
  assert.deepEqual(checks().map(n=>n.props.checked), [false,false]);
  assert.match(text(render()),/Los recibos se entregan al WhatsApp principal/);
  select(n=>n.props.id==="crm-phone").props.onChange({target:{value:"3000000002"}});
  select(n=>n.props.id==="crm-support").props.onChange({target:{value:"TEST-12"}});
  checks()[0].props.onChange({target:{checked:true}});
  await select(n=>n.type==="form").props.onSubmit({preventDefault(){}});
  assert.match(text(render()),/WhatsApp autorizado/);
  assert.match(text(render()),/Autorizado solo para consultas/);
  assert.match(text(render()),/3000000001/);
  assert.match(text(render()),/573000000002/);
  await select(n=>n.type==="form").props.onSubmit({preventDefault(){}});
  assert.match(text(render()),/Autorización revocada/);
  assert.match(text(render()),/3000000001/);
  assert.equal(checks()[1].props.checked,false);
});
