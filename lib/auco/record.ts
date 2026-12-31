import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { DELIVERY_EVIDENCE_DRAFT_FIELDS } from "../delivery-evidence-draft";
import type { AucoNameParts, HistoricalEmailSignatureProof, EmailSignatureProof } from "./client";

export type Phase = "READY" | "SHARED" | "FACE_RESERVED" | "FACE_PENDING" | "FACE_APPROVED" |
  "SIGN_RESERVED" | "SIGN_PENDING" | "SIGNED" | "REVIEW" | "BLOCKED";
type Grant = { hash: string; expires: number };
export type PortalFaceProof = { digest: string; firstAttemptAt: number; lastAttemptAt: number };
export type PdfReview = "DOWNLOAD" | "INTEGRITY" | "CERTIFICATE_LAYOUT";
export type ReactivationRejectNotice = {
  eventKey: string; status: "REJECT" | "REJECTED" | "EXPIRED"; noticeAt: number;
};
export type SignatureReactivation = {
  notices: ReactivationRejectNotice[];
  sourceRevision: number; reactivatedAt: number; notifiedAt: number;
  readAt: number; signedAt: number;
  providerSignerStatus: "FINISH" | "REJECT"; providerDocumentHash?: string;
} & ({rejectedAt:number; lastRejectedAt:number} | {expiredAt:number});
export type HistoricalEmailSignatureReview = HistoricalEmailSignatureProof & {
  actorId: number; sourceRevision: number; reviewedAt: number; reason: string; email: string; finishNoticeAt: number;
};
export type GuardianFaceReview = {
  blockedEventKey: string;
  validatedEventKey: string;
  blockedAt: number;
  validatedAt: number;
};
export type Receipt = {
  // Local explanation only, scoped to a single transition. Never used as
  // provider evidence, a fraud verdict, or authority to dispatch a contract.
  reviewCause?: {
    revision:number;
    code:"AUCO_FACE_CONTACT_MISMATCH"|"PROVIDER_DATA_REVIEW"|"PROVIDER_FORMAT_REVIEW"|
      "SIGN_TRAIL_REVIEW"|"FACE_PROOF_REVIEW"|"SIGN_EXPIRED"|"SIGN_REJECTED"|"SIGN_BLOCKED"|
      "FACE_INVITATION_EXPIRED"|"CONTRACT_BINDING_REVIEW"|"FACE_BLOCKED";
  };
  fingerprint: string;
  startedAt: number;
  actorId: number;
  channel?: "web" | "whatsapp";
  contactAuthorizedAt?: number;
  signatureDelivery?: {
    channel: "email"; actorId: number; authorizedAt: number; sourceRevision: number;
    email: string; registeredPhone: string; proof: string;
  };
  // Kept inside the encrypted receipt. phone and snapshot always describe the original sale.
  destination?: {
    phone: string; reference: string;
    initialAuthorization?: {
      actorId: number; at: number; registeredPhone: string; authorizedPhone: string;
      sameCustomer: true; destinationProof: string;
    };
    approvedReconciliation?: {
      manualValidation?: true;
      actorId: number; at: number; reason: string; sameCustomer: true;
      previousPhone: string; confirmedPhone: string; sourceRevision: number; faceHash: string;
      noticeAt: number; evidenceDigest: string; previousSealed: string;
    };
    changes: Array<{
      at: number; analystId: number; previousPhone: string; previousReference: string;
      previousActorId?: number; previousContactAt?: number; previousFaceHash?: string;
    }>;
  };
  consentAt?: number;
  snapshot: Record<string,unknown>;
  documentNumber: string;
  fullName: string;
  email: string;
  phone: string;
  ticket?: Grant;
  mobile?: Grant;
  face?: string;
  // Keep the previous encrypted receipt and correlation in the same audit trail.
  faceRestart?: {
    ocrManualKey?: string;
    technicalBlockKey?: string;
    actorId: number;
    at: number;
    previousFaceHash: string;
    previousReference: string;
    previousRevision: number;
    previousSealed: string;
    invitation?: { kind: "UNUSED" | "EXPIRED" | "TECHNICAL"; digest: string; reason: string };
    manualMismatch?: { digest: string; reason?: string };
    mixedCapture?: {
      digest: string; eventKey: string; noticeAt: number; reason: string;
      technicalInvalidation?: { blockKey: string; blockAt: number };
    };
    expiredRenewal?: {
      reason: "UNUSED" | "TECHNICAL_BLOCK" | "INCOMPLETE";
      eventKey?: string;
      noticeAt?: number;
      firstPaymentChange?: { previous: string; next: string; priorChecksum: string; newChecksum: string };
    };
    additionalCapture?: {
      actorId: number;
      at: number;
      previousFaceHash: string;
      previousReference: string;
      previousRevision: number;
      previousSealed: string;
      approvedEventKey: string;
      firstPaymentChange?: { previous: string; next: string; priorChecksum: string; newChecksum: string };
    };
  };
  identityAt?: number;
  partialFace?: { digest: string; approvedAt: number };
  // First authenticated API read, distinct from an actual webhook receipt.
  directFace?: { digest: string; observedAt: number };
  // A provider approval bound to the authenticated notice for this invitation.
  finalFace?: { digest: string; approvedAt: number; noticeAt: number };
  identityRejection?: { at: number; reason: "INVALIDATED" };
  // A final manual AUCO decision is distinct from an automatic biometric match.
  // No raw OCR, reviewer email or temporary photo URL is stored here.
  manualFace?: {
    eventKey: string; digest: string; sourceRevision: number; validatedAt: number;
    priorIdentityAt?: number;
    captureBlockKey?: string;
  };
  // Administración Central cotejó una decisión VALIDATED, o AUCO confirmó
  // una aprobación de Guardián vinculada a los avisos autenticados.
  administrativeFace?: {
    digest: string; actorId?: number; source?: "AUCO" | "AUCO_VALIDATED"; sourceRevision: number; reviewedAt: number; reason: string; attributed?: true;
    guardianReview?: GuardianFaceReview;
    centralPortalReview?: true;
    guardianPortalReview?: true;
  };
  // The operator reviewed AUCO's accepted captures. No capture or provider URL is stored here.
  portalFace?: PortalFaceProof & {
    actorId: number; sourceRevision: number; reviewedAt: number; eventKey: string; approvedNoticeAt: number;
  };
  // Existing manual decisions have no method field. Automatic ones bind the
  // encrypted assessment to the same draft, without claiming a human approval.
  surnameReview?: {
    reason?: "SELFIE_RETRY" | "GIVEN_NAME_OCR" | "SINGLE_NAME_OCR";
    noticeAt?: number;
    reviewedAt: number;
    sourceRevision: number;
    approvedAt: number;
    digest: string;
    registeredSurname: string;
    readSurname: string;
  } & ({ method?: "ANALYST"; actorId: number } |
       { method: "DATACREDITO"; originalProof: string });
  original?: { folio: string; name: string; bytes: string; sha: string };
  signature?: { code: string; signerId: string };
  pdfReview?: PdfReview;
  folioRedirect?: {
    status: "RESERVED" | "CANCELLED";
    actorId: number;
    at: number;
    phone: string;
    reference: string;
    sourceDocHash: string;
    sourceFaceHash: string;
    sourceRevision: number;
    sourceSealed: string;
    cancelledAt?: number;
  };
  signatureReminder?: {
    actorId: number;
    at: number;
    status: "RESERVED" | "ACCEPTED" | "UNCERTAIN";
    count: number;
  };
  recheckedBy?: number;
  priorRejection?: boolean;
  signatureTimeline?: { rejectedAt: number; readAt: number; signedAt: number };
  providerSignedAt?: number;
  certificateOtp?: "phone" | "email";
  signatureReactivation?: SignatureReactivation;
  reactivationRequest?: {
    sourceRevision: number; actorId: number; at: number; reason: string; sameCustomer: true;
    outcome: "REJECTED" | "EXPIRED"; notices: ReactivationRejectNotice[];
    status: "RESERVED" | "ACCEPTED" | "UNCERTAIN";
  };
  historicalEmailSignature?: HistoricalEmailSignatureReview;
  emailSignature?: EmailSignatureProof & { finishNoticeAt: number|null; directVerifiedAt?:number };
  signed?: { bytes: string; sha: string; at: number };
  verifyingSince?: number;
  polledAt?: number;
};
export type Row = {
  draftId: number; processUuid: string; creditoId: number | null; state: Phase;
  revision: number; sealed: string | null; completedAt: Date | null;
  ticketHash: string | null; mobileHash: string | null; faceHash: string | null; docHash: string | null;
};

