import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";

const storeReference = "wp_12345678-abcd-4321-abcd-123456789abc";
const storeEndpoint = "https://store.example.test/api/payments/wompi/events";
const routerEndpoint = "https://finser.example.test/api/wompi/webhook-router";
const eventSecret = "test_events_router-fixture-only";
const legacyEndpoint = "https://legacy.example.test/webhook";

function loadModule(path, dependencies, globals) {
  const source = readFileSync(new URL("../" + path, import.meta.url), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loaded = { exports: {} };
  runInNewContext(output, {
    module: loaded, exports: loaded.exports, URL, Request, Response, AbortSignal,
    ...globals,
    require(name) {
      assert.ok(Object.hasOwn(dependencies, name), "Unexpected dependency: " + name);
      return dependencies[name];
    },
  }, { filename: path });
  return loaded.exports;
}

function fixture({ env = {}, resultStatus = 200, fetchError = false,
  direct = false, apiTransaction, processResult, failWrite = false, temporaryFailures = 0 } = {}) {
  const calls = [], logs = [], timeouts = [], payments = [], updates = [], lookups = [];
  const globals = {
    process: { env: { WOMPI_EVENTS_SECRET: eventSecret, ...env } },
    Error, console: { error: (...args) => logs.push(args), warn: (...args) => logs.push(args) },
    AbortSignal: { timeout: milliseconds => { timeouts.push(milliseconds); return AbortSignal.timeout(milliseconds); } },
  };
  const wompi = loadModule("lib/wompi.ts", { "node:crypto": crypto }, globals);
  const handler = loadModule("lib/wompi-webhook.ts", {
    "@/lib/wompi": { ...wompi, fetchWompiTransaction: async (id, { signal }) => {
      lookups.push({ id, signal });
      if (lookups.length <= temporaryFailures) throw new TypeError("fetch failed");
      if (!apiTransaction) throw new Error("synthetic API outage");
      return apiTransaction;
    } },
    "@/lib/prisma": { default: { wompiPaymentIntent: { updateMany: async query => {
      if (failWrite) throw new Error("synthetic write error");
      updates.push(query);
    } } } },
    "@/lib/wompi-payment-processing": { processApprovedWompiPayment: async (...args) => {
      if (failWrite) throw new Error("synthetic write error");
      payments.push(args);
      return processResult || { applied: true, status: "APPROVED" };
    } },
  }, globals);
  const route = loadModule(direct ? "app/api/wompi/webhook/route.ts" : "app/api/wompi/webhook-router/route.ts", {
    "@/lib/wompi-webhook": handler,
  }, {
    ...globals,
    fetch: async (url, options) => {
      calls.push({ url, options });
      if (fetchError) throw Object.assign(new Error("Synthetic network failure"), {
        name: fetchError === "timeout" ? "TimeoutError" : "Error",
      });
      return new Response(null, { status: resultStatus });
    },
  });
  return { calls, logs, payments, updates, lookups, timeouts, post: (bodyText, checksum) => route.POST(new Request(routerEndpoint, {
    method: "POST", body: bodyText,
    headers: { "Content-Type": "application/json", ...(checksum ? { "X-Event-Checksum": checksum } : {}) },
  })) };
}

function event(reference, status = "APPROVED", signReference = true) {
  const payload = {
    event: "transaction.updated", environment: "test", timestamp: 1_800_000_000,
    data: { transaction: { id: "fixture-tx-1", reference, status, amount_in_cents: 10000, currency: "COP" } },
    signature: { properties: ["transaction.id", "transaction.status", "transaction.amount_in_cents", "transaction.reference"] },
  };
  if (!signReference) payload.signature.properties.pop();
  payload.signature.checksum = createHash("sha256")
    .update("fixture-tx-1" + status + "10000" + (signReference ? reference : "") + payload.timestamp + eventSecret).digest("hex");
  return { payload, checksum: payload.signature.checksum, body: JSON.stringify(payload, null, 2) };
}

test("las dos entradas rechazan cabeceras contradictorias y eventos de otro ambiente", async () => {
  for (const direct of [true, false]) {
    const f = fixture({ direct });
    const input = event("FP-001");
    assert.equal((await f.post(input.body, "0".repeat(64))).status, 401);
    assert.equal((await f.post(JSON.stringify({ ...input.payload, environment: "prod" }))).status, 401);
    assert.equal(f.calls.length + f.payments.length + f.lookups.length + f.updates.length, 0);
    assert.equal((await f.post(input.body, input.checksum.toUpperCase())).status, 200);
    assert.equal(f.payments.length, 1);
  }
});

test("un fallo de red en la consulta por ID se recupera sin repetir el pago ni ampliar el plazo", async () => {
  const input = event("FP-001", "APPROVED", false);
  const f = fixture({ apiTransaction: input.payload.data.transaction, temporaryFailures: 1 });
  assert.equal((await f.post(input.body)).status, 200);
  assert.equal(f.lookups.length, 2);
  assert.equal(f.lookups[0].signal, f.lookups[1].signal);
  assert.deepEqual(f.timeouts, [4000]);
  assert.equal(f.payments.length, 1);
  assert.equal(f.calls.length + f.updates.length, 0);
});

test("si Wompi no responde se solicita reintento sin reenviar datos ni acusar recibo", async () => {
  const f = fixture({ temporaryFailures: 2, env: { WOMPI_CONECTAMOS_WEBHOOK_URL: storeEndpoint } });
  assert.equal((await f.post(event(storeReference, "APPROVED", false).body)).status, 503);
  assert.equal(f.lookups.length, 2);
  assert.equal(f.calls.length + f.payments.length + f.updates.length, 0);
  assert.doesNotMatch(JSON.stringify(f.logs), /fixture-tx|wp_|example.test|fetch failed/);
});

test("un aviso PENDING atrasado permite aplicar solo la aprobación actual verificada para FINSER PAY", async () => {
  const input = event("FP-001", "PENDING", false);
  const approved = { ...input.payload.data.transaction, status: "APPROVED" };
  const f = fixture({ apiTransaction: approved });
  assert.equal((await f.post(input.body)).status, 200);
  assert.equal(f.payments.length, 1);
  assert.equal(f.payments[0][0].status, "APPROVED");
  assert.equal(f.payments[0][1].event, "transaction.status_check");
  assert.equal(f.updates.length + f.calls.length, 0);
  const store = event(storeReference, "PENDING", false);
  const other = fixture({ apiTransaction: { ...approved, reference: storeReference },
    env: { WOMPI_CONECTAMOS_WEBHOOK_URL: storeEndpoint } });
  assert.equal((await other.post(store.body)).status, 503);
  assert.equal(other.payments.length + other.calls.length, 0);
});

test("el router reconoce eventos sin destino sin reenviar, acreditar ni registrar datos de pago", async () => {
  for (const env of [{}, { WOMPI_LEGACY_WEBHOOK_URL: legacyEndpoint, WOMPI_CONECTAMOS_WEBHOOK_URL: storeEndpoint }]) {
    const f = fixture({ env });
    for (const status of ["APPROVED", "DECLINED", "PENDING", "APPROVED"]) {
      const input = event("LEGACY-TEST-123", status);
      const response = await f.post(input.body);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { ok: true, target: "unrouted" });
    }
    assert.equal(f.calls.length + f.payments.length + f.updates.length + f.lookups.length, 0);
    assert.equal(f.logs.length, 4);
    const transactionHash = createHash("sha256").update("fixture-tx-1").digest("hex");
    for (const [message, data] of f.logs) {
      assert.equal(message, "[wompi] Referencia sin destino");
      assert.deepEqual({ ...data }, { transactionHash });
    }
  }
});

