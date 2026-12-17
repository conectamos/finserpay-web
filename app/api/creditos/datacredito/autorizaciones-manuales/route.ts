import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getDataCreditoCentralAdmin } from "@/lib/datacredito/admin-access";
import { createManualSaleAuthorization } from "@/lib/datacredito/manual-sale-authorization";
import { manualSaleAccessError, manualSaleErrorResponse, manualSaleHeaders } from "./responses";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const access = await getDataCreditoCentralAdmin();
  if (!access.ok) return manualSaleAccessError(access.status);
  const correlationId = randomUUID();
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ ok: false, code: "INVALID_REQUEST", error: "Solicitud inválida." }, { status: 400, headers: manualSaleHeaders });
    }
    const result = await createManualSaleAuthorization({
      documentNumber: body.documentNumber, solicitudId: body.solicitudId, assessmentId: body.assessmentId,
      maxFinancedAmount: body.maxFinancedAmount, initialPaymentPercentage: body.initialPaymentPercentage,
      reason: body.reason, riskAcknowledged: body.riskAcknowledged, mutationId: body.mutationId,
      actorUserId: access.user.id,
    });
    return NextResponse.json({ ok: true, idempotent: result.idempotent, correlationId, authorization: {
      id: result.authorization.id, solicitudId: result.authorization.solicitudId,
      initialPaymentPercentage: result.authorization.offer.initialPaymentPercentage,
      maxFinancedAmount: result.authorization.offer.maxFinancedAmount,
      expiresAt: result.authorization.expiresAt.toISOString(),
    } }, { status: result.idempotent ? 200 : 201, headers: manualSaleHeaders });
  } catch (error) {
    return manualSaleErrorResponse(error, correlationId);
  }
}
