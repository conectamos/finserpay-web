import "server-only";
import { createHash } from "node:crypto";
import { META_AUTOMATION_SCOPE } from "./whatsapp-automation-meta-config";
import type { AttentionDatabase } from "./atencion-storage";
import { createMetaRateLimitGuard, isMetaRateLimitResponse, MetaRateLimitError, MetaRateLimitStorageError } from "./whatsapp-meta-rate-limit";

export const PAYMENT_APPLIED_RECEIPT_TEMPLATE_NAME = "recibo_pago_finserpay_v2";
export const PAYMENT_APPLIED_RECEIPT_TEMPLATE_LANGUAGE = "es";
export const PAYMENT_APPLIED_RECEIPT_TEMPLATE_BODY = "💚 *¡GRACIAS POR SU PAGO!*\n\nLe confirmamos que su pago ha sido registrado exitosamente en nuestro sistema. ✅\n\nAgradecemos su compromiso y puntualidad. Recuerde que mantener su crédito al día le permite conservar un buen historial con nosotros y acceder a futuras oportunidades de financiación.\n\n¡Gracias por confiar en nosotros!\n\n*FINSER PAY*\nSeguimos creciendo contigo.";
const SENDER = "573124085562", VERSION = "v25.0", MAX_PDF = 16 * 1024 * 1024, MAX_JSON = 1024 * 1024;
const numericId = /^\d{5,30}$/, wamid = /^wamid\.[A-Za-z0-9_+/=.-]{1,500}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const fileNameValid = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._ -]{0,143}\.pdf$/i.test(value);
type Dict = Record<string, unknown>;
const dict = (value: unknown): Dict => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Dict : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const templateBody = (value: unknown) => typeof value === "string" ? value.replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").replace(/[ \t\n]+$/, "") : null;
type Configuration = { token: string; fingerprint: string };
export class PaymentAppliedReceiptProviderError extends Error {
  constructor(public code: string, public uncertain = false, public retryAt?: number) { super(code); this.name = "PaymentAppliedReceiptProviderError"; }
}
function fail(code: string, uncertain = false): never { throw new PaymentAppliedReceiptProviderError(code, uncertain); }

