"use client";

import { useEffect, useRef, useState } from "react";
import { Download, RefreshCw, Send } from "lucide-react";
import { Button, Card, StatusPill } from "@/app/_components/finser-ui";

const states = {
  READY: "Firma vigente",
  FACE_RESERVED: "Preparando validación",
  FACE_PENDING: "Validación facial pendiente",
  FACE_APPROVED: "Identidad aprobada",
  SIGN_RESERVED: "Preparando firma",
  SIGN_PENDING: "Nueva firma pendiente",
  SIGNED: "Nueva firma verificada",
  REVIEW: "Requiere revisión",
  BLOCKED: "Proceso bloqueado",
};

type Status = {
  available: true;
  state: keyof typeof states;
  suffix: string;
  mode: "face";
  proof: string;
  canSend: boolean;
  canRefresh: boolean;
  previous?: boolean;
  reason?: string;
};
type Result = Status | { available: false };
type Action = { action: "send"; proof: string; reason: string; confirmed: true } | { action: "refresh"; proof: string };
type Props = {
  creditId: number;
  clientName: string;
  disabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onUpdated?: () => Promise<void>;
};

function message(value: unknown) {
  return typeof value === "string" && value.length <= 500 && !/(?:\d[\s.-]*){5}|[a-z0-9_-]{32}|https?:|@/i.test(value)
    ? value.trim() : "";
}

async function readStatus(url: string, signal: AbortSignal, action?: Action): Promise<Result> {
  const response = await fetch(url, {
    cache: "no-store", redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(action ? 90000 : 15000)]),
    ...(action ? {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action),
    } : {}),
  });
  const data = await response.json();
  if (!response.ok) throw new AucoResponseError(message(data?.error));
  if (data?.available === false && !action) return { available: false };
  if (data?.available !== true || typeof data.state !== "string" || !Object.hasOwn(states, data.state) ||
      data.mode !== "face" || typeof data.canSend !== "boolean" || typeof data.canRefresh !== "boolean" ||
      (data.canSend && (!["READY", "SIGNED"].includes(data.state) || typeof data.suffix !== "string" || !/^\d{4}$/.test(data.suffix))) ||
      ((data.canSend || data.canRefresh) && (typeof data.proof !== "string" || !/^[a-f0-9]{64}$/.test(data.proof)))) {
    throw new Error("INVALID_RESPONSE");
  }
  return {
    available: true, state: data.state, mode: data.mode, canRefresh: data.canRefresh, canSend: data.canSend,
    previous: data.previous === true, reason: message(data.reason), proof: data.proof,
    suffix: typeof data.suffix === "string" && /^\d{4}$/.test(data.suffix) ? data.suffix : "",
  };
}

class AucoResponseError extends Error {}

// One instance per credit. Never transfer an open confirmation or a response to another case.
export default function AucoCreditReissue(props: Props) {
  if (!Number.isSafeInteger(props.creditId) || props.creditId <= 0) return null;
  return <CreditForm key={props.creditId} {...props} />;
}

