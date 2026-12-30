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
const { loadNativeWelcomeSource, tryNativeCreditWelcome } = await jiti.import("../lib/finser-native-welcome-authority.ts");
const { sendDaptaWelcome } = await jiti.import("../lib/dapta-welcome.ts");
const { prepareNativeWelcomePlan, nativeWelcomePlanPayload, validateNativeWelcomePlanAuthority } = await jiti.import("../lib/finser-native-welcome-plan.ts");
const { FINSER_WELCOME_PLAN_V2_TEMPLATE:v2, FINSER_WELCOME_PLAN_V3_TEMPLATE:v3, FINSER_WELCOME_PLAN_V5_TEMPLATE:v5, FINSER_WELCOME_CONECTAMOS_TEMPLATE:conectamos, META_AUTOMATION_SCOPE:scope } = await jiti.import("../lib/whatsapp-automation-meta-config.ts");
const env = { DAPTA_BIENVENIDA_ENABLED:"true", DAPTA_ATTENTION_AGENT_CHANNEL_ID:"fixture-channel",
  WHATSAPP_FINSER_WELCOME_PLAN_ENABLED:"true",WHATSAPP_FINSER_WELCOME_PLAN_OWNER_CONFIRMED:"true",WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE:v2,
  WHATSAPP_AUTOMATIONS_PROVIDER:"meta", WHATSAPP_ATTENTION_SEND_ENABLED:"true",
  WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED:"true", WHATSAPP_GRAPH_API_VERSION:"v25.0",
  WHATSAPP_ATTENTION_PHONE_NUMBER_ID:scope.phoneNumberId, WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:scope.wabaId,
  WHATSAPP_ATTENTION_ACCESS_TOKEN:"fixture-secret" };
const v3env = {...env,WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE:v3,WHATSAPP_FINSER_WELCOME_PLAN_V3_META_ID:"100000000001",WHATSAPP_FINSER_WELCOME_CONECTAMOS_META_ID:"100000000002"};
const v5env = {...v3env,WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE:v5,WHATSAPP_FINSER_WELCOME_PLAN_V5_META_ID:"1848082876428300"};
const phone="573001234567",document="123456789";
const now=new Date("2026-12-28T00:50:00.000Z"),created=new Date("2026-12-28T00:38:00.000Z"),accepted=new Date("2026-12-28T00:25:00.000Z");
const owner={scopeRef:"fixture-owner-scope",pausedAt:new Date("2026-12-28T00:15:00.000Z"),revision:"fixture-owner-revision",approval:"a".repeat(64)};

