import { X509Certificate } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Client } from "pg";
import { normalizeCaFingerprint } from "./movil-ai-mfin/database-ca.mjs";

const selector = "FINSER_VENDEDOR_CHAT_RELEASE_COMMIT";
const caPin = "382f4fad47d483576d9f640e5221549362fc99299cdfa87fde4135bd0a2eee48";

export function verifySellerRelease(env) {
  const sha = env[selector];
  if (!/^[a-f0-9]{40}$/.test(sha ?? "") || sha !== env.RAILWAY_GIT_COMMIT_SHA ||
      Object.entries(env).some(([key,value]) => key !== selector && key.endsWith("_COMMIT") && value === sha) ||
      env.RAILWAY_PROJECT_ID !== "553ba125-2eaa-426a-9dba-f410db05d70c" ||
      env.RAILWAY_ENVIRONMENT_ID !== "80287179-736d-4d4e-85c1-69630c0ee732" ||
      env.RAILWAY_SERVICE_ID !== "1c3af6e8-656e-4746-b097-9f046de1303e" ||
      env.FINSER_VENDEDOR_CHAT_ENABLED !== "true" ||
      !(env.SESSION_SECRET ?? env.AUTH_SECRET ?? env.NEXTAUTH_SECRET) ||
      Buffer.byteLength(env.DATACREDITO_AUDIT_HMAC_SECRET ?? "") < 32)
    throw Error("SELLER_CHAT_RELEASE_MISMATCH");
}

function connection(env) {
  const url = new URL(env.DATABASE_URL);
  const ca = new X509Certificate(env.FINSER_MOVIL_COLLECTIONS_LIVE_PG_CA_PEM);
  if (!["postgresql:", "postgres:"].includes(url.protocol) || !url.hostname.endsWith(".railway.internal") ||
      !url.username || !url.password || !/^\/[a-zA-Z0-9_-]+$/.test(url.pathname) ||
      !ca.ca || !ca.verify(ca.publicKey) || ca.subject !== ca.issuer ||
      Date.now() < Date.parse(ca.validFrom) || Date.now() >= Date.parse(ca.validTo) ||
      normalizeCaFingerprint(ca.fingerprint256) !== caPin ||
      normalizeCaFingerprint(env.FINSER_MOVIL_COLLECTIONS_LIVE_PG_CA_SHA256) !== caPin)
    throw Error("SELLER_CHAT_TLS");
  return { host:url.hostname, port:Number(url.port || 5432), database:url.pathname.slice(1),
    user:decodeURIComponent(url.username), password:decodeURIComponent(url.password),
    ssl:{ca:ca.toString(),rejectUnauthorized:true}, connectionTimeoutMillis:5000,
    statement_timeout:15000, application_name:"finser-vendedor-chat-install" };
}

const withdrawalGuard = `SELECT count(*)=2 AS ready FROM pg_catalog.pg_trigger t
  WHERE t.tgenabled IN ('O','A') AND NOT t.tgisinternal AND (
    (t.tgrelid='public."CreditoBorrador"'::regclass AND t.tgname='CreditoBorrador_withdrawal_guard'
     AND t.tgfoid=to_regprocedure('public.protect_solicitud_withdrawal()'))
    OR (t.tgrelid='public."SolicitudWithdrawalAudit"'::regclass AND t.tgname='SolicitudWithdrawalAudit_immutable'
     AND t.tgfoid=to_regprocedure('public.reject_solicitud_withdrawal_audit_mutation()')))`;

const installed = `SELECT
  EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public."CreditoBorrador"'::regclass
    AND tgname='zz_CreditoBorrador_seller_chat_step_one' AND tgtype=23 AND tgenabled IN ('O','A')
    AND tgfoid=to_regprocedure('public.track_seller_chat_step_one()')) AND
  EXISTS (SELECT FROM pg_attribute WHERE attrelid='public."CreditoBorrador"'::regclass
    AND attname='sellerChatStepOneOnly' AND atttypid='bool'::regtype AND NOT attnotnull AND NOT atthasdef AND NOT attisdropped) AND
  EXISTS (SELECT FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND c.conkey=ARRAY[a.attnum]
    WHERE c.conrelid='public."VendedorChatEvento"'::regclass AND c.contype='u' AND c.convalidated AND a.attname='confirma') AND
  EXISTS (SELECT FROM pg_index WHERE indrelid='public."VendedorChatEvento"'::regclass
    AND indexrelid='public.vendedor_chat_consumo'::regclass AND indisvalid) AS ready`;

// Join the two bundled migrations into one transaction. A partial installation
// must never authorize a withdrawal or reset history on an existing draft.
export async function prepareSellerSchema(db) {
  const journal = await readFile(new URL("./setup-vendedor-chat.sql",import.meta.url),"utf8");
  const tracking = await readFile(new URL("./setup-vendedor-chat-desistir.sql",import.meta.url),"utf8");
  const script = tracking.match(/^(?:--[^\n]*\n)*BEGIN;\s*([\s\S]*?)\s*COMMIT;\s*$/);
  if (!script || /^\s*(BEGIN|COMMIT|ROLLBACK);/im.test(journal + "\n" + script[1]))
    throw Error("SELLER_CHAT_SQL_BUNDLE");
  await db.query("BEGIN");
  try {
    await db.query("SET LOCAL lock_timeout='3000ms'");
    await db.query("SET LOCAL statement_timeout='15000ms'");
    if (!(await db.query(withdrawalGuard)).rows[0]?.ready) throw Error("SELLER_CHAT_WITHDRAWAL_GUARD");
    await db.query(`SELECT "clienteDocumento", "identitySigningReachedAt", "withdrawalRequestedAt",
      "currentStep", "createdAt", "creditoId", "closedAt", estado, payload FROM public."CreditoBorrador" LIMIT 0`);
    await db.query(journal);
    await db.query(`SELECT id,creado,usuario,vendedor,aliado,sede,documento,accion,confirma,resultado,finalizado
      FROM public."VendedorChatEvento" LIMIT 0`);
    await db.query(script[1]);
    if (!(await db.query(installed)).rows[0]?.ready || !(await db.query(withdrawalGuard)).rows[0]?.ready)
      throw Error("SELLER_CHAT_SCHEMA");
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

export async function installSellerRelease(env) {
  verifySellerRelease(env);
  let db, stage="tls";
  try {
    const config=connection(env);
    db=new Client(config);
    await db.connect();
    const { rows:[session] }=await db.query(`SELECT current_user=session_user AND current_user=$1 AND
      ssl IS TRUE AS ready FROM pg_catalog.pg_stat_ssl WHERE pid=pg_backend_pid()`,[config.user]);
    if (!session?.ready) throw Error("SELLER_CHAT_TLS");
    stage="schema";
    await prepareSellerSchema(db);
  } catch (error) {
    const reason = /^[0-9A-Z]{5}$/.test(error?.code ?? "") ? error.code :
      /^SELLER_CHAT_[A-Z_]+$/.test(error?.message ?? "") ? error.message : "unavailable";
    throw Error("SELLER_CHAT_RELEASE " + stage + " " + reason);
  } finally {
    if (db) await db.end().catch(() => undefined);
  }
}