export const digest = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
export function validDocumentEmail(value:unknown):value is string {
  return typeof value==="string" && value.length<=254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) &&
    !/@(?:[^@]+\.)?(?:example\.(?:com|net|org)|invalid|example|test|localhost)$/i.test(value);
}

export function validSignatureEmail(value:unknown):value is string {
  return validDocumentEmail(value) && /^[\x21-\x7e]+$/.test(value);
}

export function emailSignatureOfferProof(row:Pick<Row,"processUuid"|"draftId"|"revision">,phone:string,email:string) {
  if (!/^\+573\d{9}$/.test(phone) || !validSignatureEmail(email)) throw Error("AUCO_INPUT");
  return createHmac("sha256",encryptionKey()).update(JSON.stringify(
    ["finser.auco.email-signature-consent.v1",row.processUuid,row.draftId,row.revision,phone,email])).digest("hex");
}

export function matchesEmailSignatureDelivery(row:Row,receipt:Receipt) {
  const choice=receipt.signatureDelivery;
  if (!choice || choice.channel!=="email" || receipt.channel!=="whatsapp" || receipt.folioRedirect ||
      !Number.isSafeInteger(choice.actorId) || choice.actorId<=0 || !Number.isSafeInteger(choice.sourceRevision) ||
      choice.sourceRevision<0 || choice.sourceRevision>=row.revision || !Number.isSafeInteger(choice.authorizedAt) ||
      choice.authorizedAt<=0 || !receipt.contactAuthorizedAt || choice.authorizedAt>receipt.contactAuthorizedAt ||
      choice.email!==receipt.email || choice.registeredPhone!==receipt.phone || !validSignatureEmail(choice.email) ||
      !/^\+573\d{9}$/.test(choice.registeredPhone) || !/^[a-f0-9]{64}$/.test(choice.proof)) return false;
  return timingSafeEqual(Buffer.from(choice.proof),Buffer.from(emailSignatureOfferProof(
    {...row,revision:choice.sourceRevision},choice.registeredPhone,choice.email)));
}

export function emailSignatureEvidenceDigest(row:Row,receipt:Receipt,proof:Omit<EmailSignatureProof,"digest">) {
  return digest(JSON.stringify(["finser.auco.email-signature.v1",receipt.destination?.reference??row.processUuid,
    receipt.signature?.code,receipt.signature?.signerId,receipt.documentNumber,receipt.fullName,receipt.email,
    receipt.destination?.phone??receipt.phone,receipt.original?.sha,receipt.identityAt,receipt.signatureDelivery?.proof,
    proof.notifiedAt,proof.readAt,proof.signedAt]));
}

export function matchesEmailSignature(row:Row,receipt:Receipt) {
  const proof=receipt.emailSignature;
  if (!proof || !matchesEmailSignatureDelivery(row,receipt) || !receipt.signed || !receipt.identityAt ||
      !receipt.original || !receipt.signature || !row.docHash || digest("document:"+receipt.signature.code)!==row.docHash ||
      !/^[\w-]{2}$/.test(receipt.signature.signerId) || receipt.historicalEmailSignature ||
      receipt.signatureReactivation || receipt.priorRejection || receipt.signatureTimeline || receipt.identityRejection ||
      ![proof.notifiedAt,proof.readAt,proof.signedAt].every(Number.isSafeInteger) ||
      emailSignatureEvidenceDigest(row,receipt,proof)!==proof.digest) return false;
  const confirmedAt=proof.finishNoticeAt===null ? proof.directVerifiedAt:proof.finishNoticeAt;
  return receipt.identityAt<proof.notifiedAt && proof.notifiedAt<proof.readAt && proof.readAt<proof.signedAt &&
    typeof confirmedAt==="number" && Number.isSafeInteger(confirmedAt) && proof.signedAt<=confirmedAt+60_000 &&
    confirmedAt<=receipt.signed.at && (proof.finishNoticeAt===null || proof.directVerifiedAt===undefined);
}

