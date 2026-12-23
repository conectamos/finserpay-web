import type { CreditRemissionClosureData } from "@/lib/credit-remission";
import type { PdfReview, Phase } from "./record";

export type AucoSummary = {
  provider:"AUCO"; state:Phase; processUuid:string; revision:number;
  channel?:"web"|"whatsapp"; whatsappAvailable?:boolean; qrAvailable?:boolean; phoneSuffix?:string;
  destinationProof?:string;
  identityApproved:boolean; signed:boolean; mobileActive:boolean; ticketActive?:boolean; verifying:boolean;
  identityRejected?:true; canResume?:true;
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
    (x.phoneSuffix===undefined || typeof x.phoneSuffix==="string" && /^\d{4}$/.test(x.phoneSuffix)) &&
    (x.channel!=="whatsapp" || (!x.mobileActive && !x.ticketActive && !x.qrAvailable)) &&
    (x.withdrawalPending === undefined || (x.withdrawalPending === true && !x.mobileActive && !x.ticketActive &&
      !x.qrAvailable && !x.whatsappAvailable && !x.destinationProof && !x.canResume && !x.verifying)) &&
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
