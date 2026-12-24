import "server-only";
import prisma from "@/lib/prisma";
import { productionAucoEnabled, productionKeys } from "./config";
import { recoverAucoNotice } from "./server";

// The inbox is the durable input. Derive retry windows from the original
// arrival or last state transition. Duplicates never move that timestamp.
// One 30-second tick per window, at increasing intervals for at most 24 h.
// No mutation of the event or synthetic notification is needed after a crash.
export async function runAucoWebhookRecovery(fromUtc?: string) {
  const report = { selected: 0, advanced: 0, pending: 0 };
  // Opt in only for new applications. A recent webhook or a later edit must
  // never enroll a pre-release draft in automatic dispatch.
  if (!fromUtc || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(fromUtc) ||
      !Number.isFinite(Date.parse(fromUtc)) || new Date(fromUtc).toISOString() !== fromUtc) return report;
  if (!productionAucoEnabled() || !productionKeys().whatsapp) return report;
  const items = await prisma.$queryRawUnsafe<Parameters<typeof recoverAucoNotice>[0][]>(`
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
    ORDER BY ("eventKey" IS NULL), anchor, "draftId" LIMIT 5`, fromUtc);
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
  return report;
}
