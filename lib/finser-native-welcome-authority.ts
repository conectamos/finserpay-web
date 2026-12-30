import "server-only";
import { createHash } from "node:crypto";
import type { Prisma } from "@/app/generated/prisma/client";
import { getAucoEvidenceForCredit } from "./auco/evidence";
import { readInitialAucoCreditDocument } from "./auco/credit-close";
import { openReceipt, type Row } from "./auco/record";
import { normalizeColombianMobile } from "./dapta-welcome";
import { FINSER_WELCOME_PERMISSION_TEMPLATE, FINSER_WELCOME_PLAN_TEMPLATE, FINSER_WELCOME_PLAN_V2_TEMPLATE, FINSER_WELCOME_PLAN_V5_TEMPLATE, FINSER_WELCOME_CONECTAMOS_TEMPLATE, META_AUTOMATION_SCOPE, isGeneralWelcomeTemplate, isMetaAutomationConfigured, isWelcomePlanSummaryTemplate, isWelcomePlanV3Template, selectedWelcomePlanTemplate, type MetaAutomationEnv, type WelcomePlanTemplate } from "./whatsapp-automation-meta-config";
import { matchesWelcomePermissionReservation, prepareNativeWelcomePermission, sendNativeWelcomePlan, validateNativeWelcomePermission, validateNativeWelcomePlanAuthority,
  validWelcomeEquipmentReference, type NativeWelcomePermissionSource, type NativeWelcomePlanAuthority, type NativeWelcomePlanSource } from "./finser-native-welcome-plan";
import { loadVerifiedWelcomePermission } from "./finser-native-welcome-permission";
import { isCreditReminderOptedOut } from "./credit-reminder-opt-out";
import { readFinancingTermsSeal } from "./credit-amortization-contract";
import { readVerifiedCreditHolderAuthorization, type CreditAuthorizationEvidence } from "./credit-authorizations-storage";
import { readSignedCreditAuthorizationChecklist } from "./credit-authorizations";
import { attentionDocumentKey, attentionPhoneOrNull, attentionPhoneSql } from "./atencion-classification";
import { ALIADO_CONECTAMOS } from "./aliados";

export const WELCOME_WHATSAPP_OPT_IN = "AUTORIZO A FINSER PAY A ENVIARME POR WHATSAPP MI PLAN DE PAGOS Y LOS AVISOS DE MI CRÉDITO";
const WELCOME_WINDOW_MS = 15 * 60_000;
const OPT_IN_WINDOW_MS = 15 * 86_400_000;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const iso = (value: Date | string | null) => value == null ? null : new Date(value).toISOString();
const calendar = (value: Date | string | null) => iso(value)?.slice(0, 10) ?? null;
type WelcomeDb = Pick<Prisma.TransactionClient, "$queryRawUnsafe">;
type WelcomeDatabase = Pick<typeof import("./prisma").default, "$queryRawUnsafe" | "$transaction">;

type Control = { scopeRef: string; pausedAt: Date; revision: string; approval: string };
type Credit = {
  id: number; folio: string; clienteNombre: string; clienteDocumento: string | null; clienteTipoDocumento: string | null; clienteTelefono: string | null;
  imei: string; deviceUid: string; referenciaEquipo: string | null; equipoModelo: string | null; sede: string; allyId: number | null; createdAt: Date;
  contratoAceptadoAt: Date | null; pagareAceptadoAt: Date | null; estado: string; deliverableReady: boolean;
  contratoSnapshot: unknown; planCapitalVigente: unknown; montoCredito: number; valorCuota: number;
  cuotaInicial:number|null; saldoBaseFinanciado:number|null;
  plazoMeses: number | null; frecuenciaPago: NativeWelcomePlanSource["plan"]["frecuenciaPago"];
  fechaPrimerPago: Date | null; fechaProximoPago: Date | null; pazYSalvoEmitidoAt: Date | null; visibleNumber: string;
};
type Grant = { conversationId: string; messageId: string; metaWamid: string; sentAt: Date; text: string; direction: string; metaPhoneNumberId: string | null };

export function validWelcomeWhatsAppGrant(grants: readonly Grant[], createdAt: string, pausedAt: string, now: Date): string | null {
  const [grant, previous] = grants;
  if (!grant || grant.direction !== "inbound" || grant.metaPhoneNumberId !== META_AUTOMATION_SCOPE.phoneNumberId ||
    !/^wamid\.[A-Za-z0-9_+/=.-]+$/.test(grant.metaWamid ?? "") ||
    grant.text.normalize("NFC").trim().replace(/\s+/g, " ").toUpperCase() !== WELCOME_WHATSAPP_OPT_IN) return null;
  const grantedAt = iso(grant.sentAt);
  if (!grantedAt || (previous && iso(previous.sentAt) === grantedAt) || grantedAt > createdAt ||
    now.getTime() - Date.parse(grantedAt) > OPT_IN_WINDOW_MS || grantedAt < pausedAt) return null;
  return grantedAt;
}

