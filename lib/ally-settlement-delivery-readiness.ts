import type { SettlementDeliveryCounts } from "./ally-settlement-delivery-store";
import { verifySettlementMetaReady, type SettlementMetaReadiness } from "./ally-settlement-delivery-provider";
import { readSettlementQueueEvidence, settlementHistoricalCutoff } from "../scripts/movil-ai-mfin/settlement-historical-hold.mjs";

type HistoricalHold={eligible:boolean;cutoff:string;count:number;digest:string|null};
type QueueEvidence={counts:SettlementDeliveryCounts;historicalHold:HistoricalHold;diagnostics?:Record<string,number>};
export type SettlementReadinessResult = {status:"settlement-readiness";provider:"dapta"|"meta"|"unknown";nativeReady:boolean;reason:SettlementMetaReadiness["reason"];counts:SettlementDeliveryCounts;historicalHold:HistoricalHold;observedAt:string};

/** Prospective native readiness, independent of the current Dapta selection.
 * The CRM caller authorizes scope/revision before invoking this aggregate read.
 * No public route, customer query, provider message or document access. */
export async function readSettlementReadiness(env:NodeJS.ProcessEnv=process.env,dependencies?:{
  evidence():Promise<QueueEvidence|null>;
  native():Promise<SettlementMetaReadiness>;
  clock?:()=>Date;
}):Promise<SettlementReadinessResult|{status:"blocked";reason:"settlement-queue-unavailable"}>{
  const provider=env.WHATSAPP_SETTLEMENT_PROVIDER??"meta";
  let evidence:QueueEvidence|null;
  try{
    if(dependencies)evidence=await dependencies.evidence();
    else{
      const db=(await import("@/lib/prisma")).default;
      evidence=await readSettlementQueueEvidence((sql,cutoff)=>db.$queryRawUnsafe(sql,cutoff));
    }
  }catch{return{status:"blocked",reason:"settlement-queue-unavailable"};}
  const counts=evidence?.counts,hold=evidence?.historicalHold;
  if(!counts||Object.keys(counts).length!==7||Object.values(counts).some(value=>!Number.isSafeInteger(value)||value<0)||
    !hold||typeof hold.eligible!=="boolean"||hold.cutoff!==settlementHistoricalCutoff||!Number.isSafeInteger(hold.count)||hold.count<0||hold.count>counts.whatsappUncertain||
    (hold.eligible?(typeof hold.digest!=="string"||! /^[a-f0-9]{64}$/.test(hold.digest)||hold.count!==counts.whatsappUncertain||hold.count!==counts.daptaOpenClaims||counts.whatsappProcessing!==0):hold.digest!==null))return{status:"blocked",reason:"settlement-queue-unavailable"};
  if(!hold.eligible&&hold.count<counts.whatsappUncertain&&evidence?.diagnostics)console.warn("[settlement-historical-hold] Verificación pendiente",evidence.diagnostics);
  const check=dependencies?await dependencies.native():await verifySettlementMetaReady({env});
  return{status:"settlement-readiness",provider:provider==="dapta"||provider==="meta"?provider:"unknown",nativeReady:check.nativeReady,reason:check.reason,counts,historicalHold:hold,observedAt:(dependencies?.clock??(()=>new Date()))().toISOString()};
}
