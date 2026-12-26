import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";

const roles = [
  ["FINSER_MFIN_RUNTIME", "finser_mfin_runtime_login", "finser_movil_capture_runtime"],
  ["FINSER_MFIN_WRITER", "finser_mfin_writer_login", "finser_movil_institutional_writer"],
  ["FINSER_MFIN_PRINCIPAL_PROVISIONER", "finser_mfin_provisioner_login", "finser_movil_principal_provisioner"],
  ["FINSER_MFIN_PROVIDER_RECEIPT_WRITER", "finser_mfin_receipt_writer_login", "finser_movil_provider_receipt_writer"],
];
const unavailable = () => new Error("No se pudieron acreditar las cuentas institucionales segregadas.");

export function createScramVerifier(password, salt = randomBytes(16)) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(password) || !Buffer.isBuffer(salt) || salt.length !== 16) throw unavailable();
  const iterations = 4096;
  const salted = pbkdf2Sync(password, salt, iterations, 32, "sha256");
  const clientKey = createHmac("sha256", salted).update("Client Key").digest();
  const storedKey = createHash("sha256").update(clientKey).digest("base64");
  const serverKey = createHmac("sha256", salted).update("Server Key").digest("base64");
  salted.fill(0);
  clientKey.fill(0);
  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${storedKey}:${serverKey}`;
}

export function readDedicatedLoginPlan(env, ownerUrl) {
  if (env.FINSER_MFIN_ROLE_BOOTSTRAP_ENABLED !== "true") throw unavailable();
  const owner = new URL(ownerUrl);
  if (!owner.hostname.endsWith(".railway.internal")) throw unavailable();
  const passwords = new Set();
  return roles.map(([prefix, login, group]) => {
    const target = new URL(env[prefix + "_DATABASE_URL"]);
    const password = decodeURIComponent(target.password);
    if (env[prefix + "_LOGIN_ROLE"] !== login || decodeURIComponent(target.username) !== login ||
        target.hostname !== owner.hostname || (target.port || "5432") !== (owner.port || "5432") ||
        target.pathname !== owner.pathname || target.search || target.hash ||
        password === decodeURIComponent(owner.password) || passwords.has(password) ||
        !/^[A-Za-z0-9_-]{43}$/.test(password)) throw unavailable();
    passwords.add(password);
    return { login, group, verifier: createScramVerifier(password) };
  });
}

export async function installDedicatedLogins(tx, plan) {
  if (!Array.isArray(plan) || plan.length !== roles.length) throw unavailable();
  let created = 0;
  for (let index = 0; index < roles.length; index++) {
    const [, login, group] = roles[index];
    const item = plan[index];
    if (item.login !== login || item.group !== group ||
        !/^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/.test(item.verifier)) throw unavailable();
    const existing = await tx.query("SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname=$1) AS present", [login]);
    if (!existing.rows[0]?.present) {
      // PostgreSQL accepts an existing SCRAM verifier; the password itself never enters SQL.
      await tx.exec(`CREATE ROLE "${login}" LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${item.verifier}'`);
      await tx.exec(`GRANT "${group}" TO "${login}"`);
      created++;
    }
    const status = await tx.query(`SELECT r.rolcanlogin AND NOT (r.rolinherit OR r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication)
      AND pg_has_role(r.rolname,$2,'MEMBER')
      AND (SELECT count(*) FROM pg_auth_members m WHERE m.member=r.oid)=1 AS valid
      FROM pg_roles r WHERE r.rolname=$1`, [login, group]);
    if (status.rows[0]?.valid !== true) throw unavailable();
  }
  return { created, dedicatedRoles: roles.length, verified: true };
}
