import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import * as operationAccess from "../lib/solicitud-operation-access.ts";
import { canAuthorizeProtectedWithdrawal, isSolicitudWithdrawalAction, SOLICITUD_WITHDRAWAL_REASON_MAX } from "../lib/solicitudes.ts";
import * as session from "../lib/session.ts";

function load(path, dependencies) {
  const loadedModule = { exports: {} };
  const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  runInNewContext(compiled, {
    module: loadedModule,
    exports: loadedModule.exports,
    URL,
    Request,
    Response,
    console,
    require(name) {
      assert.ok(name in dependencies, `Unexpected dependency: ${name}`);
      return dependencies[name];
    },
  }, { filename: path });
  return loadedModule.exports;
}

const analyst = {
  id: 17,
  nombre: "Analista soporte",
  rolNombre: "ANALISTA_APROBACION",
  aliadoAccesoCodigo: "FINSERPAY",
};
const admin = { id: 1, rolNombre: "ADMIN", aliadoAccesoCodigo: "FINSERPAY", sedeAccesoActiva: true, aliadoAccesoActivo: true };

class WithdrawalError extends Error {
  code = "SOLICITUD_DESISTIMIENTO_RESTRINGIDO";
  status = 409;
}

function fixture({ nominal = analyst, user = null, seller = null, changed = true, lastStepProtected = false, cookie = null } = {}) {
  const calls = [];
  const route = load("app/api/solicitudes/route.ts", {
    "next/headers": { cookies: async () => ({ get: name => name === cookie ? { value: "present" } : undefined }) },
    "@/lib/session": session,
    "next/server": {
      NextResponse: { json: (body, init) => Response.json(body, init) },
    },
    "@/lib/auth": {
      getSessionUser: async () => user,
      getNominalApprovalAnalystSessionUser: async () => nominal,
    },
    "@/lib/aliados": { isFinserPayCentralAlly: code => code === "FINSERPAY" },
    "@/lib/roles": { isAdminRole: role => role === "ADMIN" },
    "@/lib/seller-auth": { getSellerSessionUser: async () => seller },
    "@/lib/solicitud-operation-access": operationAccess,
    "@/lib/solicitudes": {
      normalizeSolicitudFilters: params => ({ id: params.get("id") }),
      isSolicitudWithdrawalAction,
      canAuthorizeProtectedWithdrawal,
      SOLICITUD_WITHDRAWAL_REASON_MAX,
    },
    "@/lib/solicitudes-storage": {
      SolicitudWithdrawalError: WithdrawalError,
      readAucoWithdrawalStatus: async (viewer, draftId) => {
        calls.push({ name: "auco-check", kind: viewer.kind, draftId });
        return draftId === 7 ? "PAUSED" : null;
      },
      listSolicitudes: async input => {
        calls.push({ name: "list", input });
        return { items: [], total: 0, page: 1, pageSize: 25 };
      },
      getSolicitudDetail: async input => {
        calls.push({ name: "detail", input });
        return { id: "D-7" };
      },
      desistSolicitud: async () => {
        calls.push({ name: "desist" });
        return { changed: true, identityReleased: true };
      },
      desistSolicitudAsApprovalAnalyst: async input => {
        calls.push({ name: "desist-analyst", input });
        if (lastStepProtected) throw new WithdrawalError("La solicitud alcanzó Validación y firma");
        return { changed, identityReleased: changed };
      },
      desistSolicitudAsCentralAdmin: async input => {
        calls.push({ name: "desist-admin", input });
        return { changed: true, identityReleased: true };
      },
      requestProtectedSolicitudWithdrawal: async input => {
        calls.push({ name: "pause-for-central", input });
        return { changed, identityReleased: false };
      },
      authorizeProtectedSolicitudWithdrawal: async input => {
        calls.push({ name: "desist-exception", input });
        return { changed, identityReleased: changed };
      },
    },
  });
  return { route, calls };
}

