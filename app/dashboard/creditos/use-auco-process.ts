"use client";

import { useCallback, useEffect, useState } from "react";
import { isAucoSummary, type AucoSummary } from "@/lib/auco/summary";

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
  const update=useCallback((process:AucoSummary)=>{
    if(!id||!isAucoSummary(process))return;
    setStatus(old=>{
      if (old?.id === id) {
        if (!old.process && !old.unavailable) return old;
        if (old.process && (old.process.processUuid !== process.processUuid || old.process.revision > process.revision)) return old;
      }
      return {id,process,unavailable:false};
    });
  },[id]);
  useEffect(()=>{
    if(!id)return;
    let cancelled=false;
    let timeout:number|undefined;
    let review:AucoSummary|null=null;
    const controller=new AbortController();
    async function check(current:number){
      let again=true;
      try {
        const process=await readProvider(current,controller.signal);
        if(cancelled)return;
        // Only WhatsApp reviews can be resolved by the server while the advisor waits.
        // Keep reading the same draft, even if a stale response arrives after a review.
        if (review && (!process || process.channel !== "whatsapp" || process.processUuid !== review.processUuid ||
            process.revision < review.revision || (process.revision === review.revision && process.state !== "REVIEW") ||
            ["READY","SHARED","FACE_RESERVED"].includes(process.state))) {
          throw Error("No se pudo confirmar el estado de la revisión.");
        }
        review=process?.state==="REVIEW" && process.channel==="whatsapp" ? process : null;
        if(process) update(process);
        else setStatus(old=>old?.id===current && old.process?{...old,unavailable:true}:{id:current,process:null,unavailable:false});
        again=Boolean(watch && process && (review || !["SIGNED","BLOCKED","REVIEW"].includes(process.state)));
      } catch {
        if(cancelled)return;
        setStatus(old=>({id:current,process:old?.id===current?old.process:null,unavailable:true}));
      }
      if(!cancelled&&again)timeout=window.setTimeout(()=>void check(current),5000);
    }
    void check(id);
    return ()=>{cancelled=true;controller.abort();window.clearTimeout(timeout)};
  },[id,watch,update]);
  const selected=status?.id===id?status:null;
  return {process:selected?.process??null,waiting:Boolean(id&&(!selected||selected.unavailable)),update};
}
