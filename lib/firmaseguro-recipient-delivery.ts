import "server-only";

import { createHash } from "node:crypto";
import prisma from "@/lib/prisma";
import { firmaSeguroRecipientDeliverySchemaStatements } from "@/scripts/firmaseguro-recipient-delivery-schema.mjs";
import { FirmaSeguroApiError, firmaSeguroEditSignature, firmaSeguroResendSignature, firmaSeguroSignIn,
  isFirmaSeguroCompletedStatus } from "@/lib/firmaseguro";
import { isVerifiedPendingSignatureStatus, supportsPendingSignatureRecipientDelivery } from "@/lib/approval-operations-core";
import { inspectPendingFirmaSeguroRecipient, FirmaSeguroRecipientProviderError,
  frozenFirmaSeguroRecipientIdentity } from "@/lib/firmaseguro-recipient-provider";
import { openFirmaSeguroPortalRecipient, FirmaSeguroPortalError,
  type FirmaSeguroPortalRecipient } from "@/lib/firmaseguro-portal";
import { tryAcquireSolicitudOperationLock, type FirmaSeguroProcessRow } from "@/lib/firmaseguro-storage";
import { getUnresolvedDraftDispatch } from "@/lib/firmaseguro-draft-dispatch-ledger";
import { isFirmaSeguroPortalResendEnabled } from "@/lib/firmaseguro-portal-rollout";

export type FirmaSeguroRecipientDeliveryStatus = "PREPARING" | "EDITING" | "RECIPIENT_UPDATED" | "RESENDING"
  | "RESENT" | "EDIT_UNCERTAIN" | "RESEND_FAILED" | "RESEND_UNCERTAIN" | "FAILED_SAFE";
type Contact = { phone: string; email: string | null;
  source?: "FROZEN_REQUEST" | "ACKNOWLEDGED_EDIT" | "PROVIDER_READBACK" | "PORTAL_READBACK";
  transport?: "PORTAL" | "API"; configuredNotificationChannel?: "WHATSAPP" };
