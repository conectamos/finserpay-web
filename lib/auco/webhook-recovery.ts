import "server-only";
import prisma from "@/lib/prisma";
import { productionAucoEnabled, productionKeys } from "./config";
import { reconcileAuco, recoverAucoNotice, recoverProviderValidatedFace } from "./server";

function validCutoff(fromUtc?: string): fromUtc is string {
  return !!fromUtc && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(fromUtc) &&
    Number.isFinite(Date.parse(fromUtc)) && new Date(fromUtc).toISOString() === fromUtc;
}

// The inbox is the durable input. Derive retry windows from the original
// arrival or last state transition. Duplicates never move that timestamp.
// One 30-second tick per window, at increasing intervals for at most 24 h.
// No mutation of the event or synthetic notification is needed after a crash.
export async function runAucoWebhookRecovery(fromUtc?: string, guardianFromUtc?: string, providerValidatedFromUtc?:string) {
  const report = { selected: 0, advanced: 0, pending: 0 };
  // Opt in only for new applications. A recent webhook or a later edit must
  // never enroll a pre-release draft in automatic dispatch.
  if (!validCutoff(fromUtc) && !validCutoff(providerValidatedFromUtc)) return report;
  if (!productionAucoEnabled() || !productionKeys().whatsapp) return report;
  const items = validCutoff(fromUtc) ? await prisma.$queryRawUnsafe<Parameters<typeof recoverAucoNotice>[0][]>(`
    WITH candidates AS (
      SELECT p."draftId", p.revision, w."eventKey",
        CASE WHEN p."docHash" IS NULL THEN 'veriface' ELSE 'document' END AS kind,
        COALESCE(p."docHash",p."faceHash") AS hash,
        greatest(p."updatedAt",w."receivedAt") AS anchor
      FROM public."AucoFactoryProcess" p
      JOIN public."CreditoBorrador" d ON d.id=p."draftId"
      LEFT JOIN LATERAL (
        SELECT n."eventKey", n."receivedAt"
        FROM public."AucoWebhookInbox" n
        WHERE n."processHash"=COALESCE(p."docHash",p."faceHash")
          AND n."receivedAt" BETWEEN now()-interval '24 hours' AND now()
          AND NOT n."needsReview"
          AND ((p."docHash" IS NULL AND n.kind='veriface' AND n.status='APPROVED' AND n.finished IS TRUE)
            OR (p."docHash" IS NOT NULL AND n.kind='document' AND n.status='FINISH' AND n.finished IS NULL))
        ORDER BY n."receivedAt", n."eventKey" LIMIT 1
      ) w ON true
      WHERE p."creditoId" IS NULL AND p."completedAt" IS NULL AND p."faceHash" IS NOT NULL
        AND d."createdAt">=$1::timestamptz AND d."createdAt"<=now()
        AND p."createdAt">=$1::timestamptz AND p."createdAt"<=now()
        AND p."updatedAt" BETWEEN now()-interval '24 hours' AND now()
        AND p."mobileHash" IS NULL AND p."ticketHash" IS NULL
        AND d."estado"='ABIERTO' AND d."creditoId" IS NULL AND d."currentStep"=4 AND d."withdrawalRequestedAt" IS NULL
        AND COALESCE(d."expiresAt",d."createdAt"+interval '15 days')>now()
        AND NOT EXISTS (SELECT 1 FROM public."AucoWebhookInbox" a
          WHERE a."processHash" IN (p."faceHash",p."docHash") AND a."needsReview"
            AND NOT (p.state IN ('REVIEW','BLOCKED') AND p."docHash" IS NOT NULL AND w."eventKey" IS NOT NULL
              AND a."processHash"=p."docHash" AND a.kind='document' AND a.finished IS NULL
              AND a.status IN ('REJECT','REJECTED','EXPIRED') AND a."receivedAt"<w."receivedAt"))
        AND ((p."docHash" IS NULL AND p.state IN ('FACE_PENDING','FACE_APPROVED','REVIEW')
            AND w."eventKey" IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM public."AucoFactoryAudit" a
              WHERE a."draftId"=p."draftId" AND a.state='SIGN_RESERVED'))
          OR (p."docHash" IS NOT NULL AND (p.state='SIGN_PENDING'
            OR (p.state IN ('REVIEW','BLOCKED') AND w."eventKey" IS NOT NULL))))
    )
    SELECT "draftId", revision, kind, hash, "eventKey" FROM candidates
    WHERE floor(extract(epoch FROM now()-anchor) / 30) IN (1,3,7,15,31,63,127,255,511,1023,2047)
      AND ("eventKey" IS NOT NULL OR anchor <= now()-interval '90 seconds')
    ORDER BY ("eventKey" IS NULL), anchor, "draftId" LIMIT 5`, fromUtc) : [];
  report.selected = items.length;
  for (const item of items) {
    try {
      if (await recoverAucoNotice(item)) report.advanced++;
      else report.pending++;
    } catch {
      // Lock contention, transient errors or changed evidence are not permission
      // to replay a write. The next window will re-select the authoritative row.
      report.pending++;
    }
  }
  // Retry a verified manual AUCO decision even if the original callback lost
  // its request lock. Automatic retry covers only applications created after
  // this feature is enabled. Older drafts remain available for explicit recheck.
  if (validCutoff(fromUtc) && validCutoff(guardianFromUtc)) {
    const guardian = await prisma.$queryRawUnsafe<{draftId:number; hash:string; eventKey:string}[]>(`
      SELECT p."draftId",p."faceHash" AS hash,v."eventKey"
      FROM public."AucoFactoryProcess" p
      JOIN public."CreditoBorrador" d ON d.id=p."draftId"
      JOIN public."AucoWebhookInbox" v ON v."processHash"=p."faceHash"
        AND v.kind='veriface' AND v.status='VALIDATED' AND v.finished IS TRUE
        AND v."eventKey"=encode(sha256(convert_to('finser.auco.manual-face-alert.v1:'||p."faceHash",'UTF8')),'hex')
      JOIN public."AucoWebhookInbox" b ON b."processHash"=p."faceHash"
        AND b.kind='veriface' AND b.status='BLOCKED' AND b.finished IS TRUE
        AND b."eventKey"=encode(sha256(convert_to('finser.auco.blocked-face-alert.v1:'||p."faceHash"||':1','UTF8')),'hex')
      WHERE p."creditoId" IS NULL AND p."completedAt" IS NULL AND p."docHash" IS NULL
        AND p."mobileHash" IS NULL AND p."ticketHash" IS NULL
        AND d.estado='ABIERTO' AND d."creditoId" IS NULL AND d."currentStep"=4 AND d."withdrawalRequestedAt" IS NULL
        AND COALESCE(d."expiresAt",d."createdAt"+interval '15 days')>now()
        AND d."createdAt" BETWEEN $1::timestamptz AND now() AND p."createdAt" BETWEEN $1::timestamptz AND now()
        AND b."receivedAt"<v."receivedAt" AND v."receivedAt" BETWEEN now()-interval '24 hours' AND now()
        AND ((p.state IN ('FACE_PENDING','REVIEW','BLOCKED') AND p.revision IN (2,3) AND v."needsReview" AND b."needsReview")
          OR (p.state='FACE_APPROVED' AND p.revision=4 AND NOT v."needsReview" AND NOT b."needsReview"))
        AND (SELECT count(*) FROM public."AucoWebhookInbox" n WHERE n."processHash"=p."faceHash")=2
        AND NOT EXISTS (SELECT 1 FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId" AND a.state='SIGN_RESERVED')
        AND floor(extract(epoch FROM now()-greatest(p."updatedAt",v."receivedAt"))/30) IN (1,3,7,15,31,63,127,255,511,1023,2047)
      ORDER BY v."receivedAt",p."draftId" LIMIT 5`, guardianFromUtc);
    report.selected += guardian.length;
    for (const item of guardian) {
      try {
        await reconcileAuco(item.hash,"veriface",false,item.eventKey);
        const [done] = await prisma.$queryRawUnsafe<{advanced:boolean}[]>(`
          SELECT "docHash" IS NOT NULL AS advanced FROM public."AucoFactoryProcess" WHERE "draftId"=$1`,item.draftId);
        if (done?.advanced) report.advanced++;
        else report.pending++;
      } catch {
        report.pending++;
      }
    }
  }
  // Provider decisions may be finalized without a webhook. Poll only recent,
  // opted-in drafts. The selected item is rechecked under the operation lock
  // and can reconcile VALIDATED alone, including an incomplete callback.
  if (validCutoff(providerValidatedFromUtc) && Date.parse(providerValidatedFromUtc)<=Date.now()) {
    const candidates=await prisma.$queryRawUnsafe<{draftId:number;revision:number;hash:string}[]>(`
      WITH candidate AS (
        SELECT p."draftId",p.revision,p."faceHash" AS hash,
          greatest(p."updatedAt",max(w."receivedAt")) AS anchor,
          COALESCE(bool_or(w.status='VALIDATED'),false) AS "hasDecision"
        FROM public."AucoFactoryProcess" p
        JOIN public."CreditoBorrador" d ON d.id=p."draftId"
        LEFT JOIN public."AucoWebhookInbox" w ON w."processHash"=p."faceHash"
        WHERE p."creditoId" IS NULL AND p."completedAt" IS NULL AND p."docHash" IS NULL
          AND p."faceHash" IS NOT NULL AND p."mobileHash" IS NULL AND p."ticketHash" IS NULL
          AND p.state IN ('FACE_PENDING','REVIEW','BLOCKED','FACE_APPROVED')
          AND d.estado='ABIERTO' AND d."currentStep"=4 AND d."creditoId" IS NULL AND d."withdrawalRequestedAt" IS NULL
          AND COALESCE(d."expiresAt",d."createdAt"+interval '15 days')>now()
          AND p."updatedAt" BETWEEN greatest($1::timestamptz,now()-interval '24 hours') AND now()
          AND mod(p."draftId"::bigint,4)=mod(floor(extract(epoch FROM now())/30)::bigint,4)
          AND NOT EXISTS (SELECT 1 FROM public."AucoFactoryAudit" a WHERE a."draftId"=p."draftId" AND a.state='SIGN_RESERVED')
          AND NOT EXISTS (SELECT 1 FROM public."AucoWebhookInbox" n WHERE n."processHash"=p."faceHash"
            AND (n.kind='veriface' AND n.finished IS TRUE AND (
              (n.status='BLOCKED' AND n."eventKey" IN (
                encode(sha256(convert_to('finser.auco.capture-block.v1:'||p."faceHash"||':1','UTF8')),'hex'),
                encode(sha256(convert_to('["auco-v1","veriface","'||p."faceHash"||'","BLOCKED",true,"",true]','UTF8')),'hex'),
                encode(sha256(convert_to('finser.auco.blocked-face-alert.v1:'||p."faceHash"||':1','UTF8')),'hex')))
              OR (n.status='VALIDATED' AND n."eventKey" IN (
                encode(sha256(convert_to('finser.auco.manual-face.v1:'||p."faceHash",'UTF8')),'hex'),
                encode(sha256(convert_to('finser.auco.manual-face-alert.v1:'||p."faceHash",'UTF8')),'hex'))))) IS NOT TRUE)
        GROUP BY p."draftId",p.revision,p."faceHash",p."updatedAt"
      )
      SELECT "draftId",revision,hash FROM (
        SELECT *,row_number() OVER (PARTITION BY "hasDecision" ORDER BY
          hashtextextended("draftId"::text,floor(extract(epoch FROM now())/120)::bigint),"draftId") AS turn
        FROM candidate WHERE anchor<=now()-interval '30 seconds'
      ) ranked
      ORDER BY turn,"hasDecision" DESC LIMIT 10`,providerValidatedFromUtc);
    report.selected+=candidates.length;
    for (const item of candidates) {
      try {
        if (await recoverProviderValidatedFace(item,providerValidatedFromUtc)) report.advanced++;
        else report.pending++;
      } catch { report.pending++; }
    }
  }
  return report;
}
