import type { Prisma } from "@/app/generated/prisma/client";
import prisma from "@/lib/prisma";
import { ensureCreditAbonoAuditColumns } from "@/lib/credit-abono-audit";
import { sanitizeText } from "@/lib/credit-factory";
import {
  fetchWompiTransaction,
  fetchWompiTransactionsByReference,
} from "@/lib/wompi";
import {
  processApprovedWompiPayment,
  repairProcessedWompiEarlyPayoffIntent,
  repairRecentProcessedWompiEarlyPayoffs,
  repairProcessedWompiEffectivePaymentDate,
  type WompiPaymentEventPayload,
  type WompiPaymentProcessingResult,
  type WompiPaymentTransaction,
} from "@/lib/wompi-payment-processing";

type WompiIntentSnapshot = {
  id: number;
  processedAbonoId: number | null;
  reference: string;
  paymentMethodType?: string | null;
  status: string;
  transactionId: string | null;
};

export type WompiReconciliationResult = WompiPaymentProcessingResult & {
  reference: string;
  transactionId?: string | null;
};

function normalizeStatus(value: unknown) {
  return sanitizeText(value).toUpperCase();
}

function buildStatusPayload(transaction: WompiPaymentTransaction) {
  return {
    data: { transaction },
    event: "transaction.status_check",
    timestamp: Date.now(),
  } satisfies WompiPaymentEventPayload;
}

function selectTransactionByReference(
  transactions: WompiPaymentTransaction[],
  reference: string
) {
  const exactMatches = transactions.filter(
    (transaction) => sanitizeText(transaction.reference) === reference
  );

  return (
    exactMatches.find(
      (transaction) => normalizeStatus(transaction.status) === "APPROVED"
    ) ||
    exactMatches.find((transaction) => sanitizeText(transaction.id)) ||
    null
  );
}

// The cron runs every five minutes. Stop starting work when the budget is
// spent, without abandoning a database transaction already in progress.
const CYCLE_MS = 90_000;
const REPAIR_RESERVE_MS = 10_000;
const READ_TIMEOUT_MS = 5_000;

function readSignal(deadlineAt?: number, timeout = READ_TIMEOUT_MS) {
  const remaining = deadlineAt === undefined ? timeout : deadlineAt - Date.now();
  if (remaining <= 0) throw new Error("Se agotó el tiempo de conciliación.");
  return AbortSignal.timeout(Math.min(timeout, remaining));
}

