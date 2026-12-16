import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import * as crypto from "node:crypto";
import test from "node:test";
import ts from "typescript";

function load(path, dependencies, globals = {}) {
  const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const loadedModule = { exports: {} };
  runInNewContext(outputText, { module: loadedModule, exports: loadedModule.exports, Date, Number, Set, AbortSignal, URL,
    console: { error() {} }, require(name) { assert.ok(name in dependencies, `Unexpected dependency: ${name}`); return dependencies[name]; }, ...globals });
  return loadedModule.exports;
}

function harness({ count = 1, fetchError = false, missingId = false, ambiguous = false } = {}) {
  const intents = Array.from({ length: count }, (_, index) => ({ id: index + 1, processedAbonoId: index + 101,
    reference: `FP-DATE-RECOVERY-${index+1}`, transactionId: missingId ? null : `provider-${index+1}`, status: "APPROVED" }));
  const calls = { query: [], provider: [], repair: [], metadata: [], payments: [], unlocks: [] };
  const row = intent => ({ id: intent.transactionId || `provider-${intent.id}`, reference: intent.reference, status: "APPROVED", finalized_at: "2026-01-01T15:00:00Z" });
  const prisma = {
    async $queryRawUnsafe(sql, ...params) { calls.query.push({ sql, params }); return intents.slice(0, params[0]); },
    wompiPaymentIntent: {
      async update(args) { calls.metadata.push(args); return args; },
      async findMany(args) { return args.where.processedAbonoId === null ? [] : intents; },
    },
  };
  const api = load("lib/wompi-reconciliation.ts", {
    "@/lib/prisma": { default: prisma }, "@/lib/credit-abono-audit": { ensureCreditAbonoAuditColumns: async () => {} },
    "@/lib/credit-factory": { sanitizeText: value => String(value || "").trim() },
    "@/lib/wompi": {
      async fetchWompiTransaction(id, options) {
        calls.provider.push({ id, options }); if (fetchError) throw new Error("Provider unavailable");
        return row(intents.find(intent => intent.transactionId === id));
      },
      async fetchWompiTransactionsByReference(reference, options) {
        calls.provider.push({ reference, options }); if (fetchError) throw new Error("Provider unavailable");
        const intent = intents.find(item => item.reference === reference);
        return ambiguous ? [row(intent), { ...row(intent), id: "another-payment" }] : [row(intent)];
      },
    },
    "@/lib/wompi-payment-processing": {
      async repairProcessedWompiEffectivePaymentDate(id, transaction) { calls.repair.push({ id, transaction }); return true; },
      async repairRecentProcessedWompiEarlyPayoffs() { return {}; },
      async processApprovedWompiPayment(...args) { calls.payments.push(args); throw new Error("Recovery must not reprocess a payment"); },
      async repairProcessedWompiEarlyPayoffIntent(...args) { calls.unlocks.push(args); throw new Error("Date recovery must not run payoff or unlock repair"); },
    },
  });
  return { api, calls, intents };
}

test("la conciliación busca por referencia el segundo intento aprobado sin reabrir otros fallos", async () => {
  const failed = [
    { id: 1, reference: "FP-DECLINED", status: "DECLINED", transactionId: "first", processedAbonoId: null },
    { id: 2, reference: "FP-ERROR", status: "ERROR", transactionId: "other", processedAbonoId: null },
  ];
  const checks = [], applied = [], rotations = [];
  const api = load("lib/wompi-reconciliation.ts", {
    "@/lib/prisma": { default: {
      $queryRawUnsafe: async () => [],
      wompiPaymentIntent: {
        async findMany({ where, take, orderBy }) {
          if (where.processedAbonoId !== null || !where.status?.in) return [];
          assert.ok(where.status.in.includes("DECLINED"));
          assert.equal(take, 5);
          assert.equal(orderBy[0].updatedAt, "asc");
          assert.ok(where.createdAt.gte instanceof Date);
          return failed;
        },
        async updateMany({ where, data }) {
          assert.equal(where.processedAbonoId, null);
          assert.equal(where.transactionId, failed[where.id - 1].transactionId);
          assert.deepEqual(Object.keys(data), ["updatedAt"]);
          rotations.push(where.id);
          return { count: Number(where.id !== 1) };
        },
      },
    } },
    "@/lib/credit-abono-audit": { ensureCreditAbonoAuditColumns: async () => {} },
    "@/lib/credit-factory": { sanitizeText: value => String(value || "").trim() },
    "@/lib/wompi": {
      async fetchWompiTransactionsByReference(reference, { signal }) {
        checks.push(reference);
        assert.ok(signal instanceof AbortSignal);
        const intent = failed.find(item => item.reference === reference);
        const old = { id: intent.transactionId, reference, status: intent.status };
        return intent.id === 1
          ? [old, { reference, id: "second", status: "APPROVED" }]
          : [old, { reference: "FP-UNRELATED", id: "foreign", status: "APPROVED" }];
      },
    },
    "@/lib/wompi-payment-processing": {
      repairRecentProcessedWompiEarlyPayoffs: async () => ({}),
      async processApprovedWompiPayment(transaction) {
        applied.push(transaction.id);
        return { applied: true, status: "APPROVED" };
      },
    },
  });
  const report = await api.reconcilePendingWompiPayments();
  assert.deepEqual(checks, failed.map(item => item.reference));
  assert.deepEqual(applied, ["second"]);
  assert.deepEqual(rotations, [1, 2]);
  assert.equal(report.applied, 1);
  assert.equal(report.results[0].transactionId, "second");
  assert.equal(report.errors.length, 0);
});

