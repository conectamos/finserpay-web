import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { isFinserPayCentralAlly } from "@/lib/aliados";
import { analystCenterPrivateHeaders, requireAnalystCenterActor } from "@/lib/analyst-center-http";
import { getNominalApprovalWorkspaceSessionUser } from "@/lib/auth";
import { CreditApprovalError } from "@/lib/credit-approval-errors";
import prisma from "@/lib/prisma";
import { isAdminRole } from "@/lib/roles";
import { createAucoCreditClient, type AucoCreditClient } from "./client";
import { origin, productionAucoEnabled, productionKeys } from "./config";
import { digest, fingerprint, openReceipt, type Row } from "./record";

export const capturePrivateHeaders = {
  ...analystCenterPrivateHeaders,
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'none'; sandbox",
};

const roles = ["front", "back", "selfie"] as const;
type CaptureRole = typeof roles[number];
const productionHost = "ac-veriface-prod.s3.us-east-1.amazonaws.com";
const proofWindow = 300_000;
const maxImageBytes = 5 * 1024 * 1024;
const imageTimeout = 8_000;
const unavailable = () => new CreditApprovalError(
  "AUCO_CAPTURE_UNAVAILABLE", "La captura no está disponible. Consulta nuevamente la evidencia del proceso activo.", 404,
);
const invalid = () => new CreditApprovalError("INVALID_REQUEST", "La consulta de capturas no es válida.", 400);

type Candidate = Row & Parameters<typeof fingerprint>[0] & { draftVersion: string; processVersion: string };
type ProviderCaptures = NonNullable<Awaited<ReturnType<AucoCreditClient["readFaceCaptures"]>>>;

export async function selectCaptureActor(request: Request, id: string) {
  const actor = await requireAnalystCenterActor();
  const user = await getNominalApprovalWorkspaceSessionUser();
  if (!user || user.id !== actor.id || !isAdminRole(user.rolNombre) ||
      !isFinserPayCentralAlly(user.aliadoAccesoCodigo)) {
    throw new CreditApprovalError("FORBIDDEN", "La consulta de capturas requiere una cuenta de Administración Central.", 403);
  }
  const requestOrigin = request.headers.get("origin");
  if ((requestOrigin && requestOrigin !== origin) ||
      ![null, "same-origin"].includes(request.headers.get("sec-fetch-site"))) {
    throw new CreditApprovalError("INVALID_ORIGIN", "Origen no permitido.", 403);
  }
  if (!/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647) throw invalid();
  return { id: Number(id), actorId: actor.id };
}

async function activeCandidate(id: number) {
  const [row] = await prisma.$queryRawUnsafe<Candidate[]>(`
    SELECT p.*, d.id, d."usuarioId", d."vendedorId", d."sedeId", d."clienteDocumento", d.imei, d.payload,
      d.xmin::text AS "draftVersion", p.xmin::text AS "processVersion"
    FROM public."AucoFactoryProcess" p
    JOIN public."CreditoBorrador" d ON d.id=p."draftId"
    JOIN public."Usuario" u ON u.id=d."usuarioId"
    JOIN public."Sede" s ON s.id=d."sedeId"
    JOIN public."Aliado" a ON a.id=s."aliadoId"
    WHERE p."draftId"=$1 AND p.state IN ('FACE_PENDING','FACE_APPROVED','SIGN_RESERVED','SIGN_PENDING','REVIEW','BLOCKED','SIGNED')
      AND p."creditoId" IS NULL AND p."completedAt" IS NULL AND p."faceHash" IS NOT NULL
      AND d.estado='ABIERTO' AND d."withdrawalRequestedAt" IS NULL AND d."currentStep"=4
      AND d."creditoId" IS NULL AND d."closedAt" IS NULL AND d."closedReason" IS NULL
      AND u.activo AND s.activa AND a.activo
      AND COALESCE(d."expiresAt",d."createdAt"+interval '15 days')>clock_timestamp()
      AND NOT EXISTS (SELECT 1 FROM public."VeriffIdentityValidation" x WHERE x."draftId"=d.id)
      AND NOT EXISTS (SELECT 1 FROM public."FirmaSeguroProcess" x WHERE x."draftId"=d.id)
      AND NOT EXISTS (SELECT 1 FROM public."FirmaSeguroDraftDispatch" x WHERE x."draftId"=d.id)`, id);
  if (!row?.sealed || !row.faceHash) return null;
  const receipt = openReceipt(row);
  if (!receipt.face || digest("veriface:" + receipt.face) !== row.faceHash ||
      receipt.fingerprint !== fingerprint(row) || !receipt.documentNumber || !receipt.fullName ||
      receipt.documentNumber !== row.clienteDocumento || receipt.snapshot.clienteDocumento !== receipt.documentNumber ||
      receipt.snapshot.clienteNombre !== receipt.fullName) return null;
  const reference = receipt.destination?.reference ?? row.processUuid;
  const phone = receipt.destination?.phone ?? receipt.phone;
  if (receipt.channel !== "whatsapp" || !phone || !/^\+573\d{9}$/.test(phone) || !reference) return null;
  return { row, receipt, input: {
    code: receipt.face, reference, channel: receipt.channel, phone,
    name: receipt.fullName, documentNumber: receipt.documentNumber,
  } };
}

type CandidateContext = NonNullable<Awaited<ReturnType<typeof activeCandidate>>>;
function binding({ row, receipt }: CandidateContext) {
  return [
    row.draftId, row.processUuid, row.revision, row.state, row.draftVersion, row.processVersion,
    row.faceHash, receipt.fingerprint, digest(row.sealed!),
  ];
}

async function unchanged(candidate: CandidateContext) {
  const current = await activeCandidate(candidate.row.draftId);
  return !!current && JSON.stringify(binding(current)) === JSON.stringify(binding(candidate));
}

