import "server-only";
import { getOperationalCase, OperationalCaseReadError } from "@/lib/approval-operations-read";
import prisma from "@/lib/prisma";
import { finalFaceNoticeAt, hasAlerts } from "./evidence";
import { finalFaceNameParts, fingerprint, openReceipt, type Receipt, type Row } from "./record";
import { aucoInboxIssueSql, type AucoInboxIssue } from "./solicitud-state";

export type AucoOperationsDiagnosis = {
  code: string;
  title: string;
  detail: string;
  action: "revalidate" | "verify" | "capture" | "remind" | "support" | "none";
};

type Database = Pick<typeof prisma, "$queryRawUnsafe">;
type Selected = Row & Parameters<typeof fingerprint>[0] & { issue: AucoInboxIssue | null; step: number; withdrawalPending: boolean };
const diagnosis = (code: string, title: string, detail: string, action: AucoOperationsDiagnosis["action"]): AucoOperationsDiagnosis =>
  ({ code, title, detail, action });
const notFound = () => new OperationalCaseReadError("CASE_NOT_FOUND", "Expediente AUCO no encontrado.", 404);
const support = "Si AUCO no confirma el estado, escala la solicitud a Administración Central o al soporte de AUCO.";

function inboxDiagnosis(issue: AucoInboxIssue | null, hasDocument: boolean) {
  switch (issue) {
    case "INVALIDATION":
      return diagnosis("IDENTITY_INVALIDATION", "AUCO informó una invalidación de identidad",
        hasDocument ? "Revisa la invalidación en AUCO antes de continuar con el folio." :
          "Revalida con AUCO para confirmar si la invalidación es definitiva. La entrega sigue bloqueada.", hasDocument ? "support" : "revalidate");
    case "ALERT":
      return diagnosis("AUCO_ALERT", "AUCO requiere revisar una alerta",
        "Consulta la revisión en el portal de AUCO. Mantén bloqueada la entrega hasta aclarar el aviso.", "support");
    case "SIGN_REJECT":
      return diagnosis("SIGN_REJECTED", "AUCO informó un rechazo o una cancelación del folio",
        "Consulta la trazabilidad del folio existente. Si el cliente ya firmó, verifica el PDF de ese mismo folio.", "verify");
    case "SIGN_EXPIRED":
      return diagnosis("SIGN_EXPIRED", "El folio venció en AUCO",
        "Revisa el folio existente con Administración Central o el soporte de AUCO antes de iniciar otro envío.", "support");
    case "MANUAL_FACE":
      return diagnosis("MANUAL_FACE", "AUCO informó una validación manual",
        hasDocument ? "Verifica el PDF y la validación del folio existente." :
          "Revalida con AUCO para comprobar la aprobación y continuar en esta misma solicitud.", hasDocument ? "verify" : "revalidate");
    case "CAPTURE_BLOCK":
      return diagnosis("TECHNICAL_CAPTURE_BLOCK", "AUCO informó un error de captura",
        hasDocument ? "Revisa la evidencia antes de continuar con el folio existente." :
          "Consulta si la solicitud permite pedir fotos nuevas por WhatsApp.", hasDocument ? "support" : "capture");
    case "VERIFY_PDF":
      return diagnosis("VERIFY_EXISTING_PDF", "AUCO notificó una firma",
        "Verifica la firma y el PDF del folio existente. La entrega requiere el certificado y el documento verificados.", "verify");
    default:
      return null;
  }
}

function pdfDiagnosis(stage: Receipt["pdfReview"]) {
  switch (stage) {
    case "DOWNLOAD":
      return diagnosis("PDF_DOWNLOAD_REVIEW", "El PDF aún no se pudo descargar",
        "Verifica de nuevo el PDF del mismo folio cuando esté disponible en AUCO.", "verify");
    case "INTEGRITY":
      return diagnosis("PDF_INTEGRITY_REVIEW", "Falta comprobar la integridad del PDF",
        "Verifica el documento del mismo folio. Mantén bloqueada la entrega hasta que FINSER PAY confirme su integridad.", "verify");
    case "CERTIFICATE_LAYOUT":
      return diagnosis("PDF_CERTIFICATE_REVIEW", "Falta comprobar las firmas y el certificado",
        "Verifica el PDF del mismo folio para comprobar sus firmas y el certificado de AUCO.", "verify");
    default:
      return null;
  }
}

