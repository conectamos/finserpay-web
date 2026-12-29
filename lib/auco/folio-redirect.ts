import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { readFinancingTermsSeal } from "@/lib/credit-amortization-contract";
import { tryAcquireSolicitudOperationLock } from "@/lib/firmaseguro-storage";
import prisma from "@/lib/prisma";
import { createAucoCreditClient, type AucoCreditClient } from "./client";
import { productionAucoEnabled, productionKeys } from "./config";
import { prepare } from "./draft";
import { AUCO_FACE_RESERVATION_LIMIT, aucoFaceLimitMessage, aucoFaceReservationCountSql, hasAlerts, lockAucoNotices, oldFolioHasFinish, previousIdentityHasAlert, writeReceipt } from "./evidence";
import { signatureLayout } from "./folio";
import type { Prepared } from "./flow";
import { digest, fingerprint, openReceipt, sealReceipt, type Receipt, type Row } from "./record";
import { confirmOrganization } from "./server";

const proofWindow = 5 * 60_000;
const openDraft = `d.estado='ABIERTO' AND d."withdrawalRequestedAt" IS NULL AND d."currentStep"=4 AND d."creditoId" IS NULL
  AND d."closedAt" IS NULL AND d."closedReason" IS NULL
  AND COALESCE(d."expiresAt",d."createdAt"+interval '15 days')>clock_timestamp()
  AND NOT EXISTS(SELECT 1 FROM public."VeriffIdentityValidation" x WHERE x."draftId"=d.id)
  AND NOT EXISTS(SELECT 1 FROM public."FirmaSeguroProcess" x WHERE x."draftId"=d.id)
  AND NOT EXISTS(SELECT 1 FROM public."FirmaSeguroDraftDispatch" x WHERE x."draftId"=d.id)`;
type Redirect = NonNullable<Receipt["folioRedirect"]>;
type Selected = Row & Parameters<typeof fingerprint>[0] & { draftVersion: string; faceReservations: number };
const unavailable = (reason = "Solo se puede cambiar el WhatsApp de un folio que AUCO confirma pendiente de firma.") =>
  ({ available: false as const, reason });
const changed = () => new FolioRedirectError("La solicitud cambió o AUCO no confirmó un folio pendiente. Actualiza el expediente.");

export class FolioRedirectError extends Error {
  constructor(message: string, readonly status = 409) { super(message); }
}

function providerInput(row: Row, receipt: Receipt) {
  const { signature, original } = receipt;
  if (receipt.signatureDelivery || !signature || !original || !/^[A-Za-z0-9_-]{2}$/.test(signature.signerId) ||
      row.docHash !== digest("document:" + signature.code)) return null;
  return { ...signature, originalSha256: original.sha, documentNumber: receipt.documentNumber,
    reference: receipt.destination?.reference ?? row.processUuid, name: receipt.fullName,
    phone: receipt.destination?.phone ?? receipt.phone, email: receipt.email, channel: "whatsapp" as const };
}

function checkedOriginal(receipt: Receipt, draft: Prepared) {
  const original = receipt.original;
  const seal = readFinancingTermsSeal(receipt.snapshot.financialTermsSeal);
  if (!original || !seal || seal.snapshot.folio !== original.folio || receipt.snapshot.aucoFolio !== original.folio ||
      seal.snapshot.documento !== receipt.documentNumber || draft.snapshot.aucoFolio !== original.folio ||
      draft.fingerprint !== receipt.fingerprint || draft.signer.identification !== receipt.documentNumber ||
      draft.signer.name !== receipt.fullName || draft.signer.phone !== receipt.phone ||
      draft.signer.email !== receipt.email ||
      readFinancingTermsSeal(draft.snapshot.financialTermsSeal)?.checksum !== seal.checksum) return null;
  const bytes = Buffer.from(original.bytes, "base64");
  return digest(bytes) === original.sha ? { bytes, original } : null;
}

export function restoreFolioRedirectSource(row: Row, receipt: Receipt) {
  const transfer = receipt.folioRedirect;
  if (!transfer || transfer.sourceRevision >= row.revision ||
      !/^[a-f0-9]{64}$/.test(transfer.sourceDocHash) || !/^[a-f0-9]{64}$/.test(transfer.sourceFaceHash)) {
    throw Error("AUCO_EVIDENCE");
  }
  const originalRow: Row = { ...row, revision: transfer.sourceRevision, state: "SIGN_PENDING",
    sealed: transfer.sourceSealed, faceHash: transfer.sourceFaceHash, docHash: transfer.sourceDocHash };
  const source = openReceipt(originalRow);
  if (source.folioRedirect || source.signed || !source.face || !source.identityAt || !source.original ||
      source.fingerprint !== receipt.fingerprint || source.documentNumber !== receipt.documentNumber ||
      source.fullName !== receipt.fullName || source.phone !== receipt.phone ||
      source.email !== receipt.email || source.channel !== "whatsapp" ||
      digest("veriface:" + source.face) !== transfer.sourceFaceHash || !providerInput(originalRow, source)) {
    throw Error("AUCO_EVIDENCE");
  }
  return { originalRow, source };
}

