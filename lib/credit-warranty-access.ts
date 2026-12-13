import { isFinserPayCentralAlly } from "@/lib/aliados";
import { buildCreditAccessWhere } from "@/lib/credit-route-lookup";
import { getDashboardAccess } from "@/lib/dashboard-access";

export async function getCreditWarrantyAccess() {
  const access = await getDashboardAccess();
  if (!access) return { status: 401, error: "No autenticado" } as const;
  if (!access.admin && !access.supervisor) return { status: 403, error: "No tienes acceso a las garantías." } as const;

  const { session, seller, admin, supervisor } = access;
  const adminCentral = admin && isFinserPayCentralAlly(session.aliadoAccesoCodigo);
  return {
    status: 200,
    actorKey: seller ? `seller:${seller.id}` : `user:${session.id}`,
    scope: buildCreditAccessWhere({ admin, supervisor, adminCentral, aliadoId: session.aliadoAccesoId, sedeId: session.sedeId, sellerSedeId: seller?.sedeId }),
  } as const;
}
