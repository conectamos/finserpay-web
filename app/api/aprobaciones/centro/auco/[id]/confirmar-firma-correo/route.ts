import { isFinserPayCentralAlly } from "@/lib/aliados";
import { analystCenterErrorResponse, analystCenterPrivateHeaders, requireAnalystCenterActor } from "@/lib/analyst-center-http";
import { getNominalApprovalWorkspaceSessionUser } from "@/lib/auth";
import { confirmAucoHistoricalEmail, inspectAucoHistoricalEmail } from "@/lib/auco/historical-email-signature";
import { origin } from "@/lib/auco/config";
import { CreditApprovalError } from "@/lib/credit-approval-errors";
import { isAdminRole } from "@/lib/roles";

export const runtime="nodejs";
export const dynamic="force-dynamic";
type Context={params:Promise<{id:string}>};
const maxBodyBytes=4096;
const json=(value:unknown)=>Response.json(value,{headers:analystCenterPrivateHeaders});
const invalid=()=>new CreditApprovalError("INVALID_REQUEST","Confirma el correo original del cliente y registra el motivo.",400);

async function selected(request:Request,{params}:Context) {
  const actor=await requireAnalystCenterActor();
  const user=await getNominalApprovalWorkspaceSessionUser();
  if (!user || user.id!==actor.id || !isAdminRole(user.rolNombre) || !isFinserPayCentralAlly(user.aliadoAccesoCodigo)) {
    throw new CreditApprovalError("FORBIDDEN","La revisión de firma por correo requiere una cuenta de Administración Central.",403);
  }
  const url=new URL(request.url);
  const {id}=await params;
  if (url.search || url.hash || url.href.endsWith("?") || !/^[1-9]\d{0,9}$/.test(id) || Number(id)>2147483647) throw invalid();
  return {id:Number(id),actorId:actor.id};
}

async function confirmation(request:Request) {
  if (!request.body || !/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type")??"") ||
      Number(request.headers.get("content-length"))>maxBodyBytes) throw invalid();
  const reader=request.body.getReader();
  const chunks:Uint8Array[]=[];
  let size=0;
  try {
    for (;;) {
      const {value,done}=await reader.read();
      if (done) break;
      size+=value.length;
      if (size>maxBodyBytes) throw invalid();
      chunks.push(value);
    }
    const data=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)));
    if (!data || typeof data!=="object" || Array.isArray(data) || Object.keys(data).length!==4 || data.confirm!==true ||
        typeof data.proof!=="string" || !/^\d{13}\.[a-f0-9]{64}$/.test(data.proof) ||
        typeof data.email!=="string" || data.email.length>254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email) ||
        typeof data.reason!=="string") throw invalid();
    const reason=data.reason.trim();
    if (reason.length<8 || reason.length>500 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(reason)) throw invalid();
    return {proof:data.proof as string,email:data.email as string,reason};
  } catch { throw invalid(); }
  finally { await reader.cancel().catch(()=>undefined); }
}

export async function GET(request:Request,context:Context) {
  try {
    const {id,actorId}=await selected(request,context);
    return json(await inspectAucoHistoricalEmail(id,actorId));
  } catch(error) { return analystCenterErrorResponse(error); }
}

export async function POST(request:Request,context:Context) {
  try {
    const {id,actorId}=await selected(request,context);
    if (request.headers.get("origin")!==origin || ![null,"same-origin"].includes(request.headers.get("sec-fetch-site"))) {
      throw new CreditApprovalError("INVALID_ORIGIN","Origen no permitido.",403);
    }
    const {proof,email,reason}=await confirmation(request);
    return json(await confirmAucoHistoricalEmail(id,actorId,proof,email,reason));
  } catch(error) { return analystCenterErrorResponse(error); }
}
