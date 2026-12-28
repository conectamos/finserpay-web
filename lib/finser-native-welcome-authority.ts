import "server-only";
import { createHash } from "node:crypto";
import type { Prisma } from "@/app/generated/prisma/client";
import { getAucoEvidenceForCredit } from "./auco/evidence";
import { readInitialAucoCreditDocument } from "./auco/credit-close";
import { openReceipt, type Row } from "./auco/record";
import { normalizeColombianMobile } from "./dapta-welcome";
import { META_AUTOMATION_SCOPE, type MetaAutomationEnv } from "./whatsapp-automation-meta-config";
import { sendNativeWelcomePlan, validateNativeWelcomePlanAuthority, type NativeWelcomePlanAuthority, type NativeWelcomePlanSource } from "./finser-native-welcome-plan";

export const WELCOME_WHATSAPP_OPT_IN = "AUTORIZO A FINSER PAY A ENVIARME POR WHATSAPP MI PLAN DE PAGOS Y LOS AVISOS DE MI CRÉDITO";
const WELCOME_WINDOW_MS = 15 * 60_000;
const OPT_IN_WINDOW_MS = 15 * 86_400_000;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const iso = (value: Date | string | null) => value == null ? null : new Date(value).toISOString();
const calendar = (value: Date | string | null) => iso(value)?.slice(0, 10) ?? null;
type WelcomeDb = Pick<Prisma.TransactionClient, "$queryRawUnsafe">;
type WelcomeDatabase = Pick<typeof import("./prisma").default, "$queryRawUnsafe" | "$transaction">;

type Control = { scopeRef: string; pausedAt: Date; revision: string; approval: string };
type Credit = {
  id: number; folio: string; clienteNombre: string; clienteDocumento: string | null; clienteTelefono: string | null;
  imei: string; deviceUid: string; referenciaEquipo: string | null; sede: string; createdAt: Date;
  contratoAceptadoAt: Date | null; pagareAceptadoAt: Date | null; estado: string; deliverableReady: boolean;
  contratoSnapshot: unknown; planCapitalVigente: unknown; montoCredito: number; valorCuota: number;
  plazoMeses: number | null; frecuenciaPago: NativeWelcomePlanSource["plan"]["frecuenciaPago"];
  fechaPrimerPago: Date | null; fechaProximoPago: Date | null; pazYSalvoEmitidoAt: Date | null; visibleNumber: string;
};
type Grant = { conversationId: string; messageId: string; metaWamid: string; sentAt: Date; text: string; direction: string; metaPhoneNumberId: string | null };

export function validWelcomeWhatsAppGrant(grants: readonly Grant[], createdAt: string, pausedAt: string, now: Date): string | null {
  const [grant, previous] = grants;
  if (!grant || grant.direction !== "inbound" || grant.metaPhoneNumberId !== META_AUTOMATION_SCOPE.phoneNumberId ||
    !/^wamid\.[A-Za-z0-9_+/=.-]+$/.test(grant.metaWamid ?? "") ||
    grant.text.normalize("NFC").trim().replace(/\s+/g, " ").toUpperCase() !== WELCOME_WHATSAPP_OPT_IN) return null;
  const grantedAt = iso(grant.sentAt);
  if (!grantedAt || (previous && iso(previous.sentAt) === grantedAt) || grantedAt > createdAt ||
    now.getTime() - Date.parse(grantedAt) > OPT_IN_WINDOW_MS || grantedAt < pausedAt) return null;
  return grantedAt;
}

async function control(db: WelcomeDb, env: MetaAutomationEnv, lock: boolean): Promise<Control | null> {
  const channelId = env.DAPTA_ATTENTION_AGENT_CHANNEL_ID;
  if (!channelId) return null;
  const rows = await db.$queryRawUnsafe<Control[]>(`SELECT g.scope_ref AS "scopeRef",g.paused_at AS "pausedAt",g.owner_revision AS revision,g.owner_approval_digest AS approval
    FROM movil_collections_live.control g JOIN movil_collections_live.scope s ON s.scope_ref=g.scope_ref AND s.owner_revision=g.owner_revision AND s.proof_digest=g.proof_digest
    WHERE g.mode='live' AND g.conflict_at IS NULL AND g.paused_at IS NOT NULL AND s.revoked_at IS NULL AND s.valid_until>clock_timestamp()
    AND NOT movil_collections_live.diana_conflict(g.scope_ref)
    AND g.agent_id='6f9560ec-dcfd-4725-bf61-27cd8d528a1c' AND g.workspace_id='7496b9a3-2fe6-4e28-8411-7d54ee788b2c'
    AND g.agent_channel_id=$1 AND s.phone_number_id=$2 AND s.waba_id=$3 ${lock ? "FOR SHARE OF g,s" : ""}`, channelId, META_AUTOMATION_SCOPE.phoneNumberId, META_AUTOMATION_SCOPE.wabaId);
  return rows.length === 1 && /^[a-f0-9]{64}$/.test(rows[0].approval) ? rows[0] : null;
}

