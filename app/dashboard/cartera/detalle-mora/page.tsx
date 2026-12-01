import Link from "next/link";
import { Filter, X } from "lucide-react";
import { notFound, redirect } from "next/navigation";
import { Button, Card, Select } from "@/app/_components/finser-ui";
import { requireAdminDashboardAccess } from "@/lib/dashboard-access";
import { isFinserPayCentralAlly } from "@/lib/aliados";
import { DelinquencyScopeError, delinquencyDetailHref, resolveDelinquencyDetailScope } from "@/lib/delinquency-detail-access";
import { ensureCreditAbonoAuditColumns } from "@/lib/credit-abono-audit";
import { getCreditDisplayNumbers } from "@/lib/credit-display-number-server";
import prisma from "@/lib/prisma";
import FinserNavigation from "../../_components/finser-navigation";
import { getDelinquencyDetailData } from "../../_lib/delinquency-detail-data";
import DelinquencyWorkspace from "./delinquency-workspace";
import portfolioStyles from "../cartera.module.css";
import styles from "./mora.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Detalle de mora | FINSER PAY" };
type Params = { aliadoId?: string | string[]; tipo?: string | string[]; grupo?: string | string[] };
const first = (value: string | string[] | undefined) => Array.isArray(value) ? value[0] : value;

export default async function DelinquencyDetailPage({ searchParams }: { searchParams?: Promise<Params> }) {
  const { session } = await requireAdminDashboardAccess();
  const params = searchParams ? await searchParams : {};
  const allies = isFinserPayCentralAlly(session.aliadoAccesoCodigo)
    ? await prisma.aliado.findMany({ select: { id: true, nombre: true, codigo: true }, orderBy: { nombre: "asc" } })
    : [];
  let scope;
  try { scope = resolveDelinquencyDetailScope(session, first(params.aliadoId), allies); }
  catch (error) {
    if (error instanceof DelinquencyScopeError) {
      if (error.status === 404) notFound();
      redirect("/dashboard");
    }
    throw error;
  }
  await ensureCreditAbonoAuditColumns();
  const { detail, credits, updatedAt } = await getDelinquencyDetailData(scope.aliadoId, scope.adminCentral);
  const requestedGroup = first(params.grupo);
  const requestedType = first(params.tipo);
  const groups = requestedType === "sede" ? detail.sites : requestedType === "vendedor" ? detail.sellers : null;
  const selectedGroup = requestedGroup ? groups?.find(group => group.key === requestedGroup) : null;
  if (requestedGroup && !selectedGroup) notFound();
  const selectedCredits = selectedGroup
    ? credits.filter(credit => (requestedType === "sede" ? credit.sedeKey : credit.sellerKey) === selectedGroup.key)
    : [];
  const displayNumbers = selectedGroup ? await getCreditDisplayNumbers(selectedCredits.map(credit => credit.id)) : new Map<number, string>();
  const creditLinks = Object.fromEntries([
    ...detail.sites.map(group => [group.key, `${delinquencyDetailHref(scope.aliadoId, { type: "sede", key: group.key })}#creditos-en-mora`]),
    ...detail.sellers.map(group => [`seller:${group.key}`, `${delinquencyDetailHref(scope.aliadoId, { type: "vendedor", key: group.key })}#creditos-en-mora`]),
  ]);
  const exportParams = scope.aliadoId ? `?aliadoId=${scope.aliadoId}` : "";

  return (
    <div className={portfolioStyles.page}>
      <FinserNavigation
        admin
        adminCentral={scope.adminCentral}
        nombreUsuario={session.nombre}
        rolUsuario={session.rolNombre}
        variant="requests"
        activeSection="portfolio"
        originalWordmark
      />

      <main className={portfolioStyles.content}>
        <DelinquencyWorkspace
          key={scope.aliadoId ?? "consolidado"}
          detail={detail}
          canViewBalances={scope.adminCentral}
          scopeLabel={scope.scopeLabel}
          updatedAt={updatedAt}
          exportHref={"/api/dashboard/cartera/detalle-mora/export" + exportParams}
          creditLinks={creditLinks}
          initialMode={requestedType === "vendedor" ? "vendedores" : "sedes"}
          filters={scope.adminCentral ? (
            <form action="/dashboard/cartera/detalle-mora" method="get" className={portfolioStyles.filterForm}>
              <label>
                <span>Aliado</span>
                <Select name="aliadoId" defaultValue={scope.aliadoId || ""} className={portfolioStyles.allySelect}>
                  <option value="">Todos los aliados</option>
                  {allies.map(ally => <option key={ally.id} value={ally.id}>{ally.nombre}</option>)}
                </Select>
              </label>
              <Button type="submit">
                <Filter size={16} aria-hidden="true" />
                Consultar
              </Button>
            </form>
          ) : undefined}
        >
          {selectedGroup ? (
            <Card id="creditos-en-mora" className={styles.detail} aria-labelledby="creditos-en-mora-titulo">
              <div className={styles.detailHeader}>
                <div>
                  <h2 id="creditos-en-mora-titulo" className={portfolioStyles.sectionTitle}>Créditos en mora · {selectedGroup.name}</h2>
                  <p>{selectedCredits.length} créditos · {scope.scopeLabel}</p>
                </div>
                <Link href={delinquencyDetailHref(scope.aliadoId)} className="fp-ui-button is-secondary">
                  <X size={16} aria-hidden="true" />
                  Cerrar detalle
                </Link>
              </div>
              <div className={styles.tableScroll} role="region" tabIndex={0} aria-label="Créditos en mora del grupo">
                <table className={styles.creditTable}>
                  <thead>
                    <tr>
                      {["Número de crédito", "Cliente", "Cédula", "Sede", "Vendedor", "Días de mora"].map(label => (
                        <th key={label} scope="col">{label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {selectedCredits.length ? selectedCredits.map(credit => (
                      <tr key={credit.id}>
                        <th scope="row">{displayNumbers.get(credit.id) || credit.folio}</th>
                        <td>{credit.clienteNombre}</td>
                        <td>{credit.clienteDocumento || "—"}</td>
                        <td>{credit.sedeNombre}</td>
                        <td>{credit.sellerNombre}</td>
                        <td className={styles.danger}>{credit.diasMora}</td>
                      </tr>
                    )) : (
                      <tr><td colSpan={6} className={styles.emptyCredits}>Este grupo no tiene créditos en mora.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </Card>
          ) : null}
        </DelinquencyWorkspace>
      </main>
    </div>
  );
}
