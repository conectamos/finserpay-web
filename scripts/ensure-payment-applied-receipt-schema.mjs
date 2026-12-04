import pg from "pg";
import { installPaymentAppliedReceiptSchema } from "./payment-applied-receipt-schema.mjs";
const connectionString=String(process.env.DATABASE_URL||"").trim();
if(!connectionString)throw new Error("DATABASE_URL no está configurada para preparar los recibos de pagos manuales.");
const client=new pg.Client({connectionString,connectionTimeoutMillis:10000,application_name:"finserpay-payment-applied-receipt-schema"});
try{
  await client.connect();await installPaymentAppliedReceiptSchema(client);
  console.log("Esquema de recibos de pagos manuales verificado.");
}catch(error){
  const code=String(error?.code||"").replace(/[^A-Z0-9_]/gi,"").slice(0,24);
  throw new Error("No se pudo preparar el esquema de recibos de pagos manuales"+(code?` (${code})`:"")+".");
}finally{await client.end().catch(()=>undefined);}
