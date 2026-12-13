import "server-only";

export type MetaRateLimitScope = { wabaId: string };
export type MetaRateLimitHeaders = Headers | Readonly<Record<string, string | undefined>>;
export type MetaRateLimitObservation = { status: number; code: number | string | null; headers?: MetaRateLimitHeaders };
export type MetaRateLimitInfo = { limited: boolean; retryAt: number | null };
export type MetaRateLimitQuery = { $queryRawUnsafe: <T = unknown>(sql: string, ...values: unknown[]) => Promise<T> };
export type MetaRateLimitDatabase = MetaRateLimitQuery & {
  $transaction: <T>(run: (db: MetaRateLimitQuery) => Promise<T>, options: { isolationLevel: "ReadCommitted"; timeout: number; maxWait: number }) => Promise<T>;
};
export class MetaRateLimitError extends Error {
  readonly code = "META_RATE_LIMITED";
  constructor(public readonly retryAt: number) { super("META_RATE_LIMITED"); this.name = "MetaRateLimitError"; }
}
export class MetaRateLimitStorageError extends Error {
  readonly code = "META_RATE_LIMIT_STORAGE_FAILED";
  constructor() { super("META_RATE_LIMIT_STORAGE_FAILED"); this.name = "MetaRateLimitStorageError"; }
}

const HOUR = 3_600_000, DAY = 24 * HOUR, MIN_HINT = 60_000;
const MAX_AT = Date.parse("9999-12-31T23:59:59.999Z");
const rateCodes = new Set([4, 17, 32, 613, 429, 80007, 80008, 130429, 131048, 131056]);
type Row = { retryAt: Date | string; episodeStartedAt: Date | string; strikes: number };
function wabaKey(scope: MetaRateLimitScope) {
  if (!scope || typeof scope.wabaId !== "string" || !/^\d{5,30}$/.test(scope.wabaId)) throw new Error("INVALID_META_RATE_LIMIT_SCOPE");
  return scope.wabaId;
}
function clock(now: () => number) {
  const at = now();
  if (!Number.isSafeInteger(at) || at < 0 || at > MAX_AT - DAY) throw new MetaRateLimitStorageError();
  return at;
}
function timestamp(value: Date | string) {
  const at = new Date(value).getTime();
  if (!Number.isSafeInteger(at) || at < 0 || at > MAX_AT) throw new MetaRateLimitStorageError();
  return at;
}
function header(headers: MetaRateLimitHeaders | undefined, key: string): string | null {
  try {
    if (!headers) return null;
    if (typeof (headers as Headers).get === "function") return (headers as Headers).get(key);
    const entry = Object.entries(headers).find(([name]) => name.toLowerCase() === key);
    return typeof entry?.[1] === "string" ? entry[1] : null;
  } catch { return null; }
}
function delayAt(at: number, delay: number): number | null {
  if (!Number.isFinite(delay) || delay <= 0) return null;
  const next = at + Math.max(MIN_HINT, Math.ceil(delay));
  return Number.isSafeInteger(next) && next <= MAX_AT ? next : null;
}
function providerRetryAt(headers: MetaRateLimitHeaders | undefined, at: number): number | null {
  let retryAt: number | null = null;
  const retry = header(headers, "retry-after")?.trim();
  if (retry && retry.length <= 128) {
    const seconds = /^\d+$/.test(retry) ? Number(retry) : null;
    retryAt = seconds !== null ? delayAt(at, seconds * 1000) : delayAt(at, Date.parse(retry) - at);
  }
  const usage = header(headers, "x-business-use-case-usage");
  if (usage && usage.length <= 65_536) {
    try {
      const parsed: unknown = JSON.parse(usage);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const entries of Object.values(parsed).slice(0, 32)) {
          if (!Array.isArray(entries)) continue;
          for (const entry of entries.slice(0, 32)) {
            const minutes: unknown = entry && typeof entry === "object" ? entry.estimated_time_to_regain_access : null;
            // Meta documents this BUC estimate in MINUTES, not seconds.
            const next = typeof minutes === "number" ? delayAt(at, minutes * 60_000) : null;
            if (next !== null) retryAt = Math.max(retryAt ?? 0, next);
          }
        }
      }
    } catch { /* A malformed hint never turns a real rate rejection into permission to send. */ }
  }
  return retryAt;
}
function rateCode(input: MetaRateLimitObservation): string | null {
  if (!Number.isInteger(input.status) || input.status < 400 || input.status >= 500) return null;
  const code = typeof input.code === "number" ? input.code
    : typeof input.code === "string" && /^\d{1,7}$/.test(input.code) ? Number(input.code) : null;
  if (code !== null && Number.isSafeInteger(code) && rateCodes.has(code)) return String(code);
  return input.status === 429 ? "HTTP_429" : null;
}
export function isMetaRateLimitResponse(status: number, code: number | string | null): boolean {
  return rateCode({ status, code }) !== null;
}
export type MetaRateLimitGuard = ReturnType<typeof createMetaRateLimitGuard>;

