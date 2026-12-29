import { NextResponse } from "next/server";
import { resolveCreditSellerDisplay } from "@/lib/credit-assigned-seller";
import type { Prisma } from "@/app/generated/prisma/client";
import { getSessionUser } from "@/lib/auth";
import { getSellerSessionUser } from "@/lib/seller-auth";
import prisma from "@/lib/prisma";
import { isAdminRole } from "@/lib/roles";
import { isFinserPayCentralAlly } from "@/lib/aliados";
import { resolveCreditPaymentSummary, sanitizeSearch } from "@/lib/credit-factory";
import { ensureCreditAbonoAuditColumns } from "@/lib/credit-abono-audit";
import { buildCreditAccessWhere } from "@/lib/credit-route-lookup";
import { resolveCreditReportState } from "@/lib/credit-report-status";
import { creditNumberSearchWhere, getCreditDisplayNumbers, withCreditDisplayNumber } from "@/lib/credit-display-number-server";

type PaymentAggregate = {
  abonosCount: number;
  totalAbonado: number;
  ultimoAbonoAt: Date | null;
};

function parsePositiveInt(value: string | null) {
  const numeric = Number(value || 0);
  return Number.isInteger(numeric) && numeric > 0 ? numeric : null;
}

const BOGOTA_UTC_OFFSET_MS = 5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function parseDate(value: string | null, endOfDay = false) {
  const normalized = String(value || "").trim();

  if (!normalized) {
    return null;
  }

  const ymd = normalized.match(/^(\d{4})-(\d{2})-(\d{2})$/);

  if (ymd) {
    const year = Number(ymd[1]);
    const month = Number(ymd[2]);
    const day = Number(ymd[3]);
    const utcStartOfBogotaDay = Date.UTC(year, month - 1, day) + BOGOTA_UTC_OFFSET_MS;

    return new Date(endOfDay ? utcStartOfBogotaDay + DAY_MS - 1 : utcStartOfBogotaDay);
  }

  const parsed = new Date(normalized);

  if (Number.isNaN(parsed.getTime())) {
    return null;
  }

  if (endOfDay) {
    parsed.setUTCHours(23, 59, 59, 999);
  } else {
    parsed.setUTCHours(0, 0, 0, 0);
  }

  return parsed;
}

function safeIsoDate(value: unknown) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString();
  }

  const parsed = new Date(String(value || ""));

  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

async function buildPaymentSummaryMap(creditIds: number[]) {
  const map = new Map<number, PaymentAggregate>();
  await ensureCreditAbonoAuditColumns();

  if (!creditIds.length) {
    return map;
  }

  const grouped = await prisma.creditoAbono.groupBy({
    by: ["creditoId"],
    where: {
      creditoId: {
        in: creditIds,
      },
      estado: {
        not: "ANULADO",
      },
    },
    _count: {
      _all: true,
    },
    _sum: {
      valor: true,
    },
    _max: {
      fechaAbono: true,
    },
  });

  for (const item of grouped) {
    map.set(item.creditoId, {
      abonosCount: item._count._all,
      totalAbonado: Number(item._sum.valor || 0),
      ultimoAbonoAt: item._max.fechaAbono || null,
    });
  }

  return map;
}

