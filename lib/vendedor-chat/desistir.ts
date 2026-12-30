import "server-only";
import { createHash } from "node:crypto";
import type { Prisma } from "@/app/generated/prisma/client";
import prisma from "@/lib/prisma";
import { hmacDataCreditoValue } from "@/lib/datacredito/storage";
import { boundDataCreditoDraftExpirySql } from "@/lib/datacredito/draft-approval";
import { lockSolicitudOperationMutation } from "@/lib/firmaseguro-storage";
import { lockSolicitudIdentityMutation } from "@/lib/solicitudes-storage";
import { validDocument } from "./dialogue";
import { canUseSellerChat, sellerChatEnabled } from "./permission";
import type { SellerChatActor, SellerChatReply } from "./types";

type Tx = Prisma.TransactionClient;
type Draft = {
  id: number;
  version: string;
  oldEnough: boolean;
  firstStepOnly: boolean | null;
  eligible: boolean;
  assessment: string | null;
};
const blocked = (text: string): SellerChatReply => ({ status: "blocked", text });
const unavailable = "No encuentro una única solicitud abierta que pueda desistir con esa cédula.";
const changed = "La solicitud cambió. Vuelve a consultarla antes de confirmar.";
const accessDenied = "Necesitas un perfil de vendedor activo para hacer esta gestión.";

// The actor always comes from the authenticated route. Keep the assignment,
// both sites, and their permissions stable until the operation commits.
async function authorized(tx: Tx, { user, seller }: SellerChatActor) {
  const rows = await tx.$queryRawUnsafe<{ id: number }[]>(`
    SELECT v.id FROM public."Usuario" u
    JOIN public."Rol" r ON r.id=u."rolId"
    JOIN public."Sede" home ON home.id=u."sedeId" AND home.activa
    JOIN public."Aliado" a ON a.id=home."aliadoId" AND a.activo
    JOIN public."SedeVendedor" sv ON sv."sedeId"=home.id AND sv.activo
    JOIN public."Vendedor" v ON v.id=sv."vendedorId" AND v.activo AND NOT v."debeCambiarPin"
    JOIN public."Sede" site ON site.id=$6 AND site.activa
    JOIN public."Aliado" operating ON operating.id=site."aliadoId" AND operating.activo
    WHERE u.id=$1 AND u.activo AND home.id=$2 AND a.id=$3 AND v.id=$4
      AND r.nombre=$5 AND operating.id=$7 AND r.id=$8
      AND (a.id=operating.id OR upper(trim(a.codigo))='FINSERPAY')
      AND upper(trim(v."tipoPerfil"))='VENDEDOR'
    FOR SHARE OF u,r,home,a,sv,v,site,operating`,
    user.id, user.sedeAccesoId, user.aliadoAccesoId, seller.id, user.rolNombre,
    user.sedeId, user.aliadoId, user.rolId);
  return rows.length === 1;
}

async function guardsInstalled(tx: Tx) {
  const [check] = await tx.$queryRawUnsafe<{ ready: boolean }[]>(`
    SELECT count(*)=3 AS ready FROM pg_catalog.pg_trigger t
    WHERE t.tgenabled IN ('O','A') AND NOT t.tgisinternal AND (
      (t.tgrelid='public."CreditoBorrador"'::regclass AND (
         (t.tgname='zz_CreditoBorrador_seller_chat_step_one' AND t.tgtype=23
           AND t.tgfoid=to_regprocedure('public.track_seller_chat_step_one()'))
         OR (t.tgname='CreditoBorrador_withdrawal_guard'
           AND t.tgfoid=to_regprocedure('public.protect_solicitud_withdrawal()'))))
      OR (t.tgrelid=to_regclass('public."SolicitudWithdrawalAudit"')
          AND t.tgname='SolicitudWithdrawalAudit_immutable'
          AND t.tgfoid=to_regprocedure('public.reject_solicitud_withdrawal_audit_mutation()'))
    )`);
  return check?.ready === true;
}