export async function renderRedirectedFolio(row: Row, receipt: Receipt, draft: Prepared) {
  const transfer = receipt.folioRedirect;
  if (transfer?.status !== "CANCELLED" || !transfer.cancelledAt || transfer.cancelledAt < transfer.at ||
      receipt.destination?.reference !== transfer.reference || receipt.destination.phone !== transfer.phone) {
    throw Error("AUCO_EVIDENCE");
  }
  const { source } = restoreFolioRedirectSource(row, receipt);
  const file = checkedOriginal(source, draft);
  if (!file) throw Error("AUCO_EVIDENCE");
  return { bytes: file.bytes, folio: file.original.folio, fileName: file.original.name, sha256: file.original.sha,
    ...await signatureLayout(file.bytes, receipt.fullName) };
}

export async function verifyPriorFolioCancellation(row: Row, receipt: Receipt, api: AucoCreditClient) {
  const transfer = receipt.folioRedirect;
  if (transfer?.status !== "CANCELLED") return false;
  const { originalRow, source } = restoreFolioRedirectSource(row, receipt);
  const input = providerInput(originalRow, source);
  return !!input && await api.confirmCancellation(input, transfer.at, true);
}

async function inspect(id: number, preview?: AucoCreditClient) {
  if (!productionAucoEnabled()) return unavailable();
  const keys = productionKeys();
  if (!keys.whatsapp) return unavailable();
  const [row] = await prisma.$queryRawUnsafe<Selected[]>(`
    SELECT p.*, d.id, d."usuarioId", d."vendedorId", d."sedeId", d."clienteDocumento", d.imei,
      d.payload, d.xmin::text AS "draftVersion", ${aucoFaceReservationCountSql('p."draftId"')} AS "faceReservations"
    FROM public."AucoFactoryProcess" p JOIN public."CreditoBorrador" d ON d.id=p."draftId"
    WHERE p."draftId"=$1 AND ${openDraft} AND p.state='SIGN_PENDING' AND p."creditoId" IS NULL
      AND p."faceHash" IS NOT NULL AND p."docHash" IS NOT NULL AND p."completedAt" IS NULL
      AND p."ticketHash" IS NULL AND p."mobileHash" IS NULL`, id);
  if (!row?.sealed || !row.faceHash || !row.docHash) return unavailable();
  if (row.faceReservations >= AUCO_FACE_RESERVATION_LIMIT) return unavailable(aucoFaceLimitMessage);
  const receipt = openReceipt(row);
  if (receipt.signatureDelivery) return unavailable("El folio está asignado al correo electrónico registrado. Consulta el expediente para gestionar su firma.");
  const input = providerInput(row, receipt);
  const deadline = receipt.startedAt + 86_400_000;
  if (!input || !receipt.face || receipt.folioRedirect || receipt.faceRestart?.manualMismatch || receipt.faceRestart?.mixedCapture || receipt.channel !== "whatsapp" ||
      receipt.signed || receipt.identityRejection || receipt.priorRejection || receipt.signatureTimeline ||
      receipt.verifyingSince || receipt.signatureReminder?.status === "UNCERTAIN" ||
      receipt.signatureReminder?.status === "RESERVED" || !receipt.identityAt || !receipt.contactAuthorizedAt ||
      receipt.identityAt < receipt.contactAuthorizedAt || !Number.isSafeInteger(deadline) || Date.now() >= deadline ||
      !/^\+573\d{9}$/.test(input.phone) || digest("veriface:" + receipt.face) !== row.faceHash ||
      row.clienteDocumento !== receipt.documentNumber || receipt.fingerprint !== fingerprint(row) ||
      await hasAlerts(prisma, row, receipt.faceRestart) || await oldFolioHasFinish(prisma, row.docHash)) return unavailable();
  const draft = await prepare(id, receipt);
  const file = checkedOriginal(receipt, draft);
  if (!file) return unavailable();
  await signatureLayout(file.bytes, receipt.fullName);
  const api = preview ?? createAucoCreditClient(keys);
  if (!await api.inspectUnsignedCancellationTarget(input)) return unavailable();
  return { available: true as const, row, receipt, input, api, keys, deadline,
    prior: { sealed: row.sealed, faceHash: row.faceHash, docHash: row.docHash } };
}

type Eligible = Extract<Awaited<ReturnType<typeof inspect>>, { available: true }>;

