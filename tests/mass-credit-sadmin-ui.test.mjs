import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { randomUUID } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import ts from "typescript";
import ExcelJS from "exceljs";
import * as spreadsheet from "../lib/mass-credit-spreadsheet.ts";
import { load, routeFixture } from "./mass-credit-sadmin-fixture.mjs";

const source = readFileSync(new URL("../app/dashboard/creditos-masivos/mass-credit-import-console.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
const ui = new Proxy({}, { get: (_, key) => String(key) });
const jsx = (type, props) => type?.name === "AssignmentFields" ? type(props) : { type, props };
const nodes = node => Array.isArray(node) ? node.flatMap(nodes) : node && typeof node === "object" ? [node, ...nodes(node.props?.children), ...nodes(node.props?.actions)] : [];
const content = node => Array.isArray(node) ? node.map(content).join("") : typeof node === "string" || typeof node === "number" ? String(node) : content(node?.props?.children ?? "");
function mount(fetch, lookup = () => Response.json({ cliente: null })) {
  const slots = []; let index = 0, dirty = true, effects = [], tree;
  const downloads = [];
  const hooks = {
    useState(initial) { const i = index++; slots[i] ??= { value: typeof initial === "function" ? initial() : initial };
      return [slots[i].value, value => { slots[i].value = typeof value === "function" ? value(slots[i].value) : value; dirty = true; }]; },
    useRef(value) { const i = index++; return slots[i] ??= { current: value }; },
    useMemo(compute) { return compute(); }, useCallback(callback) { return callback; },
    useEffect(effect) { const i = index++; if (!slots[i]) { slots[i] = {}; effects.push(effect); } },
  };
  const loaded = { exports: {} };
  runInNewContext(compiled, { module: loaded, exports: loaded.exports, console, Blob, Intl, Date, Error, crypto: { randomUUID },
    AbortController, clearTimeout,
    setTimeout(callback, ms) {
      if (ms > 1000) return setTimeout(callback, ms);
      queueMicrotask(callback);
    },
    fetch: (url, options) => url === "/api/creditos/masivos/cliente" ? lookup(options) : fetch(url, options),
    URL: { createObjectURL(blob) { downloads.push(blob); return "blob:fixture"; }, revokeObjectURL() {} },
    document: { createElement: () => ({ click() {} }) },
    require(name) {
      if (name === "@/lib/mass-credit-spreadsheet") return { ...spreadsheet, buildMassCreditWorkbook: (headers, example) => spreadsheet.buildMassCreditWorkbook([...headers], [...example]) };
      if (name.endsWith(".module.css")) return { default: ui };
      if (name.startsWith("@/lib/")) return load(name.slice(2) + ".ts");
      if (name === "react") return hooks;
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
      if (name === "lucide-react" || name === "@/app/_components/finser-ui") return ui;
      if (name === "@/app/_components/finser-confirm-dialog") return { default: "ConfirmDialog" };
      throw new Error(name);
    },
  });
  return {
    async flush() { for (let cycle = 0; cycle < 30; cycle++) {
      if (dirty) { dirty = false; index = 0; effects = []; tree = loaded.exports.default(); for (const effect of effects) effect(); }
      await setImmediate(); if (!dirty) return;
    } throw new Error("UI did not settle"); },
    find(predicate) { const node = nodes(tree).find(predicate); assert.ok(node, "Expected rendered control"); return node; },
    text: () => content(tree), downloads,
  };
}
const button = (h, label) => h.find(node => ["Button", "button"].includes(node.type) && content(node).trim() === label);
const catalog = { aliados: [{ id: 2, nombre: "ALIADO" }], sedes: [{ id: 2, aliadoId: 2, nombre: "SEDE" }], vendedores: [{ id: 1, sedeId: 2, nombre: "VENDEDOR" }] };
const preview = rows => ({ ok: true, commit: false, rows: rows.map((row, i) => ({ normalized: { ...row }, rowNumber: i + 1, ok: true, errors: [], warnings: [] })), summary: { total: rows.length, valid: rows.length, invalid: 0, warnings: 0 } });
const created = rows => { const result = preview(rows); return { ...result, commit: true, created: rows.length, summary: { ...result.summary, created: rows.length }, rows: result.rows.map((row, i) => ({ ...row, createdCreditoId: i + 1, createdFolio: `FC-${i + 1}` })) }; };
async function upload(h, csv) {
  h.find(node => node.type === "input" && node.props.type === "file").props.onChange({ target: { files: [{ name: "prueba.csv", size: csv.length, text: async () => csv }], value: "" } });
  await h.flush();
}

const individualFields = {
  "Fecha": "2026-09-01", "Número de crédito en SADMIN": "000INDIVIDUAL",
  "Tipo de documento": "CEDULA_DE_CIUDADANIA", "Cédula": "900001",
  "Fecha de expedición": "2009-02-01", "Fecha de nacimiento": "1990-01-15",
  "Nombres": "ANA MARÍA", "Primer apellido": "DE LA ROSA", "Segundo apellido (opcional)": "ORTIZ",
  "Teléfono": "3001234567", "Correo electrónico": "INDIVIDUAL@Example.Test",
  "Sexo": "PREFIERO_NO_DECIR", "Estado civil": "SOLTERO", "Estrato": "3",
  "Departamento": "ANTIOQUIA", "Ciudad": "Bello", "Dirección": "Carrera 10 #20-30",
  "Nombre de la referencia 1": "MARÍA DÍAZ", "Parentesco 1": "Madre", "Teléfono de la referencia 1": "3011234567",
  "Nombre de la referencia 2": "JUAN GIL", "Parentesco 2": "Padre", "Teléfono de la referencia 2": "3021234567",
  "Producto": "ANDROID", "Marca": "Samsung", "Modelo o referencia": "Galaxy A15", "IMEI": "490154203237518",
  "Aliado": "ALIADO", "Sede": "SEDE", "Vendedor": "VENDEDOR",
  "Inicial": "100000", "Valor del crédito": "600000", "Cuota": "60000", "Plazo": "12",
};
const manualField = (h, label) => h.find(node => node.props?.label === label);
async function changeField(h, label, value) {
  manualField(h, label).props.onChange(value);
  await h.flush();
}
async function fillIndividual(h, overrides = {}) {
  for (const [label, value] of Object.entries({ ...individualFields, ...overrides })) {
    if (value !== undefined) await changeField(h, label, value);
  }
}
const csv = "FECHA;CEDULA;CLIENTE;TELEFONO;REFERENCIA;IMEI;ALIADO;SEDE;VENDEDOR;INICIAL;VALOR DEL CREDITO;CUOTA;PLAZO;FRECUENCIA;FECHA DE PAGO;Número de crédito en SADMIN;DIRECCION;CORREO;FECHA DE NACIMIENTO;SEXO\n2026-09-01;900001;CLIENTE;3001234567;EQUIPO;490154203237518;ALIADO;SEDE;VENDEDOR;0;600000;60000;12;CATORCENAL;2026-09-15;000ABC;\"Calle 10; local 2, piso 3\";Cliente@Example.Test;15/1/1990;FEMENINO";

test("CSV template and preview preserve number; failed save offers retry with same ID and explicit confirmation", async () => {
  const requests = []; let fail = true;
  const h = mount(async (_url, options) => {
    if (!options?.body) return Response.json(catalog);
    const body = JSON.parse(options.body); requests.push(body);
    if (body.commit && fail) { fail = false; throw new Error("Error de conexión: reintenta"); }
    return Response.json(body.commit ? created(body.rows) : preview(body.rows));
  });
  await h.flush(); button(h, "Plantilla CSV").props.onClick();
  const downloaded = (await h.downloads[0].text()).replace(/^\uFEFF/, "").split("\n");
  assert.equal(downloaded[0].split(";").length, 20);
  assert.deepEqual(downloaded[0].split(";").slice(-4), ["DIRECCION", "CORREO", "FECHA DE NACIMIENTO", "SEXO"]);
  assert.ok(downloaded[1].split(";").slice(-4).every(value => value.length > 0));
  assert.match(downloaded[0], /Número de crédito en SADMIN/);
  await upload(h, csv); button(h, "Validar archivo").props.onClick(); await h.flush();
  assert.equal(requests[0].rows[0].numeroCreditoSadmin, "000ABC");
  assert.match(h.text(), /000ABC/);
  assert.equal(requests[0].rows[0].direccion, "Calle 10; local 2, piso 3");
  assert.equal(requests[0].rows[0].correo, "Cliente@Example.Test");
  assert.equal(requests[0].rows[0].fechaNacimiento, "15/1/1990");
  assert.equal(requests[0].rows[0].sexo, "FEMENINO");
  assert.equal(Object.keys(requests[0].rows[0]).length, 20);
  assert.equal(requests[0].rows[0].cliente, "CLIENTE");
  assert.equal(requests[0].rows[0].referencia, "EQUIPO");
  for (const text of [/Calle 10; local 2, piso 3/, /Cliente@Example.Test/, /15\/1\/1990/, /Femenino/]) assert.match(h.text(), text);
  button(h, "Crear créditos").props.onClick(); await h.flush();
  let dialog = h.find(node => node.type === "ConfirmDialog");
  assert.equal(dialog.props.open, true); assert.match(dialog.props.description, /ya existen en SADMIN/);
  dialog.props.onConfirm(); await h.flush();
  assert.match(h.text(), /Error de conexión/); assert.ok(button(h, "Reintentar guardado"));
  button(h, "Reintentar guardado").props.onClick(); await h.flush();
  h.find(node => node.type === "ConfirmDialog").props.onConfirm(); await h.flush();
  assert.equal(requests[1].requestId, requests[2].requestId);
  assert.equal(requests[2].sadminConfirmed, true);
  assert.deepEqual(requests[2].rows, requests[0].rows);
  assert.match(h.text(), /1 crédito\(s\) creados con su número SADMIN confirmado/);
});

test("individual exposes field and posts it through preview and creation; server revalidation errors never show success", async () => {
  const requests = []; let rejectCommit = true;
  const h = mount(async (_url, options) => {
    if (!options?.body) return Response.json(catalog);
    const body = JSON.parse(options.body); requests.push(body); const result = preview(body.rows);
    if (body.commit && rejectCommit) return Response.json({ ...result, ok: false, rows: result.rows.map(row => ({ ...row, ok: false, errors: ["Esta cédula ya tiene un crédito"] })), summary: { ...result.summary, invalid: 1, valid: 0 } });
    return Response.json(body.commit ? created(body.rows) : result);
  });
  await h.flush(); button(h, "Crédito individual").props.onClick(); await h.flush();
  await fillIndividual(h);
  button(h, "Validar crédito").props.onClick(); await h.flush();
  button(h, "Crear crédito").props.onClick(); await h.flush();
  h.find(node => node.type === "ConfirmDialog").props.onConfirm(); await h.flush();
  assert.equal(requests[0].rows.length, 1); assert.equal(requests[0].rows[0].numeroCreditoSadmin, "000INDIVIDUAL");
  assert.equal(requests[0].welcomeOnCreate, undefined);
  assert.equal(requests[1].welcomeOnCreate, true);
  assert.equal(requests[0].inputMode, "single"); assert.equal(requests[1].inputMode, "single");
  assert.deepEqual(requests[1].rows, requests[0].rows);
  for (const [key, value] of Object.entries({
    tipoDocumento: "CEDULA_DE_CIUDADANIA", cedula: "900001", fechaExpedicion: "2009-02-01",
    nombres: "ANA MARÍA", primerApellido: "DE LA ROSA", segundoApellido: "ORTIZ", cliente: "ANA MARÍA DE LA ROSA ORTIZ",
    telefono: "3001234567", direccion: "Carrera 10 #20-30", correo: "INDIVIDUAL@Example.Test",
    fechaNacimiento: "1990-01-15", sexo: "PREFIERO_NO_DECIR", estadoCivil: "SOLTERO", estrato: "3",
    departamento: "ANTIOQUIA", ciudad: "Bello",
    referenciaFamiliar1Nombre: "MARÍA DÍAZ", referenciaFamiliar1Parentesco: "Madre", referenciaFamiliar1Telefono: "3011234567",
    referenciaFamiliar2Nombre: "JUAN GIL", referenciaFamiliar2Parentesco: "Padre", referenciaFamiliar2Telefono: "3021234567",
    plataforma: "ANDROID", marca: "Samsung", referencia: "Galaxy A15", imei: "490154203237518",
    aliado: "ALIADO", sede: "SEDE", vendedor: "VENDEDOR",
  })) {
    assert.equal(requests[0].rows[0][key], value, key);
  }
  assert.match(h.text(), /No se creó ningún crédito/); assert.match(h.text(), /ya tiene un crédito/);
  assert.equal(button(h, "Crear crédito").props.disabled, true);
  rejectCommit = false;
  h.find(node => node.props?.label === "Número de crédito en SADMIN").props.onChange("000INDIVIDUAL2"); await h.flush();
  button(h, "Validar crédito").props.onClick(); await h.flush();
  button(h, "Crear crédito").props.onClick(); await h.flush();
  h.find(node => node.type === "ConfirmDialog").props.onConfirm(); await h.flush();
  assert.match(h.text(), /1 crédito\(s\) creados/);
  assert.equal(requests.at(-1).rows[0].numeroCreditoSadmin, "000INDIVIDUAL2");
});

test("individual validates the customer and references locally and invalidates the preview on edits", async () => {
  const requests = [], results = [];
  const h = mountPreview(requests, results);
  await h.flush(); button(h, "Crédito individual").props.onClick(); await h.flush();
  assert.equal(manualField(h, "Ciudad").props.disabled, true);
  assert.equal(manualField(h, "Segundo apellido (opcional)").props.required, false);
  await fillIndividual(h, { "Segundo apellido (opcional)": "" });
  assert.equal(manualField(h, "Ciudad").props.disabled, false);
  for (const [label, invalid] of [
    ["Primer apellido", ""], ["Fecha de expedición", "1989-01-01"],
    ["Teléfono de la referencia 1", individualFields["Teléfono"]],
    ["Teléfono de la referencia 2", individualFields["Teléfono de la referencia 1"]],
    ["Parentesco 2", ""], ["Marca", ""],
  ]) {
    await changeField(h, label, invalid);
    button(h, "Validar crédito").props.onClick(); await h.flush();
    assert.equal(requests.length, 0, label);
    assert.ok(manualField(h, label).props.error, label);
    assert.match(h.text(), /Corrige los campos señalados/);
    assert.equal(button(h, "Crear crédito").props.disabled, true, label);
    await changeField(h, label, individualFields[label]);
    assert.equal(manualField(h, label).props.error, undefined, label);
  }
  assert.equal(button(h, "Validar crédito").props.disabled, false);
  button(h, "Validar crédito").props.onClick(); await h.flush();
  assert.equal(requests.length, 1);
  assert.equal(results[0].ok, true, JSON.stringify(results[0].rows[0].errors));
  assert.equal(results[0].rows[0].normalized.cliente, "ANA MARÍA DE LA ROSA");
  assert.equal(results[0].rows[0].normalized.referencia, "Samsung Galaxy A15");
  assert.equal(button(h, "Crear crédito").props.disabled, false);
  await changeField(h, "Departamento", "ATLANTICO");
  assert.equal(manualField(h, "Ciudad").props.value, "");
  assert.equal(button(h, "Crear crédito").props.disabled, true);
  await changeField(h, "Tipo de documento", "CEDULA_DE_EXTRANJERIA");
  await changeField(h, "Número de documento", "900002");
  assert.equal(manualField(h, "Teléfono").props.value, "");
  for (const [label, value] of Object.entries(individualFields).slice(4, 23)) await changeField(h, label, value);
  await changeField(h, "Departamento", "ATLANTICO");
  await changeField(h, "Ciudad", "Soledad");
  await changeField(h, "Segundo apellido (opcional)", "ORTIZ");
  await changeField(h, "Teléfono de la referencia 2", "3031234567");
  button(h, "Validar crédito").props.onClick(); await h.flush();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].rows[0].tipoDocumento, "CEDULA_DE_EXTRANJERIA");
  assert.equal(requests[1].rows[0].cedula, "900002");
  assert.equal(requests[1].rows[0].ciudad, "Soledad");
  assert.equal(requests[1].rows[0].referenciaFamiliar2Telefono, "3031234567");
  assert.equal(results[1].rows[0].normalized.cliente, "ANA MARÍA DE LA ROSA ORTIZ");
  assert.equal(button(h, "Crear crédito").props.disabled, false);
});

