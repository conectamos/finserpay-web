-- Preparación independiente. Esta tabla no forma parte del arranque de la aplicación.
BEGIN;
CREATE TABLE IF NOT EXISTS public."AucoWebhookInbox" (
  "eventKey" text PRIMARY KEY CHECK ("eventKey" ~ '^[a-f0-9]{64}$'),
  "kind" text NOT NULL CHECK ("kind" IN ('veriface','document')),
  "processHash" text CHECK ("processHash" ~ '^[a-f0-9]{64}$'),
  "status" text NOT NULL,
  "finished" boolean,
  "needsReview" boolean NOT NULL,
  "receivedAt" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "AucoWebhookInbox_kind_status" CHECK (
    ("kind" = 'veriface' AND "status" IN ('APPROVED','BLOCKED','VALIDATED','INVALIDATED') AND "finished" IS NOT NULL) OR
    ("kind" = 'document' AND "status" IN ('CREATE','NOTIFICATION','FINISH','REJECT','REJECTED','BLOCKED','EXPIRED') AND "finished" IS NULL)
  ),
  CONSTRAINT "AucoWebhookInbox_unlinked" CHECK (
    "processHash" IS NOT NULL OR ("needsReview" AND "kind"='document' AND "status" IN ('REJECT','REJECTED','BLOCKED'))
  )
);
CREATE INDEX IF NOT EXISTS "AucoWebhookInbox_process_received"
  ON public."AucoWebhookInbox" ("processHash", "receivedAt");
COMMIT;