function proofFor({row, input, keys}: Eligible, actor: number, expires: number) {
  const key = process.env.AUCO_PRODUCTION_STORAGE_KEY;
  if (!key) throw Error("AUCO_CONFIGURATION");
  const mac = createHmac("sha256", Buffer.from(key, "base64url")).update(JSON.stringify([
    "finser.auco.folio-redirect.v1", actor, row.draftId, row.processUuid, row.revision, row.draftVersion,
    row.faceHash, row.docHash, fingerprint(row), input.phone, input.signerId, keys.company, expires,
  ])).digest("hex");
  return `${expires}.${mac}`;
}

async function hasCompletedSourceSignature(api: AucoCreditClient,
  input: NonNullable<ReturnType<typeof providerInput>>, identityAt: number | undefined) {
  try {
    const doc = await api.getDocument(input);
    if (doc.status !== "FINISH" || doc.signerStatus !== "FINISH" || doc.signerId !== input.signerId) return false;
    const trail = await api.getRoadmap({ code: input.code, signerId: input.signerId, phone: input.phone,
      channel: "whatsapp", identityAt });
    return trail.signed && !trail.review && !trail.priorRejection;
  } catch {
    return false;
  }
}

export async function inspectAucoFolioRedirect(id: number, actor: number, preview?: AucoCreditClient) {
  if (!Number.isSafeInteger(actor) || actor <= 0) throw changed();
  const offer = await inspect(id, preview);
  if (!offer.available) return offer;
  const expires = Math.min(offer.deadline, Date.now() + proofWindow);
  return { available: true as const, suffix: offer.input.phone.slice(-4), proof: proofFor(offer, actor, expires) };
}

async function saveRedirect(row: Row, version: string, state: "REVIEW" | "FACE_RESERVED" | "SIGN_PENDING",
  data: Receipt, transfer: Redirect, expire?: number) {
  const sealed = sealReceipt({ ...row, state, revision: row.revision + 1 }, data);
  const saved = await prisma.$transaction(async tx => {
    await lockAucoNotices(tx, [transfer.sourceDocHash, transfer.sourceFaceHash]);
    if (state!=="SIGN_PENDING" && (await oldFolioHasFinish(tx, transfer.sourceDocHash) ||
        await previousIdentityHasAlert(tx,transfer.sourceFaceHash) ||
        (state==="REVIEW" && await hasAlerts(tx, row, data.faceRestart)))) throw changed();
    const [result] = await tx.$queryRawUnsafe<Row[]>(`
      WITH open AS (
        SELECT d.id FROM public."CreditoBorrador" d
        WHERE d.id=$1 AND d.xmin::text=$2 AND ${openDraft} FOR UPDATE
      ), reserved AS (
        UPDATE public."AucoFactoryProcess" p
        SET state=$3,revision=p.revision+1,sealed=$4,"faceHash"=$5,"docHash"=$6,"updatedAt"=clock_timestamp()
        WHERE p."draftId" IN(SELECT id FROM open) AND p.revision=$7 AND p.sealed=$8 AND p."processUuid"=$9::uuid
          AND p.state=$10 AND p."creditoId" IS NULL AND p."completedAt" IS NULL
          AND p."faceHash"=$11 AND p."docHash"=$12 AND p."ticketHash" IS NULL AND p."mobileHash" IS NULL
          AND ($13::bigint IS NULL OR clock_timestamp()<to_timestamp($13::double precision/1000))
          AND ($3::text='SIGN_PENDING' OR ${aucoFaceReservationCountSql('p."draftId"')}<${AUCO_FACE_RESERVATION_LIMIT})
        RETURNING p.*
      ), audited AS (
        INSERT INTO public."AucoFactoryAudit" ("draftId",revision,state)
        SELECT "draftId",revision,state FROM reserved
      ) SELECT * FROM reserved`,
      row.draftId, version, state, sealed, state==="FACE_RESERVED" ? null : row.faceHash,
      state==="FACE_RESERVED" ? null : row.docHash,
      row.revision, row.sealed, row.processUuid, row.state, transfer.sourceFaceHash, transfer.sourceDocHash, expire ?? null);
    return result;
  });
  if (!saved) throw changed();
  return saved;
}

// The ordinary verifier still checks the original PDF and signer after the hold clears.
// This recovery never repeats cancellation or creates a capture.
export async function reconcileReservedFolio(row: Row, receipt: Receipt, api: AucoCreditClient) {
  const transfer = receipt.folioRedirect;
  if (row.state !== "REVIEW" || transfer?.status !== "RESERVED" ||
      row.docHash !== transfer.sourceDocHash || row.faceHash !== transfer.sourceFaceHash) return null;
  const { originalRow, source } = restoreFolioRedirectSource(row, receipt);
  const input = providerInput(originalRow, source);
  if (!input || !await hasCompletedSourceSignature(api, input, source.identityAt)) return null;
  const [draft] = await prisma.$queryRawUnsafe<{ draftVersion: string }[]>(`
    SELECT d.xmin::text AS "draftVersion" FROM public."CreditoBorrador" d
    WHERE d.id=$1 AND ${openDraft}`,row.draftId);
  if (!draft || !checkedOriginal(source, await prepare(row.draftId, source))) return null;
  const restored = await saveRedirect(row, draft.draftVersion, "SIGN_PENDING", source, transfer);
  return { row: restored, receipt: source };
}

