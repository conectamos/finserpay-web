import { getSessionUser } from "@/lib/auth";
import { isFinserPayCentralAlly } from "@/lib/aliados";
import { isAdminRole } from "@/lib/roles";
import { isSameApprovalOrigin } from "@/lib/credit-approval-http";
import prisma from "@/lib/prisma";
import { createCollectionMessagePauseStore, type CollectionMessagePauseDatabase } from "@/lib/collection-message-pause-store";
import { createCollectionMessagePauseHandlers } from "@/lib/collection-message-pause-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const handlers = createCollectionMessagePauseHandlers({
  session: async () => {
    // Only the regular password session supplies authority. Incidental shared
    // cookies neither grant access nor revoke a valid nominal admin session.
    const user=await getSessionUser();
    return user ? {id:user.id,name:user.nombre,centralAdmin:user.activo && user.sedeAccesoActiva && user.aliadoAccesoActivo
      && isAdminRole(user.rolNombre) && isFinserPayCentralAlly(user.aliadoAccesoCodigo)} : null;
  },
  sameOrigin:isSameApprovalOrigin,
  store:createCollectionMessagePauseStore(prisma as unknown as CollectionMessagePauseDatabase),
});
export const GET=handlers.GET;
export const POST=handlers.POST;
export const PATCH=handlers.PATCH;
