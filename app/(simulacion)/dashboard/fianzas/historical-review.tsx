import { useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Copy, Download, ListChecks } from "lucide-react";
import { Badge, Button, Card, DataTable, EmptyState, Input, MetricCard, ProgressBar, Select } from "@/app/_components/finser-ui";
import FinserSidePanel from "@/app/_components/finser-side-panel";
import {
  FIANZA_ALLY_FROM, type FianzaHistorical, type FianzaHistoricalRow as Row, type summarizeFianzaHistorical,
} from "@/lib/fianzas-historical";
import { comparisonForCredit, type FianzaEvidence } from "@/lib/fianzas-evidence";
import { compareReceiptBatch, receiptTemplate } from "@/lib/fianzas-receipt-batch";
import type { FianzaSnapshot } from "@/lib/fianzas-simulation";
import { Figure, money } from "./fianza-figures";
import styles from "./fianzas.module.css";

const estimates = {
  noSchedule: "Sin tabla de amortización", partial: "Cuota parcial", revised: "Plan revisado",
  other: "Otra asignación estimada", none: "Sin estimación",
};
const holds = { none: "Sin retención", ally: "Cruce de aliado", payment: "Revisar pago", support: "Falta soporte" };
const filters: Record<string, { label: string; match: (r: Row) => boolean }> = {
  all: { label: "Toda la cartera", match: () => true },
  held: { label: "Fianza retenida", match: r => r.hold !== "none" },
  support: { label: "Retención por soporte", match: r => r.hold === "support" },
  estimated: { label: "Fianza estimada", match: r => r.estimated > 0 },
  legacy: { label: "Aliados · antes de septiembre de 2026", match: r => !!r.countBefore },
  current: { label: "Aliados · desde septiembre de 2026", match: r => !!r.countAfter },
  digital: { label: "Pagos electrónicos", match: r => r.digital },
  invalid: { label: "Caja, fecha, origen o duplicidad", match: r => r.invalid || r.test },
  rounding: { label: "Diferencias de redondeo", match: r => !!r.rounding },
  warranty: { label: "Equipos en garantía", match: r => r.warranty },
};
type Summary = ReturnType<typeof summarizeFianzaHistorical>;
const pageSize = 25;
const total = (rows: Row[], key: "documented" | "estimated") => rows.reduce((n, r) => n + r[key], 0);
const compare = (row: Row, groups: Map<number, FianzaEvidence[]>) => comparisonForCredit(row, groups.get(row.id) ?? []);
function comparisons(rows: Row[], receipts: FianzaEvidence[]) {
  const groups = new Map<number, FianzaEvidence[]>();
  for (const item of receipts) {
    if (!groups.has(item.creditId)) groups.set(item.creditId, []);
    groups.get(item.creditId)!.push(item);
  }
  const compared = rows.filter(r => groups.has(r.id)).map(r => ({ id: r.id, ...compare(r, groups) }));
  const incomplete = compared.filter(c => !c.complete).length;
  const differences = compared.filter(c => c.difference !== null && c.difference !== 0).length;
  return { groups, compared, incomplete, differences };
}

function ExcelTemplate({ rows, receipts, single }: { rows: Row[]; receipts: FianzaEvidence[]; single: boolean }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [feedback, setFeedback] = useState("");
  const { pending, count, unavailable, tsv } = useMemo(() => receiptTemplate(rows, receipts), [rows, receipts]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(tsv);
      setFeedback("Plantilla copiada. Pégala en una hoja de uso restringido.");
    } catch {
      field.current?.focus();
      field.current?.select();
      setFeedback("Copia el texto seleccionado con el teclado o el menú del dispositivo.");
    }
  }
  return <details className={styles.event}>
    <summary>Plantilla para Excel</summary>
    <p>{single ? "Solo este crédito." : "Incluye todas las páginas del filtro actual."} Abonos pendientes con fecha y valor · {pending}.</p>
    {!!unavailable && <p role="alert">Fuera de la plantilla por datos incompletos · {unavailable}. Revisa los abonos en el detalle del crédito.</p>}
    {!!count && <>
      <p>Pega en Excel como texto. Conserva el encabezado y las primeras cuatro columnas.
        Completa la referencia y los cinco conceptos según el recibo. Escribe 0 donde corresponda.
        Deja las dos columnas de cruce vacías si no aplican.</p>
      {pending > count && <p>Se incluyen los primeros {count} abonos. Después de compararlos podrás copiar los siguientes.</p>}
      <textarea ref={field} readOnly rows={3} aria-label="Plantilla de abonos pendientes" value={tsv} wrap="off"
        spellCheck={false} onFocus={e => e.currentTarget.select()} />
      <Button variant="secondary" onClick={copy}><Copy size={16} /> Copiar plantilla</Button>
      <p role="status">{feedback}</p>
    </>}
  </details>;
}