export function emailSignatureNoticeMatches(proof:NonNullable<Receipt["emailSignature"]>,notice:number|null|false) {
  if (notice===false) return false;
  if (proof.finishNoticeAt!==null) return notice===proof.finishNoticeAt;
  return notice===null || notice>=proof.signedAt-60_000;
}
export function isReactivationRejectNotice(row:Row, receipt:Receipt, notice:ReactivationRejectNotice) {
  const signature=receipt.signature;
  return !!signature && !!row.docHash && digest("document:"+signature.code)===row.docHash &&
    /^[\w-]{2}$/.test(signature.signerId) &&
    Number.isSafeInteger(notice.noticeAt) && notice.noticeAt>0 &&
    (notice.status==="EXPIRED" ? notice.eventKey===digest("finser.auco.expired-document.v1:"+row.docHash) :
      ["REJECT","REJECTED"].includes(notice.status) && ["",signature.signerId].some(participant=>
        notice.eventKey===digest(JSON.stringify(["auco-v1","document",row.docHash,notice.status,null,participant,true]))));
}

export function areReactivationRejectNotices(row:Row,receipt:Receipt,notices:ReactivationRejectNotice[]) {
  return Array.isArray(notices) && notices.length>=1 && notices.length<=2 &&
    new Set(notices.map(notice=>notice.status)).size===notices.length &&
    (notices.length===1 || !notices.some(n=>n.status==="EXPIRED")) &&
    notices.every(notice=>isReactivationRejectNotice(row,receipt,notice));
}

export function matchesReactivationRequest(revision:number,receipt:Receipt,notices:ReactivationRejectNotice[]) {
  const request=receipt.reactivationRequest;
  if (!request) return !notices.some(item=>item.status==="EXPIRED");
  return Number.isSafeInteger(request.actorId) && request.actorId>0 && request.sameCustomer===true &&
    typeof request.reason==="string" && request.reason.trim().length>=8 && request.reason.length<=500 &&
    ["RESERVED","ACCEPTED","UNCERTAIN"].includes(request.status) &&
    Number.isSafeInteger(request.sourceRevision) && request.sourceRevision>=2 &&
    request.sourceRevision+(request.status==="RESERVED"?1:2)===revision &&
    Number.isSafeInteger(request.at) && request.at>Number(receipt.identityAt) && request.at<receipt.startedAt+86_400_000 &&
    request.outcome===(notices[0]?.status==="EXPIRED"?"EXPIRED":"REJECTED") &&
    Array.isArray(request.notices) && request.notices.length===notices.length &&
    notices.every((notice,i)=>notice.noticeAt<=request.at && notice.noticeAt>Number(receipt.identityAt) &&
      request.notices[i]?.eventKey===notice.eventKey && request.notices[i].status===notice.status &&
      request.notices[i].noticeAt===notice.noticeAt);
}

export function matchesSignatureReactivation(row:Row,receipt:Receipt) {
  const proof=receipt.signatureReactivation, timeline=receipt.signatureTimeline;
  if (!proof || !receipt.signed || !receipt.identityAt ||
      receipt.channel!=="whatsapp" || receipt.identityRejection || !areReactivationRejectNotices(row,receipt,proof.notices) ||
      !["FINISH","REJECT"].includes(proof.providerSignerStatus) ||
      (proof.providerDocumentHash!==undefined && !/^[a-zA-Z0-9_+/=-]{1,256}$/.test(proof.providerDocumentHash)) ||
      row.revision!==proof.sourceRevision+1 || !Number.isSafeInteger(proof.sourceRevision) ||
      !matchesReactivationRequest(proof.sourceRevision,receipt,proof.notices) ||
      (receipt.reactivationRequest && proof.reactivatedAt<receipt.reactivationRequest.at-60_000) ||
      ![proof.reactivatedAt,proof.notifiedAt,proof.readAt,proof.signedAt].every(Number.isSafeInteger)) return false;
  if ("expiredAt" in proof) return receipt.reactivationRequest?.outcome==="EXPIRED" && !timeline &&
    !receipt.priorRejection && proof.providerSignerStatus==="FINISH" && proof.expiredAt===proof.notices[0].noticeAt &&
    proof.expiredAt<proof.reactivatedAt && proof.reactivatedAt<proof.notifiedAt && proof.notifiedAt<proof.readAt &&
    proof.readAt<proof.signedAt && proof.signedAt<=receipt.signed.at+60_000;
  if (proof.notices[0].status==="EXPIRED" || !timeline || !receipt.priorRejection ||
      ![proof.rejectedAt,proof.lastRejectedAt].every(Number.isSafeInteger)) return false;
  return receipt.identityAt<proof.rejectedAt && proof.rejectedAt<=proof.lastRejectedAt && proof.lastRejectedAt<proof.reactivatedAt &&
    (proof.notices.length===1)===(proof.rejectedAt===proof.lastRejectedAt) &&
    proof.reactivatedAt<proof.notifiedAt && proof.notifiedAt<proof.readAt && proof.readAt<proof.signedAt &&
    proof.signedAt<=receipt.signed.at+60_000 && proof.notices.every(notice=>
      notice.noticeAt>=proof.rejectedAt-60_000 && notice.noticeAt<=proof.reactivatedAt+60_000) &&
    timeline.rejectedAt===proof.rejectedAt &&
    timeline.readAt===proof.readAt && timeline.signedAt===proof.signedAt;
}

export function historicalEmailProofDigest(row:Row,receipt:Receipt,proof:HistoricalEmailSignatureProof) {
  return digest(JSON.stringify(["finser.auco.historical-email.v1",receipt.destination?.reference??row.processUuid,
    receipt.signature?.code,receipt.signature?.signerId,receipt.documentNumber,receipt.fullName,receipt.email,
    receipt.destination?.phone??receipt.phone,receipt.original?.sha,receipt.identityAt,
    [proof.notifiedAt,proof.whatsappReadAt,proof.remindedAt,proof.updatedAt,proof.signerUpdatedAt,proof.readAt,proof.signedAt]]));
}

