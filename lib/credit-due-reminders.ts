import { randomUUID } from "node:crypto";
import prisma from "@/lib/prisma";
import { colombiaDateKey } from "@/lib/colombia-date";
import { normalizeColombianMobile } from "@/lib/dapta-welcome";
import { hasActiveMoraMessageProtection } from "@/lib/mora-message-protection";
import { COLLECTION_CONTACT_RESTRICTION_REASON, isCollectionContactRestricted } from "@/lib/collection-contact-restriction";
import { isCollectionMessagePaused } from "@/lib/collection-message-pause-eligibility";
import { isCreditReminderOptedOut } from "@/lib/credit-reminder-opt-out";
import type { AttentionDatabase } from "@/lib/atencion-storage";
import { isMetaAutomationConfigured, sendMetaAutomation, checkMetaAutomationTemplateReady, whatsAppAutomationProvider, type MetaAutomationSender, type MetaAutomationTemplate } from "@/lib/whatsapp-automation-provider";
import {
  getCreditDueReminder,
  isCreditDueReminderDateExcluded,
  isCreditDueReminderWindow,
  type CreditDueReminderCampaign,
  type CreditDueReminderDateAuthorization,
} from "@/lib/credit-due-reminder-policy";

// The ledger identifies an installment/template, never a recipient or webhook credential.
export const CREDIT_DUE_REMINDER_TEMPLATE_KEY = "recordatorio_1_dia_falta_antescuota";
export const CREDIT_DUE_TODAY_REMINDER_TEMPLATE_KEY = "recordatorio_hoyvence_cuota";
export const CREDIT_DUE_TWO_DAYS_REMINDER_TEMPLATE_KEY = "recordatorio_2_dias_antescuota";
const campaignConfig = {
  before_due: {
    templateKey: CREDIT_DUE_REMINDER_TEMPLATE_KEY,
    enabledEnv: "DAPTA_RECORDATORIO_1_DIA_ENABLED",
    webhookEnv: "DAPTA_RECORDATORIO_1_DIA_WEBHOOK_URL",
    template: "1_dia_falta",
  },
  due_today: {
    templateKey: CREDIT_DUE_TODAY_REMINDER_TEMPLATE_KEY,
    enabledEnv: "DAPTA_HOYVENCE_ENABLED",
    webhookEnv: "DAPTA_HOYVENCE_WEBHOOK_URL",
    template: "hoyvence",
  },
  two_days_before_due: {
    templateKey: CREDIT_DUE_TWO_DAYS_REMINDER_TEMPLATE_KEY,
    enabledEnv: "DAPTA_RECORDATORIO_2_DIAS_ENABLED",
    webhookEnv: "DAPTA_RECORDATORIO_2_DIAS_WEBHOOK_URL",
    template: "2dias",
  },
} as const;
const PAGE_SIZE = 250;
const CLAIM_LIFETIME_MS = 90_000;
const SEND_TIMEOUT_MS = 8_000;
const creditSelect = {
  id: true,
  clienteNombre: true,
  clienteTelefono: true,
  clienteDocumento: true,
  estado: true,
  pazYSalvoEmitidoAt: true,
  planCapitalVigente: true,
  montoCredito: true,
  valorCuota: true,
  plazoMeses: true,
  frecuenciaPago: true,
  fechaPrimerPago: true,
  fechaProximoPago: true,
  abonos: {
    where: { estado: { not: "ANULADO" } },
    select: { valor: true, fechaAbono: true, estado: true },
  },
} as const;

export type CreditDueReminderOptions = {
  campaign?: CreditDueReminderCampaign;
  dryRun?: boolean;
  // A preview may inspect another date. Real dispatch always uses the live clock.
  previewDate?: Date | string;
};
export type CreditDueReminderReport = {
  campaign: CreditDueReminderCampaign;
  provider: "meta" | "dapta" | null;
  ok: boolean;
  dryRun: boolean;
  enabled: boolean;
  configured: boolean;
  inWindow: boolean;
  generatedAt: string;
  today: string;
  templateKey: string;
  readinessCode?: string;
  summary: {
    scanned: number;
    eligible: number;
    invalidPhone: number;
    excluded: number;
    claimed: number;
    accepted: number;
    failed: number;
    unknown: number;
    duplicates: number;
    staleClaims: number;
    revalidatedOut: number;
  };
};
type DispatchResult = {
  status: "ACCEPTED" | "FAILED" | "UNKNOWN";
  code: string;
  httpStatus: number | null;
};
const EXCLUDED_DUE_DATE_CODE = "DUE_DATE_EXCLUDED";
const excludedDueDateResult = (): DispatchResult => ({ status: "FAILED", code: EXCLUDED_DUE_DATE_CODE, httpStatus: null });

