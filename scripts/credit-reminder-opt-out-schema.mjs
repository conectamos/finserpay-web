export const creditReminderOptOutSchemaStatements = [
  `CREATE TABLE IF NOT EXISTS "CreditReminderOptOut" (
    id UUID PRIMARY KEY,"phoneNumberId" TEXT NOT NULL CHECK("phoneNumberId" ~ '^[0-9]{5,30}$'),
    "wabaId" TEXT NOT NULL CHECK("wabaId" ~ '^[0-9]{5,30}$'),
    source TEXT NOT NULL CHECK(source IN ('META','DAPTA')),"sourceMessageId" TEXT NOT NULL CHECK(length("sourceMessageId") BETWEEN 1 AND 506),
    phone VARCHAR(12) NOT NULL CHECK(phone ~ '^573[0-9]{9}$'),
    "documentHash" CHAR(64) CHECK("documentHash" ~ '^[0-9a-f]{64}$'),
    "messageAt" TIMESTAMPTZ NOT NULL,"recordedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,"conversationId" UUID,
    method TEXT NOT NULL CHECK((source='META' AND method='META_SIGNED_INBOUND') OR (source='DAPTA' AND method='DAPTA_CONFIRMED_INBOUND')),
    fingerprint CHAR(64) NOT NULL CHECK(fingerprint ~ '^[0-9a-f]{64}$'),
    UNIQUE("phoneNumberId","wabaId",source,"sourceMessageId")
  )`,
  `CREATE INDEX IF NOT EXISTS "CreditReminderOptOut_phone" ON "CreditReminderOptOut"("phoneNumberId","wabaId",phone)`,
  `CREATE INDEX IF NOT EXISTS "CreditReminderOptOut_document" ON "CreditReminderOptOut"("phoneNumberId","wabaId","documentHash") WHERE "documentHash" IS NOT NULL`,
  `CREATE OR REPLACE FUNCTION public.credit_reminder_opt_out_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'CreditReminderOptOut is append-only'; END $$`,
  `CREATE OR REPLACE TRIGGER "CreditReminderOptOut_immutable" BEFORE UPDATE OR DELETE ON "CreditReminderOptOut"
    FOR EACH ROW EXECUTE FUNCTION public.credit_reminder_opt_out_immutable()`,
  `CREATE OR REPLACE TRIGGER "CreditReminderOptOut_no_truncate" BEFORE TRUNCATE ON "CreditReminderOptOut"
    FOR EACH STATEMENT EXECUTE FUNCTION public.credit_reminder_opt_out_immutable()`,
  `SELECT id,"phoneNumberId","wabaId",source,"sourceMessageId",phone,"documentHash","messageAt","recordedAt","conversationId",method,fingerprint FROM "CreditReminderOptOut" LIMIT 0`,
];

export async function installCreditReminderOptOutSchema(client) {
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL lock_timeout='10s'");
    await client.query("SET LOCAL statement_timeout='120s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('finserpay-credit-reminder-opt-out-schema'))");
    for (const sql of creditReminderOptOutSchemaStatements) await client.query(sql);
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; }
}