test("individual looks up the exact identity, only copies customer data and preserves edits made in flight", async () => {
  let finish;
  const lookups = [];
  const posts = [];
  const h = mount(async (_url, options) => {
    if (!options?.body) return Response.json(catalog);
    const body = JSON.parse(options.body);
    posts.push(body);
    return Response.json(preview(body.rows));
  }, options => {
    lookups.push(options);
    return new Promise(resolve => { finish = resolve; });
  });
  await h.flush(); button(h, "Crédito individual").props.onClick(); await h.flush();
  await changeField(h, "Cédula", "900");
  assert.equal(lookups.length, 0);
  await changeField(h, "Cédula", "900.001");
  assert.equal(lookups.length, 1);
  assert.equal(lookups[0].method, "POST");
  assert.equal(lookups[0].cache, "no-store");
  const identity = { cedula: "900001", tipoDocumento: "CEDULA_DE_CIUDADANIA" };
  assert.deepEqual(JSON.parse(lookups[0].body), identity);
  await changeField(h, "Producto", "ANDROID");
  await changeField(h, "Correo electrónico", "editado@example.test");
  assert.equal(button(h, "Validar crédito").props.disabled, true);
  finish(Response.json({ cliente: {
    ...identity, nombres: "MARÍA ANA", primerApellido: "GÓMEZ", correo: "anterior@example.test",
    telefono: "3001234567", departamento: "ANTIOQUIA", ciudad: "Bello", referenciaFamiliar1Nombre: "Luz",
    referenciaFamiliar1Telefono: "3001234568", referenciaFamiliar2Telefono: "3001234569",
    numeroCreditoSadmin: "AJENO", plataforma: "IPHONE", valorCredito: "999999", imei: "490154203237518",
  } }));
  await h.flush();
  assert.match(h.text(), /Cliente encontrado/);
  assert.equal(manualField(h, "Nombres").props.value, "MARÍA ANA");
  assert.equal(manualField(h, "Correo electrónico").props.value, "editado@example.test");
  assert.equal(manualField(h, "Teléfono de la referencia 2").props.value, "3001234569");
  assert.equal(manualField(h, "Ciudad").props.value, "Bello");
  assert.equal(manualField(h, "Producto").props.value, "ANDROID");
  for (const label of ["Número de crédito en SADMIN", "IMEI", "Valor del crédito"]) {
    assert.equal(manualField(h, label).props.value, "");
  }
  await fillIndividual(h, { "Nombres": undefined, "Teléfono": "3130000000", "Correo electrónico": undefined });
  button(h, "Validar crédito").props.onClick(); await h.flush();
  assert.equal(posts[0].rows[0].nombres, "MARÍA ANA");
  assert.equal(posts[0].rows[0].telefono, "3130000000");
  assert.equal(posts[0].rows[0].correo, "editado@example.test");
  assert.equal(lookups.length, 1);
});

