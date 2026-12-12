import "server-only";

import { createHash } from "node:crypto";
import type { Prisma } from "@/app/generated/prisma/client";
import { ALIADO_FINSER_PAY, resolveRedescuentoPercentageByPlatform } from "@/lib/aliados";
import {
  ALLY_PAYMENTS_AVAILABLE_FROM,
  applyAllyPaymentIntermediationAdjustments,
  calculateAllyPaymentAmounts,
  calculateAllySettlementBalance,
  normalizeAllyPaymentIntermediationAdjustments,
  normalizeBankApprovalNumber,
  resolveAllyPaymentPlatform,
  resolveAvailableAllyPaymentPeriod,
  resolveColombiaPaymentPeriod,
  summarizeAllyPayments,
  type AllyPaymentPlatform,
  type AllyPaymentIntermediationAdjustment,
  type AllyPaymentSummary,
} from "@/lib/ally-payments-core";
import { colombiaDateKey } from "@/lib/colombia-date";
import { buildAllyPaymentEligibilityQuery } from "@/lib/ally-payment-eligibility";
import {
  loadLegacyAllyPaymentAnnulmentsToReconcile,
  loadPendingAllyPaymentAnnulmentAdjustments,
  lockAllyPaymentAlly,
  serializeStoredAllyPaymentAnnulmentAdjustment,
  totalAllyPaymentAnnulmentAdjustments,
  type AllyPaymentAnnulmentAdjustmentLine,
} from "@/lib/ally-payment-annulments";
import {
  loadPendingAllyPaymentCentralCollectionAdjustments,
  serializeStoredAllyPaymentCentralCollectionAdjustment,
  totalAllyPaymentCentralCollectionAdjustments,
  type AllyPaymentCentralCollectionAdjustmentLine,
} from "@/lib/ally-payment-central-collection-adjustments";
import { ensureCreditAllyPaymentExclusionSchema } from "@/lib/credit-ally-payment-exclusion-storage";
import { isDataCreditoUniqueViolation } from "@/lib/datacredito/database-errors";
import prisma from "@/lib/prisma";
import { enqueueInitialSettlementDeliveries } from "@/lib/ally-settlement-delivery-store";

const PAYMENT_CALCULATION_VERSION =
  "ALLY_INTERMEDIATION_COLLECTIONS_ANNULMENTS_CENTRAL_ADJUSTMENTS_V4";
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH_PATTERN = /^[0-9a-f]{64}$/i;

type DbClient = Pick<Prisma.TransactionClient, "$queryRawUnsafe" | "$executeRawUnsafe">;

type EligibleCreditRow = {
  id: number;
  fechaCredito: Date;
  fechaLiquidacion: Date;
  approvalRevision: number | null;
  folio: string;
  clienteNombre: string;
  clienteDocumento: string | null;
  imei: string;
  deviceUid: string;
  referenciaEquipo: string | null;
  equipoMarca: string | null;
  equipoModelo: string | null;
  valorEquipoTotal: number;
  cuotaInicial: number;
  contratoSnapshot: unknown;
  aliadoId: number;
  aliadoNombre: string;
  sedeId: number;
  sedeNombre: string;
  redescuentoPorcentaje: number;
  redescuentoAndroidPorcentaje: number;
  redescuentoIphonePorcentaje: number;
};

type EligibleCollectionRow = {
  id: number;
  creditoId: number;
  sedeId: number;
  fechaAbono: Date;
  folio: string;
  clienteNombre: string;
  clienteDocumento: string | null;
  imei: string | null;
  deviceUid: string | null;
  contratoSnapshot: unknown;
  equipoMarca: string | null;
  aliadoId: number;
  aliadoNombre: string;
  sedeNombre: string;
  metodoPago: string;
  valor: number;
};

export type AllyPaymentLine = {
  id?: number;
  creditoId: number;
  fechaCredito: string;
  fechaLiquidacion?: string;
  approvalRevision?: number;
  folio: string;
  clienteNombre: string;
  clienteDocumento: string;
  imei: string;
  equipo: string;
  plataforma: AllyPaymentPlatform;
  valorVenta: number;
  creditoAutorizado: number;
  cuotaInicial: number;
  porcentajeIntermediacion: number;
  valorIntermediacion: number;
  valorPagar: number;
  estado: "PENDIENTE" | "PAGADO";
  aliado: {
    id: number;
    nombre: string;
  };
  sede: {
    id: number;
    nombre: string;
  };
};

export type AllyPaymentCollectionLine = {
  id?: number;
  abonoId: number;
  creditoId: number;
  sedeId: number;
  fechaAbono: string;
  folio: string;
  clienteNombre: string;
  clienteDocumento: string;
  // Read-only filter metadata for pending collections; historical snapshots stay intact.
  imei?: string;
  plataforma?: AllyPaymentPlatform | null;
  aliado?: { id: number; nombre: string };
  sedeNombre: string;
  metodoPago: string;
  valor: number;
  estado: "PENDIENTE_DESCUENTO" | "DESCONTADO";
};

export type AllyPaymentAnnulmentAdjustment =
  AllyPaymentAnnulmentAdjustmentLine;

export type AllyPaymentCentralCollectionAdjustment =
  AllyPaymentCentralCollectionAdjustmentLine;

export type AllyPaymentSummaryPayload = {
  ANDROID: ReturnType<typeof serializeSummaryBucket>;
  IPHONE: ReturnType<typeof serializeSummaryBucket>;
  total: ReturnType<typeof serializeSummaryBucket>;
};

