import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";

const compiled = ts.transpileModule(readFileSync(new URL("../app/dashboard/aprobaciones/centro/analyst-center.tsx", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
}).outputText;

const jsx = (type, props) => typeof type === "function" ? type(props) : { ...props, controlType: props.type, type };
const parts = ["Badge", "Button", "EmptyState", "Input", "LoadingState", "StatusPill"]
  .map(name => [name, name]);
const controls = Object.fromEntries(parts);
const icons = new Proxy({}, { get: (_, name) => name });
function all(node) {
  if (Array.isArray(node)) return node.flatMap(all);
  return node && typeof node === "object" ? [node, ...all(node.children)] : [];
}
function links(node) {
  return all(node).filter(item => item.type === "Link").map(item => item.href);
}

function createHarness() {
  const requests = [];
  const state = [];
  let slot = 0;
  let tree;
  const react = {
    useState(initial) {
      const index = slot++;
      if (!Object.hasOwn(state, index)) state[index] = typeof initial === "function" ? initial() : initial;
      return [state[index], value => { state[index] = typeof value === "function" ? value(state[index]) : value; }];
    },
    useRef(initial) {
      const index = slot++;
      return state[index] ??= { current: initial };
    },
    useEffect() {},
  };
  const dependencies = {
    react,
    "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
    "lucide-react": icons,
    "next/link": { __esModule: true, default: "Link" },
    "@/app/_components/finser-ui": controls,
    "@/lib/cartera-export": { isExcludedCarteraCreditState: status => status === "ANULADO" },
    "./analyst-center.module.css": { __esModule: true, default: {} },
    "../credit-welcome-voice-result": { __esModule: true, default: "WelcomeVoice" },
    "../auco-credit-reissue": { __esModule: true, default: "AucoCreditReissue" },
  };
  const loaded = { exports: {} };
  runInNewContext(compiled, {
    module: loaded,
    exports: loaded.exports,
    AbortController,
    requestAnimationFrame: callback => callback(),
    fetch: (url, options) => new Promise(resolve => requests.push({
      url,
      signal: options.signal,
      respond(payload, ok = true) { resolve({ ok, json: async () => payload }); },
    })),
    require(name) {
      assert.ok(Object.hasOwn(dependencies, name), `Dependencia inesperada: ${name}`);
      return dependencies[name];
    },
  });
  function render() {
    slot = 0;
    tree = loaded.exports.default();
    return tree;
  }
  const find = predicate => all(tree).find(predicate);
  function search(value) {
    const input = find(node => node.type === "Input");
    assert.ok(input);
    input.onChange({ target: { value } });
    render();
    const form = find(node => node.type === "form");
    assert.ok(all(form).some(node => node.type === "Button" && node.controlType === "submit" && node.children?.includes?.("Consultar")));
    form.onSubmit({ preventDefault() {} });
    render();
  }
  async function settle() {
    await new Promise(resolve => setImmediate(resolve));
    return render();
  }
  render();
  return { requests, find, render, search, settle };
}

test("la pantalla inicial ofrece los once accesos operativos una sola vez", () => {
  const ui = createHarness();
  assert.deepEqual(links(ui.render()).sort(), [
    "/dashboard/aprobaciones?vista=analista",
    "/dashboard/atencion",
    "/dashboard/aprobaciones/gestion-cartera",
    "/dashboard/aprobaciones/cambio-imei",
    "/dashboard/aprobaciones/enrolamiento",
    "/dashboard/aprobaciones/firma-seguro",
    "/dashboard/aprobaciones/sadmin",
    "/dashboard/aprobaciones/liberar-consulta",
    "/dashboard/aprobaciones/excepciones-mora",
    "/dashboard/aprobaciones/cartera-mora",
    "/dashboard/aprobaciones/centro/gestiones",
  ].sort());
  assert.equal(ui.requests.length, 0);
});

test("la consulta conserva identificadores, muestra carga y distingue un vacío de un error", async () => {
  const ui = createHarness();
  for (const query of ["001.000.001", "000000-F-01", "00003001", "000123456789012"]) {
    ui.search(query);
    const request = ui.requests.at(-1);
    assert.equal(request.url, `/api/aprobaciones/centro/buscar?q=${encodeURIComponent(query)}`);
    assert.ok(ui.find(node => node.type === "LoadingState" && /créditos/i.test(node.label)));
    request.respond({ ok: true, items: [] });
    await ui.settle();
    assert.ok(ui.find(node => node.type === "EmptyState" && node.title === "Sin resultados"));
    assert.ok(!ui.find(node => node.type === "LoadingState"));
  }
  ui.search("error de prueba");
  ui.requests.at(-1).respond({ ok: false, error: "No se pudo consultar la información" }, false);
  await ui.settle();
  assert.ok(ui.find(node => node.role === "alert" && node.children === "No se pudo consultar la información"));
  assert.ok(!ui.find(node => node.type === "EmptyState" || node.type === "LoadingState"));
});

test("el expediente conserva las acciones permitidas por el servidor y por el estado del crédito", async () => {
  let ui = createHarness();
  const item = {
    kind: "CREDIT", id: 42, clientName: "Cliente sintético", status: "INSCRITO", numeroSadmin: "00003001",
    folio: "000000-F-01", document: "001000001", phone: "0000000000", imei: "000123456789012", equipment: "Equipo sintético",
    capabilities: { canChangeImei: true, canRedirectPendingSignature: true },
  };
  async function show(credit) {
    ui.search("00003001");
    ui.requests.at(-1).respond({ ok: true, items: [credit] });
    await ui.settle();
    assert.equal(ui.requests.at(-1).url, `/api/aprobaciones/centro/expediente/${credit.kind.toLowerCase()}/${credit.id}`);
    ui.requests.at(-1).respond({ ok: true, item: credit });
    await ui.settle();
    return links(ui.find(node => node["aria-label"] === "Crédito consultado"));
  }
  const active = await show(item);
  assert.equal(active.length, 4);
  assert.ok(active.some(href => href.startsWith("/dashboard/aprobaciones/cambio-imei?caso=C-42&")));
  assert.ok(active.some(href => href.startsWith("/dashboard/aprobaciones/firma-seguro?caso=C-42&")));
  assert.ok(active.includes("/dashboard/aprobaciones/sadmin?buscar=00003001"));
  assert.ok(active.includes("/dashboard/aprobaciones/solicitudes/C-42"));
  assert.deepEqual(await show({ ...item, status: "ANULADO", capabilities: {} }), ["/dashboard/aprobaciones/solicitudes/C-42"]);
  assert.deepEqual(await show({ ...item, kind: "DRAFT", id: 64, status: "Identidad y firma", capabilities: {} }), ["/dashboard/aprobaciones/solicitudes/D-64"]);
  const auco = await show({ ...item, kind: "DRAFT", id: 65, status: "Identidad y firma",
    signature: { provider: "AUCO", status: "PENDING", rawStatus: "FACE_PENDING" }, capabilities: {} });
  assert.ok(auco.includes("/dashboard/aprobaciones/firma-seguro?caso=D-65"));
  assert.equal(auco.length, 2);
  // Este simulador comparte los índices de hooks. React monta de nuevo el panel al cambiar la acción.
  ui = createHarness();
  assert.deepEqual(await show({ ...item, kind: "DRAFT", id: 65, status: "Identidad y firma",
    signature: { provider: "AUCO", status: "TECHNICAL_ERROR", rawStatus: "REVIEW" }, capabilities: {} }),
    ["/dashboard/aprobaciones/firma-seguro?caso=D-65", "/dashboard/aprobaciones/solicitudes/D-65"]);
  assert.equal(ui.find(node => node.type === "Button" && node.children === "Revisar apellido"),undefined);
  assert.equal(ui.find(node => node.type === "Button" && node.children === "Gestionar envío"), undefined);
  assert.deepEqual(await show({ ...item, kind: "DRAFT", id: 65, status: "Identidad y firma",
    signature: { provider: "AUCO", status: "TECHNICAL_ERROR", rawStatus: "BLOCKED" }, capabilities: {} }),
    ["/dashboard/aprobaciones/firma-seguro?caso=D-65", "/dashboard/aprobaciones/solicitudes/D-65"]);
  assert.equal(ui.find(node => node.type === "Button" && node.children === "Revisar apellido"), undefined);
});
