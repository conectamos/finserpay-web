import { createHash } from "node:crypto";
import { readFinancingTermsSeal } from "@/lib/credit-amortization-contract";
import { resolveContractualCreditImei } from "@/lib/credit-contract-imei";
import type { AucoEvidence } from "@/lib/auco/evidence";

const name = (v: unknown) => typeof v === "string"
  ? v.normalize("NFC").trim().replace(/\s+/g, " ").toUpperCase() : "";

/** The evidence reader owns AUCO verification. These checks bind the verified
 * result back to the exact draft, signed contract, PDF and consumer. */
export function verifiedAucoContract(
  evidence: AucoEvidence | null,
  expected: { draftId: number; creditId: number | null; document: string; imei: string;
    processUuid?: string; folio?: string; signedHash?: string },
) {
  if (!evidence || evidence.draftId !== expected.draftId || evidence.creditoId !== expected.creditId ||
      !evidence.signed || !evidence.identityApproved || !evidence.processUuid ||
      (expected.processUuid !== undefined && expected.processUuid !== evidence.processUuid) ||
      !Number.isSafeInteger(evidence.revision) || evidence.revision < 0 ||
      !evidence.completedAt || !Number.isFinite(evidence.completedAt.getTime()) ||
      !evidence.identityApprovedAt || !Number.isFinite(evidence.identityApprovedAt.getTime()) ||
      (evidence.providerSignedAt!=null && (!Number.isFinite(evidence.providerSignedAt.getTime()) ||
        evidence.providerSignedAt<=evidence.identityApprovedAt ||
        evidence.providerSignedAt.getTime()>evidence.completedAt.getTime()+60_000)) ||
      (evidence.otpMethod!==undefined && (evidence.channel!=="whatsapp" ||
        (evidence.otpMethod==="email"?evidence.signatureChannel!=="email":evidence.signatureChannel!=="whatsapp"))) ||
      evidence.identityApprovedAt > evidence.completedAt || !evidence.signedDocumentBase64 ||
      !evidence.signedHash || (expected.signedHash !== undefined && expected.signedHash !== evidence.signedHash) ||
      !evidence.draftFolio || (expected.folio !== undefined && evidence.draftFolio !== expected.folio) ||
      !/^[1-9]\d{5,9}$/.test(expected.document) || !/^\d{15}$/.test(expected.imei)) return null;
  const payload = evidence.draftPayload;
  const seal = readFinancingTermsSeal(payload?.financialTermsSeal);
  if (!seal || seal.snapshot.folio !== evidence.draftFolio ||
      seal.snapshot.documento !== expected.document || evidence.documentNumber !== expected.document ||
      payload.clienteDocumento !== expected.document || !["CEDULA_DE_CIUDADANIA", "CC"].includes(seal.snapshot.tipoDocumento) ||
      !name(evidence.fullName) || name(evidence.fullName) !== name(seal.snapshot.clienteNombre) ||
      name(evidence.fullName) !== name(payload.clienteNombre) || seal.snapshot.imei !== expected.imei ||
      (payload.imei || payload.deviceUid) !== expected.imei ||
      (payload.deviceUid && payload.deviceUid !== expected.imei)) return null;

  const pdf = Buffer.from(evidence.signedDocumentBase64, "base64");
  if (pdf.subarray(0, 5).toString() !== "%PDF-" ||
      createHash("sha256").update(pdf).digest("hex") !== evidence.signedHash) return null;
  return { seal, processUuid: evidence.processUuid, revision: evidence.revision, channel: evidence.channel,
    invitationChannel:evidence.invitationChannel, signatureChannel:evidence.signatureChannel,
    otpMethod:evidence.otpMethod, identityStatus:evidence.identityStatus,
    providerSignedAt:evidence.providerSignedAt??null, finishNoticeAt:evidence.finishNoticeAt??null,
    signedHash: evidence.signedHash, completedAt: evidence.completedAt,
    identityApprovedAt: evidence.identityApprovedAt, fileName: evidence.signedDocumentFileName };
}

export type VerifiedAucoContract = NonNullable<ReturnType<typeof verifiedAucoContract>>;

type CreditDocumentSource = {
  id: number; folio: string; clienteDocumento: string | null; contratoSnapshot?: unknown;
  imei?: string | null; deviceUid?: string | null;
};

/** Credit views must not switch to an older document when a receipt is missing. */
export async function readInitialAucoCreditDocument(
  credit: CreditDocumentSource,
  db?: Parameters<typeof import("@/lib/auco/evidence").getAucoEvidenceForCredit>[1],
) {
  const snapshot = credit.contratoSnapshot as {
    firma?: { proveedorDigital?: string; borradorId?: number; procesoUuid?: string; sha256?: string; revision?: number };
    financiero?: { selloFinanciero?: unknown };
  } | null;
  const signature = snapshot?.firma;
  const terms = readFinancingTermsSeal(snapshot?.financiero?.selloFinanciero);
  if (signature?.proveedorDigital !== "AUCO" || !signature.borradorId ||
      !signature.procesoUuid || !signature.sha256 || !terms) return null;
  const { getAucoEvidenceForCredit } = await import("@/lib/auco/evidence");
  const evidence = await getAucoEvidenceForCredit(credit.id, db).catch(() => {
    // Legacy download endpoints expose Error.message to their caller.
    throw new Error("No se pudo verificar el folio de AUCO.");
  });
  const verified = verifiedAucoContract(evidence, {
    draftId: signature.borradorId, creditId: credit.id, document: credit.clienteDocumento || "",
    imei: resolveContractualCreditImei(credit), processUuid: signature.procesoUuid,
    signedHash: signature.sha256, folio: credit.folio,
  });
  if (!verified || !evidence?.signedDocumentBase64 || verified.revision !== signature.revision ||
      verified.seal.checksum !== terms.checksum) return null;
  return {
    provider: "AUCO" as const, id: evidence.draftId, processUuid: verified.processUuid,
    status: "SIGNED", signedDocumentBase64: evidence.signedDocumentBase64,
    signedDocumentFileName: `folio-auco-${credit.id}.pdf`, completedAt: verified.completedAt,
  };
}

// Always verify the immutable original against the credit snapshot first.
// A completed correction replaces only the download, never the source evidence.
export async function readAucoCreditDocument(
  credit: CreditDocumentSource,
  db?: Parameters<typeof import("@/lib/auco/evidence").getAucoEvidenceForCredit>[1],
) {
  const initial = await readInitialAucoCreditDocument(credit, db);
  if (!initial) return null;
  const { currentAucoDocument } = await import("./reissue-document");
  return currentAucoDocument(db ?? (await import("@/lib/prisma")).default, credit.id, initial);
}
