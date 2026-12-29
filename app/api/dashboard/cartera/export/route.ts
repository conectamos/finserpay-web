import { NextResponse } from "next/server";
import type { Prisma } from "@/app/generated/prisma/client";
import { buildCreditPaymentPlan } from "@/lib/credit-payment-plan";
import { resolveCarteraDaysPastDue } from "@/lib/cartera-due-days";
import { CREDIT_INFORMATIVE_REFERENCE_RATES, resolveCreditInformativeBalance } from "@/lib/credit-informative-balance";
import { splitOutstandingBalance } from "@/lib/credit-outstanding-balance";
import { ensureCreditAbonoAuditColumns } from "@/lib/credit-abono-audit";
import { resolveCarteraAliadoId } from "@/lib/cartera-access";
import {
  getPaymentFrequencyLabel,
  normalizeCreditDevicePlatform,
  sanitizeText,
} from "@/lib/credit-factory";
import { resolveAllyPaymentPlatform } from "@/lib/ally-payments-core";
import { getSessionUser } from "@/lib/auth";
import { isFinserPayCentralAlly } from "@/lib/aliados";
import {
  formatCarteraPercentageCell,
  isExcludedCarteraCreditState,
  resolveCarteraExportRates,
  resolveCarteraExportAnnualRate,
  shouldIncludeCarteraExportCredit,
} from "@/lib/cartera-export";
import { isAdminRole } from "@/lib/roles";
import { readCarteraActiveExtensionIds } from "@/lib/cartera-active-extensions";
import prisma from "@/lib/prisma";
import { creditDisplayNumber } from "@/lib/credit-display-number";
import { getCreditDisplayNumbers, withCreditDisplayNumber } from "@/lib/credit-display-number-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const moneyFormatter = new Intl.NumberFormat("es-CO", {
  maximumFractionDigits: 0,
  minimumFractionDigits: 0,
});

function formatMoney(value: number) {
  return moneyFormatter.format(Math.round(Number(value || 0)));
}

function formatDate(value: Date | string | null | undefined) {
  if (!value) {
    return "";
  }

  const date = value instanceof Date ? value : new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "";
  }

  return date.toISOString().slice(0, 10);
}

function escapeHtml(value: unknown) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function textCell(value: unknown) {
  return `<td style='mso-number-format:"\\@";'>${escapeHtml(value)}</td>`;
}

function moneyCell(value: number) {
  return `<td style='mso-number-format:"#,##0";'>${Math.round(Number(value || 0))}</td>`;
}

function decimalMoneyCell(value: number) {
  const amount = value.toFixed(2);
  return `<td x:num="${amount}" style='mso-number-format:"#,##0.00";'>${amount}</td>`;
}

function numberCell(value: number) {
  return `<td style='mso-number-format:"0";'>${Math.round(Number(value || 0))}</td>`;
}

function buildWorkbookHtml(rows: string, adminCentral: boolean, includeOverdueColumns: boolean) {
  return `<!doctype html>
<html xmlns:x="urn:schemas-microsoft-com:office:excel">
<head>
  <meta charset="utf-8" />
  <style>
    table { border-collapse: collapse; font-family: Arial, sans-serif; font-size: 12px; }
    th { background: #111318; color: #ffffff; font-weight: 700; border: 1px solid #d7dce2; padding: 8px; }
    td { border: 1px solid #d7dce2; padding: 7px; }
  </style>
</head>
<body>
  <table>
    <thead>
      <tr>
        <th>Fecha apertura</th>
        <th>Número crédito</th>
        <th>Folio original</th>
        <th>Nombre del cliente</th>
        <th>Cedula</th>
        <th>Telefono del cliente</th>
        <th>DIRECCION</th>
        <th>FECHA DE NACIMIENTO</th>
        <th>CORREO</th>
        <th>SEXO</th>
        <th>IMEI</th>
        <th>Referencia</th>
        <th>Plataforma</th>
        <th>Plazo credito</th>
        <th>Frecuencia de pago</th>
        <th>Interés efectivo anual (%)</th>
        <th>Interés mensual efectivo (%)</th>
        <th>Fianza total del crédito (%)</th>
        <th>Seguro por cuota (%)</th>
        ${adminCentral ? "<th>Interés E.A. de referencia (%)</th><th>Fianza total de referencia (%)</th><th>Seguro por cuota de referencia (%)</th>" : ""}
        <th>ALIADO</th>
        <th>SEDE</th>
        <th>Fecha proxima cuota a pagar</th>
        <th>Cuotas pagadas</th>
        <th>Cuotas pendientes</th>
        ${includeOverdueColumns ? "<th>Cuotas en mora</th><th>Valor de cuotas en mora</th>" : ""}
        <th>Valor cuota</th>
        ${adminCentral ? "<th>Total cuota × plazo (informativo)</th>" : ""}
        ${adminCentral ? "<th>Saldo obligacion</th>" : ""}
        <th>Saldo capital</th>
        ${adminCentral ? "<th>Saldo fianza</th>" : ""}
        ${adminCentral ? "<th>Saldo intereses</th>" : ""}
        ${adminCentral ? "<th>Saldo seguro</th>" : ""}
        ${adminCentral ? `<th>Capital comprometido</th>
        <th>Intereses comprometidos</th>
        <th>Fianza comprometida</th>
        <th>Seguro comprometido</th>` : ""}
        <th>Dias vencidos</th>
        <th>Ultimo pago que ha realizado</th>
        ${adminCentral ? "<th>Origen del desglose</th><th>Observación del desglose informativo</th>" : ""}
        <th>Prórroga activa</th>
      </tr>
    </thead>
    <tbody>${rows}</tbody>
  </table>
</body>
</html>`;
}

