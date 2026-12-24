import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import prisma from "@/lib/prisma";
import { aucoCallTargetHash, getCreditApprovalDetail, type ApprovalDatabase } from "@/lib/credit-approval";
import { tryAcquireSolicitudOperationLock } from "@/lib/firmaseguro-storage";
import { productionAucoEnabled, productionKeys } from "./config";
import { confirmOrganization } from "./server";
import { createAucoCreditClient } from "./client";
import { readInitialAucoCreditDocument } from "./credit-close";
import { originalSource, currentAucoDocument, type ReissueRow } from "./reissue-document";
import { transition, type Prepared } from "./flow";
import { signatureLayout } from "./folio";
import { emailFinishNoticeAt, hasAlerts, historicalEmailFinishNoticeAt } from "./evidence";
import { digest, emailSignatureNoticeMatches, openReceipt, sealReceipt, type Receipt, type Row, type Phase } from "./record";
import { verifyAucoPdf } from "./verify";

type Actor = { id: number; nombre: string };
type Credit = Parameters<typeof readInitialAucoCreditDocument>[0] & { eligible: boolean; revision: number };
export type ReissueAction = { action: "send"; proof: string; reason: string; confirmed: true } |
  { action: "refresh"; proof: string };
export class ReissueError extends Error {}
const stale = "El expediente cambió. Vuelve a consultarlo antes de continuar.";
const active = (phase: Phase) => ["FACE_PENDING","FACE_APPROVED","SIGN_PENDING"].includes(phase);

async function load(db: ApprovalDatabase, id: number, lock=false) {
  const [credit] = await db.$queryRawUnsafe<Credit[]>(`
    SELECT c."id",c."folio",c."clienteDocumento",c."contratoSnapshot",c."imei",
           COALESCE(r."revision",1) AS revision,
           (c."createdAt">=p."activatedAt"
             AND UPPER(BTRIM(c."estado")) NOT IN ('ANULADO','ANULADA','CANCELADO','CANCELADA')
             AND NOT EXISTS(SELECT 1 FROM "LiquidacionAliadoCredito" l WHERE l."creditoId"=c."id")
             AND NOT EXISTS(SELECT 1 FROM "CreditDeviceReplacement" x WHERE x."creditId"=c."id"
               AND x."source"='APPROVAL_OPERATIONS' AND x."status" IN ('PENDING_ENROLLMENT','ENROLLMENT_APPROVED'))
             AND NOT EXISTS(SELECT 1 FROM "ApprovalOperationalContractVersion" v WHERE v."creditoId"=c."id"
               AND v."status"<>'COMPLETED')) AS eligible
    FROM "Credito" c JOIN "Sede" s ON c."sedeId"=s."id" JOIN "Aliado" a ON a."id"=s."aliadoId"
    JOIN "CreditApprovalPolicy" p ON p."id"=1
    LEFT JOIN "CreditApprovalReview" r ON r."creditoId"=c."id"
    WHERE c."id"=$1 AND UPPER(BTRIM(a."codigo"))<>'FINSERPAY'
      AND c."contratoSnapshot" #>> '{firma,proveedorDigital}'='AUCO'
      AND NOT (COALESCE(c."equalityService",'')='IMPORTACION_MASIVA'
        AND COALESCE(c."contratoSnapshot" #>> '{origen,tipo}','')='IMPORTACION_MASIVA')
    ${lock ? "FOR UPDATE OF c" : ""}`, id);
  if (!credit) return null;
  const initial = await readInitialAucoCreditDocument(credit, db);
  if (!initial) throw new ReissueError("No se pudo comprobar la firma original. Revisa el expediente.");
  const source = await originalSource(db, id, initial);
  const current = await currentAucoDocument(db, id, initial);
  if (!current) throw new ReissueError("No se pudo verificar la versión vigente del folio.");
  const [pending] = await db.$queryRawUnsafe<ReissueRow[]>(`SELECT * FROM public."AucoApprovalReissue"
    WHERE "creditoId"=$1 AND "state"<>'SIGNED' LIMIT 1`, id);
  if (pending && (pending.sourceHash !== source.original.sha || pending.draftId !== initial.id ||
      pending.previousProcessUuid !== current.processUuid)) throw new ReissueError(stale);
  const phone = source.receipt.destination?.phone ?? source.receipt.phone;
  const valid = credit.eligible && source.receipt.channel === "whatsapp" && /^\+573\d{9}$/.test(phone);
  return { credit, source, current, initial, pending, phone, valid };
}
type Context = NonNullable<Awaited<ReturnType<typeof load>>>;