function CreditForm({ creditId, clientName, disabled = false, onBusyChange, onUpdated }: Props) {
  const url = `/api/aprobaciones/centro/auco/credito/${creditId}`;
  const [status, setStatus] = useState<Result | null>(null);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [editing, setEditing] = useState(false);
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState<"send" | "refresh" | null>(null);
  const active = useRef<AbortController | null>(null);
  const submitting = useRef(false);
  const [lastSent, setLastSent] = useState("");
  const normalizedReason = reason.trim().replace(/\s+/g, " ");
  const validReason = normalizedReason.length >= 5 && reason.length <= 500;
  const working = editing || Boolean(pending);

  useEffect(() => {
    const request = new AbortController();
    active.current = request;
    void readStatus(url, request.signal).then(result => {
      if (!request.signal.aborted) setStatus(result);
    }).catch(cause => {
      if (!request.signal.aborted) setError(cause instanceof AucoResponseError && cause.message || "No se pudo consultar la firma de AUCO.");
    });
    return () => request.abort();
  }, [url, reload]);

  useEffect(() => {
    if (!working) return;
    onBusyChange?.(true);
    return () => onBusyChange?.(false);
  }, [working, onBusyChange]);

  function clear() {
    setReason("");
    setConfirmed(false);
    setEditing(false);
  }

  async function run(action: "send" | "refresh") {
    const request = active.current;
    if (disabled || !request || request.signal.aborted || submitting.current || !status?.available) return;
    if (action === "send" ? !editing || !validReason || !confirmed || !status.canSend || status.proof === lastSent
      : editing || !status.canRefresh) return;
    submitting.current = true;
    if (action === "send") setLastSent(status.proof);
    setPending(action);
    setError("");
    clear();
    try {
      const next = await readStatus(url, request.signal, action === "send"
        ? { action, proof: status.proof, reason: normalizedReason, confirmed: true }
        : { action, proof: status.proof });
      if (!request.signal.aborted) setStatus(next);
    } catch (cause) {
      if (request.signal.aborted) return;
      setStatus(null);
      setError(cause instanceof AucoResponseError && cause.message || (action === "send"
        ? "Se perdió la confirmación del envío. No lo repitas. Consulta el estado antes de continuar."
        : "No se pudo comprobar el estado de la firma. Consulta de nuevo antes de continuar."));
    } finally {
      // The provider may have received the request even if its response was lost.
      if (!request.signal.aborted) {
        try { await onUpdated?.(); }
        catch { if (!request.signal.aborted) setError("Actualiza el expediente para verificar el estado de la firma."); }
        if (!request.signal.aborted) setPending(null);
      }
      submitting.current = false;
    }
  }

  const info = status?.available ? status : null;
  const blocked = info?.state === "BLOCKED" || info?.state === "REVIEW";
  return <Card role="region" aria-label="Nueva firma en AUCO" className="my-4 min-w-0 space-y-3 p-4 text-sm sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-base font-semibold">Firma del folio en AUCO</h3>
        {info && <StatusPill tone={info.state === "SIGNED" ? "positive" : blocked ? "danger" : info.state === "READY" ? "neutral" : "warning"}>{states[info.state]}</StatusPill>}
      </div>
      {!working && info && <div className="flex flex-wrap gap-2">
        {info.canRefresh && <Button variant="secondary" disabled={disabled} onClick={() => void run("refresh")}><RefreshCw size={16} aria-hidden="true" />Actualizar estado</Button>}
        {info.canSend && <Button disabled={disabled || info.proof === lastSent} onClick={() => setEditing(true)}><Send size={16} aria-hidden="true" />Enviar firma</Button>}
      </div>}
    </div>
    {pending ? <p role="status">{pending === "send" ? "Solicitando el envío por WhatsApp…" : "Consultando la firma en AUCO…"}</p>
      : !status && !error ? <p role="status">Consultando el folio…</p> : null}
    {error && <div className="flex flex-wrap items-center gap-3">
      <p role="alert" className="text-[var(--fp-danger)]">{error}</p>
      {!status && !pending && <Button variant="secondary" disabled={disabled} onClick={() => { setError(""); setReload(reload + 1); }}>Consultar estado</Button>}
    </div>}
    {status?.available === false && <p role="status">La nueva firma de AUCO no está disponible para este crédito.</p>}
    {info?.suffix && <p>WhatsApp verificado terminado en <strong>{info.suffix}</strong></p>}
    {info?.reason && !editing && <p role="status" className="break-words text-[var(--fp-muted)]">{info.reason}</p>}
    {info?.canSend && info.proof === lastSent && !pending &&
      <p role="status">El estado sigue sin cambios. Verifica el envío en AUCO antes de solicitar otra firma.</p>}
    {info?.previous && <a className="fp-ui-button is-secondary" download href={`${url}?original=1`}><Download size={16} aria-hidden="true" />Descargar folio inicial</a>}
    {editing && info?.canSend && <form className="max-w-2xl space-y-3" onSubmit={event => { event.preventDefault(); void run("send"); }}>
      <p>AUCO solicitará una nueva validación facial y, si la aprueba, enviará el folio al mismo chat para firmar. Solo el cliente debe ingresar su código en AUCO.</p>
      <p>Se conservarán ambas versiones del folio sin cambiar la venta ni sus condiciones.</p>
      <p className="rounded-[var(--fp-radius-sm)] bg-[var(--fp-amber-soft)] p-3">El envío puede consumir nuevos procesos. La liquidación quedará bloqueada hasta que se verifique la firma y se dé un nuevo OK. Si solo cambia la firma, se conservará la grabación válida de la llamada. No tendrás que volver a llamar al cliente.</p>
      <label className="block font-semibold">Motivo de la nueva firma
        <textarea className="fp-ui-input mt-1 block min-h-24 w-full p-3 text-base" required rows={3} minLength={5} maxLength={500}
          placeholder="Describe qué debe corregir el cliente" disabled={disabled} value={reason}
          onChange={event => { setReason(event.currentTarget.value); setConfirmed(false); }} />
        <span className="font-normal text-[var(--fp-muted)]">Entre 5 y 500 caracteres. No incluyas códigos ni datos personales.</span>
      </label>
      <label className="flex min-h-11 items-start gap-2">
        <input className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--fp-graphite)]" type="checkbox" required disabled={disabled || !validReason}
          checked={confirmed} onChange={event => setConfirmed(event.currentTarget.checked)} />
        <span>Confirmo que el WhatsApp terminado en <strong>{info.suffix}</strong> pertenece a <strong className="break-words">{clientName}</strong> y que el cliente autorizó el contacto por WhatsApp, la validación facial y la nueva firma.</span>
      </label>
      <div className="flex flex-wrap gap-3">
        <Button type="submit" disabled={disabled || !validReason || !confirmed}>Confirmar y enviar por WhatsApp</Button>
        <Button variant="secondary" onClick={clear}>Cancelar</Button>
      </div>
    </form>}
  </Card>;
}
