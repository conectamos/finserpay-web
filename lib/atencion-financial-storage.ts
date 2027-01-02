import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { AttentionError, assertAttentionActor, attentionUuid } from "./atencion-core";
import { attentionPhoneSql, resolveAttentionCreditIdentity } from "./atencion-classification";
import { extensionEligibility, financialDay, financialPlan, parseAttentionExtension } from "./atencion-financial-core";
import { colombiaDateKey } from "./colombia-date";
import { readAuditedReceiptAllocation } from "./credit-audit-receipt";
import { isWompiEarlyPayoffIntent } from "./wompi-early-payoff-intent";
import type { ClientPaymentReceiptPdfInput } from "./client-payment-receipt-pdf";
import type { AttentionActor } from "./atencion-types";
import type { AttentionDatabase, AttentionDb } from "./atencion-storage";
import type { MetaReply } from "./atencion-meta-storage";
import type { AttentionExtensionInput, AttentionExtensionResult, AttentionFinancial, AttentionFinancialCredit } from "./atencion-financial-types";
import { CreditApprovalError } from "./credit-approval-errors";
import { readMoraProrrogaCompliance, moraComplianceMessage } from "./mora-extension-compliance";

type Conversation = { id: string; phone: string | null; linkedCreditId: number | null; version: number };
type Credit = { id: number; folio: string; clienteNombre: string; clienteDocumento: string | null; clienteTipoDocumento: string | null; clienteTelefono: string | null; estado: string;
  montoCredito: number; valorCuota: number; plazoMeses: number | null; frecuenciaPago: string | null; fechaPrimerPago: Date | string | null;
  fechaProximoPago: Date | string | null; planCapitalVigente: unknown; pazYSalvoEmitidoAt: Date | string | null };
type Payment = { id: number; creditoId: number; valor: number; fechaAbono: Date | string; createdAt: Date | string; metodoPago: string; observacion: string | null };
export type AttentionReceiptCredit = Credit;
export type AttentionReceiptPayment = Payment;
type OpenExtension = { id: string; creditoId: number; type: string; status: string; version: number; expiresOn: Date | string | null };
type PrincipalQuote = { saldoCapitalAntes: number; saldoCapitalDespues: number; abonoCapital: number; cuotasEliminadas: number };
const options = { isolationLevel: "ReadCommitted" as const, timeout: 30000, maxWait: 10000 };
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const iso = (value: Date | string) => new Date(value).toISOString();
const optionalTable = async (db: AttentionDb, name: string) => (await db.$queryRawUnsafe<{ ready: boolean }[]>(`SELECT to_regclass($1) IS NOT NULL AS ready`, `public."${name}"`))[0]?.ready === true;

/** The financial capability is only for the actor's current conversation, never an arbitrary credit lookup. */
async function scoped(db: AttentionDb, actor: AttentionActor, id: string, lock = false) {
  assertAttentionActor(actor); attentionUuid(id);
  const [user] = await db.$queryRawUnsafe<{ name: string; role: string }[]>(`SELECT u.nombre AS name,upper(trim(r.nombre)) AS role FROM "Usuario" u
    JOIN "Rol" r ON r.id=u."rolId" JOIN "Sede" s ON s.id=u."sedeId" JOIN "Aliado" a ON a.id=s."aliadoId"
    WHERE u.id=$1 AND u.activo=true AND s.activa=true AND a.activo=true AND upper(trim(a.codigo))='FINSERPAY'
      AND u."sedeId"=$2 AND s."aliadoId"=$3 FOR SHARE OF u,r,s,a`, actor.userId, actor.sedeId, actor.aliadoId);
  if (user?.role !== (actor.central ? "ADMIN" : "ANALISTA_APROBACION")) throw new AttentionError("La cuenta de atención ya no está autorizada.", 403);
  const [conversation] = await db.$queryRawUnsafe<Conversation[]>(`SELECT c.id,c.phone,c."linkedCreditId",c.version FROM "AttentionConversation" c
    WHERE c.id=$1::uuid AND ($2::boolean OR (c."assigneeUserId"=$3 AND c."assigneeKey"=$4 AND c."assigneeSellerId" IS NULL))
    ${lock ? "FOR UPDATE OF c" : "FOR SHARE OF c"}`, id, actor.central, actor.userId, actor.key);
  if (!conversation) throw new AttentionError("Conversación no encontrada o no autorizada.", 404);
  return { conversation, actor: { ...actor, name: user.name } };
}
const creditColumns = `c.id,c.folio,c."clienteNombre",c."clienteDocumento",c."clienteTelefono",to_jsonb(c)->>'clienteTipoDocumento' AS "clienteTipoDocumento",c.estado,
    c."montoCredito",c."valorCuota",c."plazoMeses",c."frecuenciaPago",c."fechaPrimerPago",c."fechaProximoPago",c."pazYSalvoEmitidoAt",to_jsonb(c)->'planCapitalVigente' AS "planCapitalVigente"
  `;
async function matchedCredits(db: AttentionDb, conversation: Conversation, lock = false) {
  const records = conversation.phone ? await db.$queryRawUnsafe<Credit[]>(`SELECT ${creditColumns}
    FROM "Credito" c WHERE ${attentionPhoneSql("c")}=$1 ORDER BY c.id LIMIT 101 ${lock ? "FOR UPDATE OF c" : "FOR SHARE OF c"}`, conversation.phone) : [];
  if (records.length > 100) return { credits: [], blockedReason: "Hay demasiadas coincidencias. Administración debe verificar el vínculo del crédito." };
  const identity = resolveAttentionCreditIdentity(conversation, records);
  const credits = records.filter(row => identity.creditIds.includes(row.id)).map(row => ({ ...row, montoCredito: Number(row.montoCredito), valorCuota: Number(row.valorCuota) }));
  const blockedReason = credits.length ? null : identity.classification.status === "ambiguous" ? "El teléfono corresponde a varias identidades. Administración debe verificar el vínculo del crédito."
    : identity.classification.status === "unverified" ? "No se pudo verificar un crédito para este contacto." : "Este contacto no tiene un crédito asociado.";
  return { credits, blockedReason };
}
async function payments(db: AttentionDb, ids: number[], lock = false) {
  if (!ids.length) return [];
  const rows = await db.$queryRawUnsafe<Payment[]>(`SELECT id,"creditoId",valor,"fechaAbono","createdAt","metodoPago",observacion FROM "CreditoAbono"
    WHERE "creditoId"=ANY($1::integer[]) AND upper(trim(estado))='ACTIVO' AND "anuladoAt" IS NULL AND valor>0
    ORDER BY "fechaAbono" DESC,id DESC ${lock ? "FOR SHARE" : ""}`, ids);
  return rows.map(row => ({ ...row, valor: Number(row.valor) }));
}
async function numbers(db: AttentionDb, credits: Credit[]) {
  const result = new Map(credits.map(c => [c.id, c.folio]));
  if (credits.length && await optionalTable(db, "CreditSadminRegistration")) {
    const rows = await db.$queryRawUnsafe<{ creditoId: number; numeroCredito: string }[]>(`SELECT "creditoId","numeroCredito" FROM "CreditSadminRegistration" WHERE "creditoId"=ANY($1::int[]) AND "numeroCreditoConfirmado"=true AND "numeroCredito" IS NOT NULL`, credits.map(c => c.id));
    for (const row of rows) if (row.numeroCredito.trim()) result.set(row.creditoId, row.numeroCredito.trim());
  }
  return result;
}
// Reuse the same nominal actor, exact financial identity and active payment
// boundary in credit-backed template operations; no generic credit capability.
export { scoped as attentionFinancialScope, matchedCredits as attentionFinancialCredits,
  payments as attentionFinancialPayments, numbers as attentionFinancialCreditNumbers };
