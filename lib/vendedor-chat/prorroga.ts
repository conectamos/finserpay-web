import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { attentionCreditIsRegistered, attentionDocumentKey } from "../atencion-classification";
import { addFinancialDays, extensionEligibility, financialPlan, type FinancialPlanCredit } from "../atencion-financial-core";
import { attentionFinancialPayments } from "../atencion-financial-storage";
import type { AttentionFinancial } from "../atencion-financial-types";
import type { AttentionDatabase, AttentionDb } from "../atencion-storage";
import { colombiaDateKey } from "../colombia-date";
import { saraExtensionOptions, validateSaraExtension } from "../integraciones/movil-ai/collections-live/sara-extension";
import { evaluateMoraExceptionRule } from "../mora-exception-requests";
import { readMoraProrrogaCompliance } from "../mora-extension-compliance";
import { validDocument } from "./dialogue";
import { canUseSellerChat, sellerChatEnabled } from "./permission";
import type { SellerChatActor, SellerChatReply, SellerOperation } from "./types";

type Credit = FinancialPlanCredit & {
  id: number; version: string; clienteDocumento: string; clienteTipoDocumento: string | null;
};
type Protection = { id: string; status: string; type: string; version: number; expiresOn: string | null };
type Sync = (id: number, options: { preventNewMoraBlock: true; forceRemoteAudit: true }) => Promise<{ action: string }>;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const date = (value: string) => new Intl.DateTimeFormat("es-CO", {
  day: "numeric", month: "long", year: "numeric", timeZone: "UTC",
}).format(new Date(value + "T12:00:00Z"));
const money = new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", minimumFractionDigits: 0, maximumFractionDigits: 2 });
const blocked = (text: string): SellerChatReply => ({ status: "blocked", text });
const unavailable = "No encontré un crédito disponible para esta gestión en tu perfil y sede.";
const changed = "Las condiciones de la cuota cambiaron. Vuelve a consultar antes de confirmar.";
const reason = "Solicitud de prórroga del titular atendida por el vendedor";
const observation = "El vendedor confirmó la solicitud del titular y su compromiso de pagar el importe en la fecha elegida.";

// The authenticated seller profile and the site login are separate principals.
// Check both against current rows inside the same transaction as the decision.
async function lockSeller(db: AttentionDb, { user, seller }: SellerChatActor) {
  const [profile] = await db.$queryRawUnsafe<{ nombre: string }[]>(`
    SELECT v.nombre FROM "Usuario" u
    JOIN "Rol" r ON r.id=u."rolId"
    JOIN "Sede" access_site ON access_site.id=u."sedeId" AND access_site.activa
    JOIN "Aliado" access_ally ON access_ally.id=access_site."aliadoId" AND access_ally.activo
    JOIN "SedeVendedor" sv ON sv."sedeId"=access_site.id AND sv.activo
    JOIN "Vendedor" v ON v.id=sv."vendedorId" AND v.activo AND NOT v."debeCambiarPin"
    JOIN "Sede" site ON site.id=$5 AND site.activa
    JOIN "Aliado" ally ON ally.id=site."aliadoId" AND ally.activo
    WHERE u.id=$1 AND u.activo AND v.id=$2 AND upper(trim(v."tipoPerfil"))='VENDEDOR'
      AND access_site.id=$3 AND access_ally.id=$4 AND ally.id=$6 AND r.nombre=$7
      AND (access_ally.id=ally.id OR upper(trim(access_ally.codigo))='FINSERPAY')
    FOR SHARE OF u,r,access_site,access_ally,sv,v,site,ally`,
    user.id, seller.id, seller.accesoSedeId, user.aliadoAccesoId, seller.sedeId, user.aliadoId, user.rolNombre);
  return profile?.nombre?.trim();
}

