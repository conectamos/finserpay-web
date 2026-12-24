import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../app/dashboard/aliados/datacredito-individual-query-control.tsx", import.meta.url), "utf8");
const parent = readFileSync(new URL("../app/dashboard/aliados/datacredito-query-control.tsx", import.meta.url), "utf8");
const jsx = (type, props) => typeof type === "function" ? type(props || {}) : ({ type, props: props || {} });
const nodes = tree => Array.isArray(tree) ? tree.flatMap(nodes) : tree && typeof tree === "object" ? [tree, ...nodes(tree.props?.children)] : [];
const text = tree => Array.isArray(tree) ? tree.map(text).join("") : tree && typeof tree === "object" ? text(tree.props?.children) :
  typeof tree === "string" || typeof tree === "number" ? String(tree) : "";
const candidate = {
  sourceSolicitudId: 45, decidedAt: "2026-12-24T18:26:00.000Z", queryPercentage: 60,
  expiresAt: "2027-01-08T18:26:00.000Z", authorization: null,
};
const grant = {
  status: "AVAILABLE", targetSolicitudId: null, authorizedAt: "2026-12-24T20:00:00Z", expiresAt: candidate.expiresAt,
};
const endpoint = "/api/creditos/datacredito/admin/control-consultas/17/autorizaciones";

function mount({ lookup = candidate, failure = 0, authorizationResponse, accessDenied = false } = {}) {
  const slots = [], requests = [];
  let cursor = 0, dirty = true, tree, uuid = 0;
  const react = {
    useId: () => "individual",
    useState(initial) {
      const position = cursor++;
      slots[position] ??= { value: initial };
      return [slots[position].value, next => {
        slots[position].value = typeof next === "function" ? next(slots[position].value) : next;
        dirty = true;
      }];
    },
    useRef(initial) { return slots[cursor++] ??= { current: initial }; },
    useEffect() {},
  };
  const controls = new Proxy({}, { get: (_, key) => String(key) });
  const loaded = { exports: {} };
  const compiled = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  }}).outputText;
  runInNewContext(compiled, {
    module: loaded, exports: loaded.exports, Intl, Date, Error, AbortController,
    crypto: { randomUUID: () => "00000000-0000-4000-8000-" + String(++uuid).padStart(12, "0") },
    window: { setTimeout, clearTimeout },
    fetch: async (url, options) => {
      assert.equal(url, endpoint, "Solo se utiliza la ruta administrativa del aliado");
      assert.equal(options.method, "POST");
      assert.equal(options.cache, "no-store");
      const body = JSON.parse(options.body);
      requests.push({ url, body });
      if (body.action === "buscar") return Response.json({ ok: true, candidate: lookup });
      if (accessDenied) return Response.json({ ok: false, error: "Acceso reservado a administración central." }, { status: 403 });
      if (failure-- > 0) return Response.json({ ok: false, error: "Servicio temporalmente no disponible" }, { status: 503 });
      return Response.json({ ok: true, candidate: authorizationResponse ?? { ...candidate, authorization: grant } });
    },
    require(name) {
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
      if (name === "@/app/_components/finser-ui") return controls;
      if (name.endsWith(".module.css")) return { default: controls };
      if (name === "@/app/_components/finser-confirm-dialog") return { default: "ConfirmDialog" };
      throw new Error("Unexpected dependency " + name);
    },
  });
  function render() {
    cursor = 0;
    dirty = false;
    tree = loaded.exports.default({ allyId: 17, name: "Aliado de prueba", busy: false });
  }
  const api = {
    requests,
    async flush() {
      for (let count = 0; count < 20; count++) {
        if (dirty) render();
        await new Promise(resolve => setImmediate(resolve));
        if (!dirty) return;
      }
      throw new Error("La interfaz no se estabilizó");
    },
    all: predicate => nodes(tree).filter(predicate),
    find(predicate) {
      const found = nodes(tree).find(predicate);
      assert.ok(found, "Control esperado");
      return found;
    },
    text: () => text(tree),
    async editDocument(documentNumber) {
      api.find(n => n.props.id === "individual-document").props.onChange({ target: { value: documentNumber } });
      await api.flush();
    },
    async search(documentNumber = "100000001") {
      await api.editDocument(documentNumber);
      await api.find(n => n.type === "form").props.onSubmit({ preventDefault() {} });
      await api.flush();
    },
    async review(reason = "Habilitar la consulta del titular") {
      api.find(n => n.props.id === "individual-reason").props.onChange({ target: { value: reason } });
      await api.flush();
      api.find(n => n.props.type === "checkbox").props.onChange({ target: { checked: true } });
      await api.flush();
    },
    async prepare() {
      api.find(n => n.type === "form" && nodes(n).some(child => text(child) === "Revisar autorización")).props.onSubmit({ preventDefault() {} });
      await api.flush();
    },
    confirm() { return api.find(n => n.type === "ConfirmDialog"); },
  };
  return api;
}

