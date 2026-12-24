import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "node:path";
import { Client } from "pg";
import { createJiti } from "jiti";

const root = fileURLToPath(new URL("../", import.meta.url));
const jiti = createJiti(import.meta.url, { fsCache: false, alias: { "@": root } });
const { validateHistoricalClaimPackage, checkVerifiedHistoricalClaimIdentities } = await jiti.import("../lib/fianza-registry-historical-import.ts");
const { claimRegistryPortfolioAccess } = await jiti.import("../lib/fianza-registry-portfolio.ts");
const { registryPostgres } = await jiti.import("../lib/fianza-registry-postgres.ts");
const { buildCreditPaymentPlan } = await jiti.import("../lib/credit-payment-plan.ts");
const { isExcludedCarteraCreditState } = await jiti.import("../lib/cartera-export.ts");
const files = { seed: "seed.json", registry: "registry.json", cross: "cartera-cross.json", selection: "seleccion-export.json" };
const tables = ["fianza_claim_registry", "fianza_claim_event", "fianza_claim_credit_identity", "fianza_claim_portfolio_cross"];
const functions = ["fianza_claim_event_immutable", "fianza_claim_registry_guard"];
const authColumns = { Usuario: ["id", "rolId", "sedeId", "activo"], Rol: ["id", "nombre"],
  Sede: ["id", "aliadoId", "activa"], Aliado: ["id", "codigo", "activo"] };

class InstallError extends Error {}
function requireCondition(condition, message) {
  if (!condition) throw new InstallError(message);
}
function identifier(value) { return '"' + value.replaceAll('"', '""') + '"'; }
function table(value) { return `public.${identifier(value)}`; }
const sum = values => values.reduce((a, b) => a + b, 0);

export async function readHistoricalPackage(directory = join(root, "tmp", "reclamaciones-afianzamos")) {
  const entries = await Promise.all(Object.entries(files).map(async ([key, filename]) => {
    const path = join(directory, filename);
    const info = await lstat(path);
    requireCondition(info.isFile() && info.size < 8_000_000, "Paquete histórico inválido.");
    const bytes = await readFile(path);
    return { key, value: JSON.parse(bytes.toString("utf8")), digest: createHash("sha256").update(bytes).digest("hex") };
  }));
  const validated = validateHistoricalClaimPackage(Object.fromEntries(entries.map(entry => [entry.key, entry.value])));
  const sha256 = Object.fromEntries(entries.map(entry => [entry.key, entry.digest]));
  return { validated, sha256, importOperation: "import-" + sha256.registry.slice(0, 40), crossOperation: "cross-" + sha256.cross.slice(0, 40) };
}

function importSettings(env, mode) {
  const databaseUrl = env.FINSER_CLAIMS_IMPORT_DATABASE_URL;
  const database = env.FINSER_CLAIMS_IMPORT_EXPECTED_DATABASE;
  const owner = env.FINSER_CLAIMS_IMPORT_EXPECTED_USER;
  const runtime = env.FINSER_CLAIMS_APP_DB_ROLE;
  const actorId = Number(env.FINSER_CLAIMS_IMPORT_ACTOR_ID);
  const password = env.FINSER_CLAIMS_DB_PASSWORD;
  requireCondition(databaseUrl && database && owner && runtime === "finser_claims_runtime" &&
    runtime !== owner && Number.isInteger(actorId) && actorId > 0 && actorId <= 2147483647,
  "Falta la conexión de importación, destino, actor nominal o rol dedicado.");
  if (mode === "apply") requireCondition(typeof password === "string" && /^[A-Za-z0-9_-]{32,256}$/.test(password),
    "Falta la contraseña dedicada aleatoria de al menos 32 caracteres ASCII seguros.");
  const url = new URL(databaseUrl);
  requireCondition(["postgresql:", "postgres:"].includes(url.protocol) && url.hostname &&
    decodeURIComponent(url.username) === owner && decodeURIComponent(url.pathname.slice(1)) === database &&
    !url.searchParams.has("host") && !url.searchParams.has("user") && !url.searchParams.has("dbname"),
  "La conexión suministrada no corresponde al destino declarado.");
  const remote = !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const peerFingerprint = env.FINSER_CLAIMS_IMPORT_PEER_FINGERPRINT;
  const systemIdentifier = env.FINSER_CLAIMS_IMPORT_SYSTEM_IDENTIFIER;
  if (remote) requireCondition(
    ["no-verify", "verify-full", "require"].includes(url.searchParams.get("sslmode")) &&
    typeof peerFingerprint === "string" && /^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(peerFingerprint) &&
    typeof systemIdentifier === "string" && /^\d+$/.test(systemIdentifier),
  "La conexión remota exige TLS y el destino comprobado por huella del certificado e identificador del clúster.");
  return { databaseUrl, database, owner, runtime, actor: `usuario-${actorId}`, password, remote, peerFingerprint, systemIdentifier };
}

