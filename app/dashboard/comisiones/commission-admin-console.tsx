"use client";

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ArrowLeft, CheckCircle2, ChevronDown, ChevronRight, Download, FileCheck2, RefreshCw, Search, X } from "lucide-react";
import ConfirmDialog from "@/app/_components/finser-confirm-dialog";
import { Badge, Button, Card, DataTable, EmptyState, Input, LoadingState, PageHeader, Select, Tabs } from "@/app/_components/finser-ui";
import { COMMISSION_RECEIPT_MAX_BYTES, COMMISSION_TIME_ZONE, type AdminCommissionBag, type AdminCommissionRequest, type AdminCommissionRequestSummary } from "@/lib/commissions";
import CommissionBalances from "./commission-balances";
import styles from "./commission-admin.module.css";

const money = new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 });
const percent = new Intl.NumberFormat("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const dates = new Intl.DateTimeFormat("es-CO", { timeZone: COMMISSION_TIME_ZONE, dateStyle: "medium", timeStyle: "short" });
const months = new Intl.DateTimeFormat("es-CO", { timeZone: COMMISSION_TIME_ZONE, month: "long", year: "numeric" });
const statusLabels = { PENDING: "En trámite", PAID: "Pagada", REJECTED: "Rechazada" } as const;
const tabs = [
  { id: "requests", label: "Solicitudes de cobro" },
  { id: "bags", label: "Bolsas por aliado" },
  { id: "balances", label: "Saldos por asesor" },
] as const;

type Tab = typeof tabs[number]["id"];
type Queue = { requests: AdminCommissionRequestSummary[]; bags: AdminCommissionBag[] };
type DetailRead = { id: string; request?: AdminCommissionRequest; error?: string; loading: boolean };

const auditLabels: Record<string, string> = {
  REQUEST_CREATED: "Solicitud de cobro creada",
  REQUEST_REJECTED: "Solicitud rechazada · reserva liberada",
  PAYMENT_CONFIRMED: "Pago confirmado",
  RATE_CHANGED: "Cambio de tarifa mensual",
  CREDIT_COUNTED: "Crédito contabilizado",
  CREDIT_REMOVED: "Crédito excluido del cálculo",
  CREDIT_CHANGED: "Cambio en un crédito de respaldo",
  CREDIT_REASSIGNED: "Cambio de vendedor asignado al crédito",
  PERIOD_RECALCULATED: "Comisión mensual recalculada",
  CREDITS_RECALCULATED: "Créditos y comisión mensual recalculados",
  REQUEST_ADJUSTED: "Reserva liberada por un ajuste de créditos",
  RECEIPT_UPLOADED: "Comprobante adjuntado",
  ADJUSTMENT: "Ajuste de comisión",
};

function periodLabel(period: string) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(period) ? months.format(new Date(period + "-01T12:00:00-05:00")) : period;
}

function dateLabel(value?: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : dates.format(date);
}

function searchable(value: string) {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("es-CO");
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "No fue posible completar la operación. Intenta de nuevo.";
}

class CommissionResponseError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function readResponse(response: Response) {
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw new CommissionResponseError(payload?.error || payload?.message || "No fue posible consultar las comisiones.", response.status);
  return payload;
}

function accessLost(error: unknown) {
  return error instanceof CommissionResponseError && (error.status === 401 || error.status === 403);
}

function RequestStatus({ status }: { status: AdminCommissionRequest["status"] }) {
  return <Badge tone={status === "PAID" ? "positive" : status === "REJECTED" ? "danger" : "warning"}>{statusLabels[status]}</Badge>;
}

function bagPercentLabel(bag: AdminCommissionBag) {
  const rounded = percent.format(bag.overduePercent);
  return !bag.paused && rounded === percent.format(8) ? "Menos de 8%" : rounded + "%";
}