// Eligibility is global across sellers. No customer's name, branch, seller,
// score or application data is returned to the caller.
async function drafts(tx: Tx, document: string, lock: boolean) {
  return tx.$queryRawUnsafe<Draft[]>(`
    SELECT d.id, d.xmin::text AS version,
      d."createdAt" < clock_timestamp()-interval '120 hours' AS "oldEnough",
      d."sellerChatStepOneOnly" AS "firstStepOnly",
      d."dataCreditoAssessmentId"::text AS assessment,
      (d."currentStep"=1 AND d."identitySigningReachedAt" IS NULL AND d."withdrawalRequestedAt" IS NULL
        AND d."closedAt" IS NULL AND d."closedReason" IS NULL
        AND d."desistedByUserId" IS NULL AND d."desistedBySellerId" IS NULL
        AND (NOT (d.payload ? 'wizardStep') OR d.payload->>'wizardStep'='1')
        AND d.payload->>'solicitudOrigen'='DATACREDITO'
        AND regexp_replace(d."clienteDocumento",'[^0-9]','','g')=$1
        AND regexp_replace(d.payload->>'clienteDocumento','[^0-9]','','g')=$1
        AND NULLIF(d.payload->>'veriffValidationId','') IS NULL
        AND NULLIF(d.payload->>'firmaSeguroDraftFolio','') IS NULL
        AND NOT EXISTS (SELECT FROM public."FirmaSeguroProcess" p WHERE p."draftId"=d.id)
        AND NOT EXISTS (SELECT FROM public."FirmaSeguroDraftDispatch" p WHERE p."draftId"=d.id)
        AND NOT EXISTS (SELECT FROM public."SolicitudWithdrawalAudit" w WHERE w."draftId"=d.id)
        AND ((d."dataCreditoAssessmentId" IS NOT NULL AND d."dataCreditoStatus"='APROBADO')
          OR (d."dataCreditoAssessmentId" IS NULL AND d."dataCreditoStatus"='NO_EVALUADO'
            AND NULLIF(d.payload->>'dataCreditoAssessmentId','') IS NULL))
      ) AS eligible
    FROM public."CreditoBorrador" d
    WHERE d.estado='ABIERTO' AND d."creditoId" IS NULL
      AND (regexp_replace(d."clienteDocumento",'[^0-9]','','g')=$1
        OR regexp_replace(d.payload->>'clienteDocumento','[^0-9]','','g')=$1)
      AND (COALESCE(d."expiresAt",d."createdAt"+interval '15 days')>clock_timestamp()
        OR d."identitySigningReachedAt" IS NOT NULL OR d."withdrawalRequestedAt" IS NOT NULL)
    ORDER BY d.id LIMIT 2 ${lock ? "FOR UPDATE OF d" : ""}`, document);
}

async function assessmentVersion(tx: Tx, draft: Draft, document: string) {
  if (!draft.assessment) return "unassessed";
  // Local verification only. The official draft binding checks the originating
  // seller, branch, affiliate, document, platform, expiration and credit link.
  const [row] = await tx.$queryRawUnsafe<{ version: string }[]>(`
    SELECT assessment.xmin::text AS version FROM public."DataCreditoAssessment" assessment
    WHERE assessment.id=$1::uuid AND assessment."documentHash"=$2
      AND assessment."claimedAt" IS NULL AND assessment."claimTokenHash" IS NULL
      AND assessment."claimExpiresAt" IS NULL
      AND ${boundDataCreditoDraftExpirySql("assessment","$3","$4")} IS NOT NULL
    FOR SHARE OF assessment`,
    draft.assessment, hmacDataCreditoValue("document", document), draft.id, document);
  return row?.version;
}

async function signing(tx: Tx, id: number) {
  // AUCO can reserve an empty READY record during draft creation.
  const [process] = await tx.$queryRawUnsafe<{ safe: boolean; version: string }[]>(`
    SELECT (p.state='READY' AND p.revision=0 AND p."creditoId" IS NULL
      AND p."faceHash" IS NULL AND p."docHash" IS NULL AND p."completedAt" IS NULL) AS safe,
      p.xmin::text AS version
    FROM public."AucoFactoryProcess" p WHERE p."draftId"=$1 FOR SHARE`, id);
  const [audit] = await tx.$queryRawUnsafe<{ unsafe: boolean }[]>(`
    SELECT EXISTS(SELECT FROM public."AucoFactoryAudit"
      WHERE "draftId"=$1 AND state IS DISTINCT FROM 'READY') AS unsafe`, id);
  if (audit?.unsafe !== false || (process && !process.safe)) return null;
  return process ? { state: "READY", version: process.version } : { state: "UNASSIGNED", version: null };
}

