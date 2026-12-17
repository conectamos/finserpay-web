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
const scope=await jiti.import('../lib/datacredito/paid-credit-case-scope.ts');
const projection=await jiti.import('../lib/datacredito/paid-credit-case-display-sql.ts');
const code=readFileSync(new URL('../lib/datacredito/paid-credit-case-authorization.ts',import.meta.url),'utf8');
const ddl=readFileSync(new URL('../scripts/setup-paid-credit-case-authorization.sql',import.meta.url),'utf8');
const aid=scope.PAID_CREDIT_CASE_ASSESSMENT_ID,root='27d9c5c1-ed96-40c5-8a3c-bd409159c990',revision='11111111-1111-4111-8111-111111111111';
async function fixture(){
 const pg=new PGlite();
 await pg.exec(`
 CREATE TABLE "Rol"("id" int,"nombre" text);
 CREATE TABLE "Aliado"("id" int,"codigo" text,"activo" boolean);
 CREATE TABLE "Sede"("id" int,"aliadoId" int,"activa" boolean);
 CREATE TABLE "Usuario"("id" int,"rolId" int,"sedeId" int,"activo" boolean);
 CREATE TABLE "DataCreditoPolicyRevision"("id" uuid,"version" int,"policy" jsonb);
 CREATE TABLE "DataCreditoAssessment"("id" uuid PRIMARY KEY,"documentHash" text,"surnameHash" text,"documentLast4" text DEFAULT '4567',"platform" text DEFAULT 'ANDROID',"providerEnvironment" text DEFAULT 'production',"userId" int DEFAULT 2,"sellerId" int,"sedeId" int DEFAULT 3,"aliadoId" int DEFAULT 2,"status" text DEFAULT 'RECHAZADO',"decision" text DEFAULT 'RECHAZADO',"score" int DEFAULT 600,"policyVersion" int DEFAULT 14,"policyRevisionId" uuid DEFAULT '${revision}',"offer" jsonb,"providerStatus" text DEFAULT 'ACCEPTED',"transactionCode" text DEFAULT '01',"errorCode" text,"reusedFromAssessmentId" uuid,"consumedAt" timestamptz,"creditId" int,"claimTokenHash" text,"claimExpiresAt" timestamptz,"expiresAt" timestamptz DEFAULT CURRENT_TIMESTAMP+INTERVAL '8 days',"retainedUntil" timestamptz DEFAULT CURRENT_TIMESTAMP+INTERVAL '90 days',"createdAt" timestamptz DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE "CreditoBorrador"("id" int PRIMARY KEY,"estado" text DEFAULT 'CERRADO',"closedReason" text DEFAULT 'RECHAZADA',"closedAt" timestamptz DEFAULT CURRENT_TIMESTAMP,"currentStep" int DEFAULT 1,"creditoId" int,"usuarioId" int DEFAULT 2,"vendedorId" int,"sedeId" int DEFAULT 3,"clienteDocumento" text DEFAULT '1234567',"plataforma" text DEFAULT 'ANDROID',"imei" text,"dataCreditoAssessmentId" uuid,"dataCreditoStatus" text DEFAULT 'RECHAZADO',"creditRiskExceptionId" uuid,"payload" jsonb DEFAULT '{}',"expiresAt" timestamptz DEFAULT CURRENT_TIMESTAMP+INTERVAL '10 days',"createdAt" timestamptz DEFAULT CURRENT_TIMESTAMP,"updatedAt" timestamptz DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE "FirmaSeguroProcess"("draftId" int);
 CREATE TABLE "VeriffIdentityValidation"("draftId" int);
 CREATE TABLE "Credito"("id" int PRIMARY KEY,"clienteDocumento" text DEFAULT '1234567',"estado" text DEFAULT 'PAZ_Y_SALVO',"montoCredito" double precision DEFAULT 1000000,"saldoBaseFinanciado" double precision DEFAULT 1000000,"usuarioId" int DEFAULT 2,"vendedorId" int,"sedeId" int DEFAULT 3,"createdAt" timestamptz DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE "CreditoAbono"("id" int PRIMARY KEY,"creditoId" int,"valor" double precision,"estado" text DEFAULT 'APROBADO');
 CREATE TABLE "CreditRiskException"("id" uuid,"documentHash" text,"providerEnvironment" text,"revokedAt" timestamptz,"consumedAt" timestamptz,"expiresAt" timestamptz,"claimTokenHash" text,"claimExpiresAt" timestamptz);
 INSERT INTO "Rol" VALUES(1,'ADMIN'),(2,'USUARIO');
 INSERT INTO "Aliado" VALUES(1,'FINSERPAY',TRUE),(2,'ALLY',TRUE);
 INSERT INTO "Sede" VALUES(1,1,TRUE),(3,2,TRUE);
 INSERT INTO "Usuario" VALUES(1,1,1,TRUE),(2,2,3,TRUE);
 INSERT INTO "Credito"("id") VALUES(42);
 INSERT INTO "CreditoAbono"("id","creditoId","valor") VALUES(1,42,1000000);
 `);
 await pg.exec(ddl);
 const bands=['ANDROID','IPHONE'].flatMap(platform=>[-1,0].map(low=>({id:`${platform}-${low}`,platform,scoreMin:low,scoreMax:low===-1?-1:950,decision:'APROBADO',initialPaymentPercentage:10,suretyPercentage:60,maxFinancedAmount:1800000,installmentCount:16,maxInstallmentAmount:platform==='IPHONE'?160000:null})));
 const savedOffer={initialPaymentPercentage:10,suretyPercentage:60,maxFinancedAmount:1800000,installmentCount:16,maxInstallmentAmount:null,policyVersion:14,financialSettings:policy.DEFAULT_ARES_POLICY_FINANCIAL_SETTINGS,decisionRule:'TOTAL_DELINQUENCY_THRESHOLD',telcoRejectionThresholdCop:1000000,totalDelinquencyRejectionThresholdCop:1500000,riskMetricVersion:'MIDECISOR_PN_MILES_COP_V1'};
 await pg.query('INSERT INTO "DataCreditoPolicyRevision" VALUES($1,14,$2)',[revision,JSON.stringify({bands})]);
 await pg.query('INSERT INTO "DataCreditoAssessment"("id","documentHash","surnameHash","offer") VALUES($1,\'document:1234567\',\'surname:PRUEBA\',$2)',[root,JSON.stringify(savedOffer)]);
 await pg.query('INSERT INTO "CreditoBorrador"("id","dataCreditoAssessmentId") VALUES(7909,$1)',[aid]);
 await pg.exec(readFileSync(new URL('../scripts/setup-manual-sale-authorization.sql',import.meta.url),'utf8'));
 const calls=[];let blacklisted=false;
 const db={
  $queryRawUnsafe:async(sql,...args)=>{calls.push(sql);return(await pg.query(sql,args)).rows;},
  $executeRawUnsafe:async(sql,...args)=>{calls.push(sql);return(await pg.query(sql,args)).affectedRows;},
  $transaction:async callback=>{await pg.exec('BEGIN');try{const r=await callback(db);await pg.exec('COMMIT');return r;}catch(e){await pg.exec('ROLLBACK');throw e;}}
 };
 const storage={ensureDataCreditoSchema:async()=>{},hmacDataCreditoValue:(label,value)=>`${label}:${value}`,buildDataCreditoIdentityHashes:input=>({documentHash:`document:${input.documentNumber}`,surnameHash:`surname:${input.firstSurname}`}),readDataCreditoIdentitySource:async()=>({documentNumber:'1234567',firstSurname:'PRUEBA'})};
 const loaded={exports:{}};
 runInNewContext(ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,{module:loaded,exports:loaded.exports,require:name=>{
  if(name==='server-only')return{};
  if(name==='@/lib/prisma')return{default:db};
  if(name==='@/lib/document-blacklist')return{assertDocumentNotBlacklisted:async()=>{calls.push('BLACKLIST_FIRST');if(blacklisted)throw Error('DOCUMENT_BLACKLISTED');}};
  if(name==='@/lib/credit-current-origination-terms')return terms;
  if(name==='./config')return{getDataCreditoPublicConfig:()=>({environment:'production'})};
  if(name==='./policy')return policy;
  if(name==='./storage')return storage;
  if(name==='./paid-credit-case-scope')return scope;
  if(name==='./paid-credit-case-display-sql')return projection;
  return require(name);
 },Date,Number,String,Array,Object,Set,JSON,Buffer,Error,RegExp,console});
 const match={solicitudId:7909,assessmentId:aid,documentNumber:'1234567',firstSurname:'PRUEBA',platform:'ANDROID',providerEnvironment:'production',userId:2,sellerId:null,sedeId:3,aliadoId:2};
 const input={documentNumber:'1234567',solicitudId:7909,assessmentId:aid,maxFinancedAmount:1500000,reason:'Cliente con crédito anterior pagado, autorización individual del administrador.',riskAcknowledged:true,mutationId:randomUUID(),actorUserId:1};
 return{pg,db,calls,operations:loaded.exports,input,match,setBlacklisted:value=>blacklisted=value};
}
test('autoridad nominal, pago real, términos originales, sin cambiar evaluación ni políticas',async()=>{
 const f=await fixture();try{
  const original=(await f.pg.query('SELECT * FROM "DataCreditoAssessment" ORDER BY "id"')).rows;
  const preview=await f.operations.previewPaidCreditRiskException('1234567',1);
  assert.equal(preview.offer.maxFinancedAmount,1500000);assert.equal(preview.alreadyAuthorized,false);
  const result=await f.operations.createPaidCreditRiskException(f.input);
  assert.equal(result.exception.offer.maxFinancedAmount,1500000);assert.equal(result.exception.offer.initialPaymentPercentage,10);assert.equal(result.exception.offer.suretyPercentage,60);assert.equal(result.exception.offer.installmentCount,16);
  assert.equal(result.exception.paidCreditId,42);assert.equal(result.exception.historyCode,null);
  assert.deepEqual((await f.pg.query('SELECT * FROM "DataCreditoAssessment" ORDER BY "id"')).rows,original);
  const draft=(await f.pg.query('SELECT * FROM "CreditoBorrador"')).rows[0];
  assert.equal(draft.estado,'ABIERTO');assert.equal(draft.dataCreditoStatus,'RECHAZADO');assert.equal(draft.creditRiskExceptionId,result.exception.id);
  assert.equal((await f.operations.createPaidCreditRiskException(f.input)).idempotent,true);
  const after=await f.operations.previewPaidCreditRiskException('1234567',1);assert.equal(after.alreadyAuthorized,true);assert.equal(after.offer.maxFinancedAmount,1500000);
  assert.ok(await f.operations.getActivePaidCreditCaseAuthorization(f.match));
  assert.equal(await f.operations.getActivePaidCreditCaseAuthorization({...f.match,solicitudId:7908}),null);
  await assert.rejects(f.pg.query('UPDATE "PaidCreditCaseAuthorization" SET "maxFinancedAmount"=2000000'),/immutable|check constraint/);
  await assert.rejects(f.pg.query('DELETE FROM "PaidCreditCaseAuthorizationAudit"'),/immutable/);
  await f.pg.exec(ddl);
 }finally{await f.pg.close();}
});
test('falla cerrada ante otro caso, monto, administrador, pago incompleto, firma, fuente o competencia',async()=>{
 for(const variant of ['other-case','amount','risk','actor','payment','annulled-payment','outstanding','signed','veriff','source-rule','root-consumed','blacklist','competitor']){
  const f=await fixture();try{
   const input={...f.input};
   if(variant==='other-case')input.solicitudId=7908;
   if(variant==='amount')input.maxFinancedAmount=1500001;
   if(variant==='risk')input.riskAcknowledged=false;
   if(variant==='actor')input.actorUserId=2;
   if(variant==='payment')await f.pg.exec('UPDATE "CreditoAbono" SET "valor"=999999');
   if(variant==='annulled-payment')await f.pg.exec(`UPDATE "CreditoAbono" SET "estado"='ANULADO'`);
   if(variant==='outstanding')await f.pg.exec('INSERT INTO "Credito"("id") VALUES(43)');
   if(variant==='signed')await f.pg.exec('INSERT INTO "FirmaSeguroProcess" VALUES(7909)');
   if(variant==='veriff')await f.pg.exec('INSERT INTO "VeriffIdentityValidation" VALUES(7909)');
   if(variant==='source-rule')await f.pg.query('UPDATE "DataCreditoAssessment" SET "offer"=jsonb_set("offer",\'{decisionRule}\',\'"SCORE_BAND"\') WHERE "id"=$1',[aid]);
   if(variant==='root-consumed')await f.pg.query('UPDATE "DataCreditoAssessment" SET "consumedAt"=CURRENT_TIMESTAMP,"creditId"=42 WHERE "id"=$1',[root]);
   if(variant==='blacklist')f.setBlacklisted(true);
   if(variant==='competitor')await f.pg.query('INSERT INTO "DataCreditoAssessment"("id","documentHash","surnameHash") VALUES($1,\'document:1234567\',\'surname:PRUEBA\')',[randomUUID()]);
   await assert.rejects(f.operations.createPaidCreditRiskException(input),undefined,variant);
   assert.equal((await f.pg.query('SELECT COUNT(*)::int AS n FROM "PaidCreditCaseAuthorization"')).rows[0].n,0,variant);
   assert.equal((await f.pg.query('SELECT "estado" FROM "CreditoBorrador"')).rows[0].estado,'CERRADO',variant);
  }finally{await f.pg.close();}
 }
});
test('claim, release y consumo único; prueba del pago vigente y orden de exclusión primero',async()=>{
 const f=await fixture();try{
  const {exception}=await f.operations.createPaidCreditRiskException(f.input);
  const start=f.calls.lastIndexOf('BLACKLIST_FIRST');assert.ok(start>=0);assert.match(f.calls[start+1],/pg_advisory_xact_lock/);
  const input={...f.match,exceptionId:exception.id};
  const claimed=await f.operations.claimPaidCreditCaseAuthorization(input);assert.ok(claimed);
  assert.equal(await f.operations.claimPaidCreditCaseAuthorization(input),null);
  await f.operations.releasePaidCreditCaseAuthorization({...input,claimToken:'wrong'});
  assert.equal(await f.operations.claimPaidCreditCaseAuthorization(input),null);
  await f.operations.releasePaidCreditCaseAuthorization({...input,claimToken:claimed.claimToken});
  const second=await f.operations.claimPaidCreditCaseAuthorization(input);assert.ok(second);
  await f.pg.exec(`INSERT INTO "Credito"("id","estado","montoCredito","saldoBaseFinanciado") VALUES(100,'GENERADO',1900000,1500000)`);
  assert.equal(await f.db.$transaction(tx=>f.operations.consumePaidCreditCaseAuthorization({...input,creditId:100,claimToken:'wrong'},tx)),false);
  assert.equal(await f.db.$transaction(tx=>f.operations.consumePaidCreditCaseAuthorization({...input,creditId:100,claimToken:second.claimToken},tx)),true);
  assert.equal(await f.db.$transaction(tx=>f.operations.consumePaidCreditCaseAuthorization({...input,creditId:100,claimToken:second.claimToken},tx)),false);
  assert.equal(await f.operations.getActivePaidCreditCaseAuthorization(f.match),null);
  assert.deepEqual((await f.pg.query('SELECT "action" FROM "PaidCreditCaseAuthorizationAudit" ORDER BY "id"')).rows.map(r=>r.action),['AUTHORIZED','CLAIMED','RELEASED','CLAIMED','CONSUMED']);
 }finally{await f.pg.close();}
});
test('anulación posterior de recibo, vencimiento de raíz o modificación de scope deshabilitan autoridad',async()=>{
 for(const variant of ['payment','root','scope']){
  const f=await fixture();try{
   await f.operations.createPaidCreditRiskException(f.input);
   if(variant==='payment')await f.pg.exec(`UPDATE "CreditoAbono" SET "estado"='ANULADO'`);
   if(variant==='root')await f.pg.query('UPDATE "DataCreditoAssessment" SET "expiresAt"=CURRENT_TIMESTAMP-INTERVAL \'1 second\' WHERE "id"=$1',[root]);
   if(variant==='scope')await f.pg.exec('UPDATE "CreditoBorrador" SET "usuarioId"=99');
   assert.equal(await f.operations.getActivePaidCreditCaseAuthorization(f.match),null,variant);
  }finally{await f.pg.close();}
 }
});

