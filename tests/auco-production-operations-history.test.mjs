import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { PGlite } from "@electric-sql/pglite";
import ts from "typescript";

function load(path, deps = {}, globals = {}) {
  const { outputText } = ts.transpileModule(readFileSync(new URL("../" + path, import.meta.url), "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  runInNewContext(outputText, { exports, Response, URL, AbortController, AbortSignal, ...globals, require(name) {
    if (name === "server-only") return {};
    assert.ok(Object.hasOwn(deps, name), "Dependencia inesperada " + name);
    return deps[name];
  } });
  return exports;
}

const errors = load("lib/credit-approval-errors.ts");
const approval = { OperationalCaseReadError: errors.CreditApprovalError };

test("historial AUCO usa el expediente abierto sin leer datos privados y cuenta reservas anteriores al corte", async t => {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec(`
    CREATE TABLE "CreditoBorrador" (id int primary key, estado text DEFAULT 'ABIERTO', "creditoId" int,
      "currentStep" int DEFAULT 4, "createdAt" timestamptz DEFAULT now(), "expiresAt" timestamptz);
    CREATE TABLE "AucoFactoryProcess" ("draftId" int primary key, "creditoId" int, "faceHash" text, "docHash" text);
    CREATE TABLE "AucoFactoryAudit" ("draftId" int, revision int, state text, "createdAt" timestamptz DEFAULT now());
    CREATE TABLE "AucoWebhookInbox" ("processHash" text, kind text, status text, finished boolean,
      "eventKey" text DEFAULT 'private-token', "receivedAt" timestamptz DEFAULT now());
    INSERT INTO "CreditoBorrador" (id) VALUES (71), (72);
    INSERT INTO "AucoFactoryProcess" VALUES (71,NULL,'private-face','private-doc');
  `);
  const db = { async $queryRawUnsafe(sql, ...params) {
    assert.match(sql.trim(), /^SELECT /i);
    assert.doesNotMatch(sql, /\b(?:UPDATE|INSERT|DELETE|sealed|payload|clienteDocumento)\b/i);
    return (await pg.query(sql, params)).rows;
  } };
  const { readAucoOperationsHistory: read } = load("lib/auco/operations-history.ts", {
    "@/lib/prisma": { default: db }, "@/lib/approval-operations-read": approval,
    "./evidence": { AUCO_FACE_RESERVATION_LIMIT: 2 },
  });
  const hidden = error => error.status === 404;
  await assert.rejects(read(72), hidden);
  const empty = await read(71);
  assert.equal(empty.events.length, 0);
  assert.equal(empty.total, 0);
  assert.equal(empty.faceReservations, 0);
  assert.equal(empty.signReservations, 0);
  await pg.exec(`
    INSERT INTO "AucoFactoryAudit" ("draftId", revision, state)
      VALUES (71,1,'FACE_RESERVED'), (71,2,'FACE_PENDING'), (71,3,'FACE_RESERVED'),
        (71,4,'SIGN_RESERVED'), (71,5,'private-unknown-state'), (72,1,'FACE_RESERVED');
    INSERT INTO "AucoWebhookInbox" ("processHash",kind,status,finished)
      VALUES ('private-face','veriface','APPROVED',true), ('private-face','veriface','APPROVED',false),
        ('private-doc','document','FINISH',null), ('private-doc','document','REJECTED',null),
        ('private-doc','document','NOTIFICATION',null), ('private-face','document','EXPIRED',null),
        ('private-previous','veriface','INVALIDATED',true), (null,'document','REJECTED',null);
  `);
  const summary = await read(71);
  assert.equal(summary.total, 10);
  assert.equal(summary.faceReservations, 2);
  assert.equal(summary.faceLimit, 2);
  assert.equal(summary.signReservations, 1);
  assert.equal(summary.events.filter(e => e.source === "AUCO").length, 5);
  assert.equal(summary.events.filter(e => e.label.includes("aprobación")).length, 1);
  assert.match(JSON.stringify(summary), /sin resultado final/);
  assert.match(JSON.stringify(summary), /Aviso de rechazo del folio/);
  assert.doesNotMatch(JSON.stringify(summary), /private|INVALIDATED|vencimiento|invalidación|entregado|firmado/i);
  assert.ok(summary.events.every(e => Object.keys(e).sort().join(",") === "at,label,source"));
  await pg.exec(`
    INSERT INTO "AucoFactoryAudit"
      SELECT 71,n,'SIGN_PENDING',now()+n*INTERVAL '1 second' FROM generate_series(6,90) n;
  `);
  const long = await read(71);
  assert.equal(long.total, 95);
  assert.equal(long.events.length, 60);
  assert.equal(long.faceReservations, 2);
  assert.equal(long.signReservations, 1);
  assert.ok(long.events.every((e, i) => e.label === "Folio pendiente de firma" && (!i || long.events[i - 1].at > e.at)));
  for (const condition of ["estado='DESISTIDO'", '"creditoId"=54', '"currentStep"=2',
    '"expiresAt"=now()', '"createdAt"=now()-interval \'16 days\'']) {
    await pg.exec('BEGIN; UPDATE "CreditoBorrador" SET ' + condition + ' WHERE id=71');
    await assert.rejects(read(71), hidden);
    await pg.exec("ROLLBACK");
  }
  await pg.exec('UPDATE "AucoFactoryProcess" SET "creditoId"=54');
  await assert.rejects(read(71), hidden);
});

