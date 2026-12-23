import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { normalizeWelcomeVoiceDocument, normalizeWelcomeVoiceName } from "./credit-welcome-voice-core";
import { normalizeManualVoicePhone } from "./credit-welcome-voice-phone";
import { approvalCallFileName, prepareApprovalCallFile } from "./credit-approval-call-file";
import { stopAutomaticCreditWelcomeCallsForRecording } from "./credit-welcome-voice-recording";

export type CreditWelcomeRecordingArchiveReader = {
  $queryRawUnsafe<T = unknown>(sql: string, ...values: unknown[]): Promise<T>;
};
export type CreditWelcomeRecordingArchiveDb = CreditWelcomeRecordingArchiveReader & {
  $executeRawUnsafe(sql: string, ...values: unknown[]): Promise<number>;
};
export type CreditWelcomeRecordingArchiveDatabase = CreditWelcomeRecordingArchiveDb & {
  $transaction<T>(run: (db: CreditWelcomeRecordingArchiveDb) => Promise<T>, options: {
    isolationLevel: "ReadCommitted"; timeout: number; maxWait: number;
  }): Promise<T>;
};
export type CreditWelcomeRecordingArchiveClaim = {
  eventId: string; creditId: number; providerCallId: string; leaseToken: string;
  attempts: number; createdAt: Date; sourceResultHash: string; startAt: Date;
};
export type CreditWelcomeRecordingArchiveFile = {
  bytes: Uint8Array; mimeType: string; fileName: string; sha256?: string;
};
export type CreditWelcomeRecordingArchiveMetadata = {
  eventId: string; importedAt: Date | string; mimeType: string; fileName: string; sizeBytes: number; sha256: string;
};
type Row = {
  eventId: string; creditoId: number; providerCallId: string; sourceResultHash: string; sourceSnapshotHash: string;
  eventCreatedAt: Date | string; status: string; leaseToken: string | null; leaseUntil: Date | string | null; attempts: number;
};
type Event = {
  id: string; creditoId: number; providerCallId: string | null; resultHash: string | null; snapshot: unknown;
  createdAt: Date | string; status: string; source: string; identityVerifiedAt: Date | string | null;
  resultCode: string | null; communicationOutcome: string | null;
};
const TX = { isolationLevel: "ReadCommitted" as const, timeout: 15000, maxWait: 10000 };
const WINDOW = 48 * 60 * 60 * 1000, LEASE = 120000, MAX_ATTEMPTS = 12;
// Questions from the customer can coexist with an approved outcome in Dapta.
const ELIGIBLE_RESULT_CODES = ["CALL_COMPLETED", "TERMS_REVIEWED", "CUSTOMER_QUESTIONS"];
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const HASH = /^[a-f0-9]{64}$/;
const validCredit = (id: number) => Number.isSafeInteger(id) && id > 0 && id <= 2147483647;
const instant = (value: Date | string) => new Date(value).getTime();
const reasonCode = (value: string) => /^[A-Z0-9_]{1,64}$/.test(value) ? value : "ARCHIVE_PENDING";
function cutoff(value: Date | string) {
  if (!(value instanceof Date) && typeof value !== "string") return null;
  if (typeof value === "string" && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) return null;
  const date = new Date(value);
  return Number.isFinite(+date) && (typeof value !== "string" || date.toISOString().slice(0, 19) === value.slice(0, 19)) ? date : null;
}
function snapshotHash(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const sorted = (input: unknown, depth: number): unknown => {
    if (depth > 12) throw new Error("INVALID_ARCHIVE_SNAPSHOT");
    if (Array.isArray(input)) return input.map(item => sorted(item, depth + 1));
    if (input && typeof input === "object") return Object.fromEntries(Object.entries(input).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, sorted(item, depth + 1)]));
    return input;
  };
  try {
    const encoded = JSON.stringify(sorted(value, 0));
    return encoded.length <= 200000 ? createHash("sha256").update(encoded).digest("hex") : null;
  } catch { return null; }
}
function eligible(event: Event, startAt: Date, at: Date) {
  return event.status === "COMPLETED" && event.source !== "CONTROLLED_TEST" && !!event.identityVerifiedAt
    && !!event.resultHash && HASH.test(event.resultHash) && !!event.providerCallId
    && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(event.providerCallId)
    && ELIGIBLE_RESULT_CODES.includes(event.resultCode || "")
    && !["OPT_OUT", "NO_ANSWER"].includes(event.communicationOutcome || "")
    && instant(event.createdAt) >= +startAt && instant(event.createdAt) <= +at && +at < instant(event.createdAt) + WINDOW;
}
function owns(row: Row | undefined, claim: CreditWelcomeRecordingArchiveClaim, at: Date) {
  return !!row && row.status === "FETCHING" && row.leaseToken === claim.leaseToken && row.leaseUntil !== null
    && instant(row.leaseUntil) > +at && row.eventId === claim.eventId && row.creditoId === claim.creditId
    && row.providerCallId === claim.providerCallId && row.sourceResultHash === claim.sourceResultHash
    && row.attempts === claim.attempts;
}
async function stopRow(db: CreditWelcomeRecordingArchiveDb, eventId: string, code: string, at: Date) {
  await db.$queryRawUnsafe(`UPDATE "CreditWelcomeRecordingArchive" SET "status"='STOPPED',"reason"=$2,
    "leaseToken"=NULL,"leaseUntil"=NULL,"nextAttemptAt"=NULL,"updatedAt"=$3 WHERE "eventId"=$1::uuid AND "status"<>'ARCHIVED' RETURNING "eventId"`, eventId, reasonCode(code), at);
}
async function locked(db: CreditWelcomeRecordingArchiveDb, id: string) {
  return (await db.$queryRawUnsafe<Row[]>(`SELECT * FROM "CreditWelcomeRecordingArchive" WHERE "eventId"=$1::uuid FOR UPDATE`, id))[0];
}

