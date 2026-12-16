import type { Prisma } from "@/app/generated/prisma/client";
import prisma from "@/lib/prisma";
import { fetchWompiTransaction, sha256Hex, validateWompiEventSignature } from "@/lib/wompi";
import {
  processApprovedWompiPayment,
  type WompiPaymentEventPayload,
} from "@/lib/wompi-payment-processing";

type ForwardToConectamos = (body: string, checksum: string) => Promise<Response>;

const CONECTAMOS_REFERENCE = /^wp_[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

async function verifyDestination(payload: WompiPaymentEventPayload) {
  const transaction = payload.data?.transaction;
  const properties = payload.signature?.properties || [];
  if (
    typeof transaction?.id !== "string" || !transaction.id.trim() ||
    typeof transaction.status !== "string" || !transaction.status.trim() ||
    !transaction.reference || !Number.isSafeInteger(transaction.amount_in_cents) ||
    Number(transaction.amount_in_cents) <= 0
  ) return { status: 400 } as const;
  if (!["transaction.id", "transaction.status", "transaction.amount_in_cents"]
    .every(field => properties.includes(field))) return { status: 401 } as const;

  // The usual checksum does not cover the payment reference. Bind that
  // reference to the signed transaction before routing any payment information.
  let event = payload;
  let payment = transaction;
  if (!properties.includes("transaction.reference")) {
    const verified = await fetchWompiTransaction(transaction.id, {
      signal: AbortSignal.timeout(4000),
    });
    if (verified.id !== transaction.id || verified.reference !== transaction.reference ||
        verified.amount_in_cents !== transaction.amount_in_cents || verified.currency !== "COP") {
      return { status: 409 } as const;
    }
    if (verified.status !== transaction.status) return { status: 503 } as const;
    payment = verified;
    event = {
      event: "transaction.status_check",
      data: { transaction: verified },
      timestamp: Date.now(),
      source: "webhook",
      webhookTimestamp: payload.timestamp,
    };
  }

  return { status: 200, event, payment, transaction, transactionId: transaction.id } as const;
}

async function applyFinserEvent(verified: Extract<Awaited<ReturnType<typeof verifyDestination>>, { status: 200 }>) {
  const { event, payment, transaction } = verified;
  if (!transaction.reference || !transaction.id || !transaction.status) return 400;
  if (payment.status === "APPROVED") {
    const result = await processApprovedWompiPayment(payment, event, { deferUnlock: true });
    if (result.applied || result.alreadyProcessed) return 200;
    // Only acknowledge a terminal exception once it has been stored for review.
    if (["AMOUNT_MISMATCH", "APPROVED_REVIEW_REQUIRED", "APPROVED_DUPLICATE_REVIEW_REQUIRED"].includes(result.status)) {
      console.warn("[wompi] Pago en revisión", { status: result.status });
      return 200;
    }
    return 503;
  }

  await prisma.wompiPaymentIntent.updateMany({
    where: {
      reference: transaction.reference,
      processedAbonoId: null,
      status: { notIn: [
        "PROCESSING_APPROVED", "APPROVED", "APPROVED_REVIEW_REQUIRED",
        "APPROVED_DUPLICATE_REVIEW_REQUIRED", "AMOUNT_MISMATCH",
      ] },
      OR: [{ transactionId: null }, { transactionId: transaction.id }],
    },
    data: {
      status: transaction.status,
      transactionId: transaction.id,
      paymentMethodType: payment.payment_method_type || null,
      payload: event as Prisma.InputJsonValue,
    },
  });
  return 200;
}

export async function handleWompiWebhook(req: Request, forwardToConectamos?: ForwardToConectamos) {
  let body: string;
  let payload: WompiPaymentEventPayload;
  try {
    body = await req.text();
    payload = JSON.parse(body);
  } catch {
    return Response.json({ ok: false }, { status: 400 });
  }

  try {
    const signature = payload?.signature;
    if (!Array.isArray(signature?.properties) ||
        !signature.properties.every(key => typeof key === "string") ||
        typeof signature.checksum !== "string" || !validateWompiEventSignature(payload)) {
      return Response.json({ ok: false }, { status: 401 });
    }
    if (payload.event !== "transaction.updated") return Response.json({ ok: true });
    const reference = payload.data?.transaction?.reference;
    if (typeof reference !== "string" || !reference.trim() || reference !== reference.trim()) {
      return Response.json({ ok: false }, { status: 400 });
    }
    // The reference decides which merchant receives the entire body. Verify
    // it before forwarding, applying a payment or acknowledging an unmatched event.
    const verified = await verifyDestination(payload);
    if (verified.status !== 200) {
      return Response.json({ ok: false }, { status: verified.status });
    }
    if (!reference.startsWith("FP-")) {
      if (!forwardToConectamos) return Response.json({ ok: false }, { status: 400 });
      if (CONECTAMOS_REFERENCE.test(reference)) {
        return forwardToConectamos(body, signature.checksum);
      }

      // Acknowledge verified events with no recipient. Keep only a correlation
      // hash for review, never the raw event, payer details or reference.
      console.warn("[wompi] Referencia sin destino", {
        transactionHash: sha256Hex(verified.transactionId),
      });
      return Response.json({ ok: true, target: "unrouted" });
    }

    const status = await applyFinserEvent(verified);
    if (status !== 200) console.error("[wompi] Evento pendiente", { target: "finserpay", status });
    return Response.json({ ok: status === 200, ...(forwardToConectamos ? { target: "finserpay" } : {}) }, { status });
  } catch {
    console.error("[wompi] Error al procesar el evento local");
    return Response.json({ ok: false }, { status: 500 });
  }
}
