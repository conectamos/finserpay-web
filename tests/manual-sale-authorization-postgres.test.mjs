import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {runInNewContext} from 'node:vm';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import ts from 'typescript';
import {createJiti} from 'jiti';
import {PGlite} from '@electric-sql/pglite';
const require=createRequire(import.meta.url);
const jiti=createJiti(import.meta.url,{alias:{'@':fileURLToPath(new URL('..',import.meta.url))}});
const policy=await jiti.import('../lib/datacredito/policy.ts');
const terms=await jiti.import('../lib/credit-current-origination-terms.ts');
const projection=await jiti.import('../lib/datacredito/manual-sale-authorization-display-sql.ts');
const code=readFileSync(new URL('../lib/datacredito/manual-sale-authorization.ts',import.meta.url),'utf8');
const ddl=readFileSync(new URL('../scripts/setup-manual-sale-authorization.sql',import.meta.url),'utf8');
const aid='eb14adc7-d622-4dbe-93e0-dfd944d35baa',revision='11111111-1111-4111-8111-111111111111';
async function fixture(){
 const pg=new PGlite();
 await pg.exec(`
 CREATE TABLE "Rol"("id" int,"nombre" text);
 CREATE TABLE "Aliado"("id" int,"codigo" text,"activo" boolean,"dataCreditoPolicyId" uuid);
 CREATE TABLE "Sede"("id" int,"aliadoId" int,"activa" boolean);
 CREATE TABLE "Usuario"("id" int,"rolId" int,"sedeId" int,"activo" boolean);
 CREATE TABLE "DataCreditoPolicyProfile"("id" uuid,"active" boolean);
 CREATE TABLE "DataCreditoPolicyRevision"("id" uuid,"version" int,"policy" jsonb,"profileId" uuid);
 CREATE TABLE "DataCreditoAssessment"("id" uuid PRIMARY KEY,"documentHash" text,"surnameHash" text,"documentLast4" text DEFAULT '4567',"platform" text DEFAULT 'ANDROID',"providerEnvironment" text DEFAULT 'production',"userId" int DEFAULT 2,"sellerId" int,"sedeId" int DEFAULT 3,"aliadoId" int DEFAULT 2,"status" text DEFAULT 'RECHAZADO',"decision" text DEFAULT 'RECHAZADO',"score" int DEFAULT 600,"policyVersion" int DEFAULT 14,"policyRevisionId" uuid DEFAULT '${revision}',"offer" jsonb,"providerStatus" text DEFAULT 'ACCEPTED',"transactionCode" text DEFAULT '01',"errorCode" text,"reusedFromAssessmentId" uuid,"consumedAt" timestamptz,"creditId" int,"claimTokenHash" text,"claimExpiresAt" timestamptz,"expiresAt" timestamptz DEFAULT CURRENT_TIMESTAMP+INTERVAL '8 days',"retainedUntil" timestamptz DEFAULT CURRENT_TIMESTAMP+INTERVAL '90 days',"createdAt" timestamptz DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE "CreditoBorrador"("id" int PRIMARY KEY,"estado" text DEFAULT 'CERRADO',"closedReason" text DEFAULT 'RECHAZADA',"closedAt" timestamptz DEFAULT CURRENT_TIMESTAMP,"currentStep" int DEFAULT 1,"creditoId" int,"usuarioId" int DEFAULT 2,"vendedorId" int,"sedeId" int DEFAULT 3,"clienteDocumento" text DEFAULT '1234567',"plataforma" text DEFAULT 'ANDROID',"imei" text,"dataCreditoAssessmentId" uuid,"dataCreditoStatus" text DEFAULT 'RECHAZADO',"creditRiskExceptionId" uuid,"payload" jsonb DEFAULT '{}',"expiresAt" timestamptz DEFAULT CURRENT_TIMESTAMP+INTERVAL '10 days',"createdAt" timestamptz DEFAULT CURRENT_TIMESTAMP,"updatedAt" timestamptz DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE "FirmaSeguroProcess"("draftId" int);
 CREATE TABLE "VeriffIdentityValidation"("draftId" int);
 CREATE TABLE "Credito"("id" int PRIMARY KEY,"clienteDocumento" text DEFAULT '1234567',"estado" text DEFAULT 'PAZ_Y_SALVO',"montoCredito" double precision DEFAULT 1000000,"saldoBaseFinanciado" double precision DEFAULT 1000000,"valorEquipoTotal" double precision DEFAULT 2000000,"cuotaInicial" double precision DEFAULT 400000,"usuarioId" int DEFAULT 2,"vendedorId" int,"sedeId" int DEFAULT 3,"createdAt" timestamptz DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE "CreditoAbono"("id" int PRIMARY KEY,"creditoId" int,"valor" double precision,"estado" text DEFAULT 'APROBADO');
 CREATE TABLE "CreditRiskException"("id" uuid,"documentHash" text,"providerEnvironment" text,"revokedAt" timestamptz,"consumedAt" timestamptz,"creditId" int,"expiresAt" timestamptz,"claimTokenHash" text,"claimExpiresAt" timestamptz);
 CREATE TABLE "PaidCreditCaseAuthorization"(LIKE "CreditRiskException");
 INSERT INTO "Rol" VALUES(1,'ADMIN'),(2,'USUARIO');
 INSERT INTO "Aliado" VALUES(1,'FINSERPAY',TRUE,NULL),(2,'ALLY',TRUE,'${revision}');
 INSERT INTO "Sede" VALUES(1,1,TRUE),(3,2,TRUE);
 INSERT INTO "Usuario" VALUES(1,1,1,TRUE),(2,2,3,TRUE);
 INSERT INTO "DataCreditoPolicyProfile" VALUES('${revision}',TRUE);
 `);
 await pg.exec(ddl);
 const bands=['ANDROID','IPHONE'].flatMap(platform=>[-1,0].map(low=>({id:`${platform}-${low}`,platform,scoreMin:low,scoreMax:low===-1?-1:950,decision:'APROBADO',initialPaymentPercentage:30,suretyPercentage:85,maxFinancedAmount:3000000,installmentCount:40,maxInstallmentAmount:platform==='IPHONE'?160000:null})));
 const savedOffer={initialPaymentPercentage:30,suretyPercentage:85,maxFinancedAmount:3000000,installmentCount:40,maxInstallmentAmount:null,policyVersion:14,financialSettings:policy.DEFAULT_ARES_POLICY_FINANCIAL_SETTINGS,decisionRule:'TOTAL_DELINQUENCY_THRESHOLD',telcoRejectionThresholdCop:1000000,totalDelinquencyRejectionThresholdCop:1500000,riskMetricVersion:'MIDECISOR_PN_MILES_COP_V1'};
 await pg.query('INSERT INTO "DataCreditoPolicyRevision" VALUES($1,14,$2,$1)',[revision,JSON.stringify({bands})]);
 await pg.query('INSERT INTO "DataCreditoAssessment"("id","documentHash","surnameHash","offer") VALUES($1,\'document:1234567\',\'surname:PRUEBA\',$2)',[aid,JSON.stringify(savedOffer)]);
 await pg.query('INSERT INTO "CreditoBorrador"("id","dataCreditoAssessmentId") VALUES(48,$1)',[aid]);
 const calls=[];let blacklisted=false;let providerDocument='1234567';let noInformationApproved=true;
 const db={
  $queryRawUnsafe:async(sql,...args)=>{calls.push(sql);return(await pg.query(sql,args)).rows;},
  $executeRawUnsafe:async(sql,...args)=>{calls.push(sql);return(await pg.query(sql,args)).affectedRows;},
  $transaction:async callback=>{await pg.exec('BEGIN');try{const r=await callback(db);await pg.exec('COMMIT');return r;}catch(e){await pg.exec('ROLLBACK');throw e;}}
 };
 const storage={ensureDataCreditoSchema:async()=>{},hmacDataCreditoValue:(label,value)=>`${label}:${value}`,buildDataCreditoIdentityHashes:input=>({documentHash:`document:${input.documentNumber}`,surnameHash:`surname:${input.firstSurname}`}),readDataCreditoIdentitySource:async()=>({documentNumber:providerDocument,firstSurname:'PRUEBA'}),getAssignedDataCreditoPolicy:async()=>({kind:'READY',policy:{version:14,revisionId:revision,profileId:revision,bands:bands.map(b=>({...b,decision:noInformationApproved?'APROBADO':'RECHAZADO'})),financialSettings:policy.DEFAULT_ARES_POLICY_FINANCIAL_SETTINGS}})};
 const loaded={exports:{}};
 runInNewContext(ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,{module:loaded,exports:loaded.exports,require:name=>{
  if(name==='server-only')return{};
  if(name==='@/lib/prisma')return{default:db};
  if(name==='@/lib/document-blacklist')return{assertDocumentNotBlacklisted:async()=>{calls.push('BLACKLIST_FIRST');if(blacklisted)throw Error('DOCUMENT_BLACKLISTED');}};
  if(name==='@/lib/credit-current-origination-terms')return terms;
  if(name==='./config')return{getDataCreditoPublicConfig:()=>({environment:'production'})};
  if(name==='./policy')return policy;
  if(name==='./storage')return storage;
  if(name==='./manual-sale-authorization-display-sql')return projection;
  return require(name);
 },Date,Number,String,Array,Object,Set,JSON,Buffer,Error,RegExp,console});
 const match={solicitudId:48,assessmentId:aid,documentNumber:'1234567',firstSurname:'PRUEBA',platform:'ANDROID',providerEnvironment:'production',userId:2,sellerId:null,sedeId:3,aliadoId:2};
 const input={documentNumber:'1234567',solicitudId:48,assessmentId:aid,maxFinancedAmount:2500000,initialPaymentPercentage:20,reason:'Autorización expresa y condiciones individuales del administrador central.',riskAcknowledged:true,mutationId:randomUUID(),actorUserId:1};
 return{pg,db,calls,operations:loaded.exports,input,match,setBlacklisted:v=>blacklisted=v,setProviderDocument:v=>providerDocument=v,setNoInformationApproved:v=>noInformationApproved=v};
}
test('20% y cupo 2.5M efectivos; conserva fuente y demás condiciones; idempotencia y esquema reentrante',async()=>{
 const f=await fixture();try{
  const before=(await f.pg.query('SELECT * FROM "DataCreditoAssessment"')).rows;
  const preview=await f.operations.previewManualSaleAuthorization('1234567',1);assert.equal(preview.candidates.length,1);assert.equal(preview.candidates[0].offer.initialPaymentPercentage,30);
  const result=await f.operations.createManualSaleAuthorization(f.input),grant=result.authorization;
  assert.equal(grant.authorizationKind,'MANUAL_SALE');assert.equal(grant.offer.initialPaymentPercentage,20);assert.equal(grant.offer.maxFinancedAmount,2500000);assert.equal(grant.offer.suretyPercentage,85);assert.equal(grant.offer.installmentCount,40);
  assert.deepEqual((await f.pg.query('SELECT * FROM "DataCreditoAssessment"')).rows,before);
  const draft=(await f.pg.query('SELECT * FROM "CreditoBorrador"')).rows[0];
  assert.equal(draft.estado,'ABIERTO');assert.equal(draft.dataCreditoStatus,'RECHAZADO');assert.equal(draft.creditRiskExceptionId,null);assert.equal(draft.manualSaleAuthorizationId,grant.id);assert.equal(draft.payload.creditRiskExceptionId,grant.id);
  assert.equal((await f.operations.createManualSaleAuthorization(f.input)).idempotent,true);
  await assert.rejects(f.operations.createManualSaleAuthorization({...f.input,initialPaymentPercentage:21}),/MANUAL_SALE_MUTATION_CONFLICT/);
  assert.ok(await f.operations.getActiveManualSaleAuthorizationForDraft(f.match));
  const after=(await f.operations.previewManualSaleAuthorization('1234567',1)).candidates[0];assert.equal(after.alreadyAuthorized,true);assert.equal(after.offer.initialPaymentPercentage,20);assert.equal(after.authorizationId,grant.id);
  await assert.rejects(f.pg.query('UPDATE "ManualSaleAuthorization" SET "initialPaymentPercentage"=25'),/immutable|check constraint/);
  await assert.rejects(f.pg.query('DELETE FROM "ManualSaleAuthorizationAudit"'),/immutable/);
  await f.pg.exec(ddl);assert.equal((await f.pg.query('SELECT COUNT(*)::int n FROM "ManualSaleAuthorization"')).rows[0].n,1);
 }finally{await f.pg.close();}
});
test('también permite subir cupo con decisión humana y no exige crédito anterior pagado',async()=>{
 const f=await fixture();try{
  const {authorization}=await f.operations.createManualSaleAuthorization({...f.input,maxFinancedAmount:4000000,initialPaymentPercentage:10});
  assert.equal(authorization.offer.maxFinancedAmount,4000000);assert.equal(authorization.offer.initialPaymentPercentage,10);assert.equal(authorization.sourceOffer.maxFinancedAmount,3000000);
 }finally{await f.pg.close();}
});
test('inicial acepta dos decimales y rechaza más precisión desde backend',async()=>{
 const f=await fixture();try{
  await assert.rejects(f.operations.createManualSaleAuthorization({...f.input,initialPaymentPercentage:22.555}),/INVALID_INITIAL/);
  const {authorization}=await f.operations.createManualSaleAuthorization({...f.input,initialPaymentPercentage:22.55});assert.equal(authorization.offer.initialPaymentPercentage,22.55);
 }finally{await f.pg.close();}
});
test('límite de quince días usa el mismo reloj transaccional que createdAt',async()=>{
 const f=await fixture();try{
  await f.pg.exec(`UPDATE "DataCreditoAssessment" SET "expiresAt"=CURRENT_TIMESTAMP+INTERVAL '40 days'; UPDATE "CreditoBorrador" SET "expiresAt"=CURRENT_TIMESTAMP+INTERVAL '40 days'`);
  const {authorization}=await f.operations.createManualSaleAuthorization(f.input);
  assert.ok(authorization.expiresAt.getTime()-authorization.createdAt.getTime()<=15*86400000);
 }finally{await f.pg.close();}
});
test('rechaza técnico, pendiente, desistida, fuente/identidad ajena, actor no central y términos incompletos',async()=>{
 for(const variant of ['pending','provider-error','withdrawn','actor','wrong-draft','wrong-assessment','signed','veriff','root-consumed','blacklist','identity','scope','expired','terms','ack','initial','amount','competing']){
  const f=await fixture();try{
   const input={...f.input};
   if(variant==='pending')await f.pg.exec(`UPDATE "DataCreditoAssessment" SET "status"='PENDING'`);
   if(variant==='provider-error')await f.pg.exec(`UPDATE "DataCreditoAssessment" SET "providerStatus"='ERROR'`);
   if(variant==='withdrawn')await f.pg.exec(`UPDATE "CreditoBorrador" SET "closedReason"='DESISTIDA'`);
   if(variant==='actor')input.actorUserId=2;
   if(variant==='wrong-draft')input.solicitudId=8166;
   if(variant==='wrong-assessment')input.assessmentId=randomUUID();
   if(variant==='signed')await f.pg.exec('INSERT INTO "FirmaSeguroProcess" VALUES(48)');
   if(variant==='veriff')await f.pg.exec('INSERT INTO "VeriffIdentityValidation" VALUES(48)');
   if(variant==='root-consumed')await f.pg.exec('UPDATE "DataCreditoAssessment" SET "consumedAt"=CURRENT_TIMESTAMP,"creditId"=99');
   if(variant==='blacklist')f.setBlacklisted(true);
   if(variant==='identity')f.setProviderDocument('1111111');
   if(variant==='scope')await f.pg.exec('UPDATE "CreditoBorrador" SET "usuarioId"=99');
   if(variant==='expired')await f.pg.exec(`UPDATE "DataCreditoAssessment" SET "expiresAt"=CURRENT_TIMESTAMP-INTERVAL '1 second'`);
   if(variant==='terms')await f.pg.exec(`UPDATE "DataCreditoAssessment" SET "offer"="offer"-'financialSettings'`);
   if(variant==='ack')input.riskAcknowledged=false;
   if(variant==='initial')input.initialPaymentPercentage=101;
   if(variant==='amount')input.maxFinancedAmount=0;
   if(variant==='competing')await f.pg.query('INSERT INTO "DataCreditoAssessment"("id","documentHash","surnameHash") VALUES($1,\'document:1234567\',\'surname:PRUEBA\')',[randomUUID()]);
   await assert.rejects(f.operations.createManualSaleAuthorization(input),undefined,variant);
   assert.equal((await f.pg.query('SELECT COUNT(*)::int n FROM "ManualSaleAuthorization"')).rows[0].n,0,variant);
  }finally{await f.pg.close();}
 }
});
test('consumo único, arrendamiento de cinco minutos y aplicación de inicial/cupo en crédito',async()=>{
 const f=await fixture();try{
  const {authorization}=await f.operations.createManualSaleAuthorization(f.input),input={...f.match,exceptionId:authorization.id};
  const claimed=await f.operations.claimManualSaleAuthorization(input);assert.ok(claimed);
  assert.equal(await f.operations.claimManualSaleAuthorization(input),null);
  await f.operations.releaseManualSaleAuthorization({...input,claimToken:'wrong'});assert.equal(await f.operations.claimManualSaleAuthorization(input),null);
  await f.operations.releaseManualSaleAuthorization({...input,claimToken:claimed.claimToken});
  const second=await f.operations.claimManualSaleAuthorization(input);assert.ok(second);
  await f.pg.exec(`INSERT INTO "Credito"("id","estado","saldoBaseFinanciado","cuotaInicial") VALUES(100,'GENERADO',2500000,399999)`);
  const consume={...input,creditId:100,claimToken:second.claimToken};
  assert.equal(await f.db.$transaction(tx=>f.operations.consumeManualSaleAuthorization(consume,tx)),false);
  await f.pg.exec('UPDATE "Credito" SET "cuotaInicial"=400000 WHERE "id"=100');
  assert.equal(await f.db.$transaction(tx=>f.operations.consumeManualSaleAuthorization({...consume,claimToken:'wrong'},tx)),false);
  assert.equal(await f.db.$transaction(tx=>f.operations.consumeManualSaleAuthorization(consume,tx)),true);
  assert.equal(await f.db.$transaction(tx=>f.operations.consumeManualSaleAuthorization(consume,tx)),false);
  assert.equal(await f.operations.getActiveManualSaleAuthorizationForDraft(f.match),null);
  assert.deepEqual((await f.pg.query('SELECT "action" FROM "ManualSaleAuthorizationAudit" ORDER BY "id"')).rows.map(r=>r.action),['AUTHORIZED','CLAIMED','RELEASED','CLAIMED','CONSUMED']);
 }finally{await f.pg.close();}
});
test("Aprobaciones reconoce el consumo real de Central únicamente después de finalizar la misma solicitud", async () => {
  const f = await fixture();
  try {
    const { loadApprovalModule, dataCreditoPolicy } = await import("./credit-approval-test-loader.mjs");
    const { readConsumedManualSale } = loadApprovalModule("lib/credit-approval-manual-sale.ts", { "@/lib/datacredito/policy": dataCreditoPolicy });
    const { authorization: grant } = await f.operations.createManualSaleAuthorization(f.input);
    const match = { ...f.match, exceptionId: grant.id };
    const { claimToken } = await f.operations.claimManualSaleAuthorization(match);
    const reference = { assessmentId: grant.assessmentId, authorizationKind: grant.authorizationKind,
      providerStatus: grant.sourceStatus, policyVersion: grant.policyVersion, policyRevisionId: grant.policyRevisionId };
    const snapshot = {
      cliente: { cedula: f.match.documentNumber },
      comisiones: { solicitudId: grant.solicitudId, dataCreditoAssessmentId: grant.assessmentId },
      creditAuthorization: { ...reference, source: "INTERNAL_EXCEPTION", exceptionId: grant.id, offer: grant.offer },
      financiero: { selloFinanciero: { snapshot: { documento: f.match.documentNumber } },
        dataCredito: { ...reference, authorizationSource: "INTERNAL_EXCEPTION", creditRiskExceptionId: grant.id,
          maxFinancedAmount: grant.maxFinancedAmount, resolvedMaxFinancedAmount: grant.maxFinancedAmount } },
    };
    await f.pg.exec('ALTER TABLE "Credito" ADD COLUMN "contratoSnapshot" jsonb');
    await f.pg.query(`INSERT INTO "Credito"(id,estado,"contratoSnapshot") VALUES(101,'GENERADO',$1)`, [JSON.stringify(snapshot)]);
    const read = () => readConsumedManualSale(f.db, 101, "ANDROID");
    assert.equal(await read(), null);
    await f.db.$transaction(async tx => {
      assert.equal(await f.operations.consumeManualSaleAuthorization({ ...match, claimToken, creditId: 101 }, tx), true);
      assert.equal(await read(), null);
      await tx.$executeRawUnsafe(`UPDATE "CreditoBorrador" SET estado='CERRADO',"closedReason"='FINALIZADA',
        "creditoId"=101 WHERE id=$1`, grant.solicitudId);
    });
    const result = await read();
    assert.equal(result.manualSaleAuthorizationId, grant.id);
    assert.equal(result.status, "RECHAZADO");
    assert.equal(result.offer.initialPaymentPercentage, 20);
    assert.equal(result.offer.maxFinancedAmount, 2500000);
    assert.equal(await readConsumedManualSale(f.db, 101, "IPHONE"), null);
  } finally { await f.pg.close(); }
});
test('revocación central auditada e idempotente permite reemplazar sin editar términos',async()=>{
 const f=await fixture();try{
  const {authorization}=await f.operations.createManualSaleAuthorization(f.input);
  const input={authorizationId:authorization.id,reason:'Se corrigen condiciones mediante una nueva autorización explícita.',mutationId:randomUUID(),actorUserId:1};
  await assert.rejects(f.operations.revokeManualSaleAuthorization({...input,actorUserId:2}),/CENTRAL_ADMIN/);
  const revoked=await f.operations.revokeManualSaleAuthorization(input);assert.equal(revoked.idempotent,false);assert.ok(revoked.authorization.revokedAt);
  assert.equal((await f.operations.revokeManualSaleAuthorization(input)).idempotent,true);
  await assert.rejects(f.operations.revokeManualSaleAuthorization({...input,reason:'Un motivo distinto para el mismo identificador de reintento.'}),/MUTATION_CONFLICT/);
  assert.equal(await f.operations.getActiveManualSaleAuthorizationForDraft(f.match),null);
  const fresh=await f.operations.createManualSaleAuthorization({...f.input,mutationId:randomUUID(),initialPaymentPercentage:25});assert.notEqual(fresh.authorization.id,authorization.id);
  assert.equal(fresh.authorization.offer.initialPaymentPercentage,25);
  const old=(await f.pg.query('SELECT * FROM "ManualSaleAuthorization" WHERE "id"=$1',[authorization.id])).rows[0];assert.equal(old.offer.initialPaymentPercentage,20);
 }finally{await f.pg.close();}
});
test('revocación impide interrumpir reserva activa, identidad/firma emitida o crédito consumido',async()=>{
 for(const variant of ['claim','signed','veriff','consumed']){
  const f=await fixture();try{
   const {authorization}=await f.operations.createManualSaleAuthorization(f.input);
   if(variant==='claim')await f.operations.claimManualSaleAuthorization({...f.match,exceptionId:authorization.id});
   if(variant==='signed')await f.pg.exec('INSERT INTO "FirmaSeguroProcess" VALUES(48)');
   if(variant==='veriff')await f.pg.exec('INSERT INTO "VeriffIdentityValidation" VALUES(48)');
   if(variant==='consumed')await f.pg.query('UPDATE "ManualSaleAuthorization" SET "consumedAt"=CURRENT_TIMESTAMP,"creditId"=100 WHERE "id"=$1',[authorization.id]);
   await assert.rejects(f.operations.revokeManualSaleAuthorization({authorizationId:authorization.id,reason:'Se solicita retirar esta autorización de venta individual.',mutationId:randomUUID(),actorUserId:1}),/NOT_REVOCABLE/);
  }finally{await f.pg.close();}
 }
});
test('sin información válida toma únicamente términos de banda aprobada y mantiene NO_EVALUADO',async()=>{
 for(const allowed of [true,false]){
  const f=await fixture();try{
   await f.pg.exec(`UPDATE "DataCreditoAssessment" SET "status"='NO_EVALUADO',"decision"=NULL,"score"=NULL,"offer"=NULL,"transactionCode"='07',"errorCode"='NO_EVALUABLE_INFORMATION'; UPDATE "CreditoBorrador" SET "dataCreditoStatus"='NO_EVALUADO',"estado"='ABIERTO',"closedReason"=NULL`);
   f.setNoInformationApproved(allowed);
   if(!allowed){await assert.rejects(f.operations.createManualSaleAuthorization(f.input),/NO_INFORMATION_TERMS_NOT_APPROVED/);continue;}
   const {authorization}=await f.operations.createManualSaleAuthorization(f.input);assert.equal(authorization.sourceStatus,'NO_EVALUADO');assert.equal(authorization.sourceOffer,null);assert.equal(authorization.termsSource,'ASSIGNED_NO_INFORMATION_BAND');assert.equal(authorization.offer.initialPaymentPercentage,20);
   assert.ok(await f.operations.getActiveManualSaleAuthorizationForDraft(f.match));
   assert.equal((await f.pg.query('SELECT "status","score","offer" FROM "DataCreditoAssessment"')).rows[0].status,'NO_EVALUADO');
  }finally{await f.pg.close();}
 }
});
test('aprobación de la misma solicitud vigente respeta su plazo aunque ventana de consulta venció',async()=>{
 const f=await fixture();try{
  await f.pg.exec(`UPDATE "DataCreditoAssessment" SET "status"='APROBADO',"decision"='APROBADO',"expiresAt"=CURRENT_TIMESTAMP-INTERVAL '1 second'; UPDATE "CreditoBorrador" SET "estado"='ABIERTO',"closedReason"=NULL,"payload"='{"clienteDocumento":"1234567"}'`);
  const {authorization}=await f.operations.createManualSaleAuthorization(f.input);assert.ok(authorization.expiresAt>new Date());assert.ok(await f.operations.getActiveManualSaleAuthorizationForDraft(f.match));
 }finally{await f.pg.close();}
});
test('autorización activa sigue visible con sus términos al avanzar al equipo y firma',async()=>{
 const f=await fixture();try{
  const {authorization}=await f.operations.createManualSaleAuthorization(f.input);
  await f.pg.exec(`UPDATE "CreditoBorrador" SET "currentStep"=2,"imei"='000000000000001'; INSERT INTO "FirmaSeguroProcess" VALUES(48); INSERT INTO "VeriffIdentityValidation" VALUES(48)`);
  const preview=await f.operations.previewManualSaleAuthorization('1234567',1);assert.equal(preview.candidates.length,1);assert.equal(preview.candidates[0].authorizationId,authorization.id);assert.equal(preview.candidates[0].offer.initialPaymentPercentage,20);
  await assert.rejects(f.operations.createManualSaleAuthorization({...f.input,mutationId:randomUUID()}),/DRAFT_NOT_ELIGIBLE/);
 }finally{await f.pg.close();}
});
test('sólo omite clones de la misma consulta realmente desistidos, sin reserva ni solicitud vigente',async()=>{
 for(const variant of ['withdrawn','claimed','open-sibling','wrong-root-identity']){
  const f=await fixture();try{
   const clone=randomUUID();
   await f.pg.query(`INSERT INTO "DataCreditoAssessment"("id","documentHash","surnameHash","offer","reusedFromAssessmentId") SELECT $1,"documentHash","surnameHash","offer","id" FROM "DataCreditoAssessment" WHERE "id"=$2`,[clone,aid]);
   await f.pg.query(`INSERT INTO "CreditoBorrador"("id","dataCreditoAssessmentId","closedReason") VALUES(47,$1,'DESISTIDA')`,[clone]);
   if(variant==='claimed')await f.pg.query(`UPDATE "DataCreditoAssessment" SET "claimTokenHash"='claimed',"claimExpiresAt"=CURRENT_TIMESTAMP+INTERVAL '5 minutes' WHERE "id"=$1`,[clone]);
   if(variant==='open-sibling')await f.pg.query(`INSERT INTO "CreditoBorrador"("id","dataCreditoAssessmentId","estado","closedReason") VALUES(49,$1,'ABIERTO',NULL)`,[clone]);
   if(variant==='wrong-root-identity')await f.pg.query(`UPDATE "DataCreditoAssessment" SET "surnameHash"='surname:OTHER' WHERE "id"=$1`,[clone]);
   if(variant==='withdrawn')assert.ok((await f.operations.createManualSaleAuthorization(f.input)).authorization.id);
   else await assert.rejects(f.operations.createManualSaleAuthorization(f.input),/DOCUMENT_IN_USE/,variant);
  }finally{await f.pg.close();}
 }
});
test('otro otorgamiento, reserva o consumo impago bloquea competencia; documentos y scope nunca se transfieren',async()=>{
 const f=await fixture();try{
  const {authorization}=await f.operations.createManualSaleAuthorization(f.input);
  for(const patch of [{solicitudId:49},{assessmentId:randomUUID()},{documentNumber:'9999999'},{firstSurname:'OTHER'},{userId:99},{sellerId:99},{sedeId:99},{aliadoId:99},{platform:'IPHONE'},{providerEnvironment:'sandbox'}]){
   assert.equal(await f.operations.getActiveManualSaleAuthorizationForDraft({...f.match,...patch}),null,JSON.stringify(patch));
  }
  const last=f.calls.lastIndexOf('BLACKLIST_FIRST');assert.ok(last>=0);assert.match(f.calls[last+1],/pg_advisory_xact_lock\(177/);assert.match(f.calls[last+2],/datacredito-document|hashtextextended/);
  const other=randomUUID();await f.pg.query(`INSERT INTO "CreditRiskException"("id","documentHash","providerEnvironment","expiresAt") VALUES($1,'document:1234567','production',CURRENT_TIMESTAMP+INTERVAL '1 day')`,[other]);
  assert.equal(await f.operations.claimManualSaleAuthorization({...f.match,exceptionId:authorization.id}),null);
 }finally{await f.pg.close();}
});
