import assert from "node:assert/strict";
import { mkdtemp, readFile, rmdir, unlink, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { chromium } from "playwright";
import { buildClaimsClient, startClaimViewer } from "../scripts/fianzas-reclamaciones-local.mjs";
import { createJiti } from "jiti";

const root = fileURLToPath(new URL("../", import.meta.url));
const fixture = await mkdtemp(join(root, "tmp-fianzas-reclamaciones-prueba-"));
const seed = {
  id: "LOTE-PRUEBA", source: "Datos ficticios", asOf: "2025-12-01",
  lines: [
    { row: 2, credit: "000000001", daysOverdue: 121, overdue: 25_000, balance: 45_000 },
    { row: 3, credit: "FC-123456-PRUEBA", daysOverdue: 137, overdue: 35_000, balance: 90_000 },
  ],
};
await writeFile(join(fixture, "seed.json"), JSON.stringify(seed));
const jiti = createJiti(import.meta.url, { fsCache: false });
const { registryFile } = await jiti.import("../lib/fianza-registry-file.ts");
const files = registryFile(fixture);
const initial = await files.initialize("responsable-local");
const assets = await buildClaimsClient();
const { server, url } = await startClaimViewer({ dataDir: fixture, actor: "responsable-local", port: 0, assets });
const api = url + "/api/fianza-reclamaciones";
const browser = await chromium.launch({ channel: "chrome" });
const errors = [];
try {
  const command = { kind: "file", expectedVersion: 0, creditIds: ["000000001"], reference: "RAD-01",
    date: "2025-12-01", support: "Soporte prueba", amounts: { "000000001": 20_000 } };
  const post = (body, origin = url) => fetch(api, {
    method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  assert.equal((await post(command, "http://otro.test")).status, 403);
  assert.equal((await post({ ...command, amounts: { "000000001": 45_001 } })).status, 400);
  assert.equal((await post({ ...command, support: "x".repeat(30_000) })).status, 413);
  assert.deepEqual(await files.read(), initial);

  const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, serviceWorkers: "block" });
  await context.route("**/*", route => {
    if (new URL(route.request().url()).origin === url) {
      if (route.request().method() === "POST") {
        const key = route.request().headers()["idempotency-key"];
        if (!key || !/^[A-Za-z0-9_-]{16,80}$/.test(key)) errors.push("Falta clave de idempotencia");
      }
      return route.continue();
    }
    errors.push("Solicitud a otra red");
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8500);
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(url + "/dashboard/cartera");
  await page.getByRole("link", { name: "Abrir reclamaciones" }).click();
  await page.getByRole("heading", { name: "Reclamaciones de fianza" }).waitFor();
  await page.getByRole("checkbox", { name: "Seleccionar todos los visibles" }).check();
  await page.getByText("2 seleccionados · 2 visibles").waitFor();
  await page.getByRole("button", { name: "Limpiar selección" }).click();
  const credit = page.getByRole("checkbox", { name: "Seleccionar crédito 000000001", exact: true });
  const dialog = page.getByRole("alertdialog");

  async function register(action, reference, amount) {
    await credit.check();
    await page.getByRole("button", { name: action, exact: true }).click();
    await dialog.getByLabel("Referencia").fill(reference);
    await dialog.getByLabel("Fecha").fill("2025-12-01");
    await dialog.getByLabel("Soporte").fill("Soporte de prueba");
    await dialog.getByLabel("Monto del crédito 000000001").fill(amount);
    await dialog.getByRole("button", { name: "Guardar registro" }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.getByText("Registro guardado en el historial.").waitFor();
  }

  await register("Registrar radicación", command.reference, "200,00");
  const filed = await files.read();
  assert.equal(filed.batch.lines[0].status, "RADICADO");
  assert.equal(filed.batch.lines[1].status, "PENDIENTE_RADICACION");
  assert.equal((await post(command)).status, 409);
  assert.deepEqual(await files.initialize("responsable-local"), filed);
  await page.reload();
  await page.getByRole("heading", { name: "Historial del lote" }).waitFor();
  await register("Registrar respuesta", "RESP-01", "180,00");
  await register("Registrar pago del garante", "GIRO-01", "60,00");
  await register("Registrar pago del garante", "GIRO-02", "120,00");
  const closed = await files.read();
  assert.equal(closed.version, 4);
  assert.equal(closed.batch.lines[0].status, "PAGO_CONFIRMADO");
  assert.equal(closed.batch.lines[0].payment.amount, 18_000);
  assert.equal(closed.batch.lines[0].overdue, seed.lines[0].overdue);
  assert.equal(closed.batch.lines[0].balance, seed.lines[0].balance);
  assert.equal(closed.batch.lines[1].status, "PENDIENTE_RADICACION");
  assert.deepEqual(closed, JSON.parse(await readFile(join(fixture, "registry.json"), "utf8")));

  const second = { ...command, expectedVersion: 4, creditIds: ["FC-123456-PRUEBA"],
    amounts: { "FC-123456-PRUEBA": 30_000 } };
  const replies = await Promise.all([post({ ...second, reference: "RAD-02" }), post({ ...second, reference: "RAD-03" })]);
  assert.deepEqual(replies.map(r => r.status).sort(), [200, 409]);
  assert.equal((await files.read()).version, 5);
  await page.setViewportSize({ width: 375, height: 820 });
  await page.reload();
  await page.getByRole("heading", { name: "Reclamaciones de fianza" }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 375);
  assert.deepEqual(errors, []);
  await context.close();
  console.log("Registro local verificado en escritorio y celular. Reapertura, etapas, origen y concurrencia comprobados.");
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
  for (const file of ["seed.json", "registry.json"]) await unlink(join(fixture, file));
  await rmdir(fixture);
}