function configuredWebhook(value: string | undefined) {
  try {
    const url = new URL(value || "");
    return url.protocol === "https:" && url.hostname === "api.dapta.ai"
      && !url.username && !url.password && !url.port ? url : null;
  } catch { return null; }
}

/** Shared, validated transport configuration for a selected-credit reminder. */
export type CreditDueReminderTransport = {
  provider: "dapta" | "meta"; webhook: URL | null; templateKey: string;
  template: MetaAutomationTemplate; env: NodeJS.ProcessEnv;
  dateAuthorization?: CreditDueReminderDateAuthorization;
};
export function creditDueReminderConfiguration(campaign: CreditDueReminderCampaign, inputEnv: NodeJS.ProcessEnv = process.env, onceAt?: Date): CreditDueReminderTransport | null {
  const env = { ...inputEnv };
  const config = campaignConfig[campaign];
  if (!config || env[config.enabledEnv] !== "true") return null;
  const provider = whatsAppAutomationProvider(env);
  if (!provider) return null;
  // Only the scheduled runner opts in. Manual hoyvence/fechap keep the excluded cut.
  if (provider === "meta" && campaign === "due_today" && onceAt && colombiaDateKey(onceAt) === "2026-12-17"
    && env.CREDIT_DUE_TODAY_ONCE_DATE === "2026-12-17" && env.CREDIT_DUE_TODAY_ONCE_TEMPLATE === "vencehoy") {
    return isMetaAutomationConfigured(env, "vencehoy") ? { provider, webhook: null, templateKey: config.templateKey,
      template: "vencehoy", env, dateAuthorization: { campaign: "due_today", template: "vencehoy", dueDate: "2026-12-17" } } : null;
  }
  if (provider === "meta") return isMetaAutomationConfigured(env, config.template)
    ? { provider, webhook: null, templateKey: config.templateKey, template: config.template, env } : null;
  const webhook = configuredWebhook(env[config.webhookEnv]);
  return webhook ? { provider, webhook, templateKey: config.templateKey, template: config.template, env } : null;
}

export async function sendConfiguredCreditDueReminderOnce(
  config: CreditDueReminderTransport,
  reminder: NonNullable<ReturnType<typeof getCreditDueReminder>>,
  claimId: string,
  options: { fetcher?: typeof fetch; sendMeta?: MetaAutomationSender; beforeSend?: () => Promise<void>;
    withSendGuard?: <T>(send: () => Promise<T>) => Promise<T>; deadlineAt?: number; now?: () => Date } = {},
): Promise<DispatchResult> {
  const at = options.now ?? (() => new Date());
  const onceAllowed = () => config.template !== "vencehoy" || (config.provider === "meta"
    && config.templateKey === CREDIT_DUE_TODAY_REMINDER_TEMPLATE_KEY && config.dateAuthorization?.campaign === "due_today"
    && config.dateAuthorization.template === "vencehoy" && config.dateAuthorization.dueDate === "2026-12-17"
    && reminder.dueDate === "2026-12-17" && colombiaDateKey(at()) === "2026-12-17" && isCreditDueReminderWindow(at(), "due_today"));
  const excluded = () => !onceAllowed() || isCreditDueReminderDateExcluded(reminder.dueDate,
    config.template === "vencehoy" ? config.dateAuthorization : undefined, at());
  if (excluded()) return excludedDueDateResult();
  // Recheck even a previously prepared reminder after transport preflight.
  const withDateGuard = <T>(send: () => Promise<T>): Promise<T> => {
    const guarded = async () => {
      if (excluded()) throw new Error(EXCLUDED_DUE_DATE_CODE);
      return send();
    };
    return options.withSendGuard ? options.withSendGuard(guarded) : guarded();
  };
  if (config.provider === "dapta") {
    await options.beforeSend?.();
    const send = () => sendCreditDueReminderOnce(config.webhook!, reminder, options.fetcher ?? fetch);
    try {
      return await withDateGuard(send);
    } catch (error) {
      if (error instanceof Error && error.message === EXCLUDED_DUE_DATE_CODE) return excludedDueDateResult();
      if (error instanceof Error && error.message === "REMINDER_CHANGED_BEFORE_SEND")
        return { status: "FAILED", code: "REMINDER_CHANGED_BEFORE_SEND", httpStatus: null };
      if (error instanceof Error && error.message === COLLECTION_CONTACT_RESTRICTION_REASON)
        return { status: "FAILED", code: "COLLECTION_CONTACT_RESTRICTED", httpStatus: null };
      throw error;
    }
  }
  try {
    const result = await (options.sendMeta ?? sendMetaAutomation)({
      operationKey: `reminder:${claimId}`, template: config.template, phone: reminder.phone,
      body: config.template === "2dias" || config.template === "vencehoy" ? [reminder.name] : [reminder.name, "FINSER PAY"],
    }, { env: config.env, fetcher: options.fetcher, beforeSend: options.beforeSend,
      withSendGuard: withDateGuard, deadlineAt: options.deadlineAt });
    return { status: result.status === "accepted" ? "ACCEPTED" : result.status === "failed" ? "FAILED" : "UNKNOWN",
      code: result.code, httpStatus: result.httpStatus ?? null };
  } catch (error) {
    if (error instanceof Error && error.message === EXCLUDED_DUE_DATE_CODE) return excludedDueDateResult();
    return { status: "UNKNOWN", code: "META_OUTCOME_UNKNOWN", httpStatus: null };
  }
}