async function lockCredits(db: AttentionDb, actor: SellerChatActor, documento: string) {
  const rows = await db.$queryRawUnsafe<Credit[]>(`
    SELECT c.id,c.xmin::text AS version,c.estado,c."clienteDocumento",c."clienteTipoDocumento",
      c."montoCredito",c."valorCuota",c."plazoMeses",c."frecuenciaPago",c."fechaPrimerPago",
      c."pazYSalvoEmitidoAt",c."planCapitalVigente"
    FROM "Credito" c
    WHERE c."sedeId"=$1 AND c."vendedorId"=$2 AND c."pazYSalvoEmitidoAt" IS NULL
      AND regexp_replace(c."clienteDocumento",'[.[:space:]-]','','g')=$3
    ORDER BY c.id FOR UPDATE OF c`, actor.seller.sedeId, actor.seller.id, documento);
  return rows.filter(row => attentionDocumentKey(row) === "CC:" + documento &&
    attentionCreditIsRegistered(row) && !["PAGADO", "PAZ_Y_SALVO"].includes(row.estado.trim().toUpperCase()));
}

// The application signs the full offer for one seller session. This key binds
// the chosen date to the exact locked financial snapshot, not just a day count.
function requestId(key: string) {
  return [key.slice(0,8), key.slice(8,12), "8" + key.slice(13,16), "8" + key.slice(17,20), key.slice(20,32)].join("-");
}

async function register(db: AttentionDb, actor: SellerChatActor, name: string, creditId: number,
  choice: ReturnType<typeof saraExtensionOptions>[number], key: string, now: Date) {
  const id = randomUUID(), managementId = randomUUID(), operationId = requestId(key);
  const actorName = ("Vendedor · " + name).slice(0,180);
  const payload = {
    source: "VENDEDOR_CHAT", policy: "SELLER_OWN_CREDIT_1_2", userId: actor.user.id, sellerId: actor.seller.id,
    siteId: actor.seller.sedeId, allyId: actor.user.aliadoId, accessSiteId: actor.seller.accesoSedeId,
    installmentNumber: choice.installmentNumber, installmentDueDate: choice.installmentDueDate,
    days: choice.days, expiresOn: choice.expiresOn, promiseDate: choice.expiresOn, promiseAmount: choice.promiseAmount,
    commitmentConfirmed: true, managementId,
  };
  const expired = await db.$queryRawUnsafe<{id:string;version:number}[]>(`
    UPDATE "CreditMoraExceptionRequest" SET status='EXPIRED',version=version+1,"updatedAt"=CURRENT_TIMESTAMP
    WHERE "creditoId"=$1 AND status='APPROVED' AND "expiresOn"<$2::date RETURNING id,version`,
    creditId, colombiaDateKey(now));
  for (const row of expired) {
    const data = { expiredBefore: colombiaDateKey(now), source: payload.source };
    await db.$queryRawUnsafe(`INSERT INTO "CreditMoraExceptionEvent"
      (id,"requestId","creditoId",version,action,"fromStatus","toStatus",payload,"actorName","requestHash")
      VALUES ($1::uuid,$2::uuid,$3,$4,'EXPIRED','APPROVED','EXPIRED',$5::jsonb,'Sistema',$6) RETURNING id`,
      randomUUID(), row.id, creditId, row.version, JSON.stringify(data), hash(data));
  }
  // Existing nominal-user channel (also used by Sara). The visible author and
  // immutable event identify the actual seller, never an approval analyst.
  await db.$queryRawUnsafe(`INSERT INTO "CreditMoraExceptionRequest"
    (id,"creditoId",type,status,version,source,"installmentNumber","installmentDueDate","expiresOn",
     "promiseAmount","promiseDate",reason,observation,"createdByUserId","createdByName","decidedByUserId",
     "decidedByName","decidedAt","decisionReason","createIdempotencyKey","createRequestHash")
    VALUES ($1::uuid,$2,'PRORROGA','APPROVED',1,'ANALYST_REQUEST',$3,$4::date,$5::date,
      $6,$5::date,$7,$8,$9,$10,$9,$10,$11::timestamptz,$7,$12::uuid,$13) RETURNING id`,
    id, creditId, choice.installmentNumber, choice.installmentDueDate, choice.expiresOn, choice.promiseAmount,
    reason, observation, actor.user.id, actorName, now, operationId, key);
  const next = new Date(addFinancialDays(choice.expiresOn, 1) + "T08:00:00-05:00");
  const result = `Prórroga aprobada · cuota ${choice.installmentNumber} · ${money.format(choice.promiseAmount)} el ${date(choice.expiresOn)}`;
  await db.$queryRawUnsafe(`INSERT INTO "CreditMoraManagementEvent"
    (id,"creditoId",action,"actedAt","responsibleUserId","responsibleName",result,comment,"nextFollowUpAt",
     "managementStatus","actorUserId","actorName","idempotencyKey","requestHash","resultCode","agreementDate","agreementAmount")
    VALUES ($1::uuid,$2,'MSJ_TEXTO',$3::timestamptz,$4,$5,$6,$7,$8::timestamptz,
      'ACUERDO_PAGO',$4,$5,$9::uuid,$10,'ACUERDO_PAGO',$11::date,$12::numeric) RETURNING id`,
    managementId, creditId, now, actor.user.id, actorName, result, "Chat de vendedores. " + observation,
    next, operationId, key, choice.expiresOn, choice.promiseAmount);
  await db.$queryRawUnsafe(`INSERT INTO "CreditMoraExceptionEvent"
    (id,"requestId","creditoId",version,action,"fromStatus","toStatus",payload,"actorUserId","actorName","idempotencyKey","requestHash")
    VALUES ($1::uuid,$2::uuid,$3,1,'APPROVED',NULL,'APPROVED',$4::jsonb,$5,$6,$7::uuid,$8) RETURNING id`,
    randomUUID(), id, creditId, JSON.stringify(payload), actor.user.id, actorName, operationId, key);
}

