import { getMoraActor } from "@/lib/analyst-mora-access";
import { approvalErrorResponse, approvalPrivateHeaders, isSameApprovalOrigin, readApprovalRequest } from "@/lib/credit-approval-http";
import { dispatchCreditCommunication, getCreditCommunicationState, parseCreditCommunication } from "@/lib/credit-collection-communications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
export async function GET(request: Request, context: Context) {
  try {
    await getMoraActor();
    const openWhatsApp = new URL(request.url).searchParams.get("open") === "whatsapp";
    if (openWhatsApp && !isSameApprovalOrigin(request)) {
      return Response.json({ ok: false, error: "Abre WhatsApp desde FINSER PAY." }, {
        status: 403, headers: approvalPrivateHeaders,
      });
    }
    const { id } = await context.params;
    const state = await getCreditCommunicationState(Number(id));
    if (!openWhatsApp) {
      return Response.json({ ok: true, ...state }, { headers: approvalPrivateHeaders });
    }

    const destination = state.capabilities.whatsappHref;
    if (!destination) {
      return Response.json({ ok: false, error: "El crédito no tiene un celular disponible para este contacto por WhatsApp." }, {
        status: 409, headers: approvalPrivateHeaders,
      });
    }
    return new Response(null, {
      status: 303,
      headers: { ...approvalPrivateHeaders, Location: destination, "Referrer-Policy": "no-referrer" },
    });
  } catch (error) { return approvalErrorResponse(error); }
}
export async function POST(request: Request, context: Context) {
  try {
    const actor = await getMoraActor();
    const input = parseCreditCommunication(await readApprovalRequest(request, { maxBytes: 1500 }));
    const { id } = await context.params;
    const result = await dispatchCreditCommunication(Number(id), input, actor);
    return Response.json({ ok: true, ...result }, { headers: approvalPrivateHeaders });
  } catch (error) { return approvalErrorResponse(error); }
}
