/** QA aislada del componente cliente. Ejecutar con node tests/fianzas-browser.mjs.
 * Requiere Chrome local o QA_CHROME_PATH. Sólo usa datos sintéticos y deja
 * las capturas y demo.html en tmp-fianzas-browser, sin levantar Next ni conectar servicios.
 */
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import tailwindcss from "@tailwindcss/postcss";
import { chromium } from "playwright";
import postcss from "postcss";
import { load } from "./cartera-ui-harness.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const dir = join(root, "tmp-fianzas-browser");
const compilerDir = join(dir, "node_modules", "qa");
const require = createRequire(import.meta.url);
const { webpack } = require("next/dist/compiled/webpack/webpack");

// El lote cubre $20.000.000. El tercer crédito requiere revisión y debe
// permanecer fuera aun al seleccionar todos los créditos.
function credit(id) {
  return {
    id, number: `QA-${1000 + id}`, clientKey: id, daysOverdue: 32 + id,
    overdue: 135_000_000, reportedCapital: 1_000_000_000, balance: 1_820_000_025,
    components: {
      capital: 1_000_000_000, interest: 50_000_025, surety: 750_000_000,
      insurance: 15_000_000, other: 5_000_000,
    },
    openWarranty: false, reasons: [], source: "Plan documentado",
  };
}

const snapshot = {
  fundReview: { paymentHold: 0, allyHold: 0, paymentCredits: 0, allyCredits: 0 },
  asOf: "2026-12-20T16:00:00Z",
  realCollections: 110_000_000_000, paidCapital: 49_999_000_000,
  estimatedPaidCapital: 1_000_000, documentedSurety: 39_123_456_789,
  estimatedSurety: 4_000_000_000, unclassifiedCollections: 500_000,
  credits: [
    credit(1), credit(2),
    { ...credit(3), reportedCapital: 22_123_456_789, balance: 30_123_456_789,
      components: null, reasons: ["Saldo sin conciliar"], source: "Sin plan documentado" },
  ],
};

async function build() {
  mkdirSync(compilerDir, { recursive: true });
  const globals = join(root, "app/globals.css");
  const { css } = await postcss([tailwindcss({ base: join(root, "app") })])
    .process(readFileSync(globals, "utf8"), { from: globals });
  writeFileSync(join(compilerDir, "entry.js"), `
    import { createElement } from "react";
    import { createRoot } from "react-dom/client";
    import FianzaWorkspace from "@/app/(simulacion)/dashboard/fianzas/fianza-workspace";
    import { buildFianzaPreflight } from "@/lib/fianzas-preflight";
    // This adapter exists only in the isolated QA bundle. Never load a remote endpoint.
    window.fetch = async (url, options) => {
      if (url !== "/api/fianzas/prevalidar" || options.method !== "POST") {
        console.error("La demo intentó una solicitud no permitida");
        throw Error("Sin red");
      }
      const request = JSON.parse(options.body);
      if (Object.keys(request).join() !== "ids") throw Error("Selección inválida");
      return Response.json(buildFianzaPreflight(window.fixture.snapshot, request.ids));
    };
    createRoot(document.getElementById("app")).render(createElement(FianzaWorkspace, window.fixture));
  `);
  writeFileSync(join(compilerDir, "ts-loader.cjs"), `
    const ts = require("typescript");
    module.exports = source => ts.transpileModule(source, {
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText;
  `);
  writeFileSync(join(compilerDir, "css-loader.cjs"), `
    const { transform } = require("lightningcss");
    module.exports = function(source) {
      const result = transform({ filename: this.resourcePath, code: Buffer.from(source), cssModules: true });
      const classes = Object.fromEntries(Object.entries(result.exports).map(([key, value]) => [key, value.name]));
      return "document.head.appendChild(document.createElement('style')).textContent=" +
        JSON.stringify(result.code.toString()) + ";export default " + JSON.stringify(classes);
    };
  `);
  await new Promise((resolve, reject) => webpack({
    mode: "development", devtool: false, context: root, entry: join(compilerDir, "entry.js"),
    output: { path: compilerDir, filename: "bundle.js" },
    resolve: { extensions: [".tsx", ".ts", ".js"], alias: { "@": root } },
    module: { rules: [
      { test: /\.tsx?$/, use: join(compilerDir, "ts-loader.cjs") },
      { test: /\.css$/, use: join(compilerDir, "css-loader.cjs") },
    ] },
  }, (error, stats) => {
    if (error || stats.hasErrors()) reject(error || Error(stats.toString({ all: false, errors: true })));
    else resolve();
  }));
  return css;
}