test("la conciliación tardía devuelve la aprobación que ganó la carrera y no sobrescribe el abono", async () => {
  const pending = { id: 1, reference: "FP-CONCURRENCY", transactionId: "TX-TEST", processedAbonoId: null, status: "PENDING" };
  const current = { ...pending };
  let saves = 0;
  const api = load("lib/wompi-reconciliation.ts", {
    "@/lib/credit-abono-audit": {}, "@/lib/wompi-payment-processing": {},
    "@/lib/credit-factory": { sanitizeText: value => String(value || "").trim() },
    "@/lib/wompi": {
      async fetchWompiTransaction() {
        Object.assign(current, { status: "APPROVED", processedAbonoId: 101 });
        return { reference: pending.reference, id: pending.transactionId, status: "PENDING" };
      },
    },
    "@/lib/prisma": { default: { wompiPaymentIntent: {
      async updateMany({ where }) {
        saves++;
        assert.equal(where.processedAbonoId, null);
        assert.equal(where.status.equals, "PENDING");
        assert.ok(where.status.notIn.includes("PROCESSING_APPROVED"));
        assert.equal(where.transactionId, pending.transactionId);
        return { count: 0 };
      },
      async findUnique() { return current; },
    } } },
  });
  const result = await api.reconcileWompiIntent(pending);
  assert.equal(saves, 1);
  assert.equal(result.alreadyProcessed, true);
  assert.equal(result.abonoId, 101);
  assert.equal(result.status, "APPROVED");
});

test("recuperación de fecha toma como máximo cinco pendientes y solo repara metadata", async () => {
  const f = harness({ count: 8 });
  const result = await f.api.reconcileUnverifiedWompiPaymentDates(99);
  assert.equal(result.checked, 5); assert.equal(result.verified, 5); assert.equal(result.unresolved, 0);
  assert.equal(f.calls.provider.length, 5); assert.equal(f.calls.repair.length, 5);
  assert.equal(f.calls.metadata.length, 5); assert.equal(f.calls.payments.length, 0); assert.equal(f.calls.unlocks.length, 0);
  assert.ok(f.calls.provider.every(call => call.options.signal instanceof AbortSignal));
  assert.match(f.calls.query[0].sql, /fechaEfectivaPagoVerificada"=FALSE/);
  assert.match(f.calls.query[0].sql, /ORDER BY intent\."updatedAt",intent\.id/);
  assert.ok(f.calls.metadata.every(call => Object.keys(call.data).join() === "updatedAt"));
});

test("una caída temporal mantiene revisión y rota la fecha del último intento", async () => {
  const f = harness({ fetchError: true });
  const result = await f.api.reconcileUnverifiedWompiPaymentDates();
  assert.equal(result.verified, 0); assert.equal(result.unresolved, 1);
  assert.equal(f.calls.repair.length, 0); assert.equal(f.calls.metadata.length, 1);
  assert.equal(f.calls.payments.length, 0); assert.equal(f.calls.unlocks.length, 0);
});

test("sin ID solo se recupera con una única aprobación de la referencia exacta", async () => {
  const unique = harness({ missingId: true });
  assert.equal((await unique.api.reconcileUnverifiedWompiPaymentDates()).verified, 1);
  const ambiguous = harness({ missingId: true, ambiguous: true });
  assert.equal((await ambiguous.api.reconcileUnverifiedWompiPaymentDates()).unresolved, 1);
  assert.equal(ambiguous.calls.repair.length, 0);
});

test("el cron existente integra recuperación sin repetir la auditoría de esos mismos pagos", async () => {
  const f = harness();
  const result = await f.api.reconcilePendingWompiPayments();
  assert.equal(result.effectiveDates.checked, 1); assert.equal(result.effectiveDates.verified, 1);
  assert.equal(f.calls.provider.length, 1); assert.equal(f.calls.payments.length, 0); assert.equal(f.calls.unlocks.length, 0);
});

test("consultas de fecha aceptan AbortSignal sin alterar llamadas existentes", async () => {
  const calls = [];
  const api = load("lib/wompi.ts", { "node:crypto": crypto }, {
    process: { env: { WOMPI_PUBLIC_KEY: "pub_test_effective-date-fixture" } },
    fetch: async (url, options) => { calls.push({ url, options }); return new Response(JSON.stringify({ data: { id: "fixture" } }), { status: 200 }); },
  });
  const signal = AbortSignal.timeout(20);
  await api.fetchWompiTransaction("fixture", { signal });
  await api.fetchWompiTransactionsByReference("FP-FIXTURE", { signal });
  await api.fetchWompiTransaction("fixture");
  assert.equal(calls[0].options.signal, signal); assert.equal(calls[1].options.signal, signal);
  assert.equal(Object.hasOwn(calls[2].options, "signal"), false);
});
