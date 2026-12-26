"use client";

import { useEffect, useRef, useState } from "react";
import { Button, StatusPill } from "@/app/_components/finser-ui";

type Role = "front" | "back" | "selfie";
type Attempt = { number:number; date:string|null; outcome:"SUCCESS"|"FAILED"|"UNKNOWN";
  similarity:number|null; errorCodes:string[]; signalCodes:string[]; images:{role:Role;href:string}[] };
type Manifest = { status:string; attempts:Attempt[] };
const roles:readonly Role[]=["front","back","selfie"];
const headings:Record<Role,string>={front:"Frente de la cédula",back:"Reverso de la cédula",selfie:"Selfie"};
const statuses:Record<string,string>={VALIDATED:"Validado manualmente",APPROVED:"Aprobado",BLOCKED:"Bloqueado",INVALIDATED:"Invalidado",EXPIRED:"Vencido",INPROGRESS:"En curso"};
const alerts:Record<string,string>={ALERT_FACE:"Asociación con otro rostro",ALERT_PHONE:"Asociación con otro teléfono",ALERT_DEVICE:"Dispositivo usado por varias personas",ALERT_EMAIL:"Correo asociado a otro registro",ALERT_PHONE_CHANGED:"Cambio de teléfono",ALERT_EMAIL_CHANGED:"Cambio de correo",ALERT_IP:"Dirección IP compartida",ALERT_LOCATION:"Ubicación inusual",ALERT_IDENTITY_MISMATCH:"Inconsistencia de identidad"};
const safeCode=(value:unknown):value is string=>typeof value==="string" && /^[A-Za-z0-9_:-]{1,90}$/.test(value);

function parseManifest(value:unknown,draftId:number):Manifest|null {
  if (!value||typeof value!=="object") return null;
  const data=value as Partial<Manifest>&{available?:boolean};
  if (data.available!==true || !safeCode(data.status) || !Array.isArray(data.attempts) || data.attempts.length>12) return null;
  const attempts:Attempt[]=[];
  for (const item of data.attempts) {
    if (!item||!Number.isSafeInteger(item.number)||item.number<1||item.number>12||attempts.some(a=>a.number===item.number)||
        !["SUCCESS","FAILED","UNKNOWN"].includes(item.outcome)||
        (item.date!==null && (typeof item.date!=="string"||!Number.isFinite(Date.parse(item.date))))||
        (item.similarity!==null && (typeof item.similarity!=="number"||!Number.isFinite(item.similarity)||item.similarity<0||item.similarity>100))||
        !Array.isArray(item.errorCodes)||!item.errorCodes.every(safeCode)||!Array.isArray(item.signalCodes)||!item.signalCodes.every(safeCode)||
        !Array.isArray(item.images)||item.images.length>3) return null;
    const seen=new Set<Role>();
    for (const image of item.images) {
      if (!image||!roles.includes(image.role)||seen.has(image.role)||typeof image.href!=="string") return null;
      const prefix=`/api/aprobaciones/centro/auco/${draftId}/capturas/${item.number}/${image.role}?proof=`;
      if (!image.href.startsWith(prefix)||!/^\d{13}\.[a-f0-9]{64}$/.test(image.href.slice(prefix.length))) return null;
      seen.add(image.role);
    }
    attempts.push(item);
  }
  return {status:data.status,attempts};
}

