import { NextResponse } from "next/server";
import { isFinserPayCentralAlly } from "@/lib/aliados";
import { getSessionUser } from "@/lib/auth";
import { CreditApprovalError } from "@/lib/credit-approval-errors";
import { approvalPrivateHeaders, readApprovalRequest } from "@/lib/credit-approval-http";
import { normalizeCreditContactPhoneInput } from "@/lib/credit-contact-phones";
import { ClientPhoneUpdateError, updateClientPhone } from "@/lib/client-phone-update";
import { isAdminRole } from "@/lib/roles";

export const runtime = "nodejs";

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const respond = (body: object, status = 200) =>
    NextResponse.json(body, { status, headers: approvalPrivateHeaders });

  try {
    const user = await getSessionUser();
    if (!user) return respond({ error: "Inicia sesión para editar el celular." }, 401);
    if (!isAdminRole(user.rolNombre) || !isFinserPayCentralAlly(user.aliadoAccesoCodigo)) {
      return respond({ error: "Solo el administrador central puede editar el celular." }, 403);
    }

    const { id } = await params;
    const creditId = Number(id);
    if (!/^[1-9]\d{0,9}$/.test(id) || creditId > 2_147_483_647) {
      return respond({ error: "Crédito inválido." }, 400);
    }

    const body = await readApprovalRequest(request);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return respond({ error: "Solicitud de edición inválida." }, 400);
    }
    const { expectedPhone, phone } = body as Record<string, unknown>;
    if (Object.keys(body).length !== 2 || (expectedPhone !== null && typeof expectedPhone !== "string")) {
      return respond({ error: "Vuelve a abrir el expediente antes de editar el celular." }, 400);
    }
    const normalizedPhone = typeof phone === "string" && /^\+?[\d\s().-]+$/.test(phone.trim())
      ? normalizeCreditContactPhoneInput(phone)
      : "";
    if (!/^3\d{9}$/.test(normalizedPhone)) {
      return respond({ error: "Ingresa un celular colombiano de 10 dígitos que empiece por 3." }, 400);
    }

    return respond(await updateClientPhone({ creditId, expectedPhone, phone: normalizedPhone }, user));
  } catch (error) {
    if (error instanceof CreditApprovalError || error instanceof ClientPhoneUpdateError) {
      return respond({ error: error.message, code: error.code }, error.status);
    }
    console.error("ERROR_ACTUALIZANDO_CELULAR_CLIENTE:", error);
    return respond({ error: "No se pudo actualizar el celular del cliente." }, 500);
  }
}