export type FirmaSeguroRecipientDeliveryRow = {
  id: string; draftId: number; processUuid: string; signatureId: number;
  actorUserId: number; actorName: string; reason: string; intentSha256: string;
  beforeContact: Contact; afterContact: Contact; status: FirmaSeguroRecipientDeliveryStatus;
  lastError: string | null; createdAt: Date; updatedAt: Date; editedAt: Date | null; resentAt: Date | null;
};
export class FirmaSeguroRecipientDeliveryError extends Error {
  constructor(readonly code: string, message: string, readonly status = 409) {
    super(message); this.name = "FirmaSeguroRecipientDeliveryError";
  }
}
let setup: Promise<void> | null = null;
export function ensureFirmaSeguroRecipientDeliverySchema() {
  if (!setup) setup = prisma.$transaction(async db => {
    for (const sql of firmaSeguroRecipientDeliverySchemaStatements()) await db.$executeRawUnsafe(sql);
  }).catch(error => { setup = null; throw error; });
  return setup;
}
export async function getFirmaSeguroRecipientDelivery(id: string) {
  const rows = await prisma.$queryRawUnsafe<FirmaSeguroRecipientDeliveryRow[]>(
    `SELECT * FROM "FirmaSeguroRecipientDelivery" WHERE "id"=$1::uuid`, id);
  return rows[0] || null;
}
async function latestAcknowledgedRecipient(draftId: number, processUuid: string) {
  const rows = await prisma.$queryRawUnsafe<FirmaSeguroRecipientDeliveryRow[]>(
    `SELECT * FROM "FirmaSeguroRecipientDelivery" WHERE "draftId"=$1 AND "processUuid"=$2
      AND "editedAt" IS NOT NULL ORDER BY "editedAt" DESC,"createdAt" DESC,"id" DESC LIMIT 1`, draftId, processUuid);
  return rows[0] ? acknowledgedRecipient(rows[0]) : undefined;
}
function acknowledgedRecipient(row: FirmaSeguroRecipientDeliveryRow) {
  if (!row.editedAt) return undefined;
  // This is the durable acknowledgement of our PUT, not a provider phone readback.
  return { processUuid: row.processUuid, signatureId: row.signatureId,
    phone: row.afterContact.phone, email: row.afterContact.email, confirmedAt: row.editedAt };
}
type Input = {
  id: string; draftId: number; processUuid: string; actor: { id: number; nombre: string }; reason: string;
  phone: string | null; email: string | null; hasPhone: boolean; hasEmail: boolean;
};
function intentHash(input: Input) {
  return createHash("sha256").update(JSON.stringify({ version: 2, draftId: input.draftId,
    processUuid: input.processUuid, actorId: input.actor.id, reason: input.reason,
    phone: { present: input.hasPhone, value: input.phone }, email: { present: input.hasEmail, value: input.email } })).digest("hex");
}
function assertReplay(row: FirmaSeguroRecipientDeliveryRow, input: Input) {
  if (row.actorUserId !== input.actor.id)
    throw new FirmaSeguroRecipientDeliveryError("IDEMPOTENCY_CONFLICT",
      `Esta operación fue registrada por ${row.actorName}. Debe retomarla el mismo usuario responsable.`);
  if (row.draftId !== input.draftId || row.processUuid !== input.processUuid
    || row.reason !== input.reason || row.intentSha256 !== intentHash(input))
    throw new FirmaSeguroRecipientDeliveryError("IDEMPOTENCY_CONFLICT", "Esta confirmación pertenece a otro reenvío de firma.");
}
export function publicFirmaSeguroRecipientDelivery(row: FirmaSeguroRecipientDeliveryRow) {
  const transport = row.afterContact.transport === "PORTAL" ? "PORTAL" as const : "API" as const;
  const configuredNotificationChannel = transport === "PORTAL"
    && row.afterContact.configuredNotificationChannel === "WHATSAPP" ? "WHATSAPP" as const : null;
  const metadataEditUncertain = ["EDIT_UNCERTAIN", "EDITING"].includes(row.status)
    && row.beforeContact.source !== undefined
    && !["PROVIDER_READBACK", "PORTAL_READBACK"].includes(row.beforeContact.source);
  const message = row.status === "RESENT" ? transport === "PORTAL"
    ? configuredNotificationChannel === "WHATSAPP"
      ? "FirmaSeguro aceptó la solicitud de reenvío del mismo documento con notificaciones por WhatsApp configuradas. La emisión y la entrega al cliente no están confirmadas."
      : "El portal de FirmaSeguro confirmó la solicitud de reenvío del mismo documento. El canal y la entrega al cliente no están confirmados."
    : "FirmaSeguro aceptó la solicitud de reenvío por correo del mismo documento. La entrega al correo y el envío por WhatsApp no están confirmados."
    : row.status === "RESEND_FAILED" ? "El contacto quedó actualizado en FirmaSeguro. El reenvío fue rechazado; puedes reintentar este mismo documento."
    : row.status === "RESEND_UNCERTAIN" || row.status === "RESENDING"
      ? "El contacto está actualizado, pero FirmaSeguro no confirmó el reenvío. Consulta su estado antes de repetirlo."
    : row.status === "EDIT_UNCERTAIN" || row.status === "EDITING"
      ? metadataEditUncertain
        ? "FirmaSeguro no confirmó el cambio de contacto y su consulta no muestra el celular. Revisa este mismo proceso en FirmaSeguro antes de volver a enviarlo."
        : "FirmaSeguro no confirmó el cambio de contacto. Reintenta esta misma operación para verificarlo."
    : row.status === "FAILED_SAFE" ? "FirmaSeguro rechazó el cambio de contacto. El documento original se conservó."
    : "El contacto está preparado para reenviar el mismo documento.";
  return { id: row.id, status: row.status, message, processUuid: row.processUuid, transport,
    configuredNotificationChannel,
    notificationChannel: row.status === "RESENT" ? transport === "PORTAL" ? "UNCONFIRMED" as const : "EMAIL" as const : null,
    deliveryStatus: "UNCONFIRMED" as const,
    sentPhone: row.editedAt ? row.afterContact.phone : undefined, sentEmail: row.editedAt ? row.afterContact.email : undefined,
    retryable: !metadataEditUncertain
      && ["PREPARING", "RECIPIENT_UPDATED", "RESEND_FAILED", "EDIT_UNCERTAIN", "EDITING"].includes(row.status) };
}
function definitiveRejection(error: unknown) {
  return error instanceof FirmaSeguroApiError && error.status >= 400 && error.status < 500 && error.status !== 408;
}
function failureSummary(error: unknown) {
  return error instanceof FirmaSeguroApiError ? `FirmaSeguro HTTP ${error.status}` : "FirmaSeguro sin confirmación de respuesta";
}
async function transition(id: string, from: FirmaSeguroRecipientDeliveryStatus[], status: FirmaSeguroRecipientDeliveryStatus,
  options: { edited?: boolean; resent?: boolean; error?: string | null } = {}) {
  const rows = await prisma.$queryRawUnsafe<FirmaSeguroRecipientDeliveryRow[]>(
    `UPDATE "FirmaSeguroRecipientDelivery" SET "status"=$2,"updatedAt"=(CURRENT_TIMESTAMP AT TIME ZONE 'UTC'),
      "editedAt"=CASE WHEN $3 THEN COALESCE("editedAt",CURRENT_TIMESTAMP AT TIME ZONE 'UTC') ELSE "editedAt" END,
      "resentAt"=CASE WHEN $4 THEN COALESCE("resentAt",CURRENT_TIMESTAMP AT TIME ZONE 'UTC') ELSE "resentAt" END,
      "lastError"=$5 WHERE "id"=$1::uuid AND "status"=ANY($6::text[]) RETURNING *`,
    id, status, options.edited === true, options.resent === true, options.error ?? null, from);
  return rows[0] || await getFirmaSeguroRecipientDelivery(id);
}
async function currentPendingProcess(draftId: number, processUuid: string) {
  const drafts = await prisma.$queryRawUnsafe<Array<{ id: number; estado: string; creditoId: number | null;
    currentStep: number; expiresAt: Date | null; createdAt: Date; platform: string; withdrawalPending: boolean }>>(
    `SELECT "id","estado","creditoId","currentStep","expiresAt","createdAt",
      (to_jsonb(d)->>'withdrawalRequestedAt' IS NOT NULL) AS "withdrawalPending",
      COALESCE(NULLIF(BTRIM("plataforma"),''),"payload"->>'plataformaDispositivo','') AS "platform"
      FROM "CreditoBorrador" d WHERE "id"=$1`, draftId);
  const draft = drafts[0];
  if (!draft || draft.estado !== "ABIERTO" || draft.creditoId !== null || draft.currentStep < 3 || draft.currentStep > 4
    || (draft.expiresAt || new Date(new Date(draft.createdAt).getTime() + 15 * 86400000)) <= new Date())
    throw new FirmaSeguroRecipientDeliveryError("DRAFT_NOT_AVAILABLE", "La solicitud ya no está abierta para reenviar su firma.");
  if (draft.withdrawalPending) throw new FirmaSeguroRecipientDeliveryError("SOLICITUD_DESISTIMIENTO_PENDIENTE", "La solicitud está pausada por desistimiento.");
  if (!supportsPendingSignatureRecipientDelivery(draft.platform))
    throw new FirmaSeguroRecipientDeliveryError("PLATFORM_NOT_SUPPORTED", "La plataforma de esta solicitud no permite gestionar el destinatario de la firma.");
  if (await getUnresolvedDraftDispatch(draftId))
    throw new FirmaSeguroRecipientDeliveryError("SIGNATURE_PENDING", "Hay un envío de firma en curso o pendiente de conciliación.");
  const rows = await prisma.$queryRawUnsafe<Array<FirmaSeguroProcessRow & { activeCount: number }>>(
    `SELECT *,COUNT(*) OVER()::integer AS "activeCount" FROM "FirmaSeguroProcess"
      WHERE "draftId"=$1 AND "supersededAt" IS NULL ORDER BY "createdAt" DESC,"id" DESC LIMIT 1`, draftId);
  const process = rows[0];
  if (!process || process.activeCount !== 1 || process.processUuid !== processUuid || process.creditoId !== null)
    throw new FirmaSeguroRecipientDeliveryError("PROCESS_CHANGED", "La firma vigente cambió. Actualiza el expediente.");
  if (process.completedAt || process.signedDocumentBase64 || isFirmaSeguroCompletedStatus(process.status))
    throw new FirmaSeguroRecipientDeliveryError("SIGNATURE_ALREADY_COMPLETED", "El cliente ya firmó. No se reenviará una firma completada.");
  if (!isVerifiedPendingSignatureStatus(process.status) || process.lastError)
    throw new FirmaSeguroRecipientDeliveryError("SIGNATURE_NOT_PENDING", "La firma ya no está pendiente. Actualiza su estado.");
  return process;
}

