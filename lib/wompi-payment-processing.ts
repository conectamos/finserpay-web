import { enqueuePaymentAppliedReceipt } from "@/lib/payment-applied-receipt-queue";
import type { Prisma } from "@/app/generated/prisma/client";
import { readMassCreditComponents, updateMassCreditComponentsForPayoff } from "@/lib/mass-credit-financial-components";
import { buildCreditPaymentPlan } from "@/lib/credit-payment-plan";
import { resolveNextPaymentDateAfterPayment } from "@/lib/credit-next-payment-date";
import {
  buildEarlyPayoffIntentMeta,
  buildEarlyPayoffObservation,
  calculateCreditEarlyPayoff,
  isEarlyPayoffIntentMeta,
  isCurrentRevisedEarlyPayoffIntent,
} from "@/lib/credit-early-payoff";
import { creditCajaDescription, resolveCreditState } from "@/lib/credit-factory";
import {
  DIGITAL_COLLECTION_CAJA_CONCEPT,
  ensureDigitalCollectionSede,
} from "@/lib/digital-collection-sede";
import {
  enqueueDeviceUnlockCommand,
  enqueueUnlockForCurrentCredit,
  ensureDeviceUnlockCommandTable,
  processDeviceUnlockCommand,
} from "@/lib/device-unlock-queue";
import { ensureCreditAbonoAuditColumns } from "@/lib/credit-abono-audit";
import prisma from "@/lib/prisma";
import {
  isWompiEarlyPayoffIntent,
  validateWompiEarlyPayoffAmounts,
} from "@/lib/wompi-early-payoff-intent";
import {
  resolveStoredWompiEffectivePaymentDate,
  resolveWompiApiPaymentDate,
  type WompiEffectiveDateIntent,
} from "@/lib/wompi-effective-payment-date";

export type WompiPaymentTransaction = {
  amount_in_cents?: number | null;
  currency?: string | null;
  id?: string | null;
  payment_method_type?: string | null;
  reference?: string | null;
  status?: string | null;
  finalized_at?: string | null;
  created_at?: string | null;
};

export type WompiPaymentEventPayload = {
  data?: {
    transaction?: WompiPaymentTransaction;
  };
  event?: string;
  source?: "webhook";
  webhookTimestamp?: number | string;
  previousTransactionId?: string;
  signature?: {
    checksum?: string;
    properties?: string[];
  };
  timestamp?: number | string;
};

export type WompiPaymentProcessingResult = {
  abonoId?: number | null;
  alreadyProcessed?: boolean;
  applied: boolean;
  intentId?: number;
  reason?: string;
  repairedEarlyPayoff?: boolean;
  status: string;
};

async function verifiedEffectivePaymentDate(
  transaction: WompiPaymentTransaction,
  payload: WompiPaymentEventPayload,
  intent: WompiEffectiveDateIntent & { payload?: unknown },
) {
  let effective = resolveStoredWompiEffectivePaymentDate(payload, intent);
  if (!effective && payload.event === "transaction.direct_create")
    effective = resolveStoredWompiEffectivePaymentDate(intent.payload, intent);
  if (!effective && payload.event === "transaction.updated" && intent.transactionId) {
    // finalized_at is not normally covered by the webhook signature. Confirm it
    // through the authenticated API, without delaying the payment indefinitely.
    try {
      const { fetchWompiTransaction } = await import("@/lib/wompi");
      const verified = await fetchWompiTransaction(intent.transactionId || "", { signal: AbortSignal.timeout(4000) });
      effective = resolveWompiApiPaymentDate(verified, intent) || effective;
    } catch {
      console.warn("[wompi-payment] La fecha efectiva del proveedor está pendiente de verificación.");
    }
  }
  return effective;
}

