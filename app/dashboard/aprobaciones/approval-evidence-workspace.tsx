"use client";

import { useEffect, useRef, useState, type ComponentProps } from "react";
import Link from "next/link";
import { ArrowLeft, ChevronLeft, ChevronRight, CheckCircle2, FolderOpen, ListChecks, Pencil, RefreshCw, Search, ShieldCheck } from "lucide-react";
import { Badge, Button, Card, EmptyState, Input, LoadingState, Tabs } from "@/app/_components/finser-ui";
import FinserSidePanel from "@/app/_components/finser-side-panel";
import type SharedApprovalWorkspace from "@/app/revision-creditos/shared-approval-workspace";
import SharedDataCorrection, { type SharedDataCorrectionHandle } from "@/app/revision-creditos/shared-data-correction";
import SharedNoveltyHistory from "@/app/revision-creditos/shared-novelty-history";
import { creditDisplayNumber } from "@/lib/credit-display-number";
import { PAYMENT_FREQUENCY_OPTIONS } from "@/lib/credit-factory";
import LastPdfPagePreview from "./last-pdf-page-preview";
import ApprovalEvidenceViewer from "./approval-evidence-viewer";
import type { ApprovalDetail } from "./approval-client";
import styles from "./approval-evidence-workspace.module.css";

type Props = ComponentProps<typeof SharedApprovalWorkspace>;
const money = new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 });
const dateTime = new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", dateStyle: "medium", timeStyle: "short" });
const calendar = new Intl.DateTimeFormat("es-CO", { timeZone: "UTC", day: "2-digit", month: "2-digit", year: "numeric" });
const amount = (value: number | null | undefined) => value != null && Number.isFinite(value) ? money.format(value) : "No disponible";
const date = (value: string | null | undefined) => value && Number.isFinite(new Date(value).getTime()) ? dateTime.format(new Date(value)) : "No disponible";
function firstPayment(value: string | null) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "No disponible";
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? calendar.format(parsed) : "No disponible";
}

