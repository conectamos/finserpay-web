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

function fixture() {
  const { row, credit } = aucoFolioFixture();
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

test("La fábrica confirma el destino, rechaza códigos del navegador y concilia por WhatsApp en PostgreSQL aislado", async t => {
  const db = new PGlite();
  const adapter = transaction(db);
  const { draft, credit, initial } = fixture();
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
        "id" integer PRIMARY KEY, "usuarioId" integer NOT NULL, "vendedorId" integer, "sedeId" integer NOT NULL,
        "estado" text NOT NULL DEFAULT 'ABIERTO', "creditoId" integer, "clienteDocumento" text,
        "imei" text, "payload" jsonb NOT NULL, "createdAt" timestamptz NOT NULL DEFAULT now(), "expiresAt" timestamptz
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
    const prisma = {...adapter, $queryRaw: (segments,...values) => {
      const query = segments.map((s,i) => i ? "$"+i+s : s).join("");
      return adapter.$queryRawUnsafe(query,...values);
    }};
    const events=[];
    let identity, signed=false, approved=false, advisor=true;
    const api={
      createFace:async input=>{
        events.push("identity");
        assert.equal(input.phone,initial.phone);
        assert.equal(input.channel,"whatsapp");
        return {code:"FACE123456789000"};
      },
      getFace:async()=>{
        if(!approved)return {status:"INPROGRESS"};
        identity??=Date.now();
        return {status:"APPROVED",approvedAt:identity};
      },
      uploadDocument:async input=>{
        assert.equal(input.phone,initial.phone);
        assert.equal(input.channel,"whatsapp");
        assert.equal(input.position.length,6);
        events.push("sign");
        return {code:"DOC1234567",signerId:""};
      },
      getDocument:async()=>({status:signed?"FINISH":"CREATED",signerStatus:signed?"FINISH":"PENDING",
        signerId:"AA",url:signed?"https://example.invalid/fixture":undefined}),
      getRoadmap:async()=>({signed,review:false}),
    };
    const modules={
      "node:crypto":crypto, "server-only":{}, "@/lib/prisma":{default:prisma},
      "@/lib/firmaseguro-storage":{tryAcquireSolicitudOperationLock:async()=>({release:async()=>{}})},
      "./client":{createAucoCreditClient:()=>api},"./config":config,"./flow":flow,"./record":record,
      "./evidence":{...evidence,aucoPhase:id=>evidence.aucoPhase(id,adapter),
        getAucoEvidenceForDraft:id=>evidence.getAucoEvidenceForDraft(id,adapter)},
      "./verify":{verifyAucoPdf:async()=>Buffer.from("%PDF-synthetic-checked")},
      "./draft":{
        authorizeAdvisor:async()=>{if(!advisor)throw Error("AUCO_FORBIDDEN");return 23},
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
    const first=await (await call()).json();
    assert.equal(first.whatsappAvailable,true);
    assert.equal(first.qrAvailable,false);
    assert.equal(first.phoneSuffix,initial.phone.slice(-4));
    assert.match(first.destinationProof,/^[a-f0-9]{64}$/);
    const request={action:"whatsapp",destinationProof:first.destinationProof};
    assert.equal((await call(request,true)).status,400);
    assert.equal((await call({...request,otp:"000000"})).status,400);
    assert.equal((await call(request,false,"https://example.invalid")).status,403);
    assert.equal((await call({...request,destinationProof:"0".repeat(64)})).status,409);
    advisor=false;
    assert.equal((await call(request)).status,403);
    advisor=true;
    assert.deepEqual(events,[]);
    const result=await (await call(request)).json();
    assert.equal(result.state,"FACE_PENDING");
    assert.equal(result.channel,"whatsapp");
    assert.equal(result.qrAvailable,false);
    assert.doesNotMatch(JSON.stringify(result),/puk_|FACE1234|destinationProof|mobileLink|mobilePhone/);
    assert.equal((await call(request)).status,409);
    assert.equal((await call(undefined,false,base,"?pdf=1")).status,409);
    await exports.reconcileAuco(digest("veriface:FACE123456789000"),"veriface");
    assert.deepEqual(events,["identity"]);
    approved=true;
    await exports.reconcileAuco(digest("veriface:FACE123456789000"),"veriface");
    assert.equal((await (await call(refresh)).json()).state,"SIGN_PENDING");
    assert.deepEqual(events,["identity","sign"]);
    signed=true;
    await exports.reconcileAuco(digest("document:DOC1234567"),"document");
    await exports.reconcileAuco(digest("document:DOC1234567"),"document");
    const completed=await (await call()).json();
    assert.equal(completed.signed,true);
    assert.equal(completed.identityApproved,true);
    assert.equal(completed.state,"SIGNED");
    const pdf=await call(undefined,false,base,"?pdf=1");
    assert.equal(pdf.status,200);
    assert.equal(pdf.headers.get("content-type"),"application/pdf");
    assert.equal(await pdf.text(),"%PDF-synthetic-checked");
    assert.deepEqual(events,["identity","sign"]);
  } finally {
    process.env=old;
    await db.close();
  }
});
