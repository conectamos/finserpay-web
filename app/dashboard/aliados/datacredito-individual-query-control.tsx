"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import ConfirmDialog from "@/app/_components/finser-confirm-dialog";
import { Button, Input, StatusPill } from "@/app/_components/finser-ui";
import type { lookupPercentageAuthorization } from "@/lib/datacredito/percentage-authorization-storage";
import styles from "./datacredito-query-control.module.css";

type LookupResult = Awaited<ReturnType<typeof lookupPercentageAuthorization>>;
type Candidate = NonNullable<LookupResult["candidate"]>;
type Authorization = NonNullable<Candidate["authorization"]>;
type Operation = "buscar" | "autorizar";
type PendingAuthorization = {
  documentNumber: string;
  sourceSolicitudId: number;
  reason: string;
  mutationId: string;
};
type AuthorizationResponse = LookupResult & {
  ok?: boolean;
  error?: string;
  correlationId?: string;
};

const statusLabels: Record<Authorization["status"], string> = {
  AVAILABLE: "Autorización disponible",
  ASSIGNED: "Asignada a una solicitud",
  USED: "Autorización utilizada",
  EXPIRED: "Autorización vencida",
};
const timeFormat = new Intl.DateTimeFormat("es-CO", {
  dateStyle: "medium", timeStyle: "short", timeZone: "America/Bogota",
});
function formatTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "No disponible" : timeFormat.format(date);
}