async function control(db: WelcomeDb, env: MetaAutomationEnv, lock: boolean): Promise<Control | null> {
  const channelId = env.DAPTA_ATTENTION_AGENT_CHANNEL_ID;
  if (!channelId) return null;
  const rows = await db.$queryRawUnsafe<Control[]>(`SELECT g.scope_ref AS "scopeRef",g.paused_at AS "pausedAt",g.owner_revision AS revision,g.owner_approval_digest AS approval
    FROM movil_collections_live.control g JOIN movil_collections_live.scope s ON s.scope_ref=g.scope_ref AND s.owner_revision=g.owner_revision AND s.proof_digest=g.proof_digest
    WHERE g.mode='live' AND g.conflict_at IS NULL AND g.paused_at IS NOT NULL AND s.revoked_at IS NULL AND s.valid_until>clock_timestamp()
    AND NOT movil_collections_live.diana_conflict(g.scope_ref)
    AND g.agent_id='6f9560ec-dcfd-4725-bf61-27cd8d528a1c' AND g.workspace_id='7496b9a3-2fe6-4e28-8411-7d54ee788b2c'
    AND g.agent_channel_id=$1 AND s.phone_number_id=$2 AND s.waba_id=$3 ${lock ? "FOR SHARE OF g,s" : ""}`, channelId, META_AUTOMATION_SCOPE.phoneNumberId, META_AUTOMATION_SCOPE.wabaId);
  return rows.length === 1 && /^[a-f0-9]{64}$/.test(rows[0].approval) ? rows[0] : null;
}

type HoldReason = "control_unavailable" | "credit_not_ready" | "outside_new_credit_window" | "contact_unverified" | "formalization_unverified" |
  "conversation_unverified" | "servicing_opt_in_missing" | "contact_opted_out" | "contract_terms_mismatch" | "source_read_failed";
type WelcomePurpose="origination"|"after-permission"|"signed-origination";
type SourceObservation={primary:NativeWelcomePermissionSource;consent:NativeWelcomePlanSource["consent"]|null};

// FINSER persists the sum of the installments under saldoFinanciado in this contract snapshot.
export function welcomeContractTermsMatch(credit:Pick<Credit,"contratoSnapshot"|"cuotaInicial"|"saldoBaseFinanciado"|"valorCuota"|"montoCredito"|"plazoMeses"|"frecuenciaPago"|"fechaPrimerPago">) {
  const snapshot=credit.contratoSnapshot;
  if(!snapshot || typeof snapshot!=="object" || !("financiero" in snapshot) || !snapshot.financiero || typeof snapshot.financiero!=="object")return false;
  const terms=snapshot.financiero as Record<string,unknown>;
  const signed=readFinancingTermsSeal(terms.selloFinanciero)?.snapshot;
  if(!signed)return false;
  const matches=(value:unknown,current:number|null)=>typeof value==="number" && Number.isFinite(value) && value===current;
  const sameAmount=(value:unknown,current:number|null)=>typeof value==="string" && /^[0-9]+(?:[.][0-9]{1,6})?$/.test(value)
    && typeof current==="number" && Number.isSafeInteger(Math.round(current*100)) && Math.round(Number(value)*100)===Math.round(current*100);
  return matches(terms.cuotaInicial,credit.cuotaInicial) && matches(terms.saldoBaseFinanciado,credit.saldoBaseFinanciado)
    && matches(terms.valorCuota,credit.valorCuota) && matches(terms.saldoFinanciado,credit.montoCredito)
    && matches(terms.cuotas,credit.plazoMeses) && terms.frecuenciaPago===credit.frecuenciaPago
    && typeof terms.fechaPrimerPago==="string" && terms.fechaPrimerPago===iso(credit.fechaPrimerPago)
    && sameAmount(signed.cuotaInicial,credit.cuotaInicial) && sameAmount(signed.valorFinanciado,credit.saldoBaseFinanciado)
    && sameAmount(signed.cuotaPactada??signed.cuotaTotalExacta,credit.valorCuota) && sameAmount(signed.totalPagar,credit.montoCredito)
    && signed.numeroCuotas===credit.plazoMeses && signed.frecuenciaPago===credit.frecuenciaPago && signed.fechaPrimerPago===calendar(credit.fechaPrimerPago);
}

function signedWelcomeWithdrawn(text: string) {
  const value = text.normalize("NFD").replace(/\p{M}/gu,"").replace(/\s+/g," ").trim().toUpperCase();
  if (/^STOP[.! ]*$/.test(value)) return true;
  if (/\b(?:NO ME (?:ESCRIBAN?|ESCRIBAS|CONTACTEN?|CONTACTES)|DEJEN? DE (?:ESCRIBIRME|CONTACTARME))\b/.test(value)) return true;
  return /\b(?:NO (?:AUTORIZO|ACEPTO|QUIERO RECIBIR|DESEO RECIBIR)|REVOC[OA]|RETIR[OA] (?:MI )?(?:AUTORIZACION|CONSENTIMIENTO))\b/.test(value)
    && /\b(?:MI PLAN DE PAGOS|EL PLAN DE PAGOS|INFORMACION DE MI CREDITO|NOTIFICACIONES (?:DEL|DE MI) CREDITO|MENSAJES (?:DE MI CREDITO|POR WHATSAPP))\b/.test(value);
}

