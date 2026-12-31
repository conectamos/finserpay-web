"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { canConsultAucoStatus, isAucoSummary, type AucoSummary } from "@/lib/auco/summary";

export class AucoReadError extends Error {
  constructor(readonly status: number | null, readonly code?: string, message?: string) {
    super(message || (status === 401 || (status === 403 && code === "SELLER_SESSION_REQUIRED")
      ? "Confirma tu perfil para continuar con la solicitud."
      : "No se pudo comprobar el proveedor de la solicitud."));
  }
  get sessionRequired() {
    return this.status === 401 || (this.status === 403 && this.code === "SELLER_SESSION_REQUIRED");
  }
  get transient() {
    return this.status === null || this.status === 408 || this.status === 429 ||
      (this.status >= 500 && this.status < 600);
  }
}

type RecoverReadOptions = {
  signal: AbortSignal;
  recoverSession?: () => Promise<boolean>;
  onSessionRequired?: () => void;
  retryDelays?: readonly number[];
};

// Recover only reads and the idempotent provider assignment on draft restore.
// Always re-read the draft after confirming the seller. Never retry a dispatch.
export async function recoverAucoRead<T>(read: () => Promise<T>, options: RecoverReadOptions): Promise<T> {
  const { signal, recoverSession, onSessionRequired, retryDelays = [] } = options;
  let recovered = false;
  let retries = 0;
  while (!signal.aborted) {
    try {
      const result = await read();
      signal.throwIfAborted();
      return result;
    } catch (error) {
      if (signal.aborted || !(error instanceof AucoReadError)) throw error;
      if (error.sessionRequired && recoverSession && !recovered) {
        onSessionRequired?.();
        recovered = true;
        if (await recoverSession() && !signal.aborted) continue;
      } else if (error.transient && retries < retryDelays.length) {
        const delay = retryDelays[retries++];
        await new Promise<void>((resolve) => {
          const finish = () => {
            window.clearTimeout(timer);
            signal.removeEventListener("abort", finish);
            resolve();
          };
          const timer = window.setTimeout(finish, delay);
          signal.addEventListener("abort", finish, { once: true });
        });
        continue;
      }
      throw error;
    }
  }
  signal.throwIfAborted();
  throw Error("No se pudo comprobar el proveedor de la solicitud.");
}

export async function readProvider(draftId:number,signal?:AbortSignal):Promise<AucoSummary|null> {
  const res=await fetch("/api/creditos/borradores/"+draftId+"/auco",{
    method:"GET",cache:"no-store",mode:"same-origin",credentials:"same-origin",redirect:"error",
    signal:signal?AbortSignal.any([signal,AbortSignal.timeout(15000)]):AbortSignal.timeout(15000),
  }).catch(error => {
    if (signal?.aborted) throw error;
    throw new AucoReadError(null);
  });
  if(!res.ok) {
    const data = await res.json().catch(() => null);
    throw new AucoReadError(res.status, typeof data?.code === "string" ? data.code : undefined);
  }
  const data=await res.json();
  if(data?.provider==="LEGACY")return null;
  if(!isAucoSummary(data)) throw Error("No se pudo confirmar el estado de AUCO.");
  return data;
}

type Status={id:number;process:AucoSummary|null;unavailable:boolean;error?:string};

// Opening a saved draft is the only place that may request this assignment.
// The server decides eligibility. Polling and the send buttons never call it.
export async function resumeLegacyProvider(draftId: number, signal: AbortSignal): Promise<AucoSummary | null> {
  if (!Number.isSafeInteger(draftId) || draftId <= 0) throw new Error("No se pudo confirmar el borrador solicitado.");
  signal.throwIfAborted();
  const response = await fetch(`/api/creditos/borradores/${draftId}/auco/retomar`, {
    method: "POST", cache: "no-store", mode: "same-origin", credentials: "same-origin", redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  }).catch(error => {
    if (signal.aborted) throw error;
    throw new AucoReadError(null);
  });
  const result = await response.json().catch(() => null);
  signal.throwIfAborted();
  if (response.status !== 200) {
    throw new AucoReadError(response.status, typeof result?.code === "string" ? result.code : undefined);
  }
  if (result?.provider === "LEGACY") return null;
  if (result?.provider !== "AUCO") throw new Error("No se pudo confirmar el proveedor de la solicitud.");
  const current = await readProvider(draftId, signal);
  if (!current) throw new Error("No se pudo confirmar el estado de AUCO.");
  return current;
}