async function repairUnverifiedEffectivePaymentDate(abonoId: number, creditoId: number, valor: number, date: Date) {
  return prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "Credito" WHERE "id"=${creditoId} FOR UPDATE`;
    return tx.creditoAbono.updateMany({
      where: { id: abonoId, creditoId, valor, fechaEfectivaPagoVerificada: false, estado: "ACTIVO", anuladoAt: null },
      data: { fechaAbono: date, fechaEfectivaPagoVerificada: true },
    });
  });
}

/** Date-only recovery for an existing approved payment. No cash, plan or device
 * operation is executed. The caller obtained this transaction from Wompi's API.
 */
export async function repairProcessedWompiEffectivePaymentDate(intentId: number, transaction: WompiPaymentTransaction) {
  if (!Number.isSafeInteger(intentId) || intentId < 1) return false;
  await ensureCreditAbonoAuditColumns();
  const intent = await prisma.wompiPaymentIntent.findUnique({ where: { id: intentId } });
  if (!intent?.processedAbonoId || !["APPROVED", WOMPI_DUPLICATE_REVIEW_STATUS].includes(intent.status)) return false;
  const date = resolveWompiApiPaymentDate(transaction, {
    transactionId: intent.transactionId || transaction.id, reference: intent.reference, amountInCents: intent.amountInCents,
    currency: intent.currency, createdAt: intent.createdAt,
  });
  if (!date) return false;
  return (await repairUnverifiedEffectivePaymentDate(intent.processedAbonoId, intent.creditoId, intent.amountInCents / 100, date)).count > 0;
}

export type WompiEarlyPayoffRepairResult = {
  abonoId?: number | null;
  action:
    | "ALREADY_FINALIZED"
    | "FINALIZED"
    | "NOT_EARLY_PAYOFF"
    | "NOT_FOUND"
    | "NOT_PROCESSED"
    | "REPAIRED"
    | "REVIEW_REQUIRED";
  creditoId?: number;
  intentId: number;
  reason?: string;
  reference?: string;
  transactionId?: string | null;
  unlockReason?: string;
  unlockStatus?: string;
};

const WOMPI_PAYOFF_REPAIR_MARKER = "REPARACION_LIQUIDACION_WOMPI";
const WOMPI_DUPLICATE_REVIEW_STATUS =
  "APPROVED_DUPLICATE_REVIEW_REQUIRED";

class WompiCreditStateConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WompiCreditStateConflictError";
  }
}

function hasDuplicateTransactionReview(value: unknown) {
  return Boolean(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      (value as Record<string, unknown>).reviewReason ===
        "DUPLICATE_APPROVED_TRANSACTION"
  );
}

function buildDuplicateTransactionReviewPayload(options: {
  duplicatePayload: WompiPaymentEventPayload;
  duplicateTransactionId: string;
  originalTransactionId: string;
}) {
  return {
    duplicatePayload: options.duplicatePayload,
    duplicateTransactionId: options.duplicateTransactionId,
    originalTransactionId: options.originalTransactionId,
    reviewReason: "DUPLICATE_APPROVED_TRANSACTION",
  } as Prisma.InputJsonValue;
}

function parseCuotaNumeros(value: unknown) {
  return (Array.isArray(value) ? value : [])
    .map((item) => Number(item))
    .filter((item) => Number.isInteger(item) && item > 0);
}

function resolveAutomaticWompiPaymentMethod(value: unknown) {
  const method = String(value || "").trim().toUpperCase();

  return method === "NEQUI" ? "NEQUI" : "WOMPI";
}

function resolveStaleProcessingCutoff() {
  return new Date(Date.now() - 5 * 60 * 1000);
}

function appendObservation(current: string | null, next: string) {
  return [current, next].filter(Boolean).join("\n");
}

function buildRepairedPayoffPaymentObservation(options: {
  current: string | null;
  payoffObservation?: string | null;
  reference: string;
}) {
  const current = String(options.current || "").trim();

  if (/liquidacion anticipada/i.test(current)) {
    return current;
  }

  const withoutInstallments = current
    .replace(/\s+-\s+Cuotas?\s+\d+(?:\s*,\s*\d+)*(?=\s+-|$)/i, "")
    .trim();
  const base =
    withoutInstallments || `Pago Wompi automatico ${options.reference}`;
  const payoffObservation =
    String(options.payoffObservation || "").trim() ||
    `Liquidacion anticipada Wompi ${options.reference}`;

  return [base, payoffObservation].join(" - ");
}

function wasWompiPayoffFinalized(
  observation: string | null,
  intentId: number,
  reference: string
) {
  const normalized = String(observation || "");

  return (
    normalized.includes(`Liquidacion anticipada Wompi ${reference}.`) ||
    normalized.includes(`${WOMPI_PAYOFF_REPAIR_MARKER}:${intentId}`)
  );
}

async function ensureAndTryApprovedPaymentUnlock(options: {
  abonoId: number;
  creditoId: number;
  intentId: number;
  reference: string;
  deferUnlock?: boolean;
}) {
  const command = await enqueueUnlockForCurrentCredit({
    commandKey: `WOMPI:${options.intentId}:${options.abonoId}`,
    creditoId: options.creditoId,
    source: "WOMPI",
    sourceReference: options.reference,
  });

  if (!command || command.status === "CONFIRMED" || options.deferUnlock) {
    return {
      status: command?.status || "NOT_ENQUEUED",
    };
  }

  try {
    const result = await processDeviceUnlockCommand(command.id);

    if (result.status === "RETRY") {
      console.warn("[wompi-unlock] Desbloqueo pendiente de confirmación.");
    }

    return {
      reason: result.reason,
      status: result.status,
    };
  } catch {
    console.error("[wompi-unlock] La orden quedó en cola para reintento.");
    return {
      reason: "UNLOCK_PENDING",
      status: "RETRY",
    };
  }
}

export async function repairProcessedWompiEarlyPayoffIntent(
  intentId: number,
  options: { deferUnlock?: boolean } = {}
): Promise<WompiEarlyPayoffRepairResult> {
  await ensureCreditAbonoAuditColumns();
  await ensureDeviceUnlockCommandTable();

  const result: WompiEarlyPayoffRepairResult = await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<Array<{ id: number }>>`
      SELECT "id"
      FROM "WompiPaymentIntent"
      WHERE "id" = ${intentId}
      FOR UPDATE
    `;

    if (!locked.length) {
      return {
        action: "NOT_FOUND" as const,
        intentId,
      };
    }

    const intent = await tx.wompiPaymentIntent.findUnique({
      where: { id: intentId },
    });

    if (!intent) {
      return {
        action: "NOT_FOUND" as const,
        intentId,
      };
    }

    const baseResult = {
      abonoId: intent.processedAbonoId,
      creditoId: intent.creditoId,
      intentId: intent.id,
      reference: intent.reference,
      transactionId: intent.transactionId,
    };

    if (!isWompiEarlyPayoffIntent(intent.cuotaNumeros, intent.reference)) {
      return {
        ...baseResult,
        action: "NOT_EARLY_PAYOFF" as const,
      };
    }

    if (
      !intent.processedAbonoId ||
      ![
        "APPROVED",
        "APPROVED_DUPLICATE_REVIEW_REQUIRED",
      ].includes(intent.status)
    ) {
      return {
        ...baseResult,
        action: "NOT_PROCESSED" as const,
      };
    }

    const lockedCreditRow = await tx.$queryRaw<Array<{ id: number }>>`
      SELECT "id"
      FROM "Credito"
      WHERE "id" = ${intent.creditoId}
      FOR UPDATE
    `;
    const lockedCredit = lockedCreditRow.length
      ? await tx.credito.findUnique({
          where: { id: intent.creditoId },
          select: {
            fechaPrimerPago: true,
            fechaProximoPago: true,
            frecuenciaPago: true,
            planCapitalVigente: true,
            montoCredito: true,
            observacionAdmin: true,
            pazYSalvoEmitidoAt: true,
            plazoMeses: true,
            contratoSnapshot: true,
            saldoBaseFinanciado: true,
            valorCuota: true,
            valorFianza: true,
            valorInteres: true,
          },
        })
      : null;

    if (!lockedCredit) {
      return {
        ...baseResult,
        action: "REVIEW_REQUIRED" as const,
        reason: "CREDIT_NOT_FOUND",
      };
    }

    const activeAbonos = await tx.creditoAbono.findMany({
      where: {
        creditoId: intent.creditoId,
        estado: {
          not: "ANULADO",
        },
      },
      select: {
        fechaAbono: true,
        id: true,
        observacion: true,
        valor: true,
      },
      orderBy: {
        fechaAbono: "asc",
      },
    });
    const processedAbono = activeAbonos.find(
      (item) => item.id === intent.processedAbonoId
    );

    if (!processedAbono) {
      return {
        ...baseResult,
        action: "REVIEW_REQUIRED" as const,
        reason: "PROCESSED_ABONO_NOT_ACTIVE",
      };
    }

    const totalPaid = activeAbonos.reduce(
      (sum, item) => sum + Number(item.valor || 0),
      0
    );
    const hasFinalizationMarker = wasWompiPayoffFinalized(
      lockedCredit.observacionAdmin,
      intent.id,
      intent.reference
    );
    const currentBalanceInCents = Math.max(
      0,
      Math.round((Number(lockedCredit.montoCredito || 0) - totalPaid) * 100)
    );

    if (currentBalanceInCents <= 0) {
      const issuedAt = lockedCredit.pazYSalvoEmitidoAt || new Date();
      const alreadyFinalized = Boolean(
        hasFinalizationMarker && lockedCredit.pazYSalvoEmitidoAt
      );

      await tx.credito.update({
        where: { id: intent.creditoId },
        data: {
          bloqueoMora: false,
          bloqueoMoraAt: null,
          estado: resolveCreditState({ pazYSalvoEmitidoAt: issuedAt }),
          fechaProximoPago: null,
          observacionAdmin: hasFinalizationMarker
            ? lockedCredit.observacionAdmin
            : appendObservation(
                lockedCredit.observacionAdmin,
                `Liquidacion anticipada Wompi ${intent.reference}. ${WOMPI_PAYOFF_REPAIR_MARKER}:${intent.id}.`
              ),
          pazYSalvoEmitidoAt: issuedAt,
        },
      });

      const payoffMeta = isEarlyPayoffIntentMeta(intent.cuotaNumeros)
        ? intent.cuotaNumeros
        : null;
      const repairedObservation = buildRepairedPayoffPaymentObservation({
        current: processedAbono.observacion,
        payoffObservation: payoffMeta
          ? [
              "Liquidacion anticipada",
              `Capital pagado hoy ${payoffMeta.capitalPendiente}`,
              `Saldo anterior ${payoffMeta.saldoObligacion}`,
              `Condonado intereses/fianza ${payoffMeta.condonacion}`,
            ].join(" - ")
          : null,
        reference: intent.reference,
      });

      if (repairedObservation !== processedAbono.observacion) {
        await tx.creditoAbono.update({
          where: { id: processedAbono.id },
          data: { observacion: repairedObservation },
        });
      }

      return {
        ...baseResult,
        action: alreadyFinalized
          ? ("ALREADY_FINALIZED" as const)
          : ("FINALIZED" as const),
      };
    }

    if (lockedCredit.planCapitalVigente) {
      // A prior processed payment may be part of the immutable principal cut.
      // Removing it to replay a legacy payoff would invalidate that ledger.
      return {
        ...baseResult,
        action: "REVIEW_REQUIRED" as const,
        reason: "PRINCIPAL_PLAN_REQUIRES_RECONCILIATION",
      };
    }

    const previousAbonos = activeAbonos.filter(
      (item) => item.id !== processedAbono.id
    );
    const earlyPayoff = calculateCreditEarlyPayoff({
      contratoSnapshot: lockedCredit.contratoSnapshot,
      planCapitalVigente: lockedCredit.planCapitalVigente,
      saldoBaseFinanciado: Number(lockedCredit.saldoBaseFinanciado || 0),
      montoCredito: Number(lockedCredit.montoCredito || 0),
      valorInteres: Number(lockedCredit.valorInteres || 0),
      valorFianza: Number(lockedCredit.valorFianza || 0),
      valorCuota: Number(lockedCredit.valorCuota || 0),
      plazoMeses: Number(lockedCredit.plazoMeses || 1),
      frecuenciaPago: lockedCredit.frecuenciaPago,
      fechaPrimerPago:
        lockedCredit.fechaPrimerPago || lockedCredit.fechaProximoPago,
      fechaProximoPago: lockedCredit.fechaProximoPago,
      today: processedAbono.fechaAbono,
      abonos: previousAbonos.map((item) => ({
        valor: Number(item.valor || 0),
        fechaAbono: item.fechaAbono,
      })),
    });

    if (!earlyPayoff.eligible) {
      return {
        ...baseResult,
        action: "REVIEW_REQUIRED" as const,
        reason: earlyPayoff.reason || "EARLY_PAYOFF_NOT_ELIGIBLE",
      };
    }

    const amountValidation = validateWompiEarlyPayoffAmounts({
      intentAmountInCents: intent.amountInCents,
      paymentAmount: Number(processedAbono.valor || 0),
      payoffAmount: earlyPayoff.capitalPendiente,
    });

    if (!amountValidation.valid) {
      return {
        ...baseResult,
        action: "REVIEW_REQUIRED" as const,
        reason: amountValidation.reason || "AMOUNT_MISMATCH",
      };
    }

    const issuedAt = lockedCredit.pazYSalvoEmitidoAt || new Date();
    await tx.credito.update({
      where: { id: intent.creditoId },
      data: {
        bloqueoMora: false,
        bloqueoMoraAt: null,
        estado: resolveCreditState({ pazYSalvoEmitidoAt: issuedAt }),
        fechaProximoPago: null,
        montoCredito: earlyPayoff.montoCreditoLiquidado,
        observacionAdmin: appendObservation(
          lockedCredit.observacionAdmin,
          `Liquidacion anticipada Wompi ${intent.reference}. Condonado intereses/fianza ${earlyPayoff.interesFianzaCondonado}. ${WOMPI_PAYOFF_REPAIR_MARKER}:${intent.id}.`
        ),
        pazYSalvoEmitidoAt: issuedAt,
        valorFianza: earlyPayoff.valorFianzaReconocida,
        valorInteres: earlyPayoff.valorInteresReconocido,
        ...(readMassCreditComponents(lockedCredit.contratoSnapshot, lockedCredit) ? {
          contratoSnapshot: updateMassCreditComponentsForPayoff(lockedCredit.contratoSnapshot, {
            montoCredito: earlyPayoff.montoCreditoLiquidado,
            valorFianza: earlyPayoff.valorFianzaReconocida,
            valorInteres: earlyPayoff.valorInteresReconocido,
            valorSeguro: earlyPayoff.valorSeguroReconocido ?? 0,
          }) as Prisma.InputJsonValue,
        } : {}),
      },
    });
    const repairedObservation = buildRepairedPayoffPaymentObservation({
      current: processedAbono.observacion,
      payoffObservation: buildEarlyPayoffObservation(earlyPayoff),
      reference: intent.reference,
    });

    if (repairedObservation !== processedAbono.observacion) {
      await tx.creditoAbono.update({
        where: { id: processedAbono.id },
        data: { observacion: repairedObservation },
      });
    }
    await tx.wompiPaymentIntent.update({
      where: { id: intent.id },
      data: {
        cuotaNumeros: buildEarlyPayoffIntentMeta(
          earlyPayoff
        ) as Prisma.InputJsonValue,
      },
    });

    return {
      ...baseResult,
      action: "REPAIRED" as const,
    };
  });

  let unlockResult: Awaited<
    ReturnType<typeof ensureAndTryApprovedPaymentUnlock>
  > | null = null;

  if (
    result.abonoId &&
    result.creditoId &&
    ["ALREADY_FINALIZED", "FINALIZED", "REPAIRED"].includes(result.action)
  ) {
    unlockResult = await ensureAndTryApprovedPaymentUnlock({
      abonoId: result.abonoId,
      creditoId: result.creditoId,
      deferUnlock: options.deferUnlock,
      intentId,
      reference: result.reference || "",
    });
  }

  return unlockResult
    ? {
        ...result,
        unlockReason: unlockResult.reason,
        unlockStatus: unlockResult.status,
      }
    : result;
}

export async function repairRecentProcessedWompiEarlyPayoffs(
  limit = 200,
  options: { deferUnlock?: boolean; deadlineAt?: number } = {}
) {
  const safeLimit = Math.min(Math.max(Math.trunc(limit) || 200, 1), 500);
  const cutoff = new Date(Date.now() - 1000 * 60 * 60 * 24 * 90);
  const intents = await prisma.wompiPaymentIntent.findMany({
    where: {
      createdAt: {
        gte: cutoff,
      },
      processedAbonoId: {
        not: null,
      },
      status: {
        in: ["APPROVED", "APPROVED_DUPLICATE_REVIEW_REQUIRED"],
      },
    },
    select: {
      cuotaNumeros: true,
      id: true,
      reference: true,
    },
    orderBy: {
      createdAt: "desc",
    },
    take: safeLimit,
  });
  const candidates = intents.filter((intent) =>
    isWompiEarlyPayoffIntent(intent.cuotaNumeros, intent.reference)
  );
  const results: WompiEarlyPayoffRepairResult[] = [];

  for (const intent of candidates) {
    if (options.deadlineAt !== undefined && Date.now() >= options.deadlineAt) break;
    results.push(await repairProcessedWompiEarlyPayoffIntent(intent.id, options));
  }

  return {
    checked: results.length,
    alreadyFinalized: results.filter(
      (item) => item.action === "ALREADY_FINALIZED"
    ).length,
    finalized: results.filter((item) => item.action === "FINALIZED").length,
    repaired: results.filter((item) => item.action === "REPAIRED").length,
    reviewRequired: results.filter((item) => item.action === "REVIEW_REQUIRED")
      .length,
    results,
  };
}

export async function processApprovedWompiPayment(
  transaction: WompiPaymentTransaction | undefined,
  payload: WompiPaymentEventPayload,
  options: { deferUnlock?: boolean } = {}
): Promise<WompiPaymentProcessingResult> {
  if (!transaction?.reference) {
    return { applied: false, status: "NO_REFERENCE" };
  }
  const transactionStatus = String(transaction.status || "").trim().toUpperCase();
  if (transactionStatus !== "APPROVED") {
    return { applied: false, status: transactionStatus || "NO_STATUS" };
  }

  await ensureCreditAbonoAuditColumns();
  await ensureDeviceUnlockCommandTable();

  const intent = await prisma.wompiPaymentIntent.findUnique({
    where: { reference: transaction.reference },
    include: {
      credito: {
        select: {
          id: true,
          folio: true,
          clienteNombre: true,
          contratoSnapshot: true,
          saldoBaseFinanciado: true,
          planCapitalVigente: true,
          montoCredito: true,
          valorInteres: true,
          valorFianza: true,
          valorCuota: true,
          plazoMeses: true,
          frecuenciaPago: true,
          fechaPrimerPago: true,
          fechaProximoPago: true,
          observacionAdmin: true,
          pazYSalvoEmitidoAt: true,
          usuarioId: true,
          vendedorId: true,
          sedeId: true,
          deviceUid: true,
        },
      },
    },
  });

  if (!intent) {
    return { applied: false, status: "NOT_FOUND" };
  }

  const receivedTransactionId = String(transaction.id || "").trim();
  const storedTransactionId = String(intent.transactionId || "").trim();

  // Checkout retries may have a different transaction ID for a single
  // reference. Never replace an applied or in-flight payment.
  let replacingFailedAttempt = false;
  if (receivedTransactionId && storedTransactionId && receivedTransactionId !== storedTransactionId) {
    if (!intent.processedAbonoId && intent.status !== WOMPI_DUPLICATE_REVIEW_STATUS) {
      if (intent.status === "PROCESSING_APPROVED") {
        return { applied: false, status: "PROCESSING_APPROVED", intentId: intent.id };
      }
      const { fetchWompiTransactionsByReference } = await import("@/lib/wompi");
      const rows = await fetchWompiTransactionsByReference(intent.reference, {
        signal: AbortSignal.timeout(5000),
      });
      const sameReference = rows.filter(row => row.reference === intent.reference);
      const previous = sameReference.find(row => row.id === storedTransactionId);
      const approved = sameReference.filter(row => row.status === "APPROVED");
      const next = approved.find(row => row.id === receivedTransactionId);
      if (!previous || !next || !["DECLINED", "ERROR", "VOIDED", "APPROVED"].includes(previous.status || "")) {
        return { applied: false, status: "RETRY_NOT_VERIFIED", intentId: intent.id };
      }
      if (approved.length === 1 && previous.status !== "APPROVED") {
        if (next.currency !== intent.currency || next.amount_in_cents !== intent.amountInCents ||
            transaction.currency !== next.currency || transaction.amount_in_cents !== next.amount_in_cents) {
          return { applied: false, status: "RETRY_VALUE_CONFLICT", intentId: intent.id };
        }
        replacingFailedAttempt = true;
        transaction = next;
        payload = {
          event: "transaction.status_check", timestamp: Date.now(), data: { transaction: next },
          source: payload.source, webhookTimestamp: payload.webhookTimestamp,
          previousTransactionId: storedTransactionId,
        };
      }
    }

    if (!replacingFailedAttempt) {
      const saved = await prisma.wompiPaymentIntent.updateMany({
        where: {
          id: intent.id, transactionId: intent.transactionId, status: intent.status,
          processedAbonoId: intent.processedAbonoId,
        },
        data: {
          status: WOMPI_DUPLICATE_REVIEW_STATUS,
          payload: buildDuplicateTransactionReviewPayload({
            duplicatePayload: payload,
            duplicateTransactionId: receivedTransactionId,
            originalTransactionId: storedTransactionId,
          }),
        },
      });
      if (!saved.count) return { applied: false, status: "INTENT_CHANGED", intentId: intent.id };
      return {
        abonoId: intent.processedAbonoId,
        alreadyProcessed: Boolean(intent.processedAbonoId),
        applied: false, intentId: intent.id,
        reason: "DUPLICATE_APPROVED_TRANSACTION_REQUIRES_REVIEW",
        status: WOMPI_DUPLICATE_REVIEW_STATUS,
      };
    }
  }

  if (!intent.processedAbonoId && intent.status === WOMPI_DUPLICATE_REVIEW_STATUS) {
    return { applied: false, status: WOMPI_DUPLICATE_REVIEW_STATUS, intentId: intent.id };
  }

  if (intent.processedAbonoId) {
    const effective = await verifiedEffectivePaymentDate(transaction, payload, {
      transactionId: receivedTransactionId || storedTransactionId, reference: intent.reference,
      amountInCents: intent.amountInCents, currency: intent.currency, createdAt: intent.createdAt, payload: intent.payload,
    });
    if (effective) await repairUnverifiedEffectivePaymentDate(intent.processedAbonoId, intent.creditoId, intent.amountInCents / 100, effective);
    const repair = isWompiEarlyPayoffIntent(
      intent.cuotaNumeros,
      intent.reference
    )
      ? await repairProcessedWompiEarlyPayoffIntent(intent.id, options)
      : null;

    await ensureAndTryApprovedPaymentUnlock({
      deferUnlock: options.deferUnlock,
      abonoId: intent.processedAbonoId,
      creditoId: intent.creditoId,
      intentId: intent.id,
      reference: intent.reference,
    });

    return {
      abonoId: intent.processedAbonoId,
      alreadyProcessed: true,
      applied: false,
      intentId: intent.id,
      repairedEarlyPayoff: ["FINALIZED", "REPAIRED"].includes(
        repair?.action || ""
      ),
      status:
        intent.status === WOMPI_DUPLICATE_REVIEW_STATUS
          ? WOMPI_DUPLICATE_REVIEW_STATUS
          : "APPROVED",
    };
  }

  if (
    Number(transaction.amount_in_cents || 0) !== intent.amountInCents ||
    String(transaction.currency || "COP").toUpperCase() !== intent.currency
  ) {
    const recorded = await prisma.wompiPaymentIntent.updateMany({
      where: {
        id: intent.id,
        processedAbonoId: null,
        transactionId: intent.transactionId,
        status: { equals: intent.status, not: "PROCESSING_APPROVED" },
      },
      data: {
        status: "AMOUNT_MISMATCH",
        transactionId: transaction.id || intent.transactionId,
        paymentMethodType:
          transaction.payment_method_type || intent.paymentMethodType,
        payload: payload as Prisma.InputJsonValue,
      },
    });

    if (!recorded.count) {
      return { applied: false, intentId: intent.id, status: "INTENT_CHANGED" };
    }
    return {
      applied: false,
      intentId: intent.id,
      reason: "AMOUNT_MISMATCH",
      status: "AMOUNT_MISMATCH",
    };
  }

  const claim = await prisma.wompiPaymentIntent.updateMany({
    where: {
      id: intent.id,
      transactionId: intent.transactionId,
      status: intent.status,
      processedAbonoId: null,
      OR: [
        {
          status: {
            not: "PROCESSING_APPROVED",
          },
        },
        {
          updatedAt: {
            lt: resolveStaleProcessingCutoff(),
          },
        },
      ],
    },
    data: {
      status: "PROCESSING_APPROVED",
      ...(replacingFailedAttempt ? { payload: payload as Prisma.InputJsonValue } : {}),
      transactionId: transaction.id || intent.transactionId,
      paymentMethodType:
        transaction.payment_method_type || intent.paymentMethodType,
    },
  });

  if (!claim.count) {
    const current = await prisma.wompiPaymentIntent.findUnique({
      where: { id: intent.id },
      select: {
        payload: true,
        processedAbonoId: true,
        status: true,
        transactionId: true,
      },
    });
    const currentTransactionId = String(current?.transactionId || "").trim();
    const duplicateTransaction = Boolean(
      receivedTransactionId &&
        currentTransactionId &&
        receivedTransactionId !== currentTransactionId
    );

    if (current && duplicateTransaction) {
      // Another attempt won the compare-and-set. Retry from a fresh snapshot
      // instead of deciding whether it is a duplicate from stale data.
      return { applied: false, status: "INTENT_CHANGED", intentId: intent.id };
    }

    return {
      abonoId: current?.processedAbonoId || null,
      alreadyProcessed: Boolean(current?.processedAbonoId),
      applied: false,
      intentId: intent.id,
      reason: current?.processedAbonoId
        ? undefined
        : "PAYMENT_ALREADY_BEING_PROCESSED",
      status: current?.status || "PROCESSING_APPROVED",
    };
  }

  const cuotas = parseCuotaNumeros(intent.cuotaNumeros);
  const earlyPayoffIntent = isWompiEarlyPayoffIntent(
    intent.cuotaNumeros,
    intent.reference
  );
  const digitalSede = await ensureDigitalCollectionSede();
  const paymentMethod = resolveAutomaticWompiPaymentMethod(
    transaction.payment_method_type || intent.paymentMethodType
  );
  const existingReferencePayment = await prisma.creditoAbono.findFirst({
    where: {
      creditoId: intent.creditoId,
      estado: {
        not: "ANULADO",
      },
      observacion: {
        contains: intent.reference,
      },
    },
    select: {
      id: true,
    },
  });

  if (existingReferencePayment) {
    const duplicateReviewPending = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw<Array<{ id: number }>>`
        SELECT "id"
        FROM "WompiPaymentIntent"
        WHERE "id" = ${intent.id}
        FOR UPDATE
      `;
      const current = await tx.wompiPaymentIntent.findUnique({
        where: { id: intent.id },
        select: {
          payload: true,
          status: true,
          transactionId: true,
        },
      });
      const duplicateReview = Boolean(
        current?.status === WOMPI_DUPLICATE_REVIEW_STATUS ||
          hasDuplicateTransactionReview(current?.payload)
      );

      await tx.wompiPaymentIntent.update({
        where: { id: intent.id },
        data: {
          status: duplicateReview
            ? WOMPI_DUPLICATE_REVIEW_STATUS
            : "APPROVED",
          transactionId:
            current?.transactionId || transaction.id || intent.transactionId,
          paymentMethodType:
            transaction.payment_method_type || intent.paymentMethodType,
          processedAbonoId: existingReferencePayment.id,
          payload: duplicateReview
            ? (current?.payload as Prisma.InputJsonValue)
            : (payload as Prisma.InputJsonValue),
          processedAt: new Date(),
        },
      });

      return duplicateReview;
    });

    const effective = await verifiedEffectivePaymentDate(transaction, payload, {
      transactionId: receivedTransactionId || storedTransactionId, reference: intent.reference,
      amountInCents: intent.amountInCents, currency: intent.currency, createdAt: intent.createdAt, payload: intent.payload,
    });
    if (effective) await repairUnverifiedEffectivePaymentDate(existingReferencePayment.id, intent.creditoId, intent.amountInCents / 100, effective);
    await ensureAndTryApprovedPaymentUnlock({
      deferUnlock: options.deferUnlock,
      abonoId: existingReferencePayment.id,
      creditoId: intent.creditoId,
      intentId: intent.id,
      reference: intent.reference,
    });

    return {
      abonoId: existingReferencePayment.id,
      alreadyProcessed: true,
      applied: false,
      intentId: intent.id,
      status: duplicateReviewPending
        ? WOMPI_DUPLICATE_REVIEW_STATUS
        : "APPROVED",
    };
  }

  const effectiveDateIntent = {
    transactionId: receivedTransactionId || storedTransactionId,
    reference: intent.reference,
    amountInCents: intent.amountInCents,
    currency: intent.currency,
    createdAt: intent.createdAt, payload: intent.payload,
  };
  const effectivePaymentDate = await verifiedEffectivePaymentDate(transaction, payload, effectiveDateIntent);

  const transactionPromise = prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<Array<{ id: number }>>`
      SELECT "id"
      FROM "Credito"
      WHERE "id" = ${intent.creditoId}
      FOR UPDATE
    `;

    if (!locked.length) {
      throw new WompiCreditStateConflictError(
        "El credito asociado al pago ya no existe."
      );
    }

    const lockedCredit = await tx.credito.findUnique({
      where: { id: intent.creditoId },
      select: {
        clienteNombre: true,
        deviceUid: true,
        equipoMarca: true,
        estado: true,
        fechaPrimerPago: true,
        fechaProximoPago: true,
        folio: true,
        frecuenciaPago: true,
        id: true,
        planCapitalVigente: true,
        montoCredito: true,
        observacionAdmin: true,
        pazYSalvoEmitidoAt: true,
        plazoMeses: true,
        contratoSnapshot: true,
        saldoBaseFinanciado: true,
        sedeId: true,
        usuarioId: true,
        valorCuota: true,
        valorFianza: true,
        valorInteres: true,
      },
    });

    if (
      !lockedCredit ||
      String(lockedCredit.estado || "").toUpperCase() === "ANULADO" ||
      lockedCredit.pazYSalvoEmitidoAt
    ) {
      throw new WompiCreditStateConflictError(
        "El credito ya fue finalizado o no admite mas recaudos."
      );
    }

    const previousAbonos = await tx.creditoAbono.findMany({
      where: {
        creditoId: intent.creditoId,
        estado: {
          not: "ANULADO",
        },
      },
      select: {
        valor: true,
        fechaAbono: true,
      },
      orderBy: {
        fechaAbono: "asc",
      },
    });
    const currentPlan = buildCreditPaymentPlan({
      planCapitalVigente: lockedCredit.planCapitalVigente,
      montoCredito: Number(lockedCredit.montoCredito || 0),
      valorCuota: Number(lockedCredit.valorCuota || 0),
      plazoMeses: Number(lockedCredit.plazoMeses || 1),
      frecuenciaPago: lockedCredit.frecuenciaPago,
      fechaPrimerPago:
        lockedCredit.fechaPrimerPago || lockedCredit.fechaProximoPago,
      fechaProximoPago: lockedCredit.fechaProximoPago,
      abonos: previousAbonos.map((item) => ({
        valor: Number(item.valor || 0),
        fechaAbono: item.fechaAbono,
      })),
    });

    if (Math.round(currentPlan.saldoPendiente * 100) <= 0) {
      throw new WompiCreditStateConflictError(
        "El credito ya no tiene saldo pendiente."
      );
    }

    const earlyPayoff = earlyPayoffIntent
      ? calculateCreditEarlyPayoff({
          contratoSnapshot: lockedCredit.contratoSnapshot,
          planCapitalVigente: lockedCredit.planCapitalVigente,
          saldoBaseFinanciado: Number(lockedCredit.saldoBaseFinanciado || 0),
          montoCredito: Number(lockedCredit.montoCredito || 0),
          valorInteres: Number(lockedCredit.valorInteres || 0),
          valorFianza: Number(lockedCredit.valorFianza || 0),
          valorCuota: Number(lockedCredit.valorCuota || 0),
          plazoMeses: Number(lockedCredit.plazoMeses || 1),
          frecuenciaPago: lockedCredit.frecuenciaPago,
          fechaPrimerPago:
            lockedCredit.fechaPrimerPago || lockedCredit.fechaProximoPago,
          fechaProximoPago: lockedCredit.fechaProximoPago,
          abonos: previousAbonos.map((item) => ({
            valor: Number(item.valor || 0),
            fechaAbono: item.fechaAbono,
          })),
        })
      : null;

    if (earlyPayoff && !earlyPayoff.eligible) {
      throw new WompiCreditStateConflictError(
        earlyPayoff.reason || "La liquidacion anticipada ya no aplica."
      );
    }

    if (
      earlyPayoff &&
      Math.round(earlyPayoff.capitalPendiente * 100) !== intent.amountInCents
    ) {
      throw new WompiCreditStateConflictError(
        "El valor de liquidacion cambio. Genera un nuevo pago."
      );
    }

    if (
      earlyPayoff &&
      !isCurrentRevisedEarlyPayoffIntent(intent.cuotaNumeros, earlyPayoff)
    ) {
      throw new WompiCreditStateConflictError(
        "El plan o los recaudos cambiaron despues de cotizar la liquidacion. Consulta nuevamente el credito."
      );
    }

    if (!earlyPayoff) {
      const payableNumbers = currentPlan.installments
        .filter((item) => item.saldoPendiente > 0)
        .map((item) => item.numero);
      const maxSelected = cuotas.length ? Math.max(...cuotas) : 0;
      const expectedNumbers = payableNumbers.filter(
        (item) => item <= maxSelected
      );
      const exactSelection =
        cuotas.length > 0 &&
        expectedNumbers.length === cuotas.length &&
        expectedNumbers.every((item, index) => item === cuotas[index]);
      const selectedAmountInCents = Math.round(
        currentPlan.installments
          .filter((item) => cuotas.includes(item.numero))
          .reduce(
            (sum, item) => sum + Math.max(0, Number(item.saldoPendiente || 0)),
            0
          ) * 100
      );

      if (
        !exactSelection ||
        selectedAmountInCents <= 0 ||
        selectedAmountInCents !== intent.amountInCents
      ) {
        throw new WompiCreditStateConflictError(
          "Las cuotas o el saldo cambiaron despues de generar el pago."
        );
      }
    }

    const paymentObservation = earlyPayoff
      ? [
          `Pago ${paymentMethod} automatico ${intent.reference}`,
          buildEarlyPayoffObservation(earlyPayoff),
          `Recaudo digital ${digitalSede.nombre}`,
          `Sede credito ${lockedCredit.sedeId}`,
        ].join(" - ")
      : [
          `Pago ${paymentMethod} automatico ${intent.reference}`,
          `Cuotas ${cuotas.join(", ")}`,
          `Recaudo digital ${digitalSede.nombre}`,
          `Sede credito ${lockedCredit.sedeId}`,
        ].join(" - ");
    const created = await tx.creditoAbono.create({
      data: {
        creditoId: intent.creditoId,
        usuarioId: lockedCredit.usuarioId,
        vendedorId: null,
        sedeId: digitalSede.id,
        valor: intent.amountInCents / 100,
        metodoPago: paymentMethod,
        observacion: paymentObservation,
        fechaEfectivaPagoVerificada: Boolean(effectivePaymentDate),
        ...(effectivePaymentDate ? { fechaAbono: effectivePaymentDate } : {}),
      },
    });

    if (effectivePaymentDate) await enqueuePaymentAppliedReceipt(tx, {paymentId:created.id,creditId:intent.creditoId,source:"WOMPI"});
    const abonos = await tx.creditoAbono.findMany({
      where: {
        creditoId: intent.creditoId,
        estado: {
          not: "ANULADO",
        },
      },
      select: {
        valor: true,
        fechaAbono: true,
      },
      orderBy: {
        fechaAbono: "asc",
      },
    });
    const plan = earlyPayoff
      ? null
      : buildCreditPaymentPlan({
          planCapitalVigente: lockedCredit.planCapitalVigente,
          montoCredito: Number(lockedCredit.montoCredito || 0),
          valorCuota: Number(lockedCredit.valorCuota || 0),
          plazoMeses: Number(lockedCredit.plazoMeses || 1),
          frecuenciaPago: lockedCredit.frecuenciaPago,
          fechaPrimerPago:
            lockedCredit.fechaPrimerPago || lockedCredit.fechaProximoPago,
          abonos: abonos.map((item) => ({
            valor: Number(item.valor || 0),
            fechaAbono: item.fechaAbono,
          })),
        });
    const paymentCompletesCredit = Boolean(
      earlyPayoff || (plan && plan.saldoPendiente <= 0)
    );
    const payoffIssuedAt = paymentCompletesCredit
      ? lockedCredit.pazYSalvoEmitidoAt || new Date()
      : null;
    const nextPaymentDate = paymentCompletesCredit
      ? null
      : resolveNextPaymentDateAfterPayment({
          afterPayment: plan?.nextInstallment || null,
          beforePayment: currentPlan.nextInstallment,
          currentNextPaymentDate: lockedCredit.fechaProximoPago,
        });

    await tx.credito.update({
      where: { id: intent.creditoId },
      data: earlyPayoff
        ? {
            bloqueoMora: false,
            bloqueoMoraAt: null,
            estado: resolveCreditState({
              pazYSalvoEmitidoAt: payoffIssuedAt,
            }),
            fechaProximoPago: null,
            montoCredito: earlyPayoff.montoCreditoLiquidado,
            observacionAdmin: [
              lockedCredit.observacionAdmin,
              `Liquidacion anticipada Wompi ${intent.reference}. Condonado intereses/fianza ${earlyPayoff.interesFianzaCondonado}.`,
            ]
              .filter(Boolean)
              .join("\n"),
            pazYSalvoEmitidoAt: payoffIssuedAt,
            valorFianza: earlyPayoff.valorFianzaReconocida,
            valorInteres: earlyPayoff.valorInteresReconocido,
            ...(readMassCreditComponents(lockedCredit.contratoSnapshot, lockedCredit) ? {
              contratoSnapshot: updateMassCreditComponentsForPayoff(lockedCredit.contratoSnapshot, {
                montoCredito: earlyPayoff.montoCreditoLiquidado,
                valorFianza: earlyPayoff.valorFianzaReconocida,
                valorInteres: earlyPayoff.valorInteresReconocido,
                valorSeguro: earlyPayoff.valorSeguroReconocido ?? 0,
              }) as Prisma.InputJsonValue,
            } : {}),
          }
        : paymentCompletesCredit
          ? {
              bloqueoMora: false,
              bloqueoMoraAt: null,
              estado: resolveCreditState({
                pazYSalvoEmitidoAt: payoffIssuedAt,
              }),
              fechaProximoPago: null,
              observacionAdmin: appendObservation(
                lockedCredit.observacionAdmin,
                `Pago total Wompi ${intent.reference}. Paz y salvo emitido.`
              ),
              pazYSalvoEmitidoAt: payoffIssuedAt,
            }
          : {
              fechaProximoPago: nextPaymentDate,
            },
    });

    await tx.cajaMovimiento.create({
      data: {
        tipo: "INGRESO",
        concepto: DIGITAL_COLLECTION_CAJA_CONCEPT,
        valor: intent.amountInCents / 100,
        descripcion: creditCajaDescription({
          id: created.id,
          creditoFolio: lockedCredit.folio,
          clienteNombre: lockedCredit.clienteNombre,
          metodoPago: paymentMethod,
          observacion: `Referencia Wompi ${intent.reference} | Sede credito ${lockedCredit.sedeId}`,
        }),
        sedeId: digitalSede.id,
      },
    });

    await tx.$queryRaw<Array<{ id: number }>>`
      SELECT "id"
      FROM "WompiPaymentIntent"
      WHERE "id" = ${intent.id}
      FOR UPDATE
    `;
    const currentIntentState = await tx.wompiPaymentIntent.findUnique({
      where: { id: intent.id },
      select: {
        payload: true,
        status: true,
        transactionId: true,
      },
    });
    const duplicateReviewPending = Boolean(
      currentIntentState?.status === WOMPI_DUPLICATE_REVIEW_STATUS ||
        hasDuplicateTransactionReview(currentIntentState?.payload)
    );

    await tx.wompiPaymentIntent.update({
      where: { id: intent.id },
      data: {
        status: duplicateReviewPending
          ? WOMPI_DUPLICATE_REVIEW_STATUS
          : "APPROVED",
        transactionId:
          currentIntentState?.transactionId || transaction.id || null,
        paymentMethodType: transaction.payment_method_type || null,
        processedAbonoId: created.id,
        payload: duplicateReviewPending
          ? (currentIntentState?.payload as Prisma.InputJsonValue)
          : (payload as Prisma.InputJsonValue),
        processedAt: new Date(),
      },
    });

    const shouldUnlock = Boolean(earlyPayoff) || plan?.estadoPago !== "MORA";
    const unlockCommand = shouldUnlock
      ? await enqueueDeviceUnlockCommand({
          client: tx,
          commandKey: `WOMPI:${intent.id}:${created.id}`,
          creditoId: intent.creditoId,
          contratoSnapshot: lockedCredit.contratoSnapshot,
          equipoMarca: lockedCredit.equipoMarca,
          deviceUid: lockedCredit.deviceUid,
          source: "WOMPI",
          sourceReference: intent.reference,
        })
      : null;

    return {
      abono: created,
      unlockCommandId: unlockCommand?.id || null,
    };
  });

  let transactionResult: Awaited<typeof transactionPromise>;

  try {
    transactionResult = await transactionPromise;
  } catch (error) {
    if (!(error instanceof WompiCreditStateConflictError)) {
      throw error;
    }

    const conflictStatus = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw<Array<{ id: number }>>`
        SELECT "id"
        FROM "WompiPaymentIntent"
        WHERE "id" = ${intent.id}
        FOR UPDATE
      `;
      const current = await tx.wompiPaymentIntent.findUnique({
        where: { id: intent.id },
        select: {
          payload: true,
          status: true,
          transactionId: true,
        },
      });
      const duplicateReview = Boolean(
        current?.status === WOMPI_DUPLICATE_REVIEW_STATUS ||
          hasDuplicateTransactionReview(current?.payload)
      );
      const status = duplicateReview
        ? WOMPI_DUPLICATE_REVIEW_STATUS
        : "APPROVED_REVIEW_REQUIRED";

      await tx.wompiPaymentIntent.update({
        where: { id: intent.id },
        data: {
          status,
          transactionId:
            current?.transactionId || transaction.id || intent.transactionId,
          paymentMethodType:
            transaction.payment_method_type || intent.paymentMethodType,
          payload: duplicateReview
            ? (current?.payload as Prisma.InputJsonValue)
            : (payload as Prisma.InputJsonValue),
        },
      });

      return status;
    });

    return {
      applied: false,
      intentId: intent.id,
      reason: error.message,
      status: conflictStatus,
    };
  }

  // A webhook can acknowledge the committed payment while the durable queue
  // handles Trustonic. Other entry points retain their immediate attempt.
  if (transactionResult.unlockCommandId && !options.deferUnlock) {
    try {
      const result = await processDeviceUnlockCommand(
        transactionResult.unlockCommandId
      );

      if (result.status === "RETRY") {
        console.warn("[wompi-unlock] Pago aplicado con desbloqueo pendiente de confirmación.");
      }
    } catch {
      console.error("[wompi-unlock] Pago aplicado con orden persistida para reintento.");
    }
  }

  return {
    abonoId: transactionResult.abono.id,
    applied: true,
    intentId: intent.id,
    status: "APPROVED",
  };
}
