import { useState } from "react";
import { Badge, Button, Card, MetricCard, ProgressBar } from "@/app/_components/finser-ui";
import { fianzaFundReview, fianzaIndicators, fianzaReviewReport, waived, type FianzaComponents, type FianzaScenario, type FianzaSnapshot, type quoteFianza } from "@/lib/fianzas-simulation";
import styles from "./fianzas.module.css";

const pesos = new Intl.NumberFormat("es-CO", {
  style: "currency", currency: "COP", minimumFractionDigits: 2, maximumFractionDigits: 2,
});
const bogota = new Intl.DateTimeFormat("es-CO", {
  dateStyle: "medium", timeStyle: "medium", timeZone: "America/Bogota",
});

export function money(cents: number) {
  return pesos.format(cents / 100);
}

export function dateLabel(at: string) {
  return bogota.format(new Date(at));
}

function percent(n: number, d: number) {
  return d ? (n / d).toLocaleString("es-CO", { style: "percent", maximumFractionDigits: 2 }) : "Sin base";
}

export function Figure({ label, value, highlight }: { label: string; value: number; highlight?: boolean }) {
  return <div className={highlight ? styles.highlight : undefined}><dt>{label}</dt><dd>{money(value)}</dd></div>;
}

function Charges({ parts }: { parts: FianzaComponents }) {
  return <>
    <Figure label="Intereses" value={parts.interest} />
    <Figure label="Fianza por cobrar" value={parts.surety} />
    <Figure label="Seguros" value={parts.insurance} />
    <Figure label="Otros cargos" value={parts.other} />
    <Figure label="Total a condonar" value={waived(parts)} highlight />
  </>;
}

export function QuoteDetails({ quote, fund }: { quote: ReturnType<typeof quoteFianza>; fund: number }) {
  return <>
    <dl className={styles.figures}>
      <Figure label="Capital pendiente" value={quote.total.capital} highlight />
      <Charges parts={quote.total} />
      <Figure label="Fondo simulado actual" value={fund} />
      {quote.fundAfter === null
        ? <Figure label="Faltante para cubrir el lote" value={quote.shortfall} highlight />
        : <Figure label="Fondo después" value={quote.fundAfter} highlight />}
    </dl>
    {quote.fundAfter === null ? <p role="alert" className={styles.warning}>Fondo insuficiente. Reduce la selección.</p> :
      <dl className={styles.figures}>
        {quote.difference !== 0 && <>
          <Figure label="Ajuste al capital prorrateado" value={quote.difference} />
          <Figure label="Mora con el lote conciliado" value={quote.comparableBefore} />
        </>}
        <Figure label="Capital en mora después" value={quote.ordinaryAfter} />
        <Figure label="Aumento del recaudo real" value={0} />
      </dl>}
  </>;
}

type Props = { snapshot: FianzaSnapshot; scenario: FianzaScenario };

