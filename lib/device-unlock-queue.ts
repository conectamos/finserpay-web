import type { Prisma } from "@/app/generated/prisma/client";
import { resolveAllyPaymentPlatform } from "@/lib/ally-payments-core";
import { buildCreditPaymentPlan } from "@/lib/credit-payment-plan";
import { resolveCreditState } from "@/lib/credit-factory";
import {
  extractEqualityDeviceSnapshot,
  getDeviceQueryIssue,
  getEqualityDeviceMeta,
  hasPendingRemoteTransition,
  isConfirmedLockedSnapshot,
  isConfirmedUnlockedSnapshot,
  normalizeRemoteState,
} from "@/lib/equality-device-meta";
import {
  isEqualityApiError,
  isEqualityConfigured,
  normalizeEqualityDeviceUid,
  queryEqualityDevices,
  unlockEqualityDevice,
} from "@/lib/equality-zero-touch";
import { ensureCreditAbonoAuditColumns } from "@/lib/credit-abono-audit";
import { isMassImportedCredit } from "@/lib/credit-import-flags";
import prisma from "@/lib/prisma";

type RawSqlClient = Pick<
  Prisma.TransactionClient,
  "$executeRaw" | "$queryRaw"
>;

type UnlockCommandRow = {
  attempts: number;
  commandKey: string;
  creditoId: number;
  deviceUid: string;
  id: number;
  source: string;
  sourceReference: string | null;
  status: string;
};

export type DeviceUnlockProcessResult = {
  commandId: number;
  confirmed: boolean;
  reason?: string;
  status: "BUSY" | "CANCELLED" | "CONFIRMED" | "RETRY" | "REVIEW_REQUIRED";
};

let ensureTablePromise: Promise<void> | null = null;

export function ensureDeviceUnlockCommandTable() {
  if (!ensureTablePromise) {
    ensureTablePromise = (async () => {
      await prisma.$executeRaw`
        CREATE TABLE IF NOT EXISTS "DeviceUnlockCommand" (
          "id" SERIAL PRIMARY KEY,
          "commandKey" TEXT NOT NULL UNIQUE,
          "creditoId" INTEGER NOT NULL REFERENCES "Credito"("id") ON DELETE CASCADE,
          "deviceUid" TEXT NOT NULL,
          "source" TEXT NOT NULL,
          "sourceReference" TEXT,
          "status" TEXT NOT NULL DEFAULT 'PENDING',
          "attempts" INTEGER NOT NULL DEFAULT 0,
          "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "lastAttemptAt" TIMESTAMP(3),
          "confirmedAt" TIMESTAMP(3),
          "lastError" TEXT,
          "remotePayload" JSONB,
          "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
          "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `;
      await prisma.$executeRaw`
        CREATE INDEX IF NOT EXISTS "DeviceUnlockCommand_status_nextAttemptAt_idx"
        ON "DeviceUnlockCommand" ("status", "nextAttemptAt")
      `;
      await prisma.$executeRaw`
        CREATE INDEX IF NOT EXISTS "DeviceUnlockCommand_creditoId_idx"
        ON "DeviceUnlockCommand" ("creditoId")
      `;
    })().catch((error) => {
      ensureTablePromise = null;
      throw error;
    });
  }

  return ensureTablePromise;
}

