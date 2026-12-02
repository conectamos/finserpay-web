/** Provider dates are evaluated separately from reconciliation time. Only pass
 * payloads persisted by the approved Wompi integration after its verification.
 * See https://docs.wompi.co/docs/colombia/seguimiento-de-transacciones/ and
 * https://docs.wompi.co/docs/colombia/eventos/ .
 */
export type WompiEffectiveDateIntent = {
  transactionId?: string | null;
  reference: string;
  amountInCents: number;
  currency: string;
  createdAt?: Date | string | null;
};

type RecordValue = Record<string, unknown>;
const object = (value: unknown): RecordValue | null => value !== null && typeof value === "object" && !Array.isArray(value)
  ? value as RecordValue : null;

function providerDate(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== value.slice(0, 19)) return null;
  return date;
}

function inPaymentWindow(date: Date | null, intent: WompiEffectiveDateIntent, now: Date) {
  if (!date || !Number.isFinite(now.getTime()) || date > now) return null;
  if (intent.createdAt) {
    const createdAt = new Date(intent.createdAt);
    if (!Number.isFinite(createdAt.getTime()) || date < createdAt) return null;
  }
  return date;
}

export function wompiTransactionMatchesPayment(transaction: unknown, intent: WompiEffectiveDateIntent) {
  const row = object(transaction);
  if (!row || typeof row.id !== "string" || !row.id.trim() || !intent.transactionId
    || row.id !== intent.transactionId || row.reference !== intent.reference || row.status !== "APPROVED"
    || !Number.isSafeInteger(row.amount_in_cents) || row.amount_in_cents !== intent.amountInCents
    || row.currency !== intent.currency) return false;
  return true;
}

/** A transaction obtained directly from Wompi's authenticated API. */
export function resolveWompiApiPaymentDate(transaction: unknown, intent: WompiEffectiveDateIntent, now = new Date()) {
  if (!wompiTransactionMatchesPayment(transaction, intent)) return null;
  const row = transaction as RecordValue;
  const finalized = inPaymentWindow(providerDate(row.finalized_at), intent, now);
  const created = providerDate(row.created_at);
  return finalized && (!created || created <= finalized) ? finalized : null;
}

/** Only finalized_at proves when the payment became final. Even a signed event
 * timestamp can be later than that date, particularly across a calendar cutoff.
 */
export function resolveStoredWompiEffectivePaymentDate(payload: unknown, intent: WompiEffectiveDateIntent, now = new Date()) {
  const record = object(payload);
  if (!record || record.reviewReason || record.duplicatePayload) return null;
  const data = object(record.data), transaction = object(data?.transaction);
  if (!transaction) return resolveWompiApiPaymentDate(record, intent, now);
  if (!wompiTransactionMatchesPayment(transaction, intent)) return null;
  if (["transaction.status_check", "transaction.direct_create"].includes(String(record.event)))
    return resolveWompiApiPaymentDate(transaction, intent, now);
  if (record.event !== "transaction.updated") return null;
  const signature = object(record.signature);
  const properties = Array.isArray(signature?.properties) ? signature.properties : [];
  if (typeof signature?.checksum !== "string" || !/^[a-f0-9]{64}$/i.test(signature.checksum)
    || !["transaction.id", "transaction.status", "transaction.amount_in_cents"].every(key => properties.includes(key))) return null;
  if (properties.includes("transaction.finalized_at")) {
    const finalized = resolveWompiApiPaymentDate(transaction, intent, now);
    if (finalized) return finalized;
  }
  return null;
}