export function matchesHistoricalEmailSignature(row:Row,receipt:Receipt) {
  const proof=receipt.historicalEmailSignature;
  if (!proof || !receipt.signed || !receipt.finalFace || !receipt.identityAt || !receipt.signature || !receipt.original ||
      receipt.channel!=="whatsapp" || receipt.signatureDelivery || receipt.identityRejection || receipt.signatureReactivation || receipt.priorRejection ||
      receipt.signatureTimeline || receipt.folioRedirect || !row.docHash ||
      digest("document:"+receipt.signature.code)!==row.docHash || !/^[\w-]{2}$/.test(receipt.signature.signerId) ||
      !Number.isSafeInteger(proof.actorId) || proof.actorId<=0 || !Number.isSafeInteger(proof.sourceRevision) ||
      proof.sourceRevision+1!==row.revision || proof.email!==receipt.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(proof.email) ||
      typeof proof.reason!=="string" || proof.reason.trim()!==proof.reason || proof.reason.length<8 || proof.reason.length>500 ||
      !Number.isSafeInteger(proof.reviewedAt) || !Number.isSafeInteger(proof.finishNoticeAt) ||
      proof.reviewedAt<proof.finishNoticeAt || proof.reviewedAt>receipt.signed.at || proof.finishNoticeAt>receipt.signed.at ||
      historicalEmailProofDigest(row,receipt,proof)!==proof.digest) return false;
  const times=[proof.notifiedAt,proof.whatsappReadAt,proof.updatedAt,proof.signerUpdatedAt,proof.readAt,proof.signedAt];
  const reminder=proof.remindedAt;
  return (reminder===null || (Number.isSafeInteger(reminder) && reminder>proof.notifiedAt &&
    reminder!==proof.whatsappReadAt && reminder<proof.updatedAt)) &&
    times.every((time,index)=>Number.isSafeInteger(time) && time>(index?times[index-1]:receipt.identityAt!)) &&
    proof.signedAt<=proof.finishNoticeAt+60_000;
}
const canonicalNamePart = (value: unknown) => typeof value === "string"
  ? value.normalize("NFC").trim().replace(/\s+/g, " ").toUpperCase() : "";

export function partialNameParts(snapshot: Record<string, unknown>, fullName: string): AucoNameParts | undefined {
  const given = [snapshot.clientePrimerNombre, snapshot.clienteSegundoNombre].map(canonicalNamePart)
    .filter(Boolean).join(" ").split(" ");
  const surnames = [snapshot.clientePrimerApellido, snapshot.clienteSegundoApellido].map(canonicalNamePart);
  if (given.length !== 2 || ![...given, ...surnames].every(word => word && !word.includes(" ")) ||
      [...given, ...surnames].join(" ") !== canonicalNamePart(fullName)) return undefined;
  return { given: [given[0], given[1]], surnames: [surnames[0], surnames[1]] };
}

export function finalFaceNameParts(snapshot: Record<string, unknown>, fullName: string): AucoNameParts | undefined {
  const registered = canonicalNamePart(fullName);
  const source = [
    snapshot.clientePrimerNombre, snapshot.clienteSegundoNombre,
    snapshot.clientePrimerApellido, snapshot.clienteSegundoApellido,
  ];
  const fields = source.map(canonicalNamePart);
  if (fields.every(word => word && !word.includes(" ")) && fields.join(" ") === registered) {
    return { given: [fields[0], fields[1]], surnames: [fields[2], fields[3]] };
  }
  if ((source[1] == null || (typeof source[1] === "string" && !source[1].trim())) &&
      fields[0].includes(" ") && canonicalNamePart(snapshot.clienteNombre) === registered) {
    return partialNameParts(snapshot, fullName);
  }
  if (source.some(value => value != null && (typeof value !== "string" || value.trim())) ||
      canonicalNamePart(snapshot.clienteNombre) !== registered) return undefined;

  // Older drafts can store only the bound full name. Use the name-then-surname
  // order only when it contains four simple words and AUCO can corroborate both groups.
  const words = registered.split(" ");
  if (words.length !== 4 || !words.every(word => /^[\p{Script=Latin}\p{M}]+$/u.test(word))) return undefined;
  return { given: [words[0], words[1]], surnames: [words[2], words[3]], inferredFromFullName: true };
}

export function matchesManualFace(row: Row, receipt: Receipt, proof: {
  digest: string; firstAttemptAt: number; lastAttemptAt: number; captureBlockKey?: string;
} | null) {
  const decision = receipt.manualFace;
  if (!decision || !proof || !row.faceHash || receipt.channel !== "whatsapp" || receipt.identityRejection || receipt.finalFace ||
      receipt.administrativeFace || receipt.surnameReview || receipt.partialFace || !receipt.contactAuthorizedAt || !Number.isSafeInteger(receipt.contactAuthorizedAt) ||
      receipt.contactAuthorizedAt < receipt.startedAt || !Number.isSafeInteger(decision.sourceRevision) ||
      decision.sourceRevision < 1 || decision.sourceRevision >= row.revision ||
      decision.eventKey !== digest("finser.auco.manual-face.v1:" + row.faceHash) ||
      !/^[a-f0-9]{64}$/.test(decision.digest) || proof.digest !== decision.digest ||
      !Number.isSafeInteger(proof.firstAttemptAt) || !Number.isSafeInteger(proof.lastAttemptAt) ||
      proof.firstAttemptAt < receipt.contactAuthorizedAt || proof.firstAttemptAt > proof.lastAttemptAt ||
      !Number.isSafeInteger(decision.validatedAt) || proof.lastAttemptAt > decision.validatedAt + 60_000 ||
      decision.validatedAt < receipt.contactAuthorizedAt || decision.validatedAt > Date.now() + 60_000 ||
      decision.validatedAt >= receipt.startedAt + 86_400_000) return false;
  if (decision.captureBlockKey !== proof.captureBlockKey ||
      (decision.captureBlockKey !== undefined && (decision.priorIdentityAt !== undefined ||
        decision.captureBlockKey !== digest("finser.auco.capture-block.v1:" + row.faceHash + ":1")))) return false;
  if (decision.priorIdentityAt !== undefined && (!receipt.signature || !receipt.original ||
      proof.lastAttemptAt !== decision.priorIdentityAt || decision.priorIdentityAt > decision.validatedAt)) return false;
  return receipt.identityAt === (decision.priorIdentityAt ?? decision.validatedAt);
}

