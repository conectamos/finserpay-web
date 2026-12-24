import { useMemo, useState } from "react";
import { Badge, Button, Card } from "@/app/_components/finser-ui";
import { fianzaCutControl } from "@/lib/fianzas-control";
import type { FianzaSnapshot } from "@/lib/fianzas-simulation";
import { Figure, money } from "./fianza-figures";
import styles from "./fianzas.module.css";

export default function CutControl({ snapshot, actorId }: { snapshot: FianzaSnapshot; actorId: number }) {
  const report = useMemo(() => fianzaCutControl(snapshot, actorId), [snapshot, actorId]);
  const { all, ordinaryLock, verifyDevice, portfolio, fund, review } = report;
  const [failed, setFailed] = useState(false);
  function download() {
    try {
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }));
      link.download = "FINSERPAY-control-fianzas-" + snapshot.asOf.slice(0, 10) + ".json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }
  return <Card className={styles.details}>
    <details>
      <summary>Control del corte · {all.count} elegibles para simulación · {verifyDevice.count} con dispositivo por revisar</summary>
      <div className={styles.columns}>
        <section>
          <h3>Conciliación inicial</h3>
          <p>{portfolio.payments} abonos de una cartera de {portfolio.credits} créditos.</p>
          <dl className={styles.figures}>
            <Figure label="Recaudo real" value={portfolio.collections} />
            <Figure label="Fianza histórica" value={portfolio.historicalSurety} />
            <Figure label={"Estimaciones excluidas · " + review.estimates + " créditos"} value={fund.estimated} />
            <Figure label={"Retenciones · " + review.held.length + " créditos"} value={fund.documented - fund.base} />
            <Figure label="Base de simulación" value={fund.base} highlight />
          </dl>
          <Badge tone="warning">Ejecución real bloqueada</Badge>
          <p>Falta acreditar la titularidad y el saldo de custodia. El importe autorizado es {money(report.authorizedAmount)}.</p>
        </section>
        <section>
          <h3>Pendientes de revisión</h3>
          <dl className={styles.figures}>
            <Figure label={"Cruces de aliado · " + review.pendingAllyPayments + " abonos"} value={review.pendingAllyAmount} />
            <Figure label={"Abonos fuera de cartera · " + review.excluded.length} value={fund.excludedAmount} />
            <Figure label="Sin clasificar" value={portfolio.unclassified} />
          </dl>
          <p>Los cruces corresponden al valor total de los abonos. Las retenciones ya descuentan la fianza afectada una sola vez.</p>
          {review.unmatched.length > 0 && <p className={styles.hint}>
            Verifica fecha, caja y canal de pago de {review.unmatched.length === 1 ? "un abono" : review.unmatched.length + " abonos"}.
            {" "}Créditos con ID {[...new Set(review.unmatched.map(item => item.creditId))].join(", ")}.
          </p>}
          <p>Revisa en Conciliación histórica los créditos con diferencias de redondeo ({review.rounding.length}) y pagos electrónicos pendientes ({review.electronic.length}). Los grupos pueden coincidir.</p>
        </section>
        <section>
          <h3>Mora ordinaria al corte</h3>
          <p>{portfolio.ordinary} créditos en mora · {portfolio.blocked} en revisión.</p>
          <dl className={styles.figures}>
            <Figure label={"Con bloqueo por mora · " + ordinaryLock.count} value={ordinaryLock.capital} />
            <Figure label={"Revisar dispositivo · " + verifyDevice.count} value={verifyDevice.capital} />
            <Figure label="Capital elegible" value={all.capital} highlight />
            {all.quote && <>
              <Figure label="Conceptos por condonar" value={all.quote.waived} />
              {all.quote.fundAfter === null
                ? <Figure label="Faltante para simular el lote" value={all.quote.shortfall} />
                : <Figure label="Fondo si se cubren todos" value={all.quote.fundAfter} highlight />}
            </>}
          </dl>
          {verifyDevice.count > 0 && <p>Verifica las restricciones antes de gestionar los equipos de los créditos con ID {verifyDevice.ids.join(", ")}.</p>}
          <p>Los filtros del simulador permiten revisar cada grupo por separado.</p>
        </section>
      </div>
      <div className={styles.between}>
        <p>Las cifras corresponden al corte inicial. Los ensayos posteriores se consultan en el historial.</p>
        <Button variant="secondary" onClick={download}>Descargar control JSON</Button>
      </div>
      {failed && <p role="alert" className={styles.warning}>No se pudo descargar el control del corte.</p>}
    </details>
  </Card>;
}
