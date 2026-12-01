import { Send, ShieldCheck, Smartphone } from "lucide-react";
import { Card } from "@/app/_components/finser-ui";
import CuotavencidaWhatsappButton from "./cuotavencida-whatsapp-button";
import PushMassivePanel from "./push-massive-panel";
import styles from "./portfolio-collections.module.css";

export default function PortfolioCollections() {
  return (
    <section className={styles.collections} aria-label="Gestión de cobranza">
      <p className={styles.protection}>
        <ShieldCheck size={18} aria-hidden="true" />
        Los avisos de mora excluyen créditos con prórroga o excepción vigente.
      </p>

      <div className={styles.channels}>
        <Card className={styles.channel} role="region" aria-labelledby="portfolio-whatsapp-title">
          <h2 className={styles.title} id="portfolio-whatsapp-title">
            <Send size={19} aria-hidden="true" />
            Mensajes por WhatsApp
          </h2>
          <div className={styles.campaigns}>
            <CuotavencidaWhatsappButton showProtectionNote={false} />
            <CuotavencidaWhatsappButton campaign="bloqueo" showProtectionNote={false} />
          </div>
        </Card>

        <Card className={styles.channel} role="region" aria-labelledby="portfolio-device-notifications-title">
          <h2 className={styles.title} id="portfolio-device-notifications-title">
            <Smartphone size={19} aria-hidden="true" />
            Notificaciones a dispositivos
          </h2>
          <div className={styles.pushPanel}>
            <PushMassivePanel />
          </div>
        </Card>
      </div>
    </section>
  );
}
