"use client";

import { ArrowLeft, LockKeyhole, RotateCw, Search } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import FinserBrand from "@/app/_components/finser-brand";
import ConfirmDialog from "@/app/_components/finser-confirm-dialog";
import { Badge, Button, Card, DataTable, EmptyState, Input, MetricCard, PageHeader, Select, Topbar } from "@/app/_components/finser-ui";
import type { ClaimCommand, ClaimLine, Registry } from "@/lib/fianza-registry";
import type { ClaimPortfolioCross } from "@/lib/fianza-registry-cross";
import { parseFianzaAmount } from "@/lib/fianzas-simulation";
import styles from "./claim-registry.module.css";

const endpoint = "/api/fianza-reclamaciones";
const statusLabel = {
  PENDIENTE_RADICACION: "Pendiente de radicación",
  EXCLUIDO: "Excluido",
  RADICADO: "Radicado",
  RECONOCIDO: "Reconocido",
  RECHAZADO: "Rechazado",
  PAGO_PARCIAL: "Pago parcial",
  PAGO_CONFIRMADO: "Pago confirmado",
} satisfies Record<ClaimLine["status"], string>;
type ClaimOperationKind = Exclude<ClaimCommand["kind"], "exclude">;
type ClaimFilter = ClaimLine["status"] | "included" | "all";
const actions = {
  file: "Registrar radicación",
  decide: "Registrar respuesta",
  payment: "Registrar pago del garante",
} satisfies Record<ClaimOperationKind, string>;
const events = {
  import: "Lote importado",
  exclude: "Crédito excluido",
  file: "Radicación registrada",
  decide: "Respuesta registrada",
  payment: "Pago del garante registrado",
} as const;
const amountLabels = { file: "Monto solicitado", decide: "Monto reconocido", payment: "Monto recibido" };
const moneyFormatter = new Intl.NumberFormat("es-CO", {
  style: "currency", currency: "COP", minimumFractionDigits: 2, maximumFractionDigits: 2,
});
const dateTimeFormatter = new Intl.DateTimeFormat("es-CO", {
  dateStyle: "medium", timeStyle: "short", timeZone: "America/Bogota",
});
const bogotaDay = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "America/Bogota" });

function money(cents: number) {
  return moneyFormatter.format(cents / 100);
}

function cutoffDay(value: string) {
  return value.length === 10 ? value : bogotaDay.format(new Date(value));
}

function cutoffLabel(value: string) {
  if (value.length === 10) return value.split("-").reverse().join("/");
  return dateTimeFormatter.format(new Date(value));
}

function canRun(line: ClaimLine, kind: ClaimOperationKind) {
  if (kind === "file") return line.status === "PENDIENTE_RADICACION";
  if (kind === "decide") return line.status === "RADICADO";
  return line.status === "RECONOCIDO" || line.status === "PAGO_PARCIAL";
}

function maximum(line: ClaimLine, kind: ClaimOperationKind) {
  if (kind === "file") return line.balance;
  if (kind === "decide") return line.filed?.amount ?? 0;
  return (line.decision?.amount ?? 0) - (line.payment?.amount ?? 0);
}

function claimAmount(value: string, kind: ClaimOperationKind) {
  return kind === "decide" && /^0(?:[.,]0{1,2})?$/.test(value.trim()) ? 0 : parseFianzaAmount(value);
}

function claimStatusTone(status: ClaimLine["status"]) {
  if (status === "PENDIENTE_RADICACION" || status === "PAGO_PARCIAL") return "warning";
  if (status === "PAGO_CONFIRMADO" || status === "RECONOCIDO") return "positive";
  if (status === "RECHAZADO") return "danger";
  return "neutral";
}

function Total({ label, children }: { label: string; children: ReactNode }) {
  return <div className={styles.total}><span>{label}</span><strong>{children}</strong></div>;
}