/** Dedicated approved receipt template. No OTP/settlement credentials or public PDF URLs. */
export function createPaymentAppliedReceiptProvider(options: {
  env?: NodeJS.ProcessEnv; fetcher?: typeof fetch; now?: () => Date | number;
  database?: AttentionDatabase; rateLimit?: ReturnType<typeof createMetaRateLimitGuard>;
} = {}) {
  const env = options.env ?? process.env, fetcher = options.fetcher ?? fetch;
  const now = () => { const value = options.now?.() ?? Date.now(); return value instanceof Date ? value.getTime() : value; };
  const uploads = new Map<string, { fingerprint: string; fileName: string; at: number }>();
  let verified: { fingerprint: string; until: number } | undefined;
  let verifying: { fingerprint: string; promise: Promise<void> } | undefined;
  let rateLimit = options.rateLimit ?? (options.database ? createMetaRateLimitGuard(options.database, { now }) : undefined);
  async function guard() {
    // All production callers share the durable WABA cooldown. A provider created
    // without a database still fails closed if the application DB is unavailable.
    rateLimit ??= createMetaRateLimitGuard((await import("./prisma")).default as unknown as AttentionDatabase, { now });
    return rateLimit;
  }
  async function assertAllowed() {
    try { await (await guard()).assertAllowed(META_AUTOMATION_SCOPE); }
    catch (error) {
      if (error instanceof MetaRateLimitError) throw new PaymentAppliedReceiptProviderError(error.code, false, error.retryAt);
      return fail("META_RATE_LIMIT_STORAGE_FAILED");
    }
  }
  function configuration(): Configuration {
    const token = env.WHATSAPP_ATTENTION_ACCESS_TOKEN;
    if (env.PAYMENT_APPLIED_RECEIPT_ENABLED !== "true" || env.WHATSAPP_ATTENTION_SEND_ENABLED !== "true" ||
      env.WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED !== "true" || env.WHATSAPP_GRAPH_API_VERSION !== VERSION ||
      env.WHATSAPP_ATTENTION_PHONE_NUMBER_ID !== META_AUTOMATION_SCOPE.phoneNumberId ||
      env.WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID !== META_AUTOMATION_SCOPE.wabaId ||
      typeof token !== "string" || token.length < 16 || token.length > 4096 || /[\s\p{Cc}]/u.test(token) || !Number.isFinite(now()))
      return fail("PAYMENT_RECEIPT_NOT_CONFIGURED");
    return { token, fingerprint: createHash("sha256").update(token).digest("hex") };
  }
  function unchanged(cfg: Configuration) {
    if (configuration().fingerprint !== cfg.fingerprint) fail("PAYMENT_RECEIPT_CONFIG_CHANGED");
  }
  async function request(cfg: Configuration, path: string, query: Record<string, string> = {}, body?: Dict | FormData, sending = false, beforePost?: () => Promise<void>): Promise<Dict> {
    unchanged(cfg);
    await assertAllowed();
    const url = new URL(`https://graph.facebook.com/${VERSION}/${path}`);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    const headers: Record<string, string> = { Authorization: `Bearer ${cfg.token}` };
    if (body && !(body instanceof FormData)) headers["Content-Type"] = "application/json";
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined;
    let messageStarted = false;
    let knownRejection: PaymentAppliedReceiptProviderError | undefined;
    const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => {
      controller.abort(); reject(knownRejection ?? new PaymentAppliedReceiptProviderError("META_TIMEOUT", messageStarted));
    }, 8000); });
    const work = (async () => {
      if (beforePost) {
        if (controller.signal.aborted) return fail("META_TIMEOUT");
        try { await beforePost(); } catch { return fail("RECEIPT_SEND_GUARD_REJECTED"); }
        unchanged(cfg);
      }
      if (controller.signal.aborted) return fail("META_TIMEOUT");
      messageStarted = sending;
      const response = await fetcher(url, { method: body ? "POST" : "GET", headers, ...(body ? { body: body instanceof FormData ? body : JSON.stringify(body) } : {}),
        redirect: "error", cache: "no-store", signal: controller.signal });
      if (Number(response.headers.get("content-length") || 0) > MAX_JSON) fail("META_RESPONSE_TOO_LARGE", sending);
      const reader = response.body?.getReader(); if (!reader) fail("META_INVALID_RESPONSE", sending);
      const parts: Uint8Array[] = []; let size = 0;
      try { for (;;) { const part = await reader.read(); if (part.done) break; size += part.value.length;
        if (size > MAX_JSON) { void reader.cancel().catch(() => undefined); fail("META_RESPONSE_TOO_LARGE", sending); } parts.push(part.value); } }
      finally { reader.releaseLock(); }
      let parsed: Dict;
      try { const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts, size)));
        if (!value || typeof value !== "object" || Array.isArray(value)) fail("META_INVALID_RESPONSE", sending); parsed = value as Dict; }
      catch {
        // An HTTP 429 from this fixed Graph endpoint is a rate rejection even
        // when the edge returns HTML. Other malformed 4xx remain ambiguous.
        if (response.status !== 429) return fail("META_INVALID_RESPONSE", sending);
        parsed = {};
      }
      if (!response.ok) {
        const error = dict(parsed.error);
        const rejected = response.status >= 400 && response.status < 500 && Number.isSafeInteger(error.code) && Number(error.code) > 0;
        const responseCode = typeof error.code === "number" || typeof error.code === "string" ? error.code : null;
        const rateRejected = isMetaRateLimitResponse(response.status, responseCode);
        // Once Meta has explicitly rejected the POST, a slow cooldown write
        // cannot turn that known rejection into an ambiguous send timeout.
        if (rateRejected) knownRejection = new PaymentAppliedReceiptProviderError("META_RATE_LIMITED", false, now() + 3600000);
        else if (rejected) knownRejection = new PaymentAppliedReceiptProviderError(Number(error.code) === 133010 ? "META_PHONE_NOT_REGISTERED" : "META_REJECTED");
        try {
          const limited = await (await guard()).observe(META_AUTOMATION_SCOPE, { status: response.status, code: responseCode, headers: response.headers });
          if (limited.limited) throw new PaymentAppliedReceiptProviderError("META_RATE_LIMITED", false, limited.retryAt ?? undefined);
        } catch (failure) {
          if (failure instanceof PaymentAppliedReceiptProviderError) throw failure;
          if (failure instanceof MetaRateLimitError) throw new PaymentAppliedReceiptProviderError(failure.code, false, failure.retryAt);
          if (failure instanceof MetaRateLimitStorageError && rateRejected)
            throw new PaymentAppliedReceiptProviderError("META_RATE_LIMITED", false, now() + 3600000);
          // This response was a definite rejection, never a successful message.
          if (rejected) throw new PaymentAppliedReceiptProviderError("META_REJECTED");
          return fail("META_HTTP_ERROR", sending);
        }
        const code = rejected ? Number(error.code) === 133010 ? "META_PHONE_NOT_REGISTERED" : "META_REJECTED" : "META_HTTP_ERROR";
        fail(code, sending && !rejected);
      }
      if (parsed.error || parsed.ok === false || parsed.success === false) fail("META_INVALID_RESPONSE", sending);
      unchanged(cfg); return parsed;
    })();
    try { return await Promise.race([work, deadline]); }
    catch (error) {
      if (error instanceof PaymentAppliedReceiptProviderError) {
        if (messageStarted && !error.uncertain && !["META_REJECTED", "META_PHONE_NOT_REGISTERED", "META_RATE_LIMITED"].includes(error.code)) return fail(error.code, true);
        throw error;
      }
      return fail("META_UNAVAILABLE", messageStarted);
    }
    finally { if (timer) clearTimeout(timer); controller.abort(); }
  }
  async function catalogue(cfg: Configuration, endpoint: string, query: Record<string, string>) {
    const values: Dict[] = [], cursors = new Set<string>(); let after = "";
    for (let page = 0; page < 10; page++) {
      const result = await request(cfg, endpoint, { ...query, limit: "100", ...(after ? { after } : {}) });
      if (!Array.isArray(result.data)) fail("META_INVALID_CATALOGUE");
      values.push(...result.data.map(dict));
      const paging = dict(result.paging); if (!paging.next) return values;
      const next = dict(paging.cursors).after;
      if (typeof next !== "string" || !next || next.length > 2048 || /[\p{Cc}]/u.test(next) || cursors.has(next)) fail("META_CATALOGUE_INCOMPLETE");
      cursors.add(next); after = next;
    }
    return fail("META_CATALOGUE_INCOMPLETE");
  }
  async function verify(cfg: Configuration) {
    await assertAllowed(); unchanged(cfg);
    if (verified?.fingerprint === cfg.fingerprint && verified.until > now() && verified.until - now() <= 60000) return;
    if (verifying?.fingerprint === cfg.fingerprint) return verifying.promise;
    const promise = verifyFresh(cfg);
    verifying = { fingerprint: cfg.fingerprint, promise };
    try { await promise; }
    finally { if (verifying?.promise === promise) verifying = undefined; }
  }
  async function verifyFresh(cfg: Configuration) {
    const matchesPhone = (row: Dict) => row.id === META_AUTOMATION_SCOPE.phoneNumberId && typeof row.display_phone_number === "string" &&
      row.display_phone_number.replace(/[+\s()-]/g, "") === SENDER;
    // Sequential preflight stops immediately on throttling instead of fanning
    // out more calls after the first rejection. Only successful checks are cached.
    const phone = await request(cfg, META_AUTOMATION_SCOPE.phoneNumberId, { fields: "id,display_phone_number" });
    const owned = await catalogue(cfg, `${META_AUTOMATION_SCOPE.wabaId}/phone_numbers`, { fields: "id,display_phone_number" });
    const templates = await catalogue(cfg, `${META_AUTOMATION_SCOPE.wabaId}/message_templates`, { name: PAYMENT_APPLIED_RECEIPT_TEMPLATE_NAME, fields: "id,name,status,language,category,parameter_format,components" });
    if (!matchesPhone(phone) || !owned.some(matchesPhone)) fail("META_SCOPE_MISMATCH");
    const selected = templates.filter(row => row.name === PAYMENT_APPLIED_RECEIPT_TEMPLATE_NAME && row.language === PAYMENT_APPLIED_RECEIPT_TEMPLATE_LANGUAGE);
    if (!selected.length) fail("TEMPLATE_MISSING");
    const template = selected[0], components = list(template.components).map(dict);
    if (selected.length !== 1 || template.status !== "APPROVED" || template.category !== "MARKETING" || template.parameter_format !== "POSITIONAL" ||
      typeof template.id !== "string" || !numericId.test(template.id) || components.length !== 2 ||
      components.filter(part => part.type === "HEADER" && part.format === "DOCUMENT").length !== 1 ||
      components.filter(part => part.type === "BODY" && templateBody(part.text) === PAYMENT_APPLIED_RECEIPT_TEMPLATE_BODY).length !== 1)
      fail("TEMPLATE_NOT_APPROVED");
    unchanged(cfg);
    verified = { fingerprint: cfg.fingerprint, until: now() + 60000 };
  }
  return {
    status() { try { configuration(); return { canSend: true }; } catch { return { canSend: false }; } },
    async prepare(input: { pdf: Uint8Array; fileName: string }): Promise<{ mediaId: string }> {
      const cfg = configuration();
      if (!(input.pdf instanceof Uint8Array) || input.pdf.length < 5 || input.pdf.length > MAX_PDF ||
        Buffer.from(input.pdf.subarray(0, 5)).toString("ascii") !== "%PDF-" || !fileNameValid(input.fileName)) fail("INVALID_RECEIPT_PDF");
      await verify(cfg);
      const form = new FormData(); form.set("messaging_product", "whatsapp"); form.set("type", "application/pdf");
      form.set("file", new Blob([new Uint8Array(input.pdf)], { type: "application/pdf" }), input.fileName);
      const result = await request(cfg, `${META_AUTOMATION_SCOPE.phoneNumberId}/media`, {}, form);
      if (typeof result.id !== "string" || !numericId.test(result.id)) fail("META_INVALID_UPLOAD");
      if (uploads.size >= 100) uploads.clear();
      uploads.set(result.id, { fingerprint: cfg.fingerprint, fileName: input.fileName, at: now() });
      return { mediaId: result.id };
    },
    async send(input: { recipient: string; attemptId: string; mediaId: string; fileName: string; name: string }, beforePost: () => Promise<void>): Promise<{ wamid: string }> {
      const cfg = configuration(), recipient = typeof input.recipient === "string" ? input.recipient.replace(/^\+/, "") : "";
      if (!/^[1-9]\d{6,14}$/.test(recipient) || !uuid.test(input.attemptId) || !numericId.test(input.mediaId) || !fileNameValid(input.fileName) ||
        typeof beforePost !== "function") fail("INVALID_RECEIPT_INPUT");
      await verify(cfg);
      const own = uploads.get(input.mediaId);
      if (own && own.fingerprint === cfg.fingerprint && now() >= own.at && now() - own.at < 60000) {
        if (own.fileName !== input.fileName) fail("INVALID_RECEIPT_MEDIA");
      } else {
        const media = await request(cfg, input.mediaId, { phone_number_id: META_AUTOMATION_SCOPE.phoneNumberId });
        if (media.id !== input.mediaId || media.mime_type !== "application/pdf" || typeof media.file_size !== "number" ||
          !Number.isSafeInteger(media.file_size) || media.file_size < 5 || media.file_size > MAX_PDF) fail("INVALID_RECEIPT_MEDIA");
      }
      unchanged(cfg);
      const result = await request(cfg, `${META_AUTOMATION_SCOPE.phoneNumberId}/messages`, {}, {
        messaging_product: "whatsapp", recipient_type: "individual", to: recipient, type: "template", biz_opaque_callback_data: input.attemptId,
        template: { name: PAYMENT_APPLIED_RECEIPT_TEMPLATE_NAME, language: { code: PAYMENT_APPLIED_RECEIPT_TEMPLATE_LANGUAGE }, components: [
          { type: "header", parameters: [{ type: "document", document: { id: input.mediaId, filename: input.fileName } }] },
        ] },
      }, true, beforePost);
      const messages = list(result.messages).map(dict), contacts = list(result.contacts).map(dict), id = messages[0]?.id;
      if (result.messaging_product !== "whatsapp" || messages.length !== 1 || contacts.length !== 1 ||
        contacts[0].wa_id !== recipient || typeof contacts[0].input !== "string" || contacts[0].input.replace(/^\+/, "") !== recipient ||
        typeof id !== "string" || !wamid.test(id) || result.suppressed === true || result.scheduled === true ||
        (result.errors && (typeof result.errors !== "object" || Object.keys(result.errors).length))) fail("META_INVALID_SEND_RECEIPT", true);
      return { wamid: id };
    },
  };
}