export function Indicators({ snapshot, scenario: s }: Props) {
  const indicators = fianzaIndicators(snapshot, s);
  return <>
    <section className={styles.metrics} aria-label="Indicadores simulados">
      <MetricCard className={styles.fund} label="Fondo simulado" value={money(s.fund)}
        detail={<>Cobertura de mora · {percent(s.fund, s.ordinaryCapital)}</>}>
        <ProgressBar label="Cobertura de la mora ordinaria" value={s.ordinaryCapital ? s.fund * 100 / s.ordinaryCapital : 0} />
      </MetricCard>
      <MetricCard label="Capital en mora ordinaria" value={money(s.ordinaryCapital)}
        detail="Base proporcional de Cartera" />
      <MetricCard label="Capital cubierto por fianzas" value={money(s.covered)}
        detail={<>Condonaciones · {money(s.waived)}</>} />
      <MetricCard label="Capital por recuperar" value={money(indicators.pending)}
        detail={<>{indicators.clients} {indicators.clients === 1 ? "cliente" : "clientes"} en Mora Fianza · {s.covered ? percent(s.returned, s.covered) : "0 %"} recuperado</>} />
    </section>
    <Card className={styles.details}>
      <details>
        <summary>Desglose del fondo, recaudo y capital recuperado</summary>
        <div className={styles.columns}>
          <section>
            <h3>Fianza histórica</h3>
            <dl className={styles.figures}>
              <Figure label="Documentada antes de retenciones" value={snapshot.documentedSurety} />
              <Figure label="Estimada · excluida" value={snapshot.estimatedSurety} />
              <Figure label="Total atribuido a fianza" value={indicators.historicalSurety} highlight />
              <Figure label="Base inicial tras retenciones" value={fianzaFundReview(snapshot).base} />
              <Figure label="Ejecuciones simuladas" value={s.covered} />
              <Figure label="Reintegros simulados" value={s.returned} />
            </dl>
          </section>
          <section>
            <h3>Capital recuperado</h3>
            <dl className={styles.figures}>
              <Figure label="Pagos con desglose documentado" value={snapshot.paidCapital} />
              <Figure label="Asignación estimada de pagos" value={snapshot.estimatedPaidCapital} />
              <Figure label="Total atribuido a pagos" value={indicators.paid} />
              <Figure label="Cobertura interna simulada" value={s.covered} />
              <Figure label="Total proyectado" value={indicators.projectedCapital} highlight />
            </dl>
          </section>
          <section>
            <h3>Recaudo acumulado</h3>
            <dl className={styles.figures}>
              <Figure label="Real al corte" value={snapshot.realCollections} />
              <Figure label="Incluido sin clasificar" value={snapshot.unclassifiedCollections} />
              <Figure label="Pagos posteriores simulados" value={s.returned} />
              <Figure label="Total proyectado" value={indicators.projectedCollections} highlight />
              <Figure label="Variación de la ganancia estimada" value={indicators.estimatedProfitChange} />
              <Figure label="Saldo contractual en mora ordinaria" value={s.ordinaryBalance} />
            </dl>
          </section>
        </div>
        <p>El fondo simulado parte de la fianza documentada tras retenciones, descuenta el 100 % del capital cubierto y suma los reintegros.
          El capital cubierto se reconoce una sola vez. La mora ordinaria conserva el prorrateo de Cartera en los créditos restantes.</p>
        <p>Cartera ya excluye la mora de la ganancia estimada. Manteniendo los demás rubros del corte, solo los pagos posteriores aumentan esta proyección. Los cargos condonados salen del saldo contractual una sola vez.</p>
      </details>
    </Card>
  </>;
}

export function History({ snapshot, scenario }: Props) {
  const [error, setError] = useState(false);
  function downloadReview() {
    try {
      const report = fianzaReviewReport(snapshot, scenario);
      const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = "FINSERPAY-simulacion-fianzas-" + snapshot.asOf.slice(0, 10) + ".json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      setError(false);
    } catch {
      setError(true);
    }
  }
  const number = new Map(snapshot.credits.map(c => [c.id, c.number]));
  return <Card className={styles.panel}>
    <div className={styles.between}>
      <h2>Historial de la simulación</h2>
      <div className={styles.controls}>
        <Badge>{scenario.history.length === 1 ? "1 movimiento" : scenario.history.length + " movimientos"}</Badge>
        {scenario.history.length > 0 && <Button variant="secondary" onClick={downloadReview}>Descargar historial JSON</Button>}
      </div>
    </div>
    {error && <p className={styles.warning} role="alert">No se pudo validar o descargar el historial.</p>}
    {!scenario.history.length && <p>Las ejecuciones y los pagos de prueba aparecerán aquí hasta que reinicies o recargues la página.</p>}
    {[...scenario.history].reverse().map((event, i) => {
      const coverage = event.kind === "coverage";
      const change = coverage ? -event.total.capital : event.payment;
      return <details key={event.operationId} className={styles.event}>
        <summary>#{scenario.history.length - i} · {coverage ? "Ejecución" : "Pago"} · {money(Math.abs(change))} · {dateLabel(event.at)}</summary>
        <p>Administrador #{event.actorId} · Operación {event.operationId}</p>
        {event.verifiedAt && <p>Verificación de saldos · {dateLabel(event.verifiedAt)} Bogotá</p>}
        {coverage ? <>
          <p>Créditos {event.ids.map(id => number.get(id)).join(", ")}</p>
          <p>Motivo · {event.reason}</p>
        </> : <p>Crédito {number.get(event.id)} · {event.pending ? "Mora Fianza" : "Recuperado Fianza"}
          {event.receipt && " · Recibo " + event.receipt}</p>}
        <dl className={styles.figures}>
          <Figure label="Fondo anterior" value={event.before.fund} />
          <Figure label="Fondo posterior" value={event.after.fund} />
          <Figure label="Capital recuperado antes" value={event.before.projectedCapital} />
          <Figure label="Capital recuperado después" value={event.after.projectedCapital} />
          <Figure label="Recaudo proyectado antes" value={event.before.projectedCollections} />
          <Figure label="Recaudo proyectado después" value={event.after.projectedCollections} />
          {coverage && <Figure label="Ajuste al prorrateo" value={event.adjustment} />}
          {coverage ? <Charges parts={event.total} /> : <Figure label="Pendiente de recuperación" value={event.pending} />}
        </dl>
      </details>;
    })}
  </Card>;
}