export async function reconcileWompiIntent(
  intent: WompiIntentSnapshot,
  options: { auditProcessedReference?: boolean; deadlineAt?: number } = {}
): Promise<WompiReconciliationResult> {
  if (intent.processedAbonoId) {
    const repair = await repairProcessedWompiEarlyPayoffIntent(intent.id, { deferUnlock: true });

    if (!options.auditProcessedReference) {
      return {
        abonoId: intent.processedAbonoId,
        alreadyProcessed: true,
        applied: false,
        intentId: intent.id,
        reference: intent.reference,
        repairedEarlyPayoff: ["FINALIZED", "REPAIRED"].includes(
          repair.action
        ),
        status: intent.status,
        transactionId: intent.transactionId,
      };
    }

    const transactions = await fetchWompiTransactionsByReference(intent.reference, {
      signal: readSignal(options.deadlineAt),
    });
    const approvedTransactions = transactions.filter(
      (transaction) =>
        sanitizeText(transaction.reference) === intent.reference &&
        normalizeStatus(transaction.status) === "APPROVED" &&
        sanitizeText(transaction.id)
    );
    const storedTransactionId = sanitizeText(intent.transactionId);
    const duplicateTransactions = storedTransactionId
      ? approvedTransactions.filter(
          (transaction) =>
            sanitizeText(transaction.id) !== storedTransactionId
        )
      : approvedTransactions.slice(1);
    let duplicateResult: WompiPaymentProcessingResult | null = null;

    if (!storedTransactionId && approvedTransactions.length >= 1) {
      await prisma.wompiPaymentIntent.updateMany({
        where: {
          id: intent.id,
          status: intent.status,
          processedAbonoId: intent.processedAbonoId,
          transactionId: null,
        },
        data: {
          transactionId: sanitizeText(approvedTransactions[0].id) || null,
        },
      });
    }

    for (const duplicate of duplicateTransactions) {
      duplicateResult = await processApprovedWompiPayment(
        duplicate,
        buildStatusPayload(duplicate),
        { deferUnlock: true }
      );
    }

    return {
      abonoId: intent.processedAbonoId,
      alreadyProcessed: true,
      applied: false,
      intentId: intent.id,
      reference: intent.reference,
      repairedEarlyPayoff: ["FINALIZED", "REPAIRED"].includes(repair.action),
      reason: duplicateResult?.reason,
      status: duplicateResult?.status || intent.status,
      transactionId: intent.transactionId,
    };
  }

  const failedAttempt = ["DECLINED", "ERROR", "VOIDED"].includes(intent.status);
  const signal = readSignal(options.deadlineAt);
  const transaction = intent.transactionId && !failedAttempt
    ? await fetchWompiTransaction(intent.transactionId, { signal })
    : selectTransactionByReference(
        await fetchWompiTransactionsByReference(intent.reference, { signal }),
        intent.reference
      );

  if (!transaction) {
    return {
      applied: false,
      intentId: intent.id,
      reason: "NO_WOMPI_TRANSACTION",
      reference: intent.reference,
      status: intent.status,
      transactionId: null,
    };
  }

  const transactionReference = sanitizeText(transaction.reference);

  if (transactionReference !== intent.reference) {
    return {
      applied: false,
      intentId: intent.id,
      reason: "REFERENCE_MISMATCH",
      reference: intent.reference,
      status: "REFERENCE_MISMATCH",
      transactionId: intent.transactionId || sanitizeText(transaction.id) || null,
    };
  }

  const transactionStatus = normalizeStatus(transaction.status) || intent.status;

  if (transactionStatus === "APPROVED") {
    const result = await processApprovedWompiPayment(
      transaction,
      buildStatusPayload(transaction),
      { deferUnlock: true }
    );

    return {
      ...result,
      reference: intent.reference,
      transactionId: result.applied ? transaction.id : intent.transactionId,
    };
  }

  if (failedAttempt) {
    return {
      applied: false, intentId: intent.id, reference: intent.reference,
      status: intent.status, transactionId: intent.transactionId,
    };
  }

  // A webhook may have committed while the provider lookup was in flight.
  const saved = await prisma.wompiPaymentIntent.updateMany({
    where: {
      id: intent.id,
      processedAbonoId: null,
      transactionId: intent.transactionId,
      status: {
        equals: intent.status,
        notIn: [
          "PROCESSING_APPROVED", "APPROVED", "APPROVED_REVIEW_REQUIRED",
          "APPROVED_DUPLICATE_REVIEW_REQUIRED", "AMOUNT_MISMATCH",
        ],
      },
    },
    data: {
      status: transactionStatus || "UPDATED",
      transactionId: transaction.id || intent.transactionId,
      // A pending response can omit the method. Keep the direct-payment
      // identity so a retry cannot start a second charge for the same debt.
      paymentMethodType: sanitizeText(transaction.payment_method_type) ||
        intent.paymentMethodType || (intent.status === "CREATING_NEQUI" ? "NEQUI" : undefined),
      payload: buildStatusPayload(transaction) as Prisma.InputJsonValue,
    },
  });

  if (!saved.count) {
    const current = await prisma.wompiPaymentIntent.findUnique({
      where: { id: intent.id },
      select: { processedAbonoId: true, status: true, transactionId: true },
    });
    return {
      applied: false,
      alreadyProcessed: Boolean(current?.processedAbonoId),
      abonoId: current?.processedAbonoId,
      intentId: intent.id,
      reference: intent.reference,
      status: current?.status || "NOT_FOUND",
      transactionId: current?.transactionId,
    };
  }

  return {
    applied: false,
    intentId: intent.id,
    reference: intent.reference,
    status: transactionStatus || "UPDATED",
    transactionId: intent.transactionId || sanitizeText(transaction.id) || null,
  };
}