export class AllyPaymentValidationError extends Error {
  readonly issues: string[];

  constructor(issues: string[]) {
    super(issues[0] || "Los datos de la liquidacion no son validos.");
    this.name = "AllyPaymentValidationError";
    this.issues = issues;
  }
}

export class AllyPaymentConflictError extends Error {
  readonly code:
    | "ALLY_PAYMENT_PREVIEW_CHANGED"
    | "ALLY_PAYMENT_MUTATION_CONFLICT"
    | "ALLY_PAYMENT_DUPLICATE"
    | "ALLY_PAYMENT_EMPTY";

  constructor(code: AllyPaymentConflictError["code"], message: string) {
    super(message);
    this.name = "AllyPaymentConflictError";
    this.code = code;
  }
}

export class AllyPaymentNotFoundError extends Error {
  constructor(message = "La liquidacion solicitada no existe.") {
    super(message);
    this.name = "AllyPaymentNotFoundError";
  }
}

function positiveId(value: unknown, label: string) {
  const id = Number(String(value ?? "").trim());
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new AllyPaymentValidationError([label + " no es valido."]);
  }
  return id;
}

export function parseAllyPaymentMutationId(value: unknown) {
  const mutationId = String(value ?? "").trim().toLowerCase();
  if (!UUID_PATTERN.test(mutationId)) {
    throw new AllyPaymentValidationError(["mutationId debe ser un UUID valido."]);
  }
  return mutationId;
}

export function parseAllyPaymentPreviewToken(value: unknown) {
  const token = String(value ?? "").trim().toLowerCase();
  if (!HASH_PATTERN.test(token)) {
    throw new AllyPaymentValidationError([
      "Debes generar una previsualizacion vigente antes de registrar el pago.",
    ]);
  }
  return token;
}

function parseApproval(value: unknown) {
  const display = String(value ?? "")
    .normalize("NFKC")
    .trim()
    .replace(/\s+/g, " ");
  const normalized = normalizeBankApprovalNumber(display);

  if (!normalized || normalized.length > 120) {
    throw new AllyPaymentValidationError([
      "El numero de soporte bancario es obligatorio y admite hasta 120 caracteres.",
    ]);
  }

  return { display, normalized };
}

function dateOnly(value: Date | string) {
  if (typeof value === "string") {
    const match = /^(\d{4}-\d{2}-\d{2})/.exec(value);
    if (match) return match[1];
  }
  return new Date(value).toISOString().slice(0, 10);
}

function dateForDatabase(value: string) {
  return new Date(value + "T00:00:00.000Z");
}

function parsePaymentPeriod(startDate: unknown, endDate: unknown) {
  try {
    return resolveAvailableAllyPaymentPeriod(startDate, endDate);
  } catch (error) {
    if (error instanceof RangeError) {
      throw new AllyPaymentValidationError([error.message]);
    }
    throw error;
  }
}

function parseIntermediationAdjustments(value: unknown) {
  try {
    return normalizeAllyPaymentIntermediationAdjustments(value);
  } catch (error) {
    if (error instanceof RangeError) {
      throw new AllyPaymentValidationError([error.message]);
    }
    throw error;
  }
}

function applyIntermediationAdjustments(
  items: readonly AllyPaymentLine[],
  adjustments: readonly AllyPaymentIntermediationAdjustment[]
) {
  try {
    return applyAllyPaymentIntermediationAdjustments(items, adjustments);
  } catch (error) {
    if (error instanceof RangeError) {
      throw new AllyPaymentValidationError([error.message]);
    }
    throw error;
  }
}

function creditDateForDatabase(value: string) {
  return new Date(value + "T12:00:00.000Z");
}

function compactText(value: unknown, fallback: string, max: number) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return (text || fallback).slice(0, max);
}

function equipmentLabel(row: EligibleCreditRow) {
  return compactText(
    row.referenciaEquipo ||
      [row.equipoMarca, row.equipoModelo].filter(Boolean).join(" "),
    "Equipo sin referencia",
    240
  );
}

function serializeSummaryBucket(bucket: AllyPaymentSummary["total"]) {
  return {
    plataforma: bucket.plataforma,
    numeroCreditos: bucket.numeroCreditos,
    totalValorVenta: bucket.valorVenta,
    totalCreditoAutorizado: bucket.creditoAutorizado,
    totalCuotaInicial: bucket.cuotaInicial,
    totalIntermediacion: bucket.valorIntermediacion,
    totalPagar: bucket.valorPagar,
    porcentajeIntermediacion: bucket.porcentajeIntermediacion,
  };
}

function serializeSummary(summary: AllyPaymentSummary): AllyPaymentSummaryPayload {
  return {
    ANDROID: serializeSummaryBucket(summary.ANDROID),
    IPHONE: serializeSummaryBucket(summary.IPHONE),
    total: serializeSummaryBucket(summary.total),
  };
}

