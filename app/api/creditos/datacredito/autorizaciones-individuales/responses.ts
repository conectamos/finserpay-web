import { NextResponse } from "next/server";
import { PaidCreditCaseAuthorizationError } from "@/lib/datacredito/paid-credit-case-authorization";
import { DataCreditoStorageConfigurationError } from "@/lib/datacredito/storage";
import { documentBlacklistErrorResponse } from "@/lib/document-blacklist-response";

export const individualAuthorizationHeaders = {
  "Cache-Control": "private, no-store, max-age=0",
  Pragma: "no-cache",
};

export function individualAuthorizationError(error: unknown, correlationId: string) {
  const blacklist = documentBlacklistErrorResponse(error);
  if (blacklist) return blacklist;
  if (error instanceof PaidCreditCaseAuthorizationError) {
    return NextResponse.json({ ok: false, code: error.code,
      error: "No se puede autorizar esta venta. Verifica que el crédito anterior esté pagado, que la solicitud rechazada esté vigente y que el cupo y los datos no hayan cambiado.", correlationId,
    }, { status: error.code.includes("CENTRAL_ADMIN") ? 403 : 409, headers: individualAuthorizationHeaders });
  }
  if (error instanceof DataCreditoStorageConfigurationError) {
    return NextResponse.json({ ok: false, code: error.code, error: "La autorización individual requiere actualizar la configuración de base de datos.", correlationId }, { status: 503, headers: individualAuthorizationHeaders });
  }
  console.error("ERROR AUTORIZACIÓN INDIVIDUAL:", { correlationId, errorType: error instanceof Error ? error.name : "UnknownError" });
  return NextResponse.json({ ok: false, code: "INDIVIDUAL_AUTHORIZATION_ERROR", error: "No se pudo confirmar la autorización individual. Consulta el estado antes de repetirla.", correlationId }, { status: 500, headers: individualAuthorizationHeaders });
}
