import { readFile } from "node:fs/promises";
import pg from "pg";
const connectionString=String(process.env.DATABASE_URL||"").trim();
if(!connectionString) throw new Error("DATABASE_URL no está configurada para las autorizaciones de venta.");
const client=new pg.Client({application_name:"finserpay-manual-sale-schema",connectionString,connectionTimeoutMillis:10000});
try {
  const sql=await readFile(new URL("./setup-manual-sale-authorization.sql",import.meta.url),"utf8");
  await client.connect();
  await client.query("SET lock_timeout = '10s'");
  await client.query("SET statement_timeout = '60s'");
  await client.query(sql);
  console.log("Esquema de autorizaciones de venta preparado.");
} catch(error) {
  const code=String(error?.code||"").replace(/[^A-Z0-9_]/gi,"").slice(0,24);
  throw new Error(`No se pudo preparar la autorización de venta${code?` (${code})`:""}.`);
} finally {await client.end().catch(()=>undefined);}