test("el analista nominal consulta el muro global con su identidad nominal", async () => {
  const f = fixture();
  const response = await f.route.GET(new Request("https://finser.test/api/solicitudes?q=cliente"));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  const call = f.calls.find(item => item.name === "list");
  assert.equal(call.input.viewer.kind, "APPROVAL_ANALYST");
  assert.equal(call.input.viewer.userId, analyst.id);
  assert.equal(call.input.viewer.aliadoId, null);
});

test("el control de desistimiento AUCO solo lee el estado del borrador solicitado con cuenta nominal", async () => {
  const request = (query = "id=D-7&desistimientoAuco=1") => new Request("https://finser.test/api/solicitudes?" + query);
  for (const [options, kind] of [[{}, "APPROVAL_ANALYST"], [{ user: admin, nominal: null }, "CENTRAL_ADMIN"]]) {
    const f = fixture(options);
    const response = await f.route.GET(request());
    assert.match(response.headers.get("cache-control"), /private, no-store/);
    assert.deepEqual(await response.json(), { ok: true, id: "D-7", status: "PAUSED" });
    assert.deepEqual(f.calls, [{ name: "auco-check", kind, draftId: 7 }]);
    assert.equal((await f.route.GET(request("id=D-8&desistimientoAuco=1"))).status, 404);
  }
  const f = fixture();
  for (const query of ["id=C-7", "id=D-0", "id=D-2147483648", "id=D-1&id=D-2", "id=D-1&desistimientoAuco=0", "x=1"]) {
    assert.equal((await f.route.GET(request(query + "&desistimientoAuco=1"))).status, 400);
  }
  assert.equal(f.calls.length, 0);
  for (const [options, status] of [
    [{ nominal: null, user: { ...admin, aliadoAccesoCodigo: "ALIADO" } }, 403],
    [{ cookie: session.APPROVAL_SHARED_COOKIE_NAME }, 401], [{ nominal: null }, 401],
  ]) {
    const denied = fixture(options);
    assert.equal((await denied.route.GET(request())).status, status);
    assert.equal(denied.calls.length, 0);
  }
});

function desistRequest(body = { id: "D-7", action: "DESISTIR" }) {
  return new Request("https://finser.test/api/solicitudes", {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
}

test("el analista nominal desiste solo el expediente seleccionado con su usuario en la auditoría", async () => {
  const f = fixture();
  const response = await f.route.PATCH(desistRequest());
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /private, no-store/);
  assert.deepEqual(await response.json(), { ok: true, id: "D-7", estado: "CANCELADA", identityReleased: true });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].name, "desist-analyst");
  assert.equal(f.calls[0].input.solicitudId, 7);
  assert.equal(f.calls[0].input.userId, analyst.id);
});

test("el analista no desiste créditos convertidos ni acepta ids inválidos u otras acciones", async () => {
  for (const body of [
    { id: "C-7", action: "DESISTIR" }, { id: "D-0", action: "DESISTIR" },
    { id: "D-9007199254740992", action: "DESISTIR" }, { id: "D-7", action: "ELIMINAR" },
  ]) {
    const f = fixture();
    assert.equal((await f.route.PATCH(desistRequest(body))).status, 400);
    assert.equal(f.calls.length, 0);
  }
});

test("un cierre concurrente o un expediente no disponible devuelve conflicto", async () => {
  const f = fixture({ changed: false });
  const response = await f.route.PATCH(desistRequest());
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "La solicitud ya no está disponible para desistir");
});

test("accesos compartidos y administradores de aliado no reciben permiso de desistimiento", async () => {
  for (const user of [{ id: 80, rolNombre: "ANALISTA_APROBACION" }, { id: 81, rolNombre: "ADMIN", aliadoAccesoCodigo: "ALIADO" }]) {
    const f = fixture({ nominal: null, user });
    const request = desistRequest();
    assert.equal((await f.route.PATCH(request)).status, 403);
    assert.equal(f.calls.length, 0);
  }
});

test("el administrador central conserva su flujo existente", async () => {
  const f = fixture({ nominal: null, user: admin });
  assert.equal((await f.route.PATCH(desistRequest())).status, 200);
  assert.equal(f.calls[0].name, "desist-admin");
  assert.equal(f.calls[0].input.userId, 1);
});