export function isGuardianFaceReview(row: Pick<Row, "faceHash">, review: GuardianFaceReview) {
  return !!review && !!row.faceHash &&
    review.blockedEventKey === digest("finser.auco.blocked-face-alert.v1:" + row.faceHash + ":1") &&
    review.validatedEventKey === digest("finser.auco.manual-face-alert.v1:" + row.faceHash) &&
    Number.isSafeInteger(review.blockedAt) && review.blockedAt > 0 &&
    Number.isSafeInteger(review.validatedAt) && review.validatedAt > review.blockedAt;
}

export function matchesAdministrativeFace(row: Row, receipt: Receipt, proof: string | null) {
  const decision = receipt.administrativeFace;
  const restart = receipt.faceRestart;
  const contactAt = receipt.contactAuthorizedAt;
  if (!decision || !receipt.face || !row.faceHash ||
      receipt.channel !== "whatsapp" || receipt.identityRejection || receipt.finalFace || receipt.manualFace ||
      receipt.portalFace || receipt.surnameReview || receipt.partialFace || receipt.folioRedirect ||
      digest("veriface:" + receipt.face) !== row.faceHash ||
      !Number.isSafeInteger(receipt.startedAt) || receipt.startedAt <= 0 ||
      !contactAt || !Number.isSafeInteger(contactAt) || contactAt < receipt.startedAt ||
      !Number.isSafeInteger(row.revision) || decision.sourceRevision >= row.revision ||
      !Number.isSafeInteger(decision.reviewedAt) || decision.reviewedAt < contactAt ||
      decision.reviewedAt >= receipt.startedAt + 86_400_000 || decision.reviewedAt > Date.now() + 60_000 ||
      receipt.identityAt !== decision.reviewedAt || typeof decision.reason !== "string" ||
      decision.reason.trim() !== decision.reason || decision.reason.length < 8 || decision.reason.length > 500 ||
      !/^[a-f0-9]{64}$/.test(decision.digest)) return false;
  if (decision.source === "AUCO_VALIDATED") {
    return !receipt.directFace && decision.actorId === undefined && decision.attributed === undefined &&
      decision.guardianReview === undefined && decision.centralPortalReview === undefined &&
      decision.guardianPortalReview === undefined && Number.isSafeInteger(decision.sourceRevision) &&
      decision.sourceRevision >= 2 && proof === decision.digest &&
      (receipt.destination?.approvedReconciliation
        ? matchesApprovedContactReconciliation(row,receipt)
        : providerValidatedContact(row, receipt));
  }
  const providerDecision = decision.source === "AUCO";
  if (providerDecision) {
    if (decision.actorId !== undefined || decision.attributed !== undefined || !decision.guardianReview) return false;
  } else if (decision.source !== undefined || typeof decision.actorId !== "number" ||
      !Number.isSafeInteger(decision.actorId) || decision.actorId <= 0) return false;
  if (decision.centralPortalReview !== undefined) {
    return decision.centralPortalReview === true && !providerDecision && !restart &&
      decision.attributed === undefined && decision.guardianReview === undefined && decision.guardianPortalReview === undefined &&
      isInitialWhatsappContact(row, receipt) && decision.sourceRevision === 3 &&
      (row.revision !== decision.sourceRevision + 1 || receipt.recheckedBy === decision.actorId) &&
      proof === decision.digest;
  }
  if (decision.guardianPortalReview !== undefined &&
      (decision.guardianPortalReview !== true || providerDecision || !decision.guardianReview ||
        decision.attributed !== true)) return false;
  if (decision.guardianReview !== undefined) {
    const review = decision.guardianReview;
    return !restart && isInitialWhatsappContact(row, receipt) &&
      decision.sourceRevision === 3 &&
      (providerDecision || (decision.attributed === true &&
        (row.revision !== decision.sourceRevision + 1 || receipt.recheckedBy === decision.actorId))) &&
      isGuardianFaceReview(row, review) && review.blockedAt >= contactAt &&
      review.validatedAt <= decision.reviewedAt && proof === decision.digest;
  }
  if (!restart) return isInitialWhatsappContact(row,receipt) && decision.sourceRevision === 3 && proof === decision.digest;
  if (!restart.manualMismatch || !receipt.destination ||
      restart.ocrManualKey || restart.technicalBlockKey || restart.expiredRenewal || restart.additionalCapture || restart.mixedCapture ||
      restart.previousFaceHash === row.faceHash || restart.previousReference === receipt.destination.reference ||
      !restart.previousSealed || contactAt !== receipt.startedAt || contactAt !== restart.at ||
      restart.previousRevision !== 3 || decision.sourceRevision !== restart.previousRevision + 3 ||
      !/^[a-f0-9]{64}$/.test(restart.manualMismatch.digest)) return false;
  return proof === decision.digest && proof !== restart.manualMismatch.digest;
}

// A seller may choose another number for the first invitation. That choice
// is distinct from replacing a dispatched process and leaves no retired face.
export function isInitialWhatsappContact(row: Pick<Row,"processUuid">, receipt: Receipt) {
  const destination = receipt.destination;
  if (!destination) return true;
  const consent = destination.initialAuthorization;
  return !!consent && receipt.channel === "whatsapp" && destination.reference === row.processUuid &&
    Array.isArray(destination.changes) && destination.changes.length === 0 &&
    consent.sameCustomer === true && consent.actorId === receipt.actorId && Number.isSafeInteger(consent.actorId) &&
    consent.actorId > 0 && consent.at === receipt.contactAuthorizedAt && Number.isSafeInteger(consent.at) &&
    consent.at >= receipt.startedAt && consent.registeredPhone === receipt.phone &&
    consent.authorizedPhone === destination.phone && destination.phone !== receipt.phone &&
    /^\+573\d{9}$/.test(receipt.phone) && /^\+573\d{9}$/.test(destination.phone) &&
    /^[a-f0-9]{64}$/.test(consent.destinationProof);
}

