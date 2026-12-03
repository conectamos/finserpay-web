export const attentionPaymentReceiptSchemaStatements = [
  `CREATE TABLE IF NOT EXISTS "AttentionPaymentReceiptJob" (
    id UUID PRIMARY KEY,"conversationId" UUID NOT NULL REFERENCES "AttentionConversation"(id) ON DELETE RESTRICT,
    "phoneNumberId" TEXT NOT NULL,"wabaId" TEXT NOT NULL,"contactId" TEXT NOT NULL,
    "inboundWamid" TEXT NOT NULL,"inboundAt" TIMESTAMPTZ NOT NULL,day DATE NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','PROCESSING','COMPLETED','BLOCKED','UNKNOWN')),
    "inboundVersion" INTEGER NOT NULL CHECK("inboundVersion">0),"expectedVersion" INTEGER NOT NULL CHECK("expectedVersion">0),"conversationFingerprint" TEXT NOT NULL,
    "bundleFingerprint" TEXT,"identityFingerprint" TEXT,plan JSONB,"closedVersion" INTEGER,"closeOutboxId" UUID,
    "leaseToken" UUID,"leaseUntil" TIMESTAMPTZ,"nextAttemptAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts>=0),failures INTEGER NOT NULL DEFAULT 0 CHECK(failures>=0),reason TEXT,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,"updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE("phoneNumberId","inboundWamid")
  )`,
  `CREATE INDEX IF NOT EXISTS "AttentionPaymentReceiptJob_pending" ON "AttentionPaymentReceiptJob"(status,"nextAttemptAt","createdAt",id)`,
  `CREATE TABLE IF NOT EXISTS "AttentionPaymentReceiptOutbox" (
    id UUID PRIMARY KEY,"jobId" UUID NOT NULL REFERENCES "AttentionPaymentReceiptJob"(id) ON DELETE RESTRICT,
    "conversationId" UUID NOT NULL REFERENCES "AttentionConversation"(id) ON DELETE RESTRICT,
    "operationKey" TEXT NOT NULL UNIQUE,"phoneNumberId" TEXT NOT NULL,"wabaId" TEXT NOT NULL,"contactId" TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('RECEIPT','CLOSE')),"creditId" INTEGER,"paymentId" INTEGER,
    fingerprint TEXT NOT NULL,"identityFingerprint" TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'QUEUED' CHECK(status IN ('QUEUED','SENDING','ACCEPTED','SENT','DELIVERED','READ','FAILED','UNKNOWN','CANCELLED')),
    "mediaId" TEXT,attachment JSONB,text TEXT NOT NULL,"sendStartedAt" TIMESTAMPTZ,wamid TEXT UNIQUE,
    "acceptedAt" TIMESTAMPTZ,"messageId" UUID REFERENCES "AttentionMessage"(id) ON DELETE RESTRICT,reason TEXT,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,"updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK((kind='RECEIPT' AND "creditId" IS NOT NULL AND "paymentId" IS NOT NULL AND "creditId">0 AND "paymentId">0) OR (kind='CLOSE' AND "creditId" IS NULL AND "paymentId" IS NULL))
  )`,
  `CREATE INDEX IF NOT EXISTS "AttentionPaymentReceiptOutbox_job" ON "AttentionPaymentReceiptOutbox"("jobId",status,id)`,
  `DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='"AttentionPaymentReceiptJob"'::regclass AND conname='AttentionPaymentReceiptJob_close_outbox') THEN
    ALTER TABLE "AttentionPaymentReceiptJob" ADD CONSTRAINT "AttentionPaymentReceiptJob_close_outbox" FOREIGN KEY("closeOutboxId") REFERENCES "AttentionPaymentReceiptOutbox"(id) ON DELETE RESTRICT;
  END IF; END $$`,
  `CREATE TABLE IF NOT EXISTS "AttentionPaymentReceiptDelivery" (
    "outboxId" UUID NOT NULL REFERENCES "AttentionPaymentReceiptOutbox"(id) ON DELETE RESTRICT,
    status TEXT NOT NULL CHECK(status IN ('sent','delivered','read','failed')),"eventAt" TIMESTAMPTZ NOT NULL,
    PRIMARY KEY("outboxId",status,"eventAt")
  )`,
];
export async function installAttentionPaymentReceiptSchema(client) {
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL lock_timeout='10s'");
    await client.query("SET LOCAL statement_timeout='120s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('finserpay-attention-payment-receipt-schema'))::text");
    for (const statement of attentionPaymentReceiptSchemaStatements) await client.query(statement);
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; }
}