export async function redirectAucoFolio(id: number, actor: number, proof: string, phone: string) {
  if (!Number.isSafeInteger(actor) || actor <= 0 || !/^3\d{9}$/.test(phone) ||
      !/^\d{13}\.[a-f0-9]{64}$/.test(proof)) throw changed();
  const expires = Number(proof.slice(0, 13));
  if (expires <= Date.now() || expires > Date.now() + proofWindow) throw changed();
  const lock = await tryAcquireSolicitudOperationLock(id);
  if (!lock) throw changed();
  try {
    const current = await inspect(id);
    const newPhone = "+57" + phone;
    if (!current.available || expires > current.deadline ||
        !timingSafeEqual(Buffer.from(proof), Buffer.from(proofFor(current, actor, expires)))) throw changed();
    if (current.input.phone === newPhone) throw new FolioRedirectError("Escribe un WhatsApp distinto al destino actual.", 400);
    const { api, row, receipt, keys, input, prior } = current;
    await confirmOrganization(keys);
    const at = Date.now();
    const reference = randomUUID();
    const transfer: Redirect = { status: "RESERVED", actorId: actor, at, phone: newPhone, reference,
      sourceDocHash: prior.docHash, sourceFaceHash: prior.faceHash, sourceRevision: row.revision, sourceSealed: prior.sealed };
    const reserved = await saveRedirect(row, row.draftVersion, "REVIEW", { ...receipt, folioRedirect: transfer }, transfer, expires);
    try {
      if (!await api.cancelUnsignedDocument(input)) throw Error("AUCO_CANCEL_UNCERTAIN");
    } catch (error) {
      if (error instanceof Error && error.message==="AUCO_CANCEL_CONFLICT") {
        await saveRedirect(reserved,row.draftVersion,"SIGN_PENDING",receipt,transfer);
        throw changed();
      }
      if (await hasCompletedSourceSignature(api,input,receipt.identityAt)) {
        await saveRedirect(reserved,row.draftVersion,"SIGN_PENDING",receipt,transfer);
        throw new FolioRedirectError("AUCO registró una firma en el folio anterior. Verifica la firma existente.");
      }
      throw new FolioRedirectError("AUCO no confirmó la cancelación. El folio quedó en revisión. No repitas el envío.", 502);
    }
    const now = Date.now();
    const next: Receipt = { actorId: actor, startedAt: now, contactAuthorizedAt: now, channel: "whatsapp",
      fingerprint: receipt.fingerprint, snapshot: receipt.snapshot, documentNumber: receipt.documentNumber,
      fullName: receipt.fullName, email: receipt.email, phone: receipt.phone,
      destination: { ...(receipt.destination?.initialAuthorization ? { initialAuthorization: receipt.destination.initialAuthorization } : {}),
        phone: newPhone, reference, changes: [...(receipt.destination?.changes ?? []), {
        at: now, analystId: actor, previousPhone: input.phone, previousReference: input.reference,
        previousActorId: receipt.actorId, previousContactAt: receipt.contactAuthorizedAt, previousFaceHash: prior.faceHash,
      }] }, folioRedirect: { ...transfer, status: "CANCELLED", cancelledAt: now },
      ...(receipt.faceRestart ? { faceRestart: receipt.faceRestart } : {}) };
    const invitation = await saveRedirect(reserved, row.draftVersion, "FACE_RESERVED", next, transfer);
    try {
      const { code } = await api.createFace({ reference, name: next.fullName, documentNumber: next.documentNumber,
        phone: newPhone, channel: "whatsapp" });
      const hash = digest("veriface:" + code);
      if (hash === prior.faceHash || next.destination?.changes.some(item => item.previousFaceHash === hash) ||
          next.faceRestart?.previousFaceHash === hash) throw Error("AUCO_REPLAY");
      next.face = code;
      await writeReceipt(prisma, invitation, "FACE_PENDING", next);
    } catch {
      delete next.face;
      await writeReceipt(prisma, invitation, "REVIEW", next).catch(() => undefined);
      throw new FolioRedirectError("No se pudo confirmar la nueva validación. Consulta la solicitud antes de continuar.", 502);
    }
    return { state: "FACE_PENDING" as const, message: "AUCO recibió una nueva validación para el WhatsApp autorizado." };
  } finally {
    await lock.release();
  }
}
