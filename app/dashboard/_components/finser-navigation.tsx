import Link from "next/link";
import type { ReactNode } from "react";
import { isAdminRole } from "@/lib/roles";
import { ClipboardList, ChartNoAxesColumnIncreasing, ChevronDown, LayoutGrid, Settings, Timer, UserRound, Wallet, WalletCards, type LucideIcon } from "lucide-react";
import FinserBrand from "@/app/_components/finser-brand";
import CentralDashboardMenu from "./central-dashboard-menu";
import LogoutButton from "./logout-button";
import { AttentionNotificationBell } from "./attention-notifications";
import styles from "./finser-navigation.module.css";
type Item = [string, string];

function NavigationMenu({ prefetch, label, items, active = false, icon: Icon }: { prefetch?: false; label: string; items: Item[]; active?: boolean; icon?: LucideIcon }) {
  return <div className={active ? styles.active : undefined}>
    <CentralDashboardMenu label={<span className={styles.navLabel}>{Icon && <Icon className={styles.sectionIcon} aria-hidden="true" />}{label}<ChevronDown aria-hidden="true" /></span>}>
      {items.map(([name, href]) => <Link href={href} key={href} prefetch={href === "/dashboard/fianzas" ? false : prefetch}>{name}</Link>)}
    </CentralDashboardMenu>
  </div>;
}

