import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { fsCache: false });
const { startClaimBook, recordClaim, claimStatus } = await jiti.import("../lib/fianzas-claims.ts");
const { startFianzaScenario } = await jiti.import("../lib/fianzas-simulation.ts");

const credit = {
  id: 11, clientKey: 4, number: "QA-11", daysOverdue: 44, openWarranty: false,
  overdue: 5000, balance: 17502, reportedCapital: 10000, reasons: [], source: "Prueba",
  components: { capital: 10001, interest: 1, surety: 7500, insurance: 0, other: 0 },
};
const cut = {
  asOf: "2024-01-02T00:00:00Z", realCollections: 30_000, paidCapital: 20_000,
  estimatedPaidCapital: 1000, documentedSurety: 1000, estimatedSurety: 1200, unclassifiedCollections: 0,
  fundReview: { paymentHold: 0, paymentCredits: 0, allyHold: 0, allyCredits: 0 },
  credits: [credit, { ...credit, id: 12, openWarranty: true },
    { ...credit, id: 13, reasons: ["Revisión"] }, { ...credit, id: 14, number: "QA-14" }],
};
const trial = startClaimBook(cut);
const submit = {
  kind: "submit", amount: 10001,
  evidence: { registration: true, acceptance: true, note: true, statement: true },
};
const approve = { kind: "recognize", amount: 8501 };
const refuse = { kind: "reject", reason: "coverage" };
const payment = { kind: "payment", amount: 6000 };
const direct = { kind: "recovery", channel: "direct", amount: 5800, holderConfirmed: true, mandateConfirmed: false };
const mandate = { ...direct, channel: "agency", mandateConfirmed: true };

function step(book, action, changes = {}, snapshot = cut) {
  const n = book.history.length;
  return recordClaim(snapshot, book, {
    creditId: 11, actorId: 75, asOf: cut.asOf, version: n, reference: "SIM-" + n,
    at: new Date(Date.parse(cut.asOf) + n * 60000).toISOString(), action, ...changes,
  });
}

test("reclamación externa parcial, pagos y mandatos se ensayan sin afectar el fondo propio ni el recaudo", () => {
  const snapshot = structuredClone(cut);
  const before = startFianzaScenario(cut);
  const first = step(trial, submit);
  const granted = step(first, approve);
  const part = step(granted, payment);
  const recourse = step(part, direct);
  const full = step(recourse, { ...payment, amount: 2501 });
  const end = step(full, { ...mandate, amount: 2701 });
  assert.equal(claimStatus(first.positions.get(11)), "Radicada");
  assert.equal(claimStatus(granted.positions.get(11)), "Reconocida");
  assert.equal(claimStatus(part.positions.get(11)), "Pago parcial");
  assert.equal(claimStatus(full.positions.get(11)), "Pago completo");
  assert.equal(claimStatus(end.positions.get(11)), "Recobro completo");
  assert.deepEqual(end.positions.get(11), {
    principal: 10001, requested: 10001, recognized: 8501, paid: 8501, recovered: 8501, rejected: false,
  });
  assert.equal(end.history.length, 6);
  assert.equal(end.history[5].actorId, 75);
  assert.equal(end.history[5].reference, "SIM-5");
  assert.equal(end.history[5].before.recovered, 5800);
  assert.equal(end.history[5].after.recovered, 8501);
  assert.equal(end.history[5].action.channel, "agency");
  assert.equal(trial.positions.size, 0);
  assert.deepEqual(startFianzaScenario(cut), before);
  assert.deepEqual(cut, snapshot);
  assert.throws(() => step(end, { ...direct, amount: 1 }));
  assert.throws(() => step(end, { ...payment, amount: 1 }));
});

test("bloquea soportes incompletos, garantías abiertas, crédito ausente o repetido", () => {
  for (const k of Object.keys(submit.evidence)) {
    assert.throws(() => step(trial, { ...submit, evidence: { ...submit.evidence, [k]: false } }));
  }
  for (const creditId of [12, 13, 99, -1]) assert.throws(() => step(trial, submit, { creditId }));
  assert.throws(() => step(trial, submit, {}, { ...cut, credits: [credit, credit] }));
  assert.throws(() => step(step(trial, submit), submit));
  assert.throws(() => step(trial, { kind: "unrecognized" }));
  for (const amount of [0, -1, NaN, 1.1, Number.MAX_SAFE_INTEGER + 1, 10002]) {
    assert.throws(() => step(trial, { ...submit, amount }));
  }
});

test("rechazo con motivo cierra solo el expediente correspondiente", () => {
  const first = step(trial, submit);
  assert.throws(() => step(first, { kind: "reject", reason: "otro" }));
  const closed = step(first, refuse);
  assert.equal(claimStatus(closed.positions.get(11)), "Rechazada");
  for (const action of [submit, approve, refuse, direct, payment]) assert.throws(() => step(closed, action));
  const second = step(closed, submit, { creditId: 14 });
  assert.equal(second.positions.size, 2);
  assert.equal(second.positions.get(14).requested, 10001);
});

test("las etapas respetan los topes por centavo y exigen titularidad y mandato para recaudo delegado", () => {
  const requested = step(trial, { ...submit, amount: 9000 });
  assert.throws(() => step(requested, { ...approve, amount: 9001 }));
  assert.throws(() => step(requested, payment));
  const recognized = step(requested, approve);
  for (const action of [approve, refuse, { ...payment, amount: 8502 }, direct]) {
    assert.throws(() => step(recognized, action));
  }
  const paid = step(recognized, payment);
  for (const detail of [
    { amount: 6001 }, { channel: "agency" }, { holderConfirmed: false },
    { channel: "propio" }, { mandateConfirmed: true },
  ]) assert.throws(() => step(paid, { ...direct, ...detail }));
  const left = step(paid, mandate);
  assert.throws(() => step(left, { ...direct, amount: 201 }));
  assert.equal(step(left, { ...direct, amount: 200 }).positions.get(11).recovered, 6000);
});

test("corte, fecha, versión y referencia impiden reutilizar movimientos o duplicar pagos", () => {
  const current = step(step(step(trial, submit), approve), { ...payment, amount: 100 });
  const more = { kind: "payment", amount: 1 };
  for (const change of [
    { asOf: "2024-01-02T00:00:01Z" }, { actorId: 0 }, { version: 2 }, { reference: " sim-2 " },
    { reference: "" }, { reference: "x".repeat(33) }, { reference: "a@b" }, { at: "ayer" },
    { at: "2024-02-30T12:00:00Z" }, { at: "2024-01-02T00:00:01Z" }, { at: "3000-05-01T00:00:00Z" },
  ]) assert.throws(() => step(current, more, change));
  assert.throws(() => step(current, submit, { creditId: 14, reference: "SIM-2" }));
  assert.throws(() => step(trial, submit, { at: "2024-01-01T23:59:59Z" }));
  assert.throws(() => step(current, more, {}, { ...cut, asOf: "2024-01-02T01:00:00Z" }));
  assert.throws(() => step(current, more, {}, {
    ...cut, credits: [{ ...credit, balance: 17503, components: { ...credit.components, capital: 10002 } }],
  }));
  assert.equal(current.positions.get(11).paid, 100);
  assert.equal(current.history.length, 3);
});