async function databaseIdentity(tx, settings, apply) {
  const { rows: [row] } = await tx.query(`SELECT current_database() AS database, current_user AS principal,
    current_setting('transaction_read_only') AS read_only, r.rolsuper AS superuser, r.rolcreaterole AS create_role,
    has_schema_privilege(current_user,'public','CREATE') AS create_schema_objects
    FROM pg_roles r WHERE r.rolname=current_user`);
  requireCondition(row?.database === settings.database && row.principal === settings.owner &&
    row.read_only === (apply ? "off" : "on"), "El destino o modo transaccional no coincide con la autorización.");
  return row;
}

async function verifyPortfolio(tx, bundle, settings, apply) {
  const { validated } = bundle;
  const access = claimRegistryPortfolioAccess(validated.historicalIds, { lockRows: apply });
  requireCondition(await access.authorize(tx, apply ? "import" : "read", settings.actor),
    "El actor nominal no es administrador central activo.");
  const folios = validated.registry.batch.lines.map(line => line.credit);
  const identities = checkVerifiedHistoricalClaimIdentities(validated, await access.resolveCreditIds(tx, folios));
  const ids = Object.values(identities);
  const { rows } = await tx.query(`SELECT id, estado, "montoCredito", "valorCuota", "plazoMeses", "frecuenciaPago",
      "planCapitalVigente", "fechaPrimerPago", "fechaProximoPago", "pazYSalvoEmitidoAt", now() AS cut
      FROM public."Credito" WHERE id = ANY($1::integer[])`, [ids]);
  const { rows: payments } = await tx.query(`SELECT "creditoId", valor, "fechaAbono" FROM public."CreditoAbono"
    WHERE "creditoId"=ANY($1::integer[]) AND estado<>'ANULADO' ORDER BY "fechaAbono",id`, [ids]);
  const rowsById = new Map(rows.map(row => [row.id, row]));
  requireCondition(rowsById.size === 44, "No todos los créditos vigentes pudieron comprobarse.");
  const reviewed = validated.registry.batch.lines.map(line => {
    const row = rowsById.get(identities[line.credit]);
    requireCondition(row && !isExcludedCarteraCreditState(row.estado), "Un crédito archivado está anulado o cancelado en Cartera.");
    const plan = buildCreditPaymentPlan({ ...row, today: row.cut, settled: Boolean(row.pazYSalvoEmitidoAt),
      abonos: payments.filter(payment => payment.creditoId === row.id) });
    const balance = Math.round(plan.saldoPendiente * 100);
    const overdue = Math.round(sum(plan.installments.filter(item => item.estaEnMora && item.saldoPendiente > 0)
      .map(item => item.saldoPendiente)) * 100);
    requireCondition(Number.isSafeInteger(balance) && Number.isSafeInteger(overdue) && balance >= 0 && overdue >= 0,
      "El cálculo vigente de Cartera contiene un saldo inválido.");
    return { status: line.status, balance, overdue };
  });
  const excluded = reviewed.filter(row => row.status === "EXCLUIDO");
  const pending = reviewed.filter(row => row.status === "PENDIENTE_RADICACION");
  const result = { verifiedIdentities: ids.length, currentlyOverdue: pending.filter(row => row.balance > 0 && row.overdue > 0).length,
    excludedCurrentlySettled: excluded.length === 1 && excluded[0].balance === 0 && excluded[0].overdue === 0,
    currentPendingBalanceCents: sum(pending.map(row => row.balance)), currentPendingOverdueCents: sum(pending.map(row => row.overdue)) };
  requireCondition(result.excludedCurrentlySettled, "La exclusión saldada del lote requiere revisión vigente.");
  requireCondition(result.currentlyOverdue === 43, "Hay créditos pendientes que ya no están en mora; revise el lote antes de cargar.");
  return { identities, result };
}