function contractSeal(credit: Credit) {
  const snapshot = credit.contratoSnapshot;
  if (!snapshot || typeof snapshot !== "object" || !("financiero" in snapshot) || !snapshot.financiero
    || typeof snapshot.financiero !== "object") return null;
  return readFinancingTermsSeal((snapshot.financiero as Record<string, unknown>).selloFinanciero);
}

const normalizedReference = (value: string | null | undefined) => (value ?? "").trim().replace(/\s+/g, " ").toUpperCase();
type LoadedWelcomeVariant = { welcomeVariant: NonNullable<NativeWelcomePermissionSource["welcomeVariant"]>; signedModel?: string };

/** Route only from Credito's persisted Sede → Aliado relation. The final locked
 * read also protects that Sede and Aliado against concurrent reassignment. */
async function loadWelcomeVariant(db: WelcomeDb, credit: Credit, lock: boolean, template: WelcomePlanTemplate): Promise<LoadedWelcomeVariant | null> {
  const seal = contractSeal(credit)?.snapshot;
  const live = credit.referenciaEquipo, signed = seal?.referenciaEquipo;
  const liveNormalized = normalizedReference(live), signedNormalized = normalizedReference(signed);
  if (liveNormalized && signedNormalized && liveNormalized !== signedNormalized) return null;

  // The private PDF retains its historical equipment fallback. An IMEI or a
  // missing signed model will never be shown as the reference in WhatsApp.
  const reference = validWelcomeEquipmentReference(live) && validWelcomeEquipmentReference(signed)
    && ![credit.imei, credit.deviceUid].map(normalizedReference).includes(liveNormalized) ? live : undefined;
  const imei = /^\d{15}$/.test(credit.imei) && credit.imei === credit.deviceUid && credit.imei === seal?.imei ? credit.imei : undefined;
  if (credit.allyId != null) {
    if (!Number.isSafeInteger(credit.allyId) || credit.allyId < 1) return null;
    const [ally] = await db.$queryRawUnsafe<{ id: number; codigo: string | null; nombre: string }[]>(
      `SELECT a.id,a.codigo,a.nombre FROM public."Aliado" a WHERE a.id=$1 ${lock ? "FOR SHARE OF a" : ""}`, credit.allyId);
    if (!ally || ally.id !== credit.allyId) return null;
    if (normalizedReference(ally.codigo) === ALIADO_CONECTAMOS.codigo && normalizedReference(ally.nombre) === ALIADO_CONECTAMOS.nombre && reference)
      return { welcomeVariant: { kind: "conectamos", allyId: ally.id, reference } };
  }
  // The factory can prefix referenciaEquipo with the product. Prefer the
  // separately verified model. Only V4 keeps its legacy signed reference.
  const v5 = template === FINSER_WELCOME_PLAN_V5_TEMPLATE;
  const model = credit.equipoModelo;
  const matches = normalizedReference(model) === normalizedReference(seal?.equipoModelo);
  if (v5 && model && seal?.equipoModelo && !matches) return null;
  // Keep the legacy field order in the fingerprint for existing references.
  const general = (value?: string) => ({ kind: "general", allyId: credit.allyId ?? null,
    ...(value ? { reference: value } : {}), ...(imei ? {imei} : {}) } as const);
  if ((v5 || reference) && matches && validWelcomeEquipmentReference(model) && validWelcomeEquipmentReference(seal?.equipoModelo)
      && ![credit.imei,credit.deviceUid].map(normalizedReference).includes(normalizedReference(model)))
    return { welcomeVariant: general(model), signedModel: model };
  return { welcomeVariant: general(v5 ? undefined : reference) };
}

/** The durable signed checklist is a new canonical contact and servicing proof.
 * It never treats a signature invitation channel as consent. */
