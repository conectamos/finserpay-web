import { Card } from "@/app/_components/finser-ui";
import type { PortfolioProfitInput } from "@/lib/portfolio-profit";
import { ChevronDown } from "lucide-react";
import styles from "./cartera.module.css";

const moneyFormatter = new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 });
const money = (value: number) => moneyFormatter.format(value);

export default function PortfolioProfitBreakdown({ input, total, estimatedInvestment, estimatedCount, productFiltered }: {
  input: PortfolioProfitInput;
  total: number;
  estimatedInvestment: number;
  estimatedCount: number;
  productFiltered: boolean;
}) {
  const lines = [
    ["Saldo por cobrar", input.outstandingBalance, "+"],
    ["Recaudo acumulado", input.accumulatedCollections, "+"],
    ["Inversión acumulada", input.accumulatedInvestment, "−"],
    ["Gastos", input.operatingExpenses, "−"],
    ["Ganancia reconocida", input.recognizedProfit, "−"],
  ] as const;
  return (
    <Card className={styles.financialPanel} role="region" aria-labelledby="portfolio-profit-calculation">
      <h3 id="portfolio-profit-calculation" tabIndex={-1}>Ganancia estimada</h3>
      <dl className={styles.financialResult}>
        <dt className="sr-only">Ganancia estimada</dt>
        <dd className={total < 0 ? styles.negative : styles.positive}>{money(total)}</dd>
      </dl>
      <dl className={styles.financialRows}>
        {lines.map(([label, value, sign]) => (
          <div key={label}>
            <dt>{label}</dt><dd>{sign} {money(value)}</dd>
          </div>
        ))}
      </dl>
      <details className={styles.methodology}>
        <summary>Cómo se calcula <ChevronDown size={18} aria-hidden="true" /></summary>
        <div>
          <p>La inversión incluye créditos activos y pagados, netos de respaldo y antes de compensar recaudos. El recaudo se cuenta completo. El respaldo ya está descontado de la inversión.</p>
          {estimatedCount > 0 ? <p>La inversión estimada es de {money(estimatedInvestment)} para {estimatedCount} créditos sin liquidación registrada. Se calcula restando al capital autorizado el respaldo según el porcentaje configurado del aliado.</p> : null}
          <p>El saldo por cobrar incluye solo créditos al día. El recaudo acumulado incluye los pagos recibidos de créditos en mora. La ganancia reconocida corresponde al margen contractual de los créditos finalizados.</p>
          {productFiltered ? <p>Los gastos se registran por sede, sin distribución por producto. Cada resultado por producto descuenta todos los gastos del alcance seleccionado y se lee por separado.</p> : null}
        </div>
      </details>
    </Card>
  );
}