export async function GET(req: Request) {
  try {
    const user = await getSessionUser();

    if (!user) {
      return NextResponse.json({ error: "No autenticado" }, { status: 401 });
    }

    const admin = isAdminRole(user.rolNombre);
    const adminCentral = admin && isFinserPayCentralAlly(user.aliadoAccesoCodigo);
    const aliadoScopeId = Number(user.aliadoAccesoId || 0);
    const aliadoReportScopeId =
      Number.isInteger(aliadoScopeId) && aliadoScopeId > 0 ? aliadoScopeId : -1;
    const sellerSession = admin ? null : await getSellerSessionUser(user);

    if (!admin && sellerSession?.tipoPerfil !== "SUPERVISOR") {
      return NextResponse.json(
        { error: "Solo supervisor o administrador puede ver el reporte de creditos" },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(req.url);
    const search = sanitizeSearch(searchParams.get("search"));
    const searchDigits = search.replace(/\D/g, "");
    const sedeId = admin ? parsePositiveInt(searchParams.get("sedeId")) : user.sedeId;
    const requestedAliadoId = admin ? parsePositiveInt(searchParams.get("aliadoId")) : null;
    const selectedAliadoId =
      admin && adminCentral
        ? requestedAliadoId
        : admin
          ? aliadoReportScopeId
          : null;
    const from = parseDate(searchParams.get("from"));
    const to = parseDate(searchParams.get("to"), true);
    const searchConditions: Prisma.CreditoWhereInput[] = search
      ? [
          { clienteNombre: { contains: search, mode: "insensitive" } },
          { clienteDocumento: { contains: search, mode: "insensitive" } },
          { clienteTelefono: { contains: search, mode: "insensitive" } },
          creditNumberSearchWhere(search),
          { imei: { contains: search, mode: "insensitive" } },
          { deviceUid: { contains: search, mode: "insensitive" } },
          { equipoMarca: { contains: search, mode: "insensitive" } },
          { equipoModelo: { contains: search, mode: "insensitive" } },
          { sede: { nombre: { contains: search, mode: "insensitive" } } },
          { sede: { aliado: { is: { nombre: { contains: search, mode: "insensitive" } } } } },
          { sede: { aliado: { is: { codigo: { contains: search, mode: "insensitive" } } } } },
          { usuario: { nombre: { contains: search, mode: "insensitive" } } },
          { vendedor: { nombre: { contains: search, mode: "insensitive" } } },
        ]
      : [];

    if (searchDigits && searchDigits !== search) {
      searchConditions.push(
        { clienteDocumento: { contains: searchDigits, mode: "insensitive" } },
        { clienteTelefono: { contains: searchDigits, mode: "insensitive" } },
        { imei: { contains: searchDigits, mode: "insensitive" } },
        { deviceUid: { contains: searchDigits, mode: "insensitive" } }
      );
    }

    const supervisor = sellerSession?.tipoPerfil === "SUPERVISOR";
    const accessWhere = buildCreditAccessWhere({
      admin,
      adminCentral,
      aliadoId: selectedAliadoId || user.aliadoAccesoId,
      sedeId: user.sedeId,
      sellerSedeId: sellerSession?.sedeId,
      supervisor,
    });
    const whereParts: Prisma.CreditoWhereInput[] = [accessWhere];

    if (adminCentral && selectedAliadoId) {
      whereParts.push({
        sede: {
          aliadoId: selectedAliadoId,
        },
      });
    }

    if (sedeId) {
      whereParts.push({ sedeId });
    }

    if (from || to) {
      whereParts.push({
        fechaCredito: {
          ...(from ? { gte: from } : {}),
          ...(to ? { lte: to } : {}),
        },
      });
    }

    if (search) {
      whereParts.push({ OR: searchConditions });
    }

    const where: Prisma.CreditoWhereInput =
      whereParts.length > 1 ? { AND: whereParts } : whereParts[0] || {};

    const items = await prisma.credito.findMany({
      where,
      select: {
        id: true,
        folio: true,
        clienteNombre: true,
        clienteDocumento: true,
        clienteTelefono: true,
        imei: true,
        referenciaEquipo: true,
        equipoMarca: true,
        equipoModelo: true,
        valorEquipoTotal: true,
        saldoBaseFinanciado: true,
        montoCredito: true,
        cuotaInicial: true,
        valorCuota: true,
        plazoMeses: true,
        frecuenciaPago: true,
        estado: true,
        deliverableReady: true,
        deliverableLabel: true,
        fechaCredito: true,
        createdAt: true,
        fechaPrimerPago: true,
        fechaProximoPago: true,
        // La asignación de importaciones sin firma depende de estos campos.
        sedeId: true,
        vendedorId: true,
        contratoSnapshot: true,
        contratoAceptadoAt: true,
        pagareAceptadoAt: true,
        contratoFirmaDataUrl: true,
        aprobacionAnalista: {
          select: {
            status: true,
            revision: true,
            approvedRevision: true,
            reviewHashVersion: true,
            approvedHashVersion: true,
          },
        },
        usuario: {
          select: {
            id: true,
            nombre: true,
            usuario: true,
          },
        },
        vendedor: {
          select: {
            id: true,
            nombre: true,
            documento: true,
          },
        },
        sede: {
          select: {
            id: true,
            nombre: true,
            aliadoId: true,
            aliado: {
              select: {
                id: true,
                nombre: true,
                codigo: true,
              },
            },
          },
        },
      },
      orderBy: {
        createdAt: "desc",
      },
      take: 500,
    });

    const [paymentMap, displayNumbers] = await Promise.all([
      buildPaymentSummaryMap(items.map((item) => item.id)),
      getCreditDisplayNumbers(items.map((item) => item.id)),
    ]);

    const rows = items.map((item) => {
      const payment = paymentMap.get(item.id) || {
        abonosCount: 0,
        totalAbonado: 0,
        ultimoAbonoAt: null,
      };
      const summary = resolveCreditPaymentSummary({
        montoCredito: item.montoCredito,
        cuotaInicial: item.cuotaInicial,
        totalAbonado: payment.totalAbonado,
        abonosCount: payment.abonosCount,
      });

      const usuario = resolveCreditSellerDisplay(item);
      const sede = item.sede || {
        id: 0,
        nombre: "Sin sede",
        aliadoId: null,
        aliado: null,
      };

      return {
        ...withCreditDisplayNumber({ id: item.id, folio: item.folio }, displayNumbers),
        numeroSadmin: displayNumbers.get(item.id) || null,
        clienteNombre: item.clienteNombre,
        clienteDocumento: item.clienteDocumento,
        clienteTelefono: item.clienteTelefono,
        imei: item.imei,
        referenciaEquipo:
          item.referenciaEquipo ||
          [item.equipoMarca, item.equipoModelo].filter(Boolean).join(" "),
        equipoMarca: item.equipoMarca,
        equipoModelo: item.equipoModelo,
        valorEquipoTotal: Number(item.valorEquipoTotal || 0),
        creditoAutorizado: Number(
          item.saldoBaseFinanciado ||
            Math.max(0, Number(item.valorEquipoTotal || 0) - Number(item.cuotaInicial || 0))
        ),
        montoCredito: Number(item.montoCredito || 0),
        cuotaInicial: Number(item.cuotaInicial || 0),
        valorCuota: Number(item.valorCuota || 0),
        plazoMeses: item.plazoMeses,
        frecuenciaPago: item.frecuenciaPago ?? null,
        estado: item.estado,
        estadoReporte: resolveCreditReportState(item.estado, item.aprobacionAnalista),
        deliverableReady: item.deliverableReady,
        deliverableLabel: item.deliverableLabel,
        totalAbonado: summary.totalAbonado,
        saldoPendiente: summary.saldoPendiente,
        totalRecaudado: summary.totalRecaudado,
        abonosCount: summary.abonosCount,
        fechaCredito: safeIsoDate(item.fechaCredito) || safeIsoDate(item.createdAt) || "",
        fechaPrimerPago: safeIsoDate(item.fechaPrimerPago),
        fechaProximoPago: safeIsoDate(item.fechaProximoPago),
        usuario,
        sede,
      };
    });

    const summary = rows.reduce(
      (acc, item) => {
        const isAnnulled = item.estado === "ANULADO";

        acc.totalCreditos += 1;
        if (isAnnulled) {
          acc.creditosAnulados += 1;
        }

        if (!isAnnulled) {
          acc.totalMontoCredito += item.creditoAutorizado;
          acc.totalCreditoAutorizado += item.creditoAutorizado;
          acc.totalInicial += item.cuotaInicial;
          acc.totalSaldoCredito += item.creditoAutorizado;
          acc.totalAbonado += item.totalAbonado;
          acc.totalRecaudado += item.totalRecaudado;
          acc.totalPendiente += item.saldoPendiente;
        }

        if (!isAnnulled && item.saldoPendiente <= 0) {
          acc.creditosPagados += 1;
        }

        if (!isAnnulled && item.deliverableReady) {
          acc.entregables += 1;
        }

        return acc;
      },
      {
        totalCreditos: 0,
        totalMontoCredito: 0,
        totalCreditoAutorizado: 0,
        totalInicial: 0,
        totalSaldoCredito: 0,
        totalAbonado: 0,
        totalRecaudado: 0,
        totalPendiente: 0,
        creditosPagados: 0,
        creditosAnulados: 0,
        entregables: 0,
      }
    );

    return NextResponse.json({
      ok: true,
      filters: {
        search,
        sedeId,
        aliadoId: selectedAliadoId,
        from: from?.toISOString() || null,
        to: to?.toISOString() || null,
      },
      summary,
      items: rows,
    });
  } catch (error) {
    console.error("ERROR REPORTE CREDITOS:", error);
    return NextResponse.json(
      { error: "No se pudo cargar el reporte de creditos" },
      { status: 500 }
    );
  }
}
