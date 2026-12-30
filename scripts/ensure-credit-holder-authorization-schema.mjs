import { readFile } from "node:fs/promises";
import pg from "pg";

const connectionString = String(process.env.DATABASE_URL || "").trim();
if (!connectionString) throw new Error("DATABASE_URL no está configurada para preparar autorizaciones del titular.");
const client = new pg.Client({ connectionString, application_name: "finserpay-credit-holder-authorization-schema", connectionTimeoutMillis: 10000 });
try {
  await client.connect();
  await client.query("SET lock_timeout = '10s'");
  await client.query("SET statement_timeout = '120s'");
  await client.query(await readFile(new URL("./setup-credit-holder-authorization.sql", import.meta.url), "utf8"));
  const { rows: [verified] } = await client.query(`SELECT
    (SELECT count(*) FROM pg_trigger WHERE tgrelid=to_regclass('public."CreditHolderAuthorization"')
      AND tgname IN ('CreditHolderAuthorization_immutable','CreditHolderAuthorization_restrict_truncate')
      AND tgenabled IN ('O','A') AND NOT tgisinternal)=2 AS immutable,
    EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('public."CreditHolderAuthorization"')
      AND confrelid=to_regclass('public."Credito"') AND contype='f' AND convalidated
      AND confdeltype='r' AND confupdtype='r') AS restricted,
    (SELECT count(*) FROM pg_constraint WHERE conrelid=to_regclass('public."CreditHolderAuthorization"')
      AND convalidated AND conname IN ('CreditHolderAuthorization_provider_process',
      'CreditHolderAuthorization_choices','CreditHolderAuthorization_versions','CreditHolderAuthorization_evidence'))=4 AS validated`);
  if (!verified?.immutable || !verified.restricted || !verified.validated) throw new Error("CREDIT_HOLDER_AUTH_SCHEMA_INVALID");
  // Native welcome templates are installed by a separately pinned release. Only verify their
  // metadata here, never alter its manifest, templates, queue or existing data.
  const welcomeTemplate=process.env.WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE;
  if (["finser_bienvenida_plan_v2","finser_bienvenida_plan_v4","finser_bienvenida_plan_v5"].includes(welcomeTemplate)) {
    const { rows: [welcome] } = await client.query(`SELECT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('public."WhatsAppAutomationMetaOutbox"')
      AND conname='WhatsAppAutomationMetaOutbox_templateName_check' AND convalidated
      AND strpos(pg_get_constraintdef(oid),'finser_bienvenida_plan_v2')>0
      AND strpos(pg_get_constraintdef(oid),'finser_permiso_plan_v1')>0
      AND ($1::text='finser_bienvenida_plan_v2' OR
        (strpos(pg_get_constraintdef(oid),'finser_bienvenida_plan_v4')>0
          AND strpos(pg_get_constraintdef(oid),'finser_bienvenida_conectamos_v1')>0))
      AND ($1::text<>'finser_bienvenida_plan_v5' OR strpos(pg_get_constraintdef(oid),'finser_bienvenida_plan_v5')>0)
    ) AS ready`,[welcomeTemplate]);
    if (!welcome?.ready) throw new Error("CREDIT_HOLDER_AUTH_WELCOME_SCHEMA_INVALID");
  }
  console.log("Esquema de autorizaciones del titular preparado correctamente.");
} catch (error) {
  const code = String(error?.code || "").replace(/[^A-Z0-9_]/gi, "").slice(0, 24);
  throw new Error(`No se pudo preparar el esquema de autorizaciones del titular${code ? ` (${code})` : ""}.`);
} finally {
  await client.end().catch(() => undefined);
}
