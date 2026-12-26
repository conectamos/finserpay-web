import { analystCenterErrorResponse, analystCenterQuery } from "@/lib/analyst-center-http";
import { capturePrivateHeaders, inspectFaceCaptures, selectCaptureActor } from "@/lib/auco/face-capture-viewer";
import { CreditApprovalError } from "@/lib/credit-approval-errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Context) {
  try {
    const { id, actorId } = await selectCaptureActor(request, (await params).id);
    analystCenterQuery(request, []);
    const url = new URL(request.url);
    if (url.hash || url.href.endsWith("?")) throw new CreditApprovalError("INVALID_REQUEST", "Consulta no válida.", 400);
    return Response.json(await inspectFaceCaptures(id, actorId), { headers: capturePrivateHeaders });
  } catch (error) { return analystCenterErrorResponse(error); }
}