test("se integra en el control del aliado con alcance propio; abrir y buscar no autorizan ni consultan al proveedor", async () => {
  assert.match(parent, /<DataCreditoIndividualQueryControl key=\{allyId\} allyId=\{allyId\}/);
  const ui = mount();
  await ui.flush();
  assert.deepEqual(ui.requests, []);
  await ui.search("1234");
  assert.equal(ui.requests.length, 0);
  await ui.search();
  assert.deepEqual(ui.requests, [{ url: endpoint, body: { action: "buscar", documentNumber: "100000001" } }]);
  assert.match(ui.text(), /Solicitud rechazada#45/);
  assert.match(ui.text(), /Porcentaje en esa solicitud60 %/);
  assert.match(ui.text(), /Fecha y hora de Bogotá/);
  assert.equal(ui.confirm().props.open, false);
});

test("la autorización exige motivo, revisión de identidad y consentimiento futuro, y confirmación explícita", async () => {
  const ui = mount(); await ui.flush(); await ui.search();
  await ui.prepare();
  assert.equal(ui.confirm().props.open, false);
  ui.find(n => n.props.id === "individual-reason").props.onChange({ target: { value: "Habilitar la consulta del titular" } });
  await ui.flush();
  await ui.prepare();
  assert.equal(ui.confirm().props.open, false);
  await ui.review();
  await ui.prepare();
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.confirm().props.open, true);
  assert.match(ui.confirm().props.description, /#45.*una sola consulta.*consentimiento del titular/);
  assert.doesNotMatch(ui.confirm().props.description, /100000001/);
  ui.confirm().props.onCancel();
  await ui.flush();
  assert.equal(ui.requests.length, 1);
  await ui.prepare();
  ui.confirm().props.onConfirm();
  await ui.flush();
  assert.equal(ui.requests.length, 2);
  assert.deepEqual(ui.requests[1].body, {
    action: "autorizar", documentNumber: "100000001", sourceSolicitudId: 45,
    reason: "Habilitar la consulta del titular", mutationId: "00000000-0000-4000-8000-000000000001", confirmed: true,
  });
  assert.match(ui.text(), /Autorización individual registrada/);
  assert.match(ui.text(), /Autorización disponible/);
  assert.equal(ui.all(n => n.type === "Button" && text(n) === "Revisar autorización").length, 0);
});

test("un fallo de confirmación conserva la misma clave para el reintento; cambiar documento elimina la elegibilidad anterior", async () => {
  const ui = mount({ failure: 2 }); await ui.flush(); await ui.search(); await ui.review();
  for (let attempt = 0; attempt < 2; attempt++) {
    await ui.prepare();
    ui.confirm().props.onConfirm();
    await ui.flush();
    assert.match(ui.text(), /Servicio temporalmente no disponible/);
    assert.equal(ui.confirm().props.open, false);
  }
  assert.equal(ui.requests[1].body.mutationId, ui.requests[2].body.mutationId);
  await ui.editDocument("100000002");
  assert.equal(ui.all(n => n.type === "Button" && text(n) === "Revisar autorización").length, 0);
  assert.doesNotMatch(ui.text(), /#45/);
});

test("los estados existentes y una consulta inexistente impiden registrar otra autorización", async () => {
  for (const [status, label] of [
    ["AVAILABLE", "Autorización disponible"], ["ASSIGNED", "Asignada a una solicitud"],
    ["USED", "Autorización utilizada"], ["EXPIRED", "Autorización vencida"],
  ]) {
    const ui = mount({ lookup: { ...candidate, authorization: { ...grant, status, targetSolicitudId: status === "ASSIGNED" ? 46 : null } } });
    await ui.flush(); await ui.search();
    assert.match(ui.text(), new RegExp(label));
    if (status === "ASSIGNED") {
      assert.match(ui.text(), /#46/);
      assert.match(ui.text(), /Revisa su estado en el muro y continúa solo si sigue abierta/);
    }
    if (status === "USED") assert.match(ui.text(), /reserva de evaluación/);
    assert.equal(ui.all(n => n.type === "Button" && text(n) === "Revisar autorización").length, 0);
  }
  const absent = mount({ lookup: null }); await absent.flush(); await absent.search();
  assert.match(absent.text(), /No se encontró un rechazo porcentual elegible/);
  assert.equal(absent.all(n => n.props.id === "individual-reason").length, 0);
});

test("una confirmación inesperada no habilita al cliente y el acceso revocado oculta el resultado", async () => {
  for (const options of [
    { authorizationResponse: { ...candidate, sourceSolicitudId: 50, authorization: grant } },
    { accessDenied: true },
  ]) {
    const ui = mount(options); await ui.flush(); await ui.search(); await ui.review(); await ui.prepare();
    ui.confirm().props.onConfirm(); await ui.flush();
    assert.doesNotMatch(ui.text(), /Autorización individual registrada/);
    assert.doesNotMatch(ui.text(), /Autorización disponible|#45/);
    assert.equal(ui.all(n => n.type === "Button" && text(n) === "Revisar autorización").length, 0);
    if (options.accessDenied) assert.equal(ui.find(n => n.props.id === "individual-document").props.value, "");
  }
});
