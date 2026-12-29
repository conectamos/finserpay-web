import "server-only";
import { getOperationalCase, OperationalCaseReadError } from "@/lib/approval-operations-read";
import prisma from "@/lib/prisma";
import { AUCO_FACE_RESERVATION_LIMIT, aucoFaceReservationCountSql, finalFaceNoticeAt, hasAlerts } from "./evidence";
import { projectAucoControl } from "./operations-control";
import { finalFaceNameParts, fingerprint, openReceipt, type Receipt, type Row } from "./record";
import { aucoInboxIssueSql, type AucoInboxIssue } from "./solicitud-state";

export type AucoOperationsDiagnosis = {
  code: string;
  title: string;
  detail: string;
  action: "revalidate" | "verify" | "capture" | "remind" | "support" | "none";
};

type Database = Pick<typeof prisma, "$queryRawUnsafe">;
type Selected = Row & Parameters<typeof fingerprint>[0] & {
  issue: AucoInboxIssue | null; step: number; withdrawalPending: boolean; reservations: number; guardianNotice: boolean;
  documentFinished: boolean; draftVersion:string; processVersion:string; noticesVersion:string;
};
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
        "Si el cliente ya firmó, verifica el PDF de ese mismo folio. Si lo rechazó por error, consulta la reactivación con su autorización.", "verify");
    case "SIGN_EXPIRED":
      return diagnosis("SIGN_EXPIRED", "El folio venció en AUCO",
        "Consulta la reactivación del mismo folio con autorización del cliente. Si AUCO no la confirma, solicita soporte.", "support");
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

export async function readAucoOperationsDiagnosis(id: number, db: Database = prisma, central=false) {
  return (await readAucoOperationsContext(id,db,central)).diagnosis;
}

// Internal only. Never return the context (including the sealed receipt) from an HTTP handler.
export async function readAucoOperationsContext(id: number, db: Database = prisma, central=false) {
  const item = await getOperationalCase("DRAFT", id, db);
  if (item.signature.provider !== "AUCO") throw notFound();
  const [row] = await db.$queryRawUnsafe<Selected[]>(`
    SELECT p.*, d.id, d."usuarioId", d."vendedorId", d."sedeId", d."clienteDocumento", d.imei,
      d.payload, d."currentStep" AS step, (d."withdrawalRequestedAt" IS NOT NULL) AS "withdrawalPending",
      d.xmin::text AS "draftVersion", p.xmin::text AS "processVersion",
      (SELECT coalesce(string_agg(w.xmin::text,',' ORDER BY w."eventKey"),'') FROM public."AucoWebhookInbox" w
        WHERE w."processHash" IN (p."faceHash",p."docHash")) AS "noticesVersion",
      ${aucoFaceReservationCountSql('p."draftId"')} AS reservations, ${aucoInboxIssueSql} AS issue,
      EXISTS (SELECT 1 FROM public."AucoWebhookInbox" f
        WHERE f."processHash"=p."docHash" AND f.kind='document' AND f.status='FINISH'
          AND f.finished IS NULL AND f."needsReview" IS FALSE) AS "documentFinished",
      (SELECT count(*)=2
        AND count(*) FILTER (WHERE kind='veriface' AND status='BLOCKED' AND finished IS TRUE AND "needsReview"
          AND "eventKey"=encode(sha256(convert_to('finser.auco.blocked-face-alert.v1:'||p."faceHash"||':1','UTF8')),'hex'))=1
        AND count(*) FILTER (WHERE kind='veriface' AND status='VALIDATED' AND finished IS TRUE AND "needsReview"
          AND "eventKey"=encode(sha256(convert_to('finser.auco.manual-face-alert.v1:'||p."faceHash",'UTF8')),'hex'))=1
        AND min("receivedAt") FILTER (WHERE status='BLOCKED')<max("receivedAt") FILTER (WHERE status='VALIDATED')
        FROM public."AucoWebhookInbox" WHERE "processHash"=p."faceHash") AS "guardianNotice"
    FROM public."AucoFactoryProcess" p JOIN public."CreditoBorrador" d ON d.id=p."draftId"
    WHERE p."draftId"=$1 AND p."creditoId" IS NULL AND d."creditoId" IS NULL AND d.estado='ABIERTO'
      AND d."currentStep" IN (3,4,5) AND COALESCE(d."expiresAt",d."createdAt"+interval '15 days')>now()`, id);
  if (!row) throw notFound();
  let receipt: Receipt | undefined;
  try {
    if (row.sealed) receipt = openReceipt(row);
  } catch { /* Preserve the hold and never return a partial receipt. */ }
  const approved = !!row.faceHash && !row.docHash && !row.withdrawalPending && !row.issue &&
    !receipt?.identityAt && await finalFaceNoticeAt(db,row)!==null;
  const guardianCandidate = row.guardianNotice && row.issue==="ALERT" && row.revision===3 && row.reservations===1 &&
    row.step===4 && !row.docHash && !row.withdrawalPending && ["REVIEW","BLOCKED"].includes(row.state) &&
    !!receipt && receipt.channel==="whatsapp" && !receipt.signatureDelivery && !receipt.identityAt &&
    !receipt.identityRejection && !receipt.faceRestart && !receipt.original && !receipt.signature &&
    receipt.fingerprint===fingerprint(row);
  const result = guardianCandidate
    ? diagnosis("AUCO_ALERT","AUCO informó una aprobación manual",
      "Revalida con AUCO la aprobación y la captura de esta misma solicitud antes de enviar el folio.", "revalidate")
    : await explain(db,row,receipt,approved,item.signature.status==="SIGNED");
  const control=projectAucoControl(row,receipt,result.code,approved,AUCO_FACE_RESERVATION_LIMIT,central,guardianCandidate);
  return {diagnosis:{...result,control},row,receipt};
}