function CreditFacts({ row, items, isOverdue }: { row: Row; items: FianzaEvidence[]; isOverdue: boolean }) {
  const check = comparisonForCredit(row, items);
  const receipts = new Map(items.map(e => [e.paymentId, e]));
  return <>
    <Badge tone={row.hold === "none" ? "neutral" : "warning"}>{holds[row.hold]}</Badge>
    <dl className={styles.figures}>
      <Figure label="Total recaudado" value={row.collected} />
      <Figure label="Fianza documentada" value={row.documented} />
      <Figure label={estimates[row.estimate]} value={row.estimated} />
      <Figure label="Aporte provisional" value={row.hold === "none" ? row.documented : 0} highlight />
    </dl>
    <p>{row.signed ? "Firma registrada. Verifica el contenido del expediente." : "Verifica el contrato, el pagaré y la evidencia de firma."}
      {isOverdue && (row.deviceLocked ? " Bloqueo por mora registrado." : " Verifica el dispositivo. No figura bloqueo por mora.")}
      {row.theftLocked && " Debe conservarse el bloqueo por robo."}
      {row.warranty && " Garantía de equipo abierta."}</p>
    {row.estimated > 0 && <p>Contrasta los recibos con la amortización original y las revisiones del plan. Se excluye la parte estimada.</p>}
    {row.test && <p>Verifica el origen por posible prueba o duplicidad.</p>}
    {row.digital && <p>Compara los pagos electrónicos pendientes con los comprobantes del proveedor.</p>}
    {row.invalid && <p>Hay abonos por verificar. Coteja la fecha, la sede, el ingreso de caja y el origen.</p>}
    {row.rounding && <div className={styles.hint}>
      <h3>Diferencias por componente</h3>
      <dl className={styles.figures}>
        <Figure label="Capital" value={row.rounding.capital} />
        <Figure label="Fianza" value={row.rounding.surety} />
        <Figure label="Seguro" value={row.rounding.insurance} />
      </dl>
      <p>{row.rounding.explained ? "La diferencia desaparece al redondear al final." : "La diferencia persiste al redondear al final."} El crédito conserva sus restricciones.</p>
    </div>}
    <div className={styles.event}>
      <h3>Abonos del corte · {row.payments.length}</h3>
      {row.payments.map(p => <div className={styles.receipt} key={p.id}>
        <div><strong>#{p.id} · {p.day || "Fecha pendiente"}</strong><small>
          {p.reconciled ? "Caja y origen conciliados" : "Verificar caja, fecha y canal"}
          {p.allyPending && (p.day && p.day < FIANZA_ALLY_FROM ? " · Cruce histórico" : " · Cruce pendiente")}
          {receipts.has(p.id) && " · Comparado con " + receipts.get(p.id)?.reference}
        </small></div><strong>{money(p.amount)}</strong>
      </div>)}
      {!!items.length && <div role="status" className={styles.hint}>
        <strong>Abonos comparados · {check.count} de {row.payments.length}</strong>
        <p>Fianza según recibos · {money(check.sum)}. Referencias de cruce aportadas · {check.settlements}.</p>
        <p>{check.difference === null ? "Completa todos los abonos para calcular la diferencia." :
          check.difference === 0 ? "Los recibos coinciden con la fianza atribuida." :
          "Diferencia frente a la fianza atribuida · " + money(check.difference)}</p>
      </div>}
    </div>
  </>;
}

