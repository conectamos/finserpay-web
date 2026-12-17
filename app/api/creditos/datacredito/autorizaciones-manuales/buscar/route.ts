import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getDataCreditoCentralAdmin } from "@/lib/datacredito/admin-access";
import { previewManualSaleAuthorization } from "@/lib/datacredito/manual-sale-authorization";
import { manualSaleAccessError, manualSaleErrorResponse, manualSaleHeaders } from "../responses";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Identifiers remain in the authenticated body, not URL or application logs.
export async function POST(request: Request) {
  const access = await getDataCreditoCentralAdmin();
  if (!access.ok) return manualSaleAccessError(access.status);
  const correlationId = randomUUID();
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ ok: false, code: "INVALID_REQUEST", error: "Solicitud inválida." }, { status: 400, headers: manualSaleHeaders });
    }
    const result = await previewManualSaleAuthorization(body.documentNumber, access.user.id);
    return NextResponse.json({ ok: true, ...result, correlationId }, { headers: manualSaleHeaders });
  } catch (error) {
    return manualSaleErrorResponse(error, correlationId);
  }
}
