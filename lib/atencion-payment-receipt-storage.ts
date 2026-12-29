import "server-only";
import { randomUUID } from "node:crypto";
import type { AttentionDatabase, AttentionDb } from "./atencion-storage";
import type { MetaDeliveryStatus, MetaInboundMessage, MetaScope, MetaSendReceipt } from "./atencion-meta";
import { AttentionMetaError } from "./atencion-meta";
import { colombiaDateKey } from "./colombia-date";
import { readAttentionPaymentReceiptData, type AttentionPaymentReceiptReady } from "./atencion-payment-receipt-data";
import { ATTENTION_PAYMENT_RECEIPT_CAPTION, ATTENTION_PAYMENT_RECEIPT_CLOSE_TEXT, AttentionPaymentReceiptError,
  attentionPaymentReceiptAccepted, attentionPaymentReceiptHash as hash, attentionPaymentReceiptUuid, attentionPaymentReceiptWamid } from "./atencion-payment-receipt-core";

export type PaymentReceiptJob = { id: string; conversationId: string; phoneNumberId: string; wabaId: string; contactId: string;
  inboundWamid: string; inboundAt: Date | string; day: string; status: string; inboundVersion: number; expectedVersion: number;
  conversationFingerprint: string; bundleFingerprint: string | null; identityFingerprint: string | null;
  plan: Array<{ creditId: number; paymentId: number; fingerprint: string; fileName: string }> | null;
  leaseToken: string | null; leaseUntil: Date | string | null; attempts: number; failures: number };
export type PaymentReceiptOutbox = { id: string; jobId: string; conversationId: string; operationKey: string; phoneNumberId: string;
  wabaId: string; contactId: string; kind: "RECEIPT" | "CLOSE"; creditId: number | null; paymentId: number | null;
  fingerprint: string; identityFingerprint: string; status: string; mediaId: string | null; attachment: Record<string, unknown> | null;
  text: string; sendStartedAt: Date | string | null; wamid: string | null; messageId: string | null };
type Conversation = { id: string; version: number; phone: string | null; channel: string; mode: string; status: string;
  linkedCreditId: number | null; assigneeKey: string | null; assigneeUserId: number | null; assigneeSellerId: number | null };
const txOptions = { isolationLevel: "ReadCommitted" as const, timeout: 60000, maxWait: 10000 };
const scopeFields = (job: Pick<PaymentReceiptJob, "conversationId" | "phoneNumberId" | "wabaId" | "contactId">) =>
  [job.conversationId, job.phoneNumberId, job.wabaId, job.contactId];
const conversationFingerprint = (c: Conversation) => hash([c.phone, c.channel, c.mode, c.status, c.linkedCreditId, c.assigneeKey, c.assigneeUserId, c.assigneeSellerId]);
async function audit(db: AttentionDb, conversationId: string, action: string, metadata: object) {
  await db.$queryRawUnsafe(`INSERT INTO "AttentionAudit"("conversationId","actorKind","actorKey",action,metadata)
    VALUES($1::uuid,'system','SYSTEM_META',$2,$3::jsonb) RETURNING id`, conversationId, action, JSON.stringify({ automation: "PAYMENT_RECEIPT", ...metadata }));
}
async function conversation(db: AttentionDb, id: string) {
  return (await db.$queryRawUnsafe<Conversation[]>(`SELECT id,version,phone,channel,mode,status,"linkedCreditId","assigneeKey","assigneeUserId","assigneeSellerId"
    FROM "AttentionConversation" WHERE id=$1::uuid FOR UPDATE`, id))[0] ?? null;
}