test("stale and mismatched lookups cannot fill another document or restore a cleared form", async () => {
  const requests = [];
  const h = mount(async () => Response.json(catalog), options => new Promise(resolve => {
    requests.push({ options, finish: cliente => resolve(Response.json({ cliente })) });
  }));
  await h.flush(); button(h, "Crédito individual").props.onClick(); await h.flush();
  await changeField(h, "Cédula", "900001");
  await changeField(h, "Cédula", "900002");
  assert.ok(requests[0].options.signal.aborted);
  const tipoDocumento = "CEDULA_DE_CIUDADANIA";
  requests[1].finish({ cedula: "900002", tipoDocumento, nombres: "Actual", referenciaFamiliar1Nombre: "Luz" });
  await h.flush();
  requests[0].finish({ cedula: "900001", tipoDocumento, nombres: "Anterior" });
  await h.flush();
  assert.equal(manualField(h, "Nombres").props.value, "Actual");
  await changeField(h, "Cédula", "900003");
  assert.equal(manualField(h, "Nombres").props.value, "");
  assert.equal(manualField(h, "Nombre de la referencia 1").props.value, "");
  requests[2].finish({ cedula: "900002", tipoDocumento, nombres: "Ajeno" });
  await h.flush();
  assert.equal(manualField(h, "Nombres").props.value, "");
  assert.match(h.text(), /No se pudo consultar/);
  button(h, "Reintentar búsqueda").props.onClick(); await h.flush();
  requests[3].finish(null);
  await h.flush();
  assert.match(h.text(), /Sin datos previos/);
  await changeField(h, "Cédula", "900004");
  button(h, "Limpiar").props.onClick(); await h.flush();
  requests[4].finish({ cedula: "900004", tipoDocumento, nombres: "Tardío" });
  await h.flush();
  assert.equal(manualField(h, "Nombres").props.value, "");
  assert.equal(manualField(h, "Cédula").props.value, "");
});

