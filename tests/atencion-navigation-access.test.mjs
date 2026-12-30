import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";

const target = "/dashboard/atencion";
const node = (type, props) => typeof type === "function" ? type(props) : { type, props };
const stub = name => props => ({ type: name, props });
const icons = new Proxy({}, { get: (_, name) => stub(String(name)) });
const nodes = value => Array.isArray(value) ? value.flatMap(nodes) : !value || typeof value !== "object" ? [] : [value, ...nodes(value.props?.children)];
const hrefs = tree => nodes(tree).filter(item => item.type === "Link").map(item => item.props.href);

function load(file, mocks = {}) {
  const loaded = { exports: {} };
  const source = ts.transpileModule(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  runInNewContext(source, {
    module: loaded, exports: loaded.exports, URL, Date, Intl,
    require(name) {
      if (Object.hasOwn(mocks, name)) return mocks[name];
      if (name === "react/jsx-runtime") return { jsx: node, jsxs: node, Fragment: "fragment" };
      if (name === "react") return { useState: initial => [initial, () => {}], useRef: initial => ({ current: initial }), useEffect: () => {} };
      if (name === "next/link") return { default: stub("Link") };
      if (name === "../auco-credit-reissue") return { default: stub("AucoCreditReissue") };
      if (name === "next/image") return { default: stub("Image") };
      if (name === "lucide-react") return icons;
      if (name === "@/lib/roles") return { isAdminRole: role => role === "ADMIN", isApprovalAnalystRole: role => role === "ANALISTA_APROBACION" };
      if (name === "@/lib/credit-display-number") return { creditDisplayNumber: () => "Prueba" };
      if (name === "@/lib/cartera-export") return { isExcludedCarteraCreditState: () => false };
      if (name.endsWith(".module.css")) return { default: new Proxy({}, { get: (_, key) => String(key) }) };
      if (name.endsWith("finser-ui")) return new Proxy({}, { get: (_, key) => stub(String(key)) });
      if (name.endsWith("attention-notifications")) return { AttentionNotificationBell: stub("AttentionNotificationBell") };
      if (/finser-brand|central-dashboard-menu|logout-button|seller-client-app-dialog|seller-commissions|seller-dashboard-refresh|central-dashboard-filters|credit-welcome-voice-result/.test(name)) return { default: stub(name) };
      throw new Error(`Unexpected import ${name}`);
    },
  });
  return loaded.exports;
}

function request(pathname, cookieValues = {}, method = "GET") {
  return { method, nextUrl: { pathname, search: "?q=test", clone() { return { pathname: this.pathname, search: this.search }; } },
    cookies: { get: name => cookieValues[name] ? { value: cookieValues[name] } : undefined }, headers: { get: () => null } };
}
const { proxy } = load("proxy.ts", { "next/server": { NextResponse: {
  next: () => ({ kind: "next" }), json: (body, options) => ({ kind: "json", body, status: options?.status ?? 200 }),
  redirect: url => ({ kind: "redirect", pathname: url.pathname, search: url.search }),
} } });

test("nominal analyst reaches only the attention route family in addition to existing permissions", () => {
  const cookies = { approval_analyst_session: "nominal-cookie" };
  for (const [path, method] of [[target, "GET"], ["/api/atencion", "GET"], ["/api/atencion", "POST"], ["/api/atencion/test-id", "PATCH"], ["/api/atencion/sync", "POST"]]) {
    assert.equal(proxy(request(path, cookies, method)).kind, "next", path);
  }
  for (const path of ["/api/atencion-extra", "/api/creditos", "/api/usuarios/admin", "/api/inventario"]) assert.equal(proxy(request(path, cookies, "POST")).status, 403, path);
  assert.equal(proxy(request("/dashboard/atencion-extra", cookies)).pathname, "/dashboard/aprobaciones/centro");
});

test("anonymous and link-only contexts cannot use attention; existing approval links keep their scope", () => {
  for (const cookies of [{}, { approval_access_session: "personal-link" }, { approval_shared_session: "shared-link" }]) {
    assert.equal(proxy(request("/api/atencion", cookies)).status, 401);
    assert.equal(proxy(request(target, cookies)).pathname, "/aliados");
  }
  for (const cookies of [{ approval_access_session: "personal-link" }, { approval_shared_session: "shared-link" }]) {
    assert.equal(proxy(request("/api/aprobaciones", cookies)).kind, "next");
  }
});

test("capture QR publica solo su endpoint exacto; las sesiones nominales mantienen su alcance",()=>{
  const id="00000000-0000-4000-8000-000000000001",sessionId="00000000-0000-4000-8000-000000000002";
  for(const cookies of [{},{session:"user",seller_session:"seller"},{approval_analyst_session:"nominal-cookie"},{approval_access_session:"link"}]){
    for(const method of ["GET","POST"])assert.equal(proxy(request("/api/atencion/captura",cookies,method)).kind,"next");
  }
  for(const path of ["/api/atencion","/api/atencion/captura/extra","/api/atencion/captura-extra"])assert.equal(proxy(request(path,{},"POST")).status,401);
  for(const method of ["DELETE","PATCH","OPTIONS"])assert.equal(proxy(request("/api/atencion/captura",{},method)).status,401);
  const seller={session:"user",seller_session:"seller"};
  assert.equal(proxy(request(`/api/ventas/atencion/${id}/capture`,seller,"POST")).kind,"next");
  for(const method of ["GET","DELETE"])assert.equal(proxy(request(`/api/ventas/atencion/${id}/capture/${sessionId}`,seller,method)).kind,"next");
  for(const [path,method] of [[`/api/ventas/atencion/${id}/capture`,"GET"],[`/api/ventas/atencion/${id}/capture/${sessionId}`,"POST"],[`/api/ventas/atencion/${id}/capture/${sessionId}/extra`,"DELETE"]])assert.equal(proxy(request(path,seller,method)).status,403);
});

test("regular session reaches the server role guard while seller-profile sessions are stopped", () => {
  assert.equal(proxy(request(target, { session: "regular-cookie" })).kind, "next");
  assert.equal(proxy(request("/api/atencion", { session: "regular-cookie" })).kind, "next");
  const seller = { session: "regular-cookie", seller_session: "seller-cookie" };
  assert.equal(proxy(request(target, seller)).pathname, "/dashboard");
  assert.equal(proxy(request("/api/atencion", seller)).status, 403);
});

const workId = "a0000000-0000-4000-8000-000000000001";
const fileId = "b0000000-0000-4000-8000-000000000002";
const sellerWorkRoutes = [
  ["/api/ventas/atencion", "GET"], ["/api/ventas/atencion", "POST"], ["/api/ventas/atencion/events", "GET"],
  ["/api/ventas/atencion/notificaciones", "GET"], ["/api/ventas/atencion/notificaciones", "PATCH"],
  ["/api/ventas/atencion/notificaciones/push", "GET"], ["/api/ventas/atencion/notificaciones/push", "POST"], ["/api/ventas/atencion/notificaciones/push", "DELETE"],
  [`/api/ventas/atencion/${workId}`, "GET"], [`/api/ventas/atencion/${workId}`, "PATCH"],
  [`/api/ventas/atencion/${workId}/files`, "POST"], [`/api/ventas/atencion/${workId}/files/${fileId}`, "GET"],
];
test("seller can open, create and continue own work requests through their guarded handlers", () => {
  const cookies = { session: "regular-cookie", seller_session: "seller-cookie" };
  assert.equal(proxy(request("/dashboard/gestion-comercial", cookies)).kind, "next");
  for (const [path, method] of sellerWorkRoutes) assert.equal(proxy(request(path, cookies, method)).kind, "next", `${method} ${path}`);
});
test("solo el POST exacto del asistente de ventas llega a la validación del perfil de vendedor", () => {
  const path = "/api/ventas/asistente";
  const seller = { session: "regular-cookie", seller_session: "seller-cookie" };
  assert.equal(proxy(request(path, seller, "POST")).kind, "next");
  for (const method of ["GET", "HEAD", "PATCH", "PUT", "DELETE", "OPTIONS"]) {
    assert.equal(proxy(request(path, seller, method)).status, 403, method);
  }
  for (const neighbor of ["/api/ventas", path + "/extra", path + "-admin", path + "/"]) {
    assert.equal(proxy(request(neighbor, seller, "POST")).status, 403, neighbor);
  }
  for (const cookies of [{}, { seller_session: "profile-only" }, { approval_access_session: "link" }, { approval_shared_session: "shared" }]) {
    assert.equal(proxy(request(path, cookies, "POST")).status, 401);
  }
  assert.equal(proxy(request(path, { ...seller, approval_analyst_session: "analyst" }, "POST")).status, 403);
});
test("commercial inbox exception never opens administrative sales or unsupported actions", () => {
  const cookies = { session: "regular-cookie", seller_session: "seller-cookie" };
  for (const [path, method] of [["/api/ventas", "GET"], ["/api/ventas/123", "PATCH"], ["/api/ventas/atencion-extra", "GET"],
    ["/api/ventas/atencion", "DELETE"], ["/api/ventas/atencion/events", "POST"], [`/api/ventas/atencion/${workId}`, "DELETE"],
    ["/api/ventas/atencion/notificaciones", "POST"], ["/api/ventas/atencion/notificaciones/push", "PATCH"],
    ["/api/ventas/atencion/notificaciones/push-extra", "GET"],
    [`/api/ventas/atencion/${workId}/files`, "GET"], [`/api/ventas/atencion/${workId}/files/${fileId}`, "POST"],
    [`/api/ventas/atencion/${workId}/admin`, "GET"], ["/api/ventas/atencion/not-a-uuid", "GET"], ["/api/atencion", "GET"]]) {
    assert.equal(proxy(request(path, cookies, method)).status, 403, `${method} ${path}`);
  }
});
test("seller work routes still require the account session and reject approval-link or analyst credentials", () => {
  for (const [path, method] of sellerWorkRoutes) {
    for (const cookies of [{}, { seller_session: "profile-only" }, { approval_access_session: "personal-link" }, { approval_shared_session: "shared-link" }])
      assert.equal(proxy(request(path, cookies, method)).status, 401, path);
    assert.equal(proxy(request(path, { approval_analyst_session: "analyst-cookie" }, method)).status, 403, path);
  }
});

test("dashboard push assets are publicly updateable only at the exact GET/HEAD paths", () => {
  for(const cookies of [{},{approval_analyst_session:"nominal"},{session:"user",seller_session:"seller"}]) {
    for(const path of ["/dashboard/notifications-sw.js","/dashboard/manifest.webmanifest"])
      for(const method of ["GET","HEAD"]) assert.equal(proxy(request(path,cookies,method)).kind,"next");
  }
  for(const path of ["/dashboard/notifications-sw.js/extra","/dashboard/manifest.webmanifest/extra","/dashboard/private-sw.js"])
    assert.equal(proxy(request(path,{})).pathname,"/aliados");
  for(const path of ["/dashboard/notifications-sw.js","/dashboard/manifest.webmanifest"])
    assert.equal(proxy(request(path,{},"POST")).pathname,"/aliados");
});

test("nominal analyst push landing preserves only the notification panel flag", () => {
  const req=request("/dashboard",{approval_analyst_session:"nominal"});
  req.nextUrl.search="?notifications=1&other=discard";
  const response=proxy(req);assert.equal(response.pathname,"/dashboard/aprobaciones/centro");assert.equal(response.search,"?notifications=1");
  req.nextUrl.search="?notifications=0";assert.equal(proxy(req).search,"");
});

test("sidebar offers attention to central administrators and analysts, not ally administrators", () => {
  const Sidebar = load("app/dashboard/_components/admin-sidebar.tsx").default;
  for (const [role, central, allowed] of [["ADMIN", true, true], ["ADMIN", false, false], ["ANALISTA_APROBACION", false, true], ["VENDEDOR", false, false]]) {
    const links = hrefs(Sidebar({ activeHref: target, adminCentral: central, nombreUsuario: "Cuenta de prueba", rolUsuario: role }));
    assert.equal(links.includes(target), allowed, `${role} central=${central}`);
  }
});

test("all horizontal navigation variants keep attention exclusive to central administration", () => {
  const Navigation = load("app/dashboard/_components/finser-navigation.tsx").default;
  for (const variant of ["sale", "requests", "reports", "settlement", "administration"]) {
    for (const [admin, adminCentral] of [[true, true], [true, false], [false, true], [false, false]]) {
      const links = hrefs(Navigation({ admin, adminCentral, nombreUsuario: "Cuenta de prueba", rolUsuario: admin ? "ADMIN" : "VENDEDOR", variant }));
      assert.equal(links.includes(target), admin && adminCentral, `${variant} admin=${admin} central=${adminCentral}`);
    }
  }
  // The approval-link shell historically passes admin=true for its layout;
  // the actual role must still be ADMIN to expose a central-only menu item.
  assert.equal(hrefs(Navigation({ admin: true, adminCentral: true, nombreUsuario: "Enlace personal", rolUsuario: "ANALISTA_APROBACION" })).includes(target), false);
});

test("neither commercial seller nor commercial supervisor navigation exposes attention", () => {
  const { CommercialSidebar } = load("app/dashboard/_components/seller-commercial-dashboard.tsx");
  for (const isSupervisor of [false, true]) {
    const links = hrefs(CommercialSidebar({ activeHref: "/dashboard", avatarSrc: null, nombre: "Comercial de prueba", isSupervisor }));
    assert.equal(links.includes(target), false);
  }
});

test("central dashboard preserves its attention link and the ally dashboard omits it", () => {
  const Dashboard = load("app/dashboard/_components/admin-central-dashboard.tsx", {
    "./ally-dashboard-fpd-panel": { default: stub("AllyDashboardFpdPanel") },
  }).default;
  const health = { totalBalance: 0, healthyPercent: 0, earlyPercent: 0, criticalPercent: 0 };
  const data = { daily: [], productHealth: { IPHONE: health, ANDROID: health }, creditPerformance: [], monthLabel: "Prueba", monthKey: "2026-10" };
  for (const adminCentral of [false, true]) {
    const links = hrefs(Dashboard({ adminCentral, aliadoNombre: "Prueba", data, nombreUsuario: "Cuenta de prueba", rolUsuario: "ADMIN", availableSedes: [], selectedSede: null, allies: [], selectedAlly: null }));
    assert.equal(links.filter(href => href === target).length, adminCentral ? 1 : 0);
  }
});

test("the nominal analyst center includes the existing attention workspace once", () => {
  const Center = load("app/dashboard/aprobaciones/centro/analyst-center.tsx").default;
  assert.equal(hrefs(Center()).filter(href => href === target).length, 1);
});
