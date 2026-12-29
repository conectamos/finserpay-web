import "server-only";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Prisma } from "@/app/generated/prisma/client";
import prisma from "@/lib/prisma";
import { assertDocumentNotBlacklisted } from "@/lib/document-blacklist";
import { hasCurrentCreditOriginationTerms } from "@/lib/credit-current-origination-terms";
import { getDataCreditoPublicConfig } from "./config";
import { DATACREDITO_MAX_SCORE, parseDataCreditoPolicyBands, parseDataCreditoPolicyFinancialSettings, resolveDataCreditoOfferFinancingTerms, resolveDataCreditoPolicyBand, type DataCreditoOffer } from "./policy";
import { buildDataCreditoIdentityHashes, ensureDataCreditoSchema, hmacDataCreditoValue, readDataCreditoIdentitySource, type DataCreditoAssessmentMatchInput, type DataCreditoAssessmentRow } from "./storage";
import type { CreditRiskExceptionRow } from "./risk-exception";
import { isPaidCreditCaseScope, PAID_CREDIT_CASE_ASSESSMENT_ID, PAID_CREDIT_CASE_MAX_FINANCED_AMOUNT, PAID_CREDIT_CASE_SOLICITUD_ID } from "./paid-credit-case-scope";

export { activePaidCreditCaseSql } from "./paid-credit-case-display-sql";
const ROOT_ID="27d9c5c1-ed96-40c5-8a3c-bd409159c990";
const RULE="TOTAL_DELINQUENCY_THRESHOLD";
type Database=Pick<Prisma.TransactionClient,"$queryRawUnsafe"|"$executeRawUnsafe">;
type Match=DataCreditoAssessmentMatchInput&{solicitudId:number};
type CaseRow=CreditRiskExceptionRow&{rootAssessmentId:string;paidCreditId:number;maxFinancedAmount:number;sourceDecisionRule:string};
type SourceRow=DataCreditoAssessmentRow&{draftState:string;closedReason:string|null;currentStep:number;draftExpiresAt:Date;rootExpiresAt:Date;rootRetainedUntil:Date;draftPayload:Record<string,unknown>;authorizationId:string|null;policy:Record<string,unknown>;hasSigning:boolean;hasVeriff:boolean};
export type PaidCreditCasePreview={
  solicitudId:number;assessmentId:string;documentLast4:string;platform:"ANDROID";decisionRule:typeof RULE;
  expiresAt:string;offer:DataCreditoOffer;alreadyAuthorized:boolean;
};
export class PaidCreditCaseAuthorizationError extends Error {
  constructor(readonly code:string){super(code);this.name="CreditRiskExceptionError";}
}
function fail(code:string):never{throw new PaidCreditCaseAuthorizationError(code);}
const uuid=(value:unknown)=>typeof value==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
function documentValue(value:unknown){if(typeof value!=="string"||!/^\d{3,13}$/.test(value))fail("RISK_EXCEPTION_DOCUMENT_INVALID");return value;}
const date=(value:Date|string)=>value instanceof Date?value:new Date(value);
function normalize(row:CaseRow):CaseRow{return {...row,historyCode:null,errorCode:null,expiresAt:date(row.expiresAt),createdAt:date(row.createdAt),updatedAt:date(row.updatedAt),revokedAt:row.revokedAt?date(row.revokedAt):null,claimedAt:row.claimedAt?date(row.claimedAt):null,claimExpiresAt:row.claimExpiresAt?date(row.claimExpiresAt):null,consumedAt:row.consumedAt?date(row.consumedAt):null};}
async function requireCentral(db:Database,actor:number,lock=false){
  if(!Number.isSafeInteger(actor)||actor<1)fail("RISK_EXCEPTION_CENTRAL_ADMIN_REQUIRED");
  const rows=await db.$queryRawUnsafe<Array<{id:number}>>(`SELECT u."id" FROM "Usuario" u JOIN "Rol" r ON r."id"=u."rolId" JOIN "Sede" s ON s."id"=u."sedeId" JOIN "Aliado" a ON a."id"=s."aliadoId"
    WHERE u."id"=$1 AND u."activo"=TRUE AND s."activa"=TRUE AND a."activo"=TRUE AND UPPER(r."nombre")='ADMIN' AND UPPER(a."codigo")='FINSERPAY' ${lock?"FOR SHARE OF u,s,a":""}`,actor);
  if(!rows[0])fail("RISK_EXCEPTION_CENTRAL_ADMIN_REQUIRED");
}
async function lock(db:Database,hash:string,environment:string,draft=false){
  if(draft)await db.$executeRawUnsafe("SELECT pg_advisory_xact_lock(177,$1::integer)",PAID_CREDIT_CASE_SOLICITUD_ID);
  await db.$executeRawUnsafe("SELECT pg_advisory_xact_lock(hashtextextended($1::text,0::bigint))",`datacredito-document:${environment}:${hash}`);
}
async function source(db:Database,document:string,lockRows=false){
  const environment=getDataCreditoPublicConfig().environment;
  const rows=await db.$queryRawUnsafe<SourceRow[]>(`SELECT a.*,d."estado" AS "draftState",d."closedReason",d."currentStep",d."payload" AS "draftPayload",d."creditRiskExceptionId"::text AS "authorizationId",
    COALESCE(d."expiresAt",d."createdAt"+INTERVAL '15 days') AS "draftExpiresAt",root."expiresAt" AS "rootExpiresAt",root."retainedUntil" AS "rootRetainedUntil",revision."policy",
    EXISTS(SELECT 1 FROM "FirmaSeguroProcess" f WHERE f."draftId"=d."id") AS "hasSigning",
    EXISTS(SELECT 1 FROM "VeriffIdentityValidation" v WHERE v."draftId"=d."id") AS "hasVeriff"
    FROM "CreditoBorrador" d JOIN "Sede" s ON s."id"=d."sedeId"
    JOIN "DataCreditoAssessment" a ON a."id"=d."dataCreditoAssessmentId"
    JOIN "DataCreditoAssessment" root ON root."id"=COALESCE(a."reusedFromAssessmentId",a."id")
    JOIN "DataCreditoPolicyRevision" revision ON revision."id"=a."policyRevisionId" AND revision."version"=a."policyVersion"
    WHERE d."id"=$1 AND a."id"=$2::uuid AND root."id"=$3::uuid
      AND REGEXP_REPLACE(COALESCE(d."clienteDocumento",''),'[^0-9]','','g')=$4 AND a."documentHash"=$5 AND a."providerEnvironment"=$6
      AND d."creditoId" IS NULL AND d."currentStep"=1 AND NULLIF(d."imei",'') IS NULL
      AND NULLIF(d."payload"->>'imei','') IS NULL AND NULLIF(d."payload"->>'deviceUid','') IS NULL
      AND ((d."estado"='CERRADO' AND d."closedReason"='RECHAZADA' AND d."creditRiskExceptionId" IS NULL)
        OR (d."estado"='ABIERTO' AND d."closedReason" IS NULL AND d."creditRiskExceptionId" IS NOT NULL))
      AND d."usuarioId"=a."userId" AND d."vendedorId" IS NOT DISTINCT FROM a."sellerId" AND d."sedeId"=a."sedeId" AND s."aliadoId" IS NOT DISTINCT FROM a."aliadoId"
      AND UPPER(COALESCE(NULLIF(d."plataforma",''),d."payload"->>'plataformaDispositivo'))='ANDROID' AND a."platform"='ANDROID'
      AND (NULLIF(d."payload"->>'dataCreditoAssessmentId','') IS NULL OR d."payload"->>'dataCreditoAssessmentId'=a."id"::text)
      AND a."status"='RECHAZADO' AND a."decision"='RECHAZADO' AND a."score" BETWEEN 0 AND ${DATACREDITO_MAX_SCORE}
      AND a."providerStatus"='ACCEPTED' AND a."transactionCode"='01' AND a."errorCode" IS NULL
      AND a."offer"->>'decisionRule'='TOTAL_DELINQUENCY_THRESHOLD'
      AND a."consumedAt" IS NULL AND a."creditId" IS NULL AND a."claimTokenHash" IS NULL
      AND root."documentHash"=a."documentHash" AND root."surnameHash"=a."surnameHash" AND root."providerEnvironment"=a."providerEnvironment" AND root."platform"=a."platform"
      AND root."status"='RECHAZADO' AND root."decision"='RECHAZADO' AND root."score"=a."score"
      AND root."providerStatus"='ACCEPTED' AND root."transactionCode"='01' AND root."errorCode" IS NULL
      AND root."reusedFromAssessmentId" IS NULL AND root."consumedAt" IS NULL AND root."creditId" IS NULL AND root."claimTokenHash" IS NULL
      AND a."expiresAt">clock_timestamp() AND a."retainedUntil">clock_timestamp() AND root."expiresAt">clock_timestamp() AND root."retainedUntil">clock_timestamp()
      AND COALESCE(d."expiresAt",d."createdAt"+INTERVAL '15 days')>clock_timestamp()
    ${lockRows?"FOR UPDATE OF d,a,root":""}`,PAID_CREDIT_CASE_SOLICITUD_ID,PAID_CREDIT_CASE_ASSESSMENT_ID,ROOT_ID,document,hmacDataCreditoValue("document",document),environment);
  return rows[0]||null;
}
function sourceOffer(row:SourceRow):DataCreditoOffer{
  const offer=row.offer;
  try{
    const bands=parseDataCreditoPolicyBands(row.policy.bands,{requireFinancingTerms:true,allowLegacyCoverage:true});
    const band=resolveDataCreditoPolicyBand({version:row.policyVersion,bands},row.platform,row.score);
    if(!offer||!band||band.decision!=="APROBADO"||offer.decisionRule!==RULE||offer.policyVersion!==row.policyVersion||
      !parseDataCreditoPolicyFinancialSettings(offer.financialSettings)||!hasCurrentCreditOriginationTerms(offer.financialSettings)||
      !resolveDataCreditoOfferFinancingTerms(row.platform,offer)||!Number.isSafeInteger(offer.maxFinancedAmount)||offer.maxFinancedAmount<1||offer.maxFinancedAmount>100_000_000||
      offer.initialPaymentPercentage!==band.initialPaymentPercentage||offer.suretyPercentage!==band.suretyPercentage||offer.maxFinancedAmount!==band.maxFinancedAmount||
      offer.installmentCount!==resolveDataCreditoOfferFinancingTerms(row.platform,band)?.installmentCount||offer.maxInstallmentAmount!==resolveDataCreditoOfferFinancingTerms(row.platform,band)?.maxInstallmentAmount||
      offer.initialPaymentPercentage<0||offer.initialPaymentPercentage>100||offer.suretyPercentage<0||offer.suretyPercentage>100)fail("RISK_EXCEPTION_INVALID_TERMS");
    return {...offer,maxFinancedAmount:Math.min(offer.maxFinancedAmount,PAID_CREDIT_CASE_MAX_FINANCED_AMOUNT)};
  }catch(error){if(error instanceof PaidCreditCaseAuthorizationError)throw error;fail("RISK_EXCEPTION_INVALID_TERMS");}
}
async function paymentState(db:Database,document:string,lockRows=false,excludeCreditId:number|null=null){
  const credits=await db.$queryRawUnsafe<Array<{id:number}>>(`SELECT c."id" FROM "Credito" c WHERE REGEXP_REPLACE(COALESCE(c."clienteDocumento",''),'[^0-9]','','g')=$1 AND c."estado"<>'ANULADO' AND ($2::integer IS NULL OR c."id"<>$2) ORDER BY c."id" ${lockRows?"FOR SHARE OF c":""}`,document,excludeCreditId);
  if(!credits.length)return {paidCreditId:null as number|null,outstanding:false};
  const ids=credits.map(c=>c.id);
  if(lockRows)await db.$queryRawUnsafe(`SELECT p."id" FROM "CreditoAbono" p WHERE p."creditoId"=ANY($1::integer[]) AND p."estado"<>'ANULADO' ORDER BY p."id" FOR SHARE OF p`,ids);
  const rows=await db.$queryRawUnsafe<Array<{id:number;total:number;paid:number}>>(`SELECT c."id",c."montoCredito"::float8 AS total,COALESCE(SUM(p."valor") FILTER(WHERE p."estado"<>'ANULADO'),0)::float8 AS paid FROM "Credito" c LEFT JOIN "CreditoAbono" p ON p."creditoId"=c."id" WHERE c."id"=ANY($1::integer[]) GROUP BY c."id",c."montoCredito" ORDER BY c."id" DESC`,ids);
  if(rows.some(r=>!Number.isFinite(Number(r.total))||!Number.isFinite(Number(r.paid))||Number(r.total)<0))fail("RISK_EXCEPTION_PAYMENT_STATE_UNAVAILABLE");
  return {paidCreditId:rows.find(r=>Number(r.total)>0&&Number(r.paid)>=Number(r.total))?.id??null,outstanding:rows.some(r=>Number(r.total)>Math.max(0,Number(r.paid)))};
}
async function competition(db:Database,row:Pick<CaseRow,"documentHash"|"providerEnvironment"|"id">){
  const rows=await db.$queryRawUnsafe<Array<{blocked:boolean}>>(`SELECT (
    EXISTS(SELECT 1 FROM "DataCreditoAssessment" a WHERE a."documentHash"=$1 AND a."providerEnvironment"=$2 AND a."id" NOT IN ($4::uuid,$5::uuid)
      AND NOT (a."id"='2881164d-e84c-4811-9db0-08c89113cd1a'::uuid AND a."reusedFromAssessmentId"=$5::uuid
        AND a."status"='RECHAZADO' AND a."decision"='RECHAZADO' AND a."providerStatus"='ACCEPTED' AND a."transactionCode"='01' AND a."errorCode" IS NULL AND a."offer"->>'decisionRule'='TOTAL_DELINQUENCY_THRESHOLD'
        AND a."consumedAt" IS NULL AND a."creditId" IS NULL AND a."claimTokenHash" IS NULL
        AND EXISTS(SELECT 1 FROM "DataCreditoAssessment" original WHERE original."id"=$5::uuid
          AND original."documentHash"=a."documentHash" AND original."surnameHash"=a."surnameHash" AND original."platform"=a."platform" AND original."providerEnvironment"=a."providerEnvironment" AND original."score"=a."score")
        AND EXISTS(SELECT 1 FROM "CreditoBorrador" withdrawn JOIN "Sede" withdrawn_site ON withdrawn_site."id"=withdrawn."sedeId" JOIN "CreditoBorrador" current_draft ON current_draft."id"=$6
          WHERE withdrawn."id"=7908 AND withdrawn."estado"='CERRADO' AND withdrawn."closedReason"='DESISTIDA' AND withdrawn."creditoId" IS NULL
            AND withdrawn."dataCreditoAssessmentId"=a."id" AND withdrawn."usuarioId"=a."userId" AND withdrawn."vendedorId" IS NOT DISTINCT FROM a."sellerId" AND withdrawn."sedeId"=a."sedeId" AND withdrawn_site."aliadoId" IS NOT DISTINCT FROM a."aliadoId"
            AND REGEXP_REPLACE(COALESCE(withdrawn."clienteDocumento",''),'[^0-9]','','g')=REGEXP_REPLACE(COALESCE(current_draft."clienteDocumento",''),'[^0-9]','','g'))
        AND NOT EXISTS(SELECT 1 FROM "CreditoBorrador" other_draft WHERE other_draft."id"<>7908 AND other_draft."dataCreditoAssessmentId"=a."id" AND other_draft."creditoId" IS NULL
          AND COALESCE(other_draft."expiresAt",other_draft."createdAt"+INTERVAL '15 days')>clock_timestamp()
          AND (other_draft."estado"='ABIERTO' OR (other_draft."estado"='CERRADO' AND other_draft."closedReason"='RECHAZADA'))))
      AND ((a."id"='2881164d-e84c-4811-9db0-08c89113cd1a'::uuid AND (a."consumedAt" IS NOT NULL OR a."creditId" IS NOT NULL OR a."claimTokenHash" IS NOT NULL))
        OR (a."status" IN ('PENDING','APROBADO','RECHAZADO') AND a."consumedAt" IS NULL AND a."expiresAt">clock_timestamp())
        OR (a."claimTokenHash" IS NOT NULL AND a."claimExpiresAt">clock_timestamp())
        OR (a."consumedAt" IS NOT NULL AND NOT EXISTS(SELECT 1 FROM "Credito" c WHERE c."id"=a."creditId" AND (c."estado"='ANULADO' OR c."montoCredito"<=GREATEST(0,COALESCE((SELECT SUM(p."valor") FROM "CreditoAbono" p WHERE p."creditoId"=c."id" AND p."estado"<>'ANULADO'),0)))))))
    OR EXISTS(SELECT 1 FROM "CreditRiskException" e WHERE e."documentHash"=$1 AND e."providerEnvironment"=$2 AND e."revokedAt" IS NULL AND
      ((e."consumedAt" IS NULL AND e."expiresAt">clock_timestamp()) OR (e."claimTokenHash" IS NOT NULL AND e."claimExpiresAt">clock_timestamp()) OR e."consumedAt" IS NOT NULL))
    OR EXISTS(SELECT 1 FROM "PaidCreditCaseAuthorization" e WHERE e."documentHash"=$1 AND e."providerEnvironment"=$2 AND e."id"<>$3::uuid AND e."revokedAt" IS NULL AND (e."expiresAt">clock_timestamp() OR e."consumedAt" IS NOT NULL))
    OR EXISTS(SELECT 1 FROM "ManualSaleAuthorization" e WHERE e."documentHash"=$1 AND e."providerEnvironment"=$2 AND (
      (e."consumedAt" IS NULL AND e."revokedAt" IS NULL AND e."expiresAt">clock_timestamp())
      OR (e."claimTokenHash" IS NOT NULL AND e."claimExpiresAt">clock_timestamp())
      OR (e."consumedAt" IS NOT NULL AND NOT EXISTS(SELECT 1 FROM "Credito" c WHERE c."id"=e."creditId" AND
        (c."estado"='ANULADO' OR c."montoCredito"<=GREATEST(0,COALESCE((SELECT SUM(p."valor") FROM "CreditoAbono" p WHERE p."creditoId"=c."id" AND p."estado"<>'ANULADO'),0)))))))
    OR EXISTS(SELECT 1 FROM "CreditoBorrador" d WHERE d."id"<>$6 AND d."estado"='ABIERTO' AND d."creditoId" IS NULL AND COALESCE(d."expiresAt",d."createdAt"+INTERVAL '15 days')>clock_timestamp()
      AND EXISTS(SELECT 1 FROM "DataCreditoAssessment" a WHERE a."id"=d."dataCreditoAssessmentId" AND a."documentHash"=$1 AND a."providerEnvironment"=$2))
    ) AS blocked`,row.documentHash,row.providerEnvironment,row.id,PAID_CREDIT_CASE_ASSESSMENT_ID,ROOT_ID,PAID_CREDIT_CASE_SOLICITUD_ID);
  return rows[0]?.blocked!==false;
}
async function audit(db:Database,row:CaseRow,action:string,actor:number|null=null){await db.$executeRawUnsafe('INSERT INTO "PaidCreditCaseAuthorizationAudit" ("authorizationId","action","actorUserId","solicitudId","assessmentId","documentHash") VALUES($1::uuid,$2,$3,$4,$5::uuid,$6)',row.id,action,actor,row.solicitudId,row.assessmentId,row.documentHash);}
async function verifiedSource(row:SourceRow,document:string){
  const identity=await readDataCreditoIdentitySource(row);
  if(!identity||identity.documentNumber!==document)fail("RISK_EXCEPTION_PROVIDER_SOURCE_MISMATCH");
  const hashes=buildDataCreditoIdentityHashes({documentNumber:document,firstSurname:identity.firstSurname});
  if(hashes.documentHash!==row.documentHash||hashes.surnameHash!==row.surnameHash)fail("RISK_EXCEPTION_PROVIDER_SOURCE_MISMATCH");
}
export async function previewPaidCreditRiskException(value:unknown,actorUserId:number):Promise<PaidCreditCasePreview|null>{
  const document=documentValue(value);
  await ensureDataCreditoSchema();await requireCentral(prisma,actorUserId);
  await assertDocumentNotBlacklisted(document);
  const row=await source(prisma,document);if(!row)return null;
  await verifiedSource(row,document);
  const baseOffer=sourceOffer(row);
  const payment=await paymentState(prisma,document);
  if(row.hasSigning||row.hasVeriff||payment.outstanding||!payment.paidCreditId)return null;
  const existing=await prisma.$queryRawUnsafe<CaseRow[]>('SELECT * FROM "PaidCreditCaseAuthorization" WHERE "solicitudId"=$1',PAID_CREDIT_CASE_SOLICITUD_ID);
  let grant:CaseRow|null=null;
  if(existing[0]){
    grant=await getActivePaidCreditCaseAuthorization({solicitudId:PAID_CREDIT_CASE_SOLICITUD_ID,assessmentId:row.id,documentNumber:document,platform:row.platform,providerEnvironment:row.providerEnvironment,userId:row.userId,sellerId:row.sellerId,sedeId:row.sedeId,aliadoId:row.aliadoId});
    if(!grant)return null;
  }
  if(await competition(prisma,{documentHash:row.documentHash,providerEnvironment:row.providerEnvironment,id:grant?.id||"00000000-0000-4000-8000-000000000000"}))return null;
  const expiresAt=grant?.expiresAt||new Date(Math.min(date(row.expiresAt).getTime(),date(row.retainedUntil).getTime(),date(row.draftExpiresAt).getTime(),date(row.rootExpiresAt).getTime(),date(row.rootRetainedUntil).getTime()));
  return {solicitudId:PAID_CREDIT_CASE_SOLICITUD_ID,assessmentId:row.id,documentLast4:document.slice(-4),platform:"ANDROID",decisionRule:RULE,expiresAt:expiresAt.toISOString(),offer:grant?.offer||baseOffer,alreadyAuthorized:Boolean(grant)};
}
export async function createPaidCreditRiskException(input:{documentNumber:unknown;solicitudId:unknown;assessmentId:unknown;maxFinancedAmount:unknown;reason:unknown;riskAcknowledged:unknown;mutationId:unknown;actorUserId:number}){
  const document=documentValue(input.documentNumber);
  if(!isPaidCreditCaseScope(input)||!uuid(input.mutationId)||input.riskAcknowledged!==true)fail("RISK_EXCEPTION_CASE_NOT_AUTHORIZED");
  if(!Number.isSafeInteger(input.maxFinancedAmount)||Number(input.maxFinancedAmount)<1||Number(input.maxFinancedAmount)>PAID_CREDIT_CASE_MAX_FINANCED_AMOUNT)fail("RISK_EXCEPTION_INVALID_AMOUNT");
  const reason=typeof input.reason==="string"?input.reason.normalize("NFC").replace(/[\u0000-\u001f\u007f]/g," ").replace(/\s+/g," ").trim():"";
  if(reason.length<10||reason.length>500)fail("RISK_EXCEPTION_REASON_REQUIRED");
  await ensureDataCreditoSchema();
  const preliminary={documentHash:hmacDataCreditoValue("document",document),providerEnvironment:getDataCreditoPublicConfig().environment};
  const requestHash=createHash("sha256").update(JSON.stringify([input.solicitudId,input.assessmentId,preliminary.documentHash,Number(input.maxFinancedAmount),input.actorUserId,reason,true])).digest("hex");
  return prisma.$transaction(async tx=>{
    await assertDocumentNotBlacklisted(document,tx);
    await lock(tx,preliminary.documentHash,preliminary.providerEnvironment,true);await requireCentral(tx,input.actorUserId,true);
    const replay=await tx.$queryRawUnsafe<CaseRow[]>('SELECT * FROM "PaidCreditCaseAuthorization" WHERE "mutationId"=$1::uuid FOR UPDATE',input.mutationId);
    if(replay[0]){if(replay[0].requestHash!==requestHash)fail("RISK_EXCEPTION_MUTATION_CONFLICT");return {exception:normalize(replay[0]),idempotent:true};}
    const row=await source(tx,document,true);if(!row||row.authorizationId||row.hasSigning||row.hasVeriff)fail("RISK_EXCEPTION_DRAFT_NOT_ELIGIBLE");
    if(row.documentHash!==preliminary.documentHash)fail("RISK_EXCEPTION_PROVIDER_SOURCE_MISMATCH");
    await verifiedSource(row,document);
    const offer=sourceOffer(row);if(Number(input.maxFinancedAmount)>offer.maxFinancedAmount)fail("RISK_EXCEPTION_INVALID_AMOUNT");
    offer.maxFinancedAmount=Number(input.maxFinancedAmount);
    const payments=await paymentState(tx,document,true);if(payments.outstanding||!payments.paidCreditId)fail("RISK_EXCEPTION_PAID_CREDIT_REQUIRED");
    const id=randomUUID();if(await competition(tx,{id,documentHash:row.documentHash,providerEnvironment:row.providerEnvironment}))fail("RISK_EXCEPTION_DOCUMENT_IN_USE");
    const expiresAt=new Date(Math.min(date(row.expiresAt).getTime(),date(row.retainedUntil).getTime(),date(row.draftExpiresAt).getTime(),date(row.rootExpiresAt).getTime(),date(row.rootRetainedUntil).getTime()));
    if(!Number.isFinite(expiresAt.getTime())||expiresAt<=new Date())fail("RISK_EXCEPTION_EXPIRED");
    const inserted=await tx.$queryRawUnsafe<CaseRow[]>(`INSERT INTO "PaidCreditCaseAuthorization" ("id","mutationId","requestHash","solicitudId","assessmentId","rootAssessmentId","documentHash","surnameHash","platform","providerEnvironment","userId","sellerId","sedeId","aliadoId","actorUserId","reason","riskAcknowledged","paidCreditId","maxFinancedAmount","policyVersion","policyRevisionId","offer","sourceDecisionRule","providerStatus","transactionCode","expiresAt")
      VALUES($1::uuid,$2::uuid,$3,$4,$5::uuid,$6::uuid,$7,$8,'ANDROID',$9,$10,$11,$12,$13,$14,$15,TRUE,$16,$17,$18,$19::uuid,$20::jsonb,'TOTAL_DELINQUENCY_THRESHOLD','ACCEPTED','01',$21) RETURNING *`,id,input.mutationId,requestHash,PAID_CREDIT_CASE_SOLICITUD_ID,row.id,ROOT_ID,row.documentHash,row.surnameHash,row.providerEnvironment,row.userId,row.sellerId,row.sedeId,row.aliadoId,input.actorUserId,reason,payments.paidCreditId,offer.maxFinancedAmount,row.policyVersion,row.policyRevisionId,JSON.stringify(offer),expiresAt);
    const grant=normalize(inserted[0]);
    const opened=await tx.$queryRawUnsafe<Array<{id:number}>>(`UPDATE "CreditoBorrador" SET "estado"='ABIERTO',"closedReason"=NULL,"closedAt"=NULL,"creditRiskExceptionId"=$2::uuid,
      "payload"=COALESCE("payload",'{}'::jsonb)||jsonb_build_object('creditRiskExceptionId',$2::text,'creditAuthorizationSource','INTERNAL_EXCEPTION','dataCreditoAssessmentId',$3::text,'dataCreditoStatus','RECHAZADO'),"updatedAt"=clock_timestamp()
      WHERE "id"=$1 AND "estado"='CERRADO' AND "closedReason"='RECHAZADA' AND "creditoId" IS NULL AND "creditRiskExceptionId" IS NULL AND "dataCreditoAssessmentId"=$3::uuid RETURNING "id"`,PAID_CREDIT_CASE_SOLICITUD_ID,id,row.id);
    if(opened.length!==1)fail("RISK_EXCEPTION_DRAFT_NOT_ELIGIBLE");
    await audit(tx,grant,"AUTHORIZED",input.actorUserId);return {exception:grant,idempotent:false};
  },{maxWait:5000,timeout:30000});
}
export async function getActivePaidCreditCaseAuthorization(input:Omit<Match,"firstSurname">&{firstSurname?:string},db:Database=prisma):Promise<CaseRow|null>{
  if(!isPaidCreditCaseScope(input)||!/^\d{3,13}$/.test(input.documentNumber))return null;
  const { activePaidCreditCaseSql }=await import("./paid-credit-case-display-sql");
  const surname=input.firstSurname===undefined?null:buildDataCreditoIdentityHashes({documentNumber:input.documentNumber,firstSurname:input.firstSurname}).surnameHash;
  const rows=await db.$queryRawUnsafe<CaseRow[]>(`SELECT authority.* FROM "CreditoBorrador" d JOIN "Sede" s ON s."id"=d."sedeId" JOIN "DataCreditoAssessment" dc ON dc."id"=d."dataCreditoAssessmentId" JOIN "PaidCreditCaseAuthorization" authority ON authority."id"=d."creditRiskExceptionId"
    WHERE d."id"=$1 AND dc."id"=$2::uuid AND authority."documentHash"=$3 AND ($4::text IS NULL OR authority."surnameHash"=$4)
      AND REGEXP_REPLACE(COALESCE(d."clienteDocumento",''),'[^0-9]','','g')=$5 AND authority."platform"=$6 AND authority."providerEnvironment"=$7 AND authority."userId"=$8
      AND authority."sellerId" IS NOT DISTINCT FROM $9::integer AND authority."sedeId"=$10 AND authority."aliadoId" IS NOT DISTINCT FROM $11::integer
      AND ${activePaidCreditCaseSql({draft:"d",assessment:"dc",allyId:'s."aliadoId"'})} LIMIT 1`,input.solicitudId,input.assessmentId,hmacDataCreditoValue("document",input.documentNumber),surname,input.documentNumber,input.platform,input.providerEnvironment,input.userId,input.sellerId,input.sedeId,input.aliadoId);
  return rows[0]?normalize(rows[0]):null;
}
export async function claimPaidCreditCaseAuthorization(input:Match&{exceptionId:string;actorUserId?:number}){
  if(!isPaidCreditCaseScope(input)||!uuid(input.exceptionId))return null;
  return prisma.$transaction(async tx=>{
    await assertDocumentNotBlacklisted(input.documentNumber,tx);
    await lock(tx,hmacDataCreditoValue("document",input.documentNumber),input.providerEnvironment);
    const row=await getActivePaidCreditCaseAuthorization(input,tx);if(!row||row.id!==input.exceptionId||await competition(tx,row))return null;
    const payments=await paymentState(tx,input.documentNumber,true);if(payments.outstanding||!payments.paidCreditId)return null;
    const token=randomBytes(32).toString("base64url");
    const claimed=await tx.$queryRawUnsafe<CaseRow[]>(`UPDATE "PaidCreditCaseAuthorization" SET "claimedAt"=clock_timestamp(),"claimTokenHash"=$2,"claimExpiresAt"=LEAST("expiresAt",clock_timestamp()+INTERVAL '5 minutes'),"updatedAt"=clock_timestamp()
      WHERE "id"=$1::uuid AND "consumedAt" IS NULL AND "revokedAt" IS NULL AND "expiresAt">clock_timestamp() AND ("claimTokenHash" IS NULL OR "claimExpiresAt"<=clock_timestamp()) RETURNING *`,row.id,hmacDataCreditoValue("paid-credit-case-claim",token));
    if(!claimed[0])return null;const grant=normalize(claimed[0]);await audit(tx,grant,"CLAIMED",input.actorUserId??null);return {exception:grant,claimToken:token};
  });
}
export async function consumePaidCreditCaseAuthorization(input:Match&{exceptionId:string;claimToken:string;creditId:number;actorUserId?:number},tx:Prisma.TransactionClient){
  if(!isPaidCreditCaseScope(input)||!uuid(input.exceptionId)||!input.claimToken||!Number.isSafeInteger(input.creditId)||input.creditId<1)return false;
  await assertDocumentNotBlacklisted(input.documentNumber,tx);
  await lock(tx,hmacDataCreditoValue("document",input.documentNumber),input.providerEnvironment);
  const row=await getActivePaidCreditCaseAuthorization(input,tx);if(!row||row.id!==input.exceptionId||await competition(tx,row))return false;
  const credits=await tx.$queryRawUnsafe<Array<{id:number}>>(`SELECT c."id" FROM "Credito" c WHERE c."id"=$1 AND REGEXP_REPLACE(COALESCE(c."clienteDocumento",''),'[^0-9]','','g')=$2 AND c."usuarioId"=$3 AND c."sedeId"=$4 AND c."vendedorId" IS NOT DISTINCT FROM $5::integer AND c."estado"<>'ANULADO'
    AND c."createdAt">=$6 AND c."saldoBaseFinanciado">0 AND c."saldoBaseFinanciado"<=$7 LIMIT 1 FOR SHARE OF c`,input.creditId,input.documentNumber,input.userId,input.sedeId,input.sellerId,row.createdAt,row.maxFinancedAmount);
  if(!credits[0])return false;
  const payments=await paymentState(tx,input.documentNumber,true,input.creditId);if(payments.outstanding||!payments.paidCreditId)return false;
  const consumed=await tx.$queryRawUnsafe<CaseRow[]>(`UPDATE "PaidCreditCaseAuthorization" SET "consumedAt"=clock_timestamp(),"creditId"=$3,"claimTokenHash"=NULL,"claimExpiresAt"=NULL,"updatedAt"=clock_timestamp()
    WHERE "id"=$1::uuid AND "claimTokenHash"=$2 AND "claimExpiresAt">clock_timestamp() AND "consumedAt" IS NULL AND "revokedAt" IS NULL AND "expiresAt">clock_timestamp() RETURNING *`,row.id,hmacDataCreditoValue("paid-credit-case-claim",input.claimToken),input.creditId);
  if(!consumed[0])return false;await audit(tx,normalize(consumed[0]),"CONSUMED",input.actorUserId??null);return true;
}
export async function releasePaidCreditCaseAuthorization(input:Match&{exceptionId:string;claimToken:string;actorUserId?:number}){
  if(!isPaidCreditCaseScope(input)||!uuid(input.exceptionId)||!input.claimToken)return;
  await prisma.$transaction(async tx=>{
    await lock(tx,hmacDataCreditoValue("document",input.documentNumber),input.providerEnvironment);
    const rows=await tx.$queryRawUnsafe<CaseRow[]>(`UPDATE "PaidCreditCaseAuthorization" SET "claimTokenHash"=NULL,"claimExpiresAt"=NULL,"updatedAt"=clock_timestamp()
      WHERE "id"=$1::uuid AND "claimTokenHash"=$2 AND "solicitudId"=$3 AND "assessmentId"=$4::uuid AND "documentHash"=$5 AND "platform"=$6 AND "providerEnvironment"=$7 AND "userId"=$8 AND "sellerId" IS NOT DISTINCT FROM $9::integer AND "sedeId"=$10 AND "aliadoId" IS NOT DISTINCT FROM $11::integer AND "consumedAt" IS NULL RETURNING *`,input.exceptionId,hmacDataCreditoValue("paid-credit-case-claim",input.claimToken),input.solicitudId,input.assessmentId,hmacDataCreditoValue("document",input.documentNumber),input.platform,input.providerEnvironment,input.userId,input.sellerId,input.sedeId,input.aliadoId);
    if(rows[0])await audit(tx,normalize(rows[0]),"RELEASED",input.actorUserId??null);
  });
}
