"use client";

import { useEffect, useRef, useState } from "react";
import ConfirmDialog from "@/app/_components/finser-confirm-dialog";
import { Button } from "@/app/_components/finser-ui";
import { SOLICITUD_WITHDRAWAL_LABELS, SOLICITUD_WITHDRAWAL_REASON_MAX } from "@/lib/solicitudes";

type Props = {
  draftId: number;
  disabled: boolean;
  onBusyChange: (busy: boolean) => void;
  onHoldChange: (draftId: number | null) => void;
  onWithdrawn: () => void;
};

const action = "DESISTIR_EXCEPCIONAL";
const uncertain = "No se confirmó el desistimiento. Consulta el registro antes de continuar. La consulta no repite el cierre.";

export default function AucoWithdrawal({ draftId, disabled, onBusyChange, onHoldChange, onWithdrawn }: Props) {
  const id = "D-" + draftId;
  const [preview, setPreview] = useState<{ id: string; paused: boolean } | null>(null);
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [phase, setPhase] = useState<"idle" | "checking" | "sending" | "uncertain" | "closed">("idle");
  const request = useRef<AbortController | null>(null);
  const ready = preview?.id === id && reason.trim().length > 0 && reason.length <= SOLICITUD_WITHDRAWAL_REASON_MAX;
  const busy = phase === "checking" || phase === "sending";

  useEffect(() => () => {
    onHoldChange(null);
    if (request.current) {
      request.current.abort();
      request.current = null;
      onBusyChange(false);
    }
  }, [draftId, onBusyChange, onHoldChange]);

  async function run(confirm: boolean) {
    if (disabled || request.current || busy || phase === "closed" ||
        (confirm && (!ready || phase !== "idle")) || (!confirm && preview)) return;
    const controller = new AbortController();
    request.current = controller;
    const checkingResult = phase === "uncertain";
    setPhase(confirm ? "sending" : "checking");
    onBusyChange(true);
    setMessage("");
    let closed = false;
    try {
      const response = await fetch(confirm ? "/api/solicitudes" : "/api/solicitudes?id=" + id + "&desistimientoAuco=1", {
        credentials: "same-origin", cache: "no-store", redirect: "error",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
        ...(confirm ? {
          method: "PATCH", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id, action, reason: reason.trim() }),
        } : {}),
      });
      const result = await response.json();
      if (controller.signal.aborted) return;
      setPreview(null);
      setReason("");
      if (response.ok && result?.ok === true && result.id === id &&
          (confirm ? result.estado === "CANCELADA" : result.status === "WITHDRAWN")) {
        closed = true;
        onHoldChange(null);
        setPhase("closed");
      } else if (!confirm && response.ok && result?.ok === true && result.id === id &&
          (result.status === "OPEN" || result.status === "PAUSED")) {
        setPhase("idle");
        onHoldChange(checkingResult && result.status === "OPEN" ? null : draftId);
        if (checkingResult) setMessage(result.status === "PAUSED"
          ? "La solicitud sigue pausada. Revisa el desistimiento antes de continuar."
          : "La solicitud sigue abierta. El registro aún no muestra un desistimiento autorizado.");
        else setPreview({ id, paused: result.status === "PAUSED" });
      } else if (!checkingResult && [400, 401, 403, 404, 409].includes(response.status)) {
        onHoldChange(null);
        setPhase("idle");
        setMessage(response.status === 401 || response.status === 403
          ? "Usa tu cuenta personal de analista o de Administración Central para revisar el desistimiento."
          : result?.code === "SOLICITUD_ENVIO_FIRMA_PENDIENTE"
            ? "Hay un envío de firma en curso. Consulta el estado de la solicitud cuando termine."
            : "La solicitud no está disponible para este cierre. Actualiza el expediente.");
      } else {
        throw new Error("WITHDRAWAL_UNCONFIRMED");
      }
    } catch {
      if (controller.signal.aborted) return;
      setPreview(null);
      setReason("");
      setPhase(confirm || checkingResult ? "uncertain" : "idle");
      if (confirm || checkingResult) onHoldChange(draftId);
      setMessage(confirm || checkingResult ? uncertain : "No se pudo consultar el desistimiento. Vuelve a consultar.");
    } finally {
      if (request.current === controller) {
        request.current = null;
        onBusyChange(false);
      }
    }
    if (closed) onWithdrawn();
  }

  if (phase === "closed") return <p role="status">El desistimiento de {id} quedó registrado en la auditoría.</p>;
  return <section aria-label="Desistimiento excepcional" className="space-y-2 border-t border-[var(--fp-border)] pt-4">
    <Button variant="secondary" disabled={disabled || busy || Boolean(preview)} onClick={() => void run(false)}>
      {phase === "checking" ? "Consultando…" : phase === "uncertain" ? "Consultar registro" : "Revisar desistimiento excepcional"}
    </Button>
    {message && <p role="alert" className="text-sm">{message}</p>}
    {preview?.id === id && <ConfirmDialog open danger title={SOLICITUD_WITHDRAWAL_LABELS[action]}
      description={`${preview.paused ? "El cliente solicitó detener la venta. " : ""}Se cerrará solo la solicitud ${id}. Se conservarán el historial y los consumos previos. El cierre en FINSER PAY no revoca los enlaces de AUCO. La auditoría registrará tu usuario, la fecha y hora, el motivo, el estado de AUCO y los indicios de consumo.`}
      confirmLabel="Confirmar desistimiento" confirmDisabled={disabled || !ready} busy={busy}
      onCancel={() => { if (!request.current) { onHoldChange(preview.paused ? draftId : null); setPreview(null); setReason(""); } }}
      onConfirm={() => void run(true)}>
      <label className="mb-4 block text-sm font-bold">
        Motivo del desistimiento
        <textarea className="fp-ui-input mt-1 min-h-20 w-full resize-y" required autoComplete="off"
          value={reason} maxLength={SOLICITUD_WITHDRAWAL_REASON_MAX} disabled={busy || disabled}
          onChange={event => setReason(event.target.value)} />
      </label>
    </ConfirmDialog>}
  </section>;
}
