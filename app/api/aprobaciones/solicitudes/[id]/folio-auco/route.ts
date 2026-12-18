import { analystCenterErrorResponse, analystCenterPrivateHeaders, requireAnalystCenterActor } from "@/lib/analyst-center-http";
import { readRequestAucoPdf } from "@/lib/approval-request-auco-pdf";
import { parseAnalystRequestId } from "@/lib/approval-request-detail-model";
import prisma from "@/lib/prisma";
import { normalizeSolicitudFilters } from "@/lib/solicitudes";
import { getSolicitudDetail } from "@/lib/solicitudes-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function unavailable() {
  return Response.json({ ok: false, error: "Folio de AUCO no disponible." },
    { status: 404, headers: analystCenterPrivateHeaders });
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const actor = await requireAnalystCenterActor();
    const identity = parseAnalystRequestId((await context.params).id);
    if (!identity || identity.entityId > 2147483647 || new URL(request.url).search) return unavailable();
    const item = await getSolicitudDetail({
      viewer: { kind: "APPROVAL_ANALYST", userId: actor.id, aliadoId: null, sedeId: null, vendedorId: null },
      filters: normalizeSolicitudFilters({ id: identity.id }), readOnly: true,
    });
    if (!item || item.id !== identity.id) return unavailable();

    const bytes = await prisma.$transaction(tx => readRequestAucoPdf(tx, identity),
      { isolationLevel: "RepeatableRead", timeout: 20_000 });
    if (!bytes) return unavailable();
    return new Response(new Uint8Array(bytes), { headers: {
      ...analystCenterPrivateHeaders, "Content-Type": "application/pdf",
      "Content-Length": String(bytes.length), "Referrer-Policy": "no-referrer",
      "Content-Disposition": `inline; filename="folio-auco-${identity.id}.pdf"`,
    } });
  } catch (error) {
    return analystCenterErrorResponse(error);
  }
}
