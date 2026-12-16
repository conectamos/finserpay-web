import Link from "next/link";
import { AppShell } from "@/app/_components/finser-ui";
import AdminSidebar from "@/app/dashboard/_components/admin-sidebar";
import AdminWorkspaceTopbar from "@/app/dashboard/_components/admin-workspace-topbar";
import { isFinserPayCentralAlly } from "@/lib/aliados";
import { requireCentralAdminDashboardAccess } from "@/lib/dashboard-access";
import AliadosClient from "./aliados-client";
import styles from "./aliados.module.css";

export const metadata = {
  title: "Aliados y cobertura | FINSER PAY",
  description: "Administración de aliados comerciales y cobertura por sedes",
};

export default async function AliadosPage() {
  const { session } = await requireCentralAdminDashboardAccess();
  const adminCentral = isFinserPayCentralAlly(session.aliadoAccesoCodigo);

  return (
    <AppShell
      className={styles.shell}
      sidebar={
        <AdminSidebar
          activeHref="/dashboard/aliados"
          adminCentral={adminCentral}
          nombreUsuario={session.nombre}
          rolUsuario={session.rolNombre}
        />
      }
    >
      <AdminWorkspaceTopbar
        parent="Administración"
        current="Aliados"
        userName={session.nombre}
        userRole={session.rolNombre}
        homeLink={
          <Link href="/dashboard" aria-label="FINSER PAY, ir al panel central" className={styles.brand}>
            <span className={styles.wordmark} aria-hidden="true" />
          </Link>
        }
      />
      <AliadosClient />
    </AppShell>
  );
}
