import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { POST } from "../app/api/fianzas/ejecutar/route.ts";

test("la ejecución permanece bloqueada incluso ante intentos de aportar un supuesto certificado", async () => {
  const request = new Request("https://finserpay.test/api/fianzas/ejecutar?confirmar=true", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ ids: [1], certified: true, balance: 1000000, admin: true, force: true }),
  });
  const response = await POST(request);
  assert.equal(request.bodyUsed, false);
  assert.equal(response.status, 423);
  assert.match(response.headers.get("cache-control"), /no-store/);
  assert.equal((await response.json()).code, "FIANZAS_BLOQUEADAS");
});

test("no hay ruta de cobro real, acceso al motor de pagos ni interruptor de ejecución", () => {
  const api = new URL("../app/api/fianzas/", import.meta.url);
  assert.deepEqual(readdirSync(api).sort(), ["ejecutar", "prevalidar"]);
  const route = readFileSync(new URL("ejecutar/route.ts", api), "utf8");
  assert.doesNotMatch(route, /import\b|process\.env|fetch\(|prisma|\$transaction/);
  const root = new URL("../app/(simulacion)/dashboard/fianzas/", import.meta.url);
  for (const f of readdirSync(root).filter(name => name.endsWith(".tsx"))) {
    const source = readFileSync(new URL(f, root), "utf8");
    assert.doesNotMatch(source, /use server|localStorage|sessionStorage|api\/fianzas\/ejecutar|api\/abonos|api\/dashboard\/cartera\/bloqueo/);
    if (f !== "fianza-workspace.tsx") assert.doesNotMatch(source, /\bfetch\(|XMLHttpRequest|sendBeacon|indexedDB/);
  }
  for (const part of ["certification", "historical", "evidence", "claims", "simulation", "control", "receipt-batch", "preflight"]) {
    const source = readFileSync(new URL("../lib/fianzas-" + part + ".ts", import.meta.url), "utf8");
    assert.doesNotMatch(source, /\bfetch\(|XMLHttpRequest|sendBeacon|indexedDB|localStorage|sessionStorage|prisma|process\.env/);
  }
});
