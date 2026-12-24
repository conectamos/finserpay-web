import "server-only";
import prisma from "@/lib/prisma";
import { CreditApprovalError } from "@/lib/credit-approval-errors";
import { aucoInboxIssueSql, hasAucoRequests } from "./solicitud-state";

const groups = [
  "withdrawal", "alert", "dispatch", "sync", "capture", "review", "signature", "verify",
  "waiting_face", "waiting_signature",
] as const;
type Group = typeof groups[number];
export type AucoInboxFilter = "attention" | Group;
export type AucoInboxPage = {
  filter: AucoInboxFilter;
  page: number;
  pages: number;
  counts: Record<AucoInboxFilter, number>;
  items: { draftId: number; category: Group; updatedAt: string }[];
};

const pageSize = 12;
type Database = Pick<typeof prisma, "$queryRawUnsafe">;
type Result = {
  counts: Partial<Record<Group, number>>;
  items: AucoInboxPage["items"];
};

// Match readOperationalDraft's scope. Never open a receipt, call AUCO or infer
// permission to send from an inbox item. The detail view rechecks the case.
// Compute the same canonical notice priority as the detail only on live cases.
const inboxSql = `
  WITH active AS MATERIALIZED (
    SELECT p."draftId", p.state, p."docHash" IS NOT NULL AS document,
      d."withdrawalRequestedAt" IS NOT NULL AS paused,
      GREATEST(p."updatedAt", d."withdrawalRequestedAt", events.latest) AS changed,
      events.approved, events.finished, ${aucoInboxIssueSql} AS issue,
      CASE WHEN p.state='REVIEW' THEN (
        SELECT a.state FROM public."AucoFactoryAudit" a
        WHERE a."draftId"=p."draftId" AND a.revision=p.revision-1
      ) END AS previous
    FROM public."CreditoBorrador" d
    JOIN public."AucoFactoryProcess" p ON p."draftId"=d.id
    LEFT JOIN LATERAL (
      SELECT max(w."receivedAt") AS latest,
        bool_or(w.kind='veriface' AND w."processHash"=p."faceHash" AND w.finished IS TRUE
          AND w.status IN ('APPROVED','VALIDATED') AND NOT w."needsReview") AS approved,
        bool_or(w.kind='document' AND w."processHash"=p."docHash"
          AND w.status='FINISH' AND NOT w."needsReview") AS finished
      FROM public."AucoWebhookInbox" w WHERE w."processHash" IN (p."faceHash",p."docHash")
    ) events ON TRUE
    WHERE d.estado='ABIERTO' AND d."creditoId" IS NULL AND p."creditoId" IS NULL
      AND d."currentStep" IN (3,4,5)
      AND COALESCE(d."expiresAt",d."createdAt"+interval '15 days')>CURRENT_TIMESTAMP
      AND (p.state<>'SIGNED' OR d."withdrawalRequestedAt" IS NOT NULL OR EXISTS (
        SELECT 1 FROM public."AucoWebhookInbox" n
        WHERE n."processHash" IN (p."faceHash",p."docHash") AND n."needsReview"))
  ), classified AS MATERIALIZED (
    SELECT "draftId", changed, CASE
      WHEN paused THEN 'withdrawal'
      WHEN issue IN ('ALERT','INVALIDATION') THEN 'alert'
      WHEN state='SIGNED' AND issue IN ('SIGN_REJECT','SIGN_EXPIRED','MANUAL_FACE','CAPTURE_BLOCK') THEN 'review'
      WHEN state='SIGNED' THEN NULL
      WHEN state IN ('FACE_RESERVED','SIGN_RESERVED') OR previous IN ('FACE_RESERVED','SIGN_RESERVED') THEN 'dispatch'
      WHEN document AND (finished OR issue='VERIFY_PDF') THEN 'verify'
      WHEN document AND (issue IN ('SIGN_REJECT','SIGN_EXPIRED') OR state IN ('REVIEW','BLOCKED')) THEN 'signature'
      WHEN issue='MANUAL_FACE' OR (NOT document AND state='FACE_APPROVED') THEN 'sync'
      WHEN issue='CAPTURE_BLOCK' AND NOT document THEN 'capture'
      WHEN state IN ('REVIEW','BLOCKED') OR issue IS NOT NULL THEN 'review'
      WHEN state='FACE_PENDING' AND approved THEN 'sync'
      WHEN state='FACE_PENDING' THEN 'waiting_face'
      WHEN state='SIGN_PENDING' THEN 'waiting_signature'
      END AS category
    FROM active
  ), totals AS (
    SELECT category, count(*)::int AS amount FROM classified
    WHERE category IS NOT NULL GROUP BY category
  ), matching AS (
    SELECT * FROM classified
    WHERE CASE WHEN $1::text='attention' THEN category NOT IN ('waiting_face','waiting_signature')
      ELSE category=$1::text END
    ORDER BY changed, "draftId" LIMIT $2::int OFFSET $3::int
  )
  SELECT COALESCE((SELECT jsonb_object_agg(category,amount) FROM totals),'{}'::jsonb) AS counts,
    COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'draftId',"draftId",'category',category,'updatedAt',changed) ORDER BY changed, "draftId")
      FROM matching),'[]'::jsonb) AS items`;

export async function readAucoOperationsInbox(params: URLSearchParams, db: Database = prisma): Promise<AucoInboxPage> {
  const filter = params.get("filter") ?? "attention";
  const rawPage = params.get("page") ?? "1";
  if ((filter !== "attention" && !groups.some(key => key === filter)) || !/^[1-9]\d{0,4}$/.test(rawPage)) {
    throw new CreditApprovalError("INVALID_REQUEST", "Filtro o página de incidencias no válido.", 400);
  }
  const page = Number(rawPage);
  const [result] = await hasAucoRequests(db)
    ? await db.$queryRawUnsafe<Result[]>(inboxSql, filter, pageSize, (page - 1) * pageSize)
    : [{ counts: {}, items: [] } as Result];
  const counts = { attention: 0 } as AucoInboxPage["counts"];
  for (const key of groups) {
    counts[key] = result.counts[key] ?? 0;
    if (key !== "waiting_face" && key !== "waiting_signature") counts.attention += counts[key];
  }
  const selected = filter as AucoInboxFilter;
  return { filter: selected, page, pages: Math.ceil(counts[selected] / pageSize), counts, items: result.items };
}