export default function HistoricalReview({ snapshot, history, summary: s, actorId, onCompare }: {
  snapshot: FianzaSnapshot; history: FianzaHistorical; summary: Summary; actorId: number;
  onCompare: (receiptCount: number, unresolved: number) => void;
}) {
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [sheet, setSheet] = useState<Row | "batch" | null>(null);
  const [input, setInput] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [batches, setBatches] = useState<number[]>([]);
  const [{ receipts, groups, compared, incomplete, differences }, setReview] = useState(() => ({
    receipts: [] as FianzaEvidence[], ...comparisons(history.rows, []),
  }));
  const overdue = useMemo(() => new Set(snapshot.credits.map(c => c.id)), [snapshot]);
  const paymentCount = useMemo(() => history.rows.reduce((n, row) => n + row.payments.length, 0), [history.rows]);
  const rows = useMemo(() => [...history.rows].sort((a, b) =>
    Number(a.hold === "none") - Number(b.hold === "none") || b.estimated - a.estimated || a.id - b.id), [history.rows]);
  const estimatesByType = useMemo(() => Object.entries(estimates).filter(([key]) => key !== "none")
    .map(([key, label]) => ({ key, label, rows: rows.filter(r => r.estimate === key) })), [rows]);
  const visible = useMemo(() => rows.filter(r => (!query.trim() || String(r.id).includes(query.trim())) &&
    (filter === "compared" ? groups.has(r.id) :
      filter === "pending" ? r.payments.length > (groups.get(r.id)?.length ?? 0) :
      filter === "differences" ? !!compare(r, groups).difference :
      filter === "device" ? overdue.has(r.id) && !r.deviceLocked : filters[filter].match(r))),
    [rows, query, filter, groups, overdue]);
  const last = Math.max(0, Math.ceil(visible.length / pageSize) - 1);
  const credit = sheet === "batch" ? null : sheet;
  const held = s.documented - s.base;
  function changeBatch(next: FianzaEvidence[], sizes: number[]) {
    const review = comparisons(history.rows, next);
    setReview({ receipts: next, ...review });
    setBatches(sizes);
    onCompare(next.length, review.incomplete + review.differences);
    if (["compared", "pending", "differences"].includes(filter)) setPage(0);
  }
  function show(next: typeof sheet) {
    setSheet(next);
    setInput("");
    setError("");
    setMessage("");
  }
  function submit() {
    setMessage("");
    try {
      const result = compareReceiptBatch(history, receipts, input, credit?.id);
      if (result.length !== receipts.length) changeBatch(result, [...batches, receipts.length]);
      setMessage(result.length === receipts.length ? "Estos recibos ya estaban comparados." :
        "Abonos incorporados a la comparación local · " + (result.length - receipts.length));
      setError("");
      setInput("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Revisa los recibos del lote.");
    }
  }
  function download() {
    const report = {
      mode: "SIMULACION", certified: false, executable: false, authorizedAmount: 0,
      asOf: snapshot.asOf, actorId, currency: "COP", unit: "CENTAVOS", summary: s,
      allyFrom: FIANZA_ALLY_FROM, historical: history, evidence: receipts, comparison: compared,
    };
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([JSON.stringify(report)], { type: "application/json" }));
    link.download = "FINSERPAY-conciliacion-" + snapshot.asOf.slice(0, 10) + ".json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }

  return <>
    <section className={styles.metrics} aria-label="Conciliación histórica del corte">
      <MetricCard className={styles.fund} label="Base prudente" value={money(s.base)} detail="Solo para simulación" />
      <MetricCard label="Fianza documentada" value={money(s.documented)} detail="Antes de retenciones" />
      <MetricCard label="Fianza estimada" value={money(s.estimated)} detail="Excluida de la base" />
      <MetricCard label="En revisión" value={money(held)} detail="Retenciones sin duplicados" />
    </section>
    <Card className={styles.panel}>
      <div className={styles.between}>
        <h2>Composición del fondo al corte</h2>
        <div className={styles.controls}>
          <Button variant="secondary" onClick={download}><Download size={16} /> Descargar conciliación JSON</Button>
        </div>
      </div>
      <div className={styles.columns}>
        <section>
          <h3>De la fianza histórica a la base</h3>
          <dl className={styles.figures}>
            <Figure label="Total atribuido" value={s.documented + s.estimated} />
            <Figure label="Estimaciones" value={-s.estimated || 0} />
            <Figure label="Revisión de pagos" value={-s.paymentHold || 0} />
            <Figure label="Cruces con aliados" value={-s.allyHold || 0} />
            <Figure label="Soporte de firma" value={-s.supportHold || 0} />
            <Figure label="Base prudente" value={s.base} highlight />
          </dl>
          <p>Cada crédito aporta una sola retención, en el orden indicado.</p>
        </section>
        <section>
          <h3>Estimaciones por causa</h3>
          <dl className={styles.figures}>
            {estimatesByType.map(g => <Figure key={g.key} label={g.label + " · " + g.rows.length} value={total(g.rows, "estimated")} />)}
            <Figure label="Importe excluido" value={s.estimated} highlight />
          </dl>
          <p>Créditos con diferencias de redondeo · {s.roundingCredits}. Revisa cada componente en el detalle.</p>
        </section>
        <section>
          <h3>Abonos por cruzar con aliados</h3>
          <dl className={styles.figures}>
            <Figure label={"Antes del 01/09/2026 · " + s.countBefore} value={s.allyBefore} />
            <Figure label={"Desde el 01/09/2026 · " + s.countAfter} value={s.allyAfter} />
            <Figure label="Total de abonos con fecha" value={s.allyBefore + s.allyAfter} highlight />
          </dl>
          <p>Coteja los períodos históricos con sus soportes y los posteriores con la liquidación pagada. El monto de los abonos incluye todos los conceptos.</p>
        </section>
      </div>
      <details className={styles.event}>
        <summary>Abonos fuera de cartera · {history.excluded.length} · {money(s.excludedAmount)}</summary>
        <p>Verifica la devolución o el traslado de estos abonos. Una compensación al aliado no acredita la devolución al cliente. Los importes quedan fuera del fondo.</p>
        {history.excluded.map(e => <div className={styles.receipt} key={e.paymentId}>
          <span>Crédito {e.id} · Abono #{e.paymentId}</span><strong>{money(e.amount)}</strong>
        </div>)}
      </details>
    </Card>
    <Card className={styles.panel}>
      <div className={styles.between}>
        <h2>Conciliación por crédito</h2>
        <Button onClick={() => show("batch")} disabled={!paymentCount}><ListChecks size={17} /> Comparar recibos</Button>
      </div>
      <p>La comparación y el informe incluyen el corte original. Ninguna referencia cambia saldos ni libera retenciones.</p>
      {paymentCount ? <>
        <div className={styles.between}>
          <p role="status" className={styles.selection}>Abonos comparados del corte · {receipts.length} de {paymentCount}.
            {" "}Créditos con comparación parcial · {incomplete}. Créditos con diferencia · {differences}.</p>
          {!!receipts.length && <Button variant="ghost"
            onClick={() => changeBatch(receipts.slice(0, batches.at(-1)), batches.slice(0, -1))}>Deshacer último lote</Button>}
        </div>
        <ProgressBar label="Avance de la comparación de abonos" value={100 * receipts.length / paymentCount} />
      </> : <p>El corte no incluye abonos para comparar.</p>}
      <div className={styles.auditFilters}>
        <Input aria-label="Buscar ID histórico" placeholder="Buscar ID del crédito" value={query}
          type="search" inputMode="numeric" onChange={e => { setPage(0); setQuery(e.target.value); }} />
        <Select aria-label="Filtrar conciliación histórica" value={filter} onChange={e => { setPage(0); setFilter(e.target.value); }}>
          {Object.entries(filters).map(([key, v]) => <option key={key} value={key}>{v.label}</option>)}
          <option value="device">Mora sin bloqueo registrado</option>
          <option value="pending">Con recibos pendientes</option>
          <option value="differences">Con diferencias en recibos</option>
          <option value="compared">Con recibos comparados</option>
        </Select>
      </div>
      <p className={styles.selection} aria-live="polite">Créditos · {visible.length} · Documentada {money(total(visible, "documented"))} · Estimada {money(total(visible, "estimated"))}</p>
      {visible.length ? <DataTable className={styles.table}>
        <table aria-label="Detalle histórico por crédito">
          <thead><tr><th>ID</th><th>Revisión</th><th>Documentada</th><th>Estimada</th><th>Recibos</th></tr></thead>
          <tbody>{visible.slice(page * pageSize, (page + 1) * pageSize).map(r => {
            const check = compare(r, groups);
            return <tr key={r.id}>
              <td><strong>#{r.id}</strong><small>{r.payments.length === 1 ? "1 abono" : r.payments.length + " abonos"}</small></td>
              <td><Badge tone={r.hold === "none" ? "neutral" : "warning"}>{holds[r.hold]}</Badge>
                {r.rounding && <small>Redondeo por verificar</small>}
                {r.digital && <small>Pago electrónico pendiente</small>}
                {r.estimate !== "none" && <small>{estimates[r.estimate]}</small>}</td>
              <td data-label="Documentada">{money(r.documented)}</td><td data-label="Estimada">{money(r.estimated)}</td>
              <td><Button variant="secondary" aria-label={"Ver crédito " + r.id} onClick={() => show(r)}>Ver detalle</Button>
                {!!check.count && <small>{!check.complete ? "Comparación parcial" : check.difference ? "Diferencia " + money(check.difference) : "Coincide"}</small>}</td>
            </tr>;
          })}</tbody>
        </table>
      </DataTable> : <EmptyState title="Sin resultados" description="Prueba otro ID o cambia el filtro." />}
      {last > 0 && <div className={styles.pagination}>
        <Button variant="secondary" disabled={!page} onClick={() => setPage(page - 1)}><ArrowLeft size={16} /> Anterior</Button>
        <span>{page + 1} / {last + 1}</span>
        <Button variant="secondary" disabled={page >= last} onClick={() => setPage(page + 1)}>Siguiente <ArrowRight size={16} /></Button>
      </div>}
    </Card>
    <FinserSidePanel open={sheet !== null} title={credit ? "Crédito #" + credit.id : "Comparar recibos"} onClose={() => show(null)}>
      {credit && <CreditFacts row={credit} items={groups.get(credit.id) ?? []} isOverdue={overdue.has(credit.id)} />}
      {(!credit || credit.payments.length > 0) && <section className={styles.paste}>
        <h3>Comparación local por abono</h3>
        <p>Pega hasta 2.000 recibos por lote. Usa códigos internos sin datos personales e importes en pesos sin separador de miles.</p>
        <ExcelTemplate key={receipts.length} receipts={receipts} rows={credit ? [credit] : visible} single={!!credit} />
        <details className={styles.event}>
          <summary>Formato sin encabezado</summary>
          <p>Separa los campos con tabulaciones o punto y coma. Usa una fila por recibo.</p>
          <p><strong>Crédito · Abono · Fecha (AAAA-MM-DD) · Referencia · Capital · Interés · Fianza · Seguro · Otros</strong></p>
          <p>Para cruces de aliado puedes añadir dos columnas finales con el código de liquidación y el importe de ese abono.</p>
        </details>
        <label className={styles.field}>Recibos al corte
          <textarea rows={4} autoComplete="off" spellCheck={false} value={input}
            placeholder="21;51;2026-09-01;REC-51;50000;10000;35000;5000;0"
            onChange={e => { setInput(e.target.value); setError(""); setMessage(""); }} />
        </label>
        {error && <p role="alert" className={styles.warning}>{error} Se descartó todo el lote.</p>}
        {message && <p role="status">{message}</p>}
        <Button disabled={!input.trim()} onClick={submit}>Comparar lote</Button>
        <p>Agregar o deshacer un lote invalida la aprobación de prueba. El fondo y la cartera permanecen intactos.</p>
      </section>}
    </FinserSidePanel>
  </>;
}
