import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import prisma from "@/lib/prisma";
import { readFinancingTermsSeal } from "@/lib/credit-amortization-contract";
import { CreditApprovalError } from "@/lib/credit-approval-errors";
import { tryAcquireSolicitudOperationLock } from "@/lib/firmaseguro-storage";
import { createAucoCreditClient } from "./client";
import { productionAucoEnabled, productionKeys } from "./config";
import { prepare } from "./draft";
import { hasAlerts, writeReceipt } from "./evidence";
import { digest, fingerprint, openReceipt, sealReceipt, type Receipt, type Row } from "./record";
import { confirmOrganization } from "./server";

const reviewWindow = 24 * 60 * 60 * 1000;
const proofWindow = 5 * 60 * 1000;
const openDraft = `d."estado"='ABIERTO' AND d."currentStep"=4 AND d."creditoId" IS NULL
  AND COALESCE(d."expiresAt", d."createdAt"+interval '15 days')>clock_timestamp()`;
const eligibleProcess = `p."state" IN ('REVIEW','BLOCKED','FACE_PENDING') AND p."creditoId" IS NULL AND p."completedAt" IS NULL
  AND p."faceHash" IS NOT NULL AND p."docHash" IS NULL AND p."ticketHash" IS NULL AND p."mobileHash" IS NULL
  AND EXISTS (SELECT 1 FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId"
    AND a."revision"=p."revision"-1 AND (a."state"='FACE_PENDING'
      OR (p."state"='FACE_PENDING' AND a."state"='FACE_RESERVED')))
  AND NOT EXISTS (SELECT 1 FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId"
    AND a."revision"<p."revision" AND a."state" NOT IN ('FACE_RESERVED','FACE_PENDING'))`;

// Re-evaluate the entire inbox at reservation. Only the webhook receiver can
// assign the capture-only key. Legacy blocks and any mixed evidence stay closed.
const sourceForRestart = `(SELECT CASE
    WHEN count(*)=0 AND p."state" IN ('FACE_PENDING','BLOCKED') THEN p."state"
    WHEN p."state"='REVIEW' AND bool_and(w."kind"='veriface' AND w."status"='APPROVED'
      AND w.finished AND NOT w."needsReview") THEN 'REVIEW'
    WHEN bool_and(w."kind"='veriface' AND w."status"='BLOCKED' AND w."needsReview"
      AND w."eventKey"=encode(sha256(convert_to('finser.auco.capture-block.v1:'||w."processHash"||':'
        ||CASE WHEN w.finished THEN '1' ELSE '0' END,'UTF8')),'hex')) THEN 'CAPTURE_BLOCK'
    END FROM public."AucoWebhookInbox" w WHERE w."processHash"=p."faceHash")`;
const reasons = {
  FACE_PENDING: "AUCO aún no registra capturas. Puedes enviar una invitación nueva al mismo WhatsApp.",
  BLOCKED: "La invitación venció sin capturas. Puedes enviar una nueva al mismo WhatsApp.",
  CAPTURE_BLOCK: "AUCO confirmó errores de captura. Pide al cliente que esté solo en la foto, con buena luz, y que muestre las dos caras de la cédula sin reflejos.",
  REVIEW: "AUCO devolvió una captura incompleta. El cliente debe repetir las fotos de la cédula y la selfie.",
};
type Selected = Row & Parameters<typeof fingerprint>[0] & {
  draftVersion: string; source: keyof typeof reasons | null; eligible: boolean;
};
const unavailable = (reason = "Esta solicitud no admite una nueva captura de identidad.") =>
  ({ available: false as const, reason });
const changed = () => new CreditApprovalError("AUCO_FACE_RESTART_CONFLICT",
  "La solicitud cambió o ya no permite otro intento. Consulta su estado antes de continuar.", 409);

