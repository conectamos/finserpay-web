import type { AucoCreditClient } from "./client";
import type { originalIdentityProof } from "./original-identity";
import type { AucoSummary } from "./summary";
import { readFinancingTermsSeal } from "@/lib/credit-amortization-contract";
import { creditRemissionFromSignedSnapshot } from "@/lib/credit-remission";
import { areReactivationRejectNotices, digest, emailSignatureEvidenceDigest, emailSignatureNoticeMatches, emailSignatureOfferProof, finalFaceNameParts, historicalEmailProofDigest, matchesAdministrativeFace, matchesEmailSignature, matchesEmailSignatureDelivery, matchesFinalFace, matchesGrant, matchesHistoricalEmailSignature, matchesManualFace, matchesPortalFace, newGrant, partialNameParts, validDocumentEmail, validSignatureEmail, type Receipt, type Row, type Phase, type PdfReview, type ReactivationRejectNotice, type HistoricalEmailSignatureReview } from "./record";
import { origin } from "./config";
import QRCode from "qrcode";

type Signer={name:string;identification:string;email:string;phone:string};
type Upload=Parameters<AucoCreditClient["uploadDocument"]>[0];
export type Action="share"|"refresh"|"redeem"|"continue"|"whatsapp";
export type Prepared={
  snapshot:Record<string,unknown>; signer:Signer; fingerprint:string;
  render:()=>Promise<{bytes:Buffer;sha256:string;folio:string;fileName:string;position:Upload["position"]}>;
};
type Port={
  api:AucoCreditClient; sdk?:string; whatsapp?:boolean;
  exactFaceName?:boolean;
  finalFaceNoticeAt?:(row:Row)=>Promise<number|null>;
  reportContactMismatch?:()=>void;
  originalIdentity?:typeof originalIdentityProof;
  finishConfirmed?:(row:Row)=>Promise<boolean>;
  emailFinishNoticeAt?:(row:Row)=>Promise<number|null|false>;
  reactivationNotices?:ReactivationRejectNotice[];
  historicalEmailAuthorization?:HistoricalEmailSignatureReview;
  recheckedBy?:number;
  save:(row:Row,state:Phase,receipt:Receipt)=>Promise<Row>;
  authorize:()=>Promise<void>;
  alerted:(row:Row)=>Promise<boolean>;
  verify:(url:string,original:Buffer,code:string,policy:"six-photo-v2",signer:Signer,onReview?:(reason:PdfReview)=>void,
    expectedEmail?:string,expectedPhone?:string)=>Promise<Buffer|null>;
};

export function summary(row:Row,receipt?:Receipt):AucoSummary {
  const seal=readFinancingTermsSeal(receipt?.snapshot.financialTermsSeal);
  const signed=row.state==="SIGNED" && !!receipt?.signed && !!receipt.identityAt && !!seal;
  const state=row.state==="SIGNED" && !signed?"REVIEW":row.state;
  const phone=receipt?.destination?.phone??receipt?.phone;
  return {
    provider:"AUCO",state,processUuid:row.processUuid,revision:row.revision,
    channel:receipt?.channel,
    ...(receipt?.signatureDelivery || receipt?.historicalEmailSignature ? {signatureChannel:"email" as const}:{}),
    ...(signed && receipt?.historicalEmailSignature ? {signatureChannelReconciled:true as const}:{}),
    ...(receipt?.channel==="whatsapp" && phone && /^\+573\d{9}$/.test(phone)?{phoneSuffix:phone.slice(-4)}:{}),
    signed,identityApproved:!!receipt?.identityAt && state!=="BLOCKED" && state!=="REVIEW",
    // Historical evidence is display-only. The delivery gate still needs current, verified evidence.
    ...((state==="REVIEW" || state==="BLOCKED") && receipt?.identityAt && !receipt.identityRejection &&
      receipt.original?.folio && receipt.signature && row.docHash ? {identityRecorded:true as const} : {}),
    ...(state === "BLOCKED" && receipt?.identityRejection?.reason === "INVALIDATED" ? {identityRejected:true as const} : {}),
    ...(state === "BLOCKED" && receipt?.channel === "whatsapp" && !receipt.identityRejection ? {canResume:true as const} : {}),
    mobileActive:!!receipt?.mobile && receipt.mobile.expires>Date.now() && !signed,
    ticketActive:!!receipt?.ticket && receipt.ticket.expires>Date.now(),
    verifying:state==="SIGN_PENDING" && !!receipt?.verifyingSince,
    folio:receipt?.original?.folio,
    ...(state==="REVIEW" && receipt?.pdfReview ? {pdfReview:receipt.pdfReview} : {}),
    ...(signed && seal?{financialTermsChecksum:seal.checksum,remission:creditRemissionFromSignedSnapshot(seal.snapshot)}:{}),
  };
}

