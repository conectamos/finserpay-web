CREATE TABLE IF NOT EXISTS "CreditWarrantyCase" (
  "id" UUID PRIMARY KEY,
  "creditId" INTEGER NOT NULL REFERENCES "Credito"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "receivedOn" DATE NOT NULL,
  "imei" TEXT,
  "device" TEXT,
  "note" VARCHAR(500),
  "openedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "openedByActorKey" VARCHAR(48) NOT NULL,
  "closedAt" TIMESTAMPTZ(3),
  "closedByActorKey" VARCHAR(48),
  CONSTRAINT "CreditWarrantyCase_close_check" CHECK (
    ("closedAt" IS NULL AND "closedByActorKey" IS NULL)
    OR ("closedAt" >= "openedAt" AND "closedByActorKey" IS NOT NULL AND "closedAt" IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS "CreditWarrantyCase_open_credit_unique"
  ON "CreditWarrantyCase"("creditId") WHERE "closedAt" IS NULL;
CREATE INDEX IF NOT EXISTS "CreditWarrantyCase_creditId_openedAt_idx"
  ON "CreditWarrantyCase"("creditId", "openedAt");
CREATE INDEX IF NOT EXISTS "CreditWarrantyCase_closedAt_receivedOn_idx"
  ON "CreditWarrantyCase"("closedAt", "receivedOn");

CREATE TABLE IF NOT EXISTS "CreditWarrantyAlertRead" (
  "caseId" UUID NOT NULL REFERENCES "CreditWarrantyCase"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "actorKey" VARCHAR(48) NOT NULL,
  "readAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("caseId", "actorKey")
);
