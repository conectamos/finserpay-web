import type { CreditRemissionClosureData } from "@/lib/credit-remission";
import type { Phase } from "./record";

export type AucoSummary = {
  provider:"AUCO"; state:Phase; processUuid:string; revision:number;
  identityApproved:boolean; signed:boolean; mobileActive:boolean; ticketActive?:boolean; verifying:boolean;
  folio?:string; financialTermsChecksum?:string; remission?:CreditRemissionClosureData|null;
};
export function isAucoSummary(value:unknown):value is AucoSummary {
  if (!value || typeof value!=="object") return false;
  const x=value as Partial<AucoSummary>;
  return x.provider==="AUCO" && typeof x.processUuid==="string" &&
    /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(x.processUuid) &&
    Number.isSafeInteger(x.revision) && typeof x.identityApproved==="boolean" &&
    typeof x.state==="string" && ["READY","SHARED","FACE_RESERVED","FACE_PENDING","FACE_APPROVED","SIGN_RESERVED",
      "SIGN_PENDING","SIGNED","REVIEW","BLOCKED"].includes(x.state) &&
    x.signed===(x.state==="SIGNED") && (!x.signed || Boolean(x.identityApproved && x.financialTermsChecksum && x.remission));
}
