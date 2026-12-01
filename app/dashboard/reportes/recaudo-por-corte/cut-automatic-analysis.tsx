"use client";

import { useEffect, useState } from "react";
import { Badge, Button, Card, EmptyState, LoadingState, Select } from "@/app/_components/finser-ui";
import type { CutAnalysisPriority, CutAutomaticAnalysis, CutRiskMetric } from "@/lib/cut-collection-types";
import { getCutFpdLevel } from "@/lib/cut-risk-presentation";
import styles from "./cut-automatic-analysis.module.css";

const money = new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 2, minimumFractionDigits: 0 });
const number = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat("es-CO", { day: "2-digit", month: "short", year: "numeric", timeZone: "America/Bogota" });
type LoadState = { query: string; status: "ready"; data: CutAutomaticAnalysis } | { query: string; status: "error"; error: string };
type PriorityView = "allies" | "sites";
type PriorityOrder = "balance" | "risk";

function dateLabel(value: string) { return date.format(new Date(`${value}T12:00:00Z`)); }
function percent(value: number | null | undefined) { return value == null ? "Pendiente" : `${number.format(value)} %`; }
function fpd3(metrics: CutRiskMetric[]) { return metrics.find(metric => /^(?:DPF|FPD) 3$/.test(metric.label)); }
function fpdAt(metrics: CutRiskMetric[], day: number) { return metrics.find(metric => metric.label === `DPF ${day}` || metric.label === `FPD ${day}`); }
function rate(metric: CutRiskMetric | undefined) { return metric && metric.eligible > 0 ? metric.cases / metric.eligible * 100 : null; }
function partial(metric: CutRiskMetric | undefined) { return Boolean(metric && metric.eligible > 0 && (metric.pending > 0 || metric.unavailable > 0)); }
function ageLabel(days: number) {
  if (days < 0) return `En ${number.format(Math.abs(days))} ${days === -1 ? "día" : "días"}`;
  return days === 0 ? "Día del corte" : `${number.format(days)} ${days === 1 ? "día" : "días"} transcurridos`;
}
function RiskLevel({ value }: { value: number | null }) {
  if (value == null) return <Badge>Pendiente</Badge>;
  const level = getCutFpdLevel(value);
  return <Badge tone={level === "MALO" ? "danger" : level === "REGULAR" ? "warning" : "positive"}>{level.charAt(0) + level.slice(1).toLowerCase()}</Badge>;
}
function sortedPriorities(rows: CutAnalysisPriority[], order: PriorityOrder) {
  return rows.filter(item => order === "balance" ? item.collectiblePending > 0 : item.fpd3Rate != null && item.fpd3.eligible > 0 && item.fpd3.cases > 0).sort((left, right) => {
    if (order === "risk") {
      if (left.fpd3Rate == null && right.fpd3Rate != null) return 1;
      if (left.fpd3Rate != null && right.fpd3Rate == null) return -1;
      const riskDifference = (right.fpd3Rate ?? 0) - (left.fpd3Rate ?? 0);
      if (riskDifference) return riskDifference;
    }
    return right.collectiblePending - left.collectiblePending || left.name.localeCompare(right.name, "es");
  }).slice(0, 5);
}

