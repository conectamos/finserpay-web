BEGIN;
CREATE TABLE IF NOT EXISTS public."CreditHolderAuthorization" (
  "creditId" INTEGER PRIMARY KEY REFERENCES public."Credito"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  "version" TEXT NOT NULL,
  "acceptedAt" TIMESTAMPTZ NOT NULL,
  "documentType" TEXT NOT NULL,
  "documentNumber" TEXT NOT NULL,
  "whatsappPhone" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "processUuid" TEXT NOT NULL,
  "signedDocumentSha256" TEXT NOT NULL,
  "signedDocumentFileName" TEXT,
  "financingTermsChecksum" TEXT NOT NULL,
  "checklist" JSONB NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CreditHolderAuthorization_provider_process" UNIQUE ("provider", "processUuid"),
  CONSTRAINT "CreditHolderAuthorization_provider" CHECK ("provider" IN ('AUCO','FIRMASEGURO')),
  CONSTRAINT "CreditHolderAuthorization_document" CHECK (length(btrim("documentType")) > 0 AND length(btrim("documentNumber")) > 0),
  CONSTRAINT "CreditHolderAuthorization_phone" CHECK ("whatsappPhone" ~ '^\+57[0-9]{10}$'),
  CONSTRAINT "CreditHolderAuthorization_evidence" CHECK (
    length(btrim("processUuid")) > 0 AND "signedDocumentSha256" ~ '^[a-f0-9]{64}$'
    AND "financingTermsChecksum" ~ '^[a-f0-9]{64}$'
  ),
  CONSTRAINT "CreditHolderAuthorization_versions" CHECK (("checklist"->>'version' = "version") IS TRUE),
  CONSTRAINT "CreditHolderAuthorization_choices" CHECK ((
    jsonb_typeof("checklist"->'choices') = 'object'
    AND "checklist"->'choices' ?& ARRAY['tratamientoDatos','centralesRiesgo','gestionCartera','whatsappCredito','comunicacionesComerciales']
    AND "checklist"#>'{choices,tratamientoDatos}' = 'true'::jsonb
    AND "checklist"#>'{choices,centralesRiesgo}' = 'true'::jsonb
    AND "checklist"#>'{choices,gestionCartera}' = 'true'::jsonb
    AND jsonb_typeof("checklist"#>'{choices,whatsappCredito}') = 'boolean'
    AND jsonb_typeof("checklist"#>'{choices,comunicacionesComerciales}') = 'boolean'
    AND jsonb_typeof("checklist"->'statements') = 'array'
    AND jsonb_array_length("checklist"->'statements') = 5
  ) IS TRUE)
);
REVOKE ALL ON TABLE public."CreditHolderAuthorization" FROM PUBLIC;
CREATE INDEX IF NOT EXISTS "CreditHolderAuthorization_document_accepted"
  ON public."CreditHolderAuthorization" ("documentNumber", "acceptedAt" DESC);
CREATE OR REPLACE FUNCTION public.finser_credit_holder_authorization_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'La evidencia de autorización del titular es inmutable.';
END;
$$;
DROP TRIGGER IF EXISTS "CreditHolderAuthorization_immutable" ON public."CreditHolderAuthorization";
CREATE TRIGGER "CreditHolderAuthorization_immutable" BEFORE UPDATE OR DELETE ON public."CreditHolderAuthorization"
FOR EACH ROW EXECUTE FUNCTION public.finser_credit_holder_authorization_immutable();
DROP TRIGGER IF EXISTS "CreditHolderAuthorization_restrict_truncate" ON public."CreditHolderAuthorization";
CREATE TRIGGER "CreditHolderAuthorization_restrict_truncate" BEFORE TRUNCATE ON public."CreditHolderAuthorization"
FOR EACH STATEMENT EXECUTE FUNCTION public.finser_credit_holder_authorization_immutable();
COMMIT;
