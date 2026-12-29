import type { OperationalSignature } from "../approval-operations-types";
import type { Phase, Receipt } from "./record";

// Minimum non-sensitive read model. No provider IDs, photos, URLs, customer data
// or bearer tokens. A tool is an eligibility inquiry, never a grant to execute.
export type AucoControl = {
  draftId: number;
  revision: number;
  phase: Phase;
  paused: boolean;
  hasDocument: boolean;
  identity: "NONE" | "PENDING" | "REVIEW" | "NOTICE" | "RECORDED" | "INVALIDATED";
  signature: "NONE" | "DISPATCH" | "WAIT" | "REJECTED" | "EXPIRED" | "VERIFY" | "VERIFIED" | "REVIEW";
  channel: "UNKNOWN" | "WEB" | "WHATSAPP" | "EMAIL";
  reservations: number;
  limit: number;
  central: boolean;
};
const identityLabels = {
  NONE:"Sin iniciar", PENDING:"En curso", REVIEW:"En revisión", NOTICE:"Aprobación por verificar",
  RECORDED:"Aprobación registrada", INVALIDATED:"Invalidada",
};
const signatureLabels = {
  NONE:"Sin folio", DISPATCH:"Envío por confirmar", WAIT:"Por firmar", REJECTED:"Folio rechazado",
  EXPIRED:"Folio vencido", VERIFY:"Verificar PDF", VERIFIED:"PDF verificado", REVIEW:"En revisión",
};
const channelLabels = { UNKNOWN:"Sin confirmar", WEB:"Web", WHATSAPP:"WhatsApp", EMAIL:"Correo registrado" };
const phaseLabels: Record<Phase,string> = {
  READY:"Sin iniciar", SHARED:"QR generado", FACE_RESERVED:"Reserva facial", FACE_PENDING:"Validación en curso",
  FACE_APPROVED:"Validación registrada", SIGN_RESERVED:"Reserva de firma", SIGN_PENDING:"Firma en curso",
  SIGNED:"Firma registrada", REVIEW:"En revisión", BLOCKED:"Proceso bloqueado",
};
export const controlLabels = { identity:identityLabels, signature:signatureLabels, channel:channelLabels, phase:phaseLabels };

export function isAucoControl(data:unknown, id:number):data is AucoControl {
  if (!data || typeof data !== "object") return false;
  const c = data as AucoControl;
  return Number.isSafeInteger(id) && id>0 && id<=2147483647 && c.draftId === id &&
    Object.keys(c).length===11 && Number.isSafeInteger(c.revision) && c.revision >= 0 &&
    typeof c.paused === "boolean" && typeof c.central === "boolean" && typeof c.hasDocument === "boolean" &&
    Number.isSafeInteger(c.reservations) && c.reservations >= 0 && Number.isSafeInteger(c.limit) && c.limit > 0 &&
    Object.entries(controlLabels).every(([key, values]) => {
      const token = c[key as keyof typeof controlLabels];
      return typeof token === "string" && Object.hasOwn(values,token);
    });
}

export function projectAucoControl(row: {
  draftId:number; revision:number; state:Phase; docHash:string|null; faceHash:string|null;
  withdrawalPending:boolean; reservations:number; issue:OperationalSignature["aucoIssue"];
}, receipt:Receipt|undefined, code:string, approvedNotice:boolean, limit:number, central:boolean, guardianCandidate=false):AucoControl {
  const doc = !!row.docHash;
  const signed = code === "SIGNED";
  const active = receipt?.reactivationRequest?.status;
  const identity:AucoControl["identity"] = receipt?.identityRejection ? "INVALIDATED"
    : row.issue === "ALERT" && guardianCandidate ? "NOTICE"
    : row.issue === "INVALIDATION" || row.issue === "ALERT" && !doc ? "REVIEW"
    : receipt?.identityAt ? "RECORDED" : approvedNotice || row.issue === "MANUAL_FACE" ? "NOTICE"
    : row.state === "FACE_PENDING" && !row.issue ? "PENDING"
    : row.faceHash || doc || row.state === "REVIEW" || row.state === "BLOCKED" ? "REVIEW" : "NONE";
  const signature:AucoControl["signature"] = signed ? "VERIFIED"
    : !doc ? row.state === "SIGN_RESERVED" || receipt?.original ? "DISPATCH" : "NONE"
    : ["FINISH_REVIEW","PDF_DOWNLOAD_REVIEW","PDF_INTEGRITY_REVIEW","PDF_CERTIFICATE_REVIEW"].includes(code) ? "VERIFY"
    : active && active !== "ACCEPTED" ? "DISPATCH"
    : !active && (row.issue === "SIGN_REJECT" || code==="SIGN_REJECTED") ? "REJECTED"
    : !active && (row.issue === "SIGN_EXPIRED" || code==="SIGN_EXPIRED") ? "EXPIRED"
    : receipt?.pdfReview || receipt?.verifyingSince || row.issue === "VERIFY_PDF" ? "VERIFY"
    : code === "SIGN_PENDING" || code === "REACTIVATED" ? "WAIT" : "REVIEW";
  const channel = receipt?.signatureDelivery || receipt?.historicalEmailSignature ? "EMAIL"
    : receipt?.channel === "whatsapp" ? "WHATSAPP" : receipt?.channel === "web" ? "WEB" : "UNKNOWN";
  return { draftId:row.draftId, revision:row.revision, phase:row.state, paused:row.withdrawalPending,
    reservations:row.reservations, limit, central, hasDocument:doc, identity, signature, channel };
}

