"use client";

import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { ArrowLeft, CalendarClock, ChevronRight, ClipboardList, History, MessageSquare, Phone } from "lucide-react";
import { Badge, Button, Card, EmptyState, LoadingState, StatusPill, Tabs } from "@/app/_components/finser-ui";
import {
  CREDIT_FOLLOWUP_GROUPS,
  getPendingCreditFollowUp,
  type CreditFollowUpCounts,
  type CreditFollowUpGroup,
  type CreditPortfolioState,
  type MoraManagementEvent,
  type MoraPortfolioItem,
} from "@/lib/analyst-mora-types";
import styles from "./followup-workspace.module.css";

const groupLabels: Record<CreditFollowUpGroup, string> = {
  overdue: "Vencidos",
  today: "Hoy",
  scheduled: "Programados",
};

const emptyQueue: Record<CreditFollowUpGroup, string> = {
  overdue: "No hay seguimientos vencidos",
  today: "No hay seguimientos pendientes para hoy",
  scheduled: "No hay seguimientos programados",
};

const financialLabels: Record<CreditPortfolioState, string> = {
  EN_MORA: "En mora",
  AL_DIA: "Al día",
  PAGADO: "Pagado",
  ANULADO: "Anulado",
};

const bogotaDateTime = new Intl.DateTimeFormat("es-CO", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "America/Bogota",
});
const currency = new Intl.NumberFormat("es-CO", {
  style: "currency",
  currency: "COP",
  maximumFractionDigits: 0,
});
const integer = new Intl.NumberFormat("es-CO");

function FollowupTime({ value }: { value: string | null | undefined }) {
  const instant = value ? Date.parse(value) : NaN;
  if (!Number.isFinite(instant)) return <span>Fecha no disponible</span>;
  return <time dateTime={new Date(instant).toISOString()}>{bogotaDateTime.format(instant)}</time>;
}

function statusTone(status: CreditPortfolioState | undefined) {
  if (status === "EN_MORA") return "danger";
  if (status === "AL_DIA" || status === "PAGADO") return "positive";
  return "neutral";
}

const tabId = (group: CreditFollowUpGroup) => `portfolio-followup-${group}`;
const tabPanelId = "portfolio-followup-workspace";

export function FollowupTabs({ group, counts, disabled, onChange }: {
  group: CreditFollowUpGroup;
  counts?: Partial<CreditFollowUpCounts>;
  disabled?: boolean;
  onChange: (group: CreditFollowUpGroup) => void;
}) {
  function moveTabFocus(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = CREDIT_FOLLOWUP_GROUPS.length - 1;
    const destinations: Record<string, number> = {
      ArrowLeft: index > 0 ? index - 1 : last,
      ArrowRight: index < last ? index + 1 : 0,
      Home: 0,
      End: last,
    };
    const destination = destinations[event.key];
    if (destination === undefined) return;
    event.preventDefault();
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("[role=tab]")[destination]?.focus();
  }

  return (
    <Tabs className={styles.groupTabs} aria-label="Grupos de seguimiento">
      {CREDIT_FOLLOWUP_GROUPS.map((item, index) => (
        <button
          key={item}
          type="button"
          role="tab"
          id={tabId(item)}
          aria-selected={item === group}
          aria-controls={tabPanelId}
          tabIndex={item === group ? 0 : -1}
          disabled={disabled}
          onClick={() => onChange(item)}
          onKeyDown={(event) => moveTabFocus(event, index)}
        >
          {groupLabels[item]}
          {counts?.[item] !== undefined ? <Badge>{integer.format(counts[item])}</Badge> : null}
        </button>
      ))}
    </Tabs>
  );
}

type FollowupDetail = {
  credit: Omit<MoraPortfolioItem, "ultimaGestion">;
  history: MoraManagementEvent[];
};

type FollowupWorkspaceProps = {
  group: CreditFollowUpGroup;
  items: MoraPortfolioItem[];
  total: number;
  selectedId: number | null;
  detail: FollowupDetail | null;
  loading: boolean;
  listError: string;
  loadingDetail: boolean;
  detailError: string;
  busy: boolean;
  notice?: string;
  onSelect: (item: MoraPortfolioItem) => void;
  onBack: () => void;
  onManage: () => void;
  onRetryList: () => void;
  onRetryDetail: () => void;
  pagination?: ReactNode;
};

