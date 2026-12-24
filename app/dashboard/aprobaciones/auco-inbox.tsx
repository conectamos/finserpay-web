"use client";

import Link from "next/link";
import { ArrowRight, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, Card, EmptyState, LoadingState, Select, StatusPill } from "@/app/_components/finser-ui";
import type { AucoInboxFilter, AucoInboxPage } from "@/lib/auco/operations-inbox";

const labels: Record<AucoInboxFilter, string> = {
  attention: "Todas por atender",
  withdrawal: "Pausa por desistimiento",
  alert: "Alerta de AUCO",
  dispatch: "Envío por confirmar",
  sync: "Sincronizar identidad",
  capture: "Revisar captura",
  review: "Revisar expediente",
  signature: "Revisar folio",
  verify: "Verificar firma y PDF",
  waiting_face: "En espera de validación",
  waiting_signature: "En espera de firma",
};
const filters = Object.keys(labels) as AucoInboxFilter[];
const localTime = new Intl.DateTimeFormat("es-CO", {
  timeZone: "America/Bogota", day: "numeric", month: "short", hour: "numeric", minute: "2-digit",
});
type Query = { filter: AucoInboxFilter; page: number };

function validPage(data: AucoInboxPage, query: Query) {
  return data?.filter === query.filter && data.page === query.page && Number.isSafeInteger(data.pages) && data.pages >= 0 &&
    filters.every(key => Number.isSafeInteger(data.counts?.[key]) && data.counts[key] >= 0) &&
    Array.isArray(data.items) && data.items.every(item => Number.isSafeInteger(item.draftId) && item.draftId > 0 &&
      Object.hasOwn(labels, item.category) && Number.isFinite(Date.parse(item.updatedAt)));
}

export default function AucoInbox() {
  const [query, setQuery] = useState<Query>({ filter: "attention", page: 1 });
  const [response, setResponse] = useState<{ query: Query; data: AucoInboxPage | null } | null>(null);
  const loaded = response?.query === query;
  const data = loaded ? response.data : null;
  useEffect(() => {
    const controller = new AbortController();
    const url = `/api/aprobaciones/centro/auco/incidencias?filter=${query.filter}&page=${query.page}`;
    void (async () => {
      let result: AucoInboxPage | null = null;
      try {
        const request = await fetch(url, {
          cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]),
        });
        if (request.ok) {
          const page = await request.json();
          if (validPage(page, query)) result = page;
        }
      } catch { /* Never display backend errors or a stale page. */ }
      if (!controller.signal.aborted) setResponse({ query, data: result });
    })();
    return () => controller.abort();
  }, [query]);

  return <Card className="p-4 sm:p-6" aria-label="Incidencias de AUCO">
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div>
        <h2 className="text-xl font-bold">Incidencias de AUCO</h2>
        <p className="mt-1 text-sm text-[var(--fp-muted)]">Solicitudes abiertas, primero las de mayor espera. Abrir la ficha no reenvía el proceso.</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="min-w-0 grow">
          <span className="sr-only">Filtrar solicitudes de AUCO</span>
          <Select value={query.filter} onChange={event => setQuery({ filter: event.target.value as AucoInboxFilter, page: 1 })}>
            {filters.map(key => <option key={key} value={key}>{labels[key]}{data ? ` (${data.counts[key]})` : ""}</option>)}
          </Select>
        </label>
        <Button variant="secondary" disabled={!loaded} onClick={() => setQuery({ ...query, page: 1 })}>
          <RefreshCw size={16} aria-hidden="true" />Actualizar
        </Button>
      </div>
    </div>
    {!loaded ? <LoadingState label="Consultando solicitudes de AUCO…" /> :
      !data ? <p role="alert" className="mt-4 text-[var(--fp-danger)]">No se pudo consultar la bandeja. Vuelve a actualizar o busca la solicitud.</p> :
        <>
          <p role="status" className="my-4 text-sm text-[var(--fp-muted)]">
            {data.counts.attention} por atender · {data.counts.waiting_face} en espera de validación · {data.counts.waiting_signature} en espera de firma
          </p>
          {!data.items.length ? <EmptyState title={query.page > 1 ? "La bandeja cambió. Actualiza para volver al inicio." : "No hay solicitudes con este filtro."}
            description={query.filter === "attention" ? "Puedes consultar los procesos en espera de validación o de firma desde el filtro." : undefined} /> :
            <ul className="divide-y divide-[var(--fp-border)] border-y border-[var(--fp-border)]">
              {data.items.map(item => <li key={item.draftId}>
                <Link prefetch={false} href={`/dashboard/aprobaciones/firma-seguro?caso=D-${item.draftId}`}
                  className="flex min-h-12 flex-wrap items-center gap-x-4 gap-y-2 px-2 py-3 text-sm hover:bg-[var(--fp-bg)] focus-visible:outline-2">
                  <strong>SOL-{String(item.draftId).padStart(6, "0")}</strong>
                  <StatusPill tone={item.category === "alert" ? "danger" : item.category.startsWith("waiting_") ? "neutral" : "warning"}>
                    {labels[item.category]}
                  </StatusPill>
                  <time dateTime={item.updatedAt} className="text-[var(--fp-muted)] sm:ml-auto">
                    Último cambio {localTime.format(new Date(item.updatedAt))}
                  </time>
                  <span className="ml-auto flex items-center gap-2 font-bold sm:ml-0">Abrir<ArrowRight size={16} aria-hidden="true" /></span>
                </Link>
              </li>)}
            </ul>}
          {data.pages > 1 && query.page <= data.pages && <div className="mt-4 flex flex-wrap items-center justify-end gap-3 text-sm">
            <Button variant="secondary" disabled={query.page === 1} onClick={() => setQuery({ ...query, page: query.page - 1 })}>Anterior</Button>
            Página {query.page} de {data.pages}
            <Button variant="secondary" disabled={query.page >= data.pages} onClick={() => setQuery({ ...query, page: query.page + 1 })}>Siguiente</Button>
          </div>}
        </>}
  </Card>;
}
