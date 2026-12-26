// All PostgreSQL tables, credits, documents and credentials in this file are synthetic.
// Inject the transaction adapter on every call so the application never opens Prisma.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createJiti } from "jiti";
import { aucoFolioFixture } from "./helpers/auco-production-folio.mjs";

const jiti = createJiti(import.meta.url, {
  alias: { "@": fileURLToPath(new URL("../", import.meta.url)) }, fsCache: false,
});
const { calculateFrenchAmortization } = await jiti.import("../lib/credit-amortization.ts");
const { createFinancingTermsSeal } = await jiti.import("../lib/credit-amortization-contract.ts");
const { digest, fingerprint } = await jiti.import("../lib/auco/record.ts");
import { runInNewContext } from "node:vm";
import ts from "typescript";
import * as crypto from "node:crypto";
const record=await jiti.import("../lib/auco/record.ts");
const config=await jiti.import("../lib/auco/config.ts");
const evidence=await jiti.import("../lib/auco/evidence.ts");
const {verifiedAucoContract}=await jiti.import("../lib/auco/credit-close.ts");
const flow=await jiti.import("../lib/auco/flow.ts");
const {buildAucoFolio}=await jiti.import("../lib/auco/folio.ts");
const sql = name => readFileSync(new URL("../scripts/" + name, import.meta.url), "utf8");
const random = (n = 32) => randomBytes(n).toString("base64url");
function transaction(client) {
  return {
    async $queryRawUnsafe(query, ...values) {
      return (await client.query(query, values)).rows;
    },
  };
}

function fixture(emailSelected=false) {
  const { row, credit } = aucoFolioFixture();
  row.payload.clienteCorreo=credit.clienteCorreo=emailSelected?"FIRMANTE@demo.local":"firmante@demo.local";
  const draft = { ...row, imei: row.payload.imei };
  const financialTermsSeal = createFinancingTermsSeal({
    folio: credit.folio, documento: row.clienteDocumento,
    contrato: { ...row.payload, tipoDocumento: row.payload.clienteTipoDocumento },
    amortizacion: calculateFrenchAmortization({
      calculoVersion: credit.calculoVersion, valorVenta: credit.valorEquipoTotal, cuotaInicial: credit.cuotaInicial,
      numeroCuotas: credit.plazoMeses, frecuenciaPago: credit.frecuenciaPago, fechaPrimerPago: credit.fechaPrimerPago,
      tasaInteresEa: credit.tasaInteresEa, fianzaCuotaPorcentaje: credit.fianzaCuotaPorcentaje,
      seguroCuotaPorcentaje: credit.seguroCuotaPorcentaje,
    }),
    parametros: { fianzaTotalPorcentaje: 75, fianzaModalidad: "TOTAL_CREDITO", fianzaFuente: "TEST",
      tasaPeriodoDecimales: 12, redondeoComercial: { modo: "PISO", multiplo: 50 } },
  });
  const startedAt = Date.now() - 10000;
  const initial = {
    startedAt, actorId: row.usuarioId, consentAt: startedAt, fingerprint: fingerprint(draft),
    documentNumber: draft.clienteDocumento, fullName: credit.clienteNombre,
    email: credit.clienteCorreo, phone: "+57" + credit.clienteTelefono,
    snapshot: { ...draft.payload, financialTermsSeal, aucoFolio: credit.folio },
  };
  return { draft, credit, initial };
}