async function loadSource(db: WelcomeDb, creditId: number, now: Date, env: MetaAutomationEnv, lock = false): Promise<NativeWelcomePlanSource | null> {
  const owner = await control(db, env, lock);
  if (!owner) return null;
  const [credit] = await db.$queryRawUnsafe<Credit[]>(`SELECT c.id,c.folio,c."clienteNombre",c."clienteDocumento",c."clienteTelefono",
    c.imei,c."deviceUid",c."referenciaEquipo",s.nombre AS sede,c."createdAt",c."contratoAceptadoAt",c."pagareAceptadoAt",c.estado,c."deliverableReady",
    c."contratoSnapshot",c."planCapitalVigente",c."montoCredito",c."valorCuota",c."plazoMeses",c."frecuenciaPago",c."fechaPrimerPago",c."fechaProximoPago",c."pazYSalvoEmitidoAt",
    coalesce(nullif(btrim(r."numeroCredito"),''),c.folio) AS "visibleNumber" FROM public."Credito" c JOIN public."Sede" s ON s.id=c."sedeId"
    LEFT JOIN public."CreditSadminRegistration" r ON r."creditoId"=c.id AND r."numeroCreditoConfirmado"=true
    WHERE c.id=$1 ${lock ? "FOR UPDATE OF c" : ""}`, creditId);
  if (!credit || credit.estado !== "ENTREGABLE" || !credit.deliverableReady || credit.pazYSalvoEmitidoAt || !credit.clienteDocumento || !credit.fechaPrimerPago || !credit.plazoMeses) return null;
  const createdAt = iso(credit.createdAt), pausedAt = iso(owner.pausedAt), contractAt = iso(credit.contratoAceptadoAt), pagareAt = iso(credit.pagareAceptadoAt);
  if (!createdAt || !pausedAt || !contractAt || !pagareAt || createdAt < pausedAt || now.getTime() - Date.parse(createdAt) > WELCOME_WINDOW_MS || Date.parse(createdAt) > now.getTime()) return null;
  const phone = normalizeColombianMobile(credit.clienteTelefono);
  if (!phone) return null;

  // The current official AUCO receipt binds the signed identity, credit and
  // actually approved WhatsApp contact. A phone typed by a seller is insufficient.
  const [row] = await db.$queryRawUnsafe<Row[]>(`SELECT * FROM public."AucoFactoryProcess" WHERE "creditoId"=$1 AND state='SIGNED' ${lock ? "FOR SHARE" : ""}`, creditId);
  if (!row || !await readInitialAucoCreditDocument(credit, db)) return null;
  const evidence = await getAucoEvidenceForCredit(creditId, db);
  const receipt = openReceipt(row);
  if (!evidence?.identityApproved || evidence.channel !== "whatsapp" || !evidence.identityApprovedAt || !evidence.completedAt ||
    normalizeColombianMobile(receipt.destination?.phone ?? receipt.phone) !== phone || evidence.documentNumber !== credit.clienteDocumento || evidence.processUuid !== row.processUuid) return null;

  // Do not reuse a later inbound or an older grant across a new recipient.
  // The exact latest inbound must be an explicit opt-in from the bound Meta
  // contact. Any newer inbound makes this particular evidence insufficient.
  const conversations = await db.$queryRawUnsafe<{ id: string }[]>(`SELECT c.id FROM public."AttentionConversation" c
    JOIN public."AttentionMetaBinding" b ON b."conversationId"=c.id
    WHERE b."phoneNumberId"=$1 AND b."wabaId"=$2 AND b."contactId"=$3 AND c.phone='+'||$3 AND c."metaManaged"=true AND c.channel='whatsapp'
    AND (c."linkedCreditId" IS NULL OR c."linkedCreditId"=$4) ${lock ? "FOR UPDATE OF c" : ""}`, META_AUTOMATION_SCOPE.phoneNumberId, META_AUTOMATION_SCOPE.wabaId, phone, creditId);
  if (conversations.length !== 1) return null;
  const messages = await db.$queryRawUnsafe<Grant[]>(`SELECT id AS "messageId","conversationId","metaWamid","sentAt",text,direction,"metaPhoneNumberId" FROM public."AttentionMessage"
    WHERE "conversationId"=$1::uuid AND direction='inbound' ORDER BY "sentAt" DESC,id DESC LIMIT 2`, conversations[0].id);
  const grantedAt = validWelcomeWhatsAppGrant(messages, createdAt, pausedAt, now);
  if (!grantedAt) return null;
  const grant = messages[0];

  const payments = await db.$queryRawUnsafe<{ valor: number; fechaAbono: Date }[]>(`SELECT valor,"fechaAbono" FROM public."CreditoAbono" WHERE "creditoId"=$1 AND estado<>'ANULADO' ORDER BY "fechaAbono",id`, creditId);
  const revisionRef = hash({ capital: credit.planCapitalVigente, payments, cuota: credit.valorCuota, first: credit.fechaPrimerPago, next: credit.fechaProximoPago, owner: owner.revision, approval: owner.approval });
  const validUntil = new Date(Math.min(Date.parse(grantedAt) + OPT_IN_WINDOW_MS, Date.parse(createdAt) + WELCOME_WINDOW_MS)).toISOString();
  return {
    scopeRef: owner.scopeRef, exclusiveWelcomeAuthority: true, ownerApprovedAt: pausedAt, cutoverAt: pausedAt,
    credit: { id: credit.id, folio: credit.folio, displayNumber: credit.visibleNumber, customerName: credit.clienteNombre, document: credit.clienteDocumento,
      phone, sede: credit.sede, equipment: credit.referenciaEquipo || credit.imei, createdAt, activatedAt: createdAt, formalizationVerifiedAt: evidence.completedAt.toISOString(),
      contractAcceptedAt: contractAt, pagareAcceptedAt: pagareAt, state: "ENTREGABLE", deliverableReady: true, origin: "individual-new-origination" },
    contact: { reference: hash({ process: row.processUuid, revision: row.revision, phone }), creditId, phone, verifiedAt: evidence.identityApprovedAt.toISOString(), validUntil, verified: true },
    consent: { reference: hash({ id: grant.messageId, wamid: grant.metaWamid, conversationId: grant.conversationId }), creditId, phone, grantedAt, validUntil, channel: "whatsapp", purpose: "credit-welcome-and-servicing", revoked: false },
    plan: { planCapitalVigente: credit.planCapitalVigente, montoCredito: Number(credit.montoCredito), valorCuota: Number(credit.valorCuota), plazoMeses: credit.plazoMeses,
      frecuenciaPago: credit.frecuenciaPago, fechaPrimerPago: calendar(credit.fechaPrimerPago)!, fechaProximoPago: calendar(credit.fechaProximoPago),
      abonos: payments.map(row => ({ valor: Number(row.valor), fechaAbono: row.fechaAbono })), today: new Date(now.getTime() - 5 * 3_600_000).toISOString().slice(0, 10), settled: false, revisionRef },
  };
}

