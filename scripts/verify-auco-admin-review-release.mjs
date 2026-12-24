import { Client } from "pg";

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
