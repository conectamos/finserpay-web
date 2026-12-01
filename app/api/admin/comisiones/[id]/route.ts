import { commissionAccess, commissionHttpError, commissionJson, commissionRequestId } from "@/lib/commissions-http";
import { getAdminCommissionRequest } from "@/lib/commissions-storage";

export const runtime = "nodejs";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { userId } = await commissionAccess("central");
    const id = commissionRequestId((await context.params).id);
    return commissionJson({ request: await getAdminCommissionRequest(id, userId) });
  } catch (error) { return commissionHttpError(error); }
}
