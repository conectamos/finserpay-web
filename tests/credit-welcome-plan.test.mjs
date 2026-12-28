import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { PGlite } from "@electric-sql/pglite";

const root = path.resolve(import.meta.dirname, "..");
const jiti = createJiti(import.meta.url, {alias: {"@":root,"server-only":path.join(root,"node_modules/next/dist/compiled/server-only/empty.js")}});
const { createCreditWelcomePlanRunner, listSignedCreditWelcomeCandidates } = await jiti.import("../lib/credit-welcome-plan-runtime.ts");
const { createCreditAuthorizationChecklist } = await jiti.import("../lib/credit-authorizations.ts");
const { createFinancingTermsSeal } = await jiti.import("../lib/credit-amortization-contract.ts");
const { calculateFrenchAmortization } = await jiti.import("../lib/credit-amortization.ts");
const { loadNativeWelcomeSource } = await jiti.import("../lib/finser-native-welcome-authority.ts");
const { prepareNativeWelcomePlan, nativeWelcomePlanPayload, validateNativeWelcomePlanAuthority } = await jiti.import("../lib/finser-native-welcome-plan.ts");
const { FINSER_WELCOME_PLAN_V2_TEMPLATE:v2, META_AUTOMATION_SCOPE:scope } = await jiti.import("../lib/whatsapp-automation-meta-config.ts");
const env = { DAPTA_BIENVENIDA_ENABLED:"true", DAPTA_ATTENTION_AGENT_CHANNEL_ID:"fixture-channel",
  WHATSAPP_FINSER_WELCOME_PLAN_ENABLED:"true",WHATSAPP_FINSER_WELCOME_PLAN_OWNER_CONFIRMED:"true",WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE:v2,
  WHATSAPP_AUTOMATIONS_PROVIDER:"meta", WHATSAPP_ATTENTION_SEND_ENABLED:"true",
  WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED:"true", WHATSAPP_GRAPH_API_VERSION:"v25.0",
  WHATSAPP_ATTENTION_PHONE_NUMBER_ID:scope.phoneNumberId, WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:scope.wabaId,
  WHATSAPP_ATTENTION_ACCESS_TOKEN:"fixture-secret" };
const phone="573001234567",document="123456789";
const now=new Date("2026-12-28T00:50:00.000Z"),created=new Date("2026-12-28T00:38:00.000Z"),accepted=new Date("2026-12-28T00:25:00.000Z");
const owner={scopeRef:"fixture-owner-scope",pausedAt:new Date("2026-12-28T00:15:00.000Z"),revision:"fixture-owner-revision",approval:"a".repeat(64)};