test('solo se omite el clon exacto de la solicitud desistida, sin reservas, consumo ni otros borradores vigentes',async()=>{
 for(const variant of ['withdrawn','claimed','consumed','another-open','another-rejected','not-withdrawn']){
  const f=await fixture();try{
   const oldId='2881164d-e84c-4811-9db0-08c89113cd1a';
   await f.pg.query(`INSERT INTO "DataCreditoAssessment"("id","documentHash","surnameHash","offer","reusedFromAssessmentId") SELECT $1,"documentHash","surnameHash","offer","id" FROM "DataCreditoAssessment" WHERE "id"=$2`,[oldId,root]);
   await f.pg.query(`UPDATE "DataCreditoAssessment" SET "userId"=1,"sellerId"=7,"sedeId"=1,"aliadoId"=1 WHERE "id"=$1`,[oldId]);
   await f.pg.query(`INSERT INTO "CreditoBorrador"("id","dataCreditoAssessmentId","closedReason","usuarioId","vendedorId","sedeId") VALUES(7908,$1,'DESISTIDA',1,7,1)`,[oldId]);
   if(variant==='claimed')await f.pg.query(`UPDATE "DataCreditoAssessment" SET "claimTokenHash"='fictitious',"claimExpiresAt"=CURRENT_TIMESTAMP+INTERVAL '5 minutes' WHERE "id"=$1`,[oldId]);
   if(variant==='consumed')await f.pg.query('UPDATE "DataCreditoAssessment" SET "consumedAt"=CURRENT_TIMESTAMP,"creditId"=42 WHERE "id"=$1',[oldId]);
   if(variant==='another-open')await f.pg.query(`INSERT INTO "CreditoBorrador"("id","dataCreditoAssessmentId","estado","closedReason") VALUES(7910,$1,'ABIERTO',NULL)`,[oldId]);
   if(variant==='another-rejected')await f.pg.query(`INSERT INTO "CreditoBorrador"("id","dataCreditoAssessmentId") VALUES(7910,$1)`,[oldId]);
   if(variant==='not-withdrawn')await f.pg.exec(`UPDATE "CreditoBorrador" SET "closedReason"='RECHAZADA' WHERE "id"=7908`);
   if(variant==='withdrawn'){
    const result=await f.operations.createPaidCreditRiskException(f.input);assert.equal(result.exception.solicitudId,7909);
    const claim=await f.operations.claimPaidCreditCaseAuthorization({...f.match,exceptionId:result.exception.id});assert.ok(claim);
   }else await assert.rejects(f.operations.createPaidCreditRiskException(f.input),undefined,variant);
  }finally{await f.pg.close();}
 }
});