function summary(ctx: Context, actor: Actor) {
  const { credit, initial, current, pending, source, valid, phone } = ctx;
  const state = pending?.state ?? (current.processUuid === initial.processUuid ? "READY" : "SIGNED");
  const canRefresh = !!pending && valid && active(state);
  const canSend = valid && !pending;
  const proof = createHmac("sha256",Buffer.from(process.env.AUCO_PRODUCTION_STORAGE_KEY!, "base64url"))
    .update(JSON.stringify(["auco-approval-v1", actor.id,credit.id,credit.revision,current.processUuid,
      pending?.processUuid,pending?.revision,state,source.original.sha,phone])).digest("hex");
  const reason = !valid ? "El crédito no admite una nueva firma. Verifica la liquidación y el estado del expediente."
    : pending && (state === "REVIEW" || state === "BLOCKED") ? "Requiere revisión en AUCO. No repitas el envío."
    : pending && !canRefresh ? "Envío en preparación. Actualiza el expediente antes de continuar." : undefined;
  return { available: true, state, suffix: phone.slice(-4), canSend, canRefresh, proof, reason,
    mode: "face" as const, previous: current.processUuid !== initial.processUuid };
}

function enabled() {
  return productionAucoEnabled() && productionKeys().whatsapp;
}
export async function inspectAucoReissue(id:number, actor:Actor) {
  if (!enabled()) return { available: false };
  const ctx = await load(prisma,id);
  return ctx ? summary(ctx,actor) : { available: false };
}
export async function initialPdf(id:number) {
  const ctx = await load(prisma,id);
  if (!ctx || ctx.current.processUuid === ctx.initial.processUuid) throw new ReissueError(stale);
  return Buffer.from(ctx.initial.signedDocumentBase64,"base64");
}

async function save(target:Row, state:Phase, receipt:Receipt, creditId:number, db: ApprovalDatabase=prisma) {
  const revision = target.revision + 1;
  const sealed = sealReceipt({...target,state,revision},receipt);
  const [saved] = await db.$queryRawUnsafe<ReissueRow[]>(`
    UPDATE public."AucoApprovalReissue"
      SET "state"=$1,"revision"="revision"+1,"sealed"=$2,"updatedAt"=now(),
        "faceHash"=$3,"docHash"=$4,"completedAt"=$5::timestamptz
      WHERE "creditoId"=$6 AND "processUuid"=$7::uuid AND "revision"=$8 AND "state"=$9
      RETURNING *`, state, sealed, receipt.face ? digest("veriface:"+receipt.face) : null,
    receipt.signature ? digest("document:"+receipt.signature.code) : null,
    receipt.signed ? new Date(receipt.signed.at) : null, creditId,target.processUuid,target.revision,target.state);
  if (!saved || saved.revision !== revision) throw new ReissueError(stale);
  // Only the approval ledger changes. The closed draft never reopens or moves to another credit.
  return {...saved,creditoId:null};
}

