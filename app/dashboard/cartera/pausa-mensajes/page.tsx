import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/app/_components/finser-ui";
import FinserNavigation from "@/app/dashboard/_components/finser-navigation";
import { requireCentralAdminDashboardAccess } from "@/lib/dashboard-access";
import CollectionMessagePauseList from "./pause-list";
import styles from "./pause-list.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Pausa de mensajes | FINSER PAY" };

export default async function CollectionMessagePausePage() {
  const { session } = await requireCentralAdminDashboardAccess();
  return <div className={styles.page}>
    <FinserNavigation admin adminCentral variant="requests" activeSection="portfolio" originalWordmark
      nombreUsuario={session.nombre} rolUsuario={session.rolNombre} />
    <main className={styles.content}>
      <PageHeader title="Pausa de mensajes" eyebrow="Cartera"
        description="Administra las cédulas con pausa temporal de mensajes de cobro."
        actions={<Link className="fp-ui-button is-secondary" href="/dashboard/cartera"><ArrowLeft size={18} aria-hidden="true" /> Volver a Cartera</Link>} />
      <CollectionMessagePauseList />
    </main>
  </div>;
}