// The final provider decision belongs to the current invitation, including a
// previously authorized alternate destination or legitimate new capture.
export function providerValidatedContact(row:Pick<Row,"processUuid"|"faceHash">,receipt:Receipt) {
  const contactAt=receipt.contactAuthorizedAt, destination=receipt.destination, restart=receipt.faceRestart;
  if (receipt.channel!=="whatsapp" || !receipt.face || !row.faceHash ||
      digest("veriface:"+receipt.face)!==row.faceHash || !contactAt || !Number.isSafeInteger(contactAt) ||
      contactAt<receipt.startedAt || !Number.isSafeInteger(receipt.actorId) || receipt.actorId<=0 ||
      !/^\+573\d{9}$/.test(destination?.phone??receipt.phone) || receipt.folioRedirect || destination?.approvedReconciliation) return false;
  if (!restart) {
    if (isInitialWhatsappContact(row,receipt)) return true;
    const change=destination?.changes?.[0];
    return !!destination && !destination.initialAuthorization && destination.changes.length===1 && !!change &&
      destination.reference!==row.processUuid && destination.phone!==receipt.phone &&
      change.previousPhone===receipt.phone && change.previousReference===row.processUuid &&
      change.previousFaceHash===undefined && change.previousActorId===undefined && change.previousContactAt===undefined &&
      change.at===contactAt && receipt.startedAt===contactAt && change.analystId===receipt.actorId;
  }
  // A fresh capture after mixed facial errors has an existing, stricter mandate.
  if (restart.mixedCapture || !destination || !Array.isArray(destination.changes)) return false;
  const active=restart.additionalCapture??restart;
  return Number.isSafeInteger(active.actorId) && active.actorId>0 && active.at===contactAt && contactAt===receipt.startedAt &&
    Number.isSafeInteger(active.previousRevision) && active.previousRevision>=2 && !!active.previousSealed &&
    /^[a-f0-9]{64}$/.test(active.previousFaceHash) && active.previousFaceHash!==row.faceHash &&
    !!active.previousReference && destination.reference!==active.previousReference && destination.reference!==row.processUuid &&
    destination.changes.every(change => Number.isSafeInteger(change.analystId) && change.analystId>0 &&
      Number.isSafeInteger(change.at) && change.at<=contactAt && /^\+573\d{9}$/.test(change.previousPhone) &&
      !!change.previousReference && change.previousReference!==destination.reference && change.previousFaceHash!==row.faceHash);
}

export function matchesPortalFace(row: Row, receipt: Receipt, proof: PortalFaceProof | null) {
  const decision = receipt.portalFace;
  const restart = receipt.faceRestart;
  const capture = restart?.additionalCapture;
  const contactAt = receipt.contactAuthorizedAt;
  if (!decision || !proof || !capture || !restart?.ocrManualKey || restart.technicalBlockKey ||
      receipt.channel !== "whatsapp" || !receipt.destination || !receipt.face || !row.faceHash ||
      receipt.manualFace || receipt.administrativeFace || receipt.surnameReview || receipt.partialFace || receipt.finalFace || receipt.identityRejection || receipt.folioRedirect ||
      digest("veriface:" + receipt.face) !== row.faceHash || capture.previousFaceHash === row.faceHash ||
      restart.previousFaceHash === row.faceHash || restart.previousFaceHash === capture.previousFaceHash ||
      restart.previousReference === receipt.destination.reference || capture.previousReference === receipt.destination.reference ||
      !contactAt || !Number.isSafeInteger(contactAt) || contactAt <= 0 ||
      contactAt !== receipt.startedAt || contactAt !== capture.at) return false;

  const { actorId, sourceRevision, reviewedAt, approvedNoticeAt, firstAttemptAt, lastAttemptAt } = decision;
  const eventKey = digest(JSON.stringify(["auco-v1", "veriface", row.faceHash, "APPROVED", true, "", false]));
  if (!Number.isSafeInteger(actorId) || actorId <= 0 || !Number.isSafeInteger(sourceRevision) ||
      !Number.isSafeInteger(capture.previousRevision) || sourceRevision !== capture.previousRevision + 3 ||
      sourceRevision >= row.revision || decision.eventKey !== eventKey ||
      ![reviewedAt, approvedNoticeAt, firstAttemptAt, lastAttemptAt].every(Number.isSafeInteger) ||
      approvedNoticeAt < contactAt || reviewedAt < approvedNoticeAt || reviewedAt > Date.now() + 60_000 ||
      reviewedAt >= contactAt + 86_400_000 || firstAttemptAt < contactAt || firstAttemptAt >= lastAttemptAt ||
      lastAttemptAt > approvedNoticeAt + 60_000 || lastAttemptAt > reviewedAt + 60_000 ||
      receipt.identityAt !== lastAttemptAt) return false;

  return /^[a-f0-9]{64}$/.test(decision.digest) && proof.digest === decision.digest &&
    proof.firstAttemptAt === firstAttemptAt && proof.lastAttemptAt === lastAttemptAt;
}