type Result=AucoSummary & {
  qr?:string; mobileLink?:string; mobilePhone?:string; expiresAt?:number;
  frame?:{kind:"face";code:string;publicKey:string}|{kind:"sign";code:string};
  session?:{token:string;expires:number};
};
export async function transition(input:{
  row:Row; receipt?:Receipt; action:Action; actorId:number; draft:Prepared; token?:string;
  initialWhatsappDestination?:{phone:string;proof:string};
  initialEmailSignature?:{email:string;proof:string};
},ports:Port):Promise<Result> {
  const {draft,action,token}=input;
  let row=input.row;
  const receipt:Receipt=input.receipt?structuredClone(input.receipt):{
    actorId:input.actorId,startedAt:Date.now(),fingerprint:draft.fingerprint,snapshot:draft.snapshot,
    documentNumber:draft.signer.identification,fullName:draft.signer.name,
    email:draft.signer.email,phone:draft.signer.phone,
  };
  const current=()=>summary(row,receipt);
  if (input.initialEmailSignature && action!=="whatsapp") throw Error("AUCO_INPUT");
  const whatsapp=receipt.channel==="whatsapp";
  if (action==="whatsapp" && (!ports.whatsapp || row.state!=="READY" || input.receipt)) {
    if (whatsapp) return current();
    throw Error("AUCO_CONFLICT");
  }
  if (whatsapp && (!ports.whatsapp || !receipt.contactAuthorizedAt || action!=="refresh" ||
      receipt.ticket || receipt.mobile)) throw Error("AUCO_CONFLICT");
  if (action!=="whatsapp" && action!=="refresh" && !ports.sdk) throw Error("AUCO_DISABLED");
  const move=async(state:Phase,cause?:NonNullable<Receipt["reviewCause"]>["code"])=>{
    if (cause) receipt.reviewCause={revision:row.revision+1,code:cause};
    else delete receipt.reviewCause;
    if(state==="REVIEW"||state==="BLOCKED") {
      delete receipt.ticket;
      delete receipt.mobile;
    }
    row=await ports.save(row,state,receipt);
    return current();
  };
  const deadline=receipt.startedAt+86400000;
  const mobile=action==="redeem"||action==="continue";
  if(mobile&&!matchesGrant(token,action==="redeem"?receipt.ticket:receipt.mobile)) throw Error("AUCO_ACCESS");
  if(row.creditoId!==null || receipt.folioRedirect?.status==="RESERVED" ||
      ["SIGNED","BLOCKED","REVIEW","SIGN_RESERVED","FACE_RESERVED"].includes(row.state)) return current();
  if(receipt.fingerprint!==draft.fingerprint || receipt.documentNumber!==draft.signer.identification ||
      receipt.fullName!==draft.signer.name || receipt.phone!==draft.signer.phone || receipt.email!==draft.signer.email ||
      (receipt.signatureDelivery && !matchesEmailSignatureDelivery(row,receipt)) ||
      await ports.alerted(row)) return move("REVIEW");
  if(Date.now()>=deadline) return move("BLOCKED");
  if(receipt.destination && !whatsapp) return move("REVIEW");
  if (action==="whatsapp") {
    // The document binding uses this field even for a phone invitation.
    // Reject an unusable address before reserving a billable facial process.
    if (!validDocumentEmail(receipt.email) || !/^\+573\d{9}$/.test(receipt.phone)) throw Error("AUCO_INPUT");
    const alternate=input.initialWhatsappDestination;
    const emailSelection=input.initialEmailSignature;
    if (alternate && (!/^\+573\d{9}$/.test(alternate.phone) || alternate.phone===receipt.phone ||
        !/^[a-f0-9]{64}$/.test(alternate.proof))) throw Error("AUCO_INPUT");
    if (emailSelection && (!validSignatureEmail(emailSelection.email) || emailSelection.email!==receipt.email ||
        emailSelection.proof!==emailSignatureOfferProof(row,receipt.phone,receipt.email))) throw Error("AUCO_INPUT");
    await ports.authorize();
    receipt.channel="whatsapp";
    // The advisor attests permission to contact the customer. Only AUCO handles the OTP.
    receipt.contactAuthorizedAt=Date.now();
    if (emailSelection) receipt.signatureDelivery={channel:"email",actorId:input.actorId,
      authorizedAt:receipt.contactAuthorizedAt,sourceRevision:row.revision,email:receipt.email,
      registeredPhone:receipt.phone,proof:emailSelection.proof};
    if (alternate) receipt.destination={phone:alternate.phone,reference:row.processUuid,changes:[],
      initialAuthorization:{actorId:input.actorId,at:receipt.contactAuthorizedAt,registeredPhone:receipt.phone,
        authorizedPhone:alternate.phone,sameCustomer:true,destinationProof:alternate.proof}};
    await move("FACE_RESERVED");
    try {
      receipt.face=(await ports.api.createFace({reference:receipt.destination?.reference??row.processUuid,
        documentNumber:receipt.documentNumber,name:receipt.fullName,phone:receipt.destination?.phone??receipt.phone,channel:"whatsapp"})).code;
    } catch { return move("REVIEW"); }
    return move("FACE_PENDING");
  }
  const phone=receipt.destination?.phone??receipt.phone;
  const channel=whatsapp ? {channel:"whatsapp" as const,phone} : {};
  const person={reference:receipt.destination?.reference??row.processUuid,documentNumber:receipt.documentNumber,name:receipt.fullName,...channel};
  const frame=():Result=>{
    if(whatsapp) return current();
    if(row.state==="FACE_PENDING"&&receipt.face&&ports.sdk) return {...current(),frame:{kind:"face",code:receipt.face,publicKey:ports.sdk}};
    if(row.state==="SIGN_PENDING"&&receipt.signature && !receipt.verifyingSince) {
      return {...current(),frame:{kind:"sign",code:receipt.signature.code+receipt.signature.signerId}};
    }
    return current();
  };
  if(action==="share") {
    if(receipt.verifyingSince) return current();
    await ports.authorize();
    const {token:raw,grant}=newGrant(300000,deadline);
    const mobileLink=origin+"/auco/movil#"+raw;
    const qr=await QRCode.toDataURL(mobileLink,{width:360,margin:4,errorCorrectionLevel:"M"});
    delete receipt.mobile;
    receipt.channel="web";
    receipt.ticket=grant;
    await move(row.state === "READY" ? "SHARED" : row.state);
    return {...current(),qr,mobileLink,mobilePhone:receipt.phone,expiresAt:grant.expires};
  }

  // A signed URL, an iframe message or a webhook never substitutes the provider reads.
  async function readProvider<T>(pending:Promise<T>) {
    try { return await pending; }
    catch (error) {
      if (!(error instanceof Error) || !/^AUCO_(?:MISMATCH|SIGNER_CONFIG|SCHEMA|URL|INPUT)$/.test(error.message)) throw error;
      const contact = "code" in error && error.code==="AUCO_FACE_CONTACT_MISMATCH";
      if (contact) ports.reportContactMismatch?.();
      await move("REVIEW",contact ? "AUCO_FACE_CONTACT_MISMATCH" :
        error.message==="AUCO_MISMATCH" ? "PROVIDER_DATA_REVIEW" : "PROVIDER_FORMAT_REVIEW");
      return null;
    }
  }
  // The server rechecks the original source immediately before reservation
  // and before accepting the signed PDF. Never turn missing evidence into a match.
  const originalMatches=async()=>{
    const decision=receipt.surnameReview;
    if (decision?.method!=="DATACREDITO") return true;
    const assessmentId=receipt.snapshot.dataCreditoAssessmentId;
    if (!ports.originalIdentity || typeof assessmentId!=="string" ||
        draft.snapshot.dataCreditoAssessmentId!==assessmentId) return false;
    return decision.originalProof===await ports.originalIdentity(row.draftId, {
      assessmentId, documentNumber:receipt.documentNumber, fullName:receipt.fullName,
      registeredSurname:decision.registeredSurname,
    });
  };
  const checkFace=async()=>{
    if(!receipt.face) throw Error("AUCO_ORDER");
    if (receipt.faceRestart?.mixedCapture && (receipt.administrativeFace || receipt.manualFace || receipt.portalFace || receipt.surnameReview || receipt.partialFace)) {
      if (row.state!=="REVIEW") await move("REVIEW");
      return false;
    }
    if (receipt.administrativeFace) {
      const guardianReview = receipt.administrativeFace.guardianReview;
      const proof = receipt.contactAuthorizedAt
        ? await readProvider(receipt.administrativeFace.source === "AUCO_VALIDATED"
          ? ports.api.inspectProviderValidatedFace({ ...person, code: receipt.face }, receipt.contactAuthorizedAt,
            receipt.administrativeFace.reviewedAt, finalFaceNameParts(receipt.snapshot,receipt.fullName), false,
            receipt.destination?.approvedReconciliation?.manualValidation === true)
          : guardianReview
          ? receipt.administrativeFace.guardianPortalReview === true
            ? ports.api.inspectGuardianPortalFace({ ...person, code: receipt.face }, receipt.contactAuthorizedAt,
              guardianReview.validatedAt, guardianReview.blockedEventKey, guardianReview.validatedEventKey)
            : ports.api.inspectGuardianManualFace({ ...person, code: receipt.face }, receipt.contactAuthorizedAt,
              guardianReview.validatedAt, guardianReview.blockedEventKey, guardianReview.validatedEventKey)
          : receipt.administrativeFace.centralPortalReview === true
            ? ports.api.inspectCentralPortalValidatedMismatch({ ...person, code: receipt.face }, receipt.contactAuthorizedAt)
            : ports.api.inspectManualMismatchRestart({ ...person, code: receipt.face },
              receipt.contactAuthorizedAt, receipt.administrativeFace.attributed === true))
        : null;
      if (matchesAdministrativeFace(row, receipt, proof)) return true;
      if (row.state !== "REVIEW") await move("REVIEW");
      return false;
    }
    const previousFinal = receipt.finalFace;
    const newFinal = whatsapp && row.state === "FACE_PENDING" && !receipt.identityAt &&
      !receipt.manualFace && !receipt.administrativeFace && !receipt.portalFace && !receipt.surnameReview && !receipt.partialFace && !receipt.identityRejection;
    if (previousFinal || (newFinal && ports.finalFaceNoticeAt)) {
      const noticeAt = await ports.finalFaceNoticeAt?.(row) ?? null;
      if (previousFinal || noticeAt !== null) {
        const contactAt = receipt.contactAuthorizedAt;
        const parts = ports.exactFaceName || receipt.faceRestart?.mixedCapture ? undefined : finalFaceNameParts(receipt.snapshot, receipt.fullName);
        const proof = contactAt && noticeAt !== null && (!previousFinal || previousFinal.noticeAt === noticeAt)
          ? await readProvider(ports.api.inspectFinalFaceApproval({ ...person, code: receipt.face }, contactAt, noticeAt, parts,
              !!receipt.destination?.approvedReconciliation || !!receipt.faceRestart?.mixedCapture, !!receipt.destination?.approvedReconciliation))
          : null;
        const finalFace = previousFinal ?? (proof && noticeAt !== null ? { ...proof, noticeAt } : null);
        if (finalFace && matchesFinalFace(row,
          previousFinal ? receipt : { ...receipt, finalFace, identityAt: finalFace.approvedAt }, proof)) {
          if (!previousFinal) {
            receipt.finalFace = finalFace;
            receipt.identityAt = finalFace.approvedAt;
            await move("FACE_APPROVED");
          }
          return true;
        }
        if (row.state !== "REVIEW") await move("REVIEW","FACE_PROOF_REVIEW");
        return false;
      }
    }
    // The authorized fresh capture after mixed failures can advance only
    // from its own canonical automatic approval and complete evidence.
    if (receipt.faceRestart?.mixedCapture) {
      if (row.state!=="FACE_PENDING" && row.state!=="REVIEW") await move("REVIEW");
      return false;
    }
    if (receipt.portalFace) {
      const proof = receipt.contactAuthorizedAt ? await readProvider(ports.api.inspectPortalApprovedFace(
        { ...person, code: receipt.face }, receipt.contactAuthorizedAt, receipt.portalFace.approvedNoticeAt,
      )) : null;
      if (matchesPortalFace(row, receipt, proof)) return true;
      if (row.state !== "REVIEW") await move("REVIEW");
      return false;
    }
    if (receipt.manualFace) {
      // A resolved webhook alone cannot authorize either dispatch or delivery.
      // Re-read the same manual decision and bind its proof to the sealed receipt.
      const { eventKey, captureBlockKey } = receipt.manualFace;
      const proof = await readProvider(ports.api.inspectManualFace({ ...person, code: receipt.face },
        captureBlockKey !== undefined ? { eventKey, captureBlockKey } : undefined));
      if (matchesManualFace(row, receipt, proof)) return true;
      if (row.state !== "REVIEW") await move("REVIEW");
      return false;
    }
    const decision = receipt.surnameReview;
    if (decision && (!whatsapp || !/^[a-f0-9]{64}$/.test(decision.digest) ||
        (decision.reason!==undefined && (decision.method!=="DATACREDITO" ||
          !["SELFIE_RETRY","GIVEN_NAME_OCR","SINGLE_NAME_OCR"].includes(decision.reason) ||
          (decision.reason==="SINGLE_NAME_OCR"
            ? (!Number.isSafeInteger(decision.noticeAt) || await ports.finalFaceNoticeAt?.(row)!==decision.noticeAt)
            : decision.registeredSurname!==decision.readSurname))) ||
        (decision.method==="DATACREDITO"
          ? (!ports.originalIdentity || !/^[a-f0-9]{64}$/.test(decision.originalProof) || "actorId" in decision)
          : ((decision.method!==undefined && decision.method!=="ANALYST") ||
             !Number.isSafeInteger(decision.actorId) || decision.actorId <= 0)) ||
        !Number.isSafeInteger(decision.sourceRevision) || decision.sourceRevision < 1 || decision.sourceRevision >= row.revision ||
        !Number.isSafeInteger(decision.reviewedAt) || decision.reviewedAt < receipt.startedAt ||
        decision.reviewedAt >= deadline)) {
      await move("REVIEW");
      return false;
    }
    const parts = whatsapp && !decision && !ports.exactFaceName
      ? partialNameParts(receipt.snapshot, receipt.fullName) : undefined;
    const previousDirect = receipt.directFace;
    const directCheck = whatsapp && !decision && !receipt.partialFace && (!receipt.identityAt || previousDirect)
      ? { contactAt: receipt.contactAuthorizedAt!, observedAt: previousDirect?.observedAt,
          nameParts: ports.exactFaceName ? undefined : finalFaceNameParts(receipt.snapshot, receipt.fullName) }
      : undefined;
    if (previousDirect && (!directCheck || !receipt.identityAt || !Number.isSafeInteger(previousDirect.observedAt))) {
      await move("REVIEW");
      return false;
    }
    const face=await readProvider(ports.api.getFace({
      ...(directCheck ? { directCheck } : {}),
      ...person,code:receipt.face,...(decision ? { surnameReviewDigest: decision.digest,
        ...(decision.reason==="SELFIE_RETRY"?{selfieRetry:true}:{}),
        ...(decision.reason==="SINGLE_NAME_OCR"?{singleNameOcr:true}:{}),
        ...(decision.reason==="GIVEN_NAME_OCR"?{givenNameOcr:true}:{}) } : {}),
      ...(parts ? { partialNameParts: parts } : {}),
    }));
    if(!face) return false;
    if(face.status==="INPROGRESS"&&row.state==="FACE_PENDING") return false;
    if(face.status!=="APPROVED") {
      await move(["INVALIDATED","BLOCKED","EXPIRED"].includes(face.status)?"BLOCKED":"REVIEW",
        face.status==="EXPIRED"?"FACE_INVITATION_EXPIRED":face.status==="BLOCKED"?"FACE_BLOCKED":"FACE_PROOF_REVIEW");
      return false;
    }
    const at="approvedAt" in face ? face.approvedAt : undefined;
    if(typeof at!=="number"||!Number.isSafeInteger(at)||at<receipt.startedAt||at>Date.now()+60000||
        (decision && at !== decision.approvedAt) || (receipt.identityAt && at!==receipt.identityAt)) {
      await move("REVIEW");
      return false;
    }
    const proof = "partialNameDigest" in face ? face.partialNameDigest : undefined;
    const direct = "directFace" in face ? face.directFace : undefined;
    if (previousDirect && (previousDirect.digest !== direct?.digest || previousDirect.observedAt !== direct?.observedAt) ||
        direct && (!directCheck || proof || !/^[a-f0-9]{64}$/.test(direct.digest) ||
          !Number.isSafeInteger(direct.observedAt) || direct.observedAt < directCheck.contactAt ||
          direct.observedAt >= deadline || direct.observedAt > Date.now()+60_000 || at > direct.observedAt+60_000 ||
          !row.faceHash || row.faceHash !== digest("veriface:" + receipt.face))) {
      await move("REVIEW");
      return false;
    }
    const previousPartial = receipt.partialFace;
    if (previousPartial ? !parts || previousPartial.digest !== proof || previousPartial.approvedAt !== at ||
        receipt.identityAt !== at || !proof || !/^[a-f0-9]{64}$/.test(proof)
      : proof !== undefined && (!parts || !!receipt.identityAt || !/^[a-f0-9]{64}$/.test(proof))) {
      await move("REVIEW");
      return false;
    }
    if(!receipt.identityAt) {
      receipt.identityAt=at;
      if (proof) receipt.partialFace={digest:proof,approvedAt:at};
      if (direct) receipt.directFace=direct;
      await move("FACE_APPROVED");
    }
    return true;
  };

  if(action==="redeem") {
    const session=newGrant(1800000,deadline);
    delete receipt.ticket;
    receipt.mobile=session.grant;
    receipt.consentAt=Date.now();
    if(row.state==="SHARED") {
      await ports.authorize();
      // Reservation commits before the remote POST. Ambiguous replies are never replayed.
      await move("FACE_RESERVED");
      try {
        receipt.face=(await ports.api.createFace(person)).code;
      } catch {return move("REVIEW")}
      await move("FACE_PENDING");
    } else await move(row.state);
    return {...frame(),session:{token:session.token,expires:session.grant.expires}};
  }

  if(!receipt.face) return current();
  if(row.state==="FACE_PENDING") {
    if(!await checkFace()) return mobile?frame():current();
  }
  // WhatsApp has an explicit dispatch mandate from the advisor. A QR always requires the phone.
  if(row.state==="FACE_APPROVED" && (whatsapp ? action==="refresh" : action==="continue")) {
    if(!await checkFace())return current();
    await ports.authorize();
    const folio=await draft.render();
    const expected=readFinancingTermsSeal(receipt.snapshot.financialTermsSeal);
    const now=readFinancingTermsSeal(draft.snapshot.financialTermsSeal);
    if(!expected||!now||expected.checksum!==now.checksum||folio.folio!==expected.snapshot.folio||
        digest(folio.bytes)!==folio.sha256||(!whatsapp&&!matchesGrant(token,receipt.mobile))||
        !await originalMatches()||Date.now()>=deadline||await ports.alerted(row)) return move("REVIEW","CONTRACT_BINDING_REVIEW");
    receipt.original={folio:folio.folio,name:folio.fileName,bytes:folio.bytes.toString("base64"),sha:folio.sha256};
    await move("SIGN_RESERVED");
    try {
      receipt.signature=await ports.api.uploadDocument({...person,phone,email:receipt.email,
        ...(receipt.signatureDelivery?{signatureChannel:"email" as const}:{}),
        pdf:folio.bytes,documentName:folio.fileName,position:folio.position});
    } catch {return move("REVIEW")}
    if (receipt.folioRedirect?.sourceDocHash===digest("document:"+receipt.signature.code)) {
      delete receipt.signature;
      return move("REVIEW");
    }
    if(receipt.signature.signerId.length!==2 && !(whatsapp && receipt.signature.signerId===""))return move("REVIEW");
    await move("SIGN_PENDING");
    return frame();
  }
  if(row.state!=="SIGN_PENDING") return current();
  const {original,signature}=receipt;
  if(!original||!signature||!receipt.identityAt) return move("REVIEW");
  const emailReview=ports.historicalEmailAuthorization;
  if (emailReview) {
    if (!whatsapp || receipt.signatureDelivery || !receipt.finalFace || !ports.finishConfirmed || ports.reactivationNotices ||
        receipt.signatureReactivation || receipt.historicalEmailSignature || receipt.priorRejection ||
        receipt.identityRejection || !signature.signerId || emailReview.email!==receipt.email ||
        emailReview.sourceRevision!==row.revision || !await ports.finishConfirmed(row)) return move("REVIEW");
    const inspected=await readProvider(ports.api.inspectHistoricalEmailSignature({...person,...signature,
      phone,email:receipt.email,originalSha256:original.sha},receipt.identityAt));
    if (!inspected || inspected.digest!==emailReview.digest || historicalEmailProofDigest(row,receipt,emailReview)!==emailReview.digest ||
        historicalEmailProofDigest(row,receipt,inspected)!==inspected.digest) return move("REVIEW");
    if (!await checkFace()) return current();
    const source=Buffer.from(original.bytes,"base64");
    if (digest(source)!==original.sha || !await originalMatches()) return move("REVIEW");
    delete receipt.pdfReview;
    const pdf=await ports.verify(inspected.url,source,signature.code,"six-photo-v2",draft.signer,
      reason=>{receipt.pdfReview=reason;},receipt.email);
    if (!pdf || !await originalMatches() || !await ports.finishConfirmed(row) || await ports.alerted(row)) return move("REVIEW");
    delete receipt.pdfReview;
    const signed={bytes:pdf.toString("base64"),sha:digest(pdf),at:Date.now()};
    if (!matchesHistoricalEmailSignature({...row,revision:row.revision+1},
      {...receipt,signed,historicalEmailSignature:emailReview})) return move("REVIEW");
    receipt.signed=signed;
    receipt.certificateOtp="email";
    receipt.historicalEmailSignature=emailReview;
    delete receipt.ticket;
    delete receipt.verifyingSince;
    return move("SIGNED");
  }
  const emailDelivery=!!receipt.signatureDelivery;
  if (emailDelivery && (ports.reactivationNotices || receipt.emailSignature || receipt.signatureReactivation||
      receipt.historicalEmailSignature || receipt.priorRejection || receipt.signatureTimeline)) return move("REVIEW");
  const result=await readProvider(ports.api.getDocument({...person,...signature,phone,email:receipt.email,originalSha256:original.sha,
    ...(emailDelivery?{signatureChannel:"email" as const}:{}),
    ...(ports.reactivationNotices?{forReactivation:true}:{})}));
  if(!result)return current();
  if (whatsapp && result.signerId) {
    if (!/^[\w-]{2}$/.test(result.signerId) || (signature.signerId && signature.signerId!==result.signerId)) return move("REVIEW");
    if (!signature.signerId) {
      signature.signerId=result.signerId;
      await move("SIGN_PENDING");
    }
  }
  const staleRejection=!!ports.reactivationNotices && result.status==="FINISH" && result.signerStatus==="REJECT";
  if(result.signerStatus==="BLOCK" || (result.signerStatus==="REJECT" && !staleRejection) ||
      ["REJECTED","EXPIRED"].includes(result.status))return move("BLOCKED",result.status==="EXPIRED"?"SIGN_EXPIRED":
        result.signerStatus==="BLOCK"?"SIGN_BLOCKED":"SIGN_REJECTED");
  if(result.status==="REVIEW"||result.signerStatus==="REVIEW") return move("REVIEW");
  const wait=async()=>{
    if(!receipt.verifyingSince) {
      receipt.verifyingSince=Date.now();
      await move("SIGN_PENDING");
    }
    return Date.now()-receipt.verifyingSince>10*60000?move("REVIEW"):current();
  };
  if(result.status==="CREATED"&&result.signerStatus!=="FINISH"&&!receipt.verifyingSince) return mobile?frame():current();
  if(result.status!=="FINISH"||(result.signerStatus!=="FINISH"&&!staleRejection)||!result.url)return wait();
  if (!signature.signerId) return wait();
  const trail=await readProvider(ports.api.getRoadmap({...signature,...channel,
    ...(receipt.reactivationRequest?{reactivation:receipt.reactivationRequest.outcome}:{}),
    ...(emailDelivery?{signatureChannel:"email" as const,email:receipt.email,requireRoadmapPhone:result.requireRoadmapPhone}:{}),
    ...(whatsapp ? {identityAt:receipt.identityAt} : {})}));
  if(!trail)return current();
  if(trail.review)return move("REVIEW","SIGN_TRAIL_REVIEW");
  if(!trail.signed)return wait();
  let emailProof:Receipt["emailSignature"];
  if (emailDelivery) {
    const timeline=trail.emailSignature;
    if (!timeline || trail.priorRejection || !ports.emailFinishNoticeAt ||
        ![timeline.notifiedAt,timeline.readAt,timeline.signedAt].every(Number.isSafeInteger) ||
        !(receipt.identityAt<timeline.notifiedAt && timeline.notifiedAt<timeline.readAt && timeline.readAt<timeline.signedAt)) return move("REVIEW");
    const finishNoticeAt=await ports.emailFinishNoticeAt(row);
    if (finishNoticeAt===false) return move("REVIEW");
    const directVerifiedAt=finishNoticeAt===null?Date.now():undefined;
    if (timeline.signedAt>(finishNoticeAt??directVerifiedAt!)+60_000) return move("REVIEW");
    emailProof={...timeline,digest:emailSignatureEvidenceDigest(row,receipt,timeline),finishNoticeAt,
      ...(directVerifiedAt?{directVerifiedAt}:{})};
  }
  if (trail.afterExpiry) {
    const {reactivatedAt,notifiedAt,readAt,signedAt}=trail;
    const notices=ports.reactivationNotices;
    if (!whatsapp || !notices || !areReactivationRejectNotices(row,receipt,notices) || notices[0].status!=="EXPIRED" ||
        receipt.reactivationRequest?.outcome!=="EXPIRED" || !ports.finishConfirmed || result.signerStatus!=="FINISH" ||
        !(receipt.identityAt<notices[0].noticeAt && notices[0].noticeAt<reactivatedAt && reactivatedAt<notifiedAt &&
          notifiedAt<readAt && readAt<signedAt)) return move("REVIEW");
    if (!await ports.finishConfirmed(row)) return wait();
    receipt.signatureReactivation={notices,sourceRevision:row.revision,expiredAt:notices[0].noticeAt,reactivatedAt,
      notifiedAt,readAt,signedAt,providerSignerStatus:"FINISH",...(result.hash?{providerDocumentHash:result.hash}:{})};
  } else if (ports.reactivationNotices || trail.reactivatedAt!==undefined || receipt.reactivationRequest) {
    const {rejectedAt,lastRejectedAt,reactivatedAt,notifiedAt,readAt,signedAt}=trail;
    const notices=ports.reactivationNotices;
    if (!notices || !trail.priorRejection || !areReactivationRejectNotices(row,receipt,notices) || !whatsapp ||
        notices[0].status==="EXPIRED" ||
        (result.hash!==undefined && !/^[a-zA-Z0-9_+/=-]{1,256}$/.test(result.hash)) ||
        (result.signerStatus!=="FINISH" && result.signerStatus!=="REJECT") ||
        !rejectedAt || !lastRejectedAt || !reactivatedAt || !notifiedAt || !readAt || !signedAt ||
        !(receipt.identityAt<rejectedAt && rejectedAt<=lastRejectedAt && lastRejectedAt<reactivatedAt &&
          reactivatedAt<notifiedAt && notifiedAt<readAt && readAt<signedAt) ||
        (notices.length===1)!==(rejectedAt===lastRejectedAt) || notices.some(notice=>
          notice.noticeAt<rejectedAt-60_000 || notice.noticeAt>reactivatedAt+60_000)) return move("REVIEW");
    receipt.signatureReactivation={notices,sourceRevision:row.revision,rejectedAt,lastRejectedAt,reactivatedAt,
      notifiedAt,readAt,signedAt,providerSignerStatus:result.signerStatus,
      ...(result.hash?{providerDocumentHash:result.hash}:{})};
  }
  if(trail.priorRejection) {
    const {rejectedAt,readAt,signedAt}=trail;
    if(!whatsapp || !ports.finishConfirmed || !rejectedAt || !readAt || !signedAt ||
       !(receipt.identityAt<rejectedAt && rejectedAt<readAt && readAt<signedAt))return move("REVIEW");
    if(!await ports.finishConfirmed(row))return wait();
    receipt.priorRejection=true;
    receipt.signatureTimeline={rejectedAt,readAt,signedAt};
  }
  if(!await checkFace())return current();
  const source=Buffer.from(original.bytes,"base64");
  if(digest(source)!==original.sha)return move("REVIEW");
  delete receipt.pdfReview;
  const reviewPdf=(reason:PdfReview)=>{receipt.pdfReview=reason;};
  const pdf=emailDelivery
    ? await ports.verify(result.url,source,signature.code,"six-photo-v2",draft.signer,reviewPdf,receipt.email)
    : await ports.verify(result.url,source,signature.code,"six-photo-v2",draft.signer,reviewPdf,undefined,whatsapp?phone:undefined);
  if(!pdf || !await originalMatches() || await ports.alerted(row))return move("REVIEW");
  delete receipt.pdfReview;
  const signed={bytes:pdf.toString("base64"),sha:digest(pdf),at:Date.now()};
  if (emailDelivery) {
    if (!emailProof || !ports.emailFinishNoticeAt || !emailSignatureNoticeMatches(emailProof,await ports.emailFinishNoticeAt(row)) ||
        !matchesEmailSignature({...row,revision:row.revision+1},{...receipt,signed,emailSignature:emailProof})) return move("REVIEW");
    receipt.emailSignature=emailProof;
    receipt.certificateOtp="email";
  } else if (whatsapp) {
    if (trail.signedAt!==undefined && (!Number.isSafeInteger(trail.signedAt) || trail.signedAt<=receipt.identityAt ||
        trail.signedAt>signed.at+60_000)) return move("REVIEW");
    if (!trail.priorRejection && trail.signedAt!==undefined) receipt.providerSignedAt=trail.signedAt;
    receipt.certificateOtp="phone";
  }
  receipt.signed=signed;
  delete receipt.ticket;
  delete receipt.verifyingSince;
  // Keep the short-lived cookie lookup for a phone that returns after the webhook.
  return move("SIGNED");
}
