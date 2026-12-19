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
const eligibleProcess = `p."state"='REVIEW' AND p."creditoId" IS NULL AND p."completedAt" IS NULL
  AND p."faceHash" IS NOT NULL AND p."docHash" IS NULL AND p."ticketHash" IS NULL AND p."mobileHash" IS NULL
  AND EXISTS (SELECT 1 FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId"
    AND a."revision"=p."revision"-1 AND a."state"='FACE_PENDING')
  AND NOT EXISTS (SELECT 1 FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId"
    AND a."revision"<p."revision" AND a."state" NOT IN ('FACE_RESERVED','FACE_PENDING'))
  AND EXISTS (SELECT 1 FROM public."AucoWebhookInbox" w WHERE w."kind"='veriface'
    AND w."processHash"=p."faceHash" AND w."status"='APPROVED' AND w.finished AND NOT w."needsReview")
  AND NOT EXISTS (SELECT 1 FROM public."AucoWebhookInbox" w WHERE w."processHash"=p."faceHash" AND w."needsReview")`;
type Selected = Row & Parameters<typeof fingerprint>[0] & { draftVersion: string };
const changed = () => new CreditApprovalError("AUCO_FACE_RESTART_CONFLICT",
  "La solicitud cambió o ya no permite otro intento. Consulta su estado antes de continuar.", 409);

async function inspect(id: number) {
  if (!productionAucoEnabled()) return null;
  const keys = productionKeys();
  if (!keys.whatsapp) return null;
  const [row] = await prisma.$queryRawUnsafe<Selected[]>(`
    SELECT p.*, d.id, d."usuarioId", d."vendedorId", d."sedeId", d."clienteDocumento", d.imei,
      d.payload, d.xmin::text AS "draftVersion"
    FROM public."AucoFactoryProcess" p JOIN public."CreditoBorrador" d ON d.id=p."draftId"
    WHERE p."draftId"=$1 AND ${openDraft} AND ${eligibleProcess}`, id);
  if (!row?.sealed || !row.faceHash) return null;
  const prior = openReceipt(row);
  const now = Date.now();
  const deadline = prior.startedAt + reviewWindow;
  const phone = prior.destination?.phone ?? prior.phone;
  const reference = prior.destination?.reference ?? row.processUuid;
  if (prior.channel !== "whatsapp" || !prior.face || prior.faceRestart || prior.identityAt ||
      prior.original || prior.signature || prior.signed || prior.surnameReview || prior.verifyingSince ||
      !Number.isSafeInteger(prior.startedAt) || !Number.isSafeInteger(prior.contactAuthorizedAt) ||
      !prior.contactAuthorizedAt || prior.contactAuthorizedAt < prior.startedAt || prior.contactAuthorizedAt > now ||
      !Number.isSafeInteger(prior.actorId) || prior.actorId <= 0 || now >= deadline || prior.startedAt > now ||
      prior.documentNumber !== row.clienteDocumento || prior.fingerprint !== fingerprint(row) ||
      !/^\+573\d{9}$/.test(phone)) return null;

  const draft = await prepare(id, prior);
  const seal = readFinancingTermsSeal(prior.snapshot.financialTermsSeal);
  if (!seal || seal.checksum !== readFinancingTermsSeal(draft.snapshot.financialTermsSeal)?.checksum ||
      draft.fingerprint !== prior.fingerprint || draft.signer.identification !== prior.documentNumber ||
      draft.signer.name !== prior.fullName || draft.signer.phone !== prior.phone ||
      draft.signer.email !== prior.email || seal.snapshot.folio !== prior.snapshot.aucoFolio ||
      seal.snapshot.documento !== prior.documentNumber) return null;

  const api = createAucoCreditClient(keys);
  if (!await api.inspectFaceRestart({ reference, documentNumber: prior.documentNumber,
    name: prior.fullName, code: prior.face, channel: "whatsapp", phone })) return null;
  return { row, prior, phone, reference, deadline, keys, api };
}

type Eligible = NonNullable<Awaited<ReturnType<typeof inspect>>>;

function makeProof({ row, prior, phone }: Eligible, actorId: number, expiresAt: number) {
  const key = process.env.AUCO_PRODUCTION_STORAGE_KEY;
  if (!key) throw Error("AUCO_CONFIGURATION");
  const mac = createHmac("sha256", Buffer.from(key, "base64url"))
    .update(JSON.stringify(["finser.auco.face-restart.v1", actorId, row.draftId, row.processUuid, row.revision,
      row.faceHash, row.draftVersion, prior.fingerprint, phone, expiresAt])).digest("hex");
  return `${expiresAt}.${mac}`;
}

export async function inspectAucoFaceRestart(id: number, actorId: number) {
  if (!Number.isSafeInteger(actorId) || actorId <= 0) throw changed();
  const current = await inspect(id);
  if (!current) return { available: false };
  const expiresAt = Math.min(current.deadline, Date.now() + proofWindow);
  if (expiresAt <= Date.now()) return { available: false };
  return { available: true, suffix: current.phone.slice(-4), proof: makeProof(current, actorId, expiresAt) };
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
      RETURNING p.*
    ), audited AS (
      INSERT INTO public."AucoFactoryAudit" ("draftId","revision","state")
      SELECT "draftId","revision","state" FROM reserved
    ) SELECT * FROM reserved`, row.draftId, row.draftVersion, sealed,
    row.revision, row.processUuid, row.faceHash, row.sealed, expiresAt);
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
    if (!current || expiresAt > current.deadline ||
        !timingSafeEqual(Buffer.from(proof), Buffer.from(makeProof(current, actorId, expiresAt)))) throw changed();
    const { row, prior, phone, reference, keys, api } = current;
    if (!row.sealed || !row.faceHash || await hasAlerts(prisma, row)) throw changed();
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
