import assert from "node:assert/strict";
import test from "node:test";
import { resolveStoredWompiEffectivePaymentDate, resolveWompiApiPaymentDate } from "../lib/wompi-effective-payment-date.ts";

const now = new Date("2030-12-08T14:00:00Z");
const intent = { transactionId: "test-provider-payment", reference: "FP-TEST-EFFECTIVE-DATE", amountInCents: 10600000, currency: "COP", createdAt: "2030-12-01T14:00:00Z" };
const transaction = () => ({ id: intent.transactionId, reference: intent.reference, amount_in_cents: intent.amountInCents,
  currency: intent.currency, status: "APPROVED", created_at: "2030-12-02T14:00:00Z", finalized_at: "2030-12-05T04:59:59.000Z" });
const event = () => ({ event: "transaction.updated", data: { transaction: transaction() }, timestamp: 1922849999,
  signature: { checksum: "f".repeat(64), properties: ["transaction.id", "transaction.status", "transaction.amount_in_cents"] } });
const iso = value => value?.toISOString() ?? null;

test("una conciliación tardía usa finalized_at de API, no la fecha de consulta", () => {
  for (const type of ["transaction.status_check", "transaction.direct_create"]) {
    const payload = { event: type, timestamp: now.getTime(), data: { transaction: transaction() } };
    assert.equal(iso(resolveStoredWompiEffectivePaymentDate(payload, intent, now)), "2030-12-05T04:59:59.000Z");
  }
  assert.equal(iso(resolveStoredWompiEffectivePaymentDate(transaction(), intent, now)), "2030-12-05T04:59:59.000Z");
});

test("el evento firmado usa finalized_at únicamente cuando la firma lo incluye", () => {
  const payload = event();
  assert.equal(resolveStoredWompiEffectivePaymentDate(payload, intent, now), null);
  payload.signature.properties.push("transaction.finalized_at");
  assert.equal(iso(resolveStoredWompiEffectivePaymentDate(payload, intent, now)), "2030-12-05T04:59:59.000Z");
});

test("la hora de generación de transacción o conciliación nunca sustituye la hora de pago", () => {
  const row = transaction(); delete row.finalized_at;
  assert.equal(resolveWompiApiPaymentDate(row, intent, now), null);
  assert.equal(resolveStoredWompiEffectivePaymentDate({ event: "transaction.status_check", timestamp: now.getTime(), data: { transaction: row } }, intent, now), null);
});

test("solo acepta evidencia del mismo pago aprobado con importe y moneda exactos", () => {
  for (const changes of [{ id: "other" }, { reference: "FP-OTHER" }, { amount_in_cents: intent.amountInCents + 1 }, { currency: "USD" }, { status: "PENDING" }, { status: "DECLINED" }]) {
    assert.equal(resolveWompiApiPaymentDate({ ...transaction(), ...changes }, intent, now), null);
    assert.equal(resolveStoredWompiEffectivePaymentDate({ ...event(), data: { transaction: { ...transaction(), ...changes } } }, intent, now), null);
  }
});

test("rechaza fechas imposibles, ambiguas, futuras o anteriores a la intención", () => {
  for (const finalized_at of ["2030-02-30T10:00:00Z", "2030-12-04T20:00:00", "not-a-date", "2030-12-09T00:00:00Z", "2030-11-30T00:00:00Z", "2030-12-02T13:59:59Z", null]) {
    assert.equal(resolveWompiApiPaymentDate({ ...transaction(), finalized_at }, intent, now), null);
  }
});

test("requiere la firma persistida del evento aprobado y no lee envoltorios de duplicados", () => {
  for (const payload of [{ ...event(), signature: null }, { ...event(), signature: { checksum: "bad", properties: [] } },
    { ...event(), signature: { checksum: "f".repeat(64), properties: ["transaction.id"] } }, { ...event(), event: "unknown" },
    { ...event(), reviewReason: "DUPLICATE_APPROVED_TRANSACTION" }, { ...event(), duplicatePayload: event() }])
    assert.equal(resolveStoredWompiEffectivePaymentDate(payload, intent, now), null);
});

test("timestamp del webhook nunca reemplaza fecha efectiva, aunque la firma sea válida", () => {
  const payload = event();
  for (const timestamp of [now.getTime(), "bad", 1922849999.5, null, 0, "1922849999000", 2_000_000_000])
    assert.equal(resolveStoredWompiEffectivePaymentDate({ ...payload, timestamp }, intent, now), null);
  assert.equal(resolveStoredWompiEffectivePaymentDate({ ...payload, timestamp: String(payload.timestamp) }, intent, now), null);
});
