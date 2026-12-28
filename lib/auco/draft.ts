import "server-only";

import { isFinserPayCentralAlly } from "@/lib/aliados";
import { getSessionUser } from "@/lib/auth";
import { readCreditImeiConfirmation } from "@/lib/credit-imei-confirmation";
import { assertDocumentNotBlacklisted } from "@/lib/document-blacklist";
import { buildDraftCredit, type DraftRow } from "@/lib/firmaseguro-draft-credit-builder";
import prisma from "@/lib/prisma";
import { isAdminRole, isSellerRole } from "@/lib/roles";
import { getSellerSessionUser } from "@/lib/seller-auth";
import { canActAsAllySalesAdmin, canOperateSolicitud, isDirectSalesProfile } from "@/lib/solicitud-operation-access";
import { aucoSigner, buildAucoFolio, type AucoDraft } from "./folio";
import { createFinancingTermsSeal, readFinancingTermsSeal } from "@/lib/credit-amortization-contract";
import { createCreditAuthorizationChecklist } from "@/lib/credit-authorizations";
import { fingerprint, type Receipt } from "./record";
import type { Prepared } from "./flow";

type AuthorizedDraft = DraftRow & AucoDraft & {imei:string|null};
export async function readActor() {
  const user = await getSessionUser();
  if (!user) throw Error("AUCO_AUTH_REQUIRED");
  const admin = isAdminRole(user.rolNombre);
  const central = admin && isFinserPayCentralAlly(user.aliadoAccesoCodigo);
  const seller = admin ? null : await getSellerSessionUser(user);
  if (!admin && !seller && user.activo === true && user.sedeAccesoActiva === true && user.aliadoAccesoActivo === true &&
      user.rolNombre.trim() && isSellerRole(user.rolNombre))
    throw Error("AUCO_SELLER_SESSION_REQUIRED");
  if (!admin && !isDirectSalesProfile(seller?.tipoPerfil)) throw Error("AUCO_FORBIDDEN");
  return {
    central, admin: canActAsAllySalesAdmin(user), userId: user.id,
    seller, viewerAllyId: user.aliadoId,
  };
}


export async function authorizeAdvisor(id:number, allowRejected = false): Promise<number | null> {
  const actor=await readActor();
  const [owner]=await prisma.$queryRaw<{usuarioId:number;vendedorId:number|null;aliadoId:number;estado:string}[]>`
    SELECT d."usuarioId", d."vendedorId", s."aliadoId", d."estado" FROM "CreditoBorrador" d
    JOIN "Sede" s ON d."sedeId"=s."id" JOIN "Aliado" a ON a."id"=s."aliadoId"
    WHERE d."id"=${id} AND s."activa" AND a."activo" AND d."creditoId" IS NULL
    AND (d."estado"='ABIERTO' OR (${allowRejected === true} AND d."estado"='CERRADO'
      AND d."closedReason"='RECHAZADA' AND d."closedAt" IS NOT NULL AND d."currentStep"=4))
    AND COALESCE(d."expiresAt",d."createdAt"+interval '15 days')>now()`;
  if(!owner||!canOperateSolicitud({...actor,owner})) throw Error("AUCO_FORBIDDEN");
  // A closed draft grants no actor for mutations. The read handler still has
  // to verify the rejection on the sealed AUCO receipt.
  return owner.estado === "CERRADO" ? null : actor.userId;
}

