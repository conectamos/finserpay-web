import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getDataCreditoCentralAdmin } from "@/lib/datacredito/admin-access";
import { createPaidCreditRiskException } from "@/lib/datacredito/paid-credit-case-authorization";
import { isPaidCreditCaseScope } from "@/lib/datacredito/paid-credit-case-scope";
import { individualAuthorizationError, individualAuthorizationHeaders } from "./responses";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const access = await getDataCreditoCentralAdmin();
  if (!access.ok) {
    return NextResponse.json({ ok: false, error: access.status === 401 ? "No autenticado" : "Solo el administrador central puede autorizar una venta individual." }, { status: access.status, headers: individualAuthorizationHeaders });
  }
  const correlationId = randomUUID();
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ ok: false, code: "INVALID_REQUEST", error: "Solicitud inválida." }, { status: 400, headers: individualAuthorizationHeaders });
    }
    if (!isPaidCreditCaseScope({ solicitudId: body.solicitudId, assessmentId: body.assessmentId })) {
      return NextResponse.json({ ok: false, code: "CASE_NOT_AUTHORIZED", error: "Esta habilitación corresponde únicamente a la solicitud autorizada." }, { status: 409, headers: individualAuthorizationHeaders });
    }
    const result = await createPaidCreditRiskException({
      documentNumber: body.documentNumber,
      solicitudId: body.solicitudId,
      assessmentId: body.assessmentId,
      maxFinancedAmount: body.maxFinancedAmount,
      reason: body.reason,
      riskAcknowledged: body.riskAcknowledged,
      mutationId: body.mutationId,
      actorUserId: access.user.id,
    });
    return NextResponse.json({
      ok: true,
      idempotent: result.idempotent,
      authorization: {
        id: result.exception.id,
        solicitudId: result.exception.solicitudId,
        maxFinancedAmount: result.exception.offer.maxFinancedAmount,
        expiresAt: result.exception.expiresAt.toISOString(),
      },
      correlationId,
    }, { status: result.idempotent ? 200 : 201, headers: individualAuthorizationHeaders });
  } catch (error) {
    return individualAuthorizationError(error, correlationId);
  }
}
