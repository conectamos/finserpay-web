export const paymentAppliedReceiptSchemaStatements = [
  `CREATE TABLE IF NOT EXISTS "PaymentAppliedReceipt" (
    id UUID PRIMARY KEY,"paymentId" INTEGER NOT NULL UNIQUE REFERENCES "CreditoAbono"(id) ON DELETE RESTRICT,
    "creditId" INTEGER NOT NULL REFERENCES "Credito"(id) ON DELETE RESTRICT,
    source TEXT NOT NULL CHECK(source IN ('MANUAL','CAPITAL','WOMPI','EFECTY')),
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','PREPARING','SENDING','UNKNOWN','ACCEPTED','SENT','DELIVERED','READ','FAILED','BLOCKED')),
    "leaseToken" UUID,"leaseUntil" TIMESTAMPTZ,attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts>=0),
    "nextAttemptAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,phone TEXT,fingerprint TEXT,wamid TEXT UNIQUE,
    "mediaId" TEXT,"fileName" TEXT,attachment JSONB,"errorCode" TEXT,"sendStartedAt" TIMESTAMPTZ,"acceptedAt" TIMESTAMPTZ,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,"updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `ALTER TABLE "PaymentAppliedReceipt" ADD COLUMN IF NOT EXISTS "conversationId" UUID,
    ADD COLUMN IF NOT EXISTS "conversationVersion" INTEGER,ADD COLUMN IF NOT EXISTS "conversationFingerprint" TEXT,
    ADD COLUMN IF NOT EXISTS "messageId" UUID,ADD COLUMN IF NOT EXISTS "closedVersion" INTEGER,
    ADD COLUMN IF NOT EXISTS "finalizedAt" TIMESTAMPTZ,ADD COLUMN IF NOT EXISTS text TEXT`,
  `CREATE INDEX IF NOT EXISTS "PaymentAppliedReceipt_pending" ON "PaymentAppliedReceipt"(status,"nextAttemptAt","createdAt",id)`,
  `SELECT id,"paymentId","creditId",source,status,"leaseToken","leaseUntil",attempts,"nextAttemptAt",phone,fingerprint,wamid,
    "mediaId","fileName",attachment,"errorCode","sendStartedAt","acceptedAt","conversationId","conversationVersion","conversationFingerprint",
    "messageId","closedVersion","finalizedAt",text,"createdAt","updatedAt" FROM "PaymentAppliedReceipt" LIMIT 0`,
];
export async function installPaymentAppliedReceiptSchema(client) {
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL lock_timeout='10s'");
    await client.query("SET LOCAL statement_timeout='120s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('finserpay-payment-applied-receipt-schema'))::text");
    for (const statement of paymentAppliedReceiptSchemaStatements) await client.query(statement);
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; }
}

export async function upgradeReceiptSources(db) {
 const read=async()=> (await db.query(`SELECT pg_get_expr(conbin,conrelid) AS expr FROM pg_constraint
 WHERE conrelid='public."PaymentAppliedReceipt"'::regclass AND conname='PaymentAppliedReceipt_source_check' AND contype='c' AND convalidated`)).rows[0]?.expr?.replace(/\s+/g,'')
 const old="(source=ANY(ARRAY['MANUAL'::text,'CAPITAL'::text]))"
 const full=old.replace("]",",'WOMPI'::text,'EFECTY'::text]")
 const expr=await read()
 if(expr===full)return
 if(expr!==old)throw Error('receipt_source_drift')
 await db.query(`ALTER TABLE public."PaymentAppliedReceipt" DROP CONSTRAINT "PaymentAppliedReceipt_source_check",
 ADD CONSTRAINT "PaymentAppliedReceipt_source_check" CHECK(source IN ('MANUAL','CAPITAL','WOMPI','EFECTY'))`)
 if(await read()!==full)throw Error('receipt_source_verification')
}
