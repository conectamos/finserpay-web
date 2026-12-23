"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { canConsultAucoStatus, isAucoSummary, type AucoSummary } from "@/lib/auco/summary";

export async function readProvider(draftId:number,signal?:AbortSignal):Promise<AucoSummary|null> {
  const res=await fetch("/api/creditos/borradores/"+draftId+"/auco",{
    method:"GET",cache:"no-store",mode:"same-origin",credentials:"same-origin",redirect:"error",
    signal:signal?AbortSignal.any([signal,AbortSignal.timeout(15000)]):AbortSignal.timeout(15000),
  });
  if(!res.ok) throw Error("No se pudo comprobar el proveedor de la solicitud.");
  const data=await res.json();
  if(data?.provider==="LEGACY")return null;
  if(!isAucoSummary(data)) throw Error("No se pudo confirmar el estado de AUCO.");
  return data;
}

type Status={id:number;process:AucoSummary|null;unavailable:boolean};
export function useAucoProcess(id:number|null,watch:boolean) {
  const [status,setStatus]=useState<Status|null>(null);
  const latest=useRef<Status|null>(null);
  const refreshAttempt=useRef<{key:string;at:number;count:number}|null>(null);
  const publish=useCallback((next:Status)=>{latest.current=next;setStatus(next)},[]);
  const selected=status?.id===id?status:null;
  const stopped=selected?.process?.identityRejected===true || selected?.process?.withdrawalPending===true;
  const update=useCallback((process:AucoSummary)=>{
    if(!id||!isAucoSummary(process))return;
    const old=latest.current;
    if (old?.id === id) {
      if (!old.process && !old.unavailable) return;
      if (old.process?.identityRejected || old.process?.withdrawalPending) return;
      if (old.process && (old.process.processUuid !== process.processUuid || old.process.revision > process.revision)) return;
    }
    publish({id,process,unavailable:false});
  },[id,publish]);
  useEffect(()=>{
    if(!id||stopped)return;
    let cancelled=false;
    let timeout:number|undefined;
    let review:AucoSummary|null=null;
    const controller=new AbortController();
    async function check(current:number){
      let again=true;
      try {
        let process=await readProvider(current,controller.signal);
        if(cancelled)return;
        // A new capture or signature may resume the same WhatsApp process.
        // Only accept a changed decision from a newer, matching revision.
        if (review && !process?.withdrawalPending && (!process || process.channel !== "whatsapp" || process.processUuid !== review.processUuid ||
            process.revision < review.revision || (process.revision === review.revision &&
              (process.state !== review.state || (!canConsultAucoStatus(process) && !review.manualRedirectPending))) ||
            ["READY","SHARED","FACE_RESERVED"].includes(process.state))) {
          throw Error("No se pudo confirmar el estado de la revisión.");
        }
        review=process && (canConsultAucoStatus(process) || process.manualRedirectPending) ? process : null;
        const old=latest.current?.id===current ? latest.current : null;
        if(process) update(process);
        else publish(old?.process?{...old,unavailable:true}:{id:current,process:null,unavailable:false});
        if (watch && !process?.withdrawalPending && process?.manualRedirectPending===true && latest.current?.id===current &&
            latest.current.process===process && (!old?.process?.channel || old.process.channel===process.channel) &&
            (!old?.process || old.process.revision!==process.revision || old.process.state===process.state)) {
          const key=`${current}:${process.processUuid}:${process.revision}`;
          const previous=refreshAttempt.current?.key===key ? refreshAttempt.current : null;
          const now=Date.now();
          if (!previous || (previous.count<3 && now-previous.at>=30000)) {
            refreshAttempt.current={key,at:now,count:(previous?.count??0)+1};
            const res=await fetch(`/api/creditos/borradores/${current}/auco`,{
              method:"POST",cache:"no-store",mode:"same-origin",credentials:"same-origin",redirect:"error",
              headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"refresh"}),
              signal:AbortSignal.any([controller.signal,AbortSignal.timeout(100000)]),
            });
            if(cancelled)return;
            if (!res.ok) throw Error("No se pudo actualizar la solicitud de AUCO.");
            const result=await res.json();
            if(cancelled)return;
            if (!isAucoSummary(result) || result.processUuid!==process.processUuid || result.channel!=="whatsapp" ||
                result.revision<process.revision || (result.revision===process.revision && result.state!==process.state)) {
              throw Error("No se pudo confirmar el estado de la revisión.");
            }
            if (result.revision>process.revision && latest.current?.process===process) {
              process=result;
              review=canConsultAucoStatus(result) ? result : null;
              update(result);
            }
          }
        }
        again=Boolean(watch && process && !process.withdrawalPending && (review || !["SIGNED","BLOCKED","REVIEW"].includes(process.state)));
      } catch {
        if(cancelled)return;
        publish({id:current,process:latest.current?.id===current?latest.current.process:null,unavailable:true});
      }
      if(!cancelled&&again)timeout=window.setTimeout(()=>void check(current),5000);
    }
    void check(id);
    return ()=>{cancelled=true;controller.abort();window.clearTimeout(timeout)};
  },[id,watch,update,stopped,publish]);
  return {process:selected?.process??null,waiting:Boolean(id&&(!selected||selected.unavailable)),update};
}
