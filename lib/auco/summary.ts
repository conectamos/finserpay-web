import type { CreditRemissionClosureData } from "@/lib/credit-remission";
import type { PdfReview, Phase } from "./record";

export type AucoSummary = {
  provider:"AUCO"; state:Phase; processUuid:string; revision:number;
  channel?:"web"|"whatsapp"; whatsappAvailable?:boolean; qrAvailable?:boolean; phoneSuffix?:string;
  signatureChannel?:"whatsapp"|"email";
  signatureChannelReconciled?:true;
  emailSignatureAvailable?:true; signatureEmailMasked?:string; emailSignatureProof?:string;
  destinationProof?:string;
  identityApproved:boolean; signed:boolean; mobileActive:boolean; ticketActive?:boolean; verifying:boolean;
  identityRejected?:true; canResume?:true; identityRecorded?:true;
  manualRedirectPending?:true; withdrawalPending?:true;
  folio?:string; financialTermsChecksum?:string; remission?:CreditRemissionClosureData|null;
  pdfReview?: PdfReview;
};
export function hasStartedAucoProcess(process: AucoSummary | null | undefined) {
  return Boolean(process && (process.state !== "READY" || process.ticketActive));
}

export function canConsultAucoStatus(process: AucoSummary) {
  return process.channel === "whatsapp" && !process.identityRejected && !process.withdrawalPending &&
    (process.state === "REVIEW" || (process.state === "BLOCKED" && process.canResume === true));
}

export function isAucoSummary(value:unknown):value is AucoSummary {
  if (!value || typeof value!=="object") return false;
  const x=value as Partial<AucoSummary>;
  return x.provider==="AUCO" && typeof x.processUuid==="string" &&
    (x.channel===undefined || x.channel==="web" || x.channel==="whatsapp") &&
    (x.signatureChannel===undefined || (x.channel==="whatsapp" && (x.signatureChannel==="whatsapp"||x.signatureChannel==="email"))) &&
    (x.signatureChannelReconciled===undefined || (x.signatureChannelReconciled===true &&
      x.signatureChannel==="email" && x.state==="SIGNED" && x.signed===true && x.identityApproved===true)) &&
    (x.emailSignatureAvailable===undefined ? x.signatureEmailMasked===undefined && x.emailSignatureProof===undefined :
      x.emailSignatureAvailable===true && x.state==="READY" && x.whatsappAvailable===true &&
      typeof x.signatureEmailMasked==="string" && /^[^\s@]*\*[^\s@]*@[^\s@]+$/.test(x.signatureEmailMasked) &&
      typeof x.emailSignatureProof==="string" && /^[a-f0-9]{64}$/.test(x.emailSignatureProof)) &&
    (x.phoneSuffix===undefined || typeof x.phoneSuffix==="string" && /^\d{4}$/.test(x.phoneSuffix)) &&
    (x.channel!=="whatsapp" || (!x.mobileActive && !x.ticketActive && !x.qrAvailable)) &&
    (x.withdrawalPending === undefined || (x.withdrawalPending === true && !x.mobileActive && !x.ticketActive &&
      !x.qrAvailable && !x.whatsappAvailable && !x.destinationProof && !x.canResume && !x.verifying)) &&
    (x.identityRecorded === undefined || (x.identityRecorded === true && !!x.folio && !x.identityRejected &&
      !x.signed && (x.state==="REVIEW" || x.state==="BLOCKED"))) &&
    (x.pdfReview === undefined || (x.state==="REVIEW" && ["DOWNLOAD","INTEGRITY","CERTIFICATE_LAYOUT"].includes(x.pdfReview))) &&
    (x.identityRejected === undefined || (x.identityRejected === true && x.state === "BLOCKED" &&
      !x.identityApproved && !x.mobileActive && !x.ticketActive && !x.verifying && !x.folio)) &&
    (x.canResume === undefined || (x.canResume === true && x.state === "BLOCKED" &&
      x.channel === "whatsapp" && !x.identityRejected && !x.identityApproved && !x.verifying)) &&
    (x.manualRedirectPending === undefined || (x.manualRedirectPending === true &&
      x.channel === "whatsapp" && (x.state === "REVIEW" || x.state === "BLOCKED") &&
      !x.identityRejected && !x.identityApproved && !x.folio && !x.verifying)) &&
    /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(x.processUuid) &&
    Number.isSafeInteger(x.revision) && typeof x.identityApproved==="boolean" &&
    typeof x.state==="string" && ["READY","SHARED","FACE_RESERVED","FACE_PENDING","FACE_APPROVED","SIGN_RESERVED",
      "SIGN_PENDING","SIGNED","REVIEW","BLOCKED"].includes(x.state) &&
    x.signed===(x.state==="SIGNED") && (!x.signed || Boolean(x.identityApproved && x.financialTermsChecksum && x.remission));
}