async function finishReissue(ctx:Context, target:Row, receipt:Receipt) {
  const id=ctx.credit.id;
  return prisma.$transaction(async db=>{
    // Lock in the same order as uploads and approvals. The signed receipt and
    // the association to the original call become visible in one commit.
    const [source]=await db.$queryRawUnsafe<Array<{sourceRevision:number;sourceReviewHash:string}>>(`
      SELECT s."sourceRevision",s."sourceReviewHash" FROM public."Credito" c
      JOIN public."AucoApprovalCallSeal" s ON s."creditoId"=c."id"
      WHERE c."id"=$1 AND s."processUuid"=$2::uuid FOR UPDATE OF c`,id,target.processUuid);
    const saved=await save(target,"SIGNED",receipt,id,db);
    if(source){
      const hash=await aucoCallTargetHash(db,id,ctx.current,target.processUuid,source);
      // A changed file keeps its new signature but needs independent call evidence.
      if(hash)await db.$queryRawUnsafe("SELECT public.auco_complete_call($1::uuid,$2::text)",target.processUuid,hash);
    }
    return saved;
  },{timeout:20000});
}

type Operation = Row & { creditoId: number; requestedByUserId: number };
async function advance(ctx:Context, operation:Operation, reserve?:(receipt: Receipt)=>Promise<Row>) {
  const start = !!reserve;
  const { source, phone } = ctx;
  const original = source.original;
  const signed = source.receipt;
  const keys = productionKeys();
  const draft:Prepared = {
    signer: { name:signed.fullName, identification:signed.documentNumber, email:signed.email, phone },
    fingerprint:signed.fingerprint, snapshot:signed.snapshot,
    render: async()=>{
      const bytes=Buffer.from(original.bytes,"base64");
      if(digest(bytes)!==original.sha)throw new ReissueError(stale);
      return { bytes,sha256:original.sha,folio:original.folio,fileName:original.name,...await signatureLayout(bytes) };
    },
  };
  const receipt = start ? undefined : openReceipt(operation);
  if (receipt && (receipt.channel!=="whatsapp" || receipt.destination || receipt.actorId!==operation.requestedByUserId ||
      receipt.fingerprint!==draft.fingerprint || receipt.phone!==phone)) throw new ReissueError(stale);
  await transition({
    row:{...operation,creditoId:null},actorId:operation.requestedByUserId,receipt,
    action:start?"whatsapp":"refresh",draft,
  },{
    api:createAucoCreditClient(keys),whatsapp:true,exactFaceName:true,
    authorize:async()=>{ if(!start) await confirmOrganization(keys); },
    save:async(target,state,data)=>{
      if(state==="SIGNED")return finishReissue(ctx,target,data);
      if(target.state!=="READY")return save(target,state,data,operation.creditoId);
      if(!reserve || state!=="FACE_RESERVED")throw new ReissueError(stale);
      return reserve(data);
    },
    alerted:async row=>(!!source.receipt.signatureDelivery &&
      (!source.receipt.emailSignature || !emailSignatureNoticeMatches(source.receipt.emailSignature,
        await emailFinishNoticeAt(prisma,source.row)))) ||
      (!!source.receipt.historicalEmailSignature &&
      await historicalEmailFinishNoticeAt(prisma,source.row,source.receipt)!==source.receipt.historicalEmailSignature.finishNoticeAt) ||
      await hasAlerts(prisma,source.row,source.receipt.faceRestart,source.receipt.folioRedirect,
      source.receipt.administrativeFace,source.receipt.signatureReactivation?.notices) || await hasAlerts(prisma,row),
    verify:verifyAucoPdf,
  });
}