async function fixture(t, options={}) {
  const db=new PGlite();t.after(()=>db.close());
  const checklist=createCreditAuthorizationChecklist({tratamientoDatos:true,centralesRiesgo:true,gestionCartera:true,
    whatsappCredito:options.wa??true,comunicacionesComerciales:options.marketing??false});
  const plan=calculateFrenchAmortization({valorVenta:500000,cuotaInicial:100000,numeroCuotas:4,tasaInteresEa:15,
    fianzaCuotaPorcentaje:1,seguroCuotaPorcentaje:0,frecuenciaPago:"QUINCENAL",fechaPrimerPago:"2027-01-02"});
  const seal=createFinancingTermsSeal({folio:"FC-TEST",documento:document,contrato:{tipoDocumento:"CC",clienteNombre:"Persona de prueba",
    clienteTelefono:phone,clienteCorreo:"test@example.invalid",clienteDireccion:"Laboratorio",equipoMarca:"Prueba",equipoModelo:"T1",
    referenciaEquipo:"T1",imei:"123456789012345"},amortizacion:plan,autorizacionesTitular:checklist,
    parametros:{fianzaTotalPorcentaje:null,fianzaModalidad:"POR_CUOTA",fianzaFuente:"standard",tasaPeriodoDecimales:8,redondeoComercial:{modo:"PISO",multiplo:50}}});
  const credit={id:42,folio:"FC-TEST",visibleNumber:"FC-TEST",clienteNombre:"Persona de prueba",clienteDocumento:document,clienteTipoDocumento:"CC",
    clienteTelefono:"3001234567",estado:"ENTREGABLE",deliverableReady:true,imei:"123456789012345",deviceUid:"fixture",referenciaEquipo:"Equipo",
    sede:"Prueba",createdAt:created,contratoAceptadoAt:accepted,pagareAceptadoAt:accepted,pazYSalvoEmitidoAt:null,planCapitalVigente:null,
    cuotaInicial:plan.cuotaInicial,saldoBaseFinanciado:plan.valorFinanciado,montoCredito:Math.round(plan.montoTotal*100)/100,
    valorCuota:Math.round(plan.cuotaCobro*100)/100,plazoMeses:4,frecuenciaPago:"QUINCENAL",fechaPrimerPago:new Date("2027-01-02T00:00:00.000Z"),
    fechaProximoPago:new Date("2027-01-02T00:00:00.000Z")};
  const financial={cuotaInicial:credit.cuotaInicial,saldoBaseFinanciado:credit.saldoBaseFinanciado,saldoFinanciado:credit.montoCredito,
    valorCuota:credit.valorCuota,cuotas:4,frecuenciaPago:"QUINCENAL",fechaPrimerPago:credit.fechaPrimerPago.toISOString(),selloFinanciero:seal};
  // Round-trip JSONB to reproduce PostgreSQL's reordered object keys.
  const [persisted]=(await db.query("SELECT $1::jsonb AS snapshot,$2::jsonb AS checklist",[JSON.stringify({financiero:financial}),JSON.stringify(checklist)])).rows;
  credit.contratoSnapshot=persisted.snapshot;
  const authorization={checklist:persisted.checklist,version:checklist.version,documentType:"CC",documentNumber:document,
    whatsappPhone:"+"+phone,provider:options.provider??"AUCO",processUuid:"signed-process",signedDocumentSha256:"a".repeat(64),
    financingTermsChecksum:seal.checksum,signedDocumentFileName:"signed.pdf",acceptedAt:accepted};
  const reads=[];
  const source=({$queryRawUnsafe:async(sql,...params)=>{
    reads.push(sql);
    if(sql.includes("movil_collections_live.control"))return [owner];
    if(sql.includes('FROM public."Credito" c JOIN'))return [credit];
    if(sql.includes('"CreditHolderAuthorization"'))return options.absent?[]:[authorization];
    if(sql.includes("pg_advisory_xact_lock_shared"))return [];
    if(sql.includes('"CreditReminderOptOut"'))return options.optedOut?[{id:"opt-out"}]:[];
    if(sql.includes('SELECT c.id,c."clienteDocumento"'))return [{id:credit.id,clienteDocumento:credit.clienteDocumento,clienteTipoDocumento:credit.clienteTipoDocumento}];
    if(sql.includes('"AttentionMetaBinding"'))return [];
    if(sql.includes('"CreditoAbono"'))return [];
    assert.fail("Unexpected read: "+sql);
  }});
  const load=(purpose="signed-origination",lock=false)=>loadNativeWelcomeSource(source,42,now,env,v2,lock,undefined,purpose);
  return {db,credit,authorization,reads,load,checklist};
}

test("signed AUCO and FirmaSeguro checklist directly authorize V2 with the real plan and no new permission",async t=>{
  for(const provider of ["AUCO","FIRMASEGURO"]){
    const f=await fixture(t,{provider});
    // Postgres orders JSONB object keys differently than the original checklist.
    assert.notEqual(JSON.stringify(f.authorization.checklist),JSON.stringify(f.checklist));
    const observation=await f.load();
    assert.ok(observation?.consent,provider);
    assert.equal(observation.consent.purpose,"credit-welcome-and-servicing");
    assert.equal(observation.consent.grantedAt,accepted.toISOString());
    assert.equal(observation.primary.contact.phone,phone);
    assert.ok(!f.reads.some(sql=>sql.includes("AucoFactoryProcess")||sql.includes("AttentionAudit")));
    const source={...observation.primary,consent:observation.consent};
    const proof=await prepareNativeWelcomePlan(source,now,undefined,v2);assert.ok(proof);
    const money=new Intl.NumberFormat("es-CO",{style:"currency",currency:"COP",maximumFractionDigits:2});
    const plan=f.credit;
    const body=[plan.clienteNombre,money.format(plan.cuotaInicial),money.format(plan.saldoBaseFinanciado),money.format(plan.valorCuota),
      "4 cuotas quincenales · Fechas de pago: 02 y 17 de cada mes",money.format(plan.montoCredito),"2 de enero de 2027"];
    const payload=nativeWelcomePlanPayload(proof,{operationKey:"bienvenida:credito:42",phone,body,template:v2},now);
    assert.ok(payload);assert.equal(payload.pdf.subarray(0,5).toString(),"%PDF-");
    const reread=await f.load("signed-origination",true);
    assert.equal(validateNativeWelcomePlanAuthority({...reread.primary,consent:reread.consent},proof.authority,now),true);
    f.credit.clienteTelefono="3000000001";
    assert.equal(await f.load("signed-origination",true),null);
  }
});