async function signedWelcomeSource(db: WelcomeDb, credit: Credit, owner: Control, authorization: CreditAuthorizationEvidence,
  now: Date, lock: boolean): Promise<SourceObservation | null> {
  const identity = attentionDocumentKey(credit), primary = attentionPhoneOrNull(credit.clienteTelefono);
  if (!authorization.checklist.choices.whatsappCredito || !identity || !primary || !/^\+573\d{9}$/.test(primary)
    || authorization.whatsappPhone !== primary || identity !== attentionDocumentKey({ clienteDocumento: authorization.documentNumber,
      clienteTipoDocumento: authorization.documentType })) return null;
  const seal = contractSeal(credit);
  const sealedChecklist = readSignedCreditAuthorizationChecklist(seal?.snapshot.autorizacionesTitular);
  if (!seal || !sealedChecklist || seal.checksum !== authorization.financingTermsChecksum
    || hash(sealedChecklist) !== hash(authorization.checklist) || !welcomeContractTermsMatch(credit)) return null;
  const createdAt = iso(credit.createdAt), pausedAt = iso(owner.pausedAt), contractAt = iso(credit.contratoAceptadoAt), pagareAt = iso(credit.pagareAceptadoAt);
  if (!createdAt || !pausedAt || !contractAt || !pagareAt || createdAt < pausedAt || createdAt > now.toISOString()
    || authorization.acceptedAt > createdAt || (process.env.EFECTY_CONVENIO_FINSER_PAY || "113950") !== "113950") return null;
  const phone = primary.slice(1);
  if (await isCreditReminderOptedOut(phone, credit.clienteDocumento, db)) return null;
  const owners = await db.$queryRawUnsafe<Array<Pick<Credit, "id" | "clienteDocumento" | "clienteTipoDocumento">>>(
    `SELECT c.id,c."clienteDocumento",c."clienteTipoDocumento" FROM public."Credito" c WHERE ${attentionPhoneSql("c")}=$1
      LIMIT 101 ${lock ? "FOR SHARE OF c" : ""}`, primary);
  if (!owners.length || owners.length > 100 || owners.some(row => attentionDocumentKey(row) !== identity)) return null;

  // A previous conversation is not required, but a conflicting binding or
  // explicit later withdrawal of this permission must hold the send.
  const conversations = await db.$queryRawUnsafe<{ id: string; phone: string | null; channel: string; metaManaged: boolean; linkedCreditId: number | null }[]>(
    `SELECT c.id,c.phone,c.channel,c."metaManaged",c."linkedCreditId" FROM public."AttentionConversation" c
      JOIN public."AttentionMetaBinding" b ON b."conversationId"=c.id WHERE b."phoneNumberId"=$1 AND b."wabaId"=$2 AND b."contactId"=$3
      ${lock ? "FOR UPDATE OF c" : ""}`, META_AUTOMATION_SCOPE.phoneNumberId, META_AUTOMATION_SCOPE.wabaId, phone);
  const conversation = conversations[0];
  if (conversations.length > 1 || conversation && (conversation.phone !== primary || conversation.channel !== "whatsapp" || !conversation.metaManaged
    || conversation.linkedCreditId !== null && !owners.some(row => row.id === conversation.linkedCreditId))) return null;
  if (conversation) {
    const later = await db.$queryRawUnsafe<{ text: string }[]>(`SELECT text FROM public."AttentionMessage"
      WHERE "conversationId"=$1::uuid AND direction='inbound' AND "metaPhoneNumberId"=$2 AND "metaWamid" IS NOT NULL
      AND "sentAt">=$3::timestamptz ORDER BY "sentAt",id LIMIT 101`, conversation.id, META_AUTOMATION_SCOPE.phoneNumberId, authorization.acceptedAt);
    if (later.length > 100 || later.some(message => signedWelcomeWithdrawn(message.text))) return null;
  }

  const payments = await db.$queryRawUnsafe<{ valor: number; fechaAbono: Date }[]>(
    `SELECT valor,"fechaAbono" FROM public."CreditoAbono" WHERE "creditoId"=$1 AND estado<>'ANULADO' ORDER BY "fechaAbono",id`, credit.id);
  const revisionRef = hash({ capital: credit.planCapitalVigente, payments, cuota: credit.valorCuota, first: credit.fechaPrimerPago,
    next: credit.fechaProximoPago, owner: owner.revision, approval: owner.approval });
  const today = new Date(now.getTime() - 5 * 3_600_000).toISOString().slice(0, 10);
  // Only the in-memory dispatch proof expires. A later worker may rebuild it
  // from the unchanged signed authorization with a fresh day boundary.
  const validUntil = new Date(Date.parse(today+"T05:00:00.000Z") + 86_400_000).toISOString();
  const evidenceRef = hash(authorization);
  const primarySource: NativeWelcomePermissionSource = {
    scopeRef: owner.scopeRef, exclusiveWelcomeAuthority: true, ownerApprovedAt: pausedAt, cutoverAt: pausedAt,
    credit: { id: credit.id, folio: credit.folio, displayNumber: credit.visibleNumber, customerName: credit.clienteNombre, document: credit.clienteDocumento!,
      phone, sede: credit.sede, equipment: credit.referenciaEquipo || credit.imei, createdAt, activatedAt: createdAt, formalizationVerifiedAt: authorization.acceptedAt,
      contractAcceptedAt: contractAt, pagareAcceptedAt: pagareAt, state: "ENTREGABLE", deliverableReady: true, origin: "individual-new-origination" },
    contact: { reference: hash({ evidenceRef, phone, identity }), creditId: credit.id, phone, verifiedAt: authorization.acceptedAt, validUntil, verified: true },
    plan: { planCapitalVigente: credit.planCapitalVigente, montoCredito: Number(credit.montoCredito), valorCuota: Number(credit.valorCuota), plazoMeses: credit.plazoMeses,
      cuotaInicial: credit.cuotaInicial, saldoBaseFinanciado: credit.saldoBaseFinanciado, frecuenciaPago: credit.frecuenciaPago,
      fechaPrimerPago: calendar(credit.fechaPrimerPago)!, fechaProximoPago: calendar(credit.fechaProximoPago),
      abonos: payments.map(row => ({ valor: Number(row.valor), fechaAbono: row.fechaAbono })), today, settled: false, revisionRef },
  };
  return { primary: primarySource, consent: { reference: evidenceRef, creditId: credit.id, phone, grantedAt: authorization.acceptedAt,
    validUntil, channel: "whatsapp", purpose: "credit-welcome-and-servicing", revoked: false } };
}

