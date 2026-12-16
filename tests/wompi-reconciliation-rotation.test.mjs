import assert from "node:assert/strict";
import test from "node:test";
import { loadReissueModule } from "./credit-approval-reissue-fixture.mjs";

const DAY = 86_400_000;
const start = Date.parse("2026-12-16T04:00:00Z");

function pending(id, overrides = {}) {
  return {
    id, reference: "FP-QA-" + id, status: "PENDING", processedAbonoId: null,
    transactionId: null, paymentMethodType: "NEQUI",
    createdAt: new Date(start - DAY + id), updatedAt: new Date(start - DAY + id),
    ...overrides,
  };
}

// Apply the filters selected by the real reconciliation module to in-memory rows.
// Failure to match a CAS condition simulates a newer version committed by the webhook.
function matches(row, where) {
  return Object.entries(where).every(([key, value]) => {
    if (key === "OR") return value.some(item => matches(row, item));
    if (key === "AND") return [].concat(value).every(item => matches(row, item));
    if (key === "NOT") return !matches(row, value);
    const current = row[key];
    if (value instanceof Date) return +current === +value;
    if (value === null || typeof value !== "object") return current === value;
    return Object.entries(value).every(([op, v]) => {
      if (op === "equals") return current === v;
      if (op === "not") return current !== v;
      if (op === "lt") return current < v;
      if (op === "gte") return current >= v;
      if (op === "in") return v.includes(current);
      if (op === "notIn") return !v.includes(current);
      throw Error("Filtro inesperado: " + op);
    });
  });
}

function fixture(rows, lookup = async () => []) {
  const calls = { reads: [], applied: [], timeouts: [], updates: [], logs: [] };
  let now = start;
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  const advance = ms => { now += ms; };
  const prisma = {
    $queryRawUnsafe: async () => [],
    wompiPaymentIntent: {
      async findMany({ where, orderBy, select, take }) {
        return rows.filter(row => matches(row, where)).sort((a, b) => {
          for (const part of [].concat(orderBy)) {
            const [[key, order]] = Object.entries(part);
            const cmp = (a[key] - b[key]) * (order === "asc" ? 1 : -1);
            if (cmp) return cmp;
          }
          return 0;
        }).slice(0, take).map(row => Object.fromEntries(Object.keys(select).map(k => [k, row[k]])));
      },
      async updateMany({ where, data }) {
        const row = rows.find(r => matches(r, where));
        calls.updates.push({ where, data, matched: !!row });
        if (!row) return { count: 0 };
        for (const [k, v] of Object.entries(data)) if (v !== undefined) row[k] = v;
        row.updatedAt = data.updatedAt ?? new Clock();
        return { count: 1 };
      },
      async findUnique({ where }) { return rows.find(row => matches(row, where)); },
    },
  };
  const fetch = async (kind, key, options) => {
    const row = rows.find(x => (kind === "id" ? x.transactionId : x.reference) === key);
    calls.reads.push({ kind, id: row.id, signal: options?.signal });
    return lookup(row, options?.signal, advance);
  };
  const api = loadReissueModule("lib/wompi-reconciliation.ts", {
    "@/lib/prisma": { default: prisma },
    "@/lib/credit-abono-audit": { ensureCreditAbonoAuditColumns: async () => {} },
    "@/lib/credit-factory": { sanitizeText: s => String(s ?? "").trim() },
    "@/lib/wompi": {
      fetchWompiTransaction: (id, options) => fetch("id", id, options),
      fetchWompiTransactionsByReference: (reference, options) => fetch("ref", reference, options),
    },
    "@/lib/wompi-payment-processing": {
      repairProcessedWompiEarlyPayoffIntent: async () => ({ action: "SKIPPED" }),
      repairRecentProcessedWompiEarlyPayoffs: async () => ({}),
      processApprovedWompiPayment: async (transaction, payload, options) => {
        const row = rows.find(x => x.reference === transaction.reference);
        calls.applied.push({ id: row.id, options });
        Object.assign(row, { processedAbonoId: row.id + 1000, status: "APPROVED", updatedAt: new Clock() });
        return { applied: true, status: "APPROVED" };
      },
    },
  }, {
    Date: Clock,
    AbortSignal: { timeout(ms) { calls.timeouts.push(ms); return AbortSignal.timeout(ms); } },
    console: { error: (...msg) => calls.logs.push(msg) },
  });
  return { calls, api, advance };
}

test("51 pendientes en dos ciclos, con llegadas nuevas, búsquedas vacías, errores y empates", async () => {
  const rows = Array.from({ length: 51 }, (_, i) => pending(i + 1, {
    createdAt: new Date(start - DAY - i),
    updatedAt: new Date(start - 500),
  }));
  const { api, calls, advance } = fixture(rows, async row => {
    if (row.id % 2 === 0) throw Error("SENSITIVE_QA");
    if (row.id === 51) return [{ reference: row.reference, id: "QA-APPROVED", status: "APPROVED" }];
    return [];
  });
  const first = await api.reconcilePendingWompiPayments(50);
  assert.equal(first.checked, 50);
  assert.equal(first.applied, 0);
  assert.equal(first.errors.length, 25);
  assert.doesNotMatch(JSON.stringify([first, calls.logs]), /SENSITIVE_QA/);
  advance(2000);
  rows.push(pending(52, { createdAt: new Date(start + 1000), updatedAt: new Date(start + 1000) }));
  const next = await api.reconcilePendingWompiPayments(50);
  assert.equal(next.applied, 1);
  assert.equal(calls.reads[50].id, 51);
  assert.equal(new Set(calls.reads.map(r => r.id)).size, 51);
  assert.equal(calls.applied[0].options.deferUnlock, true);
  assert.equal(rows[50].processedAbonoId, 1051);
});

