import { createHash } from "node:crypto";
export const ATTENTION_PAYMENT_RECEIPT_CAPTION = "Comprobante del pago registrado en FINSER PAY.";
export const ATTENTION_PAYMENT_RECEIPT_CLOSE_TEXT = "✅ Caso finalizado\n\nSu solicitud ha sido atendida y resuelta. Cerraremos esta conversación.\n\nPuede revisar su crédito por medio de nuestra app: https://finserpay.com/clientes\n\nSíguenos en nuestro Instagram para participar por sorteos semanales\nhttps://www.instagram.com/finserpay?psln=eTB1OXZtYnh1d2cz&utm_source=qr";
export const attentionPaymentReceiptHash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const attentionPaymentReceiptUuid = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value);
export const attentionPaymentReceiptWamid = (value: unknown): value is string => typeof value === "string" && /^wamid\.[A-Za-z0-9_+/=.-]{1,500}$/.test(value);
export const attentionPaymentReceiptAccepted = (status: string) => ["ACCEPTED", "SENT", "DELIVERED", "READ"].includes(status);
export class AttentionPaymentReceiptError extends Error {
  constructor(public code: string) { super(code); }
}
