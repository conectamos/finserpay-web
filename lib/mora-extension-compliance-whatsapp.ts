import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { AttentionDatabase, AttentionDb } from "@/lib/atencion-storage";
import { colombiaDateKey } from "@/lib/colombia-date";
import { CreditApprovalError } from "@/lib/credit-approval-errors";
import { normalizeWhatsAppRecipient } from "@/lib/whatsapp";
import { isMetaAutomationConfigured, sendMetaAutomation, type MetaAutomationSender } from "@/lib/whatsapp-automation-provider";
import { isCollectionContactRestricted } from "@/lib/collection-contact-restriction";
import { isCollectionMessagePausedForCredit } from "@/lib/collection-message-pause-eligibility";
import { isMoraComplianceWhatsAppWindow, nextMoraComplianceWhatsAppAttempt } from "./mora-extension-compliance-policy";

type Notification = {
  status: "PENDING" | "SENT" | "FAILED" | "CANCELLED";
  name: string | null; phone: string | null; breachedOn: string; enabledOn: string; restrictionDays: number;
  createdAt: string; sentAt: string | null; error: string | null; attempts: number;
  operationKey: string | null; nextAttemptAt: string | null; leaseToken: string | null; leaseUntil: string | null;
};
type ComplianceRow = {
  requestId: string; creditoId: number; customerKey: string; state: string;
  breachedOn: Date | string | null; enabledOn: Date | string | null; restrictionDays: number;
  notification: Notification | null;
};
type Receipt = { status: string; wamid: string | null; acceptedAt: Date | string | null; errorCode: string | null };
type Options = { database: AttentionDatabase; env?: NodeJS.ProcessEnv; now?: () => Date; sendMeta?: MetaAutomationSender };
const transactionOptions = { isolationLevel: "ReadCommitted" as const, timeout: 30_000, maxWait: 10_000 };
const accepted = new Set(["accepted", "sent", "delivered", "read"]);
const ambiguous = new Set(["queued", "sending", "uncertain"]);
const day = (value: Date | string) => value instanceof Date ? value.toISOString().slice(0, 10) : value.slice(0, 10);
const iso = (value: Date | string) => new Date(value).toISOString();
const cleanName = (value: string | null) => String(value || "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 500);
function calendarDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`))
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}
function label(value: string) { const [year, month, date] = value.split("-"); return `${date}/${month}/${year}`; }

/** The compliance transaction persists this intent when the breach is determined.
 * Dispatch never decides eligibility or changes the device-blocking policy. */
export function createMoraExtensionComplianceWhatsAppService(options: Options) {
  const database = options.database, now = options.now ?? (() => new Date());
  const env = options.env ?? process.env, sendMeta = options.sendMeta ?? sendMetaAutomation;
  const transact = <T>(run: (db: AttentionDb) => Promise<T>) => database.$transaction(run, transactionOptions);
  const active = (row: ComplianceRow) => row.state === "BREACHED" && row.enabledOn !== null && day(row.enabledOn) > colombiaDateKey(now());
  async function contactRestricted(db: AttentionDb, creditoId: number): Promise<boolean> {
    const [credit] = await db.$queryRawUnsafe<{ clienteDocumento: string | null }[]>(
      `SELECT "clienteDocumento" FROM "Credito" WHERE id=$1`, creditoId);
    if (!credit || isCollectionContactRestricted(credit.clienteDocumento, env)) return true;
    if (await isCollectionMessagePausedForCredit(db, creditoId, now())) return true;
    const [ledger] = await db.$queryRawUnsafe<{ ready: boolean }[]>(
      `SELECT to_regclass('public."CollectionVoiceAttempt"') IS NOT NULL AS ready`);
    if (!ledger?.ready) return false;
    const document = (credit.clienteDocumento || "").trim();
    const digits = /^\d+(?:(?:[.-]|[ \t\u00a0]+)\d+)*$/.test(document) ? document.replace(/[.\- \t\u00a0]/g, "") : "";
    const debtorKey = /^\d{5,15}$/.test(digits) ? createHash("sha256").update(digits).digest("hex") : null;
    const [restriction] = await db.$queryRawUnsafe<{ restricted: boolean }[]>(`SELECT EXISTS(
      SELECT 1 FROM "CollectionVoiceAttempt" WHERE "optOut"=TRUE AND NOT "testCall"
        AND ("creditoId"=$1 OR ($2::text IS NOT NULL AND "debtorKey"=$2))) AS restricted`, creditoId, debtorKey);
    return restriction?.restricted === true;
  }
  async function receipt(notification: Notification): Promise<Receipt | null> {
    if (!notification.operationKey) return null;
    return (await database.$queryRawUnsafe<Receipt[]>(`SELECT status,wamid,"acceptedAt","errorCode"
      FROM "WhatsAppAutomationMetaOutbox" WHERE "operationKey"=$1`, notification.operationKey))[0] || null;
  }
  async function save(row: ComplianceRow, patch: Partial<Notification>) {
    return database.$queryRawUnsafe(`UPDATE "CreditMoraExtensionCompliance" SET notification=notification||$3::jsonb
      WHERE "requestId"=$1::uuid AND notification->>'leaseToken'=$2 RETURNING "requestId"`, row.requestId,
    row.notification!.leaseToken, JSON.stringify({ ...patch, leaseToken: null, leaseUntil: null }));
  }
  async function claim(): Promise<ComplianceRow | null> {
    const at = now().toISOString();
    const candidates = await database.$queryRawUnsafe<{ requestId: string; customerKey: string }[]>(`SELECT "requestId","customerKey"
      FROM "CreditMoraExtensionCompliance" WHERE notification IS NOT NULL AND notification->>'status' NOT IN ('SENT','CANCELLED')
        AND (notification->>'nextAttemptAt')::timestamptz<=$1::timestamptz
        AND (notification->>'leaseUntil' IS NULL OR (notification->>'leaseUntil')::timestamptz<=$1::timestamptz)
      ORDER BY notification->>'nextAttemptAt',"requestId" LIMIT 10`, at);
    for (const candidate of candidates) {
      const row = await transact(async db => {
        // The evaluator, manual release and every grant use this same customer lock first.
        const [lock] = await db.$queryRawUnsafe<{ acquired: boolean }[]>(
          `SELECT pg_try_advisory_xact_lock(hashtextextended($1,3042026)) AS acquired`, candidate.customerKey);
        if (!lock?.acquired) return null;
        const [current] = await db.$queryRawUnsafe<ComplianceRow[]>(`SELECT * FROM "CreditMoraExtensionCompliance"
          WHERE "requestId"=$1::uuid AND notification IS NOT NULL AND notification->>'status' NOT IN ('SENT','CANCELLED')
            AND (notification->>'nextAttemptAt')::timestamptz<=$2::timestamptz
            AND (notification->>'leaseUntil' IS NULL OR (notification->>'leaseUntil')::timestamptz<=$2::timestamptz)
          FOR UPDATE SKIP LOCKED`, candidate.requestId, at);
        if (!current) return null;
        // Legacy pending rows may already be overdue when sending is enabled at
        // night. Defer them without acquiring a provider key or consuming an attempt.
        if (!current.notification!.operationKey && !isMoraComplianceWhatsAppWindow(now())) {
          await db.$queryRawUnsafe(`UPDATE "CreditMoraExtensionCompliance" SET notification=notification||
            jsonb_build_object('nextAttemptAt',$2::text,'leaseToken',NULL,'leaseUntil',NULL)
            WHERE "requestId"=$1::uuid RETURNING "requestId"`, current.requestId, nextMoraComplianceWhatsAppAttempt(now()));
          return null;
        }
        // Preserve an existing attempt for receipt reconciliation. A fresh intent
        // for an excluded customer never reaches the provider or acquires a send key.
        if (!current.notification!.operationKey && await contactRestricted(db, current.creditoId)) {
          await db.$queryRawUnsafe(`UPDATE "CreditMoraExtensionCompliance" SET notification=notification||
            jsonb_build_object('status','CANCELLED','error','COLLECTION_CONTACT_RESTRICTED','nextAttemptAt',NULL,'leaseToken',NULL,'leaseUntil',NULL)
            WHERE "requestId"=$1::uuid RETURNING "requestId"`, current.requestId);
          return null;
        }
        const notification = current.notification!, token = randomUUID();
        const attempts = notification.attempts + (notification.operationKey ? 0 : 1);
        const next = { ...notification, attempts, leaseToken: token, leaseUntil: new Date(now().getTime() + 120_000).toISOString(),
          operationKey: notification.operationKey || `prorroga_incumplida:${current.requestId}:a${attempts}` };
        const [claimed] = await db.$queryRawUnsafe<ComplianceRow[]>(`UPDATE "CreditMoraExtensionCompliance"
          SET notification=$2::jsonb WHERE "requestId"=$1::uuid RETURNING *`, current.requestId, JSON.stringify(next));
        return claimed;
      });
      if (row) return row;
    }
    return null;
  }
  async function run({ limit = 5 }: { limit?: number } = {}) {
    const report = { configured: isMetaAutomationConfigured(env, "prorroga_incumplida"), selected: 0, sent: 0, failed: 0, pending: 0, cancelled: 0 };
    if (!report.configured) return report;
    const deadline = now().getTime() + 25_000;
    for (let index = 0; index < Math.min(10, Math.max(1, limit)); index++) {
      if (deadline - now().getTime() < 13_000) break;
      const row = await claim(); if (!row) break;
      report.selected++;
      const notification = row.notification!, prior = await receipt(notification);
      // An ACK/webhook may survive a worker crash, a release or a corrected payment.
      // Reconcile it before deciding whether a new POST is still permitted.
      if (prior && accepted.has(prior.status)) {
        await save(row, { status: "SENT", sentAt: prior.acceptedAt ? iso(prior.acceptedAt) : now().toISOString(), error: null, nextAttemptAt: null });
        report.sent++; continue;
      }
      if (prior?.status === "failed" && prior.wamid) {
        await save(row, { status: "FAILED", error: prior.errorCode || "META_DELIVERY_FAILED", nextAttemptAt: null });
        report.failed++; continue;
      }
      if (await contactRestricted(database, row.creditoId)) {
        await save(row, { status: "CANCELLED", error: "COLLECTION_CONTACT_RESTRICTED", nextAttemptAt: null });
        report.cancelled++; continue;
      }
      const name = cleanName(notification.name), phone = normalizeWhatsAppRecipient(notification.phone);
      const invalid = !active(row) ? "COMPLIANCE_RESTRICTION_INACTIVE"
        : !calendarDate(notification.breachedOn) || !calendarDate(notification.enabledOn)
          || !Number.isInteger(notification.restrictionDays) || notification.restrictionDays < 1
          || row.breachedOn === null || row.enabledOn === null
          || day(row.breachedOn) !== notification.breachedOn || day(row.enabledOn) !== notification.enabledOn
          || row.restrictionDays !== notification.restrictionDays ? "COMPLIANCE_NOTIFICATION_CHANGED"
        : !name ? "MISSING_EXTENSION_NAME" : !/^573\d{9}$/.test(phone) ? "INVALID_EXTENSION_PHONE" : null;
      if (invalid && !(prior && ambiguous.has(prior.status))) {
        await save(row, { status: invalid === "COMPLIANCE_RESTRICTION_INACTIVE" ? "CANCELLED" : "FAILED", error: invalid, nextAttemptAt: null });
        if (invalid === "COMPLIANCE_RESTRICTION_INACTIVE") report.cancelled++; else report.failed++;
        continue;
      }
      if (!isMoraComplianceWhatsAppWindow(now())) {
        // Existing uncertain attempts can still reconcile their persisted receipt
        // outside the window. Never invoke the provider to send or recover a POST.
        await save(row, { nextAttemptAt: prior && ambiguous.has(prior.status)
          ? new Date(now().getTime() + 60_000).toISOString() : nextMoraComplianceWhatsAppAttempt(now()) });
        report.pending++; continue;
      }
      let guardCode: string | null = null;
      try {
        const result = await sendMeta({ operationKey: notification.operationKey!, template: "prorroga_incumplida", phone,
          body: [name, String(notification.restrictionDays), label(notification.enabledOn)] },
        { database, env, deadlineAt: deadline, withSendGuard: send => transact(async db => {
          // Payments and extension grants also lock the credit before the customer lock.
          const [credit] = await db.$queryRawUnsafe<{ estado: string; clienteNombre: string | null; clienteTelefono: string | null }[]>(
            `SELECT estado,"clienteNombre","clienteTelefono" FROM "Credito" WHERE id=$1 FOR UPDATE`, row.creditoId);
          await db.$queryRawUnsafe(`SELECT pg_advisory_xact_lock(hashtextextended($1,3042026))::text`, row.customerKey);
          const [current] = await db.$queryRawUnsafe<ComplianceRow[]>(`SELECT * FROM "CreditMoraExtensionCompliance"
            WHERE "requestId"=$1::uuid FOR UPDATE`, row.requestId);
          if (await contactRestricted(db, row.creditoId)) {
            guardCode = "COLLECTION_CONTACT_RESTRICTED";
          } else if (!current || !active(current) || !credit || /^(ANULAD[OA]|CANCELAD[OA])$/i.test(credit.estado)
            || current.notification?.status === "CANCELLED" || current.notification?.leaseToken !== notification.leaseToken
            || !current.notification.leaseUntil || new Date(current.notification.leaseUntil) <= now()) {
            guardCode = "COMPLIANCE_RESTRICTION_INACTIVE";
          } else if (current.breachedOn === null || current.enabledOn === null || day(current.breachedOn) !== notification.breachedOn
            || day(current.enabledOn) !== notification.enabledOn || current.restrictionDays !== notification.restrictionDays) {
            guardCode = "COMPLIANCE_NOTIFICATION_CHANGED";
          } else if (normalizeWhatsAppRecipient(credit.clienteTelefono) !== phone || cleanName(credit.clienteNombre) !== name) {
            guardCode = "EXTENSION_CONTACT_CHANGED";
          }
          if (!guardCode && !isMoraComplianceWhatsAppWindow(now())) guardCode = "COMPLIANCE_NOTICE_OUTSIDE_WINDOW";
          if (guardCode) throw new CreditApprovalError(guardCode, "La notificación de incumplimiento cambió antes del envío.", 409);
          return send();
        }) });
        const outbox = await receipt(notification);
        if (result.status === "accepted" || (outbox && accepted.has(outbox.status))) {
          await save(row, { status: "SENT", sentAt: outbox?.acceptedAt ? iso(outbox.acceptedAt) : now().toISOString(), error: null, nextAttemptAt: null });
          report.sent++;
        } else if (result.status === "unknown" || (outbox && ambiguous.has(outbox.status))) {
          await save(row, { status: "PENDING", error: "META_CONFIRMATION_PENDING", nextAttemptAt: new Date(now().getTime() + 60_000).toISOString() });
          report.pending++;
        } else if (guardCode === "COMPLIANCE_NOTICE_OUTSIDE_WINDOW") {
          // The final guard did not call send(): this attempt is known unsent.
          await save(row, { status: "PENDING", error: null, operationKey: null, nextAttemptAt: nextMoraComplianceWhatsAppAttempt(now()) });
          report.pending++;
        } else {
          const inactive = guardCode === "COMPLIANCE_RESTRICTION_INACTIVE" || guardCode === "COLLECTION_CONTACT_RESTRICTED";
          const delay = Math.min(3600, 60 * 2 ** Math.min(notification.attempts, 6));
          await save(row, { status: inactive ? "CANCELLED" : "FAILED", error: guardCode || result.code,
            operationKey: outbox?.wamid ? notification.operationKey : null,
            nextAttemptAt: outbox?.wamid || guardCode ? null : nextMoraComplianceWhatsAppAttempt(new Date(now().getTime() + delay * 1000)) });
          if (inactive) report.cancelled++; else report.failed++;
        }
      } catch {
        // Preserve the attempt identity whenever a provider or persistence outcome is unknown.
        await save(row, { status: "PENDING", error: "META_CONFIRMATION_PENDING", nextAttemptAt: new Date(now().getTime() + 60_000).toISOString() });
        report.pending++;
      }
    }
    return report;
  }
  return { run };
}

export async function runMoraExtensionComplianceWhatsApp(options: { limit?: number } = {}) {
  const { ensureMoraExceptionRequestSchema } = await import("@/lib/mora-exception-schema");
  await ensureMoraExceptionRequestSchema();
  const { default: database } = await import("@/lib/prisma");
  return createMoraExtensionComplianceWhatsAppService({ database }).run(options);
}
