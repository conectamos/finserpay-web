import Link from "next/link";
import { AppShell } from "@/app/_components/finser-ui";
import AdminSidebar from "@/app/dashboard/_components/admin-sidebar";
import AdminWorkspaceTopbar from "@/app/dashboard/_components/admin-workspace-topbar";
import { requireCentralAdminDashboardAccess } from "@/lib/dashboard-access";
import MassCreditImportConsole from "./mass-credit-import-console";
import styles from "./mass-credit-import.module.css";

export const metadata = {
  title: "Créditos masivos | FINSER PAY",
  description: "Carga administrativa de créditos históricos cobrables",
};

export default async function CreditosMasivosPage() {
  const { session } = await requireCentralAdminDashboardAccess();

  return (
    <AppShell
      sidebar={
        <AdminSidebar
          activeHref="/dashboard/creditos-masivos"
          adminCentral
          nombreUsuario={session.nombre}
          rolUsuario={session.rolNombre}
        />
      }
    >
      <AdminWorkspaceTopbar
        parent="Créditos"
        current="Créditos masivos"
        userName={session.nombre}
        userRole={session.rolNombre}
        accentAvatar
        homeLink={
          <Link href="/dashboard" aria-label="FINSER PAY, ir al panel central" className={styles.brand}>
            <span className={styles.wordmark} aria-hidden="true" />
          </Link>
        }
      />
      <MassCreditImportConsole />
    </AppShell>
  );
}