function CaseReview({ detail, props }: { detail: ApprovalDetail; props: Props }) {
  const [managementOpen, setManagementOpen] = useState(false);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [tab, setTab] = useState("management");
  const dataEditor = useRef<SharedDataCorrectionHandle | null>(null);
  const dataEditorDetails = useRef<HTMLDetailsElement | null>(null);
  const selectedItem = props.selectedItem?.id === detail.id ? props.selectedItem : null;
  const frequency = PAYMENT_FREQUENCY_OPTIONS.find(item => item.value === detail.frecuenciaPago?.trim().toUpperCase())?.label || "No disponible";
  const approved = detail.review.status === "APPROVED";
  const customerFacts = [
    ["Cédula", detail.clienteDocumento], ["Celular", detail.clienteTelefono],
    ["Equipo", detail.referenciaEquipo], ["IMEI", detail.imei || selectedItem?.imei],
  ];
  const facts = [
    ["Cédula", detail.clienteDocumento], ["Celular", detail.clienteTelefono],
    ["SADMIN", detail.numeroCreditoSadmin || "Pendiente SADMIN"], ["Folio", detail.folio],
    ["Equipo", detail.referenciaEquipo], ["IMEI", detail.imei || selectedItem?.imei],
    ["Correo", detail.clienteCorreo], ["Departamento", detail.clienteDepartamento], ["Ciudad", detail.clienteCiudad], ["Dirección", detail.clienteDireccion],
    ["Valor de venta", amount(detail.valorVenta)], ["Inicial", amount(detail.cuotaInicial)],
    ["Score", detail.scoreLabel || String(detail.score ?? "No disponible")], ["Fecha del crédito", date(detail.fechaCredito)],
    ["Última actualización", date(selectedItem?.updatedAt || selectedItem?.createdAt)],
  ];
  return <>
    <section className={styles.identity} aria-label="Identificación del cliente seleccionado" data-credit-id={detail.id}>
      <div className={styles.identityName}><h2>{detail.clienteNombre?.trim() || "Nombre no disponible"}</h2><Badge tone={approved ? "positive" : "warning"}>{approved ? "Aprobada" : detail.review.required ? "Pendiente" : "No requerida"}</Badge></div>
      <p><span>Cédula</span><strong>{detail.clienteDocumento || "No disponible"}</strong></p>
      <p><span>Celular</span><strong>{detail.clienteTelefono || "No disponible"}</strong></p>
      <p className={styles.ally}>{[detail.aliadoNombre, detail.sedeNombre || selectedItem?.sedeNombre].filter(Boolean).join(" · ") || "Sede no disponible"}</p>
    </section>
    {props.loadingDetail ? <p role="status" className={styles.help}>Actualizando el expediente seleccionado…</p> : null}
    <div className={styles.reviewSurface} data-credit-id={detail.id}>
      <ApprovalEvidenceViewer key={detail.id} detail={detail} readOnly={props.view === "approved"} disabled={props.correctionDisabled} onUpdated={props.onUpdated} onBusyChange={props.onCorrectionBusy} />
      <aside className={styles.creditSummary} aria-label="Resumen del crédito seleccionado">
        <h2>Crédito</h2><span className={styles.summaryLabel}>Crédito autorizado</span><strong className={styles.creditAmount}>{amount(detail.creditoAutorizado)}</strong>
        {detail.manualSaleAuthorized === true ? <Badge className="mb-4 self-start">Venta manual autorizada por Central</Badge> : null}
        <dl><div><dt>Valor de la cuota</dt><dd>{amount(detail.valorCuota)}</dd></div><div><dt>Frecuencia</dt><dd>{frequency}</dd></div><div><dt>Plazo</dt><dd>{detail.numeroCuotas != null && Number.isSafeInteger(detail.numeroCuotas) && detail.numeroCuotas > 0 ? `${detail.numeroCuotas} cuotas` : "No disponible"}</dd></div><div><dt>Primer pago</dt><dd>{firstPayment(detail.fechaPrimerPago)}</dd></div></dl>
        <section className={styles.customerFile} aria-label="Expediente del cliente">
          <h3>Expediente del cliente</h3>
          <dl>{customerFacts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || "No disponible"}</dd></div>)}</dl>
          <Button variant="ghost" disabled={props.busy || props.loadingDetail || props.searching} onClick={() => { setTab("full"); setManagementOpen(true); }}><FolderOpen size={16} aria-hidden="true" />Ver expediente completo</Button>
        </section>
        <Button variant="secondary" className={styles.openManagement} disabled={props.busy || props.loadingDetail || props.searching} onClick={() => setManagementOpen(true)}><FolderOpen size={19} aria-hidden="true" />Abrir gestión</Button>
        <span className={styles.creditNumber}>Crédito {creditDisplayNumber(detail)}</span>
      </aside>
    </div>
    {detail.document.provider === "AUCO" ? props.signaturePanel : null}
    <footer className={styles.approvalFooter} aria-label="Validación para liquidación">
      <div className={styles.signatureState}><CheckCircle2 size={25} aria-hidden="true" className={detail.document.available ? styles.positive : styles.muted} /><span>{detail.document.available ? "Firma disponible" : "Firma no disponible"}</span></div>
      <div className={styles.decision}>{props.view === "pending" ? props.approvalPanel : <div className={styles.approvedState}><ShieldCheck size={20} aria-hidden="true" /><strong>Aprobación vigente</strong><span>{date(detail.review.approvedAt)}{detail.review.approvedByName ? ` · ${detail.review.approvedByName}` : ""}</span></div>}</div>
    </footer>
    <FinserSidePanel open={managementOpen} title={`Gestión · ${detail.clienteNombre}`} closeLabel="Cerrar gestión y volver a la evidencia" busy={props.busy} onClose={() => setManagementOpen(false)}>
      <div id="approval-focused-detail" tabIndex={-1} className={styles.managementIdentity}><strong>{detail.clienteNombre}</strong><span>CC {detail.clienteDocumento} · {detail.clienteTelefono || "Celular no disponible"}</span></div>
      <Tabs aria-label="Gestión del expediente" className={styles.managementTabs}>{[{ id: "management", label: "Gestión" }, { id: "document", label: "Contrato" }, { id: "full", label: "Expediente" }, { id: "history", label: "Historial" }].map(item => <button key={item.id} type="button" role="tab" aria-selected={tab === item.id} onClick={() => setTab(item.id)}>{item.label}</button>)}</Tabs>
      <div hidden={tab !== "management"} className={styles.managementSections}>{props.callPanel}{props.noveltyPanel}{detail.document.provider !== "AUCO" ? props.signaturePanel : null}</div>
      <div hidden={tab !== "document"}>{tab === "document" ? detail.document.available ? <LastPdfPagePreview auco={detail.document.provider === "AUCO"} key={`${detail.id}:${detail.review.reviewHash}:${detail.document.processUuid}:${detail.document.href}`} href={detail.document.href} folio={creditDisplayNumber(detail)} compact /> : props.documentRecoveryPanel || <EmptyState title="Contrato no disponible" description="Revisa la firma vigente antes del OK para liquidación." /> : null}</div>
      <div hidden={tab !== "full"}><dl className={styles.fullFacts}>{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || "No disponible"}{label === "Equipo" && detail.capabilities.canEditData ? <Button variant="ghost" className={styles.editReference} disabled={props.correctionDisabled} onClick={() => {
          if (dataEditorDetails.current) dataEditorDetails.current.open = true;
          dataEditor.current?.editEquipment();
        }}><Pencil size={14} aria-hidden="true" />Editar referencia</Button> : null}</dd></div>)}</dl>{props.operationLinks}
        {detail.capabilities.canEditData ? <details ref={dataEditorDetails} className={styles.editDetails}><summary><Pencil size={17} aria-hidden="true" />Editar información del expediente</summary><SharedDataCorrection key={`${detail.id}:${detail.review.reviewHash}`} editorRef={dataEditor} detail={detail} disabled={props.correctionDisabled} onUpdated={props.onUpdated} onBusyChange={props.onCorrectionBusy} onOpenHistory={() => { setHistoryVersion(value => value + 1); setTab("history"); }} /></details> : detail.capabilities.dataCorrectionBlockedReason ? <p className={styles.help}>{detail.capabilities.dataCorrectionBlockedReason}</p> : null}
      </div>
      {tab === "history" ? <SharedNoveltyHistory key={`${detail.id}:${detail.review.reviewHash}:${historyVersion}`} creditId={detail.id} evidence={detail.evidence} /> : null}
    </FinserSidePanel>
  </>;
}

