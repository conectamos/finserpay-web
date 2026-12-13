import "server-only";
import { randomUUID } from "node:crypto";
import type { AttentionDatabase, AttentionDb } from "./atencion-storage";
import type { MetaDeliveryStatus, MetaScope } from "./atencion-meta";
import { META_AUTOMATION_SCOPE } from "./whatsapp-automation-meta-config";
import { readPaymentAppliedReceiptData } from "./payment-applied-receipt-data";
import { PaymentAppliedReceiptProviderError, PAYMENT_APPLIED_RECEIPT_TEMPLATE_BODY } from "./payment-applied-receipt-provider";
import type { PaymentAppliedReceiptChatSnapshot } from "./payment-applied-receipt-close";
import { parsePaymentAppliedReceiptCutoff, paymentAppliedReceiptCutoffReason, PAYMENT_RECEIPT_SUPPRESSED_BY_OWNER } from "./payment-applied-receipt-cutoff";

export type PaymentAppliedReceiptRow = {
  id: string; paymentId: number; creditId: number; source: string; status: string;
  leaseToken: string | null; leaseUntil: Date | string | null; attempts: number;
  phone: string | null; fingerprint: string | null; wamid: string | null;
  mediaId: string | null; fileName: string | null; attachment: Record<string, unknown> | null;
  sendStartedAt: Date | string | null; errorCode: string | null;
  conversationId: string | null; conversationVersion: number | null; conversationFingerprint: string | null;
  messageId: string | null; closedVersion: number | null; finalizedAt: Date | string | null; text: string | null;
  createdAt: Date | string;
};
const options = { isolationLevel: "ReadCommitted" as const, timeout: 30000, maxWait: 10000 };
const accepted = new Set(["ACCEPTED", "SENT", "DELIVERED", "READ"]);
const knownUnsentRetryCodes = new Set(["PAYMENT_RECEIPT_NOT_CONFIGURED", "PAYMENT_RECEIPT_CONFIG_CHANGED",
  "META_RATE_LIMIT_STORAGE_FAILED", "META_TIMEOUT", "RECEIPT_SEND_GUARD_REJECTED", "META_UNAVAILABLE"]);
