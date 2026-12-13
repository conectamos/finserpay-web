"use client";

import { ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import ConfirmDialog from "@/app/_components/finser-confirm-dialog";
import { Button, Card, Input, StatusPill } from "@/app/_components/finser-ui";
import { COLOMBIA_TIME_ZONE, colombiaDateKey, parseColombiaDate } from "@/lib/colombia-date";
import { CREDIT_WARRANTY_ALERT_DAYS, CREDIT_WARRANTY_NOTE_MAX_LENGTH, type WarrantyCase } from "@/lib/credit-warranty";

type WarrantyState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; item: WarrantyCase | null };

const dateFormat = new Intl.DateTimeFormat("es-CO", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: COLOMBIA_TIME_ZONE,
});

function formatWarrantyDate(date: string) {
  return dateFormat.format(parseColombiaDate(date));
}

export default function ClientWarrantyPanel({ creditId, canOpen }: { creditId: number; canOpen: boolean }) {
  const endpoint = `/api/creditos/${creditId}/garantia`;
  const [state, setState] = useState<WarrantyState>({ status: "loading" });
  const [loadVersion, setLoadVersion] = useState(0);
  const [formOpen, setFormOpen] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [receivedOn, setReceivedOn] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [saveError, setSaveError] = useState("");
  const savingRef = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    async function loadWarranty() {
      try {
        const response = await fetch(endpoint, { cache: "no-store", signal: controller.signal });
        const payload = await response.json().catch(() => null) as { case?: WarrantyCase | null; error?: string } | null;
        if (!response.ok || !payload || payload.case === undefined) {
          throw new Error(payload?.error || "No pudimos consultar la garantía.");
        }
        if (!controller.signal.aborted) setState({ status: "ready", item: payload.case });
      } catch (failure) {
        if (controller.signal.aborted) return;
        setState({ status: "error", message: failure instanceof Error ? failure.message : "No pudimos consultar la garantía." });
      }
    }
    void loadWarranty();
    return () => controller.abort();
  }, [endpoint, loadVersion]);

  function reload() {
    setState({ status: "loading" });
    setSaveError("");
    setMessage("");
    setLoadVersion((version) => version + 1);
  }

  function startForm() {
    setReceivedOn(colombiaDateKey(new Date()));
    setNote("");
    setSaveError("");
    setMessage("");
    setFormOpen(true);
  }

  async function save(change: { action: "open"; receivedOn: string; note: string } | { action: "close"; caseId: string }) {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError("");
    setMessage("");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(change),
      });
      const payload = await response.json().catch(() => null) as { case?: WarrantyCase; error?: string } | null;
      if (!response.ok || !payload?.case) {
        throw new Error(payload?.error || "No pudimos guardar el cambio de garantía.");
      }
      setState({ status: "ready", item: payload.case });
      setFormOpen(false);
      setMessage(change.action === "open" ? "Garantía registrada." : "Garantía cerrada.");
    } catch (failure) {
      setSaveError(failure instanceof Error ? failure.message : "No pudimos guardar el cambio de garantía.");
    } finally {
      setConfirmClose(false);
      savingRef.current = false;
      setSaving(false);
    }
  }

  function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (canOpen && receivedOn) void save({ action: "open", receivedOn, note: note.trim() });
  }

  const item = state.status === "ready" ? state.item : null;
  const active = item !== null && !item.closedAt;
  const thresholdReached = active && item.daysOpen >= CREDIT_WARRANTY_ALERT_DAYS;
  const showForm = formOpen && state.status === "ready" && canOpen && !active;

  return (
    <section aria-labelledby="garantia-titulo">
      <Card className="p-4 sm:p-5">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-[var(--fp-muted)]" aria-hidden="true" />
            <h4 id="garantia-titulo" className="text-lg font-extrabold text-[var(--fp-graphite)]">Garantía del equipo</h4>
            {active && <StatusPill tone="warning">En garantía</StatusPill>}
            {item?.closedAt && <StatusPill>Última garantía cerrada</StatusPill>}
          </div>
          {active && <Button variant="secondary" disabled={saving} onClick={() => setConfirmClose(true)}>Cerrar garantía</Button>}
          {state.status === "ready" && canOpen && !active && !showForm && (
            <Button variant="secondary" onClick={startForm}>Registrar garantía</Button>
          )}
        </header>

        {state.status === "loading" && <p role="status" className="mt-3 text-sm text-[var(--fp-muted)]">Consultando garantía…</p>}
        {state.status === "error" && (
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <p role="alert" className="text-sm text-[var(--fp-danger)]">{state.message}</p>
            <Button variant="ghost" onClick={reload}>Reintentar</Button>
          </div>
        )}
        {state.status === "ready" && !item && !showForm && (
          <p className="mt-2 text-sm text-[var(--fp-muted)]">{canOpen ? "Sin garantía registrada." : "El crédito anulado no admite nuevos registros de garantía."}</p>
        )}
        {item && (
          <div className="mt-3 border-t border-[var(--fp-border)] pt-3">
            <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <dt className="text-[var(--fp-muted)]">Ingreso a garantía</dt>
                <dd className="mt-1 font-semibold">{formatWarrantyDate(item.receivedOn)}</dd>
              </div>
              <div>
                <dt className="text-[var(--fp-muted)]">Días en garantía</dt>
                <dd className="mt-1 font-semibold tabular-nums">{item.daysOpen}</dd>
              </div>
              {item.closedAt && (
                <div>
                  <dt className="text-[var(--fp-muted)]">Cierre</dt>
                  <dd className="mt-1 font-semibold">{formatWarrantyDate(item.closedAt)}</dd>
                </div>
              )}
              {(item.device || item.imei) && (
                <div>
                  <dt className="text-[var(--fp-muted)]">Equipo recibido</dt>
                  {item.device && <dd className="mt-1 break-words font-semibold">{item.device}</dd>}
                  {item.imei && <dd className="mt-1 break-words">IMEI {item.imei}</dd>}
                </div>
              )}
            </dl>
            {item.note && <p className="mt-3 whitespace-pre-wrap break-words text-sm"><span className="text-[var(--fp-muted)]">Referencia o nota</span><br />{item.note}</p>}
            {thresholdReached && <p className="mt-3 text-sm font-semibold text-[var(--fp-amber)]">Cumplió {CREDIT_WARRANTY_ALERT_DAYS} días en garantía y sigue en proceso.</p>}
          </div>
        )}

        {showForm && (
          <form onSubmit={register} className="mt-4 border-t border-[var(--fp-border)] pt-4">
            <div className="grid gap-3 sm:grid-cols-[minmax(180px,220px)_minmax(0,1fr)]">
              <label className="block min-w-0 text-sm font-semibold">
                Fecha de ingreso a garantía
                <Input className="mt-1" type="date" value={receivedOn} max={colombiaDateKey(new Date())} required disabled={saving} onChange={(event) => setReceivedOn(event.target.value)} />
              </label>
              <label className="block min-w-0 text-sm font-semibold">
                Referencia o nota <span className="font-normal text-[var(--fp-muted)]">(opcional)</span>
                <Input className="mt-1" type="text" value={note} maxLength={CREDIT_WARRANTY_NOTE_MAX_LENGTH} disabled={saving} onChange={(event) => setNote(event.target.value)} />
              </label>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button type="submit" disabled={saving || !receivedOn}>{saving ? "Guardando…" : "Guardar garantía"}</Button>
              <Button variant="ghost" disabled={saving} onClick={() => { setFormOpen(false); setSaveError(""); }}>Cancelar</Button>
            </div>
          </form>
        )}
        {saveError && (
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <p role="alert" className="text-sm text-[var(--fp-danger)]">{saveError}</p>
            <Button variant="ghost" onClick={reload}>Actualizar estado</Button>
          </div>
        )}
        {message && <p role="status" className="mt-3 text-sm text-[var(--fp-muted)]">{message}</p>}
      </Card>

      {active && (
        <ConfirmDialog
          open={confirmClose}
          title="Cerrar garantía"
          description="El caso dejará de aparecer en las garantías activas de Cartera y en los avisos pendientes."
          confirmLabel="Cerrar garantía"
          busy={saving}
          onCancel={() => setConfirmClose(false)}
          onConfirm={() => void save({ action: "close", caseId: item.id })}
        />
      )}
    </section>
  );
}