export async function readAucoOperationsDiagnosis(id: number, db: Database = prisma): Promise<AucoOperationsDiagnosis> {
  const item = await getOperationalCase("DRAFT", id, db);
  if (item.signature.provider !== "AUCO") throw notFound();
  const [row] = await db.$queryRawUnsafe<Selected[]>(`
    SELECT p.*, d.id, d."usuarioId", d."vendedorId", d."sedeId", d."clienteDocumento", d.imei,
      d.payload, d."currentStep" AS step, (d."withdrawalRequestedAt" IS NOT NULL) AS "withdrawalPending", ${aucoInboxIssueSql} AS issue
    FROM public."AucoFactoryProcess" p JOIN public."CreditoBorrador" d ON d.id=p."draftId"
    WHERE p."draftId"=$1 AND p."creditoId" IS NULL AND d."creditoId" IS NULL AND d.estado='ABIERTO'
      AND d."currentStep" IN (3,4,5) AND COALESCE(d."expiresAt",d."createdAt"+interval '15 days')>now()`, id);
  if (!row) throw notFound();
  if (row.withdrawalPending) return diagnosis("WITHDRAWAL_PENDING", "Solicitud pausada por desistimiento",
    "Administración Central debe atender la solicitud. La validación, la firma y la entrega están bloqueadas.", "none");

  let receipt: Receipt | undefined;
  try {
    if (row.sealed) receipt = openReceipt(row);
  } catch {
    return diagnosis("RECEIPT_UNAVAILABLE", "La evidencia local requiere revisión", support, "support");
  }
  if (receipt?.identityRejection?.reason === "INVALIDATED") {
    return diagnosis("IDENTITY_REJECTED", "Identidad invalidada por AUCO",
      "La invalidación está confirmada. Mantén cerrada la solicitud.", "none");
  }
  const hasDocument = !!row.docHash;
  const notice = inboxDiagnosis(row.issue, hasDocument);
  if (notice && (row.issue === "INVALIDATION" || row.issue === "ALERT")) return notice;
  if (receipt?.folioRedirect?.status === "RESERVED") {
    return diagnosis("CANCELLATION_UNCONFIRMED", "Cancelación del folio por confirmar",
      "Consulta el folio original en AUCO antes de iniciar otro envío. Puedes verificar una firma existente.", hasDocument ? "verify" : "support");
  }
  if ((receipt?.faceRestart || receipt?.folioRedirect) &&
      await hasAlerts(db, { ...row, faceHash: null, docHash: null }, receipt.faceRestart, receipt.folioRedirect)) {
    return diagnosis("PRIOR_EVIDENCE_REVIEW", "La evidencia anterior requiere revisión",
      "Consulta en AUCO los avisos de la invitación o del folio anterior antes de continuar.", "support");
  }
  if (row.state === "SIGNED") {
    if (item.signature.status === "SIGNED" && row.completedAt && receipt?.signed && hasDocument) {
      return diagnosis("SIGNED", "Firma y PDF verificados", "El folio está disponible en el expediente.", "none");
    }
    return diagnosis("SIGNED_EVIDENCE_REVIEW", "La firma registrada requiere verificar su evidencia",
      "Consulta el folio existente con Administración Central. Mantén bloqueada la entrega mientras se revisa.", "support");
  }
  if (row.state === "SIGN_RESERVED" || (row.state === "REVIEW" && receipt?.original && !receipt.signature)) {
    return diagnosis("SIGN_DISPATCH_UNCONFIRMED", "Envío del folio por confirmar",
      "Consulta primero si AUCO creó el folio. " + support, "support");
  }
  if (row.state === "FACE_RESERVED" || (row.state === "REVIEW" && receipt?.channel === "whatsapp" && !receipt.face && !hasDocument)) {
    return diagnosis("FACE_DISPATCH_UNCONFIRMED", "Envío de la validación por confirmar",
      "Consulta primero si AUCO creó la invitación. " + support, "support");
  }
  if (receipt && receipt.fingerprint !== fingerprint(row)) {
    return diagnosis("DRAFT_CHANGED", "Los datos de la solicitud cambiaron",
      "Revisa el expediente con Administración Central antes de autorizar otro envío.", "support");
  }
  if (notice && row.issue !== "VERIFY_PDF") return notice;
  const pdf = hasDocument ? pdfDiagnosis(receipt?.pdfReview) : null;
  if (pdf) return pdf;
  if (notice) return notice;
  if (receipt?.signatureReminder?.status === "RESERVED" || receipt?.signatureReminder?.status === "UNCERTAIN") {
    return diagnosis("REMINDER_UNCONFIRMED", "Recordatorio por confirmar",
      "Verifica el folio existente en AUCO antes de solicitar otro recordatorio.", hasDocument ? "verify" : "support");
  }
  if (hasDocument) {
    if (row.state === "SIGN_PENDING" && !receipt?.verifyingSince) {
      if (receipt?.signatureDelivery) return diagnosis("SIGN_PENDING", "El folio está pendiente de firma por correo",
        "El cliente puede completar la firma desde el correo electrónico registrado. Si ya firmó, verifica el PDF del mismo folio.", "verify");
      return diagnosis("SIGN_PENDING", "El folio está pendiente de firma",
        "Puedes consultar si el folio admite un recordatorio al mismo WhatsApp. Si el cliente ya firmó, verifica el PDF.", "remind");
    }
    return diagnosis("SIGNATURE_REVIEW", "Falta confirmar la firma o el PDF",
      "Verifica el folio existente. La entrega requiere el PDF y el certificado comprobados.", "verify");
  }
  if (row.state === "READY" || row.state === "SHARED") {
    return diagnosis("FACE_NOT_STARTED", "La validación facial aún no está en curso",
      "Consulta las opciones de envío disponibles en el expediente o en la fábrica.", "none");
  }
  if (!receipt || !row.faceHash || !receipt.face) {
    return diagnosis("DRAFT_EVIDENCE_REVIEW", "Los datos de la solicitud requieren revisión",
      "Consulta el expediente con Administración Central antes de continuar.", "support");
  }
  if (row.step !== 4 || receipt.channel !== "whatsapp") {
    return diagnosis("FACE_CHANNEL_REVIEW", "La validación requiere consultar su canal",
      "Revisa el paso de identidad y firma en la fábrica para continuar con la invitación existente.", "none");
  }
  if (!receipt.identityAt && Number.isSafeInteger(receipt.startedAt) && Date.now() >= receipt.startedAt + 86_400_000) {
    return diagnosis("FACE_INVITATION_EXPIRED", "Venció el plazo de esta invitación",
      "Consulta si AUCO permite una nueva captura para esta misma solicitud.", "capture");
  }
  if (row.state === "FACE_APPROVED") {
    return diagnosis("FACE_APPROVED", "Identidad aprobada",
      "Revalida con AUCO para continuar con el folio de esta misma solicitud.", "revalidate");
  }
  if (row.state === "FACE_PENDING" || row.state === "REVIEW") {
    const approved = await finalFaceNoticeAt(db, row);
    if (approved !== null && !finalFaceNameParts(receipt.snapshot, receipt.fullName)) {
      return diagnosis("NAME_REVIEW", "El nombre requiere comprobarse en AUCO",
        "El cruce parcial requiere componentes de nombre y apellidos que se puedan distinguir. Revalida con AUCO para comprobar el nombre completo.", "revalidate");
    }
    if (approved !== null || row.state === "REVIEW") {
      return diagnosis("FACE_REVIEW", "Falta confirmar la validación facial",
        "Revalida con AUCO para consultar la cédula y el nombre de la invitación existente.", "revalidate");
    }
    return diagnosis("FACE_PENDING", "La validación facial sigue pendiente",
      "Si el cliente ya completó las fotos, revalida con AUCO para consultar el resultado.", "revalidate");
  }
  return diagnosis("FACE_BLOCKED", "La validación facial está bloqueada",
    "Revalida con AUCO para confirmar si el resultado permite continuar con esta solicitud.", "revalidate");
}