function buildLine(row: EligibleCreditRow): AllyPaymentLine | null {
  const plataforma = resolveAllyPaymentPlatform(
    row.contratoSnapshot,
    row.equipoMarca
  );

  if (!plataforma) {
    return null;
  }

  const porcentajeIntermediacion = resolveRedescuentoPercentageByPlatform(
    row,
    plataforma
  );
  const amounts = calculateAllyPaymentAmounts({
    valorVenta: row.valorEquipoTotal,
    cuotaInicial: row.cuotaInicial,
    porcentajeIntermediacion,
  });

  if (amounts.creditoAutorizado <= 0) {
    return null;
  }

  return {
    creditoId: row.id,
    fechaCredito: colombiaDateKey(row.fechaCredito),
    fechaLiquidacion: colombiaDateKey(row.fechaLiquidacion),
    ...(row.approvalRevision == null ? {} : { approvalRevision: row.approvalRevision }),
    folio: compactText(row.folio, "Credito " + row.id, 80),
    clienteNombre: compactText(row.clienteNombre, "Cliente", 180),
    clienteDocumento: compactText(row.clienteDocumento, "Sin documento", 80),
    imei: compactText(row.imei || row.deviceUid, "Sin IMEI", 80),
    equipo: equipmentLabel(row),
    plataforma,
    ...amounts,
    estado: "PENDIENTE",
    aliado: {
      id: row.aliadoId,
      nombre: row.aliadoNombre,
    },
    sede: {
      id: row.sedeId,
      nombre: compactText(row.sedeNombre, "Sede sin nombre", 180),
    },
  };
}

async function loadEligibleCreditRows(
  db: DbClient,
  input: {
    allyId: number | null;
    start?: Date;
    endExclusive?: Date;
    lock?: boolean;
  }
) {
  const { query, values } = buildAllyPaymentEligibilityQuery(input);
  await ensureCreditAllyPaymentExclusionSchema();
  return db.$queryRawUnsafe<EligibleCreditRow[]>(query, ...values);
}

async function loadEligibleLines(
  db: DbClient,
  input: {
    allyId: number | null;
    start?: Date;
    endExclusive?: Date;
    lock?: boolean;
  }
) {
  const rows = await loadEligibleCreditRows(db, input);
  return rows.map(buildLine).filter((item): item is AllyPaymentLine => Boolean(item));
}

async function loadEligibleCollections(
  db: DbClient,
  input: {
    allyId: number | null;
    start?: Date;
    endExclusive?: Date;
    lock?: boolean;
  }
): Promise<AllyPaymentCollectionLine[]> {
  await ensureCreditAllyPaymentExclusionSchema();
  const availableFrom = resolveColombiaPaymentPeriod(
    ALLY_PAYMENTS_AVAILABLE_FROM,
    ALLY_PAYMENTS_AVAILABLE_FROM
  ).start;
  const values: unknown[] = [availableFrom];
  const conditions = [
    `UPPER(BTRIM(COALESCE(payment."estado", ''))) NOT IN ('ANULADO', 'ANULADA', 'CANCELADO', 'CANCELADA')`,
    `payment."anuladoAt" IS NULL`,
    `payment."valor" > 0`,
    `snapshot."id" IS NULL`,
    `payment."fechaAbono" >= $1`,
    // La exclusión evita pagar nuevamente el crédito, pero el efectivo que el
    // aliado recaude siempre debe descontarse de su siguiente liquidación.
    // La sede conserva la trazabilidad contable. La atribución histórica e
    // inmutable decide si el recaudo pertenece a FINSER PAY o al aliado.
    `attribution."titularTipo" = 'ALIADO'`,
    `attribution."aliadoId" IS NOT NULL`,
  ];
  if (input.allyId !== null) {
    values.push(input.allyId);
    conditions.push(`attribution."aliadoId" = $${values.length}`);
  }
  if (input.start) {
    values.push(input.start);
    conditions.push(`payment."fechaAbono" >= $${values.length}`);
  }
  if (input.endExclusive) {
    values.push(input.endExclusive);
    conditions.push(`payment."fechaAbono" < $${values.length}`);
  }

  const query = `
    SELECT
      payment."id",
      payment."creditoId",
      payment."sedeId",
      payment."fechaAbono",
      credit."folio",
      credit."clienteNombre",
      credit."clienteDocumento",
      credit."imei",
      credit."deviceUid",
      credit."contratoSnapshot",
      credit."equipoMarca",
      ally."id" AS "aliadoId",
      ally."nombre" AS "aliadoNombre",
      site."nombre" AS "sedeNombre",
      payment."metodoPago",
      payment."valor"
    FROM public."CreditoAbono" payment
    INNER JOIN public."Credito" credit ON credit."id" = payment."creditoId"
    INNER JOIN public."Sede" site ON site."id" = payment."sedeId"
    INNER JOIN public."CreditoAbonoAtribucionAliado" attribution
      ON attribution."abonoId" = payment."id"
    INNER JOIN public."Aliado" ally ON ally."id" = attribution."aliadoId"
    LEFT JOIN public."LiquidacionAliadoRecaudo" snapshot
      ON snapshot."abonoId" = payment."id"
    WHERE ${conditions.join("\n      AND ")}
    ORDER BY payment."fechaAbono" ASC, payment."id" ASC
    ${input.lock ? 'FOR UPDATE OF payment' : ''}
  `;
  const rows = await db.$queryRawUnsafe<EligibleCollectionRow[]>(query, ...values);
  return rows.map((row) => ({
    abonoId: row.id,
    creditoId: row.creditoId,
    sedeId: row.sedeId,
    fechaAbono: new Date(row.fechaAbono).toISOString(),
    folio: compactText(row.folio, "Credito " + row.creditoId, 80),
    clienteNombre: compactText(row.clienteNombre, "Cliente", 180),
    clienteDocumento: compactText(row.clienteDocumento, "Sin documento", 80),
    imei: compactText(row.imei || row.deviceUid, "Sin IMEI", 80),
    plataforma: resolveAllyPaymentPlatform(row.contratoSnapshot, row.equipoMarca),
    aliado: { id: row.aliadoId, nombre: row.aliadoNombre },
    sedeNombre: compactText(row.sedeNombre, "Sede sin nombre", 180),
    metodoPago: compactText(row.metodoPago, "EFECTIVO", 40),
    valor: Math.max(0, Number(Number(row.valor).toFixed(2))),
    estado: "PENDIENTE_DESCUENTO",
  }));
}