function AnalysisContent({ data }: { data: CutAutomaticAnalysis }) {
  const [view, setView] = useState<PriorityView>("allies");
  const [order, setOrder] = useState<PriorityOrder>("balance");
  const cuts = [...data.cuts].sort((left, right) => left.cutDate.localeCompare(right.cutDate));
  const current = cuts.find(cut => cut.cutDate === data.cutDate);
  const metric = fpd3(current?.earlyRisk ?? []);
  const currentRisk = rate(metric);
  const comparison = cuts.slice().reverse().find(cut => cut.cutDate < data.cutDate && rate(fpd3(cut.earlyRisk)) != null);
  const comparisonMetric = comparison ? fpd3(comparison.earlyRisk) : undefined;
  const comparisonRisk = rate(comparisonMetric);
  const difference = currentRisk != null && comparisonRisk != null ? currentRisk - comparisonRisk : null;
  const priorities = sortedPriorities(data.priorities[view], order);

  if (!current) return <EmptyState title="Sin análisis disponible" description="No hay información del corte seleccionado con estos filtros." />;

  return <>
    <div className={styles.sections}>
      <Card className={styles.card} role="region" aria-labelledby="automatic-cut-comparison-title">
        <h3 id="automatic-cut-comparison-title">Comparativo de cortes</h3>
        <p className={styles.note}>Recaudo acumulado, incluidos anticipos. Para evaluar la evolución se necesitan cortes con la misma edad.</p>
        <div className={styles.tableFrame}>
          <table>
            <thead><tr><th scope="col">Corte y edad</th><th scope="col">Cumplimiento</th></tr></thead>
            <tbody>{cuts.map(cut => <tr key={cut.cutDate} aria-current={cut === current ? "date" : undefined}>
              <th scope="row"><time dateTime={cut.cutDate}>{dateLabel(cut.cutDate)}</time><span>{ageLabel(cut.ageDays)}</span></th>
              <td><strong>{cut.summary == null ? "Pendiente" : cut.summary.completion == null ? "No aplica" : percent(cut.summary.completion)}</strong>{cut.summary == null || cut.unavailableCredits > 0 ? <span>Conciliación pendiente</span> : null}</td>
            </tr>)}</tbody>
          </table>
        </div>
        <details className={styles.disclosure}>
          <summary>Comparar FPD 3, 7 y 15</summary>
          <div className={`${styles.tableFrame} ${styles.riskTable}`} role="region" aria-label="Riesgo a los días 3, 7 y 15" tabIndex={0}>
            <table>
              <thead><tr><th scope="col">Corte</th>{[3, 7, 15].map(day => <th key={day} scope="col">FPD {day}</th>)}</tr></thead>
              <tbody>{cuts.map(cut => <tr key={cut.cutDate} aria-current={cut === current ? "date" : undefined}>
                <th scope="row"><time dateTime={cut.cutDate}>{dateLabel(cut.cutDate)}</time></th>
                {[3, 7, 15].map(day => {
                  const cutMetric = fpdAt(cut.earlyRisk, day);
                  return <td key={day}><strong>{percent(rate(cutMetric))}</strong>{partial(cutMetric) && <span>Base parcial</span>}</td>;
                })}
              </tr>)}</tbody>
            </table>
          </div>
          <p className={styles.note}>{difference == null || !comparison ? "La variación de FPD 3 estará disponible cuando ambos cortes tengan una base evaluable." : <>
            FPD 3 {Math.abs(difference) < 0.05 ? "sin variación" : `${number.format(Math.abs(difference))} puntos porcentuales ${difference > 0 ? "por encima" : "por debajo"}`} del {dateLabel(comparison.cutDate)}. La comparación usa el día 3 de ambos cortes.
            {partial(metric) || partial(comparisonMetric) ? " Base parcial por maduración o datos." : ""}
          </>}</p>
        </details>
      </Card>

      <Card className={styles.card} role="region" aria-labelledby="automatic-cut-priorities-title">
        <h3 id="automatic-cut-priorities-title">Dónde priorizar</h3>
        <div className={styles.controls}>
          <div className={styles.viewSwitch} role="group" aria-label="Agrupar prioridades">
            <Button variant={view === "allies" ? "primary" : "secondary"} aria-pressed={view === "allies"} onClick={() => setView("allies")}>Aliados</Button>
            <Button variant={view === "sites" ? "primary" : "secondary"} aria-pressed={view === "sites"} onClick={() => setView("sites")}>Sedes</Button>
          </div>
          <Select aria-label="Ordenar prioridades" value={order} onChange={event => setOrder(event.target.value as PriorityOrder)}>
            <option value="balance">Por saldo pendiente</option><option value="risk">Por FPD 3</option>
          </Select>
        </div>
        {priorities.length ? <ol className={styles.priorityList} aria-label="Hasta cinco prioridades">{priorities.map((item, index) => <li key={`${item.aliadoId ?? ""}:${item.id ?? "none"}`}>
          <span className={styles.rank} aria-hidden="true">{index + 1}</span>
          <div className={styles.priorityName}>
            <strong>{item.name}</strong>
            {view === "sites" && item.aliado && <small>{item.aliado}</small>}
            <dl><dt>Saldo pendiente</dt><dd>{money.format(item.collectiblePending)}</dd></dl>
          </div>
          <dl>
            <dt>FPD 3</dt><dd>{percent(item.fpd3Rate)}{item.fpd3Rate != null && <RiskLevel value={item.fpd3Rate} />}</dd>
            {partial(item.fpd3) && <dd className={styles.partial}>Base parcial</dd>}
          </dl>
        </li>)}</ol> : <EmptyState title={order === "balance" ? "Sin saldo cobrable para priorizar" : "Sin casos evaluables de FPD 3"} description={order === "balance" ? "Los grupos consultados no tienen saldo pendiente fuera de los créditos con paz y salvo." : "No hay grupos con riesgo FPD 3 identificado en la base disponible."} />}
        <details className={styles.disclosure}>
          <summary>Criterios de priorización</summary>
          <p className={styles.note}>{order === "balance" ? "Mayor saldo pendiente primero. Excluye créditos con paz y salvo y grupos sin saldo cobrable." : "Mayor FPD 3 primero. Incluye grupos evaluables con casos de riesgo. El saldo excluye créditos con paz y salvo."}</p>
        </details>
      </Card>
    </div>
    <p className={styles.scope}>Comparativo y prioridades incluyen todos los estados de cuota, con el aliado y la sede aplicados.</p>
    {data.warnings.length ? <div className={styles.warnings} role="note" aria-label="Alcance del análisis"><strong>Alcance de los datos</strong><ul>{[...new Set(data.warnings)].map(warning => <li key={warning}>{warning}</li>)}</ul></div> : null}
  </>;
}

