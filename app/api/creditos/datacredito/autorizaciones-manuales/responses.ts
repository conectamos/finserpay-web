import { NextResponse } from "next/server";
import { ManualSaleAuthorizationError } from "@/lib/datacredito/manual-sale-authorization";
import { DataCreditoStorageConfigurationError } from "@/lib/datacredito/storage";
import { documentBlacklistErrorResponse } from "@/lib/document-blacklist-response";

export const manualSaleHeaders = { "Cache-Control": "private, no-store, max-age=0", Pragma: "no-cache" };

export function manualSaleAccessError(status: 401 | 403) {
  return NextResponse.json({ ok: false, error: status === 401 ? "No autenticado." : "Solo el administrador central puede gestionar las autorizaciones manuales de venta." }, { status, headers: manualSaleHeaders });
}

export function manualSaleErrorResponse(error: unknown, correlationId: string) {
  const blacklist = documentBlacklistErrorResponse(error);
  if (blacklist) return blacklist;
  if (error instanceof ManualSaleAuthorizationError) {
    const invalid = /INVALID|REASON_REQUIRED|DOCUMENT_REQUIRED|ACKNOWLEDGEMENT_REQUIRED/.test(error.code);
    return NextResponse.json({ ok: false, code: error.code, correlationId,
      error: "No se pudo confirmar la autorización. Revisa la solicitud vigente, la inicial, el cupo y el motivo. Consulta el estado antes de repetirla.",
    }, { status: /CENTRAL_ADMIN/.test(error.code) ? 403 : invalid ? 400 : 409, headers: manualSaleHeaders });
  }
  if (error instanceof DataCreditoStorageConfigurationError) {
    return NextResponse.json({ ok: false, code: error.code, correlationId, error: "La autorización manual requiere actualizar la configuración de almacenamiento." }, { status: 503, headers: manualSaleHeaders });
  }
  console.error("ERROR AUTORIZACIÓN MANUAL DE VENTA:", { correlationId, errorType: error instanceof Error ? error.name : "UnknownError" });
  return NextResponse.json({ ok: false, code: "MANUAL_SALE_UNAVAILABLE", correlationId, error: "No se pudo confirmar el estado de la autorización. Reintenta la misma operación para comprobarla." }, { status: 503, headers: manualSaleHeaders });
}
