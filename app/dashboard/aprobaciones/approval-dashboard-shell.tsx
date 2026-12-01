import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { AppShell } from "@/app/_components/finser-ui";
import AdminSidebar from "@/app/dashboard/_components/admin-sidebar";
import FinserNavigation from "@/app/dashboard/_components/finser-navigation";
import { isFinserPayCentralAlly } from "@/lib/aliados";
import { isAdminRole, isApprovalAnalystRole } from "@/lib/roles";
import { getNominalApprovalWorkspaceSessionUser } from "@/lib/auth";
import AnalystNavigation from "./analyst-navigation";
import styles from "./analyst-navigation.module.css";

type ApprovalDashboardUser = {
  nombre: string;
  rolNombre: string;
  aliadoAccesoCodigo: string | null;
};

export default async function ApprovalDashboardShell({
  activeHref,
  children,
  user,
  evidenceWorkspace = false,
  analystWorkspace = activeHref.startsWith("/dashboard/aprobaciones/centro") || [
    "/dashboard/aprobaciones/solicitudes",
    "/dashboard/aprobaciones/cambio-imei",
    "/dashboard/aprobaciones/firma-seguro",
    "/dashboard/aprobaciones/liberar-consulta",
    "/dashboard/aprobaciones/sadmin",
  ].includes(activeHref),
}: {
  activeHref: string;
  children: ReactNode;
  user: ApprovalDashboardUser;
  analystWorkspace?: boolean;
  evidenceWorkspace?: boolean;
}) {
  const workspaceUser = await getNominalApprovalWorkspaceSessionUser();
  const nominalAnalyst = Boolean(workspaceUser)
    && (isApprovalAnalystRole(user.rolNombre) || analystWorkspace);
  const centerHome = activeHref === "/dashboard/aprobaciones/centro";
  const compact = activeHref === "/dashboard/aprobaciones/excepciones-mora";
  const collectionWorkspace = activeHref === "/dashboard/aprobaciones/gestion-cartera";
  if (activeHref === "/dashboard/aprobaciones" && evidenceWorkspace) return <div className={styles.exceptionShell}>{children}</div>;
  if (activeHref === "/dashboard/aprobaciones" && !nominalAnalyst) return <div className={styles.exceptionShell}><FinserNavigation admin adminCentral={isFinserPayCentralAlly(user.aliadoAccesoCodigo)} nombreUsuario={user.nombre} rolUsuario={user.rolNombre} variant="requests" />{children}</div>;
  if (nominalAnalyst && !collectionWorkspace) return <div className={styles.shell}>
    <AnalystNavigation userName={user.nombre} userRole={user.rolNombre} centralAdmin={isAdminRole(user.rolNombre)} compact={compact || activeHref === "/dashboard/aprobaciones"} centerHome={centerHome} originalWordmark={compact} />
    {!centerHome && <Link className={`${styles.back}${compact ? ` ${styles.compactBack}` : ""}`} href="/dashboard/aprobaciones/centro"><ArrowLeft aria-hidden="true" />Volver al Centro del analista</Link>}
    {children}
  </div>;
  if (compact && isFinserPayCentralAlly(user.aliadoAccesoCodigo) && user.rolNombre === "ADMIN") return <div className={styles.exceptionShell}>
    <FinserNavigation admin adminCentral nombreUsuario={user.nombre} rolUsuario={user.rolNombre} variant="requests" originalWordmark />
    <Link className={`${styles.back} ${styles.compactBack}`} href="/dashboard/aprobaciones"><ArrowLeft aria-hidden="true" />Volver a Aprobaciones</Link>
    {children}
  </div>;
  return (
    <AppShell
      className={isApprovalAnalystRole(user.rolNombre) ? "[--fp-muted:#626660] [--fp-border:#dedfdb]" : undefined}
      sidebar={
        <AdminSidebar
          activeHref={activeHref}
          adminCentral={isFinserPayCentralAlly(user.aliadoAccesoCodigo)}
          nombreUsuario={user.nombre}
          rolUsuario={user.rolNombre}
        />
      }
    >
      {children}
    </AppShell>
  );
}