export function CommissionBagsTable({ bags, loading }: { bags: AdminCommissionBag[]; loading: boolean }) {
  return (
    <Card className={styles.inbox}>
      <div className={styles.sectionHeader}>
        <h2>Bolsas por aliado</h2>
        <Badge>{bags.length} {bags.length === 1 ? "aliado" : "aliados"}</Badge>
      </div>
      <details className={styles.bagHelp}>
        <summary><ChevronDown size={16} aria-hidden="true" />Regla de pausa</summary>
        <p>La bolsa se pausa cuando la mora es igual o superior al 8% de la cartera total. Se detienen las nuevas solicitudes. Las reservas anteriores se conservan y los pagos ya consignados se pueden confirmar.</p>
      </details>
      {loading ? <LoadingState label="Consultando cartera de los aliados…" /> : !bags.length ? (
        <EmptyState title="No hay bolsas de aliados para mostrar" description="Las bolsas aparecen cuando existen aliados registrados." />
      ) : (
        <DataTable className={styles.bagTableWrap}>
          <table className={styles.table}>
            <thead><tr><th scope="col">Aliado</th><th scope="col" className={styles.numeric}>Cartera en mora</th><th scope="col" className={styles.numeric}>Cartera total</th><th scope="col" className={styles.numeric}>Porcentaje de mora</th><th scope="col">Estado de la bolsa</th></tr></thead>
            <tbody>{bags.map(bag => <tr key={bag.allyId}>
              <th scope="row">{bag.allyName}</th>
              <td className={styles.numeric}>{money.format(bag.overdueBalance)}</td>
              <td className={styles.numeric}>{money.format(bag.totalBalance)}</td>
              <td className={styles.numeric}><strong>{bagPercentLabel(bag)}</strong></td>
              <td><Badge tone={bag.paused ? "warning" : "positive"}>{bag.paused ? "En pausa" : "Habilitada"}</Badge></td>
            </tr>)}</tbody>
          </table>
        </DataTable>
      )}
    </Card>
  );
}

