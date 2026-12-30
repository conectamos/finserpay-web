import { NextResponse } from "next/server";
import { isFinserPayCentralAlly } from "@/lib/aliados";
import { getSessionUser } from "@/lib/auth";
import { DOCUMENT_TYPE_OPTIONS } from "@/lib/credit-client-options";
import { lookupMassCreditClient } from "@/lib/mass-credit-client-lookup";
import { isAdminRole } from "@/lib/roles";

function respond(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  try {
    const user = await getSessionUser();
    if (!user) return respond({ error: "No autenticado" }, 401);
    if (!isAdminRole(user.rolNombre) || !isFinserPayCentralAlly(user.aliadoAccesoCodigo)) {
      return respond({ error: "Solo el administrador central puede consultar clientes de créditos masivos." }, 403);
    }

    const body = await request.json().catch(() => null);
    const { cedula, tipoDocumento } = body ?? {};
    if (typeof cedula !== "string" || !/^\d{5,15}$/.test(cedula) || /^0+$/.test(cedula)) {
      return respond({ error: "Ingresa de 5 a 15 dígitos, sin puntos ni espacios." }, 400);
    }
    if (!DOCUMENT_TYPE_OPTIONS.some(option => option.value === tipoDocumento)) {
      return respond({ error: "Selecciona el tipo de documento." }, 400);
    }
    return respond({ cliente: await lookupMassCreditClient(cedula, tipoDocumento) });
  } catch {
    return respond({ error: "No se pudo consultar el cliente. Intenta nuevamente." }, 500);
  }
}