const css = await build();
const browser = await chromium.launch(process.env.QA_CHROME_PATH
  ? { executablePath: process.env.QA_CHROME_PATH } : { channel: "chrome" });
const failures = [];
async function offlinePage(viewport) {
  const page = await browser.newPage({ viewport, locale: "es-CO", offline: true, serviceWorkers: "block" });
  page.setDefaultTimeout(4000);
  page.on("pageerror", error => failures.push(error.message));
  page.on("console", message => {
    if (message.type() === "error") failures.push(message.text());
  });
  await page.route("**/*", route => {
    if (route.request().url() === pathToFileURL(join(dir, "demo.html")).href) return route.continue();
    failures.push("Solicitud de red inesperada " + route.request().url());
    return route.abort();
  });
  return page;
}

async function mount(viewport, options = {}) {
  const page = await offlinePage(viewport);
  await page.setContent('<!doctype html><html lang="es"><body><div id="app"></div></body></html>');
  await page.addStyleTag({ content: css });
  await page.evaluate(props => { window.fixture = props; }, {
    snapshot, actorId: 41, initialSelection: { ids: [], error: null }, ...options,
  });
  await page.addScriptTag({ path: join(compilerDir, "bundle.js") });
  await page.locator("#app > *").first().waitFor();
  return page;
}

async function capture(page, label) {
  const fullPage = !await page.getByRole("alertdialog").isVisible();
  await page.screenshot({ path: join(dir, label + ".png"), fullPage, animations: "disabled" });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.equal(overflow, 0, `Desborde horizontal en ${label}`);
}

const laptop = { width: 1366, height: 768 };
const mobile = { width: 375, height: 812 };
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const row = (page, id) => page.getByRole("checkbox", { name: new RegExp(`QA-100${id}`) });

async function verifyAmounts(scope, ...amounts) {
  const text = (await scope.innerText()).replace(/\s/g, "");
  for (const amount of amounts) assert.ok(text.includes("$" + amount), `Falta el importe ${amount} en ${text}`);
}

async function verifyBreakdown(page, collections, profitChange) {
  await page.getByText(/^Desglose del fondo/).click();
  const capital = page.locator("section").filter({ has: page.getByRole("heading", { name: "Capital recuperado" }) });
  const revenue = page.locator("section").filter({ has: page.getByRole("heading", { name: "Recaudo acumulado" }) });
  await verifyAmounts(capital, "500.000.000,00", "20.000.000,00", "520.000.000,00");
  await verifyAmounts(revenue, "1.100.000.000,00", collections);
  const change = revenue.locator("dl > div").filter({ hasText: "Variación de la ganancia estimada" });
  await verifyAmounts(change, profitChange);
}

