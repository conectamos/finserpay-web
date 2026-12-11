"use client";

import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent } from "react";
import { ChevronDown, Clock3, Download, Mail, MessageCircle, RefreshCw, X } from "lucide-react";
import ConfirmDialog from "@/app/_components/finser-confirm-dialog";
import {
  Badge, Button, Card, DataTable, EmptyState, Input, LoadingState,
  PageHeader, ProgressBar, Select, Tabs,
} from "@/app/_components/finser-ui";
import { colombiaDateKey } from "@/lib/colombia-date";
import type { CutFilters, CutReport, CutRiskPlatform, CutRow, CutStatus } from "@/lib/cut-collection-types";
import CutAutomaticAnalysisPanel from "./cut-automatic-analysis";
import CutInstallmentDetail from "./cut-installment-detail";
import CutRiskComparison from "./cut-risk-comparison";
import riskStyles from "./cut-early-risk.module.css";
import styles from "./recaudo-por-corte.module.css";

const API = "/api/reportes/recaudo-por-corte";
const COLLECTION_TARGET = 90;
const REPORT_TABS = [
  { id: "summary", label: "Resumen" },
  { id: "risk", label: "Riesgo temprano" },
  { id: "detail", label: "Detalle de cuotas" },
] as const;
type ReportTab = typeof REPORT_TABS[number]["id"];
const MONTHS = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];
const STATUS_LABELS = { todos: "Todos", pendiente: "Pendiente", parcial: "Parcial", pagado: "Pagado" };
const moneyFormatter = new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", minimumFractionDigits: 0, maximumFractionDigits: 2 });
const numberFormatter = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 2 });
const dateFormatter = new Intl.DateTimeFormat("es-CO", { day: "2-digit", month: "short", year: "numeric", timeZone: "America/Bogota" });
const dateTimeFormatter = new Intl.DateTimeFormat("es-CO", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "America/Bogota" });

function money(value: number) { return moneyFormatter.format(value); }
function percentage(value: number | null) { return value === null ? "No aplica" : `${numberFormatter.format(value)} %`; }
function dateLabel(value: string) { return dateFormatter.format(new Date(value.length === 10 ? `${value}T12:00:00Z` : value)); }
function dateTime(value: string | null) { return value ? dateTimeFormatter.format(new Date(value)) : "Sin pagos"; }
function paramsFor(filters: CutFilters) {
  const params = new URLSearchParams({ day: String(filters.day), month: String(filters.month), year: String(filters.year), status: filters.status });
  if (filters.aliadoId) params.set("aliadoId", String(filters.aliadoId));
  if (filters.sedeId) params.set("sedeId", String(filters.sedeId));
  return params;
}

async function readReport(response: Response): Promise<CutReport> {
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.ok) {
    throw new Error(payload?.error || payload?.message || "No fue posible consultar el recaudo por corte.");
  }
  return payload as CutReport;
}

type PreparedReportPdf = { blob: Blob; filename: string };