function totalCollections(items: readonly AllyPaymentCollectionLine[]) {
  return items.reduce((total, item) => Number((total + item.valor).toFixed(2)), 0);
}

const SETTLEMENT_INCLUDE = {
  aliado: {
    select: {
      id: true,
      nombre: true,
    },
  },
  creditos: {
    orderBy: [{ fechaCredito: "asc" }, { id: "asc" }],
    include: {
      credito: {
        select: {
          sede: {
            select: {
              id: true,
              nombre: true,
            },
          },
        },
      },
    },
  },
  recaudos: {
    orderBy: [{ fechaAbono: "asc" }, { id: "asc" }],
  },
  ajustesAnulacion: {
    orderBy: [{ id: "asc" }],
    include: {
      ajuste: true,
    },
  },
  ajustesRecaudoCentral: {
    orderBy: [{ id: "asc" }],
    include: {
      ajuste: true,
    },
  },
} satisfies Prisma.LiquidacionAliadoInclude;

type StoredSettlement = Prisma.LiquidacionAliadoGetPayload<{
  include: typeof SETTLEMENT_INCLUDE;
}>;

function sha256(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function previewFingerprint(
  allyId: number,
  period: ReturnType<typeof resolveColombiaPaymentPeriod>,
  lines: readonly AllyPaymentLine[],
  collections: readonly AllyPaymentCollectionLine[],
  annulmentAdjustments: readonly AllyPaymentAnnulmentAdjustmentLine[],
  centralCollectionAdjustments: readonly AllyPaymentCentralCollectionAdjustmentLine[]
) {
  return sha256({
    version: PAYMENT_CALCULATION_VERSION,
    aliadoId: allyId,
    periodoInicio: period.startDate,
    periodoFin: period.endDate,
    creditos: lines.map((line) => ({
      creditoId: line.creditoId,
      fechaCredito: line.fechaCredito,
      fechaLiquidacion: line.fechaLiquidacion,
      ...(line.approvalRevision == null ? {} : { approvalRevision: line.approvalRevision }),
      clienteDocumento: line.clienteDocumento,
      imei: line.imei,
      sedeId: line.sede.id,
      sedeNombre: line.sede.nombre,
      plataforma: line.plataforma,
      valorVenta: line.valorVenta,
      cuotaInicial: line.cuotaInicial,
      creditoAutorizado: line.creditoAutorizado,
      porcentajeIntermediacion: line.porcentajeIntermediacion,
      valorIntermediacion: line.valorIntermediacion,
      valorPagar: line.valorPagar,
    })),
    recaudos: collections.map((item) => ({
      abonoId: item.abonoId,
      creditoId: item.creditoId,
      sedeId: item.sedeId,
      fechaAbono: item.fechaAbono,
      metodoPago: item.metodoPago,
      valor: item.valor,
    })),
    ajustesAnulacion: annulmentAdjustments.map((item) => ({
      ajusteId: item.ajusteId,
      creditoId: item.creditoId,
      fechaAnulacion: item.fechaAnulacion,
      fechaAnulacionFuente: item.fechaAnulacionFuente,
      sedeId: item.sedeId,
      liquidacionOrigenId: item.liquidacionOrigenId,
      valorDescuento: item.valorDescuento,
      motivo: item.motivo,
    })),
    ajustesRecaudoCentral: centralCollectionAdjustments.map((item) => ({
      ajusteId: item.ajusteId,
      abonoId: item.abonoId,
      creditoId: item.creditoId,
      fechaAjuste: item.fechaAjuste,
      liquidacionOrigenId: item.liquidacionOrigenId,
      valorAjuste: item.valorAjuste,
      motivo: item.motivo,
    })),
  });
}

function requestFingerprint(input: {
  allyId: number;
  startDate: string;
  endDate: string;
  approval: string;
  previewToken: string;
  adjustments: readonly AllyPaymentIntermediationAdjustment[];
}) {
  return sha256({
    version: PAYMENT_CALCULATION_VERSION,
    aliadoId: input.allyId,
    periodoInicio: input.startDate,
    periodoFin: input.endDate,
    numeroAprobacionNormalizado: input.approval,
    previewToken: input.previewToken,
    ajustesIntermediacion: input.adjustments,
  });
}

function serializeStoredLine(
  detail: StoredSettlement["creditos"][number],
  ally: StoredSettlement["aliado"]
): AllyPaymentLine {
  return {
    id: detail.id,
    creditoId: detail.creditoId,
    fechaCredito: dateOnly(detail.fechaCredito),
    folio: detail.folio,
    clienteNombre: detail.clienteNombre,
    clienteDocumento: detail.clienteDocumento,
    imei: detail.imei,
    equipo: detail.equipo,
    plataforma: detail.plataforma === "IPHONE" ? "IPHONE" : "ANDROID",
    valorVenta: Number(detail.valorVenta),
    creditoAutorizado: Number(detail.creditoAutorizado),
    cuotaInicial: Number(detail.cuotaInicial),
    porcentajeIntermediacion: Number(detail.porcentajeIntermediacion),
    valorIntermediacion: Number(detail.valorIntermediacion),
    valorPagar: Number(detail.valorPagar),
    estado: "PAGADO",
    aliado: ally,
    sede: detail.credito.sede,
  };
}

function serializeStoredCollection(
  detail: StoredSettlement["recaudos"][number]
): AllyPaymentCollectionLine {
  return {
    id: detail.id,
    abonoId: detail.abonoId,
    creditoId: detail.creditoId,
    sedeId: detail.sedeId,
    fechaAbono: detail.fechaAbono.toISOString(),
    folio: detail.folio,
    clienteNombre: detail.clienteNombre,
    clienteDocumento: detail.clienteDocumento,
    sedeNombre: detail.sedeNombre,
    metodoPago: detail.metodoPago,
    valor: Number(detail.valor),
    estado: "DESCONTADO",
  };
}

function serializeSettlement(settlement: StoredSettlement) {
  const items = settlement.creditos.map((detail) =>
    serializeStoredLine(detail, settlement.aliado)
  );
  const recaudos = settlement.recaudos.map(serializeStoredCollection);
  const ajustesAnulacion = (settlement.ajustesAnulacion || []).map(
    serializeStoredAllyPaymentAnnulmentAdjustment
  );
  const ajustesRecaudoCentral = (settlement.ajustesRecaudoCentral || []).map(
    serializeStoredAllyPaymentCentralCollectionAdjustment
  );
  const totalPagarCreditos = Number(settlement.totalPagar);
  const totalRecaudosAliado = settlement.totalRecaudosAliado == null
    ? 0
    : Number(settlement.totalRecaudosAliado);
  const totalAjustesAnulacion = Number(
    settlement.totalAjustesAnulacion ??
      totalAllyPaymentAnnulmentAdjustments(ajustesAnulacion)
  );
  const totalAjustesRecaudoCentral = Number(
    settlement.totalAjustesRecaudoCentral ??
      totalAllyPaymentCentralCollectionAdjustments(ajustesRecaudoCentral)
  );
  const balance = calculateAllySettlementBalance(
    totalPagarCreditos,
    totalRecaudosAliado,
    totalAjustesAnulacion,
    totalAjustesRecaudoCentral
  );
  const saldoNeto = settlement.saldoNeto == null
    ? balance.saldoNeto
    : Number(settlement.saldoNeto);
  const direccionSaldo = settlement.direccionSaldo || balance.direccionSaldo;

  return {
    id: settlement.id,
    mutationId: settlement.mutationId,
    aliado: settlement.aliado,
    periodoInicio: dateOnly(settlement.periodoInicio),
    periodoFin: dateOnly(settlement.periodoFin),
    numeroAprobacionBancaria: settlement.numeroAprobacionBancaria,
    estado: settlement.estado,
    numeroCreditos: settlement.numeroCreditos,
    totalValorVenta: Number(settlement.totalValorVenta),
    totalCreditoAutorizado: Number(settlement.totalCreditoAutorizado),
    totalCuotaInicial: Number(settlement.totalCuotaInicial),
    totalIntermediacion: Number(settlement.totalIntermediacion),
    totalPagar: Number(settlement.totalPagar),
    totalPagarCreditos,
    totalRecaudosAliado,
    numeroAjustesAnulacion: settlement.numeroAjustesAnulacion,
    totalAjustesAnulacion,
    numeroAjustesRecaudoCentral: settlement.numeroAjustesRecaudoCentral,
    totalAjustesRecaudoCentral,
    saldoNeto,
    direccionSaldo,
    valorPagarAliado: Math.max(saldoNeto, 0),
    valorConsignarAliado: Math.max(-saldoNeto, 0),
    numeroRecaudos: recaudos.length,
    registradoPorNombre: settlement.registradoPorNombre,
    pagadoAt: settlement.pagadoAt.toISOString(),
    createdAt: settlement.createdAt.toISOString(),
    summary: serializeSummary(summarizeAllyPayments(items)),
    items,
    recaudos,
    ajustesAnulacion,
    ajustesRecaudoCentral,
  };
}

async function requirePayableAlly(
  db: Pick<Prisma.TransactionClient, "aliado">,
  allyId: number
) {
  const ally = await db.aliado.findUnique({
    where: { id: allyId },
    select: {
      id: true,
      nombre: true,
      codigo: true,
      activo: true,
      redescuentoAndroidPorcentaje: true,
      redescuentoIphonePorcentaje: true,
    },
  });

  if (
    !ally ||
    String(ally.codigo || "").trim().toUpperCase() === ALIADO_FINSER_PAY.codigo
  ) {
    throw new AllyPaymentValidationError([
      "El aliado seleccionado no es valido para liquidaciones.",
    ]);
  }

  return ally;
}

export async function listAllyPaymentAllies() {
  const allies = await prisma.aliado.findMany({
    select: {
      id: true,
      nombre: true,
      codigo: true,
      activo: true,
      redescuentoAndroidPorcentaje: true,
      redescuentoIphonePorcentaje: true,
    },
    orderBy: [{ activo: "desc" }, { nombre: "asc" }],
  });

  return allies
    .filter(
      (ally) =>
        String(ally.codigo || "").trim().toUpperCase() !==
        ALIADO_FINSER_PAY.codigo
    )
    .map((ally) => ({
      id: ally.id,
      nombre: ally.nombre,
      activo: ally.activo,
      redescuentoAndroidPorcentaje: ally.redescuentoAndroidPorcentaje,
      redescuentoIphonePorcentaje: ally.redescuentoIphonePorcentaje,
    }));
}

export async function listAllyPaymentPending(input: {
  allyId: number | null;
  includeLegacyAnnulments?: boolean;
}) {
  const allyId = input.allyId === null ? null : positiveId(input.allyId, "El aliado");
  const [items, recaudos, ajustesAnulacion, ajustesRecaudoCentral, anulacionesPorConciliar] = await Promise.all([
    loadEligibleLines(prisma, { allyId }),
    loadEligibleCollections(prisma, { allyId }),
    loadPendingAllyPaymentAnnulmentAdjustments(prisma, { allyId }),
    loadPendingAllyPaymentCentralCollectionAdjustments(prisma, { allyId }),
    input.includeLegacyAnnulments
      ? loadLegacyAllyPaymentAnnulmentsToReconcile(prisma, { allyId })
      : Promise.resolve([]),
  ]);
  const summary = serializeSummary(summarizeAllyPayments(items));
  const balance = calculateAllySettlementBalance(
    summary.total.totalPagar,
    totalCollections(recaudos),
    totalAllyPaymentAnnulmentAdjustments(ajustesAnulacion),
    totalAllyPaymentCentralCollectionAdjustments(ajustesRecaudoCentral)
  );

  return {
    items,
    recaudos,
    ajustesAnulacion,
    numeroAjustesAnulacion: ajustesAnulacion.length,
    anulacionesPorConciliar,
    ajustesRecaudoCentral,
    numeroAjustesRecaudoCentral: ajustesRecaudoCentral.length,
    summary,
    ...balance,
  };
}

export async function getAllyPaymentPreview(input: {
  allyId: unknown;
  startDate: unknown;
  endDate: unknown;
}) {
  const allyId = positiveId(input.allyId, "El aliado");
  const period = parsePaymentPeriod(input.startDate, input.endDate);
  const ally = await requirePayableAlly(prisma, allyId);
  const [items, recaudos, ajustesAnulacion, ajustesRecaudoCentral] = await Promise.all([
    loadEligibleLines(prisma, {
      allyId,
      start: period.start,
      endExclusive: period.endExclusive,
    }),
    loadEligibleCollections(prisma, {
      allyId,
      start: period.start,
      endExclusive: period.endExclusive,
    }),
    loadPendingAllyPaymentAnnulmentAdjustments(prisma, {
      allyId,
      start: period.start,
      endExclusive: period.endExclusive,
    }),
    loadPendingAllyPaymentCentralCollectionAdjustments(prisma, {
      allyId,
      endExclusive: period.endExclusive,
    }),
  ]);
  const summary = serializeSummary(summarizeAllyPayments(items));
  const balance = calculateAllySettlementBalance(
    summary.total.totalPagar,
    totalCollections(recaudos),
    totalAllyPaymentAnnulmentAdjustments(ajustesAnulacion),
    totalAllyPaymentCentralCollectionAdjustments(ajustesRecaudoCentral)
  );

  return {
    token: previewFingerprint(
      allyId,
      period,
      items,
      recaudos,
      ajustesAnulacion,
      ajustesRecaudoCentral
    ),
    aliado: {
      id: ally.id,
      nombre: ally.nombre,
    },
    periodoInicio: period.startDate,
    periodoFin: period.endDate,
    items,
    recaudos,
    ajustesAnulacion,
    numeroAjustesAnulacion: ajustesAnulacion.length,
    ajustesRecaudoCentral,
    numeroAjustesRecaudoCentral: ajustesRecaudoCentral.length,
    summary,
    ...balance,
  };
}

export async function listAllyPaymentHistory(input: {
  allyId: number | null;
  limit?: number;
}) {
  const allyId = input.allyId === null ? null : positiveId(input.allyId, "El aliado");
  // The overview needs every authorized period before applying client filters or
  // pagination. Keep the legacy bounded behavior for explicit limit callers.
  const requestedLimit = input.limit === undefined ? undefined : Number(input.limit);
  const limit = requestedLimit === undefined
    ? undefined
    : Number.isSafeInteger(requestedLimit)
      ? Math.max(1, Math.min(requestedLimit, 200))
      : 100;
  const settlements = await prisma.liquidacionAliado.findMany({
    where: {
      periodoInicio: { gte: dateForDatabase(ALLY_PAYMENTS_AVAILABLE_FROM) },
      ...(allyId === null ? {} : { aliadoId: allyId }),
    },
    include: SETTLEMENT_INCLUDE,
    orderBy: [{ pagadoAt: "desc" }, { id: "desc" }],
    ...(limit === undefined ? {} : { take: limit }),
  });

  return settlements.map(serializeSettlement);
}

export async function getAllyPaymentDetail(input: {
  id: unknown;
  allyId: number | null;
}) {
  const id = positiveId(input.id, "La liquidacion");
  const allyId = input.allyId === null ? null : positiveId(input.allyId, "El aliado");
  const settlement = await prisma.liquidacionAliado.findFirst({
    where: {
      id,
      periodoInicio: { gte: dateForDatabase(ALLY_PAYMENTS_AVAILABLE_FROM) },
      ...(allyId === null ? {} : { aliadoId: allyId }),
    },
    include: SETTLEMENT_INCLUDE,
  });

  if (!settlement) {
    throw new AllyPaymentNotFoundError();
  }

  return serializeSettlement(settlement);
}

function moneyForDatabase(value: number) {
  return value.toFixed(2);
}

function percentageForDatabase(value: number) {
  return value.toFixed(4);
}

function hasDatabaseCode(error: unknown, expected: ReadonlySet<string>) {
  const visited = new Set<unknown>();
  const pending: unknown[] = [error];

  while (pending.length) {
    const current = pending.shift();
    if (!current || typeof current !== "object" || visited.has(current)) continue;

    visited.add(current);
    const record = current as Record<string, unknown>;
    const code = String(record.code || record.originalCode || "").toUpperCase();
    if (expected.has(code)) return true;

    for (const key of ["cause", "meta", "driverAdapterError", "originalError"]) {
      if (record[key]) pending.push(record[key]);
    }
  }

  return false;
}

export async function createAllyPayment(input: {
  mutationId: unknown;
  allyId: unknown;
  startDate: unknown;
  endDate: unknown;
  numeroAprobacionBancaria: unknown;
  previewToken: unknown;
  intermediationAdjustments?: unknown;
  registradoPorUsuarioId: unknown;
  registradoPorNombre: unknown;
}) {
  const mutationId = parseAllyPaymentMutationId(input.mutationId);
  const allyId = positiveId(input.allyId, "El aliado");
  const actorUserId = positiveId(
    input.registradoPorUsuarioId,
    "El usuario que registra el pago"
  );
  const actorName = compactText(
    input.registradoPorNombre,
    "Administrador FINSER PAY",
    160
  );
  const period = parsePaymentPeriod(input.startDate, input.endDate);
  const approval = parseApproval(input.numeroAprobacionBancaria);
  const previewToken = parseAllyPaymentPreviewToken(input.previewToken);
  const adjustments = parseIntermediationAdjustments(
    input.intermediationAdjustments
  );
  const requestHash = requestFingerprint({
    allyId,
    startDate: period.startDate,
    endDate: period.endDate,
    approval: approval.normalized,
    previewToken,
    adjustments,
  });

  await ensureCreditAllyPaymentExclusionSchema();

  try {
    return await prisma.$transaction(
      async (tx) => {
        // Advisory locks return PostgreSQL void; execute without deserializing it.
        await tx.$executeRawUnsafe(
          "SELECT pg_advisory_xact_lock(hashtext($1))",
          "ALLY_PAYMENT_MUTATION:" + mutationId
        );

        const existing = await tx.liquidacionAliado.findUnique({
          where: { mutationId },
          include: SETTLEMENT_INCLUDE,
        });

        if (existing) {
          if (existing.requestHash !== requestHash) {
            throw new AllyPaymentConflictError(
              "ALLY_PAYMENT_MUTATION_CONFLICT",
              "El identificador de esta operacion ya fue usado con otros datos."
            );
          }

          return {
            ...serializeSettlement(existing),
            idempotent: true,
          };
        }

        await lockAllyPaymentAlly(tx, allyId);
        const ally = await requirePayableAlly(tx, allyId);
        const approvalAlreadyUsed = await tx.liquidacionAliado.findUnique({
          where: {
            numeroAprobacionNormalizado: approval.normalized,
          },
          select: { id: true },
        });

        if (approvalAlreadyUsed) {
          throw new AllyPaymentConflictError(
            "ALLY_PAYMENT_DUPLICATE",
            "El numero de soporte bancario ya fue registrado."
          );
        }

        const items = await loadEligibleLines(tx, {
          allyId,
          start: period.start,
          endExclusive: period.endExclusive,
          lock: true,
        });
        const recaudos = await loadEligibleCollections(tx, {
          allyId,
          start: period.start,
          endExclusive: period.endExclusive,
          lock: true,
        });
        const ajustesAnulacion =
          await loadPendingAllyPaymentAnnulmentAdjustments(tx, {
            allyId,
            start: period.start,
            endExclusive: period.endExclusive,
            lock: true,
          });
        const ajustesRecaudoCentral =
          await loadPendingAllyPaymentCentralCollectionAdjustments(tx, {
            allyId,
            endExclusive: period.endExclusive,
            lock: true,
          });

        if (
          !items.length &&
          !recaudos.length &&
          !ajustesAnulacion.length &&
          !ajustesRecaudoCentral.length
        ) {
          throw new AllyPaymentConflictError(
            "ALLY_PAYMENT_EMPTY",
            "Ya no hay creditos, recaudos ni ajustes pendientes para el aliado y periodo seleccionados."
          );
        }

        const currentPreviewToken = previewFingerprint(
          allyId,
          period,
          items,
          recaudos,
          ajustesAnulacion,
          ajustesRecaudoCentral
        );
        if (currentPreviewToken !== previewToken) {
          throw new AllyPaymentConflictError(
            "ALLY_PAYMENT_PREVIEW_CHANGED",
            "Los creditos, recaudos, ajustes por anulacion, ajustes a favor o porcentajes cambiaron. Actualiza la previsualizacion antes de registrar."
          );
        }

        const payableItems = applyIntermediationAdjustments(items, adjustments);
        const summary = summarizeAllyPayments(payableItems);
        const balance = calculateAllySettlementBalance(
          summary.total.valorPagar,
          totalCollections(recaudos),
          totalAllyPaymentAnnulmentAdjustments(ajustesAnulacion),
          totalAllyPaymentCentralCollectionAdjustments(ajustesRecaudoCentral)
        );
        const created = await tx.liquidacionAliado.create({
          data: {
            mutationId,
            requestHash,
            periodoInicio: dateForDatabase(period.startDate),
            periodoFin: dateForDatabase(period.endDate),
            numeroAprobacionBancaria: approval.display,
            numeroAprobacionNormalizado: approval.normalized,
            estado: "PAGADA",
            numeroCreditos: summary.total.numeroCreditos,
            totalValorVenta: moneyForDatabase(summary.total.valorVenta),
            totalCreditoAutorizado: moneyForDatabase(
              summary.total.creditoAutorizado
            ),
            totalCuotaInicial: moneyForDatabase(summary.total.cuotaInicial),
            totalIntermediacion: moneyForDatabase(
              summary.total.valorIntermediacion
            ),
            totalPagar: moneyForDatabase(summary.total.valorPagar),
            totalRecaudosAliado: moneyForDatabase(balance.totalRecaudosAliado),
            numeroAjustesAnulacion: ajustesAnulacion.length,
            totalAjustesAnulacion: moneyForDatabase(
              balance.totalAjustesAnulacion
            ),
            numeroAjustesRecaudoCentral: ajustesRecaudoCentral.length,
            totalAjustesRecaudoCentral: moneyForDatabase(
              balance.totalAjustesRecaudoCentral
            ),
            saldoNeto: moneyForDatabase(balance.saldoNeto),
            direccionSaldo: balance.direccionSaldo,
            registradoPorNombre: actorName,
            aliado: { connect: { id: ally.id } },
            registradoPor: { connect: { id: actorUserId } },
            ...(payableItems.length ? { creditos: {
              create: payableItems.map((item) => ({
                fechaCredito: creditDateForDatabase(item.fechaCredito),
                folio: item.folio,
                clienteNombre: item.clienteNombre,
                clienteDocumento: item.clienteDocumento,
                imei: item.imei,
                equipo: item.equipo,
                plataforma: item.plataforma,
                valorVenta: moneyForDatabase(item.valorVenta),
                creditoAutorizado: moneyForDatabase(item.creditoAutorizado),
                cuotaInicial: moneyForDatabase(item.cuotaInicial),
                porcentajeIntermediacion: percentageForDatabase(
                  item.porcentajeIntermediacion
                ),
                valorIntermediacion: moneyForDatabase(
                  item.valorIntermediacion
                ),
                valorPagar: moneyForDatabase(item.valorPagar),
                estado: "PAGADO",
                credito: { connect: { id: item.creditoId } },
              })),
            } } : {}),
            ...(recaudos.length ? { recaudos: {
              create: recaudos.map((item) => ({
                abonoId: item.abonoId,
                creditoId: item.creditoId,
                sedeId: item.sedeId,
                fechaAbono: new Date(item.fechaAbono),
                folio: item.folio,
                clienteNombre: item.clienteNombre,
                clienteDocumento: item.clienteDocumento,
                sedeNombre: item.sedeNombre,
                metodoPago: item.metodoPago,
                valor: moneyForDatabase(item.valor),
                estado: "DESCONTADO",
              })),
            } } : {}),
            ...(ajustesAnulacion.length ? { ajustesAnulacion: {
              create: ajustesAnulacion.map((item) => ({
                valorDescuento: moneyForDatabase(item.valorDescuento),
                estado: "DESCONTADO",
                ajuste: { connect: { id: item.ajusteId } },
              })),
            } } : {}),
            ...(ajustesRecaudoCentral.length ? { ajustesRecaudoCentral: {
              create: ajustesRecaudoCentral.map((item) => ({
                valorAjuste: moneyForDatabase(item.valorAjuste),
                estado: "ACREDITADO",
                ajuste: { connect: { id: item.ajusteId } },
              })),
            } } : {}),
          },
          include: SETTLEMENT_INCLUDE,
        });

        const settlement = serializeSettlement(created);
        await enqueueInitialSettlementDeliveries(tx, settlement, actorUserId);
        return {
          ...settlement,
          idempotent: false,
        };
      },
      {
        isolationLevel: "Serializable",
        maxWait: 5_000,
        timeout: 20_000,
      }
    );
  } catch (error) {
    if (
      error instanceof AllyPaymentValidationError ||
      error instanceof AllyPaymentConflictError
    ) {
      throw error;
    }

    if (isDataCreditoUniqueViolation(error)) {
      throw new AllyPaymentConflictError(
        "ALLY_PAYMENT_DUPLICATE",
        "La liquidacion, el soporte, alguno de sus creditos, recaudos o ajustes ya fue registrado."
      );
    }

    if (hasDatabaseCode(error, new Set(["P2034", "40001", "40P01"]))) {
      throw new AllyPaymentConflictError(
        "ALLY_PAYMENT_PREVIEW_CHANGED",
        "La informacion cambio mientras se registraba el pago. Actualiza la previsualizacion e intenta de nuevo."
      );
    }

    throw error;
  }
}
