import {
  analystCenterErrorResponse, analystCenterPrivateHeaders, analystCenterQuery, requireAnalystCenterActor,
} from "@/lib/analyst-center-http";
import { readAucoOperationsInbox } from "@/lib/auco/operations-inbox";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    await requireAnalystCenterActor();
    const params = analystCenterQuery(request, ["filter", "page"]);
    return Response.json(await readAucoOperationsInbox(params), { headers: analystCenterPrivateHeaders });
  } catch (error) {
    return analystCenterErrorResponse(error);
  }
}
