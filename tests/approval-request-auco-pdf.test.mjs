import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

function compile(file) {
  const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  return dependencies => {
    const loaded = { exports: {} };
    runInNewContext(outputText, {
      module: loaded, exports: loaded.exports, Buffer, Response, Uint8Array, URL,
      require(name) {
        assert.ok(Object.hasOwn(dependencies, name), `Dependencia no prevista en ${file}: ${name}`);
        return dependencies[name];
      },
    }, { filename: file });
    return loaded.exports;
  };
}

const loadRoute = compile("app/api/aprobaciones/solicitudes/[id]/folio-auco/route.ts");
const loadHttp = compile("lib/analyst-center-http.ts");
const errors = compile("lib/credit-approval-errors.ts")({});
const model = compile("lib/approval-request-detail-model.ts")({ "@/lib/credit-amortization-contract": {} });
const pdf = Buffer.from("%PDF-1.7\nfolio de prueba\n%%EOF\n");
const actor = { id: 17, nombre: "Analista de prueba" };
const plain = value => JSON.parse(JSON.stringify(value));

function fixture({ nominal = actor, shared, itemId, bytes = pdf, failAt } = {}) {
  const calls = [];
  const tx = Object.freeze({});
  const http = loadHttp({
    "server-only": {},
    "next/server": { NextResponse: Response },
    "@/lib/auth": { getNominalApprovalWorkspaceSessionUser: async () => nominal },
    "@/lib/approval-shared-session": { getApprovalSharedRequestActor: async () => shared },
    "@/lib/credit-approval-errors": errors,
    "@/lib/approval-operations-read": { OperationalCaseReadError: class extends Error {} },
  });
  const route = loadRoute({
    "next/server": { NextResponse: Response },
    "@/lib/analyst-center-http": http,
    "@/lib/credit-approval-errors": errors,
    "@/lib/approval-request-detail-model": model,
    "@/lib/solicitudes": { normalizeSolicitudFilters: input => ({ id: input.id, normalized: true }) },
    "@/lib/solicitudes-storage": { getSolicitudDetail: async input => {
      calls.push({ step: "scope", input: plain(input) });
      if (failAt === "scope") throw Error("SCOPE-PRIVATE-DETAIL");
      if (itemId === null) return null;
      return { id: itemId ?? input.filters.id, estado: input.filters.id.startsWith("C-") ? "CANCELADA" : "ABIERTO" };
    } },
    "@/lib/prisma": { default: { $transaction: async (callback, options) => {
      calls.push({ step: "transaction", isolation: options?.isolationLevel });
      return callback(tx);
    } } },
    "@/lib/approval-request-auco-pdf": { readRequestAucoPdf: async (db, identity) => {
      calls.push({ step: "pdf", inTransaction: db === tx, identity: plain(identity) });
      if (failAt === "pdf") throw Error("PDF-PRIVATE-DETAIL");
      return bytes;
    } },
  });
  const get = (id = "C-7", query = "") => route.GET(
    new Request(`https://finser.test/api/aprobaciones/solicitudes/${encodeURIComponent(id)}/folio-auco${query}`),
    { params: Promise.resolve({ id }) },
  );
  return { calls, get, route };
}

function assertPrivate(response) {
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("vary"), "Cookie");
}

test("el folio de AUCO exige cuenta nominal y rechaza la sesión compartida, incluso si caducó", async () => {
  for (const [options, status] of [
    [{ nominal: null }, 401], [{ shared: { kind: "SHARED_LINK" } }, 403], [{ shared: null }, 403],
  ]) {
    const f = fixture(options);
    const response = await f.get();
    assert.equal(response.status, status);
    assertPrivate(response);
    assert.deepEqual(f.calls, []);
  }
});

test("rechaza identificadores ambiguos y parámetros adicionales antes de consultar la solicitud", async () => {
  for (const [id, query] of [
    ["D-0", ""], ["C-07", ""], ["7", ""], ["C-7/../D-8", ""], ["C-2147483648", ""],
    ["D-7", "?id=C-7"], ["C-7", "?refresh=1"],
  ]) {
    const f = fixture();
    const response = await f.get(id, query);
    assert.equal(response.status, 404, id + query);
    assertPrivate(response);
    assert.deepEqual(f.calls, []);
  }
});

test("una solicitud ausente, de otro origen o de otro número no permite consultar el PDF", async () => {
  for (const itemId of [null, "D-7", "C-8"]) {
    const f = fixture({ itemId });
    const response = await f.get("C-7");
    assert.equal(response.status, 404);
    assertPrivate(response);
    assert.deepEqual(f.calls.map(call => call.step), ["scope"]);
  }
});

for (const [id, source] of [["D-7", "DRAFT"], ["C-7", "CREDIT"]]) {
  test(`consulta nominal de ${id} devuelve el PDF verificado en línea sin modificar la solicitud`, async () => {
    const f = fixture();
    assert.equal(f.route.POST, undefined);
    const response = await f.get(id);
    assert.equal(response.status, 200);
    assertPrivate(response);
    assert.equal(response.headers.get("content-type"), "application/pdf");
    assert.equal(response.headers.get("content-disposition"), `inline; filename="folio-auco-${id}.pdf"`);
    assert.equal(response.headers.get("content-length"), String(pdf.length));
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), pdf);
    assert.deepEqual(f.calls.map(call => call.step), ["scope", "transaction", "pdf"]);
    const { filters, viewer, readOnly } = f.calls[0].input;
    assert.equal(readOnly, true);
    assert.deepEqual(filters, { id, normalized: true });
    assert.deepEqual(viewer, { kind: "APPROVAL_ANALYST", userId: actor.id, aliadoId: null, sedeId: null, vendedorId: null });
    assert.equal(f.calls[1].isolation, "RepeatableRead");
    assert.equal(f.calls[2].inTransaction, true);
    assert.deepEqual(f.calls[2].identity, { id, source, entityId: 7 });
  });
}

test("si falta el PDF verificado no devuelve otro folio ni redirige al proveedor", async () => {
  for (const id of ["C-7", "D-7"]) {
    const f = fixture({ bytes: null });
    const response = await f.get(id);
    assert.equal(response.status, 404);
    assertPrivate(response);
    assert.equal(response.headers.get("location"), null);
    assert.deepEqual(f.calls.map(call => call.step), ["scope", "transaction", "pdf"]);
  }
});

test("los fallos internos se informan como 503 sin revelar detalles del expediente", async () => {
  for (const failAt of ["scope", "pdf"]) {
    const f = fixture({ failAt });
    const response = await f.get();
    assert.equal(response.status, 503);
    assertPrivate(response);
    assert.doesNotMatch(await response.text(), /PRIVATE-DETAIL|%PDF-|folio de prueba/);
    assert.equal(f.calls.at(-1).step, failAt);
  }
});
