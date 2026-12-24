import "server-only";
import { cookies } from "next/headers";
import { isFinserPayCentralAlly } from "@/lib/aliados";
import { isAdminRole } from "@/lib/roles";
import { APPROVAL_SHARED_COOKIE_NAME } from "@/lib/session";

export async function claimRegistryAdmin() {
  if ((await cookies()).get(APPROVAL_SHARED_COOKIE_NAME)?.value) return null;
  const { getSessionUser } = await import("@/lib/auth");
  const user = await getSessionUser({ readOnly: true });
  return user && isAdminRole(user.rolNombre) && isFinserPayCentralAlly(user.aliadoAccesoCodigo)
    && user.sedeAccesoActiva && user.aliadoAccesoActivo ? user : null;
}