function assertPortalRecipient(recipient: FirmaSeguroPortalRecipient, signatureId: number) {
  if (recipient.signatureId !== signatureId || recipient.contactVerification !== "PROVIDER_READBACK"
    || recipient.contactSource !== "PORTAL_READBACK" || !/^3\d{9}$/.test(recipient.phone)
    || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient.email))
    throw new FirmaSeguroRecipientDeliveryError("SIGNATURE_RECIPIENT_CHANGED", "El portal no confirmó el destinatario del mismo documento.");
  if (recipient.notificationChannels?.whatsApp !== true || recipient.notificationChannels?.email !== false)
    throw new FirmaSeguroRecipientDeliveryError("SIGNATURE_NOTIFICATION_CHANNEL_UNVERIFIED",
      "El proceso debe tener notificaciones por WhatsApp habilitadas y por correo deshabilitadas. Revisa su configuración en FirmaSeguro.");
}
function assertPortalRollout(draftId: number) {
  if (!isFirmaSeguroPortalResendEnabled(draftId))
    throw new FirmaSeguroRecipientDeliveryError("SIGNATURE_PORTAL_NOT_ENABLED",
      "El reenvío desde el portal está pendiente de validación y aún no está habilitado.");
}
function sameContact(recipient: { phone: string; email: string | null }, contact: Contact) {
  return recipient.phone === contact.phone && (recipient.email || null) === contact.email;
}
function portalFailureSummary(error: unknown) {
  // Persist only the adapter's stable code, never page contents, credentials or request data.
  return error instanceof FirmaSeguroPortalError ? `Portal FirmaSeguro: ${error.code}`
    : "Portal FirmaSeguro sin confirmación de respuesta";
}
function portalDefinitiveRejection(error: unknown, stage: "EDIT" | "RESEND") {
  return error instanceof FirmaSeguroPortalError && error.stage === stage && !error.uncertain;
}
async function deliverThroughPortal(input: Input, existing: FirmaSeguroRecipientDeliveryRow | null, process: FirmaSeguroProcessRow) {
  assertPortalRollout(input.draftId);
  let row = existing;
  let signatureId: number;
  let identity: { identification: string; firstName: string; firstLastName: string };
  if (row) {
    // A replay must tolerate an email edit whose acknowledgement was lost. The
    // immutable signer identity and ledger id bind the portal; API email metadata cannot.
    signatureId = row.signatureId;
    identity = frozenFirmaSeguroRecipientIdentity(process);
  } else {
    const { token } = await firmaSeguroSignIn();
    const bound = await inspectPendingFirmaSeguroRecipient(token, process,
      await latestAcknowledgedRecipient(input.draftId, input.processUuid));
    signatureId = bound.signatureId;
    const contact = bound.editPayload.contact_information;
    if (typeof contact.identification !== "string" || !contact.identification.trim())
      throw new FirmaSeguroRecipientDeliveryError("SIGNATURE_RECIPIENT_CHANGED", "No se pudo vincular la identidad del firmante al portal.");
    identity = { identification: contact.identification, firstName: contact.first_name, firstLastName: contact.first_last_name };
  }
  if (!process.draftFolio)
    throw new FirmaSeguroRecipientDeliveryError("SIGNATURE_FOLIO_MISSING", "La firma no tiene un folio verificable para abrirla en el portal.");
  const portal = await openFirmaSeguroPortalRecipient({ processUuid: process.processUuid,
    folio: process.draftFolio, signatureId, identity });
  try {
    let recipient = await portal.inspect();
    assertPortalRecipient(recipient, signatureId);
    await currentPendingProcess(input.draftId, input.processUuid);
    if (!row) {
      const beforeContact: Contact = { phone: recipient.phone, email: recipient.email, source: "PORTAL_READBACK" };
      const afterContact: Contact = { phone: input.hasPhone ? input.phone! : recipient.phone,
        email: input.hasEmail ? input.email : recipient.email, transport: "PORTAL", configuredNotificationChannel: "WHATSAPP" };
      if (!/^3\d{9}$/.test(afterContact.phone) || !afterContact.email
        || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(afterContact.email))
        throw new FirmaSeguroRecipientDeliveryError("SIGNATURE_CONTACT_INVALID", "Indica un celular y correo válidos para el destinatario.", 400);
      row = await prisma.$transaction(async db => {
        const previous = await db.$queryRawUnsafe<FirmaSeguroRecipientDeliveryRow[]>(
          `SELECT * FROM "FirmaSeguroRecipientDelivery" WHERE "id"=$1::uuid`, input.id);
        if (previous[0]) { assertReplay(previous[0], input); return previous[0]; }
        const active = await db.$queryRawUnsafe<Array<{ id: string }>>(
          `SELECT "id" FROM "FirmaSeguroRecipientDelivery" WHERE "draftId"=$1 AND "processUuid"=$2
            AND "status" NOT IN ('RESENT','FAILED_SAFE') LIMIT 1`, input.draftId, input.processUuid);
        if (active.length) throw new FirmaSeguroRecipientDeliveryError("SIGNATURE_PENDING", "Hay un cambio de contacto pendiente. Retoma esa misma operación antes de iniciar otra.");
        const inserted = await db.$queryRawUnsafe<FirmaSeguroRecipientDeliveryRow[]>(
          `INSERT INTO "FirmaSeguroRecipientDelivery" ("id","draftId","processUuid","signatureId","actorUserId","actorName",
            "reason","intentSha256","beforeContact","afterContact","status")
            VALUES ($1::uuid,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,'PREPARING') RETURNING *`,
          input.id, input.draftId, input.processUuid, signatureId, input.actor.id, input.actor.nombre,
          input.reason, intentHash(input), JSON.stringify(beforeContact), JSON.stringify(afterContact));
        return inserted[0];
      });
    }
    // Never turn a historical API row into a portal operation, even if another
    // writer appeared between the initial lookup and this insert.
    if (row.afterContact.transport !== "PORTAL" || row.signatureId !== signatureId)
      throw new FirmaSeguroRecipientDeliveryError("IDEMPOTENCY_CONFLICT", "La confirmación pertenece a otro medio de gestión de firma.");
    if (row.status === "EDITING" || row.status === "EDIT_UNCERTAIN") {
      if (sameContact(recipient, row.afterContact))
        row = (await transition(row.id, ["EDITING", "EDIT_UNCERTAIN"], "RECIPIENT_UPDATED", { edited: true }))!;
      else if (sameContact(recipient, row.beforeContact))
        row = (await transition(row.id, ["EDITING", "EDIT_UNCERTAIN"], "PREPARING"))!;
      else throw new FirmaSeguroRecipientDeliveryError("SIGNATURE_RECIPIENT_CHANGED", "El contacto del portal cambió durante la operación. Requiere revisión técnica.");
    }
    if (row.status === "PREPARING") {
      if (sameContact(recipient, row.afterContact)) {
        row = (await transition(row.id, ["PREPARING"], "RECIPIENT_UPDATED", { edited: true }))!;
      } else {
        if (!sameContact(recipient, row.beforeContact))
          throw new FirmaSeguroRecipientDeliveryError("SIGNATURE_RECIPIENT_CHANGED", "El contacto del portal cambió antes de la edición. Actualiza el expediente.");
        await currentPendingProcess(input.draftId, input.processUuid);
        assertPortalRollout(input.draftId);
        row = (await transition(row.id, ["PREPARING"], "EDITING"))!;
        try {
          await portal.edit({ phone: row.afterContact.phone, email: row.afterContact.email! });
        } catch (error) {
          row = (await transition(row.id, ["EDITING"], portalDefinitiveRejection(error, "EDIT") ? "FAILED_SAFE" : "EDIT_UNCERTAIN",
            { error: portalFailureSummary(error) }))!;
          return publicFirmaSeguroRecipientDelivery(row);
        }
        // A click acknowledgement alone does not establish the contact. Any
        // failure in the following read remains uncertain and cannot trigger resend.
        try {
          recipient = await portal.inspect();
          assertPortalRecipient(recipient, row.signatureId);
          if (!sameContact(recipient, row.afterContact))
            throw new FirmaSeguroRecipientDeliveryError("SIGNATURE_RECIPIENT_CHANGED", "El portal no confirmó el contacto actualizado.");
        } catch (error) {
          row = (await transition(row.id, ["EDITING"], "EDIT_UNCERTAIN", { error: portalFailureSummary(error) }))!;
          return publicFirmaSeguroRecipientDelivery(row);
        }
        row = (await transition(row.id, ["EDITING"], "RECIPIENT_UPDATED", { edited: true }))!;
      }
    }
    if (row.status === "RECIPIENT_UPDATED" || row.status === "RESEND_FAILED") {
      await currentPendingProcess(input.draftId, input.processUuid);
      recipient = await portal.inspect();
      assertPortalRecipient(recipient, row.signatureId);
      if (!sameContact(recipient, row.afterContact))
        throw new FirmaSeguroRecipientDeliveryError("SIGNATURE_RECIPIENT_CHANGED", "El portal no confirmó el nuevo contacto. Revisa el expediente antes de reenviar.");
      assertPortalRollout(input.draftId);
      row = (await transition(row.id, ["RECIPIENT_UPDATED", "RESEND_FAILED"], "RESENDING"))!;
      try { await portal.resend({ phone: row.afterContact.phone, email: row.afterContact.email }); }
      catch (error) {
        row = (await transition(row.id, ["RESENDING"], portalDefinitiveRejection(error, "RESEND") ? "RESEND_FAILED" : "RESEND_UNCERTAIN",
          { error: portalFailureSummary(error) }))!;
        return publicFirmaSeguroRecipientDelivery(row);
      }
      row = (await transition(row.id, ["RESENDING"], "RESENT", { resent: true }))!;
    }
    return publicFirmaSeguroRecipientDelivery(row);
  } finally {
    // Closing a session cannot revoke an already persisted provider acknowledgement.
    await portal.close().catch(() => undefined);
  }
}

