import { Client } from "pg";

const tables = ["fianza_claim_registry", "fianza_claim_event", "fianza_claim_credit_identity", "fianza_claim_portfolio_cross"];
const runtimeRole = "finser_claims_runtime";

class ReleaseCheckError extends Error {}
function ensure(condition, message) {
  if (!condition) throw new ReleaseCheckError(message);
}

export function claimsReleaseDatabaseUrl(env) {
  ensure(env.FINSER_CLAIMS_ADMIN_RELEASE === "1" &&
    /^[A-Z0-9][A-Z0-9._-]{0,79}$/i.test(env.FINSER_CLAIMS_ADMIN_BATCH_ID ?? "") &&
    (!env.FINSER_CLAIMS_PREPRODUCTION || env.FINSER_CLAIMS_PREPRODUCTION === "0"),
  "Configuración de publicación administrativa incompleta.");
  try {
    const origin = new URL(env.FINSER_CLAIMS_ADMIN_ORIGIN);
    const principal = new URL(env.DATABASE_URL);
    const claims = new URL(env.FINSER_CLAIMS_DATABASE_URL);
    ensure(origin.protocol === "https:" && origin.origin === env.FINSER_CLAIMS_ADMIN_ORIGIN &&
      ["postgresql:", "postgres:"].includes(principal.protocol) &&
      ["postgresql:", "postgres:"].includes(claims.protocol) &&
      claims.hostname && claims.hostname === principal.hostname &&
      (claims.port || "5432") === (principal.port || "5432") && claims.pathname === principal.pathname &&
      decodeURIComponent(claims.username) === runtimeRole && decodeURIComponent(principal.username) !== runtimeRole &&
      claims.password && !claims.hash && [...claims.searchParams.keys()].every(key => key === "sslmode"),
    "La publicación requiere una conexión administrativa dedicada a la base correcta.");
  } catch (error) {
    if (error instanceof ReleaseCheckError) throw error;
    throw new ReleaseCheckError("Configuración de conexión administrativa inválida.");
  }
  return env.FINSER_CLAIMS_DATABASE_URL;
}

