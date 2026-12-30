import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { canUseSellerChat } from "./permission";
import { validDocument } from "./dialogue";
import type { Journal } from "./journal";
import type { PublicReply, SellerChatActor, SellerChatReply, SellerOperations, SellerQuery } from "./types";

const denied = (text: string): PublicReply => ({ status: "blocked", text });
const stale = () => denied("Esta opción venció, cambió o ya se utilizó. Consulta de nuevo antes de confirmar.");
const tokenPattern = /^([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})\.([01])\.([a-f0-9]{64})$/;

export function parseSellerQuery(input: Record<string, unknown>): SellerQuery | null {
  const {intent, documento, token, compromiso} = input;
  if (intent !== "condiciones" && intent !== "ubicacion" && intent !== "prorroga" && intent !== "desistir") return null;
  if (typeof documento !== "string" || !validDocument(documento)) return null;
  if (Object.keys(input).some(k => !["intent","documento","token","compromiso"].includes(k))) return null;
  if (token === undefined) return compromiso === undefined ? {intent, documento} : null;
  if (typeof token !== "string" || !tokenPattern.test(token)) return null;
  if (intent === "prorroga" && compromiso === true) return {intent, documento, token, compromiso};
  return intent === "desistir" && compromiso === undefined ? {intent, documento, token} : null;
}
export async function answerSeller(input: {
  actor: SellerChatActor; query: SellerQuery; session: string; secret: string;
  operations: SellerOperations; journal: Journal;
}): Promise<PublicReply> {
  const {actor, secret, operations, session, journal, query} = input;
  if (!canUseSellerChat(actor) || !session || !secret || !parseSellerQuery({...query}))
    return denied("Vuelve a entrar con tu perfil de vendedor.");
  const { intent, documento, token } = query;
  const id = randomUUID();
  const sign = (domain:string, fields:unknown[]) => createHmac("sha256",secret)
    .update("finser-vendedor-chat/v1/" + domain + "\n" + JSON.stringify(fields)).digest("hex");
  const fingerprint = sign("document",[documento]);
  const match = token?.match(tokenPattern);
  const parent = match?.[1] ?? null;
  const admitted = await journal.begin({actor, id, intent, fingerprint, parent});
  if (admitted === "limited") return denied("Llegaste al límite de consultas. Espera un momento antes de continuar.");
  if (admitted !== "accepted") return stale();
  const issue = (preview: SellerChatReply, index: number) => sign("choice",[
    session,actor.user.id,actor.seller.id,actor.user.aliadoId,actor.seller.sedeId,
    fingerprint,intent,parent ?? id,index,preview.text,preview.fields,preview.choices,
  ]);
  async function run(): Promise<PublicReply> {
    const operation = operations[intent];
    const preview = await operation(actor, documento);
    const choices = preview.choices;
    if (preview.status !== "confirm") {
      if (parent) return stale();
      return {status:preview.status, text:preview.text, fields:preview.fields};
    }
    if ((intent !== "desistir" && intent !== "prorroga") || !choices?.length ||
        choices.length > (intent === "prorroga" ? 2 : 1) || choices.some(c => !c.key || !c.label)) return stale();
    if (!match) return {status:"confirm", text: preview.text, fields:preview.fields,
      choices:choices.map((c,i) => ({label:c.label, token:[id,i,issue(preview,i)].join(".")}))};
    const index = Number(match[2]);
    if (!choices[index] || !timingSafeEqual(Buffer.from(match[3]),Buffer.from(issue(preview,index)))) return stale();
    const result = await operation(actor, documento, choices[index].key);
    if (result.status === "confirm") return stale();
    return {status:result.status, text:result.text, fields:result.fields};
  }
  let reply: PublicReply;
  try {
    reply = await run();
  } catch {
    await journal.end(id,"error");
    if (intent === "condiciones" || intent === "ubicacion") {
      return denied("No pude leer la solicitud en este momento. Abre Solicitudes o vuelve a intentarlo en unos minutos.");
    }
    return denied(parent ? "No pude comprobar el resultado. Revisa el expediente antes de volver a intentarlo."
      : "No pude consultar el expediente en este momento. Inténtalo en unos minutos.");
  }
  await journal.end(id,reply.status);
  return reply;
}
