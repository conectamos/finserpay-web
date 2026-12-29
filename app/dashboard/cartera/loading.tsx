import { Card, LoadingState, PageHeader } from "@/app/_components/finser-ui";
import styles from "./cartera.module.css";

export default function CarteraLoading() {
  return (
    <main className={styles.page} aria-busy="true">
      <div className={styles.content}>
        <PageHeader className={styles.heading} title="Cartera" />
        <Card className="p-5">
          <LoadingState label="Actualizando cifras de cartera..." />
        </Card>
      </div>
    </main>
  );
}
