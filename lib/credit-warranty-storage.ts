import { randomUUID } from "node:crypto";
import type { CreditWarrantyCase, Prisma } from "@/app/generated/prisma/client";
import prisma from "@/lib/prisma";
import { confirmedSadminNumber } from "@/lib/credit-display-number";
import { CREDIT_WARRANTY_ALERT_LIMIT, warrantyAlertAt, warrantyAlertCutoff, warrantyDaysOpen, type WarrantyCase } from "@/lib/credit-warranty";

export { CREDIT_WARRANTY_ALERT_DAYS } from "@/lib/credit-warranty";

export type OpenCreditWarranty = WarrantyCase & {
  customerName: string;
  creditNumber: string | null;
  folio: string;
  allyName: string | null;
  branchName: string | null;
};

const creditSummary = {
  clienteNombre: true,
  folio: true,
  registroSadmin: { select: { numeroCredito: true, numeroCreditoConfirmado: true } },
  sede: { select: { nombre: true, aliado: { select: { nombre: true } } } },
} as const satisfies Prisma.CreditoSelect;

function presentCase(row: CreditWarrantyCase, now: Date): WarrantyCase {
  return {
    id: row.id,
    creditId: row.creditId,
    receivedOn: row.receivedOn.toISOString().slice(0, 10),
    openedAt: row.openedAt.toISOString(),
    closedAt: row.closedAt?.toISOString() ?? null,
    daysOpen: warrantyDaysOpen(row.receivedOn, row.closedAt ?? now),
    note: row.note,
    imei: row.imei,
    device: row.device,
  };
}

export async function getOpenCreditWarranties(scope: Prisma.CreditoWhereInput, now = new Date()): Promise<OpenCreditWarranty[]> {
  const rows = await prisma.creditWarrantyCase.findMany({
    where: { closedAt: null, credit: { AND: [scope, { estado: { not: "ANULADO" } }] } },
    include: { credit: { select: creditSummary } },
    orderBy: [{ receivedOn: "asc" }, { openedAt: "asc" }, { id: "asc" }],
  });
  return rows.map(row => ({
    ...presentCase(row, now),
    customerName: row.credit.clienteNombre,
    creditNumber: confirmedSadminNumber(row.credit.registroSadmin),
    folio: row.credit.folio,
    allyName: row.credit.sede.aliado?.nombre ?? null,
    branchName: row.credit.sede.nombre,
  }));
}

export async function getCreditWarranty(creditId: number, scope: Prisma.CreditoWhereInput, now = new Date()) {
  const credit = await prisma.credito.findFirst({
    where: { AND: [scope, { id: creditId }] },
    select: { id: true, garantiasEquipo: { orderBy: [{ closedAt: { sort: "desc", nulls: "first" } }, { openedAt: "desc" }, { id: "desc" }], take: 1 } },
  });
  if (!credit) return null;
  const latest = credit.garantiasEquipo[0];
  return { case: latest ? presentCase(latest, now) : null };
}

export async function openCreditWarranty(creditId: number, scope: Prisma.CreditoWhereInput, actorKey: string, receivedOn: Date, note: string | null, now: Date) {
  return prisma.$transaction(async tx => {
    const credit = await tx.credito.findFirst({
      where: { AND: [scope, { id: creditId }] },
      select: { id: true, estado: true, imei: true, referenciaEquipo: true, equipoMarca: true, equipoModelo: true },
    });
    if (!credit) return { result: "missing" } as const;
    if (credit.estado.trim().toUpperCase() === "ANULADO") return { result: "annulled" } as const;

    // The partial unique index also prevents simultaneous opens across servers.
    const row = await tx.creditWarrantyCase.create({
      data: {
        id: randomUUID(), creditId, receivedOn, note, openedAt: now, openedByActorKey: actorKey,
        imei: credit.imei.trim() || null,
        device: credit.referenciaEquipo?.trim() || [credit.equipoMarca, credit.equipoModelo].filter(Boolean).join(" ") || null,
      },
    });
    return { result: "ok", case: presentCase(row, now) } as const;
  });
}

export async function closeCreditWarranty(creditId: number, caseId: string, scope: Prisma.CreditoWhereInput, actorKey: string, now: Date) {
  return prisma.$transaction(async tx => {
    const where = { id: caseId, creditId, credit: { is: scope } };
    const active = await tx.creditWarrantyCase.findFirst({ where, select: { openedAt: true } });
    if (!active) return null;
    await tx.creditWarrantyCase.updateMany({
      where: { ...where, closedAt: null },
      data: { closedAt: now < active.openedAt ? active.openedAt : now, closedByActorKey: actorKey },
    });
    const row = await tx.creditWarrantyCase.findFirst({ where });
    return row ? presentCase(row, now) : null;
  });
}

function dueWarranties(scope: Prisma.CreditoWhereInput, now: Date): Prisma.CreditWarrantyCaseWhereInput {
  return { closedAt: null, receivedOn: { lte: warrantyAlertCutoff(now) }, credit: { AND: [scope, { estado: { not: "ANULADO" } }] } };
}

export async function listCreditWarrantyAlerts(scope: Prisma.CreditoWhereInput, actorKey: string, now = new Date()) {
  const due = dueWarranties(scope, now);
  const unread = { ...due, reads: { none: { actorKey } } };
  const orderBy = [{ receivedOn: "desc" }, { openedAt: "desc" }, { id: "asc" }] as const;
  const include = {
    reads: { where: { actorKey }, select: { readAt: true } },
    credit: { select: { folio: true, registroSadmin: creditSummary.registroSadmin } },
  } as const;

  return prisma.$transaction(async tx => {
    const unreadCount = await tx.creditWarrantyCase.count({ where: unread });
    const first = await tx.creditWarrantyCase.findMany({ where: unread, include, orderBy: [...orderBy], take: CREDIT_WARRANTY_ALERT_LIMIT });
    const remaining = CREDIT_WARRANTY_ALERT_LIMIT - first.length;
    const read = remaining ? await tx.creditWarrantyCase.findMany({
      where: { ...due, reads: { some: { actorKey } } }, include, orderBy: [...orderBy], take: remaining,
    }) : [];
    return {
      actorKey,
      unreadCount,
      items: [...first, ...read].map(row => ({
        id: row.id,
        title: "Garantía cumplió 30 días",
        description: `${row.device || "Equipo financiado"} · Crédito ${confirmedSadminNumber(row.credit.registroSadmin) || row.credit.folio}.`,
        createdAt: warrantyAlertAt(row.receivedOn, row.openedAt).toISOString(),
        readAt: row.reads[0]?.readAt.toISOString() ?? null,
        href: `/dashboard/clientes?selected=${row.creditId}`,
      })),
    };
  }, { isolationLevel: "RepeatableRead" });
}

export async function markCreditWarrantyAlerts(scope: Prisma.CreditoWhereInput, actorKey: string, ids: string[], now = new Date()) {
  return prisma.$transaction(async tx => {
    const cases = await tx.creditWarrantyCase.findMany({ where: { ...dueWarranties(scope, now), id: { in: ids } }, select: { id: true } });
    if (!cases.length) return 0;
    const { count } = await tx.creditWarrantyAlertRead.createMany({
      data: cases.map(item => ({ caseId: item.id, actorKey, readAt: now })),
      skipDuplicates: true,
    });
    return count;
  });
}