/** A delivery correction changes provider contact only; all contractual snapshots remain immutable. */
export async function deliverExistingFirmaSeguroSignature(input: Input) {
  await ensureFirmaSeguroRecipientDeliverySchema();
  let row = await getFirmaSeguroRecipientDelivery(input.id);
  if (row) {
    assertReplay(row, input);
    if (["RESENT", "FAILED_SAFE", "RESENDING", "RESEND_UNCERTAIN"].includes(row.status)) return publicFirmaSeguroRecipientDelivery(row);
  }
  const lock = await tryAcquireSolicitudOperationLock(input.draftId);
  if (!lock) throw new FirmaSeguroRecipientDeliveryError("SIGNATURE_BUSY", "Hay una gestión de esta solicitud en curso. Intenta de nuevo en unos momentos.");
  try {
    // Re-read after the exclusive session lock. No transaction reacquires this lock.
    row = await getFirmaSeguroRecipientDelivery(input.id);
    if (row) {
      assertReplay(row, input);
      if (["RESENT", "FAILED_SAFE", "RESENDING", "RESEND_UNCERTAIN"].includes(row.status)) return publicFirmaSeguroRecipientDelivery(row);
    }
    const process = await currentPendingProcess(input.draftId, input.processUuid);
    if (!row || row.afterContact.transport === "PORTAL")
      return await deliverThroughPortal(input, row, process);
    // Only durable pre-portal operations may replay the historical API transport.
    const { token } = await firmaSeguroSignIn();
    const knownRecipient = await latestAcknowledgedRecipient(input.draftId, input.processUuid);
    let recipient: Awaited<ReturnType<typeof inspectPendingFirmaSeguroRecipient>>;
    try {
      recipient = await inspectPendingFirmaSeguroRecipient(token, process, knownRecipient);
    } catch (error) {
      // An unacknowledged email change can no longer match the frozen address.
      // That is not evidence of success, failure, or permission to repeat the PUT.
      if (row && ["EDITING", "EDIT_UNCERTAIN"].includes(row.status)
        && error instanceof FirmaSeguroRecipientProviderError && error.code === "FIRMASEGURO_RECIPIENT_UNVERIFIED") {
        row = (await transition(row.id, ["EDITING", "EDIT_UNCERTAIN"], "EDIT_UNCERTAIN",
          { error: "No se puede conciliar el contacto sin una respuesta verificable del proveedor" }))!;
        return publicFirmaSeguroRecipientDelivery(row);
      }
      throw error;
    }
    if (row && recipient.signatureId !== row.signatureId)
      throw new FirmaSeguroRecipientDeliveryError("SIGNATURE_RECIPIENT_CHANGED", "El destinatario de FirmaSeguro cambió. Requiere revisión técnica.");
    if (row.status === "EDITING" || row.status === "EDIT_UNCERTAIN") {
      // Only a complete provider contact readback can reconcile a lost PUT.
      if (recipient.contactVerification === "BOUND_METADATA") {
        row = (await transition(row.id, ["EDITING", "EDIT_UNCERTAIN"], "EDIT_UNCERTAIN",
          { error: "FirmaSeguro no expone el celular para conciliar el PUT sin respuesta" }))!;
        return publicFirmaSeguroRecipientDelivery(row);
      }
      if (recipient.phone === row.afterContact.phone && (recipient.email || null) === row.afterContact.email)
        row = (await transition(row.id, ["EDITING", "EDIT_UNCERTAIN"], "RECIPIENT_UPDATED", { edited: true }))!;
      else if (recipient.phone === row.beforeContact.phone && (recipient.email || null) === row.beforeContact.email)
        row = (await transition(row.id, ["EDITING", "EDIT_UNCERTAIN"], "PREPARING"))!;
      else throw new FirmaSeguroRecipientDeliveryError("SIGNATURE_RECIPIENT_CHANGED", "El contacto en FirmaSeguro cambió durante la operación. Requiere revisión técnica.");
    }
    if (row.status === "PREPARING") {
      if (recipient.contactVerification === "PROVIDER_READBACK"
        && recipient.phone === row.afterContact.phone && (recipient.email || null) === row.afterContact.email) {
        row = (await transition(row.id, ["PREPARING"], "RECIPIENT_UPDATED", { edited: true }))!;
      } else {
        row = (await transition(row.id, ["PREPARING"], "EDITING"))!;
        try {
          await firmaSeguroEditSignature(token, { ...recipient.editPayload, contact_information: {
            ...recipient.editPayload.contact_information, mobile_number: row.afterContact.phone,
            email: row.afterContact.email || recipient.editPayload.contact_information.email,
          } });
        } catch (error) {
          row = (await transition(row.id, ["EDITING"], definitiveRejection(error) ? "FAILED_SAFE" : "EDIT_UNCERTAIN",
            { error: failureSummary(error) }))!;
          return publicFirmaSeguroRecipientDelivery(row);
        }
        row = (await transition(row.id, ["EDITING"], "RECIPIENT_UPDATED", { edited: true }))!;
      }
    }
    if (row.status === "RECIPIENT_UPDATED" || row.status === "RESEND_FAILED") {
      // Recheck the same pending signer. Metadata-only GETs cannot verify a phone;
      // they may proceed only with this durable PUT acknowledgement and bound email.
      recipient = await inspectPendingFirmaSeguroRecipient(token,
        await currentPendingProcess(input.draftId, input.processUuid), acknowledgedRecipient(row));
      if (recipient.signatureId !== row.signatureId
        || (recipient.contactVerification === "PROVIDER_READBACK" && recipient.phone !== row.afterContact.phone)
        || (recipient.contactVerification === "BOUND_METADATA" && !row.editedAt)
        || (recipient.email || null) !== row.afterContact.email)
        throw new FirmaSeguroRecipientDeliveryError("SIGNATURE_RECIPIENT_CHANGED", "FirmaSeguro no confirmó el nuevo contacto. Revisa el expediente antes de reenviar.");
      row = (await transition(row.id, ["RECIPIENT_UPDATED", "RESEND_FAILED"], "RESENDING"))!;
      try {
        await firmaSeguroResendSignature(token, row.signatureId);
      } catch (error) {
        row = (await transition(row.id, ["RESENDING"], definitiveRejection(error) ? "RESEND_FAILED" : "RESEND_UNCERTAIN",
          { error: failureSummary(error) }))!;
        return publicFirmaSeguroRecipientDelivery(row);
      }
      row = (await transition(row.id, ["RESENDING"], "RESENT", { resent: true }))!;
    }
    return publicFirmaSeguroRecipientDelivery(row);
  } catch (error) {
    if (error instanceof FirmaSeguroPortalError)
      throw new FirmaSeguroRecipientDeliveryError(error.code, error.message, error.status);
    if (error instanceof FirmaSeguroRecipientProviderError)
      throw new FirmaSeguroRecipientDeliveryError(error.code, error.message, error.status);
    if (error instanceof FirmaSeguroApiError)
      throw new FirmaSeguroRecipientDeliveryError("SIGNATURE_REFRESH_FAILED", "No se pudo verificar el destinatario vigente con FirmaSeguro. Intenta actualizar el expediente.", 502);
    throw error;
  } finally { await lock.release(); }
}