export const aucoTools = {
  initial:"Validar en otro WhatsApp",
  contact:"Confirmar cambio de WhatsApp",
  manual:"Revisar aprobación manual",
  guardian:"Revisar alertas aprobadas en AUCO",
  portal:"Comprobar capturas aceptadas",
  surname:"Cotejar apellidos",
  capture:"Segunda validación facial",
  remind:"Recordar firma por WhatsApp",
  redirect:"Cambiar WhatsApp del folio",
  reactivate:"Reactivar el mismo folio",
  email:"Conciliar firma por correo",
};
export type AucoTool = keyof typeof aucoTools;
export const providerLabels = {
  INPROGRESS:"Validación facial pendiente", APPROVED:"Identidad aprobada", VALIDATED:"Identidad validada manualmente",
  INVALIDATED:"Identidad invalidada", BLOCKED:"Validación bloqueada", EXPIRED:"Proceso vencido",
  CREATED:"Firma pendiente", FINISH:"Folio finalizado", REJECTED:"Folio rechazado", SIGN_BLOCKED:"Firma bloqueada",
  SIGN_RECORDED:"Firma registrada, folio por finalizar", UNKNOWN:"Estado sin confirmar", LOCAL:"Sin iniciar en AUCO",
};
export type AucoPreview = {
  draftId:number; revision:number; code:string;
  status:keyof typeof providerLabels; attempts:number|null; contact:"MATCH"|"DIFFERENT"|"UNKNOWN";
  alternate:boolean; tools:AucoTool[]; partial:boolean; reason:string|null;
};

// This is presentation only. The selected form always gets a fresh offer
// for the current user and the write endpoint checks the evidence again.
export function validAucoPreview(value:unknown, control:AucoControl, code:string):value is AucoPreview {
  if (!value || typeof value!=="object" || Array.isArray(value)) return false;
  const p=value as AucoPreview;
  return p.draftId===control.draftId && p.revision===control.revision && p.code===code &&
    typeof p.status==="string" && Object.hasOwn(providerLabels,p.status) &&
    (p.attempts===null || (Number.isInteger(p.attempts) && p.attempts>=0 && p.attempts<=3)) &&
    ["MATCH","DIFFERENT","UNKNOWN"].includes(p.contact) &&
    typeof p.partial==="boolean" && typeof p.alternate==="boolean" &&
    (p.reason===null || (typeof p.reason==="string" && p.reason.length<=250 && !/(?:\d[\s.-]*){5}|[a-z0-9_-]{32}|https?:|@/i.test(p.reason))) &&
    Array.isArray(p.tools) && p.tools.length<=Object.keys(aucoTools).length &&
    p.tools.every(tool=>typeof tool==="string" && Object.hasOwn(aucoTools,tool));
}
export type AucoPlan = {
  check:"face"|"pdf"|null; tools:AucoTool[]; mixedOnly:boolean; guidance:string;
};
const cannot = (guidance:string):AucoPlan => ({check:null,tools:[],mixedOnly:false,guidance});

