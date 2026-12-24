import { useState } from "react";
import { Badge, Button, Card, Input } from "@/app/_components/finser-ui";
import { fianzaFundReview, parseFianzaAmount, type FianzaSnapshot } from "@/lib/fianzas-simulation";
import { Figure, money } from "./fianza-figures";
import styles from "./fianzas.module.css";

export default function FundReview({ snapshot }: { snapshot: FianzaSnapshot }) {
  const [external, setExternal] = useState("");
  const review = fianzaFundReview(snapshot);
  const amount = /^0([.,]00?)?$/.test(external.trim()) ? 0 : parseFianzaAmount(external);
  const diff = amount === null ? null : amount - review.base;
  const label = (count: number) => count + (count === 1 ? " crédito" : " créditos");
  return (
    <Card className={styles.details}>
      <details>
        <summary>Conciliación del fondo · {money(review.held)} en revisión</summary>
        <div className={styles.review}>
          <section>
            <h3>Base inicial del escenario</h3>
            <dl className={styles.figures}>
              <Figure label="Fianza documentada" value={snapshot.documentedSurety} />
              <Figure label={"Pagos por verificar · " + label(review.paymentCredits)} value={-review.paymentHold || 0} />
              <Figure label={"Cruces de aliados · " + label(review.allyCredits)} value={-review.allyHold || 0} />
              <Figure label={"Soportes pendientes · " + label(review.supportCredits)} value={-review.supportHold || 0} />
              <Figure label="Base tras retenciones" value={review.base} highlight />
              <Figure label="Estimaciones excluidas desde el inicio" value={snapshot.estimatedSurety} />
            </dl>
            <p>Cada retención se aplica una sola vez. Primero se revisan los pagos, después el cruce del aliado y finalmente los soportes de firma.</p>
          </section>
          <section>
            <Badge tone="warning">Certificación pendiente</Badge>
            <label className={styles.field}>Saldo del soporte externo al corte (COP)
              <Input type="text" inputMode="decimal" autoComplete="off" placeholder="Ej. 50.000.000,00" maxLength={24}
                value={external} onChange={e => setExternal(e.target.value)} />
            </label>
            <div aria-live="polite">
              {external && (diff === null ? <p className={styles.warning}>Ingresa un importe válido de hasta dos decimales.</p> :
                <p className={diff ? styles.warning : styles.feedback}>
                  {diff === 0 ? "Los valores coinciden al centavo." :
                    "El soporte es " + money(Math.abs(diff)) + (diff < 0 ? " inferior" : " superior") + " a la base inicial."}
                </p>)}
            </div>
            <p>Esta comparación es local. Una coincidencia no certifica el fondo, modifica la base ni autoriza una ejecución.</p>
            {external && <Button variant="ghost" onClick={() => setExternal("")}>Borrar comparación</Button>}
          </section>
        </div>
      </details>
    </Card>
  );
}