for (const [redirected,initialAlternate,sameNumber,emailSelected,emailWithWebhook] of [
  [false,false,false],[false,true,false],[true,true,false],[false,false,true],
  [false,true,false,true],[false,false,false,true,true],
]) test(emailSelected
  ? emailWithWebhook?"El aviso FINISH confirma automáticamente el folio por correo y OTP":"La firma por correo se verifica también si el aviso FINISH se retrasa"
  : redirected
  ? "El analista reemplaza el WhatsApp inicial autorizado, conserva la venta y descarta el aviso anterior"
  : initialAlternate ? "El asesor inicia validación y firma en un WhatsApp alternativo autorizado sin cambiar el folio"
    : sameNumber ? "El número registrado escrito nuevamente se usa una sola vez sin distinguirlo como cambio"
    : "La fábrica confirma el destino, rechaza códigos del navegador y concilia por WhatsApp en PostgreSQL aislado", async t => {
  const db = new PGlite();
  const adapter = transaction(db);
  const { draft, credit, initial } = fixture(emailSelected);
  const insert = async (client, id) => client.query(`
    INSERT INTO "CreditoBorrador" ("id","usuarioId","vendedorId","sedeId","clienteDocumento","imei","payload")
    VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`, [id, draft.usuarioId, draft.vendedorId, draft.sedeId,
    draft.clienteDocumento, draft.imei, JSON.stringify(draft.payload)]);
  const old = process.env;
  try {
    await db.waitReady;
    t.mock.method(globalThis, "fetch", () => assert.fail("La prueba no debe acceder a la red"));
    process.env = {
      NODE_ENV: "production", RAILWAY_ENVIRONMENT_NAME: "production", RAILWAY_SERVICE_NAME: "finserpay-web",
      AUCO_PRODUCTION_ENABLED: "true", AUCO_PRODUCTION_WEBHOOKS_ENABLED: "true",
      AUCO_PRODUCTION_WEBHOOK_URL: "https://finserpay.com/api/auco/webhook",
      AUCO_PRODUCTION_PUBLIC_KEY: "puk_" + random(24), AUCO_PRODUCTION_PRIVATE_KEY: "prk_" + random(24),
      AUCO_PRODUCTION_WHATSAPP_ENABLED: "true", AUCO_PRODUCTION_CREATOR: "issuer@example.invalid",
      AUCO_PRODUCTION_WEBHOOK_SECRET: random(), AUCO_PRODUCTION_STORAGE_KEY: random(),
      AUCO_PRODUCTION_COMPANY_SHA256: digest("SYNTHETIC-ONLY"),
    };
    await db.exec(`
      CREATE TABLE "Credito" ("id" integer PRIMARY KEY);
      CREATE TABLE "CreditoBorrador" (
        "currentStep" integer NOT NULL DEFAULT 4,
        "id" integer PRIMARY KEY, "usuarioId" integer NOT NULL, "vendedorId" integer, "sedeId" integer NOT NULL,
        "estado" text NOT NULL DEFAULT 'ABIERTO', "creditoId" integer, "clienteDocumento" text,
        "imei" text, "payload" jsonb NOT NULL, "createdAt" timestamptz NOT NULL DEFAULT now(), "expiresAt" timestamptz, "withdrawalRequestedAt" timestamptz
      );
      CREATE TABLE "VeriffIdentityValidation" ("draftId" integer);
      CREATE TABLE "FirmaSeguroProcess" ("draftId" integer);
      CREATE TABLE "FirmaSeguroDraftDispatch" ("draftId" integer);
      INSERT INTO "VeriffIdentityValidation" VALUES (3);
      INSERT INTO "FirmaSeguroProcess" VALUES (3);
    `);
    await db.exec(sql("setup-auco-webhook.sql"));
    await db.exec(sql("setup-auco-factory.sql"));
    await db.transaction(async tx => {
      await insert(tx,draft.id);
      await evidence.assignNewDraft(transaction(tx),draft.id);
    });
    const prisma = {...adapter,$transaction:callback=>db.transaction(tx=>callback(transaction(tx))), $queryRaw: (segments,...values) => {
      const query = segments.map((s,i) => i ? "$"+i+s : s).join("");
      return adapter.$queryRawUnsafe(query,...values);
    }};
    const events=[];
    const initialWa=initialAlternate?"+573000000003":initial.phone;
    let destination=initialWa, unused=true;
    let identity, signed=false, approved=false, advisor=true, advisorError, faceReads=0, documentReads=0;
    const api={
      createFace:async input=>{
        if(events.length) {
          assert.equal(redirected,true);
          destination="+573000000002";
          events.push("replacement");
        } else {
          const [reserved]=await adapter.$queryRawUnsafe('SELECT * FROM "AucoFactoryProcess"');
          const value=record.openReceipt(reserved);
          assert.equal(reserved.state,"FACE_RESERVED");
          assert.equal(value.phone,initial.phone);
          assert.equal(value.snapshot.clienteTelefono,draft.payload.clienteTelefono);
          if(emailSelected) {
            assert.equal(value.signatureDelivery.channel,"email");
            assert.equal(value.signatureDelivery.email,initial.email);
            assert.equal(value.signatureDelivery.actorId,23);
            assert.equal(value.signatureDelivery.authorizedAt,value.contactAuthorizedAt);
            assert.equal(record.matchesEmailSignatureDelivery(reserved,value),true);
          } else assert.equal(value.signatureDelivery,undefined);
          if (initialAlternate) {
            assert.equal(value.destination.phone,initialWa);
            assert.equal(value.destination.reference,reserved.processUuid);
            assert.deepEqual(value.destination.changes,[]);
            assert.equal(value.destination.initialAuthorization.actorId,23);
            assert.equal(value.destination.initialAuthorization.at,value.contactAuthorizedAt);
            assert.equal(value.destination.initialAuthorization.registeredPhone,initial.phone);
            assert.equal(value.destination.initialAuthorization.authorizedPhone,initialWa);
            assert.equal(value.destination.initialAuthorization.sameCustomer,true);
            assert.match(value.destination.initialAuthorization.destinationProof,/^[a-f0-9]{64}$/);
          } else assert.equal(value.destination,undefined);
          events.push("identity");
        }
        assert.equal(input.phone,destination);
        assert.equal(input.channel,"whatsapp");
        return {code:events.length===1?"FACE123456789000":"FACE123456789001"};
      },
      getFace:async input=>{
        faceReads++;
        assert.equal(input.phone,destination);
        if(!approved)return {status:"INPROGRESS",unused};
        identity??=Date.now();
        return {status:"APPROVED",approvedAt:identity};
      },
      uploadDocument:async input=>{
        assert.equal(input.phone,destination);
        assert.equal(input.channel,"whatsapp");
        assert.equal(input.signatureChannel,emailSelected?"email":undefined);
        assert.equal(input.email,initial.email);
        assert.equal(input.position.length,6);
        events.push("sign");
        return {code:"DOC1234567",signerId:""};
      },
      getDocument:async input=>{
        assert.equal(input.phone,destination);
        assert.equal(input.signatureChannel,emailSelected?"email":undefined);
        documentReads++;
        return {status:signed?"FINISH":"CREATED",signerStatus:signed?"FINISH":"PENDING",
          signerId:"AA",url:signed?"https://example.invalid/fixture":undefined};
      },
      getRoadmap:async input=>{
        assert.equal(input.phone,destination);
        assert.equal(input.signatureChannel,emailSelected?"email":undefined);
        if(emailSelected) assert.equal(input.email,initial.email);
        return {signed,review:false,...(emailSelected&&signed?{
          emailSignature:{notifiedAt:identity+1,readAt:identity+2,signedAt:identity+3}
        }:signed?{signedAt:identity+3}:{})};
      },
    };
    const modules={
      "node:crypto":crypto, "server-only":{}, "@/lib/prisma":{default:prisma},
      "./reissue":{reconcileReissue:async()=>{}},
      "./provider-validated-face":{resumeProviderValidatedFace:async()=>null},
      "@/lib/firmaseguro-storage":{tryAcquireSolicitudOperationLock:async()=>({release:async()=>{}})},
      "./client":{createAucoCreditClient:()=>api},"./config":config,"./flow":flow,"./record":record,
      "./evidence":{...evidence,aucoPhase:id=>evidence.aucoPhase(id,adapter),
        getAucoEvidenceForDraft:id=>evidence.getAucoEvidenceForDraft(id,adapter)},
      "./verify":{verifyAucoPdf:async(_url,_original,_code,_policy,signer,_onReview,expectedEmail,expectedPhone)=>{
        assert.equal(signer.identification,initial.documentNumber);
        assert.equal(signer.phone,initial.phone);
        assert.equal(expectedEmail,emailSelected?initial.email:undefined);
        assert.equal(expectedPhone,emailSelected?undefined:destination);
        return Buffer.from("%PDF-synthetic-checked");
      }},
      "./draft":{
        authorizeAdvisor:async()=>{if(advisorError||!advisor)throw Error(advisorError??"AUCO_FORBIDDEN");return 23},
        prepare:async()=>({snapshot:initial.snapshot,fingerprint:initial.fingerprint,
          signer:{name:initial.fullName,identification:initial.documentNumber,phone:initial.phone,email:initial.email},
          render:()=>buildAucoFolio(draft,credit)}),
      }
    };
    const source=readFileSync(new URL("../lib/auco/server.ts",import.meta.url),"utf8");
    const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
    const exports={};
    const fetch=async(input,options)=>{
      assert.equal(input,"https://api.auco.ai/v1.5/ext/company");
      assert.equal(options.method,"GET");
      return Response.json({name:"FINSER PAY",id:"SYNTHETIC-ONLY",webhooks:[{id:"default",
        url:config.webhook,header:{key:"Authorization",value:"Bearer "+process.env.AUCO_PRODUCTION_WEBHOOK_SECRET}}]});
    };
    runInNewContext(js,{exports,require:name=>{assert.ok(name in modules);return modules[name]},
      process,fetch,Buffer,Error,AbortSignal,Response,URL,Request,console});
    const base="https://finserpay.com";
    const call=(body,mobile=false,origin=base,query="")=>exports.handleAuco(
      new Request(base+(mobile?"/api/auco/movil":"/api/creditos/borradores/"+draft.id+"/auco")+query,
        body?{method:"POST",headers:{origin,"content-type":"application/json"},body:JSON.stringify(body)}:{}),
      mobile?undefined:draft.id);
    const refresh={action:"refresh"};
    const setWithdrawal = held => db.query(
      'UPDATE "CreditoBorrador" SET "withdrawalRequestedAt"=CASE WHEN $2::boolean THEN now() END WHERE id=$1',
      [draft.id,held]);
    const first=await (await call()).json();
    assert.equal(first.whatsappAvailable,true);
    assert.equal(first.qrAvailable,false);
    assert.equal(first.phoneSuffix,initial.phone.slice(-4));
    assert.match(first.destinationProof,/^[a-f0-9]{64}$/);
    const registeredRequest={action:"whatsapp",destinationProof:first.destinationProof};
    const chosenRequest=initialAlternate||sameNumber?{...registeredRequest,alternatePhone:initialWa.slice(3),sameCustomer:true}:registeredRequest;
    const request=emailSelected?{...chosenRequest,signatureChannel:"email",sameEmailCustomer:true,
      signatureEmail:initial.email,emailSignatureProof:first.emailSignatureProof}:chosenRequest;
    if(emailSelected) {
      assert.equal(first.emailSignatureAvailable,true);
      assert.match(first.emailSignatureProof,/^[a-f0-9]{64}$/);
      assert.equal(first.signatureEmailMasked,"F***@demo.local");
      assert.ok(!JSON.stringify(first).includes(initial.email));
      for(const invalid of [{...request,sameEmailCustomer:false},{...request,signatureEmail:"otro@demo.local"},
        {...request,emailSignatureProof:"0".repeat(64)},{...request,signatureChannel:"whatsapp"}]) {
        assert.ok([400,409].includes((await call(invalid)).status));
      }
    }
    for (const invalid of [{...registeredRequest,alternatePhone:"3000000003"},
      {...registeredRequest,alternatePhone:"3000000003",sameCustomer:false},
      {...registeredRequest,alternatePhone:"+573000000003",sameCustomer:true},
      {...registeredRequest,alternatePhone:"2000000003",sameCustomer:true},
      {...registeredRequest,alternatePhone:"3000000003",sameCustomer:true,unknown:true}]) {
      assert.equal((await call(invalid)).status,400);
    }
    for (const [reason,status,code] of [["AUCO_AUTH_REQUIRED",401,"AUTH_REQUIRED"],
      ["AUCO_SELLER_SESSION_REQUIRED",403,"SELLER_SESSION_REQUIRED"],["AUCO_FORBIDDEN",403,undefined]]) {
      advisorError=reason;
      for (const denied of [await call(),await call(undefined,false,base,"?pdf=1"),await call(request)]) {
        assert.equal(denied.status,status);
        assert.equal((await denied.json()).code,code);
        assert.match(denied.headers.get("cache-control"),/private, no-store/);
      }
      assert.deepEqual(events,[]);
      assert.equal(faceReads,0);
      assert.equal(documentReads,0);
    }
    advisorError=undefined;
    assert.equal((await call(request,true)).status,400);
    assert.equal((await call({...request,otp:"000000"})).status,400);
    assert.equal((await call(request,false,"https://example.invalid")).status,403);
    assert.equal((await call({...request,destinationProof:"0".repeat(64)})).status,409);
    advisor=false;
    assert.equal((await call(request)).status,403);
    advisor=true;
    assert.deepEqual(events,[]);
    await setWithdrawal(true);
    const pausedBeforeDispatch=await (await call()).json();
    assert.equal(pausedBeforeDispatch.withdrawalPending,true);
    assert.equal(pausedBeforeDispatch.whatsappAvailable,false);
    assert.equal(pausedBeforeDispatch.qrAvailable,false);
    const blocked=await call(request);
    assert.equal(blocked.status,409);
    assert.equal((await blocked.json()).code,"AUCO_WITHDRAWAL_PENDING");
    assert.deepEqual(events,[],"La pausa también bloquea un envío autorizado antes de registrarla");
    await setWithdrawal(false);
    const attempts=await Promise.all([call(request),call(request)]);
    assert.deepEqual(attempts.map(response=>response.status).sort(),[200,409]);
    const result=await attempts.find(response=>response.status===200).json();
    assert.equal(result.state,"FACE_PENDING");
    assert.equal(result.channel,"whatsapp");
    assert.equal(result.signatureChannel,emailSelected?"email":undefined);
    assert.equal(result.phoneSuffix,initialWa.slice(-4));
    assert.equal(result.qrAvailable,false);
    assert.doesNotMatch(JSON.stringify(result),/puk_|FACE1234|destinationProof|mobileLink|mobilePhone/);
    assert.equal(JSON.stringify(result).includes(initialWa),false);
    assert.equal(JSON.stringify(result).includes(first.destinationProof),false);
    assert.equal((await (await call()).json()).phoneSuffix,initialWa.slice(-4));
    const [initialRow]=await adapter.$queryRawUnsafe('SELECT * FROM "AucoFactoryProcess"');
    const authorized=record.openReceipt(initialRow);
    if(emailSelected) assert.equal(authorized.signatureDelivery.proof,first.emailSignatureProof);
    if (initialAlternate) assert.equal(authorized.destination.initialAuthorization.destinationProof,first.destinationProof);
    assert.equal((await call(request)).status,409);
    assert.equal((await call(undefined,false,base,"?pdf=1")).status,409);
    await exports.reconcileAuco(digest("veriface:FACE123456789000"),"veriface");
    assert.deepEqual(events,["identity"]);
    await setWithdrawal(true);
    approved=true;
    const readsBefore=faceReads;
    await exports.reconcileAuco(digest("veriface:FACE123456789000"),"veriface");
    assert.equal(faceReads,readsBefore,"El aviso de aprobación no concilia ni genera otro envío durante la pausa");
    assert.deepEqual(events,["identity"]);
    assert.equal((await call(refresh)).status,409);
    assert.equal((await exports.recheckAucoReview(draft.id,23)).withdrawalPending,true);
    assert.equal((await (await call()).json()).state,"FACE_PENDING");
    approved=false;
    await setWithdrawal(false);
    if (redirected) {
      const modulesAU = {...modules, "./server": exports, "@/lib/auco/config":config};
      const evaluateFile = path=>{
        const source = readFileSync(new URL("../"+path,import.meta.url),"utf8");
        const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
        const exported={};
        runInNewContext(js,{exports:exported,require:name=>{assert.ok(name in modulesAU,name);return modulesAU[name]},
          process,fetch,Buffer,Error,Date,AbortSignal,Response,URL,Request,console});
        return exported;
      };
      let actor=22;
      modulesAU["@/lib/analyst-center-http"]={
        requireAnalystCenterActor:async()=>{if(!actor)throw Error("DENIED");return {id:actor}},
        analystCenterQuery:(req,allowed)=>{for (const key of new URL(req.url).searchParams.keys()) {
          if(!allowed.includes(key))throw Error("QUERY");
        }},
        analystCenterPrivateHeaders:{"cache-control":"private, no-store"},
        analystCenterErrorResponse:e=>Response.json({error:"blocked"},{status:e.message==="DENIED"?403:503}),
      };
      modulesAU["@/lib/auco/analyst-destination"]=evaluateFile("lib/auco/analyst-destination.ts");
      const handler=evaluateFile("app/api/aprobaciones/centro/auco/[id]/route.ts");
      const manage=async (body,origin=base,id=draft.id)=>{
        const method=body?"POST":"GET";
        return handler[method](new Request(base+"/api/aprobaciones/centro/auco/"+id,
          {method,headers:{origin,"content-type":"application/json"},body:body?JSON.stringify(body):undefined}),
          {params:Promise.resolve({id:String(id)})});
      };
      const query=await manage();
      assert.match(query.headers.get("cache-control"),/no-store/);
      const info=await query.json();
      assert.equal(info.canSend,true);
      assert.equal(info.suffix,initialWa.slice(-4));
      assert.equal(JSON.stringify(info).includes(initial.phone),false);
      const edit={proof:info.proof,phone:"3000000002",confirmed:true};
      assert.equal((await manage(edit,"https://example.invalid")).status,403);
      assert.equal((await manage({...edit,phone:"300000000"})).status,400);
      assert.equal((await manage({...edit,phone:initialWa.slice(-10)})).status,400);
      assert.equal((await manage({...edit,confirmed:false})).status,400);
      assert.equal((await manage({...edit,clienteTelefono:edit.phone})).status,400);
      assert.equal((await manage({...edit,otp:"000000"})).status,400);
      assert.equal((await manage(edit,base,draft.id+1)).status,409);
      actor=null;
      assert.equal((await manage()).status,403);
      assert.equal((await manage(edit)).status,403);
      actor=9;
      assert.equal((await manage(edit)).status,409);
      actor=22;
      unused=false;
      assert.equal((await manage(edit)).status,409,"Un intento ya registrado prohíbe cambiar el destino");
      approved=true;
      assert.equal((await manage(edit)).status,409,"Una aprobación aún sin sincronizar prohíbe el cambio");
      approved=false;
      identity=undefined;
      unused=true;
      assert.deepEqual(events,["identity"]);
      await setWithdrawal(true);
      assert.equal((await manage(edit)).status,409);
      assert.equal((await (await manage()).json()).available,false);
      assert.deepEqual(events,["identity"]);
      await setWithdrawal(false);
      const send=await manage(edit);
      assert.equal(send.status,200);
      assert.deepEqual(await send.json(),{sent:true,suffix:"0002"});
      assert.equal((await manage(edit)).status,409);
      assert.equal((await call(request)).status,409);
      assert.equal((await (await call()).json()).phoneSuffix,"0002");
      const [live]=await adapter.$queryRawUnsafe('SELECT * FROM "AucoFactoryProcess"');
      const saved=record.openReceipt(live);
      assert.equal(saved.phone,initial.phone);
      assert.equal(saved.destination.phone,"+57"+edit.phone);
      assert.equal(saved.destination.changes[0].analystId,22);
      assert.equal(saved.destination.changes[0].previousFaceHash,digest("veriface:FACE123456789000"));
      assert.deepEqual(saved.destination.initialAuthorization,authorized.destination.initialAuthorization);
      assert.equal(saved.snapshot.clienteTelefono,draft.payload.clienteTelefono);
      const exhausted=await (await manage()).json();
      assert.equal(exhausted.canSend,false);
      assert.equal(exhausted.reason,evidence.aucoFaceLimitMessage);
      assert.equal(exhausted.proof,"");
      await assert.rejects(evidence.writeReceipt(adapter,live,"FACE_RESERVED",{...saved,face:undefined}),/AUCO_FACE_LIMIT/);
      assert.deepEqual((await adapter.$queryRawUnsafe('SELECT * FROM "AucoFactoryProcess"'))[0],live);
      assert.equal(await evidence.aucoFaceLimitReached(adapter,draft.id),true);
      assert.deepEqual(events,["identity","replacement"]);
      const [unchanged]=await adapter.$queryRawUnsafe('SELECT * FROM "CreditoBorrador"');
      assert.deepEqual(unchanged.payload,JSON.parse(JSON.stringify(draft.payload)));
      assert.notEqual(saved.destination.reference,live.processUuid);
      approved=true;
      await exports.reconcileAuco(digest("veriface:FACE123456789000"),"veriface");
      assert.deepEqual(events,["identity","replacement"],"Un aviso anterior no activa la firma");
      await exports.reconcileAuco(digest("veriface:FACE123456789001"),"veriface");
      assert.deepEqual(events,["identity","replacement","sign"]);
      assert.equal((await (await manage()).json()).canSend,false);
      assert.equal((await manage(edit)).status,409);
      signed=true;
      await setWithdrawal(true);
      const documentReadsBefore=documentReads;
      await exports.reconcileAuco(digest("document:DOC1234567"),"document");
      assert.equal(documentReads,documentReadsBefore);
      assert.equal((await (await call()).json()).state,"SIGN_PENDING");
      await setWithdrawal(false);
      await exports.reconcileAuco(digest("document:DOC1234567"),"document");
      await setWithdrawal(true);
      assert.equal(await (await call(undefined,false,base,"?pdf=1")).text(),"%PDF-synthetic-checked");
      await setWithdrawal(false);
      assert.equal((await (await call()).json()).signed,true);
      assert.equal((await (await manage()).json()).available,false);
      assert.equal((await manage(edit)).status,409);

      modulesAU["@/lib/auco/evidence"]=evidence;
      modulesAU["@/lib/auco/credit-close"]={readAucoCreditDocument:(...args)=>modulesAU["./credit-close"].readAucoCreditDocument(...args)};
      modulesAU["@/lib/approval-request-document"]=evaluateFile("lib/approval-request-document.ts");
      const requestReader=evaluateFile("lib/approval-request-auco-pdf.ts");
      const preview=(source,entityId)=>requestReader.readRequestAucoPdf(adapter,{source,entityId});
      assert.equal((await preview("DRAFT",draft.id)).toString(),"%PDF-synthetic-checked");
      // Exercise the same archived PDF and verified WhatsApp after the credit is finalized.
      await db.exec(`
        CREATE TABLE "Usuario" ("id" integer PRIMARY KEY);
        INSERT INTO "Usuario" VALUES (22);
        CREATE TABLE "Aliado" ("id" integer PRIMARY KEY,"codigo" text);
        INSERT INTO "Aliado" VALUES (1,'CLIENTE');
        CREATE TABLE "Sede" ("id" integer PRIMARY KEY,"aliadoId" integer);
        INSERT INTO "Sede" VALUES (1,1);
        ALTER TABLE "Credito" ADD COLUMN "createdAt" timestamp, ADD COLUMN "estado" text,
          ADD COLUMN "sedeId" int, ADD COLUMN "equalityService" text, ADD COLUMN "contratoSnapshot" jsonb,
          ADD COLUMN "folio" text, ADD COLUMN "clienteDocumento" text, ADD COLUMN "imei" text, ADD COLUMN "deviceUid" text;
        CREATE TABLE "CreditApprovalPolicy" ("id" int, "activatedAt" timestamp);
        INSERT INTO "CreditApprovalPolicy" VALUES (1,'2021-01-01');
        CREATE TABLE "CreditApprovalReview" ("creditoId" int, "status" text, "revision" int);
        INSERT INTO "CreditApprovalReview" VALUES (700,'APPROVED',1);
        CREATE TABLE "LiquidacionAliadoCredito" ("creditoId" int);
        CREATE TABLE "ApprovalOperationalContractVersion" ("creditoId" int, "status" text);
        CREATE TABLE "CreditDeviceReplacement" ("creditId" int,"source" text,"status" text);
        CREATE FUNCTION credit_approval_reject_history_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN RAISE EXCEPTION 'IMMUTABLE'; END $$;
        CREATE FUNCTION credit_approval_invalidate(k integer,why text) RETURNS void LANGUAGE sql AS $$
          UPDATE "CreditApprovalReview" SET "status"='PENDING',"revision"="revision"+1 WHERE "creditoId"=k $$;
      `);
      await db.exec(sql("setup-auco-reissue.sql"));
      const [firstRow]=await adapter.$queryRawUnsafe('SELECT * FROM "AucoFactoryProcess"');
      const originalReceipt=record.openReceipt(firstRow);
      const contract={ firma:{proveedorDigital:"AUCO",procesoUuid:firstRow.processUuid,borradorId:draft.id,
        revision:firstRow.revision,sha256:originalReceipt.signed.sha}, financiero:{selloFinanciero:initial.snapshot.financialTermsSeal} };
      await db.query(`INSERT INTO "Credito"("id","createdAt","estado","sedeId","contratoSnapshot","folio","clienteDocumento","imei")
        VALUES(700,now(),'ACTIVO',1,$1::jsonb,$2,$3,$4)`,[JSON.stringify(contract),credit.folio,initial.documentNumber,draft.imei]);
      assert.equal(await evidence.linkAucoEvidence(adapter,draft.id,700,firstRow.processUuid,firstRow.revision),true);
      await db.query(`UPDATE "CreditoBorrador" SET "estado"='CERRADO',"creditoId"=700`);
      prisma.$transaction=callback=>db.transaction(tx=>callback(transaction(tx)));
      modulesAU["@/lib/credit-amortization-contract"]=await jiti.import("../lib/credit-amortization-contract.ts");
      modulesAU["@/lib/credit-contract-imei"]=await jiti.import("../lib/credit-contract-imei.ts");
      modulesAU["@/lib/auco/evidence"]=evidence;
      modulesAU["./folio"]=await jiti.import("../lib/auco/folio.ts");
      modulesAU["./server"]=exports;
      // Exercise the two transaction boundaries. Full SQL guards and audio storage
      // are covered by auco-production-call.test.mjs with the real approval schema.
      await db.exec(`
        CREATE TABLE "AucoApprovalCallSeal" ("processUuid" uuid PRIMARY KEY,"creditoId" int,
          "sourceRevision" int,"sourceReviewHash" text,"recordingId" uuid,"target" text);
        CREATE FUNCTION auco_capture_call(op uuid,rec uuid,n int,src text) RETURNS boolean LANGUAGE plpgsql AS $$
        BEGIN
          INSERT INTO "AucoApprovalCallSeal"
            SELECT op,"creditoId",n,src,rec,NULL FROM "AucoApprovalReissue"
              WHERE "processUuid"=op AND "state"='READY' AND xmin=pg_current_xact_id()::xid;
          RETURN FOUND;
        END $$;
        CREATE FUNCTION auco_complete_call(op uuid,dest text) RETURNS boolean LANGUAGE plpgsql AS $$
        BEGIN
          UPDATE "AucoApprovalCallSeal" SET "target"=dest WHERE "processUuid"=op AND EXISTS
            (SELECT 1 FROM "AucoApprovalReissue" WHERE "processUuid"=op AND "state"='SIGNED'
              AND xmin=pg_current_xact_id()::xid);
          RETURN FOUND;
        END $$;`);
      const recordingId=crypto.randomUUID();
      let available=false;
      modulesAU["@/lib/credit-approval"]={
        getCreditApprovalDetail:async()=>({
          capabilities:{correctionBlockedReason:null},review:{revision:1,reviewHash:digest("source")},
          document:{available:true,processUuid:firstRow.processUuid},callRecording:{available,recording:{id:recordingId}},
        }),
        aucoCallTargetHash:async(tx,id,previous,uuid,source)=>{
          assert.equal(id,700);
          assert.equal(previous.processUuid,firstRow.processUuid);
          assert.notEqual(uuid,previous.processUuid);
          assert.equal(source.sourceReviewHash,digest("source"));
          assert.equal(source.sourceRevision,1);
          return digest("target");
        },
      };
      modulesAU["./credit-close"]=evaluateFile("lib/auco/credit-close.ts");
      modulesAU["./reissue-document"]=evaluateFile("lib/auco/reissue-document.ts");
      const reissue=evaluateFile("lib/auco/reissue.ts");
      modules["./reissue"]=reissue;
      modulesAU["@/lib/auco/reissue"]=reissue;
      const route=evaluateFile("app/api/aprobaciones/centro/auco/credito/[id]/route.ts");
      assert.equal(await preview("DRAFT",draft.id),null);
      assert.equal((await preview("CREDIT",700)).toString(),"%PDF-synthetic-checked");
      assert.equal(await preview("CREDIT",701),null);
      const again=(body,query="")=>{
        const method=body?"POST":"GET";
        return route[method](new Request(base+"/api/aprobaciones/centro/auco/credito/700"+query,
          {method,headers:{origin:base,"content-type":"application/json"},body:body?JSON.stringify(body):undefined}),
          {params:Promise.resolve({id:"700"})});
      };
      const view=await (await again()).json();
      assert.equal(view.canSend,true,JSON.stringify(view));
      assert.equal(view.suffix,"0002");
      const requestAgain={action:"send",confirmed:true,proof:view.proof,reason:"Corregir trazo ilegible"};
      assert.equal((await again({...requestAgain,phone:"3000000003"})).status,400);
      assert.equal((await again({...requestAgain,reason:""})).status,400);
      assert.equal((await again({...requestAgain,confirmed:false})).status,400);
      actor=9;
      assert.equal((await again(requestAgain)).status,409);
      actor=22;
      const delivery=[];
      approved=false;
      identity=undefined;
      signed=false;
      api.createFace=async x=>{assert.equal(x.phone,destination);delivery.push("identity");return {code:"NEWFACE123456789"}};
      api.uploadDocument=async x=>{
        assert.equal(x.phone,destination);
        assert.equal(x.position.length,6);
        assert.equal(digest(x.pdf),originalReceipt.original.sha);
        delivery.push("sign");return {code:"NEWPDF0123",signerId:""};
      };
      modulesAU["./verify"].verifyAucoPdf=async()=>Buffer.from("%PDF-second-checked");
      assert.equal((await again(requestAgain)).status,409);
      assert.deepEqual(delivery,[]);
      available=true;
      // A failed reservation rolls the entire revision back, including invalidation of the OK.
      await db.exec(`CREATE FUNCTION fail_reservation() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'SYNTHETIC_RESERVATION_FAILURE'; END $$;
        CREATE TRIGGER abort_reservation BEFORE UPDATE ON "AucoApprovalReissue"
          FOR EACH ROW WHEN (NEW."state"='FACE_RESERVED') EXECUTE FUNCTION fail_reservation();`);
      assert.equal((await again(requestAgain)).status,503);
      assert.deepEqual(delivery,[]);
      assert.equal((await adapter.$queryRawUnsafe('SELECT * FROM "AucoApprovalReissue"')).length,0);
      assert.equal((await adapter.$queryRawUnsafe('SELECT * FROM "AucoApprovalCallSeal"')).length,0);
      assert.equal((await adapter.$queryRawUnsafe('SELECT * FROM "CreditApprovalReview"'))[0].status,"APPROVED");
      assert.equal((await (await again()).json()).proof,requestAgain.proof);
      await db.exec('DROP TRIGGER abort_reservation ON "AucoApprovalReissue"');
      const submitted=await (await again(requestAgain)).json();
      assert.equal(submitted.state,"FACE_PENDING",JSON.stringify(submitted));
      assert.equal((await again(requestAgain)).status,409);
      await assert.rejects(db.exec('INSERT INTO "LiquidacionAliadoCredito" VALUES (700)'),/SIGNATURE_REISSUE_PENDING/);
      approved=true;
      await exports.reconcileAuco(digest("veriface:NEWFACE123456789"),"veriface");
      assert.equal((await (await again()).json()).state,"SIGN_PENDING");
      signed=true;
      await exports.reconcileAuco(digest("document:NEWPDF0123"),"document");
      const finished=await (await again()).json();
      assert.equal(finished.state,"SIGNED",JSON.stringify(finished));
      assert.equal(finished.previous,true);
      const [audio]=await adapter.$queryRawUnsafe('SELECT * FROM "AucoApprovalCallSeal"');
      assert.equal(audio.recordingId,recordingId);
      assert.equal(audio.target,digest("target"));
      assert.equal((await again(requestAgain)).status,409);
      assert.deepEqual(delivery,["identity","sign"]);
      assert.equal(await (await again(undefined,"?original=1")).text(),"%PDF-synthetic-checked");
      const [sameCredit]=await adapter.$queryRawUnsafe('SELECT * FROM "Credito"');
      assert.deepEqual(sameCredit.contratoSnapshot,JSON.parse(JSON.stringify(contract)));
      const updated=await modulesAU["./credit-close"].readAucoCreditDocument(sameCredit,adapter);
      assert.equal(Buffer.from(updated.signedDocumentBase64,"base64").toString(),"%PDF-second-checked");
      await db.exec(`UPDATE "Credito" SET "estado"='ANULADO' WHERE "id"=700;
        UPDATE "Aliado" SET "codigo"='FINSERPAY' WHERE "id"=1;`);
      assert.equal((await preview("CREDIT",700)).toString(),"%PDF-second-checked");
      assert.equal((await adapter.$queryRawUnsafe('SELECT "estado" FROM "Credito"'))[0].estado,"ANULADO");
      await db.exec(`UPDATE "Credito" SET "contratoSnapshot"=jsonb_set("contratoSnapshot",'{firma,sha256}',to_jsonb(repeat('0',64))) WHERE "id"=700`);
      assert.equal(await preview("CREDIT",700),null);
      assert.equal((await adapter.$queryRawUnsafe('SELECT * FROM "CreditApprovalReview"'))[0].status,"PENDING");
      return;
    }
    approved=true;
    let runRecovery;
    if (sameNumber) {
      // Simulate a process dying after the inbox transaction. Only advance
      // the scheduler clock, never AUCO's timestamps or the signed receipt.
      let seconds = 45;
      const worker = {};
      const workerDependencies = { "server-only":{}, "./config":config, "./server":exports,
        "@/lib/prisma":{default:{ $queryRawUnsafe:(query,...params)=>adapter.$queryRawUnsafe(
          query.replace(/\bnow\(\)/g, "(now()+interval '"+seconds+" seconds')"),...params) }} };
      const workerCode=ts.transpileModule(readFileSync(new URL("../lib/auco/webhook-recovery.ts",import.meta.url),"utf8"),{
        compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
      runInNewContext(workerCode,{exports:worker,require:name=>{assert.ok(name in workerDependencies);return workerDependencies[name]}});
      const releasedAt=new Date(Date.now()-60_000).toISOString();
      runRecovery = offset => { seconds=offset; return worker.runAucoWebhookRecovery(releasedAt); };
      const faceHash = digest("veriface:FACE123456789000");
      const eventKey = digest(JSON.stringify(["auco-v1","veriface",faceHash,"APPROVED",true,"",false]));
      const notice = () => db.query(`INSERT INTO "AucoWebhookInbox" ("eventKey",kind,"processHash",status,finished,"needsReview")
        VALUES ($1,'veriface',$2,'APPROVED',true,false) ON CONFLICT ("eventKey") DO NOTHING`,[eventKey,faceHash]);
      assert.equal((await runRecovery(45)).selected,0, "No se despacha una firma en segundo plano sin un aviso final limpio");
      await notice();
      await notice();
      assert.equal((await worker.runAucoWebhookRecovery()).selected,0);
      await db.query(`UPDATE "CreditoBorrador" SET "createdAt"=now()-interval '1 day' WHERE id=$1`,[draft.id]);
      assert.equal((await runRecovery(45)).selected,0,"Un aviso nuevo de una solicitud antigua no envía folios");
      await db.query(`UPDATE "CreditoBorrador" SET "createdAt"=now() WHERE id=$1`,[draft.id]);
      assert.equal((await runRecovery(5)).selected,0);
      await setWithdrawal(true);
      assert.equal((await runRecovery(45)).selected,0, "Un desistimiento pendiente suspende incluso la conciliación");
      await setWithdrawal(false);
      const operation = modules["@/lib/firmaseguro-storage"];
      const acquire = operation.tryAcquireSolicitudOperationLock;
      operation.tryAcquireSolicitudOperationLock = async () => null;
      assert.deepEqual({...await runRecovery(45)}, {selected:1,advanced:0,pending:1});
      operation.tryAcquireSolicitudOperationLock = acquire;
      assert.equal((await runRecovery(75)).selected,0, "La espera crece después de una operación ocupada");
      const before = {draftId:draft.id,revision:initialRow.revision,kind:"veriface",hash:faceHash,eventKey};
      await assert.rejects(exports.recoverAucoNotice({...before,hash:digest("retirado")}),/AUCO_CONFLICT/);
      await assert.rejects(exports.recoverAucoNotice({...before,eventKey:digest("otro")}),/AUCO_CONFLICT/);
      await db.query(`INSERT INTO "AucoFactoryAudit" ("draftId",revision,state) VALUES ($1,99,'SIGN_RESERVED')`, [draft.id]);
      assert.equal((await runRecovery(105)).selected,0,"Una reserva de firma anterior impide volver a iniciar el envío");
      await assert.rejects(exports.recoverAucoNotice(before),/AUCO_CONFLICT/);
      await db.exec('DELETE FROM "AucoFactoryAudit" WHERE revision=99');
      assert.deepEqual(events,["identity"]);
      api.inspectFinalFaceApproval = async (_input,contactAt,noticeAt) => {
        assert.ok(noticeAt >= contactAt);
        identity ??= noticeAt;
        return { digest:digest("mock-proof"), approvedAt:identity };
      };
      assert.deepEqual({...await runRecovery(105)},{selected:1,advanced:1,pending:0});
      await assert.rejects(exports.recoverAucoNotice(before),/AUCO_CONFLICT/);
      assert.deepEqual(events,["identity","sign"],"Un trabajo atrasado no crea una segunda firma");
    } else await exports.reconcileAuco(digest("veriface:FACE123456789000"),"veriface");
    assert.equal((await (await call(refresh)).json()).state,"SIGN_PENDING");
    assert.deepEqual(events,["identity","sign"]);
    signed=true;
    if (runRecovery) {
      assert.equal((await runRecovery(45)).selected,0,"Antes de consultar un folio sin FINISH se deja llegar el aviso");
      assert.deepEqual({...await runRecovery(105)},{selected:1,advanced:1,pending:0});
      assert.equal((await runRecovery(225)).selected,0,"Un PDF verificado sale de la cola");
      assert.deepEqual(events,["identity","sign"]);
    }
    if(emailSelected) {
      if(!emailWithWebhook) {
        const direct=await (await call(refresh)).json();
        assert.equal(direct.signed,true,"Las lecturas Auto verificadas permiten conciliar aunque FINISH se retrase");
        const [local]=await adapter.$queryRawUnsafe('SELECT * FROM "AucoFactoryProcess"');
        const directReceipt=record.openReceipt(local);
        assert.equal(directReceipt.emailSignature.finishNoticeAt,null);
        assert.ok(directReceipt.emailSignature.directVerifiedAt);
      }
      const docHash=digest("document:DOC1234567");
      const eventKey=digest(JSON.stringify(["auco-v1","document",docHash,"FINISH",null,"",false]));
      await db.query(`INSERT INTO "AucoWebhookInbox" ("eventKey",kind,"processHash",status,finished,"needsReview")
        VALUES ($1,'document',$2,'FINISH',NULL,false)`,[eventKey,docHash]);
    }
    await exports.reconcileAuco(digest("document:DOC1234567"),"document");
    await exports.reconcileAuco(digest("document:DOC1234567"),"document");
    const completed=await (await call()).json();
    assert.equal(completed.signed,true);
    assert.equal(completed.identityApproved,true);
    assert.equal(completed.state,"SIGNED");
    assert.equal(completed.signatureChannel,emailSelected?"email":undefined);
    assert.equal(completed.phoneSuffix,initialWa.slice(-4));
    const [finalRow]=await adapter.$queryRawUnsafe('SELECT * FROM "AucoFactoryProcess"');
    const signedReceipt=record.openReceipt(finalRow);
    const verified=await evidence.getAucoEvidenceForDraft(draft.id,adapter);
    assert.equal(verified.channel,"whatsapp");
    assert.equal(verified.invitationChannel,emailSelected?"email":"whatsapp");
    assert.equal(verified.signatureChannel,emailSelected?"email":"whatsapp");
    assert.equal(verified.otpMethod,emailSelected?"email":"phone");
    assert.equal(verified.providerSignedAt.getTime(),identity+3);
    assert.equal(verified.completedAt.getTime(),signedReceipt.signed.at);
    assert.equal(verified.identityStatus,"APPROVED");
    const expected={draftId:draft.id,creditId:null,document:initial.documentNumber,imei:draft.imei};
    const closed=verifiedAucoContract(verified,expected);
    assert.equal(closed.signatureChannel,emailSelected?"email":"whatsapp");
    assert.equal(closed.otpMethod,emailSelected?"email":"phone");
    assert.equal(closed.providerSignedAt.getTime(),identity+3);
    assert.equal(closed.completedAt.getTime(),signedReceipt.signed.at);
    assert.equal(verifiedAucoContract({...verified,providerSignedAt:new Date(identity-1)},expected),null);
    assert.equal(verifiedAucoContract({...verified,otpMethod:emailSelected?"phone":"email"},expected),null);
    if(emailSelected) {
      assert.deepEqual(signedReceipt.signatureDelivery,authorized.signatureDelivery);
      assert.equal(record.matchesEmailSignature(finalRow,signedReceipt),true);
      assert.equal(signedReceipt.email,initial.email);
      assert.equal(signedReceipt.channel,"whatsapp");
      assert.equal(signedReceipt.emailSignature.finishNoticeAt===null,!emailWithWebhook);
      assert.equal(!!signedReceipt.emailSignature.directVerifiedAt,!emailWithWebhook);
    }
    assert.equal(signedReceipt.phone,initial.phone);
    assert.deepEqual(signedReceipt.snapshot,authorized.snapshot);
    assert.deepEqual(signedReceipt.destination,authorized.destination);
    assert.equal(await evidence.aucoFaceLimitReached(adapter,draft.id),false);
    const pdf=await call(undefined,false,base,"?pdf=1");
    assert.equal(pdf.status,200);
    assert.equal(pdf.headers.get("content-type"),"application/pdf");
    assert.equal(await pdf.text(),"%PDF-synthetic-checked");
    assert.deepEqual(events,["identity","sign"]);
    if(emailSelected) {
      const docHash=digest("document:DOC1234567");
      const conflict=digest(JSON.stringify(["auco-v1","document",docHash,"FINISH",null,"BB",false]));
      await db.query(`INSERT INTO "AucoWebhookInbox" ("eventKey",kind,"processHash",status,finished,"needsReview")
        VALUES ($1,'document',$2,'FINISH',NULL,false)`,[conflict,docHash]);
      assert.equal((await call(undefined,false,base,"?pdf=1")).status,409);
    }
  } finally {
    process.env=old;
    await db.close();
  }
});