export async function loadNativeWelcomeSource(db: WelcomeDb, creditId: number, now: Date, env: MetaAutomationEnv, template:WelcomePlanTemplate, lock = false,
  onHold?:(reason:HoldReason)=>void,purpose:WelcomePurpose="origination"): Promise<SourceObservation | null> {
  const held=(reason:HoldReason)=>{onHold?.(reason);return null};
  const summary = isWelcomePlanSummaryTemplate(template);
  const v3 = isWelcomePlanV3Template(template);
  if(summary && env.DAPTA_BIENVENIDA_ENABLED!=="true")return held("control_unavailable");
  const owner = await control(db, env, lock);
  if (!owner) return held("control_unavailable");
  const [credit] = await db.$queryRawUnsafe<Credit[]>(`SELECT c.id,c.folio,c."clienteNombre",c."clienteDocumento",c."clienteTipoDocumento",c."clienteTelefono",
    c.imei,c."deviceUid",c."referenciaEquipo",c."equipoModelo",s.nombre AS sede,s."aliadoId" AS "allyId",c."createdAt",c."contratoAceptadoAt",c."pagareAceptadoAt",c.estado,c."deliverableReady",
    c."contratoSnapshot",c."planCapitalVigente",c."montoCredito",c."cuotaInicial",c."saldoBaseFinanciado",c."valorCuota",c."plazoMeses",c."frecuenciaPago",c."fechaPrimerPago",c."fechaProximoPago",c."pazYSalvoEmitidoAt",
    coalesce(nullif(btrim(r."numeroCredito"),''),c.folio) AS "visibleNumber" FROM public."Credito" c JOIN public."Sede" s ON s.id=c."sedeId"
    LEFT JOIN public."CreditSadminRegistration" r ON r."creditoId"=c.id AND r."numeroCreditoConfirmado"=true
    WHERE c.id=$1 ${lock ? "FOR UPDATE OF c" : ""} ${lock && v3 ? "FOR SHARE OF s" : ""}`, creditId);
  if (!credit || credit.estado !== "ENTREGABLE" || !credit.deliverableReady || credit.pazYSalvoEmitidoAt || !credit.clienteDocumento || !credit.fechaPrimerPago || !credit.plazoMeses) return held("credit_not_ready");
  if(summary && !welcomeContractTermsMatch(credit))return held("contract_terms_mismatch");
  const withVariant = async (source: SourceObservation | null): Promise<SourceObservation | null> => {
    if (!source || !v3) return source;
    const variant = await loadWelcomeVariant(db,credit,lock,template);
    if (!variant) return held("contract_terms_mismatch");
    const { welcomeVariant, signedModel } = variant;
    const verifiedCredit = signedModel ? { ...source.primary.credit, signedModel } : source.primary.credit;
    return { ...source, primary: { ...source.primary, credit:verifiedCredit, welcomeVariant } };
  };
  const signedAuthorization = await readVerifiedCreditHolderAuthorization(creditId, db);
  if (signedAuthorization) {
    // A recorded decline or stale identity must never fall back to the old
    // WhatsApp permission prompt or a previously collected conversation grant.
    if (purpose === "after-permission" || !summary) return held("servicing_opt_in_missing");
    const source = await signedWelcomeSource(db, credit, owner, signedAuthorization, now, lock);
    return source ? withVariant(source) : held("contact_unverified");
  }
  if (purpose === "signed-origination") return held("servicing_opt_in_missing");
  const createdAt = iso(credit.createdAt), pausedAt = iso(owner.pausedAt), contractAt = iso(credit.contratoAceptadoAt), pagareAt = iso(credit.pagareAceptadoAt);
  const window=purpose==="after-permission" && summary ? 24*60*60_000 : WELCOME_WINDOW_MS;
  if (!createdAt || !pausedAt || !contractAt || !pagareAt || createdAt < pausedAt || now.getTime() - Date.parse(createdAt) >= window || Date.parse(createdAt) > now.getTime()) return held("outside_new_credit_window");
  const phone = normalizeColombianMobile(credit.clienteTelefono);
  if (!phone) return held("contact_unverified");

  // The current official AUCO receipt binds the signed identity, credit and
  // actually approved WhatsApp contact. A phone typed by a seller is insufficient.
  const [row] = await db.$queryRawUnsafe<Row[]>(`SELECT * FROM public."AucoFactoryProcess" WHERE "creditoId"=$1 AND state='SIGNED' ${lock ? "FOR SHARE" : ""}`, creditId);
  if (!row || !await readInitialAucoCreditDocument(credit, db)) return held("formalization_unverified");
  const evidence = await getAucoEvidenceForCredit(creditId, db);
  const receipt = openReceipt(row);
  if (!evidence?.identityApproved || evidence.channel !== "whatsapp" || !evidence.identityApprovedAt || !evidence.completedAt ||
    normalizeColombianMobile(receipt.destination?.phone ?? receipt.phone) !== phone || evidence.documentNumber !== credit.clienteDocumento || evidence.processUuid !== row.processUuid) return held("contact_unverified");

  // Do not reuse a later inbound or an older grant across a new recipient.
  // The exact latest inbound must be an explicit opt-in from the bound Meta
  // contact. Any newer inbound makes this particular evidence insufficient.
  const conversations = await db.$queryRawUnsafe<{ id: string; matches:boolean }[]>(`SELECT c.id,
    (c.phone='+'||$3 AND c."metaManaged"=true AND c.channel='whatsapp' AND (c."linkedCreditId" IS NULL OR c."linkedCreditId"=$4)) AS matches
    FROM public."AttentionConversation" c
    JOIN public."AttentionMetaBinding" b ON b."conversationId"=c.id
    WHERE b."phoneNumberId"=$1 AND b."wabaId"=$2 AND b."contactId"=$3
    ${lock ? "FOR UPDATE OF c" : ""}`, META_AUTOMATION_SCOPE.phoneNumberId, META_AUTOMATION_SCOPE.wabaId, phone, creditId);
  if(conversations.length>1 || (conversations.length===1 && !conversations[0].matches) ||
    (!conversations.length && (!summary || purpose==="after-permission")))return held("conversation_unverified");
  if(summary && await isCreditReminderOptedOut(phone,credit.clienteDocumento,db))return held("contact_opted_out");
  const messages = !conversations.length ? [] : await db.$queryRawUnsafe<Grant[]>(`SELECT id AS "messageId","conversationId","metaWamid","sentAt",text,direction,"metaPhoneNumberId" FROM public."AttentionMessage"
    WHERE "conversationId"=$1::uuid AND direction='inbound' ORDER BY "sentAt" DESC,id DESC LIMIT 2`, conversations[0].id);
  const expires=Date.parse(createdAt)+window;
  let permission:{reference:string;grantedAt:string;validUntil:string;reservationFingerprint?:string}|null=null;
  if(purpose==="after-permission"){
    if(!summary)return held("servicing_opt_in_missing");
    permission=await loadVerifiedWelcomePermission(db,{creditId,phone,createdAt,now,lock,env});
    // Meta timestamps are whole seconds. The verified reply references this exact, later-issued prompt WAMID.
    if(!permission || !Number.isFinite(Date.parse(permission.grantedAt)) || Date.parse(permission.grantedAt)<Math.floor(Date.parse(createdAt)/1000)*1000 || permission.grantedAt>now.toISOString()
      || !Number.isFinite(Date.parse(permission.validUntil)) || Date.parse(permission.validUntil)<=now.getTime())return held("servicing_opt_in_missing");
  } else {
    const grantedAt=validWelcomeWhatsAppGrant(messages,createdAt,pausedAt,now);
    if(grantedAt)permission={reference:hash({id:messages[0].messageId,wamid:messages[0].metaWamid,conversationId:messages[0].conversationId}),grantedAt,
      validUntil:new Date(Math.min(Date.parse(grantedAt)+OPT_IN_WINDOW_MS,expires)).toISOString()};
    if(!permission && !summary)return held("servicing_opt_in_missing");
    // An explicit refusal is not a missing grant. A recent unrelated turn must never trigger another prompt for this credit.
    if(!permission && messages.some(m=>/^(?:stop|no[,. ]*gracias|no (?:autorizo|enviar mensajes|me (?:escriban|contacten)|quiero (?:mensajes|el plan)))[.! ]*$/i.test(m.text.trim())))
      return held("contact_opted_out");
  }

  const payments = await db.$queryRawUnsafe<{ valor: number; fechaAbono: Date }[]>(`SELECT valor,"fechaAbono" FROM public."CreditoAbono" WHERE "creditoId"=$1 AND estado<>'ANULADO' ORDER BY "fechaAbono",id`, creditId);
  const revisionRef = hash({ capital: credit.planCapitalVigente, payments, cuota: credit.valorCuota, first: credit.fechaPrimerPago, next: credit.fechaProximoPago, owner: owner.revision, approval: owner.approval });
  const validUntil = new Date(Math.min(permission ? Date.parse(permission.validUntil) : expires,expires)).toISOString();
  const primary:NativeWelcomePermissionSource = {
    scopeRef: owner.scopeRef, exclusiveWelcomeAuthority: true, ownerApprovedAt: pausedAt, cutoverAt: pausedAt,
    credit: { id: credit.id, folio: credit.folio, displayNumber: credit.visibleNumber, customerName: credit.clienteNombre, document: credit.clienteDocumento,
      phone, sede: credit.sede, equipment: credit.referenciaEquipo || credit.imei, createdAt, activatedAt: createdAt, formalizationVerifiedAt: evidence.completedAt.toISOString(),
      contractAcceptedAt: contractAt, pagareAcceptedAt: pagareAt, state: "ENTREGABLE", deliverableReady: true, origin: "individual-new-origination" },
    contact: { reference: hash({ process: row.processUuid, revision: row.revision, phone }), creditId, phone, verifiedAt: evidence.identityApprovedAt.toISOString(), validUntil, verified: true },
    plan: { planCapitalVigente: credit.planCapitalVigente, montoCredito: Number(credit.montoCredito), valorCuota: Number(credit.valorCuota), plazoMeses: credit.plazoMeses,
      cuotaInicial:credit.cuotaInicial,saldoBaseFinanciado:credit.saldoBaseFinanciado,
      frecuenciaPago: credit.frecuenciaPago, fechaPrimerPago: calendar(credit.fechaPrimerPago)!, fechaProximoPago: calendar(credit.fechaProximoPago),
      abonos: payments.map(row => ({ valor: Number(row.valor), fechaAbono: row.fechaAbono })), today: new Date(now.getTime() - 5 * 3_600_000).toISOString().slice(0, 10), settled: false, revisionRef },
  };
  if(purpose==="after-permission" && (!permission?.reservationFingerprint ||
    !matchesWelcomePermissionReservation(primary,permission.reservationFingerprint,env)))return held("contract_terms_mismatch");
  return withVariant({primary,consent:permission ? {reference:permission.reference,creditId,phone,grantedAt:permission.grantedAt,validUntil,
    channel:"whatsapp",purpose:purpose==="after-permission" ? "send-current-credit-plan-once" : "credit-welcome-and-servicing",revoked:false} : null});
}

