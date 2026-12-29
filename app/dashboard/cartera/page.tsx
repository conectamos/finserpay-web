import Link from "next/link";
import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import type { Prisma } from "@/app/generated/prisma/client";
import {
  Download,
  FileText,
  Filter,
  History,
  Info,
  Plus,
  RotateCcw,
  MessageSquareOff,
  type LucideIcon,
} from "lucide-react";
import prisma from "@/lib/prisma";
import { creditDisplayNumber } from "@/lib/credit-display-number";
import { getCreditDisplayNumbers, withCreditDisplayNumber } from "@/lib/credit-display-number-server";
import { requireAdminDashboardAccess } from "@/lib/dashboard-access";
import {
  ALIADO_FINSER_PAY,
  ensureAliadoSchema,
  isFinserPayCentralAlly,
  resolveRedescuentoPercentageByPlatform,
} from "@/lib/aliados";
import { resolveAllyPaymentPlatform } from "@/lib/ally-payments-core";
import { resolveCarteraAliadoId } from "@/lib/cartera-access";
import { resolveCarteraDaysPastDue } from "@/lib/cartera-due-days";
import { isExcludedCarteraCreditState } from "@/lib/cartera-export";
import { localClaimsAppEnabled as claimsRegistryAppEnabled } from "@/lib/fianza-registry-http";
import { normalizeCreditDevicePlatform } from "@/lib/credit-factory";
import { resolveCapitalOriginal } from "@/lib/credit-capital";
import { resolveCreditInformativeBalance } from "@/lib/credit-informative-balance";
import { splitOutstandingBalance } from "@/lib/credit-outstanding-balance";
import { buildCreditPaymentPlan } from "@/lib/credit-payment-plan";
import { CREDIT_WARRANTY_ALERT_DAYS, getOpenCreditWarranties, type OpenCreditWarranty } from "@/lib/credit-warranty-storage";
import { calculatePortfolioProfit, resolvePortfolioInvestment } from "@/lib/portfolio-profit";
import { getPortfolioCollectionEvidence } from "@/lib/portfolio-collection-evidence";
import { calculatePortfolioCollections, type PortfolioCollectionCredit } from "@/lib/portfolio-collections";
import PortfolioCollectionBreakdown from "./portfolio-collection-breakdown";
import PortfolioProfitBreakdown from "./portfolio-profit-breakdown";
import { Badge, Button, Card, EmptyState, PageHeader, Select, StatusPill } from "@/app/_components/finser-ui";
import FinserNavigation from "../_components/finser-navigation";
import FianzaSelection, { FianzaCheckbox } from "./fianza-selection";
import PortfolioCollections from "./portfolio-collections";
import PortfolioTabs, { PortfolioCalculationLink } from "./portfolio-tabs";
import styles from "./cartera.module.css";

export const metadata = {
  title: "Cartera | FINSER PAY",
  description: "Salud de cartera, mora y recuperacion de creditos",
};

type RiskBucket = "alDia" | "temprana" | "mayor" | "avanzada" | "pagado";
type CarteraPageProps = {
  searchParams?: Promise<{
    aliadoId?: string | string[] | undefined;
    plataforma?: string | string[] | undefined;
    platform?: string | string[] | undefined;
    vista?: string | string[] | undefined;
  }>;
};

const riskLabels: Record<RiskBucket, string> = {
  alDia: "Al dia",
  temprana: "Mora temprana",
  mayor: "Mora mayor",
  avanzada: "Mora avanzada",
  pagado: "Pagado",
};

const riskRank: Record<RiskBucket, number> = {
  pagado: 0,
  alDia: 1,
  temprana: 2,
  mayor: 3,
  avanzada: 4,
};

const moneyFormatter = new Intl.NumberFormat("es-CO", {
  style: "currency",
  currency: "COP",
  maximumFractionDigits: 0,
});

const percentFormatter = new Intl.NumberFormat("es-CO", {
  maximumFractionDigits: 1,
});

const warrantyDateFormatter = new Intl.DateTimeFormat("es-CO", { dateStyle: "medium", timeZone: "UTC" });

function money(value: number) {
  return moneyFormatter.format(Math.round(Number(value || 0)));
}

function percent(value: number) {
  return `${percentFormatter.format(Number.isFinite(value) ? value : 0)}%`;
}

function bucketFromDays(days: number, saldoPendiente: number): RiskBucket {
  if (saldoPendiente <= 0) {
    return "pagado";
  }

  if (days > 30) {
    return "avanzada";
  }

  if (days > 15) {
    return "mayor";
  }

  if (days > 0) {
    return "temprana";
  }

  return "alDia";
}

function ratio(part: number, total: number) {
  return total > 0 ? (part / total) * 100 : 0;
}