export async function sameAucoOperationsContext(row:Selected, db: Database = prisma) {
  const [current] = await db.$queryRawUnsafe<{ok:boolean}[]>(`
    SELECT TRUE AS ok FROM public."AucoFactoryProcess" p JOIN public."CreditoBorrador" d ON d.id=p."draftId"
    WHERE p."draftId"=$1 AND p.xmin::text=$2 AND d.xmin::text=$3
      AND p."creditoId" IS NULL AND d."creditoId" IS NULL AND d.estado='ABIERTO' AND d."withdrawalRequestedAt" IS NULL
      AND COALESCE(d."expiresAt",d."createdAt"+interval '15 days')>clock_timestamp()
      AND (SELECT coalesce(string_agg(w.xmin::text,',' ORDER BY w."eventKey"),'') FROM public."AucoWebhookInbox" w
        WHERE w."processHash" IN (p."faceHash",p."docHash"))=$4`,
    row.draftId,row.processVersion,row.draftVersion,row.noticesVersion);
  return current?.ok===true;
}

async function explain(db: Database,row:Selected,receipt:Receipt|undefined,approved:boolean,verified:boolean):Promise<AucoOperationsDiagnosis> {
  if (row.withdrawalPending) return diagnosis("WITHDRAWAL_PENDING", "Solicitud pausada por desistimiento",
    "El analista con cuenta personal o Administración Central debe revisar el retiro. La firma y la entrega están bloqueadas.", "none");
  if (row.sealed && !receipt) {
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
    if (verified && row.completedAt && receipt?.signed && hasDocument) {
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
  const adverseDocument = row.issue==="SIGN_REJECT" || row.issue==="SIGN_EXPIRED";
  const reactivation = hasDocument && adverseDocument ? receipt?.reactivationRequest : undefined;
  if (reactivation && await hasAlerts(db,row,receipt?.faceRestart,receipt?.folioRedirect,receipt?.administrativeFace,reactivation.notices)) {
    return diagnosis("AUCO_ALERT", "AUCO requiere revisar una alerta",
      "Revisa los avisos del folio reactivado en AUCO. La entrega sigue bloqueada.", "support");
  }
  const pdf = hasDocument ? pdfDiagnosis(receipt?.pdfReview) : null;
  const cause = receipt?.reviewCause?.revision===row.revision && (row.state==="BLOCKED" || row.state==="REVIEW")
    ? receipt.reviewCause : undefined;
  // FINISH rules out a second delivery, regardless of webhook order. It does
  // not resolve a prior notice or establish that the PDF is authentic.
  if (hasDocument && row.documentFinished && (adverseDocument || row.issue==="MANUAL_FACE" ||
      cause?.code==="SIGN_REJECTED" || cause?.code==="SIGN_EXPIRED")) {
    return pdf ?? diagnosis("FINISH_REVIEW", "AUCO notificó la finalización del folio",
      row.issue==="MANUAL_FACE"
        ? "Falta conciliar la aprobación manual con el folio. Verifica la firma y el PDF de esta misma solicitud."
        : "También hay un aviso de rechazo o vencimiento. Verifica la firma y el PDF del mismo folio antes de continuar.", "verify");
  }
  if (reactivation) {
    return reactivation.status==="ACCEPTED"
      ? diagnosis("REACTIVATED", "AUCO aceptó la reactivación del folio",
        "Cuando el cliente complete la firma, verifica la firma y el PDF del mismo folio.", "verify")
      : diagnosis("REACTIVATION_UNCONFIRMED", "Reactivación pendiente de confirmar",
        "Consulta el envío en AUCO. Evita enviar otra invitación y verifica el PDF cuando el cliente firme.", "verify");
  }
  if (notice && row.issue !== "VERIFY_PDF") return notice;
  if (pdf) return pdf;
  if (cause) {
    switch (cause.code) {
      case "AUCO_FACE_CONTACT_MISMATCH":
        if (!hasDocument) return diagnosis(cause.code,"AUCO reporta otro WhatsApp",
          "Administración Central debe confirmar el contacto de la misma persona antes del envío. Se conserva la validación.", "support");
        break;
      case "SIGN_TRAIL_REVIEW":
        return diagnosis(cause.code,"Falta conciliar la trazabilidad del folio",
          "Comprueba el canal de firma y los eventos del mismo documento. Si el cliente firmó por correo, consulta la conciliación.", "verify");
      case "PROVIDER_FORMAT_REVIEW":
        return diagnosis(cause.code,"No se pudo interpretar la respuesta de AUCO",
          "Consulta el proceso original. Si vuelve a fallar, comparte con soporte solo la referencia del diagnóstico.", "support");
      case "PROVIDER_DATA_REVIEW":
        return diagnosis(cause.code,"Los datos de AUCO no concuerdan con el expediente",
          hasDocument ? "Verifica el firmante y el canal del folio existente." : "Coteja los datos del titular y del contacto antes de solicitar otra captura.",hasDocument?"verify":"revalidate");
      case "CONTRACT_BINDING_REVIEW":
        return diagnosis(cause.code,"Falta comprobar las condiciones del folio",
          "Revisa la vigencia, los datos del contrato y las alertas antes del envío. No solicites fotos nuevas.", "support");
      case "SIGN_BLOCKED":
        return diagnosis(cause.code,"AUCO bloqueó la firma", "Consulta el estado del firmante en el mismo documento. La identidad se revisa por separado.", "verify");
      case "SIGN_REJECTED":
      case "SIGN_EXPIRED":
        if (hasDocument) return inboxDiagnosis(cause.code==="SIGN_REJECTED"?"SIGN_REJECT":"SIGN_EXPIRED",true)!;
        break;
      case "FACE_INVITATION_EXPIRED":
        return diagnosis(cause.code,"La invitación de identidad venció en AUCO","Consulta si queda otra captura disponible para la misma solicitud.", "capture");
      case "FACE_PROOF_REVIEW":
        if (approved) return diagnosis(cause.code,"AUCO aprobó la validación y falta conciliar la evidencia",
          "Comprueba los datos de la aprobación actual antes de pedir otra captura. La validación aún no habilita el folio.", "revalidate");
    }
  }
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
    if (row.step!==4) return diagnosis("FACE_CHANNEL_REVIEW","La solicitud aún no está en Identidad y firma",
      "Vuelve a la fábrica para completar los datos del equipo antes de iniciar AUCO.", "none");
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
    if (approved && !finalFaceNameParts(receipt.snapshot, receipt.fullName)) {
      return diagnosis("NAME_REVIEW", "El nombre requiere comprobarse en AUCO",
        "El cruce parcial requiere componentes de nombre y apellidos que se puedan distinguir. Revalida con AUCO para comprobar el nombre completo.", "revalidate");
    }
    if (approved || row.state === "REVIEW") {
      return diagnosis("FACE_REVIEW", "Falta confirmar la validación facial",
        "Revalida con AUCO para consultar la cédula y el nombre de la invitación existente.", "revalidate");
    }
    return diagnosis("FACE_PENDING", "La validación facial sigue pendiente",
      "Si el cliente ya completó las fotos, revalida con AUCO para consultar el resultado.", "revalidate");
  }
  return diagnosis("FACE_BLOCKED", "La validación facial está bloqueada",
    "Revalida con AUCO para confirmar si el resultado permite continuar con esta solicitud.", "revalidate");
}