// A manual decision at a different WhatsApp needs a single, combined
// inspection. Never offer the ordinary manual review or a fresh capture
// against the previous phone. Only the server inspector can enable the form.
export function toolsForAucoPreview(plan:AucoPlan,c:AucoControl,view:AucoPreview):AucoTool[] {
  if (view.status!=="VALIDATED" || view.contact!=="DIFFERENT") return plan.tools;
  if (!c.central || c.paused || c.hasDocument || c.signature!=="NONE" || c.channel!=="WHATSAPP" ||
      c.phase!=="REVIEW" || c.revision!==3 || c.reservations!==1 || view.partial ||
      c.draftId!==view.draftId || c.revision!==view.revision ||
      (c.identity!=="NOTICE" && c.identity!=="REVIEW")) return [];
  return plan.tools.some(tool=>tool==="manual" || tool==="guardian" || tool==="contact") ? ["contact"] : [];
}

// The only place where the workspace decides which checks can be offered.
// Every backend mutation must also recheck the active receipt, actor and locks.
export function planAucoOperations(c:AucoControl, code:string, manualChecked=false):AucoPlan {
  if (c.paused || code==="WITHDRAWAL_PENDING") return cannot("Tramita el desistimiento. Se suspendieron la firma y la entrega.");
  if (c.identity==="INVALIDATED" || code==="IDENTITY_REJECTED") return cannot("La invalidación definitiva impide continuar.");
  if (code==="SIGNED") return cannot("");
  if (["RECEIPT_UNAVAILABLE","PRIOR_EVIDENCE_REVIEW","DRAFT_CHANGED","SIGNED_EVIDENCE_REVIEW",
    "CONTRACT_BINDING_REVIEW","DRAFT_EVIDENCE_REVIEW","FACE_DISPATCH_UNCONFIRMED","SIGN_DISPATCH_UNCONFIRMED"].includes(code) ||
      c.phase==="FACE_RESERVED" || c.phase==="SIGN_RESERVED" || c.phase==="SIGNED") {
    return cannot("Conserva la solicitud y consulta el historial antes de escalar. No repitas el envío.");
  }
  const remaining = c.reservations < c.limit;
  const limitText = "Se agotaron las reservas de validación. Recupera el proceso existente.";
  if (c.phase==="READY" && code==="FACE_NOT_STARTED" && !c.hasDocument && !c.reservations &&
      c.channel==="UNKNOWN" && c.identity==="NONE" && c.signature==="NONE") {
    return {check:null,tools:["initial"],mixedOnly:false,guidance:"Confirma el WhatsApp del titular antes del primer envío."};
  }
  if (["SHARED","READY"].includes(c.phase) || c.channel==="WEB" || c.channel==="UNKNOWN" || code==="FACE_CHANNEL_REVIEW") {
    return cannot("Comprueba el canal del trámite vigente. No se crearán otras invitaciones.");
  }
  if (code==="IDENTITY_INVALIDATION") {
    if (c.hasDocument) return cannot("Revisa la invalidación con AUCO.");
    const mixedOnly = c.central && c.revision===3 && c.reservations===1 && remaining &&
      c.identity==="REVIEW" && c.signature==="NONE" && ["REVIEW","BLOCKED"].includes(c.phase);
    return {check:"face",tools:mixedOnly?["capture"]:[],mixedOnly,
      guidance:mixedOnly
        ? "Consulta si los errores técnicos permiten una nueva captura. Una invalidación definitiva impide continuar."
        : "Solo se puede comprobar la decisión de AUCO."};
  }
  if (code==="AUCO_ALERT") {
    const canCheck = !c.hasDocument && c.signature==="NONE" && c.identity==="NOTICE" && c.channel==="WHATSAPP" &&
      c.revision===3 && c.reservations===1 && ["REVIEW","BLOCKED"].includes(c.phase);
    if (canCheck) {
      return {check:"face",tools:c.central?["guardian"]:[],mixedOnly:false,
        guidance:"AUCO informó una aprobación manual. Revalida la misma captura para confirmar el resultado y continuar."};
    }
    // The authorized endpoint must identify the specific mixed technical block.
    // A general alert alone cannot authorize a recapture or an identity decision.
    const mixedOnly = !c.hasDocument && c.signature==="NONE" && c.identity==="REVIEW" && c.reservations===1 &&
      remaining && ["REVIEW","BLOCKED"].includes(c.phase);
    const guardianReview = mixedOnly && c.central && c.channel === "WHATSAPP";
    return {check:null,tools:mixedOnly?(guardianReview?["guardian","capture"]:["capture"]):[],mixedOnly,
      guidance:guardianReview
        ? "Si revisaste las alertas del Guardián y aprobaste la validación en AUCO, consulta si puedes registrar esa revisión. Solo un bloqueo técnico recuperable admite otra captura."
        : "Verifica la alerta en AUCO. Solo un bloqueo técnico recuperable admite otra captura."};
  }
  const tools:AucoTool[]=[];
  if (c.hasDocument) {
    if (!["SIGN_PENDING","REVIEW","BLOCKED"].includes(c.phase) ||
        !["SIGN_PENDING","SIGN_REJECTED","SIGN_EXPIRED","SIGNATURE_REVIEW","SIGN_BLOCKED","SIGN_TRAIL_REVIEW",
          "PROVIDER_DATA_REVIEW","VERIFY_EXISTING_PDF","REACTIVATED","REACTIVATION_UNCONFIRMED","PDF_DOWNLOAD_REVIEW",
          "PDF_INTEGRITY_REVIEW","PDF_CERTIFICATE_REVIEW","CANCELLATION_UNCONFIRMED","REMINDER_UNCONFIRMED",
          "MANUAL_FACE","TECHNICAL_CAPTURE_BLOCK","PROVIDER_FORMAT_REVIEW","FINISH_REVIEW"].includes(code)) {
      return cannot("El estado y el folio requieren conciliación. Consulta el historial.");
    }
    if (c.channel==="WHATSAPP") {
      if (["REVIEW","BLOCKED"].includes(c.phase) && ((code==="SIGN_REJECTED" && c.signature==="REJECTED") ||
          (code==="SIGN_EXPIRED" && c.signature==="EXPIRED"))) tools.push("reactivate");
      if (code==="SIGN_PENDING" && c.signature==="WAIT") {
        tools.push("remind");
        if (remaining && c.reservations===1) tools.push("redirect");
      }
      if (c.central && ["SIGNATURE_REVIEW","VERIFY_EXISTING_PDF","SIGN_TRAIL_REVIEW","PROVIDER_DATA_REVIEW"].includes(code))
        tools.push("email");
    }
    return {check:"pdf",tools,mixedOnly:false,guidance:c.channel==="EMAIL"
      ? "Comprueba el folio enviado por correo. La validación facial se conserva."
      : "Verifica el mismo documento antes de pedir otra notificación."};
  }
  if (c.signature!=="NONE" || !["FACE_PENDING","FACE_APPROVED","REVIEW","BLOCKED"].includes(c.phase) ||
      !["AUCO_FACE_CONTACT_MISMATCH","MANUAL_FACE","FACE_REVIEW","FACE_PROOF_REVIEW","FACE_APPROVED","FACE_BLOCKED",
        "PROVIDER_DATA_REVIEW","FACE_INVITATION_EXPIRED","TECHNICAL_CAPTURE_BLOCK","NAME_REVIEW","FACE_PENDING"].includes(code)) {
    return cannot("No se pudo confirmar la etapa. Consulta el historial antes de solicitar otra operación.");
  }
  if (code==="AUCO_FACE_CONTACT_MISMATCH") {
    return {check:"face",tools:c.central?["contact"]:[],mixedOnly:false,
      guidance:c.central?"Confirma el WhatsApp autorizado del mismo titular. No repitas las fotos."
        :"Administración Central debe confirmar el WhatsApp autorizado por el titular."};
  }
  const manual = code==="MANUAL_FACE";
  const review = c.phase==="REVIEW" || c.phase==="BLOCKED" || manual;
  if (review && c.central) {
    if (c.identity==="NOTICE" && !manual) tools.push("contact");
    tools.push("manual");
    if (!manual && c.phase==="REVIEW") tools.push("portal");
  }
  if (c.phase==="REVIEW" && !manual && !["TECHNICAL_CAPTURE_BLOCK","FACE_INVITATION_EXPIRED"].includes(code)) {
    tools.push("surname");
    if (c.central && !tools.includes("contact")) tools.push("contact");
  }
  if (remaining && c.reservations===1 && c.identity!=="RECORDED" &&
      (!manual || manualChecked) && c.phase!=="FACE_APPROVED") tools.push("capture");
  return {check:"face",tools,mixedOnly:false,guidance:c.phase==="FACE_APPROVED"
    ? "Comprueba la aprobación vigente. Si cumple los controles, AUCO enviará el folio por el canal autorizado."
    : remaining
    ? "Consulta la validación existente primero. Un segundo proceso puede consumir otro crédito."
    : limitText};
}