export async function reconcileWompiIntentForClient(options: {
  documento: string;
  reference: string;
}) {
  const intent = await prisma.wompiPaymentIntent.findFirst({
    where: {
      customerDocument: options.documento,
      reference: options.reference,
    },
    select: {
      id: true,
      processedAbonoId: true,
      reference: true,
      paymentMethodType: true,
      status: true,
      transactionId: true,
    },
  });

  if (!intent) {
    return null;
  }

  return reconcileWompiIntent(intent);
}

export async function reconcilePendingWompiPayments(limit = 25) {
  const safeLimit = Math.min(Math.max(Math.trunc(limit) || 25, 1), 50);
  const deadlineAt = Date.now() + CYCLE_MS;
  const readDeadline = deadlineAt - REPAIR_RESERVE_MS;
  const effectiveDates = await reconcileUnverifiedWompiPaymentDates(Math.min(safeLimit, 5), readDeadline);
  const checkoutFallbackCutoff = new Date(Date.now() - 14 * 86_400_000);
  const processedAuditCutoff = new Date(Date.now() - 90 * 86_400_000);
  // updatedAt is also the payment processor's five-minute lease. An active
  // claim must not be rotated, or a crashed payment could stay leased forever.
  const staleClaimCutoff = new Date(Date.now() - 5 * 60_000);
  const select = {
    id: true, processedAbonoId: true, reference: true, status: true, transactionId: true,
    paymentMethodType: true, createdAt: true, updatedAt: true,
  } as const;
  const orderBy: Prisma.WompiPaymentIntentOrderByWithRelationInput[] = [
    { updatedAt: "asc" }, { id: "asc" },
  ];
  const [pendingIntents, processedIntents, recentFailures] = await Promise.all([
    prisma.wompiPaymentIntent.findMany({
      where: {
        processedAbonoId: null,
        OR: [
          { transactionId: { not: null } },
          { createdAt: { gte: checkoutFallbackCutoff } },
          // Never age a possibly dispatched Nequi payment out of recovery.
          { status: "CREATING_NEQUI" },
          { status: "PENDING", paymentMethodType: "NEQUI" },
        ],
        NOT: { status: "PROCESSING_APPROVED", updatedAt: { gte: staleClaimCutoff } },
        status: {
          notIn: ["AMOUNT_MISMATCH", "DECLINED", "ERROR", "VOIDED", "APPROVED_DUPLICATE_REVIEW_REQUIRED", "APPROVED_REVIEW_REQUIRED"],
        },
      },
      select, orderBy, take: safeLimit,
    }),
    prisma.wompiPaymentIntent.findMany({
      where: {
        createdAt: { gte: processedAuditCutoff },
        processedAbonoId: { not: null },
        status: { in: ["APPROVED", "APPROVED_DUPLICATE_REVIEW_REQUIRED"] },
      },
      select, orderBy, take: safeLimit,
    }),
    prisma.wompiPaymentIntent.findMany({
      where: {
        processedAbonoId: null,
        status: { in: ["DECLINED", "ERROR", "VOIDED"] },
        createdAt: { gte: new Date(Date.now() - 86_400_000) },
      },
      select, orderBy, take: Math.min(safeLimit, 5),
    }),
  ]);

  // Give each queue a turn even when a few slow lookups exhaust the cycle.
  const dateChecked = new Set(effectiveDates.checkedIntentIds);
  const audits = processedIntents.filter(intent => !dateChecked.has(intent.id));
  const intents: typeof pendingIntents = [];
  for (let index = 0; index < safeLimit; index++) {
    for (const group of [pendingIntents, recentFailures, audits]) {
      if (group[index]) intents.push(group[index]);
    }
  }

  const results: WompiReconciliationResult[] = [];
  const errors: Array<{ error: string; reference: string }> = [];
  const manualReviewIntentIds: number[] = [];
  let checked = 0;
  for (const intent of intents) {
    if (Date.now() >= readDeadline) break;
    checked++;
    let result: WompiReconciliationResult | undefined;
    try {
      result = await reconcileWompiIntent(intent, {
        auditProcessedReference: Boolean(intent.processedAbonoId),
        deadlineAt: readDeadline,
      });
      results.push(result);
    } catch {
      console.error("[wompi] Falló la conciliación de una intención.");
      errors.push({ error: "No se pudo verificar la transacción.", reference: intent.reference });
    }

    // Rotate empty lookups and provider failures too. Match the exact snapshot
    // to leave a concurrent payment, fresh processing lease or webhook alone.
    try {
      await prisma.wompiPaymentIntent.updateMany({
        where: {
          id: intent.id, status: intent.status, processedAbonoId: intent.processedAbonoId,
          transactionId: intent.transactionId, updatedAt: intent.updatedAt,
        },
        data: { updatedAt: new Date() },
      });
    } catch {
      console.error("[wompi] Falló la rotación de una intención.");
      if (result) errors.push({ error: "No se pudo registrar la revisión.", reference: intent.reference });
    }

    // Leave the active status intact for checkout reuse and webhook recovery.
    // IDs stay in the authenticated report. The cron logs counts only.
    if (intent.createdAt < checkoutFallbackCutoff &&
        (intent.status === "CREATING_NEQUI" ||
          (intent.status === "PENDING" && intent.paymentMethodType === "NEQUI")) &&
        !result?.applied && !result?.alreadyProcessed &&
        !["DECLINED", "ERROR", "VOIDED"].includes(result?.status ?? "")) {
      manualReviewIntentIds.push(intent.id);
    }
  }

  const payoffRepairs = await repairRecentProcessedWompiEarlyPayoffs(200, { deferUnlock: true, deadlineAt });
  const applied = results.filter(item => item.applied).length;
  const deferred = intents.length - checked;
  return {
    applied, checked, errors, payoffRepairs, manualReviewIntentIds,
    summary: {
      applied, checked, errors: errors.length, deferred,
      manualReview: manualReviewIntentIds.length,
      budgetExhausted: deferred > 0 || Date.now() >= deadlineAt,
    },
    effectiveDates: { checked: effectiveDates.checked, verified: effectiveDates.verified, unresolved: effectiveDates.unresolved },
    results,
  };
}

