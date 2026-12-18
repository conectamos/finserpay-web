-- AUCO owns only drafts assigned at reservation. No migration of previous cases.
BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(hashtext('finserpay:auco:factory:v1'));
CREATE TABLE IF NOT EXISTS public."AucoFactoryProcess" (
  "draftId" integer PRIMARY KEY REFERENCES public."CreditoBorrador"("id") ON DELETE RESTRICT,
  "processUuid" uuid UNIQUE NOT NULL DEFAULT gen_random_uuid(),
  "creditoId" integer UNIQUE REFERENCES public."Credito"("id") ON DELETE RESTRICT,
  "state" text NOT NULL DEFAULT 'READY' CHECK ("state" IN
    ('READY','SHARED','FACE_RESERVED','FACE_PENDING','FACE_APPROVED','SIGN_RESERVED','SIGN_PENDING','SIGNED','REVIEW','BLOCKED')),
  "revision" integer NOT NULL DEFAULT 0 CHECK ("revision" >= 0),
  "faceHash" text UNIQUE CHECK ("faceHash" ~ '^[a-f0-9]{64}$'),
  "docHash" text UNIQUE CHECK ("docHash" ~ '^[a-f0-9]{64}$'),
  "ticketHash" text UNIQUE CHECK ("ticketHash" ~ '^[a-f0-9]{64}$'),
  "mobileHash" text UNIQUE CHECK ("mobileHash" ~ '^[a-f0-9]{64}$'),
  "sealed" text,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  "completedAt" timestamptz,
  CHECK ("state"='READY' OR "sealed" IS NOT NULL),
  CHECK (("state"='SIGNED') = ("completedAt" IS NOT NULL)),
  CHECK ("state"='SIGNED' OR "creditoId" IS NULL),
  CHECK ("state" NOT IN ('SIGN_PENDING','SIGNED') OR ("faceHash" IS NOT NULL AND "docHash" IS NOT NULL)),
  CHECK ("ticketHash" IS NULL OR "mobileHash" IS NULL)
);
CREATE INDEX IF NOT EXISTS "AucoWebhookInbox_attention"
  ON public."AucoWebhookInbox" ("processHash") WHERE "needsReview";
CREATE TABLE IF NOT EXISTS public."AucoFactoryAudit" (
  "draftId" integer NOT NULL REFERENCES public."AucoFactoryProcess"("draftId"),
  "revision" integer NOT NULL,
  "state" text NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("draftId","revision")
);
COMMIT;
