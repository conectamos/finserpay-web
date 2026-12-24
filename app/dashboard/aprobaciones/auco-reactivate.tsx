"use client";

import { useEffect, useRef, useState } from "react";
import ConfirmDialog from "@/app/_components/finser-confirm-dialog";
import { Button, Input } from "@/app/_components/finser-ui";

type Preview = { proof:string; outcome:"EXPIRED"|"REJECTED"; suffix:string };
type Props = {
  draftId:number;
  disabled:boolean;
  onBusyChange:(active:boolean)=>void;
  onUpdated:(signal:AbortSignal,message:string)=>Promise<void>;
};

export default function AucoReactivate({draftId,disabled,onBusyChange,onUpdated}:Props) {
  const [preview,setPreview] = useState<Preview|null>(null);
  const [reason,setReason] = useState("");
  const [suffix,setSuffix] = useState("");
  const [confirmed,setConfirmed] = useState(false);
  const [running,setRunning] = useState(false);
  const [message,setMessage] = useState("");
  const controller = useRef<AbortController|null>(null);
  useEffect(()=>()=> {
    if (controller.current) {
      controller.current.abort();
      controller.current=null;
      onBusyChange(false);
    }
  },[onBusyChange]);
  const ready = preview && suffix===preview.suffix && confirmed && reason.trim().length>=8;
  const path = "/api/aprobaciones/centro/auco/"+draftId+"/reactivar-folio";
  async function checkOrSend() {
    if (controller.current || disabled || (preview && !ready)) return;
    const request = new AbortController();
    controller.current=request;
    onBusyChange(true);
    setRunning(true);
    setMessage("");
    try {
      const response=await fetch(path,{
        credentials:"same-origin",cache:"no-store",redirect:"error",
        signal:AbortSignal.any([request.signal,AbortSignal.timeout(100_000)]),
        ...(preview?{method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({proof:preview.proof,suffix,reason,confirm:true,sameCustomer:confirmed})}:{}),
      });
      const result=await response.json();
      if (request.signal.aborted) return;
      if (!response.ok) {
        setPreview(null);
        setMessage(result.error ?? "No se confirmó la operación. Consulta el mismo folio en AUCO.");
      } else if (preview) {
        setPreview(null);
        setMessage(result.message);
        await onUpdated(request.signal,result.message);
      } else if (result.available) {
        setSuffix("");
        setReason("");
        setConfirmed(false);
        setPreview(result);
      } else setMessage(result.reason);
    } catch {
      if (!request.signal.aborted) {
        setPreview(null);
        setMessage(preview ? "No se pudo confirmar el envío. Consulta el mismo folio en AUCO antes de continuar."
          : "No se pudo consultar la reactivación. Verifica el estado del folio en AUCO.");
      }
    } finally {
      if (controller.current===request) {
        controller.current=null;
        setRunning(false);
        onBusyChange(false);
      }
    }
  }
  return <div className="mt-3">
    <Button variant="secondary" disabled={disabled || running} onClick={()=>void checkOrSend()}>
      {running && !preview ? "Consultando AUCO…" : "Consultar reactivación del folio"}
    </Button>
    {message && <p role="status" className="mt-2">{message}</p>}
    {preview && <ConfirmDialog open title="Reactivar el mismo folio"
      description={`El folio ${preview.outcome==="EXPIRED"?"venció":"fue rechazado"}. AUCO volverá a notificar al WhatsApp terminado en ${preview.suffix}. La entrega seguirá pendiente hasta verificar la firma y el PDF.`}
      confirmLabel="Reactivar y notificar" confirmDisabled={disabled || !ready} busy={running}
      onCancel={()=>setPreview(null)} onConfirm={()=>void checkOrSend()}>
      <div className="space-y-3">
        <label className="block">Últimos cuatro dígitos del WhatsApp confirmado
          <Input value={suffix} disabled={running} inputMode="numeric" autoComplete="off" maxLength={4}
            onChange={e=>setSuffix(e.target.value.replace(/\D/g,"").slice(0,4))} />
        </label>
        <label className="block">Motivo de la reactivación (mínimo 8 caracteres)
          <Input value={reason} disabled={running} maxLength={500} onChange={e=>setReason(e.target.value)} />
        </label>
        <label className="flex items-start gap-2">
          <input type="checkbox" checked={confirmed} disabled={running} onChange={e=>setConfirmed(e.target.checked)} />
          <span>Verifiqué la identidad del cliente y confirmó que desea firmar este mismo folio en ese WhatsApp.
            {preview.outcome==="REJECTED" && " El cliente indicó que lo rechazó por error."}</span>
        </label>
      </div>
    </ConfirmDialog>}
  </div>;
}