/** Recover only missing payment dates. Reuses the existing cron but performs no
 * payment, cash, plan, or device operation. Oldest check first avoids starvation.
 */
export async function reconcileUnverifiedWompiPaymentDates(limit = 5, deadlineAt?: number) {
  const safeLimit = Math.min(Math.max(Math.trunc(limit) || 5, 1), 5);
  await ensureCreditAbonoAuditColumns();
  const intents = await prisma.$queryRawUnsafe<WompiIntentSnapshot[]>(`SELECT intent.id,intent."processedAbonoId",intent.reference,intent.status,intent."transactionId"
    FROM "WompiPaymentIntent" intent JOIN "CreditoAbono" payment ON payment.id=intent."processedAbonoId"
    WHERE payment."fechaEfectivaPagoVerificada"=FALSE AND upper(trim(payment.estado))='ACTIVO' AND payment."anuladoAt" IS NULL
      AND intent.status IN ('APPROVED','APPROVED_DUPLICATE_REVIEW_REQUIRED')
    ORDER BY intent."updatedAt",intent.id LIMIT $1`, safeLimit);
  const report = { checked: 0, verified: 0, unresolved: 0, checkedIntentIds: [] as number[] };
  for (const intent of intents) {
    if (deadlineAt !== undefined && Date.now() >= deadlineAt) break;
    report.checked++;
    report.checkedIntentIds.push(intent.id);
    try {
      const signal = readSignal(deadlineAt, 4000);
      let transaction: WompiPaymentTransaction | null;
      if (intent.transactionId) transaction = await fetchWompiTransaction(intent.transactionId, { signal });
      else {
        const candidates = (await fetchWompiTransactionsByReference(intent.reference, { signal }))
          .filter(item => item.reference === intent.reference && item.status === "APPROVED");
        transaction = candidates.length === 1 ? candidates[0] : null;
      }
      if (transaction && await repairProcessedWompiEffectivePaymentDate(intent.id, transaction)) report.verified++;
      else report.unresolved++;
    } catch {
      report.unresolved++;
    } finally {
      await prisma.wompiPaymentIntent.update({ where: { id: intent.id }, data: { updatedAt: new Date() } });
    }
  }
  return report;
}