export function matchesFinalFace(row: Row, receipt: Receipt, proof: { digest: string; approvedAt: number } | null) {
  const decision = receipt.finalFace;
  const contactAt = receipt.contactAuthorizedAt;
  if (!decision || !proof || receipt.directFace || receipt.channel !== "whatsapp" || !receipt.face || !row.faceHash ||
      receipt.manualFace || receipt.administrativeFace || receipt.portalFace || receipt.surnameReview || receipt.partialFace || receipt.identityRejection ||
      digest("veriface:" + receipt.face) !== row.faceHash || !contactAt || !Number.isSafeInteger(contactAt) ||
      !Number.isSafeInteger(receipt.startedAt) || receipt.startedAt <= 0 || contactAt < receipt.startedAt) return false;
  const { approvedAt, noticeAt } = decision;
  const deadline = receipt.startedAt + 86_400_000;
  const latest = Date.now() + 60_000;
  return Number.isSafeInteger(noticeAt) && Number.isSafeInteger(approvedAt) &&
    noticeAt >= contactAt && noticeAt < deadline && noticeAt <= latest &&
    approvedAt >= contactAt && approvedAt < deadline && approvedAt <= Math.min(latest, noticeAt + 60_000) &&
    receipt.identityAt === approvedAt && proof.approvedAt === approvedAt &&
    /^[a-f0-9]{64}$/.test(decision.digest) && proof.digest === decision.digest &&
    (!receipt.faceRestart?.mixedCapture || matchesMixedCaptureRestart(row,receipt)) &&
    (!receipt.destination?.approvedReconciliation || matchesApprovedContactReconciliation(row,receipt));
}

export function mixedCaptureBlockKey(faceHash: string) {
  return digest(JSON.stringify(["auco-v1","veriface",faceHash,"BLOCKED",true,"",true]));
}

export function mixedCaptureInvalidationKey(faceHash: string) {
  return digest(JSON.stringify(["auco-v1","veriface",faceHash,"INVALIDATED",true,"",true]));
}

export function matchesMixedCaptureNotices(faceHash: string, mixed: NonNullable<NonNullable<Receipt["faceRestart"]>["mixedCapture"]>) {
  const technical = mixed.technicalInvalidation;
  if (technical === undefined) return mixed.eventKey === mixedCaptureBlockKey(faceHash);
  if (!technical) return false;
  return mixed.eventKey === mixedCaptureInvalidationKey(faceHash) &&
    technical.blockKey === digest("finser.auco.capture-block.v1:" + faceHash + ":1") &&
    Number.isSafeInteger(technical.blockAt) && technical.blockAt > 0 && technical.blockAt < mixed.noticeAt;
}

export function matchesMixedCaptureRestart(row:Row,receipt:Receipt) {
  const restart=receipt.faceRestart, mixed=restart?.mixedCapture, destination=receipt.destination;
  if (!restart||!mixed||!destination||receipt.channel!=="whatsapp"||receipt.folioRedirect||destination.approvedReconciliation||
      restart.manualMismatch||restart.technicalBlockKey||restart.ocrManualKey||restart.additionalCapture||restart.expiredRenewal||
      restart.previousRevision!==3||row.revision<=restart.previousRevision||!/^[a-f0-9]{64}$/.test(restart.previousFaceHash)||
      !restart.previousSealed||restart.previousFaceHash===row.faceHash||restart.previousReference===destination.reference||
      !Number.isSafeInteger(restart.actorId)||restart.actorId<=0||restart.at!==receipt.startedAt||restart.at!==receipt.contactAuthorizedAt||
      !Number.isSafeInteger(restart.at)||!Number.isSafeInteger(mixed.noticeAt)||mixed.noticeAt>restart.at||
      !matchesMixedCaptureNotices(restart.previousFaceHash,mixed)||!/^[a-f0-9]{64}$/.test(mixed.digest)||
      typeof mixed.reason!=="string"||mixed.reason.trim()!==mixed.reason||mixed.reason.length<8||mixed.reason.length>500||
      receipt.manualFace||receipt.portalFace||receipt.administrativeFace||receipt.surnameReview||receipt.partialFace||receipt.identityRejection) return false;
  try {
    const prior=openReceipt({...row,state:mixed.technicalInvalidation ? "BLOCKED" : "REVIEW",revision:restart.previousRevision,sealed:restart.previousSealed,
      faceHash:restart.previousFaceHash,docHash:null,ticketHash:null,mobileHash:null});
    return prior.channel==="whatsapp"&&isInitialWhatsappContact(row,prior)&&!prior.faceRestart&&!prior.folioRedirect&&
      !prior.identityAt&&!prior.identityRejection&&!prior.manualFace&&!prior.administrativeFace&&!prior.finalFace&&!prior.portalFace&&
      !prior.surnameReview&&!prior.partialFace&&!prior.original&&!prior.signature&&!prior.signed&&
      Number.isSafeInteger(prior.startedAt)&&!!prior.contactAuthorizedAt&&prior.contactAuthorizedAt>=prior.startedAt&&
      mixed.noticeAt>=prior.contactAuthorizedAt&&(!mixed.technicalInvalidation||mixed.technicalInvalidation.blockAt>=prior.contactAuthorizedAt)&&
      restart.at<prior.startedAt+86_400_000&&
      prior.actorId===receipt.actorId&&prior.fingerprint===receipt.fingerprint&&prior.documentNumber===receipt.documentNumber&&
      prior.fullName===receipt.fullName&&prior.email===receipt.email&&prior.phone===receipt.phone&&
      JSON.stringify(prior.signatureDelivery)===JSON.stringify(receipt.signatureDelivery)&&
      (prior.destination?.reference??row.processUuid)===restart.previousReference&&
      (prior.destination?.phone??prior.phone)===destination.phone&&
      JSON.stringify(prior.snapshot)===JSON.stringify(receipt.snapshot)&&
      JSON.stringify(prior.destination?.changes??[])===JSON.stringify(destination.changes)&&
      JSON.stringify(prior.destination?.initialAuthorization)===JSON.stringify(destination.initialAuthorization);
  } catch {return false;}
}