test("store UUID references go only to CONECTAMOS with the original signed payload and checksum", async () => {
  const f = fixture({ env: { WOMPI_CONECTAMOS_WEBHOOK_URL: storeEndpoint, WOMPI_LEGACY_WEBHOOK_URL: legacyEndpoint } });
  const input = event(storeReference), response = await f.post(input.body, input.checksum);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, target: "conectamos" });
  assert.equal(f.calls.length, 1);
  const call = f.calls[0];
  assert.equal(call.url, storeEndpoint);
  assert.equal(call.options.method, "POST");
  assert.equal(call.options.body, input.body);
  assert.equal(call.options.headers["Content-Type"], "application/json");
  assert.equal(call.options.headers["X-Event-Checksum"], input.checksum);
  assert.equal(call.options.redirect, "manual");
  assert.ok(call.options.signal instanceof AbortSignal);
  assert.deepEqual(f.timeouts, [15000], "Allow margin beyond the store's 10-second private provider lookup.");
});

test("missing or malformed store destinations fail for retry without reaching any collector", async () => {
  for (const value of [undefined, "", "not-a-url", "http://store.example.test/api/payments/wompi/events", "https://user:password@store.example.test/api/payments/wompi/events", `${storeEndpoint}?token=test`, `${storeEndpoint}#fragment`, "https://store.example.test/api/wompi/webhook"] ) {
    const f = fixture({ env: { ...(value === undefined ? {} : { WOMPI_CONECTAMOS_WEBHOOK_URL: value }), WOMPI_LEGACY_WEBHOOK_URL: legacyEndpoint } });
    const response = await f.post(event(storeReference).body);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { ok: false, target: "conectamos" });
    assert.equal(f.calls.length, 0);
  }
});