export async function changeReissue(id:number, actor:Actor, body:ReissueAction) {
  if (!enabled()) throw new ReissueError(stale);
  const before=await load(prisma,id);
  if(!before)throw new ReissueError(stale);
  const lock=await tryAcquireSolicitudOperationLock(before.initial.id);
  if(!lock)throw new ReissueError("Hay una operación en curso. Actualiza el expediente.");
  try {
    const verify = (ctx: Context) => {
      const allowed=summary(ctx,actor);
      if(ctx.initial.id!==before.initial.id || !/^[a-f0-9]{64}$/.test(body.proof) ||
          !timingSafeEqual(Buffer.from(allowed.proof),Buffer.from(body.proof))) throw new ReissueError(stale);
      return allowed;
    };
    if(body.action==="refresh") {
      const ctx=await load(prisma,id);
      if(!ctx || !verify(ctx).canRefresh || !ctx.pending)throw new ReissueError(stale);
      await advance(ctx,ctx.pending);
    } else {
      if(!verify(before).canSend || !body.confirmed || body.reason.trim().length<5 || body.reason.length>500)
        throw new ReissueError(stale);
      await confirmOrganization(productionKeys());
      // READY exists only in memory until we can commit its first reservation.
      // The provider must never be contacted before that transaction commits.
      const operation: Operation = {
        processUuid:randomUUID(),draftId:before.initial.id,creditoId:id,requestedByUserId:actor.id,
        state:"READY",revision:0,sealed:null,completedAt:null,faceHash:null,docHash:null,ticketHash:null,mobileHash:null,
      };
      await advance(before,operation,receipt=>prisma.$transaction(async db=>{
        const ctx=await load(db,id,true);
        if(!ctx || !verify(ctx).canSend)throw new ReissueError(stale);
        const detail=await getCreditApprovalDetail(db,id,actor);
        if(detail.capabilities.correctionBlockedReason || !detail.document.available ||
          detail.document.processUuid!==ctx.current.processUuid || detail.review.revision!==ctx.credit.revision)
          throw new ReissueError(stale);
        if(!detail.callRecording.available)
          throw new ReissueError("No se pudo comprobar la grabación del expediente. Actualiza antes de enviar.");
        const [inserted]=await db.$queryRawUnsafe<ReissueRow[]>(`
          INSERT INTO public."AucoApprovalReissue"
            ("creditoId","draftId","previousProcessUuid","requestedByUserId","reason","sourceHash","processUuid")
          VALUES ($1,$2,$3::uuid,$4,$5,$6,$7::uuid) RETURNING *`,id,ctx.initial.id,ctx.current.processUuid,
          actor.id,body.reason,ctx.source.original.sha,operation.processUuid);
        if(!inserted)throw new ReissueError(stale);
        const audio=detail.callRecording.recording;
        if(audio){
          const [seal]=await db.$queryRawUnsafe<Array<{captured:boolean}>>(
            "SELECT public.auco_capture_call($1::uuid,$2::uuid,$3::integer,$4::text) AS captured",
            operation.processUuid,audio.id,detail.review.revision,detail.review.reviewHash);
          if(!seal?.captured)throw new ReissueError(stale);
        }
        return save(inserted,"FACE_RESERVED",receipt,id,db);
      },{timeout:20000}));
    }
    return await inspectAucoReissue(id,actor);
  } finally { await lock.release(); }
}

export async function reconcileReissue(hash:string,kind:"document"|"veriface") {
  if(!enabled() || !/^[a-f0-9]{64}$/.test(hash))return;
  const column=kind==="document"?"docHash":"faceHash";
  const [item]=await prisma.$queryRawUnsafe<Pick<ReissueRow,"draftId"|"creditoId"|"processUuid">[]>(`
    SELECT "draftId","creditoId","processUuid" FROM public."AucoApprovalReissue"
    WHERE "${column}"=$1 AND "state" IN ('FACE_PENDING','FACE_APPROVED','SIGN_PENDING')`,hash);
  if(!item)return;
  const lock=await tryAcquireSolicitudOperationLock(item.draftId);
  if(!lock)return;
  try {
    const ctx=await load(prisma,item.creditoId);
    if(ctx?.valid && ctx.pending?.processUuid===item.processUuid && active(ctx.pending.state) &&
        ctx.pending[column]===hash)await advance(ctx,ctx.pending);
  } finally { await lock.release(); }
}