export function preservesSignatureChannel(previous: AucoSummary | null | undefined, next: AucoSummary) {
  if (previous?.channel !== "whatsapp" || next.withdrawalPending === true || next.identityRejected === true ||
      (previous.signatureChannel ?? "whatsapp") === (next.signatureChannel ?? "whatsapp")) return true;
  return (previous.signatureChannel ?? "whatsapp") === "whatsapp" && next.signatureChannel === "email" &&
    next.signatureChannelReconciled === true && next.processUuid === previous.processUuid && next.revision > previous.revision &&
    next.state === "SIGNED" && next.signed && next.identityApproved && !!next.remission &&
    typeof next.financialTermsChecksum === "string" && /^[a-f0-9]{64}$/.test(next.financialTermsChecksum);
}

export function useAucoProcess(id:number|null,watch:boolean,recoverSession?: (id:number) => Promise<boolean>,paused=false) {
  const [status,setStatus]=useState<Status|null>(null);
  const [retryKey,setRetryKey]=useState(0);
  const latest=useRef<Status|null>(null);
  const refreshAttempt=useRef<{key:string;at:number;count:number}|null>(null);
  const publish=useCallback((next:Status)=>{latest.current=next;setStatus(next)},[]);
  const selected=status?.id===id?status:null;
  const stopped=selected?.process?.identityRejected===true || selected?.process?.withdrawalPending===true;
  const update=useCallback((process:AucoSummary, fromRead=false)=>{
    if(!id||!isAucoSummary(process))return;
    const old=latest.current;
    if (old?.id === id) {
      if (old.error && !fromRead) return;
      if (!old.process && !old.unavailable) return;
      if (old.process?.identityRejected || old.process?.withdrawalPending) return;
      if (old.process && (old.process.processUuid !== process.processUuid || old.process.revision > process.revision ||
          !preservesSignatureChannel(old.process,process))) return;
    }
    publish({id,process,unavailable:false});
  },[id,publish]);
  useEffect(()=>{
    if(!id||stopped||paused)return;
    let cancelled=false;
    let timeout:number|undefined;
    let review:AucoSummary|null=null;
    let sessionRecoveryAttempted=false;
    const controller=new AbortController();
    async function check(current:number){
      let again=true;
      try {
        let process=await recoverAucoRead(() => readProvider(current,controller.signal), {
          signal: controller.signal,
          recoverSession: recoverSession && !sessionRecoveryAttempted ? () => {
            sessionRecoveryAttempted=true;
            return recoverSession(current);
          } : undefined,
          onSessionRequired: () => publish({id:current,process:latest.current?.id===current?latest.current.process:null,unavailable:true,
            error:"Confirma tu perfil para continuar con la solicitud."}),
        });
        if(cancelled)return;
        sessionRecoveryAttempted=false;
        const old=latest.current?.id===current ? latest.current : null;
        if (process && old?.process && old.process.processUuid === process.processUuid &&
            !preservesSignatureChannel(old.process,process)) throw Error("No se pudo confirmar el canal de firma de AUCO.");
        // A new capture or signature may resume the same WhatsApp process.
        // Only accept a changed decision from a newer, matching revision.
        if (review && !process?.withdrawalPending && (!process || process.channel !== "whatsapp" || process.processUuid !== review.processUuid ||
            process.revision < review.revision || (process.revision === review.revision &&
              (process.state !== review.state || (!canConsultAucoStatus(process) && !review.manualRedirectPending))) ||
            ["READY","SHARED","FACE_RESERVED"].includes(process.state))) {
          throw Error("No se pudo confirmar el estado de la revisión.");
        }
        review=process && (canConsultAucoStatus(process) || process.manualRedirectPending) ? process : null;
        if(process) update(process,true);
        else if(old?.process) throw Error("No se pudo confirmar el proveedor de la solicitud.");
        else publish({id:current,process:null,unavailable:false});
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
                !preservesSignatureChannel(process,result) ||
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
      } catch (error) {
        if(cancelled)return;
        const terminal = error instanceof AucoReadError && !error.transient;
        if (terminal) again=false;
        publish({id:current,process:latest.current?.id===current?latest.current.process:null,unavailable:true,
          error:terminal ? error.message : latest.current?.id===current ? latest.current.error : undefined});
      }
      if(!cancelled&&again)timeout=window.setTimeout(()=>void check(current),5000);
    }
    void check(id);
    return ()=>{cancelled=true;controller.abort();window.clearTimeout(timeout)};
  },[id,watch,update,stopped,publish,recoverSession,paused,retryKey]);
  return {process:selected?.process??null,waiting:Boolean(id&&(paused||!selected||selected.unavailable)),
    error:selected?.error, retry:()=>setRetryKey(value=>value+1),update};
}