/** Called only after the signed native inbound and its conversation version have committed to this transaction. */
export async function enqueueAttentionPaymentReceipt(db: AttentionDb, input: {
  conversationId: string; message: MetaInboundMessage & { paymentReceiptRequested?: true }; scope: MetaScope;
}) {
  if (input.message.paymentReceiptRequested !== true) return false;
  const { message, scope } = input;
  if (!attentionPaymentReceiptUuid(input.conversationId) || !attentionPaymentReceiptWamid(message.id) ||
    !/^\d{5,30}$/.test(scope.phoneNumberId) || !/^\d{5,30}$/.test(scope.wabaId) || !Number.isFinite(Date.parse(message.timestamp)))
    throw new AttentionPaymentReceiptError("INVALID_PAYMENT_RECEIPT_TRIGGER");
  const current = await conversation(db, input.conversationId);
  const [native] = await db.$queryRawUnsafe<Array<{ id: string }>>(`SELECT m.id FROM "AttentionMessage" m
    JOIN "AttentionMetaBinding" b ON b."conversationId"=m."conversationId"
    WHERE m."conversationId"=$1::uuid AND m."metaPhoneNumberId"=$2 AND m."metaWamid"=$3 AND m.direction='inbound'
      AND m."sentAt"=$4::timestamptz AND b."phoneNumberId"=$2 AND b."wabaId"=$5 AND b."contactId"=$6 LIMIT 1`,
    input.conversationId, scope.phoneNumberId, message.id, message.timestamp, scope.wabaId, message.from);
  if (!current || !native || current.channel !== "whatsapp") throw new AttentionPaymentReceiptError("PAYMENT_RECEIPT_BINDING_CHANGED");
  const inserted = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO "AttentionPaymentReceiptJob"
    (id,"conversationId","phoneNumberId","wabaId","contactId","inboundWamid","inboundAt",day,"inboundVersion","expectedVersion","conversationFingerprint")
    VALUES($1::uuid,$2::uuid,$3,$4,$5,$6,$7::timestamptz,$8::date,$9,$9,$10)
    ON CONFLICT("phoneNumberId","inboundWamid") DO NOTHING RETURNING id`, randomUUID(), input.conversationId,
    scope.phoneNumberId, scope.wabaId, message.from, message.id, message.timestamp, colombiaDateKey(message.timestamp), current.version, conversationFingerprint(current));
  if (inserted.length) await audit(db, input.conversationId, "PAYMENT_RECEIPT_REQUESTED", { jobId: inserted[0].id });
  return inserted.length > 0;
}

async function persistMessage(db: AttentionDb, outbox: PaymentReceiptOutbox, at: Date) {
  if (!outbox.wamid) throw new AttentionPaymentReceiptError("RECEIPT_ACK_REQUIRED");
  let id = outbox.messageId;
  if (!id) {
    const [message] = await db.$queryRawUnsafe<Array<{ id: string }>>(`INSERT INTO "AttentionMessage"
      (id,"conversationId","externalId",direction,text,"sentAt",author,"metaWamid","metaPhoneNumberId",attachment,"deliveryStatus","deliveryAt")
      VALUES($1::uuid,$2::uuid,$3,'outbound',$4,$5,'Sistema FINSER PAY',$6,$7,$8::jsonb,$9,$5)
      ON CONFLICT("metaPhoneNumberId","metaWamid") DO UPDATE SET "deliveryStatus"=EXCLUDED."deliveryStatus","deliveryAt"=EXCLUDED."deliveryAt" RETURNING id`,
      randomUUID(), outbox.conversationId, `meta:${outbox.wamid}`, outbox.text, at, outbox.wamid, outbox.phoneNumberId,
      JSON.stringify(outbox.attachment), outbox.status.toLowerCase());
    id = message.id;
    await db.$queryRawUnsafe(`UPDATE "AttentionPaymentReceiptOutbox" SET "messageId"=$2::uuid,"updatedAt"=$3 WHERE id=$1::uuid RETURNING id`, outbox.id, id, at);
    const [changed] = await db.$queryRawUnsafe<Array<{ version: number }>>(`UPDATE "AttentionConversation" SET version=version+1,
      "lastContactAt"=GREATEST("lastContactAt",$2),"updatedAt"=$2 WHERE id=$1::uuid RETURNING version`, outbox.conversationId, at);
    // Advance only the version attributable to this message. A late ACK must
    // never absorb an analyst's intervening reply or any other conversation edit.
    await db.$queryRawUnsafe(`UPDATE "AttentionPaymentReceiptJob" SET "expectedVersion"=$2,"updatedAt"=$3
      WHERE "conversationId"=$1::uuid AND "expectedVersion"=$2-1 AND status IN ('PENDING','PROCESSING','UNKNOWN') RETURNING id`, outbox.conversationId, changed.version, at);
  } else await db.$queryRawUnsafe(`UPDATE "AttentionMessage" SET "deliveryStatus"=$2,"deliveryAt"=$3 WHERE id=$1::uuid RETURNING id`, id, outbox.status.toLowerCase(), at);
  return id;
}

/** Delivery reconciliation is scoped to our own durable intent; it never creates another provider request. */
export async function applyAttentionPaymentReceiptDelivery(db: AttentionDb, event: MetaDeliveryStatus, scope: MetaScope): Promise<boolean> {
  const candidates = await db.$queryRawUnsafe<PaymentReceiptOutbox[]>(`SELECT * FROM "AttentionPaymentReceiptOutbox"
    WHERE "phoneNumberId"=$1 AND "wabaId"=$2 AND (wamid=$3 OR ($4::uuid IS NOT NULL AND id=$4::uuid)) LIMIT 2`,
    scope.phoneNumberId, scope.wabaId, event.id, attentionPaymentReceiptUuid(event.requestId) ? event.requestId : null);
  const candidate = candidates.length === 1 ? candidates[0] : null;
  if (!candidate || !attentionPaymentReceiptWamid(event.id)) return false;
  if (attentionPaymentReceiptUuid(event.requestId) && candidate.id !== event.requestId.toLowerCase()) return false;
  await conversation(db, candidate.conversationId);
  if (candidate.contactId !== event.recipient) {
    const aliases = await db.$queryRawUnsafe<Array<{ contactId: string }>>(`SELECT "contactId" FROM "AttentionMetaBinding"
      WHERE "conversationId"=$1::uuid AND "phoneNumberId"=$2 AND "wabaId"=$3 AND "contactId"=ANY($4::text[]) FOR SHARE`,
      candidate.conversationId, scope.phoneNumberId, scope.wabaId, [candidate.contactId, event.recipient]);
    if (new Set(aliases.map(alias => alias.contactId)).size !== 2) return false;
  }
  const [outbox] = await db.$queryRawUnsafe<PaymentReceiptOutbox[]>(`SELECT * FROM "AttentionPaymentReceiptOutbox" WHERE id=$1::uuid FOR UPDATE`, candidate.id);
  if (!outbox || !outbox.sendStartedAt || outbox.wamid && outbox.wamid !== event.id || ["QUEUED", "CANCELLED"].includes(outbox.status)) return false;
  const rank: Record<string, number> = { SENDING: 0, UNKNOWN: 0, ACCEPTED: 1, SENT: 2, DELIVERED: 3, READ: 4, FAILED: 0 };
  const next = event.status.toUpperCase();
  const at = new Date(event.timestamp);
  if (!Number.isFinite(at.getTime()) || !(next in rank)) return false;
  const evidence = await db.$queryRawUnsafe<Array<{ outboxId: string }>>(`INSERT INTO "AttentionPaymentReceiptDelivery"("outboxId",status,"eventAt")
    VALUES($1::uuid,$2,$3) ON CONFLICT DO NOTHING RETURNING "outboxId"`, outbox.id, event.status, at);
  if (!evidence.length) return true;
  if (outbox.status === "FAILED" && next === "SENT" || next === "FAILED" && ["DELIVERED", "READ"].includes(outbox.status)) return true;
  if (next !== "FAILED" && rank[next] < (rank[outbox.status] ?? 0)) return true;
  await db.$queryRawUnsafe(`UPDATE "AttentionPaymentReceiptOutbox" SET status=$2,wamid=$3,"acceptedAt"=COALESCE("acceptedAt",$4),"updatedAt"=$4 WHERE id=$1::uuid RETURNING id`, outbox.id, next, event.id, at);
  await persistMessage(db, { ...outbox, status: next, wamid: event.id }, at);
  if (next !== "FAILED") await db.$queryRawUnsafe(`UPDATE "AttentionPaymentReceiptJob" j SET status='PENDING',reason=NULL,"nextAttemptAt"=$2,"leaseToken"=NULL,"leaseUntil"=NULL,"updatedAt"=$2
    WHERE j."conversationId"=$1::uuid AND j.status='UNKNOWN' AND j.reason='SEND_OUTCOME_UNKNOWN'
      AND NOT EXISTS(SELECT 1 FROM "AttentionPaymentReceiptOutbox" o WHERE o."conversationId"=j."conversationId" AND o.status IN ('SENDING','UNKNOWN')) RETURNING j.id`, outbox.conversationId, at);
  else {
    // A later delivery rejection invalidates only an untouched closure owned by
    // this automation; it cannot reopen or overwrite a subsequent human action.
    await db.$queryRawUnsafe(`UPDATE "AttentionConversation" c SET status='pending',"closedAt"=NULL,version=version+1,"updatedAt"=$2
      WHERE c.id=$1::uuid AND c.status='closed' AND EXISTS(SELECT 1 FROM "AttentionPaymentReceiptJob" j
        WHERE j."conversationId"=c.id AND j.status='COMPLETED' AND j."closedVersion"=c.version AND j."identityFingerprint"=$3
        AND (($4='CLOSE' AND j."closeOutboxId"=$5::uuid) OR ($4='RECEIPT' AND EXISTS(SELECT 1 FROM jsonb_array_elements(j.plan) p
          WHERE (p->>'paymentId')::int=$6 AND p->>'fingerprint'=$7)))) RETURNING c.id`,
      outbox.conversationId, at, outbox.identityFingerprint, outbox.kind, outbox.id, outbox.paymentId, outbox.fingerprint);
    await db.$queryRawUnsafe(`UPDATE "AttentionPaymentReceiptJob" SET status='BLOCKED',reason='DELIVERY_FAILED',"updatedAt"=$2
      WHERE "conversationId"=$1::uuid AND status='COMPLETED' AND "identityFingerprint"=$3
        AND (($4='CLOSE' AND "closeOutboxId"=$5::uuid) OR ($4='RECEIPT' AND EXISTS(SELECT 1 FROM jsonb_array_elements(plan) p
          WHERE (p->>'paymentId')::int=$6 AND p->>'fingerprint'=$7))) RETURNING id`,
      outbox.conversationId, at, outbox.identityFingerprint, outbox.kind, outbox.id, outbox.paymentId, outbox.fingerprint);
  }
  await audit(db, outbox.conversationId, "PAYMENT_RECEIPT_DELIVERY", { outboxId: outbox.id, status: next });
  return true;
}

export function createAttentionPaymentReceiptStore(database: AttentionDatabase, settings: {
  now?: () => Date; read?: typeof readAttentionPaymentReceiptData;
} = {}) {
  const now = settings.now ?? (() => new Date()), read = settings.read ?? readAttentionPaymentReceiptData;
  const transact = <T>(run: (db: AttentionDb) => Promise<T>) => database.$transaction(run, txOptions);
  async function locked(db: AttentionDb, claim: PaymentReceiptJob) {
    const current = await conversation(db, claim.conversationId);
    const [job] = await db.$queryRawUnsafe<PaymentReceiptJob[]>(`SELECT *,day::text AS day FROM "AttentionPaymentReceiptJob" WHERE id=$1::uuid FOR UPDATE`, claim.id);
    if (!job || job.status !== "PROCESSING" || job.leaseToken !== claim.leaseToken || !job.leaseUntil || +new Date(job.leaseUntil) <= +now())
      throw new AttentionPaymentReceiptError("PAYMENT_RECEIPT_LEASE_LOST");
    return { current, job };
  }
  async function block(db: AttentionDb, job: PaymentReceiptJob, reason: string) {
    await db.$queryRawUnsafe(`UPDATE "AttentionPaymentReceiptJob" SET status='BLOCKED',reason=$2,"leaseToken"=NULL,"leaseUntil"=NULL,"updatedAt"=$3 WHERE id=$1::uuid RETURNING id`, job.id, reason, now());
    await audit(db, job.conversationId, "PAYMENT_RECEIPT_BLOCKED", { jobId: job.id, reason });
    return null;
  }
  async function checked(db: AttentionDb, claim: PaymentReceiptJob): Promise<{ job: PaymentReceiptJob; data: AttentionPaymentReceiptReady } | null> {
    const { current, job } = await locked(db, claim);
    if (!current || current.version !== job.expectedVersion || conversationFingerprint(current) !== job.conversationFingerprint) return block(db, job, "CONVERSATION_CHANGED");
    const [other] = await db.$queryRawUnsafe<Array<{ present: boolean }>>(`SELECT EXISTS(
      SELECT 1 FROM "AttentionMessage" m WHERE m."conversationId"=$1::uuid AND m.direction='inbound' AND m."sentAt">=$2::timestamptz AND m."metaWamid" IS DISTINCT FROM $3
      AND NOT EXISTS(SELECT 1 FROM "AttentionPaymentReceiptJob" p WHERE p."conversationId"=m."conversationId" AND p."inboundWamid"=m."metaWamid")
      UNION ALL SELECT 1 FROM "AttentionPaymentReceiptJob" p WHERE p."conversationId"=$1::uuid AND p."inboundVersion">$4
      UNION ALL SELECT 1 FROM "AttentionMetaOutbox" h WHERE h."conversationId"=$1::uuid AND h.status IN ('queued','sending','uncertain')) AS present`,
      job.conversationId, job.inboundAt, job.inboundWamid, job.inboundVersion);
    if (other?.present) return block(db, job, "REQUEST_NOT_CURRENT");
    const data = await read(db, { conversationId: job.conversationId, phoneNumberId: job.phoneNumberId, wabaId: job.wabaId,
      contactId: job.contactId, day: job.day, inboundWamid: job.inboundWamid, now: now(), ...(job.bundleFingerprint ? { expected: { fingerprint: job.bundleFingerprint } } : {}) });
    if (data.status !== "ready") return block(db, job, data.reason);
    return { job, data };
  }
  const operation = (job: PaymentReceiptJob, kind: string, payments: unknown) => hash([...scopeFields(job), kind, payments]);
  return {
    async reconcile() {
      const events = await (async () => {
        const db = database;
        const [table] = await db.$queryRawUnsafe<Array<{ ready: boolean }>>(`SELECT to_regclass('public."AttentionMetaDelivery"') IS NOT NULL AS ready`);
        if (!table?.ready) return [];
        // Equijoins let Postgres match receipts before sorting, instead of
        // sorting the full delivery history on every five-second poll.
        // Exclude only the same pair from the second branch. A receipt with
        // no WAMID yet can still be recovered by request ID.
        return db.$queryRawUnsafe<Array<MetaDeliveryStatus & { phoneNumberId: string; wabaId: string }>>(`
        WITH pending AS (
          SELECT d.id, d."eventAt"
          FROM (
            SELECT d.id, d."eventAt", d.status, o.id AS "outboxId"
            FROM "AttentionPaymentReceiptOutbox" o
            JOIN "AttentionMetaDelivery" d ON d.wamid = o.wamid
              AND d."phoneNumberId" = o."phoneNumberId" AND d."wabaId" = o."wabaId"
            WHERE o."sendStartedAt" IS NOT NULL
            UNION ALL
            SELECT d.id, d."eventAt", d.status, o.id AS "outboxId"
            FROM "AttentionPaymentReceiptOutbox" o
            JOIN "AttentionMetaDelivery" d ON d."requestId" = o.id
              AND d."phoneNumberId" = o."phoneNumberId" AND d."wabaId" = o."wabaId"
            WHERE o."sendStartedAt" IS NOT NULL AND d."requestId" IS NOT NULL
              AND d.wamid IS DISTINCT FROM o.wamid
          ) d
          WHERE NOT EXISTS (
            SELECT 1 FROM "AttentionPaymentReceiptDelivery" e
            WHERE e."outboxId" = d."outboxId" AND e.status = d.status AND e."eventAt" = d."eventAt"
          )
          ORDER BY d."eventAt", d.id LIMIT 50
        )
        SELECT d.wamid AS id, d.recipient, d.status, d."eventAt" AS timestamp,
          d."requestId", d."phoneNumberId", d."wabaId"
        FROM pending p JOIN "AttentionMetaDelivery" d ON d.id = p.id
        ORDER BY p."eventAt", p.id`);
      })();
      let count = 0;
      for (const event of events) if (await transact(db => applyAttentionPaymentReceiptDelivery(db, { ...event, timestamp: new Date(event.timestamp).toISOString() }, event))) count++;
      return count;
    },
    async claim(limit = 2): Promise<PaymentReceiptJob[]> {
      const expired = await database.$queryRawUnsafe<Array<{ id: string; conversationId: string }>>(`SELECT id,"conversationId" FROM "AttentionPaymentReceiptJob"
        WHERE status='PROCESSING' AND "leaseUntil"<=$1 ORDER BY "conversationId",id LIMIT 25`, now());
      for (const stale of expired) await transact(async db => {
        // Never wait on a sender's conversation while holding its outbox/job.
        // A single conversation per transaction also avoids cross-chat cycles.
        const rows = await db.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id FROM "AttentionConversation" WHERE id=$1::uuid FOR UPDATE SKIP LOCKED`, stale.conversationId);
        if (!rows.length) return;
        const [job] = await db.$queryRawUnsafe<PaymentReceiptJob[]>(`SELECT *,day::text AS day FROM "AttentionPaymentReceiptJob"
          WHERE id=$1::uuid AND status='PROCESSING' AND "leaseUntil"<=$2 FOR UPDATE SKIP LOCKED`, stale.id, now());
        if (!job) return;
        await db.$queryRawUnsafe(`UPDATE "AttentionPaymentReceiptOutbox" SET status='UNKNOWN',reason='LEASE_EXPIRED_AFTER_SEND',"updatedAt"=$2
          WHERE status='SENDING' AND "jobId"=$1::uuid RETURNING id`, job.id, now());
        await db.$queryRawUnsafe(`UPDATE "AttentionPaymentReceiptJob" j SET status=CASE WHEN EXISTS(SELECT 1 FROM "AttentionPaymentReceiptOutbox" o WHERE o."jobId"=j.id AND o.status='UNKNOWN') THEN 'UNKNOWN' ELSE 'PENDING' END,
          reason=CASE WHEN EXISTS(SELECT 1 FROM "AttentionPaymentReceiptOutbox" o WHERE o."jobId"=j.id AND o.status='UNKNOWN') THEN 'SEND_OUTCOME_UNKNOWN' ELSE NULL END,
          "leaseToken"=NULL,"leaseUntil"=NULL,"updatedAt"=$2 WHERE id=$1::uuid RETURNING id`, job.id, now());
      });
      return transact(async db => {
        const rows = await db.$queryRawUnsafe<PaymentReceiptJob[]>(`SELECT *,day::text AS day FROM "AttentionPaymentReceiptJob"
          WHERE status='PENDING' AND "nextAttemptAt"<=$1 ORDER BY "createdAt",id LIMIT $2 FOR UPDATE SKIP LOCKED`, now(), Math.min(5, Math.max(1, limit)));
        const result: PaymentReceiptJob[] = [];
        for (const row of rows) {
          const [claimed] = await db.$queryRawUnsafe<PaymentReceiptJob[]>(`UPDATE "AttentionPaymentReceiptJob" SET status='PROCESSING',"leaseToken"=$2::uuid,
            "leaseUntil"=$3,attempts=attempts+1,"updatedAt"=$4 WHERE id=$1::uuid RETURNING *,day::text AS day`, row.id, randomUUID(), new Date(+now() + 120000), now());
          result.push(claimed);
        }
        return result;
      });
    },
    async stage(claim: PaymentReceiptJob) {
      return transact(async db => {
        const context = await checked(db, claim); if (!context) return null;
        const { job, data } = context;
        if (!job.bundleFingerprint) await db.$queryRawUnsafe(`UPDATE "AttentionPaymentReceiptJob" SET "bundleFingerprint"=$2,"identityFingerprint"=$3,plan=$4::jsonb,"updatedAt"=$5 WHERE id=$1::uuid RETURNING id`,
          job.id, data.fingerprint, data.identityFingerprint, JSON.stringify(data.receipts.map(({ creditId, paymentId, fingerprint, fileName }) => ({ creditId, paymentId, fingerprint, fileName }))), now());
        const plan = [...data.receipts.map(receipt => ({ kind: "RECEIPT" as const, key: operation(job, "RECEIPT", receipt.paymentId),
          fingerprint: receipt.fingerprint, text: ATTENTION_PAYMENT_RECEIPT_CAPTION, creditId: receipt.creditId, paymentId: receipt.paymentId })),
        { kind: "CLOSE" as const, key: operation(job, "CLOSE", data.receipts.map(r => r.paymentId)), fingerprint: hash([data.identityFingerprint, data.receipts.map(r => r.fingerprint), ATTENTION_PAYMENT_RECEIPT_CLOSE_TEXT]),
          text: ATTENTION_PAYMENT_RECEIPT_CLOSE_TEXT, creditId: null, paymentId: null }];
        let closeOutboxId: string | null = null;
        for (const next of plan) {
          await db.$queryRawUnsafe(`INSERT INTO "AttentionPaymentReceiptOutbox"(id,"jobId","conversationId","operationKey","phoneNumberId","wabaId","contactId",kind,"creditId","paymentId",fingerprint,"identityFingerprint",text)
            VALUES($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT("operationKey") DO NOTHING RETURNING id`,
            randomUUID(), job.id, job.conversationId, next.key, job.phoneNumberId, job.wabaId, job.contactId, next.kind, next.creditId, next.paymentId, next.fingerprint, data.identityFingerprint, next.text);
          const [outbox] = await db.$queryRawUnsafe<PaymentReceiptOutbox[]>(`SELECT * FROM "AttentionPaymentReceiptOutbox" WHERE "operationKey"=$1 FOR UPDATE`, next.key);
          if (outbox.fingerprint !== next.fingerprint || outbox.identityFingerprint !== data.identityFingerprint) return block(db, job, "RECEIPT_SOURCE_CHANGED");
          if (attentionPaymentReceiptAccepted(outbox.status)) { if (next.kind === "CLOSE") closeOutboxId = outbox.id; continue; }
          if (["SENDING", "UNKNOWN"].includes(outbox.status)) {
            await db.$queryRawUnsafe(`UPDATE "AttentionPaymentReceiptJob" SET status='UNKNOWN',reason='SEND_OUTCOME_UNKNOWN',"leaseToken"=NULL,"leaseUntil"=NULL,"updatedAt"=$2 WHERE id=$1::uuid RETURNING id`, job.id, now());
            return null;
          }
          if (outbox.status !== "QUEUED") return block(db, job, "RECEIPT_SEND_FAILED");
          if (outbox.sendStartedAt) return block(db, job, "UNSENT_STATE_INVALID");
          if (outbox.jobId !== job.id) {
            await db.$queryRawUnsafe(`UPDATE "AttentionPaymentReceiptOutbox" SET "jobId"=$2::uuid,"updatedAt"=$3
              WHERE id=$1::uuid AND status='QUEUED' AND "sendStartedAt" IS NULL RETURNING id`, outbox.id, job.id, now());
            outbox.jobId = job.id;
          }
          return { job: { ...job, bundleFingerprint: data.fingerprint }, data, outbox };
        }
        const [closed] = await db.$queryRawUnsafe<Array<{ version: number }>>(`UPDATE "AttentionConversation" SET status='closed',"closedAt"=COALESCE("closedAt",$2),version=version+1,"updatedAt"=$2 WHERE id=$1::uuid RETURNING version`, job.conversationId, now());
        await db.$queryRawUnsafe(`UPDATE "AttentionPaymentReceiptJob" SET status='COMPLETED',"closedVersion"=$3,"closeOutboxId"=$4::uuid,"leaseToken"=NULL,"leaseUntil"=NULL,"updatedAt"=$2 WHERE id=$1::uuid RETURNING id`, job.id, now(), closed.version, closeOutboxId);
        await audit(db, job.conversationId, "PAYMENT_RECEIPT_CASE_CLOSED", { jobId: job.id, paymentIds: data.receipts.map(r => r.paymentId) });
        return null;
      });
    },
    async begin(claim: PaymentReceiptJob, outboxId: string, media?: { mediaId: string; attachment: Record<string, unknown> }) {
      return transact(async db => {
        const context = await checked(db, claim); if (!context) return false;
        const rows = await db.$queryRawUnsafe<Array<{ id: string }>>(`UPDATE "AttentionPaymentReceiptOutbox" SET status='SENDING',"sendStartedAt"=$3,"mediaId"=$4,attachment=$5::jsonb,"updatedAt"=$3
          WHERE id=$1::uuid AND "jobId"=$2::uuid AND status='QUEUED' RETURNING id`, outboxId, claim.id, now(), media?.mediaId ?? null, JSON.stringify(media?.attachment ?? null));
        return rows.length === 1;
      });
    },
    async send(claim: PaymentReceiptJob, outboxId: string, dispatch: (data: AttentionPaymentReceiptReady, row: PaymentReceiptOutbox, beforePost: () => Promise<void>) => Promise<MetaSendReceipt>) {
      let started = false;
      try {
        return await transact(async db => {
          const context = await checked(db, claim);
          if (!context) {
            await db.$queryRawUnsafe(`UPDATE "AttentionPaymentReceiptOutbox" SET status='CANCELLED',reason='REVALIDATION_FAILED',"updatedAt"=$2
              WHERE id=$1::uuid AND status='SENDING' RETURNING id`, outboxId, now());
            return false;
          }
          const [outbox] = await db.$queryRawUnsafe<PaymentReceiptOutbox[]>(`SELECT * FROM "AttentionPaymentReceiptOutbox" WHERE id=$1::uuid FOR UPDATE`, outboxId);
          if (!outbox || outbox.jobId !== claim.id || outbox.status !== "SENDING") throw new AttentionPaymentReceiptError("OUTBOX_NOT_OWNED");
          const receipt = await dispatch(context.data, outbox, async () => {
            const final = await checked(db, claim);
            if (!final) throw new AttentionPaymentReceiptError("PAYMENT_RECEIPT_REVALIDATION_FAILED");
            started = true;
          });
          if (!started || !attentionPaymentReceiptWamid(receipt.providerMessageId) || receipt.recipient !== outbox.contactId) throw new AttentionPaymentReceiptError("INVALID_PAYMENT_RECEIPT_ACK");
          await db.$queryRawUnsafe(`UPDATE "AttentionPaymentReceiptOutbox" SET status='ACCEPTED',wamid=$2,"acceptedAt"=$3,"updatedAt"=$3 WHERE id=$1::uuid RETURNING id`, outbox.id, receipt.providerMessageId, now());
          await persistMessage(db, { ...outbox, status: "ACCEPTED", wamid: receipt.providerMessageId }, now());
          await db.$queryRawUnsafe(`UPDATE "AttentionPaymentReceiptJob" SET status='PENDING',failures=0,"leaseToken"=NULL,"leaseUntil"=NULL,"nextAttemptAt"=$2,"updatedAt"=$2 WHERE id=$1::uuid RETURNING id`, claim.id, now());
          await audit(db, claim.conversationId, "PAYMENT_RECEIPT_MESSAGE_ACCEPTED", { jobId: claim.id, outboxId, kind: outbox.kind });
          return true;
        });
      } catch (error) {
        const rejected = started && error instanceof AttentionMetaError && error.code === "META_HTTP_ERROR" && !error.uncertain;
        let confirmed = false;
        await transact(async db => {
          await conversation(db, claim.conversationId);
          const [persisted] = await db.$queryRawUnsafe<PaymentReceiptOutbox[]>(`SELECT * FROM "AttentionPaymentReceiptOutbox" WHERE id=$1::uuid FOR UPDATE`, outboxId);
          if (persisted && attentionPaymentReceiptAccepted(persisted.status)) {
            // The signed delivery may win the race after our HTTP transaction
            // rolled back. Preserve that ACK and its conditional version proof.
            await db.$queryRawUnsafe(`UPDATE "AttentionPaymentReceiptJob" SET status='PENDING',reason=NULL,"leaseToken"=NULL,"leaseUntil"=NULL,
              "nextAttemptAt"=$2,"updatedAt"=$2 WHERE id=$1::uuid AND "leaseToken"=$3::uuid RETURNING id`, claim.id, now(), claim.leaseToken);
            confirmed = true; return;
          }
          if (persisted?.status === "FAILED") {
            await db.$queryRawUnsafe(`UPDATE "AttentionPaymentReceiptJob" SET status='BLOCKED',reason='DELIVERY_FAILED',"leaseToken"=NULL,"leaseUntil"=NULL,
              "updatedAt"=$2 WHERE id=$1::uuid AND "leaseToken"=$3::uuid RETURNING id`, claim.id, now(), claim.leaseToken);
            return;
          }
          await db.$queryRawUnsafe(`UPDATE "AttentionPaymentReceiptOutbox" SET status=$2,reason=$3,"updatedAt"=$4 WHERE id=$1::uuid AND status='SENDING' RETURNING id`,
            outboxId, rejected ? "FAILED" : started ? "UNKNOWN" : "CANCELLED", rejected ? "PROVIDER_REJECTED" : started ? "SEND_OUTCOME_UNKNOWN" : "REVALIDATION_FAILED", now());
          await db.$queryRawUnsafe(`UPDATE "AttentionPaymentReceiptJob" SET status=$2,reason=$3,"leaseToken"=NULL,"leaseUntil"=NULL,"updatedAt"=$4 WHERE id=$1::uuid AND "leaseToken"=$5::uuid RETURNING id`,
            claim.id, started && !rejected ? "UNKNOWN" : "BLOCKED", rejected ? "PROVIDER_REJECTED" : started ? "SEND_OUTCOME_UNKNOWN" : "REVALIDATION_FAILED", now(), claim.leaseToken);
        });
        return confirmed;
      }
    },
    async defer(claim: PaymentReceiptJob) {
      await transact(async db => {
        await conversation(db, claim.conversationId);
        await db.$queryRawUnsafe(`UPDATE "AttentionPaymentReceiptJob" SET status=$2,reason=$3,failures=failures+1,"leaseToken"=NULL,"leaseUntil"=NULL,"nextAttemptAt"=$4,"updatedAt"=$5
          WHERE id=$1::uuid AND "leaseToken"=$6::uuid AND status='PROCESSING' RETURNING id`, claim.id,
          claim.failures >= 2 ? "BLOCKED" : "PENDING", claim.failures >= 2 ? "PREPARATION_UNAVAILABLE" : "PREPARATION_PENDING", new Date(+now() + 10000), now(), claim.leaseToken);
      });
    },
  };
}
