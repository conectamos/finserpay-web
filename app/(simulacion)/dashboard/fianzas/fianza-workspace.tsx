"use client";

import { useMemo, useRef, useState } from "react";
import { ArrowLeft, Calculator, ClipboardCheck, Files, LockKeyhole, RotateCcw, Scale } from "lucide-react";
import ConfirmDialog from "@/app/_components/finser-confirm-dialog";
import { Badge, Button, Card, DataTable, EmptyState, Input, PageHeader, Select, Tabs } from "@/app/_components/finser-ui";
import {
  MAX_FIANZA_CREDITS, fianzaBlock, parseFianzaAmount, quoteFianza, simulateFianza,
  fianzaDeviceReview, fianzaMoraProjection, simulateFianzaRecovery, startFianzaScenario, validFianzaReceipt,
  type FianzaCredit, type FianzaSelection, type FianzaSnapshot,
} from "@/lib/fianzas-simulation";
import { dateLabel, Figure, History, Indicators, money, QuoteDetails } from "./fianza-figures";
import { buildFianzaPreflight, sameFianzaPreflight } from "@/lib/fianzas-preflight";
import FundReview from "./fund-review";
import CutControl from "./cut-control";
import HistoricalReview from "./historical-review";
import Certification from "./certification";
import Claims from "./claims";
import { summarizeFianzaHistorical } from "@/lib/fianzas-historical";
import styles from "./fianzas.module.css";

const areas = [
  { key: "simulation", title: "Simulador", Icon: Calculator },
  { key: "historical", title: "Conciliación histórica", Icon: Scale },
  { key: "certification", title: "Certificación", Icon: ClipboardCheck },
  { key: "claims", title: "Reclamaciones", Icon: Files },
] as const;
type Area = typeof areas[number]["key"];

const tabs = { ordinary: "Mora ordinaria", pending: "Mora Fianza", recovered: "Recuperado Fianza" };
const deviceLabels = {
  CONSERVAR_BLOQUEO_ROBO: "Conservar el bloqueo por robo",
  VERIFICAR_DISPOSITIVO: "Verificar las restricciones del dispositivo",
  REVISAR_LIBERACION: "Revisar la liberación por mora",
  CONSERVAR_RESTRICCIONES: "Conservar las restricciones por mora",
};
type Tab = keyof typeof tabs;
type Dialog = "coverage" | "reset" | FianzaCredit | null;

async function verifyBatch(snapshot: FianzaSnapshot, ids: number[]): Promise<string> {
  const original = buildFianzaPreflight(snapshot, ids);
  const response = await fetch("/api/fianzas/prevalidar", {
    method: "POST", cache: "no-store", credentials: "same-origin", redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }), signal: AbortSignal.timeout(40_000),
  });
  if (!response.ok) throw new Error("No fue posible validar el corte.");
  const current = await response.json();
  if (!sameFianzaPreflight(original, current)) throw new Error("El lote cambió.");
  return current.asOf;
}