async function schemaStatus(tx, owner) {
  const { rows: relations } = await tx.query(`SELECT c.relname AS name, c.relkind AS kind, pg_get_userbyid(c.relowner) AS owner
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname=ANY($1::text[])`, [tables]);
  const { rows: procedures } = await tx.query(`SELECT p.proname AS name, pg_get_userbyid(p.proowner) AS owner,
    p.prosecdef AS elevated, p.pronargs::int AS arguments FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname=ANY($1::text[])`, [functions]);
  if (relations.length === 0 && procedures.length === 0) return false;
  requireCondition(relations.length === tables.length && relations.every(row => row.owner === owner && row.kind === "r") &&
    procedures.length === functions.length && procedures.every(row => row.owner === owner && !row.elevated && row.arguments === 0),
  "El esquema de reclamaciones existe parcialmente o con propietarios distintos; se requiere revisión.");
  const { rows: fk } = await tx.query(`SELECT conname FROM pg_constraint WHERE conrelid='public.fianza_claim_credit_identity'::regclass
    AND confrelid='public."Credito"'::regclass AND contype='f' AND convalidated AND confdeltype='r' AND confupdtype IN ('r','a')
    AND pg_get_constraintdef(oid) LIKE 'FOREIGN KEY (credit_id) REFERENCES %"Credito"(id)%'`);
  const { rows: triggers } = await tx.query(`SELECT t.tgname AS name FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname=ANY($1::text[])
    AND NOT t.tgisinternal AND t.tgenabled IN ('O','A') AND t.tgfoid IN (SELECT oid FROM pg_proc
      WHERE pronamespace='public'::regnamespace AND proname=ANY($2::text[]))`, [tables, functions]);
  const expected = ["event", "credit", "cross"].flatMap(name => [`fianza_claim_${name}_protect_changes`, `fianza_claim_${name}_protect_truncate`])
    .concat("fianza_claim_registry_protect", "fianza_claim_registry_protect_truncate");
  requireCondition(fk.length === 1 && triggers.length === expected.length && expected.every(name => triggers.some(row => row.name === name)),
    "No se verificó la clave foránea o las ocho protecciones de auditoría.");
  return true;
}

async function runtimeRole(tx, role) {
  const { rows: [row] } = await tx.query(`SELECT r.rolcanlogin AS login, r.rolsuper AS superuser, r.rolcreaterole AS create_role,
    r.rolcreatedb AS create_db, r.rolreplication AS replication, r.rolbypassrls AS bypass_rls, r.rolinherit AS inherit,
    EXISTS(SELECT 1 FROM pg_auth_members WHERE member=r.oid OR roleid=r.oid) AS memberships
    FROM pg_roles r WHERE rolname=$1`, [role]);
  if (!row) return false;
  requireCondition(row.login && !row.superuser && !row.create_role && !row.create_db && !row.replication && !row.bypass_rls &&
    !row.inherit && !row.memberships, "El rol dedicado existente posee privilegios o membresías no permitidas.");
  return true;
}

async function createRuntimeRole(tx, settings) {
  // Supply a SCRAM verifier instead of interpolating the actual credential in DDL.
  const salt = randomBytes(16);
  const iterations = 4096;
  const salted = pbkdf2Sync(settings.password, salt, iterations, 32, "sha256");
  const clientKey = createHmac("sha256", salted).update("Client Key").digest();
  const storedKey = createHash("sha256").update(clientKey).digest("base64");
  const serverKey = createHmac("sha256", salted).update("Server Key").digest("base64");
  const verifier = `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${storedKey}:${serverKey}`;
  await tx.query(`CREATE ROLE ${identifier(settings.runtime)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD '${verifier}'`);
}

async function grantRuntime(tx, settings) {
  const role = identifier(settings.runtime);
  await tx.query(`GRANT CONNECT ON DATABASE ${identifier(settings.database)} TO ${role}; GRANT USAGE ON SCHEMA public TO ${role};
    ALTER ROLE ${role} IN DATABASE ${identifier(settings.database)} SET search_path=pg_catalog,public`);
  for (const [name, columns] of Object.entries(authColumns)) {
    await tx.query(`GRANT SELECT(${columns.map(identifier).join(",")}) ON ${table(name)} TO ${role}`);
  }
  for (const name of tables) {
    await tx.query(`REVOKE ALL ON ${table(name)} FROM PUBLIC, ${role}; GRANT SELECT ON ${table(name)} TO ${role}`);
  }
  await tx.query(`GRANT INSERT ON public.fianza_claim_event TO ${role};
    GRANT UPDATE(version,projection_text) ON public.fianza_claim_registry TO ${role}`);
  for (const name of functions) await tx.query(`REVOKE ALL ON FUNCTION public.${identifier(name)}() FROM PUBLIC, ${role}`);
}

