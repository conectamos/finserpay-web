import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { createComplianceFixture } from "./mora-extension-compliance-fixture.mjs";
import { loadApprovalModule } from "./credit-approval-test-loader.mjs";

const root=fileURLToPath(new URL("..",import.meta.url));
const jiti=createJiti(import.meta.url,{alias:{"@":root}});
const {PrismaClient}=await jiti.import("../app/generated/prisma/client.ts");
const dates=loadApprovalModule("lib/colombia-date.ts");
const errors=loadApprovalModule("lib/credit-approval-errors.ts");
const policy=loadApprovalModule("lib/mora-extension-compliance-policy.ts");

async function fixture(t){
  const f=await createComplianceFixture();
  const pool=new pg.Pool();
  // Only the wire transport is replaced. Generated Prisma and PrismaPg keep
  // their real result descriptor conversion, including PostgreSQL void/OID2278.
  const query=async(config,params)=>{
    const text=typeof config==="string"?config:config.text;
    const values=typeof config==="string"?params:config.values;
    const result=await f.database.query(text,values,{rowMode:"array"});
    // PrismaPg asks pg to return json/jsonb as raw strings, whereas PGlite
    // normally parses them. Preserve that real pg wire contract in this bridge.
    for(const row of result.rows)for(let index=0;index<result.fields.length;index++){
      if([114,3802].includes(result.fields[index].dataTypeID)&&row[index]!==null&&typeof row[index]!=="string")row[index]=JSON.stringify(row[index]);
    }
    return {...result,rowCount:result.affectedRows};
  };
  pool.query=query;
  pool.connect=async()=>{
    const connection=new pg.Client();
    connection.query=query;
    connection.release=()=>{};
    return connection;
  };
  const client=new PrismaClient({adapter:new PrismaPg(pool)});
  t.after(async()=>{await client.$disconnect();await pool.end();await f.database.close();});
  const service=loadApprovalModule("lib/mora-extension-compliance.ts",{
    "@/lib/prisma":{default:client},"@/lib/analyst-mora-access":{},
    "@/lib/colombia-date":dates,"@/lib/credit-approval-errors":errors,
    "@/lib/mora-exception-schema":{ensureMoraExceptionRequestSchema:async()=>{}},
    "./mora-extension-compliance-policy":policy,
  });
  return {...f,client,service};
}

test("PrismaPg reproduce el fallo real de void/OID2278 y admite el resultado convertido a texto",async t=>{
  const f=await fixture(t);
  const raw=await f.database.query("SELECT public.mora_compliance_refresh('document:1234567','2030-12-05T05:00:00Z'::timestamptz)");
  assert.equal(raw.fields[0].dataTypeID,2278);
  await assert.rejects(()=>f.client.$queryRawUnsafe("SELECT public.mora_compliance_refresh($1,$2::timestamptz)",'document:1234567','2030-12-05T05:00:00Z'),error=>{
    assert.match(String(error.message),/void|2278|deserializ/i);
    return true;
  });
  const result=await f.client.$queryRawUnsafe("SELECT public.mora_compliance_refresh($1,$2::timestamptz)::text AS refreshed",'document:1234567','2030-12-05T05:00:00Z');
  assert.equal(result.length,1);assert.equal(typeof result[0].refreshed,'string');
});

test("la lectura real de cumplimiento funciona dentro de transacción PrismaPg y conserva los 30 días",async t=>{
  const f=await fixture(t),request=await f.createRequest();
  const result=await f.client.$transaction(db=>f.service.readMoraProrrogaCompliance(db,1,new Date('2030-12-05T05:00:00Z'),true));
  assert.equal(result.phase,'RESTRICTED');assert.equal(result.requestId,request.id);
  assert.equal(result.enabledOn,'2031-01-04');assert.equal(result.remainingDays,30);
  assert.equal(result.promiseAmount,106000);assert.equal(result.canRelease,true);
});