async function scenario(viewport) {
  const page = await mount(viewport);
  const app = page.locator("#app");
  const dialog = page.getByRole("alertdialog");
  const simulate = button(page, "Simular ejecución");
  const confirm = button(dialog, "Confirmar simulación");
  const payment = button(dialog, "Confirmar pago simulado");
  const amount = dialog.getByLabel(/Valor del pago/);
  const tab = name => page.getByRole("tab", { name }).click();
  const captureStep = step => capture(page, `${viewport.width}-${step}`);

  await captureStep("inicio");
  assert.ok(await simulate.isDisabled());
  assert.ok(await row(page, 3).isDisabled());
  await page.getByLabel("Filtrar créditos").selectOption("review");
  assert.equal(await page.getByRole("checkbox").count(), 1);
  assert.ok(await button(page, "Seleccionar elegibles").isDisabled());
  await page.getByLabel("Filtrar créditos").selectOption("all");
  await row(page, 1).check();
  await simulate.click();
  await verifyAmounts(dialog, "10.000.000", "381.234.567,89");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await row(page, 1).uncheck();
  await button(page, "Seleccionar elegibles").click();
  assert.equal(await page.getByRole("checkbox", { checked: true }).count(), 2);
  await simulate.click();
  assert.ok(await confirm.isDisabled());
  await verifyAmounts(dialog, "20.000.000", "1.000.000,50", "15.000.000", "300.000", "100.000",
    "16.400.000,50", "391.234.567,89", "371.234.567,89");
  await dialog.getByLabel(/Motivo de la simulación/).fill("Prueba sintética del lote");
  await captureStep("confirmacion");
  await confirm.click();
  await tab(/^Mora Fianza/i);
  await page.getByText(/En los aliados el cliente sigue figurando en mora mientras tenga deuda vencida/).waitFor();
  await verifyAmounts(app, "371.234.567,89", "221.234.567,89");
  await captureStep("cobertura");
  const pay = button(page, "Simular pago");
  assert.equal(await pay.count(), 2);
  await pay.first().click();
  for (const input of ["0", "-123", "10.000.000,01"]) {
    await amount.fill(input);
    assert.ok(await payment.isDisabled(), `Se admite un pago inválido ${input}`);
  }
  await amount.fill("1.234.567,89");
  const code = dialog.getByLabel(/Código de recibo de prueba/);
  await code.fill("ENS-01");
  await verifyAmounts(dialog, "372.469.135,78", "1.101.234.567,89", "8.765.432,11");
  await captureStep("abono");
  await payment.click();
  await verifyAmounts(app, "372.469.135,78", "8.765.432,11", "20.000.000");
  await verifyBreakdown(page, "1.101.234.567,89", "1.234.567,89");
  await captureStep("desglose");
  await page.getByText(/^Desglose del fondo/).click();
  await pay.first().click();
  await button(dialog, "Usar saldo total").click();
  await code.fill("ens-01");
  await dialog.getByText(/recibo ya se usó/).waitFor();
  assert.ok(await payment.isDisabled());
  await code.fill("ENS-02");
  await payment.click();
  await tab(/^Recuperado Fianza/i);
  await verifyAmounts(app, "381.234.567,89");
  await page.getByText(/^#1 · Ejecución/).click();
  await page.getByText("Motivo · Prueba sintética del lote").waitFor();
  assert.equal(await pay.count(), 0);
  await captureStep("recuperado");
  await tab(/^Mora ordinaria/i);
  assert.equal(await row(page, 1).count(), 0);
  assert.ok(await simulate.isDisabled());
  await button(page, "Reiniciar").click();
  await button(dialog, "Reiniciar simulación").click();
  await verifyAmounts(app, "391.234.567,89", "241.234.567,89");
  assert.equal(await page.getByRole("checkbox", { checked: true }).count(), 0);
  await page.close();
  console.log("OK selección, cobertura, abonos, recuperación y reinicio a", viewport.width);
}

async function invalidSelection() {
  const page = await mount(laptop, {
    initialSelection: { ids: [1], error: null },
    snapshot: { ...snapshot, documentedSurety: 500_000_000 },
  });
  assert.ok(await row(page, 1).isChecked());
  assert.ok(await button(page, "Simular ejecución").isDisabled());
  await page.getByText(/^Fondo insuficiente/).waitFor();
  await capture(page, "saldo-insuficiente");
  await page.close();

  const error = "La selección recibida no es válida.";
  const invalid = await mount(mobile, { initialSelection: { ids: [], error } });
  await invalid.getByText(error).waitFor();
  assert.ok(await button(invalid, "Simular ejecución").isDisabled());
  await invalid.close();
  const blocked = await mount(mobile, { initialSelection: { ids: [1, 3, 99], error: null } });
  await blocked.getByText(/^Lote bloqueado/).waitFor();
  assert.ok(await button(blocked, "Simular ejecución").isDisabled());
  await button(blocked, "Quitar bloqueados").click();
  assert.equal(await blocked.getByRole("checkbox", { checked: true }).count(), 1);
  assert.ok(await button(blocked, "Simular ejecución").isEnabled());
  await blocked.close();
  console.log("OK selección inicial, fondo insuficiente y selección inválida");
}

async function verifyReview() {
  const cut = {
    ...snapshot, documentedSurety: snapshot.documentedSurety + 123_456,
    fundReview: { paymentHold: 123_455, paymentCredits: 1, allyHold: 1, allyCredits: 1 },
    credits: [...snapshot.credits, { ...credit(4), openWarranty: true }],
  };
  const simulation = load("../lib/fianzas-simulation.ts");
  const { buildFianzaPreflight } = load("../lib/fianzas-preflight.ts", { "@/lib/fianzas-simulation": simulation });
  const page = await mount(mobile, { snapshot: cut });
  const dialog = page.getByRole("alertdialog");
  await page.getByText(/^Conciliación del fondo/).click();
  const external = page.getByLabel(/Saldo del soporte externo/);
  await external.fill("391.234.567,88");
  await page.getByText(/inferior a la base/).waitFor();
  await external.fill("391.234.567,89");
  await page.getByText(/coinciden al centavo/).waitFor();
  await page.getByText(/Ejecución real bloqueada/).waitFor();
  await capture(page, "375-conciliacion");
  await page.getByLabel("Filtrar créditos").selectOption("warranty");
  assert.equal(await page.getByRole("checkbox").count(), 1);
  assert.ok(await row(page, 4).isDisabled());
  await page.getByLabel("Filtrar créditos").selectOption("all");
  await button(page, "Seleccionar elegibles").click();
  assert.equal(await page.getByRole("checkbox", { checked: true }).count(), 2);

  const fresh = buildFianzaPreflight({ ...cut, asOf: "2026-12-20T16:00:01.000Z" }, [1, 2]);
  for (const mode of ["mismatch", "unavailable", "success"]) {
    const response = structuredClone(fresh);
    if (mode === "mismatch") response.projection.credits[0].components.capital -= 1;
    await page.evaluate(({ response, mode }) => {
      window.requests = [];
      window.fetch = async (url, options) => {
        window.requests.push([url, options.method, JSON.parse(options.body)]);
        return Response.json(response, { status: mode === "unavailable" ? 503 : 200 });
      };
    }, { response, mode });
    await button(page, "Simular ejecución").click();
    await dialog.getByLabel("Motivo de la simulación").fill("Caso de control");
    await button(dialog, "Confirmar simulación").click();
    assert.deepEqual(await page.evaluate(() => window.requests), [["/api/fianzas/prevalidar", "POST", { ids: [2, 1] }]]);
    if (mode !== "success") {
      await dialog.getByRole("alert").waitFor();
      assert.ok(await button(dialog, "Confirmar simulación").isDisabled());
      await button(dialog, "Volver").click();
      assert.equal(await button(page, "Descargar historial JSON").count(), 0);
    }
  }
  const download = page.waitForEvent("download");
  await button(page, "Descargar historial JSON").click();
  const file = await download;
  const report = JSON.parse(readFileSync(await file.path(), "utf8"));
  assert.equal(report.mode, "SIMULACION");
  assert.equal(report.realExecutionAllowed, false);
  assert.equal(report.history.length, 1);
  assert.equal(report.history[0].actorId, 41);
  assert.equal(report.history[0].verifiedAt, fresh.asOf);
  assert.equal(report.history[0].before.fund, snapshot.documentedSurety);
  assert.equal(report.history[0].after.fund, snapshot.documentedSurety - 2_000_000_000);
  assert.deepEqual(report.credits.map(c => c.id), [1, 2]);
  await page.close();
  console.log("OK retenciones, garantías, nueva consulta, rechazo de cortes distintos e informe de simulación");
}

// Reproduce el ejemplo financiero con 10 créditos sintéticos de $2 millones.
function historicalFixture(credits) {
  const rows = credits.map(c => ({
    id: c.id, collected: 0, documented: 0, estimated: 0, estimate: "none", hold: "none",
    signed: true, digital: false, invalid: false, test: false, deviceLocked: c.id !== 2, theftLocked: false, warranty: c.openWarranty,
    allyBefore: 0, allyAfter: 0, countBefore: 0, countAfter: 0, payments: [], rounding: null,
  }));
  function add(id, amount, documented, other = {}) {
    const allyPending = other.hold === "ally";
    const day = other.countBefore ? "2026-08-31" : "2026-09-01";
    rows.push({ ...rows[0], id, collected: amount, documented,
      payments: [{ id: id + 30, amount, day, reconciled: true, allyPending }], ...other });
  }
  add(21, 10_000_000, 3_500_000);
  add(22, 200_000_000, 50_000_000, { hold: "payment", digital: true, signed: false });
  add(23, 300_000_000, 100_000_000, { hold: "ally", allyBefore: 300_000_000, countBefore: 1 });
  add(24, 300_000_000, 100_000_000, { hold: "ally", allyAfter: 300_000_000, countAfter: 1 });
  add(25, 60_000_000, 20_000_000, { hold: "support", signed: false });
  add(26, 5_000_000_000, 0, { estimated: 2_000_000_000, estimate: "noSchedule" });
  add(27, 3_000_000_000, 0, { estimated: 1_000_000_000, estimate: "revised" });
  add(28, 3_000_000_000, 0, { estimated: 1_000_000_000, estimate: "partial" });
  const left = snapshot.realCollections - rows.reduce((n, r) => n + r.collected, 0);
  const balance = snapshot.documentedSurety - 3_500_000;
  for (let i = 0; i < 400; i++) {
    add(30 + i, Math.floor(left / 400) + Number(i < left % 400),
      Math.floor(balance / 400) + Number(i < balance % 400));
  }
  rows.find(r => r.id === credits.find(c => !c.components).id).rounding =
    { capital: -1, surety: 2, insurance: 0, explained: true };
  return { ...snapshot, credits, documentedSurety: snapshot.documentedSurety + 270_000_000,
    fundReview: { paymentHold: 50_000_000, paymentCredits: 1, allyHold: 200_000_000, allyCredits: 2 },
    historical: { rows, excluded: [{ id: 701, paymentId: 805, amount: 14_500_000 }] } };
}

async function reportJSON(page, name) {
  const [file] = await Promise.all([page.waitForEvent("download"), button(page, name).click()]);
  const result = JSON.parse(readFileSync(await file.path(), "utf8"));
  assert.equal(result.certified, false);
  assert.equal(result.executable, false);
  assert.equal(result.authorizedAmount, 0);
  return result;
}

async function historicalWorkflow(viewport) {
  const page = await mount(viewport, { snapshot: historicalFixture(snapshot.credits) });
  const captureStep = name => capture(page, viewport.width + "-" + name);
  const go = name => button(page, name).click();
  await page.evaluate(() => { window.fetch = () => { throw Error("Acceso de red"); }; });
  await page.getByText(/^Control del corte/).click();
  const control = await reportJSON(page, "Descargar control JSON");
  assert.deepEqual(control.ordinaryLock.ids, [1]);
  assert.deepEqual(control.verifyDevice.ids, [2]);
  assert.equal(control.all.quote.fundAfter, 37_123_456_789);
  await captureStep("control");
  await page.getByLabel("Filtrar créditos").selectOption("device");
  await go("Seleccionar elegibles");
  assert.ok(await row(page, 2).isChecked());
  await go("Limpiar");
  await page.getByLabel("Filtrar créditos").selectOption("locked");
  assert.equal(await page.getByRole("checkbox").count(), 1);
  assert.ok(await row(page, 1).isEnabled());
  await page.getByLabel("Filtrar créditos").selectOption("all");
  await go("Conciliación histórica");
  await captureStep("historico");
  const filter = page.getByLabel("Filtrar conciliación histórica");
  await filter.selectOption("support");
  await button(page, "Ver crédito 25").click();
  const panel = page.getByRole("dialog");
  await panel.getByText(/Verifica el contrato/).waitFor();
  await page.keyboard.press("Escape");
  await filter.selectOption("rounding");
  await go("Ver crédito 3");
  await panel.getByText(/desaparece al redondear/).waitFor();
  await page.keyboard.press("Escape");
  await filter.selectOption("all");
  await go("Siguiente");
  await go("Anterior");
  await page.getByLabel("Buscar ID histórico").fill("21");
  await go("Comparar recibos");
  const input = panel.getByLabel("Recibos al corte");
  const receipt = "21;51;2026-09-01;REC-51;50000;10000;35000;5000;0";
  await panel.getByText("Plantilla para Excel", { exact: true }).click();
  const template = await panel.getByLabel("Plantilla de abonos pendientes").inputValue();
  assert.match(template, /\n21\t51\t2026-09-01\t100000,00\t/);
  const filled = template.split("\n")[0] + "\n" +
    ["21", "51", "2026-09-01", "100000,00", "REC-51", "50000", "10000", "35000", "5000", "0", "", ""].join("\t");
  await input.fill(filled.replace("100000,00", "100000,01"));
  await go("Comparar lote");
  await panel.getByText(/Fila 2/).waitFor();
  await input.fill(receipt + "\n" + receipt.replace("35000", "35000,01"));
  await go("Comparar lote");
  await panel.getByText(/Se descartó todo el lote/).waitFor();
  await input.fill(filled);
  await go("Comparar lote");
  await panel.getByText(/Abonos incorporados/).waitFor();
  await page.keyboard.press("Escape");
  await filter.selectOption("compared");
  await go("Ver crédito 21");
  await panel.getByText(/Los recibos coinciden/).waitFor();
  await captureStep("recibos");
  await page.keyboard.press("Escape");
  const report = await reportJSON(page, "Descargar conciliación JSON");
  assert.equal(report.evidence.length, 1);
  assert.equal(report.comparison[0].difference, 0);
  assert.equal(report.summary.base, snapshot.documentedSurety);
  assert.equal(report.summary.supportHold, 20_000_000);
  assert.equal(report.summary.excludedAmount, 14_500_000);
  await go("Certificación");
  const prepare = button(page, "Preparar revisión");
  const owner = page.getByLabel("Titularidad del fondo");
  await owner.selectOption("TERCEROS");
  await page.getByLabel("Fecha del soporte").fill("2026-12-20");
  const ext = page.getByLabel("Saldo según el soporte (COP)");
  await ext.fill("391.234.567,89");
  const refs = page.locator("[data-fianza-evidence]");
  assert.equal(await refs.count(), 7);
  for (const [i, field] of (await refs.all()).entries()) await field.fill("DOC-00" + i);
  assert.ok(await prepare.isDisabled());
  await owner.selectOption("PROPIO");
  await ext.fill("391.234.567,88");
  assert.ok(await prepare.isDisabled());
  await ext.fill("391.234.567,89");
  await prepare.click();
  await go("Simular aprobación");
  await go("Confirmar aprobación simulada");
  await page.getByText("Aprobación simulada registrada").waitFor();
  await captureStep("certificacion");
  const approved = await reportJSON(page, "Descargar revisión JSON");
  assert.equal(approved.status, "APROBACION_SIMULADA");
  assert.equal(approved.events.length, 2);
  await go("Reclamaciones");
  const claim = page.locator("#area-claims");
  for (const item of await claim.getByRole("checkbox").all()) await item.check();
  const motions = ["Simular radicación", "Simular respuesta", "Simular pago del garante", "Simular recobro"];
  for (const [i, motion] of motions.entries()) {
    await claim.getByLabel("Referencia de prueba").fill("FIC-" + i);
    if (i === 3) {
      assert.equal(await button(page, motion).isDisabled(), true);
      await claim.getByLabel("El garante acredita la titularidad del cobro").check();
    }
    await go(motion);
    await go("Confirmar ensayo");
  }
  await claim.getByText("Recobro completo", { exact: true }).first().waitFor();
  await captureStep("reclamacion");
  await go("Certificación");
  await page.getByText("Aprobación simulada registrada").waitFor();
  await go("Conciliación histórica");
  await go("Deshacer último lote");
  await go("Comparar recibos");
  await input.fill(receipt.replace("35000;5000", "35000,01;4999,99"));
  await go("Comparar lote");
  await page.keyboard.press("Escape");
  await go("Certificación");
  await page.getByText(/perdió vigencia/).waitFor();
  assert.ok(await prepare.isDisabled());
  const changed = await reportJSON(page, "Descargar revisión JSON");
  assert.equal(changed.status, "BORRADOR");
  assert.equal(changed.review.cut.unresolvedCredits, 1);
  await go("Conciliación histórica");
  await go("Deshacer último lote");
  await go("Certificación");
  await prepare.click();
  await refs.first().fill("DOC-090");
  await page.getByText(/perdió vigencia/).waitFor();
  await go("Simulador");
  await verifyAmounts(page.locator("#area-simulation"), "391.234.567,89", "241.234.567,89");
  await go("Reiniciar");
  await go("Reiniciar simulación");
  await go("Certificación");
  assert.equal(await refs.first().inputValue(), "");
  await go("Conciliación histórica");
  assert.equal((await reportJSON(page, "Descargar conciliación JSON")).evidence.length, 0);
  await go("Reclamaciones");
  assert.ok(await button(page, "Simular radicación").isDisabled());
  // A setContent() page has an opaque origin. The file-based demo below
  // separately checks both web storage areas after a reload.
  assert.deepEqual(await page.context().storageState({ indexedDB: true }), { cookies: [], origins: [] });
  await page.close();
  console.log("OK conciliación, aprobación simulada, reclamación independiente y descarte a", viewport.width);
}

async function localDemo() {
  const credits = Array.from({ length: 10 }, (_, i) => ({
    ...credit(i + 1), overdue: 27_000_000, reportedCapital: 200_000_000, balance: 364_000_005,
    components: {
      capital: 200_000_000, interest: 10_000_005, surety: 150_000_000,
      insurance: 3_000_000, other: 1_000_000,
    },
  }));
  credits.push({ ...snapshot.credits[2], id: 11, number: "QA-1011", clientKey: 11,
    reportedCapital: 21_923_456_789, balance: 29_759_456_784 });
  credits.push({ ...credits[0], id: 12, number: "QA-1012", clientKey: 12, openWarranty: true });
  const fixture = { snapshot: historicalFixture(credits),
    actorId: 41, initialSelection: { ids: [], error: null } };
  const bundle = readFileSync(join(compilerDir, "bundle.js"), "utf8").replace(/^\/\/# sourceMappingURL=.*$/gm, "");
  const file = join(dir, "demo.html");
  const html = `<!doctype html>
    <html lang="es"><head><meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <title>Ejecución de fianzas · Prueba local de FINSER PAY</title>
    <style>${css}
      #app a[href="/dashboard/cartera"] { display: none; }
      body > header { padding: 12px 16px; color: var(--fp-graphite); background: var(--fp-lime-soft);
        text-align: center; font-size: .9rem; }
    </style></head>
    <body><header><strong>Prueba local con datos ficticios.</strong>
      Selecciona los 10 créditos elegibles para simular $20.000.000 o revisa el abono #51 del crédito 21.</header>
    <div id="app"></div><script>window.fixture=${JSON.stringify(fixture)};
    ${bundle.replaceAll("</script", "<\\/script")}
    </script></body></html>`;
  writeFileSync(file, html);
  const page = await offlinePage(laptop);
  await page.goto(pathToFileURL(file).href);
  await button(page, "Seleccionar elegibles").click();
  assert.equal(await page.getByRole("checkbox", { checked: true }).count(), 10);
  await capture(page, "demo-lote");
  await button(page, "Simular ejecución").click();
  await page.getByLabel(/Motivo de la simulación/).fill("Prueba de diez créditos");
  await button(page, "Confirmar simulación").click();
  await verifyBreakdown(page, "1.100.000.000,00", "0,00");
  await verifyAmounts(page.locator("#app"), "371.234.567,89", "520.000.000,00", "221.234.567,89");
  await capture(page, "demo-cobertura");
  await page.reload();
  await page.getByText("0 créditos seleccionados", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
  await page.close();
  console.log("OK ejemplo de 10 créditos y descarte al recargar", file);
}

try {
  for (const viewport of [laptop, mobile]) await scenario(viewport);
  await invalidSelection();
  await verifyReview();
  await localDemo();
  for (const viewport of [laptop, mobile]) await historicalWorkflow(viewport);
} finally {
  await browser.close();
  assert.deepEqual(failures, []);
}