export async function tryNativeCreditWelcome(creditId: number, env: MetaAutomationEnv, fetcher?: typeof fetch, database?: WelcomeDatabase): Promise<"unavailable" | "accepted" | "failed" | "unknown"> {
  const db = database ?? (await import("./prisma")).default;
  // A missing source leaves the preexisting welcome policy in place. Once the
  // new provider flow is selected, propagation of its outcome is final.
  const source = await loadSource(db, creditId, new Date(), env).catch(() => null);
  if (!source) return "unavailable";
  const result = await sendNativeWelcomePlan(creditId, {
    existingReservation: async (key) => (await db.$queryRawUnsafe<{ id: string }[]>(`SELECT id FROM public."WhatsAppAutomationMetaOutbox" WHERE "operationKey"=$1 LIMIT 1`, key)).length ? "existing" : "absent",
    loadSource: (id) => loadSource(db, id, new Date(), env),
    withAuthoritativeGuard: <T>(authority: NativeWelcomePlanAuthority, send: () => Promise<T>) => db.$transaction(async tx => {
      await tx.$queryRawUnsafe(`SELECT set_config('lock_timeout','3000ms',true)`);
      const fresh = await loadSource(tx, authority.creditId, new Date(), env, true);
      if (!fresh || !validateNativeWelcomePlanAuthority(fresh, authority, new Date())) throw new Error("WELCOME_PLAN_AUTHORITY_REVOKED");
      return send();
    }, { isolationLevel: "ReadCommitted", timeout: 30_000, maxWait: 5_000 }),
  }, { env, fetcher, database: db });
  return result.status;
}