function matchesApprovedContactReconciliation(row: Row, receipt: Receipt) {
  const destination = receipt.destination, approval = destination?.approvedReconciliation;
  const manual = receipt.administrativeFace;
  if (approval?.manualValidation !== undefined) {
    if (approval.manualValidation !== true || !manual || manual.source !== "AUCO_VALIDATED" ||
        receipt.finalFace || receipt.signatureDelivery || manual.sourceRevision !== approval.sourceRevision ||
        manual.reason !== approval.reason || (row.revision===approval.sourceRevision+1 && receipt.recheckedBy!==approval.actorId)) return false;
  } else if (manual) return false;
  const decision = manual
    ? {digest:manual.digest, approvedAt:manual.reviewedAt, noticeAt:manual.reviewedAt}
    : receipt.finalFace;
  if (!destination || !decision || !approval || !receipt.contactAuthorizedAt || receipt.faceRestart || receipt.folioRedirect ||
      approval.sameCustomer !== true || !Number.isSafeInteger(approval.actorId) || approval.actorId <= 0 ||
      approval.sourceRevision !== 3 || approval.sourceRevision >= row.revision || approval.faceHash !== row.faceHash ||
      approval.evidenceDigest !== decision.digest || approval.noticeAt !== decision.noticeAt ||
      !Number.isSafeInteger(approval.at) || approval.at < Math.max(decision.approvedAt,decision.noticeAt) ||
      approval.at >= receipt.startedAt + 86_400_000 || approval.at > Date.now() ||
      typeof approval.reason !== "string" || approval.reason.trim() !== approval.reason ||
      approval.reason.length < 8 || approval.reason.length > 500 ||
      !/^\+573\d{9}$/.test(approval.previousPhone) || !/^\+573\d{9}$/.test(approval.confirmedPhone) ||
      approval.previousPhone === approval.confirmedPhone || approval.confirmedPhone !== destination.phone ||
      destination.reference !== row.processUuid || !Array.isArray(destination.changes) || destination.changes.length !== 0 ||
      !approval.previousSealed) return false;
  try {
    // The original receipt remains sealed with its original authorization.
    const prior = openReceipt({ ...row, state:"REVIEW", revision:approval.sourceRevision,
      sealed:approval.previousSealed,docHash:null,ticketHash:null,mobileHash:null });
    return prior.channel==="whatsapp" && isInitialWhatsappContact(row,prior) && !prior.destination?.approvedReconciliation && !prior.faceRestart &&
      !prior.identityAt && !prior.identityRejection && !prior.finalFace && !prior.manualFace && !prior.administrativeFace &&
      !prior.surnameReview && !prior.portalFace && !prior.partialFace && !prior.signature && !prior.original && !prior.signed &&
      (prior.destination?.phone ?? prior.phone) === approval.previousPhone && prior.phone === receipt.phone &&
      prior.face === receipt.face && prior.actorId === receipt.actorId && prior.startedAt === receipt.startedAt &&
      prior.contactAuthorizedAt === receipt.contactAuthorizedAt && prior.fingerprint === receipt.fingerprint &&
      prior.documentNumber === receipt.documentNumber && prior.fullName === receipt.fullName && prior.email === receipt.email &&
      JSON.stringify(prior.signatureDelivery) === JSON.stringify(receipt.signatureDelivery) &&
      JSON.stringify(prior.snapshot) === JSON.stringify(receipt.snapshot) &&
      JSON.stringify(prior.destination?.initialAuthorization) === JSON.stringify(destination.initialAuthorization);
  } catch { return false; }
}

export function newGrant(ms: number, deadline: number) {
  const token = randomBytes(32).toString("base64url");
  return { token, grant: { hash:digest(token), expires:Math.min(Date.now()+ms, deadline) } };
}
export function matchesGrant(token?: string, grant?: Grant) {
  return Boolean(grant && token && /^[A-Za-z0-9_-]{43}$/.test(token) && grant.expires>Date.now() &&
    /^[a-f0-9]{64}$/.test(grant.hash) && timingSafeEqual(Buffer.from(digest(token)),Buffer.from(grant.hash)));
}

type Snapshot = {id:number;usuarioId:number;vendedorId:number|null;sedeId:number;clienteDocumento:string|null;
  imei:string|null;payload:unknown};
function canonical(x:unknown):unknown {
  if (Array.isArray(x)) return x.map(canonical);
  if (x && typeof x==="object") {
    const value=x as Record<string, unknown>;
    return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]));
  }
  return x;
}
export function fingerprint(row:Snapshot) {
  const payload={...(row.payload as Record<string,unknown>)};
  for(const key of [...DELIVERY_EVIDENCE_DRAFT_FIELDS,"wizardStep"]) delete payload[key];
  return digest(JSON.stringify(canonical([row.id,row.usuarioId,row.vendedorId,row.sedeId,row.clienteDocumento,row.imei,payload])));
}

type Context = Pick<Row,"draftId"|"processUuid"|"revision"|"state">;
function aad(row:Context) {
  return Buffer.from(JSON.stringify(["finser.auco.1",row.draftId,row.processUuid,row.revision,row.state]));
}
function encryptionKey() {
  const raw=process.env.AUCO_PRODUCTION_STORAGE_KEY;
  if (!raw || !/^[A-Za-z0-9_-]{43}$/.test(raw) || Buffer.from(raw,"base64url").toString("base64url")!==raw ||
      raw===process.env.AUCO_PRODUCTION_WEBHOOK_SECRET) throw Error("AUCO_KEY");
  return Buffer.from(raw,"base64url");
}
export function sealReceipt(row:Context, value:Receipt) {
  const iv=randomBytes(12);
  const cipher=createCipheriv("aes-256-gcm",encryptionKey(),iv);
  cipher.setAAD(aad(row));
  const encrypted=Buffer.concat([cipher.update(JSON.stringify(value),"utf8"),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),encrypted]).toString("base64");
}
export function openReceipt(row:Row):Receipt {
  if (!row.sealed) throw Error("AUCO_RECEIPT");
  const box=Buffer.from(row.sealed,"base64");
  const cipher=createDecipheriv("aes-256-gcm",encryptionKey(),box.subarray(0,12));
  cipher.setAAD(aad(row));
  cipher.setAuthTag(box.subarray(12,28));
  const data=JSON.parse(Buffer.concat([cipher.update(box.subarray(28)),cipher.final()]).toString("utf8")) as Receipt;
  if (row.ticketHash!==(data.ticket?.hash??null) || row.mobileHash!==(data.mobile?.hash??null) ||
      row.faceHash!==(data.face?digest("veriface:"+data.face):null) ||
      row.docHash!==(data.signature?digest("document:"+data.signature.code):null)) throw Error("AUCO_INTEGRITY");
  return data;
}