export async function enqueueDeviceUnlockCommand(options: {
  client?: RawSqlClient;
  commandKey: string;
  creditoId: number;
  contratoSnapshot: unknown;
  equipoMarca: string | null;
  deviceUid: string | null | undefined;
  source: string;
  sourceReference?: string | null;
}) {
  if (resolveAllyPaymentPlatform(options.contratoSnapshot, options.equipoMarca) === "IPHONE") {
    return null;
  }
  // Never bind a payment to a future replacement device.
  if (!normalizeEqualityDeviceUid(options.deviceUid)) return null;
  const client = options.client || prisma;
  const rows = await client.$queryRaw<Array<{ id: number; status: string }>>`
    INSERT INTO "DeviceUnlockCommand" AS command (
      "commandKey",
      "creditoId",
      "deviceUid",
      "source",
      "sourceReference",
      "status",
      "nextAttemptAt",
      "createdAt",
      "updatedAt"
    ) VALUES (
      ${options.commandKey},
      ${options.creditoId},
      ${String(options.deviceUid || "").trim()},
      ${options.source},
      ${options.sourceReference || null},
      'PENDING',
      CURRENT_TIMESTAMP,
      CURRENT_TIMESTAMP,
      CURRENT_TIMESTAMP
    )
    ON CONFLICT ("commandKey") DO UPDATE SET
      "deviceUid" = EXCLUDED."deviceUid",
      "source" = EXCLUDED."source",
      "sourceReference" = EXCLUDED."sourceReference",
      "status" = CASE
        WHEN command."status" = 'CONFIRMED' THEN 'CONFIRMED'
        WHEN command."status" = 'PROCESSING'
          AND command."lastAttemptAt" > CURRENT_TIMESTAMP - INTERVAL '5 minutes'
          THEN 'PROCESSING'
        ELSE 'PENDING'
      END,
      "nextAttemptAt" = CASE
        WHEN command."status" = 'CONFIRMED' THEN command."nextAttemptAt"
        ELSE CURRENT_TIMESTAMP
      END,
      "lastError" = CASE
        WHEN command."status" = 'CONFIRMED' THEN command."lastError"
        ELSE NULL
      END,
      "updatedAt" = CURRENT_TIMESTAMP
    WHERE command."source" NOT IN ('WOMPI', 'WOMPI_RECOVERY')
      AND command."status" <> 'REVIEW_REQUIRED'
    RETURNING "id", "status"
  `;

  return rows[0] || null;
}

export { isConfirmedUnlockedSnapshot } from "@/lib/equality-device-meta";

function retryDelayMs(attempts: number) {
  const seconds = [30, 60, 120, 300, 600, 900];
  return seconds[Math.min(Math.max(attempts - 1, 0), seconds.length - 1)] * 1000;
}

function serializeError(error: unknown) {
  if (isEqualityApiError(error)) {
    return error.message;
  }

  return error instanceof Error ? error.message : String(error || "Error desconocido");
}

async function finishUnconfirmedAttempt(
  command: UnlockCommandRow,
  status: "RETRY" | "CANCELLED" | "REVIEW_REQUIRED",
  reason: string,
  message: string,
  remotePayload?: unknown
): Promise<DeviceUnlockProcessResult> {
  const commandId = command.id;
  const nextAttemptAt = status === "RETRY"
    ? new Date(Date.now() + retryDelayMs(command.attempts))
    : null;
  const remoteJson = remotePayload ? JSON.stringify(remotePayload) : null;

  const rows = await prisma.$queryRaw<Array<{ id: number }>>`
    UPDATE "DeviceUnlockCommand"
    SET "status" = ${status},
        "nextAttemptAt" = COALESCE(${nextAttemptAt}::timestamp, "nextAttemptAt"),
        "lastError" = ${message.slice(0, 2000)},
        "remotePayload" = COALESCE(CAST(${remoteJson} AS JSONB), "remotePayload"),
        "updatedAt" = CURRENT_TIMESTAMP
    WHERE "id" = ${commandId} AND "status" = 'PROCESSING' AND "attempts" = ${command.attempts}
    RETURNING "id"
  `;
  if (!rows.length) return { commandId, confirmed: false, status: "BUSY" };
  return { commandId, confirmed: false, reason, status };
}

// Count persisted attempts, including those before a worker restart. Only
// a verified state on the current device can trigger manual review.
const INACTIVE_ATTEMPT_LIMIT = 3;

function handleUnavailableDevice(
  command: UnlockCommandRow,
  stateInfo: string | null | undefined,
  payload: unknown
) {
  const state = normalizeRemoteState(stateInfo);
  if (/^(?:device )?released$/.test(state)) {
    return finishUnconfirmedAttempt(
      command, "REVIEW_REQUIRED", "DEVICE_RELEASED",
      "Equipo liberado en Trustonic. Verificar la autorización de la liberación.", payload
    );
  }
  if (!/^(?:device )?(?:idle|inactive)$/.test(state)) return null;

  const review = command.attempts >= INACTIVE_ATTEMPT_LIMIT;
  return finishUnconfirmedAttempt(
    command, review ? "REVIEW_REQUIRED" : "RETRY", "DEVICE_INACTIVE",
    review
      ? "Equipo inactivo en Trustonic. Revisar la activación y la última conexión."
      : "Equipo inactivo. Se volverá a comprobar la activación.",
    payload
  );
}