export default function CutAutomaticAnalysisPanel({ filtersQuery }: { filtersQuery: string }) {
  const [state, setState] = useState<LoadState | null>(null);
  const [attempt, setAttempt] = useState(0);
  const current = state?.query === filtersQuery ? state : null;

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams(filtersQuery);
    params.set("format", "analysis");
    async function load() {
      try {
        const response = await fetch(`/api/reportes/recaudo-por-corte?${params}`, { signal: controller.signal, cache: "no-store" });
        const data = await response.json();
        if (!response.ok || data?.ok !== true || !Array.isArray(data.cuts) || !Array.isArray(data.priorities?.allies) || !Array.isArray(data.priorities?.sites)) {
          throw new Error(typeof data?.error === "string" ? data.error : "No se pudo consultar el análisis automático.");
        }
        if (!controller.signal.aborted) setState({ query: filtersQuery, status: "ready", data });
      } catch (error) {
        if (!controller.signal.aborted) setState({ query: filtersQuery, status: "error", error: error instanceof Error ? error.message : "No se pudo consultar el análisis automático." });
      }
    }
    void load();
    return () => controller.abort();
  }, [filtersQuery, attempt]);

  return <section className={styles.panel} aria-label="Comparativo y prioridades del corte" aria-busy={!current}>
    {!current ? <LoadingState label="Analizando el corte y sus prioridades…" /> : current.status === "error" ? <div className={styles.error} role="alert"><p>{current.error}</p><Button variant="secondary" onClick={() => { setState(null); setAttempt(value => value + 1); }}>Reintentar análisis</Button></div> : <AnalysisContent key={filtersQuery} data={current.data} />}
  </section>;
}
