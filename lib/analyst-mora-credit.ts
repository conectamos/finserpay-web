import "server-only";
import type { Prisma } from "@/app/generated/prisma/client";
import prisma from "@/lib/prisma";
import { buildCreditPaymentPlan } from "@/lib/credit-payment-plan";
import { colombiaDateKey } from "@/lib/colombia-date";
import { confirmedSadminNumber } from "@/lib/credit-display-number";
import { CreditApprovalError } from "@/lib/credit-approval-errors";
import { resolveAllyPaymentPlatform } from "@/lib/ally-payments-core";
import type { MoraCreditProduct } from "@/lib/mora-exception-types";
import type { CreditPortfolioState } from "@/lib/analyst-mora-types";

export const moraCreditSelect = {
  id: true, folio: true, clienteNombre: true, clienteDocumento: true, clienteTelefono: true,
  imei: true, deviceUid: true, referenciaEquipo: true, equipoMarca: true, equipoModelo: true,
  estado: true, montoCredito: true, valorCuota: true, plazoMeses: true, frecuenciaPago: true,
  fechaPrimerPago: true, fechaProximoPago: true, planCapitalVigente: true, pazYSalvoEmitidoAt: true,
  createdAt: true, fechaCredito: true,
  sede: { select: { aliado: { select: { id: true, nombre: true } } } },
  registroSadmin: { select: { numeroCredito: true, numeroCreditoConfirmado: true } },
  abonos: { where: { estado: { not: "ANULADO" } }, select: { valor: true, fechaAbono: true }, orderBy: { fechaAbono: "asc" as const } },
} as const satisfies Prisma.CreditoSelect;

type MoraReferencePhones = {
  referenciaFamiliar1Telefono: string | null;
  referenciaFamiliar2Telefono: string | null;
};
type MoraReferenceContacts = MoraReferencePhones & {
  referenciaFamiliar1Nombre: string | null;
  referenciaFamiliar1Parentesco: string | null;
  referenciaFamiliar2Nombre: string | null;
  referenciaFamiliar2Parentesco: string | null;
};

type MoraCreditSummarySource = Prisma.CreditoGetPayload<{ select: typeof moraCreditSelect }> & Partial<MoraReferencePhones> & {
  producto?: MoraCreditProduct;
};
export type MoraCredit = Awaited<ReturnType<typeof readMoraCredit>>;

function referencePhone(value: unknown): string | null {
  return typeof value === "string" ? value.trim() || null : null;
}

// Match JS trim before SQL chooses between a snapshot phone and its fallback.
const phoneWhitespace = "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";

function snapshotReferencePhones(snapshot: unknown): MoraReferencePhones {
  const root = snapshot && typeof snapshot === "object" && !Array.isArray(snapshot)
    ? snapshot as Record<string, unknown> : {};
  const client = root.cliente && typeof root.cliente === "object" && !Array.isArray(root.cliente)
    ? root.cliente as Record<string, unknown> : {};
  const references = Array.isArray(client.referenciasFamiliares) ? client.referenciasFamiliares : [];
  const at = (index: number) => {
    const item = references[index];
    return item && typeof item === "object" && !Array.isArray(item)
      ? referencePhone((item as Record<string, unknown>).telefono) : null;
  };
  return { referenciaFamiliar1Telefono: at(0), referenciaFamiliar2Telefono: at(1) };
}