export default function FianzaWorkspace({ snapshot, initialSelection, actorId }: {
  snapshot: FianzaSnapshot; initialSelection: FianzaSelection; actorId: number;
}) {
  const [scenario, setScenario] = useState(() => startFianzaScenario(snapshot));
  const [area, setArea] = useState<Area>("simulation");
  const summary = useMemo(() => snapshot.historical ? summarizeFianzaHistorical(snapshot) : null, [snapshot]);
  const records = useMemo(() => new Map(snapshot.historical?.rows.map(c => [c.id, c])), [snapshot]);
  const [selection, setSelection] = useState(initialSelection);
  const [tab, setTab] = useState<Tab>("ordinary");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [dialog, setDialog] = useState<Dialog>(null);
  const [reason, setReason] = useState("");
  const [payment, setPayment] = useState("");
  const [receipt, setReceipt] = useState("");
  const [feedback, setFeedback] = useState("");
  const [reviewError, setReviewError] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [resetIndex, setResetIndex] = useState(0);
  const [comparison, setComparison] = useState({ receiptCount: 0, unresolvedCredits: 0, revision: 0 });
  const ordinary = tab === "ordinary";
  const { ids } = selection;
  const count = ids.length === 1 ? "1 crédito seleccionado" : ids.length + " créditos seleccionados";
  const selected = new Set(ids);
  const { pending } = scenario;
  const groups = fianzaMoraProjection(snapshot.credits, pending).central;
  const eligible = new Set(groups.ordinary.filter(c => !fianzaBlock(c)).map(c => c.id));
  const deviceReview = new Set([...eligible].filter(id =>
    fianzaDeviceReview(records.get(id)).action !== "CONSERVAR_RESTRICCIONES"));
  const checkDevices = ids.filter(id => deviceReview.has(id));
  const blocked = ids.filter(id => !eligible.has(id));
  const visible = groups[tab].filter(c => {
    if (!(c.number + " " + c.id).toLowerCase().includes(search.trim().toLowerCase())) return false;
    if (filter === "selected") return selected.has(c.id);
    if (filter === "review") return !eligible.has(c.id);
    if (filter === "warranty") return c.openWarranty;
    if (filter === "locked") return eligible.has(c.id) && !deviceReview.has(c.id);
    if (filter === "device") return deviceReview.has(c.id);
    return filter !== "eligible" || eligible.has(c.id);
  }).sort((a, b) => Number(eligible.has(b.id)) - Number(eligible.has(a.id)) || b.daysOverdue - a.daysOverdue);
  const available = visible.filter(c => eligible.has(c.id) && !selected.has(c.id));
  const tooMany = available.length + ids.length > MAX_FIANZA_CREDITS;
  const quote = ids.length && !blocked.length ? quoteFianza(snapshot, scenario, ids) : null;
  const recovering = typeof dialog === "object" ? dialog : null;
  const remaining = recovering ? pending.get(recovering.id) ?? 0 : 0;
  const cents = parseFianzaAmount(payment);
  const reference = receipt.trim().toUpperCase();
  const duplicateReceipt = reference && scenario.history.some(e => e.kind === "recovery" && e.receipt === reference);
  const receiptError = duplicateReceipt ? "Este recibo ya se usó en el escenario." :
    reference && !validFianzaReceipt(reference) ? "Usa un código de prueba de 3 a 32 caracteres que comience por una letra." : "";
  const validAmount = cents !== null && cents <= remaining;
  const validPayment = validAmount && !receiptError;

  function switchTab(next: Tab) {
    setTab(next);
    setFilter("all");
    setSearch("");
    setFeedback("");
  }

  function select(next: number[]) {
    setSelection({ ids: next, error: null });
    setFeedback("");
  }

  function dismiss() {
    if (inFlight.current) return;
    setReviewError("");
    setDialog(null);
  }

  async function confirm() {
    if (inFlight.current || reviewError) return;
    if (dialog === "reset") {
      setScenario(startFianzaScenario(snapshot));
      setArea("simulation");
      setReason("");
      setPayment("");
      setReceipt("");
      setResetIndex(index => index + 1);
      setComparison({ receiptCount: 0, unresolvedCredits: 0, revision: 0 });
      select([]);
      switchTab("ordinary");
      setFeedback("Simulación reiniciada con el mismo corte.");
      dismiss();
      return;
    }
    inFlight.current = true;
    setBusy(true);
    try {
      // Neither the reason nor any balance is sent to the server.
      const verifiedAt = dialog === "coverage" ? await verifyBatch(snapshot, ids) : null;
      const operationId = Array.from(crypto.getRandomValues(new Uint8Array(16)),
        b => b.toString(16).padStart(2, "0")).join("");
      const op = { actorId, at: new Date().toISOString(), operationId,
        expectedVersion: scenario.history.length, asOf: snapshot.asOf, verifiedAt };
      if (dialog === "coverage" && quote?.fundAfter != null && reason.trim()) {
        setScenario(simulateFianza(snapshot, scenario, ids, reason, op));
        select([]);
        switchTab("pending");
        setFeedback("Cobertura simulada de " + money(quote.total.capital) + " · " + count + ". El recaudo real sigue igual.");
      } else if (recovering && validPayment) {
        setScenario(simulateFianzaRecovery(snapshot, scenario, recovering.id, cents, op, reference));
        switchTab(cents === remaining ? "recovered" : "pending");
        setFeedback("Reintegro simulado de " + money(cents) + " al fondo. El capital recuperado se mantiene.");
      }
      setDialog(null);
    } catch {
      setReviewError("El corte cambió o no se pudo verificar. El escenario permanece intacto. Recarga la página para consultar un corte nuevo.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return <main className={styles.page}>
    <PageHeader title="Ejecución de fianzas" eyebrow={<Badge tone="warning">Solo simulación</Badge>}
      description={<>Corte del {dateLabel(snapshot.asOf)} · Bogotá · Valores en COP</>}
      actions={<>
        <a className="fp-ui-button is-secondary" href="/dashboard/cartera"><ArrowLeft size={16} /> Cartera</a>
        <Button variant="secondary" onClick={() => setDialog("reset")} disabled={busy}>
          <RotateCcw size={16} /> Reiniciar
        </Button>
      </>} />
    <div className={styles.notice}>
      <LockKeyhole aria-hidden size={19} />
      <div><strong>Ejecución real bloqueada.</strong> El saldo disponible real sigue pendiente de certificación.
        Los cambios se descartan al recargar la página.</div>
    </div>
    <nav className={styles.areas} aria-label="Herramientas de fianzas">
      {areas.map(({ key, title, Icon }) => <Button key={key} variant={area === key ? "primary" : "secondary"}
        disabled={busy} aria-pressed={area === key} aria-controls={"area-" + key} onClick={() => setArea(key)}>
        <Icon size={17} aria-hidden />{title}
      </Button>)}
    </nav>
    <div id="area-simulation" hidden={area !== "simulation"} className={styles.area}>
    <Indicators snapshot={snapshot} scenario={scenario} />
    <FundReview key={resetIndex} snapshot={snapshot} />
    {summary && <CutControl snapshot={snapshot} actorId={actorId} />}
    <div className={styles.layout}>
      <Card className={styles.panel}>
        <Tabs className={styles.tabs} aria-label="Estado del crédito">
          {(Object.keys(tabs) as Tab[]).map(key => <button key={key} role="tab" id={"tab-" + key}
            aria-controls="fianza-credits" aria-selected={tab === key} tabIndex={tab === key ? 0 : -1}
            onKeyDown={event => {
              const keys = Object.keys(tabs) as Tab[];
              const direction = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
              if (!direction) return;
              event.preventDefault();
              const next = keys[(keys.indexOf(tab) + direction + keys.length) % keys.length];
              switchTab(next);
              document.getElementById("tab-" + next)?.focus();
            }}
            onClick={() => switchTab(key)}>{tabs[key]} <Badge>{groups[key].length}</Badge></button>)}
        </Tabs>
        <div role="status" className={styles.feedback}>{feedback}</div>
        <section role="tabpanel" id="fianza-credits" aria-labelledby={"tab-" + tab}>
          {ordinary ? <p>Solo los créditos conciliados pueden recibir cobertura. Selecciona hasta {MAX_FIANZA_CREDITS} por lote.</p>
            : tab === "pending" ? <p>En cobranza por el capital pendiente, sin nuevos cargos. Las restricciones del dispositivo se mantienen. La Mora Fianza corresponde exclusivamente a la gestión central. En los aliados el cliente sigue figurando en mora mientras tenga deuda vencida.</p>
              : <p>Saldo de recuperación en cero. La liberación correspondería al procedimiento habitual. La simulación no envía órdenes al dispositivo.</p>}
          <div className={styles.toolbar}>
            <Input type="search" placeholder="Buscar crédito o ID" aria-label="Buscar crédito o ID"
              value={search} onChange={e => setSearch(e.target.value)} />
            {ordinary && <>
              <Select aria-label="Filtrar créditos" value={filter} onChange={e => setFilter(e.target.value)}>
                <option value="all">Todos los créditos</option>
                <option value="eligible">Elegibles ({eligible.size})</option>
                {summary && <option value="locked">Con bloqueo de mora ({eligible.size - deviceReview.size})</option>}
                {summary && <option value="device">Revisar dispositivo ({deviceReview.size})</option>}
                <option value="review">En revisión ({groups.ordinary.length - eligible.size})</option>
                <option value="warranty">Equipo en garantía ({groups.ordinary.filter(c => c.openWarranty).length})</option>
                <option value="selected">Seleccionados ({ids.length})</option>
              </Select>
              <Button variant="secondary" disabled={!available.length || tooMany}
                onClick={() => select([...ids, ...available.map(c => c.id)])}>Seleccionar elegibles</Button>
            </>}
          </div>
          {ordinary && tooMany && <p role="alert">El grupo supera el límite. Filtra o elige los créditos de forma individual.</p>}
          {visible.length ? <DataTable className={styles.table}>
            <table aria-label={tabs[tab]}>
              <thead><tr><th>Crédito</th><th>Mora al corte</th>
                {ordinary ? <><th>Saldo contractual</th><th>Capital pendiente</th><th>Verificación</th></>
                  : <><th>Capital cubierto</th><th>Por recuperar</th><th>Estado o acción</th></>}
              </tr></thead>
              <tbody>{visible.map(c => {
                const block = fianzaBlock(c);
                const checked = selected.has(c.id);
                return <tr key={c.id} data-selected={checked || undefined}>
                  <td><label className={styles.credit}>
                    {ordinary && <input type="checkbox" checked={checked} aria-label={"Seleccionar " + c.number}
                      disabled={!checked && (!!block || ids.length >= MAX_FIANZA_CREDITS)}
                      onChange={() => select(checked ? ids.filter(id => id !== c.id) : [...ids, c.id])} />}
                    <span>{c.number}<small>ID {c.id}</small></span>
                  </label></td>
                  <td data-label="Mora al corte">{c.daysOverdue} días<small>{money(c.overdue)} vencidos</small></td>
                  {ordinary ? <>
                    <td data-label="Saldo contractual">{money(c.balance)}</td>
                    <td data-label="Capital pendiente">{c.components ? money(c.components.capital) : "Sin conciliar"}
                      {c.components?.capital !== c.reportedCapital && <small>Prorrateo {money(c.reportedCapital)}</small>}</td>
                    <td><details>
                      <summary><Badge tone={block ? "warning" : "positive"}>{c.openWarranty ? "Equipo en garantía" : block ? "En revisión" : "Elegible"}</Badge></summary>
                      {block && <p>{block}</p>}<small>{c.source}</small>
                      {records.get(c.id)?.deviceLocked === false && <p>Sin bloqueo por mora registrado. Verifica el dispositivo.</p>}
                      {records.get(c.id)?.theftLocked && <p>Bloqueo por robo registrado. Debe conservarse.</p>}
                    </details></td>
                  </> : <>
                    <td data-label="Capital cubierto">{money(c.components!.capital)}</td>
                    <td data-label="Por recuperar">{money(pending.get(c.id)!)}</td>
                    <td>{tab === "pending" ? <Button variant="secondary" onClick={() => { setPayment(""); setReceipt(""); setDialog(c); }}>Simular pago</Button>
                      : <Badge tone="positive">Recuperado</Badge>}
                      <small className={styles.device}>{deviceLabels[fianzaDeviceReview(records.get(c.id), pending.get(c.id)).action]}</small></td>
                  </>}
                </tr>;
              })}</tbody>
            </table>
          </DataTable> : <EmptyState title="Sin créditos en esta vista" description="Revisa los filtros o el estado del escenario." />}
        </section>
      </Card>
      <aside>
        {ordinary ? <Card className={styles.panel}>
          <div className={styles.between}><h2>Resumen del lote</h2>
            {!!ids.length && <Button variant="ghost" onClick={() => select([])}>Limpiar</Button>}
          </div>
          <p aria-live="polite">{count}</p>
          {selection.error && <p role="alert" className={styles.warning}>{selection.error}</p>}
          {!!blocked.length && <>
            <p role="alert" className={styles.warning}>Lote bloqueado. Hay créditos en revisión o fuera del corte. ID {blocked.join(", ")}.</p>
            <Button variant="secondary" onClick={() => select(ids.filter(id => eligible.has(id)))}>Quitar bloqueados</Button>
          </>}
          {quote ? <QuoteDetails quote={quote} fund={scenario.fund} />
            : !ids.length && <div className={styles.hint}>Selecciona créditos para ver el capital, las condonaciones y el saldo resultante del fondo.</div>}
          {summary && !!checkDevices.length && <p className={styles.hint}>Dispositivos por revisar · ID {checkDevices.join(", ")}.
            La simulación conserva las restricciones.</p>}
          <Button className={styles.confirm} disabled={quote?.fundAfter == null} onClick={() => { setReason(""); setDialog("coverage"); }}>
            Simular ejecución
          </Button>
          <p>Se cubre el 100 % del capital pendiente. La fianza por cobrar se condona junto con los demás cargos.</p>
        </Card> : <Card className={styles.panel}>
          <h2>Recuperación del fondo</h2>
          <dl className={styles.figures}>
            <Figure label="Capital cubierto" value={scenario.covered} />
            <Figure label="Reintegros posteriores" value={scenario.returned} />
            <Figure label="Por recuperar" value={scenario.covered - scenario.returned} highlight />
          </dl>
          <p>Cada pago simulado reintegra el 100 % al fondo y aumenta el recaudo proyectado. El capital ya reconocido permanece igual.</p>
        </Card>}
      </aside>
    </div>
    <History snapshot={snapshot} scenario={scenario} />
    </div>
    <div key={"audit-" + resetIndex} id="area-historical" hidden={area !== "historical"} className={styles.area}>
      {summary && snapshot.historical
        ? <HistoricalReview snapshot={snapshot} history={snapshot.historical} summary={summary} actorId={actorId}
          onCompare={(receiptCount, unresolvedCredits) => setComparison(prior => ({
            receiptCount, unresolvedCredits, revision: prior.revision + 1,
          }))} />
        : <EmptyState title="Histórico no disponible" description="Consulta un nuevo corte con información por crédito." />}
    </div>
    <div key={"cert-" + resetIndex} id="area-certification" hidden={area !== "certification"} className={styles.area}>
      {summary ? <Certification asOf={snapshot.asOf} actorId={actorId} base={summary.base} {...comparison}
        estimated={summary.estimated} historical={summary.documented + summary.estimated}
        held={summary.documented - summary.base} />
        : <EmptyState title="Revisión bloqueada" description="Falta el desglose histórico del fondo." />}
    </div>
    <div key={"claims-" + resetIndex} id="area-claims" hidden={area !== "claims"} className={styles.area}>
      <Claims snapshot={snapshot} actorId={actorId} />
    </div>
    <ConfirmDialog open={dialog === "coverage"} title="Simular ejecución"
      description={count + ". Esta operación solo afecta el escenario actual."}
      confirmLabel="Confirmar simulación" confirmDisabled={!reason.trim() || quote?.fundAfter == null || !!reviewError}
      busy={busy} onCancel={dismiss} onConfirm={confirm}>
      {quote && <section>
        <details className={styles.event}>
          <summary>Ver créditos incluidos</summary>
          <p>{groups.ordinary.filter(c => selected.has(c.id)).map(c => c.number).join(", ")}</p>
        </details>
        <QuoteDetails quote={quote} fund={scenario.fund} />
        {summary && !!checkDevices.length && <p>Revisa los dispositivos de los créditos con ID {checkDevices.join(", ")}. Se mantienen los bloqueos por robo.</p>}
        <label className={styles.field}>Motivo de la simulación
          <Input disabled={busy} maxLength={300} autoComplete="off" placeholder="Evita incluir datos personales" value={reason} onChange={e => setReason(e.target.value)} />
        </label>
        {reviewError ? <p className={styles.warning} role="alert">{reviewError}</p> :
          <p role="status">{busy ? "Verificando los saldos actuales…" : "Al confirmar se comprobará el lote con un nuevo corte de solo lectura."}</p>}
      </section>}
    </ConfirmDialog>
    <ConfirmDialog open={!!recovering} title="Simular pago" description={"Crédito " + recovering?.number + " · Saldo " + money(remaining)}
      confirmLabel="Confirmar pago simulado" confirmDisabled={!validPayment || !!reviewError} busy={busy} onCancel={dismiss} onConfirm={confirm}>
      <section>
        {reviewError && <p className={styles.warning} role="alert">{reviewError}</p>}
        <label className={styles.field}>Valor del pago (COP)
          <Input inputMode="decimal" autoComplete="off" maxLength={24} placeholder="Ej. 150.000,50" value={payment} onChange={e => setPayment(e.target.value)} />
        </label>
        <Button variant="ghost" onClick={() => setPayment((remaining / 100).toFixed(2).replace(".", ","))}>Usar saldo total</Button>
        {payment && !validAmount && <p role="alert" className={styles.warning}>Ingresa un pago positivo de hasta dos decimales que no exceda el saldo.</p>}
        <label className={styles.field}>Código de recibo de prueba (opcional)
          <Input autoComplete="off" maxLength={32} placeholder="Ej. ENSAYO-001" value={receipt} onChange={e => setReceipt(e.target.value)} />
        </label>
        {receiptError && <p role="alert" className={styles.warning}>{receiptError}</p>}
        {validPayment && <>
          <dl className={styles.figures}>
            <Figure label="Reintegro al fondo" value={cents} />
            <Figure label="Fondo después" value={scenario.fund + cents} />
            <Figure label="Recaudo proyectado" value={snapshot.realCollections + scenario.returned + cents} />
            <Figure label="Por recuperar del crédito" value={remaining - cents} highlight />
          </dl>
          <p>{remaining === cents ? "Pasaría a Recuperado Fianza. La liberación no se ejecutará." : "Seguiría en Mora Fianza sin generar cargos."}</p>
          {recovering && <p>{deviceLabels[fianzaDeviceReview(records.get(recovering.id), remaining - cents).action]}.</p>}
        </>}
      </section>
    </ConfirmDialog>
    <ConfirmDialog open={dialog === "reset"} title="Reiniciar simulación"
      description="Se borrarán la selección, los movimientos, las comparaciones, los soportes y las reclamaciones de prueba de las cuatro secciones. Se conservará el corte actual."
      confirmLabel="Reiniciar simulación" onCancel={() => setDialog(null)} onConfirm={confirm} />
  </main>;
}
