import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../app/_components/mora-prorroga-compliance.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText;
const restricted = { phase: "RESTRICTED", requestId: "request-1", breachedOn: "2026-12-05", promiseAmount: 106000, enabledOn: "2027-01-04", remainingDays: 30, toleranceEndsOn: "2026-12-04", canRelease: true };
const currentPolicy = { graceDays: 2, restrictionDays: 30, effectiveFrom: "2026-12-02T18:00:00Z", version: 1 };

function harness(component, props, { failFirst = false, deferred = false } = {}) {
  const Button = () => null, Input = () => null, LoadingState = () => null, ConfirmDialog = () => null;
  const stubs = new Set([Button, Input, LoadingState, ConfirmDialog]);
  const node = (type, props) => type === ConfirmDialog && !props.open ? null : typeof type === "function" && !stubs.has(type) ? type(props) : { type, props };
  let cursor = 0, dirty = false, tree, uuid = 0, releaseCount = 0, mutationCount = 0, resolveMutation;
  const slots = [], effects = [], requests = [], busy = [];
  const hooks = {
    useState(initial) { const i = cursor++; slots[i] ??= { value: typeof initial === "function" ? initial() : initial }; return [slots[i].value, next => { const value = typeof next === "function" ? next(slots[i].value) : next; if (!Object.is(slots[i].value, value)) { slots[i].value = value; dirty = true; } }]; },
    useRef(initial) { const i = cursor++; slots[i] ??= { current: initial }; return slots[i]; },
    useEffect(callback, dependencies) { const i = cursor++; const previous = slots[i]; if (!previous || dependencies.some((value, j) => !Object.is(value, previous.dependencies[j]))) { slots[i] = { dependencies }; effects.push(callback); } },
  };
  const module = { exports: {} };
  runInNewContext(compiled, { module, exports: module.exports, Date, Intl, AbortController, crypto: { randomUUID: () => `id-${++uuid}` },
    fetch: async (url, options = {}) => {
      if (!options.method) return { ok: true, json: async () => ({ ok: true, policy: currentPolicy }) };
      const payload = JSON.parse(options.body); requests.push({ url, method: options.method, payload });
      const attempt = ++mutationCount;
      if (deferred) await new Promise(resolve => { resolveMutation = resolve; });
      const failed = failFirst && attempt === 1;
      return { ok: !failed, json: async () => failed ? { error: "No se pudo confirmar. Reintenta la misma operación." } : { ok: true, compliance: { ...restricted, phase: "NONE" }, policy: { ...currentPolicy, graceDays: payload.graceDays, restrictionDays: payload.restrictionDays, version: 2 } } };
    },
    require(name) {
      if (name === "react") return hooks;
      if (name === "react/jsx-runtime") return { jsx: node, jsxs: node, Fragment: "fragment" };
      if (name === "lucide-react") return new Proxy({}, { get: () => () => null });
      if (name === "./finser-ui") return { Button, Input, LoadingState };
      if (name === "./finser-confirm-dialog") return { default: ConfirmDialog };
      if (name === "./finser-side-panel") return { default: props => props.open ? node("aside", props) : null };
      if (name.endsWith(".module.css")) return { default: new Proxy({}, { get: (_, key) => key }) };
      throw new Error("Importación inesperada: " + name);
    },
  });
  const nodes = value => Array.isArray(value) ? value.flatMap(nodes) : value && typeof value === "object" ? [value, ...nodes(value.props?.children)] : [];
  const text = value => Array.isArray(value) ? value.map(text).join(" ") : typeof value === "string" || typeof value === "number" ? String(value) : value && typeof value === "object" ? text(value.props?.children) : "";
  const render = () => { let iterations = 0; do { dirty = false; cursor = 0; tree = module.exports[component]({ ...props, onReleased: () => { releaseCount++; }, onBusyChange: value => busy.push(value) }); effects.splice(0).forEach(effect => effect()); if (++iterations > 20) throw new Error("Render inestable"); } while (dirty); return tree; };
  const find = predicate => nodes(tree).find(predicate);
  const button = label => find(value => value.type === Button && text(value.props.children) === label);
  const click = label => { const target = button(label); assert.ok(target, label); assert.equal(Boolean(target.props.disabled), false, label); target.props.onClick(); render(); };
  const field = label => nodes(find(value => value.type === "label" && text(value.props.children).startsWith(label))).find(value => value.type === Input || value.type === "textarea");
  const change = (label, value) => { assert.ok(field(label), label); field(label).props.onChange({ target: { value } }); render(); };
  const submit = () => { const form = find(value => value.type === "form"); assert.ok(form); form.props.onSubmit({ preventDefault() {} }); render(); };
  const dialog = () => find(value => value.type === ConfirmDialog);
  const settle = async () => { for (let i = 0; i < 4; i++) { await setImmediate(); render(); } };
  const confirm = async () => { assert.ok(dialog()); dialog().props.onConfirm(); await settle(); };
  return { render, settle, text: () => text(tree), tree: () => tree, button, click, field, change, submit, dialog, confirm, requests, busy, released: () => releaseCount, resolve: () => resolveMutation?.() };
}