export async function verifyClaimsRelease(env = process.env, createClient = config => new Client(config), { verifyInitialBatch = true } = {}) {
  const connectionString = claimsReleaseDatabaseUrl(env);
  const client = createClient({ connectionString, connectionTimeoutMillis: 10_000 });
  let begun = false;
  try {
    await client.connect();
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    begun = true;
    await client.query("SET LOCAL statement_timeout = '20s'");
    const { rows: roles } = await client.query(`
      SELECT r.rolname, r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolreplication, r.rolbypassrls,
             has_database_privilege(current_user, current_database(), 'CREATE') AS db_create,
             has_schema_privilege(current_user, 'public', 'CREATE') AS schema_create,
             EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member = r.oid) AS has_memberships
      FROM pg_roles r WHERE r.rolname = current_user`);
    const role = roles[0];
    ensure(roles.length === 1 && role.rolname === runtimeRole && !role.rolsuper && !role.rolcreaterole &&
      !role.rolcreatedb && !role.rolreplication && !role.rolbypassrls && !role.db_create && !role.schema_create &&
      !role.has_memberships, "El usuario del registro no tiene privilegios suficientemente restringidos.");

    const { rows: claims } = await client.query(`
      SELECT c.relname, pg_get_userbyid(c.relowner) AS owner,
             has_table_privilege(current_user, c.oid, 'SELECT') AS can_read,
             has_table_privilege(current_user, c.oid, 'INSERT') AS can_insert,
             has_table_privilege(current_user, c.oid, 'UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS forbidden_table,
             has_any_column_privilege(current_user, c.oid, 'UPDATE') AS can_update
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = ANY($1::text[])`, [tables]);
    ensure(claims.length === tables.length && claims.every(table => table.owner !== runtimeRole && table.can_read &&
      table.can_insert === (table.relname === "fianza_claim_event") && !table.forbidden_table &&
      table.can_update === (table.relname === "fianza_claim_registry")), "El catálogo o los permisos de reclamaciones no concilian.");

    const { rows: writes } = await client.query(`
      SELECT c.relname, a.attname
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','f')
        AND has_column_privilege(current_user,c.oid,a.attnum,'UPDATE')`);
    ensure(writes.length === 2 && writes.every(column => column.relname === "fianza_claim_registry" &&
      ["version", "projection_text"].includes(column.attname)), "Existen permisos de actualización ajenos al registro.");
    const { rows: [otherWrites] } = await client.query(`
      SELECT count(*)::int AS total
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f')
        AND (has_table_privilege(current_user,c.oid,'DELETE,TRUNCATE,REFERENCES,TRIGGER') OR
          (c.relname <> 'fianza_claim_event' AND has_any_column_privilege(current_user,c.oid,'INSERT')))`);
    ensure(otherWrites.total === 0, "Existen permisos de escritura ajenos al registro administrativo.");

    const { rows: protections } = await client.query(`
      SELECT t.tgname, t.tgenabled FROM pg_trigger t
      JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname=ANY($1::text[]) AND NOT t.tgisinternal`, [tables]);
    const expectedTriggers = ["fianza_claim_event_protect_changes", "fianza_claim_event_protect_truncate",
      "fianza_claim_credit_protect_changes", "fianza_claim_credit_protect_truncate",
      "fianza_claim_cross_protect_changes", "fianza_claim_cross_protect_truncate",
      "fianza_claim_registry_protect", "fianza_claim_registry_protect_truncate"];
    ensure(expectedTriggers.every(name => protections.some(t => t.tgname === name && ["O", "A"].includes(t.tgenabled))),
      "Faltan protecciones de la bitácora de reclamaciones.");
    const { rows: [foreignKey] } = await client.query(`
      SELECT count(*)::int AS total FROM pg_constraint
       WHERE contype='f' AND conrelid='public.fianza_claim_credit_identity'::regclass
         AND confrelid='public."Credito"'::regclass AND convalidated AND confdeltype='r'
         AND pg_get_constraintdef(oid) LIKE 'FOREIGN KEY (credit_id)%'`);
    ensure(foreignKey.total === 1, "Las identidades no están protegidas por la clave de Cartera.");

    // This checks the exact columns used for nominal admin authorization but reads no user records.
    await client.query(`SELECT u.id FROM public."Usuario" u JOIN public."Rol" r ON r.id=u."rolId"
      JOIN public."Sede" s ON s.id=u."sedeId" JOIN public."Aliado" a ON a.id=s."aliadoId"
      WHERE u.activo AND s.activa AND a.activo AND upper(trim(r.nombre))='ADMIN'
        AND upper(trim(a.codigo))='FINSERPAY' LIMIT 0`);

    // Later releases outside the claims workflow validate its schema and write
    // protections without requiring the original commercial batch to stay frozen.
    if (verifyInitialBatch === false) {
      await client.query("COMMIT");
      begun = false;
      return { schemaVerified: true };
    }

    const { rows: [batch] } = await client.query(`
      SELECT r.version, r.loaded_version, r.load_kind,
             count(*) FILTER (WHERE line->>'status'='PENDIENTE_RADICACION')::int AS pending,
             count(*) FILTER (WHERE line->>'status'='EXCLUIDO')::int AS excluded,
             count(*)::int AS lines,
             (SELECT count(*)::int FROM public.fianza_claim_credit_identity i WHERE i.batch_id=r.batch_id) AS identities,
             (SELECT count(*)::int FROM public.fianza_claim_event e WHERE e.batch_id=r.batch_id) AS events,
             (SELECT count(*)::int FROM public.fianza_claim_portfolio_cross x WHERE x.batch_id=r.batch_id) AS crosses,
             (SELECT count(*)::int FROM jsonb_array_elements(r.projection_text::jsonb#>'{batch,lines}') AS declared(value)
               JOIN public.fianza_claim_credit_identity i ON i.batch_id=r.batch_id AND i.folio=declared.value->>'credit') AS bound_lines,
             (SELECT count(*)::int FROM public.fianza_claim_event e WHERE e.batch_id=r.batch_id AND
               ((e.version=0 AND e.event_text::jsonb->>'kind'='import') OR
                (e.version=1 AND e.event_text::jsonb->>'kind'='exclude'))) AS initial_events,
             EXISTS(SELECT 1 FROM public.fianza_claim_portfolio_cross x
               CROSS JOIN LATERAL jsonb_array_elements(x.snapshot_text::jsonb->'rows') AS crossed(value)
               CROSS JOIN LATERAL jsonb_array_elements(r.projection_text::jsonb#>'{batch,lines}') AS declared(value)
               WHERE x.batch_id=r.batch_id AND declared.value->>'status'='EXCLUIDO'
                 AND crossed.value->>'credit'=declared.value->>'credit' AND crossed.value->>'linked'='true'
                 AND crossed.value->>'portfolioBalance'='0' AND crossed.value->>'portfolioOverdue'='0'
                 AND crossed.value->>'portfolioDays'='0' AND crossed.value->>'verifiedCapital'='0') AS excluded_settled
      FROM public.fianza_claim_registry r
      CROSS JOIN LATERAL jsonb_array_elements(r.projection_text::jsonb#>'{batch,lines}') AS item(line)
      WHERE r.batch_id=$1 GROUP BY r.batch_id, r.version, r.loaded_version, r.load_kind`, [env.FINSER_CLAIMS_ADMIN_BATCH_ID]);
    ensure(batch && batch.version === 1 && batch.loaded_version === 1 && batch.load_kind === "IMPORT" &&
      batch.pending === 43 && batch.excluded === 1 && batch.lines === 44 && batch.identities === 44 &&
      batch.bound_lines === 44 && batch.events === 2 && batch.initial_events === 2 && batch.crosses >= 1 &&
      batch.excluded_settled, "El lote inicial no coincide con la carga autorizada.");
    await client.query("COMMIT");
    begun = false;
    return { pending: batch.pending, excluded: batch.excluded, identities: batch.identities, crosses: batch.crosses };
  } catch (error) {
    if (begun) await client.query("ROLLBACK").catch(() => undefined);
    if (error instanceof ReleaseCheckError) throw error;
    const sqlstate = typeof error?.code === "string" && /^[A-Z0-9]{5}$/.test(error.code) ? ` (${error.code})` : "";
    throw new ReleaseCheckError(`No fue posible verificar el registro administrativo en la base de datos${sqlstate}.`);
  } finally {
    await client.end().catch(() => undefined);
  }
}
