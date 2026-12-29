import "server-only";
import { inspectAucoAdministrativeReview } from "./admin-face-review";
import { analystDestination } from "./analyst-destination";
import { inspectAnalystSurname } from "./analyst-surname";
import { inspectAucoApprovedContact } from "./approved-contact";
import { createAucoCreditClient, type AucoCreditClient } from "./client";
import { productionKeys } from "./config";
import { inspectAucoFaceRestart } from "./face-restart";
import { inspectAucoFolioRedirect } from "./folio-redirect";
import { inspectAucoHistoricalEmail } from "./historical-email-signature";
import { planAucoOperations, toolsForAucoPreview, type AucoPreview, type AucoTool } from "./operations-control";
import { readAucoOperationsContext, sameAucoOperationsContext } from "./operations-diagnosis";
import { inspectAucoPortalEvidence } from "./portal-evidence";
import { digest, fingerprint } from "./record";
import { inspectAucoReactivation } from "./signature-reactivation";
import { inspectAucoSignatureReminder } from "./signature-reminder";

type Context = Awaited<ReturnType<typeof readAucoOperationsContext>>;
type Actor = { id:number; central:boolean; nominalReview:boolean };
type Offer = {
  available:boolean; canSend?:boolean; guardianReview?:boolean; allowAlternatePhone?:boolean;
  manualValidation?:boolean; signatureChannel?:string;
  review?:string; reason?:string; proof?:string; suffix?:string; emailMasked?:string;
};

// Only the existing eligibility checks. Do not call any revalidation, image,
// draft update or send endpoint here. No offer or credential leaves this scope.
async function inspect(tool:Exclude<AucoTool,"initial">,id:number,actor:Actor,api:AucoCreditClient):Promise<Offer> {
  switch (tool) {
    case "contact": return inspectAucoApprovedContact(id,actor.id,api);
    case "manual": case "guardian": return inspectAucoAdministrativeReview(id,actor.id,api);
    case "portal": return inspectAucoPortalEvidence(id,actor.id,api);
    case "surname": return inspectAnalystSurname(id,actor.id,api);
    case "capture": return inspectAucoFaceRestart(id,actor.id,actor.nominalReview,api);
    case "remind": return inspectAucoSignatureReminder(id,actor.id,api);
    case "redirect": return inspectAucoFolioRedirect(id,actor.id,api);
    case "reactivate": return inspectAucoReactivation(id,actor.id,api);
    case "email": return inspectAucoHistoricalEmail(id,actor.id,api);
  }
}

function boundInput({row,receipt}:Context) {
  if (row.step!==4 || !receipt?.face || receipt.channel!=="whatsapp" || row.ticketHash || row.mobileHash ||
      receipt.identityRejection || receipt.fingerprint!==fingerprint(row) ||
      receipt.documentNumber!==row.clienteDocumento || receipt.snapshot.clienteDocumento!==receipt.documentNumber ||
      receipt.snapshot.clienteNombre!==receipt.fullName || digest("veriface:"+receipt.face)!==row.faceHash) return null;
  if (row.docHash && (!receipt.original || !receipt.signature || digest("document:"+receipt.signature.code)!==row.docHash)) return null;
  const phone=receipt.destination?.phone ?? receipt.phone;
  const reference=receipt.destination?.reference ?? row.processUuid;
  if (!/^\+573\d{9}$/.test(phone) || !reference) return null;
  return {reference,documentNumber:receipt.documentNumber,name:receipt.fullName,phone,channel:"whatsapp" as const};
}

async function readProvider(context:Context,api:AucoCreditClient,view:AucoPreview,input:NonNullable<ReturnType<typeof boundInput>>) {
  const {row,receipt}=context;
  if (!receipt?.face) throw Error("AUCO_MISMATCH");
  if (!row.docHash) {
    const face=await api.previewFace({...input,code:receipt.face});
    view.status=face.status;
    view.attempts=face.attempts;
    view.contact=face.contact;
    return;
  }
  if (!receipt.original || !receipt.signature) throw Error("AUCO_MISMATCH");
  const doc=await api.getDocument({...input,...receipt.signature,email:receipt.email,originalSha256:receipt.original.sha,
    ...(receipt.signatureDelivery?{signatureChannel:"email" as const}:{}),
    ...(receipt.reactivationRequest?{forReactivation:true}:{})});
  view.status=doc.status==="FINISH" ? "FINISH" : doc.signerStatus==="FINISH" ? "SIGN_RECORDED"
    : doc.status==="EXPIRED" ? "EXPIRED"
    : doc.status==="REJECTED" || doc.signerStatus==="REJECT" ? "REJECTED"
    : doc.signerStatus==="BLOCK" ? "SIGN_BLOCKED" : doc.status==="CREATED" ? "CREATED" : "UNKNOWN";
}