function PortfolioCapital({ row }: { row?: ClaimPortfolioCross["rows"][number] }) {
  if (!row) return <span className={styles.muted}>Sin cruce</span>;
  const capital = row.verifiedCapital;
  const verified = capital !== null;
  return (
    <details className={styles.reviewDetail}>
      <summary>
        {verified ? <strong>{money(capital)}</strong> : <Badge tone="warning">Por conciliar</Badge>}
        {verified && <small>Verificado</small>}
      </summary>
      <p className={styles.reviewStatus}>{row.status}</p>
      <dl className={styles.reviewFields}>
        {row.number !== null && <div><dt>Número en Cartera</dt><dd>{row.number}</dd></div>}
        {row.portfolioDays !== null && <div><dt>Mora al cruce</dt><dd>{row.portfolioDays} días</dd></div>}
        {row.portfolioOverdue !== null && <div><dt>Valor vencido en Cartera</dt><dd>{money(row.portfolioOverdue)}</dd></div>}
        {row.portfolioBalance !== null && <div><dt>Saldo contractual en Cartera</dt><dd>{money(row.portfolioBalance)}</dd></div>}
        {row.informativeCapital !== null && row.informativeCapital !== row.verifiedCapital &&
          <div><dt>Capital informativo</dt><dd>{money(row.informativeCapital)}</dd></div>}
      </dl>
      {row.notes.length > 0 && <ul className={styles.reviewNotes}>{row.notes.map((note, index) => <li key={index}>{note}</li>)}</ul>}
    </details>
  );
}

