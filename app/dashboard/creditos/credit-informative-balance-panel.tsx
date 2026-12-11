import { Badge } from "@/app/_components/finser-ui";
import type { CreditInformativeBalanceResult } from "@/lib/credit-informative-balance";
import styles from "./credit-informative-balance-panel.module.css";

const currency = new Intl.NumberFormat("es-CO", {
  style: "currency", currency: "COP", minimumFractionDigits: 2, maximumFractionDigits: 2,
});
const percentage = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 2 });

export default function CreditInformativeBalancePanel({ breakdown }: { breakdown: CreditInformativeBalanceResult }) {
  const { balances, ratesReference, originalComponents } = breakdown;
  const components = [
    { label: "Saldo de capital", value: balances.saldoCapital },
    { label: "Saldo de fianza", value: balances.saldoFianza },
    { label: "Saldo de intereses", value: balances.saldoIntereses },
    { label: "Saldo de seguro", value: balances.saldoSeguro },
  ];
  // Sum the displayed cents only. No credit, payment or settlement is recalculated.
  const currentTotal = components.reduce((total, component) => total + Math.round(component.value * 100), 0) / 100;

  return <section className={styles.panel} aria-labelledby="credit-informative-balance-title" data-informative-balance>
    <header className={styles.header}>
      <div>
        <h6 id="credit-informative-balance-title">Desglose informativo</h6>
        <p>Informativo. No cambia el saldo ni las cuotas.</p>
      </div>
      {breakdown.estimated && <Badge tone="warning">Estimado</Badge>}
    </header>

    <p className={styles.source}><span>Fuente</span><strong>{breakdown.sourceLabel}</strong></p>
    {breakdown.note && <p className={styles.note}>{breakdown.note}</p>}

    <dl className={styles.balances}>
      {components.map(component => <div key={component.label}>
        <dt>{component.label}</dt><dd>{currency.format(component.value)}</dd>
      </div>)}
    </dl>
    <dl className={styles.total}>
      <div><dt>Saldo actual <span>Suma del desglose</span></dt><dd>{currency.format(currentTotal)}</dd></div>
    </dl>

    <div className={styles.reference}>
      <h6>Tasas de referencia</h6>
      <dl>
        <div><dt>Interés E.A.</dt><dd>{percentage.format(ratesReference.tasaInteresEa)} %</dd></div>
        <div><dt>Fianza total</dt><dd>{percentage.format(ratesReference.fianzaTotalPorcentaje)} %</dd></div>
        <div><dt>Seguro por cuota</dt><dd>{percentage.format(ratesReference.seguroCuotaPorcentaje)} %</dd></div>
      </dl>
    </div>
    {originalComponents && <div className={styles.original}>
      <span>Total original de referencia</span>
      <strong>{currency.format(originalComponents.total)}</strong>
      <span>{originalComponents.numeroCuotas} cuotas × {currency.format(originalComponents.cuota)}</span>
    </div>}
  </section>;
}