/** No runtime DDL, provider calls, credit decisions or mutation of the source event. */
export function createCreditWelcomeRecordingArchiveStore(database: CreditWelcomeRecordingArchiveDatabase, options: { now?: () => Date } = {}) {
  const now = options.now ?? (() => new Date());
  return {
    async claim(input: { startAt: Date | string; now?: Date }): Promise<CreditWelcomeRecordingArchiveClaim | null> {
      const startAt = cutoff(input.startAt), at = input.now ?? now();
      if (!startAt || !Number.isFinite(+at)) return null;
      return database.$transaction(async db => {
        // One short, durable global claim fence: at most one provider job/minute
        // across processes/restarts. Never hold it while downloading audio.
        await db.$queryRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext('finserpay-credit-welcome-recording-archive-claim'))::text`);
        const recent = await db.$queryRawUnsafe<Array<{ present: boolean }>>(`SELECT EXISTS(SELECT 1 FROM "CreditWelcomeRecordingArchive"
          WHERE "lastAttemptAt">$1::timestamptz-interval '60 seconds'
            OR "providerPauseUntil">$1) AS present`, at);
        if (recent[0]?.present) return null;
        await db.$queryRawUnsafe(`UPDATE "CreditWelcomeRecordingArchive" SET "status"='STOPPED',"reason"=CASE
            WHEN "eventCreatedAt"<$2 THEN 'ARCHIVE_BEFORE_CUTOFF' WHEN "attempts">=12 THEN 'ARCHIVE_ATTEMPTS_EXHAUSTED' ELSE 'ARCHIVE_WINDOW_EXPIRED' END,
            "leaseToken"=NULL,"leaseUntil"=NULL,"nextAttemptAt"=NULL,"updatedAt"=$1
          WHERE ("status"='PENDING' OR ("status"='FETCHING' AND "leaseUntil"<=$1))
            AND ("eventCreatedAt"<$2 OR "eventCreatedAt"+interval '48 hours'<=$1 OR "attempts">=12) RETURNING "eventId"`, at, startAt);
        const candidates = await db.$queryRawUnsafe<Event[]>(`SELECT e.* FROM "CreditWelcomeVoiceEvent" e
          LEFT JOIN "CreditWelcomeRecordingArchive" a ON a."eventId"=e.id
          WHERE e.status='COMPLETED' AND e.source<>'CONTROLLED_TEST' AND e."identityVerifiedAt" IS NOT NULL
            AND e."providerCallId" ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$' AND e."resultHash" ~ '^[a-f0-9]{64}$'
            AND NOT EXISTS (SELECT 1 FROM "CreditWelcomeRecordingArchive" owner
              WHERE owner."providerCallId"=e."providerCallId" AND owner."eventId"<>e.id)
            AND e."resultCode"=ANY($3::text[]) AND COALESCE(e."communicationOutcome",'') NOT IN ('OPT_OUT','NO_ANSWER')
            AND jsonb_typeof(e.snapshot)='object' AND e."createdAt">=$1 AND e."createdAt"<=$2 AND e."createdAt"+interval '48 hours'>$2
            AND (a."eventId" IS NULL OR (a.attempts<12 AND (a.status='PENDING' AND a."nextAttemptAt"<=$2 OR a.status='FETCHING' AND a."leaseUntil"<=$2)))
          ORDER BY COALESCE(a."nextAttemptAt",e."createdAt"),e.id LIMIT 20`, startAt, at, ELIGIBLE_RESULT_CODES);
        for (const event of candidates) {
          if (!eligible(event, startAt, at)) continue;
          const sourceSnapshotHash = snapshotHash(event.snapshot);
          const previous = await locked(db, event.id);
          if (!sourceSnapshotHash) {
            if (previous) await stopRow(db, event.id, "INVALID_ARCHIVE_SNAPSHOT", at);
            else await db.$queryRawUnsafe(`INSERT INTO "CreditWelcomeRecordingArchive"
              ("eventId","creditoId","providerCallId","sourceResultHash","sourceSnapshotHash","eventCreatedAt","status","attempts","lastAttemptAt","createdAt","updatedAt","reason")
              VALUES($1::uuid,$2,$3,$4,$5,$6,'STOPPED',1,$7,$7,$7,'INVALID_ARCHIVE_SNAPSHOT') ON CONFLICT DO NOTHING RETURNING "eventId"`,
            event.id, event.creditoId, event.providerCallId, event.resultHash, createHash("sha256").update("INVALID_ARCHIVE_SNAPSHOT").digest("hex"), event.createdAt, at);
            continue;
          }
          if (previous && (previous.creditoId !== event.creditoId || previous.providerCallId !== event.providerCallId
            || previous.sourceResultHash !== event.resultHash || previous.sourceSnapshotHash !== sourceSnapshotHash)) {
            await stopRow(db, event.id, "ARCHIVE_SOURCE_CHANGED", at); continue;
          }
          const leaseToken = randomUUID(), leaseUntil = new Date(+at + LEASE);
          const [row] = previous ? await db.$queryRawUnsafe<Row[]>(`UPDATE "CreditWelcomeRecordingArchive" SET "status"='FETCHING',
            "attempts"="attempts"+1,"leaseToken"=$2::uuid,"leaseUntil"=$3,"lastAttemptAt"=$4,"nextAttemptAt"=NULL,"reason"=NULL,"updatedAt"=$4
            WHERE "eventId"=$1::uuid RETURNING *`, event.id, leaseToken, leaseUntil, at)
          : await db.$queryRawUnsafe<Row[]>(`INSERT INTO "CreditWelcomeRecordingArchive"
            ("eventId","creditoId","providerCallId","sourceResultHash","sourceSnapshotHash","eventCreatedAt","status","attempts","leaseToken","leaseUntil","lastAttemptAt","createdAt","updatedAt")
            VALUES($1::uuid,$2,$3,$4,$5,$6,'FETCHING',1,$7::uuid,$8,$9,$9,$9) ON CONFLICT("eventId") DO NOTHING RETURNING *`,
          event.id, event.creditoId, event.providerCallId, event.resultHash, sourceSnapshotHash, event.createdAt, leaseToken, leaseUntil, at);
          if (row) return { eventId: row.eventId, creditId: row.creditoId, providerCallId: row.providerCallId, leaseToken,
            attempts: row.attempts, createdAt: new Date(row.eventCreatedAt), sourceResultHash: row.sourceResultHash, startAt };
        }
        return null;
      }, TX);
    },
    async archive(claim: CreditWelcomeRecordingArchiveClaim, file: CreditWelcomeRecordingArchiveFile): Promise<boolean> {
      if (!(file.bytes instanceof Uint8Array) || file.bytes.byteLength < 1 || file.bytes.byteLength > 10485760) throw new Error("INVALID_ARCHIVE_FILE");
      let prepared: Awaited<ReturnType<typeof prepareApprovalCallFile>>;
      try {
        if (approvalCallFileName(encodeURIComponent(file.fileName)) !== file.fileName) throw new Error();
        prepared = await prepareApprovalCallFile(Buffer.from(file.bytes), file.fileName);
        if (prepared.mimeType !== file.mimeType || (file.sha256 !== undefined && file.sha256 !== prepared.sha256)) throw new Error();
      } catch { throw new Error("INVALID_ARCHIVE_FILE"); }
      return database.$transaction(async db => {
        const row = await locked(db, claim.eventId), at = now();
        if (!owns(row, claim, at)) return false;
        // Existing dispatch uses credit -> event. Keep that order, and acquire
        // no approval/review/CRM locks or provider network in this transaction.
        const [credit] = await db.$queryRawUnsafe<Array<{ clienteNombre: string; clienteDocumento: string; clienteTelefono: string }>>(
          `SELECT "clienteNombre","clienteDocumento","clienteTelefono" FROM "Credito" WHERE id=$1 FOR SHARE`, claim.creditId);
        const [event] = await db.$queryRawUnsafe<Event[]>(`SELECT * FROM "CreditWelcomeVoiceEvent" WHERE id=$1::uuid FOR SHARE`, claim.eventId);
        const persistedAt = now();
        if (!owns(row, claim, persistedAt)) return false;
        const snapshot = event?.snapshot && typeof event.snapshot === "object" && !Array.isArray(event.snapshot) ? event.snapshot as Record<string, unknown> : null;
        const sameIdentity = credit && snapshot && !!normalizeWelcomeVoiceName(snapshot.name) && !!normalizeWelcomeVoiceDocument(snapshot.document)
          && !!normalizeManualVoicePhone(snapshot.phone)
          && normalizeWelcomeVoiceName(credit.clienteNombre) === normalizeWelcomeVoiceName(snapshot.name)
          && normalizeWelcomeVoiceDocument(credit.clienteDocumento) === normalizeWelcomeVoiceDocument(snapshot.document)
          && normalizeManualVoicePhone(credit.clienteTelefono) === normalizeManualVoicePhone(snapshot.phone);
        if (!event || !eligible(event, claim.startAt, persistedAt) || event.creditoId !== claim.creditId || event.providerCallId !== claim.providerCallId
          || event.resultHash !== row!.sourceResultHash || snapshotHash(event.snapshot) !== row!.sourceSnapshotHash || !sameIdentity) {
          await stopRow(db, claim.eventId, "ARCHIVE_SOURCE_CHANGED", persistedAt); return false;
        }
        const saved = await db.$queryRawUnsafe<Array<{ eventId: string }>>(`UPDATE "CreditWelcomeRecordingArchive" SET "status"='ARCHIVED',
          "bytes"=$2::bytea,"mimeType"=$3,"fileName"=$4,"sizeBytes"=$5,"sha256"=$6,"importedAt"=$7,
          "leaseToken"=NULL,"leaseUntil"=NULL,"nextAttemptAt"=NULL,"reason"=NULL,"updatedAt"=$7 WHERE "eventId"=$1::uuid RETURNING "eventId"`,
        claim.eventId, prepared.bytes, prepared.mimeType, prepared.fileName, prepared.sizeBytes, prepared.sha256, persistedAt);
        if (saved.length === 1) await stopAutomaticCreditWelcomeCallsForRecording(db, claim.creditId, persistedAt);
        return saved.length === 1;
      }, TX);
    },
    async reschedule(claim: CreditWelcomeRecordingArchiveClaim, input: { nextAttemptAt: Date; code: string }): Promise<boolean> {
      return database.$transaction(async db => {
        const row = await locked(db, claim.eventId), at = now();
        if (!owns(row, claim, at)) return false;
        const deadline = instant(row!.eventCreatedAt) + WINDOW;
        const requested = Math.max(+at + 60000, +input.nextAttemptAt);
        if (["AUTHENTICATION", "CONFIGURATION", "RATE_LIMITED"].includes(input.code)) {
          // Provider-wide backoff survives terminalizing this particular job.
          const pauseUntil = Number.isFinite(requested) ? requested : +at + 3600000;
          await db.$queryRawUnsafe(`UPDATE "CreditWelcomeRecordingArchive" SET "providerPauseUntil"=GREATEST("providerPauseUntil",$2::timestamptz)
            WHERE "eventId"=$1::uuid RETURNING "eventId"`, claim.eventId, new Date(pauseUntil));
        }
        // Keep one final correction check inside the horizon instead of ending
        // hours early when an exponential delay would extend past it.
        const nextAttempt = Math.min(requested, deadline - 60000);
        if (row!.attempts >= MAX_ATTEMPTS || +at >= deadline || !Number.isFinite(nextAttempt) || nextAttempt <= +at) {
          await stopRow(db, claim.eventId, row!.attempts >= MAX_ATTEMPTS ? "ARCHIVE_ATTEMPTS_EXHAUSTED" : "ARCHIVE_WINDOW_EXPIRED", at); return true;
        }
        await db.$queryRawUnsafe(`UPDATE "CreditWelcomeRecordingArchive" SET "status"='PENDING',"nextAttemptAt"=$2,"reason"=$3,
          "leaseToken"=NULL,"leaseUntil"=NULL,"updatedAt"=$4 WHERE "eventId"=$1::uuid RETURNING "eventId"`,
        claim.eventId, new Date(nextAttempt), reasonCode(input.code), at);
        return true;
      }, TX);
    },
    async stop(claim: CreditWelcomeRecordingArchiveClaim, code: string): Promise<boolean> {
      return database.$transaction(async db => {
        const row = await locked(db, claim.eventId), at = now();
        if (!owns(row, claim, at)) return false;
        await stopRow(db, claim.eventId, code, at); return true;
      }, TX);
    },
  };
}

async function archiveReady(db: CreditWelcomeRecordingArchiveReader) {
  const [row] = await db.$queryRawUnsafe<Array<{ present: boolean }>>(`SELECT to_regclass('public."CreditWelcomeRecordingArchive"') IS NOT NULL AS present`);
  return row?.present === true;
}
export async function listCreditWelcomeRecordingArchives(db: CreditWelcomeRecordingArchiveReader, creditId: number): Promise<CreditWelcomeRecordingArchiveMetadata[]> {
  if (!validCredit(creditId) || !await archiveReady(db)) return [];
  return db.$queryRawUnsafe<CreditWelcomeRecordingArchiveMetadata[]>(`SELECT "eventId"::text,"importedAt","mimeType","fileName","sizeBytes","sha256"
    FROM "CreditWelcomeRecordingArchive" WHERE "creditoId"=$1 AND "status"='ARCHIVED' ORDER BY "importedAt" DESC,"eventId"`, creditId);
}
/** Caller authenticates and checks credit access before using this scoped byte loader. */
export async function loadCreditWelcomeRecordingArchive(db: CreditWelcomeRecordingArchiveReader, creditId: number, eventId: string): Promise<(CreditWelcomeRecordingArchiveMetadata & { bytes: Buffer }) | null> {
  if (!validCredit(creditId) || !UUID.test(eventId) || !await archiveReady(db)) return null;
  const [row] = await db.$queryRawUnsafe<Array<CreditWelcomeRecordingArchiveMetadata & { bytes: Uint8Array }>>(`SELECT "eventId"::text,"bytes","importedAt","mimeType","fileName","sizeBytes","sha256"
    FROM "CreditWelcomeRecordingArchive" WHERE "creditoId"=$1 AND "eventId"=$2::uuid AND "status"='ARCHIVED'`, creditId, eventId);
  return row ? { ...row, bytes: Buffer.from(row.bytes) } : null;
}
