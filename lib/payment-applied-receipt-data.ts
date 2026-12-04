import "server-only";
import { createHash } from "node:crypto";
import { attentionCreditIsRegistered, attentionDocumentKey, attentionPhoneOrNull, attentionPhoneSql } from "./atencion-classification";
import { buildAttentionPaymentReceiptPdfInput, type AttentionReceiptCredit, type AttentionReceiptPayment } from "./atencion-financial-storage";
import type { ClientPaymentReceiptPdfInput } from "./client-payment-receipt-pdf";
import type { AttentionDb } from "./atencion-storage";

export type PaymentAppliedReceiptReady = {
  status: "ready"; phone: string; name: string; creditId: number; paymentId: number;
  fileName: string; pdf: ClientPaymentReceiptPdfInput; fingerprint: string;
};
export type PaymentAppliedReceiptData = PaymentAppliedReceiptReady | {
  status: "blocked"; reason: "PAYMENT_NOT_VALID" | "CREDIT_NOT_VALID" | "INVALID_PHONE" | "SHARED_PHONE" | "SOURCE_CHANGED" | "RECEIPT_UNAVAILABLE";
};
type Payment = AttentionReceiptPayment & { fechaEfectivaPagoVerificada: boolean };
const blocked = (reason: Extract<PaymentAppliedReceiptData,{status:"blocked"}>["reason"]): PaymentAppliedReceiptData => ({status:"blocked",reason});
const validDate = (value: unknown) => (value instanceof Date || typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value))
  && Number.isFinite(new Date(value as string | Date).getTime());
const paymentColumns = `id,"creditoId",valor,"fechaAbono","createdAt","metodoPago",observacion,"fechaEfectivaPagoVerificada"`;

/** Read the exact recorded payment; it needs neither an inbound message nor today's payment date. Caller owns the TX. */
export async function readPaymentAppliedReceiptData(db: AttentionDb, input: {
  paymentId: number; creditId: number; expectedFingerprint?: string;
}): Promise<PaymentAppliedReceiptData> {
  if (!Number.isSafeInteger(input?.paymentId) || input.paymentId < 1 || !Number.isSafeInteger(input.creditId) || input.creditId < 1)
    return blocked("PAYMENT_NOT_VALID");
  const [credit] = await db.$queryRawUnsafe<AttentionReceiptCredit[]>(`SELECT c.id,c.folio,c."clienteNombre",c."clienteDocumento",
    to_jsonb(c)->>'clienteTipoDocumento' AS "clienteTipoDocumento",c."clienteTelefono",c.estado,c."montoCredito",c."valorCuota",c."plazoMeses",
    c."frecuenciaPago",c."fechaPrimerPago",c."fechaProximoPago",c."pazYSalvoEmitidoAt",to_jsonb(c)->'planCapitalVigente' AS "planCapitalVigente"
    FROM "Credito" c WHERE c.id=$1 FOR SHARE OF c`, input.creditId);
  if (!credit || typeof credit.estado !== "string" || !attentionCreditIsRegistered(credit)) return blocked("CREDIT_NOT_VALID");
  const document = attentionDocumentKey(credit);
  if (!document) return blocked("CREDIT_NOT_VALID");
  // The primary registered number is the only destination. No reference/family
  // number, arbitrary character stripping or international-country inference.
  const primary = attentionPhoneOrNull(credit.clienteTelefono);
  if (!primary || !/^\+573\d{9}$/.test(primary)) return blocked("INVALID_PHONE");
  const phone = primary.slice(1);
  const owners = await db.$queryRawUnsafe<Array<{id:number;clienteDocumento:string|null;clienteTipoDocumento:string|null;estado:string}>>(`SELECT c.id,c."clienteDocumento",to_jsonb(c)->>'clienteTipoDocumento' AS "clienteTipoDocumento",c.estado
    FROM "Credito" c WHERE ${attentionPhoneSql("c")}=$1 ORDER BY c.id LIMIT 101 FOR SHARE OF c`, primary);
  if (owners.length>100 || owners.some(owner => attentionDocumentKey(owner)!==document)) return blocked("SHARED_PHONE");
  const [payment] = await db.$queryRawUnsafe<Payment[]>(`SELECT ${paymentColumns} FROM "CreditoAbono"
    WHERE id=$1 AND "creditoId"=$2 AND UPPER(BTRIM(estado))='ACTIVO' AND "anuladoAt" IS NULL AND valor>0
      AND "fechaEfectivaPagoVerificada"=TRUE FOR SHARE`,input.paymentId,input.creditId);
  if (!payment || payment.fechaEfectivaPagoVerificada!==true || !validDate(payment.fechaAbono) || !validDate(payment.createdAt)
    || !Number.isFinite(Number(payment.valor)) || Number(payment.valor)<=0) return blocked("PAYMENT_NOT_VALID");
  const active = await db.$queryRawUnsafe<Payment[]>(`SELECT ${paymentColumns} FROM "CreditoAbono"
    WHERE "creditoId"=$1 AND UPPER(BTRIM(estado))='ACTIVO' AND "anuladoAt" IS NULL AND valor>0
    ORDER BY "fechaAbono",id LIMIT 10001 FOR SHARE`,input.creditId);
  if (active.length>10000 || !active.some(p=>p.id===payment.id) || active.some(p=>!validDate(p.fechaAbono)||!validDate(p.createdAt)
    || !Number.isFinite(Number(p.valor)) || Number(p.valor)<=0)) return blocked("RECEIPT_UNAVAILABLE");
  const receipt = await buildAttentionPaymentReceiptPdfInput(db,
    {...credit,montoCredito:Number(credit.montoCredito),valorCuota:Number(credit.valorCuota)},
    {...payment,valor:Number(payment.valor)},active.map(p=>({...p,valor:Number(p.valor)})));
  const fingerprint = createHash("sha256").update(JSON.stringify({document,phone,creditId:credit.id,paymentId:payment.id,...receipt})).digest("hex");
  if (input.expectedFingerprint!==undefined && input.expectedFingerprint!==fingerprint) return blocked("SOURCE_CHANGED");
  return {status:"ready",phone,name:credit.clienteNombre,creditId:credit.id,paymentId:payment.id,...receipt,fingerprint};
}