export default function ClaimRegistry({ initial, cross }: { initial: Registry; cross?: ClaimPortfolioCross | null }) {
  const [registry, setRegistry] = useState(initial);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<ClaimFilter>("included");
  const [selection, setSelection] = useState<Set<string>>(() => new Set());
  const [dialog, setDialog] = useState<ClaimOperationKind | null>(null);
  const [reference, setReference] = useState("");
  const [date, setDate] = useState("");
  const [support, setSupport] = useState("");
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const submission = useRef<{ body: string; id: string } | null>(null);
  const { batch, history, version } = registry;
  const { lines } = batch;
  const included = lines.filter(line => line.status !== "EXCLUIDO");
  const excludedCount = lines.length - included.length;
  const portfolioCross = cross?.batchId === batch.id ? cross : null;
  const portfolioByCredit = new Map(portfolioCross?.rows.map(row => [row.credit, row]));
  const linkedCount = lines.filter(line => portfolioByCredit.get(line.credit)?.linked).length;
  const verifiedCapital = included.flatMap(line => {
    const amount = portfolioByCredit.get(line.credit)?.verifiedCapital;
    return amount == null ? [] : [amount];
  });
  const pending = included.filter(line => line.status === "PENDIENTE_RADICACION").length;
  const foliosToMatch = included.filter(line => line.credit.startsWith("FC-") && !portfolioByCredit.get(line.credit)?.number).length;
  const searchTerm = query.trim().toUpperCase();
  const visible = lines.filter(line => (
    (status === "included" ? line.status !== "EXCLUIDO" : status === "all" || line.status === status)
    && (line.credit.toUpperCase().includes(searchTerm) || portfolioByCredit.get(line.credit)?.number?.includes(searchTerm))
  ));
  const selectable = visible.filter(line => line.status !== "EXCLUIDO");
  const selected = included.filter(line => selection.has(line.credit));
  const allVisibleSelected = selectable.length > 0 && selectable.every(line => selection.has(line.credit));
  const selectedAction = selected.length
    ? (Object.keys(actions) as ClaimOperationKind[]).find(kind => selected.every(line => canRun(line, kind)))
    : undefined;
  const parsed = dialog
    ? selected.map(line => ({ line, amount: claimAmount(amounts[line.credit] ?? "", dialog) }))
    : [];
  const validAmounts = !!dialog && parsed.length > 0 && parsed.every(({ line, amount }) =>
    amount !== null && amount <= maximum(line, dialog));
  const documentComplete = /^[A-Z0-9][A-Z0-9._/-]{0,79}$/i.test(reference.trim())
    && /^\d{4}-\d{2}-\d{2}$/.test(date) && !!support.trim();

  function selectVisible() {
    setSelection(old => {
      const next = new Set(old);
      for (const line of selectable) {
        if (allVisibleSelected) next.delete(line.credit);
        else next.add(line.credit);
      }
      return next;
    });
  }

  function setSelected(credit: string, checked: boolean) {
    setSelection(old => {
      const next = new Set(old);
      if (checked) next.add(credit);
      else next.delete(credit);
      return next;
    });
  }

  function openForm(kind: ClaimOperationKind) {
    setReference("");
    setDate("");
    setSupport("");
    setAmounts({});
    setError("");
    setFeedback("");
    setDialog(kind);
  }

  async function request(method: "GET" | "POST", command?: ClaimCommand) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      const body = command ? JSON.stringify(command) : null;
      if (body !== null && submission.current?.body !== body) {
        submission.current = { body, id: crypto.randomUUID() };
      }
      const response = await fetch(endpoint, {
        method,
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        ...(body !== null ? { headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": submission.current!.id,
        }, body } : {}),
      });
      const data = await response.json();
      if (!response.ok) {
        if (response.status === 409) setConflict(true);
        setError(typeof data?.error === "string" ? data.error : "No se pudo consultar el registro.");
        return;
      }
      submission.current = null;
      setRegistry(data);
      setSelection(new Set());
      setDialog(null);
      setConflict(false);
      setFeedback(method === "POST" ? "Registro guardado en el historial." : "Registro actualizado.");
    } catch {
      setError("No se pudo confirmar el resultado. Actualiza el registro antes de intentar de nuevo.");
      setConflict(true);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function save() {
    if (!dialog || !documentComplete || !validAmounts || busy || conflict) return;
    const values = Object.fromEntries(parsed.map(({ line, amount }) => [line.credit, amount!]));
    await request("POST", {
      kind: dialog, expectedVersion: version,
      creditIds: selected.map(line => line.credit), reference: reference.trim(), date,
      support: support.trim(), amounts: values,
    });
  }

  return (
    <div className={styles.workspace}>
      <Topbar className={styles.topbar}>
        <div className={styles.topbarContent}>
          <FinserBrand dark accentPay wordmarkOnly showTagline={false} />
          <span className={styles.mode}><LockKeyhole size={16} aria-hidden="true" /> Ejecución bloqueada</span>
        </div>
      </Topbar>
      <main className={styles.page}>
        <PageHeader
          className={styles.heading}
          eyebrow="Cartera"
          title="Reclamaciones de fianza"
          description="Seguimiento de garantías de Afianzamos"
          actions={<a className="fp-ui-button is-secondary" href="/dashboard/cartera"><ArrowLeft size={17} aria-hidden="true" /> Volver a Cartera</a>}
        />

        <section aria-label="Resumen del lote" className={styles.summary}>
          <div className={styles.batch}>
            <div>
              <h2>{included.length} {included.length === 1 ? "crédito" : "créditos"}{excludedCount > 0 && (included.length === 1 ? " incluido" : " incluidos")}</h2>
              <p>{batch.id} · Corte de origen {cutoffLabel(batch.asOf)} · Bogotá</p>
              {excludedCount > 0 && <p>El Excel original conserva {lines.length} créditos.</p>}
            </div>
            <div className={styles.batchStatuses}>
              <Badge tone={pending ? "warning" : "neutral"}>
                {!included.length ? "Sin créditos incluidos" : pending === included.length ? "Pendiente de radicación" : pending ? "Radicación parcial" : "En seguimiento"}
              </Badge>
              {excludedCount > 0 && <Badge>{excludedCount} {excludedCount === 1 ? "excluido" : "excluidos"}</Badge>}
            </div>
          </div>
          <div className={styles.metrics} data-cross={Boolean(portfolioCross) || undefined}>
            <MetricCard label="Pendientes de radicación" value={pending}
              detail={`de ${included.length} ${included.length === 1 ? "crédito incluido" : "créditos incluidos"}`} />
            <MetricCard className={styles.overdueMetric} label="Valor vencido" value={money(included.reduce((sum, line) => sum + line.overdue, 0))} detail="Créditos incluidos · Corte del Excel" />
            <MetricCard label="Saldo contractual" value={money(included.reduce((sum, line) => sum + line.balance, 0))} detail="Créditos incluidos · Corte del Excel" />
            {portfolioCross && <MetricCard className={styles.verifiedMetric} label="Capital verificado en Cartera"
              value={verifiedCapital.length ? money(verifiedCapital.reduce((sum, amount) => sum + amount, 0)) : "Por conciliar"}
              detail={`${verifiedCapital.length} de ${included.length} créditos incluidos con capital verificado`} />}
          </div>
        </section>

        <div className={styles.notice}>
          <strong>Seguimiento administrativo</strong>
          <span>El saldo contractual incluye otros conceptos. Confirma el capital y la cobertura antes de registrar el monto solicitado.</span>
        </div>

        <Card className={styles.panel}>
          <div className={styles.sectionHeader}>
            <div>
              <h2>Créditos del lote</h2>
              <p>Origen · {batch.source}</p>
              {portfolioCross && <>
                <p>Cruce de Cartera al {cutoffLabel(portfolioCross.asOf)} · Bogotá · {linkedCount} de {lines.length} vinculados</p>
                <p>Los días de mora, el valor vencido y el saldo contractual de la tabla corresponden al corte del Excel.</p>
              </>}
              {foliosToMatch > 0 && <p>{foliosToMatch === 1 ? "Un folio FC sigue" : `${foliosToMatch} folios FC siguen`} con número de crédito por confirmar.</p>}
            </div>
            <Button variant="secondary" disabled={busy} onClick={() => void request("GET")}>
              <RotateCw size={16} aria-hidden="true" /> Actualizar registro
            </Button>
          </div>
          {error && !dialog && <p className={styles.error} role="alert">{error}</p>}
          {feedback && <p className={styles.feedback} role="status">{feedback}</p>}
          <div className={styles.toolbar}>
            <label className={styles.field}>Buscar crédito
              <span className={styles.search}>
                <Search size={17} aria-hidden="true" />
                <Input type="search" value={query} placeholder="Número o folio" onChange={event => setQuery(event.target.value)} />
              </span>
            </label>
            <label className={styles.field}>Estado
              <Select aria-label="Estado" value={status} onChange={event => setStatus(event.target.value as ClaimFilter)}>
                <option value="included">Créditos incluidos</option>
                <option value="all">Todos los créditos de origen</option>
                {(Object.entries(statusLabel) as [ClaimLine["status"], string][]).map(([value, label]) =>
                  <option key={value} value={value}>{label}</option>)}
              </Select>
            </label>
          </div>
          <div className={styles.selection}>
            {selectable.length > 0 && (
              <label className={styles.checkbox}>
                <input type="checkbox" checked={allVisibleSelected} onChange={selectVisible} /> Seleccionar todos los visibles
              </label>
            )}
            <span className={styles.muted} role="status">{selected.length} {selected.length === 1 ? "seleccionado" : "seleccionados"} · {visible.length} {visible.length === 1 ? "visible" : "visibles"}</span>
            {selected.length > 0 && (
              <Button variant="ghost" onClick={() => setSelection(new Set())}>Limpiar selección</Button>
            )}
            {selectedAction && (
              <Button disabled={busy || conflict} onClick={() => openForm(selectedAction)}>{actions[selectedAction]}</Button>
            )}
            {selected.length > 0 && !selectedAction && <p className={styles.muted}>Selecciona créditos que admitan el mismo paso.</p>}
          </div>
          {visible.length ? (
            <DataTable className={styles.table} role="region" tabIndex={0} aria-label="Créditos de la reclamación">
              <table>
                <thead><tr>
                  <th scope="col">Crédito o folio</th>
                  <th className={styles.numeric} scope="col">Días de mora</th>
                  <th className={styles.numeric} scope="col">Valor vencido</th>
                  <th className={styles.numeric} scope="col">Saldo contractual</th>
                  {portfolioCross && <th scope="col">Capital pendiente al cruce</th>}
                  <th scope="col">Estado</th>
                </tr></thead>
                <tbody>{visible.map(line => {
                  const match = portfolioByCredit.get(line.credit);
                  return (
                    <tr key={line.credit} data-selected={selection.has(line.credit) || undefined}>
                      <th scope="row">
                        <label className={styles.checkbox}>
                          <input type="checkbox" checked={selection.has(line.credit)} disabled={line.status === "EXCLUIDO"}
                            aria-label={`Seleccionar crédito ${line.credit}`}
                            onChange={event => setSelected(line.credit, event.target.checked)} />
                          <span>{line.credit}
                            {match?.number && match.number !== line.credit && <small>Crédito {match.number}</small>}
                            {line.credit.startsWith("FC-") && !match?.number && <small>Número por confirmar</small>}
                          </span>
                        </label>
                      </th>
                      <td className={styles.numeric}>{line.daysOverdue}</td>
                      <td className={styles.numeric}>{money(line.overdue)}</td>
                      <td className={styles.numeric}>{money(line.balance)}</td>
                      {portfolioCross && <td><PortfolioCapital row={match} /></td>}
                      <td>
                        <Badge tone={claimStatusTone(line.status)}>{statusLabel[line.status]}</Badge>
                        {line.exclusion && <small className={styles.exclusionReason}>{line.exclusion.support}</small>}
                        {line.filed && <small>Radicado {line.filed.reference} · {money(line.filed.amount)}</small>}
                        {line.decision && <small>Reconocido {money(line.decision.amount)}</small>}
                        {line.payment && <small>Recibido {money(line.payment.amount)}</small>}
                      </td>
                    </tr>
                  );
                })}</tbody>
              </table>
            </DataTable>
          ) : <EmptyState title="Sin créditos para esta búsqueda" description="Cambia el número de crédito o el filtro de estado." />}
        </Card>

        <Card className={styles.panel}>
          <h2>Historial del lote</h2>
          <ol className={styles.history}>{[...history].reverse().map(event => (
            <li key={event.version}>
              <details>
                <summary><strong>{events[event.kind]}</strong> · {dateTimeFormatter.format(new Date(event.at))} · {event.actor}</summary>
                {event.kind === "import" ? <p>{lines.length} créditos incorporados desde el corte original.</p> : <>
                  <dl className={styles.eventFields}>
                    <div><dt>Referencia</dt><dd>{event.reference}</dd></div>
                    <div><dt>Fecha</dt><dd>{event.date}</dd></div>
                    <div><dt>{event.kind === "exclude" ? "Motivo de exclusión" : "Soporte"}</dt><dd>{event.support}</dd></div>
                  </dl>
                  <ul className={styles.changes}>{event.changes.map(({ credit, before, after }) => (
                    <li key={credit}>{credit} · {statusLabel[before.status]} → {statusLabel[after.status]}
                      {event.kind !== "exclude" && <> · {
                        money(event.kind === "file" ? after.filed?.amount ?? 0 : event.kind === "decide" ? after.decision?.amount ?? 0
                          : (after.payment?.amount ?? 0) - (before.payment?.amount ?? 0))
                      }</>}
                    </li>
                  ))}</ul>
                </>}
              </details>
            </li>
          ))}</ol>
        </Card>

        <div className={styles.operation}>
          <ConfirmDialog open={dialog !== null} title={dialog ? actions[dialog] : ""}
            description={`Se guardará el seguimiento de ${selected.length} ${selected.length === 1 ? "crédito" : "créditos"} en este equipo.`}
            confirmLabel="Guardar registro" confirmDisabled={!documentComplete || !validAmounts || conflict}
            busy={busy} onCancel={() => { if (!busy) { setDialog(null); if (!conflict) setError(""); } }}
            onConfirm={() => void save()}>
            {dialog && (
              <section className={styles.form}>
                <div className={styles.documentFields}>
                  <label className={styles.field}>Referencia
                    <Input value={reference} onChange={event => setReference(event.target.value)}
                      placeholder={dialog === "file" ? "Número de radicado" : "Número del documento"} maxLength={80} disabled={busy} />
                  </label>
                  <label className={styles.field}>Fecha
                    <Input type="date" min={cutoffDay(batch.asOf)} value={date}
                      onChange={event => setDate(event.target.value)} disabled={busy} />
                  </label>
                  <label className={styles.field}>Soporte
                    <Input value={support} onChange={event => setSupport(event.target.value)}
                      placeholder="Identificador del soporte" maxLength={120} disabled={busy} />
                  </label>
                </div>
                <p className={styles.muted}>{dialog === "file" ? "Ingresa el capital solicitado según la reclamación."
                  : dialog === "decide" ? "Registra el monto reconocido. Usa cero si se rechazó el crédito."
                  : "Ingresa el importe de este giro. Se registra como evidencia administrativa."}</p>
                <div className={styles.amounts}>
                  {parsed.map(({ line, amount }) => {
                    const input = amounts[line.credit] ?? "";
                    const aboveLimit = amount !== null && amount > maximum(line, dialog);
                    return (
                      <div key={line.credit} className={styles.amountRow}>
                        <div><strong>{line.credit}</strong><small>{dialog === "file" ? "Saldo al corte" : dialog === "decide" ? "Monto solicitado" : "Restante reconocido"} · {money(maximum(line, dialog))}</small></div>
                        <label className={styles.field}>{amountLabels[dialog]}
                          <Input aria-label={`Monto del crédito ${line.credit}`} inputMode="decimal" placeholder="0,00"
                            aria-invalid={!!input.trim() && (amount === null || aboveLimit)} maxLength={24} value={input} disabled={busy}
                            onChange={event => {
                              const value = event.target.value;
                              setAmounts(old => ({ ...old, [line.credit]: value }));
                            }} />
                        </label>
                        {!!input.trim() && (amount === null || aboveLimit) &&
                          <small className={styles.amountError}>{aboveLimit ? "El monto supera el límite del crédito." : "Ingresa un monto válido en COP."}</small>}
                      </div>
                    );
                  })}
                </div>
                <Total label={amountLabels[dialog]}>{money(parsed.reduce((sum, { amount }) => sum + (amount ?? 0), 0))}</Total>
                {error && <p className={styles.error} role="alert">{error}</p>}
                {conflict && <Button variant="secondary" disabled={busy} onClick={() => void request("GET")}>Actualizar registro</Button>}
              </section>
            )}
          </ConfirmDialog>
        </div>
      </main>
    </div>
  );
}