test("un acceso sin cuenta nominal no consulta solicitudes", async () => {
  const f = fixture({ nominal: null });
  const response = await f.route.GET(new Request("https://finser.test/api/solicitudes"));
  assert.equal(response.status, 401);
  assert.equal(f.calls.length, 0);
});

test("el control duradero de desistimiento responde con conflicto incluso desde una vista anterior", async () => {
  const f = fixture({ lastStepProtected: true });
  const response = await f.route.PATCH(desistRequest({ id: "D-7", action: "DESISTIR", currentStep: 2 }));
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, "SOLICITUD_DESISTIMIENTO_RESTRINGIDO");
});

test("el analista solicita una pausa para Central y conserva el expediente abierto", async () => {
  const f = fixture();
  const response = await f.route.PATCH(desistRequest({ id: "D-7", action: "SOLICITAR_DESISTIMIENTO" }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, id: "D-7", withdrawalPending: true });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].name, "pause-for-central");
  assert.equal(f.calls[0].input.solicitudId, 7);
  assert.equal(f.calls[0].input.userId, analyst.id);
  assert.equal(f.calls[0].input.viewer.kind, "APPROVAL_ANALYST");
});

test("la excepción exige un motivo y utiliza la cuenta nominal sin aceptar el actor enviado", async () => {
  const base = { id: "D-7", action: "DESISTIR_EXCEPCIONAL" };
  for (const [f, userId, actorKind] of [
    [fixture(), analyst.id, "APPROVAL_ANALYST"],
    [fixture({ nominal: null, user: admin }), admin.id, "CENTRAL_ADMIN"],
  ]) {
    for (const reason of [undefined, " ", 1, "a".repeat(SOLICITUD_WITHDRAWAL_REASON_MAX + 1)]) {
      assert.equal((await f.route.PATCH(desistRequest({ ...base, reason }))).status, 400);
    }
    assert.equal(f.calls.length, 0);
    const response = await f.route.PATCH(desistRequest({
      ...base, reason: "  El cliente solicitó el cierre.  ", userId: 999, actorKind: "SELLER",
    }));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).estado, "CANCELADA");
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].name, "desist-exception");
    assert.equal(f.calls[0].input.userId, userId);
    assert.equal(f.calls[0].input.actorKind, actorKind);
    assert.equal(f.calls[0].input.reason, "El cliente solicitó el cierre.");
  }
});

test("sin excepción para aliados, vendedores, supervisores, accesos por enlace ni sesiones ambiguas", async () => {
  const body = { id: "D-7", action: "DESISTIR_EXCEPCIONAL", reason: "Pausa solicitada", actorKind: "CENTRAL_ADMIN" };
  for (const options of [
    { nominal: null, user: { ...admin, aliadoAccesoCodigo: "ALIADO" } },
    { nominal: null, user: { id: 13, rolNombre: "VENDEDOR" }, seller: { id: 3, tipoPerfil: "SELLER" } },
    { nominal: null, user: { id: 13, rolNombre: "VENDEDOR" }, seller: { id: 3, tipoPerfil: "SUPERVISOR" } },
  ]) {
    const f = fixture(options);
    assert.equal((await f.route.PATCH(desistRequest(body))).status, 403);
    assert.equal(f.calls.length, 0);
  }
  for (const options of [
    { nominal: null, user: { ...admin, sedeAccesoActiva: false } },
    { nominal: null, user: { ...admin, aliadoAccesoActivo: false } },
    { user: admin, cookie: session.APPROVAL_ANALYST_SESSION_COOKIE_NAME },
    ...[session.APPROVAL_ACCESS_COOKIE_NAME, session.APPROVAL_SHARED_COOKIE_NAME].flatMap(cookie => [
      { cookie }, { nominal: null, user: admin, cookie },
    ]),
  ]) {
    const f = fixture(options);
    assert.equal((await f.route.GET(new Request("https://finser.test/api/solicitudes?id=D-7"))).status, 401);
    assert.equal((await f.route.PATCH(desistRequest(body))).status, 401);
    assert.equal(f.calls.length, 0);
  }
});