test("la alerta restringida muestra las cuatro condiciones sin atribuir desbloqueos del equipo", () => {
  const ui = harness("MoraProrrogaComplianceAlert", { compliance: restricted }); ui.render();
  assert.match(ui.text(), /CLIENTE RESTRINGIDO POR INCUMPLIMIENTO DE PRÓRROGA/);
  for (const label of ["Fecha del incumplimiento", "Valor del compromiso", "Fecha de habilitación", "Días restantes de restricción", "05/12/2026", "04/01/2027", "106.000", "30"]) assert.ok(ui.text().includes(label), label);
  assert.equal(ui.button("Levantar restricción anticipadamente"), undefined);
});

test("la tolerancia bloquea nuevas prórrogas sin presentar incumplimiento ni levantamiento", () => {
  const ui = harness("MoraProrrogaComplianceAlert", { compliance: { ...restricted, phase: "TOLERANCE", breachedOn: null, canRelease: false }, allowRelease: true }); ui.render();
  assert.match(ui.text(), /período de tolerancia/); assert.match(ui.text(), /04\/12\/2026/);
  assert.match(ui.text(), /no se puede otorgar una nueva prórroga/);
  assert.doesNotMatch(ui.text(), /CLIENTE RESTRINGIDO/); assert.equal(ui.button("Levantar restricción anticipadamente"), undefined);
  const unblocked = harness("MoraProrrogaComplianceAlert", { compliance: { ...restricted, phase: "NONE" } }); assert.equal(unblocked.render(), null);
});

test("pago con fecha efectiva pendiente no se presenta como incumplido ni usa un plazo de tolerancia vencido", () => {
  const ui = harness("MoraProrrogaComplianceAlert", { compliance: { ...restricted, phase: "TOLERANCE", paymentDateReview: true, canRelease: false }, allowRelease: true }); ui.render();
  assert.match(ui.text(), /Pago pendiente de verificar fecha efectiva/); assert.match(ui.text(), /No se aplicará una restricción por incumplimiento mientras se revisa/);
  assert.doesNotMatch(ui.text(), /CLIENTE RESTRINGIDO|04\/12\/2026/); assert.match(ui.text(), /no se puede otorgar una nueva prórroga/);
  assert.equal(ui.button("Levantar restricción anticipadamente"), undefined);
});

test("levantar requiere rol autorizado, motivo y confirmación; evita duplicados y conserva llave tras error", async () => {
  const ui = harness("MoraProrrogaComplianceAlert", { compliance: restricted, allowRelease: true }, { failFirst: true }); ui.render();
  ui.click("Levantar restricción anticipadamente"); ui.submit(); assert.equal(ui.dialog(), undefined); assert.equal(ui.requests.length, 0);
  ui.change("Motivo del levantamiento", "Pago validado con fecha efectiva anterior"); ui.submit(); assert.ok(ui.dialog()); assert.equal(ui.requests.length, 0);
  await ui.confirm(); assert.match(ui.text(), /No se pudo confirmar/); assert.equal(ui.released(), 0);
  ui.submit(); await ui.confirm(); assert.equal(ui.requests.length, 2); assert.equal(ui.requests[0].payload.idempotencyKey, ui.requests[1].payload.idempotencyKey);
  assert.equal(ui.requests[1].payload.reason, "Pago validado con fecha efectiva anterior"); assert.equal(ui.released(), 1);
  assert.match(ui.requests[1].url, /request-1\/levantar-restriccion$/);
  const denied = harness("MoraProrrogaComplianceAlert", { compliance: { ...restricted, canRelease: false }, allowRelease: true }); denied.render(); assert.equal(denied.button("Levantar restricción anticipadamente"), undefined);
});

test("una confirmación de levantamiento en curso no se envía dos veces", async () => {
  const ui = harness("MoraProrrogaComplianceAlert", { compliance: restricted, allowRelease: true }, { deferred: true }); ui.render(); ui.click("Levantar restricción anticipadamente"); ui.change("Motivo del levantamiento", "Autorización central documentada"); ui.submit();
  const confirm = ui.dialog().props.onConfirm; confirm(); confirm(); await ui.settle(); assert.equal(ui.requests.length, 1); assert.equal(ui.dialog().props.busy, true);
  ui.resolve(); await ui.settle(); assert.equal(ui.released(), 1); assert.deepEqual(ui.busy, [true, false]);
});

test("la política muestra los días del servidor y confirma sólo un cambio válido no retroactivo", async () => {
  const ui = harness("MoraProrrogaComplianceSettings", { open: true, onClose() {} }); ui.render(); await ui.settle();
  assert.equal(ui.field("Días de tolerancia").props.value, "2"); assert.equal(ui.field("Días de restricción").props.value, "30");
  ui.change("Motivo del cambio", "Ajuste aprobado de política"); assert.equal(ui.button("Revisar configuración").props.disabled, true);
  ui.change("Días de restricción", "0"); ui.submit(); assert.equal(ui.dialog(), undefined);
  ui.change("Días de tolerancia", "3"); ui.change("Días de restricción", "35"); ui.submit(); assert.equal(ui.requests.length, 0); assert.match(ui.dialog().props.description, /anteriores conservarán sus condiciones/);
  await ui.confirm(); assert.equal(ui.requests.length, 1); assert.equal(ui.requests[0].method, "PATCH"); assert.equal(ui.requests[0].payload.version, 1); assert.equal(ui.requests[0].payload.graceDays, 3); assert.equal(ui.requests[0].payload.restrictionDays, 35);
  assert.match(ui.text(), /Política guardada/); assert.equal(ui.field("Días de restricción").props.value, "35");
});

