import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getDataCreditoCentralAdmin } from "@/lib/datacredito/admin-access";
import { previewPaidCreditRiskException } from "@/lib/datacredito/paid-credit-case-authorization";
import { individualAuthorizationError, individualAuthorizationHeaders } from "../responses";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The exact government identifier travels in the body, never in a URL or log.
export async function POST(request: Request) {
  const access = await getDataCreditoCentralAdmin();
  if (!access.ok) {
    return NextResponse.json({ ok: false, error: access.status === 401 ? "No autenticado" : "Solo el administrador central puede revisar una autorización individual." }, { status: access.status, headers: individualAuthorizationHeaders });
  }
  const correlationId = randomUUID();
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ ok: false, code: "INVALID_REQUEST", error: "Solicitud inválida." }, { status: 400, headers: individualAuthorizationHeaders });
    }
    const preview = await previewPaidCreditRiskException(body.documentNumber, access.user.id);
    return NextResponse.json({ ok: true, preview, correlationId }, { headers: individualAuthorizationHeaders });
  } catch (error) {
    return individualAuthorizationError(error, correlationId);
  }
}