async function verifyRuntimePrivileges(tx, role) {
  requireCondition(await runtimeRole(tx, role), "No existe el rol dedicado de reclamaciones.");
  const { rows } = await tx.query(`SELECT c.relname AS name,
    has_table_privilege($1,c.oid,'SELECT') AS all_select, has_table_privilege($1,c.oid,'INSERT') AS insert,
    has_any_column_privilege($1,c.oid,'INSERT') AS column_insert, has_any_column_privilege($1,c.oid,'UPDATE') AS update,
    has_table_privilege($1,c.oid,'DELETE') AS delete, has_table_privilege($1,c.oid,'TRUNCATE') AS truncate,
    has_table_privilege($1,c.oid,'TRIGGER') AS trigger, has_table_privilege($1,c.oid,'REFERENCES') AS references
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p')`, [role]);
  for (const row of rows) {
    const expectedInsert = row.name === "fianza_claim_event";
    const expectedUpdate = row.name === "fianza_claim_registry";
    requireCondition(row.insert === expectedInsert && row.column_insert === expectedInsert && row.update === expectedUpdate &&
      !row.delete && !row.truncate && !row.trigger && !row.references && row.all_select === tables.includes(row.name),
    "El rol dedicado recibió permisos efectivos fuera del alcance del registro.");
  }
  requireCondition(tables.every(name => rows.some(row => row.name === name)), "Faltan tablas para verificar privilegios efectivos.");
  const { rows: [registry] } = await tx.query(`SELECT bool_and(has_column_privilege($1,'public.fianza_claim_registry',attname,'UPDATE')=
    (attname IN ('version','projection_text'))) AS exact FROM pg_attribute WHERE attrelid='public.fianza_claim_registry'::regclass AND attnum>0 AND NOT attisdropped`, [role]);
  requireCondition(registry.exact, "Los permisos de la proyección del lote no son exactos.");
  for (const [name, columns] of Object.entries(authColumns)) {
    const { rows: [result] } = await tx.query(`SELECT bool_and(has_column_privilege($1,$2,attname,'SELECT')=(attname=ANY($3::text[]))) AS exact
      FROM pg_attribute WHERE attrelid=$2::regclass AND attnum>0 AND NOT attisdropped`, [role, table(name), columns]);
    requireCondition(result.exact, "Los permisos de identidad nominal no son exactos.");
  }
  // No CREATE on public (including effective PUBLIC privileges) and no read of other core columns.
  const { rows: [extra] } = await tx.query(`SELECT has_schema_privilege($1,'public','CREATE') AS create_public,
    EXISTS(SELECT 1 FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind IN ('r','p') AND a.attnum>0 AND NOT a.attisdropped
      AND c.relname<>ALL($2::text[]) AND has_column_privilege($1,c.oid,a.attname,'SELECT')) AS extra_read`,
  [role, [...tables, ...Object.keys(authColumns)]]);
  requireCondition(!extra.create_public && !extra.extra_read, "El rol dedicado hereda acceso público excesivo; revise privilegios del proveedor.");
  return true;
}

