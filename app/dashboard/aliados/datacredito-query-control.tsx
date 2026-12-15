"use client";

import { useEffect, useRef, useState } from "react";
import ConfirmDialog from "@/app/_components/finser-confirm-dialog";
import { Button, Input, StatusPill } from "@/app/_components/finser-ui";
import type { ControlSettings } from "@/lib/datacredito/percentage-control";
import type { percentageReport } from "@/lib/datacredito/percentage-control-report";
import styles from "./datacredito-query-control.module.css";

type Stats = Awaited<ReturnType<typeof percentageReport>>;
type State = { settings: ControlSettings; stats: Stats; paused: boolean };
type Draft = Pick<ControlSettings, "enabled" | "queryPercentage" | "unitPriceCop">;
const counts = [
  ["received","Recibidas"], ["eligible","Elegibles"], ["sent","Enviadas a DataCrédito"],
  ["confirmed","Consultas confirmadas"], ["excluded","Rechazadas sin consulta"],
  ["rejected","Rechazadas por evaluación"], ["approved","Aprobadas"], ["reused","Reutilizadas"],
  ["pending","Pendientes"], ["technical","Sin evaluación"], ["uncertain","Envíos inciertos"],
] as const;
const cop = new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 2 });
const percent = (n: number | null) => n === null ? "—" : n.toLocaleString("es-CO") + " %";
function currentMonth() {
  const to = new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Bogota" }).format(new Date());
  return { from: to.slice(0, 8) + "01", to };
}

