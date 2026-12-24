import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { getNominalApprovalAnalystSessionUser, getSessionUser } from "@/lib/auth";
import { APPROVAL_ACCESS_COOKIE_NAME, APPROVAL_ANALYST_SESSION_COOKIE_NAME, APPROVAL_SHARED_COOKIE_NAME } from "@/lib/session";
import { isFinserPayCentralAlly } from "@/lib/aliados";
import { isAdminRole } from "@/lib/roles";
import { getSellerSessionUser } from "@/lib/seller-auth";
import { canActAsAllySalesAdmin } from "@/lib/solicitud-operation-access";
import {
  canAuthorizeProtectedWithdrawal,
  isSolicitudWithdrawalAction,
  normalizeSolicitudFilters,
  SOLICITUD_WITHDRAWAL_REASON_MAX,
  type SolicitudViewer,
} from "@/lib/solicitudes";
import {
  desistSolicitud,
  desistSolicitudAsApprovalAnalyst,
  desistSolicitudAsCentralAdmin,
  authorizeProtectedSolicitudWithdrawal,
  getSolicitudDetail,
  listSolicitudes,
  readAucoWithdrawalStatus,
  requestProtectedSolicitudWithdrawal,
  SolicitudWithdrawalError,
} from "@/lib/solicitudes-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function response(body: unknown, init?: ResponseInit) {
  const result = NextResponse.json(body, init);
  result.headers.set("Cache-Control", "private, no-store, max-age=0");
  return result;
}

async function getViewer() {
  // Un enlace de aprobación, incluso vencido, no hereda el acceso del navegador.
  const session = await cookies();
  if (session.get(APPROVAL_SHARED_COOKIE_NAME)?.value || session.get(APPROVAL_ACCESS_COOKIE_NAME)?.value) return null;
  const user = await getSessionUser();
  if (user && session.get(APPROVAL_ANALYST_SESSION_COOKIE_NAME)?.value) return null;
  if (user && isAdminRole(user.rolNombre)) {
    const central = isFinserPayCentralAlly(user.aliadoAccesoCodigo);
    if (central && (!user.sedeAccesoActiva || !user.aliadoAccesoActivo)) return null;
    return {
      user,
      seller: null,
      viewer: {
        kind: central ? "CENTRAL_ADMIN" : "ALLY_ADMIN",
        userId: user.id,
        aliadoId: user.aliadoAccesoId,
        sedeId: central ? null : user.sedeAccesoId,
        vendedorId: null,
      } satisfies SolicitudViewer,
    };
  }

  const analyst = await getNominalApprovalAnalystSessionUser();
  if (analyst) {
    return {
      user: analyst,
      seller: null,
      viewer: {
        kind: "APPROVAL_ANALYST",
        userId: analyst.id,
        aliadoId: null,
        sedeId: null,
        vendedorId: null,
      } satisfies SolicitudViewer,
    };
  }

  if (!user) return null;

  const seller = await getSellerSessionUser(user);
  if (!seller) return { user, seller: null, viewer: null };
  return {
    user,
    seller,
    viewer: {
      kind: seller.tipoPerfil === "SUPERVISOR" ? "SUPERVISOR" : "SELLER",
      userId: user.id,
      aliadoId: user.aliadoId,
      sedeId: seller.sedeId,
      vendedorId: seller.id,
    } satisfies SolicitudViewer,
  };
}