type WelcomeResult="unavailable"|"permission_requested"|"accepted"|"failed"|"unknown";

function resolveWelcomeTemplate(source: NativeWelcomePermissionSource, requested: WelcomePlanTemplate): WelcomePlanTemplate | null {
  if (!isGeneralWelcomeTemplate(requested)) return requested;
  const variant = source.welcomeVariant;
  return variant?.kind === "conectamos" ? FINSER_WELCOME_CONECTAMOS_TEMPLATE
    : variant?.kind === "general" ? requested : null;
}

async function priorPermission(db:WelcomeDb,creditId:number,phone:string){
  const [row]=await db.$queryRawUnsafe<{operationKey:string;confirmed:boolean}[]>(`SELECT "operationKey",
    ("templateName"=$3 AND provider='meta' AND "phoneNumberId"=$4 AND "wabaId"=$5 AND "contactId"=$6 AND
     "sendStartedAt" IS NOT NULL AND "acceptedAt" IS NOT NULL AND wamid~'^wamid[.][A-Za-z0-9_+/=.-]+$'
     AND status IN ('accepted','sent','delivered','read')) AS confirmed
    FROM public."WhatsAppAutomationMetaOutbox" WHERE "operationKey" IN ($1,$2)
    ORDER BY ("operationKey"=$1) DESC LIMIT 1`,`bienvenida:credito:${creditId}`,`bienvenida:permiso:credito:${creditId}`,
    FINSER_WELCOME_PERMISSION_TEMPLATE,META_AUTOMATION_SCOPE.phoneNumberId,META_AUTOMATION_SCOPE.wabaId,phone);
  return row ? row.confirmed && row.operationKey===`bienvenida:permiso:credito:${creditId}` ? "permission_requested" : "unknown" : null;
}

