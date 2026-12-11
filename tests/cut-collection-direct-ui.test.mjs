import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { cloneElement } from "react";
import * as jsxRuntime from "react/jsx-runtime";
import ts from "typescript";

function load(file, dependencies, globals = {}, cache = new Map()) {
  if (cache.has(file)) return cache.get(file);
  const compiled = ts.transpileModule(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const testModule = { exports: {} };
  runInNewContext(compiled, {
    module: testModule, exports: testModule.exports, Date, Intl, URLSearchParams, AbortController,
    require(name) {
      if (name === "@/app/_components/finser-confirm-dialog") {
        return load("app/_components/finser-confirm-dialog.tsx", dependencies, globals, cache);
      }
      if (name === "@/lib/colombia-date") {
        return load("lib/colombia-date.ts", dependencies, globals, cache);
      }
      if (name === "@/lib/cut-risk-presentation") {
        return load("lib/cut-risk-presentation.ts", dependencies, globals, cache);
      }
      if (name === "./cut-automatic-analysis") {
        return { default: ({ filtersQuery }) => jsxRuntime.jsx("section", { "data-test-analysis-filters": filtersQuery }) };
      }
      if (/^\.\/[a-z][\w-]*$/.test(name)) {
        return load(`${file.slice(0, file.lastIndexOf("/"))}/${name.slice(2)}.tsx`, dependencies, globals, cache);
      }
      if (name.endsWith(".module.css")) return { default: new Proxy({}, { get: (_, key) => String(key) }) };
      assert.ok(name in dependencies, `Dependencia inesperada: ${name}`);
      return dependencies[name];
    },
    ...globals,
  });
  cache.set(file, testModule.exports);
  return testModule.exports;
}

const ui = load("app/_components/finser-ui.tsx", { "react/jsx-runtime": jsxRuntime });
const filters = { day: 2, month: 11, year: 2026, aliadoId: null, sedeId: null, status: "todos" };
const money = value => new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(value);

function reportFixture() {
  const rows = [
    { creditId: 10, installment: 1, received: 100, priorPayments: 50, status: "pagado" },
    { creditId: 10, installment: 2, received: 20, priorPayments: 0, status: "parcial" },
    { creditId: 20, installment: 1, received: 0, priorPayments: 0, status: "pendiente" },
  ].map((row) => ({
    ...row, key: `${row.creditId}:${row.installment}`, clientName: `Cliente ${row.creditId}`, document: `Documento ${row.creditId}`,
    folio: `C-${row.creditId}`, aliadoId: 4, aliado: "Aliado prueba", sedeId: 8, sede: "Sede prueba", dueDate: "2026-11-02",
    installmentAmount: 100, expected: 100, pending: 100 - row.received, priorReversals: 0,
    lastPaymentAt: row.received ? "2026-11-02T14:00:00Z" : null, warning: null,
    payments: row.received ? [{ id: row.creditId + row.installment, amount: row.received, paidAt: "2026-11-02T14:00:00Z", createdAt: "2026-11-02T14:00:00Z", method: "EFECTIVO", state: "APLICADO", appliedBefore: row.priorPayments, appliedNow: row.received, received: row.received, previous: false }] : [],
  }));
  return {
    ok: true, mode: "consulta", filters, cutDate: "2026-11-02", asOf: "2026-11-02T17:30:00Z",
    projection: null, history: [], historyPage: 0, historyHasMore: false, rows,
    summary: { creditsCount: 2, expected: 300, received: 120, pending: 180, completion: 40, pendingClients: 2, priorPayments: 50, priorReversals: 0, previousRecovery: 25, futureAdvances: 75 },
    options: { aliados: [{ id: 4, nombre: "Aliado prueba" }], sedes: [{ id: 8, nombre: "Sede prueba", aliadoId: 4 }] }, warnings: [],
  };
}

function nodes(node, predicate, visibleOnly = false) {
  if (!node || typeof node !== "object" || (visibleOnly && node.props?.hidden)) return [];
  return [
    ...(predicate(node) ? [node] : []),
    ...[node.props?.children].flat(Infinity).flatMap(child => nodes(child, predicate, visibleOnly)),
  ];
}

function text(node) {
  if (Array.isArray(node)) return node.map(text).join(" ");
  if (node == null || typeof node === "boolean") return "";
  if (typeof node !== "object") return String(node);
  return text(node.props?.children);
}
function normalized(value) { return String(value).replace(/\s+/g, " ").trim(); }
function name(node) { return normalized(node.props["aria-label"] || text(node)); }

function harness(respond = () => reportFixture()) {
  const components = new Map();
  let hooks;
  let cursor;
  let pendingEffects = [];
  const requests = [];
  const replacedUrls = [];
  const downloads = [];
  const hitPoints = [];
  let pointerHit = null;
  let tree;
  let html;
  const Component = load("app/dashboard/reportes/recaudo-por-corte/recaudo-por-corte-client.tsx", {
    "react/jsx-runtime": jsxRuntime,
    react: {
      useState(initial) {
        const slots = hooks;
        const index = cursor++;
        if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
        return [slots[index], next => { slots[index] = typeof next === "function" ? next(slots[index]) : next; }];
      },
      useRef(initial) { const index = cursor++; return hooks[index] ??= { current: initial }; },
      useMemo(calculate, dependencies) {
        const index = cursor++;
        const previous = hooks[index];
        if (!previous || dependencies.some((value, dep) => !Object.is(value, previous.dependencies[dep]))) {
          hooks[index] = { dependencies, value: calculate() };
        }
        return hooks[index].value;
      },
      useEffect(callback, dependencies) {
        const slots = hooks;
        const index = cursor++;
        const old = slots[index];
        if (!old || !dependencies || dependencies.some((value, dependency) => !Object.is(value, old.dependencies[dependency]))) {
          const entry = slots[index] = { dependencies, cleanup: null };
          pendingEffects.push(() => {
            old?.cleanup?.();
            entry.cleanup = callback();
          });
        }
      },
    },
    "next/link": { default: ({ children, ...props }) => jsxRuntime.jsx("a", { ...props, children }) },
    "lucide-react": new Proxy({}, { get: () => () => null }),
    "@/app/_components/finser-ui": ui,
    "./recaudo-por-corte.module.css": { default: new Proxy({}, { get: (_, key) => String(key) }) },
  }, {
    fetch: async (url, options) => {
      requests.push({ url, method: options?.method || "GET", cache: options?.cache,
        ...(url.includes("format=risk") ? { signal: options?.signal } : {}),
        ...(options?.method === "POST" ? { headers: options.headers, body: options.body } : {}) });
      if (url.includes("format=xlsx")) return { ok: true, blob: async () => new Blob(["local test workbook"]) };
      if (url.includes("format=pdf")) return { ok: true, blob: async () => new Blob(["%PDF-QA local fixture"], { type: "application/pdf" }) };
      const data = await respond(url, options);
      // Tests concerned with the primary report use the standard comparison
      // fixture for the child's separate read-only request. Explicit reports
      // responses are kept intact, including malformed-payload test cases.
      const payload = url.includes("format=risk") && data?.ok && Array.isArray(data.rows) ? comparisonForUrl(url) : data;
      return { ok: !payload.error, json: async () => payload };
    },
    crypto: { randomUUID },
    URL: { createObjectURL: () => "blob:local-test", revokeObjectURL: () => {} },
    document: {
      elementFromPoint: (x, y) => { hitPoints.push([x, y]); return pointerHit; },
      body: { appendChild: () => {} },
      createElement: () => ({ href: "", download: "", click() { downloads.push({ href: this.href, name: this.download }); }, remove() {} }),
    },
    window: {
      location: { pathname: "/dashboard/reportes/recaudo-por-corte" },
      history: { replaceState: (_state, _unused, url) => replacedUrls.push(url) },
      setTimeout: callback => { callback(); return 0; },
    },
  }).default;

  // Resolve the real client and its child components before inspecting DOM
  // controls. Hook state belongs to each component, including the detail pager.
  function expand(node, path) {
    if (Array.isArray(node)) return node.map((child, index) => expand(child, `${path}/${child?.key ?? index}`));
    if (!node || typeof node !== "object") return node;
    if (typeof node.type === "function") {
      const instance = `${path}:${node.type.name}:${node.key ?? ""}`;
      if (!components.has(instance)) components.set(instance, []);
      hooks = components.get(instance);
      cursor = 0;
      return expand(node.type(node.props), instance);
    }
    // Expanding static JSX siblings turns them into arrays; preserve their
    // source position as a key when there wasn't an explicit one.
    return cloneElement(node, { key: node.key ?? path }, expand(node.props.children, `${path}/children`));
  }
  function render() {
    tree = expand(jsxRuntime.jsx(Component, { initialFilters: filters }), "root");
    html = renderToStaticMarkup(tree);
  }
  render();
  return {
    requests, replacedUrls, downloads, hitPoints, render,
    pointAt: element => { pointerHit = element; },
    html: () => html,
    text: () => normalized(text(tree)),
    find: predicate => nodes(tree, predicate),
    async settle() {
      // Settle the primary report and the comparison request mounted after it.
      // The dialog also runs an effect on each render because onCancel is inline.
      for (let turn = 0; turn < 3; turn++) {
        const queued = pendingEffects;
        pendingEffects = [];
        queued.forEach(effect => effect());
        await new Promise(resolve => setImmediate(resolve));
        render();
        if (!pendingEffects.length) return;
      }
    },
    change(label, value) {
      const field = nodes(tree, node => node.type === "label" && normalized(text(node)).startsWith(label), true)[0];
      const control = (field && nodes(field, node => ["select", "input"].includes(node.type))[0]) ||
        nodes(tree, node => ["select", "input"].includes(node.type) && node.props["aria-label"] === label, true)[0];
      assert.ok(control, label);
      control.props.onChange({ target: { value } });
      render();
    },
    async click(pattern) {
      const control = nodes(tree, node => (node.type === "button" || node.props.role === "radio") && pattern.test(name(node)), true)[0];
      assert.ok(control, `No se encontró el control ${pattern}`);
      assert.ok(!control.props.disabled, `El control ${pattern} está deshabilitado`);
      if (control.props.type === "submit") nodes(tree, node => node.type === "form")[0].props.onSubmit({ preventDefault() {} });
      else await control.props.onClick();
      render();
    },
  };
}

function expectMetric(app, label, value) {
  const region = app.find(node => node.props["aria-label"] === "Indicadores del corte con los filtros aplicados")[0];
  assert.ok(region, "Existe una región accesible para el balance del corte");
  const combinations = [`${label} ${value}`, `${value} ${label}`].map(normalized);
  assert.ok(nodes(region, node => combinations.includes(normalized(text(node)))).length, `${label}: ${value}`);
}

function tableRows(app) {
  const table = app.find(node => node.type === "table" && nodes(node, child => child.type === "tfoot").length)[0];
  assert.ok(table, "La tabla de cuotas tiene totales globales");
  return nodes(nodes(table, node => node.type === "tbody")[0], node => node.type === "tr");
}

function expectVisibleFilter(app, label) {
  const field = app.find(node => node.type === "label" && normalized(text(node)).startsWith(label))[0];
  assert.ok(field, `Existe el filtro ${label}`);
  assert.equal(app.find(node => (node.props.hidden || node.props["aria-hidden"] === true ||
    node.props["aria-hidden"] === "true" || node.props.style?.display === "none" ||
    node.props.style?.visibility === "hidden" || (node.type === "details" && !node.props.open)) &&
    nodes(node, child => child === field).length).length, 0, `${label} es visible sin abrir un panel`);
  assert.ok(!nodes(field, node => ["select", "input"].includes(node.type))[0].props.disabled,
    `${label} está disponible para editar`);
}

function reportWithRiskForUrl(url) {
  const query = new URL(url, "https://finserpay.test").searchParams;
  const report = reportFixture();
  const day = Number(query.get("day")) || report.filters.day;
  const month = Number(query.get("month")) || report.filters.month;
  const year = Number(query.get("year")) || report.filters.year;
  return { ...report,
    cutDate: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    filters: { ...report.filters, day, month, year, aliadoId: Number(query.get("aliadoId")) || null,
      sedeId: Number(query.get("sedeId")) || null, status: query.get("status") || "todos" },
    earlyRisk: ["DPF 3", "DPF 7", "DPF 15", "40/60", "FPD MADURO"].map(label => ({ label, cases: 1, eligible: 2, pending: 0, unavailable: 0 })),
  };
}

function comparisonForUrl(url) {
  const query = new URL(url, "https://finserpay.test").searchParams;
  const report = reportWithRiskForUrl(url);
  return { reports: query.get("riskCuts").split(",").map((cutDate, index) => ({
    cutDate, queriedAt: report.asOf, platform: query.get("riskPlatform") || "GENERAL",
    earlyRisk: report.earlyRisk.map(metric => ({ ...metric, cases: index + 1, eligible: 10 })),
    maturityApproval: ["FPD INICIAL", "FPD PRE MADURO", "FPD MADURO"].map(label => ({
      label, approved: 20, eligible: 30, pending: 0, unavailable: 0,
    })),
  })) };
}

function riskCutDates(app) {
  const list = app.find(node => node.type === "ul" && node.props["aria-label"] === "Cortes seleccionados para riesgo")[0];
  assert.ok(list);
  return nodes(list, node => node.type === "time").map(node => node.props.dateTime);
}

function riskMatrixDates(app) {
  const region = app.find(node => node.props.role === "region" && node.props["aria-label"]?.startsWith("Comparación de riesgo por corte"))[0];
  assert.ok(region, "La tabla de riesgo conserva una región desplazable con nombre accesible");
  assert.equal(region.props.tabIndex, 0);
  const body = nodes(region, node => node.type === "tbody")[0];
  return nodes(body, node => node.type === "time").map(node => node.props.dateTime);
}

function riskChip(app, cut) {
  return app.find(node => node.type === "li" && nodes(node, child => child.type === "time" && child.props.dateTime === cut).length)[0];
}

function platformComparison(url) {
  const result = comparisonForUrl(url);
  const platform = new URL(url, "https://finserpay.test").searchParams.get("riskPlatform") || "GENERAL";
  const values = { GENERAL: { cases: 5, eligible: 20, approved: 15 }, ANDROID: { cases: 1, eligible: 8, approved: 7 }, IPHONE: { cases: 4, eligible: 12, approved: 8 } }[platform];
  for (const report of result.reports) {
    report.earlyRisk = report.earlyRisk.map(metric => ({ ...metric, cases: values.cases, eligible: values.eligible }));
    report.maturityApproval = report.maturityApproval.map(metric => ({ ...metric, approved: values.approved, eligible: values.eligible }));
  }
  return result;
}

function firstPlatformCell(app, approval = false) {
  const label = approval ? "Comparación de clientes que aprobaron por corte" : "Comparación de riesgo por corte";
  const region = app.find(node => node.props.role === "region" && node.props["aria-label"]?.startsWith(label))[0];
  return region ? normalized(text(nodes(region, node => node.type === "td")[0])) : null;
}

test("General, Android e iPhone consultan sus propias bases de riesgo y aprobación y se pueden recorrer con teclado", async () => {
  const app = harness(url => url.includes("format=risk") ? platformComparison(url) : reportWithRiskForUrl(url));
  await app.settle();
  await app.click(/^Riesgo temprano$/);
  const group = () => app.find(node => node.props.role === "radiogroup" && node.props["aria-label"] === "Plataforma de indicadores")[0];
  const radios = () => nodes(group(), node => node.props.role === "radio");
  assert.deepEqual(radios().map(node => [name(node), node.props["aria-checked"], node.props.tabIndex]),
    [["General", true, 0], ["Android", false, -1], ["iPhone", false, -1]]);
  assert.equal(new URL(app.requests.find(request => request.url.includes("format=risk")).url, "https://finserpay.test").searchParams.get("riskPlatform"), "GENERAL");
  assert.equal(firstPlatformCell(app), "25 % Malo");
  assert.equal(firstPlatformCell(app, true), "75 % 15 de 20 aprobaron");
  assert.doesNotMatch(app.text(), /El informe para aliados es general/);
  await app.click(/^Android$/);
  assert.equal(firstPlatformCell(app), null, "No presenta cifras generales mientras carga Android");
  await app.settle();
  assert.equal(firstPlatformCell(app), "12,5 % Malo");
  assert.equal(firstPlatformCell(app, true), "87,5 % 7 de 8 aprobaron");
  assert.match(app.text(), /Riesgo temprano · Android/);
  assert.match(app.text(), /Porcentaje de clientes que aprobaron · Android/);
  assert.match(app.text(), /El informe para aliados es general/);
  const focused = [];
  let prevented = false;
  radios()[1].props.onKeyDown({ key: "ArrowRight", preventDefault() { prevented = true; }, currentTarget: {
    parentElement: { querySelectorAll: selector => {
      assert.equal(selector, '[role="radio"]');
      return radios().map(node => ({ focus() { focused.push(name(node)); } }));
    } },
  } });
  app.render();
  await app.settle();
  assert.equal(prevented, true);
  assert.deepEqual(focused, ["iPhone"]);
  assert.equal(firstPlatformCell(app), "33,3 % Malo");
  assert.equal(firstPlatformCell(app, true), "66,7 % 8 de 12 aprobaron");
  assert.deepEqual(radios().map(node => node.props["aria-checked"]), [false, false, true]);
  assert.match(app.text(), /Porcentaje de riesgo por corte · iPhone/);
  assert.match(app.text(), /Cumplimiento de cuotas · iPhone/);
});

test("la plataforma conserva filtros y orden de cortes al actualizar, mientras PDF y envíos permanecen generales", async () => {
  const app = harness((url, options) => options?.method === "POST" ? { ok: true, recipient: "+573001234567" }
    : url.includes("format=risk") ? platformComparison(url) : reportWithRiskForUrl(url));
  await app.settle();
  await app.click(/^Riesgo temprano$/);
  app.change("Aliado", "4"); app.change("Sede", "8"); app.change("Estado", "parcial");
  await app.click(/^Consultar corte$/); await app.settle();
  app.change("Mes para comparar", "10"); await app.click(/^Agregar corte$/); await app.settle();
  const move = nodes(riskChip(app, "2026-11-02"), node => node.type === "button" && name(node).endsWith(" antes"))[0];
  move.props.onClick(); app.render(); await app.settle();
  const expected = ["2026-11-02", "2026-10-02"];
  await app.click(/^Android$/); await app.settle();
  await app.click(/^Actualizar recaudo$/); await app.settle();
  assert.deepEqual(riskCutDates(app), expected);
  assert.deepEqual(riskMatrixDates(app), expected);
  assert.equal(app.find(node => node.props.role === "radio" && name(node) === "Android")[0].props["aria-checked"], true);
  app.change("Estado", "pagado"); await app.click(/^Consultar corte$/); await app.settle();
  assert.deepEqual(riskCutDates(app), expected);
  assert.equal(app.find(node => node.props.role === "radio" && name(node) === "Android")[0].props["aria-checked"], true);
  const riskRequest = app.requests.filter(request => request.url.includes("format=risk")).at(-1);
  const selectedQuery = new URL(riskRequest.url, "https://finserpay.test").searchParams;
  for (const [key, value] of Object.entries({ riskPlatform: "ANDROID", riskCuts: expected.join(","), aliadoId: "4", sedeId: "8", status: "pagado" })) assert.equal(selectedQuery.get(key), value);
  await app.click(/^Descargar informe PDF$/);
  await app.click(/^Enviar por WhatsApp$/);
  await app.click(/^Enviar por correo$/); await app.click(/^Confirmar envío$/);
  const deliveries = app.requests.filter(request => request.url.includes("format=pdf") || request.method === "POST");
  assert.equal(deliveries.length, 3);
  for (const request of deliveries) {
    const query = new URL(request.url, "https://finserpay.test").searchParams;
    assert.equal(query.has("riskPlatform"), false, "El informe del aliado mantiene la medición General");
    assert.equal(query.get("riskCuts"), expected.join(","));
    assert.equal(query.get("aliadoId"), "4"); assert.equal(query.get("sedeId"), "8");
  }
});

test("una respuesta de Android que llega después de cambiar a iPhone queda abortada y no reemplaza sus cifras", async () => {
  let releaseAndroid;
  let androidUrl;
  const app = harness(url => {
    if (!url.includes("format=risk")) return reportWithRiskForUrl(url);
    const platform = new URL(url, "https://finserpay.test").searchParams.get("riskPlatform");
    if (platform === "ANDROID") {
      androidUrl = url;
      return new Promise(resolve => { releaseAndroid = resolve; });
    }
    return platformComparison(url);
  });
  await app.settle(); await app.click(/^Riesgo temprano$/);
  await app.click(/^Android$/); await app.settle();
  assert.equal(firstPlatformCell(app), null);
  const android = app.requests.find(request => request.url === androidUrl);
  assert.equal(android.signal.aborted, false);
  await app.click(/^iPhone$/); await app.settle();
  assert.equal(android.signal.aborted, true);
  assert.equal(firstPlatformCell(app, true), "66,7 % 8 de 12 aprobaron");
  releaseAndroid(platformComparison(androidUrl)); await app.settle();
  assert.equal(firstPlatformCell(app, true), "66,7 % 8 de 12 aprobaron");
  assert.match(app.text(), /Cumplimiento de cuotas · iPhone/);
});

test("una comparación sin plataforma o de otra plataforma se rechaza sin conservar porcentajes anteriores", async () => {
  for (const returnedPlatform of [undefined, "GENERAL"]) {
    const app = harness(url => {
      if (!url.includes("format=risk")) return reportWithRiskForUrl(url);
      const result = platformComparison(url);
      if (new URL(url, "https://finserpay.test").searchParams.get("riskPlatform") === "ANDROID") {
        for (const report of result.reports) report.platform = returnedPlatform;
      }
      return result;
    });
    await app.settle(); await app.click(/^Riesgo temprano$/);
    await app.click(/^Android$/); await app.settle();
    assert.match(app.text(), /La comparación recibida está incompleta/);
    assert.equal(firstPlatformCell(app), null);
    assert.equal(firstPlatformCell(app, true), null);
    assert.equal(app.find(node => node.type === "button" && name(node) === "Descargar informe PDF")[0].props.disabled, true);
  }
});

test("tres cortes agregados fuera de orden se comparan y se envían en el mismo orden cronológico", async () => {
  const app = harness((url, options) => {
    const query = new URL(url, "https://finserpay.test").searchParams;
    if (options?.method === "POST") return { ok: true, recipient: query.get("action") === "email" ? "aliado@example.test" : "+573001234567" };
    return query.get("format") === "risk" ? comparisonForUrl(url) : reportWithRiskForUrl(url);
  });
  await app.settle();
  await app.click(/^Riesgo temprano$/);
  app.change("Aliado", "4");
  app.change("Sede", "8");
  await app.click(/^Consultar corte$/);
  await app.settle();
  app.change("Mes para comparar", "10");
  app.change("Día para comparar", "17");
  await app.click(/^Agregar corte$/);
  app.change("Día para comparar", "2");
  await app.click(/^Agregar corte$/);
  const expected = ["2026-10-02", "2026-10-17", "2026-11-02"];
  assert.deepEqual(riskCutDates(app), expected);
  assert.ok(app.find(node => node.type === "button" && name(node) === "Descargar informe PDF")[0].props.disabled);
  await app.settle();
  const riskRequest = app.requests.filter(request => request.url.includes("format=risk")).at(-1);
  assert.equal(new URL(riskRequest.url, "https://finserpay.test").searchParams.get("riskCuts"), expected.join(","));
  assert.ok(app.text().includes("FPD 3") && app.text().includes("FPD 7") && app.text().includes("FPD 15"));
  assert.ok(!app.text().includes("DPF"));
  assert.deepEqual(riskMatrixDates(app), expected);
  assert.ok(app.text().includes("FPD PRE MADURO") && app.text().includes("FPD MADURO"));
  await app.click(/^Descargar informe PDF$/);
  assert.equal(app.downloads.at(-1).name, "FINSERPAY_Riesgo_2026-10-02_a_2026-11-02.pdf");
  await app.click(/^Enviar por WhatsApp$/);
  await app.click(/^Enviar por correo$/);
  assert.match(app.text(), /Cortes de riesgo:/);
  const confirmation = app.find(node => node.props.role === "alertdialog")[0];
  assert.ok(!text(confirmation).includes("Estado:"));
  await app.click(/^Confirmar envío$/);
  const deliveries = app.requests.filter(request => request.method === "POST" || request.url.includes("format=pdf"));
  assert.equal(deliveries.length, 3);
  for (const request of deliveries) {
    const query = new URL(request.url, "https://finserpay.test").searchParams;
    assert.equal(query.get("riskCuts"), expected.join(","));
    assert.equal(query.get("aliadoId"), "4");
    assert.equal(query.get("sedeId"), "8");
  }
});

test("la vista central separa riesgo y aprobación con clientes evaluados y plazos en días", async () => {
  const app = harness(url => {
    if (!url.includes("format=risk")) return reportWithRiskForUrl(url);
    const comparison = comparisonForUrl(url);
    comparison.reports[0].maturityApproval = [
      { label: "FPD INICIAL", approved: 20, eligible: 30, pending: 0, unavailable: 0 },
      { label: "FPD PRE MADURO", approved: 1, eligible: 4, pending: 2, unavailable: 1 },
      { label: "FPD MADURO", approved: 0, eligible: 0, pending: 5, unavailable: 0 },
    ];
    return comparison;
  });
  await app.settle();
  assert.ok(app.requests.some(request => request.url.includes("format=risk")), "Incluso un solo corte consulta la medición interna");
  const riskSection = app.find(node => node.type === "section" && node.props["aria-labelledby"] === "early-risk-title")[0];
  const tables = nodes(riskSection, node => node.type === "table");
  assert.equal(tables.length, 2);
  assert.deepEqual(nodes(tables[0], node => node.type === "th" && node.props.scope === "col").map(node => normalized(text(node))),
    ["Corte", "FPD 3", "FPD 7", "FPD 15"]);
  assert.match(normalized(text(nodes(tables[0], node => node.type === "td")[0])), /10 % Malo/);
  assert.deepEqual(nodes(tables[1], node => node.type === "th" && node.props.scope === "col").map(node => normalized(text(node))),
    ["Corte", "FPD INICIAL 4 cuotas · 75 días", "FPD PRE MADURO 6 cuotas · 105 días", "FPD MADURO 10 cuotas · 165 días"]);
  const cells = nodes(tables[1], node => node.type === "td");
  assert.equal(normalized(text(cells[0])), "66,7 % 20 de 30 aprobaron");
  assert.equal(normalized(text(cells[1])), "25 % Base parcial 1 de 4 aprobaron");
  assert.equal(normalized(text(cells[2])), "Pendiente 0 clientes evaluados");
  assert.match(normalized(text(tables[1])), /Porcentaje de clientes que aprobaron · General\s*\. Cuanto más alto, mejor/);
  for (const cell of cells) assert.doesNotMatch(text(cell), /Excelente|Bueno|Regular|Malo|0 %/);
  assert.doesNotMatch(text(riskSection), /40\/60|Última consulta|0 de 0 aprobaron/);
  assert.ok(nodes(riskSection, node => node.type === "time").every(node => /^\d{4}-\d{2}-\d{2}$/.test(node.props.dateTime)),
    "Solo permanecen fechas de corte, sin timestamp de consulta");
});

test("la aprobación incluye cero real, base parcial por datos y rechaza una respuesta incompleta", async () => {
  let malformed = false;
  const app = harness(url => {
    if (!url.includes("format=risk")) return reportWithRiskForUrl(url);
    const result = comparisonForUrl(url);
    result.reports[0].maturityApproval[0] = { label: "FPD INICIAL", approved: 0, eligible: 3, pending: 0, unavailable: 1 };
    if (malformed) result.reports[0].maturityApproval.pop();
    return result;
  });
  await app.settle();
  const region = app.find(node => node.props["aria-label"] === "Comparación de clientes que aprobaron por corte")[0];
  assert.equal(region.props.tabIndex, 0);
  assert.match(normalized(text(nodes(region, node => node.type === "td")[0])), /^0 % Base parcial 0 de 3 aprobaron$/);
  malformed = true;
  await app.click(/^Riesgo temprano$/);
  app.change("Mes para comparar", "10");
  await app.click(/^Agregar corte$/);
  await app.settle();
  assert.match(app.text(), /La comparación recibida está incompleta/);
  assert.equal(app.find(node => node.props["aria-label"] === "Comparación de clientes que aprobaron por corte").length, 0,
    "No conserva porcentajes de otros cortes ni inventa los que faltan");
  assert.equal(app.find(node => node.type === "button" && name(node) === "Descargar informe PDF")[0].props.disabled, true);
});

test("el selector valida año, evita duplicados, limita seis fechas y permite retirar el corte principal", async () => {
  const app = harness(url => url.includes("format=risk") ? comparisonForUrl(url) : reportWithRiskForUrl(url));
  await app.settle();
  await app.click(/^Riesgo temprano$/);
  await app.click(/^Agregar corte$/);
  assert.match(app.text(), /Ese corte ya está en la comparación/);
  app.change("Año para comparar", "1999");
  await app.click(/^Agregar corte$/);
  assert.match(app.text(), /El año debe estar entre 2000 y 2200/);
  app.change("Año para comparar", "2201");
  await app.click(/^Agregar corte$/);
  assert.equal(riskCutDates(app).length, 1);
  app.change("Año para comparar", "2026");
  for (const [month, day] of [[10, 17], [10, 2], [9, 17], [9, 2], [8, 17]]) {
    app.change("Mes para comparar", String(month));
    app.change("Día para comparar", String(day));
    await app.click(/^Agregar corte$/);
  }
  assert.equal(riskCutDates(app).length, 6);
  assert.equal(app.find(node => node.type === "button" && name(node) === "Agregar corte")[0].props.disabled, true);
  const principal = riskChip(app, "2026-11-02");
  nodes(principal, node => node.type === "button" && name(node).startsWith("Quitar corte del"))[0].props.onClick();
  app.render();
  assert.ok(!riskCutDates(app).includes("2026-11-02"));
  const selected = riskCutDates(app);
  app.change("Mes", "12");
  await app.click(/^Consultar corte$/);
  await app.settle();
  assert.deepEqual(riskCutDates(app), selected, "La selección explícita persiste al cambiar el corte principal");
  await app.settle();
  await app.click(/^Usar corte consultado$/);
  assert.deepEqual(riskCutDates(app), ["2026-12-02"]);
  const onlyRemove = app.find(node => node.type === "button" && name(node).startsWith("Quitar corte del"))[0];
  assert.equal(onlyRemove.props.disabled, true);
  app.change("Mes", "10");
  await app.click(/^Consultar corte$/);
  await app.settle();
  assert.deepEqual(riskCutDates(app), ["2026-10-02"], "Sin selección explícita sigue al corte consultado");
});

test("flechas accesibles y arrastre fijan el orden manual para la tabla, el PDF y WhatsApp", async () => {
  const app = harness((url, options) => options?.method === "POST" ? { ok: true, recipient: "+573001234567" }
    : url.includes("format=risk") ? comparisonForUrl(url) : reportWithRiskForUrl(url));
  await app.settle();
  await app.click(/^Riesgo temprano$/);
  app.change("Aliado", "4");
  await app.click(/^Consultar corte$/);
  await app.settle();
  for (const day of [17, 2]) {
    app.change("Mes para comparar", "10");
    app.change("Día para comparar", String(day));
    await app.click(/^Agregar corte$/);
  }
  const moveEarlier = nodes(riskChip(app, "2026-11-02"), node => node.type === "button" && name(node).endsWith(" antes"))[0];
  assert.equal(moveEarlier.props.disabled, false);
  moveEarlier.props.onClick();
  app.render();
  assert.deepEqual(riskCutDates(app), ["2026-10-02", "2026-11-02", "2026-10-17"]);
  assert.match(app.text(), /movido a la posición 2 de 3/);
  const dragData = new Map();
  const dataTransfer = { setData: (type, value) => dragData.set(type, value) };
  assert.equal(riskChip(app, "2026-11-02").props.draggable, true);
  riskChip(app, "2026-11-02").props.onDragStart({ dataTransfer });
  app.render();
  assert.equal(dragData.get("text/plain"), "2026-11-02");
  riskChip(app, "2026-10-02").props.onDrop({ preventDefault() {} });
  app.render();
  app.change("Mes para comparar", "9");
  app.change("Día para comparar", "2");
  await app.click(/^Agregar corte$/);
  const expected = ["2026-11-02", "2026-10-02", "2026-10-17", "2026-09-02"];
  assert.deepEqual(riskCutDates(app), expected, "Agregar conserva el orden manual y coloca el nuevo corte al final");
  await app.settle();
  assert.deepEqual(riskMatrixDates(app), expected);
  await app.click(/^Descargar informe PDF$/);
  assert.equal(app.downloads.at(-1).name, "FINSERPAY_Riesgo_2026-09-02_a_2026-11-02.pdf");
  await app.click(/^Enviar por WhatsApp$/);
  for (const request of app.requests.filter(request => request.method === "POST" || request.url.includes("format=pdf"))) {
    assert.equal(new URL(request.url, "https://finserpay.test").searchParams.get("riskCuts"), expected.join(","));
  }
});

test("el agarre usa captura y coordenadas de puntero, valida destino y mueve una sola vez", async () => {
  const app = harness(url => url.includes("format=risk") ? comparisonForUrl(url) : reportWithRiskForUrl(url));
  await app.settle();
  await app.click(/^Riesgo temprano$/);
  for (const day of [17, 2]) {
    app.change("Mes para comparar", "10");
    app.change("Día para comparar", String(day));
    await app.click(/^Agregar corte$/);
  }
  const listNode = app.find(node => node.type === "ul" && node.props["data-risk-cut-list"] === "")[0];
  const localList = {};
  listNode.props.ref.current = localList;
  const hit = (cut, list = localList) => ({ closest: selector => {
    assert.equal(selector, "[data-risk-cut]");
    return { dataset: { riskCut: cut }, closest: parentSelector => {
      assert.equal(parentSelector, "[data-risk-cut-list]");
      return list;
    } };
  } });
  const captured = new Set();
  const releases = [];
  const gripElement = {
    setPointerCapture: pointerId => captured.add(pointerId),
    hasPointerCapture: pointerId => captured.has(pointerId),
    releasePointerCapture: pointerId => { releases.push(pointerId); captured.delete(pointerId); },
  };
  const pointer = (pointerId = 7) => ({ pointerId, pointerType: "mouse", button: 0, isPrimary: true,
    clientX: 144, clientY: 320, currentTarget: gripElement, preventDefault() {}, stopPropagation() {} });
  const grip = cut => nodes(riskChip(app, cut), node => node.type === "button" && name(node).startsWith("Arrastrar corte del"))[0];
  grip("2026-11-02").props.onPointerDown(pointer());
  assert.ok(captured.has(7));
  let nativeBlocked = false;
  riskChip(app, "2026-11-02").props.onDragStart({ preventDefault() { nativeBlocked = true; }, dataTransfer: { setData() { assert.fail("No debe iniciar un segundo arrastre nativo"); } } });
  assert.equal(nativeBlocked, true);
  app.pointAt(hit("2026-10-02"));
  grip("2026-11-02").props.onPointerMove(pointer());
  app.render();
  assert.equal(riskChip(app, "2026-10-02").props["data-drop-target"], true);
  const sourceGrip = grip("2026-11-02");
  sourceGrip.props.onPointerUp(pointer());
  sourceGrip.props.onPointerUp(pointer());
  sourceGrip.props.onLostPointerCapture(pointer());
  riskChip(app, "2026-10-17").props.onDrop({ preventDefault() {} });
  app.render();
  const expected = ["2026-11-02", "2026-10-02", "2026-10-17"];
  assert.deepEqual(riskCutDates(app), expected);
  assert.deepEqual(releases, [7]);
  assert.deepEqual(app.hitPoints.at(-1), [144, 320]);

  // A matching date in another list is not a valid drop target.
  grip("2026-10-17").props.onPointerDown(pointer(8));
  app.pointAt(hit("2026-11-02", {}));
  grip("2026-10-17").props.onPointerMove(pointer(8));
  grip("2026-10-17").props.onPointerUp(pointer(8));
  app.render();
  assert.deepEqual(riskCutDates(app), expected);

  // Cancelling a captured touch gesture must not commit its hovered target.
  const touch = { ...pointer(9), pointerType: "touch" };
  grip("2026-10-17").props.onPointerDown(touch);
  app.pointAt(hit("2026-11-02"));
  grip("2026-10-17").props.onPointerMove(touch);
  grip("2026-10-17").props.onPointerCancel(touch);
  grip("2026-10-17").props.onPointerUp(touch);
  app.render();
  assert.deepEqual(riskCutDates(app), expected);
  assert.equal(captured.size, 0);
  await app.settle();
  assert.deepEqual(riskMatrixDates(app), expected);
});

test("una comparación fallida impide exportar o enviar hasta reintentar con éxito", async () => {
  let fail = true;
  const app = harness(url => url.includes("format=risk")
    ? fail ? { error: "No se pudo consultar riesgo." } : comparisonForUrl(url)
    : reportWithRiskForUrl(url));
  await app.settle();
  await app.click(/^Riesgo temprano$/);
  app.change("Aliado", "4");
  await app.click(/^Consultar corte$/);
  await app.settle();
  app.change("Mes para comparar", "10");
  await app.click(/^Agregar corte$/);
  await app.settle();
  assert.match(app.text(), /No se pudo consultar riesgo/);
  for (const label of ["Descargar informe PDF", "Enviar por WhatsApp", "Enviar por correo"]) {
    assert.equal(app.find(node => node.type === "button" && name(node) === label)[0].props.disabled, true);
  }
  fail = false;
  await app.click(/^Reintentar comparación$/);
  await app.settle();
  assert.equal(app.find(node => node.type === "button" && name(node) === "Descargar informe PDF")[0].props.disabled, false);
});

test("WhatsApp envía directamente al aliado aplicado con los filtros consultados y sin destinatario del cliente", async () => {
  const app = harness((url, options) => options?.method === "POST"
    ? { ok: true, recipient: "+573001234567" } : reportWithRiskForUrl(url));
  await app.settle();
  await app.click(/^Riesgo temprano$/);
  assert.equal(app.find(node => node.type === "button" && name(node) === "Enviar por WhatsApp")[0].props.disabled, true);
  assert.match(app.text(), /Selecciona un aliado y pulsa Consultar corte/);
  app.change("Aliado", "4");
  assert.equal(app.find(node => node.type === "button" && name(node) === "Enviar por WhatsApp")[0].props.disabled, true,
    "Cambiar el borrador no habilita un envío a un aliado aún no consultado");
  assert.match(app.text(), /Pulsa Consultar corte para aplicar los filtros antes de enviar/);
  app.change("Sede", "8");
  app.change("Estado", "parcial");
  await app.click(/^Consultar corte$/);
  await app.settle();
  app.change("Estado", "pagado");
  const pendingWhatsApp = app.find(node => node.type === "button" && name(node) === "Enviar por WhatsApp")[0];
  assert.equal(pendingWhatsApp.props.disabled, true);
  await pendingWhatsApp.props.onClick();
  assert.equal(app.requests.filter(request => request.method === "POST").length, 0);
  assert.equal(app.find(node => node.type === "button" && name(node) === "Enviar por correo")[0].props.disabled, true);
  await app.click(/^Consultar corte$/);
  await app.settle();
  await app.click(/^Enviar por WhatsApp$/);
  const requests = app.requests.filter(request => request.method === "POST");
  assert.equal(requests.length, 1);
  const query = new URL(requests[0].url, "https://finserpay.test").searchParams;
  for (const [key, expected] of Object.entries({ day: "2", month: "11", year: "2026", status: "pagado", aliadoId: "4", sedeId: "8", action: "whatsapp" })) {
    assert.equal(query.get(key), expected, key);
  }
  assert.equal(query.has("recipient"), false);
  assert.equal(query.has("phone"), false);
  assert.equal(requests[0].body, undefined);
  assert.equal(requests[0].headers["Content-Type"], "application/json");
  assert.match(requests[0].headers["Idempotency-Key"], /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i);
  assert.equal(app.find(node => node.props.role === "alertdialog").length, 0);
  assert.match(app.text(), /Envío por WhatsApp aceptado para \+573001234567/);
  assert.equal(app.downloads.length, 0);
  assert.ok(!app.text().includes("Compartir por WhatsApp") && !app.text().includes("adjunta el archivo"));
});

test("cambiar el aliado bloquea ambos envíos hasta consultar y mantiene el PDF del filtro aplicado", async () => {
  const app = harness((url, options) => {
    if (options?.method === "POST") return { ok: true, recipient: "+573009876543" };
    const report = reportWithRiskForUrl(url);
    return { ...report, options: { ...report.options,
      aliados: [...report.options.aliados, { id: 5, nombre: "Segundo aliado" }] } };
  });
  await app.settle();
  await app.click(/^Riesgo temprano$/);
  app.change("Aliado", "4");
  await app.click(/^Consultar corte$/);
  await app.settle();
  assert.equal(app.find(node => node.type === "button" && name(node) === "Enviar por WhatsApp")[0].props.disabled, false);
  app.change("Aliado", "5");
  for (const label of ["Enviar por WhatsApp", "Enviar por correo"]) {
    const button = app.find(node => node.type === "button" && name(node) === label)[0];
    assert.equal(button.props.disabled, true);
    assert.equal(button.props["aria-describedby"], "risk-delivery-help");
    await button.props.onClick();
  }
  app.render();
  assert.equal(app.requests.filter(request => request.method === "POST").length, 0);
  assert.equal(app.find(node => node.props.role === "alertdialog").length, 0);
  assert.match(app.text(), /Pulsa Consultar corte para aplicar los filtros antes de enviar/);
  await app.click(/^Descargar informe PDF$/);
  const pdf = app.requests.find(request => request.url.includes("format=pdf"));
  assert.equal(new URL(pdf.url, "https://finserpay.test").searchParams.get("aliadoId"), "4");
  await app.click(/^Consultar corte$/);
  await app.settle();
  assert.equal(app.find(node => node.type === "button" && name(node) === "Enviar por WhatsApp")[0].props.disabled, false);
  assert.equal(app.find(node => node.type === "button" && name(node) === "Enviar por correo")[0].props.disabled, false);
  await app.click(/^Enviar por WhatsApp$/);
  const sends = app.requests.filter(request => request.method === "POST");
  assert.equal(sends.length, 1);
  const query = new URL(sends[0].url, "https://finserpay.test").searchParams;
  assert.equal(query.get("aliadoId"), "5");
  assert.equal(query.has("recipient"), false);
  assert.equal(sends[0].body, undefined);
  assert.match(app.text(), /aceptado para \+573009876543, número registrado de Segundo aliado/);
});

test("WhatsApp bloquea envíos simultáneos mientras el servidor responde", async () => {
  let finishSend;
  const app = harness((url, options) => options?.method === "POST"
    ? new Promise(resolve => { finishSend = resolve; }) : reportWithRiskForUrl(url));
  await app.settle();
  await app.click(/^Riesgo temprano$/);
  app.change("Aliado", "4");
  await app.click(/^Consultar corte$/);
  await app.settle();
  const button = app.find(node => node.type === "button" && name(node) === "Enviar por WhatsApp")[0];
  const first = button.props.onClick();
  await button.props.onClick();
  app.render();
  assert.equal(app.requests.filter(request => request.method === "POST").length, 1);
  const pendingButton = app.find(node => node.type === "button" && name(node) === "Enviando por WhatsApp…")[0];
  assert.equal(pendingButton.props.disabled, true);
  finishSend({ ok: true, recipient: "+573001234567" });
  await first;
  app.render();
  assert.equal(app.find(node => node.type === "button" && name(node) === "Enviar por WhatsApp")[0].props.disabled, false);
});

test("un fallo de red de WhatsApp informa incertidumbre y conserva la clave al repetir el mismo envío", async () => {
  let fail = true;
  const app = harness((url, options) => {
    if (options?.method !== "POST") return reportWithRiskForUrl(url);
    if (fail) throw new Error("QA offline");
    return { ok: true, recipient: "+573001234567" };
  });
  await app.settle();
  await app.click(/^Riesgo temprano$/);
  app.change("Aliado", "4");
  await app.click(/^Consultar corte$/);
  await app.settle();
  await app.click(/^Enviar por WhatsApp$/);
  assert.match(app.text(), /No fue posible confirmar el envío por WhatsApp\. Verifica si llegó antes de repetirlo/);
  assert.ok(!app.text().includes("QA offline"));
  assert.ok(app.find(node => node.props.role === "alert").length);
  fail = false;
  await app.click(/^Enviar por WhatsApp$/);
  const requests = app.requests.filter(request => request.method === "POST");
  assert.equal(requests.length, 2);
  assert.equal(requests[0].headers["Idempotency-Key"], requests[1].headers["Idempotency-Key"]);
  assert.match(app.text(), /Envío por WhatsApp aceptado/);
});

test("la consulta inicial es GET y el resumen presenta sus indicadores y la distribución real", async () => {
  const report = reportFixture();
  report.warnings = ["Una cuota requiere revisión."];
  const app = harness(() => report);
  assert.match(app.html(), /Consultando cronogramas y pagos/);
  await app.settle();
  assert.equal(app.requests.length, 1);
  assert.deepEqual(app.requests[0], { url: "/api/reportes/recaudo-por-corte?day=2&month=11&year=2026&status=todos", method: "GET", cache: "no-store" });
  for (const [label, value] of [
    ["Créditos del corte", "2"], ["Recaudo esperado", money(300)], ["Recaudo recibido", money(120)],
    ["Pendiente por recaudar", money(180)], ["Cumplimiento", "40 %"], ["Clientes pendientes", "2"], ["Brecha al 90 %", money(150)],
  ]) expectMetric(app, label, value);
  const footer = app.find(node => node.type === "tfoot")[0];
  const footerText = normalized(text(footer));
  for (const value of [300, 50, 120, 180]) assert.ok(footerText.includes(normalized(money(value))));
  const disclosures = app.find(node => node.type === "details" && nodes(node, child => child.type === "summary").length);
  const distribution = disclosures.find(node => nodes(node, child => child.type === "summary" && name(child) === "Distribución de pagos").length);
  const observations = disclosures.find(node => nodes(node, child => child.type === "summary" && /^Observaciones del corte \(\s*1\s*\)$/.test(name(child))).length);
  assert.ok(distribution && !distribution.props.open);
  assert.ok(observations && !observations.props.open);
  const distributionText = normalized(text(distribution));
  for (const [label, value] of [
    ["Incluido en recibido Anticipos del corte", 50],
    ["Fuera del corte Recuperación de cuotas anteriores", 25],
    ["Fuera del corte Anticipos de cuotas futuras", 75],
  ]) assert.ok(distributionText.includes(normalized(`${label} ${money(value)}`)));
  assert.match(normalized(text(observations)), /Una cuota requiere revisión/);
  assert.doesNotMatch(app.html(), /proyecci[oó]n|Vista previa|Historial y comparación|Guardar/i);
});

test("las pestañas conservan el corte, los filtros y sus cifras al navegar y exportar", async () => {
  const app = harness(url => {
    const report = reportWithRiskForUrl(url);
    const query = new URL(url, "https://example.test").searchParams;
    if (query.get("day") === "17") {
      const row = { ...report.rows[1], dueDate: report.cutDate, expected: 100.1, installmentAmount: 100.1, received: 40.2, pending: 59.9 };
      const payment = { ...row.payments[0], amount: 40.2, appliedNow: 40.2, received: 40.2 };
      report.rows = [
        { ...row, payments: [payment] },
        { ...row, key: "20:2", creditId: 20, folio: "C-20", payments: [{ ...payment, id: 22 }] },
      ];
      report.summary = { ...report.summary, expected: 200.2, received: 80.4, pending: 119.8, completion: 40.16, pendingClients: 1, priorPayments: 0 };
    }
    return report;
  });
  await app.settle();
  const tabLabels = ["Resumen", "Riesgo temprano", "Detalle de cuotas"];
  function expectActiveTab(activeLabel) {
    const tabs = app.find(node => node.props.role === "tab");
    assert.deepEqual(tabs.map(name), tabLabels);
    const panels = app.find(node => node.props.role === "tabpanel");
    assert.equal(panels.length, tabLabels.length);
    for (const tab of tabs) {
      const active = name(tab) === activeLabel;
      const panel = panels.find(node => node.props.id === tab.props["aria-controls"]);
      assert.ok(panel);
      assert.equal(panel.props["aria-labelledby"], tab.props.id);
      assert.equal(Boolean(panel.props.hidden), !active);
      assert.equal(tab.props["aria-selected"], active);
      assert.equal(tab.props.tabIndex, active ? 0 : -1);
    }
  }
  expectActiveTab("Resumen");
  assert.deepEqual(app.find(node => node.type === "input" && node.props.type === "radio").map(node => [node.props.value, node.props.checked]), [[2, true], [17, false]]);
  for (const label of ["02", "17", "Mes", "Año", "Aliado", "Sede", "Estado"]) expectVisibleFilter(app, label);
  assert.equal(app.find(node => node.type === "button" && /Más filtros/.test(name(node))).length, 0);
  const requestsBeforeDraft = app.requests.length;
  app.change("17", "17");
  app.change("Mes", "10");
  app.change("Año", "2025");
  app.change("Aliado", "4");
  app.change("Sede", "8");
  app.change("Estado", "parcial");
  assert.equal(app.requests.length, requestsBeforeDraft, "Los filtros en edición no disparan consultas");
  const analysisFilters = () => app.find(node => node.props["data-test-analysis-filters"])[0]?.props["data-test-analysis-filters"];
  assert.equal(analysisFilters(), "day=2&month=11&year=2026&status=todos", "El análisis usa el corte aplicado");
  await app.click(/^Consultar corte$/);
  await app.settle();
  const expected = "day=17&month=10&year=2025&status=parcial&aliadoId=4&sedeId=8";
  assert.ok(app.requests.some(request => request.url.endsWith(`?${expected}`)));
  assert.ok(app.replacedUrls[0].endsWith(`?${expected}`));
  assert.equal(analysisFilters(), expected, "El análisis se actualiza con los filtros consultados");
  const requestsAfterApply = app.requests.length;
  for (const label of ["Riesgo temprano", "Resumen", "Detalle de cuotas"]) {
    await app.click(new RegExp(`^${label}$`));
    await app.settle();
    expectActiveTab(label);
    assert.equal(app.requests.length, requestsAfterApply);
    assert.equal(app.replacedUrls.length, 1);
    assert.equal(analysisFilters(), expected);
  }
  assert.match(app.text(), /17 de octubre de 2025 Corte transcurrido Aliado prueba Sede prueba Parcial/);
  for (const [label, value] of [["Mes", 10], ["Año", 2025], ["Aliado", 4], ["Sede", 8], ["Estado", "parcial"]]) {
    const field = app.find(node => node.type === "label" && normalized(text(node)).startsWith(label))[0];
    assert.equal(nodes(field, node => ["select", "input"].includes(node.type))[0].props.value, value);
  }
  assert.equal(tableRows(app).length, 2);
  for (const [label, value] of [
    ["Créditos del corte", "2"], ["Clientes pendientes", "1"], ["Cumplimiento", "40,16 %"],
    ["Recaudo esperado", money(200.2)], ["Recaudo recibido", money(80.4)], ["Pendiente por recaudar", money(119.8)],
    ["Brecha al 90 %", money(99.78)],
  ]) expectMetric(app, label, value);
  const progress = app.find(node => node.props.role === "progressbar" && node.props["aria-label"] === "Cumplimiento del corte 40,16 %")[0];
  assert.ok(nodes(progress, node => node.props.style?.width === "40.16%").length);
  assert.match(app.text(), /Meta 90 %/);
  await app.click(/^Exportar a Excel$/);
  assert.ok(app.requests.at(-1).url.endsWith(`?${expected}&format=xlsx`));
  assert.deepEqual(app.downloads, [{ href: "blob:local-test", name: "recaudo-por-corte-2025-10-17.xlsx" }]);
  assert.ok(app.requests.every(request => request.method === "GET"));
  assert.ok(app.requests.every(request => !/projectionId|historyPage/.test(request.url)));
});

test("un corte futuro conserva anticipos, brecha precisa y el día de Colombia", async () => {
  const report = { ...reportFixture(), asOf: "2026-11-02T03:00:00Z" };
  const paidAt = "2026-11-01T20:00:00Z";
  const row = report.rows[1];
  report.rows = [{ ...row, expected: 1000, installmentAmount: 1000, received: 899.7, pending: 100.3, priorPayments: 899.7,
    lastPaymentAt: paidAt, payments: [{ ...row.payments[0], paidAt, createdAt: paidAt, amount: 899.7, appliedBefore: 899.7,
      appliedNow: 899.7, received: 899.7, previous: true }] }];
  report.summary = { ...report.summary, expected: 1000, received: 899.7, pending: 100.3, completion: 89.97,
    creditsCount: 1, pendingClients: 1, priorPayments: 899.7, previousRecovery: 0, futureAdvances: 0 };
  const app = harness(() => report);
  await app.settle();
  assert.match(app.text(), /02 de noviembre de 2026 Corte por vencer/);
  expectMetric(app, "Cumplimiento", "89,97 %");
  expectMetric(app, "Recaudo recibido", money(899.7));
  expectMetric(app, "Brecha al 90 %", money(0.3));
  const stamp = app.find(node => node.type === "time" && node.props.dateTime === report.asOf);
  assert.equal(stamp.length, 1);
  assert.match(normalized(text(stamp[0])), /^01 .*10:00:00 p\.\s*m\.$/i);
});

test("el detalle mantiene la aplicación real del pago y distingue los anticipos incluidos", async () => {
  const app = harness();
  await app.settle();
  await app.click(/^Detalle de cuotas$/);
  await app.click(/^Ver pagos de/);
  assert.match(app.html(), /Pagos de la cuota 1/);
  assert.match(app.html(), /Aplicado a esta cuota/);
  assert.match(app.html(), /EFECTIVO/);
  assert.match(app.html(), /antes, durante o después del vencimiento/);
  assert.doesNotMatch(app.html(), /al guardar|proyecci[oó]n/i);
  await app.click(/^Cerrar detalle de pagos$/);
  assert.doesNotMatch(app.html(), /Pagos de la cuota 1/);
});

test("el selector de sede sólo muestra opciones autorizadas para el aliado escogido y limpia la selección anterior", async () => {
  const report = reportFixture();
  report.options.aliados.push({ id: 5, nombre: "Segundo aliado autorizado" });
  report.options.sedes.push({ id: 9, nombre: "Segunda sede autorizada", aliadoId: 5 });
  const app = harness(() => report);
  await app.settle();
  for (const label of ["Aliado", "Sede", "Estado"]) expectVisibleFilter(app, label);
  const sede = () => nodes(app.find(node => node.type === "label" && normalized(text(node)).startsWith("Sede"))[0], node => node.type === "select")[0];
  const options = () => nodes(sede(), node => node.type === "option").map(node => String(node.props.value));
  assert.deepEqual(options(), ["", "8", "9"]);
  app.change("Aliado", "4");
  assert.deepEqual(options(), ["", "8"]);
  app.change("Sede", "8");
  app.change("Aliado", "5");
  assert.equal(sede().props.value, "");
  assert.deepEqual(options(), ["", "9"]);
  assert.equal(app.requests.length, 1);
});

test("página 2 mantiene totales globales y Excel exporta todo el corte filtrado sin paginación", async () => {
  const report = reportFixture();
  const count = 27;
  report.rows = Array.from({ length: count }, (_, index) => ({ ...report.rows[1], key: `${index + 1}:1`,
    creditId: index + 1, installment: 1, document: `DOC${index + 1}`, folio: `CRE${index + 1}`,
    clientName: `Cliente simulado ${String(index + 1).padStart(2, "0")}` }));
  report.summary = { ...report.summary, creditsCount: count, pendingClients: count,
    expected: count * 100, received: count * 20, pending: count * 80, completion: 20, priorPayments: 0 };
  const app = harness(url => {
    const query = new URL(url, "https://example.test").searchParams;
    return { ...report, filters: { ...report.filters, status: query.get("status"), aliadoId: Number(query.get("aliadoId")) || null,
      sedeId: Number(query.get("sedeId")) || null } };
  });
  await app.settle();
  app.change("Aliado", "4");
  app.change("Sede", "8");
  app.change("Estado", "parcial");
  await app.click(/^Consultar corte$/);
  await app.settle();

  await app.click(/^Detalle de cuotas$/);
  assert.equal(tableRows(app).length, 25);
  assert.match(app.text(), /Mostrando 1\s*–\s*25 de 27 cuotas/);
  const totals = () => normalized(text(app.find(node => node.type === "tfoot")[0]));
  const firstPageTotals = totals();
  for (const value of [report.summary.expected, report.summary.received, report.summary.pending]) {
    assert.ok(firstPageTotals.includes(normalized(money(value))));
  }
  await app.click(/^Página siguiente$/);
  assert.equal(tableRows(app).length, 2);
  assert.match(normalized(text(tableRows(app))), /Cliente simulado 26.*Cliente simulado 27/);
  assert.match(app.text(), /Mostrando 26\s*–\s*27 de 27 cuotas/);
  assert.equal(totals(), firstPageTotals);
  expectMetric(app, "Recaudo recibido", money(report.summary.received));
  expectMetric(app, "Créditos del corte", String(count));
  assert.equal(app.requests.length, 2, "Cambiar de página no consulta otro corte");

  app.change("17", "17");
  await app.click(/^Exportar a Excel$/);
  const exported = new URL(app.requests.at(-1).url, "https://example.test");
  assert.deepEqual(Object.fromEntries(exported.searchParams), {
    day: "2", month: "11", year: "2026", status: "parcial", aliadoId: "4", sedeId: "8", format: "xlsx",
  });
  assert.equal(app.downloads.length, 1);
  assert.equal(totals(), firstPageTotals);
  assert.ok(app.requests.every(request => request.method === "GET"));
});

test("el recibido conciliado sin fecha individual conserva su valor sin presentarse como anticipo", async () => {
  const data = reportFixture();
  data.summary.unclassifiedReceived = 50;
  data.rows[0].unclassifiedReceived = 50;
  data.rows[0].reconciledReceived = 50;
  data.rows[0].payments[0] = { ...data.rows[0].payments[0], amount: 50, appliedNow: 50, received: 50, previous: true, paidAt: "2026-11-01T14:00:00Z" };
  data.rows[0].sourcePayments = [{ id: 99, paidAt: "2026-11-02T14:00:00Z", createdAt: "2026-11-02T14:00:00Z", method: "EFECTIVO", state: "APLICADO", amount: 900 }];
  const app = harness(() => data);
  await app.settle();
  assert.match(app.html(), /no permite separar su fecha individual; no se clasifica como anticipo/);
  expectMetric(app, "Recaudo recibido", money(120));
  await app.click(/^Detalle de cuotas$/);
  await app.click(/^Ver pagos de/);
  assert.equal(data.rows[0].received, data.rows[0].payments.reduce((total, payment) => total + payment.received, 0) + data.rows[0].reconciledReceived);
  assert.match(app.html(), /Efectivo conciliado por cuota \(incluido en recibido\): <strong>\$ 50<\/strong>/);
  assert.match(app.html(), /Abonos fuente de la conciliación/);
  assert.match(app.html(), /no equivalen al importe aplicado a esta cuota/);

  data.rows[0].reconciledReceived = data.rows[0].received;
  data.rows[0].payments = [];
  app.render();
  assert.match(app.html(), /Sin recibos con asignación individual/);
  assert.doesNotMatch(app.html(), /Esta cuota aún no tiene pagos/);
});

test("vacío, esperado cero y error se muestran sin pedir guardar una proyección", async () => {
  const empty = harness(() => ({ ...reportFixture(), rows: [], summary: { ...reportFixture().summary, creditsCount: 0, expected: 0, received: 0, pending: 0, completion: null, pendingClients: 0, priorPayments: 0 } }));
  await empty.settle();
  assert.match(empty.html(), /No hay cuotas con estos filtros/);
  expectMetric(empty, "Cumplimiento", "No aplica");
  expectMetric(empty, "Brecha al 90 %", "No aplica");
  assert.doesNotMatch(empty.html(), /NaN|Infinity|guardar|proyecci[oó]n/i);
  const error = harness(() => ({ ok: false, error: "No fue posible consultar las cuotas" }));
  await error.settle();
  assert.match(error.html(), /role="alert"/);
  assert.match(error.html(), /Reintentar consulta/);
  assert.equal(error.find(node => node.props["aria-label"] === "Indicadores del corte con los filtros aplicados").length, 0);
});