export default function CommissionAdminConsole() {
  const [tab, setTab] = useState<Tab>("requests");
  const [balancesRevision, setBalancesRevision] = useState(0);
  const [queue, setQueue] = useState<Queue | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("PENDING");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailRead, setDetailRead] = useState<DetailRead | null>(null);
  const [revealNequi, setRevealNequi] = useState(false);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [receipt, setReceipt] = useState<File | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<"pay" | "reject" | null>(null);
  const detailRef = useRef<HTMLElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const returnFocus = useRef<HTMLButtonElement | null>(null);
  const queueRead = useRef<AbortController | null>(null);
  const detailController = useRef<AbortController | null>(null);
  const inFlight = useRef(false);
  const activeDetail = selectedId && detailRead?.id === selectedId ? detailRead : null;
  const selected = activeDetail?.request;
  const locked = busy || confirm !== null;
  const detailLocked = locked || Boolean(activeDetail?.loading || activeDetail?.error);

  const refreshQueue = useCallback(async () => {
    queueRead.current?.abort();
    const controller = new AbortController();
    queueRead.current = controller;
    setLoading(true);
    setError("");
    try {
      const data = await readResponse(await fetch("/api/admin/comisiones", { cache: "no-store", signal: controller.signal }));
      if (!Array.isArray(data?.requests) || !Array.isArray(data?.bags)) throw new Error("La respuesta de comisiones no está disponible.");
      if (!controller.signal.aborted) setQueue(data);
    } catch (failure) {
      if (controller.signal.aborted) return;
      if (accessLost(failure)) {
        detailController.current?.abort();
        setQueue(null);
        setSelectedId(null);
        setDetailRead(null);
        setRevealNequi(false);
      }
      setError(errorMessage(failure));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const onMount = new AbortController();
    queueMicrotask(() => { if (!onMount.signal.aborted) void refreshQueue(); });
    return () => {
      onMount.abort();
      queueRead.current?.abort();
      detailController.current?.abort();
    };
  }, [refreshQueue]);

  async function loadDetail(id: string, keepCurrent = false) {
    detailController.current?.abort();
    const controller = new AbortController();
    detailController.current = controller;
    setDetailRead(current => ({ id, request: keepCurrent && current?.id === id ? current.request : undefined, loading: true }));
    try {
      const data = await readResponse(await fetch("/api/admin/comisiones/" + encodeURIComponent(id), { cache: "no-store", signal: controller.signal }));
      if (data?.request?.id !== id || !Array.isArray(data.request.credits) || !Array.isArray(data.request.audit)) throw new Error("No se pudo verificar el detalle de la solicitud seleccionada.");
      if (!controller.signal.aborted) setDetailRead({ id, request: data.request, loading: false });
    } catch (failure) {
      if (controller.signal.aborted) return;
      setRevealNequi(false);
      setDetailRead({ id, loading: false, error: errorMessage(failure) });
      if (accessLost(failure)) void refreshQueue();
    }
  }

  function selectRequest(id: string, source: HTMLButtonElement) {
    if (locked || inFlight.current || id === selectedId && !activeDetail?.error) return;
    returnFocus.current = source;
    setSelectedId(id);
    setReceipt(null);
    setReason("");
    setRevealNequi(false);
    setPaymentOpen(false);
    setActionError("");
    setNotice("");
    void loadDetail(id);
    requestAnimationFrame(() => {
      const panel = detailRef.current;
      if (!panel) return;
      panel.focus({ preventScroll: true });
      if (window.matchMedia("(max-width: 1023px)").matches) panel.scrollIntoView({ block: "start" });
    });
  }

  function closeDetail(restoreFocus = true) {
    detailController.current?.abort();
    setSelectedId(null);
    setDetailRead(null);
    setRevealNequi(false);
    setActionError("");
    if (restoreFocus) requestAnimationFrame(() => {
      const button = returnFocus.current;
      if (button?.isConnected) button.focus();
      else searchRef.current?.focus();
    });
  }

  function changeTab(next: Tab) {
    if (locked) return;
    setTab(next);
    setRevealNequi(false);
  }

  function moveTabFocus(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (locked) return;
    const next = { ArrowLeft: (index + tabs.length - 1) % tabs.length, ArrowRight: (index + 1) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    changeTab(tabs[next].id);
    event.currentTarget.parentElement?.querySelectorAll("button")[next]?.focus();
  }

  function refreshVisible() {
    if (tab === "balances") {
      setBalancesRevision(value => value + 1);
      return;
    }
    void refreshQueue();
    if (tab === "requests" && selectedId) {
      setRevealNequi(false);
      void loadDetail(selectedId, true);
    }
  }

  function chooseReceipt(file: File | null) {
    setReceipt(null);
    setActionError("");
    if (!file) return;
    if (!["application/pdf", "image/png", "image/jpeg"].includes(file.type)) {
      setActionError("Adjunta un comprobante PDF, PNG o JPG.");
      return;
    }
    if (file.size === 0 || file.size > COMMISSION_RECEIPT_MAX_BYTES) {
      setActionError("El comprobante debe contener información y pesar máximo 5 MB.");
      return;
    }
    setReceipt(file);
  }

  async function submitAction() {
    if (!selected || selected.status !== "PENDING" || activeDetail?.loading || !confirm || inFlight.current) return;
    const action = confirm;
    const actionPath = "/api/admin/comisiones/" + encodeURIComponent(selected.id);
    const rejectionReason = reason.trim();
    if (action === "pay" && !receipt || action === "reject" && rejectionReason.length < 3) return;
    inFlight.current = true;
    setBusy(true);
    setActionError("");
    setNotice("");
    try {
      let response: Response;
      if (action === "pay") {
        const body = new FormData();
        body.set("receipt", receipt!);
        response = await fetch(actionPath + "/pagar", { method: "POST", body });
      } else {
        response = await fetch(actionPath + "/rechazar", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason: rejectionReason }),
        });
      }
      const result = await readResponse(response);
      const finalStatus = action === "pay" ? "PAID" : "REJECTED";
      if (result?.request?.id !== selected.id || result.request.status !== finalStatus) throw new Error("No se pudo verificar el resultado del guardado.");
      setQueue(current => current && ({ ...current, requests: current.requests.map(row => row.id === selected.id ? { ...row, status: finalStatus } : row) }));
      setDetailRead(current => current?.id === selected.id && current.request ? { ...current, request: { ...current.request, ...result.request } } : current);
      setReceipt(null);
      setReason("");
      setRevealNequi(false);
      setPaymentOpen(false);
      setBalancesRevision(value => value + 1);
      await Promise.all([refreshQueue(), loadDetail(selected.id, true)]);
      setNotice(action === "pay" ? "Pago confirmado. El comprobante ya está disponible para el vendedor." : "Solicitud rechazada. La reserva se liberó.");
    } catch (failure) {
      await Promise.all([refreshQueue(), loadDetail(selected.id, true)]);
      setActionError(errorMessage(failure));
    } finally {
      setConfirm(null);
      setBusy(false);
      inFlight.current = false;
    }
  }

  const term = searchable(search.trim());
  const requests = queue?.requests || [];
  const visible = requests.filter(request => (status === "ALL" || request.status === status)
    && (!term || searchable([request.sellerName, request.branchName, request.period, periodLabel(request.period), request.id].join(" ")).includes(term)));
  const pending = requests.filter(request => request.status === "PENDING");
  const paidAmount = requests.reduce((sum, request) => sum + (request.status === "PAID" ? request.amount : 0), 0);
  const last4 = selected?.nequi?.slice(-4) || requests.find(row => row.id === selectedId)?.nequiLast4;

  return (
    <main className={styles.main} data-request-detail={tab === "requests" && selectedId ? "open" : undefined}>
      <PageHeader className={styles.heading} eyebrow="Administración central" title="Comisiones de vendedores"
        actions={<Button variant="secondary" onClick={refreshVisible} disabled={locked || (tab !== "balances" && (loading || Boolean(activeDetail?.loading && tab === "requests")))}><RefreshCw size={17} aria-hidden="true" />Actualizar</Button>} />

      <Tabs className={styles.tabs} aria-label="Vistas de comisiones">
        {tabs.map(({ id, label }, index) => <button key={id} id={"commission-tab-" + id} role="tab" type="button"
          aria-selected={tab === id} aria-controls={"commission-panel-" + id} tabIndex={tab === id ? 0 : -1}
          disabled={locked} onClick={() => changeTab(id)} onKeyDown={event => moveTabFocus(event, index)}>{label}</button>)}
      </Tabs>

      {tab !== "balances" && error ? <p className={styles.error} role="alert">{error}</p> : null}

      <section id="commission-panel-requests" aria-labelledby="commission-tab-requests" role="tabpanel" hidden={tab !== "requests"}
        className={styles.requestsPanel} data-detail={selectedId ? "open" : undefined}>
        <dl className={styles.metrics} aria-label="Indicadores de solicitudes">
          <div><dt>Solicitudes en trámite</dt><dd>{queue ? pending.length : "—"}</dd></div>
          <div><dt>Monto reservado</dt><dd>{queue ? money.format(pending.reduce((sum, row) => sum + row.amount, 0)) : "—"}</dd></div>
          <div><dt>Pagos confirmados</dt><dd>{queue ? money.format(paidAmount) : "—"}</dd></div>
        </dl>

        {notice ? <p className={styles.notice} role="status"><CheckCircle2 size={18} aria-hidden="true" />{notice}</p> : null}
        <div className={styles.content}>
          <Card className={styles.inbox} aria-label="Lista de solicitudes de cobro">
            <div className={styles.filters}>
              <label className={styles.search}><Search size={17} aria-hidden="true" /><Input ref={searchRef} type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Buscar vendedor, sede o período" aria-label="Buscar solicitudes" /></label>
              <Select value={status} onChange={event => setStatus(event.target.value)} aria-label="Estado de las solicitudes">
                <option value="PENDING">En trámite</option><option value="PAID">Pagadas</option><option value="REJECTED">Rechazadas</option><option value="ALL">Todos los estados</option>
              </Select>
            </div>
            {!queue && loading ? <LoadingState label="Consultando solicitudes…" /> : !queue && error ? null : !visible.length ? (
              <EmptyState title="No hay solicitudes para mostrar" description="Ajusta la búsqueda o cambia el estado." />
            ) : (
              <DataTable className={styles.tableWrap}>
                <table className={styles.table + " " + styles.requestTable}>
                  <thead><tr><th scope="col">Vendedor / sede</th><th scope="col">Período</th><th scope="col" className={styles.numeric}>Monto</th><th scope="col">Estado</th></tr></thead>
                  <tbody>{visible.map(row => <tr key={row.id} data-selected={selectedId === row.id || undefined}>
                    <td className={styles.sellerCell}><button type="button" className={styles.requestButton} disabled={locked}
                      onClick={event => selectRequest(row.id, event.currentTarget)} aria-pressed={selectedId === row.id}
                      aria-label={"Revisar solicitud de " + row.sellerName + ", " + periodLabel(row.period)}>
                      <span><strong>{row.sellerName}</strong><small>{row.branchName || "Sin sede registrada"}</small></span>
                      <ChevronRight size={16} aria-hidden="true" />
                    </button></td>
                    <td className={styles.period}>{periodLabel(row.period)}</td>
                    <td className={styles.numeric}><strong>{money.format(row.amount)}</strong></td>
                    <td><RequestStatus status={row.status} /></td>
                  </tr>)}</tbody>
                </table>
              </DataTable>
            )}
          </Card>

          <section ref={detailRef} tabIndex={-1} className={styles.detail} aria-labelledby="commission-review-title" data-selected-detail={Boolean(selectedId)}>
            <header className={styles.detailHeading}>
              <h2 id="commission-review-title">Revisión de solicitud</h2>
              {selectedId ? <Button variant="ghost" className={styles.closeDetail} disabled={locked} aria-label="Volver a la lista" onClick={() => closeDetail()}>
                <ArrowLeft className={styles.backIcon} size={19} aria-hidden="true" /><span>Volver a la lista</span><X className={styles.closeIcon} size={21} aria-hidden="true" />
              </Button> : null}
            </header>

            {!selectedId ? <EmptyState title="Selecciona una solicitud" description="Aquí podrás revisar su respaldo y registrar el pago." /> : null}
            {selectedId && !selected && activeDetail?.loading ? <LoadingState label="Abriendo solicitud…" /> : null}
            {selectedId && activeDetail?.error ? <div className={styles.readError}><p className={styles.error} role="alert">{activeDetail.error}</p><Button variant="secondary" onClick={() => void loadDetail(selectedId)}>Reintentar</Button></div> : null}
            {selected ? <div key={selected.id} className={styles.review}>
              <div className={styles.identity}><h3>{selected.sellerName}</h3><p>{selected.branchName || "Sin sede registrada"}</p></div>
              <div className={styles.requestAmount}><strong>{money.format(selected.amount)}</strong><RequestStatus status={selected.status} /></div>
              <dl className={styles.metadata}>
                <div><dt>Destino</dt><dd className={styles.nequi}><span>{last4 ? "Nequi " + (revealNequi ? selected.nequi : "•••• " + last4) : "No disponible"}</span>
                  {selected.status === "PENDING" && selected.nequi ? <Button variant="ghost" disabled={detailLocked} onClick={() => setRevealNequi(value => !value)} aria-pressed={revealNequi}>{revealNequi ? "Ocultar número Nequi" : "Ver número Nequi"}</Button> : null}
                </dd></div>
                <div><dt>Período</dt><dd className={styles.period}>{periodLabel(selected.period)}</dd></div>
                <div><dt>Fecha de solicitud</dt><dd>{dateLabel(selected.createdAt)}</dd></div>
                <div><dt>Referencia</dt><dd className={styles.reference}>{selected.id}</dd></div>
                {selected.paidAt ? <div><dt>Fecha de pago</dt><dd>{dateLabel(selected.paidAt)}</dd></div> : null}
              </dl>

              <details className={styles.disclosure}>
                <summary><ChevronDown size={18} aria-hidden="true" />Créditos de respaldo <Badge>{selected.credits.length}</Badge></summary>
                {selected.credits.length ? <ul className={styles.credits}>{selected.credits.map(credit => <li key={credit.id}><strong>{credit.code || "Crédito " + credit.id}</strong><span>{dateLabel(credit.finalizedAt)}</span></li>)}</ul> : <p>Esta solicitud no tiene créditos de respaldo registrados.</p>}
              </details>

              {actionError ? <p className={styles.error} role="alert">{actionError}</p> : null}

              {selected.status === "PENDING" ? <>
                <div className={styles.payment}>
                  <Button aria-expanded={paymentOpen} aria-controls="commission-payment" disabled={detailLocked} onClick={() => setPaymentOpen(value => !value)}><FileCheck2 size={17} aria-hidden="true" />{paymentOpen ? "Cerrar registro de consignación" : "Registrar consignación"}</Button>
                  <div className={styles.paymentFields} id="commission-payment" hidden={!paymentOpen}>
                    <label className={styles.field} htmlFor="commission-receipt">Comprobante de consignación
                      <Input id="commission-receipt" type="file" accept="application/pdf,image/png,image/jpeg" disabled={detailLocked} onChange={event => chooseReceipt(event.target.files?.[0] ?? null)} />
                      <small>Obligatorio · PDF, PNG o JPG de máximo 5 MB</small>
                    </label>
                    {receipt ? <small className={styles.fileName}>Archivo seleccionado: {receipt.name}</small> : null}
                    <Button disabled={!receipt || detailLocked} onClick={() => setConfirm("pay")}>Confirmar pago de {money.format(selected.amount)}</Button>
                  </div>
                </div>
                <details className={styles.rejection}><summary>Rechazar solicitud</summary>
                  <label className={styles.field} htmlFor="commission-rejection">Motivo del rechazo
                    <textarea id="commission-rejection" className="fp-ui-input" value={reason} disabled={detailLocked} minLength={3} maxLength={1000} rows={3} onChange={event => setReason(event.target.value)} />
                    <small>Entre 3 y 1.000 caracteres. El vendedor podrá consultar el motivo.</small>
                  </label>
                  <Button variant="danger" disabled={reason.trim().length < 3 || detailLocked} onClick={() => setConfirm("reject")}>Rechazar y liberar reserva</Button>
                </details>
              </> : null}

              {selected.status === "REJECTED" ? <div className={styles.rejected}><strong>Motivo del rechazo</strong><p>{selected.rejectionReason || "Consulta el historial de la solicitud."}</p><small>El monto reservado fue liberado.</small></div> : null}
              {selected.status === "PAID" && selected.receiptFileName ? <a className={"fp-ui-button is-secondary " + styles.download} href={"/api/comisiones/solicitudes/" + encodeURIComponent(selected.id) + "/comprobante"} download><Download size={17} aria-hidden="true" />Descargar comprobante</a> : null}

              <details className={styles.disclosure}>
                <summary><ChevronDown size={18} aria-hidden="true" />Historial auditable <Badge>{selected.audit.length}</Badge></summary>
                {selected.audit.length ? <ol className={styles.audit}>{selected.audit.map(event => <li key={event.id}>
                  <strong>{auditLabels[event.action] || event.action.replaceAll("_", " ")}</strong><small>{dateLabel(event.createdAt)} · {event.actorName || "Sistema"}</small>
                  {event.detail ? <p>{event.detail}</p> : null}
                </li>)}</ol> : <p>Sin eventos adicionales.</p>}
              </details>
            </div> : null}
          </section>
        </div>
      </section>

      <section id="commission-panel-bags" aria-labelledby="commission-tab-bags" role="tabpanel" hidden={tab !== "bags"}>
        {tab === "bags" && (queue || loading) ? <CommissionBagsTable bags={queue?.bags || []} loading={loading && !queue} /> : null}
      </section>
      <section id="commission-panel-balances" aria-labelledby="commission-tab-balances" role="tabpanel" hidden={tab !== "balances"}>
        <CommissionBalances revision={balancesRevision} active={tab === "balances"} embedded />
      </section>

      {selected && confirm ? <ConfirmDialog open title={confirm === "pay" ? "Confirmar pago de comisión" : "Rechazar solicitud de cobro"}
        description={confirm === "pay" ? "Confirma que ya consignaste " + money.format(selected.amount) + " al Nequi " + selected.nequi + ". Se registrará el pago y el vendedor recibirá el comprobante." : "Se liberarán " + money.format(selected.amount) + " reservados y el vendedor podrá ver el motivo del rechazo."}
        confirmLabel={confirm === "pay" ? "Confirmar pago" : "Rechazar solicitud"} danger={confirm === "reject"} busy={busy}
        onCancel={() => { if (!inFlight.current) setConfirm(null); }} onConfirm={() => void submitAction()} /> : null}
    </main>
  );
}
