-- Run once as the schema owner after the ordinary withdrawal guards.
-- NULL means the complete history is unknown. Never infer it from a
-- current step, an updatedAt timestamp, or the absence of a signing record.
BEGIN;
SET LOCAL lock_timeout = '3s';
ALTER TABLE public."CreditoBorrador"
  ADD COLUMN IF NOT EXISTS "sellerChatStepOneOnly" boolean;

CREATE OR REPLACE FUNCTION public.track_seller_chat_step_one()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  first_step boolean;
BEGIN
  first_step := (
    NEW."currentStep" = 1 AND NEW.estado = 'ABIERTO'
    AND NEW."creditoId" IS NULL AND NEW."closedAt" IS NULL
    AND NEW."identitySigningReachedAt" IS NULL AND NEW."withdrawalRequestedAt" IS NULL
    AND jsonb_typeof(NEW.payload) = 'object'
    AND (NOT (NEW.payload ? 'wizardStep') OR NEW.payload->>'wizardStep' = '1')
  ) IS TRUE;
  IF TG_OP = 'INSERT' THEN
    NEW."sellerChatStepOneOnly" := first_step;
  ELSIF OLD."sellerChatStepOneOnly" IS NULL THEN
    NEW."sellerChatStepOneOnly" := NULL;
  ELSE
    -- A return to step 1 or an assignment to this flag cannot restore eligibility.
    NEW."sellerChatStepOneOnly" := OLD."sellerChatStepOneOnly" AND first_step
      AND OLD.id = NEW.id AND OLD."createdAt" = NEW."createdAt"
      AND OLD."clienteDocumento" IS NOT DISTINCT FROM NEW."clienteDocumento";
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION public.track_seller_chat_step_one() FROM PUBLIC;
CREATE OR REPLACE TRIGGER "zz_CreditoBorrador_seller_chat_step_one"
  BEFORE INSERT OR UPDATE ON public."CreditoBorrador"
  FOR EACH ROW EXECUTE FUNCTION public.track_seller_chat_step_one();
COMMIT;