// A slow response from an expired claim must not override a newer review.
async function lockCurrentAttempt(tx: RawSqlClient, command: UnlockCommandRow) {
  const rows = await tx.$queryRaw<Array<{ id: number }>>`
    SELECT c."id" FROM "Credito" c
    JOIN "DeviceUnlockCommand" d ON d."creditoId" = c."id"
    WHERE c."id" = ${command.creditoId} AND d."id" = ${command.id}
      AND d."status" = 'PROCESSING' AND d."attempts" = ${command.attempts}
    FOR UPDATE OF c, d
  `;
  if (!rows.length) throw new Error("El intento de desbloqueo ya no está vigente.");
}

async function claimCommand(commandId: number) {
  const rows = await prisma.$queryRaw<UnlockCommandRow[]>`
    WITH candidate AS (
      SELECT "id"
      FROM "DeviceUnlockCommand" AS candidate_order
      WHERE "id" = ${commandId}
        AND NOT EXISTS (
          SELECT 1 FROM "DeviceUnlockCommand" AS other
          WHERE other."id" <> candidate_order."id"
            AND (other."creditoId" = candidate_order."creditoId"
              OR other."deviceUid" = candidate_order."deviceUid")
            AND (
              (other."status" = 'PROCESSING'
                AND other."lastAttemptAt" > CURRENT_TIMESTAMP - INTERVAL '5 minutes')
              OR (other."id" < candidate_order."id" AND (
                (other."status" IN ('PENDING','RETRY') AND other."nextAttemptAt" <= CURRENT_TIMESTAMP)
                OR (other."status" = 'PROCESSING'
                  AND other."lastAttemptAt" <= CURRENT_TIMESTAMP - INTERVAL '5 minutes')
              ))
            )
        )
        AND (
          (
            "status" IN ('PENDING', 'RETRY')
            AND "nextAttemptAt" <= CURRENT_TIMESTAMP
          )
          OR (
            "status" = 'PROCESSING'
            AND "lastAttemptAt" <= CURRENT_TIMESTAMP - INTERVAL '5 minutes'
          )
        )
      FOR UPDATE SKIP LOCKED
    )
    UPDATE "DeviceUnlockCommand" AS command
    SET
      "status" = 'PROCESSING',
      "attempts" = command."attempts" + 1,
      "lastAttemptAt" = CURRENT_TIMESTAMP,
      "updatedAt" = CURRENT_TIMESTAMP
    FROM candidate
    WHERE command."id" = candidate."id"
    RETURNING
      command."id",
      command."commandKey",
      command."creditoId",
      command."deviceUid",
      command."source",
      command."sourceReference",
      command."status",
      command."attempts"
  `;

  return rows[0] || null;
}

// Payment keys carry the originating receipt ID. Checking the remaining
// balance alone cannot distinguish a voided payment before the due date.
async function paymentIsActive(client: RawSqlClient, command: UnlockCommandRow) {
  const parts = /^(WOMPI|MANUAL_PAYMENT|EFECTY):(\d+):(\d+)$/.exec(command.commandKey);
  if (!parts) return false;
  const [, type, owner, receipt] = parts;
  const receiptId = Number(receipt);
  if (type === "WOMPI") {
    const rows = await client.$queryRaw<Array<{ id: number }>>`
      SELECT a."id" FROM "WompiPaymentIntent" i
      JOIN "CreditoAbono" a ON a."id" = i."processedAbonoId" AND a."creditoId" = i."creditoId"
      WHERE i."id" = ${Number(owner)} AND i."creditoId" = ${command.creditoId}
        AND i."status" = 'APPROVED' AND i."currency" = 'COP'
        AND a."id" = ${receiptId} AND a."estado" = 'ACTIVO' AND a."anuladoAt" IS NULL
        AND ROUND(a."valor" * 100) = i."amountInCents"
      FOR SHARE OF a, i
    `;
    return rows.length === 1;
  }
  const rows = await client.$queryRaw<Array<{ id: number }>>`
    SELECT "id" FROM "CreditoAbono" WHERE "id" = ${receiptId}
      AND "creditoId" = ${command.creditoId} AND "estado" = 'ACTIVO' AND "anuladoAt" IS NULL
    FOR SHARE
  `;
  return rows.length === 1;
}

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function appendObservation(current: string | null, next: string) {
  return [current, next].filter(Boolean).join("\n");
}

