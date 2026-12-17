import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { META_AUTOMATION_SCOPE } from "./whatsapp-automation-meta-config";

export interface CreditReminderOptOutDb {
  $queryRawUnsafe<T = unknown>(sql: string, ...values: unknown[]): Promise<T>;
}
export type CreditReminderOptOutInput = {
  source: "META" | "DAPTA";
  sourceMessageId: string;
  phone: string;
  messageAt: Date | string;
  conversationId?: string | null;
  /** Only a document independently verified against the current binding, never message/LLM input. */
  document?: string | null;
};
export const CREDIT_REMINDER_OPT_OUT_LABEL = "NO ENVIAR MENSAJES";
const lockKey = "finserpay:credit-reminder-opt-out:write";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const wamid = /^wamid\.[A-Za-z0-9_+/=.-]{1,500}$/;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export class CreditReminderOptOutError extends Error {
  constructor(readonly code: "INVALID_REMINDER_OPT_OUT_INPUT" | "REMINDER_OPT_OUT_EVENT_CONFLICT") {
    super(code); this.name = "CreditReminderOptOutError";
  }
}

/** Exact label only. Punctuation may surround/separate words, but no extra words or negation are inferred. */
export function isCreditReminderOptOutText(value: unknown): boolean {
  if (typeof value !== "string" || value.length > 1000) return false;
  const normalized = value.normalize("NFKC").replace(/\p{P}+/gu, " ").replace(/\s+/gu, " ").trim().toUpperCase();
  return normalized === CREDIT_REMINDER_OPT_OUT_LABEL;
}

function phoneKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^\+?\d+(?:[ .()-]\d+)*$/.test(trimmed)) return null;
  const digits = trimmed.replace(/[+ .()-]/g, "");
  return /^573\d{9}$/.test(digits) ? digits : /^3\d{9}$/.test(digits) ? `57${digits}` : null;
}
function documentHash(value: unknown): string | null {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || !/^\d+(?:(?:[.-]|[ \t\u00a0]+)\d+)*$/.test(value.trim())) return null;
  const document = value.trim().replace(/[.\- \t\u00a0]/g, "");
  return /^\d{5,15}$/.test(document) && !/^0+$/.test(document) ? digest({ document }) : null;
}

/**
 * Invoke inside the verified inbound transaction, after its immutable message was stored/read.
 * This function takes no conversation, credit or payment locks. It never expires or reactivates consent.
 */
export async function recordCreditReminderOptOut(db: CreditReminderOptOutDb, input: CreditReminderOptOutInput): Promise<boolean> {
  const phone = phoneKey(input?.phone);
  const source = input?.source;
  const messageAt = input?.messageAt instanceof Date ? input.messageAt : typeof input?.messageAt === "string" ? new Date(input.messageAt) : null;
  const document = documentHash(input?.document);
  if (!phone || !["META", "DAPTA"].includes(source) || typeof input.sourceMessageId !== "string"
    || !(source === "META" ? wamid.test(input.sourceMessageId) : uuid.test(input.sourceMessageId))
    || !messageAt || !Number.isFinite(messageAt.getTime()) || (input.conversationId != null && !uuid.test(input.conversationId))
    || (input.document != null && input.document !== "" && !document)) throw new CreditReminderOptOutError("INVALID_REMINDER_OPT_OUT_INPUT");
  const at = messageAt.toISOString(), conversationId = input.conversationId ?? null;
  const method = source === "META" ? "META_SIGNED_INBOUND" : "DAPTA_CONFIRMED_INBOUND";
  const fingerprint = digest({ ...META_AUTOMATION_SCOPE, source, sourceMessageId: input.sourceMessageId, phone, document, at, conversationId, method });
  await db.$queryRawUnsafe(`SELECT pg_advisory_xact_lock(hashtextextended($1,0))::text`, lockKey);
  const rows = await db.$queryRawUnsafe<{ id: string }[]>(`INSERT INTO "CreditReminderOptOut"
    (id,"phoneNumberId","wabaId",source,"sourceMessageId",phone,"documentHash","messageAt","conversationId",method,fingerprint)
    VALUES($1::uuid,$2,$3,$4,$5,$6,$7,$8::timestamptz,$9::uuid,$10,$11)
    ON CONFLICT ("phoneNumberId","wabaId",source,"sourceMessageId") DO NOTHING RETURNING id`,
  randomUUID(), META_AUTOMATION_SCOPE.phoneNumberId, META_AUTOMATION_SCOPE.wabaId, source, input.sourceMessageId, phone, document, at, conversationId, method, fingerprint);
  if (rows.length) return true;
  const [existing] = await db.$queryRawUnsafe<{ fingerprint: string }[]>(`SELECT fingerprint FROM "CreditReminderOptOut"
    WHERE "phoneNumberId"=$1 AND "wabaId"=$2 AND source=$3 AND "sourceMessageId"=$4`,
  META_AUTOMATION_SCOPE.phoneNumberId, META_AUTOMATION_SCOPE.wabaId, source, input.sourceMessageId);
  if (!existing || existing.fingerprint !== fingerprint) throw new CreditReminderOptOutError("REMINDER_OPT_OUT_EVENT_CONFLICT");
  return false;
}

/** Fresh fail-closed lookup. Pass the sender transaction to retain the shared fence through final HTTP. */
export async function isCreditReminderOptedOut(phoneInput: unknown, document?: unknown, database?: CreditReminderOptOutDb): Promise<boolean> {
  const phone = phoneKey(phoneInput);
  if (!phone) throw new CreditReminderOptOutError("INVALID_REMINDER_OPT_OUT_INPUT");
  const db = database ?? (await import("./prisma")).default;
  await db.$queryRawUnsafe(`SELECT pg_advisory_xact_lock_shared(hashtextextended($1,0))::text`, lockKey);
  const rows = await db.$queryRawUnsafe<{ id: string }[]>(`SELECT id FROM "CreditReminderOptOut"
    WHERE "phoneNumberId"=$1 AND "wabaId"=$2 AND (phone=$3 OR ($4::text IS NOT NULL AND "documentHash"=$4)) LIMIT 1`,
  META_AUTOMATION_SCOPE.phoneNumberId, META_AUTOMATION_SCOPE.wabaId, phone, documentHash(document));
  return rows.length > 0;
}