export default function ApprovalEvidenceWorkspace(props: Props) {
  const [searchInput, setSearchInput] = useState({ query: props.query, text: props.query });
  const searchText = searchInput.query === props.query ? searchInput.text : props.query;
  const pendingNext = useRef<number | null>(null);
  const { items, selectedId, searchError, searching, nextCursor, onSelect } = props;
  const detail = props.detail?.id === props.selectedId ? props.detail : null;
  const selectedIndex = props.items.findIndex(item => item.id === props.selectedId);
  const total = props.counts?.[props.view] ?? props.items.length;
  const navigationDisabled = props.busy || props.searching || props.loadingDetail;
  useEffect(() => {
    const pendingId = pendingNext.current;
    if (pendingId === null) return;
    const index = items.findIndex(item => item.id === pendingId);
    if (selectedId !== pendingId || searchError) { pendingNext.current = null; return; }
    if (index >= 0 && items[index + 1]) { pendingNext.current = null; onSelect(items[index + 1].id); }
    else if (!searching && !nextCursor) pendingNext.current = null;
  }, [items, selectedId, searchError, searching, nextCursor, onSelect]);
  function nextCase() {
    if (navigationDisabled || selectedIndex < 0 || pendingNext.current !== null) return;
    const next = props.items[selectedIndex + 1];
    if (next) props.onSelect(next.id);
    else if (props.nextCursor) { pendingNext.current = props.selectedId; props.onMore(); }
  }
  return <main className={styles.main}>
    <header className={styles.header}>
      <div className={styles.brandHeading}><Link href="/dashboard/aprobaciones/centro" aria-label="Ir al Centro del analista" className={styles.logo}>
        {/* Preserve the original logo silhouette with the light-surface palette. */}
        <span role="img" aria-label="FINSER PAY" className={styles.logoMark} />
      </Link><h1>Aprobaciones</h1></div>
      <div className={styles.headerActions}>{props.selectedId ? <>
        <Button variant="secondary" disabled={props.busy} onClick={props.onBack}>Bandeja · {props.counts ? `${props.counts.pending} pendientes` : "Cargando…"}</Button>
        <div className={styles.caseNavigation}><Button variant="secondary" aria-label="Expediente anterior" disabled={navigationDisabled || selectedIndex <= 0} onClick={() => props.onSelect(props.items[selectedIndex - 1].id)}><ChevronLeft size={21} aria-hidden="true" /></Button><Button variant="secondary" aria-label="Expediente siguiente" disabled={navigationDisabled || selectedIndex < 0 || selectedIndex >= props.items.length - 1 && !props.nextCursor} onClick={nextCase}><ChevronRight size={21} aria-hidden="true" /></Button><span aria-live="polite">{selectedIndex >= 0 ? `${selectedIndex + 1} de ${total}` : "Fuera de la lista activa"}</span></div>
      </> : <Link href="/dashboard/aprobaciones/centro" className={styles.centerLink}><ArrowLeft size={17} aria-hidden="true" />Centro del analista</Link>}</div>
    </header>
    <div className={styles.body}>
      <div className={styles.controls}>
        <Tabs aria-label="Vistas de aprobaciones" className={styles.viewTabs}>{(["pending", "approved"] as const).map(view => <button key={view} type="button" role="tab" aria-selected={props.view === view} disabled={props.busy} onClick={() => props.onView(view)}>{view === "pending" ? "Pendientes" : "Aprobadas"}<span>{props.counts?.[view] ?? "—"}</span></button>)}</Tabs>
        <div className={styles.controlActions}>{props.filtersPanel}{props.onOpenSadmin ? <Button variant="secondary" disabled={props.busy} onClick={props.onOpenSadmin}><ListChecks size={17} aria-hidden="true" />Creación SADMIN</Button> : null}<Button variant="ghost" disabled={props.busy || props.searching || props.loadingDetail} onClick={props.onRefresh}><RefreshCw size={17} aria-hidden="true" />Actualizar</Button></div>
      </div>
      {props.notice ? <p role={props.notice.warning ? "alert" : "status"} className={`${styles.notice} ${props.notice.warning ? styles.warning : styles.success}`}>{props.notice.text}</p> : null}
      {props.busy ? <p role="status" className={styles.help}>Termina o cancela la acción en curso antes de cambiar de expediente.</p> : null}
      {props.searchError ? <p role="alert" className={styles.notice}>{props.searchError}<Button variant="ghost" disabled={props.busy || props.searching} onClick={props.onRefresh}>Reintentar</Button></p> : null}
      {props.selectedId ? props.detailError ? <Card className={styles.placeholder}><p role="alert">{props.detailError}</p><Button variant="secondary" onClick={props.onRetryDetail} disabled={props.busy}>Reintentar expediente</Button></Card> : detail ? <CaseReview key={detail.id} detail={detail} props={props} /> : <Card className={styles.placeholder}><LoadingState label="Cargando identidad y evidencias del expediente seleccionado…" /></Card> : <section className={styles.queue} aria-label="Bandeja de expedientes">
        <form className={styles.search} onSubmit={event => { event.preventDefault(); if (!props.busy) props.onSearch(searchText.trim()); }}><label htmlFor="approval-evidence-search" className="sr-only">Buscar por cliente, cédula, crédito, IMEI o aliado</label><Search size={20} aria-hidden="true" /><Input id="approval-evidence-search" type="search" placeholder="Nombre, cédula, crédito, IMEI o aliado" autoComplete="off" maxLength={100} value={searchText} disabled={props.busy} onChange={event => setSearchInput({ query: props.query, text: event.target.value })} /><Button type="submit" disabled={props.busy || props.searching}>Buscar</Button>{props.query ? <Button variant="ghost" disabled={props.busy} onClick={() => { setSearchInput({ query: "", text: "" }); props.onSearch(""); }}>Limpiar</Button> : null}</form>
        <div className={styles.queueHeading}><h2>Expedientes {props.view === "pending" ? "pendientes" : "aprobados"}</h2><span>{props.view === "pending" ? "Más antiguos primero" : "OK más recientes"}</span></div>
        {props.searching ? <LoadingState label="Actualizando bandeja…" /> : null}
        {!props.items.length && props.queueLoaded && !props.searching && !props.searchError ? <EmptyState title={props.query ? "Sin resultados" : props.view === "pending" ? "No hay pendientes" : "No hay aprobadas"} description="Los expedientes autorizados aparecerán en esta bandeja." /> : null}
        <ul className={styles.queueList}>{props.items.map(item => <li key={item.id}><button type="button" aria-label={`Revisar crédito ${creditDisplayNumber(item)}`} disabled={props.busy} onClick={() => props.onSelect(item.id)}><div><strong>{item.clienteNombre}</strong><span>CC {item.clienteDocumento || "No disponible"} · Crédito {creditDisplayNumber(item)}</span></div><div><span>{item.aliadoNombre}</span><small>{item.sedeNombre}</small></div><div><Badge tone={item.novelty ? "warning" : item.status === "APPROVED" ? "positive" : "neutral"}>{item.novelty?.status === "WAITING_ALLY" ? "Novedad pendiente" : item.novelty?.status === "RESPONDED" ? "Respuesta por revisar" : item.status === "APPROVED" ? "Aprobada" : "Pendiente"}</Badge><small>{date(item.fechaCredito)}</small></div><ChevronRight size={21} aria-hidden="true" /></button></li>)}</ul>
        <div className={styles.queueBottom}><span>{props.items.length} visibles{props.counts ? ` de ${total}` : ""}</span>{props.nextCursor ? <Button variant="secondary" disabled={props.busy || props.searching} onClick={props.onMore}>Cargar más expedientes</Button> : null}</div>
      </section>}
    </div>
    {props.confirmationDialog}
  </main>;
}