test("Limpiar restores individual defaults without leaking personal data or modifying the loaded CSV", async () => {
  const requests = [];
  const h = mount(async (_url, options) => {
    if (!options?.body) return Response.json(catalog);
    const body = JSON.parse(options.body); requests.push(body);
    return Response.json(preview(body.rows));
  });
  await h.flush(); await upload(h, csv);
  button(h, "Validar archivo").props.onClick(); await h.flush();
  button(h, "Crédito individual").props.onClick(); await h.flush();
  const initial = Object.keys(individualFields).filter(label => label !== "Fecha")
    .map(label => [label, manualField(h, label).props.value]);
  await fillIndividual(h);
  button(h, "Validar crédito").props.onClick(); await h.flush();
  assert.equal(button(h, "Crear crédito").props.disabled, false);
  button(h, "Limpiar").props.onClick(); await h.flush();
  for (const [label, value] of initial) assert.equal(manualField(h, label).props.value, value, label);
  assert.equal(button(h, "Crear crédito").props.disabled, true);
  button(h, "Carga de archivo").props.onClick(); await h.flush();
  button(h, "Validar archivo").props.onClick(); await h.flush();
  assert.equal(requests.length, 3);
  assert.deepEqual(requests[2].rows, requests[0].rows);
  assert.equal(requests[2].inputMode, "bulk");
  assert.equal(Object.hasOwn(requests[2].rows[0], "referenciaFamiliar2Telefono"), false);
});

test("individual requires an explicit product and changing it requires another validation", async () => {
  const requests = [];
  const h = mount(async (_url, options) => {
    if (!options?.body) return Response.json(catalog);
    const body = JSON.parse(options.body); requests.push(body);
    return Response.json(body.commit ? created(body.rows) : preview(body.rows));
  });
  await h.flush(); button(h, "Crédito individual").props.onClick(); await h.flush();
  await fillIndividual(h, { "Número de crédito en SADMIN": "PRODUCTO-TEST", "Producto": undefined });
  const product = () => h.find(node => node.props?.label === "Producto");
  assert.equal(product().props.value, "");
  assert.equal(product().props.required, true);
  assert.deepEqual(Array.from(product().props.options, option => option.value), ["ANDROID", "IPHONE"]);
  assert.equal(button(h, "Validar crédito").props.disabled, true);
  assert.match(h.text(), /Selecciona el producto del crédito/);
  button(h, "Validar crédito").props.onClick(); await h.flush();
  assert.equal(requests.length, 0);

  product().props.onChange("ANDROID"); await h.flush();
  button(h, "Validar crédito").props.onClick(); await h.flush();
  assert.equal(requests[0].rows[0].plataforma, "ANDROID");
  assert.equal(button(h, "Crear crédito").props.disabled, false);

  product().props.onChange("IPHONE"); await h.flush();
  assert.equal(button(h, "Crear crédito").props.disabled, true);
  await changeField(h, "Marca", "Apple");
  await changeField(h, "Modelo o referencia", "iPhone 13");
  button(h, "Validar crédito").props.onClick(); await h.flush();
  assert.equal(requests[1].rows[0].plataforma, "IPHONE");
  button(h, "Crear crédito").props.onClick(); await h.flush();
  const confirmation = h.find(node => node.type === "ConfirmDialog");
  assert.match(confirmation.props.description, /Producto seleccionado: iPhone/);
  confirmation.props.onConfirm(); await h.flush();
  assert.equal(requests[2].inputMode, "single");
  assert.equal(requests[2].rows[0].plataforma, "IPHONE");
});

test("CSV accepts explicit product headers without changing the historical template order", async () => {
  const requests = [];
  const h = mount(async (_url, options) => {
    if (!options?.body) return Response.json(catalog);
    const body = JSON.parse(options.body); requests.push(body);
    return Response.json(preview(body.rows));
  });
  await h.flush();
  const [header, values] = csv.split("\n");
  for (const productHeader of ["PRODUCTO", "PLATAFORMA"]) {
    await upload(h, `${header};${productHeader}\n${values};IPHONE`);
    button(h, "Validar archivo").props.onClick(); await h.flush();
    assert.equal(requests.at(-1).inputMode, "bulk");
    assert.equal(requests.at(-1).rows[0].plataforma, "IPHONE");
    assert.equal(requests.at(-1).rows[0].numeroCreditoSadmin, "000ABC");
  }
});