function firstSearchParam(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

function firstFamilyReferencePhone(snapshot: unknown) {
  if (typeof snapshot !== "object" || snapshot === null) {
    return "";
  }

  const root = snapshot as Record<string, unknown>;
  const cliente =
    typeof root.cliente === "object" && root.cliente !== null
      ? (root.cliente as Record<string, unknown>)
      : null;
  const references = Array.isArray(cliente?.referenciasFamiliares)
    ? cliente.referenciasFamiliares
    : [];
  const first = references[0];

  if (typeof first !== "object" || first === null) {
    return "";
  }

  const record = first as Record<string, unknown>;

  return typeof record.telefono === "string" ? record.telefono : "";
}

function buildCarteraExportHref(input: {
  aliadoId: number | null;
  plataforma: "ANDROID" | "IPHONE" | null;
  scope?: "mora";
}) {
  const params = new URLSearchParams();

  if (input.aliadoId) {
    params.set("aliadoId", String(input.aliadoId));
  }

  if (input.plataforma) {
    params.set("plataforma", input.plataforma);
  }

  if (input.scope) {
    params.set("scope", input.scope);
  }

  const query = params.toString();
  return `/api/dashboard/cartera/export${query ? `?${query}` : ""}`;
}

export default async function CarteraPage({ searchParams }: CarteraPageProps) {
  const { session } = await requireAdminDashboardAccess();
  await ensureAliadoSchema(prisma);

  const params = searchParams ? await searchParams : {};
  const adminCentral = isFinserPayCentralAlly(session.aliadoAccesoCodigo);
  const selectedAliadoScopeId = resolveCarteraAliadoId({
    adminCentral,
    ownAliadoId: session.aliadoAccesoId,
    requestedAliadoId: firstSearchParam(params.aliadoId),
  });

  if (!adminCentral && !selectedAliadoScopeId) {
    redirect("/dashboard");
  }

  const selectedPlatform = normalizeCreditDevicePlatform(
    firstSearchParam(params.plataforma) ?? firstSearchParam(params.platform)
  );
  const today = new Date();
  const aliados = await prisma.aliado.findMany({
    where: adminCentral
      ? {
          activo: true,
          NOT: {
            codigo: ALIADO_FINSER_PAY.codigo,
          },
        }
      : {
          activo: true,
          id: selectedAliadoScopeId || -1,
        },
    select: {
      id: true,
      nombre: true,
      codigo: true,
      redescuentoPorcentaje: true,
      redescuentoAndroidPorcentaje: true,
      redescuentoIphonePorcentaje: true,
    },
    orderBy: {
      nombre: "asc",
    },
  });
  const selectedAliado = selectedAliadoScopeId
    ? aliados.find((aliado) => aliado.id === selectedAliadoScopeId) || null
    : null;

  if (!adminCentral && !selectedAliado) {
    redirect("/dashboard");
  }

  const selectedAliadoId = selectedAliado?.id || null;
  const selectedAliadoLabel = selectedAliado?.nombre || "Todos los aliados";
  const selectedPlatformLabel =
    selectedPlatform === "IPHONE"
      ? "Producto iPhone"
      : selectedPlatform === "ANDROID"
        ? "Producto Android"
        : "Todos los productos";
  const hasRemovableFilters = Boolean(selectedPlatform || (adminCentral && selectedAliadoId));
  const exportHref = buildCarteraExportHref({
    aliadoId: selectedAliadoId,
    plataforma: selectedPlatform,
  });
  const overdueExportHref = buildCarteraExportHref({
    aliadoId: selectedAliadoId,
    plataforma: selectedPlatform,
    scope: "mora",
  });
  const creditWhere: Prisma.CreditoWhereInput = selectedAliadoId
    ? {
        sede: {
          aliadoId: selectedAliadoId,
        },
      }
    : {};
  const gastoWhere: Prisma.GastoCarteraWhereInput = selectedAliadoId
    ? {
        sede: {
          aliadoId: selectedAliadoId,
        },
      }
    : {};

  const platformCreditIds = selectedPlatform
    ? (
        await prisma.credito.findMany({
          where: creditWhere,
          select: {
            id: true,
            contratoSnapshot: true,
            equipoMarca: true,
          },
          orderBy: {
            createdAt: "desc",
          },
        })
      )
        .filter(
          (credito) =>
            resolveAllyPaymentPlatform(
              credito.contratoSnapshot,
              credito.equipoMarca
            ) === selectedPlatform
        )
        .map((credito) => credito.id)
    : null;
  const filteredCreditWhere: Prisma.CreditoWhereInput = platformCreditIds
    ? {
        AND: [creditWhere, { id: { in: platformCreditIds } }],
      }
    : creditWhere;

  const [creditos, gastosOperacion, openWarranties] = await Promise.all([
    prisma.credito.findMany({
      where: filteredCreditWhere,
      // The portfolio uses financial and schedule data. Avoid transferring the
      // document photos, signatures and other evidence stored on the credit.
      select: {
        id: true,
        folio: true,
        clienteNombre: true,
        clienteDocumento: true,
        clienteTelefono: true,
        estado: true,
        imei: true,
        deviceUid: true,
        referenciaEquipo: true,
        equipoMarca: true,
        equipoModelo: true,
        contratoSnapshot: true,
        planCapitalVigente: true,
        montoCredito: true,
        valorCuota: true,
        plazoMeses: true,
        frecuenciaPago: true,
        fechaPrimerPago: true,
        fechaProximoPago: true,
        pazYSalvoEmitidoAt: true,
        saldoBaseFinanciado: true,
        valorEquipoTotal: true,
        cuotaInicial: true,
        valorFianza: true,
        valorInteres: true,
        tasaInteresEa: true,
        fianzaPorcentaje: true,
        amortizacion: adminCentral ? {
          select: {
            calculoVersion: true,
            frecuenciaPago: true,
            valorFinanciado: true,
            cuotaComercial: true,
            totalPagar: true,
            totalInteres: true,
            totalFianza: true,
            totalSeguro: true,
            numeroCuotas: true,
          },
        } : false,
        liquidacionAliadoCredito: {
          select: {
            valorPagar: true,
            valorIntermediacion: true,
            estado: true,
            liquidacion: { select: { estado: true } },
          },
        },
        abonos: {
          where: {
            estado: {
              not: "ANULADO",
            },
          },
          select: {
            valor: true,
            fechaAbono: true,
            id: adminCentral,
            observacion: adminCentral,
          },
          orderBy: {
            fechaAbono: "asc",
          },
        },
        sede: {
          select: {
            nombre: true,
            aliado: {
              select: {
                id: true,
                nombre: true,
                codigo: true,
                redescuentoPorcentaje: true,
                redescuentoAndroidPorcentaje: true,
                redescuentoIphonePorcentaje: true,
              },
            },
          },
        },
      },
      orderBy: {
        createdAt: "desc",
      },
    }),
    prisma.gastoCartera.findMany({
      where: gastoWhere,
      select: {
        valor: true,
      },
    }),
    getOpenCreditWarranties(filteredCreditWhere, today),
  ]);

  const scopedCredits = creditos
    .filter((credito) => !isExcludedCarteraCreditState(credito.estado))
    .filter(
      (credito) =>
        !selectedPlatform ||
        resolveAllyPaymentPlatform(
          credito.contratoSnapshot,
          credito.equipoMarca
        ) === selectedPlatform
    );
  const [displayNumbers, collectionEvidence] = await Promise.all([
    getCreditDisplayNumbers(creditos.map(credito => credito.id)),
    adminCentral ? getPortfolioCollectionEvidence(scopedCredits.map(credit => ({
      id: credit.id,
      hasPayments: credit.abonos.some(payment => payment.valor > 0),
      hasAmortization: credit.amortizacion != null,
      revised: credit.planCapitalVigente != null,
    }))) : new Map(),
  ]);
  const collectionCredits: PortfolioCollectionCredit[] = [];
  const cartera = scopedCredits.map((credito) => {
      const plan = buildCreditPaymentPlan({
        planCapitalVigente: credito.planCapitalVigente,
        montoCredito: credito.montoCredito,
        valorCuota: credito.valorCuota,
        plazoMeses: credito.plazoMeses,
        frecuenciaPago: credito.frecuenciaPago,
        fechaPrimerPago: credito.fechaPrimerPago,
        fechaProximoPago: credito.fechaProximoPago,
        abonos: credito.abonos,
        today,
        settled: Boolean(credito.pazYSalvoEmitidoAt),
      });
      const overdueInstallments = plan.installments.filter(
        (installment) => installment.estaEnMora && installment.saldoPendiente > 0
      );
      const diasMora = overdueInstallments.length
        ? resolveCarteraDaysPastDue({ installments: overdueInstallments, nextInstallment: null }, today)
        : 0;
      const bucket = bucketFromDays(diasMora, plan.saldoPendiente);
      const saldoMora = overdueInstallments.reduce(
        (sum, installment) => sum + installment.saldoPendiente,
        0
      );
      const creditoAutorizado =
        Number(credito.saldoBaseFinanciado || 0) ||
        Math.max(0, Number(credito.valorEquipoTotal || 0) - Number(credito.cuotaInicial || 0));
      const balanceInput = {
        planCapitalVigente: credito.planCapitalVigente,
        totalAbonado: plan.totalPaid,
        cuotaInicial: Number(credito.cuotaInicial || 0),
        montoCredito: Number(credito.montoCredito || 0),
        saldoBaseFinanciado: Number(credito.saldoBaseFinanciado || 0),
        saldoPendiente: plan.saldoPendiente,
        valorEquipoTotal: Number(credito.valorEquipoTotal || 0),
        valorFianza: Number(credito.valorFianza || 0),
        valorInteres: Number(credito.valorInteres || 0),
        contratoSnapshot: credito.contratoSnapshot,
        valorCuota: Number(credito.valorCuota || 0),
        plazoMeses: credito.plazoMeses,
      };
      const informativeTerms = {
        ...balanceInput,
        frecuenciaPago: credito.frecuenciaPago,
        tasaInteresEa: Number(credito.tasaInteresEa || 0),
        fianzaPorcentaje: Number(credito.fianzaPorcentaje || 0),
        amortizacion: credito.amortizacion,
      };
      if (adminCentral && plan.totalPaid > 0) {
        collectionCredits.push({ id: credito.id, totalPaid: plan.totalPaid, credit: informativeTerms,
          plannedInstallments: plan.installments, payments: credito.abonos, settled: Boolean(credito.pazYSalvoEmitidoAt) });
      }
      const committedBalance = adminCentral && diasMora > 0 && plan.saldoPendiente > 0
        ? resolveCreditInformativeBalance(informativeTerms)
        : null;
      const plataforma = resolveAllyPaymentPlatform(
        credito.contratoSnapshot,
        credito.equipoMarca
      );

      const redescuentoPorcentaje = resolveRedescuentoPercentageByPlatform(
        credito.sede.aliado || {}, plataforma
      );
      const registeredSettlement = credito.liquidacionAliadoCredito;
      const paidSettlement = registeredSettlement?.estado === "PAGADO" &&
        registeredSettlement.liquidacion.estado === "PAGADA" ? registeredSettlement : null;
      const investment = resolvePortfolioInvestment({
        authorizedCapital: creditoAutorizado,
        backingPercentage: redescuentoPorcentaje,
        recordedNetInvestment: paidSettlement ? Number(paidSettlement.valorPagar) : null,
      });

      return {
        ...withCreditDisplayNumber({ id: credito.id, folio: credito.folio }, displayNumbers),
        imei: credito.imei || credito.deviceUid || "Sin IMEI",
        clienteNombre: credito.clienteNombre,
        clienteDocumento: credito.clienteDocumento || "",
        estado: credito.estado,
        clienteTelefono: credito.clienteTelefono || "",
        primeraReferenciaTelefono: firstFamilyReferencePhone(credito.contratoSnapshot),
        referencia:
          credito.referenciaEquipo ||
          [credito.equipoMarca, credito.equipoModelo].filter(Boolean).join(" ") ||
          "Equipo",
        sede: credito.sede.nombre,
        aliado: credito.sede.aliado?.nombre || "Sin aliado",
        plataforma,
        capitalOriginal: resolveCapitalOriginal(credito),
        inversionNeta: investment.amount,
        inversionEstimada: investment.estimated,
        respaldo: paidSettlement
          ? Number(paidSettlement.valorIntermediacion)
          : Math.round((creditoAutorizado - investment.amount) * 100) / 100,
        cuotaInicial: Number(credito.cuotaInicial || 0),
        creditoAutorizado,
        montoCredito: Number(credito.montoCredito || 0),
        gananciaProyectada: Math.max(
          0,
          Number(credito.montoCredito || 0) - creditoAutorizado
        ),
        saldoPendiente: plan.saldoPendiente,
        saldoCapital: committedBalance?.balances.saldoCapital ?? splitOutstandingBalance(balanceInput).saldoCapital,
        committedBalance,
        totalPaid: plan.totalPaid,
        paidCount: plan.paidCount,
        pendingCount: plan.pendingCount,
        overdueCount: plan.overdueCount,
        saldoMora,
        diasMora,
        bucket,
        nextDueDate: plan.nextInstallment?.fechaVencimiento || null,
        nextDueValue: plan.nextInstallment?.saldoPendiente || 0,
      };
    });

  const portfolioCreditIds = new Set(cartera.map((item) => item.id));
  const portfolioWarranties = openWarranties.filter((warranty) => portfolioCreditIds.has(warranty.creditId));
  const warrantyCreditIds = new Set(portfolioWarranties.map((warranty) => warranty.creditId));
  const activeCredits = cartera.filter((item) => item.saldoPendiente > 0);
  const overdueCredits = activeCredits.filter((item) => item.bucket !== "alDia");
  const healthyCredits = activeCredits.filter((item) => item.bucket === "alDia");
  const healthyCreditsCount = healthyCredits.length;
  const totalSano = healthyCredits.reduce((cents, item) => cents + Math.round(item.saldoPendiente * 100), 0) / 100;
  const paidCredits = cartera.filter((item) => item.saldoPendiente <= 0);
  const totalPendiente = activeCredits.reduce((sum, item) => sum + item.saldoPendiente, 0);
  const totalMora = activeCredits.reduce((sum, item) => sum + item.saldoMora, 0);
  const totalPagado = cartera.reduce((sum, item) => sum + item.totalPaid, 0);
  const collectionBreakdown = adminCentral ? calculatePortfolioCollections(collectionCredits, collectionEvidence) : null;
  const totalCredito = cartera.reduce((sum, item) => sum + item.montoCredito, 0);
  const totalInvertido = cartera.reduce((sum, item) => sum + item.inversionNeta, 0);
  const estimatedInvestments = cartera.filter((item) => item.inversionEstimada);
  const totalInversionEstimada = estimatedInvestments.reduce((sum, item) => sum + item.inversionNeta, 0);
  const totalComprometidoMora = overdueCredits.reduce((cents, item) => cents + Math.round(item.saldoPendiente * 100), 0) / 100;
  const committedBalanceCents = { saldoCapital: 0, saldoIntereses: 0, saldoFianza: 0, saldoSeguro: 0 };
  let moraBalanceNeedsReview = false;
  let moraBalanceEstimated = false;
  for (const { committedBalance } of overdueCredits) {
    if (!committedBalance) continue;
    const { balances, source } = committedBalance;
    committedBalanceCents.saldoCapital += Math.round(balances.saldoCapital * 100);
    committedBalanceCents.saldoIntereses += Math.round(balances.saldoIntereses * 100);
    committedBalanceCents.saldoFianza += Math.round(balances.saldoFianza * 100);
    committedBalanceCents.saldoSeguro += Math.round(balances.saldoSeguro * 100);
    moraBalanceNeedsReview ||= source === "REQUIERE_CONCILIACION";
    moraBalanceEstimated ||= source === "ESTIMADO" || source === "RECONSTRUIDO";
  }
  const committedBalances = {
    saldoCapital: committedBalanceCents.saldoCapital / 100,
    saldoIntereses: committedBalanceCents.saldoIntereses / 100,
    saldoFianza: committedBalanceCents.saldoFianza / 100,
    saldoSeguro: committedBalanceCents.saldoSeguro / 100,
  };
  const bolsaRespaldoMora = activeCredits.reduce(
    (sum, item) =>
      sum + item.respaldo,
    0
  );
  const gananciaReconocida = paidCredits.reduce(
    (sum, item) => sum + item.gananciaProyectada,
    0
  );
  const totalGastosOperacion = gastosOperacion.reduce(
    (sum, item) => sum + Number(item.valor || 0),
    0
  );
  const profitInput = {
    outstandingBalance: totalSano,
    accumulatedCollections: totalPagado,
    accumulatedInvestment: totalInvertido,
    operatingExpenses: totalGastosOperacion,
    recognizedProfit: gananciaReconocida,
  };
  const totalGanancias = calculatePortfolioProfit(profitInput);

  const bucketValues = {
    temprana: activeCredits
      .filter((item) => item.bucket === "temprana")
      .reduce((sum, item) => sum + item.saldoPendiente, 0),
    mayor: activeCredits
      .filter((item) => item.bucket === "mayor")
      .reduce((sum, item) => sum + item.saldoPendiente, 0),
    avanzada: activeCredits
      .filter((item) => item.bucket === "avanzada")
      .reduce((sum, item) => sum + item.saldoPendiente, 0),
  };

  const clientRisk = new Map<string, RiskBucket>();
  for (const item of activeCredits) {
    const key = item.clienteDocumento || item.clienteNombre || String(item.id);
    const current = clientRisk.get(key);

    if (!current || riskRank[item.bucket] > riskRank[current]) {
      clientRisk.set(key, item.bucket);
    }
  }

  const clientsTemprana = [...clientRisk.values()].filter((value) => value === "temprana").length;
  const clientsMayor = [...clientRisk.values()].filter((value) => value === "mayor").length;
  const clientsAvanzada = [...clientRisk.values()].filter((value) => value === "avanzada").length;
  const clientsMora = clientsTemprana + clientsMayor + clientsAvanzada;
  const pctMora = ratio(totalMora, totalPendiente);
  const pctSana = ratio(totalSano, totalPendiente);
  const pctRecuperado = ratio(totalPagado, totalCredito);
  const pctPagados = ratio(paidCredits.length, cartera.length);

  const health =
    totalPendiente <= 0
      ? {
          label: "Cartera cerrada",
          tone: "border-emerald-200 bg-emerald-50 text-emerald-900",
          detail: "No hay saldo pendiente por cobrar en los creditos activos.",
        }
      : pctMora <= 8 && clientsAvanzada === 0
        ? {
            label: "Vas bien",
            tone: "border-emerald-200 bg-emerald-50 text-emerald-900",
            detail: "La mora esta controlada. Mantener seguimiento antes del vencimiento.",
          }
        : pctMora <= 18 && clientsAvanzada <= 2
          ? {
              label: "Alerta temprana",
              tone: "border-amber-200 bg-amber-50 text-amber-900",
              detail: "La cartera necesita gestion diaria para evitar que la mora avance.",
            }
          : {
              label: "Riesgo alto",
              tone: "border-red-200 bg-red-50 text-red-900",
              detail: "Prioriza el seguimiento de los créditos vencidos y respeta sus autorizaciones vigentes.",
            };

  const riskRows = [...overdueCredits]
    .sort((a, b) => b.diasMora - a.diasMora || b.saldoPendiente - a.saldoPendiente);
  const withFianzaSelection = (table: ReactNode) => adminCentral && riskRows.length ? (
    <FianzaSelection key={`${selectedAliadoId}-${selectedPlatform}`} creditIds={riskRows.map(({ id }) => id)}>
      {table}
    </FianzaSelection>
  ) : table;
  const claimsLink = adminCentral && claimsRegistryAppEnabled()
    && claimsRegistryAppEnabled((await headers()).get("host"));
  const lastUpdatedLabel = new Intl.DateTimeFormat("es-CO", {
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    month: "short",
    timeZone: "America/Bogota",
  }).format(today);

  return (
    <div className={styles.page}>
      <div className={styles.navigation}>
        <FinserNavigation
          admin
          variant="requests"
          activeSection="portfolio"
          originalWordmark
          adminCentral={adminCentral}
          nombreUsuario={session.nombre}
          rolUsuario={session.rolNombre}
        />
      </div>

      <main className={styles.content}>
        <PageHeader className={styles.heading} title="Cartera"
          description={<>{selectedAliadoLabel} · {selectedPlatformLabel}</>}
          actions={<>
            <ActionLink href={exportHref} icon={Download} label="Exportar Excel" />
            <ActionLink href="/dashboard/reportes/creditos" icon={FileText} label="Créditos" />
            {claimsLink && <Link prefetch={false} className="fp-ui-button is-secondary" href="/dashboard/cartera/reclamaciones">
              <FileText size={16} aria-hidden="true" /> Reclamaciones
            </Link>}
            {adminCentral ? <ActionLink href="/dashboard/cartera/pausa-mensajes" icon={MessageSquareOff} label="Pausa de mensajes" /> : null}
          </>} />
        <Card className={styles.filters}>
          <form id="cartera-filtros" action="/dashboard/cartera" className={styles.filterForm}>
            {adminCentral ? (
              <label>
                <span>Aliado</span>
                <Select
                  name="aliadoId"
                  defaultValue={selectedAliadoId ? String(selectedAliadoId) : ""}
                  className={styles.allySelect}
                >
                  <option value="">Todos los aliados</option>
                  {aliados.map((aliado) => (
                    <option key={aliado.id} value={aliado.id}>
                      {aliado.nombre}
                    </option>
                  ))}
                </Select>
              </label>
            ) : null}
            <label>
              <span>Producto</span>
              <Select
                name="plataforma"
                defaultValue={selectedPlatform || ""}
                className={styles.productSelect}
              >
                <option value="">Todos los productos</option>
                <option value="IPHONE">iPhone</option>
                <option value="ANDROID">Android</option>
              </Select>
            </label>
            <div className="flex gap-2">
              <Button type="submit" className={styles.applyFilters}>
                <Filter className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
                Aplicar
              </Button>
              {hasRemovableFilters ? (
                <Link
                  href="/dashboard/cartera"
                  title="Quitar filtros"
                  aria-label="Quitar filtros"
                  className="fp-ui-button is-secondary"
                >
                  <RotateCcw className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
                  Limpiar
                </Link>
              ) : null}
            </div>
          </form>
          <p className={styles.updated}><History size={15} aria-hidden="true" />Actualizada {lastUpdatedLabel}</p>
        </Card>

        <PortfolioTabs
          initialTab={adminCentral && params.vista === "financiera" ? "financial" : "summary"}
          summary={
            <>
              {adminCentral ? (
                <dl className={styles.metrics} aria-label="Resumen de cartera">
                  <Metric
                    label="Saldo por cobrar"
                    value={money(totalSano)}
                    detail={`${percentFormatter.format(healthyCreditsCount)} ${healthyCreditsCount === 1 ? "crédito al día" : "créditos al día"}`}
                  />
                  <Metric label="Cartera al día" value={percent(pctSana)} detail={money(totalSano) + " sin mora"} className={styles.positive} />
                  <Metric label="Cartera en mora" value={money(totalMora)} detail={percent(pctMora) + " del saldo pendiente"} className={styles.negative} />
                  <Metric label="Recuperado" value={percent(pctRecuperado)} detail={money(totalPagado)} />
                </dl>
              ) : null}

              <div className={adminCentral ? styles.summaryGrid : undefined}>
                <Card className={styles.riskPanel}>
                  <div className={styles.panelHeading}>
                    <h2 className={styles.sectionTitle}>Mora por días</h2>
                    <span className={styles.health + " " + health.tone}>{health.label}</span>
                  </div>
                  <table className={styles.riskTable}>
                    <thead>
                      <tr>
                        <th scope="col">Tipo y rango</th>
                        <th scope="col">Clientes</th>
                        {adminCentral ? <th scope="col">Saldo</th> : null}
                      </tr>
                    </thead>
                    <tbody>
                      {[
                        { name: "Temprana", range: "1 a 15 días", count: clientsTemprana, balance: bucketValues.temprana },
                        { name: "Mayor", range: "16 a 30 días", count: clientsMayor, balance: bucketValues.mayor },
                        { name: "Avanzada", range: "Más de 30 días", count: clientsAvanzada, balance: bucketValues.avanzada },
                      ].map(({ name, range, count, balance }) => (
                        <tr key={name}>
                          <th scope="row">{name}<span>{range}</span></th>
                          <td className={styles.riskCount}>{percentFormatter.format(count)}</td>
                          {adminCentral ? (
                            <td>{money(balance)}<span>{percent(ratio(balance, totalPendiente))} del saldo</span></td>
                          ) : null}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p className={styles.panelNote}>{health.detail}</p>
                </Card>

                {adminCentral ? (
                  <Card className={styles.profitPreview}>
                    <h2 className={styles.sectionTitle}>Detalle financiero</h2>
                    <dl className={styles.estimatedProfit}>
                      <Metric label="Ganancia estimada" value={money(totalGanancias)} className={totalGanancias < 0 ? styles.negative : undefined} />
                    </dl>
                    <ExpenseLinks preview />
                  </Card>
                ) : null}
              </div>

              <PortfolioWarranties warranties={portfolioWarranties} />

              <Card className={styles.priorities}>
                <div className={styles.tableHeading}>
                  <div>
                    <h2 className={styles.sectionTitle}>Clientes que requieren gestión</h2>
                    <p className="mt-1 text-xs text-[var(--fp-muted)]">Ordenados por días de mora y saldo pendiente.</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex w-fit rounded-full border border-[#d8dee6] bg-[#f7f9fb] px-3 py-1.5 text-xs font-bold text-[#475467]">
                      {riskRows.length ? `${riskRows.length} registros en mora` : "Sin mora registrada"}
                    </span>
                    {riskRows.length ? (
                      <ActionLink href={overdueExportHref} icon={Download} label="Excel mora" />
                    ) : null}
                  </div>
                </div>

                {withFianzaSelection(<div className={styles.tableScroll} role="region" tabIndex={0} aria-label="Créditos en mora, desplaza para consultar todas las columnas">
                  <table className={styles.table}>
                    <thead>
                      <tr>
                        <th className="sticky left-0 z-20 w-[190px] px-4 py-3 text-[10px] font-bold uppercase">Cliente</th>
                        <th className="w-[125px] px-4 py-3 text-[10px] font-bold uppercase">Documento</th>
                        <th className="w-[130px] px-4 py-3 text-[10px] font-bold uppercase">Celular</th>
                        <th className="w-[130px] px-4 py-3 text-[10px] font-bold uppercase">Ref. familiar</th>
                        <th className="w-[175px] px-4 py-3 text-[10px] font-bold uppercase">Número de crédito</th>
                        <th className="w-[215px] px-4 py-3 text-[10px] font-bold uppercase">Equipo</th>
                        <th className="w-[120px] px-4 py-3 text-[10px] font-bold uppercase">Sede</th>
                        <th className="w-[175px] px-4 py-3 text-[10px] font-bold uppercase">Mora</th>
                        {adminCentral ? <th className="w-[135px] px-4 py-3 text-[10px] font-bold uppercase">Saldo total</th> : null}
                        <th className="w-[145px] px-4 py-3 text-[10px] font-bold uppercase">Capital pendiente</th>
                        <th className="w-[130px] px-4 py-3 text-[10px] font-bold uppercase">Vence</th>
                        <th className="w-[130px] px-4 py-3 text-[10px] font-bold uppercase">Cuota</th>
                      </tr>
                    </thead>
                    <tbody>
                      {riskRows.length ? (
                        riskRows.map((item) => (
                          <tr key={item.id} className="group border-b border-[var(--fp-border)] transition last:border-0">
                            <td className="sticky left-0 z-[1] px-4 py-3 align-top">
                              {adminCentral ? <FianzaCheckbox creditId={item.id} /> : null}
                              <p className="font-bold leading-5 text-[#101828]">{item.clienteNombre}</p>
                              {warrantyCreditIds.has(item.id) ? (
                                <StatusPill className="mt-1" tone="warning">En garantía</StatusPill>
                              ) : null}
                            </td>
                            <td className="px-4 py-3 align-top font-medium text-[#475467]">
                              {item.clienteDocumento || "Sin documento"}
                            </td>
                            <td className="px-4 py-3 align-top font-semibold text-[var(--fp-graphite)]">
                              {item.clienteTelefono || "Sin celular"}
                            </td>
                            <td className="px-4 py-3 align-top font-medium text-[#475467]">
                              {item.primeraReferenciaTelefono || "Sin referencia"}
                            </td>
                            <td className="px-4 py-3 align-top font-bold leading-5 text-[#101828]">
                              {creditDisplayNumber(item) || "Sin número"}
                              {creditDisplayNumber(item) !== item.folio ? <p className="mt-1 break-all text-xs font-normal text-[var(--fp-muted)]">Folio original: {item.folio}</p> : null}
                            </td>
                            <td className="px-4 py-3 align-top">
                              <p className="font-semibold leading-5 text-[#101828]">{item.referencia}</p>
                              <p className="mt-1 text-xs text-[#667085]">{item.imei}</p>
                            </td>
                            <td className="px-4 py-3 align-top">
                              <p className="font-semibold text-[#101828]">{item.sede}</p>
                              <p className="mt-1 text-xs text-[#667085]">{item.aliado}</p>
                            </td>
                            <td className="px-4 py-3 align-top">
                              <span
                                className={[
                                  "inline-flex whitespace-nowrap rounded-full border px-2.5 py-1 text-xs font-bold",
                                  item.bucket === "avanzada"
                                    ? "border-red-200 bg-red-50 text-red-700"
                                    : item.bucket === "mayor"
                                      ? "border-orange-200 bg-orange-50 text-orange-700"
                                      : "border-amber-200 bg-amber-50 text-amber-700",
                                ].join(" ")}
                              >
                                {riskLabels[item.bucket]} · {item.diasMora} días
                              </span>
                            </td>
                            {adminCentral ? <td className="px-4 py-3 align-top font-black text-[#101828]">
                              {money(item.saldoPendiente)}
                            </td> : null}
                            <td className="px-4 py-3 align-top font-black text-[#101828]">
                              {money(item.saldoCapital)}
                            </td>
                            <td className="px-4 py-3 align-top font-medium text-[#475467]">
                              {item.nextDueDate || "Sin cuota"}
                            </td>
                            <td className="px-4 py-3 align-top font-medium text-[#475467]">
                              {item.nextDueDate ? money(item.nextDueValue) : "Sin cuota"}
                            </td>
                          </tr>
                        ))
                      ) : (
                        <tr>
                          <td colSpan={adminCentral ? 12 : 11} className="px-5 py-12 text-center text-sm font-semibold text-[#667085]">
                            No hay créditos en mora para mostrar.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>)}
              </Card>

            </>
          }
          financial={adminCentral ? (
            <>
              <div className={styles.financialHeading}>
                <h2>Detalle financiero</h2>
                <ExpenseLinks />
              </div>

              <dl className={styles.metrics + " " + styles.financialMetrics} aria-label="Indicadores financieros">
                <Metric label="Inversión acumulada" value={money(totalInvertido)} detail="Neto por crédito · activos y pagados" />
                <Metric label="Respaldo" value={money(bolsaRespaldoMora)} detail="Retención activa · ya descontada de la inversión" />
                <Metric label="Créditos pagados" value={percent(pctPagados)} detail={percentFormatter.format(paidCredits.length) + (paidCredits.length === 1 ? " cerrado" : " cerrados")} />
                <Metric label="Clientes en mora" value={percentFormatter.format(clientsMora)} detail={health.label} />
              </dl>

              {collectionBreakdown && <PortfolioCollectionBreakdown breakdown={collectionBreakdown} />}

              <div className={styles.financialGrid}>
                <CommittedBalanceBreakdown
                  balances={committedBalances}
                  total={totalComprometidoMora}
                  needsReview={moraBalanceNeedsReview}
                  estimated={moraBalanceEstimated}
                />
                <PortfolioProfitBreakdown
                  input={profitInput}
                  total={totalGanancias}
                  estimatedInvestment={totalInversionEstimada}
                  estimatedCount={estimatedInvestments.length}
                  productFiltered={Boolean(selectedPlatform)}
                />
              </div>
            </>
          ) : undefined}
          collections={adminCentral ? <PortfolioCollections /> : undefined}
        />
      </main>
    </div>
  );
}

function PortfolioWarranties({ warranties }: { warranties: OpenCreditWarranty[] }) {
  return (
    <Card className={styles.priorities} role="region" aria-labelledby="portfolio-warranties-heading">
      <div className={styles.tableHeading}>
        <h2 id="portfolio-warranties-heading" className={styles.sectionTitle}>Equipos en garantía</h2>
        {warranties.length > 0 ? (
          <Badge>{warranties.length === 1 ? "1 caso abierto" : `${warranties.length} casos abiertos`}</Badge>
        ) : null}
      </div>
      {warranties.length ? (
        <div className={styles.tableScroll} role="region" tabIndex={0} aria-label="Seguimiento de garantías">
          <table className={`${styles.table} ${styles.warrantyTable}`}>
            <thead>
              <tr>
                <th scope="col">Cliente y crédito</th>
                <th scope="col">Equipo</th>
                <th scope="col">Sede y aliado</th>
                <th scope="col">Fecha de ingreso</th>
                <th scope="col">Días en garantía</th>
              </tr>
            </thead>
            <tbody>
              {warranties.map((warranty) => (
                <tr key={warranty.id}>
                  <td>
                    <Link href={`/dashboard/clientes?selected=${warranty.creditId}`} prefetch={false} className={styles.warrantyLink}>
                      {warranty.customerName}
                    </Link>
                    <p className="text-[var(--fp-muted)]">{warranty.creditNumber || warranty.folio}</p>
                  </td>
                  <td>
                    <p>{warranty.device || "Equipo"}</p>
                    {warranty.imei ? <p className="text-[var(--fp-muted)]">{warranty.imei}</p> : null}
                  </td>
                  <td>
                    <p>{warranty.branchName || "Sin sede"}</p>
                    {warranty.allyName ? <p className="text-[var(--fp-muted)]">{warranty.allyName}</p> : null}
                  </td>
                  <td>
                    <time dateTime={warranty.receivedOn}>{warrantyDateFormatter.format(new Date(warranty.receivedOn))}</time>
                  </td>
                  <td>
                    <StatusPill tone={warranty.daysOpen >= CREDIT_WARRANTY_ALERT_DAYS ? "warning" : "neutral"}>
                      {warranty.daysOpen} {warranty.daysOpen === 1 ? "día" : "días"}
                    </StatusPill>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState className={styles.warrantyEmpty} title="No hay garantías abiertas" description="Los equipos registrados en Clientes aparecerán aquí." />
      )}
    </Card>
  );
}

function ActionLink({
  href,
  icon: Icon,
  label,
}: {
  href: string;
  icon: LucideIcon;
  label: string;
}) {
  const className = "fp-ui-button is-secondary";

  if (href.startsWith("/api/")) {
    return (
      <a href={href} download className={className}>
        <Icon className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
        {label}
      </a>
    );
  }

  return (
    <Link href={href} className={className}>
      <Icon className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
      {label}
    </Link>
  );
}


function Metric({ label, value, detail, className }: {
  label: string;
  value: string;
  detail?: string;
  className?: string;
}) {
  return (
    <div className={styles.metric}>
      <dt className={styles.metricLabel}>{label}</dt>
      <dd className={className ? styles.metricValue + " " + className : styles.metricValue}>{value}</dd>
      {detail ? <dd className={styles.metricDetail}>{detail}</dd> : null}
    </div>
  );
}

function CommittedBalanceBreakdown({ balances, total, needsReview, estimated }: {
  balances: { saldoCapital: number; saldoIntereses: number; saldoFianza: number; saldoSeguro: number };
  total: number;
  needsReview: boolean;
  estimated: boolean;
}) {
  const amount = new Intl.NumberFormat("es-CO", {
    style: "currency",
    currency: "COP",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  return (
    <Card className={styles.financialPanel} role="region" aria-labelledby="cartera-committed-balance">
      <h3 id="cartera-committed-balance">Saldo comprometido en mora</h3>
      <dl className={styles.financialResult}>
        <dt className="sr-only">Total comprometido</dt><dd>{amount.format(total)}</dd>
      </dl>
      <p className={styles.committedScope}>Incluye todo el saldo pendiente de los créditos en mora.</p>
      <dl className={styles.financialRows} aria-label="Componentes del saldo comprometido en mora">
        <div><dt>Capital</dt><dd>{amount.format(balances.saldoCapital)}</dd></div>
        <div><dt>Intereses</dt><dd>{amount.format(balances.saldoIntereses)}</dd></div>
        <div><dt>Fianza</dt><dd>{amount.format(balances.saldoFianza)}</dd></div>
        <div><dt>Seguro</dt><dd>{amount.format(balances.saldoSeguro)}</dd></div>
      </dl>

      {estimated || needsReview ? (
        <div className={styles.committedSourceNote}>
          <Info size={17} aria-hidden="true" />
          <p>
            {estimated ? "Incluye desgloses informativos reconstruidos o estimados." : null}
            {estimated && needsReview ? " " : null}
            {needsReview ? "Parte del desglose requiere conciliación." : null}
          </p>
        </div>
      ) : null}
    </Card>
  );
}

function ExpenseLinks({ preview = false }: { preview?: boolean }) {
  const linkClass = preview ? styles.financeLink : "fp-ui-button is-secondary " + styles.expenseAction;
  return (
    <div className={preview ? styles.expenseLinks : styles.expenseActions}>
      {preview ? <PortfolioCalculationLink /> : null}
      <Link href="/dashboard/financiero/cartera" className={linkClass}>
        {!preview && <Plus size={18} aria-hidden="true" />}Registrar gasto
      </Link>
      <Link href="/dashboard/financiero/cartera/detalle" className={linkClass}>
        {!preview && <History size={17} aria-hidden="true" />}Historial de gastos
      </Link>
    </div>
  );
}
