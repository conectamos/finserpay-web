"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { CalendarClock, CircleAlert } from "lucide-react";
import type { MoraProrrogaCompliance } from "@/lib/mora-exception-types";
import { Button, Input, LoadingState } from "./finser-ui";
import ConfirmDialog from "./finser-confirm-dialog";
import FinserSidePanel from "./finser-side-panel";
import styles from "./mora-prorroga-compliance.module.css";

type CompliancePolicy = { graceDays: number; restrictionDays: number; effectiveFrom: string; version: number };
const endpoint = "/api/aprobaciones/excepciones-mora/politica-cumplimiento";
const money = (amount: number | null) => amount === null ? "Sin registro" : new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 2 }).format(amount);
function day(value: string | null) {
  if (!value) return "Sin registro";
  const parsed = new Date(value.length === 10 ? `${value}T12:00:00-05:00` : value);
  return Number.isFinite(parsed.getTime()) ? new Intl.DateTimeFormat("es-CO", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "America/Bogota" }).format(parsed) : "Fecha no disponible";
}
async function api<T>(url: string, options?: RequestInit) {
  const response = await fetch(url, { cache: "no-store", ...options });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.ok) throw new Error(payload?.error || "No se pudo completar la operación.");
  return payload as T;
}

export function MoraProrrogaComplianceAlert({ compliance, allowRelease = false, disabled = false, onBusyChange, onReleased }: {
  compliance?: MoraProrrogaCompliance | null;
  allowRelease?: boolean;
  disabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onReleased?: () => void;
}) {
  const [releaseOpen, setReleaseOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const intentKey = useRef<{ reason: string; requestId: string; key: string } | null>(null);
  const restricted = compliance?.phase === "RESTRICTED";
  const paymentDateReview = compliance?.paymentDateReview === true;
  const canRelease = restricted && allowRelease && compliance.canRelease && Boolean(compliance.requestId);
  useEffect(() => { setReleaseOpen(false); setReason(""); setConfirm(false); setError(""); intentKey.current = null; }, [compliance?.requestId, compliance?.phase]);
  if (!compliance || compliance.phase === "NONE") return null;

  function review(event: FormEvent) {
    event.preventDefault();
    if (!canRelease || disabled || pending.current || reason.trim().length < 5) return;
    setError(""); setConfirm(true);
  }
  async function release() {
    if (!canRelease || !compliance?.requestId || disabled || pending.current || reason.trim().length < 5) return;
    const auditReason = reason.trim();
    if (intentKey.current?.reason !== auditReason || intentKey.current.requestId !== compliance.requestId)
      intentKey.current = { reason: auditReason, requestId: compliance.requestId, key: crypto.randomUUID() };
    pending.current = true; setSaving(true); setError(""); onBusyChange?.(true);
    try {
      await api(`/api/aprobaciones/excepciones-mora/${encodeURIComponent(compliance.requestId)}/levantar-restriccion`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: auditReason, idempotencyKey: intentKey.current.key }),
      });
      intentKey.current = null; setConfirm(false); setReleaseOpen(false); setReason(""); onReleased?.();
    } catch (error) { setConfirm(false); setError(error instanceof Error ? error.message : "No se pudo levantar la restricción."); }
    finally { pending.current = false; setSaving(false); onBusyChange?.(false); }
  }
  return <section className={`${styles.alert} ${restricted ? styles.restricted : styles.tolerance}`} role={restricted ? "alert" : "status"} aria-label={restricted ? "Restricción de prórrogas" : "Tolerancia de prórroga"}>
    <div className={styles.alertTitle}>{restricted ? <CircleAlert size={20} aria-hidden="true" /> : <CalendarClock size={20} aria-hidden="true" />}<strong>{restricted ? "CLIENTE RESTRINGIDO POR INCUMPLIMIENTO DE PRÓRROGA" : paymentDateReview ? "Pago pendiente de verificar fecha efectiva" : "Prórroga en período de tolerancia"}</strong></div>
    {restricted ? <dl className={styles.facts}>
      <div><dt>Fecha del incumplimiento</dt><dd>{day(compliance.breachedOn)}</dd></div>
      <div><dt>Valor del compromiso</dt><dd>{money(compliance.promiseAmount)}</dd></div>
      <div><dt>Fecha de habilitación</dt><dd>{day(compliance.enabledOn)}</dd></div>
      <div><dt>Días restantes de restricción</dt><dd>{compliance.remainingDays}</dd></div>
    </dl> : paymentDateReview ? <p>La fecha efectiva de un pago validado está pendiente de verificación. No se aplicará una restricción por incumplimiento mientras se revisa. Durante esta revisión no se puede otorgar una nueva prórroga.</p> : <p>Se evalúa el pago del compromiso hasta el {day(compliance.toleranceEndsOn)}. Durante este período no se puede otorgar una nueva prórroga.</p>}
    {restricted && <p>El pago posterior al período de tolerancia no levanta esta restricción.</p>}
    {canRelease && !releaseOpen && <Button variant="secondary" disabled={disabled || saving} onClick={() => { setReleaseOpen(true); setError(""); }}>Levantar restricción anticipadamente</Button>}
    {canRelease && releaseOpen && <form className={styles.form} onSubmit={review}>
      <label>Motivo del levantamiento<textarea className="fp-ui-input" required minLength={5} maxLength={1000} value={reason} disabled={disabled || saving} onChange={event => setReason(event.target.value)} /></label>
      <p>La decisión conservará el motivo, la fecha y el administrador central responsable.</p>
      <div className={styles.actions}><Button type="submit" disabled={disabled || saving || reason.trim().length < 5}>Revisar levantamiento</Button><Button variant="secondary" disabled={disabled || saving} onClick={() => { setReleaseOpen(false); setConfirm(false); }}>Volver</Button></div>
    </form>}
    {error && <p role="alert">{error}</p>}
    <ConfirmDialog open={confirm && canRelease} title="Levantar restricción de prórrogas" description={`Se levantará anticipadamente la restricción para solicitar nuevas prórrogas. Se conservará el incumplimiento en el historial. Motivo: ${reason.trim()}`} confirmLabel="Confirmar levantamiento" busy={saving} onCancel={() => { if (!pending.current) setConfirm(false); }} onConfirm={() => void release()} />
  </section>;
}