async function waitFor(h, predicate) {
  for (let n = 0; n < 300; n++) {
    await h.flush();
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail("La operación de archivo no terminó");
}

test("Excel template helps prepare CSV with exact IMEI and leading zeros through preview and creation", async () => {
  const requests = [];
  const h = mount(async (_url, options) => {
    if (!options?.body) return Response.json(catalog);
    const body = JSON.parse(options.body); requests.push(body);
    return Response.json(body.commit ? created(body.rows) : preview(body.rows));
  });
  await h.flush();
  button(h, "Plantilla Excel").props.onClick();
  await waitFor(h, () => h.downloads.length === 1);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await h.downloads[0].arrayBuffer());
  const sheet = workbook.getWorksheet("Creditos");
  assert.equal(sheet.getCell("F2").type, ExcelJS.ValueType.String);
  assert.equal(sheet.getCell("F2").numFmt, "@");
  assert.equal(sheet.getCell("F251").numFmt, "@");
  sheet.getCell("F2").value = "001234567890128";
  sheet.getCell("P2").value = "00000123";
  assert.deepEqual(sheet.getRow(1).values.slice(-4), ["DIRECCION", "CORREO", "FECHA DE NACIMIENTO", "SEXO"]);
  assert.equal(sheet.getCell("S251").numFmt, "@");
  sheet.getCell("Q2").value = "Calle Peña #1-02";
  sheet.getCell("R2").value = "EXCEL@Example.Test";
  sheet.getCell("S2").value = "2/3/1994";
  sheet.getCell("T2").value = "OTRO";
  // CSV UTF-8 exported from Excel's text cells retains the original characters.
  const csvFromExcel = [sheet.getRow(1).values.slice(1).join(";"),
    sheet.getRow(2).values.slice(1).join(";")].join("\n");
  await upload(h, csvFromExcel);
  await waitFor(h, () => h.text().includes("prueba.csv cargado correctamente"));
  button(h, "Validar archivo").props.onClick(); await h.flush();
  assert.equal(requests[0].rows[0].imei, "001234567890128");
  assert.equal(requests[0].rows[0].numeroCreditoSadmin, "00000123");
  for (const [key, value] of Object.entries({ direccion: "Calle Peña #1-02", correo: "EXCEL@Example.Test", fechaNacimiento: "2/3/1994", sexo: "OTRO" })) {
    assert.equal(requests[0].rows[0][key], value);
  }
  assert.match(h.text(), /001234567890128/);
  button(h, "Crear créditos").props.onClick(); await h.flush();
  h.find(n => n.type === "ConfirmDialog").props.onConfirm(); await h.flush();
  assert.equal(requests[1].rows[0].imei, "001234567890128");
  assert.equal(requests[1].sadminConfirmed, true);
  assert.equal(requests[1].welcomeOnCreate, undefined, "A one-row CSV remains a historical import without welcome");
  assert.equal(requests[1].inputMode, "bulk");
  assert.equal(requests[1].rows[0].plataforma, undefined, "Historical CSV without product remains compatible");
  assert.deepEqual(requests[1].rows, requests[0].rows);
});

test("rejects an Excel file at upload with clear CSV instructions", async () => {
  const h = mount(async () => Response.json(catalog)); await h.flush();
  h.find(n => n.type === "input" && n.props.type === "file").props.onChange({ target: {
    files: [{ name: "datos.xlsx", size: 4, text: async () => "" }], value: "",
  } });
  await h.flush();
  assert.match(h.text(), /CSV UTF-8/);
  assert.equal(button(h, "Validar archivo").props.disabled, true);
});

test("CSV with scientific IMEI shows its row error and blocks creation", async () => {
  const h = mount(async (_url, options) => {
    if (!options?.body) return Response.json(catalog);
    const row = JSON.parse(options.body).rows[0];
    return Response.json({ ok: false, commit: false, rows: [{ normalized: row, rowNumber: 1, ok: false,
      errors: ["IMEI en notación científica. Recupera los 15 dígitos originales."], warnings: [] }],
      summary: { total: 1, valid: 0, invalid: 1, warnings: 0 } });
  });
  await h.flush(); await upload(h, csv.replace("490154203237518", "1E+15"));
  button(h, "Validar archivo").props.onClick(); await h.flush();
  assert.match(h.text(), /IMEI en notación científica/);
  assert.equal(button(h, "Crear créditos").props.disabled, true);
});

test("changing a validated CSV invalidates creation until the corrected rows are validated again", async () => {
  const requests = [];
  const h = mount(async (_url, options) => {
    if (!options?.body) return Response.json(catalog);
    const body = JSON.parse(options.body);
    requests.push(body);
    return Response.json(preview(body.rows));
  });
  await h.flush();
  await upload(h, csv);
  button(h, "Validar archivo").props.onClick();
  await h.flush();
  assert.equal(button(h, "Crear créditos").props.disabled, false);

  const edited = csv.replace("600000", "610.000,50");
  h.find(node => node.type === "textarea").props.onChange({ target: { value: edited } });
  await h.flush();
  assert.match(h.text(), /Resultado de la validación anterior/);
  assert.match(h.text(), /610\.000,5/);
  assert.equal(button(h, "Crear créditos").props.disabled, true);

  button(h, "Validar archivo").props.onClick();
  await h.flush();
  assert.equal(requests[1].rows[0].valorCredito, "610.000,50");
  assert.equal(button(h, "Crear créditos").props.disabled, false);
  assert.doesNotMatch(h.text(), /Resultado de la validación anterior/);
});