function hasDaptaExecutionError(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(hasDaptaExecutionError);
  const record = value as Record<string, unknown>;
  if (record.ok === false || record.success === false || record.error === true
    || (typeof record.error === "string" && record.error.trim())
    || (record.error && typeof record.error === "object" && Object.keys(record.error).length)) return true;
  return Object.values(record).some(hasDaptaExecutionError);
}

export async function sendCreditDueReminderOnce(
  webhook: URL,
  reminder: NonNullable<ReturnType<typeof getCreditDueReminder>>,
  fetcher: typeof fetch,
): Promise<DispatchResult> {
  if (isCreditDueReminderDateExcluded(reminder.dueDate)) return excludedDueDateResult();
  try {
    const response = await fetcher(webhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        credito_id: String(reminder.creditId),
        telefono: reminder.phone,
        nombre: reminder.name,
        cuota_numero: String(reminder.installmentNumber),
        fecha_vencimiento: reminder.dueDate,
      }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      cache: "no-store",
      redirect: "error",
    });
    if (!response.ok) return { status: "FAILED", code: "HTTP_REJECTED", httpStatus: response.status };
    // HTTP 200 alone does not prove that Dapta executed its WhatsApp node.
    // An explicit {ok:true} (or Dapta's response wrapper) means acceptance, never delivery.
    let payload: unknown;
    try { payload = await response.json(); }
    catch { return { status: "UNKNOWN", code: "UNREADABLE_RESPONSE", httpStatus: response.status }; }
    if (hasDaptaExecutionError(payload)) return { status: "FAILED", code: "FLOW_REJECTED", httpStatus: response.status };
    const record = payload && typeof payload === "object" ? payload as Record<string, unknown> : null;
    const responseBody = record?.response && typeof record.response === "object"
      ? record.response as Record<string, unknown> : null;
    return record?.ok === true || responseBody?.ok === true
      ? { status: "ACCEPTED", code: "FLOW_ACCEPTED", httpStatus: response.status }
      : { status: "UNKNOWN", code: "UNCONFIRMED_RESPONSE", httpStatus: response.status };
  } catch {
    // The provider may already have received the request. Do not retry it.
    return { status: "UNKNOWN", code: "NETWORK_OUTCOME_UNKNOWN", httpStatus: null };
  }
}