test("historial exige sesión nominal, rechaza acceso compartido y parámetros ajenos y devuelve datos privados sin caché", async () => {
  let shared, user;
  const calls = [];
  const http = load("lib/analyst-center-http.ts", {
    "next/server": { NextResponse: Response }, "@/lib/approval-operations-read": approval,
    "@/lib/auth": { getNominalApprovalWorkspaceSessionUser: () => user },
    "@/lib/approval-shared-session": { getApprovalSharedRequestActor: () => shared },
    "@/lib/credit-approval-errors": errors,
  });
  const route = load("app/api/aprobaciones/centro/auco/[id]/historial/route.ts", {
    "@/lib/analyst-center-http": http, "@/lib/credit-approval-errors": errors,
    "@/lib/auco/operations-history": { readAucoOperationsHistory(id) { calls.push(id); return { events: [] }; } },
  });
  const get = (id, query = "") => route.GET(new Request("https://example.invalid/historial" + query),
    { params: Promise.resolve({ id }) });
  assert.equal(route.POST, undefined);
  assert.equal((await get("71")).status, 401);
  user = { id: 4, nombre: "Nominal" };
  for (shared of [null, { id: 1 }]) assert.equal((await get("71")).status, 403);
  shared = undefined;
  for (const id of ["0", "071", "71a", "2147483648"]) assert.equal((await get(id)).status, 400);
  assert.equal((await get("71", "?actor=99")).status, 400);
  assert.deepEqual(calls, []);
  const response = await get("71");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  assert.equal(response.headers.get("vary"), "Cookie");
  assert.deepEqual(calls, [71]);
});

test("historial plegable solo consulta al abrirse, suspende lecturas al cerrar y muestra la distinción entre reservas y cobros", async () => {
  const requests = [];
  const jsx = (type, props, key) => ({ type, props, key });
  let values = [], cursor = 0, cleanup;
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!(i in values)) values[i] = initial;
      return [values[i], next => { values[i] = typeof next === "function" ? next(values[i]) : next; }];
    },
    useEffect(effect) { if (!cleanup) cleanup = effect(); },
  };
  const { default: History } = load("app/dashboard/aprobaciones/auco-history.tsx", {
    react, "react/jsx-runtime": { jsx, jsxs: jsx }, "lucide-react": {},
    "@/app/_components/finser-ui": { Badge: "Badge", Button: "Button" },
    "./approval-operations.module.css": { default: {} },
  }, {
    fetch: (url, options) => new Promise(resolve => requests.push({
      url, options, reply: data => resolve({ ok: true, json: async () => data }),
    })),
  });
  const panel = (draftId = 71, refreshKey = "a") => {
    cursor = 0;
    const view = History({ draftId, refreshKey });
    return view.type(view.props);
  };
  const closed = panel();
  assert.equal(closed.type, "details");
  assert.equal(closed.props.children.at(-1), false);
  assert.equal(requests.length, 0);
  closed.props.onToggle({ currentTarget: { open: true } });
  const entries = panel().props.children.at(-1);
  assert.notEqual(entries.key, panel(71,"b").props.children.at(-1).key);
  assert.notEqual(History({ draftId: 71 }).key, History({ draftId: 72 }).key);
  const render = () => { cursor = 2; return entries.type(entries.props); };
  assert.match(JSON.stringify(render()), /Consultando/);
  assert.equal(requests[0].options.method, "GET");
  assert.equal(requests[0].options.cache, "no-store");
  assert.equal(requests[0].url, "/api/aprobaciones/centro/auco/71/historial");
  requests[0].reply({ faceReservations: 2, faceLimit: 2, signReservations: 1, total: 1,
    events: [{ source: "AUCO", label: "Creación del folio", at: new Date().toISOString() }] });
  await setImmediate();
  const text = JSON.stringify(render());
  assert.match(text, /El cobro se confirma en AUCO/);
  assert.match(text, /Creación del folio/);
  cleanup();
  assert.ok(requests[0].options.signal.aborted);
  values = []; cleanup = null;
  render();
  cleanup();
  requests[1].reply({ faceReservations: 2, faceLimit: 2, signReservations: 1, total: 0, events: [] });
  await setImmediate();
  assert.equal(values[2], undefined);
});