test("temporary-IMEI confirmation is CSV-only and persists from revalidation through confirmed creation", async () => {
  const requests = [];
  const h = mount(async (_url, options) => {
    if (!options?.body) return Response.json(catalog);
    const body = JSON.parse(options.body);
    requests.push(body);
    return Response.json(body.commit ? created(body.rows) : preview(body.rows));
  });
  await h.flush();
  assert.match(h.text(), /Lote histórico con IMEI temporales/);
  button(h, "Crédito individual").props.onClick(); await h.flush();
  assert.doesNotMatch(h.text(), /Lote histórico con IMEI temporales/);
  button(h, "Carga de archivo").props.onClick(); await h.flush();

  const [header, first] = csv.split("\n");
  const second = first.replace("900001", "900002").replace("490154203237518", "100000000000001").replace("000ABC", "000DEF");
  await upload(h, [header, first.replace("490154203237518", "100000000000000"), second].join("\n"));
  button(h, "Validar archivo").props.onClick(); await h.flush();
  assert.equal(requests[0].temporaryImeiConfirmed, false);
  assert.equal(button(h, "Crear créditos").props.disabled, false);

  const label = h.find(node => node.type === "label" && content(node).includes("Lote histórico con IMEI temporales"));
  const checkbox = nodes(label).find(node => node.type === "input" && node.props.type === "checkbox");
  assert.ok(checkbox);
  checkbox.props.onChange({ target: { checked: true } }); await h.flush();
  assert.equal(button(h, "Crear créditos").props.disabled, true);
  assert.match(h.text(), /Vuelve a validar el archivo/);

  button(h, "Validar archivo").props.onClick(); await h.flush();
  assert.equal(requests[1].temporaryImeiConfirmed, true);
  assert.equal(requests[1].rows.length, 2);
  assert.equal(button(h, "Crear créditos").props.disabled, false);
  button(h, "Crear créditos").props.onClick(); await h.flush();
  const dialog = h.find(node => node.type === "ConfirmDialog");
  assert.equal(dialog.props.open, true);
  assert.match(dialog.props.description, /IMEI de todo el lote son temporales/);
  dialog.props.onConfirm(); await h.flush();
  assert.equal(requests[2].commit, true);
  assert.equal(requests[2].temporaryImeiConfirmed, true);
  assert.equal(requests[2].sadminConfirmed, true);
  assert.match(h.text(), /IMEI temporales pendientes de corrección administrativa/);
});


test("CSV aliases parse customer fields with quoted semicolon or comma addresses and retain local birth date", async () => {
  for (const delimiter of [";", ","]) {
    const requests = [];
    const h = mount(async (_url, options) => {
      if (!options?.body) return Response.json(catalog);
      const body = JSON.parse(options.body); requests.push(body); return Response.json(preview(body.rows));
    });
    await h.flush();
    const [header, values] = csv.split("\n");
    const aliasHeader = header.replace("DIRECCION", "Dirección cliente").replace("CORREO", "Email")
      .replace("FECHA DE NACIMIENTO", "Fecha nacimiento").replace("SEXO", "Género").split(";").join(delimiter);
    const valueCells = values.split(';"')[0].split(";");
    const aliasValues = [...valueCells, 'Carrera 10; local 2, piso "B"', "ALIAS@Example.Test", "15/1/1990", "M"]
      .map(value => '"' + value.replaceAll('"', '""') + '"').join(delimiter);
    await upload(h, [aliasHeader, aliasValues].join("\n"));
    button(h, "Validar archivo").props.onClick(); await h.flush();
    assert.equal(requests.length, 1);
    const row = requests[0].rows[0];
    assert.equal(row.direccion, 'Carrera 10; local 2, piso "B"');
    assert.equal(row.correo, "ALIAS@Example.Test"); assert.equal(row.fechaNacimiento, "15/1/1990"); assert.equal(row.sexo, "M");
    assert.equal(row.imei, "490154203237518"); assert.equal(row.numeroCreditoSadmin, "000ABC");
    assert.match(h.text(), /Carrera 10; local 2, piso "B"/);
  }
});


function mountPreview(requests, results = []) {
  const route = routeFixture({
    aliado: { findMany: async () => [{ id: 2, nombre: "ALIADO", codigo: "ALLY", activo: true }] },
    sede: { findMany: async () => [{ id: 2, aliadoId: 2, nombre: "SEDE", codigo: "SEDE", activa: true }] },
    sedeVendedor: { findMany: async () => [{ sedeId: 2, vendedor: { id: 1, nombre: "VENDEDOR", documento: "12345", activo: true } }] },
    $queryRawUnsafe: async () => [], $executeRawUnsafe: async () => 0,
    $transaction: async () => assert.fail("Preview must not submit rows for creation"),
    credito: { findMany: async () => [], create: async () => assert.fail("Preview must not write credits") },
  });
  return mount(async (_url, options) => {
    if (!options?.body) return Response.json(catalog);
    const body = JSON.parse(options.body); requests.push(body);
    const response = await route.POST(new Request("https://finserpay.test/api/creditos/masivos", { method: "POST", body: options.body,
      headers: { "content-type": "application/json" } }));
    const data = await response.json();
    results.push(data);
    return Response.json(data, { status: response.status });
  });
}

test("customer errors from the real API appear by row in preview and block UI creation", async () => {
  const requests = [];
  const h = mountPreview(requests);
  await h.flush();
  await upload(h, csv.replace("Cliente@Example.Test", "correo-sin-arroba").replace("15/1/1990", "31/2/1990").replace(";FEMENINO", ";"));
  button(h, "Validar archivo").props.onClick(); await h.flush();
  assert.equal(requests.length, 1); assert.equal(requests[0].commit, false);
  for (const message of [/CORREO.*válido/, /FECHA DE NACIMIENTO inválida/, /SEXO obligatorio/]) assert.match(h.text(), message);
  assert.equal(button(h, "Crear créditos").props.disabled, true);
  button(h, "Descargar resultado").props.onClick(); await h.flush();
  const result = (await h.downloads[0].text()).replace(/^\uFEFF/, "").split("\n");
  assert.deepEqual(result[0].split(";").slice(-5), ["DIRECCION", "CORREO", "FECHA DE NACIMIENTO", "SEXO", "ESTADO SADMIN"]);
  assert.match(result[1], /correo-sin-arroba/);
});

const sadminSelector = h => h.find(node => node.props?.label === "Estado en SADMIN");
const blankSadminCsv = csv.replace(";000ABC;", ";;");
const pendingPreview = rows => {
  const result = preview(rows);
  return { ...result, rows: result.rows.map(row => ({ ...row, normalized: { ...row.normalized, estadoSadmin: "PENDIENTE_CREACION" } })) };
};
const pendingCreated = rows => {
  const result = pendingPreview(rows);
  return { ...result, commit: true, created: rows.length, summary: { ...result.summary, created: rows.length },
    rows: result.rows.map((row, i) => ({ ...row, createdCreditoId: i + 1, createdFolio: `FC-PENDING-${i + 1}` })) };
};