test("signed decline, missing evidence, stale holder, unsettled activation and existing opt-out cannot prompt or authorize",async t=>{
  for(const options of [{wa:false,marketing:true},{absent:true},{optedOut:true}]){
    const f=await fixture(t,options);assert.equal(await f.load(),null);
    if(!options.absent)assert.equal(await f.load("origination"),null);
    assert.ok(!f.reads.some(sql=>sql.includes("AucoFactoryProcess")||sql.includes("AttentionAudit")));
  }
  const f=await fixture(t);f.credit.clienteDocumento="987654321";assert.equal(await f.load(),null);
  f.credit.clienteDocumento=document;f.credit.deliverableReady=false;assert.equal(await f.load(),null);
});

test("worker only recovers active signed WhatsApp candidates without an existing native reservation",async t=>{
  const db=new PGlite();t.after(()=>db.close());
  await db.exec(`CREATE TABLE "Credito"(id int PRIMARY KEY,"clienteTelefono" text,estado text,"deliverableReady" boolean,"pazYSalvoEmitidoAt" timestamp);
    CREATE TABLE "CreditHolderAuthorization"("creditId" int,checklist jsonb,"whatsappPhone" text);
    CREATE TABLE "WhatsAppAutomationMetaOutbox"("operationKey" text,status text);
    INSERT INTO "Credito" VALUES(1,'3001234567','ENTREGABLE',true,NULL),(2,'3001234567','ENTREGABLE',true,NULL),
      (3,'3001234567','INSCRITO',false,NULL),(4,'3001234567','ENTREGABLE',true,NULL),(5,'3001234567','ENTREGABLE',true,NULL);
    INSERT INTO "CreditHolderAuthorization" VALUES(2,'{"choices":{"whatsappCredito":false}}','+573001234567'),
      (3,'{"choices":{"whatsappCredito":true}}','+573001234567'),(4,'{"choices":{"whatsappCredito":true}}','+573001234567'),
      (5,'{"choices":{"whatsappCredito":true}}','+573001234567');
    INSERT INTO "WhatsAppAutomationMetaOutbox" VALUES('bienvenida:credito:4','uncertain');`);
  const database={$queryRawUnsafe:async(sql,...params)=>(await db.query(sql,params)).rows};
  assert.deepEqual(await listSignedCreditWelcomeCandidates(database,{afterId:0,limit:10}),[5]);
  const dispatch=[];
  const run=createCreditWelcomePlanRunner({database,env,dispatch:async(id,_env,_fetch,_db,template,purpose)=>{
    dispatch.push({id,template,purpose});await db.query('INSERT INTO "WhatsAppAutomationMetaOutbox" VALUES($1,$2)',[`bienvenida:credito:${id}`,"accepted"]);return "accepted";
  }});
  assert.equal((await run()).accepted,1);
  await run();await run();
  await db.exec('UPDATE "Credito" SET estado=\'ENTREGABLE\',"deliverableReady"=true WHERE id=3');
  assert.equal((await run()).accepted,1);
  assert.deepEqual(dispatch, [{id:5,template:v2,purpose:"signed-origination"},{id:3,template:v2,purpose:"signed-origination"}]);
});