async function loadCaptures(id: number) {
  if (!productionAucoEnabled()) return null;
  const keys = productionKeys();
  const candidate = await activeCandidate(id);
  if (!candidate) return null;
  let provider: ProviderCaptures | null;
  try {
    provider = await createAucoCreditClient(keys).readFaceCaptures(candidate.input);
  } catch (error) {
    if (error instanceof Error && error.message === "AUCO_MISMATCH") return null;
    throw error;
  }
  if (!provider || !/^[a-f0-9]{64}$/.test(provider.providerFingerprint) ||
      !await unchanged(candidate)) return null;
  return { candidate, provider };
}

function signedImageUrl(value: string | undefined) {
  if (!value || value.length > 8192) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.hostname !== productionHost ||
        (url.port && url.port !== "443") || url.username || url.password || url.hash || url.pathname === "/") return null;
    const signed = url.searchParams;
    if (signed.getAll("X-Amz-Signature").length !== 1 ||
        !/^[a-f0-9]{64}$/i.test(signed.get("X-Amz-Signature") ?? "") ||
        signed.get("X-Amz-Algorithm") !== "AWS4-HMAC-SHA256" ||
        !signed.get("X-Amz-Credential") || !signed.get("X-Amz-Date") ||
        !signed.get("X-Amz-Expires") || !signed.get("X-Amz-SignedHeaders")) return null;
    for (const key of signed.keys()) {
      if (signed.getAll(key).length !== 1) return null;
    }
    return url;
  } catch { return null; }
}

function captureProof(candidate: CandidateContext, provider: ProviderCaptures, actorId: number,
  number: number, role: CaptureRole, url: URL, expires: number) {
  const key = process.env.AUCO_PRODUCTION_STORAGE_KEY;
  if (!key) throw Error("AUCO_CONFIGURATION");
  return `${expires}.${createHmac("sha256", Buffer.from(key, "base64url"))
    .update(JSON.stringify(["finser.auco.face-capture.v1", actorId, expires, binding(candidate),
      provider.providerFingerprint, number, role, url.origin, url.pathname])).digest("hex")}`;
}

export async function inspectFaceCaptures(id: number, actorId: number) {
  const loaded = await loadCaptures(id);
  if (!loaded) return { available: false as const };
  const { candidate, provider } = loaded;
  const expires = Date.now() + proofWindow;
  return {
    available: true as const,
    status: provider.status,
    attempts: provider.attempts.map(attempt => ({
      number: attempt.number,
      date: attempt.date,
      outcome: attempt.successful === true ? "SUCCESS" : attempt.successful === false ? "FAILED" : "UNKNOWN",
      similarity: attempt.similarity,
      errorCodes: attempt.errorCodes,
      signalCodes: attempt.signalCodes,
      images: roles.flatMap(role => {
        const url = signedImageUrl(attempt.images[role]);
        if (!url) return [];
        const proof = captureProof(candidate, provider, actorId, attempt.number, role, url, expires);
        return [{ role, href: `/api/aprobaciones/centro/auco/${id}/capturas/${attempt.number}/${role}?proof=${proof}` }];
      }),
    })),
  };
}

async function downloadCapture(url: URL) {
  let response: Response;
  try {
    response = await fetch(url, { method: "GET", credentials: "omit", redirect: "error", cache: "no-store",
      headers: { Accept: "image/jpeg, image/png" }, signal: AbortSignal.timeout(imageTimeout) });
  } catch { throw unavailable(); }
  const contentType = response.headers.get("content-type")?.toLowerCase();
  const reader = response.body?.getReader();
  if (!reader) throw unavailable();
  try {
    const length = response.headers.get("content-length");
    if (!response.ok || response.status !== 200 || response.redirected ||
        (contentType !== "image/jpeg" && contentType !== "image/png") ||
        (length !== null && (!/^\d+$/.test(length) || Number(length) > maxImageBytes))) throw unavailable();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxImageBytes) throw unavailable();
      chunks.push(value);
    }
    const bytes = Buffer.concat(chunks);
    const jpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    const png = bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    if ((length !== null && Number(length) !== size) || !(contentType === "image/jpeg" ? jpeg : png)) throw unavailable();
    return { bytes, contentType };
  } catch { throw unavailable(); }
  finally { await reader.cancel().catch(() => undefined); }
}

export async function readFaceCapture(id: number, actorId: number, attempt: string, role: string, proof: string) {
  if (!/^[1-9]\d{0,2}$/.test(attempt) || !roles.includes(role as CaptureRole) ||
      !/^\d{13}\.[a-f0-9]{64}$/.test(proof)) throw invalid();
  const expires = Number(proof.split(".")[0]);
  const now = Date.now();
  if (expires <= now || expires > now + proofWindow) throw unavailable();
  const loaded = await loadCaptures(id);
  if (!loaded) throw unavailable();
  const { candidate, provider } = loaded;
  const selected = provider.attempts.find(value => value.number === Number(attempt));
  const url = signedImageUrl(selected?.images[role as CaptureRole]);
  if (!url) throw unavailable();
  const expected = captureProof(candidate, provider, actorId, Number(attempt), role as CaptureRole, url, expires);
  if (!timingSafeEqual(Buffer.from(proof), Buffer.from(expected))) throw unavailable();
  const asset = await downloadCapture(url);
  if (expires <= Date.now() || !await unchanged(candidate)) throw unavailable();
  return new Response(new Uint8Array(asset.bytes), { headers: {
    ...capturePrivateHeaders,
    "Content-Type": asset.contentType,
    "Content-Length": String(asset.bytes.length),
    "Content-Disposition": "inline",
  } });
}
