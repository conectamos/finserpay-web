"use client";

import { useEffect, useState } from "react";
import { History, RefreshCw } from "lucide-react";
import { Badge, Button } from "@/app/_components/finser-ui";
import type { AucoHistoryResult } from "@/lib/auco/operations-history";
import styles from "./approval-operations.module.css";

type Props = { draftId: number; refreshKey: string };

const dateFormat = new Intl.DateTimeFormat("es-CO", {
  dateStyle: "medium", timeStyle: "medium", timeZone: "America/Bogota",
});

function validCounts(value: number) {
  return Number.isSafeInteger(value) && value >= 0;
}

function isHistory(data: AucoHistoryResult): boolean {
  return data && [data.faceLimit, data.faceReservations, data.signReservations, data.total].every(validCounts)
    && data.faceLimit > 0 && Array.isArray(data.events) && data.events.length === Math.min(60, data.total)
    && data.events.every(event => event && ["FINSER PAY", "AUCO"].includes(event.source)
      && typeof event.label === "string" && !/[0-9@/]/.test(event.label) && event.label.length <= 100
      && typeof event.at === "string" && Number.isFinite(Date.parse(event.at)));
}

function HistoryEntries({ draftId, reload }: { draftId: number; reload: () => void }) {
  const [result, setResult] = useState<AucoHistoryResult | null | undefined>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`/api/aprobaciones/centro/auco/${draftId}/historial`, {
          method: "GET", credentials: "same-origin", cache: "no-store", redirect: "error",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
        });
        const data = response.ok ? await response.json() : null;
        if (!controller.signal.aborted) setResult(isHistory(data) ? data : null);
      } catch {
        if (!controller.signal.aborted) setResult(null);
      }
    })();
    return () => controller.abort();
  }, [draftId]);

  if (result === undefined) return <p role="status">Consultando el historial…</p>;
  if (!result) return <div className="space-y-2">
    <p role="status">No se pudo consultar el historial de esta solicitud.</p>
    <Button variant="secondary" onClick={reload}>Reintentar consulta</Button>
  </div>;

  return <div className="space-y-3">
    <div className="flex flex-wrap items-center gap-2">
      <Badge tone={result.faceReservations >= result.faceLimit ? "warning" : "neutral"}>
        Reservas de validación facial · {result.faceReservations} de {result.faceLimit}
      </Badge>
      <Badge>Reservas de firma · {result.signReservations}</Badge>
      <Button variant="ghost" onClick={reload}><RefreshCw size={16} aria-hidden="true" />Actualizar historial</Button>
    </div>
    <p className={styles.muted}>Cada reserva registra una solicitud de envío. El cobro se confirma en AUCO.</p>
    {!result.total ? <p role="status">Aún no hay movimientos registrados.</p> : <>
      <p className={styles.muted}>Movimientos de FINSER PAY y avisos recibidos de AUCO para la validación y el folio vigentes. Hora de Bogotá.</p>
      {result.total > result.events.length && <p>Se muestran los últimos {result.events.length} de {result.total} movimientos.</p>}
      <div className={styles.timeline}>
        <ol aria-label="Movimientos de identidad y firma" tabIndex={0} className="max-h-80 overflow-y-auto">
          {result.events.map(({ at, label, source }, index) => <li key={`${at}-${index}`}>
            <span className={styles.timelineMark} aria-hidden="true" />
            <div>
              <strong>{label}</strong>
              <time dateTime={at}>{source} · {dateFormat.format(new Date(at))}</time>
            </div>
          </li>)}
        </ol>
      </div>
    </>}
  </div>;
}

function HistoryPanel({ draftId, refreshKey }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  return <details className="border-t border-[var(--fp-border)] pt-2" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary className="min-h-11 cursor-pointer py-3 font-semibold">
      <History className="mr-2 inline" size={17} aria-hidden="true" />Historial de identidad y firma
    </summary>
    {expanded && <HistoryEntries key={`${refreshKey}-${attempt}`} draftId={draftId} reload={() => setAttempt(value => value + 1)} />}
  </details>;
}

export default function AucoHistory(props: Props) {
  return <HistoryPanel key={props.draftId} {...props} />;
}