test("una referencia parecida a la de la tienda no se entrega a ningún comercio", async () => {
  for (const reference of ["wp_invoice_123", "wp_1234", `${storeReference}-extra`, `prefix-${storeReference}`, "fp-001"]) {
    const f = fixture({ env: { WOMPI_CONECTAMOS_WEBHOOK_URL: storeEndpoint, WOMPI_LEGACY_WEBHOOK_URL: legacyEndpoint } });
    const response = await f.post(event(reference).body);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, target: "unrouted" });
    assert.equal(f.calls.length + f.payments.length + f.updates.length, 0);
  }
});

test("invalid signatures are rejected before any destination is contacted", async () => {
  for (const reference of [storeReference, "FP-TEST-123", "LEGACY-TEST-123"]) {
    const f = fixture({ env: { WOMPI_CONECTAMOS_WEBHOOK_URL: storeEndpoint } });
    const input = event(reference);
    input.payload.data.transaction.amount_in_cents++;
    const response = await f.post(JSON.stringify(input.payload));
    assert.equal(response.status, 401);
    assert.equal(f.calls.length, 0);
  }
});

test("a failed or redirecting store receiver keeps the event retryable and is never sent to legacy", async () => {
  for (const resultStatus of [301, 302, 400, 401, 404, 409, 429, 500, 503]) {
    const f = fixture({ env: { WOMPI_CONECTAMOS_WEBHOOK_URL: storeEndpoint }, resultStatus });
    const response = await f.post(event(storeReference).body);
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), { ok: false, target: "conectamos" });
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].url, storeEndpoint);
  }
  const f = fixture({ env: { WOMPI_CONECTAMOS_WEBHOOK_URL: storeEndpoint }, fetchError: true });
  assert.equal((await f.post(event(storeReference).body)).status, 502);
  assert.equal(f.calls.length, 1);
});

test("ambas entradas procesan FP localmente, sin redirección al servidor ni espera de Trustonic", async () => {
  for (const direct of [false, true]) {
    const f = fixture({ direct, fetchError: true });
    const response = await f.post(event("FP-001").body);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), direct ? { ok: true } : { ok: true, target: "finserpay" });
    assert.equal(f.calls.length + f.lookups.length, 0);
    assert.equal(f.payments.length, 1);
    assert.equal(f.payments[0][2].deferUnlock, true);
    assert.equal(f.payments[0][0].reference, "FP-001");
  }
});

test("una referencia fuera de la firma se comprueba por ID antes de aplicar dinero", async () => {
  const input = event("FP-001", "APPROVED", false);
  const verified = input.payload.data.transaction;
  for (const [apiTransaction, expected] of [
    [undefined, 503], [{ ...verified, reference: "FP-OTHER" }, 409],
    [{ ...verified, id: "other" }, 409], [{ ...verified, status: "PENDING" }, 503],
    [{ ...verified, amount_in_cents: 500 }, 409], [{ ...verified, currency: "USD" }, 409],
    [verified, 200],
  ]) {
    const f = fixture({ apiTransaction });
    assert.equal((await f.post(input.body)).status, expected);
    assert.deepEqual(f.timeouts, [4000]);
    assert.equal(f.lookups[0].id, verified.id);
    assert.equal(f.payments.length, Number(expected === 200));
    assert.equal(f.calls.length + f.updates.length, 0);
    if (expected === 200) assert.equal(f.payments[0][1].event, "transaction.status_check");
  }
});