export async function processDeviceUnlockCommand(
  commandId: number
): Promise<DeviceUnlockProcessResult> {
  await ensureDeviceUnlockCommandTable();
  await ensureCreditAbonoAuditColumns();

  const command = await claimCommand(commandId);

  if (!command) {
    return { commandId, confirmed: false, status: "BUSY" };
  }

  const credit = await prisma.credito.findUnique({
    where: { id: command.creditoId },
    select: {
      id: true,
      deviceUid: true,
      contratoSnapshot: true,
      equipoMarca: true,
      estado: true,
      updatedAt: true,
      planCapitalVigente: true,
      montoCredito: true,
      valorCuota: true,
      plazoMeses: true,
      frecuenciaPago: true,
      fechaPrimerPago: true,
      fechaProximoPago: true,
      deliverableLabel: true,
      deliverableReady: true,
      equalityState: true,
      equalityService: true,
      equalityPayload: true,
      equalityLastCheckAt: true,
      bloqueoRobo: true,
      observacionAdmin: true,
      pazYSalvoEmitidoAt: true,
      abonos: {
        where: { estado: { not: "ANULADO" } },
        select: { valor: true, fechaAbono: true },
        orderBy: { fechaAbono: "asc" },
      },
    },
  });

  if (!credit) {
    return finishUnconfirmedAttempt(
      command, "CANCELLED", "CREDIT_NOT_FOUND",
      "El credito ya no existe."
    );
  }

  if (credit.estado === "ANULADO") {
    return finishUnconfirmedAttempt(
      command, "CANCELLED", "CREDIT_CANCELLED",
      "Crédito anulado."
    );
  }

  if (resolveAllyPaymentPlatform(credit.contratoSnapshot, credit.equipoMarca) === "IPHONE") {
    return finishUnconfirmedAttempt(
      command, "CANCELLED", "IPHONE_NOT_APPLICABLE",
      "Trustonic no aplica a iPhone. Estado del equipo sin verificar."
    );
  }

  if (isMassImportedCredit(credit)) {
    return finishUnconfirmedAttempt(
      command, "CANCELLED", "MASS_IMPORTED_CREDIT",
      "Credito importado sin control remoto."
    );
  }

  if (credit.bloqueoRobo) {
    return finishUnconfirmedAttempt(
      command, "CANCELLED", "ROBBERY_LOCK_ACTIVE",
      "El bloqueo por robo permanece activo."
    );
  }

  const plan = buildCreditPaymentPlan({
    planCapitalVigente: credit.planCapitalVigente,
    montoCredito: Number(credit.montoCredito || 0),
    valorCuota: Number(credit.valorCuota || 0),
    plazoMeses: Number(credit.plazoMeses || 1),
    frecuenciaPago: credit.frecuenciaPago,
    fechaPrimerPago: credit.fechaPrimerPago || credit.fechaProximoPago,
    fechaProximoPago: credit.fechaProximoPago,
    abonos: credit.abonos.map((item) => ({
      valor: Number(item.valor || 0),
      fechaAbono: item.fechaAbono,
    })),
    settled: Boolean(credit.pazYSalvoEmitidoAt),
  });

  if (plan.estadoPago === "MORA") {
    return finishUnconfirmedAttempt(
      command, "CANCELLED", "CREDIT_IN_MORA",
      "El credito volvio a MORA antes de confirmar el desbloqueo."
    );
  }

  const deviceUid = normalizeEqualityDeviceUid(credit.deviceUid);
  const originalUid = normalizeEqualityDeviceUid(command.deviceUid);
  if (!originalUid || (deviceUid && deviceUid !== originalUid)) {
    return finishUnconfirmedAttempt(
      command, "CANCELLED", "DEVICE_CHANGED",
      "El equipo actual no coincide con la orden de desbloqueo."
    );
  }

  if (!deviceUid) {
    return finishUnconfirmedAttempt(
      command, "RETRY", "DEVICE_UID_MISSING",
      "El credito no tiene deviceUid para desbloquear."
    );
  }

  if (!isEqualityConfigured()) {
    return finishUnconfirmedAttempt(
      command, "RETRY", "EQUALITY_NOT_CONFIGURED",
      "Trustonic/Equality no esta configurado."
    );
  }

  // Do not overwrite a new theft flag, a different device or a newer credit
  // decision while waiting for the provider to answer.
  const unchangedCredit = {
    id: credit.id,
    updatedAt: credit.updatedAt,
    deviceUid: credit.deviceUid,
    bloqueoRobo: false,
    estado: { not: "ANULADO" },
  };
  let commandPayload: unknown = null;
  let lastQueryPayload: unknown = null;

  const readDevice = async () => {
    lastQueryPayload = await queryEqualityDevices(deviceUid, { signal: AbortSignal.timeout(10000) });
    const issue = getDeviceQueryIssue(lastQueryPayload, deviceUid);
    if (issue) throw new Error(issue);
    const snapshot = extractEqualityDeviceSnapshot(lastQueryPayload);
    const outcome = await handleUnavailableDevice(command, snapshot?.stateInfo, lastQueryPayload);
    return { snapshot, outcome };
  };

  const cancelInactivePayment = () => finishUnconfirmedAttempt(
    command, "CANCELLED", "PAYMENT_INACTIVE",
    "El abono de origen ya no está activo o requiere revisión."
  );

  try {
    if (!await paymentIsActive(prisma, command)) return cancelInactivePayment();
    const initial = await readDevice();
    if (initial.outcome) return initial.outcome;
    let snapshot = initial.snapshot;
    let confirmedPayload: unknown = isConfirmedUnlockedSnapshot(snapshot)
      ? lastQueryPayload
      : null;

    if (!confirmedPayload && !hasPendingRemoteTransition(snapshot)) {
      if (!isConfirmedLockedSnapshot(snapshot)) {
        throw new Error("No hay un estado de bloqueo verificable en Trustonic.");
      }
      const dispatched = await prisma.$transaction(async tx => {
        // Serialize against mora, payment reversals and device reassignment.
        await lockCurrentAttempt(tx, command);
        if (!await paymentIsActive(tx, command)) return false;
        const eligible = await tx.credito.findFirst({
          where: unchangedCredit,
          select: { id: true },
        });
        if (!eligible) throw new Error("El crédito cambió durante la consulta. Requiere nueva validación.");
        commandPayload = await unlockEqualityDevice(deviceUid, { signal: AbortSignal.timeout(10000) });
        return true;
      }, { maxWait: 5000, timeout: 16000 });
      if (!dispatched) return cancelInactivePayment();
    }

    for (const delayMs of confirmedPayload ? [] : [0, 1500, 3000]) {
      if (delayMs) {
        await wait(delayMs);
      }

      const check = await readDevice();
      if (check.outcome) return check.outcome;
      snapshot = check.snapshot;

      if (!isConfirmedUnlockedSnapshot(snapshot)) {
        continue;
      }

      confirmedPayload = lastQueryPayload;
      break;
    }

    if (confirmedPayload) {
      const deviceMeta = getEqualityDeviceMeta(confirmedPayload);
      const remoteJson = JSON.stringify(confirmedPayload);

      const saved = await prisma.$transaction(async (tx) => {
        await lockCurrentAttempt(tx, command);
        if (!await paymentIsActive(tx, command)) return false;
        await tx.credito.update({
          where: unchangedCredit,
          data: {
            estado: resolveCreditState({
              bloqueoRobo: false,
              bloqueoMora: false,
              deliverable: deviceMeta.deliveryStatus || null,
              pazYSalvoEmitidoAt: credit.pazYSalvoEmitidoAt,
            }),
            deliverableLabel:
              deviceMeta.deliveryStatus?.label || credit.deliverableLabel,
            deliverableReady:
              typeof deviceMeta.deliveryStatus?.ready === "boolean"
                ? deviceMeta.deliveryStatus.ready
                : credit.deliverableReady,
            equalityState: deviceMeta.deviceState || credit.equalityState,
            equalityService:
              deviceMeta.serviceDetails || credit.equalityService,
            equalityPayload: confirmedPayload as Prisma.InputJsonValue,
            equalityLastCheckAt: new Date(),
            bloqueoMora: false,
            bloqueoMoraAt: null,
            observacionAdmin: appendObservation(
              credit.observacionAdmin,
              `DESBLOQUEO CONFIRMADO: ${command.source} ${
                command.sourceReference || command.commandKey
              }.`
            ),
          },
        });

        await tx.$executeRaw`
          UPDATE "DeviceUnlockCommand"
          SET
            "status" = 'CONFIRMED',
            "confirmedAt" = CURRENT_TIMESTAMP,
            "nextAttemptAt" = CURRENT_TIMESTAMP,
            "lastError" = NULL,
            "remotePayload" = CAST(${remoteJson} AS JSONB),
            "updatedAt" = CURRENT_TIMESTAMP
          WHERE "id" = ${command.id}
        `;
        return true;
      });
      if (!saved) return cancelInactivePayment();

      return {
        commandId: command.id,
        confirmed: true,
        status: "CONFIRMED",
      };
    }

    const state = snapshot?.stateInfo || "sin estado remoto";
    const transitions = [
      snapshot?.transitionState,
      ...(snapshot?.transitionQueue || []),
    ]
      .filter(Boolean)
      .join(", ");
    const reason = `Trustonic aun no confirma el desbloqueo. Estado: ${state}${
      transitions ? `; transiciones: ${transitions}` : ""
    }.`;

    return finishUnconfirmedAttempt(command, "RETRY", reason, reason, lastQueryPayload || commandPayload);
  } catch (error) {
    const reason = `Fallo el desbloqueo o su confirmacion: ${serializeError(error)}`;
    const errorPayload = isEqualityApiError(error) ? error.payload : null;
    return finishUnconfirmedAttempt(
      command, "RETRY", reason, reason, errorPayload || lastQueryPayload || commandPayload
    );
  }
}

