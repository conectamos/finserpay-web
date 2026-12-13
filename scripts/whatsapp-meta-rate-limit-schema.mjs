export const whatsappMetaRateLimitSchemaStatements = [
  `CREATE TABLE IF NOT EXISTS "WhatsAppMetaRateLimit" (
    "wabaId" VARCHAR(30) PRIMARY KEY CHECK("wabaId" ~ '^[0-9]{5,30}$'),
    "retryAt" TIMESTAMPTZ NOT NULL,"episodeStartedAt" TIMESTAMPTZ NOT NULL,
    strikes INTEGER NOT NULL CHECK(strikes BETWEEN 1 AND 6),"lastCode" VARCHAR(24) NOT NULL,
    "lastObservedAt" TIMESTAMPTZ NOT NULL,"createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `SELECT "wabaId","retryAt","episodeStartedAt",strikes,"lastCode","lastObservedAt","createdAt","updatedAt" FROM "WhatsAppMetaRateLimit" LIMIT 0`,
];
export async function installWhatsAppMetaRateLimitSchema(client) {
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL lock_timeout='5s'");
    await client.query("SET LOCAL statement_timeout='30s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('finserpay-whatsapp-meta-rate-limit-schema'))::text");
    for (const statement of whatsappMetaRateLimitSchemaStatements) await client.query(statement);
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
}