test("no se confirma recepción ante errores de persistencia o abonos sin procesar", async () => {
  for (const status of ["APPROVED", "PENDING"]) {
    const f = fixture({ failWrite: true });
    assert.equal((await f.post(event("FP-001", status).body)).status, 500);
    assert.doesNotMatch(JSON.stringify(f.logs), /FP-001|synthetic write error/);
  }
  for (const [processResult, expected] of [
    [{ applied: false, status: "NOT_FOUND" }, 503],
    [{ applied: false, status: "PROCESSING_APPROVED" }, 503],
    [{ applied: false, alreadyProcessed: true, status: "APPROVED" }, 200],
    [{ applied: false, status: "APPROVED_REVIEW_REQUIRED" }, 200],
  ]) {
    const f = fixture({ processResult });
    assert.equal((await f.post(event("FP-001").body)).status, expected);
    assert.equal(f.calls.length, 0);
  }
});

test("los eventos tardíos no sobrescriben abonos, aprobaciones en curso ni otra transacción", async () => {
  const f = fixture();
  assert.equal((await f.post(event("FP-001", "DECLINED").body)).status, 200);
  const { where, data } = f.updates[0];
  assert.equal(where.processedAbonoId, null);
  assert.ok(where.status.notIn.includes("PROCESSING_APPROVED"));
  assert.ok(where.status.notIn.includes("APPROVED_REVIEW_REQUIRED"));
  assert.deepEqual(Array.from(where.OR, item => item.transactionId), [null, "fixture-tx-1"]);
  assert.equal(data.status, "DECLINED");
  assert.equal(f.payments.length + f.calls.length, 0);
});

test("un aviso pendiente sin medio de pago conserva la reserva del envío de Nequi", async () => {
  for (const direct of [true, false]) {
    const f = fixture({ direct });
    assert.equal((await f.post(event("FP-001", "PENDING").body)).status, 200);
    assert.equal(f.updates.length, 1);
    assert.equal(Object.hasOwn(f.updates[0].data, "paymentMethodType"), false);
  }
});

test("consulta pública y errores de conciliación omiten datos técnicos en respuesta y registro", async () => {
  const diagnostic = "FAKE_PRIVATE_DETAIL";
  const logs = [];
  const globals = {
    process: { env: { WOMPI_RECONCILE_TOKEN: "LOCAL" } },
    console: { error: (...args) => logs.push(args.map(String)) },
  };
  let fail = false;
  const dependencies = {
    "next/server": { NextResponse: Response },
    "@/lib/credit-factory": { sanitizeSearch: String, sanitizeText: String },
    "@/lib/wompi-reconciliation": {
      reconcileWompiIntentForClient: async () => {
        if (fail) throw new Error(diagnostic);
        return { status: "APPROVED", applied: true, intentId: 1, reason: diagnostic, reference: "FP-QA" };
      },
      reconcilePendingWompiPayments: async () => { throw new Error(diagnostic); },
    },
  };
  const client = loadModule("app/api/clientes/wompi-status/route.ts", dependencies, globals);
  const request = new Request("https://local.test/?documento=1111111&reference=FP-QA");
  assert.deepEqual(await (await client.GET(request)).json(),
    { ok: true, status: "APPROVED", applied: true, alreadyProcessed: false });
  fail = true;
  const internal = loadModule("app/api/wompi/reconcile-pending/route.ts", dependencies, globals);
  const unauthorized = await internal.POST(new Request("https://local.test/", { method: "POST" }));
  assert.equal(unauthorized.status, 401);
  const failed = await client.GET(request);
  const job = await internal.POST(new Request("https://local.test/", {
    method: "POST", headers: { authorization: "Bearer LOCAL" }, body: "{}",
  }));
  assert.equal(failed.status, 500);
  assert.equal(job.status, 500);
  assert.equal(logs.length, 2);
  assert.ok(!JSON.stringify([await failed.json(), await job.json(), logs]).includes(diagnostic));
});

