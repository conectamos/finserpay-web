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

export async function reconcileWompiIntent(
  intent: WompiIntentSnapshot,
  options: { auditProcessedReference?: boolean } = {}
): Promise<WompiReconciliationResult> {
  if (intent.processedAbonoId) {
    const repair = await repairProcessedWompiEarlyPayoffIntent(intent.id);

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

    const transactions = await fetchWompiTransactionsByReference(
      intent.reference
    );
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
        buildStatusPayload(duplicate)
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
  const transaction = intent.transactionId && !failedAttempt
    ? ((await fetchWompiTransaction(intent.transactionId)) as WompiPaymentTransaction)
    : selectTransactionByReference(
        await fetchWompiTransactionsByReference(intent.reference, { signal: AbortSignal.timeout(5000) }),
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
      buildStatusPayload(transaction)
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
      paymentMethodType: transaction.payment_method_type || null,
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
  const effectiveDates = await reconcileUnverifiedWompiPaymentDates(Math.min(safeLimit, 5));
  const payoffRepairs = await repairRecentProcessedWompiEarlyPayoffs(200);
  const checkoutFallbackCutoff = new Date(Date.now() - 1000 * 60 * 60 * 24 * 14);
  const processedAuditCutoff = new Date(
    Date.now() - 1000 * 60 * 60 * 24 * 90
  );
  const [pendingIntents, processedIntents, recentFailures] = await Promise.all([
    prisma.wompiPaymentIntent.findMany({
      where: {
        processedAbonoId: null,
        OR: [
          {
            transactionId: {
              not: null,
            },
          },
          {
            createdAt: {
              gte: checkoutFallbackCutoff,
            },
            transactionId: null,
          },
        ],
        status: {
          notIn: ["AMOUNT_MISMATCH", "DECLINED", "ERROR", "VOIDED", "APPROVED_DUPLICATE_REVIEW_REQUIRED", "APPROVED_REVIEW_REQUIRED"],
        },
      },
      select: {
        id: true,
        processedAbonoId: true,
        reference: true,
        status: true,
        transactionId: true,
      },
      orderBy: {
        createdAt: "desc",
      },
      take: safeLimit,
    }),
    prisma.wompiPaymentIntent.findMany({
      where: {
        createdAt: { gte: processedAuditCutoff },
        processedAbonoId: { not: null },
        status: {
          in: ["APPROVED", "APPROVED_DUPLICATE_REVIEW_REQUIRED"],
        },
      },
      select: {
        id: true,
        processedAbonoId: true,
        reference: true,
        status: true,
        transactionId: true,
      },
      orderBy: {
        createdAt: "desc",
      },
      take: safeLimit,
    }),
    // Keep this bounded and separate from pending attempts. Rotate unchanged
    // failures so that one busy interval cannot monopolize the retry checks.
    prisma.wompiPaymentIntent.findMany({
      where: {
        processedAbonoId: null,
        status: { in: ["DECLINED", "ERROR", "VOIDED"] },
        createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
      },
      select: { id: true, processedAbonoId: true, reference: true, status: true, transactionId: true },
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
      take: Math.min(safeLimit, 5),
    }),
  ]);
  const dateChecked = new Set(effectiveDates.checkedIntentIds);
  const intents = [...pendingIntents, ...recentFailures, ...processedIntents.filter(intent => !dateChecked.has(intent.id))];

  const results: WompiReconciliationResult[] = [];
  const errors: Array<{ error: string; reference: string }> = [];

  for (const intent of intents) {
    try {
      results.push(
        await reconcileWompiIntent(intent, {
          auditProcessedReference: Boolean(intent.processedAbonoId),
        })
      );
    } catch (error) {
      console.error("[wompi] Falló la conciliación de una intención.");
      errors.push({
        error: error instanceof Error ? error.message : "Error desconocido",
        reference: intent.reference,
      });
    } finally {
      if (recentFailures.includes(intent)) {
        await prisma.wompiPaymentIntent.updateMany({
          where: { id: intent.id, status: intent.status, processedAbonoId: null, transactionId: intent.transactionId },
          data: { updatedAt: new Date() },
        });
      }
    }
  }

  return {
    applied: results.filter((item) => item.applied).length,
    checked: intents.length,
    errors,
    payoffRepairs,
    effectiveDates: { checked: effectiveDates.checked, verified: effectiveDates.verified, unresolved: effectiveDates.unresolved },
    results,
  };
}

/** Recover only missing payment dates. Reuses the existing cron but performs no
 * payment, cash, plan, or device operation. Oldest check first avoids starvation.
 */
export async function reconcileUnverifiedWompiPaymentDates(limit = 5) {
  const safeLimit = Math.min(Math.max(Math.trunc(limit) || 5, 1), 5);
  await ensureCreditAbonoAuditColumns();
  const intents = await prisma.$queryRawUnsafe<WompiIntentSnapshot[]>(`SELECT intent.id,intent."processedAbonoId",intent.reference,intent.status,intent."transactionId"
    FROM "WompiPaymentIntent" intent JOIN "CreditoAbono" payment ON payment.id=intent."processedAbonoId"
    WHERE payment."fechaEfectivaPagoVerificada"=FALSE AND upper(trim(payment.estado))='ACTIVO' AND payment."anuladoAt" IS NULL
      AND intent.status IN ('APPROVED','APPROVED_DUPLICATE_REVIEW_REQUIRED')
    ORDER BY intent."updatedAt",intent.id LIMIT $1`, safeLimit);
  const report = { checked: intents.length, verified: 0, unresolved: 0, checkedIntentIds: intents.map(intent => intent.id) };
  for (const intent of intents) {
    try {
      const signal = AbortSignal.timeout(4000);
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
