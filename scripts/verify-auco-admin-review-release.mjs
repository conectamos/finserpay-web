import { Client } from "pg";

const holderRelease = "bf8d0d6d3b360fa7a4704fb955291b1fba6fc221";
export function selectsAucoCaptureRecoveryRelease(env = process.env) {
  const pin = env.FINSER_AUCO_CAPTURE_RECOVERY_RELEASE_COMMIT;
  if (!pin) return false;
  const current = env.RAILWAY_GIT_COMMIT_SHA;
  const valid = value => /^[a-f0-9]{40}$/.test(value ?? "");
  const holder = env.FINSER_CREDIT_HOLDER_AUTH_RELEASE_COMMIT;
  if (!valid(pin) || !valid(current)) throw new Error("AUCO_CAPTURE_RECOVERY_RELEASE_COMMIT");
  if (pin !== current) {
    // Leave a future holder release to its existing exact-commit gate.
    if (holder === current) return false;
    throw new Error("AUCO_CAPTURE_RECOVERY_RELEASE_COMMIT");
  }
  const installing = Object.entries(env).some(([name, value]) => value === "true" &&
    /^(FINSER_MOVIL_COLLECTIONS_|FINSER_MFIN_).*(INSTALL|UPGRADE|EXECUTE|VERIFY|REGISTER_SCOPE|SETTLEMENT_ACTIVATION|PRINCIPAL_PROVISIONING|ROLE_BOOTSTRAP|SCHEMA_REGISTER_PRINCIPAL)_ENABLED$/.test(name));
  if (holder !== holderRelease || holder === current || installing || env.FINSER_WELCOME_PLAN_V3_RELEASE_COMMIT ||
      env.FINSER_MOVIL_COLLECTIONS_LIVE_ROUTING_COMMIT || env.FINSER_MOVIL_COLLECTIONS_LIVE_RELEASE_COMMIT ||
      env.FINSER_MOVIL_COLLECTIONS_SHADOW_RELEASE_COMMIT ||
      Object.entries(env).some(([name, value]) => /^(FINSER_MFIN_|FINSER_MOVIL_COLLECTIONS_).*_COMMIT$/.test(name) && value === current)) {
    throw new Error("AUCO_CAPTURE_RECOVERY_COMPETING_RELEASE");
  }
  return true;
}

// Use the same metadata checks as the holder installer, without importing its
// schema setup or acquiring a write lock on any live financial table.
export async function verifyAucoCaptureRecoveryPrerequisites(env = process.env, createClient = config => new Client(config)) {
  if (!selectsAucoCaptureRecoveryRelease(env) || !env.DATABASE_URL) throw new Error("AUCO_CAPTURE_RECOVERY_RELEASE_COMMIT");
  const template = env.WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE;
  if (!["finser_bienvenida_plan_v4","finser_bienvenida_plan_v5"].includes(template)) throw new Error("CREDIT_HOLDER_AUTH_WELCOME_SCHEMA_INVALID");
  const client = createClient({ connectionString: env.DATABASE_URL, connectionTimeoutMillis: 10_000,
    application_name: "finserpay-auco-capture-recovery-check" });
  let begun = false;
  try {
    await client.connect();
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    begun = true;
    await client.query("SET LOCAL statement_timeout = '20s'");
    const { rows: holderRows } = await client.query(`SELECT
      (SELECT count(*) FROM pg_trigger WHERE tgrelid=to_regclass('public."CreditHolderAuthorization"')
        AND tgname IN ('CreditHolderAuthorization_immutable','CreditHolderAuthorization_restrict_truncate')
        AND tgenabled IN ('O','A') AND NOT tgisinternal)=2 AS immutable,
      EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('public."CreditHolderAuthorization"')
        AND confrelid=to_regclass('public."Credito"') AND contype='f' AND convalidated
        AND confdeltype='r' AND confupdtype='r') AS restricted,
      (SELECT count(*) FROM pg_constraint WHERE conrelid=to_regclass('public."CreditHolderAuthorization"')
        AND convalidated AND conname IN ('CreditHolderAuthorization_provider_process',
        'CreditHolderAuthorization_choices','CreditHolderAuthorization_versions','CreditHolderAuthorization_evidence'))=4 AS validated`);
    if (holderRows.length !== 1 || holderRows[0]?.immutable !== true || holderRows[0]?.restricted !== true || holderRows[0]?.validated !== true) {
      throw new Error("CREDIT_HOLDER_AUTH_SCHEMA_INVALID");
    }
    const { rows: welcomeRows } = await client.query(`SELECT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conrelid=to_regclass('public."WhatsAppAutomationMetaOutbox"')
        AND conname='WhatsAppAutomationMetaOutbox_templateName_check' AND convalidated
        AND strpos(pg_get_constraintdef(oid),'finser_bienvenida_plan_v2')>0
        AND strpos(pg_get_constraintdef(oid),'finser_permiso_plan_v1')>0
        AND strpos(pg_get_constraintdef(oid),'finser_bienvenida_plan_v4')>0
        AND ($1::text<>'finser_bienvenida_plan_v5' OR strpos(pg_get_constraintdef(oid),'finser_bienvenida_plan_v5')>0)
        AND strpos(pg_get_constraintdef(oid),'finser_bienvenida_conectamos_v1')>0) AS ready,
      EXISTS (SELECT 1 FROM pg_index i JOIN pg_class x ON x.oid=i.indexrelid JOIN pg_am am ON am.oid=x.relam
        WHERE i.indexrelid=to_regclass('public."WhatsAppAutomationMetaOutbox_welcome_permission"')
          AND i.indrelid=to_regclass('public."WhatsAppAutomationMetaOutbox"') AND i.indisvalid AND i.indisready
          AND am.amname='btree' AND pg_get_expr(i.indpred,i.indrelid)='("templateName" = ''finser_permiso_plan_v1''::text)'
          AND ARRAY(SELECT a.attname::text FROM unnest(i.indkey) WITH ORDINALITY k(id,position)
            JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.id ORDER BY k.position)=ARRAY['operationKey','createdAt']) AS indexed`,[template]);
    if (welcomeRows.length !== 1 || welcomeRows[0]?.ready !== true || welcomeRows[0]?.indexed !== true) {
      throw new Error("CREDIT_HOLDER_AUTH_WELCOME_SCHEMA_INVALID");
    }
    await client.query("COMMIT");
    begun = false;
  } catch (error) {
    if (begun) await client.query("ROLLBACK").catch(() => undefined);
    const sqlstate = typeof error?.code === "string" && /^[A-Z0-9]{5}$/.test(error.code) ? ` (${error.code})` : "";
    throw new Error(`No fue posible verificar los esquemas del titular y bienvenida en modo lectura${sqlstate}.`);
  } finally {
    await client.end().catch(() => undefined);
  }
}