test('remapea únicamente el esquema anterior vacío y preserva cualquier autorización o auditoría existente',async()=>{
 const oldId='2881164d-e84c-4811-9db0-08c89113cd1a';
 const oldSchema=ddl.slice(0,ddl.indexOf('-- Remap')).replaceAll('"solicitudId"=7909','"solicitudId"=7908').replaceAll(`"assessmentId"='${root}'::uuid`,`"assessmentId"='${oldId}'::uuid`)+ '\nCOMMIT;';
 for(const variant of ['empty','grant','audit']){
  const pg=new PGlite();try{
   await pg.exec(oldSchema);
   const id=randomUUID();
   if(variant==='grant')await pg.query(`INSERT INTO "PaidCreditCaseAuthorization" ("id","mutationId","requestHash","solicitudId","assessmentId","rootAssessmentId","documentHash","surnameHash","platform","providerEnvironment","userId","sedeId","actorUserId","reason","riskAcknowledged","paidCreditId","maxFinancedAmount","policyVersion","policyRevisionId","offer","sourceDecisionRule","providerStatus","transactionCode","expiresAt") VALUES($1,$2,'fixture',7908,$3,$4,'hash','surname','ANDROID','production',2,3,1,'Autorización anterior ficticia',TRUE,42,1500000,14,$5,'{"maxFinancedAmount":1500000}','TOTAL_DELINQUENCY_THRESHOLD','ACCEPTED','01',CURRENT_TIMESTAMP+INTERVAL '1 day')`,[id,randomUUID(),oldId,root,revision]);
   if(variant==='audit')await pg.query(`INSERT INTO "PaidCreditCaseAuthorizationAudit" ("authorizationId","action","actorUserId","solicitudId","assessmentId","documentHash") VALUES($1,'AUTHORIZED',1,7908,$2,'hash')`,[id,oldId]);
   if(variant==='empty'){
    await pg.exec(ddl);
    const definitions=(await pg.query(`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname IN ('PaidCreditCaseAuthorization_solicitudId_check','PaidCreditCaseAuthorization_assessmentId_check','PaidCreditCaseAuthorizationAudit_solicitudId_check','PaidCreditCaseAuthorizationAudit_assessmentId_check')`)).rows.map(r=>r.definition);
    assert.equal(definitions.length,4);assert.equal(definitions.filter(d=>d.includes('7909')).length,2);assert.equal(definitions.filter(d=>d.includes(root)).length,2);
   }else{
    await assert.rejects(pg.exec(ddl),/not empty|unexpected constraints/);await pg.exec('ROLLBACK');
    const definition=(await pg.query(`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname='PaidCreditCaseAuthorization_solicitudId_check'`)).rows[0].definition;
    assert.match(definition,/7908/);
    assert.equal((await pg.query(`SELECT COUNT(*)::int AS n FROM "${variant==='grant'?'PaidCreditCaseAuthorization':'PaidCreditCaseAuthorizationAudit'}"`)).rows[0].n,1);
   }
  }finally{await pg.close();}
 }
});