const uuid = (value: unknown): value is string => typeof value === "string" && /^[a-f\d]{8}-[a-f\d]{4}-[1-8][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(value);
const wamid = (value: unknown): value is string => typeof value === "string" && /^wamid\.[A-Za-z0-9_+/=.-]{1,500}$/.test(value);
const safeCode = (value: unknown) => typeof value === "string" && /^[A-Z0-9_]{1,80}$/.test(value) ? value : "RECEIPT_PENDING";

/** The durable ID belongs to one newly applied payment. No history scan, chat
 * mutation, customer impersonation, or ambiguous outbound request is repeated. */
export function createPaymentAppliedReceiptStore(database: AttentionDatabase, deps: {
  now?: () => Date; read?: typeof readPaymentAppliedReceiptData; env?: NodeJS.ProcessEnv;
} = {}) {
  const now = deps.now ?? (() => new Date()), read = deps.read ?? readPaymentAppliedReceiptData;
  const env = deps.env ?? process.env;
  const cutoffReason = (row: PaymentAppliedReceiptRow) => paymentAppliedReceiptCutoffReason(row.createdAt, env.PAYMENT_APPLIED_RECEIPT_START_AT);
  const nextAttempt = (at: Date, retryAt?: number) => new Date(Math.max(+at + 600000,
    typeof retryAt === "number" && Number.isFinite(retryAt) && Number.isFinite(+new Date(retryAt)) ? retryAt : 0));
  async function locked(db: AttentionDb, id: string) {
    return (await db.$queryRawUnsafe<PaymentAppliedReceiptRow[]>(`SELECT * FROM "PaymentAppliedReceipt" WHERE id=$1::uuid FOR UPDATE`, id))[0];
  }
  async function holdCutoff(db: AttentionDb, row: PaymentAppliedReceiptRow, reason: string) {
    const at = now();
    // Invalid configuration is fail-closed but recoverable; it must not discard a new payment intent.
    const status = reason === "PAYMENT_RECEIPT_CUTOFF_INVALID" ? "PENDING" : "BLOCKED";
    await db.$queryRawUnsafe(`UPDATE "PaymentAppliedReceipt" SET status=$3,"errorCode"=$4,
      "leaseToken"=NULL,"leaseUntil"=NULL,"sendStartedAt"=NULL,"nextAttemptAt"=$5,"updatedAt"=$6
      WHERE id=$1::uuid AND "leaseToken" IS NOT DISTINCT FROM $2::uuid AND status IN ('PENDING','PREPARING','SENDING') AND wamid IS NULL RETURNING id`,
      row.id, row.leaseToken, status, reason, nextAttempt(at), at);
  }
  return {
    async claim(limit = 2) {
      return database.$transaction(async db => {
        const at = now();
        // A crash during rendering/upload is safe to retry. A crash at or after
        // the persisted POST boundary requires a signed delivery confirmation.
        await db.$queryRawUnsafe(`UPDATE "PaymentAppliedReceipt" SET status='UNKNOWN',"errorCode"='SEND_OUTCOME_UNKNOWN',
          "leaseToken"=NULL,"leaseUntil"=NULL,"updatedAt"=$1 WHERE status='SENDING' AND "leaseUntil"<$1 RETURNING id`, at);
        const cutoff = parsePaymentAppliedReceiptCutoff(env.PAYMENT_APPLIED_RECEIPT_START_AT);
        if (!cutoff.valid) return [];
        if (cutoff.startAt) {
          // Do not wait on an active owner, cancel ambiguous sends, or let an old backlog hide new jobs.
          await db.$queryRawUnsafe(`WITH old AS (SELECT id FROM "PaymentAppliedReceipt"
            WHERE status IN ('PENDING','PREPARING') AND wamid IS NULL AND "createdAt"<$1
            FOR UPDATE SKIP LOCKED)
            UPDATE "PaymentAppliedReceipt" r SET status='BLOCKED',"errorCode"=$2,"leaseToken"=NULL,"leaseUntil"=NULL,"updatedAt"=$3
            FROM old WHERE r.id=old.id RETURNING r.id`, cutoff.startAt, PAYMENT_RECEIPT_SUPPRESSED_BY_OWNER, at);
        }
        const rows = await db.$queryRawUnsafe<PaymentAppliedReceiptRow[]>(`SELECT * FROM "PaymentAppliedReceipt"
          WHERE (status='PENDING' AND "nextAttemptAt"<=$1 OR status='PREPARING' AND "leaseUntil"<$1)
            AND wamid IS NULL AND ($3::timestamptz IS NULL OR "createdAt">=$3::timestamptz)
          ORDER BY "createdAt",id LIMIT $2 FOR UPDATE SKIP LOCKED`, at, Math.max(1, Math.min(10, Math.floor(limit))), cutoff.startAt);
        const claims: PaymentAppliedReceiptRow[] = [];
        for (const row of rows) {
          const reason = cutoffReason(row);
          if (reason) { await holdCutoff(db, row, reason); continue; }
          const [claim] = await db.$queryRawUnsafe<PaymentAppliedReceiptRow[]>(`UPDATE "PaymentAppliedReceipt" SET status='PREPARING',
            "leaseToken"=$2::uuid,"leaseUntil"=$3,attempts=attempts+1,"updatedAt"=$4 WHERE id=$1::uuid RETURNING *`,
            row.id, randomUUID(), new Date(+at + 90000), at);
          claims.push(claim);
        }
        return claims;
      }, options);
    },
    async data(claim: PaymentAppliedReceiptRow) {
      return database.$transaction(db => read(db, { paymentId: claim.paymentId, creditId: claim.creditId }), options);
    },
    async block(claim: PaymentAppliedReceiptRow, reason: string) {
      await database.$queryRawUnsafe(`UPDATE "PaymentAppliedReceipt" SET status='BLOCKED',"errorCode"=$3,
        "leaseToken"=NULL,"leaseUntil"=NULL,"updatedAt"=$4 WHERE id=$1::uuid AND "leaseToken"=$2::uuid AND status='PREPARING' RETURNING id`,
        claim.id, claim.leaseToken, safeCode(reason), now());
    },
    async begin(claim: PaymentAppliedReceiptRow, data: { fingerprint: string; phone: string; fileName: string }, media: { mediaId: string; attachment: Record<string, unknown> }, chat: PaymentAppliedReceiptChatSnapshot | null = null) {
      return database.$transaction(async db => {
        const row = await locked(db, claim.id), at = now();
        if (!row || row.status !== "PREPARING" || row.leaseToken !== claim.leaseToken || !row.leaseUntil || +new Date(row.leaseUntil) <= +at) return false;
        const reason = cutoffReason(row);
        if (reason) { await holdCutoff(db, row, reason); return false; }
        const fresh = await read(db, { paymentId: row.paymentId, creditId: row.creditId, expectedFingerprint: data.fingerprint });
        if (fresh.status !== "ready" || fresh.phone !== data.phone) {
          await db.$queryRawUnsafe(`UPDATE "PaymentAppliedReceipt" SET status='BLOCKED',"errorCode"='SOURCE_CHANGED',"leaseToken"=NULL,"leaseUntil"=NULL,"updatedAt"=$2 WHERE id=$1::uuid RETURNING id`, row.id, at);
          return false;
        }
        const finalReason = cutoffReason(row);
        if (finalReason) { await holdCutoff(db, row, finalReason); return false; }
        await db.$queryRawUnsafe(`UPDATE "PaymentAppliedReceipt" SET status='SENDING',phone=$2,fingerprint=$3,"mediaId"=$4,"fileName"=$5,
          attachment=$6::jsonb,"sendStartedAt"=$7,"leaseUntil"=$8,"errorCode"=NULL,"updatedAt"=$7,
          "conversationId"=$9::uuid,"conversationVersion"=$10,"conversationFingerprint"=$11,text=$12 WHERE id=$1::uuid RETURNING id`,
          row.id, data.phone, data.fingerprint, media.mediaId, data.fileName, JSON.stringify(media.attachment), at, new Date(+at + 60000),
          chat?.conversationId ?? null, chat?.version ?? null, chat?.fingerprint ?? null, PAYMENT_APPLIED_RECEIPT_TEMPLATE_BODY);
        return true;
      }, options);
    },
    async send(claim: PaymentAppliedReceiptRow, send: (data: Extract<Awaited<ReturnType<typeof readPaymentAppliedReceiptData>>, { status: "ready" }>, row: PaymentAppliedReceiptRow, beforePost: () => Promise<void>) => Promise<{ wamid: string }>) {
      let posted = false, acknowledged: string | undefined, suppressedReason: string | null = null;
      try {
        return await database.$transaction(async db => {
          const row = await locked(db, claim.id), at = now();
          if (row && accepted.has(row.status)) return true;
          if (!row || row.status !== "SENDING" || row.leaseToken !== claim.leaseToken || !row.leaseUntil || +new Date(row.leaseUntil) <= +at) return false;
          const reason = cutoffReason(row);
          if (reason) { await holdCutoff(db, row, reason); return false; }
          const data = await read(db, { paymentId: row.paymentId, creditId: row.creditId, expectedFingerprint: row.fingerprint! });
          if (data.status !== "ready" || data.phone !== row.phone) {
            await db.$queryRawUnsafe(`UPDATE "PaymentAppliedReceipt" SET status='BLOCKED',"errorCode"='SOURCE_CHANGED',"leaseToken"=NULL,"leaseUntil"=NULL,"updatedAt"=$2 WHERE id=$1::uuid RETURNING id`, row.id, now());
            return false;
          }
          const receipt = await send(data, row, async () => {
            if (+now() >= +new Date(row.leaseUntil!)) throw new Error("RECEIPT_LEASE_EXPIRED");
            // A slow provider preflight must prove this exact transaction is
            // still open. A lease alone can outlive Prisma's TX timeout.
            const [guard] = await db.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id FROM "PaymentAppliedReceipt"
              WHERE id=$1::uuid AND "leaseToken"=$2::uuid AND status='SENDING' AND "leaseUntil">$3 FOR UPDATE /* receipt_post_guard */`, row.id, claim.leaseToken, now());
            if (!guard) throw new Error("RECEIPT_SEND_GUARD_REJECTED");
            suppressedReason = cutoffReason(row);
            if (suppressedReason) throw new Error("RECEIPT_CUTOFF_REJECTED");
            posted = true;
          });
          if (!posted || !wamid(receipt.wamid)) throw new Error("RECEIPT_ACK_INVALID");
          acknowledged = receipt.wamid;
          await db.$queryRawUnsafe(`UPDATE "PaymentAppliedReceipt" SET status='ACCEPTED',wamid=$2,"acceptedAt"=$3,"errorCode"=NULL,
            "leaseToken"=NULL,"leaseUntil"=NULL,"updatedAt"=$3 WHERE id=$1::uuid RETURNING id`, row.id, receipt.wamid, now());
          return true;
        }, options);
      } catch (error) {
        // Even if storing the ACK fails, retain it for reconciliation; an ACK
        // does not authorize another POST. Never downgrade a racing callback.
        const uncertain = posted && (Boolean(acknowledged) || !(error instanceof PaymentAppliedReceiptProviderError && !error.uncertain));
        await database.$transaction(async db => {
          const row = await locked(db, claim.id);
          if (!row || accepted.has(row.status) || row.status === "FAILED" || row.status === "UNKNOWN" || row.wamid || row.leaseToken !== claim.leaseToken) return;
          if (suppressedReason && !posted) { await holdCutoff(db, row, suppressedReason); return; }
          const retryRateLimit = !acknowledged && error instanceof PaymentAppliedReceiptProviderError && error.code === "META_RATE_LIMITED" && !error.uncertain;
          // beforePost marks the financial boundary, not proof that fetch began.
          // Only explicit, definitely-unsent provider failures may cross it back to PENDING.
          const retryKnownUnsent = !acknowledged && error instanceof PaymentAppliedReceiptProviderError && !error.uncertain && knownUnsentRetryCodes.has(error.code);
          const retryAt = error instanceof PaymentAppliedReceiptProviderError ? error.retryAt : undefined;
          await db.$queryRawUnsafe(`UPDATE "PaymentAppliedReceipt" SET status=$3,wamid=COALESCE(wamid,$4),"errorCode"=$5,
            "leaseToken"=NULL,"leaseUntil"=NULL,"nextAttemptAt"=$6,"updatedAt"=$7,
            "sendStartedAt"=CASE WHEN $3='PENDING' THEN NULL ELSE "sendStartedAt" END WHERE id=$1::uuid AND "leaseToken"=$2::uuid RETURNING id`,
            claim.id, claim.leaseToken, retryRateLimit || retryKnownUnsent ? "PENDING" : posted ? uncertain ? "UNKNOWN" : "FAILED" : "PENDING", acknowledged ?? null,
            error instanceof PaymentAppliedReceiptProviderError ? safeCode(error.code) : uncertain ? "SEND_OUTCOME_UNKNOWN" : "PRECONDITION_FAILED",
            nextAttempt(now(), retryAt), now());
        }, options);
        return false;
      }
    },
    async defer(claim: PaymentAppliedReceiptRow, code: string, retryAt?: number) {
      await database.$transaction(async db => {
        const row = await locked(db, claim.id);
        if (!row || row.status !== "PREPARING" || row.wamid || row.leaseToken !== claim.leaseToken) return;
        const reason = cutoffReason(row);
        if (reason) { await holdCutoff(db, row, reason); return; }
        await db.$queryRawUnsafe(`UPDATE "PaymentAppliedReceipt" SET status='PENDING',"errorCode"=$3,"leaseToken"=NULL,
          "leaseUntil"=NULL,"nextAttemptAt"=$4,"updatedAt"=$5 WHERE id=$1::uuid AND "leaseToken"=$2::uuid AND status='PREPARING' RETURNING id`,
          claim.id, claim.leaseToken, safeCode(code), nextAttempt(now(), retryAt), now());
      }, options);
    },
  };
}

/** Called only from the existing signed Meta webhook transaction. */
export async function applyPaymentAppliedReceiptDelivery(db: AttentionDb, event: MetaDeliveryStatus, scope: MetaScope): Promise<boolean> {
  if (scope.phoneNumberId !== META_AUTOMATION_SCOPE.phoneNumberId || scope.wabaId !== META_AUTOMATION_SCOPE.wabaId || !wamid(event.id)) return false;
  const requestId = uuid(event.requestId) ? event.requestId : null;
  const rows = await db.$queryRawUnsafe<PaymentAppliedReceiptRow[]>(`SELECT * FROM "PaymentAppliedReceipt"
    WHERE wamid=$1 OR ($2::uuid IS NOT NULL AND id=$2::uuid) LIMIT 2 FOR UPDATE`, event.id, requestId);
  const row = rows.length === 1 ? rows[0] : null, at = new Date(event.timestamp), next = event.status.toUpperCase();
  const recipient = event.recipient.replace(/^\+/, "");
  if (!row || !row.sendStartedAt || row.phone !== recipient || requestId && requestId.toLowerCase() !== row.id.toLowerCase()
    || row.wamid && row.wamid !== event.id || !["SENDING", "UNKNOWN", "ACCEPTED", "SENT", "DELIVERED", "READ", "FAILED"].includes(row.status)
    || !["SENT", "DELIVERED", "READ", "FAILED"].includes(next) || !Number.isFinite(+at)) return false;
  const rank: Record<string, number> = { SENDING: 0, UNKNOWN: 0, FAILED: 0, ACCEPTED: 1, SENT: 2, DELIVERED: 3, READ: 4 };
  if (next === "FAILED" && ["DELIVERED", "READ"].includes(row.status) || row.status === "FAILED" && next === "SENT"
    || next !== "FAILED" && rank[next] < rank[row.status]) return true;
  await db.$queryRawUnsafe(`UPDATE "PaymentAppliedReceipt" SET status=$2,wamid=$3,"errorCode"=$4,"leaseToken"=NULL,"leaseUntil"=NULL,
    "acceptedAt"=COALESCE("acceptedAt",$5),"updatedAt"=GREATEST("updatedAt",$5) WHERE id=$1::uuid RETURNING id`,
    row.id, next, event.id, next === "FAILED" ? "DELIVERY_FAILED" : null, at);
  return true;
}
