import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { prepareApprovalCallFile, APPROVAL_CALL_MAX_BYTES } from "./credit-approval-call-file";

export const DAPTA_VOICE_RECORDINGS_API_ORIGIN = "https://developers.dapta.ai";
export type DaptaWelcomeRecordingProviderCode = "CONFIGURATION" | "AUTHENTICATION" | "RATE_LIMITED" |
  "CALL_NOT_FOUND" | "RECORDING_NOT_READY" | "CORRELATION" | "INVALID_MEDIA" | "INVALID_RESPONSE" | "NETWORK" | "UNAVAILABLE";
export class DaptaWelcomeRecordingProviderError extends Error {
  constructor(public readonly code: DaptaWelcomeRecordingProviderCode, public readonly retryAt?: number) {
    super(code); this.name = "DaptaWelcomeRecordingProviderError";
  }
}
export type DaptaWelcomeRecordingCallInput = { providerCallId: string; eventId: string; creditId: number; expectedAgentId: string };
export type DaptaWelcomeRecordingCall = { status: "approved" | "not_approved" | "pending"; providerCallId: string };
export type DaptaWelcomeRecordingDownload = { bytes: Uint8Array; fileName: string; mimeType: string; sha256: string; sizeBytes: number };
type Dict = Record<string, unknown>;
type Configuration = { key: string; origins: string[] };
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const CALL_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/;
const MAX_JSON = 1024 * 1024, SIGNED_TTL = 10 * 60_000, CLOCK_SKEW = 60_000;
const object = (value: unknown): value is Dict => value !== null && typeof value === "object" && !Array.isArray(value);
const fail = (code: DaptaWelcomeRecordingProviderCode, retryAt?: number): never => { throw new DaptaWelcomeRecordingProviderError(code, retryAt); };
const RECORDING_FIELDS = ["url", "expires_at", "file_name", "sha256", "size_bytes"];
const hasRecordingFields = (row: Dict) => RECORDING_FIELDS.some(key => Object.hasOwn(row, key));

function unwrap(value: unknown, code: DaptaWelcomeRecordingProviderCode, recordingCallId?: string): Dict {
  if (!object(value)) return fail(code);
  let row = value;
  for (let depth = 0; depth < 3; depth++) {
    if (row.ok === false || row.success === false || (row.error !== undefined && row.error !== null && row.error !== "" && row.error !== false)) return fail(code);
    // The recording endpoint can return signed metadata alongside the associated call.
    if (recordingCallId && hasRecordingFields(row)) {
      if (Object.hasOwn(row, "data")) return fail(code);
      const expected = canonicalCallId(recordingCallId);
      if (Object.hasOwn(row, "call_id") && canonicalCallId(row.call_id) !== expected) return fail("CORRELATION");
      if (Object.hasOwn(row, "call")) {
        const call = row.call;
        if (!object(call) || hasRecordingFields(call)) return fail(code);
        const ids = ["call_id", "id"].filter(key => Object.hasOwn(call, key));
        if (!ids.length || ids.some(key => canonicalCallId(call[key]) !== expected)) return fail("CORRELATION");
      }
      return row;
    }
    const envelopes = ["call", "data"].filter(key => Object.hasOwn(row, key));
    if (!envelopes.length) return row;
    if (envelopes.length !== 1 || !object(row[envelopes[0]])) return fail(code);
    row = row[envelopes[0]] as Dict;
  }
  return fail(code);
}
function aliases(row: Dict, keys: string[], code: DaptaWelcomeRecordingProviderCode): unknown {
  const present = keys.filter(key => Object.hasOwn(row, key));
  if (!present.length || present.some(key => row[key] !== row[present[0]])) return fail(code);
  return row[present[0]];
}
function canonicalCallId(value: unknown) {
  if (typeof value !== "string" || !CALL_ID.test(value)) return fail("CORRELATION");
  const bare = value.startsWith("call_") ? value.slice(5) : value;
  return UUID.test(bare) ? bare.toLowerCase() : value;
}
function expectedHash(value: unknown): Buffer {
  if (typeof value !== "string") return fail("INVALID_MEDIA");
  if (/^[a-f0-9]{64}$/i.test(value)) return Buffer.from(value, "hex");
  if (/^[A-Za-z0-9+/]{43}=$/.test(value)) {
    const bytes = Buffer.from(value, "base64");
    if (bytes.length === 32 && bytes.toString("base64") === value) return bytes;
  }
  return fail("INVALID_MEDIA");
}