export function createCreditDueReminderRunner(deps: {
  database?: typeof prisma;
  now?: () => Date;
  fetcher?: typeof fetch;
  enabled?: (campaign: CreditDueReminderCampaign) => boolean;
  webhookUrl?: (campaign: CreditDueReminderCampaign) => string | undefined;
  env?: NodeJS.ProcessEnv;
  sendMeta?: MetaAutomationSender;
} = {}) {
  const database = deps.database ?? prisma;
  const now = deps.now ?? (() => new Date());
  return async function run(options: CreditDueReminderOptions = {}): Promise<CreditDueReminderReport> {
    const campaign = options.campaign ?? "before_due";
    if (campaign !== "before_due" && campaign !== "due_today" && campaign !== "two_days_before_due") throw new Error("Invalid reminder campaign");
    const config = campaignConfig[campaign];
    const env = { ...(deps.env ?? process.env) };
    const provider = whatsAppAutomationProvider(env);
    const liveNow = now();
    const dryRun = options.dryRun !== false;
    const today = dryRun && options.previewDate ? options.previewDate : liveNow;
    const enabled = deps.enabled ? deps.enabled(campaign) : env[config.enabledEnv] === "true";
    const transport = creditDueReminderConfiguration(campaign, { ...env,
      [config.enabledEnv]: "true", [config.webhookEnv]: deps.webhookUrl ? deps.webhookUrl(campaign) : env[config.webhookEnv] }, liveNow);
    const report: CreditDueReminderReport = {
      campaign, provider, ok: true, dryRun, enabled, configured: Boolean(transport), inWindow: isCreditDueReminderWindow(liveNow, campaign),
      generatedAt: liveNow.toISOString(), today: colombiaDateKey(today), templateKey: config.templateKey,
      summary: { scanned: 0, eligible: 0, invalidPhone: 0, excluded: 0, claimed: 0,
        accepted: 0, failed: 0, unknown: 0, duplicates: 0, staleClaims: 0, revalidatedOut: 0 },
    };
    if (!dryRun && (!enabled || !transport || !report.inWindow)) return report;
    if (!dryRun && transport?.dateAuthorization) {
      const readiness = await checkMetaAutomationTemplateReady(transport.template, { env: transport.env, fetcher: deps.fetcher,
        database: database as unknown as AttentionDatabase, now: () => now().getTime() });
      report.readinessCode = readiness.code;
      if (!readiness.ready) { report.ok = false; report.configured = false; return report; }
    }

    if (!dryRun) {
      // A crashed claimant can never be selected for another attempt.
      report.summary.staleClaims = await database.$executeRawUnsafe(
        `UPDATE "CreditDueReminder" SET "status"='UNKNOWN', "resultCode"='CLAIM_EXPIRED',
          "finishedAt"=$1, "updatedAt"=$1
          WHERE "status"='CLAIMED' AND "claimExpiresAt" <= $1 AND "templateKey"=$2`, liveNow, config.templateKey,
      );
    }
    let cursor = 0;
    for (;;) {
      const credits = await database.credito.findMany({
        where: { id: { gt: cursor } }, orderBy: { id: "asc" }, select: creditSelect, take: PAGE_SIZE,
      });
      if (!credits.length) break;
      for (const credit of credits) {
        // Keyset pagination must progress even when a database adapter misbehaves.
        if (!Number.isSafeInteger(credit.id) || credit.id <= cursor) throw new Error("Invalid reminder scan cursor");
        cursor = credit.id;
        report.summary.scanned += 1;
        if (isCollectionContactRestricted(credit.clienteDocumento, deps.env ?? process.env)
          || await isCollectionMessagePaused(credit, today, { database })) {
          report.summary.excluded += 1;
          continue;
        }
        const candidate = getCreditDueReminder(credit, today, campaign, transport?.dateAuthorization);
        if (!candidate) {
          // Count invalid contacts separately only when all financial conditions qualify.
          const financialCandidate = !normalizeColombianMobile(credit.clienteTelefono)
            ? getCreditDueReminder({ ...credit, clienteTelefono: "3000000000" }, today, campaign, transport?.dateAuthorization) : null;
          if (financialCandidate) report.summary.invalidPhone += 1;
          else report.summary.excluded += 1;
          continue;
        }
        if (await isCreditReminderOptedOut(candidate.phone, credit.clienteDocumento, database)) {
          report.summary.excluded += 1; continue;
        }
        report.summary.eligible += 1;
        if (dryRun) continue;

        const claimId = randomUUID();
        const claim = await database.$transaction(async (tx) => {
          await tx.$queryRawUnsafe(`SELECT "id" FROM "Credito" WHERE "id"=$1 FOR UPDATE`, credit.id);
          const current = await tx.credito.findUnique({ where: { id: credit.id }, select: creditSelect });
          if (current && (isCollectionContactRestricted(current.clienteDocumento, deps.env ?? process.env)
            || await isCollectionMessagePaused(current, now(), { database: tx }))) return "ineligible";
          const claimedAt = now();
          const reminder = current && isCreditDueReminderWindow(claimedAt, campaign) ? getCreditDueReminder(current, claimedAt, campaign, transport?.dateAuthorization) : null;
          if (!reminder || reminder.installmentNumber !== candidate.installmentNumber || reminder.dueDate !== candidate.dueDate) return "ineligible";
          if (await isCreditReminderOptedOut(reminder.phone, current?.clienteDocumento, tx)) return "ineligible";
          const rows = await tx.$queryRawUnsafe<Array<{ id: string }>>(
            `INSERT INTO "CreditDueReminder" ("id","creditoId","numeroCuota","templateKey",
              "fechaVencimiento","status","claimedAt","claimExpiresAt")
             VALUES ($1::uuid,$2,$3,$4,$5::date,'CLAIMED',$6,$7)
             ON CONFLICT ("creditoId","numeroCuota","templateKey") DO NOTHING RETURNING "id"`,
            claimId, reminder.creditId, reminder.installmentNumber, config.templateKey,
            reminder.dueDate, claimedAt, new Date(claimedAt.getTime() + CLAIM_LIFETIME_MS),
          );
          return rows.length ? "claimed" : "duplicate";
        });
        if (claim === "ineligible") { report.summary.revalidatedOut += 1; continue; }
        if (claim === "duplicate") { report.summary.duplicates += 1; continue; }
        report.summary.claimed += 1;

        let result: DispatchResult;
        const active = await database.$queryRawUnsafe<Array<{ id: string; claimExpiresAt: Date | string }>>(
          `SELECT "id","claimExpiresAt" FROM "CreditDueReminder" WHERE "id"=$1::uuid
            AND "status"='CLAIMED' AND "claimExpiresAt">$2`, claimId, now(),
        );
        if (!active.length) result = { status: "UNKNOWN", code: "CLAIM_EXPIRED", httpStatus: null };
        else {
          // Re-read after all claim queries, as close to the network request as possible.
          const current = await database.credito.findUnique({ where: { id: credit.id }, select: creditSelect });
          const validatedAt = now();
          const reminder = current ? getCreditDueReminder(current, validatedAt, campaign, transport?.dateAuthorization) : null;
          const dispatchAt = now();
          if (!reminder || isCollectionContactRestricted(current?.clienteDocumento, deps.env ?? process.env)
            || await isCollectionMessagePaused(current, validatedAt, { database })
            || (reminder && await isCreditReminderOptedOut(reminder.phone, current?.clienteDocumento, database))
            || reminder.installmentNumber !== candidate.installmentNumber || reminder.dueDate !== candidate.dueDate
            || !isCreditDueReminderWindow(dispatchAt, campaign) || new Date(active[0].claimExpiresAt).getTime() <= dispatchAt.getTime()) {
            report.summary.revalidatedOut += 1;
            // This owner knows it never began HTTP. Release only its still-active
            // claim so a rescheduled/unpaid installment can qualify on its new eve.
            // Any UNKNOWN/ACCEPTED/provider-FAILED outcome remains permanently deduplicated.
            const released = await database.$executeRawUnsafe(
              `DELETE FROM "CreditDueReminder" WHERE "id"=$1::uuid AND "status"='CLAIMED'`, claimId,
            );
            if (!released) report.summary.unknown += 1;
            continue;
          }
          let blockedBeforeSend = false;
          result = await sendConfiguredCreditDueReminderOnce(transport!, reminder, claimId, {
            fetcher: deps.fetcher, sendMeta: deps.sendMeta, now,
            ...(provider === "meta" ? { withSendGuard: async <T>(send: () => Promise<T>): Promise<T> => database.$transaction(async tx => {
              // Native outbox.start has committed before entering this guard.
              // Serialize the final policy check and HTTP with payments/prórrogas.
              await tx.$queryRawUnsafe(`SELECT "id" FROM "Credito" WHERE "id"=$1 FOR UPDATE`, credit.id);
              const [owned] = await tx.$queryRawUnsafe<Array<{ claimExpiresAt: Date | string }>>(
                `SELECT "claimExpiresAt" FROM "CreditDueReminder" WHERE "id"=$1::uuid AND "status"='CLAIMED' FOR UPDATE`, claimId);
              const latest = await tx.credito.findUnique({ where: { id: credit.id }, select: creditSelect });
              if (isCollectionContactRestricted(latest?.clienteDocumento, deps.env ?? process.env)
                || await isCollectionMessagePaused(latest, now(), { database: tx })) {
                blockedBeforeSend = true;
                throw new Error(COLLECTION_CONTACT_RESTRICTION_REASON);
              }
              const protectedCredit = latest && await hasActiveMoraMessageProtection(credit.id, latest.clienteDocumento, tx);
              const at = now(); const current = latest && getCreditDueReminder(latest, at, campaign, transport?.dateAuthorization);
              if (current && await isCreditReminderOptedOut(current.phone, latest?.clienteDocumento, tx)) {
                blockedBeforeSend = true; throw new Error("CREDIT_REMINDER_OPTED_OUT");
              }
              if (!owned || protectedCredit || new Date(owned.claimExpiresAt).getTime() <= at.getTime() || !isCreditDueReminderWindow(at, campaign)
                || !current || current.phone !== reminder.phone || current.name !== reminder.name
                || current.installmentNumber !== reminder.installmentNumber || current.dueDate !== reminder.dueDate) {
                blockedBeforeSend = true;
                throw new Error("REMINDER_CHANGED_BEFORE_SEND");
              }
              return send();
            }, { timeout: 15_000 }) } : { withSendGuard: async <T>(send: () => Promise<T>): Promise<T> => database.$transaction(async tx => {
              await tx.$queryRawUnsafe(`SELECT "id" FROM "Credito" WHERE "id"=$1 FOR UPDATE`, credit.id);
              const latest = await tx.credito.findUnique({ where: { id: credit.id }, select: creditSelect });
              if (isCollectionContactRestricted(latest?.clienteDocumento, deps.env ?? process.env)
                || await isCollectionMessagePaused(latest, now(), { database: tx })) {
                blockedBeforeSend = true;
                throw new Error(COLLECTION_CONTACT_RESTRICTION_REASON);
              }
              const current = latest && getCreditDueReminder(latest, now(), campaign, transport?.dateAuthorization);
              if (current && await isCreditReminderOptedOut(current.phone, latest?.clienteDocumento, tx)) {
                blockedBeforeSend = true; throw new Error("CREDIT_REMINDER_OPTED_OUT");
              }
              if (!current || current.installmentNumber !== reminder.installmentNumber || current.dueDate !== reminder.dueDate
                || current.phone !== reminder.phone || current.name !== reminder.name) {
                blockedBeforeSend = true;
                throw new Error("REMINDER_CHANGED_BEFORE_SEND");
              }
              return send();
            }, { timeout: 15_000 }) }),
          });
          if (blockedBeforeSend) {
            report.summary.revalidatedOut += 1;
            if (!await database.$executeRawUnsafe(`DELETE FROM "CreditDueReminder" WHERE "id"=$1::uuid AND "status"='CLAIMED'`, claimId)) report.summary.unknown += 1;
            continue;
          }
        }
        const finishedAt = now();
        // A competing restart may have expired the claim. Keep UNKNOWN conservative.
        const finalized = await database.$executeRawUnsafe(
          `UPDATE "CreditDueReminder" SET "status"=$2,"resultCode"=$3,"httpStatus"=$4,
            "finishedAt"=$5,"updatedAt"=$5 WHERE "id"=$1::uuid AND "status"='CLAIMED'`,
          claimId, result.status, result.code, result.httpStatus, finishedAt,
        );
        if (!finalized || result.status === "UNKNOWN") report.summary.unknown += 1;
        else if (result.status === "ACCEPTED") report.summary.accepted += 1;
        else report.summary.failed += 1;
        if (transport?.dateAuthorization && result.code === "META_RATE_LIMITED") {
          // Keep this known attempt deduplicated; later candidates remain unclaimed
          // so the scheduler can resume only while today's sending window is open.
          report.ok = false; report.configured = false; return report;
        }
      }
    }
    report.ok = report.summary.failed === 0 && report.summary.unknown === 0;
    return report;
  };
}

export const runCreditDueReminders = createCreditDueReminderRunner();