export async function gestionarDesistimiento(
  actor: SellerChatActor, documento: string, confirmedKey?: string,
): Promise<SellerChatReply> {
  if (!sellerChatEnabled() || !canUseSellerChat(actor)) return blocked(accessDenied);
  if (!validDocument(documento)) return blocked("Escribe la cédula sin puntos ni espacios.");
  if (confirmedKey !== undefined && !/^[a-f0-9]{64}$/.test(confirmedKey)) return blocked(changed);

  return prisma.$transaction(async (tx): Promise<SellerChatReply> => {
    await tx.$executeRawUnsafe("SET LOCAL lock_timeout='2500ms'");
    if (!await authorized(tx, actor)) return blocked(accessDenied);
    if (!await guardsInstalled(tx)) return blocked("No puedo comprobar el historial de la solicitud en este momento.");
    const candidates = await drafts(tx, documento, false);
    if (candidates.length !== 1) return blocked(unavailable);
    const initial = candidates[0];
    // Same order as the native withdrawal and signature operations. Read
    // again after waiting for each lock, never trust the earlier snapshot.
    await lockSolicitudOperationMutation(tx, initial.id);
    await lockSolicitudIdentityMutation(tx, "document", documento);
    const current = await drafts(tx, documento, true);
    if (current.length !== 1 || current[0].id !== initial.id || current[0].version !== initial.version)
      return blocked(changed);
    const draft = current[0];
    if (draft.firstStepOnly === null)
      return blocked("No puedo comprobar si esta solicitud llegó al paso 2. Se conserva sin cambios.");
    if (!draft.firstStepOnly || !draft.eligible)
      return blocked("Solo puedo desistir solicitudes que sigan en el primer paso y no tengan procesos en curso.");
    if (!draft.oldEnough) return blocked("Deben haber pasado más de cinco días desde la creación de la solicitud.");
    const assessment = await assessmentVersion(tx, draft, documento);
    const auco = await signing(tx, draft.id);
    if (!assessment || !auco) return blocked(unavailable);
    const { user, seller } = actor;
    // The route signs the choice and checks its session and expiration.
    // This opaque version key alone is not an authorization.
    const key = createHash("sha256").update(JSON.stringify([
      "seller-chat-withdraw-v1", user.id, seller.id, user.sedeId, user.aliadoId,
      user.sedeAccesoId, user.aliadoAccesoId, documento, draft.id, draft.version,
      draft.assessment, assessment, auco.state, auco.version,
    ])).digest("hex");
    if (confirmedKey === undefined) return {
      status: "confirm",
      text: "La solicitud lleva más de cinco días en el primer paso. ¿Confirmas que quieres cerrarla? Esta acción es definitiva.",
      choices: [{ key, label: "Confirmar desistimiento" }],
    };
    if (confirmedKey !== key) return blocked(changed);
    const audit = await tx.$executeRawUnsafe(`
      INSERT INTO public."SolicitudWithdrawalAudit"
        ("draftId","action","actorId","reason","aucoState","billableConsumption")
      VALUES ($1,'WITHDRAWN',$2,$3,$4,'NO_KNOWN_CREATION')`,
      draft.id, user.id, `Chat de ventas. Vendedor ${seller.id}, sede ${user.sedeId}. Confirmó cierre de solicitud en paso 1 durante más de 120 horas.`, auco.state);
    if (audit !== 1) throw Error("SELLER_CHAT_WITHDRAWAL_AUDIT_FAILED");
    const closed = await tx.$executeRawUnsafe(`
      UPDATE public."CreditoBorrador" d SET estado='CERRADO', "closedReason"='DESISTIDA',
        "closedAt"=CURRENT_TIMESTAMP, "updatedAt"=CURRENT_TIMESTAMP, "desistedByUserId"=$2, "desistedBySellerId"=$3
      WHERE d.id=$1 AND d.xmin::text=$4 AND d.estado='ABIERTO' AND d."creditoId" IS NULL
        AND d."sellerChatStepOneOnly" IS TRUE AND d."currentStep"=1 AND d."identitySigningReachedAt" IS NULL
        AND d."withdrawalRequestedAt" IS NULL AND d."createdAt"<clock_timestamp()-interval '120 hours'
        AND COALESCE(d."expiresAt",d."createdAt"+interval '15 days')>clock_timestamp()
        AND regexp_replace(d."clienteDocumento",'[^0-9]','','g')=$5
        AND EXISTS (SELECT FROM public."SolicitudWithdrawalAudit" w
          WHERE w."draftId"=d.id AND w.action='WITHDRAWN' AND w."actorId"=$2 AND w."transactionId"=txid_current())`,
      draft.id, user.id, seller.id, draft.version, documento);
    if (closed !== 1) throw Error("SELLER_CHAT_WITHDRAWAL_CHANGED");
    return { status: "ok", text: "La solicitud quedó desistida. El cierre se registró en FINSER PAY." };
  }, { isolationLevel: "ReadCommitted" });
}