/** Private, server-to-server reads only. URLs, keys and provider payloads never leave this adapter. */
export function createDaptaWelcomeRecordingProvider(options: { env?: NodeJS.ProcessEnv; fetch?: typeof fetch; now?: () => number } = {}) {
  const env = options.env ?? process.env, fetcher = options.fetch ?? fetch, now = options.now ?? Date.now;
  const clock = () => { const at = now(); return Number.isSafeInteger(at) && at > 0 && at <= 253_402_300_799_999 ? at : fail("CONFIGURATION"); };
  function configuration(requireOrigins = true): Configuration {
    const key = env.DAPTA_VOICE_RECORDINGS_API_KEY;
    if (typeof key !== "string" || key.length < 16 || key.length > 4096 || /[\s\p{Cc}]/u.test(key)) return fail("CONFIGURATION");
    const raw = env.DAPTA_VOICE_RECORDINGS_MEDIA_ORIGINS;
    const origins: string[] = [];
    if (raw !== undefined) {
      if (!raw || raw.length > 4096) return fail("CONFIGURATION");
      for (const part of raw.split(",")) {
        const item = part.trim(); let url: URL;
        try { url = new URL(item); } catch { return fail("CONFIGURATION"); }
        if (url.protocol !== "https:" || !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(url.hostname) ||
          url.hostname === "localhost" || /^[\d.]+$/.test(url.hostname) || !url.hostname.includes(".") ||
          url.port || url.username || url.password || url.search || url.hash || url.pathname !== "/" ||
          (item !== url.origin && item !== `${url.origin}/`)) return fail("CONFIGURATION");
        origins.push(url.origin);
      }
    }
    if (origins.length > 16 || (requireOrigins && !origins.length)) return fail("CONFIGURATION");
    clock(); return { key, origins: [...new Set(origins)].sort() };
  }
  function unchanged(cfg: Configuration, requireOrigins = true) {
    const current = configuration(requireOrigins);
    if (current.key !== cfg.key || current.origins.join(",") !== cfg.origins.join(",")) return fail("CONFIGURATION");
  }
  function retryAt(response: Response) {
    const at = clock(), header = response.headers.get("retry-after");
    const seconds = header && /^\d{1,8}$/.test(header) ? Number(header) * 1000 : NaN;
    const date = header && header.length <= 100 ? Date.parse(header) - at : NaN;
    const delay = Number.isFinite(seconds) ? seconds : Number.isFinite(date) ? date : 60_000;
    return at + Math.min(86_400_000, Math.max(5_000, delay));
  }
  async function request(url: URL, cfg: Configuration, media: boolean, missing: DaptaWelcomeRecordingProviderCode,
    max: number, expiresAt?: number): Promise<{ response: Response; bytes: Buffer }> {
    unchanged(cfg, media);
    if (expiresAt !== undefined && expiresAt <= clock() + 5_000) return fail("RECORDING_NOT_READY", clock() + 60_000);
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new DaptaWelcomeRecordingProviderError("NETWORK")); }, media ? 30_000 : 10_000); });
    const work = (async () => {
      const headers: Record<string, string> = {
        Accept: media ? "audio/*, application/octet-stream" : "application/json",
        "Accept-Encoding": "identity",
      };
      if (!media) headers.Authorization = `Bearer ${cfg.key}`;
      const response = await fetcher(url, {
        method: "GET", redirect: "error", cache: "no-store", signal: controller.signal, headers,
      });
      if (response.redirected || (response.url && new URL(response.url).href !== url.href) || (response.status >= 300 && response.status < 400)) return fail(media ? "INVALID_MEDIA" : "INVALID_RESPONSE");
      if (!response.ok) {
        void response.body?.cancel().catch(() => undefined);
        if (response.status === 429) return fail("RATE_LIMITED", retryAt(response));
        if (!media && [401, 403].includes(response.status)) return fail("AUTHENTICATION");
        if (media && [401, 403, 404, 410].includes(response.status)) return fail("RECORDING_NOT_READY", clock() + 60_000);
        if (response.status === 404) return fail(missing);
        if (response.status >= 500) return fail("UNAVAILABLE");
        if ([409, 425].includes(response.status) && missing === "RECORDING_NOT_READY") return fail(missing);
        return fail(media ? "INVALID_MEDIA" : "INVALID_RESPONSE");
      }
      if (response.status !== 200) return fail(media ? "INVALID_MEDIA" : "INVALID_RESPONSE");
      // Fetch decodes compressed bodies while leaving the encoded length in the headers.
      const contentEncoding = response.headers.get("content-encoding")?.trim().toLowerCase();
      const length = !contentEncoding || contentEncoding === "identity" ? response.headers.get("content-length") : null;
      if (length !== null && (!/^\d{1,10}$/.test(length) || Number(length) > max)) {
        void response.body?.cancel().catch(() => undefined); return fail(media ? "INVALID_MEDIA" : "INVALID_RESPONSE");
      }
      const reader = response.body?.getReader(); if (!reader) return fail(media ? "INVALID_MEDIA" : "INVALID_RESPONSE");
      const parts: Uint8Array[] = []; let size = 0;
      const cancel = () => { void reader.cancel().catch(() => undefined); };
      controller.signal.addEventListener("abort", cancel, { once: true });
      try {
        for (;;) {
          if (controller.signal.aborted) return fail("NETWORK");
          const part = await reader.read();
          if (controller.signal.aborted) return fail("NETWORK");
          if (part.done) break;
          size += part.value.byteLength;
          if (size > max) { cancel(); return fail(media ? "INVALID_MEDIA" : "INVALID_RESPONSE"); }
          parts.push(part.value);
        }
      } finally { controller.signal.removeEventListener("abort", cancel); reader.releaseLock(); }
      if (!size || (length !== null && Number(length) !== size)) return fail(media ? "INVALID_MEDIA" : "INVALID_RESPONSE");
      unchanged(cfg, media); return { response, bytes: Buffer.concat(parts, size) };
    })();
    try { return await Promise.race([work, deadline]); }
    catch (error) { if (error instanceof DaptaWelcomeRecordingProviderError) throw error; return fail("NETWORK"); }
    finally { clearTimeout(timer); }
  }
  async function json(providerCallId: string, recording = false) {
    if (!CALL_ID.test(providerCallId)) return fail("CORRELATION");
    const cfg = configuration(recording), url = new URL(`/v1/calls/${encodeURIComponent(providerCallId)}${recording ? "/recording" : ""}`, DAPTA_VOICE_RECORDINGS_API_ORIGIN);
    const { response, bytes } = await request(url, cfg, false, recording ? "RECORDING_NOT_READY" : "CALL_NOT_FOUND", MAX_JSON);
    if (!/^application\/(?:[\w.+-]+\+)?json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")) return fail(recording ? "INVALID_MEDIA" : "INVALID_RESPONSE");
    let value: unknown;
    try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { return fail(recording ? "INVALID_MEDIA" : "INVALID_RESPONSE"); }
    return { cfg, row: unwrap(value, recording ? "INVALID_MEDIA" : "INVALID_RESPONSE", recording ? providerCallId : undefined) };
  }
  return {
    status(): { configured: boolean; reason: "CONFIGURATION" | null } {
      try { configuration(); return { configured: true, reason: null }; } catch { return { configured: false, reason: "CONFIGURATION" }; }
    },
    async readCall(input: DaptaWelcomeRecordingCallInput): Promise<DaptaWelcomeRecordingCall> {
      if (!input || !UUID.test(input.eventId) || !UUID.test(input.expectedAgentId) || !Number.isSafeInteger(input.creditId) || input.creditId <= 0) return fail("CORRELATION");
      const { row } = await json(input.providerCallId);
      const ids = ["call_id", "id"].filter(key => Object.hasOwn(row, key));
      if (!ids.length || ids.some(key => canonicalCallId(row[key]) !== canonicalCallId(input.providerCallId)) ||
        (row.agent_id !== input.expectedAgentId && row.agent_id !== `agent_${input.expectedAgentId}`)) return fail("CORRELATION");
      const variableKeys = ["dynamic_variables", "llm_dynamic_variables"].filter(key => Object.hasOwn(row, key));
      if (!variableKeys.length || variableKeys.some(key => !object(row[key]) || (row[key] as Dict).event_id !== input.eventId ||
        (row[key] as Dict).credito_id !== String(input.creditId))) return fail("CORRELATION");
      const status = aliases(row, ["call_status", "status"], "INVALID_RESPONSE");
      if (typeof status !== "string" || !status || status.length > 64) return fail("INVALID_RESPONSE");
      if (!["ended", "completed", "finished"].includes(status.toLowerCase())) return { status: "pending", providerCallId: input.providerCallId };
      if (row.call_analysis === undefined || row.call_analysis === null) return { status: "pending", providerCallId: input.providerCallId };
      if (!object(row.call_analysis)) return fail("INVALID_RESPONSE");
      const successful = row.call_analysis.call_successful;
      if (successful === undefined || successful === null) return { status: "pending", providerCallId: input.providerCallId };
      if (typeof successful !== "boolean") return fail("INVALID_RESPONSE");
      return { status: successful ? "approved" : "not_approved", providerCallId: input.providerCallId };
    },
    async download(input: { providerCallId: string }): Promise<DaptaWelcomeRecordingDownload> {
      const { cfg, row } = await json(input.providerCallId, true);
      const size = row.size_bytes, name = row.file_name;
      if (!Number.isSafeInteger(size) || Number(size) <= 0 || Number(size) > APPROVAL_CALL_MAX_BYTES || typeof name !== "string" ||
        name.length > 160 || !name || name !== name.trim() || name.startsWith(".") || /[/\\\p{Cc}\p{Cf}]/u.test(name) || !/\.(mp3|m4a|mp4|ogg|wav)$/i.test(name)) return fail("INVALID_MEDIA");
      const hash = expectedHash(row.sha256);
      if (typeof row.expires_at !== "string" || row.expires_at.length > 40 || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(row.expires_at)) return fail("INVALID_MEDIA");
      const expiry = Date.parse(row.expires_at), at = clock();
      if (!Number.isFinite(expiry) || expiry > at + SIGNED_TTL + CLOCK_SKEW) return fail("INVALID_MEDIA");
      if (expiry <= at + 5_000) return fail("RECORDING_NOT_READY", at + 60_000);
      let url: URL;
      try { if (typeof row.url !== "string" || row.url.length > 8192 || /[\u0000-\u0020\u007f]/.test(row.url)) return fail("INVALID_MEDIA"); url = new URL(row.url); } catch { return fail("INVALID_MEDIA"); }
      if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash || !cfg.origins.includes(url.origin)) return fail("INVALID_MEDIA");
      if ((row.url as string).match(/^https:\/\/([^/?#]*)/i)?.[1].toLowerCase() !== url.hostname) return fail("INVALID_MEDIA");
      const { bytes, response } = await request(url, cfg, true, "RECORDING_NOT_READY", Number(size), expiry);
      if (bytes.length !== size || !timingSafeEqual(createHash("sha256").update(bytes).digest(), hash)) return fail("INVALID_MEDIA");
      let prepared: Awaited<ReturnType<typeof prepareApprovalCallFile>>;
      try { prepared = await prepareApprovalCallFile(bytes, name); } catch { return fail("INVALID_MEDIA"); }
      const mime = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
      if (mime !== prepared.mimeType && mime !== "application/octet-stream") return fail("INVALID_MEDIA");
      unchanged(cfg);
      return { bytes: prepared.bytes, fileName: prepared.fileName, mimeType: prepared.mimeType, sha256: prepared.sha256, sizeBytes: prepared.sizeBytes };
    },
  };
}