export async function readMoraCredit(id: number, includeInactive = false) {
  if (!Number.isSafeInteger(id) || id < 1) throw new CreditApprovalError("INVALID_CREDIT", "Crédito inválido.");
  // Ordinary lists never load snapshots or reference contacts. Detail reads the
  // snapshot; exports use the separate scalar-only, filtered bulk query below.
  const credit = await prisma.credito.findUnique({ where: { id }, select: { ...moraCreditSelect, contratoSnapshot: true } });
  if (!credit || (!includeInactive && ["ANULADO","ANULADA","CANCELADO","CANCELADA"].includes(credit.estado.trim().toUpperCase())))
    throw new CreditApprovalError("CREDIT_NOT_FOUND", "Crédito no encontrado.", 404);
  const references = snapshotReferencePhones(credit.contratoSnapshot);
  if (!references.referenciaFamiliar1Telefono || !references.referenciaFamiliar2Telefono) {
    const drafts = await prisma.$queryRawUnsafe<MoraReferencePhones[]>(`SELECT
      CASE WHEN jsonb_typeof("payload"->'referenciaFamiliar1Telefono')='string'
        THEN "payload"->>'referenciaFamiliar1Telefono' END AS "referenciaFamiliar1Telefono",
      CASE WHEN jsonb_typeof("payload"->'referenciaFamiliar2Telefono')='string'
        THEN "payload"->>'referenciaFamiliar2Telefono' END AS "referenciaFamiliar2Telefono"
      FROM "CreditoBorrador" WHERE "creditoId"=$1 ORDER BY "updatedAt" DESC,"id" DESC LIMIT 1`, id);
    references.referenciaFamiliar1Telefono ||= referencePhone(drafts[0]?.referenciaFamiliar1Telefono);
    references.referenciaFamiliar2Telefono ||= referencePhone(drafts[0]?.referenciaFamiliar2Telefono);
  }
  const { contratoSnapshot: _snapshot, ...detail } = credit;
  void _snapshot;
  return { ...detail, ...references, producto: resolveAllyPaymentPlatform(credit.contratoSnapshot, credit.equipoMarca) };
}

/** Reads reference contact scalars for the filtered export, never full snapshots. */
export async function readMoraCreditReferencePhones(creditIds: number[]) {
  const ids = [...new Set(creditIds.filter(id => Number.isSafeInteger(id) && id > 0))];
  if (!ids.length) return new Map<number, MoraReferenceContacts>();
  const referenceFields = ([0, 1] as const).flatMap(index => ([
    { index, field: "telefono", key: `referenciaFamiliar${index + 1}Telefono` },
    { index, field: "nombre", key: `referenciaFamiliar${index + 1}Nombre` },
    { index, field: "parentesco", key: `referenciaFamiliar${index + 1}Parentesco` },
  ]));
  const trimmed = (value: string) => `NULLIF(BTRIM(${value},$2::text),'')`;
  const snapshotValue = (index: 0 | 1, field: string) => trimmed(`CASE
    WHEN jsonb_typeof(credit."contratoSnapshot")='object'
      AND jsonb_typeof(credit."contratoSnapshot"->'cliente')='object'
      AND jsonb_typeof(credit."contratoSnapshot"#>'{cliente,referenciasFamiliares}')='array'
      AND jsonb_typeof(credit."contratoSnapshot"#>'{cliente,referenciasFamiliares,${index}}')='object'
      AND jsonb_typeof(credit."contratoSnapshot"#>'{cliente,referenciasFamiliares,${index},${field}}')='string'
    THEN credit."contratoSnapshot"#>>'{cliente,referenciasFamiliares,${index},${field}}' END`);
  // Metadata follows the contact that supplied the phone. If neither source has
  // a phone, retain a recorded snapshot contact before the latest draft contact.
  const useSnapshot = (index: 0 | 1) => `(snapshot."referenciaFamiliar${index + 1}Telefono" IS NOT NULL
    OR (draft."referenciaFamiliar${index + 1}Telefono" IS NULL
      AND (snapshot."referenciaFamiliar${index + 1}Nombre" IS NOT NULL
        OR snapshot."referenciaFamiliar${index + 1}Parentesco" IS NOT NULL)))`;
  const resultColumns = referenceFields.map(({ index, field, key }) => field === "telefono"
    ? `COALESCE(snapshot."${key}",draft."${key}") AS "${key}"`
    : `CASE WHEN ${useSnapshot(index)} THEN snapshot."${key}" ELSE draft."${key}" END AS "${key}"`);
  const rows = await prisma.$queryRawUnsafe<Array<MoraReferenceContacts & { id: number }>>(`SELECT credit."id",
    ${resultColumns.join(",\n    ")}
    FROM "Credito" credit
    LEFT JOIN LATERAL (
      SELECT ${referenceFields.map(({ index, field, key }) => `${snapshotValue(index, field)} AS "${key}"`).join(",\n        ")}
    ) snapshot ON TRUE
    LEFT JOIN LATERAL (
      SELECT ${referenceFields.map(({ key }) => `${trimmed(`CASE WHEN jsonb_typeof("payload"->'${key}')='string' THEN "payload"->>'${key}' END`)} AS "${key}"`).join(",\n        ")}
        FROM "CreditoBorrador" WHERE "creditoId"=credit."id"
        ORDER BY "updatedAt" DESC,"id" DESC LIMIT 1
    ) draft ON TRUE
    WHERE credit."id"=ANY($1::int[])`, ids, phoneWhitespace);
  return new Map(rows.map(row => [row.id, {
    referenciaFamiliar1Telefono: referencePhone(row.referenciaFamiliar1Telefono),
    referenciaFamiliar2Telefono: referencePhone(row.referenciaFamiliar2Telefono),
    referenciaFamiliar1Nombre: referencePhone(row.referenciaFamiliar1Nombre),
    referenciaFamiliar1Parentesco: referencePhone(row.referenciaFamiliar1Parentesco),
    referenciaFamiliar2Nombre: referencePhone(row.referenciaFamiliar2Nombre),
    referenciaFamiliar2Parentesco: referencePhone(row.referenciaFamiliar2Parentesco),
  }]));
}

