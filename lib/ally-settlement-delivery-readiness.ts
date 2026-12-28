import { readSettlementDeliveryCounts, type SettlementDeliveryCounts } from "./ally-settlement-delivery-store";
import { verifySettlementMetaReady, type SettlementMetaReadiness } from "./ally-settlement-delivery-provider";

export type SettlementReadinessResult = {status:"settlement-readiness";provider:"dapta"|"meta"|"unknown";nativeReady:boolean;reason:SettlementMetaReadiness["reason"];counts:SettlementDeliveryCounts;observedAt:string};

/** Prospective native readiness, independent of the current Dapta selection.
 * The CRM caller authorizes scope/revision before invoking this aggregate read.
 * No public route, customer query, provider message or document access. */
export async function readSettlementReadiness(env:NodeJS.ProcessEnv=process.env,dependencies?:{
  counts():Promise<SettlementDeliveryCounts|null>;
  native():Promise<SettlementMetaReadiness>;
  clock?:()=>Date;
}):Promise<SettlementReadinessResult|{status:"blocked";reason:"settlement-queue-unavailable"}>{
  const provider=env.WHATSAPP_SETTLEMENT_PROVIDER??"meta";
  let counts:SettlementDeliveryCounts|null;
  try{counts=dependencies?await dependencies.counts():await readSettlementDeliveryCounts((await import("@/lib/prisma")).default);}catch{return{status:"blocked",reason:"settlement-queue-unavailable"};}
  if(!counts||Object.keys(counts).length!==7||Object.values(counts).some(value=>!Number.isSafeInteger(value)||value<0))return{status:"blocked",reason:"settlement-queue-unavailable"};
  const check=dependencies?await dependencies.native():await verifySettlementMetaReady({env});
  return{status:"settlement-readiness",provider:provider==="dapta"||provider==="meta"?provider:"unknown",nativeReady:check.nativeReady,reason:check.reason,counts,observedAt:(dependencies?.clock??(()=>new Date()))().toISOString()};
}
