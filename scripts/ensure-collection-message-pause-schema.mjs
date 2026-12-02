import pg from "pg";
import { installCollectionMessagePauseSchema } from "./collection-message-pause-schema.mjs";

const connectionString=String(process.env.DATABASE_URL||"").trim();
if(!connectionString)throw new Error("DATABASE_URL no está configurada para preparar la pausa de mensajes.");
const client=new pg.Client({connectionString,connectionTimeoutMillis:10000,application_name:"finserpay-collection-message-pause-schema"});
try{
  await client.connect();
  await installCollectionMessagePauseSchema(client);
  console.log("Esquema de pausa de mensajes de cobro verificado.");
}catch(error){
  const code=String(error?.code||"").replace(/[^A-Z0-9_]/gi,"").slice(0,24);
  throw new Error("No se pudo preparar la pausa de mensajes"+(code?" ("+code+")":"")+".");
}finally{await client.end().catch(()=>undefined);}