export async function installImport(tx, bundle, settings, apply) {
  const principal = await databaseIdentity(tx, settings, apply);
  if (apply) await tx.query("SELECT pg_advisory_xact_lock(1609017227,1913331314)");
  const { identities, result } = await verifyPortfolio(tx, bundle, settings, apply);
  const exists = await schemaStatus(tx, settings.owner);
  const roleExists = await runtimeRole(tx, settings.runtime);
  requireCondition(exists === roleExists, "El esquema y rol dedicado no concuerdan; se requiere revisión antes de importar.");
  requireCondition(exists || (principal.create_schema_objects && (principal.superuser || principal.create_role)),
    "El usuario de gestión carece de permisos para instalar las cuatro tablas y el rol dedicado.");

  if (exists) await verifyRuntimePrivileges(tx, settings.runtime);
  if (!apply) return { mode: "CHECK_READ_ONLY", schemaInstalled: exists, dedicatedRoleInstalled: roleExists,
    ...result, ...bundle.validated.metadata, verifiedIdentities: result.verifiedIdentities, sha256: bundle.sha256 };

  if (!exists) {
    const ddl = await readFile(new URL("../docs/fianzas/reclamaciones-schema.sql", import.meta.url), "utf8");
    await tx.query("SET LOCAL search_path=public,pg_catalog");
    await tx.query(ddl);
    await tx.query(`ALTER TABLE public.fianza_claim_credit_identity ADD CONSTRAINT fianza_claim_credit_identity_credit_fk
      FOREIGN KEY (credit_id) REFERENCES public."Credito"(id) ON DELETE RESTRICT`);
    await createRuntimeRole(tx, settings);
    await grantRuntime(tx, settings);
    requireCondition(await schemaStatus(tx, settings.owner), "La instalación del esquema no está completa.");
    await verifyRuntimePrivileges(tx, settings.runtime);
  }

  // The repository uses the existing outer transaction; both operations and the
  // targeted schema installation roll back together on any failed verification.
  const repository = registryPostgres({ transaction: work => work(tx) }, bundle.validated.registry.batch.id,
    claimRegistryPortfolioAccess(identities));
  const registry = await repository.importRegistry(bundle.validated.registry, settings.actor, bundle.importOperation);
  await repository.recordCross(bundle.validated.cross, settings.actor, bundle.crossOperation);
  const saved = await repository.read(settings.actor);
  const cross = await repository.readCross(settings.actor);
  requireCondition(saved.version === registry.version && saved.batch.lines.length === 44 &&
    saved.history[1]?.kind === "exclude" && cross && cross.rows.length === 44, "El lote escrito no pasó la lectura de verificación.");
  const { rows: [bindings] } = await tx.query(`SELECT count(*)::int AS total FROM public.fianza_claim_credit_identity WHERE batch_id=$1`, [saved.batch.id]);
  requireCondition(bindings.total === 44, "El lote no conserva las 44 identidades persistentes.");
  return { mode: "APPLIED", schemaInstalled: true, alreadyInstalled: exists, dedicatedRoleInstalled: true, ...bundle.validated.metadata,
    ...result, persistedVersion: saved.version, persistedTotal: saved.batch.lines.length,
    currentPending: saved.batch.lines.filter(line => line.status === "PENDIENTE_RADICACION").length,
    currentExcluded: saved.batch.lines.filter(line => line.status === "EXCLUIDO").length, sha256: bundle.sha256 };
}

async function main() {
  const mode = { "--check": "check", "--apply": "apply" }[process.argv[2]];
  requireCondition(mode && process.argv.length === 3, "Indique exactamente --check o --apply.");
  const settings = importSettings(process.env, mode);
  const bundle = await readHistoricalPackage();
  const client = new Client({ connectionString: settings.databaseUrl, connectionTimeoutMillis: 15000 });
  await client.connect();
  try {
    if (settings.remote) {
      const stream = client.connection.stream;
      requireCondition(stream?.encrypted === true &&
        stream.getPeerCertificate?.()?.fingerprint256 === settings.peerFingerprint,
      "La huella TLS del destino cambió; se detuvo la importación.");
    }
    await client.query(mode === "apply" ? "BEGIN ISOLATION LEVEL SERIALIZABLE" : "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL search_path=public,pg_catalog; SET LOCAL statement_timeout='45000ms'; SET LOCAL lock_timeout='5000ms'");
    try {
      if (settings.remote) {
        const { rows: [peer] } = await client.query(`SELECT ssl, version, bits,
          (pg_control_system()).system_identifier::text AS system_identifier
          FROM pg_stat_ssl WHERE pid=pg_backend_pid()`);
        requireCondition(peer?.ssl === true && peer.version === "TLSv1.3" && peer.bits >= 128 &&
          peer.system_identifier === settings.systemIdentifier,
        "No se confirmó el cifrado TLS y el identificador del clúster comprobado.");
      }
      const result = await installImport(client, bundle, settings, mode === "apply");
      await client.query(mode === "apply" ? "COMMIT" : "ROLLBACK");
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  } finally { await client.end(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(); }
  catch (error) {
    // PostgreSQL exceptions can echo sensitive data; only report controlled messages or SQLSTATE.
    const code = typeof error?.code === "string" && /^[A-Z0-9_-]{1,32}$/.test(error.code) ? error.code : "VALIDATION";
    console.error(error instanceof InstallError ? error.message : `No se completó la operación (${code}).`);
    process.exitCode = 1;
  }
}