/** No network, POST retries or runtime DDL. Call observe only for a validated Meta rejection. */
export function createMetaRateLimitGuard(database: MetaRateLimitDatabase, options: { now?: () => number } = {}) {
  const now = options.now ?? Date.now;
  return {
    async assertAllowed(scope: MetaRateLimitScope): Promise<void> {
      const wabaId = wabaKey(scope), at = clock(now);
      let rows: Array<{ retryAt: Date | string }>;
      try { rows = await database.$queryRawUnsafe(`SELECT "retryAt" FROM "WhatsAppMetaRateLimit" WHERE "wabaId"=$1`, wabaId); }
      catch { throw new MetaRateLimitStorageError(); }
      if (rows.length > 1) throw new MetaRateLimitStorageError();
      if (rows[0]) {
        const retryAt = timestamp(rows[0].retryAt);
        if (retryAt > at) throw new MetaRateLimitError(retryAt);
      }
    },
    async observe(scope: MetaRateLimitScope, input: MetaRateLimitObservation): Promise<MetaRateLimitInfo> {
      const wabaId = wabaKey(scope), code = rateCode(input);
      // This no-op result must not replace assertAllowed before the next request.
      if (!code) return { limited: false, retryAt: null };
      try {
        return await database.$transaction(async db => {
          await db.$queryRawUnsafe(`SELECT pg_advisory_xact_lock(hashtextextended($1,0))::text`, `finserpay:whatsapp-meta-rate-limit:${wabaId}`);
          const [prior] = await db.$queryRawUnsafe<Row[]>(`SELECT "retryAt","episodeStartedAt",strikes FROM "WhatsAppMetaRateLimit" WHERE "wabaId"=$1 FOR UPDATE`, wabaId);
          const at = clock(now), previousAt = prior ? timestamp(prior.retryAt) : null;
          if (prior && (!Number.isSafeInteger(prior.strikes) || prior.strikes < 1 || prior.strikes > 6)) throw new MetaRateLimitStorageError();
          const ongoing = previousAt !== null && previousAt > at;
          // A full quiet day AFTER the previous cooldown resets the fallback.
          const strikes = ongoing ? prior!.strikes : prior && at < previousAt! + DAY ? Math.min(6, prior.strikes + 1) : 1;
          const hint = providerRetryAt(input.headers, at);
          const retryAt = ongoing ? Math.max(previousAt!, hint ?? 0) : hint ?? at + Math.min(DAY, HOUR * 2 ** (strikes - 1));
          const episodeStartedAt = ongoing ? timestamp(prior!.episodeStartedAt) : at;
          await db.$queryRawUnsafe(`INSERT INTO "WhatsAppMetaRateLimit"("wabaId","retryAt","episodeStartedAt",strikes,"lastCode","lastObservedAt","createdAt","updatedAt")
            VALUES($1,$2::timestamptz,$3::timestamptz,$4,$5,$6::timestamptz,$6::timestamptz,$6::timestamptz)
            ON CONFLICT("wabaId") DO UPDATE SET "retryAt"=GREATEST("WhatsAppMetaRateLimit"."retryAt",EXCLUDED."retryAt"),
              "episodeStartedAt"=EXCLUDED."episodeStartedAt",strikes=EXCLUDED.strikes,"lastCode"=EXCLUDED."lastCode",
              "lastObservedAt"=EXCLUDED."lastObservedAt","updatedAt"=EXCLUDED."updatedAt" RETURNING "wabaId"`,
          wabaId, new Date(retryAt).toISOString(), new Date(episodeStartedAt).toISOString(), strikes, code, new Date(at).toISOString());
          return { limited: true, retryAt };
        }, { isolationLevel: "ReadCommitted", timeout: 10_000, maxWait: 5_000 });
      } catch { throw new MetaRateLimitStorageError(); }
    },
  };
}
