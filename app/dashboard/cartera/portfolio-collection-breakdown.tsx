import { Card } from "@/app/_components/finser-ui";
import { CREDIT_INFORMATIVE_REFERENCE_RATES } from "@/lib/credit-informative-balance";
import type { PortfolioCollectionBreakdownResult } from "@/lib/portfolio-collections";
import styles from "./cartera.module.css";

const money = new Intl.NumberFormat("es-CO", {
  style: "currency",
  currency: "COP",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const count = new Intl.NumberFormat("es-CO");
const rate = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 2 });

const concepts = [
  ["capital", "Capital recuperado"],
  ["interest", "Intereses"],
  ["surety", "Fianza"],
  ["insurance", "Seguro"],
  ["other", "Otros conceptos documentados"],
] as const;

export default function PortfolioCollectionBreakdown({ breakdown }: {
  breakdown: PortfolioCollectionBreakdownResult;
}) {
  const { total, components, estimated, unclassified, unclassifiedCredits, policyEstimated } = breakdown;
  const hasEstimate = concepts.some(([key]) => estimated[key] > 0);
  const { tasaInteresEa, fianzaTotalPorcentaje, seguroCuotaPorcentaje } = CREDIT_INFORMATIVE_REFERENCE_RATES;

  return (
    <Card className={styles.financialPanel} role="region" aria-labelledby="portfolio-collection-breakdown">
      <h3 id="portfolio-collection-breakdown">Desglose del recaudo acumulado</h3>
      <dl className={styles.financialResult}>
        <dt className="text-sm font-medium tracking-normal text-[var(--fp-muted)]">Total real recaudado</dt>
        <dd className={styles.positive}>{money.format(total)}</dd>
      </dl>
      <dl className={styles.financialRows}>
        {concepts.filter(([key]) => key !== "other" || components.other > 0).map(([key, label]) => (
          <div key={key}>
            <dt>{label}</dt>
            <dd>
              {money.format(components[key])}
              {estimated[key] > 0 && (
                <small className={styles.estimatedCollection}>Incluye {money.format(estimated[key])} estimados</small>
              )}
            </dd>
          </div>
        ))}
      </dl>
      <dl className={unclassified > 0 ? `${styles.collectionPending} ${styles.collectionPendingAlert}` : styles.collectionPending}>
        <div>
          <dt>Pendiente de conciliar</dt>
          <dd>
            {money.format(unclassified)}
            {unclassifiedCredits > 0 && (
              <small className={styles.estimatedCollection}>
                {count.format(unclassifiedCredits)} {unclassifiedCredits === 1 ? "crédito" : "créditos"}
              </small>
            )}
          </dd>
        </div>
      </dl>
      {hasEstimate && (
        <p className={styles.panelNote}>
          La parte estimada de cada concepto es informativa y ya está incluida en el importe mostrado.
          {policyEstimated > 0 && (
            <>
              {" "}La estimación histórica de {money.format(policyEstimated)} usa {rate.format(tasaInteresEa)} % de interés E.A.,
              {" "}{rate.format(fianzaTotalPorcentaje)} % de fianza total y {rate.format(seguroCuotaPorcentaje)} % de seguro por cuota.
            </>
          )}
        </p>
      )}
    </Card>
  );
}
