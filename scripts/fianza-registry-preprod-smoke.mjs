import assert from "node:assert/strict";
import { chromium } from "playwright";

export async function runClaimsPreprodSmoke({ origin, fixture, restartServer }) {
  const path = "/api/fianza-reclamaciones";
  const execute = "/api/fianzas/ejecutar";
  const browser = await chromium.launch({ channel: "chrome", args: ["--disable-background-networking"] });
  const expected = fixture.expected;
  const financial = async () => ({
    credits: (await fixture.query(`SELECT id, estado, "montoCredito", "saldoBaseFinanciado",
      "bloqueoMora", "pazYSalvoEmitidoAt" FROM "Credito" ORDER BY id`)).rows,
    collections: (await fixture.query('SELECT count(*)::int AS n, coalesce(sum(valor::numeric),0)::text AS total FROM "CreditoAbono"')).rows,
    cash: (await fixture.query('SELECT count(*)::int AS n FROM "CajaMovimiento"')).rows,
  });
  const before = await financial();
  const checks = [];
  async function check(name, operation) {
    await operation();
    checks.push(name);
    console.log("Preproducción OK · " + name);
  }
  function request(context, suffix, data, key) {
    return context.request.post(origin + suffix, { data, headers: { origin, ...(key ? { "Idempotency-Key": key } : {}) },
      maxRedirects: 0 });
  }
  async function login(context, user) {
    return request(context, "/api/login", fixture.users[user]);
  }
  async function registry(context) {
    const response = await context.request.get(origin + path, { maxRedirects: 0 });
    if (response.status() !== 200) {
      const denied = await response.json().catch(() => ({}));
      const cookieNames = (await context.cookies()).map(cookie => cookie.name);
      throw new Error("Consulta administrativa " + response.status() + " · " +
        (typeof denied.error === "string" ? denied.error.slice(0, 160) : "sin detalle") +
        " · cookies de ensayo " + cookieNames.join(", "));
    }
    assert.match(response.headers()["cache-control"], /no-store/);
    return response.json();
  }
  async function createContext(viewport) {
    const context = await browser.newContext({ viewport, locale: "es-CO", serviceWorkers: "block" });
    await context.route("**/*", route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.abort());
    return context;
  }
  try {
    await check("sin sesión no se observa ni modifica el lote", async () => {
      const context = await createContext();
      try {
        assert.ok([401, 403].includes((await context.request.get(origin + path, { maxRedirects: 0 })).status()));
        assert.ok([401, 403].includes((await request(context, path, {}, "preprod-anonymous-001")).status()));
      } finally { await context.close(); }
    });
    await check("sesiones de aliado, vendedor, analista y cuentas inactivas quedan fuera del registro", async () => {
      for (const user of ["aliado", "vendedor", "analista", "inactivo", "sede_inactiva"]) {
        const context = await createContext();
        try {
          await login(context, user);
          const response = await context.request.get(origin + path, { maxRedirects: 0 });
          assert.ok([401, 403].includes(response.status()), "Acceso indebido en perfil de ensayo");
          assert.ok([401, 403].includes((await request(context, path, {}, "preprod-other-role-01")).status()));
        } finally { await context.close(); }
      }
    });
    const context = await createContext({ width: 1366, height: 900 });
    try {
      await check("autenticación nominal de administrador central y consulta del historial importado", async () => {
        const response = await login(context, "central");
        assert.ok(response.ok(), "El inicio de sesión central de ensayo falló con " + response.status());
        const state = await registry(context);
        assert.deepEqual(state, expected.state);
      });
      await check("ejecución de fianza bloqueada aunque la sesión sea administrativa", async () => {
        const response = await request(context, execute, { execute: true, confirmed: true, certified: true, ids: [21] });
        assert.equal(response.status(), 423);
        assert.equal((await response.json()).code, "FIANZAS_BLOQUEADAS");
      });
      const page = await context.newPage();
      page.setDefaultTimeout(45_000);
      const errors = [];
      page.on("pageerror", error => errors.push(error.name));
      await check("Cartera abre el registro persistente con su corte, identidad y exclusión", async () => {
        await page.goto(origin + "/dashboard/cartera", { waitUntil: "domcontentloaded" });
        const link = page.locator('a[href="/dashboard/cartera/reclamaciones"]').first();
        await link.waitFor({ state: "visible" });
        await link.click();
        await page.getByRole("heading", { name: "Reclamaciones de fianza", exact: true }).waitFor();
        await page.getByRole("heading", { name: "2 créditos incluidos" }).waitFor();
        await page.getByText(/3 de 3 vinculados/).waitFor();
        await page.getByRole("combobox", { name: "Estado", exact: true }).selectOption("EXCLUIDO");
        assert.equal(await page.locator("tbody tr").count(), 1);
        assert.ok(await page.getByRole("checkbox", { name: "Seleccionar crédito " + expected.excluded }).isDisabled());
        await page.getByRole("combobox", { name: "Estado", exact: true }).selectOption("included");
      });
      const credit = expected.seed.lines[0].credit;
      const day = "2025-12-02";
      async function register(action, ref, amount) {
        await page.getByRole("checkbox", { name: "Seleccionar crédito " + credit, exact: true }).check();
        await page.getByRole("button", { name: action, exact: true }).click();
        const dialog = page.getByRole("alertdialog");
        await dialog.getByLabel("Referencia").fill(ref);
        await dialog.getByLabel("Fecha").fill(day);
        await dialog.getByLabel("Soporte").fill("Documento ficticio del ensayo");
        await dialog.getByLabel("Monto del crédito " + credit).fill(amount);
        await dialog.getByRole("button", { name: "Guardar registro" }).click();
        await dialog.waitFor({ state: "hidden" });
        await page.getByText("Registro guardado en el historial.").waitFor();
      }
      await check("radicación, respuesta y dos giros administrativos mediante los formularios del módulo", async () => {
        await register("Registrar radicación", "RAD-PREPROD", "350,00");
        let state = await registry(context);
        assert.equal(state.batch.lines[0].status, "RADICADO");
        await register("Registrar respuesta", "RESP-PREPROD", "300,00");
        await register("Registrar pago del garante", "GIRO-PREPROD-01", "100,00");
        state = await registry(context);
        assert.equal(state.batch.lines[0].status, "PAGO_PARCIAL");
        await register("Registrar pago del garante", "GIRO-PREPROD-02", "200,00");
        state = await registry(context);
        assert.equal(state.batch.lines[0].status, "PAGO_CONFIRMADO");
        assert.equal(state.batch.lines[0].payment.amount, 30_000);
        assert.equal(state.version, expected.state.version + 4);
      });
      await check("origen, clave de operación, concurrencia y reintento idempotente HTTP", async () => {
        const state = await registry(context);
        const second = expected.seed.lines[1].credit;
        const command = { kind: "file", expectedVersion: state.version, creditIds: [second], reference: "RAD-02-A",
          date: day, support: "Ensayo de concurrencia", amounts: { [second]: 50_000 } };
        assert.equal((await request(context, path, command)).status(), 400);
        assert.equal((await context.request.post(origin + path, { data: command, headers: {
          origin: "http://otro.invalid", "Idempotency-Key": "operation-foreign-001",
        }, maxRedirects: 0 })).status(), 403);
        const attempts = [
          { command, key: "preprod-concurrent-001" },
          { command: { ...command, reference: "RAD-02-B" }, key: "preprod-concurrent-002" },
        ];
        const responses = await Promise.all(attempts.map(a => request(context, path, a.command, a.key)));
        assert.deepEqual(responses.map(r => r.status()).sort(), [200, 409]);
        const index = responses.findIndex(r => r.ok());
        const winner = attempts[index];
        const stored = await registry(context);
        assert.equal(stored.version, state.version + 1);
        const retried = await request(context, path, winner.command, winner.key);
        assert.equal(retried.status(), 200);
        assert.deepEqual(await retried.json(), stored);
        assert.equal((await request(context, path, { ...winner.command, reference: "INCOMPATIBLE" }, winner.key)).status(), 409);
      });
      await check("vista móvil sin desbordamiento y exclusión conservada al recargar", async () => {
        await page.setViewportSize({ width: 375, height: 820 });
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.getByRole("heading", { name: "2 créditos incluidos" }).waitFor();
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 375);
        await page.getByRole("combobox", { name: "Estado", exact: true }).selectOption("EXCLUIDO");
        assert.equal(await page.locator("tbody tr").count(), 1);
        assert.ok(await page.getByRole("checkbox", { name: "Seleccionar crédito " + expected.excluded }).isDisabled());
        assert.deepEqual(errors, []);
      });
      await check("historial persistente tras reiniciar el proceso compilado", async () => {
        const prior = await registry(context);
        await restartServer();
        assert.deepEqual(await registry(context), prior);
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.getByRole("heading", { name: "Reclamaciones de fianza" }).waitFor();
      });
      await check("giro administrativo preserva los créditos, recaudos, caja y el estado excluido", async () => {
        const state = await registry(context);
        assert.equal(state.batch.lines[0].status, "PAGO_CONFIRMADO");
        assert.equal(state.batch.lines[1].status, "RADICADO");
        assert.equal(state.batch.lines[2].status, "EXCLUIDO");
        assert.deepEqual(await financial(), before);
        const journals = (await fixture.query("SELECT count(*)::int AS n FROM fianza_claim_event")).rows[0].n;
        assert.equal(journals, state.history.length);
        assert.equal((await fixture.query("SELECT count(*)::int AS n FROM fianza_claim_portfolio_cross")).rows[0].n, 1);
        assert.equal((await request(context, execute, { execute: true })).status(), 423);
      });
    } finally { await context.close(); }
    return checks;
  } finally { await browser.close(); }
}