async function inspect(id: number) {
  if (!productionAucoEnabled()) return unavailable();
  const keys = productionKeys();
  if (!keys.whatsapp) return unavailable();
  const [row] = await prisma.$queryRawUnsafe<Selected[]>(`
    SELECT p.*, d.id, d."usuarioId", d."vendedorId", d."sedeId", d."clienteDocumento", d.imei,
      d.payload, d.xmin::text AS "draftVersion", (${eligibleProcess}) AS eligible, ${sourceForRestart} AS source
    FROM public."AucoFactoryProcess" p JOIN public."CreditoBorrador" d ON d.id=p."draftId"
    WHERE p."draftId"=$1 AND ${openDraft} AND p."creditoId" IS NULL AND p."docHash" IS NULL
      AND p."state" IN ('FACE_PENDING','BLOCKED','REVIEW')`, id);
  if (!row?.sealed) return unavailable();
  const prior = openReceipt(row);
  if (prior.faceRestart) return unavailable("Ya se solicitó un nuevo intento. Consulta el estado en AUCO.");
  if (!row.eligible || !row.faceHash) return unavailable();
  const source = row.source;
  if (!source) return unavailable("El resultado requiere revisión en AUCO antes de continuar.");
  const now = Date.now();
  const deadline = prior.startedAt + reviewWindow;
  const phone = prior.destination?.phone ?? prior.phone;
  const reference = prior.destination?.reference ?? row.processUuid;
  if (now >= deadline) return unavailable("Venció el plazo de 24 horas para solicitar una nueva captura.");
  if (prior.channel !== "whatsapp" || !prior.face || prior.identityAt ||
      prior.original || prior.signature || prior.signed || prior.surnameReview || prior.verifyingSince ||
      !Number.isSafeInteger(prior.startedAt) || !Number.isSafeInteger(prior.contactAuthorizedAt) ||
      !prior.contactAuthorizedAt || prior.contactAuthorizedAt < prior.startedAt || prior.contactAuthorizedAt > now ||
      !Number.isSafeInteger(prior.actorId) || prior.actorId <= 0 || prior.startedAt > now ||
      prior.documentNumber !== row.clienteDocumento || prior.fingerprint !== fingerprint(row) ||
      !/^\+573\d{9}$/.test(phone)) return unavailable();

  const draft = await prepare(id, prior);
  const seal = readFinancingTermsSeal(prior.snapshot.financialTermsSeal);
  if (!seal || seal.checksum !== readFinancingTermsSeal(draft.snapshot.financialTermsSeal)?.checksum ||
      draft.fingerprint !== prior.fingerprint || draft.signer.identification !== prior.documentNumber ||
      draft.signer.name !== prior.fullName || draft.signer.phone !== prior.phone ||
      draft.signer.email !== prior.email || seal.snapshot.folio !== prior.snapshot.aucoFolio ||
      seal.snapshot.documento !== prior.documentNumber) return unavailable();

  const api = createAucoCreditClient(keys);
  if (!await api.inspectFaceRestart({ reference, documentNumber: prior.documentNumber,
    name: prior.fullName, code: prior.face, channel: "whatsapp", phone }, source)) {
    return unavailable(source === "FACE_PENDING"
      ? "AUCO no confirmó una invitación sin usar. Consulta el estado de la validación."
      : "AUCO no confirmó un error de captura recuperable. Revisa la validación en AUCO.");
  }
  return { available: true as const, row, prior, phone, reference, deadline, keys, api, source };
}

type Eligible = Extract<Awaited<ReturnType<typeof inspect>>, { available: true }>;

function makeProof({ row, prior, phone }: Eligible, actorId: number, expiresAt: number) {
  const key = process.env.AUCO_PRODUCTION_STORAGE_KEY;
  if (!key) throw Error("AUCO_CONFIGURATION");
  const mac = createHmac("sha256", Buffer.from(key, "base64url"))
    .update(JSON.stringify(["finser.auco.face-restart.v1", actorId, row.draftId, row.processUuid, row.revision,
      row.faceHash, row.state, row.source, row.draftVersion, prior.fingerprint, phone, expiresAt])).digest("hex");
  return `${expiresAt}.${mac}`;
}

export async function inspectAucoFaceRestart(id: number, actorId: number) {
  if (!Number.isSafeInteger(actorId) || actorId <= 0) throw changed();
  const current = await inspect(id);
  if (!current.available) return current;
  const expiresAt = Math.min(current.deadline, Date.now() + proofWindow);
  if (expiresAt <= Date.now()) return unavailable();
  return { available: true, reason: reasons[current.source], suffix: current.phone.slice(-4),
    proof: makeProof(current, actorId, expiresAt) };
}