export async function GET(req: Request) {
  try {
    const user = await getSessionUser();

    if (!user) {
      return NextResponse.json({ error: "No autenticado" }, { status: 401 });
    }

    if (!isAdminRole(user.rolNombre)) {
      return NextResponse.json(
        { error: "Solo el administrador puede descargar cartera" },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(req.url);
    const selectedPlatform = normalizeCreditDevicePlatform(
      searchParams.get("plataforma") ?? searchParams.get("platform")
    );
    const exportScope =
      searchParams.get("scope") === "mora" ? "mora" : "cartera";
    const adminCentral = isFinserPayCentralAlly(user.aliadoAccesoCodigo);
    const selectedAliadoId = resolveCarteraAliadoId({
      adminCentral,
      ownAliadoId: user.aliadoAccesoId,
      requestedAliadoId: searchParams.get("aliadoId"),
    });

    if (!adminCentral && !selectedAliadoId) {
      return NextResponse.json(
        { error: "No hay un aliado autorizado para consultar cartera" },
        { status: 403 }
      );
    }

    await ensureCreditAbonoAuditColumns();

    const where: Prisma.CreditoWhereInput = {
      estado: {
        notIn: ["ANULADO", "ANULADA", "CANCELADO", "CANCELADA"],
      },
      ...(selectedAliadoId
        ? {
            sede: {
              aliadoId: selectedAliadoId,
            },
          }
        : {}),
    };

    const today = new Date();
    const creditos = await prisma.credito.findMany({
      where,
      select: {
        id: true,
        folio: true,
        estado: true,
        clienteNombre: true,
        clienteDocumento: true,
        clienteTelefono: true,
        clienteDireccion: true,
        clienteFechaNacimiento: true,
        clienteCorreo: true,
        clienteGenero: true,
        imei: true,
        referenciaEquipo: true,
        equipoMarca: true,
        equipoModelo: true,
        contratoSnapshot: true,
        planCapitalVigente: true,
        montoCredito: true,
        valorCuota: true,
        plazoMeses: true,
        frecuenciaPago: true,
        fechaCredito: true,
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
        abonos: {
          where: {
            estado: {
              not: "ANULADO",
            },
          },
          select: {
            fechaAbono: true,
            metodoPago: true,
            valor: true,
          },
          orderBy: {
            fechaAbono: "asc",
          },
        },
        amortizacion: {
          select: {
            calculoVersion: true,
            frecuenciaPago: true,
            valorFinanciado: true,
            cuotaComercial: true,
            totalPagar: true,
            totalInteres: true,
            totalFianza: true,
            totalSeguro: true,
            tasaInteresEaPorcentaje: true,
            fianzaCuotaPorcentaje: true,
            seguroCuotaPorcentaje: true,
            numeroCuotas: true,
          },
        },
        sede: {
          select: {
            nombre: true,
            aliado: {
              select: {
                nombre: true,
              },
            },
          },
        },
      },
      orderBy: {
        fechaCredito: "desc",
      },
    });
    const platformCredits = selectedPlatform
      ? creditos.filter(
          (credito) =>
            resolveAllyPaymentPlatform(
              credito.contratoSnapshot,
              credito.equipoMarca
            ) === selectedPlatform
        )
      : creditos;
    const displayNumbers = await getCreditDisplayNumbers(
      platformCredits.map((credito) => credito.id)
    );
    const plannedCredits = platformCredits
      .map(credito => withCreditDisplayNumber(credito, displayNumbers))
      .filter((credito) => !isExcludedCarteraCreditState(credito.estado))
      .map((credito) => {
        const plan = buildCreditPaymentPlan({
          planCapitalVigente: credito.planCapitalVigente,
          montoCredito: Number(credito.montoCredito || 0),
          valorCuota: Number(credito.valorCuota || 0),
          plazoMeses: Number(credito.plazoMeses || 1),
          frecuenciaPago: credito.frecuenciaPago,
          fechaPrimerPago: credito.fechaPrimerPago || credito.fechaProximoPago,
          fechaProximoPago: credito.fechaProximoPago,
          abonos: credito.abonos.map((abono) => ({
            fechaAbono: abono.fechaAbono,
            valor: Number(abono.valor || 0),
          })),
          today,
          settled: Boolean(credito.pazYSalvoEmitidoAt),
        });

        const overdueInstallments = plan.installments.filter(
          (installment) => installment.estaEnMora && installment.saldoPendiente > 0
        );

        return { credito, plan, overdueInstallments };
      })
      .filter(({ plan, overdueInstallments }) => {
        return shouldIncludeCarteraExportCredit({
          scope: exportScope,
          saldoPendiente: plan.saldoPendiente,
          hasOverdueInstallment: overdueInstallments.length > 0,
        });
      });
    const activeExtensions = await readCarteraActiveExtensionIds(
      plannedCredits
        .filter(({ credito, plan }) => plan.saldoPendiente > 0 && !credito.pazYSalvoEmitidoAt)
        .map(({ credito }) => ({ id: credito.id, clienteDocumento: credito.clienteDocumento })),
      today
    );
    const rows = plannedCredits
      .map(({ credito, plan, overdueInstallments }) => {
        const diasVencidos = resolveCarteraDaysPastDue(plan, today);
        const overdueAmount = overdueInstallments.reduce(
          (cents, installment) => cents + Math.round(installment.saldoPendiente * 100), 0
        ) / 100;
        const lastPayment = credito.abonos[credito.abonos.length - 1] || null;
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
          tasaInteresEa: Number(credito.tasaInteresEa || 0),
          fianzaPorcentaje: Number(credito.fianzaPorcentaje || 0),
          contratoSnapshot: credito.contratoSnapshot,
          valorCuota: Number(credito.valorCuota || 0),
          plazoMeses: credito.plazoMeses,
          frecuenciaPago: credito.frecuenciaPago,
          amortizacion: credito.amortizacion,
          settled: Boolean(credito.pazYSalvoEmitidoAt),
        };
        // New reconstructions stay in the central export, where their source
        // and estimation notice are visible. Ally exports retain their prior values.
        const informative = adminCentral ? resolveCreditInformativeBalance(balanceInput) : null;
        const balances = informative?.balances ?? splitOutstandingBalance(balanceInput);
        const committed = plan.saldoPendiente > 0 && overdueInstallments.length > 0
          ? informative?.balances
          : undefined;
        const rateInput = {
          tasaInteresEa: credito.tasaInteresEa,
          fianzaPorcentaje: credito.fianzaPorcentaje,
          plazoMeses: credito.plazoMeses,
          valorFianza: credito.valorFianza,
          saldoBaseFinanciado: credito.saldoBaseFinanciado,
          contratoSnapshot: credito.contratoSnapshot,
          amortizacion: credito.amortizacion,
        };
        // Recorded contractual rates stay recorded. The explicitly labelled
        // reference columns apply to informative reconstructions and estimates.
        const rates = resolveCarteraExportRates(rateInput);
        const annualRate = resolveCarteraExportAnnualRate(rateInput);
        const scheduledQuota = Number(credito.valorCuota || 0);
        const scheduledCount = Number(credito.plazoMeses || 0);
        const scheduledTotal = Number.isFinite(scheduledQuota) && scheduledQuota > 0 && Number.isSafeInteger(scheduledCount) && scheduledCount > 0
          ? Math.round(scheduledQuota * 100) * scheduledCount / 100 : null;
        const ultimoPago = lastPayment
          ? [
              formatDate(lastPayment.fechaAbono),
              `$ ${formatMoney(Number(lastPayment.valor || 0))}`,
              sanitizeText(lastPayment.metodoPago),
            ]
              .filter(Boolean)
              .join(" - ")
          : "";
        const referenciaEquipo =
          credito.referenciaEquipo ||
          [credito.equipoMarca, credito.equipoModelo].filter(Boolean).join(" ") ||
          "";
        const plataforma = resolveAllyPaymentPlatform(
          credito.contratoSnapshot,
          credito.equipoMarca
        );

        const prorrogaActiva = plan.saldoPendiente > 0 && !credito.pazYSalvoEmitidoAt
          && activeExtensions.has(credito.id);

        return `<tr>
          ${textCell(formatDate(credito.fechaCredito))}
          ${textCell(creditDisplayNumber(credito))}
          ${textCell(credito.folio)}
          ${textCell(credito.clienteNombre)}
          ${textCell(credito.clienteDocumento || "")}
          ${textCell(credito.clienteTelefono || "")}
          ${textCell(credito.clienteDireccion || "")}
          ${textCell(formatDate(credito.clienteFechaNacimiento))}
          ${textCell(credito.clienteCorreo || "")}
          ${textCell(credito.clienteGenero || "")}
          ${textCell(credito.imei || "")}
          ${textCell(referenciaEquipo)}
          ${textCell(plataforma || "")}
          ${numberCell(Number(credito.plazoMeses || 0))}
          ${textCell(getPaymentFrequencyLabel(credito.frecuenciaPago))}
          ${formatCarteraPercentageCell(annualRate)}
          ${formatCarteraPercentageCell(rates.interesMensual)}
          ${formatCarteraPercentageCell(rates.fianza)}
          ${formatCarteraPercentageCell(rates.seguro)}
          ${adminCentral ? formatCarteraPercentageCell(CREDIT_INFORMATIVE_REFERENCE_RATES.tasaInteresEa / 100)
            + formatCarteraPercentageCell(CREDIT_INFORMATIVE_REFERENCE_RATES.fianzaTotalPorcentaje / 100)
            + formatCarteraPercentageCell(CREDIT_INFORMATIVE_REFERENCE_RATES.seguroCuotaPorcentaje / 100) : ""}
          ${textCell(credito.sede.aliado?.nombre || "")}
          ${textCell(credito.sede.nombre)}
          ${textCell(plan.nextInstallment?.fechaVencimiento || "")}
          ${numberCell(plan.paidCount)}
          ${numberCell(plan.pendingCount)}
          ${exportScope === "mora" ? numberCell(overdueInstallments.length) + decimalMoneyCell(overdueAmount) : ""}
          ${moneyCell(Number(credito.valorCuota || 0))}
          ${adminCentral ? scheduledTotal === null ? "<td></td>" : decimalMoneyCell(scheduledTotal) : ""}
          ${adminCentral ? decimalMoneyCell(plan.saldoPendiente) : ""}
          ${decimalMoneyCell(balances.saldoCapital)}
          ${adminCentral ? decimalMoneyCell(balances.saldoFianza) : ""}
          ${adminCentral ? decimalMoneyCell(balances.saldoIntereses) : ""}
          ${adminCentral ? decimalMoneyCell(balances.saldoSeguro ?? 0) : ""}
          ${adminCentral ? decimalMoneyCell(committed?.saldoCapital ?? 0)
            + decimalMoneyCell(committed?.saldoIntereses ?? 0)
            + decimalMoneyCell(committed?.saldoFianza ?? 0)
            + decimalMoneyCell(committed?.saldoSeguro ?? 0) : ""}
          ${numberCell(diasVencidos)}
          ${textCell(ultimoPago)}
          ${adminCentral ? textCell(informative?.sourceLabel || "Sin datos") + textCell(informative?.note || "") : ""}
          ${textCell(prorrogaActiva ? "SI" : "NO")}
        </tr>`;
      })
      .join("");

    const html = buildWorkbookHtml(rows, adminCentral, exportScope === "mora");
    const filenamePrefix =
      exportScope === "mora" ? "clientes-en-mora-finserpay" : "cartera-finserpay";
    const filename = `${filenamePrefix}-${today
      .toISOString()
      .slice(0, 10)}.xls`;

    return new NextResponse(html, {
      headers: {
        "Cache-Control": "no-store",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Content-Type": "application/vnd.ms-excel; charset=utf-8",
      },
    });
  } catch (error) {
    console.error("ERROR EXPORTANDO CARTERA:", error);
    return NextResponse.json(
      { error: "No se pudo descargar la cartera en Excel" },
      { status: 500 }
    );
  }
}
