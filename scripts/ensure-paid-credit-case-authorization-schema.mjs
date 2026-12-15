import { readFile } from "node:fs/promises";
import pg from "pg";
const connectionString=String(process.env.DATABASE_URL||"").trim();
if(!connectionString) throw new Error("DATABASE_URL no está configurada para la autorización individual.");
const client=new pg.Client({application_name:"finserpay-paid-credit-case-schema",connectionString,connectionTimeoutMillis:10000});
try {
  const sql=await readFile(new URL("./setup-paid-credit-case-authorization.sql",import.meta.url),"utf8");
  await client.connect();
  await client.query("SET lock_timeout = '10s'");
  await client.query("SET statement_timeout = '60s'");
  await client.query(sql);
  console.log("Esquema de autorización individual preparado.");
} catch(error) {
  const code=String(error?.code||"").replace(/[^A-Z0-9_]/gi,"").slice(0,24);
  throw new Error(`No se pudo preparar la autorización individual${code?` (${code})`:""}.`);
} finally {await client.end().catch(()=>undefined);}
