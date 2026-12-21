export const creditWelcomeRecordingArchiveSchemaStatements = [
  `CREATE TABLE IF NOT EXISTS "CreditWelcomeRecordingArchive" (
    "eventId" UUID PRIMARY KEY REFERENCES "CreditWelcomeVoiceEvent"("id") ON DELETE RESTRICT,
    "creditoId" INTEGER NOT NULL REFERENCES "Credito"("id") ON DELETE RESTRICT,
    "providerCallId" VARCHAR(160) NOT NULL UNIQUE,
    "sourceResultHash" VARCHAR(64) NOT NULL CHECK ("sourceResultHash" ~ '^[a-f0-9]{64}$'),
    "sourceSnapshotHash" VARCHAR(64) NOT NULL CHECK ("sourceSnapshotHash" ~ '^[a-f0-9]{64}$'),
    "eventCreatedAt" TIMESTAMPTZ(3) NOT NULL,
    "status" VARCHAR(16) NOT NULL CHECK ("status" IN ('PENDING','FETCHING','ARCHIVED','STOPPED')),
    "attempts" INTEGER NOT NULL CHECK ("attempts" BETWEEN 1 AND 12),
    "lastAttemptAt" TIMESTAMPTZ(3) NOT NULL, "providerPauseUntil" TIMESTAMPTZ(3),
    "nextAttemptAt" TIMESTAMPTZ(3), "leaseToken" UUID, "leaseUntil" TIMESTAMPTZ(3),
    "reason" VARCHAR(64), "fileName" VARCHAR(160), "mimeType" VARCHAR(32),
    "sizeBytes" INTEGER, "sha256" VARCHAR(64), "bytes" BYTEA, "importedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (("status"='FETCHING' AND "leaseToken" IS NOT NULL AND "leaseUntil" IS NOT NULL)
      OR ("status"<>'FETCHING' AND "leaseToken" IS NULL AND "leaseUntil" IS NULL)),
    CHECK (("status"='PENDING' AND "nextAttemptAt" IS NOT NULL) OR ("status"<>'PENDING' AND "nextAttemptAt" IS NULL)),
    CHECK (("status"='ARCHIVED' AND "bytes" IS NOT NULL AND "fileName" IS NOT NULL
      AND "mimeType" IS NOT NULL AND "mimeType" IN ('audio/mpeg','audio/mp4','audio/ogg','audio/wav')
      AND "sizeBytes" IS NOT NULL AND "sizeBytes">0 AND "sizeBytes"<=10485760
      AND octet_length("bytes")="sizeBytes" AND "sha256" IS NOT NULL AND "sha256" ~ '^[a-f0-9]{64}$'
      AND "importedAt" IS NOT NULL)
      OR ("status"<>'ARCHIVED' AND "bytes" IS NULL AND "fileName" IS NULL AND "mimeType" IS NULL
        AND "sizeBytes" IS NULL AND "sha256" IS NULL AND "importedAt" IS NULL))
  )`,
  `CREATE INDEX IF NOT EXISTS "CreditWelcomeRecordingArchive_due_idx" ON "CreditWelcomeRecordingArchive"("status","nextAttemptAt","eventCreatedAt")`,
  `CREATE INDEX IF NOT EXISTS "CreditWelcomeRecordingArchive_credit_idx" ON "CreditWelcomeRecordingArchive"("creditoId","importedAt")`,
  `CREATE INDEX IF NOT EXISTS "CreditWelcomeRecordingArchive_last_attempt_idx" ON "CreditWelcomeRecordingArchive"("lastAttemptAt" DESC)`,
  `CREATE INDEX IF NOT EXISTS "CreditWelcomeRecordingArchive_provider_pause_idx" ON "CreditWelcomeRecordingArchive"("providerPauseUntil") WHERE "providerPauseUntil" IS NOT NULL`,
];

export async function installCreditWelcomeRecordingArchiveSchema(client) {
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL lock_timeout='5s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('finserpay-credit-welcome-recording-archive-schema'))::text");
    for (const statement of creditWelcomeRecordingArchiveSchemaStatements) await client.query(statement);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}