export default function AucoCaptureViewer({draftId,disabled=false}:{draftId:number;disabled?:boolean}) {
  const [open,setOpen]=useState(false);
  const [loading,setLoading]=useState(false);
  const [data,setData]=useState<Manifest|null>(null);
  const [message,setMessage]=useState("");
  const [failed,setFailed]=useState<string[]>([]);
  const request=useRef<AbortController|null>(null);
  useEffect(()=>()=>request.current?.abort(),[]);

  async function consult() {
    request.current?.abort();
    const current=new AbortController(); request.current=current;
    setOpen(true); setLoading(true); setData(null); setMessage(""); setFailed([]);
    try {
      const response=await fetch(`/api/aprobaciones/centro/auco/${draftId}/capturas`,{
        method:"GET",cache:"no-store",credentials:"same-origin",redirect:"error",
        signal:AbortSignal.any([current.signal,AbortSignal.timeout(20000)]),
      });
      if (current.signal.aborted) return;
      if (response.status===403) {setMessage("Las capturas requieren una cuenta nominal de Administración Central.");return;}
      if (!response.ok) throw Error();
      const manifest=parseManifest(await response.json(),draftId);
      if (!current.signal.aborted) {
        setData(manifest);
        if (!manifest) setMessage("AUCO todavía no devuelve capturas disponibles para esta solicitud.");
      }
    } catch {if (!current.signal.aborted) setMessage("No se pudieron consultar las capturas. Vuelve a consultar.");}
    finally {if (!current.signal.aborted) setLoading(false);}
  }

  function close(){request.current?.abort();setOpen(false);setLoading(false);setData(null);setFailed([]);setMessage("");}

  return <section aria-label="Capturas de AUCO" className="mt-5 space-y-3 border-t border-[var(--fp-border)] pt-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">Evidencia de identidad de AUCO</h3>
      {!open ? <Button variant="secondary" disabled={disabled} onClick={()=>void consult()}>Ver capturas de AUCO</Button> :
        <div className="flex flex-wrap gap-2"><Button variant="secondary" disabled={loading||disabled} onClick={()=>void consult()}>Actualizar capturas</Button><Button variant="secondary" onClick={close}>Cerrar</Button></div>}
    </div>
    {open && <div className="space-y-4">
      {loading && <p role="status" className="text-sm">Consultando las capturas del proceso…</p>}
      {message && <p role="status" className="text-sm">{message}</p>}
      {data && <>
        <div className="flex items-center gap-2"><span className="text-sm">Estado en AUCO</span><StatusPill tone={data.status==="VALIDATED"||data.status==="APPROVED"?"positive":"warning"}>{statuses[data.status]??data.status}</StatusPill></div>
        {data.status==="BLOCKED" && <p className="text-sm">La validación está pendiente de una decisión de AUCO. Puedes revisar las capturas desde este expediente.</p>}
        {!data.attempts.length && <p className="text-sm">El cliente aún no ha realizado capturas.</p>}
        {data.attempts.map(attempt=><article key={attempt.number} className="space-y-3 rounded-lg border border-[var(--fp-border)] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="font-semibold">Intento {attempt.number}</h4><StatusPill tone={attempt.outcome==="SUCCESS"?"positive":"warning"}>{attempt.outcome==="SUCCESS"?"Exitoso":attempt.outcome==="FAILED"?"Con incidencias":"Resultado pendiente"}</StatusPill></div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm"><span>{attempt.date?new Date(attempt.date).toLocaleString("es-CO",{timeZone:"America/Bogota"}):"Fecha pendiente"}</span>{attempt.similarity!==null&&<span>Similitud: {attempt.similarity.toLocaleString("es-CO",{maximumFractionDigits:2})} %</span>}</div>
          {attempt.signalCodes.length>0&&<ul className="text-sm">{attempt.signalCodes.map((code,index)=><li key={`${code}-${index}`}>{alerts[code]??code}</li>)}</ul>}
          {attempt.errorCodes.length>0&&<p className="text-sm">Errores informados: {attempt.errorCodes.join(", ")}</p>}
          <div className="grid gap-3 sm:grid-cols-3">
            {roles.map(role=>{const image=attempt.images.find(capture=>capture.role===role), key=`${attempt.number}-${role}`;
              return <div key={role} className="space-y-2"><p className="text-sm font-medium">{headings[role]}</p>
                {image&&!failed.includes(key)?(
                  // These are authenticated same-origin image routes. Do not pass through the Next image optimizer.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={image.href} alt={`${headings[role]} · Intento ${attempt.number}`} referrerPolicy="no-referrer" className="h-44 w-full rounded-md border border-[var(--fp-border)] object-contain" onError={()=>setFailed(items=>items.includes(key)?items:[...items,key])}/>
                ):<p className="flex h-44 items-center justify-center rounded-md border border-[var(--fp-border)] p-2 text-center text-sm">{image?"Captura temporal no disponible. Actualiza la consulta.":"Sin captura en este intento"}</p>}
              </div>;
            })}
          </div>
        </article>)}
      </>}
    </div>}
  </section>;
}
