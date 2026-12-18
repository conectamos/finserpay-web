import "server-only";
import type { Prisma } from "@/app/generated/prisma/client";
import { readAucoCreditDocument } from "@/lib/auco/credit-close";
import { getAucoEvidenceForDraft } from "@/lib/auco/evidence";
import { decodeApprovalRequestDocument } from "@/lib/approval-request-document";
import type { AnalystRequestDetail } from "@/lib/approval-request-detail-types";

type Db = Pick<Prisma.TransactionClient, "$queryRawUnsafe">;
type Identity = Pick<AnalystRequestDetail, "source" | "entityId">;
type Credit = Parameters<typeof readAucoCreditDocument>[0];

// Call only after authorizing this exact request in the analyst workspace.
// A signed record alone is insufficient. Verify the bound original and the
// current signed version. Never fall back to a legacy provider on failure.
export async function readRequestAucoSignature(db: Db, { source, entityId }: Identity) {
  if (source === "CREDIT") {
    const [credit] = await db.$queryRawUnsafe<Credit[]>(`
      SELECT "id","folio","clienteDocumento","contratoSnapshot","imei","deviceUid"
      FROM public."Credito" WHERE "id"=$1
        AND "contratoSnapshot" #>> '{firma,proveedorDigital}'='AUCO'`, entityId);
    if (!credit || credit.id !== entityId) return null;
    const signed = await readAucoCreditDocument(credit, db);
    if (signed?.provider !== "AUCO" || signed.status !== "SIGNED" || !signed.completedAt) return null;
    const pdf = decodeApprovalRequestDocument(signed.signedDocumentBase64, "documento-firmado");
    return pdf ? { bytes: pdf.bytes, signedAt: signed.completedAt } : null;
  }
  const draft = await getAucoEvidenceForDraft(entityId, db);
  if (!draft || draft.draftId !== entityId || draft.creditoId !== null || !draft.signed ||
      !draft.identityApproved || !draft.completedAt) return null;
  const pdf = decodeApprovalRequestDocument(draft.signedDocumentBase64, "documento-firmado");
  return pdf ? { bytes: pdf.bytes, signedAt: draft.completedAt } : null;
}

export async function readRequestAucoPdf(db: Db, identity: Identity) {
  return (await readRequestAucoSignature(db, identity))?.bytes ?? null;
}