function AuthorizationSummary({ grant }: { grant: Authorization }) {
  const tone = grant.status === "AVAILABLE" || grant.status === "ASSIGNED" ? "positive" : "neutral";
  const messages: Record<Authorization["status"], string> = {
    AVAILABLE: "El asesor puede crear una solicitud nueva y deberá obtener el consentimiento del titular.",
    ASSIGNED: "La autorización está vinculada a la solicitud indicada. Revisa su estado en el muro y continúa solo si sigue abierta.",
    USED: "La autorización ya se utilizó en una reserva de evaluación. La confirmación de DataCrédito se revisa en el historial.",
    EXPIRED: "El plazo de esta autorización terminó.",
  };
  return <div className={styles.individualSummary}>
    <div><StatusPill tone={tone}>{statusLabels[grant.status]}</StatusPill></div>
    <p>{messages[grant.status]}</p>
    <dl>
      <div><dt>Autorizada</dt><dd>{formatTime(grant.authorizedAt)}</dd></div>
      <div><dt>Vigencia de la autorización</dt><dd>{formatTime(grant.expiresAt)}</dd></div>
      {grant.targetSolicitudId !== null &&
        <div><dt>Solicitud vinculada</dt><dd>#{grant.targetSolicitudId}</dd></div>}
    </dl>
  </div>;
}

export default function DataCreditoIndividualQueryControl({
  allyId, name, busy,
}: { allyId: number; name: string; busy: boolean }) {
  const formId = useId();
  const endpoint = `/api/creditos/datacredito/admin/control-consultas/${allyId}/autorizaciones`;
  const [documentNumber, setDocumentNumber] = useState("");
  const [reason, setReason] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [result, setResult] = useState<LookupResult | null>(null);
  const [operation, setOperation] = useState<Operation | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [confirmation, setConfirmation] = useState<PendingAuthorization | null>(null);
  const activeRequest = useRef<AbortController | null>(null);
  const previousMutation = useRef<{ signature: string; mutationId: string } | null>(null);

  useEffect(() => () => {
    const request = activeRequest.current;
    activeRequest.current = null;
    request?.abort();
  }, []);

  const locked = busy || Boolean(operation) || Boolean(confirmation);
  const candidate = result?.candidate;
  const normalizedReason = reason.trim().replace(/\s+/g, " ");
  const validReason = normalizedReason.length >= 10 && normalizedReason.length <= 500;
  const validDocument = /^\d{5,13}$/.test(documentNumber);

  function changeDocument(value: string) {
    if (locked || activeRequest.current) return;
    setDocumentNumber(value);
    setResult(null);
    setReason("");
    setReviewed(false);
    setMessage("");
    setError("");
    previousMutation.current = null;
  }

  async function post(body: Record<string, unknown>, requestKind: Operation): Promise<LookupResult | null> {
    if (activeRequest.current) return null;
    const controller = new AbortController();
    activeRequest.current = controller;
    const timer = window.setTimeout(() => controller.abort(), 15_000);
    setOperation(requestKind);
    setError("");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        cache: "no-store",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const payload = (await response.json().catch(() => null)) as AuthorizationResponse | null;
      if (activeRequest.current !== controller) return null;
      if (response.status === 401 || response.status === 403) {
        setResult(null);
        setMessage("");
        setDocumentNumber("");
        setReason("");
        setReviewed(false);
        previousMutation.current = null;
      }
      if (!response.ok || payload?.ok !== true || typeof payload.candidate === "undefined") {
        const fallback = "No se pudo verificar la operación. Vuelve a intentarlo.";
        const notice = payload?.error || fallback;
        throw new Error(payload?.correlationId ? `${notice} Código de seguimiento: ${payload.correlationId}.` : notice);
      }
      return { candidate: payload.candidate };
    } catch (cause) {
      if (activeRequest.current !== controller) return null;
      setError(controller.signal.aborted
        ? requestKind === "autorizar"
          ? "No se recibió confirmación en 15 segundos. Revisa de nuevo o reintenta con los mismos datos."
          : "La búsqueda superó los 15 segundos. Intenta nuevamente."
        : cause instanceof TypeError
          ? "No fue posible conectar con el servicio. Intenta nuevamente."
          : cause instanceof Error ? cause.message : "No se pudo verificar la operación.");
      return null;
    } finally {
      window.clearTimeout(timer);
      if (activeRequest.current === controller) {
        activeRequest.current = null;
        setOperation(null);
      }
    }
  }

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || activeRequest.current || !validDocument) return;
    setResult(null);
    setMessage("");
    const response = await post({ action: "buscar", documentNumber }, "buscar");
    if (response) {
      if (candidate?.sourceSolicitudId !== response.candidate?.sourceSolicitudId) {
        setReason("");
        setReviewed(false);
      }
      setResult(response);
    }
  }

  function prepareAuthorization(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || activeRequest.current || !validDocument || !candidate ||
        candidate.authorization || !validReason || !reviewed) return;
    const pending = { documentNumber, sourceSolicitudId: candidate.sourceSolicitudId, reason: normalizedReason };
    const signature = JSON.stringify(pending);
    if (previousMutation.current?.signature !== signature) {
      previousMutation.current = { signature, mutationId: crypto.randomUUID() };
    }
    setReason(normalizedReason);
    setMessage("");
    setConfirmation({ ...pending, mutationId: previousMutation.current.mutationId });
  }

  async function authorize() {
    if (busy || activeRequest.current || !confirmation) return;
    const pending = confirmation;
    setMessage("");
    const response = await post({ action: "autorizar", ...pending, confirmed: true }, "autorizar");
    setConfirmation(null);
    if (!response) return;
    if (response.candidate?.sourceSolicitudId !== pending.sourceSolicitudId || !response.candidate.authorization) {
      setResult(null);
      setError("No se recibió una confirmación válida para la solicitud. Vuelve a buscar la cédula.");
      return;
    }
    setResult(response);
    setReason("");
    setReviewed(false);
    setMessage("Autorización individual registrada. Consulta el estado y la vigencia.");
  }

  return <section className={styles.individual} aria-labelledby={`${formId}-title`} aria-busy={Boolean(operation)}>
    <h4 id={`${formId}-title`}>Autorizar una consulta individual</h4>
    <p>Habilita una sola consulta para una cédula rechazada por el filtro porcentual de este aliado. Las demás solicitudes conservan el porcentaje vigente.</p>
    <form onSubmit={search}>
      <label htmlFor={`${formId}-document`}>Cédula exacta</label>
      <div className={styles.individualSearch}>
        <Input id={`${formId}-document`} type="search" inputMode="numeric" autoComplete="off" maxLength={13}
          placeholder="Número de cédula" aria-describedby={`${formId}-document-help`}
          disabled={locked} value={documentNumber} onChange={event => changeDocument(event.target.value.replace(/\D/g, "").slice(0, 13))} />
        <Button type="submit" variant="secondary" disabled={locked || !validDocument}>
          {operation === "buscar" ? "Buscando…" : "Buscar rechazo"}
        </Button>
      </div>
      <small id={`${formId}-document-help`}>Ingresa de 5 a 13 dígitos para buscar en el registro interno del aliado.</small>
    </form>
    {operation === "buscar" && <p role="status">Buscando el rechazo vigente…</p>}
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    {result && !candidate && <p role="status">No se encontró un rechazo porcentual elegible para esta cédula en el aliado.</p>}
    {candidate && <>
      <div className={styles.individualSummary}>
        <div><StatusPill tone="warning">Rechazo por filtro porcentual</StatusPill></div>
        <dl>
          <div><dt>Solicitud rechazada</dt><dd>#{candidate.sourceSolicitudId}</dd></div>
          <div><dt>Fecha del rechazo</dt><dd>{formatTime(candidate.decidedAt)}</dd></div>
          <div><dt>Porcentaje en esa solicitud</dt><dd>{candidate.queryPercentage} %</dd></div>
          <div><dt>Vigencia del rechazo</dt><dd>{formatTime(candidate.expiresAt)}</dd></div>
        </dl>
        <small>Fecha y hora de Bogotá. El resultado del rechazo original se conserva.</small>
      </div>
      {candidate.authorization ? <AuthorizationSummary grant={candidate.authorization} /> :
        <form onSubmit={prepareAuthorization}>
          <label htmlFor={`${formId}-reason`}>Motivo de la autorización</label>
          <textarea id={`${formId}-reason`} className="fp-ui-input" value={reason}
            minLength={10} maxLength={500} rows={3} required disabled={locked}
            aria-describedby={`${formId}-reason-help`}
            onChange={event => { setReason(event.target.value); setError(""); }} />
          <small id={`${formId}-reason-help`}>Entre 10 y 500 caracteres. Se registran el motivo y el usuario responsable.</small>
          <label className={styles.individualAcknowledgement}>
            <input type="checkbox" checked={reviewed} disabled={locked}
              onChange={event => setReviewed(event.target.checked)} />
            <span>Confirmo que revisé la cédula y el rechazo. El asesor deberá obtener un consentimiento nuevo del titular para consultar y podrá generar un consumo del cupo normal.</span>
          </label>
          <Button type="submit" disabled={locked || !validReason || !reviewed}>
            Revisar autorización
          </Button>
        </form>}
    </>}
    <ConfirmDialog open={!!confirmation} busy={operation === "autorizar"} confirmDisabled={busy}
      title="Autorizar una consulta individual"
      description={confirmation
        ? `${name} · Cédula terminada en ${confirmation.documentNumber.slice(-4)}. La solicitud #${confirmation.sourceSolicitudId} conserva su rechazo. Se habilitará una sola consulta en una solicitud nueva para este aliado. El asesor deberá obtener el consentimiento del titular y el envío podrá generar consumo del cupo normal. La venta seguirá su evaluación crediticia habitual.`
        : ""}
      confirmLabel="Autorizar una consulta"
      onCancel={() => setConfirmation(null)}
      onConfirm={() => void authorize()}>
      {confirmation && <p className={styles.individualReason}><strong>Motivo</strong> {confirmation.reason}</p>}
    </ConfirmDialog>
  </section>;
}
