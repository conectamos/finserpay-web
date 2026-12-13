export const PAYMENT_RECEIPT_SUPPRESSED_BY_OWNER = "SUPPRESSED_BY_OWNER";
export type PaymentAppliedReceiptCutoff = { valid: boolean; startAt: Date | null };

/** Only an explicit UTC instant activates the floor; an absent setting preserves legacy behavior. */
export function parsePaymentAppliedReceiptCutoff(value: string | undefined): PaymentAppliedReceiptCutoff {
  if (value === undefined) return { valid: true, startAt: null };
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) return { valid: false, startAt: null };
  const startAt = new Date(value);
  return Number.isFinite(+startAt) && startAt.toISOString().slice(0, 19) === value.slice(0, 19)
    ? { valid: true, startAt } : { valid: false, startAt: null };
}

/** The durable job's creation instant is authoritative, never the payment's effective date. */
export function paymentAppliedReceiptCutoffReason(createdAt: Date | string | null | undefined, value: string | undefined): string | null {
  const cutoff = parsePaymentAppliedReceiptCutoff(value);
  if (!cutoff.valid) return "PAYMENT_RECEIPT_CUTOFF_INVALID";
  if (!cutoff.startAt) return null;
  const created = createdAt instanceof Date ? +createdAt : typeof createdAt === "string" ? Date.parse(createdAt) : NaN;
  if (!Number.isFinite(created)) return "PAYMENT_RECEIPT_CREATED_AT_INVALID";
  return created < +cutoff.startAt ? PAYMENT_RECEIPT_SUPPRESSED_BY_OWNER : null;
}