// Read only the product scalar for credits already authorized by the caller.
// Search results must not load or expose signed documents or client snapshots.
export async function readMoraCreditProducts(creditIds: number[]) {
  const ids = [...new Set(creditIds.filter(id => Number.isSafeInteger(id) && id > 0))];
  if (!ids.length) return new Map<number, MoraCreditProduct>();
  const rows = await prisma.$queryRawUnsafe<Array<{ id: number; plataforma: string | null; equipoMarca: string | null }>>(`SELECT
    "id", "contratoSnapshot"->'equipo'->>'plataforma' AS "plataforma", "equipoMarca"
    FROM "Credito" WHERE "id"=ANY($1::int[])`, ids);
  return new Map(rows.map(row => [row.id,
    resolveAllyPaymentPlatform({ equipo: { plataforma: row.plataforma } }, row.equipoMarca)]));
}

export function moraCreditSummary(credit: MoraCreditSummarySource, now = new Date()) {
  const numeroSadmin = confirmedSadminNumber(credit.registroSadmin);
  const plan = buildCreditPaymentPlan({ ...credit, settled: Boolean(credit.pazYSalvoEmitidoAt), today: now });
  const inactive = ["ANULADO","ANULADA","CANCELADO","CANCELADA"].includes(credit.estado.trim().toUpperCase());
  const overdue = inactive ? [] : plan.installments.filter(row => row.estaEnMora);
  const estadoCartera: CreditPortfolioState = inactive ? "ANULADO" : plan.saldoPendiente <= 0 ? "PAGADO" : overdue.length > 0 ? "EN_MORA" : "AL_DIA";
  const first = overdue.map(row => row.fechaVencimiento).sort()[0];
  const today = colombiaDateKey(now);
  return {
    id: credit.id, folio: credit.folio, numeroSadmin, numeroCreditoVisible: numeroSadmin || credit.folio,
    clienteNombre: credit.clienteNombre, clienteDocumento: credit.clienteDocumento,
    clienteTelefono: credit.clienteTelefono,
    referenciaFamiliar1Telefono: referencePhone(credit.referenciaFamiliar1Telefono),
    referenciaFamiliar2Telefono: referencePhone(credit.referenciaFamiliar2Telefono),
    aliadoId: credit.sede.aliado?.id || 0, aliadoNombre: credit.sede.aliado?.nombre || "Sin aliado",
    equipo: credit.referenciaEquipo?.trim() || [credit.equipoMarca, credit.equipoModelo].filter(Boolean).join(" "),
    producto: credit.producto === undefined ? resolveAllyPaymentPlatform(null, credit.equipoMarca) : credit.producto,
    imei: credit.imei || credit.deviceUid || null,
    valorVencido: Math.round(overdue.reduce((total, row) => total + row.saldoPendiente, 0)),
    valorUnaCuotaVencida: overdue[0] ? Math.round(overdue[0].saldoPendiente) : null,
    cuotasVencidas: overdue.length,
    diasMora: first ? Math.max(0, Math.round((Date.parse(today+"T00:00:00Z")-Date.parse(first+"T00:00:00Z"))/86400000)) : 0,
    ultimoPago: credit.abonos.at(-1)?.fechaAbono.toISOString() || null,
    fechaCredito: credit.fechaCredito.toISOString(), enMora: overdue.length > 0,
    estadoCartera, saldoPendiente: plan.saldoPendiente,
    fechaProximoPago: !inactive && plan.saldoPendiente > 0 ? plan.nextInstallment?.fechaVencimiento || null : null,
  };
}