export default function QueryControl({ allyId, name, busy }: { allyId: number; name: string; busy: boolean }) {
  const url = "/api/creditos/datacredito/admin/control-consultas/" + allyId;
  const [data, setData] = useState<State | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [reason, setReason] = useState("");
  const [range, setRange] = useState(currentMonth);
  const [filter, setFilter] = useState(range);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [confirmation, setConfirmation] = useState<(Draft & { reason: string; mutationId: string }) | null>(null);
  const writing = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      setLoading(true);
      setError("");
      try {
        const response = await fetch(url + "?" + new URLSearchParams(filter), {
          signal: controller.signal, cache: "no-store",
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error);
        if (!controller.signal.aborted) {
          setData(result);
          setDraft(result.settings);
          setReason("");
        }
      } catch (cause) {
        if (!controller.signal.aborted) {
          setData(null);
          setError(cause instanceof Error ? cause.message : "No se pudo obtener la configuración.");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void load();
    return () => controller.abort();
  }, [url, filter, refresh]);

  const settings = data?.settings;
  const disabled = busy || saving || loading;
  const changed = draft && settings && (draft.enabled !== settings.enabled ||
    draft.queryPercentage !== settings.queryPercentage || draft.unitPriceCop !== settings.unitPriceCop);
  const zero = confirmation?.enabled && confirmation.queryPercentage === 0;
  const active = settings?.enabled && !data?.paused;
  const save = async () => {
    if (writing.current || !confirmation || !settings) return;
    writing.current = true;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch(url, { method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...confirmation, expectedVersion: settings.version, confirmZero: Boolean(zero) }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setMessage("Configuración guardada para las nuevas solicitudes.");
      setRefresh(n => n + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "No se pudo confirmar el guardado. Recarga antes de reintentar.");
    } finally {
      setSaving(false);
      setConfirmation(null);
      writing.current = false;
    }
  };

  return <section className={styles.control} aria-busy={loading || saving}>
    <header><h3>CONTROL DE CONSULTAS DATACRÉDITO</h3>
      {settings && <StatusPill tone={active ? "positive" : "neutral"}>{active ? "Activo" : "Inactivo"}</StatusPill>}
    </header>
    {loading && <p role="status">Consultando datos del aliado…</p>}
    {message && <p role="status">{message}</p>}
    {error && <div role="alert">{error} <Button variant="secondary" disabled={disabled}
      onClick={() => setRefresh(n => n + 1)}>Recargar configuración</Button></div>}
    {data && settings && draft && <>
      {data.paused && <p role="alert">Control suspendido para todos los aliados.</p>}
      {changed && <small role="status" className={styles.pending}>
        Cambios sin guardar · Vigente {active ? settings.queryPercentage + " % de consultas" : "sin filtro"}
      </small>}
      <form onSubmit={event => {
        event.preventDefault();
        if (changed && reason.trim() && !disabled) setConfirmation({ ...draft, reason, mutationId: crypto.randomUUID() });
      }}>
        <fieldset disabled={disabled}>
          <label className={styles.switch}>Activar filtro
            <input type="checkbox" role="switch" checked={draft.enabled} disabled={data.paused}
              onChange={e => { setMessage(""); setDraft({ ...draft, enabled: e.target.checked }); }} />
          </label>
          <label>Porcentaje de consultas
            <input type="range" min="0" max="100" step="1" value={draft.queryPercentage}
              onChange={e => { setMessage(""); setDraft({ ...draft, queryPercentage: e.target.valueAsNumber }); }} />
          </label>
          <div className={styles.rates}>
            <span>Consultar <strong>{draft.queryPercentage} %</strong></span>
            <span>Rechazo automático <strong>{100-draft.queryPercentage} %</strong></span>
          </div>
          {!draft.enabled && <small>Con el filtro inactivo, todas las elegibles continúan.</small>}
          {draft.queryPercentage === 0 && <div role="alert" className={styles.warning}>
            Al activar el 0 %, se rechazarán todas las solicitudes que requieran una nueva consulta.
          </div>}
          <label>Tarifa por consulta confirmada (COP)
            <Input type="number" min="0" max="999999999999.99" step="0.01" placeholder="Sin tarifa configurada"
              value={draft.unitPriceCop ?? ""} onChange={e => { setMessage(""); setDraft({ ...draft, unitPriceCop: e.target.value || null }); }} />
          </label>
          <small>Usa la tarifa contractual por respuesta aceptada con código de transacción.</small>
          {changed && <label>Motivo del cambio<Input required maxLength={240} value={reason}
            onChange={e => setReason(e.target.value)} /></label>}
          <div className={styles.actions}>
            {settings.enabled && <Button variant="secondary" onClick={() => setConfirmation({
              enabled: false, queryPercentage: settings.queryPercentage, unitPriceCop: settings.unitPriceCop,
              reason: "Restablecer operación normal", mutationId: crypto.randomUUID(),
            })}>Restablecer operación normal</Button>}
            <Button type="submit" disabled={!changed || !reason.trim()}>Guardar cambios</Button>
          </div>
        </fieldset>
      </form>
      <h4>Estadísticas del aliado</h4>
      <form className={styles.dates} onSubmit={event => { event.preventDefault(); setFilter({ ...range }); }}>
        <label>Desde<Input required min="2000-01-01" type="date" value={range.from} max={range.to}
          onChange={e => setRange({ ...range, from: e.target.value })} /></label>
        <label>Hasta<Input required type="date" min={range.from} value={range.to}
          onChange={e => setRange({ ...range, to: e.target.value })} /></label>
        <Button type="submit" variant="secondary" disabled={disabled || Boolean(changed)}>Filtrar</Button>
      </form>
      {changed && <Button variant="ghost" disabled={disabled} onClick={() => {
        setDraft(settings);
        setReason("");
      }}>Descartar cambios para filtrar</Button>}
      <small>Recibidas del {filter.from} al {filter.to} · Bogotá · Desde la instalación del control</small>
      {!loading && (!data.stats.received ? <p>Sin solicitudes registradas en el período.</p> : <>
        <dl className={styles.stats}>
          {counts.map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{data.stats[key].toLocaleString("es-CO")}</dd></div>)}
          <div><dt>Consulta efectiva sobre elegibles</dt><dd>{percent(data.stats.effectiveRate)}</dd></div>
          <div><dt>Aprobación general</dt><dd>{percent(data.stats.approvalRate)}</dd></div>
          <div><dt>Aprobación sobre evaluadas</dt><dd>{percent(data.stats.evaluatedRate)}</dd></div>
          <div><dt>Costo de confirmadas</dt><dd>{data.stats.cost === null ? "Tarifa pendiente" : cop.format(Number(data.stats.cost))}</dd></div>
          <div><dt>Ahorro estimado</dt><dd>{data.stats.saved === null ? "Tarifa pendiente" : cop.format(Number(data.stats.saved))}</dd></div>
        </dl>
        <small>Las aprobaciones corresponden a la precalificación. Los envíos inciertos requieren conciliación.</small>
      </>)}
      <ConfirmDialog open={!!confirmation} busy={saving} danger={!!zero}
        title={zero ? "Rechazar todas las consultas nuevas" : "Confirmar control de consultas"}
        description={confirmation ? name + " · " + (confirmation.enabled
          ? "Consultar " + confirmation.queryPercentage + " % y rechazar " + (100-confirmation.queryPercentage) + " %."
          : "Filtro inactivo. Se restablece la operación normal.") +
          (zero ? " Todas las solicitudes elegibles serán rechazadas sin consulta." : "") +
          " Tarifa " + (confirmation.unitPriceCop === null ? "sin configurar" : cop.format(Number(confirmation.unitPriceCop))) +
          ". Se conservan las decisiones anteriores." : ""}
        confirmLabel={zero ? "Confirmar rechazo del 100 %" : "Confirmar cambios"}
        onCancel={() => setConfirmation(null)} onConfirm={() => void save()} />
    </>}
  </section>;
}