export default function FinserNavigation({prefetch,admin,adminCentral,isSupervisor=false,nombreUsuario,rolUsuario,variant="sale",activeSection="operation",accountActions,plainBrand=false,originalWordmark=false}:{prefetch?:false;admin:boolean;adminCentral:boolean;isSupervisor?:boolean;nombreUsuario:string;rolUsuario:string;variant?:"sale"|"requests"|"reports"|"settlement"|"administration";activeSection?:"operation"|"administration"|"reports"|"portfolio"|"integrations";accountActions?:ReactNode;plainBrand?:boolean;originalWordmark?:boolean;}) {
  const operation: Item[] = [
    ...(admin ? [[adminCentral ? "Aprobaciones" : "Pendientes", adminCentral ? "/dashboard/aprobaciones" : "/dashboard/pendientes"]] as Item[] : []),
    ["Nueva venta", "/dashboard/creditos"], ["Solicitudes", "/dashboard/solicitudes"],
    ...(admin && adminCentral && isAdminRole(rolUsuario) ? [["Atención", "/dashboard/atencion"]] as Item[] : []),
    ["Simulador", "/dashboard/creditos?mode=simulator"],
    ...(admin || isSupervisor ? [["Clientes", "/dashboard/clientes"], ["Recaudos", "/dashboard/abonos"]] as Item[] : []),
    ...(admin ? [["Pagos aliado", "/dashboard/pagos-aliados"], ["Reportes", "/dashboard/reportes"]] as Item[] : []),
    ...(adminCentral ? [["Créditos masivos", "/dashboard/creditos-masivos"], ["Excepciones por mora", "/dashboard/aprobaciones/excepciones-mora"]] as Item[] : []),
  ];
  const administration: Item[] = [
    ...(admin && adminCentral ? [["Analistas", "/dashboard/aprobaciones/centro"]] as Item[] : []),
    ...(adminCentral ? [["Comisiones", "/dashboard/comisiones"], ["Aliados", "/dashboard/aliados"], ["¿Dónde comprar?", "/dashboard/comercios-publicos"], ["Lista negra", "/dashboard/lista-negra"]] as Item[] : []),
    ["Sedes", "/dashboard/sedes"], ["Usuarios", "/dashboard/usuarios"],
    ...(admin ? [["Catálogo de equipos", "/dashboard/catalogo-equipos"]] as Item[] : []),
    ...(admin && !adminCentral && isAdminRole(rolUsuario) ? [["Cupos de consultas", "/dashboard/cupos-consultas"]] as Item[] : []),
    ...(adminCentral ? [["Parámetros de crédito", "/dashboard/parametros-credito"]] as Item[] : []),
  ];
  const portfolio: Item[] = [
    ...(admin ? [["Resumen", "/dashboard/cartera"], ["Detalle de mora", "/dashboard/cartera/detalle-mora"]] as Item[] : []),
    ...(admin && adminCentral && isAdminRole(rolUsuario) ? [["Ejecución de fianzas", "/dashboard/fianzas"]] as Item[] : []),
    ...(admin ? [["Riesgo por referencia", "/dashboard/riesgo-referencia"]] as Item[] : []),
    ...(adminCentral ? [["Gestión de cartera", "/dashboard/aprobaciones/gestion-cartera"]] as Item[] : []),
    ...(admin && adminCentral ? [["Recaudo por corte", "/dashboard/reportes/recaudo-por-corte"]] as Item[] : []),
  ];
  const integrations: Item[] = [["Integraciones", "/dashboard/integraciones"], ["Enrolamiento iPhone", "/dashboard/integraciones/enrolamiento-iphone"], ["Historial DataCrédito", "/dashboard/datacredito"], ["Liberar consultas", "/dashboard/datacredito/liberaciones"], ["Equality Zero Touch", "/dashboard/equality"]];

  if (variant === "settlement") {
    const initials = nombreUsuario.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase();
    return <header className={`${styles.topbar} ${styles.settlement}`}>
      <Link prefetch={prefetch} href="/dashboard" aria-label="FINSER PAY, inicio" className={styles.brand}><FinserBrand dark accentPay wordmarkOnly showTagline={false} /></Link>
      <nav className={styles.navigation} aria-label="Navegación principal">
        <Link prefetch={prefetch} href="/dashboard"><LayoutGrid aria-hidden="true" />Panel</Link>
        <NavigationMenu prefetch={prefetch} label="Operación" icon={Timer} items={operation.filter(([, href]) => href !== "/dashboard/pagos-aliados" && href !== "/dashboard/reportes")} />
        {(admin || isSupervisor) && portfolio.length > 0 && <NavigationMenu prefetch={prefetch} label="Cartera" icon={WalletCards} items={portfolio} active={activeSection === "portfolio"} />}
        {admin && <Link prefetch={prefetch} href="/dashboard/pagos-aliados" className={styles.active} aria-current="page"><Wallet aria-hidden="true" />Pagos</Link>}
        {admin && <Link prefetch={prefetch} href="/dashboard/reportes"><ChartNoAxesColumnIncreasing aria-hidden="true" />Reportes</Link>}
      </nav>
      <div className={styles.account}>
        <AttentionNotificationBell />
        {admin && <CentralDashboardMenu summaryClassName={styles.settings} label={<><Settings aria-hidden="true" /><span className={styles.srOnly}>Administración e integraciones</span></>}>
          <strong className={styles.menuHeading}>Administración</strong>
          {administration.map(([name, href]) => <Link prefetch={prefetch} href={href} key={href}>{name}</Link>)}
          {adminCentral && <><strong className={styles.menuHeading}>Integraciones</strong>{integrations.map(([name, href]) => <Link prefetch={prefetch} href={href} key={href}>{name}</Link>)}</>}
        </CentralDashboardMenu>}
        <CentralDashboardMenu summaryClassName={styles.settlementProfile} label={<><span className={styles.avatar}>{initials || <UserRound aria-hidden="true" />}</span><span className={styles.profileName}>{nombreUsuario}</span><ChevronDown aria-hidden="true" /><span className={styles.srOnly}>Perfil de {nombreUsuario}</span></>}>
          <div className={styles.identity}><strong>{nombreUsuario}</strong><span>{rolUsuario}</span></div>
          {!admin && <Link prefetch={prefetch} href="/dashboard/pin">Cambiar PIN</Link>}
          {admin && <Link prefetch={prefetch} href="/dashboard/contrasena">Cambiar contraseña</Link>}
          <LogoutButton className={styles.logout} showIcon />
        </CentralDashboardMenu>
      </div>
    </header>;
  }
return (<header className={`${styles.topbar} ${variant === "requests" ? styles.requests : ""} ${variant === "reports" || variant === "administration" ? styles.reports : ""} ${variant === "administration" ? styles.administration : ""} ${plainBrand ? styles.plainBrand : ""}`}>
      <Link prefetch={prefetch} href="/dashboard" aria-label="FINSER PAY, inicio" className={styles.brand}><FinserBrand dark={!plainBrand} accentPay wordmarkOnly={variant === "sale" || variant === "administration"} mini={variant !== "sale"} originalWordmark={originalWordmark} plainMark={variant === "reports"} showTagline={false} /></Link>
      <nav className={styles.navigation} aria-label="Navegación principal">
        <Link prefetch={prefetch} href="/dashboard">{variant === "reports" ? "Panel central" : "Inicio"}</Link>
        <NavigationMenu prefetch={prefetch} label="Operación" items={operation} active={activeSection==="operation"} />
        {(admin || isSupervisor) && portfolio.length > 0 && <NavigationMenu prefetch={prefetch} label="Cartera" items={portfolio} active={activeSection === "portfolio"} />}
        {variant === "reports" && admin && <Link prefetch={prefetch} href="/dashboard/reportes" className={styles.active} aria-current="location">Reportes</Link>}
        {admin && <NavigationMenu prefetch={prefetch} label="Administración" items={administration} active={activeSection==="administration"} />}
        {(variant === "requests" || variant === "reports" || variant === "administration") && adminCentral && <NavigationMenu prefetch={prefetch} label="Integraciones" items={integrations} active={activeSection === "integrations"} />}
      </nav>
      <div className={styles.account}>
        <AttentionNotificationBell />
        {accountActions && <div className={styles.support}>{accountActions}</div>}
        {variant === "reports" && adminCentral && <Link prefetch={prefetch} className={styles.notification} href="/dashboard/aprobaciones" aria-label="Consultar bienvenidas y aprobaciones"><ClipboardList aria-hidden="true" /></Link>}
        {variant === "requests" && <Link prefetch={prefetch} className={styles.notification} href="/dashboard/solicitudes?estado=PROCESO" aria-label="Consultar solicitudes en proceso"><ClipboardList aria-hidden="true" /></Link>}
        <CentralDashboardMenu summaryClassName={variant !== "sale" ? styles.requestProfile : styles.profile} label={variant !== "sale" ? <><span className={styles.avatar}>{nombreUsuario.trim().split(/\s+/).slice(0,2).map(part => part[0]).join("").toUpperCase()}</span><span className={styles.profileName}>{nombreUsuario}</span><ChevronDown aria-hidden="true" /></> : <><UserRound aria-hidden="true" /><span className={styles.srOnly}>Perfil de {nombreUsuario}</span></>}>
          <div className={styles.identity}><strong>{nombreUsuario}</strong><span>{rolUsuario}</span></div>
          {!admin && <Link prefetch={prefetch} href="/dashboard/pin">Cambiar PIN</Link>}
          {admin && <Link prefetch={prefetch} href="/dashboard/contrasena">Cambiar contraseña</Link>}
          <LogoutButton className={styles.logout} showIcon />
        </CentralDashboardMenu>
        <span className={styles.srOnly}>Perfil de {nombreUsuario}</span>
      </div>
    </header>);
}