function saveReportPdf(pdf: PreparedReportPdf) {
  const url = URL.createObjectURL(pdf.blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = pdf.filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function CutReportActions({ report, riskCuts, disabled, hasUnappliedFilters }: { report: CutReport; riskCuts: string[]; disabled: boolean; hasUnappliedFilters: boolean }) {
  const [busy, setBusy] = useState<"pdf" | "whatsapp" | "email" | null>(null);
  const busyRef = useRef(false);
  const pdfRef = useRef<PreparedReportPdf | null>(null);
  const emailRequestKey = useRef<string | null>(null);
  const whatsappRequestKey = useRef<string | null>(null);
  const [confirmEmail, setConfirmEmail] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "info" | "success" | "error"; message: string } | null>(null);
  const ally = report.options.aliados.find(item => item.id === report.filters.aliadoId)?.nombre;
  const hasAppliedAlly = Boolean(report.filters.aliadoId && ally);
  const deliveryHint = hasUnappliedFilters
    ? "Pulsa Consultar corte para aplicar los filtros antes de enviar"
    : !hasAppliedAlly ? "Selecciona un aliado y pulsa Consultar corte" : null;
  const site = report.options.sedes.find(item => item.id === report.filters.sedeId)?.nombre ?? "Todas las autorizadas";
  const params = paramsFor(report.filters);
  params.set("riskCuts", riskCuts.join(","));
  const query = params.toString();

  async function preparePdf() {
    if (pdfRef.current) return pdfRef.current;
    const response = await fetch(`${API}?${query}&format=pdf`, { cache: "no-store" });
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      throw new Error(payload?.error || payload?.message || "No fue posible generar el informe PDF.");
    }
    const blob = await response.blob();
    if (!blob.size || !blob.type.toLowerCase().startsWith("application/pdf")) {
      throw new Error("El servidor no devolvió un informe PDF válido. Vuelve a intentarlo.");
    }
    const chronologicalCuts = [...riskCuts].sort();
    const filename = `FINSERPAY_Riesgo_${chronologicalCuts[0]}${chronologicalCuts.length > 1 ? `_a_${chronologicalCuts.at(-1)}` : ""}.pdf`;
    pdfRef.current = { blob, filename };
    return pdfRef.current;
  }

  async function downloadPdf() {
    if (disabled || busyRef.current) return;
    busyRef.current = true;
    setBusy("pdf");
    setFeedback(null);
    try {
      saveReportPdf(await preparePdf());
      setFeedback({ kind: "success", message: "Informe PDF descargado con los filtros consultados." });
    } catch (cause) {
      setFeedback({ kind: "error", message: cause instanceof Error ? cause.message : "No fue posible descargar el informe PDF." });
    } finally { busyRef.current = false; setBusy(null); }
  }

  async function sendWhatsApp() {
    if (disabled || hasUnappliedFilters || !report.filters.aliadoId || !ally || busyRef.current) return;
    busyRef.current = true;
    setBusy("whatsapp");
    setFeedback(null);
    try {
      whatsappRequestKey.current ??= crypto.randomUUID();
      const response = await fetch(`${API}?${query}&action=whatsapp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": whatsappRequestKey.current },
        cache: "no-store",
      }).catch(() => { throw new Error("No fue posible confirmar el envío por WhatsApp. Verifica si llegó antes de repetirlo."); });
      const payload = await response.json().catch(() => null);
      if (!response.ok || payload?.ok !== true || typeof payload.recipient !== "string") {
        if (response.status === 502 && payload?.retryWithNewKey === true) whatsappRequestKey.current = null;
        throw new Error(payload?.error || payload?.message || "No fue posible confirmar el envío por WhatsApp. Verifica si llegó antes de repetirlo.");
      }
      whatsappRequestKey.current = null;
      setFeedback({ kind: "success", message: `Envío por WhatsApp aceptado para ${payload.recipient}, número registrado de ${ally}.` });
    } catch (cause) {
      setFeedback({ kind: "error", message: cause instanceof Error ? cause.message : "No fue posible confirmar el envío por WhatsApp. Verifica si llegó antes de repetirlo." });
    } finally { busyRef.current = false; setBusy(null); }
  }

  async function sendEmail() {
    if (disabled || hasUnappliedFilters || !confirmEmail || !report.filters.aliadoId || !ally || busyRef.current) return;
    busyRef.current = true;
    setBusy("email");
    setFeedback(null);
    try {
      // Keep the same key for a retry if the previous response was inconclusive.
      emailRequestKey.current ??= crypto.randomUUID();
      const response = await fetch(`${API}?${query}&action=email`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": emailRequestKey.current },
        cache: "no-store",
      }).catch(() => { throw new Error("No fue posible confirmar el envío. Verifica si llegó antes de repetirlo."); });
      const payload = await response.json().catch(() => null);
      if (!response.ok || payload?.ok !== true || typeof payload.recipient !== "string") {
        throw new Error(payload?.error || payload?.message || "No fue posible confirmar el envío. Verifica si llegó antes de repetirlo.");
      }
      emailRequestKey.current = null;
      setFeedback({ kind: "success", message: `Informe enviado a ${payload.recipient}, dirección registrada de ${ally}.` });
    } catch (cause) {
      setFeedback({ kind: "error", message: cause instanceof Error ? cause.message : "No fue posible confirmar el envío. Verifica si llegó antes de repetirlo." });
    } finally {
      busyRef.current = false;
      setBusy(null);
      setConfirmEmail(false);
    }
  }

  return <div className={riskStyles.actionsPanel}>
    <div className={riskStyles.actions} aria-label="Acciones del informe" aria-busy={busy !== null}>
      <Button variant="secondary" disabled={disabled || busy !== null} onClick={downloadPdf}><Download aria-hidden="true" />{busy === "pdf" ? "Preparando PDF…" : "Descargar informe PDF"}</Button>
      <Button variant="secondary" disabled={disabled || busy !== null || !hasAppliedAlly || hasUnappliedFilters} aria-describedby={deliveryHint ? "risk-delivery-help" : undefined} onClick={sendWhatsApp}><MessageCircle aria-hidden="true" />{busy === "whatsapp" ? "Enviando por WhatsApp…" : "Enviar por WhatsApp"}</Button>
      {hasAppliedAlly ? <Button variant="secondary" disabled={disabled || busy !== null || hasUnappliedFilters} aria-describedby={deliveryHint ? "risk-delivery-help" : undefined} onClick={() => { if (disabled || hasUnappliedFilters || busyRef.current) return; setFeedback(null); setConfirmEmail(true); }}><Mail aria-hidden="true" />{busy === "email" ? "Enviando informe…" : "Enviar por correo"}</Button> : null}
    </div>
    {deliveryHint && <p id="risk-delivery-help" className={riskStyles.deliveryHint} role="status">{deliveryHint}</p>}
    {feedback && <p className={`${riskStyles.feedback} ${feedback.kind === "error" ? riskStyles.feedbackError : feedback.kind === "success" ? riskStyles.feedbackSuccess : ""}`} role={feedback.kind === "error" ? "alert" : "status"}>{feedback.message}</p>}
    <ConfirmDialog
      open={confirmEmail && !hasUnappliedFilters}
      title="Enviar informe por correo"
      description={`Se enviará el informe PDF de riesgo temprano a la dirección registrada de ${ally ?? "este aliado"}. Cortes de riesgo: ${riskCuts.map(dateLabel).join(", ")}. Sede: ${site}. ¿Confirmas el envío?`}
      confirmLabel="Confirmar envío"
      busy={busy === "email"}
      onCancel={() => { if (!busyRef.current) setConfirmEmail(false); }}
      onConfirm={sendEmail}
    />
  </div>;
}

function PaymentDetail({ row, onClose }: { row: CutRow | null; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (row && !dialog.current?.open) dialog.current?.showModal();
    if (!row && dialog.current?.open) dialog.current?.close();
  }, [row]);

  return <dialog ref={dialog} className={styles.dialog} aria-labelledby="cut-payments-title" onCancel={onClose} onClose={onClose}>
    {row && <>
      <header>
        <div><h2 id="cut-payments-title">Pagos de la cuota {row.installment}</h2><p>{row.clientName} · Crédito {row.folio} · Vence {dateLabel(row.dueDate)}</p></div>
        <Button variant="ghost" onClick={onClose} aria-label="Cerrar detalle de pagos" autoFocus><X aria-hidden="true" /></Button>
      </header>
      <div className={styles.dialogTotals}>
        <span>Esperado<strong>{money(row.expected)}</strong></span>
        <span>Recibido total<strong>{money(row.received)}</strong></span>
        <span>Anticipos incluidos en recibido<strong>{money(row.priorPayments)}</strong></span>
        <span>Pendiente<strong>{money(row.pending)}</strong></span>
      </div>
      {(row.reconciledReceived || 0) > 0 && <p className={styles.reconciledPayment}>Efectivo conciliado por cuota (incluido en recibido): <strong>{money(row.reconciledReceived || 0)}</strong></p>}
      {row.payments.length ? <DataTable className={styles.table}><table>
        <caption>El valor aplicado corresponde a esta cuota; el total del pago puede incluir otras cuotas.</caption>
        <thead><tr><th>Pago</th><th>Fecha del pago</th><th>Registrado</th><th>Medio</th><th>Origen</th><th>Estado</th><th className={styles.number}>Valor del pago</th><th className={styles.number}>Aplicado a esta cuota</th></tr></thead>
        <tbody>{row.payments.map((payment) => <tr key={payment.id}>
          <td>#{payment.id}</td><td>{dateTime(payment.paidAt)}</td><td>{dateTime(payment.createdAt)}</td><td>{payment.method || "Sin medio"}</td>
          <td>{payment.previous ? "Antes del corte" : "Desde el corte"}</td>
          <td><Badge tone={payment.state.toUpperCase().includes("ANUL") ? "danger" : "neutral"}>{payment.state}</Badge></td>
          <td className={styles.number}>{money(payment.amount)}</td><td className={styles.number}>{money(payment.appliedNow)}</td>
        </tr>)}</tbody>
      </table></DataTable> : <EmptyState title={(row.reconciledReceived || 0) > 0 ? "Sin recibos con asignación individual" : row.sourcePayments?.length ? "Sin atribución individual de los abonos fuente" : "Esta cuota aún no tiene pagos"} description={(row.reconciledReceived || 0) > 0 ? "El efectivo conciliado por cuota está incluido en el recibido y se muestra por separado." : row.sourcePayments?.length ? "La conciliación registra el importe abonado a la cuota. Los abonos fuente del crédito se detallan a continuación." : "Los pagos aplicados a esta cuota aparecerán aquí, incluso cuando se reciban después del vencimiento."} />}
      {!!row.sourcePayments?.length && <section className={styles.sourcePayments} aria-labelledby="cut-source-payments-title">
        <h3 id="cut-source-payments-title">Abonos fuente de la conciliación</h3>
        <p>Estos abonos respaldan la conciliación de capital del crédito. Sus valores son los totales de cada abono y no equivalen al importe aplicado a esta cuota.</p>
        <DataTable className={styles.table}><table>
          <thead><tr><th>Abono</th><th>Fecha del pago</th><th>Registrado</th><th>Medio</th><th>Estado</th><th className={styles.number}>Valor del abono</th></tr></thead>
          <tbody>{row.sourcePayments.map((payment) => <tr key={payment.id}><td>#{payment.id}</td><td>{dateTime(payment.paidAt)}</td><td>{dateTime(payment.createdAt)}</td><td>{payment.method || "Sin medio"}</td><td>{payment.state}</td><td className={styles.number}>{money(payment.amount)}</td></tr>)}</tbody>
        </table></DataTable>
      </section>}
      <p className={styles.note}>El recibido incluye todos los pagos vigentes aplicados a esta cuota, antes, durante o después del vencimiento. Los anticipos son parte de ese total y no se suman de nuevo. Horas de Colombia.</p>
      {(row.unclassifiedReceived || 0) > 0 && <p className={styles.notice}>{money(row.unclassifiedReceived || 0)} del recibido está conciliado por cuota, pero no permite separar su fecha individual; no se clasifica como anticipo.</p>}
      {row.warning && <p className={styles.notice}>{row.warning}</p>}
    </>}
  </dialog>;
}

function ConsultedCut({ report }: { report: CutReport }) {
  const { cutDate, asOf, filters, options } = report;
  const [year, month, day] = cutDate.split("-");
  const today = colombiaDateKey(asOf);
  const status = cutDate > today ? "Corte por vencer" : cutDate === today ? "Día del corte" : "Corte transcurrido";
  const ally = options.aliados.find(item => item.id === filters.aliadoId)?.nombre;
  const site = options.sedes.find(item => item.id === filters.sedeId)?.nombre;
  return <header className={styles.cutContext}>
    <div>
      <h2><time dateTime={cutDate}>{day} de {MONTHS[Number(month) - 1].toLowerCase()} de {year}</time></h2>
      <Badge tone={cutDate > today ? "positive" : "neutral"}>{status}</Badge>
    </div>
    {(ally || site || filters.status !== "todos") && <div className={styles.scope} aria-label="Filtros aplicados">
      {ally && <Badge>{ally}</Badge>}{site && <Badge>{site}</Badge>}
      {filters.status !== "todos" && <Badge>{STATUS_LABELS[filters.status]}</Badge>}
    </div>}
  </header>;
}

function CutBalance({ report }: { report: CutReport }) {
  const { summary } = report;
  const gap = summary.expected > 0 ? Math.max(0, summary.expected * COLLECTION_TARGET / 100 - summary.received) : null;

  return <Card className={styles.balance} role="region" aria-label="Indicadores del corte con los filtros aplicados">
    <div className={styles.balanceBody}>
      <div className={styles.comparison}>
        <div className={styles.completionRow}>
          <div className={styles.completion}><span>Cumplimiento</span><strong>{percentage(summary.completion)}</strong></div>
          {summary.completion !== null && <div className={styles.track} style={{ "--cut-target": COLLECTION_TARGET + "%" } as CSSProperties}>
            <ProgressBar className={styles.receivedTrack} value={summary.completion} label={"Cumplimiento del corte " + percentage(summary.completion)} />
            <span className={styles.target}>Meta {COLLECTION_TARGET} %</span>
          </div>}
        </div>
        <dl className={styles.amounts}>
          <div><dt>Recaudo esperado</dt><dd>{money(summary.expected)}</dd></div>
          <div><dt>Recaudo recibido</dt><dd>{money(summary.received)}</dd></div>
          <div><dt>Pendiente por recaudar</dt><dd>{money(summary.pending)}</dd></div>
        </dl>
      </div>
      <aside className={styles.balanceStats} aria-label="Resultado del recaudo">
        <dl className={styles.gap}><dt>Brecha al {COLLECTION_TARGET} %</dt><dd>{gap === null ? "No aplica" : money(gap)}</dd></dl>
        <dl className={styles.counts}>
          <div><dt>Créditos del corte</dt><dd>{summary.creditsCount.toLocaleString("es-CO")}</dd></div>
          <div><dt>Clientes pendientes</dt><dd>{summary.pendingClients.toLocaleString("es-CO")}</dd></div>
        </dl>
      </aside>
    </div>
  </Card>;
}

export default function RecaudoPorCorteClient({ initialFilters }: { initialFilters: CutFilters }) {
  const [draft, setDraft] = useState(initialFilters);
  const [selection, setSelection] = useState(initialFilters);
  const [reload, setReload] = useState(0);
  const [activeTab, setActiveTab] = useState<ReportTab>("summary");
  const [result, setResult] = useState<{ key: string; report: CutReport | null; error: string | null }>({ key: "", report: null, error: null });
  const [exporting, setExporting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [selectedRow, setSelectedRow] = useState<CutRow | null>(null);
  const [selectedRiskCuts, setSelectedRiskCuts] = useState<string[] | null>(null);
  const [manualRiskOrder, setManualRiskOrder] = useState(false);
  const [riskPlatform, setRiskPlatform] = useState<CutRiskPlatform>("GENERAL");
  const query = paramsFor(selection).toString();
  const draftChanged = paramsFor(draft).toString() !== query;
  const fetchKey = `${query}#${reload}`;
  const loading = result.key !== fetchKey;
  const report = result.report;
  const error = loading ? null : result.error;
  const visibleReport = !loading && !error ? report : null;
  const visibleSedes = report?.options.sedes.filter((sede) => !draft.aliadoId || sede.aliadoId === draft.aliadoId) || [];

  useEffect(() => {
    const controller = new AbortController();
    fetch(`${API}?${query}`, { signal: controller.signal, cache: "no-store" })
      .then(readReport)
      .then((data) => { if (!controller.signal.aborted) setResult({ key: fetchKey, report: data, error: null }); })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setResult((previous) => ({ key: fetchKey, report: previous.report, error: cause instanceof Error ? cause.message : "No fue posible consultar el recaudo por corte." }));
      });
    return () => controller.abort();
  }, [fetchKey, query]);

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSelection(draft);
    setReload((value) => value + 1);
    setSelectedRow(null);
    setActionError(null);
    window.history.replaceState(null, "", `${window.location.pathname}?${paramsFor(draft)}`);
  }

  async function exportExcel() {
    if (!visibleReport || exporting) return;
    setExporting(true);
    setActionError(null);
    try {
      const response = await fetch(`${API}?${query}&format=xlsx`, { cache: "no-store" });
      if (!response.ok) { await readReport(response); return; }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `recaudo-por-corte-${visibleReport.cutDate}.xlsx`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "No fue posible exportar el archivo de Excel.");
    } finally { setExporting(false); }
  }

  function moveTabFocus(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const nextIndex = {
      ArrowLeft: (index + REPORT_TABS.length - 1) % REPORT_TABS.length,
      ArrowRight: (index + 1) % REPORT_TABS.length,
      Home: 0,
      End: REPORT_TABS.length - 1,
    }[event.key];
    if (nextIndex === undefined) return;
    event.preventDefault();
    setActiveTab(REPORT_TABS[nextIndex].id);
    event.currentTarget.parentElement?.querySelectorAll("button")[nextIndex]?.focus();
  }

  const summary = visibleReport?.summary;
  const riskCuts = selectedRiskCuts ?? (visibleReport ? [visibleReport.cutDate] : []);

  return <div className={styles.content}>
    <PageHeader
      className={styles.heading}
      title={<span className={styles.headingTitle}>
        <span className={styles.reportBrand}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/branding/finserpay-wordmark-transparent.png" width={156} height={39} alt="" />
        </span>
        <span>Recaudo por corte</span>
      </span>}
      actions={<div className={styles.updated}>
        {visibleReport && <div><span>Actualizado · Colombia</span><time dateTime={visibleReport.asOf}>{dateTime(visibleReport.asOf)}</time></div>}
        <Button variant="secondary" aria-label="Actualizar recaudo" disabled={loading} onClick={() => setReload(value => value + 1)}>
          <RefreshCw aria-hidden="true" />Actualizar
        </Button>
      </div>}
    />

    <Card className={styles.filters}>
      <form onSubmit={applyFilters}>
        <div className={styles.filterBar}>
          <fieldset className={styles.dayField}><legend>Día de corte</legend>
            <div className={styles.days}>{([2, 17] as const).map(day =>
              <label key={day}><input type="radio" name="cut-day" value={day} checked={draft.day === day} onChange={() => setDraft({ ...draft, day })} />
                <span>{String(day).padStart(2, "0")}</span></label>)}</div>
          </fieldset>
          <label className={styles.field}>Mes<Select value={draft.month} onChange={(event) => setDraft({ ...draft, month: Number(event.target.value) })}>{MONTHS.map((month, index) => <option key={month} value={index + 1}>{month}</option>)}</Select></label>
          <label className={styles.field}>Año<Input type="number" min="2000" max="2200" required value={draft.year || ""} onChange={(event) => setDraft({ ...draft, year: Number(event.target.value) })} /></label>
          <label className={`${styles.field} ${styles.allyField}`}>Aliado<Select value={draft.aliadoId || ""} disabled={loading && !report} onChange={(event) => setDraft({ ...draft, aliadoId: Number(event.target.value) || null, sedeId: null })}><option value="">Todos los autorizados</option>{report?.options.aliados.map((ally) => <option key={ally.id} value={ally.id}>{ally.nombre}</option>)}</Select></label>
          <label className={styles.field}>Sede<Select value={draft.sedeId || ""} disabled={loading && !report} onChange={(event) => setDraft({ ...draft, sedeId: Number(event.target.value) || null })}><option value="">Todas las autorizadas</option>{visibleSedes.map((sede) => <option key={sede.id} value={sede.id}>{sede.nombre}</option>)}</Select></label>
          <label className={styles.field}>Estado<Select value={draft.status} onChange={(event) => setDraft({ ...draft, status: event.target.value as CutStatus })}><option value="todos">Todos</option><option value="pendiente">Pendiente</option><option value="parcial">Parcial</option><option value="pagado">Pagado</option></Select></label>
          <div className={styles.filterActions}><Button type="submit" disabled={loading}>Consultar corte</Button></div>
        </div>
        {draftChanged && <p className={styles.draftNote} role="status"><Clock3 size={15} aria-hidden="true" />Hay cambios en los filtros. Pulsa «Consultar corte» para aplicarlos.</p>}
      </form>
    </Card>

    {(error || actionError) && <div className={styles.error} role="alert"><p>{error || actionError}</p>{error && <Button variant="secondary" onClick={() => setReload((value) => value + 1)}>Reintentar consulta</Button>}</div>}
    {loading && <LoadingState label="Consultando cronogramas y pagos…" />}

    {visibleReport && summary && <>
      <div className={styles.cutNavigation}>
        <ConsultedCut report={visibleReport} />
        <Tabs className={styles.tabs} aria-label="Vistas de recaudo por corte">
          {REPORT_TABS.map(({ id, label }, index) => <button key={id} type="button" role="tab" id={"cut-tab-" + id}
            aria-controls={"cut-panel-" + id} aria-selected={activeTab === id} tabIndex={activeTab === id ? 0 : -1}
            onClick={() => setActiveTab(id)} onKeyDown={event => moveTabFocus(event, index)}>{label}</button>)}
        </Tabs>
      </div>

      <section id="cut-panel-summary" className={styles.tabPanel} role="tabpanel" aria-labelledby="cut-tab-summary" hidden={activeTab !== "summary"}>
        <CutBalance report={visibleReport} />
        {!visibleReport.rows.length && <p className={styles.emptySummary} role="status">Sin cuotas para este corte con los filtros aplicados.</p>}
        <CutAutomaticAnalysisPanel key={fetchKey} filtersQuery={query} />

        <details className={styles.disclosure}>
          <summary><ChevronDown size={17} aria-hidden="true" />Distribución de pagos</summary>
          <div className={styles.breakdownBody}>
            <div><Badge tone="positive">Incluido en recibido</Badge><h3>Anticipos del corte</h3><strong>{money(summary.priorPayments)}</strong><p>Abonos a estas cuotas antes del día del corte.</p></div>
            <div><Badge>Fuera del corte</Badge><h3>Recuperación de cuotas anteriores</h3><strong>{money(summary.previousRecovery)}</strong><p>Pagos desde el corte a cuotas que ya habían vencido.</p></div>
            <div><Badge>Fuera del corte</Badge><h3>Anticipos de cuotas futuras</h3><strong>{money(summary.futureAdvances)}</strong><p>Pagos desde el corte a cuotas con vencimiento posterior.</p></div>
          </div>
          {(summary.unclassifiedReceived || 0) > 0 && <p className={styles.unclassified}>{money(summary.unclassifiedReceived || 0)} del recibido está conciliado por cuota, pero no permite separar su fecha individual; no se clasifica como anticipo.</p>}
        </details>

        {visibleReport.warnings.length > 0 && <details className={styles.disclosure}>
          <summary><ChevronDown size={17} aria-hidden="true" />Observaciones del corte ({visibleReport.warnings.length})</summary>
          <ul className={styles.observations}>{visibleReport.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul>
        </details>}
      </section>

      <section id="cut-panel-risk" className={styles.tabPanel} role="tabpanel" aria-labelledby="cut-tab-risk" hidden={activeTab !== "risk"}>
        {visibleReport.earlyRisk ? <CutRiskComparison
          report={visibleReport}
          filtersQuery={query}
          riskCuts={riskCuts}
          riskPlatform={riskPlatform}
          onRiskPlatformChange={setRiskPlatform}
          explicitSelection={selectedRiskCuts !== null}
          manualOrder={manualRiskOrder}
          onChange={setSelectedRiskCuts}
          onReorder={cuts => { setSelectedRiskCuts(cuts); setManualRiskOrder(true); }}
          onReset={() => { setSelectedRiskCuts(null); setManualRiskOrder(false); }}
          renderActions={disabled => <CutReportActions key={fetchKey + ":" + riskCuts.join(",")} report={visibleReport} riskCuts={riskCuts} disabled={disabled} hasUnappliedFilters={draftChanged} />}
        /> : <EmptyState title="Riesgo temprano no disponible" description="El corte consultado todavía no tiene datos para esta vista." />}
      </section>

      <section id="cut-panel-detail" className={styles.tabPanel} role="tabpanel" aria-labelledby="cut-tab-detail" hidden={activeTab !== "detail"}>
        <CutInstallmentDetail key={query} report={visibleReport} onExport={exportExcel} exporting={exporting} onViewPayments={setSelectedRow} />
      </section>
    </>}
    <PaymentDetail row={selectedRow} onClose={() => setSelectedRow(null)} />
  </div>;
}