async function reserve({ row }: Eligible, next: Receipt, expiresAt: number) {
  const sealed = sealReceipt({ ...row, state: "FACE_RESERVED", revision: row.revision + 1 }, next);
  const [saved] = await prisma.$queryRawUnsafe<Row[]>(`
    WITH locked AS (
      SELECT d.id FROM public."CreditoBorrador" d
      WHERE d.id=$1 AND d.xmin::text=$2 AND ${openDraft} FOR UPDATE
    ), reserved AS (
      UPDATE public."AucoFactoryProcess" p
      SET "state"='FACE_RESERVED', "revision"=p."revision"+1, "sealed"=$3,
        "faceHash"=NULL, "updatedAt"=clock_timestamp()
      WHERE p."draftId" IN (SELECT id FROM locked) AND p."revision"=$4
        AND p."processUuid"=$5::uuid AND p."faceHash"=$6 AND p."sealed"=$7
        AND clock_timestamp()<to_timestamp($8::double precision / 1000) AND ${eligibleProcess}
        AND ${sourceForRestart}=$9
      RETURNING p.*
    ), audited AS (
      INSERT INTO public."AucoFactoryAudit" ("draftId","revision","state")
      SELECT "draftId","revision","state" FROM reserved
    ) SELECT * FROM reserved`, row.draftId, row.draftVersion, sealed,
    row.revision, row.processUuid, row.faceHash, row.sealed, expiresAt, row.source);
  if (!saved || saved.revision !== row.revision + 1) throw changed();
  return saved;
}

export async function restartAucoFace(id: number, actorId: number, proof: string) {
  if (!Number.isSafeInteger(actorId) || actorId <= 0 || !/^\d{13}\.[a-f0-9]{64}$/.test(proof)) throw changed();
  const expiresAt = Number(proof.slice(0, 13));
  if (expiresAt <= Date.now() || expiresAt > Date.now() + proofWindow) throw changed();
  const lock = await tryAcquireSolicitudOperationLock(id);
  if (!lock) throw changed();
  try {
    const current = await inspect(id);
    if (!current.available || expiresAt > current.deadline ||
        !timingSafeEqual(Buffer.from(proof), Buffer.from(makeProof(current, actorId, expiresAt)))) throw changed();
    const { row, prior, phone, reference, keys, api } = current;
    if (!row.sealed || !row.faceHash || (current.source !== "CAPTURE_BLOCK" && await hasAlerts(prisma, row))) throw changed();
    await confirmOrganization(keys);
    const at = Date.now();
    if (at >= expiresAt) throw changed();

    const nextReference = randomUUID();
    const next: Receipt = {
      actorId: prior.actorId,
      channel: "whatsapp",
      startedAt: at,
      contactAuthorizedAt: at,
      fingerprint: prior.fingerprint,
      snapshot: prior.snapshot,
      phone: prior.phone,
      email: prior.email,
      fullName: prior.fullName,
      documentNumber: prior.documentNumber,
      destination: { reference: nextReference, phone, changes: prior.destination?.changes ?? [] },
      faceRestart: {
        actorId, at, previousFaceHash: row.faceHash, previousReference: reference,
        previousRevision: row.revision, previousSealed: row.sealed,
      },
    };
    const reserved = await reserve(current, next, expiresAt);
    try {
      const { code } = await api.createFace({ reference: nextReference, name: next.fullName,
        documentNumber: next.documentNumber, phone, channel: "whatsapp" });
      const nextHash = digest("veriface:" + code);
      if (nextHash === row.faceHash || next.destination?.changes.some(change => change.previousFaceHash === nextHash)) {
        throw Error("AUCO_REPLAY");
      }
      next.face = code;
      await writeReceipt(prisma, reserved, "FACE_PENDING", next);
    } catch {
      // A write or provider response can be lost after dispatch. Never submit again.
      delete next.face;
      await writeReceipt(prisma, reserved, "REVIEW", next).catch(() => undefined);
      throw new CreditApprovalError("AUCO_FACE_RESTART_UNCERTAIN",
        "No fue posible confirmar el nuevo intento. Consulta la solicitud antes de continuar.", 502);
    }
    return { state: "FACE_PENDING", message: "AUCO recibió el nuevo intento de validación por WhatsApp." };
  } finally {
    await lock.release();
  }
}