export async function tryNativeWelcomePermission(creditId:number,env:MetaAutomationEnv,fetcher?:typeof fetch,database?:WelcomeDatabase):Promise<WelcomeResult>{
  if(!Number.isSafeInteger(creditId) || creditId<1 || env.DAPTA_BIENVENIDA_ENABLED!=="true" || !env.DAPTA_ATTENTION_AGENT_CHANNEL_ID ||
    !isMetaAutomationConfigured(env,FINSER_WELCOME_PERMISSION_TEMPLATE))return "unavailable";
  const db=database??(await import("./prisma")).default;
  const get=(port:WelcomeDb,lock=false)=>loadNativeWelcomeSource(port,creditId,new Date(),env,FINSER_WELCOME_PLAN_V2_TEMPLATE,lock);
  try{
    const source=await get(db);
    if(!source || source.consent)return "unavailable";
    const {phone}=source.primary.credit;
    const prior=await priorPermission(db,creditId,phone);
    if(prior)return prior;
    const proof=prepareNativeWelcomePermission(source.primary,new Date(),env);
    if(!proof)return "unavailable";
    const {sendWhatsAppAutomationTemplate}=await import("./whatsapp-automation-meta");
    const result=await sendWhatsAppAutomationTemplate({operationKey:proof.authority.operationKey,template:FINSER_WELCOME_PERMISSION_TEMPLATE,phone,
      body:[],welcomePermissionProof:proof},{env,fetcher,database:db,withSendGuard:send=>db.$transaction(async tx=>{
      const planKey=`bienvenida:credito:${creditId}`;
      await tx.$queryRawUnsafe("SELECT set_config('lock_timeout','3000ms',true)");
      await tx.$queryRawUnsafe("SELECT pg_advisory_xact_lock(hashtextextended($1,0))::text",'attention:automation:'+planKey);
      const fresh=await get(tx,true);
      if(!fresh || fresh.consent || !validateNativeWelcomePermission(fresh.primary,proof,new Date()))throw Error("WELCOME_PERMISSION_RETAINED");
      const [ready]=await tx.$queryRawUnsafe<{ok:boolean}[]>(`SELECT EXISTS(SELECT FROM public."WhatsAppAutomationMetaOutbox" p
        WHERE p."operationKey"=$1 AND p."templateName"=$2 AND p.provider='meta' AND p."contactId"=$3 AND p."phoneNumberId"=$4 AND p."wabaId"=$5
        AND p.status='sending' AND p."sendStartedAt" IS NOT NULL AND p.wamid IS NULL)
        AND NOT EXISTS(SELECT FROM public."WhatsAppAutomationMetaOutbox" WHERE "operationKey"=$6) AS ok`,proof.authority.operationKey,
        FINSER_WELCOME_PERMISSION_TEMPLATE,phone,META_AUTOMATION_SCOPE.phoneNumberId,META_AUTOMATION_SCOPE.wabaId,planKey);
      if(!ready?.ok)throw Error("WELCOME_PERMISSION_RETAINED");
      return send();
    },{isolationLevel:"ReadCommitted",timeout:30_000,maxWait:5_000})});
    return result.status==="accepted" ? "permission_requested" : result.status;
  }catch{return "unknown"}
}