export async function enqueueUnlockForCurrentCredit(options: {
  commandKey: string;
  creditoId: number;
  source: string;
  sourceReference?: string | null;
}) {
  await ensureDeviceUnlockCommandTable();
  await ensureCreditAbonoAuditColumns();

  const credit = await prisma.credito.findUnique({
    where: { id: options.creditoId },
    select: {
      id: true,
      deviceUid: true,
      contratoSnapshot: true,
      equipoMarca: true,
      planCapitalVigente: true,
      montoCredito: true,
      valorCuota: true,
      plazoMeses: true,
      frecuenciaPago: true,
      fechaPrimerPago: true,
      fechaProximoPago: true,
      bloqueoRobo: true,
      observacionAdmin: true,
      pazYSalvoEmitidoAt: true,
      abonos: {
        where: { estado: { not: "ANULADO" } },
        select: { valor: true, fechaAbono: true },
        orderBy: { fechaAbono: "asc" },
      },
    },
  });

  if (!credit || credit.bloqueoRobo || isMassImportedCredit(credit)) {
    return null;
  }

  const plan = buildCreditPaymentPlan({
    planCapitalVigente: credit.planCapitalVigente,
    montoCredito: Number(credit.montoCredito || 0),
    valorCuota: Number(credit.valorCuota || 0),
    plazoMeses: Number(credit.plazoMeses || 1),
    frecuenciaPago: credit.frecuenciaPago,
    fechaPrimerPago: credit.fechaPrimerPago || credit.fechaProximoPago,
    fechaProximoPago: credit.fechaProximoPago,
    abonos: credit.abonos.map((item) => ({
      valor: Number(item.valor || 0),
      fechaAbono: item.fechaAbono,
    })),
    settled: Boolean(credit.pazYSalvoEmitidoAt),
  });

  if (plan.estadoPago === "MORA") {
    return null;
  }

  return enqueueDeviceUnlockCommand({
    commandKey: options.commandKey,
    creditoId: credit.id,
    contratoSnapshot: credit.contratoSnapshot,
    equipoMarca: credit.equipoMarca,
    deviceUid: credit.deviceUid,
    source: options.source,
    sourceReference: options.sourceReference,
  });
}