test("los pagos Nequi inciertos siguen recuperables después de 14 días y quedan identificados", async () => {
  const old = { createdAt: new Date(start - 15 * DAY) };
  const rows = [
    pending(1, old),
    pending(2, { ...old, status: "CREATING_NEQUI", paymentMethodType: null }),
    pending(3, { ...old, paymentMethodType: null }),
    pending(4, { ...old, status: "NEQUI_DIRECT_FAILED" }),
    pending(5, old),
  ];
  const { api, calls } = fixture(rows, async row => {
    if (row.id === 2) throw Error("SENSITIVE_QA");
    if (row.id === 5) return [{ reference: row.reference, id: "QA-OLD", status: "APPROVED" }];
    return [];
  });
  const report = await api.reconcilePendingWompiPayments(50);
  assert.deepEqual(calls.reads.map(r => r.id), [1, 2, 5]);
  assert.equal(report.applied, 1);
  assert.equal(report.summary.manualReview, 2);
  assert.deepEqual([...report.manualReviewIntentIds], [1, 2]);
  assert.equal(rows[0].status, "PENDING");
  assert.equal(rows[1].status, "CREATING_NEQUI");
  assert.doesNotMatch(JSON.stringify(report.summary), /FP-QA|SENSITIVE_QA/);
});

test("una aprobación concurrente gana incluso si la lectura falla y se rota la intención", async () => {
  const rows = [pending(1)];
  const { api, calls } = fixture(rows, async row => {
    Object.assign(row, { status: "APPROVED", processedAbonoId: 10, transactionId: "QA-1" });
    throw Error("SENSITIVE_QA");
  });
  const report = await api.reconcilePendingWompiPayments();
  assert.equal(report.errors.length, 1);
  assert.equal(calls.updates.some(update => update.matched), false);
  assert.equal(rows[0].processedAbonoId, 10);
  assert.equal(rows[0].status, "APPROVED");
});

test("un estado pendiente sin medio de pago conserva NEQUI y la reserva de procesamiento activa", async () => {
  const rows = [
    pending(1, { transactionId: "QA" }),
    pending(2, { status: "PROCESSING_APPROVED", transactionId: "QA-2", updatedAt: new Date(start - 500) }),
    pending(3, { status: "CREATING_NEQUI", paymentMethodType: null }),
  ];
  const { api, calls, advance } = fixture(rows, async row => {
    const result = { reference: row.reference, id: row.transactionId ?? "QA-3", status: "PENDING" };
    return row.transactionId ? result : [result];
  });
  await api.reconcilePendingWompiPayments();
  assert.deepEqual(calls.reads.map(r => r.id), [1, 3]);
  assert.equal(rows[0].paymentMethodType, "NEQUI");
  assert.equal(rows[2].paymentMethodType, "NEQUI");
  assert.equal(+rows[1].updatedAt, start - 500);
  advance(300_000);
  await api.reconcilePendingWompiPayments();
  assert.ok(calls.reads.some(r => r.id === 2));
});

test("consulta por ID, referencia y auditoría tienen plazo, un fallo no frena los demás", async () => {
  const rows = [
    pending(1, { transactionId: "QA-SLOW" }),
    pending(2),
    pending(3, { transactionId: "QA-3", status: "APPROVED", processedAbonoId: 101 }),
  ];
  const { api, calls } = fixture(rows, async (row, signal, advance) => {
    if (row.id === 1) { advance(5000); throw Error("timeout"); }
    return [];
  });
  const report = await api.reconcilePendingWompiPayments(50);
  assert.equal(report.errors.length, 1);
  assert.equal(report.checked, 3);
  assert.equal(calls.reads.length, 3);
  assert.ok(calls.reads.every(r => r.signal instanceof AbortSignal));
  assert.equal(new Set(calls.reads.map(r => r.signal)).size, 3);
  assert.ok(calls.timeouts.every(ms => ms > 0 && ms <= 5000));
});

test("un lote lento conserva sin marcar las filas diferidas y no posterga los demás grupos", async () => {
  const rows = Array.from({ length: 50 }, (_, i) => pending(i + 1));
  rows.push(pending(51, { status: "DECLINED" }), pending(52, { status: "APPROVED", processedAbonoId: 501 }));
  const { api, calls } = fixture(rows, async (row, signal, advance) => {
    advance(5000);
    throw Error("timeout");
  });
  const report = await api.reconcilePendingWompiPayments(50);
  assert.equal(report.summary.budgetExhausted, true);
  assert.equal(report.checked, calls.reads.length);
  assert.ok(report.checked < rows.length && report.checked > 2);
  assert.equal(report.summary.deferred, rows.length - report.checked);
  assert.equal(calls.updates.length, calls.reads.length);
  assert.ok(calls.reads.some(r => r.id === 51));
  assert.ok(calls.reads.some(r => r.id === 52));
  const previous = new Set(calls.reads.map(r => r.id));
  await api.reconcilePendingWompiPayments(50);
  assert.equal(previous.has(calls.reads[report.checked].id), false);
});
