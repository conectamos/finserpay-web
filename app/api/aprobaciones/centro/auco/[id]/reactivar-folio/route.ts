import { analystCenterErrorResponse, analystCenterPrivateHeaders, requireAnalystCenterActor } from "@/lib/analyst-center-http";
import { origin } from "@/lib/auco/config";
import { inspectAucoReactivation, reactivateAucoSignature, type ReactivationConfirmation } from "@/lib/auco/signature-reactivation";
import { CreditApprovalError } from "@/lib/credit-approval-errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params:Promise<{id:string}> };
const invalid = () => new CreditApprovalError("INVALID_REQUEST","Confirma el mismo cliente, WhatsApp y motivo de reactivación.",400);
const json = (value:unknown) => Response.json(value,{headers:analystCenterPrivateHeaders});

async function selected(request:Request, {params}:Context) {
  const actor = await requireAnalystCenterActor();
  const {id} = await params;
  const url = new URL(request.url);
  if (url.search || url.hash || url.href.endsWith("?") || !/^[1-9]\d{0,9}$/.test(id) || Number(id)>2147483647) throw invalid();
  return {id:Number(id),actorId:actor.id};
}

async function confirmation(request:Request):Promise<ReactivationConfirmation> {
  if (!request.body || !/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type")??"") ||
      Number(request.headers.get("content-length"))>4096) throw invalid();
  const reader = request.body.getReader();
  const chunks:Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const {value,done} = await reader.read();
      if (done) break;
      size += value.length;
      if (size>4096) throw invalid();
      chunks.push(value);
    }
    const data = JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)));
    if (!data || typeof data!=="object" || Array.isArray(data) || Object.keys(data).length!==5 ||
        data.confirm!==true || data.sameCustomer!==true || typeof data.suffix!=="string" || !/^\d{4}$/.test(data.suffix) ||
        typeof data.proof!=="string" || !/^\d{13}\.[a-f0-9]{64}$/.test(data.proof) || typeof data.reason!=="string" ||
        data.reason.trim().length<8 || data.reason.length>500 || /\p{Cc}/u.test(data.reason)) throw invalid();
    return {proof:data.proof,suffix:data.suffix,reason:data.reason.trim(),confirm:true,sameCustomer:true};
  } catch { throw invalid(); }
  finally { await reader.cancel().catch(()=>undefined); }
}

export async function GET(request:Request,context:Context) {
  try {
    const {id,actorId} = await selected(request,context);
    return json(await inspectAucoReactivation(id,actorId));
  } catch(error) { return analystCenterErrorResponse(error); }
}

export async function POST(request:Request,context:Context) {
  try {
    const {id,actorId} = await selected(request,context);
    if (request.headers.get("origin")!==origin || ![null,"same-origin"].includes(request.headers.get("sec-fetch-site"))) {
      throw new CreditApprovalError("INVALID_ORIGIN","Origen no permitido.",403);
    }
    return json(await reactivateAucoSignature(id,actorId,await confirmation(request)));
  } catch(error) { return analystCenterErrorResponse(error); }
}