export async function tryNativeCreditWelcome(creditId: number, env: MetaAutomationEnv, fetcher?: typeof fetch, database?: WelcomeDatabase,
  template:WelcomePlanTemplate=FINSER_WELCOME_PLAN_TEMPLATE,purpose:WelcomePurpose="origination"): Promise<WelcomeResult> {
  // A missing source leaves the preexisting welcome policy in place. Once the
  // new provider flow is selected, propagation of its outcome is final.
  const summary = isWelcomePlanSummaryTemplate(template);
  const v3 = isWelcomePlanV3Template(template);
  const selected = selectedWelcomePlanTemplate(env);
  const onHold=summary
    ? (reason:HoldReason)=>console.info("[finser-welcome-plan] Held",{reason}) : undefined;
  if(!env.DAPTA_ATTENTION_AGENT_CHANNEL_ID){onHold?.("control_unavailable");return "unavailable"}
  if(summary && (env.DAPTA_BIENVENIDA_ENABLED!=="true" || !isMetaAutomationConfigured(env,template)))return "unavailable";
  // In V3 mode only the authority may choose the ally template. Pending
  // historical buttons continue through their exact V2 proof and copy.
  if (isGeneralWelcomeTemplate(selected)
    && (purpose === "after-permission" ? template !== FINSER_WELCOME_PLAN_V2_TEMPLATE : template !== selected)) return "unavailable";
  if (v3 && (!isGeneralWelcomeTemplate(selected) || template !== selected || purpose === "after-permission")) return "unavailable";
  const db = database ?? (await import("./prisma")).default;
  const get=(port:WelcomeDb,lock=false)=>loadNativeWelcomeSource(port,creditId,new Date(),env,template,lock,onHold,purpose);
  const source = await get(db).catch(() => {onHold?.("source_read_failed");return null});
  if (!source) return "unavailable";
  if (!source.consent) {
    onHold?.("servicing_opt_in_missing");
    if(summary && purpose==="origination")return tryNativeWelcomePermission(creditId,env,fetcher,db);
    return "unavailable";
  }
  const resolved = resolveWelcomeTemplate(source.primary,template);
  if (!resolved || !isMetaAutomationConfigured(env,resolved)) return "unavailable";
  const result = await sendNativeWelcomePlan(creditId, {
    existingReservation: async (key) => (await db.$queryRawUnsafe<{ id: string }[]>(`SELECT id FROM public."WhatsAppAutomationMetaOutbox" WHERE "operationKey"=$1 LIMIT 1`, key)).length ? "existing" : "absent",
    loadSource: async (id) => {
      if(id!==creditId)return null;
      const observation=await get(db);
      return observation?.consent && resolveWelcomeTemplate(observation.primary,template)===resolved
        ? {...observation.primary,consent:observation.consent} : null;
    },
    withAuthoritativeGuard: <T>(authority: NativeWelcomePlanAuthority, send: () => Promise<T>) => db.$transaction(async tx => {
      await tx.$queryRawUnsafe(`SELECT set_config('lock_timeout','3000ms',true)`);
      const fresh = await get(tx,true);
      if (!fresh?.consent || resolveWelcomeTemplate(fresh.primary,template)!==resolved || authority.template!==resolved
        || !validateNativeWelcomePlanAuthority({...fresh.primary,consent:fresh.consent}, authority, new Date())) throw new Error("WELCOME_PLAN_AUTHORITY_REVOKED");
      return send();
    }, { isolationLevel: "ReadCommitted", timeout: 30_000, maxWait: 5_000 }),
  }, { env, fetcher, database: db,template:resolved });
  return result.status;
}