test("pending CSV mode leaves numbers blank and confirms creation in FINSER PAY with an explicit pending-SADMIN result", async () => {
  const requests = [];
  const h = mount(async (_url, options) => {
    if (!options?.body) return Response.json(catalog);
    const body = JSON.parse(options.body); requests.push(body);
    return Response.json(body.commit ? pendingCreated(body.rows) : pendingPreview(body.rows));
  });
  await h.flush();
  assert.equal(sadminSelector(h).props.value, "EXISTING");
  assert.deepEqual(Array.from(sadminSelector(h).props.options, option => option.value), ["EXISTING", "PENDING"]);
  sadminSelector(h).props.onChange("PENDING"); await h.flush();
  assert.match(h.text(), /Deja vacío el número de crédito en SADMIN/);
  await upload(h, blankSadminCsv); button(h, "Validar archivo").props.onClick(); await h.flush();
  assert.equal(requests[0].sadminMode, "PENDING"); assert.equal(requests[0].sadminConfirmed, false);
  assert.equal(requests[0].rows[0].numeroCreditoSadmin, ""); assert.match(h.text(), /Pendiente de creación en SADMIN/);
  button(h, "Crear créditos").props.onClick(); await h.flush();
  const dialog = h.find(node => node.type === "ConfirmDialog"); assert.equal(dialog.props.open, true);
  assert.equal(dialog.props.confirmLabel, "Crear y dejar pendiente en SADMIN");
  assert.match(dialog.props.description, /Aprobaciones de SADMIN como pendientes de creación/);
  assert.match(dialog.props.description, /administrador deberá registrar el número real/);
  assert.doesNotMatch(dialog.props.description, /ya existen en SADMIN/);
  dialog.props.onConfirm(); await h.flush();
  assert.equal(requests[1].commit, true); assert.equal(requests[1].sadminConfirmed, false); assert.equal(requests[1].sadminMode, "PENDING");
  assert.deepEqual(requests[1].rows, requests[0].rows);
  assert.match(h.text(), /1 crédito\(s\) creados en FINSER PAY; pendientes de creación en SADMIN/);
  assert.doesNotMatch(h.text(), /Confirmado en SADMIN/);
  button(h, "Descargar resultado").props.onClick(); await h.flush();
  const downloaded = (await h.downloads[0].text()).replace(/^\uFEFF/, "").split("\n");
  assert.equal(downloaded[0].split(";").at(-1), "ESTADO SADMIN");
  assert.equal(downloaded[1].split(";").at(-1), "PENDIENTE_CREACION");
});

test("individual pending form sends complete customer values and no SADMIN attestation", async () => {
  const requests = [];
  const h = mount(async (_url, options) => {
    if (!options?.body) return Response.json(catalog);
    const body = JSON.parse(options.body); requests.push(body);
    return Response.json(body.commit ? pendingCreated(body.rows) : pendingPreview(body.rows));
  });
  await h.flush(); button(h, "Crédito individual").props.onClick(); await h.flush();
  sadminSelector(h).props.onChange("PENDING"); await h.flush();
  await fillIndividual(h, { "Número de crédito en SADMIN": undefined, "Correo electrónico": "PENDING@Example.Test",
    "Sexo": "FEMENINO", "Producto": "IPHONE", "Marca": "Apple", "Modelo o referencia": "iPhone 13" });
  button(h, "Validar crédito").props.onClick(); await h.flush();
  button(h, "Crear crédito").props.onClick(); await h.flush();
  h.find(node => node.type === "ConfirmDialog").props.onConfirm(); await h.flush();
  assert.equal(requests[0].rows.length, 1); assert.equal(requests[1].rows.length, 1);
  for (const body of requests) {
    assert.equal(body.sadminMode, "PENDING"); assert.equal(body.sadminConfirmed, false); assert.equal(body.rows[0].numeroCreditoSadmin, "");
    assert.equal(body.rows[0].direccion, "Carrera 10 #20-30"); assert.equal(body.rows[0].correo, "PENDING@Example.Test");
    assert.equal(body.rows[0].fechaNacimiento, "1990-01-15"); assert.equal(body.rows[0].sexo, "FEMENINO");
    assert.equal(body.inputMode, "single"); assert.equal(body.rows[0].plataforma, "IPHONE");
  }
  assert.match(h.text(), /creados en FINSER PAY; pendientes de creación en SADMIN/);
  assert.doesNotMatch(h.text(), /Confirmado en SADMIN/);
});

test("switching SADMIN mode invalidates previously validated CSV and individual rows and closes confirmation", async () => {
  const requests = [];
  const h = mount(async (_url, options) => {
    if (!options?.body) return Response.json(catalog);
    const body = JSON.parse(options.body); requests.push(body); return Response.json(preview(body.rows));
  });
  await h.flush(); await upload(h, csv);
  button(h, "Validar archivo").props.onClick(); await h.flush(); assert.equal(button(h, "Crear créditos").props.disabled, false);
  button(h, "Crédito individual").props.onClick(); await h.flush();
  await fillIndividual(h);
  button(h, "Validar crédito").props.onClick(); await h.flush(); assert.equal(button(h, "Crear crédito").props.disabled, false);
  button(h, "Crear crédito").props.onClick(); await h.flush(); assert.equal(h.find(node => node.type === "ConfirmDialog").props.open, true);
  sadminSelector(h).props.onChange("PENDING"); await h.flush();
  assert.equal(h.find(node => node.type === "ConfirmDialog").props.open, false);
  assert.equal(button(h, "Crear crédito").props.disabled, true); assert.match(h.text(), /Vuelve a validar/);
  button(h, "Carga de archivo").props.onClick(); await h.flush(); assert.equal(button(h, "Crear créditos").props.disabled, true);
  button(h, "Validar archivo").props.onClick(); await h.flush(); assert.equal(requests.at(-1).sadminMode, "PENDING");
  assert.equal(button(h, "Crear créditos").props.disabled, false);
});

