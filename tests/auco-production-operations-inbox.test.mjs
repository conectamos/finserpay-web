import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import ts from "typescript";

function compile(path, modules = {}, runtime = {}) {
  const { outputText } = ts.transpileModule(readFileSync(new URL("../" + path, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  runInNewContext(outputText, { exports, Response, URL, AbortController, AbortSignal, ...runtime, require(key) {
    if (key === "server-only") return {};
    assert.ok(Object.hasOwn(modules, key), "Dependencia inesperada " + key);
    return modules[key];
  } });
  return exports;
}

const errors = compile("lib/credit-approval-errors.ts");
const states = compile("lib/auco/solicitud-state.ts");
const operations = db => compile("lib/auco/operations-inbox.ts", {
  "@/lib/prisma": { default: db }, "@/lib/credit-approval-errors": errors, "./solicitud-state": states,
});
const params = input => new URLSearchParams(input);
const route = "app/api/aprobaciones/centro/auco/incidencias/route.ts";

test("bandeja de AUCO exige cuenta nominal y consulta estricta antes de leer datos", async () => {
  let shared, actor;
  let reads = 0;
  const http = compile("lib/analyst-center-http.ts", {
    "next/server": { NextResponse: Response },
    "@/lib/approval-shared-session": { getApprovalSharedRequestActor: async () => shared },
    "@/lib/auth": { getNominalApprovalWorkspaceSessionUser: async () => actor },
    "@/lib/credit-approval-errors": errors,
    "@/lib/approval-operations-read": { OperationalCaseReadError: class extends Error {} },
  });
  const handler = compile(route, {
    "@/lib/analyst-center-http": http,
    "@/lib/auco/operations-inbox": operations({ async $queryRawUnsafe() { reads++; return [{ installed: false }]; } }),
  });
  assert.equal(handler.POST, undefined);
  const request = q => handler.GET(new Request("https://example.invalid/incidencias?" + q));
  assert.equal((await request("")).status, 401);
  actor = { id: 7, nombre: "Analista" };
  for (shared of [null, { id: 1 }]) assert.equal((await request("")).status, 403);
  shared = undefined;
  for (const q of ["q=1","filter=review&filter=alert","filter=unknown","page=0","page=100000","page=-1","page=1.2"]) {
    assert.equal((await request(q)).status, 400, q);
  }
  assert.equal(reads, 0);
  const response = await request("filter=review&page=1");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  assert.equal(response.headers.get("vary"), "Cookie");
  assert.equal((await response.json()).counts.attention, 0);
  assert.equal(reads, 1);
});

test("bandeja local prioriza pausas y avisos, separa esperas, excluye cerradas y pagina sin evidencia personal", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE "CreditoBorrador" (id integer PRIMARY KEY, estado text DEFAULT 'ABIERTO', "currentStep" int DEFAULT 4,
      "creditoId" integer, "expiresAt" timestamptz, "createdAt" timestamptz DEFAULT now(), "withdrawalRequestedAt" timestamptz);
    CREATE TABLE "AucoFactoryProcess" ("draftId" integer PRIMARY KEY, "creditoId" integer,
      state text, revision integer DEFAULT 2, "faceHash" text, "docHash" text, "updatedAt" timestamptz DEFAULT now(), "completedAt" timestamptz);
    CREATE TABLE "AucoWebhookInbox" ("eventKey" text PRIMARY KEY, kind text, status text,
      "processHash" text, finished boolean, "needsReview" boolean, "receivedAt" timestamptz DEFAULT now());
    CREATE TABLE "AucoFactoryAudit" ("draftId" int, revision int, state text);
    INSERT INTO "CreditoBorrador" (id) SELECT generate_series(1,35);
    INSERT INTO "AucoFactoryProcess" ("draftId",state,"faceHash","docHash")
      SELECT id, CASE id WHEN 1 THEN 'READY' WHEN 2 THEN 'SIGNED' WHEN 3 THEN 'SIGNED'
        WHEN 4 THEN 'FACE_RESERVED' WHEN 5 THEN 'SIGN_RESERVED' WHEN 6 THEN 'REVIEW'
        WHEN 7 THEN 'BLOCKED' WHEN 8 THEN 'FACE_PENDING' WHEN 9 THEN 'SIGN_PENDING'
        WHEN 10 THEN 'FACE_PENDING' WHEN 11 THEN 'FACE_APPROVED' WHEN 12 THEN 'SIGN_PENDING'
        WHEN 13 THEN 'SIGN_PENDING' WHEN 14 THEN 'REVIEW' WHEN 15 THEN 'FACE_PENDING'
        WHEN 16 THEN 'SIGNED' WHEN 17 THEN 'SIGN_PENDING' ELSE 'REVIEW' END,
        'face-'||id, CASE WHEN id IN (2,3,9,12,13,16,17) THEN 'doc-'||id END
      FROM "CreditoBorrador";
    UPDATE "CreditoBorrador" SET "withdrawalRequestedAt"=now() WHERE id=3;
    UPDATE "CreditoBorrador" SET estado='CERRADO' WHERE id=18;
    UPDATE "CreditoBorrador" SET "creditoId"=19 WHERE id=19;
    UPDATE "CreditoBorrador" SET "expiresAt"=now()-interval '1 second' WHERE id=20;
    UPDATE "CreditoBorrador" SET "createdAt"=now()-interval '16 days' WHERE id=21;
    UPDATE "CreditoBorrador" SET "currentStep"=2 WHERE id=22;
    UPDATE "AucoFactoryProcess" SET "creditoId"=23 WHERE "draftId"=23;
    UPDATE "AucoFactoryProcess" SET "updatedAt"=now()-interval '1 day' WHERE "draftId"=35;
    UPDATE "AucoFactoryProcess" SET "completedAt"=now() WHERE state='SIGNED';
    INSERT INTO "AucoFactoryAudit" VALUES (6,1,'SIGN_RESERVED');
    INSERT INTO "AucoWebhookInbox" VALUES
      ('paused','veriface','INVALIDATED','face-3',true,true,now()),
      (encode(sha256(convert_to('finser.auco.capture-block.v1:face-7:1','UTF8')),'hex'),'veriface','BLOCKED','face-7',true,true,now()),
      ('approved','veriface','APPROVED','face-10',true,false,now()),
      ('expired','document','EXPIRED','doc-12',null,true,now()),
      ('verified','document','FINISH','doc-13',null,false,now()),
      ('adverse','veriface','INVALIDATED','face-15',true,true,now()),
      (encode(sha256(convert_to('finser.auco.expired-document.v1:doc-16','UTF8')),'hex'),'document','EXPIRED','doc-16',null,true,now()-interval '1 hour'),
      ('over','document','REJECT','doc-17',null,true,now()),
      ('finished','document','FINISH','doc-17',null,false,now());`);
  const { readAucoOperationsInbox: read } = operations({
    async $queryRawUnsafe(sql, ...args) {
      assert.doesNotMatch(sql, /\b(?:INSERT|DELETE|UPDATE|sealed|payload|clienteDocumento)\b/i);
      if (args.length) {
        assert.equal(args[1], 12);
        assert.match(sql, /LIMIT \$2/);
      }
      return (await db.query(sql, args)).rows;
    },
  });
  const first = await read(params());
  assert.equal(first.pages, 2);
  assert.equal(first.items.length, 12);
  assert.equal(first.items[0].draftId, 35);
  assert.equal(first.counts.attention, 24);
  assert.equal(first.counts.review, 13);
  const second = await read(params({ page: "2" }));
  const ids = [...first.items, ...second.items].map(row => row.draftId);
  assert.equal(new Set(ids).size, 24);
  for (const id of [1,2,8,9,16,18,19,20,21,22,23]) assert.ok(!ids.includes(id), "Fuera de bandeja " + id);
  for (const [filter, expected] of Object.entries({
    withdrawal:[3], dispatch:[4,5,6], capture:[7], waiting_face:[8], waiting_signature:[9],
    sync:[10,11], signature:[12], verify:[13,17], alert:[15],
  })) {
    const data = await read(params({ filter }));
    assert.equal(data.counts[filter], expected.length);
    assert.deepEqual(data.items.map(x => x.draftId).sort((a,b) => a-b), expected, filter);
    for (const row of data.items) {
      assert.deepEqual(Object.keys(row).sort(), ["category","draftId","updatedAt"]);
      assert.equal(row.category, filter);
    }
  }
});

test("la bandeja descarta respuestas anteriores, abre solo el expediente seleccionado y recupera fallos de consulta", async () => {
  const values = [], requests = [];
  let counter, effect;
  const jsx = (type, props) => ({ type, props });
  const { default: Inbox } = compile("app/dashboard/aprobaciones/auco-inbox.tsx", {
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "next/link": { default: "Link" }, "lucide-react": {},
    "@/app/_components/finser-ui": { Card: "Card", Button: "Button", Select: "Select", EmptyState: "EmptyState", LoadingState: "LoadingState" },
    react: {
      useState(initial) {
        const idx = counter++;
        if (!(idx in values)) values[idx] = initial;
        return [values[idx], value => { values[idx] = value; }];
      },
      useEffect(run, [query]) {
        if (effect?.query === query) return;
        effect?.cleanup();
        effect = { query, cleanup: run() };
      },
    },
  }, { fetch: (url, opts) => new Promise(resolve => requests.push({ url, opts, resolve })) });
  function render() { counter = 0; return Inbox(); }
  function find(tree, type) {
    if (Array.isArray(tree)) return tree.flatMap(node => find(node, type));
    if (!tree?.props) return [];
    return [...(tree.type === type ? [tree.props] : []), ...find(tree.props.children, type)];
  }
  const reply = async (index, filter, id, ok = true) => {
    requests[index].resolve({ ok, json: async () => ({
      filter, page: 1, pages: 1,
      counts: { attention:1, withdrawal:0, alert:0, dispatch:0, sync:0, capture:0, review:0, signature:0, verify:1, waiting_face:1, waiting_signature:0 },
      items: [{ draftId: id, category: "verify", updatedAt: "2026-12-24T12:00:00Z" }],
    }) });
    await setImmediate();
    return render();
  };
  const first = render();
  assert.equal(find(first, "LoadingState").length, 1);
  find(first, "Select")[0].onChange({ target: { value: "verify" } });
  render();
  assert.equal(requests[0].opts.signal.aborted, true);
  assert.equal(requests[1].opts.cache, "no-store");
  assert.match(requests[1].url, /filter=verify&page=1/);
  await reply(1, "verify", 42);
  const page = await reply(0, "attention", 99);
  assert.deepEqual(find(page,"option").map(option=>option.value),["attention","verify"]);
  const links = find(page, "Link");
  assert.equal(links.length, 1);
  assert.equal(links[0].href, "/dashboard/aprobaciones/firma-seguro?caso=D-42");
  assert.equal(links[0].prefetch, false);
  find(page, "Button")[0].onClick();
  assert.equal(find(render(), "Link").length, 0);
  const error = await reply(2, "verify", 42, false);
  assert.equal(find(error, "Link").length, 0);
  assert.equal(find(error, "p")[1].role, "alert");
  find(error, "Button")[0].onClick();
  render();
  assert.equal(requests.length, 4);
  assert.equal(find(await reply(3, "verify", 51), "Link")[0].href, "/dashboard/aprobaciones/firma-seguro?caso=D-51");
  const tabs=find(render(),"Button").filter(item=>typeof item["aria-pressed"]==="boolean");
  assert.equal(tabs.length,3);
  assert.ok(tabs[0]["aria-pressed"]);
  assert.equal(tabs[1].disabled,false);
  assert.equal(tabs[2].disabled,true);
  tabs[1].onClick();
  render();
  assert.match(requests[4].url,/filter=waiting_face&page=1/);
  const waiting=await reply(4,"waiting_face",54);
  assert.equal(find(waiting,"Select").length,0);
  assert.equal(find(waiting,"Link").length,1);
  effect.cleanup();
});