export function createSellerExtensionService(database: AttentionDatabase, sync: Sync, clock = () => new Date()): SellerOperation {
  return async (actor, documento, confirmedKey) => {
    if (!canUseSellerChat(actor) || !validDocument(documento)) return blocked(unavailable);
    if (confirmedKey !== undefined && !/^[a-f0-9]{64}$/.test(confirmedKey)) return blocked(changed);
    const outcome = await database.$transaction<SellerChatReply | { creditId: number; reply: SellerChatReply }>(async db => {
      const name = await lockSeller(db, actor);
      if (!name) return blocked(unavailable);
      const credits = await lockCredits(db, actor, documento);
      if (!credits.length) return blocked(unavailable);
      if (credits.length !== 1) return blocked("Hay varios créditos en tu sede. Revisa cuál corresponde antes de solicitar la prórroga.");
      const [credit] = credits;
      const abonos = await attentionFinancialPayments(db, [credit.id], true);
      const planCredit = { ...credit, abonos };
      const now = clock(), today = colombiaDateKey(now);
      const protections = await db.$queryRawUnsafe<Protection[]>(`
        SELECT id,type,status,version,"expiresOn"::text FROM "CreditMoraExceptionRequest"
        WHERE "creditoId"=$1 AND status IN ('PENDING','APPROVED') ORDER BY id FOR UPDATE`, credit.id);
      const compliance = await readMoraProrrogaCompliance(db, credit.id, now);
      if (compliance.paymentDateReview) return blocked("Hay un pago pendiente de verificación. La prórroga aún no está disponible.");
      if (compliance.phase !== "NONE") return blocked(compliance.phase === "TOLERANCE"
        ? "El crédito está en período de tolerancia. Aún no admite otra prórroga."
        : "La política de cumplimiento impide conceder una nueva prórroga en este momento.");
      const plan = financialPlan(planCredit, now);
      if (!plan || plan.saldoPendiente <= 0) return blocked("No hay una cuota pendiente con calendario confirmado.");
      const extension = { ...extensionEligibility(planCredit, protections[0] ?? null, now), compliance };
      if (protections.length > 1 || extension.active || protections[0]?.status === "PENDING")
        return blocked("Ya hay una solicitud pendiente o una prórroga activa para este crédito.");
      const snapshot = hash(["vendedor-chat-prorroga-v1", actor.user.id, actor.user.aliadoId, actor.seller.id,
        actor.seller.accesoSedeId, actor.seller.sedeId, credit, today, protections, abonos.map(p => [p.id,p.valor,p.fechaAbono])]);
      const financial: AttentionFinancial = {
        version: parseInt(snapshot.slice(0,12),16), blockedReason: null,
        credits: [{ id: credit.id, number: String(credit.id), extension, lastPayment: null,
          state: plan.estadoPago === "MORA" ? "EN_MORA" : "AL_DIA" }],
      };
      const choices = saraExtensionOptions(financial, credit.id, now)
        .filter(choice => choice.promiseAmount <= 999999999999.99 && Math.round(choice.promiseAmount * 100) / 100 === choice.promiseAmount)
        .map(choice => ({ ...choice, key: hash([snapshot, choice]) }));
      if (!choices.length) return blocked("La cuota no admite una prórroga de uno o dos días desde su vencimiento.");
      if (confirmedKey === undefined) {
        const first = choices[0];
        return {
          status: "confirm", text: "Elige la fecha que acordaste con el titular. Confirma solo si solicitó la prórroga y se comprometió a pagar el importe indicado.",
          fields: [{ label: "Cuota", value: String(first.installmentNumber) },
            { label: "Vencimiento", value: date(first.installmentDueDate) },
            { label: "Compromiso de pago", value: money.format(first.promiseAmount) }],
          choices: choices.map(choice => ({ key: choice.key, label: `${choice.days} ${choice.days === 1 ? "día" : "días"} · ${date(choice.expiresOn)}` })),
        };
      }
      const selected = choices.find(choice => choice.key === confirmedKey);
      if (!selected) return blocked(changed);
      const actedAt = clock();
      if (colombiaDateKey(actedAt) !== today) return blocked(changed);
      const confirmed = validateSaraExtension(financial, {
        creditId: credit.id, requestId: requestId(confirmedKey), version: selected.version,
        days: selected.days, installmentNumber: selected.installmentNumber, installmentDueDate: selected.installmentDueDate,
        promiseAmount: selected.promiseAmount, promiseDate: selected.expiresOn, reason, observation,
      }, actedAt);
      if (!confirmed) return blocked(changed);
      const rule = evaluateMoraExceptionRule(planCredit, { ...confirmed, type: "PRORROGA", expiresOn: selected.expiresOn }, actedAt);
      if (rule.installmentNumber !== selected.installmentNumber || rule.installmentDueDate !== selected.installmentDueDate ||
          rule.installmentBalance < selected.promiseAmount) return blocked(changed);
      await register(db, actor, name, credit.id, selected, confirmedKey, actedAt);
      return { creditId: credit.id, reply: {
        status: "ok", text: `Prórroga aprobada. El compromiso de pago es de ${money.format(selected.promiseAmount)} para el ${date(selected.expiresOn)}.`,
      } };
    }, { isolationLevel: "ReadCommitted", timeout: 30000, maxWait: 10000 });
    if (!("creditId" in outcome)) return outcome;
    // A device-sync problem after COMMIT never triggers another grant.
    try {
      const result = await sync(outcome.creditId, { preventNewMoraBlock: true, forceRemoteAudit: true });
      if (result.action !== "FAILED") return outcome.reply;
    } catch { /* The regular mora worker reconciles the device independently. */ }
    return { ...outcome.reply, text: outcome.reply.text + " La actualización del equipo quedó pendiente." };
  };
}

export async function gestionarProrroga(actor: SellerChatActor, documento: string, confirmedKey?: string): Promise<SellerChatReply> {
  if (!sellerChatEnabled()) return blocked("La gestión desde el chat está desactivada.");
  const { default: prisma } = await import("../prisma");
  const { syncCreditMoraById } = await import("../credit-mora-sync");
  return createSellerExtensionService(prisma, syncCreditMoraById)(actor, documento, confirmedKey);
}
