import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { isFinserPayCentralAlly } from "@/lib/aliados";
import { isAdminRole } from "@/lib/roles";
import { CreditApprovalError } from "@/lib/credit-approval-errors";
import { approvalPrivateHeaders, readApprovalRequest } from "@/lib/credit-approval-http";
import { normalizeCreditContactPhoneInput } from "@/lib/credit-contact-phones";
import prisma from "@/lib/prisma";

export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };
type Grant = { id: string; phone: string; grantedAt: Date; revokedAt: Date | null; usable: boolean; canExtend: boolean };

const respond = (body: object, status = 200) => NextResponse.json(body, { status, headers: approvalPrivateHeaders });
const invalid = () => new CreditApprovalError("INVALID_REQUEST", "Revisa los datos de la autorización.");
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function scope({ params }: Context) {
  const actor = await getSessionUser({ readOnly: true });
  if (!actor) throw new CreditApprovalError("UNAUTHENTICATED", "Inicia sesión en FINSER PAY.", 401);
  if (!isAdminRole(actor.rolNombre) || !isFinserPayCentralAlly(actor.aliadoAccesoCodigo)) {
    throw new CreditApprovalError("FORBIDDEN", "Se requiere un administrador central de FINSER PAY.", 403);
  }
  const { id } = await params;
  if (!/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647) throw invalid();
  return { credit: Number(id), actor: actor.id };
}

function failure(error: unknown) {
  if (error instanceof CreditApprovalError) return respond({ error: error.message }, error.status);
  const db = error as { code?: string; meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } } } | null;
  const code = db?.meta?.driverAdapterError?.cause?.originalCode ?? db?.meta?.code ?? db?.code;
  if (["40001", "23505", "P2034"].includes(code ?? "")) return respond({ error: "La autorización cambió o el soporte ya se utilizó. Actualiza la ficha." }, 409);
  if (code === "42501") return respond({ error: "No tienes permiso para esta operación." }, 403);
  if (code === "22023") return respond({ error: "El crédito, el número o el soporte no admite esta operación." }, 400);
  return respond({ error: "No se pudo comprobar la autorización. Consulta el estado en la ficha." }, 503);
}

export async function GET(_request: Request, context: Context) {
  try {
    const { credit, actor } = await scope(context);
    const events = await prisma.$queryRaw<Grant[]>`
      SELECT grant_id AS id, phone, granted_at AS "grantedAt", revoked_at AS "revokedAt", usable, can_extend AS "canExtend"
      FROM movil_collections_identity.additional_whatsapp_events(${credit}::int, ${actor}::int)
      ORDER BY granted_at DESC, grant_id DESC
    `;
    return respond({ events });
  } catch (error) { return failure(error); }
}

async function change(request: Request, context: Context, grant: boolean) {
  try {
    const { credit, actor } = await scope(context);
    const input = await readApprovalRequest(request);
    if (!input || typeof input !== "object" || Array.isArray(input)) throw invalid();
    const body = input as Record<string, unknown>;
    let phone: string | null = null;
    let expected: string | null = null;
    let evidence: string | null = null;
    let canExtend = false;
    if (grant) {
      if (Object.keys(body).length !== 4 || body.holderAuthorizationConfirmed !== true || typeof body.canExtend !== "boolean" ||
          typeof body.phone !== "string" || !/^\+?[\d ().-]{10,24}$/.test(body.phone) ||
          typeof body.evidenceRef !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_:-]{0,119}$/.test(body.evidenceRef)) throw invalid();
      const local = normalizeCreditContactPhoneInput(body.phone);
      if (!/^3\d{9}$/.test(local)) throw invalid();
      phone = "57" + local;
      evidence = body.evidenceRef;
      canExtend = body.canExtend;
    } else {
      if (Object.keys(body).length !== 1 || typeof body.grantId !== "string" || !uuid.test(body.grantId)) throw invalid();
      expected = body.grantId;
    }
    const [result] = await prisma.$queryRaw<{ id: string }[]>`
      SELECT movil_collections_identity.set_additional_whatsapp(
        ${credit}::int, ${actor}::int, ${phone}::text, ${expected}::uuid, ${evidence}::text, ${canExtend}::boolean
      ) AS id
    `;
    if (!result || !uuid.test(result.id)) throw Error("Unconfirmed grant mutation.");
    return respond({ id: result.id });
  } catch (error) { return failure(error); }
}

export function POST(request: Request, context: Context) { return change(request, context, true); }
export function DELETE(request: Request, context: Context) { return change(request, context, false); }
