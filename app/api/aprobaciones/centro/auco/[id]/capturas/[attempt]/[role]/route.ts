import { analystCenterErrorResponse, analystCenterQuery } from "@/lib/analyst-center-http";
import { readFaceCapture, selectCaptureActor } from "@/lib/auco/face-capture-viewer";
import { CreditApprovalError } from "@/lib/credit-approval-errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string; attempt: string; role: string }> };

export async function GET(request: Request, { params }: Context) {
  try {
    const path = await params;
    const { id, actorId } = await selectCaptureActor(request, path.id);
    const proof = analystCenterQuery(request, ["proof"]).get("proof");
    if (!proof || new URL(request.url).hash) throw new CreditApprovalError("INVALID_REQUEST", "Consulta no válida.", 400);
    return await readFaceCapture(id, actorId, path.attempt, path.role, proof);
  } catch (error) { return analystCenterErrorResponse(error); }
}
