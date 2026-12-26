import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';

const baseManifest='a8ea59bd2e78a39b4999d47f5b5ae10c70d33bbca97877c68cbfdd33389383b9';
const unavailable=()=>new Error('La migración de reutilización institucional no está disponible.');

/** Caller owns the existing verified TLS transaction and checks the exact release/gates. */
export async function installPreexistingReuseSchema(tx,commit){
  if(!/^[a-f0-9]{40}$/.test(commit??''))throw unavailable();
  const source=await readFile(new URL('preexisting-reuse-consent-schema.sql',import.meta.url),'utf8');
  const digest=createHash('sha256').update(source).digest('hex');
  await tx.query("SELECT pg_advisory_xact_lock(hashtext('finser-mfin-reuse-schema-v1'))");
  const [base]=(await tx.query('SELECT manifest_sha256 FROM finser_movil_capture.install_manifest WHERE id=1')).rows;
  if(base?.manifest_sha256!==baseManifest)throw unavailable();
  const [state]=(await tx.query(`SELECT to_regclass('finser_movil_capture.reuse_consent_install_manifest') IS NOT NULL AS documented,
    to_regprocedure('finser_movil_capture.valid_institutional_consent(jsonb)') IS NOT NULL AS installed`)).rows;
  if(state?.documented){
    const [row]=(await tx.query('SELECT manifest_sha256 FROM finser_movil_capture.reuse_consent_install_manifest WHERE id=1')).rows;
    if(state.installed!==true||row?.manifest_sha256!==digest)throw unavailable();
    return {installed:false,verified:true,digest};
  }
  if(state?.installed!==false)throw unavailable();
  const [counts]=(await tx.query(`SELECT
    (SELECT count(*)::int FROM finser_movil_capture.institutional_case_authority) AS authorities,
    (SELECT count(*)::int FROM finser_movil_capture.provider_proof_receipt) AS proofs,
    (SELECT count(*)::int FROM finser_movil_capture.preexisting_assessment_link) AS existing_links`)).rows;
  if(!counts||Object.values(counts).some(count=>count!==0))throw unavailable();
  await tx.exec(source);
  const [checks]=(await tx.query(`SELECT
    to_regprocedure('finser_movil_capture.valid_institutional_consent(jsonb)') IS NOT NULL AS validator,
    EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='finser_movil_capture.institutional_case_authority'::regclass AND conname='institutional_case_authority_consent_version_check' AND convalidated) AS authority,
    EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='finser_movil_capture.provider_proof_receipt'::regclass AND conname='provider_proof_receipt_kind_check' AND convalidated AND pg_get_constraintdef(oid) LIKE '%historical-assessment-consent%') AS receipts`)).rows;
  if(!checks||Object.values(checks).some(value=>value!==true))throw unavailable();
  await tx.exec(`CREATE TABLE finser_movil_capture.reuse_consent_install_manifest (id integer PRIMARY KEY CHECK(id=1),manifest_sha256 text NOT NULL,release_commit text NOT NULL,installed_at timestamptz NOT NULL DEFAULT now()); REVOKE ALL ON finser_movil_capture.reuse_consent_install_manifest FROM PUBLIC`);
  await tx.query('INSERT INTO finser_movil_capture.reuse_consent_install_manifest(id,manifest_sha256,release_commit) VALUES(1,$1,$2)',[digest,commit]);
  return {installed:true,verified:true,digest};
}