export async function prepare(id:number, previous?:Receipt):Promise<Prepared> {
  const [row] = await prisma.$queryRaw<AuthorizedDraft[]>`
    SELECT d."id", d."estado", d."creditoId", d."currentStep", d."clienteDocumento",
           d."imei", d."usuarioId", d."vendedorId", d."sedeId", d."payload",
           d."createdAt", d."updatedAt", d."expiresAt",
           u."nombre" AS "usuarioNombre", u."usuario" AS "usuarioLogin",
           v."nombre" AS "vendedorNombre", v."documento" AS "vendedorDocumento",
           v."telefono" AS "vendedorTelefono", v."email" AS "vendedorEmail",
           s."nombre" AS "sedeNombre", s."codigo" AS "sedeCodigo", s."aliadoId" AS "sedeAliadoId"
    FROM "CreditoBorrador" d
    JOIN "Usuario" u ON u."id" = d."usuarioId"
    LEFT JOIN "Vendedor" v ON v."id" = d."vendedorId"
    JOIN "Sede" s ON s."id" = d."sedeId"
    JOIN "Aliado" a ON a."id" = s."aliadoId"
    WHERE d."id"=${id} AND d."withdrawalRequestedAt" IS NULL AND d."currentStep"=4 AND d."estado"='ABIERTO' AND d."creditoId" IS NULL
      AND s."activa" AND a."activo" AND u."activo"
      AND COALESCE(d."expiresAt",d."createdAt"+interval '15 days')>now()
      AND NOT EXISTS(SELECT 1 FROM "VeriffIdentityValidation" WHERE "draftId"=d."id")
      AND NOT EXISTS(SELECT 1 FROM "FirmaSeguroProcess" WHERE "draftId"=d."id")
      AND NOT EXISTS(SELECT 1 FROM "FirmaSeguroDraftDispatch" WHERE "draftId"=d."id")`;
  if(!row||!row.clienteDocumento||!row.payload||typeof row.payload!=="object"||Array.isArray(row.payload))throw Error("AUCO_DRAFT");
  const source=row.payload as Record<string,unknown>;
  if(source.clienteDocumento!==row.clienteDocumento||source.imei!==row.imei||
    !readCreditImeiConfirmation(source,row.imei)||(source.deviceUid&&source.deviceUid!==row.imei)||
    source.veriffValidationId||source.firmaSeguroProcessUuid||source.firmaSeguroDraftFolio)throw Error("AUCO_DRAFT");
  const selectedAuthorizations = createCreditAuthorizationChecklist(source.autorizacionesTitular);
  const previousSeal = readFinancingTermsSeal(previous?.snapshot.financialTermsSeal);
  const previousAuthorizations = previousSeal?.snapshot.autorizacionesTitular;
  if (!previous && !selectedAuthorizations) throw Error("CREDIT_AUTHORIZATIONS_REQUIRED");
  if (previousAuthorizations && (!selectedAuthorizations ||
      JSON.stringify(previousAuthorizations.choices) !== JSON.stringify(selectedAuthorizations.choices))) {
    throw Error("CREDIT_AUTHORIZATIONS_CHANGED");
  }
  // In-flight historical receipts keep their original document format. They never
  // acquire new authorizations merely because a draft has been edited since dispatch.
  const authorizations = previous ? previousAuthorizations : selectedAuthorizations ?? undefined;
  await assertDocumentNotBlacklisted(row.clienteDocumento);
  const data={...source};
  for(const key of Object.keys(data)) {
    if(/^(?:veriff|firmaSeguro|financialTermsSeal|auco)/i.test(key)) delete data[key];
  }
  // Only reuse the folio saved by this server. No browser-supplied seals or provider identities.
  const folio=previous?.snapshot.aucoFolio;
  if(typeof folio==="string") data.firmaSeguroDraftFolio=folio;
  const built=await buildDraftCredit({...row,payload:data});
  const {credit}=built;
  if (authorizations) {
    credit.contratoSnapshot = { ...(credit.contratoSnapshot as Record<string, unknown>), autorizacionesTitular: authorizations };
    data.autorizacionesTitular = authorizations.choices;
  } else {
    delete data.autorizacionesTitular;
  }
  const signer=aucoSigner(row,credit);
  const seal=createFinancingTermsSeal({
    folio:credit.folio,documento:signer.identification,
    autorizacionesTitular: authorizations,
    contrato:{tipoDocumento:credit.clienteTipoDocumento||"",clienteNombre:credit.clienteNombre,
      clienteTelefono:credit.clienteTelefono||"",clienteCorreo:credit.clienteCorreo||"",
      clienteDireccion:credit.clienteDireccion||"",equipoMarca:credit.equipoMarca||"",
      equipoModelo:credit.equipoModelo||"",referenciaEquipo:credit.referenciaEquipo||"",
      imei:credit.imei||credit.deviceUid||""},
    amortizacion:built.amortizationPlan,parametros:built.financingParameters,
  });
  delete data.firmaSeguroDraftFolio;
  const snapshot={...data,clienteNombre:signer.name,clienteDocumento:signer.identification,aucoFolio:credit.folio,
    valorEquipoTotal:String(credit.valorEquipoTotal),cuotaInicial:String(credit.cuotaInicial),
    plazoMeses:String(credit.plazoMeses),frecuenciaPago:credit.frecuenciaPago,
    fechaPrimerPago:built.firstPaymentDateKey,financialTermsSeal:seal};
  return {snapshot,signer,fingerprint:fingerprint(row),render:()=>buildAucoFolio({...row,payload:snapshot},credit)};
}