export async function GET(req: Request) {
  try {
    const access = await getViewer();
    if (!access) return response({ error: "No autenticado" }, { status: 401 });
    if (!access.viewer) {
      return response(
        { error: "Debes abrir primero el perfil del vendedor" },
        { status: 403 }
      );
    }

    const params = new URL(req.url).searchParams;
    if (params.has("desistimientoAuco")) {
      if (!canAuthorizeProtectedWithdrawal(access.viewer.kind)) {
        return response({ error: "Acción no autorizada" }, { status: 403 });
      }
      const id = params.get("id");
      const match = /^D-([1-9]\d{0,9})$/.exec(id ?? "");
      if (!match || Number(match[1]) > 2147483647 || params.get("desistimientoAuco") !== "1" || params.size !== 2) {
        return response({ error: "Solicitud inválida" }, { status: 400 });
      }
      const status = await readAucoWithdrawalStatus(access.viewer, Number(match[1]));
      if (!status) return response({ error: "Solicitud no disponible" }, { status: 404 });
      return response({ ok: true, id, status });
    }
    const filters = normalizeSolicitudFilters(params);
    if (filters.id) {
      const item = await getSolicitudDetail({ viewer: access.viewer, filters });
      if (!item) return response({ error: "Solicitud no encontrada" }, { status: 404 });
      return response({ ok: true, item });
    }

    const result = await listSolicitudes({ viewer: access.viewer, filters });
    return response({ ok: true, ...result });
  } catch (error) {
    console.error("ERROR LISTANDO SOLICITUDES:", error);
    return response({ error: "No se pudo cargar el muro de solicitudes" }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  try {
    const access = await getViewer();
    if (!access) return response({ error: "No autenticado" }, { status: 401 });
    if (!access.viewer) {
      return response({ error: "Acción no autorizada" }, { status: 403 });
    }
    const payload: unknown = await req.json().catch(() => null);
    if (!payload || typeof payload !== "object") {
      return response({ error: "Acción inválida" }, { status: 400 });
    }
    const body = payload as {
      id?: unknown;
      action?: unknown;
      reason?: unknown;
    };
    const action = typeof body.action === "string" ? body.action.trim().toUpperCase() : "";
    const match = /^D-(\d+)$/.exec(typeof body.id === "string" ? body.id.trim().toUpperCase() : "");
    const solicitudId = match ? Number(match[1]) : 0;
    if (!isSolicitudWithdrawalAction(action) || !Number.isSafeInteger(solicitudId) || solicitudId <= 0) {
      return response({ error: "Acción inválida" }, { status: 400 });
    }

    if (action === "SOLICITAR_DESISTIMIENTO") {
      if (
        access.viewer.kind === "CENTRAL_ADMIN" ||
        (access.viewer.kind === "ALLY_ADMIN" && !canActAsAllySalesAdmin(access.user))
      ) {
        return response({ error: "Acción no autorizada" }, { status: 403 });
      }
      const result = await requestProtectedSolicitudWithdrawal({
        solicitudId,
        userId: access.user.id,
        viewer: access.viewer,
      });
      if (!result.changed) {
        return response(
          { error: "La solicitud ya no está disponible para solicitar el desistimiento" },
          { status: 409 }
        );
      }
      return response({ ok: true, id: body.id, withdrawalPending: true });
    }

    let result = { changed: false, identityReleased: false };
    if (action === "DESISTIR_EXCEPCIONAL") {
      if (!canAuthorizeProtectedWithdrawal(access.viewer.kind)) {
        return response(
          { error: "Se requiere la cuenta personal de un analista o de Administración Central." },
          { status: 403 }
        );
      }
      const reason = typeof body.reason === "string" ? body.reason.trim() : "";
      if (!reason || reason.length > SOLICITUD_WITHDRAWAL_REASON_MAX) {
        return response(
          { error: `Registra un motivo de hasta ${SOLICITUD_WITHDRAWAL_REASON_MAX} caracteres` },
          { status: 400 }
        );
      }
      result = await authorizeProtectedSolicitudWithdrawal({
        solicitudId,
        userId: access.user.id,
        actorKind: access.viewer.kind,
        reason,
      });
    } else if (access.viewer.kind === "APPROVAL_ANALYST") {
      result = await desistSolicitudAsApprovalAnalyst({
        solicitudId,
        userId: access.user.id,
      });
    } else if (access.viewer.kind === "CENTRAL_ADMIN") {
      result = await desistSolicitudAsCentralAdmin({
        solicitudId,
        userId: access.user.id,
      });
    } else if (
      ["SELLER", "SUPERVISOR"].includes(access.viewer.kind) &&
      access.seller
    ) {
      result = await desistSolicitud({
        solicitudId,
        userId: access.user.id,
        sellerId: access.seller.id,
        aliadoId: access.user.aliadoId || -1,
      });
    } else if (access.viewer.kind === "ALLY_ADMIN" && canActAsAllySalesAdmin(access.user)) {
      result = await desistSolicitud({
        solicitudId,
        userId: access.user.id,
        sellerId: null,
        aliadoId: access.viewer.aliadoId || -1,
      });
    } else {
      return response(
        { error: "Solo el titular comercial, el analista nominal o el administrador central pueden desistir esta solicitud" },
        { status: 403 }
      );
    }

    if (!result.changed) {
      return response(
        { error: "La solicitud ya no está disponible para desistir" },
        { status: 409 }
      );
    }
    return response({
      ok: true,
      id: body.id,
      estado: "CANCELADA",
      identityReleased: result.identityReleased,
    });
  } catch (error) {
    if (error instanceof SolicitudWithdrawalError) {
      return response({ error: error.message, code: error.code }, { status: error.status });
    }
    console.error("ERROR DESISTIENDO SOLICITUD:", error);
    return response({ error: "No se pudo desistir la solicitud" }, { status: 500 });
  }
}