function LoadError({ message, onRetry, disabled }: {
  message: string;
  onRetry: () => void;
  disabled: boolean;
}) {
  return (
    <div className={styles.loadError}>
      <p role="alert">{message}</p>
      <Button variant="secondary" onClick={onRetry} disabled={disabled}>Reintentar</Button>
    </div>
  );
}

function WorkQueue({ items, selectedId, loading, listError, busy, group, total, onSelect, onRetryList, pagination }: Pick<
  FollowupWorkspaceProps, "items" | "selectedId" | "loading" | "listError" | "busy" | "group" | "total" | "onSelect" | "onRetryList" | "pagination"
>) {
  return (
    <Card className={styles.queue}>
      <section aria-labelledby="portfolio-work-queue" aria-busy={loading}>
        <header className={styles.sectionHeader}>
          <h2 id="portfolio-work-queue" tabIndex={-1}><ClipboardList aria-hidden="true" />Cola de trabajo</h2>
          {!loading && !listError ? <span>{integer.format(total)} {total === 1 ? "caso" : "casos"}</span> : null}
        </header>
        {loading ? <div className={styles.panelState}><LoadingState label="Cargando seguimientos…" /></div> : listError ? (
          <LoadError message={listError} onRetry={onRetryList} disabled={busy} />
        ) : items.length ? (
          <>
            <ul className={styles.queueList}>
              {items.map((item) => (
                <li key={item.id}>
                  <button
                    className={styles.queueItem}
                    type="button"
                    aria-pressed={selectedId === item.id}
                    data-followup-credit={item.id}
                    onClick={() => onSelect(item)}
                    disabled={busy}
                  >
                    <strong>{item.clienteNombre}</strong>
                    <span className={styles.creditNumber}>Crédito {item.numeroCreditoVisible}</span>
                    <span className={styles.queueDate}>
                      <CalendarClock aria-hidden="true" />
                      <FollowupTime value={item.ultimaGestion?.nextFollowUpAt} />
                    </span>
                    <ChevronRight className={styles.queueArrow} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
            {pagination ? <div className={styles.pagination}>{pagination}</div> : null}
          </>
        ) : <EmptyState className={styles.panelState} title={emptyQueue[group]} description="Cambia de grupo o ajusta los filtros para buscar otros créditos." />}
      </section>
    </Card>
  );
}

function RecentActivity({ history }: { history: MoraManagementEvent[] }) {
  const ordered = [...history].sort((a, b) => (
    (Date.parse(b.actedAt) || 0) - (Date.parse(a.actedAt) || 0) ||
    (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0)
  ));

  return (
    <section className={styles.activity} aria-labelledby="portfolio-recent-activity">
      <h3 id="portfolio-recent-activity"><History aria-hidden="true" />Actividad reciente</h3>
      {ordered.length ? (
        <ol className={styles.activityList}>
          {ordered.slice(0, 6).map((event) => {
            const Icon = event.action === "LLAMADA" ? Phone : event.action === "MSJ_TEXTO" || event.action === "WHATSAPP" ? MessageSquare : ClipboardList;
            return (
              <li key={event.id}>
                <span className={styles.activityIcon}><Icon aria-hidden="true" /></span>
                <div>
                  <strong>{event.result}</strong>
                  <span className={styles.activityMeta}>
                    <FollowupTime value={event.actedAt} />
                    <span>{event.responsibleName || "Responsable no disponible"}</span>
                  </span>
                </div>
              </li>
            );
          })}
        </ol>
      ) : <p className={styles.muted}>Sin gestiones registradas.</p>}
    </section>
  );
}

function CreditPreview({ credit, history, notice, busy, onManage }: FollowupDetail & {
  notice?: string;
  busy: boolean;
  onManage: () => void;
}) {
  const next = getPendingCreditFollowUp(history[0]);
  const reason = next?.comment?.trim() || next?.result;
  const status = credit.estadoCartera;

  return (
    <>
      <header className={styles.creditHeader}>
        <div>
          <h2>{credit.clienteNombre}</h2>
          <p className={styles.creditNumber}>Crédito {credit.numeroCreditoVisible}</p>
        </div>
        <Button onClick={onManage} disabled={busy}><ClipboardList aria-hidden="true" />Gestionar crédito</Button>
      </header>
      {notice ? <p className={styles.notice} role="status">{notice}</p> : null}
      <dl className={styles.creditFacts}>
        <div>
          <dt>Estado de cartera</dt>
          <dd><StatusPill tone={statusTone(status)}>{status ? financialLabels[status] : "Estado no disponible"}</StatusPill></dd>
        </div>
        <div>
          <dt>Saldo pendiente</dt>
          <dd className={styles.balance}>{typeof credit.saldoPendiente === "number" && Number.isFinite(credit.saldoPendiente) ? currency.format(credit.saldoPendiente) : "No disponible"}</dd>
        </div>
        {status === "EN_MORA" && credit.diasMora > 0 ? (
          <div><dt>Días en mora</dt><dd className={styles.overdue}>{integer.format(credit.diasMora)}</dd></div>
        ) : null}
      </dl>
      <section className={styles.nextContact} aria-labelledby="portfolio-next-contact">
        <CalendarClock className={styles.nextIcon} aria-hidden="true" />
        <div>
          <h3 id="portfolio-next-contact">Próxima gestión</h3>
          {next ? (
            <>
              <strong><FollowupTime value={next.nextFollowUpAt} /></strong>
              <p>{reason || "Sin motivo registrado"}</p>
            </>
          ) : <p>Sin seguimiento pendiente.</p>}
        </div>
      </section>
      <RecentActivity history={history} />
    </>
  );
}

export default function FollowupWorkspace(props: FollowupWorkspaceProps) {
  const { group, selectedId, detail, loadingDetail, detailError, busy, notice, onBack, onManage, onRetryDetail } = props;
  const queueRegion = useRef<HTMLDivElement>(null);
  const detailRegion = useRef<HTMLElement>(null);
  const previousSelection = useRef<number | null>(null);
  const selected = detail?.credit.id === selectedId ? detail : null;
  const creditHistory = selected?.history.filter((event) => event.creditoId === selected.credit.id) ?? [];

  useEffect(() => {
    const previousId = previousSelection.current;
    previousSelection.current = selectedId;
    if (!window.matchMedia("(max-width: 760px)").matches) return;
    if (selectedId) {
      detailRegion.current?.focus();
    } else if (previousId) {
      const queue = queueRegion.current;
      const target = queue?.querySelector<HTMLElement>(`[data-followup-credit="${previousId}"]`)
        ?? queue?.querySelector<HTMLElement>("#portfolio-work-queue");
      target?.focus();
    }
  }, [selectedId]);

  return (
    <div className={styles.workspace} id={tabPanelId} role="tabpanel" aria-labelledby={tabId(group)} data-selected={selectedId !== null}>
      <div ref={queueRegion} className={styles.queueColumn}><WorkQueue {...props} /></div>
      <Card className={styles.detailColumn}>
        <section ref={detailRegion} className={styles.detail} tabIndex={-1} aria-label="Detalle del crédito seleccionado" aria-busy={loadingDetail}>
          {selectedId ? (
            <Button variant="ghost" className={styles.mobileBack} onClick={onBack} disabled={busy}>
              <ArrowLeft aria-hidden="true" />Volver a la cola
            </Button>
          ) : null}
          {loadingDetail ? <LoadingState label="Cargando detalle del crédito…" /> : detailError ? (
            <LoadError message={detailError} onRetry={onRetryDetail} disabled={busy} />
          ) : selected ? (
            <CreditPreview credit={selected.credit} history={creditHistory} notice={notice} busy={busy} onManage={onManage} />
          ) : (
            <div className={styles.selectCredit}>
              <span className={styles.selectIcon}><ClipboardList aria-hidden="true" /></span>
              <EmptyState title="Selecciona un crédito" description="Consulta su próxima gestión y actividad reciente." />
            </div>
          )}
        </section>
      </Card>
    </div>
  );
}