async function financialAudit(db: AttentionDb, actor: AttentionActor, conversationId: string, action: string, metadata: object) {
  await db.$queryRawUnsafe(`INSERT INTO "AttentionAudit"("conversationId","userId","sellerId",action,metadata) VALUES($1::uuid,$2,NULL,$3,$4::jsonb) RETURNING id`, conversationId, actor.userId, action, JSON.stringify(metadata));
}
async function requireMoraSchema(db: AttentionDb) {
  if (!await optionalTable(db, "CreditMoraExceptionRequest") || !await optionalTable(db, "CreditMoraExceptionEvent")) throw new AttentionError("La preparación de prórrogas está pendiente.", 503);
}
const managementColumns = ["id", "creditoId", "action", "actedAt", "responsibleUserId", "responsibleName", "result", "comment", "nextFollowUpAt", "managementStatus", "actorUserId", "actorName", "idempotencyKey", "requestHash", "resultCode", "agreementDate", "agreementAmount"];
async function requireManagementSchema(db: AttentionDb) {
  const [schema] = await db.$queryRawUnsafe<{ count: number; commentReady: boolean }[]>(`SELECT count(*)::int AS count,
    bool_or(column_name='comment' AND (data_type='text' OR character_maximum_length>=3000)) AS "commentReady"
    FROM information_schema.columns WHERE table_schema='public' AND table_name='CreditMoraManagementEvent' AND column_name=ANY($1::text[])`, managementColumns);
  if (schema?.count !== managementColumns.length || schema.commentReady !== true) throw new AttentionError("La preparación del historial de Gestión de cartera está pendiente.", 503);
}
/** UUIDv5 in a private namespace, independent of the user-supplied request UUID. */
function extensionManagementKey(extensionId: string) {
  const namespace = Buffer.from("24479c456599491296a0c02d30796cd9", "hex");
  const bytes = createHash("sha1").update(namespace).update(`attention:extension-management:${extensionId}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50; bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
async function recordedManagement(db: AttentionDb, extensionId: string, creditId: number): Promise<AttentionExtensionResult["management"]> {
  if (!await optionalTable(db, "CreditMoraManagementEvent")) return undefined;
  const [event] = await db.$queryRawUnsafe<{ id: string; creditoId: number; nextFollowUpAt: Date | string }[]>(`SELECT id,"creditoId","nextFollowUpAt" FROM "CreditMoraManagementEvent" WHERE "idempotencyKey"=$1::uuid AND "creditoId"=$2`, extensionManagementKey(extensionId), creditId);
  return event ? { id: event.id, creditId: event.creditoId, nextFollowUpAt: iso(event.nextFollowUpAt) } : undefined;
}
function extensionFollowUp(promiseDate: string) {
  // Colombia is UTC-05:00. Start at 08:00 local, then advance the calendar day.
  const date = new Date(`${promiseDate}T13:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date;
}
const managementDate = (value: string) => value.split("-").reverse().join("/");
async function receiptData(db: AttentionDb, actor: AttentionActor, conversationId: string, creditId: number, expectedPaymentId?: number, expectedVersion?: number) {
  const scope = await scoped(db, actor, conversationId);
  if (expectedVersion !== undefined && scope.conversation.version !== expectedVersion) throw new AttentionError("La conversación cambió. Actualiza antes de enviar.", 409);
  const match = await matchedCredits(db, scope.conversation);
  const credit = match.credits.find(c => c.id === creditId);
  if (!credit) throw new AttentionError("El crédito no corresponde a la identidad verificada de este chat.", 404);
  const active = await payments(db, [creditId], true), payment = active[0];
  if (!payment) throw new AttentionError("Este crédito no tiene un pago válido para generar el recibo.", 404);
  if (expectedPaymentId !== undefined && payment.id !== expectedPaymentId) throw new AttentionError("El último pago cambió. Revisa el recibo actualizado antes de enviarlo.", 409);
  return { ...scope, credit, payment, active };
}

/** Official receipt projection, shared by nominal readers and independently scoped system jobs. No actor or writes. */
export async function buildAttentionPaymentReceiptPdfInput(db: AttentionDb, credit: Credit, payment: Payment, active: Payment[]) {
  let principal: PrincipalQuote | null = null;
  if (await optionalTable(db, "CreditPrincipalPaymentRevision")) {
    const [revision] = await db.$queryRawUnsafe<{ resultado: { quote?: PrincipalQuote } }[]>(`SELECT resultado FROM "CreditPrincipalPaymentRevision" WHERE "creditoId"=$1 AND "abonoId"=$2 LIMIT 1`, credit.id, payment.id);
    if (revision) {
      principal = revision.resultado?.quote || null;
      if (!principal || ![principal.saldoCapitalAntes, principal.saldoCapitalDespues, principal.abonoCapital, principal.cuotasEliminadas].every(v => typeof v === "number" && Number.isFinite(v) && v >= 0) || Math.round(principal.abonoCapital * 100) !== Math.round(payment.valor * 100)) throw new AttentionError("El recibo de capital requiere revisar su desglose registrado.", 409);
    }
  }
  const audited = await readAuditedReceiptAllocation(db as Parameters<typeof readAuditedReceiptAllocation>[0], credit.id, payment.id, active.map(p => ({ id: p.id, valor: p.valor, fechaAbono: new Date(p.fechaAbono) })));
  let earlyPayoff = /LIQUIDACI(?:O|Ó)N\s+ANTICIPADA/i.test(payment.observacion || "");
  if (!earlyPayoff && await optionalTable(db, "WompiPaymentIntent")) {
    const [intent] = await db.$queryRawUnsafe<{ cuotaNumeros: unknown; reference: string }[]>(`SELECT "cuotaNumeros",reference FROM "WompiPaymentIntent" WHERE "creditoId"=$1 AND "processedAbonoId"=$2 ORDER BY "createdAt" DESC LIMIT 1`, credit.id, payment.id);
    earlyPayoff = !!intent && isWompiEarlyPayoffIntent(intent.cuotaNumeros, intent.reference);
  }
  const at = new Date(payment.fechaAbono).getTime();
  const through = active.filter(p => new Date(p.fechaAbono).getTime() < at || new Date(p.fechaAbono).getTime() === at && p.id <= payment.id);
  const last = [...active].sort((a,b) => new Date(b.fechaAbono).getTime()-new Date(a.fechaAbono).getTime() || b.id-a.id)[0];
  const closesCredit = Boolean(last?.id === payment.id && credit.pazYSalvoEmitidoAt);
  const pdf: ClientPaymentReceiptPdfInput = {
    receiptNumber: `RP-${credit.folio}-${payment.id}`, documentCreatedAt: new Date(payment.createdAt), paymentDate: new Date(payment.fechaAbono), paymentMethod: payment.metodoPago, paymentAmount: payment.valor,
    clientName: credit.clienteNombre, clientDocument: credit.clienteDocumento || "", creditFolio: credit.folio, numeroCreditoVisible: (await numbers(db, [credit])).get(credit.id),
    totalPaidThroughPayment: through.reduce((sum,p) => sum+p.valor,0), paymentSequence: through.length,
    paymentType: principal ? "PRINCIPAL" : audited ? "AUDITED_RECONCILIATION" : earlyPayoff ? "EARLY_PAYOFF" : "PAYMENT",
    principalPayment: principal ? { capitalBefore: principal.saldoCapitalAntes, capitalAfter: principal.saldoCapitalDespues, capitalApplied: principal.abonoCapital, eliminatedInstallments: principal.cuotasEliminadas } : undefined,
    auditedPayment: audited ? { document: audited.document, ordinaryInstallment: audited.ordinaryInstallment, extraordinaryPrincipal: audited.extraordinaryPrincipal,
      additionalInterest: audited.additionalInterest, lateFee: audited.lateFee, otherCharges: audited.otherCharges, sourceType: audited.sourceType, sourceComponents: audited.sourceComponents } : undefined,
    creditClosed: closesCredit, settledAt: closesCredit ? new Date(credit.pazYSalvoEmitidoAt!) : null,
  };
  return { pdf, fileName: `recibo-pago-${credit.id}-${payment.id}.pdf` };
}

export function createAttentionFinancialStore(database: AttentionDatabase, settings: { now?: () => Date } = {}) {
  const now = settings.now ?? (() => new Date());
  const transact = <T>(fn: (db: AttentionDb) => Promise<T>) => database.$transaction(fn, options);
  return {
    async get(actor: AttentionActor, conversationId: string): Promise<AttentionFinancial> {
      return transact(async db => {
        const scope = await scoped(db, actor, conversationId), match = await matchedCredits(db, scope.conversation);
        await requireMoraSchema(db);
        const allPayments = await payments(db, match.credits.map(c => c.id)), labels = await numbers(db, match.credits);
        const open = match.credits.length ? await db.$queryRawUnsafe<OpenExtension[]>(`SELECT id,"creditoId",type,status,version,"expiresOn" FROM "CreditMoraExceptionRequest" WHERE "creditoId"=ANY($1::int[]) AND status IN ('PENDING','APPROVED')`, match.credits.map(c => c.id)) : [];
        const credits: AttentionFinancialCredit[] = await Promise.all(match.credits.map(async credit => {
          const abonos = allPayments.filter(p => p.creditoId === credit.id), planCredit = { ...credit, abonos };
          const plan = financialPlan(planCredit, now());
          const state = !plan ? "NO_VERIFICADO" : plan.saldoPendiente <= 0 ? "PAGADO" : plan.estadoPago === "MORA" ? "EN_MORA" : "AL_DIA";
          const payment = abonos[0];
          const compliance=await readMoraProrrogaCompliance(db,credit.id,now(),actor.central);
          const extension=extensionEligibility(planCredit, open.find(e => e.creditoId === credit.id) || null, now());
          return { id: credit.id, number: labels.get(credit.id)!, state, extension: {...extension,compliance,
            ...(compliance.phase!=='NONE'?{canGrant:false,blockedReason:moraComplianceMessage(compliance),choices:[]}: {})},
            lastPayment: payment ? { id: payment.id, date: iso(payment.fechaAbono), amount: payment.valor, method: payment.metodoPago, receiptAvailable: true } : null };
        }));
        await financialAudit(db, scope.actor, conversationId, "FINANCIAL_VIEWED", { creditIds: credits.map(c => c.id) });
        return { credits, version: scope.conversation.version, blockedReason: match.blockedReason };
      });
    },
    async grant(actor: AttentionActor, conversationId: string, raw: AttentionExtensionInput): Promise<AttentionExtensionResult> {
      const input = parseAttentionExtension(raw as unknown as Record<string, unknown>), fingerprint = digest({ conversationId, input, actorKey: actor.key });
      return transact(async db => {
        const scope = await scoped(db, actor, conversationId, true); await requireMoraSchema(db);
        return commitExtension(db,scope,input,fingerprint,now);
      });
    },
    async receipt(actor: AttentionActor, conversationId: string, creditId: number, expectedPaymentId?: number, expectedVersion?: number) {
      return transact(async db => {
        const { credit, payment, active, actor: currentActor, conversation } = await receiptData(db, actor, conversationId, creditId, expectedPaymentId, expectedVersion);
        const receipt = await buildAttentionPaymentReceiptPdfInput(db,credit,payment,active);
        await financialAudit(db, currentActor, conversationId, "PAYMENT_RECEIPT_VIEWED", { creditId: credit.id, paymentId: payment.id });
        return { ...receipt, paymentId: payment.id, version: conversation.version };
      });
    },
    async revalidateReceiptSend(db: AttentionDb, actor: AttentionActor, row: MetaReply, creditId: number, paymentId: number) {
      const current = await receiptData(db, actor, row.conversationId, creditId, paymentId, row.conversationVersion);
      if (current.conversation.phone !== `+${row.contactId}` || row.attachment?.fileName !== `recibo-pago-${creditId}-${paymentId}.pdf` || row.attachment.kind !== "document") throw new AttentionError("El recibo no corresponde al destinatario verificado.", 409);
      await financialAudit(db, current.actor, row.conversationId, "PAYMENT_RECEIPT_SENDING", { creditId, paymentId, outboxId: row.id, requestId: row.requestId });
    },
  };
}


type SaraSessionAccess = { kind: 'session'; owner: OwnerContext; inbound: string; sessionRef: string; parent?: string };
type SaraExtensionAccess = SaraSessionAccess | { kind: 'additional'; grantRef: string };

async function sessionExtensionAuthorized(db: AttentionDb, access: SaraSessionAccess, creditId: number) {
  const { owner, inbound, sessionRef, parent } = access;
  const [permission] = await db.$queryRawUnsafe<{ allowed: boolean }[]>(`SELECT movil_collections_identity.birth_extension_authorized(
    $1,$2,$3,$4::uuid,$5::uuid,$6::integer,$7::uuid) AS allowed`, owner.scopeRef, owner.ownerRevision, owner.proofDigest, inbound, sessionRef, creditId, parent ?? null);
  return permission?.allowed === true;
}

async function extensionCredit(db: AttentionDb, conversation: Conversation, creditId: number, access?: SaraExtensionAccess) {
  if (!access) {
    const match = await matchedCredits(db, conversation, true);
    return match.credits.find(row => row.id === creditId);
  }
  if (conversation.linkedCreditId != null && conversation.linkedCreditId !== creditId) return;
  // A registered additional phone still needs its telephone grant. A verified
  // holder session instead authorizes the exact Meta contact, including opaque-only contacts.
  if (access.kind === 'additional' && !conversation.phone) return;
  // The administrative setter/revoker takes this same credit lock first.
  const [credit] = await db.$queryRawUnsafe<Credit[]>(`SELECT ${creditColumns} FROM "Credito" c WHERE c.id=$1 FOR UPDATE OF c`, creditId);
  if (!credit) return;
  const normalized = { ...credit, montoCredito: Number(credit.montoCredito), valorCuota: Number(credit.valorCuota) };
  if (access.kind === 'session') return await sessionExtensionAuthorized(db, access, creditId) ? normalized : undefined;
  const [permission] = await db.$queryRawUnsafe<{ allowed: boolean }[]>(`SELECT true AS allowed
    FROM movil_collections_identity.additional_whatsapp g JOIN "Credito" c ON c.id=g.credit_id
    WHERE g.grant_id=$1::uuid AND g.credit_id=$2 AND g.revoked_at IS NULL AND g.can_extend
      AND g.phone=movil_collections_identity.phone($3) AND g.holder_binding=movil_collections_identity.additional_holder_binding(
        c.id,c.folio,movil_collections_identity.document(c."clienteDocumento",c."clienteTipoDocumento"),movil_collections_identity.phone(c."clienteTelefono"))
    FOR SHARE OF g`, access.grantRef, creditId, conversation.phone);
  return permission?.allowed ? normalized : undefined;
}

async function commitExtension(db:AttentionDb,scope:{actor:AttentionActor;conversation:Conversation},input:AttentionExtensionInput,fingerprint:string,now:()=>Date,access?:SaraExtensionAccess):Promise<AttentionExtensionResult>{
 const {actor,conversation:{id:conversationId}}=scope
 if(actor.key==='SYSTEM_SARA_EXTENSION'&&![1,2].includes(input.days))throw new AttentionError('Plazo no autorizado',403)
        // Conversation then credit is the global financial lock order. The credit lock also serializes payments and other extensions.
        if (access && actor.key !== 'SYSTEM_SARA_EXTENSION') throw new AttentionError('Permiso adicional no autorizado.', 403);
        if (access?.kind === 'session' && (!access.parent || access.inbound !== input.requestId)) throw new AttentionError('Confirmación de sesión inválida.', 403);
        const credit = await extensionCredit(db, scope.conversation, input.creditId, access);
        if (!credit) throw new AttentionError("El crédito no corresponde a la identidad verificada de este chat.", 404);
        // Share the message/cancellation request lock so the same UUID cannot
        // race into a financial operation and an outbox on different chats.
        await db.$queryRawUnsafe(`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended($1,0))`, `attention:meta:request:${actor.key}:${input.requestId}`);
        const [ledger] = await db.$queryRawUnsafe<{ fingerprint: string; resultId: string | null }[]>(`SELECT fingerprint,"resultId" FROM "AttentionRequest" WHERE "actorKey"=$1 AND "requestId"=$2::uuid`, actor.key, input.requestId);
        if (ledger) {
          if (ledger.fingerprint !== fingerprint || !ledger.resultId) throw new AttentionError("La solicitud ya se utilizó con otros datos.", 409);
          const [prior] = await db.$queryRawUnsafe<{ id: string; status: AttentionExtensionResult["extension"]["status"]; expiresOn: Date | string; installmentNumber: number; installmentDueDate: Date | string }[]>(`SELECT id,status,"expiresOn","installmentNumber","installmentDueDate" FROM "CreditMoraExceptionRequest" WHERE id=$1::uuid AND "creditoId"=$2`, ledger.resultId, input.creditId);
          if (!prior) throw new AttentionError("No se pudo recuperar la prórroga registrada.", 409);
          const status = prior.status === "APPROVED" && financialDay(prior.expiresOn) < colombiaDateKey(now()) ? "EXPIRED" : prior.status;
          const management = await recordedManagement(db, prior.id, input.creditId);
          return { extension: { id: prior.id, creditId: input.creditId, status, expiresOn: financialDay(prior.expiresOn), installmentNumber: prior.installmentNumber, installmentDueDate: financialDay(prior.installmentDueDate) }, version: scope.conversation.version, unchanged: true, ...(management ? { management } : {}) };
        }
        if (input.installmentNumber === undefined || input.installmentDueDate === undefined)
          throw new AttentionError("Actualiza esta pestaña de Atención y revisa la cuota antes de confirmar la prórroga.", 409);
        if (await optionalTable(db, "AttentionMetaOutbox")) {
          const existing = await db.$queryRawUnsafe<{ id: string }[]>(`SELECT id FROM "AttentionMetaOutbox" WHERE "actorKey"=$1 AND "requestId"=$2::uuid`, actor.key, input.requestId);
          if (existing.length) throw new AttentionError("La solicitud ya corresponde a un mensaje.", 409);
        }
        if (scope.conversation.version !== input.version) throw new AttentionError("La conversación cambió. Actualiza antes de conceder la prórroga.", 409);
        await requireManagementSchema(db);
        const today = colombiaDateKey(now());
        const expired = await db.$queryRawUnsafe<{ id: string; version: number }[]>(`UPDATE "CreditMoraExceptionRequest" SET status='EXPIRED',version=version+1,"updatedAt"=CURRENT_TIMESTAMP WHERE "creditoId"=$1 AND status='APPROVED' AND "expiresOn"<$2::date RETURNING id,version`, input.creditId, today);
        for (const row of expired) {
          const payload = { expiredOnReadAt: now().toISOString(), expiresBefore: today };
          await db.$queryRawUnsafe(`INSERT INTO "CreditMoraExceptionEvent"(id,"requestId","creditoId",version,action,"fromStatus","toStatus",payload,"actorName","requestHash") VALUES($1::uuid,$2::uuid,$3,$4,'EXPIRED','APPROVED','EXPIRED',$5::jsonb,'Sistema',$6) RETURNING id`, randomUUID(), row.id, input.creditId, row.version, JSON.stringify(payload), digest(payload));
        }
        const [open] = await db.$queryRawUnsafe<OpenExtension[]>(`SELECT id,"creditoId",type,status,version,"expiresOn" FROM "CreditMoraExceptionRequest" WHERE "creditoId"=$1 AND status IN ('PENDING','APPROVED') FOR UPDATE`, input.creditId);
        const planCredit = { ...credit, abonos: await payments(db, [credit.id], true) }, eligibility = extensionEligibility(planCredit, open || null, now());
        const compliance=await readMoraProrrogaCompliance(db,credit.id,now());
        if(compliance.phase!=='NONE')throw new AttentionError(moraComplianceMessage(compliance),409);
        const choice = eligibility.choices.find(c => c.days === input.days);
        if (!eligibility.canGrant || !choice || !eligibility.dueDate || !eligibility.installmentNumber) throw new AttentionError(eligibility.blockedReason || "El plazo solicitado ya venció.", 409);
        if (actor.key === 'SYSTEM_SARA_EXTENSION' && (choice.expiresOn !== input.promiseDate || eligibility.promise.amount !== input.promiseAmount))
          throw new AttentionError("El valor o la fecha del compromiso cambiaron. Vuelve a confirmar la prórroga.", 409);
        if (input.installmentNumber !== eligibility.installmentNumber || input.installmentDueDate !== eligibility.dueDate)
          throw new AttentionError("La cuota pendiente cambió o no fue confirmada. Actualiza y revisa su vencimiento antes de conceder la prórroga.", 409);
        const plan = financialPlan(planCredit, now())!;
        if (input.promiseAmount > plan.saldoPendiente || input.promiseDate < today || input.promiseDate > choice.expiresOn) throw new AttentionError("El compromiso debe ser vigente, no superar el saldo y vencer dentro de la prórroga.", 409);
        // The portfolio evaluator remains the authoritative policy at commit time.
        // Eligibility above is only a bounded UI projection and a completeness check.
        const { evaluateMoraExceptionRule } = await import("./mora-exception-requests");
        try {
          evaluateMoraExceptionRule(planCredit, { type: "PRORROGA", expiresOn: choice.expiresOn, promiseAmount: input.promiseAmount, promiseDate: input.promiseDate }, now());
        } catch (error) {
          if (error instanceof CreditApprovalError) throw new AttentionError(error.message, error.status);
          throw error;
        }
        const id = randomUUID(), eventId = randomUUID(), managementId = randomUUID();
        const actedAt = now(), nextFollowUpAt = extensionFollowUp(input.promiseDate);
        if (input.promiseDate < colombiaDateKey(actedAt) || nextFollowUpAt <= actedAt) throw new AttentionError("El compromiso cambió de vigencia. Revisa la fecha antes de conceder la prórroga.", 409);
        // The row locks prevent revocation races, but they cannot stop the clock during the policy checks.
        if (access?.kind === 'session' && !await sessionExtensionAuthorized(db, access, credit.id))
          throw new AttentionError("La sesión o la confirmación de la prórroga dejó de ser válida.", 409);
        // This narrowly scoped permission never impersonates ADMIN or uses CENTRAL_DIRECT.
        await db.$queryRawUnsafe(`INSERT INTO "CreditMoraExceptionRequest"(id,"creditoId",type,status,version,source,"installmentNumber","installmentDueDate","expiresOn","promiseAmount","promiseDate",reason,observation,
          "createdByUserId","createdByName","decidedByUserId","decidedByName","decidedAt","decisionReason","createIdempotencyKey","createRequestHash")
          VALUES($1::uuid,$2,'PRORROGA','APPROVED',1,'ANALYST_REQUEST',$3,$4::date,$5::date,$6,$7::date,$8,$9,$10,$11,$10,$11,$12::timestamptz,$8,$13::uuid,$14) RETURNING id`,
        id, credit.id, eligibility.installmentNumber, eligibility.dueDate, choice.expiresOn, input.promiseAmount, input.promiseDate, input.reason, input.observation, actor.userId, scope.actor.name, actedAt, input.requestId, fingerprint);
        const amount = new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(input.promiseAmount);
        const result = `Prórroga aprobada · ${input.days} ${input.days === 1 ? "día" : "días"} · cuota ${eligibility.installmentNumber} · vencimiento ${managementDate(eligibility.dueDate)} · hasta ${managementDate(choice.expiresOn)} · compromiso ${amount} el ${managementDate(input.promiseDate)}`;
        const comment = `Desde Atención\nMotivo: ${input.reason}\nObservación: ${input.observation}`;
        await db.$queryRawUnsafe(`INSERT INTO "CreditMoraManagementEvent"
          (id,"creditoId",action,"actedAt","responsibleUserId","responsibleName",result,comment,"nextFollowUpAt","managementStatus","actorUserId","actorName","idempotencyKey","requestHash","resultCode","agreementDate","agreementAmount")
          VALUES($1::uuid,$2,'MSJ_TEXTO',$3::timestamptz,$4,$5,$6,$7,$8::timestamptz,'ACUERDO_PAGO',$4,$5,$9::uuid,$10,'ACUERDO_PAGO',$11::date,$12::numeric) RETURNING id`,
        managementId, credit.id, actedAt, scope.actor.userId, scope.actor.name, result, comment, nextFollowUpAt, extensionManagementKey(id),
        digest({ source: "ATTENTION_EXTENSION", extensionId: id, conversationId, input, actorKey: scope.actor.key }), input.promiseDate, input.promiseAmount);
        const payload = { source: "ATTENTION", policy: actor.key==="SYSTEM_SARA_EXTENSION"?"SARA_VERIFIED_1_2":"ASSIGNED_ANALYST_EXTENSION_1_4", conversationId, days: input.days, expiresOn: choice.expiresOn,
          installmentNumber: eligibility.installmentNumber, installmentDueDate: eligibility.dueDate, promiseAmount: input.promiseAmount, promiseDate: input.promiseDate, reason: input.reason, observation: input.observation, managementId };
        await db.$queryRawUnsafe(`INSERT INTO "CreditMoraExceptionEvent"(id,"requestId","creditoId",version,action,"fromStatus","toStatus",payload,"actorUserId","actorName","idempotencyKey","requestHash")
          VALUES($1::uuid,$2::uuid,$3,1,'APPROVED',NULL,'APPROVED',$4::jsonb,$5,$6,$7::uuid,$8) RETURNING id`, eventId, id, credit.id, JSON.stringify(payload), actor.userId, scope.actor.name, input.requestId, fingerprint);
        await db.$queryRawUnsafe(`INSERT INTO "AttentionRequest"("actorKey","requestId",fingerprint,"resultId") VALUES($1,$2::uuid,$3,$4::uuid) RETURNING "requestId"`, actor.key, input.requestId, fingerprint, id);
        const [updated] = await db.$queryRawUnsafe<{ version: number }[]>(`UPDATE "AttentionConversation" SET version=version+1,"updatedAt"=now() WHERE id=$1::uuid RETURNING version`, conversationId);
        await financialAudit(db, scope.actor, conversationId, "EXTENSION_GRANTED", { creditId: credit.id, extensionId: id, requestId: input.requestId, expiresOn: choice.expiresOn, days: input.days, managementId,
          ...(access?.kind === 'additional' ? { additionalWhatsAppGrant: access.grantRef } : {}),
          ...(access?.kind === 'session' ? { holderSessionDigest: digest(access.sessionRef), confirmedOutbox: access.parent } : {}) });
        return { extension: { id, creditId: credit.id, status: "APPROVED", expiresOn: choice.expiresOn, installmentNumber: eligibility.installmentNumber, installmentDueDate: eligibility.dueDate }, version: updated.version, unchanged: false,
          management: { id: managementId, creditId: credit.id, nextFollowUpAt: nextFollowUpAt.toISOString() } };
}

import {saraExtensionOptions,validateSaraExtension,saraExtensionUnavailable} from './integraciones/movil-ai/collections-live/sara-extension'
import {saraExtensionOffer,saraExtensionCommitment,saraExtensionApproved,matchesSaraExtensionOffer,matchesSaraExtensionCommitment} from './integraciones/movil-ai/collections-live/sara-extension-copy'
import type {OwnerContext} from './integraciones/movil-ai/collections-live/executor'

// Only resident dispatch may commit. No phone, amount, date or credit ID
// from an HTTP body is accepted. Re-read the Meta turn under the same lock.
export async function saraExtensionTurn(database:AttentionDatabase,owner:OwnerContext,inbound:string,commit:boolean,now=()=>new Date(),sync=async(id:number)=>{await (await import("./credit-mora-sync")).syncCreditMoraById(id,{forceRemoteAudit:true,preventNewMoraBlock:true})},holderYearSessionRef?:string,onCommitted?:()=>void){
 const sessionRef=holderYearSessionRef===undefined?null:attentionUuid(holderYearSessionRef)
 const result=await database.$transaction(async db=>{
  const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest,inbound]
  // Prisma uses a different connection from the native reader. Never enable session routing on a primary/grant turn.
  if(sessionRef){
    await db.$queryRawUnsafe(`SELECT set_config('finser.sara_birthyear_mode','v1',true),
      set_config('jit','off',true),set_config('log_parameter_max_length_on_error','0',true)`)
    // Match the resident's control → scope order so draining cannot race the financial write.
    const [live]=await db.$queryRawUnsafe<{active:boolean}[]>(`WITH control AS MATERIALIZED (
      SELECT scope_ref,owner_revision,proof_digest FROM movil_collections_live.control
      WHERE scope_ref=$1 AND owner_revision=$2 AND proof_digest=$3 AND mode='live' AND conflict_at IS NULL FOR SHARE)
      SELECT true AS active FROM control JOIN movil_collections_live.scope s USING(scope_ref,owner_revision,proof_digest)
      WHERE s.revoked_at IS NULL AND s.valid_until>clock_timestamp() FOR SHARE OF s`,owner.scopeRef,owner.ownerRevision,owner.proofDigest)
    if(!live?.active)return null
  }
  const [c]=await db.$queryRawUnsafe<Conversation[]>(`SELECT c.id,c.phone,c."linkedCreditId",c.version
   FROM movil_collections_live.candidate($1,$2,$3,$4::uuid) k JOIN "AttentionConversation" c ON c.id=k.conversation_id
   WHERE k.action_kind='balance' FOR UPDATE OF c`,...args)
  if(!c)return null
  const [contextSchema]=await db.$queryRawUnsafe<{available:boolean;daptaRequestAvailable:boolean;daptaEffectiveAvailable:boolean}[]>(`SELECT to_regprocedure('movil_collections_identity.sara_extension_conversation_context(text,text,text,uuid)') IS NOT NULL AS available,
    to_regprocedure('movil_collections_identity.sara_dapta_context_request_text(text,text,text,uuid)') IS NOT NULL AS "daptaRequestAvailable",
    to_regprocedure('movil_collections_identity.sara_dapta_effective_request(text,text,text,uuid)') IS NOT NULL AS "daptaEffectiveAvailable"`)
  const contextualRequest=(id:'m.id'|'h.id')=>contextSchema?.available===true
    ? `movil_collections_identity.sara_extension_conversation_context($1,$2,$3,${id})` : 'NULL::text'
  // A document response can resume the exact, previously sent Dapta request.
  // Only its sealed extension meaning may enter the native eligibility engine;
  // model classifications never enter the selection or confirmation grammar.
  const daptaPriorRequest=contextSchema?.daptaRequestAvailable===true
    ? `CASE WHEN movil_collections_identity.sara_dapta_context_request_text($1,$2,$3,h.id)='Quiero una prórroga' THEN 'Quiero una prórroga' END`:'NULL::text'
  const effectiveDaptaRequest=contextSchema?.daptaEffectiveAvailable===true
    ? `(SELECT effective.body FROM (SELECT movil_collections_identity.sara_dapta_effective_request($1,$2,$3,m.id) AS body OFFSET 0) effective
       WHERE movil_collections_live.natural_extension_request(effective.body))`:'NULL::text'
  const verifiedSessionRequest=sessionRef?`CASE WHEN EXISTS(SELECT FROM movil_collections_identity.birth_session session
     WHERE session.session_ref=$7::uuid AND session.verified_inbound_id=m.id AND session.conversation_id=m."conversationId"
       AND session.scope_ref=$1 AND session.owner_revision=$2 AND session.proof_digest=$3) THEN
       (SELECT context.request_text FROM movil_collections_identity.birth_active_context($1,$2,$3,$4::uuid) context
         WHERE context.session_ref=$7::uuid AND movil_collections_live.natural_extension_request(context.request_text)) END`:'NULL::text'
  const [turn]=await db.$queryRawUnsafe<{body:string;creditId:number;sent:Date;direct:boolean;grantRef:string|null;isRequest:boolean;historicalExtension:boolean}[]>(`WITH verified AS MATERIALIZED (
    SELECT movil_collections_identity.read_bundle($1,$2,$3,$4::uuid) b
   ), current_request AS (SELECT coalesce(${verifiedSessionRequest},${effectiveDaptaRequest},${contextualRequest('m.id')},
     CASE WHEN trim(m.text)~'^[0-9]{5,15}$' THEN (SELECT coalesce(${contextualRequest('h.id')},${daptaPriorRequest},h.text) FROM "AttentionMessage" h
    WHERE h."conversationId"=m."conversationId" AND h.direction='inbound' AND h."metaPhoneNumberId"=m."metaPhoneNumberId"
      AND h."sentAt"<m."sentAt" ORDER BY h."sentAt" DESC,h.id DESC LIMIT 1) ELSE m.text END) body, trim(m.text)!~'^[0-9]{5,15}$' AS direct,
    (b->'credits'->0->>'id')::int "creditId",b->>'alternateGrantRef' AS "grantRef",m."sentAt" sent,
    coalesce(b->'historicalExtension'='true'::jsonb,false) AS "historicalExtension" FROM verified
   JOIN "AttentionMessage" m ON m.id=$4::uuid WHERE b->>'intent'='balance' AND jsonb_array_length(b->'credits')=1
   AND (b->>'conversationId')::uuid=$5::uuid AND m."conversationId"=$5::uuid AND (b->>'inboundId')::uuid=m.id
   AND (b->>'version')::integer=$6::integer AND NOT (b ? 'supportTopic')
   AND CASE WHEN (b->'credits'->0) ? 'historicalImport' THEN b->'credits'->0->'historicalImport'='true'::jsonb
     AND b->'historicalExtension'='true'::jsonb AND $7::uuid IS NOT NULL AND NOT (b ? 'alternateGrantRef') ELSE NOT (b ? 'historicalExtension') END
   AND CASE WHEN $7::uuid IS NOT NULL THEN
      b->>'holderYearSessionRef'=$7::uuid::text AND b->'holderYearExtension'='true'::jsonb
      AND NOT (b ? 'alternateGrantRef' OR b ? 'alternateCanExtend')
    ELSE NOT (b ? 'holderYearSessionRef' OR b ? 'holderYearExtension')
      AND ((NOT (b ? 'alternateGrantRef') AND NOT (b ? 'alternateCanExtend'))
        OR (b->'alternateCanExtend'='true'::jsonb AND jsonb_typeof(b->'alternateGrantRef')='string')) END
   AND NOT EXISTS(SELECT FROM movil_collections_live.turn WHERE inbound_id=m.id)
   FOR SHARE OF m)
   SELECT current_request.*,movil_collections_live.natural_extension_request(translate(body,'ÓÍ','óí')) AS "isRequest" FROM current_request`,...args,c.id,c.version,sessionRef)
  if(!turn?.body)return null
  const body=turn.body.trim().normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase()
  const confirm=/^confirmo prorroga ([12]) dias? por ([0-9]+) el (\d{4}-\d{2}-\d{2})$/.exec(body)
  const select=/^(?:prorroga )?([12])(?: dias?)?$/.exec(body)
  const buttonConfirmation=body==='confirmar prorroga'||body==='si'
  const menuAction=select!==null||buttonConfirmation
  // The exact year that just completed a challenge may resume an extension request, never confirm it.
  const resumed=sessionRef!==null&&/^[0-9]{4}$/.test(body)
  if(!confirm&&!turn.isRequest&&!menuAction&&!resumed)return null
  const [profile]=await db.$queryRawUnsafe<{id:number;nombre:string}[]>(`SELECT u.id,u.nombre FROM "Usuario" u JOIN "Rol" r ON r.id=u."rolId"
    JOIN "Sede" s ON s.id=u."sedeId" JOIN "Aliado" a ON a.id=s."aliadoId"
    WHERE u.usuario='svc_sara_prorroga' AND u.activo=false AND u."claveHash"='!NO_LOGIN!' AND r.nombre='SYSTEM_SARA_EXTENSION'
    AND s.activa AND a.activo AND upper(trim(a.codigo))='FINSERPAY' FOR SHARE OF u,r,s,a`)
  if(!profile)return null
  const actor:AttentionActor={userId:profile.id,key:'SYSTEM_SARA_EXTENSION',sellerId:null,name:profile.nombre,central:false,admin:false,supervisor:false,analyst:false,aliadoId:null,sedeId:null}
  const access:SaraExtensionAccess|undefined=sessionRef?{kind:'session',owner,inbound,sessionRef}:turn.grantRef?{kind:'additional',grantRef:turn.grantRef}:undefined
  const credit=await extensionCredit(db,c,turn.creditId,access)
  if(!credit)return null
  if(credit.estado.trim().toUpperCase()==='GENERADO'){
    if(turn.historicalExtension!==true||access?.kind!=='session')return null
    // The credit row is already locked. Reconfirm both authoritative import
    // markers, even if they changed between the initial identity read and lock.
    const [provenance]=await db.$queryRawUnsafe<{verified:boolean}[]>(`SELECT coalesce("equalityService",'')='IMPORTACION_MASIVA'
      AND coalesce("contratoSnapshot" #>> '{origen,tipo}','')='IMPORTACION_MASIVA' AS verified
      FROM "Credito" WHERE id=$1 AND upper(trim(estado))='GENERADO' FOR SHARE`,credit.id)
    if(provenance?.verified!==true)return null
  }else if(turn.historicalExtension)return null
  const prior=await db.$queryRawUnsafe<OpenExtension[]>(`SELECT id,"creditoId",type,status,version,"expiresOn" FROM "CreditMoraExceptionRequest"
   WHERE "creditoId"=$1 AND status IN ('APPROVED','PENDING') AND (status='PENDING' OR "expiresOn" IS NULL OR "expiresOn">=$2::date) FOR UPDATE`,credit.id,colombiaDateKey(now()))
  const [done]=await db.$queryRawUnsafe<{expires:string}[]>(`SELECT r."expiresOn"::text expires FROM "CreditMoraExceptionRequest" r
    WHERE r."creditoId"=$1 AND r."createdByUserId"=$2 AND r."createIdempotencyKey"=$3::uuid AND r.status='APPROVED'
    AND EXISTS (SELECT FROM "AttentionAudit" a WHERE a."conversationId"=$4::uuid AND a.action='EXTENSION_GRANTED'
      AND a.metadata->>'extensionId'=r.id::text AND a.metadata->>'holderSessionDigest' IS NOT DISTINCT FROM $5::text
      AND a.metadata->>'additionalWhatsAppGrant' IS NOT DISTINCT FROM $6::text)`,credit.id,actor.userId,inbound,c.id,sessionRef?digest(sessionRef):null,turn.grantRef)
  if(done)return {text:saraExtensionApproved(done.expires)}
  const plan={...credit,abonos:await payments(db,[credit.id],true)}
  const extensionNow=now()
  const extension={...extensionEligibility(plan,prior[0]||null,extensionNow),compliance:await readMoraProrrogaCompliance(db,credit.id,extensionNow)}
  const fin:AttentionFinancial={version:c.version,blockedReason:null,credits:[{id:credit.id,number:credit.folio,state:financialPlan(plan,extensionNow)?.estadoPago==='MORA'?'EN_MORA':'AL_DIA',extension,lastPayment:null}]}
  const choices=saraExtensionOptions(fin,credit.id,extensionNow).filter(x=>x.promiseAmount<=999999999999.99&&Math.round(x.promiseAmount*100)/100===x.promiseAmount)
  if(!choices.length)return {text:saraExtensionUnavailable(extension,extensionNow)}
  const phrase=(x:typeof choices[number])=>'Confirmo prórroga '+x.days+(x.days===1?' día':' días')+' por '+x.promiseAmount+' el '+x.expiresOn
  const installment=choices[0].installmentNumber
  const displayFolio=sessionRef?'••••'+(credit.folio.length>4?credit.folio.slice(-4):''):credit.folio
  const offer=saraExtensionOffer(installment,displayFolio,choices[0].installmentDueDate,choices)
  const matchOffer=(body:string|undefined)=>matchesSaraExtensionOffer(body,installment,displayFolio,choices[0].installmentDueDate,choices)
  if((!confirm&&!menuAction)||!turn.direct)return {text:offer}
  const [previous]=await db.$queryRawUnsafe<{id:string;text:string}[]>(`SELECT o.id,o.text FROM movil_collections_live.turn t JOIN "AttentionMetaOutbox" o ON o.id=t.outbox_id
   WHERE t.conversation_id=$1::uuid AND t.scope_ref=$2 AND t.owner_revision=$3 AND t.action_kind='balance' AND t.proof_digest=$6
   AND (to_jsonb(t)->>'birth_extension_session') IS NOT DISTINCT FROM $7::text
   AND o."conversationId"=t.conversation_id AND o."actorKey"='SYSTEM_MOVIL'
   AND o.status IN ('delivered','read') AND o."acceptedAt" BETWEEN $4::timestamptz-interval '10 minutes' AND $4::timestamptz
   AND o."acceptedAt">clock_timestamp()-interval '10 minutes'
   AND NOT EXISTS(SELECT FROM "AttentionMessage" m WHERE m."conversationId"=$1::uuid AND m."sentAt">o."acceptedAt" AND m.id<>$5::uuid AND m.id<>o."messageId")
   ${turn.grantRef ? `AND EXISTS (SELECT FROM movil_collections_identity.additional_whatsapp g JOIN "AttentionMessage" origin ON origin.id=t.inbound_id
     WHERE g.grant_id=$8::uuid AND g.revoked_at IS NULL AND g.can_extend AND origin."sentAt">=g.granted_at)` : ''}
   ORDER BY o."acceptedAt" DESC LIMIT 1 FOR SHARE OF o`,c.id,owner.scopeRef,owner.ownerRevision,turn.sent,inbound,owner.proofDigest,sessionRef,...(turn.grantRef?[turn.grantRef]:[]))
  if(access?.kind==='session'){
    if(!previous)return {text:offer}
    access.parent=previous.id
    if(!await sessionExtensionAuthorized(db,access,credit.id))return null
  }
  let choice:typeof choices[number]|undefined
  if(menuAction){
    const [context]=await db.$queryRawUnsafe<{parent:string|null}[]>(`SELECT movil_collections_live.extension_button_parent($1,$2,$3,$4::uuid) AS parent`,...args)
    if(!previous||previous.id!==context?.parent)return {text:offer}
    if(select){
      const selected=choices.find(option=>option.days===Number(select[1]))
      return {text:selected&&matchOffer(previous.text)?saraExtensionCommitment(installment,displayFolio,selected):offer}
    }
    choice=choices.find(option=>matchesSaraExtensionCommitment(previous.text,installment,displayFolio,option))
  }else if(confirm){
    // An offer delivered before the menu release may still be within its original ten-minute window.
    const legacyOffer='Tu cuota '+extension.installmentNumber+' del crédito '+credit.folio+' vence el '+extension.dueDate+'. Si puedes comprometerte a pagar el valor indicado, responde con una de estas frases exactas:\n'+choices.map(phrase).join('\n')+'\nLa prórroga solo queda aprobada cuando recibas la confirmación.'
    if((!sessionRef&&previous?.text===legacyOffer)||matchOffer(previous?.text))
      choice=choices.find(option=>option.days===Number(confirm[1])&&option.expiresOn===confirm[3]&&String(option.promiseAmount)===confirm[2])
  }
  if(!choice)return {text:offer}
  if(!commit)return {text:'La solicitud está pendiente de verificación. Aún no hay una prórroga confirmada.'}
  const input=validateSaraExtension(fin,{creditId:credit.id,days:choice.days,version:c.version,requestId:inbound,
    installmentNumber:choice.installmentNumber,installmentDueDate:choice.installmentDueDate,promiseAmount:choice.promiseAmount,promiseDate:choice.expiresOn,
    reason:'Prórroga solicitada y confirmada por WhatsApp',observation:sessionRef?'Compromiso expreso desde la sesión verificada de WhatsApp, con importe y fecha confirmados.':turn.grantRef?'Compromiso expreso desde el WhatsApp adicional autorizado para prórrogas.':'Compromiso expreso, oferta entregada y titular verificado por FINSER PAY.'},now())
  if(!input)return null
  await requireMoraSchema(db)
  const granted=await commitExtension(db,{actor,conversation:c},input,digest({conversationId:c.id,input,actorKey:actor.key,
    ...(turn.grantRef?{grantRef:turn.grantRef}:{}),...(access?.kind==='session'?{sessionRef:access.sessionRef,parent:access.parent}:{})}),now,access)
  return {text:'',sync:granted.unchanged?undefined:granted.extension.creditId}
 },options)
 if(result&&'sync' in result&&result.sync){
   try{await sync(result.sync)}catch{console.warn('Sara: conciliación de mora pendiente')}
   onCommitted?.()
 }
 return result?.text||null
}
