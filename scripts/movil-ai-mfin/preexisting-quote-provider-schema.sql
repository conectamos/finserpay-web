-- Candidate additive after institutional-installation-schema.sql. Keeps the
-- same independently signed, encrypted, append-only provider receipt registry.
ALTER TABLE finser_movil_capture.provider_proof_receipt DROP CONSTRAINT provider_proof_receipt_kind_check;
ALTER TABLE finser_movil_capture.provider_proof_receipt ADD CONSTRAINT provider_proof_receipt_kind_check
  CHECK(kind IN ('case','assessment-review','preexisting-review','operator-access','holder-session','draft','draft-context','individual-plan','preexisting-quote-source'));