export async function processPendingDeviceUnlockCommands(options?: {
  limit?: number;
}) {
  await ensureDeviceUnlockCommandTable();
  const limit = Math.min(Math.max(options?.limit || 20, 1), 100);
  const due = await prisma.$queryRaw<Array<{ id: number }>>`
    SELECT "id"
    FROM "DeviceUnlockCommand" AS candidate_order
    WHERE (
      ("status" IN ('PENDING', 'RETRY') AND "nextAttemptAt" <= CURRENT_TIMESTAMP)
      OR ("status" = 'PROCESSING' AND "lastAttemptAt" <= CURRENT_TIMESTAMP - INTERVAL '5 minutes')
    )
    -- Filter before LIMIT. A later retry can be due before its predecessor
    -- and would otherwise occupy the same batch slot on every tick.
    -- claimCommand repeats this check under lock to handle concurrent workers.
    AND NOT EXISTS (
      SELECT 1 FROM "DeviceUnlockCommand" AS other
      WHERE other."id" <> candidate_order."id"
        AND (other."creditoId" = candidate_order."creditoId"
          OR other."deviceUid" = candidate_order."deviceUid")
        AND (
          (other."status" = 'PROCESSING'
            AND other."lastAttemptAt" > CURRENT_TIMESTAMP - INTERVAL '5 minutes')
          OR (other."id" < candidate_order."id" AND (
            (other."status" IN ('PENDING','RETRY') AND other."nextAttemptAt" <= CURRENT_TIMESTAMP)
            OR (other."status" = 'PROCESSING'
              AND other."lastAttemptAt" <= CURRENT_TIMESTAMP - INTERVAL '5 minutes')
          ))
        )
    )
    ORDER BY "nextAttemptAt" ASC, "id" ASC
    LIMIT ${limit}
  `;

  const results: DeviceUnlockProcessResult[] = [];

  for (const item of due) {
    results.push(await processDeviceUnlockCommand(item.id));
  }

  return {
    ok: true,
    processed: results.length,
    confirmed: results.filter((item) => item.status === "CONFIRMED").length,
    retry: results.filter((item) => item.status === "RETRY").length,
    reviewRequired: results.filter((item) => item.status === "REVIEW_REQUIRED").length,
    cancelled: results.filter((item) => item.status === "CANCELLED").length,
    busy: results.filter((item) => item.status === "BUSY").length,
  };
}