test("pending save failure offers confirmed retry with the same ID; switching mode resets its operation ID", async () => {
  const requests = []; let fail = true;
  const h = mount(async (_url, options) => {
    if (!options?.body) return Response.json(catalog);
    const body = JSON.parse(options.body); requests.push(body);
    if (body.commit && fail) { fail = false; throw new Error("Error de conexión: reintenta"); }
    if (!body.commit) return Response.json(body.sadminMode === "PENDING" ? pendingPreview(body.rows) : preview(body.rows));
    return Response.json(body.sadminMode === "PENDING" ? pendingCreated(body.rows) : created(body.rows));
  });
  await h.flush(); sadminSelector(h).props.onChange("PENDING"); await h.flush(); await upload(h, blankSadminCsv);
  button(h, "Validar archivo").props.onClick(); await h.flush();
  button(h, "Crear créditos").props.onClick(); await h.flush(); h.find(node => node.type === "ConfirmDialog").props.onConfirm(); await h.flush();
  const failedId = requests.at(-1).requestId; assert.match(h.text(), /Error de conexión/);
  button(h, "Reintentar guardado").props.onClick(); await h.flush(); h.find(node => node.type === "ConfirmDialog").props.onConfirm(); await h.flush();
  assert.equal(requests.at(-1).requestId, failedId); assert.equal(requests.at(-1).sadminConfirmed, false);
  sadminSelector(h).props.onChange("EXISTING"); await h.flush(); await upload(h, csv);
  button(h, "Validar archivo").props.onClick(); await h.flush();
  button(h, "Crear créditos").props.onClick(); await h.flush(); h.find(node => node.type === "ConfirmDialog").props.onConfirm(); await h.flush();
  assert.notEqual(requests.at(-1).requestId, failedId); assert.equal(requests.at(-1).sadminMode, "EXISTING"); assert.equal(requests.at(-1).sadminConfirmed, true);
});

test("pending CSV and Excel templates keep the SADMIN column but omit an invented example number", async () => {
  const h = mount(async () => Response.json(catalog)); await h.flush(); sadminSelector(h).props.onChange("PENDING"); await h.flush();
  button(h, "Plantilla CSV").props.onClick(); await h.flush();
  const downloaded = (await h.downloads[0].text()).replace(/^\uFEFF/, "").split("\n");
  assert.equal(downloaded[0].split(";")[15], "Número de crédito en SADMIN");
  assert.equal(downloaded[1].split(";")[15], ""); assert.equal(downloaded[0].split(";").length, 20);
  button(h, "Plantilla Excel").props.onClick(); await waitFor(h, () => h.downloads.length === 2);
  const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(await h.downloads[1].arrayBuffer());
  const sheet = workbook.getWorksheet("Creditos");
  assert.equal(sheet.getCell("P1").value, "Número de crédito en SADMIN"); assert.equal(sheet.getCell("P2").value, ""); assert.equal(sheet.columnCount, 20);
});
test("CSV and Excel default to fixed 02/17 dates and explain the distinct catorcenal frequency", async () => {
  const h = mount(async () => Response.json(catalog)); await h.flush();
  button(h, "Plantilla CSV").props.onClick();
  const downloaded = (await h.downloads[0].text()).replace(/^\uFEFF/, "").split("\n");
  const row = downloaded[1].split(";");
  assert.equal(row[0], "2026-06-27"); assert.equal(row[13], "QUINCENAL"); assert.equal(row[14], "2026-07-17");
  assert.match(h.text(), /QUINCENAL paga los días 02 y 17/);
  assert.match(h.text(), /CATORCENAL paga cada 14 días/);
  button(h, "Plantilla Excel").props.onClick(); await waitFor(h, () => h.downloads.length === 2);
  const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(await h.downloads[1].arrayBuffer());
  const sheet = workbook.getWorksheet("Creditos");
  assert.equal(sheet.getCell("N2").value, "QUINCENAL"); assert.equal(sheet.getCell("O2").value, "2026-07-17");
  const guide = workbook.getWorksheet("Instrucciones");
  const guideText = guide.getRows(1, guide.rowCount).map(row => row.getCell(1).value).join(" ");
  assert.match(guideText, /QUINCENAL paga los días 02 y 17.*CATORCENAL paga cada 14 días/);
  assert.match(guideText, /día 17 del mismo mes.*día 02 del siguiente mes.*día 17 del siguiente mes/);
});

test("individual defaults to quincenal, recalculates the first payment after activation edits and revalidates", async () => {
  const requests = [];
  const h = mount(async (_url, options) => {
    if (!options?.body) return Response.json(catalog);
    const body = JSON.parse(options.body); requests.push(body); return Response.json(preview(body.rows));
  });
  await h.flush(); button(h, "Crédito individual").props.onClick(); await h.flush();
  const frequencyControl = () => h.find(node => node.type === "Select" && nodes(node).some(child => child.type === "option" && child.props.value === "QUINCENAL"));
  const field = label => h.find(node => node.props?.label === label);
  assert.equal(frequencyControl().props.value, "QUINCENAL");
  assert.match(content(frequencyControl()), /Quincenal \(días 02 y 17\)/);
  await fillIndividual(h);
  field("Fecha").props.onChange("2026-09-05"); await h.flush();
  assert.equal(field("Fecha del primer pago").props.value, "2026-09-17");
  button(h, "Validar crédito").props.onClick(); await h.flush();
  assert.equal(requests[0].rows[0].frecuencia, "QUINCENAL"); assert.equal(requests[0].rows[0].fechaPago, "2026-09-17");
  assert.equal(button(h, "Crear crédito").props.disabled, false);
  field("Fecha").props.onChange("2026-09-06"); await h.flush();
  assert.equal(field("Fecha del primer pago").props.value, "2026-10-02");
  assert.equal(button(h, "Crear crédito").props.disabled, true);
  frequencyControl().props.onChange({ target: { value: "CATORCENAL" } }); await h.flush();
  field("Fecha del primer pago").props.onChange("2026-09-28"); await h.flush();
  field("Fecha").props.onChange("2026-09-21"); await h.flush();
  assert.equal(field("Fecha del primer pago").props.value, "2026-09-28");
  frequencyControl().props.onChange({ target: { value: "QUINCENAL" } }); await h.flush();
  assert.equal(field("Fecha del primer pago").props.value, "2026-10-17");
  frequencyControl().props.onChange({ target: { value: "MENSUAL" } }); await h.flush();
  field("Fecha del primer pago").props.onChange("2026-10-25"); await h.flush();
  field("Fecha").props.onChange("2026-09-25"); await h.flush();
  assert.equal(field("Fecha del primer pago").props.value, "2026-10-25");
  field("Fecha").props.onChange(""); await h.flush();
  frequencyControl().props.onChange({ target: { value: "QUINCENAL" } }); await h.flush();
  assert.equal(field("Fecha del primer pago").props.value, "");
});
