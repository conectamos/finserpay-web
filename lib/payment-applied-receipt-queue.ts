import "server-only";
import { randomUUID } from "node:crypto";
import type { AttentionDb } from "./atencion-storage";

export type PaymentAppliedReceiptSource = "MANUAL" | "CAPITAL" | "WOMPI" | "EFECTY";

/** Only the explicit new-payment branches call this inside their payment TX. No CRM or provider access. */
export async function enqueuePaymentAppliedReceipt(db: AttentionDb, input: {
  paymentId: number; creditId: number; source: PaymentAppliedReceiptSource;
}, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  if (env.PAYMENT_APPLIED_RECEIPT_ENABLED !== "true") return false;
  if (!Number.isSafeInteger(input.paymentId) || input.paymentId < 1 || !Number.isSafeInteger(input.creditId) || input.creditId < 1
    || !["MANUAL", "CAPITAL", "WOMPI", "EFECTY"].includes(input.source)) throw new Error("INVALID_PAYMENT_APPLIED_RECEIPT_INPUT");
  const rows = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO "PaymentAppliedReceipt" (id,"paymentId","creditId",source)
    SELECT $1::uuid,p.id,p."creditoId",$4 FROM "CreditoAbono" p WHERE p.id=$2 AND p."creditoId"=$3
    ON CONFLICT("paymentId") DO NOTHING RETURNING id`, randomUUID(), input.paymentId, input.creditId, input.source);
  return rows.length === 1;
}