function applicable(tool:AucoTool,context:Context,view:AucoPreview) {
  const {row,receipt}=context;
  switch(tool) {
    case "contact": return row.state==="REVIEW" && row.revision===3 && view.contact==="DIFFERENT" &&
      (view.status==="APPROVED" || view.status==="VALIDATED");
    case "portal": return !!receipt?.faceRestart?.additionalCapture && view.status==="APPROVED";
    case "manual": case "guardian": return view.status==="VALIDATED";
    case "surname": return view.status==="APPROVED" && view.contact==="MATCH";
    case "remind": case "redirect": return view.status==="CREATED";
    case "reactivate": return !row.documentFinished && (view.status==="REJECTED" || view.status==="EXPIRED");
    case "email": return row.state==="REVIEW" && row.documentFinished;
    case "initial": return row.state==="READY";
    case "capture": return view.contact==="MATCH" && view.status!=="UNKNOWN" &&
      (view.status!=="INVALIDATED" || context.diagnosis.code==="IDENTITY_INVALIDATION");
  }
}

// The client receives only closed status values and safe operational guidance.
// Only these two inspectors have local fixed messages relevant to the operator.
function message(tool:AucoTool,offer:Offer) {
  const text=offer.reason;
  return (tool==="capture" || tool==="remind") && typeof text==="string" && text.length<=250 &&
    !/(?:\d[\s.-]*){5}|[a-z0-9_-]{32}|https?:|@/i.test(text) ? text : null;
}

export async function previewAucoOperations(id:number,actor:Actor,signal:AbortSignal) {
  const context=await readAucoOperationsContext(id,undefined,actor.central);
  const {diagnosis:{code,control},row}=context;
  const plan=planAucoOperations(control,code,true);
  if (!plan.check && !plan.tools.length || control.paused || signal.aborted) return null;
  const view:AucoPreview={draftId:id,revision:control.revision,code,status:"UNKNOWN",attempts:null,
    contact:"UNKNOWN",alternate:false,tools:[],partial:false,reason:null};
  if (row.state==="READY") {
    const offer=await analystDestination(id,actor.id,true);
    view.status="LOCAL";
    if (plan.tools.includes("initial") && offer.available && offer.canSend && /^[a-f0-9]{64}$/.test(offer.proof??"") &&
        /^\d{4}$/.test(offer.suffix??"")) view.tools.push("initial");
    return await sameAucoOperationsContext(row) && !signal.aborted ? view : null;
  }
  const input=boundInput(context);
  if (!input) return null;
  const api=createAucoCreditClient(productionKeys(),{preview:true,signal});
  try {
    await readProvider(context,api,view,input);
    view.partial=view.status==="UNKNOWN";
  } catch (error) {
    // A historical change to e-mail may fail the original WhatsApp binding.
    // Only its dedicated inspector may reconcile the signed document.
    view.partial=true;
    if (error instanceof Error && error.message==="AUCO_MISMATCH")
      view.reason="Los datos que informa AUCO difieren del expediente. Comprueba la identidad y el canal autorizado.";
  }
  // Serial inspection bounds DB pressure. The preview client makes at most
  // one GET per resource/code and is discarded at the end of the request.
  for (const tool of toolsForAucoPreview(plan,control,view)) {
    if (signal.aborted) return null;
    if (tool==="initial" || !applicable(tool,context,view)) continue;
    if (tool==="contact" && (!actor.central || !actor.nominalReview)) continue;
    if (tool==="capture" && (view.partial || view.tools.length)) continue;
    if (tool==="redirect" && view.partial) continue;
    try {
      const offer=await inspect(tool,id,actor,api);
      if (tool==="contact" && (view.status==="VALIDATED"
        ? offer.manualValidation!==true || offer.signatureChannel==="email"
        : offer.manualValidation!==undefined)) continue;
      if (offer.available!==true ||
          (tool==="capture" && plan.mixedOnly && offer.review!=="MIXED_CAPTURE")) {
        view.reason??=message(tool,offer);
        continue;
      }
      const validProof=typeof offer.proof==="string" &&
        /^\d{13}\.[a-f0-9]{64}$/.test(offer.proof) && Number(offer.proof.slice(0,13))>Date.now();
      if (!validProof ||
          (tool==="email"?!offer.emailMasked:!/^\d{4}$/.test(offer.suffix??""))) {
        view.partial=true;
        continue;
      }
      if (tool==="capture") view.alternate=offer.allowAlternatePhone===true;
      if (tool==="email") {
        view.status="FINISH";
        view.reason=null;
        view.partial=false;
      }
      if (tool==="manual" || tool==="guardian") view.tools.push(offer.guardianReview?"guardian":"manual");
      else view.tools.push(tool);
    } catch {
      view.partial=true;
    }
  }
  if (signal.aborted || !await sameAucoOperationsContext(row)) return null;
  return signal.aborted ? null : view;
}
