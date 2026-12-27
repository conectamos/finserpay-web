import type {CanonicalOfficialPorts} from './delivery-status-canonical-reader'

type Tx=Parameters<CanonicalOfficialPorts['readPrivateDraft']>[0]
type Context=Parameters<CanonicalOfficialPorts['readPrivateDraft']>[1]
type PrismaReadPort={$queryRawUnsafe<T>(statement:string,...parameters:unknown[]):Promise<T>}
type ReceiptRow={kind:string;case_ref:string;subject_ref:string;ally_id:number;issued_at:Date|string;expires_at:Date|string;state:string;proof_source:string;key_id:string;payload_digest:string;signature:string;sealed:unknown}
type OfficialModules={
  readCreditImeiConfirmation:CanonicalOfficialPorts['readImeiConfirmation'];
  getAucoEvidenceForDraft(id:number,db:PrismaReadPort):ReturnType<CanonicalOfficialPorts['readAucoEvidence']>;
  getAucoEvidenceForCredit(id:number,db:PrismaReadPort):ReturnType<CanonicalOfficialPorts['readAucoEvidence']>;
  verifyAucoContract(evidence:Awaited<ReturnType<CanonicalOfficialPorts['readAucoEvidence']>>,expected:{draftId:number;creditId:number|null;document:string;imei:string}):boolean;
  readIphoneEnrollmentReviewForDelivery(input:{solicitudId:number;document:string;imei:string;creditId:number|null},db:PrismaReadPort):ReturnType<CanonicalOfficialPorts['readEnrollmentReview']>;
  sanitizeIphoneDeliveryEvidenceDataUrl:CanonicalOfficialPorts['sanitizePhoto'];
  providerSubject(kind:string,value:unknown):string;
  openVerifiedProviderReceipt(record:{metadata:Record<string,unknown>;signature:string;sealed:unknown},now:Date):unknown;
  digestOpaque(value:unknown):string;
  reuseConsentVersion:string;
  reuseConsentDigest:string;
}
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
const iso=(v:Date|string)=>new Date(v).toISOString()
const object=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{}
const text=(v:unknown)=>typeof v==='string'?v:''
const photos=(payload:Record<string,unknown>)=>['contratoCedulaFrenteDataUrl','contratoCedulaRespaldoDataUrl','iphoneSelfieCedulaDataUrl','fotoEntregaDataUrl','fotoRemisionDataUrl'].map(key=>text(payload[key]))

/** Official app read functions are intentionally invoked using the same
 * read-only transaction. No setup, mutation, provider call, raw material
 * returned to MOVIL, or fallback to an operator's checkbox. */