export function MoraProrrogaComplianceSettings({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [policy, setPolicy] = useState<CompliancePolicy | null>(null);
  const [graceDays, setGraceDays] = useState("");
  const [restrictionDays, setRestrictionDays] = useState("");
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [reload, setReload] = useState(0);
  const pending = useRef(false);
  const intentKey = useRef<{ intent: string; key: string } | null>(null);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController(); setLoading(true); setError(""); setNotice(""); setPolicy(null); setConfirm(false); setReason(""); intentKey.current = null;
    api<{ policy: CompliancePolicy }>(endpoint, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) { setPolicy(data.policy); setGraceDays(String(data.policy.graceDays)); setRestrictionDays(String(data.policy.restrictionDays)); } })
      .catch(error => { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "No se pudo cargar la política."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [open, reload]);
  const valid = Boolean(policy) && /^\d+$/.test(graceDays) && /^\d+$/.test(restrictionDays) && Number(graceDays) >= 0 && Number(graceDays) <= 30 && Number(restrictionDays) > 0 && Number(restrictionDays) <= 365 && reason.trim().length >= 5;
  const changed = Boolean(policy && (Number(graceDays) !== policy.graceDays || Number(restrictionDays) !== policy.restrictionDays));
  function review(event: FormEvent) { event.preventDefault(); if (valid && changed && !pending.current) { setError(""); setConfirm(true); } }
  async function save() {
    if (!policy || !valid || !changed || pending.current) return;
    const payload = { version: policy.version, graceDays: Number(graceDays), restrictionDays: Number(restrictionDays), reason: reason.trim() };
    const intent = JSON.stringify(payload);
    if (intentKey.current?.intent !== intent) intentKey.current = { intent, key: crypto.randomUUID() };
    pending.current = true; setSaving(true); setError(""); setNotice("");
    try {
      const result = await api<{ policy: CompliancePolicy }>(endpoint, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...payload, idempotencyKey: intentKey.current.key }) });
      setPolicy(result.policy); setGraceDays(String(result.policy.graceDays)); setRestrictionDays(String(result.policy.restrictionDays)); setReason(""); setConfirm(false); intentKey.current = null;
      setNotice("Política guardada. La nueva configuración se aplicará a las nuevas prórrogas.");
    } catch (error) { setConfirm(false); setError(error instanceof Error ? error.message : "No se pudo guardar la política."); }
    finally { pending.current = false; setSaving(false); }
  }
  return <FinserSidePanel open={open} title="Política de cumplimiento de prórrogas" closeLabel="Cerrar política de cumplimiento" busy={saving || confirm} onClose={() => { if (!pending.current && !confirm) onClose(); }}>
    <div className={styles.settings}>
      <p>Define los días calendario de tolerancia y restricción para las nuevas prórrogas. Las prórrogas anteriores conservan sus condiciones.</p>
      {loading ? <LoadingState label="Cargando política de cumplimiento…" /> : policy && <form className={styles.form} onSubmit={review}>
        <label>Días de tolerancia<Input type="number" inputMode="numeric" min="0" max="30" step="1" value={graceDays} required disabled={saving} onChange={event => setGraceDays(event.target.value)} /></label>
        <label>Días de restricción<Input type="number" inputMode="numeric" min="1" max="365" step="1" value={restrictionDays} required disabled={saving} onChange={event => setRestrictionDays(event.target.value)} /></label>
        <p>La tolerancia se usa exclusivamente para evaluar el compromiso de pago. No modifica el bloqueo ni el desbloqueo de dispositivos.</p>
        <label>Motivo del cambio<textarea className="fp-ui-input" minLength={5} maxLength={1000} required value={reason} disabled={saving} onChange={event => setReason(event.target.value)} /></label>
        <p className={styles.muted}>Política activada desde el {day(policy.effectiveFrom)}. Versión {policy.version}.</p>
        <Button type="submit" disabled={saving || !valid || !changed}>Revisar configuración</Button>
      </form>}
      {error && <div className={styles.error} role="alert"><p>{error}</p><Button variant="secondary" disabled={loading || saving} onClick={() => setReload(value => value + 1)}>Actualizar política</Button></div>}
      {notice && <p className={styles.notice} role="status">{notice}</p>}
    </div>
    <ConfirmDialog open={confirm} title="Guardar política de cumplimiento" description={`Las nuevas prórrogas tendrán ${Number(graceDays)} días calendario de tolerancia y ${Number(restrictionDays)} días calendario de restricción por incumplimiento. Las prórrogas anteriores conservarán sus condiciones. Motivo: ${reason.trim()}`} confirmLabel="Guardar política" busy={saving} onCancel={() => { if (!pending.current) setConfirm(false); }} onConfirm={() => void save()} />
  </FinserSidePanel>;
}
