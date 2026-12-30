import { cookies } from "next/headers";
import { createHmac } from "node:crypto";
import { assertAttentionOrigin, attentionJson, readAttentionJson } from "@/lib/atencion-http";
import { getSessionUser } from "@/lib/auth";
import { getSellerSessionUser } from "@/lib/seller-auth";
import { APPROVAL_ANALYST_SESSION_COOKIE_NAME, APPROVAL_ACCESS_COOKIE_NAME,
  APPROVAL_SHARED_COOKIE_NAME, SELLER_SESSION_COOKIE_NAME, SESSION_COOKIE_NAME } from "@/lib/session";
import { canUseSellerChat, sellerChatEnabled, sellerChatProfile } from "@/lib/vendedor-chat/permission";
import { sellerJournal } from "@/lib/vendedor-chat/journal";
import { answerSeller, parseSellerQuery } from "@/lib/vendedor-chat/service";
import { consultarEstudio } from "@/lib/vendedor-chat/estudio";
import { gestionarDesistimiento } from "@/lib/vendedor-chat/desistir";
import { gestionarProrroga } from "@/lib/vendedor-chat/prorroga";
import prisma from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const failure = (status: number, text: string) => attentionJson({status:"blocked", text},status);
const denied = () => failure(403,"Abre tu perfil de vendedor y vuelve a intentarlo.");

export async function POST(req: Request) {
  if (!sellerChatEnabled()) return failure(404,"El asistente no está habilitado.");
  try { assertAttentionOrigin(req); } catch { return denied(); }
  try {
    const jar = await cookies();
    const account = jar.get(SESSION_COOKIE_NAME)?.value, profile = jar.get(SELLER_SESSION_COOKIE_NAME)?.value;
    if (!account || !profile || [APPROVAL_ANALYST_SESSION_COOKIE_NAME, APPROVAL_ACCESS_COOKIE_NAME,
      APPROVAL_SHARED_COOKIE_NAME].some(name => jar.has(name))) return denied();
    const user = await getSessionUser({readOnly:true});
    const seller = user && await getSellerSessionUser(user);
    if (!user || !seller || !canUseSellerChat({user,seller}) ||
        req.headers.get("x-finser-perfil") !== sellerChatProfile({user,seller})) return denied();
    const data = await readAttentionJson(req,{maxBytes:1024}).catch(() => null);
    const secret = process.env.SESSION_SECRET ?? process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET;
    if (data?.action === "chat-memory" && Object.keys(data).length === 1) {
      if (!secret) return failure(503,"No pude recuperar la conversación.");
      // Dedicated to tab history, never accepted by the query or confirmation path.
      const key = createHmac("sha256",secret).update("finser-vendedor-chat/v1/history\n")
        .update(JSON.stringify([account,profile,sellerChatProfile({user,seller})])).digest("hex");
      return attentionJson({key});
    }
    const query = data && parseSellerQuery(data);
    if (!query) return failure(400,"Verifica la cédula y la opción seleccionada.");
    if (!secret) return failure(503,"El asistente aún no está disponible.");
    const result = await answerSeller({
      actor:{user,seller}, query, secret, session:JSON.stringify([account,profile]),
      journal:sellerJournal(prisma),
      operations:{
        condiciones:(a,d) => consultarEstudio(a,d,"condiciones"),
        ubicacion:(a,d) => consultarEstudio(a,d,"ubicacion"),
        desistir:gestionarDesistimiento,
        prorroga:gestionarProrroga,
      },
    });
    return attentionJson(result);
  } catch {
    return failure(503,"No pude verificar el resultado. Revisa la solicitud antes de repetir una gestión.");
  }
}