test("el bloqueo transaccional de WhatsApp convierte void a texto sin afectar la transacción siguiente",async t=>{
  const f=await fixture(t);
  const raw=await f.database.query("SELECT pg_advisory_xact_lock(hashtextextended('document:1234567',3042026))");
  assert.equal(raw.fields[0].dataTypeID,2278);
  await assert.rejects(()=>f.client.$transaction(db=>db.$queryRawUnsafe('SELECT pg_advisory_xact_lock(hashtextextended($1,3042026))','document:1234567')),error=>{
    assert.match(String(error.message),/void|2278|deserializ/i);return true;
  });
  const result=await f.client.$transaction(async db=>{
    const [lock]=await db.$queryRawUnsafe('SELECT pg_advisory_xact_lock(hashtextextended($1,3042026))::text AS locked','document:1234567');
    const [probe]=await db.$queryRawUnsafe('SELECT 1::integer AS value');
    return {locked:lock.locked,value:probe.value};
  });
  assert.equal(typeof result.locked,'string');assert.equal(result.value,1);
});

test("el worker real de WhatsApp atraviesa claim y guard final con PrismaPg sin resultados void",async t=>{
  const f=await fixture(t),request=await f.createRequest(),clock=new Date('2030-12-05T15:00:00Z');
  await f.client.$transaction(db=>f.service.readMoraProrrogaCompliance(db,1,clock));
  await f.database.exec(`CREATE TABLE "WhatsAppAutomationMetaOutbox"("operationKey" TEXT PRIMARY KEY,status TEXT,wamid TEXT,"acceptedAt" TIMESTAMPTZ,"errorCode" TEXT)`);
  const config=loadApprovalModule('lib/whatsapp-automation-meta-config.ts');
  let pauseChecks=0;
  const {createMoraExtensionComplianceWhatsAppService}=loadApprovalModule('lib/mora-extension-compliance-whatsapp.ts',{
    '@/lib/colombia-date':dates,'@/lib/credit-approval-errors':errors,
    '@/lib/whatsapp':loadApprovalModule('lib/whatsapp.ts'),
    '@/lib/whatsapp-automation-provider':{isMetaAutomationConfigured:config.isMetaAutomationConfigured},
    '@/lib/collection-contact-restriction':loadApprovalModule('lib/collection-contact-restriction.ts'),
    './mora-extension-compliance-policy':loadApprovalModule('lib/mora-extension-compliance-policy.ts'),
    // This transport fixture has no pause-listed customer. Keep only that
    // independent policy isolated; claim and final guard still use PrismaPg.
    '@/lib/collection-message-pause-eligibility':{isCollectionMessagePausedForCredit:async(db,creditId,at)=>{
      assert.equal(typeof db.$queryRawUnsafe,'function');assert.equal(creditId,1);assert.equal(+at,+clock);
      pauseChecks++;return false;
    }},
  });
  const env={WHATSAPP_AUTOMATIONS_PROVIDER:'meta',WHATSAPP_ATTENTION_SEND_ENABLED:'true',WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED:'true',
    WHATSAPP_GRAPH_API_VERSION:'v25.0',WHATSAPP_ATTENTION_ACCESS_TOKEN:'synthetic-not-a-real-token',
    WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:config.META_AUTOMATION_SCOPE.wabaId,
    WHATSAPP_ATTENTION_PHONE_NUMBER_ID:config.META_AUTOMATION_SCOPE.phoneNumberId};
  let simulatedPosts=0;
  const worker=createMoraExtensionComplianceWhatsAppService({database:f.client,env,now:()=>clock,
    sendMeta:async(_input,options)=>options.withSendGuard(async()=>{simulatedPosts++;return{status:'accepted',wamid:'wamid.synthetic'};})});
  const result=await worker.run({limit:1});
  assert.equal(result.configured,true);assert.equal(result.selected,1);
  assert.equal(result.sent,1);assert.equal(result.failed,0);assert.equal(result.pending,0);
  assert.equal(simulatedPosts,1,'the only provider response is simulated inside the real send guard');
  assert.ok(pauseChecks>=2,'claim and the final send guard both check the pause policy');
  assert.equal((await f.compliance(request.id)).notification.status,'SENT');
});