async function fixture(t, options={}) {
  const db=new PGlite();t.after(()=>db.close());
  const checklist=createCreditAuthorizationChecklist({tratamientoDatos:true,centralesRiesgo:true,gestionCartera:true,
    whatsappCredito:options.wa??true,comunicacionesComerciales:options.marketing??false});
  const plan=calculateFrenchAmortization({valorVenta:500000,cuotaInicial:100000,numeroCuotas:4,tasaInteresEa:15,
    fianzaCuotaPorcentaje:1,seguroCuotaPorcentaje:0,frecuenciaPago:"QUINCENAL",fechaPrimerPago:"2027-01-02"});
  const sealedReference = options.sealedReference ?? "T1";
  const seal=createFinancingTermsSeal({folio:"FC-TEST",documento:document,contrato:{tipoDocumento:"CC",clienteNombre:"Persona de prueba",
    clienteTelefono:phone,clienteCorreo:"test@example.invalid",clienteDireccion:"Laboratorio",equipoMarca:options.brand??"Prueba",equipoModelo:options.model??"T1",
    referenciaEquipo:sealedReference,imei:"123456789012345"},amortizacion:plan,autorizacionesTitular:checklist,
    parametros:{fianzaTotalPorcentaje:null,fianzaModalidad:"POR_CUOTA",fianzaFuente:"standard",tasaPeriodoDecimales:8,redondeoComercial:{modo:"PISO",multiplo:50}}});
  const credit={id:42,folio:"FC-TEST",visibleNumber:"FC-TEST",clienteNombre:"Persona de prueba",clienteDocumento:document,clienteTipoDocumento:"CC",
    clienteTelefono:"3001234567",estado:"ENTREGABLE",deliverableReady:true,imei:"123456789012345",deviceUid:options.v3?"123456789012345":"fixture",referenciaEquipo:options.reference===undefined?(options.v3?"T1":"Equipo"):options.reference,
    equipoModelo:options.model??"T1",sede:"Prueba",allyId:options.allyId===undefined?9:options.allyId,createdAt:created,contratoAceptadoAt:accepted,pagareAceptadoAt:accepted,pazYSalvoEmitidoAt:null,planCapitalVigente:null,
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
  const ally={id:9,codigo:options.allyCode??"CONECTAMOS",nombre:options.allyName??"CONECTAMOS"};
  const source=({$queryRawUnsafe:async(sql,...params)=>{
    reads.push(sql);
    if(sql.includes("movil_collections_live.control"))return [owner];
    if(sql.includes('FROM public."Credito" c JOIN'))return [credit];
    if(sql.includes('FROM public."Aliado" a'))return [{...ally,id:params[0]}];
    if(sql.includes('"CreditHolderAuthorization"'))return options.absent?[]:[authorization];
    if(sql.includes("pg_advisory_xact_lock_shared"))return [];
    if(sql.includes('"CreditReminderOptOut"'))return options.optedOut?[{id:"opt-out"}]:[];
    if(sql.includes('SELECT c.id,c."clienteDocumento"'))return [{id:credit.id,clienteDocumento:credit.clienteDocumento,clienteTipoDocumento:credit.clienteTipoDocumento}];
    if(sql.includes('"AttentionMetaBinding"'))return [];
    if(sql.includes('"CreditoAbono"'))return [];
    assert.fail("Unexpected read: "+sql);
  }});
  const load=(purpose="signed-origination",lock=false,template=options.v3?v3:v2)=>loadNativeWelcomeSource(source,42,now,template===v5?v5env:options.v3?v3env:env,template,lock,undefined,purpose);
  return {db,credit,authorization,reads,load,checklist,ally};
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

test("V3 uses the credit branch's official ally, matching signed reference and locks both branch and ally before POST",async t=>{
  const f=await fixture(t,{v3:true});
  const observation=await f.load();
  assert.deepEqual(observation.primary.welcomeVariant,{kind:"conectamos",allyId:9,reference:"T1"});
  const source={...observation.primary,consent:observation.consent};
  const proof=await prepareNativeWelcomePlan(source,now,undefined,conectamos);
  assert.ok(proof);
  assert.equal(await prepareNativeWelcomePlan(source,now,undefined,v3),null);
  const fresh=await f.load("signed-origination",true);
  assert.ok(f.reads.some(sql=>sql.includes('FOR UPDATE OF c')&&sql.includes('FOR SHARE OF s')));
  assert.ok(f.reads.some(sql=>sql.includes('FROM public."Aliado" a')&&sql.includes('FOR SHARE OF a')));
  assert.ok(validateNativeWelcomePlanAuthority({...fresh.primary,consent:fresh.consent},proof.authority,now));

  f.ally.codigo="OTRO";
  const changed=await f.load("signed-origination",true);
  assert.deepEqual(changed.primary.welcomeVariant,{kind:"general",allyId:9,reference:"T1",imei:"123456789012345"});
  assert.equal(validateNativeWelcomePlanAuthority({...changed.primary,consent:changed.consent},proof.authority,now),false);
  f.ally.codigo="CONECTAMOS";f.credit.allyId=10;
  const relationChanged=await f.load("signed-origination",true);
  assert.equal(validateNativeWelcomePlanAuthority({...relationChanged.primary,consent:relationChanged.consent},proof.authority,now),false);
  f.credit.referenciaEquipo="OTRO MODELO";
  assert.equal(await f.load("signed-origination",true),null);
});

test("V3 general route verifies reference and IMEI independently without using either as replacement",async t=>{
  for (const options of [{allyCode:"OTRO",allyName:"OTRO"},{allyCode:"CONECTAMOS-OTRO"},{allyId:null}]) {
    const f=await fixture(t,{v3:true,...options});
    const found=await f.load();
    assert.deepEqual(found.primary.welcomeVariant,{kind:"general",allyId:f.credit.allyId,reference:"T1",imei:"123456789012345"});
    f.credit.deviceUid="111111111111111";
    assert.deepEqual((await f.load()).primary.welcomeVariant,{kind:"general",allyId:f.credit.allyId,reference:"T1"});
  }
  const imeiOnly=await fixture(t,{v3:true,reference:"123456789012345",sealedReference:"123456789012345"});
  assert.deepEqual((await imeiOnly.load()).primary.welcomeVariant,{kind:"general",allyId:9,imei:"123456789012345"});
  const missing=await fixture(t,{v3:true,reference:null});
  assert.deepEqual((await missing.load()).primary.welcomeVariant,{kind:"general",allyId:9,imei:"123456789012345"});
  const decline=await fixture(t,{v3:true,wa:false});
  assert.equal(await decline.load(),null);
  assert.equal(await decline.load("origination"),null);
  assert.equal(await decline.load("after-permission",true,v2),null);
});

test("the general welcome takes only the signed model, keeping PDF and CONECTAMOS references intact",async t=>{
  for(const [brand,model] of [["IPHONE","IPHONE 17 PRO MAX 256 GB"],["PRODUCTO","MODELO 17 PRO MAX 256 GB"]]){
    const reference=brand+" "+model;
    const f=await fixture(t,{v3:true,allyCode:"OTRO",brand,model,reference,sealedReference:reference});
    for(const template of [v3,v5]){
      const original=await f.load("signed-origination",false,template);
      assert.equal(original.primary.welcomeVariant.reference,model);
      assert.equal(original.primary.credit.signedModel,model);
      assert.equal(original.primary.credit.equipment,reference);
      const proof=await prepareNativeWelcomePlan({...original.primary,consent:original.consent},now,async input=>{
        assert.equal(input.equipo,reference);
        return Buffer.from("%PDF-1.7 Synthetic plan\n%%EOF");
      },template);
      assert.ok(proof);
      const fresh=await f.load("signed-origination",true,template);
      assert.ok(validateNativeWelcomePlanAuthority({...fresh.primary,consent:fresh.consent},proof.authority,now));
      f.credit.equipoModelo=null;
      const stale=await f.load("signed-origination",true,template);
      assert.equal(validateNativeWelcomePlanAuthority({...stale.primary,consent:stale.consent},proof.authority,now),false);
      f.credit.equipoModelo=model;
    }
    f.ally.codigo="CONECTAMOS";
    for(const template of [v3,v5]){
      const routed=await f.load("signed-origination",true,template);
      assert.deepEqual(routed.primary.welcomeVariant,{kind:"conectamos",allyId:9,reference});
      assert.equal(routed.primary.credit.signedModel,undefined);
      assert.ok(await prepareNativeWelcomePlan({...routed.primary,consent:routed.consent},now,undefined,conectamos));
    }
    f.ally.codigo="OTRO";
    f.credit.equipoModelo="OTRO";
    assert.equal(await f.load("signed-origination",true,v5),null);
    for(const legacy of [null,"OTRO"]){
      f.credit.equipoModelo=legacy;
      const found=await f.load("signed-origination",true,v3);
      assert.equal(found.primary.welcomeVariant.reference,reference);
      assert.equal(found.primary.credit.signedModel,undefined);
      assert.ok(await prepareNativeWelcomePlan({...found.primary,consent:found.consent},now,undefined,v3));
    }
  }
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

test("V3 worker requires both new template IDs and delegates choice to the authority with the general V3 selector",async()=>{
  let listings=0;const dispatch=[];
  const database={};
  const list=async()=>{listings++;return [42]};
  const send=async(id,_env,_fetch,_db,template,purpose)=>{dispatch.push({id,template,purpose});return "accepted"};
  const missingEnv={...v3env,WHATSAPP_FINSER_WELCOME_CONECTAMOS_META_ID:undefined};
  const held=createCreditWelcomePlanRunner({database,env:missingEnv,list,dispatch:send});
  assert.deepEqual(await held(),{enabled:false,accepted:0,held:0});
  assert.equal(listings,0);
  const run=createCreditWelcomePlanRunner({database,env:v3env,list,dispatch:send});
  assert.deepEqual(await run(),{enabled:true,accepted:1,held:0});
  assert.deepEqual(dispatch,[{id:42,template:v3,purpose:"signed-origination"}]);
  const v5run=createCreditWelcomePlanRunner({database,env:v5env,list,dispatch:send});
  assert.deepEqual(await v5run(),{enabled:true,accepted:1,held:0});
  assert.deepEqual(dispatch[1],{id:42,template:v5,purpose:"signed-origination"});
});

test("V3 refuses caller-selected ally, legacy welcome and old summary origination without touching storage or transport",async()=>{
  const fail=async()=>assert.fail("Unauthorized storage or transport access");
  const database={$queryRawUnsafe:fail,$transaction:fail};
  assert.equal(await tryNativeCreditWelcome(42,v3env,fail,database,conectamos,"signed-origination"),"unavailable");
  assert.equal(await tryNativeCreditWelcome(42,v3env,fail,database,v2,"signed-origination"),"unavailable");
  assert.equal(await tryNativeCreditWelcome(42,v5env,fail,database,v3,"signed-origination"),"unavailable");
  assert.equal(await tryNativeCreditWelcome(42,v5env,fail,database,conectamos,"signed-origination"),"unavailable");
  const missing={...v3env,WHATSAPP_FINSER_WELCOME_CONECTAMOS_META_ID:undefined};
  assert.equal(await sendDaptaWelcome({creditId:42,phone,name:"Persona de prueba"},{env:missing,fetcher:fail,sendMeta:fail}),"disabled");
  assert.equal(await sendDaptaWelcome({creditId:42,phone,name:"Persona de prueba"},{env:{...v3env,WHATSAPP_AUTOMATIONS_PROVIDER:"dapta"},webhookUrl:"https://api.dapta.ai/example",fetcher:fail}),"disabled");
});