export function createOfficialDeliveryCanonicalPorts(modules:OfficialModules,clock=()=>new Date()):CanonicalOfficialPorts{
  const dbView=(tx:Tx):PrismaReadPort=>({async $queryRawUnsafe<T>(statement:string,...parameters:unknown[]){
    if(!/^\s*(SELECT|WITH)\b/i.test(statement))throw Error('Lectura canónica no disponible.')
    return (await tx.query(statement,parameters)).rows as T
  }})
  async function signedReceipt(tx:Tx,kind:string,subjectRef:string,caseRef:string,allyId:number,now:Date){
    const rls=(await tx.query<{active:boolean}>("SELECT row_security_active('finser_movil_capture.provider_proof_receipt') AS active")).rows[0]
    if(rls?.active!==true)return null
    await tx.query("SELECT set_config('finser_movil_capture.ally_id',$1,true)",[String(allyId)])
    const result=await tx.query<ReceiptRow>('SELECT kind,case_ref,subject_ref,ally_id,issued_at,expires_at,state,proof_source,key_id,payload_digest,signature,sealed FROM finser_movil_capture.provider_proof_receipt WHERE kind=$1 AND subject_ref=$2 AND case_ref=$3 AND ally_id=$4 ORDER BY issued_at DESC LIMIT 1',[kind,subjectRef,caseRef,allyId])
    const row=result.rows[0];if(!row||row.kind!==kind||row.subject_ref!==subjectRef||row.case_ref!==caseRef||Number(row.ally_id)!==allyId||row.state!=='active'||row.proof_source!=='institutional-verified'||!hash(row.payload_digest))return null
    const expiresAt=iso(row.expires_at),metadata={kind,caseRef,subjectRef,allyId,issuedAt:iso(row.issued_at),expiresAt,state:row.state,source:row.proof_source,keyId:row.key_id,payloadDigest:row.payload_digest}
    const value=modules.openVerifiedProviderReceipt({metadata,signature:row.signature,sealed:row.sealed},now)
    return value?{value:object(value),metadata}:null
  }
  return {
    readImeiConfirmation:modules.readCreditImeiConfirmation,
    sanitizePhoto:modules.sanitizeIphoneDeliveryEvidenceDataUrl,
    async readPrivateDraft(tx,context){
      const s=context.scope,result=await tx.query<Record<string,unknown>>(`SELECT b.id,b."clienteDocumento",b.imei,b.payload,b."dataCreditoAssessmentId",b."closedAt",c.id credit_id,c.estado credit_state,c."deliverableReady",c."contratoSnapshot",c."contratoCedulaFrenteDataUrl",c."contratoCedulaRespaldoDataUrl",c."iphoneSelfieCedulaDataUrl",c."fotoEntregaDataUrl",c."fotoRemisionDataUrl" FROM public."CreditoBorrador" b JOIN public."DataCreditoAssessment" a ON a.id=b."dataCreditoAssessmentId" AND a."aliadoId"=$6 AND a."userId"=b."usuarioId" AND a."sellerId"=b."vendedorId" AND a."sedeId"=b."sedeId" LEFT JOIN public."Credito" c ON c.id=b."creditoId" AND c."usuarioId"=b."usuarioId" AND c."vendedorId"=b."vendedorId" AND c."sedeId"=b."sedeId" AND c.imei=b.imei AND c."clienteDocumento"=b."clienteDocumento" WHERE b.id=$1 AND b."dataCreditoAssessmentId"=$2::uuid AND b."usuarioId"=$3 AND b."vendedorId"=$4 AND b."sedeId"=$5`,[context.draftId,context.assessmentId,s.userId,s.sellerId,s.sedeId,s.allyId])
      if(result.rows.length!==1)return null;const row=result.rows[0],payload=object(row.payload),document=text(row.clienteDocumento),imei=text(row.imei),snapshot=object(row.contratoSnapshot),enrollment=object(object(snapshot.equipo).enrolamientoAnalistaAuditoria),signature=object(snapshot.firma)
      if(context.creditId!==null&&(row.credit_id!==context.creditId||signature.proveedorDigital!=='AUCO'||signature.borradorId!==context.draftId))return null
      return {id:context.draftId,assessmentId:context.assessmentId,scope:s,document,imei,payload,photos:photos(payload),credit:context.creditId===null?null:{id:context.creditId,draftId:context.draftId,assessmentId:context.assessmentId,scope:s,document,imei,status:text(row.credit_state),deliverableReady:row.deliverableReady===true,closedAt:iso(row.closedAt as Date|string),enrollmentReviewId:text(enrollment.reviewId)||null,aucoProcessUuid:text(signature.procesoUuid)||null,folioSignedHash:text(signature.sha256)||null,photos:photos(row)}}
    },
    async verifyImeiActor(tx,context,confirmation){
      // Same official central-administrator or seller/supervisor directory
      // scope as the dedicated existing IMEI status SQL. Confirmed own history
      // has to exist; an arbitrary current payload value alone is insufficient.
      const a=context.scope,result=await tx.query<{ok:boolean}>(`SELECT EXISTS(SELECT 1 FROM public."CreditoBorrador" b JOIN public."Usuario" u ON u.id=$2 AND u.activo JOIN public."Rol" r ON r.id=u."rolId" JOIN public."Sede" office ON office.id=u."sedeId" AND office.activa JOIN public."Aliado" ally ON ally.id=office."aliadoId" AND ally.activo WHERE b.id=$1 AND b.imei=$3 AND b.payload->'imeiConfirmation'=$4::jsonb AND jsonb_typeof(b.payload->'imeiConfirmationHistory')='array' AND b.payload->'imeiConfirmationHistory' @> jsonb_build_array($4::jsonb) AND (upper(trim(r.nombre))='ADMIN' AND upper(trim(ally.codigo))='FINSERPAY' AND $5::integer IS NULL OR upper(trim(r.nombre)) NOT IN ('ADMIN','ANALISTA_APROBACION') AND ally.id=$6 AND $5=$7 AND EXISTS(SELECT 1 FROM public."Vendedor" v JOIN public."SedeVendedor" assignment ON assignment."vendedorId"=v.id AND assignment."sedeId"=u."sedeId" AND assignment.activo WHERE v.id=$7 AND v.activo AND upper(trim(v."tipoPerfil")) IN ('VENDEDOR','SUPERVISOR')))) AS ok`,[context.draftId,confirmation.confirmedByUserId,confirmation.imei,JSON.stringify(confirmation),confirmation.confirmedBySellerId,a.allyId,a.sellerId])
      return result.rows[0]?.ok===true
    },
    async readAucoEvidence(tx,context,expected){
      const evidence=context.creditId===null?await modules.getAucoEvidenceForDraft(context.draftId,dbView(tx)):await modules.getAucoEvidenceForCredit(context.creditId,dbView(tx))
      return modules.verifyAucoContract(evidence,{draftId:context.draftId,creditId:context.creditId,...expected})?evidence:null
    },
    readEnrollmentReview:(tx,input)=>modules.readIphoneEnrollmentReviewForDelivery(input,dbView(tx)),
    async verifyHistoricalReceipt(tx,context,approval){
      // Existing preexisting escrow was admitted only by verifiedSource /
      // validatePreexistingDualConsent. Reopen the two independent issuer
      // receipts and match the immutable review_digest from that admission.
      // Never recompute chronology from updatedAt after consumption.
      // The delivery observation pin has its own opaque draftRef. It is not an
      // institutional escrow identifier. Resolve the unique real escrow link
      // by original assessment, physical draft, consent, ally and case, then
      // verify its own immutable reference in both signed receipt subjects.
      const s=context.scope,now=clock(),linkResult=await tx.query<Record<string,unknown>>(`SELECT l.draft_ref,l.result_ref,l.expedient_ref,l.review_digest,l.holder_evidence_digest,l.identity_binding_digest,l.draft_binding_digest,l.verified_at,l.valid_until,l.proof_source,a."consentAt",a."createdAt" FROM finser_movil_capture.preexisting_assessment_link l JOIN public."DataCreditoAssessment" a ON a.id=l.assessment_id WHERE l.case_ref=$1 AND l.ally_id=$2 AND l.draft_id=$3 AND l.assessment_id=$4::uuid AND l.consent_event_ref=$5 AND l.proof_source='institutional-verified'`,[approval.binding.caseRef,s.allyId,context.draftId,context.assessmentId,context.consentEventRef])
      if(linkResult.rows.length!==1)return null;const link=linkResult.rows[0],caseRef=approval.binding.caseRef,draftRef=text(link.draft_ref),resultRef=text(link.result_ref),request={caseRef,draftRef,resultRef}
      if(!/^MFIN-B-[a-f0-9]{32}$/.test(draftRef)||!/^MFIN-R-[a-f0-9]{32}$/.test(resultRef)||link.proof_source!=='institutional-verified'||!hash(link.review_digest)||Date.parse(iso(link.valid_until as Date|string))<=now.getTime())return null
      const review=await signedReceipt(tx,'preexisting-review',modules.providerSubject('preexisting-review',request),caseRef,s.allyId,now)
      const historic=await signedReceipt(tx,'historical-assessment-consent',modules.providerSubject('historical-assessment-consent',{caseRef,draftRef,assessmentId:context.assessmentId}),caseRef,s.allyId,now)
      if(!review||!historic)return null
      const p=review.value,h=historic.value,consent=object(p.consent),current=object(p.currentConsent),same=(a:unknown,b:unknown)=>modules.digestOpaque(a)===modules.digestOpaque(b)
      if(p.source!=='institutional-verified'||p.assessmentId!==context.assessmentId||p.draftId!==context.draftId||!same(p.request,request)||!same(p.scope,s)||p.holderVerified!==true||p.authorizationVerified!==true||p.identityBindingVerified!==true||p.assessmentEvidenceVerified!==true||consent.eventRef!==context.consentEventRef||consent.consentVersion!==modules.reuseConsentVersion||consent.actDigest!==modules.reuseConsentDigest||consent.decision!=='granted'||!hash(p.holderBindingDigest)||p.holderBindingDigest!==p.identityBindingDigest||!same(current.consent,consent)||current.holderVerified!==true||current.authorizationVerified!==true)return null
      if(h.source!=='institutional-verified'||h.caseRef!==caseRef||h.draftRef!==draftRef||h.assessmentId!==context.assessmentId||h.draftId!==context.draftId||!same(h.scope,s)||h.holderRef!==p.holderRef||h.holderBindingDigest!==p.holderBindingDigest||h.purpose!=='evaluate-financial-risk'||h.decision!=='granted'||h.holderVerified!==true||h.authorizationVerified!==true||h.actDigest!==p.historicalActDigest||h.authorizationDigest!==p.historicalAuthorizationDigest||h.authorizationDigest===consent.authorizationDigest||!hash(h.originalEvidenceDigest)||!hash(h.actDigest)||!hash(h.authorizationDigest)||!text(h.occurredAt)||Date.parse(text(h.occurredAt))>Date.parse(iso(link.consentAt as Date|string))||Date.parse(iso(link.consentAt as Date|string))>Date.parse(iso(link.createdAt as Date|string)))return null
      const verifiedReview={source:p.source,request:p.request,scope:p.scope,consent:p.consent,assessmentId:p.assessmentId,draftId:p.draftId,holderRef:p.holderRef,expedientRef:p.expedientRef,holderEvidenceDigest:p.holderEvidenceDigest,identityBindingDigest:p.identityBindingDigest,assessmentEvidenceDigest:p.assessmentEvidenceDigest,draftBindingDigest:p.draftBindingDigest,verifiedAt:p.verifiedAt,validUntil:p.validUntil,holderBindingDigest:p.holderBindingDigest,historicalActDigest:p.historicalActDigest,historicalAuthorizationDigest:p.historicalAuthorizationDigest,historicalConsent:h,currentConsent:p.currentConsent}
      if(modules.digestOpaque(verifiedReview)!==link.review_digest||p.holderEvidenceDigest!==link.holder_evidence_digest||p.identityBindingDigest!==link.identity_binding_digest||p.draftBindingDigest!==link.draft_binding_digest||p.expedientRef!==link.expedient_ref||p.verifiedAt!==iso(link.verified_at as Date|string)||p.validUntil!==iso(link.valid_until as Date|string))return null
      const validUntil=new Date(Math.min(...[link.valid_until,h.validUntil,current.validUntil,review.metadata.expiresAt,historic.metadata.expiresAt].map(value=>Date.parse(iso(value as Date|string))))).toISOString()
      if(Date.parse(validUntil)<=now.getTime())return null
      // Project to the observation scope only after both official receipts
      // independently authenticate the stored escrow reference and exact IDs.
      // The digest commits to both references, without relabeling the receipts.
      return {...approval.binding,source:'institutional-verified',draftId:context.draftId,draftRef:context.draftRef,assessmentId:context.assessmentId,scope:s,proofDigest:modules.digestOpaque({review:link.review_digest,historical:historic.metadata.payloadDigest,officialDraftRef:draftRef,observationDraftRef:context.draftRef,draftId:context.draftId,assessmentId:context.assessmentId}),originalAuthorizationVerified:true,chronologyVerified:true,verifiedUntil:validUntil}
    },
  }
}