test("un evento inválido nunca modifica pagos ni se reenvía", async () => {
  for (const direct of [false, true]) {
    const f = fixture({ direct });
    for (const body of ["{", "null", "{}", event("").body, event("FP-001").body.replace("10000", "10001")]) {
      assert.ok((await f.post(body)).status >= 400);
    }
    assert.equal(f.calls.length + f.payments.length + f.updates.length + f.lookups.length, 0);
  }
});

test("el webhook local sigue rechazando referencias ajenas sin procesarlas", async () => {
  const f = fixture({ direct: true });
  for (const reference of [storeReference, "LEGACY-123"]) {
    assert.equal((await f.post(event(reference).body)).status, 400);
  }
  assert.equal(f.calls.length + f.payments.length + f.updates.length, 0);
});

test("una referencia fuera de la firma se verifica antes de decidir su destino", async () => {
  for (const [reference, target] of [["FP-SYNTHETIC", "finserpay"], [storeReference, "conectamos"], ["LEGACY-123", "unrouted"]]) {
    const input = event(reference, "APPROVED", false);
    const transaction = input.payload.data.transaction;
    for (const [apiTransaction, expected] of [
      [undefined, 503], [{ ...transaction, reference: "OTHER" }, 409], [transaction, 200],
    ]) {
      const f = fixture({ env: { WOMPI_CONECTAMOS_WEBHOOK_URL: storeEndpoint, WOMPI_LEGACY_WEBHOOK_URL: legacyEndpoint }, apiTransaction });
      const result = await f.post(input.body);
      assert.equal(result.status, expected);
      assert.equal(f.lookups.length, 1);
      assert.equal(f.updates.length, 0);
      assert.equal(f.payments.length, Number(expected === 200 && target === "finserpay"));
      assert.equal(f.calls.length, Number(expected === 200 && target === "conectamos"));
      if (expected === 200) assert.deepEqual(await result.json(), { ok: true, target });
      if (f.calls.length) {
        assert.equal(f.calls[0].url, storeEndpoint);
        assert.equal(f.calls[0].options.body, input.body);
        assert.equal(f.calls[0].options.headers["X-Event-Checksum"], input.checksum);
      }
    }
  }
});

test("una referencia alterada no puede desviar ni descartar un pago de otro comercio", async () => {
  for (const [original, altered] of [
    ["FP-TEST", "LEGACY-123"], [storeReference, "LEGACY-123"],
    ["LEGACY-123", storeReference], ["LEGACY-123", "FP-TEST"],
  ]) {
    const apiTransaction = event(original, "APPROVED", false).payload.data.transaction;
    const f = fixture({ apiTransaction, env: { WOMPI_CONECTAMOS_WEBHOOK_URL: storeEndpoint } });
    assert.equal((await f.post(event(altered, "APPROVED", false).body)).status, 409);
    assert.equal(f.calls.length + f.payments.length + f.updates.length + f.logs.length, 0);
  }
});

test("un timeout de CONECTAMOS conserva el reintento únicamente para la tienda", async () => {
  const f = fixture({
    env: { WOMPI_CONECTAMOS_WEBHOOK_URL: storeEndpoint, WOMPI_LEGACY_WEBHOOK_URL: legacyEndpoint },
    fetchError: "timeout",
  });
  assert.equal((await f.post(event(storeReference).body)).status, 504);
  assert.deepEqual(f.calls.map(call => call.url), [storeEndpoint]);
  assert.equal(f.payments.length + f.updates.length, 0);
  assert.doesNotMatch(JSON.stringify(f.logs), /wp_|fixture-tx|example.test/);
});

test("provider retries forward the unchanged event again so the recipient can finish idempotently", async () => {
  const f = fixture({ env: { WOMPI_CONECTAMOS_WEBHOOK_URL: storeEndpoint } }), input = event(storeReference);
  for (let attempt = 0; attempt < 2; attempt++) assert.equal((await f.post(input.body)).status, 200);
  assert.equal(f.calls.length, 2);
  assert.ok(f.calls.every(call => call.url === storeEndpoint && call.options.body === input.body));
});
