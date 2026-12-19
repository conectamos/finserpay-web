type Reader = {
  $queryRawUnsafe<T = unknown>(sql: string, ...params: unknown[]): Promise<T>;
};

// Provider ownership survives a feature flag change. Older databases without
// the AUCO schema must still be able to read their historical requests.
export async function hasAucoRequests(db: Reader) {
  if (typeof process !== "undefined" && process.env?.AUCO_PRODUCTION_STORAGE_KEY) return true;
  const [row] = await db.$queryRawUnsafe<Array<{ installed: boolean }>>(
    `SELECT to_regclass('public."AucoFactoryProcess"') IS NOT NULL AS "installed"`
  );
  return row?.installed === true;
}

// A single row per request. Only project state and dates, never receipts or identifiers.
// This is for display and filtering only. Opening the PDF requires verified evidence.
export function aucoRequestJoin(installed: boolean, alias: "d" | "draft" | "c", analystDetail = false) {
  if (!installed) return `LEFT JOIN (SELECT NULL::text AS phase, NULL::timestamptz AS "updatedAt",
    NULL::timestamptz AS "completedAt", FALSE AS "hasDocument", NULL::text AS issue) auco ON FALSE`;
  const key = alias === "c" ? "creditoId" : "draftId";
  // Only the analyst detail needs the reason. Never expose an event payload or provider code.
  const detail = !analystDetail || alias !== "draft" ? "" : `
      p."docHash" IS NOT NULL AS "hasDocument",
      (SELECT CASE
         WHEN w.kind='veriface' AND w.status='INVALIDATED' THEN 'INVALIDATION'
         WHEN w.kind='veriface' AND w.status='VALIDATED' AND w.finished IS TRUE THEN 'MANUAL_FACE'
         WHEN w.kind='veriface' AND w.status='BLOCKED' THEN 'CAPTURE_BLOCK'
         WHEN w.kind='document' AND w.status IN ('REJECT','REJECTED') THEN 'SIGN_REJECT'
         WHEN w.kind='document' AND w.status='EXPIRED' THEN 'SIGN_EXPIRED'
         WHEN w."needsReview" THEN 'ALERT'
         ELSE 'VERIFY_PDF' END
       FROM public."AucoWebhookInbox" w
       WHERE w."processHash" IN (p."faceHash",p."docHash")
         AND (w."needsReview" OR (w.kind='document' AND w.status IN ('NOTIFICATION','FINISH')))
       ORDER BY w."needsReview" DESC, (w.status='INVALIDATED') DESC NULLS LAST,
         (w.status='VALIDATED' AND w.finished IS TRUE) DESC NULLS LAST, w.status LIMIT 1) AS issue,`;
  return `LEFT JOIN (
    SELECT p."${key}", p."updatedAt", p."completedAt",${detail}
      CASE WHEN EXISTS (
        SELECT 1 FROM public."AucoWebhookInbox" alert
        WHERE alert."needsReview" AND alert."processHash" IN (p."faceHash",p."docHash")
      ) THEN 'REVIEW' ELSE p."state" END AS phase
    FROM public."AucoFactoryProcess" p
  ) auco ON auco."${key}" = ${alias}."id"`;
}