const catalogChecks = [
  'SELECT "draftId", "revision", "sealed", "ticketHash", "mobileHash", "faceHash", "docHash", "processUuid", "state", "creditoId", "createdAt", "updatedAt", "completedAt" FROM public."AucoFactoryProcess" LIMIT 0',
  'SELECT "draftId", "revision", "state", "createdAt" FROM public."AucoFactoryAudit" LIMIT 0',
  'SELECT "eventKey", "kind", "processHash", "status", "finished", "needsReview", "receivedAt" FROM public."AucoWebhookInbox" LIMIT 0',
  'SELECT id, "usuarioId", "vendedorId", "sedeId", "clienteDocumento", imei, payload, estado, "withdrawalRequestedAt", "currentStep", "creditoId", "closedAt", "closedReason", "expiresAt", "createdAt" FROM public."CreditoBorrador" LIMIT 0',
  'SELECT "draftId" FROM public."VeriffIdentityValidation" LIMIT 0',
  'SELECT "draftId" FROM public."FirmaSeguroProcess" LIMIT 0',
  'SELECT "draftId" FROM public."FirmaSeguroDraftDispatch" LIMIT 0',
  'SELECT "draftId", "revision", "sealed", "ticketHash", "mobileHash", "faceHash", "docHash", "processUuid", "state", "creditoId", "completedAt", "previousProcessUuid", "requestedByUserId", "reason", "sourceHash", "createdAt", "updatedAt" FROM public."AucoApprovalReissue" LIMIT 0',
  'SELECT "processUuid", "revision", "state", "createdAt" FROM public."AucoApprovalReissueAudit" LIMIT 0',
  'SELECT s."sourceRevision", s."sourceReviewHash", t."targetReviewHash" FROM public."AucoApprovalCallSeal" s JOIN public."AucoApprovalCallContinuation" t USING ("processUuid") LIMIT 0',
];

// The administrative review is stored in the existing sealed AUCO receipt.
// Check the installed schema and privileges without migrations or reading case data.
export async function verifyAucoAdminReviewRelease(env = process.env, createClient = config => new Client(config)) {
  if (!env.DATABASE_URL) throw new Error("Configuración de base de datos AUCO incompleta.");
  const client = createClient({ connectionString: env.DATABASE_URL, connectionTimeoutMillis: 10_000,
    application_name: "finserpay-auco-admin-review-check" });
  let begun = false;
  try {
    await client.connect();
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    begun = true;
    await client.query("SET LOCAL statement_timeout = '20s'");
    for (const query of catalogChecks) await client.query(query);
    const { rows } = await client.query(`SELECT
      has_table_privilege(current_user, 'public."AucoFactoryProcess"', 'UPDATE') AND
      has_table_privilege(current_user, 'public."AucoFactoryAudit"', 'INSERT') AND
      has_column_privilege(current_user, 'public."AucoWebhookInbox"', 'needsReview', 'UPDATE') AS ready`);
    if (rows.length !== 1 || rows[0].ready !== true) throw new Error("AUCO_SCHEMA_PERMISSIONS");
    await client.query("COMMIT");
    begun = false;
  } catch (error) {
    if (begun) await client.query("ROLLBACK").catch(() => undefined);
    const sqlstate = typeof error?.code === "string" && /^[A-Z0-9]{5}$/.test(error.code) ? ` (${error.code})` : "";
    throw new Error(`No fue posible verificar el esquema o los permisos de AUCO en modo lectura${sqlstate}.`);
  } finally {
    await client.end().catch(() => undefined);
  }
}