type ApprovedWompiUnlockRecoveryRow = {
  creditoId: number;
  id: number;
  processedAbonoId: number;
  reference: string;
};

export async function recoverRecentApprovedWompiUnlockCommands(options?: {
  limit?: number;
}) {
  await ensureDeviceUnlockCommandTable();
  const limit = Math.min(Math.max(options?.limit || 100, 1), 500);
  const rows = await prisma.$queryRaw<ApprovedWompiUnlockRecoveryRow[]>`
    SELECT
      intent."id",
      intent."creditoId",
      intent."processedAbonoId",
      intent."reference"
    FROM "WompiPaymentIntent" AS intent
    JOIN "Credito" AS credit ON credit."id" = intent."creditoId"
    JOIN "CreditoAbono" AS receipt ON receipt."id" = intent."processedAbonoId"
      AND receipt."creditoId" = intent."creditoId" AND receipt."estado" = 'ACTIVO'
      AND receipt."anuladoAt" IS NULL AND ROUND(receipt."valor" * 100) = intent."amountInCents"
      AND intent."currency" = 'COP'
    LEFT JOIN "DeviceUnlockCommand" AS command
      ON command."commandKey" = CONCAT(
        'WOMPI:',
        intent."id"::TEXT,
        ':',
        intent."processedAbonoId"::TEXT
      )
    WHERE intent."status" = 'APPROVED'
      AND intent."processedAbonoId" IS NOT NULL
      AND command."id" IS NULL
      -- Exclude iPhone before LIMIT so newer payments cannot starve Android recovery.
      AND CASE UPPER(TRIM(COALESCE(credit."contratoSnapshot" #>> '{equipo,plataforma}', '')))
        WHEN 'IPHONE' THEN FALSE
        WHEN 'ANDROID' THEN TRUE
        ELSE REGEXP_REPLACE(UPPER(COALESCE(credit."equipoMarca", '')), '[^A-Z0-9]', '', 'g')
          NOT IN ('IPHONE', 'APPLE', 'APPLEIPHONE')
      END
      -- Reconciliation rotates updatedAt on reads. Only a processing or
      -- receipt date can establish that the payment is recent.
      AND COALESCE(intent."processedAt", receipt."fechaAbono") >=
        CURRENT_TIMESTAMP - INTERVAL '30 days'
    ORDER BY COALESCE(intent."processedAt", receipt."fechaAbono") DESC
    LIMIT ${limit}
  `;

  let enqueued = 0;

  for (const row of rows) {
    const command = await enqueueUnlockForCurrentCredit({
      commandKey: `WOMPI:${row.id}:${row.processedAbonoId}`,
      creditoId: row.creditoId,
      source: "WOMPI_RECOVERY",
      sourceReference: row.reference,
    });

    if (command) {
      enqueued += 1;
    }
  }

  return {
    ok: true,
    checked: rows.length,
    enqueued,
  };
}
