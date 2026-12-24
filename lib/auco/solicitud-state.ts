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

export type AucoInboxIssue = "INVALIDATION" | "ALERT" | "SIGN_REJECT" | "SIGN_EXPIRED" | "MANUAL_FACE" | "CAPTURE_BLOCK" | "VERIFY_PDF";

// A signed reconciliation retains its earlier authenticated rejection notices.
// Only the display projection excludes those prior notices after the SIGNED
// transition. The sealed receipt and exact notices remain authoritative.
const resolvedRejection=(alias:"w"|"alert")=>`(CASE WHEN
  p.state='SIGNED' AND ${alias}.kind='document' AND ${alias}."processHash"=p."docHash"
  AND ${alias}.status='EXPIRED' AND ${alias}.finished IS NULL AND ${alias}."receivedAt"<=p."completedAt"
  THEN ${alias}."eventKey"=encode(sha256(convert_to('finser.auco.expired-document.v1:'||p."docHash",'UTF8')),'hex')
  WHEN
  p.state='SIGNED' AND p."completedAt" IS NOT NULL
  AND ${alias}.kind='document' AND ${alias}."processHash"=p."docHash"
  AND ${alias}.status IN ('REJECT','REJECTED') AND ${alias}.finished IS NULL
  AND ${alias}."receivedAt"<=p."completedAt"
  THEN (
    ${alias}."eventKey"=encode(sha256(convert_to(
      format('["auco-v1","document","%s","%s",null,"",true]',${alias}."processHash",${alias}.status),
      'UTF8')),'hex')
    OR EXISTS (
      SELECT 1 FROM generate_series(1,64) AS first(n) CROSS JOIN generate_series(1,64) AS second(n)
      WHERE ${alias}."eventKey"=encode(sha256(convert_to(
        format('["auco-v1","document","%s","%s",null,"%s",true]',${alias}."processHash",${alias}.status,
          substr('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-',first.n,1) ||
          substr('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-',second.n,1)),
        'UTF8')),'hex')
    )
  ) ELSE false END)`;

// This projection uses the same event keys as the authenticated receiver.
// Unknown or adverse notices take precedence over a recoverable capture.
export const aucoInboxIssueSql = `
  (SELECT CASE min(CASE
    WHEN w.kind='veriface' AND w.status='INVALIDATED' AND w.finished IS TRUE THEN 1
    WHEN w.kind='veriface' AND w.status='VALIDATED' AND w.finished IS TRUE AND w."needsReview"
      AND w."eventKey"=encode(sha256(convert_to('finser.auco.manual-face.v1:'||w."processHash",'UTF8')),'hex') THEN 5
    WHEN w.kind='veriface' AND w.status='BLOCKED' AND w.finished IS NOT NULL AND w."needsReview"
      AND w."eventKey"=encode(sha256(convert_to('finser.auco.capture-block.v1:'||w."processHash"||':'||
        CASE WHEN w.finished THEN '1' ELSE '0' END,'UTF8')),'hex') THEN 6
    WHEN w.kind='document' AND w.status IN ('REJECT','REJECTED') THEN 3
    WHEN w.kind='document' AND w.status='EXPIRED' THEN 4
    WHEN w."needsReview" THEN 2
    WHEN w.kind='document' AND w.status IN ('NOTIFICATION','FINISH') THEN 7
    END)
    WHEN 1 THEN 'INVALIDATION' WHEN 2 THEN 'ALERT' WHEN 3 THEN 'SIGN_REJECT'
    WHEN 4 THEN 'SIGN_EXPIRED' WHEN 5 THEN 'MANUAL_FACE' WHEN 6 THEN 'CAPTURE_BLOCK'
    WHEN 7 THEN 'VERIFY_PDF' END
  FROM public."AucoWebhookInbox" w WHERE w."processHash" IN (p."faceHash",p."docHash")
    AND NOT ${resolvedRejection("w")})`;

// A single row per request. Only project state and dates, never receipts or identifiers.
// This is for display and filtering only. Opening the PDF requires verified evidence.
export function aucoRequestJoin(installed: boolean, alias: "d" | "draft" | "c", analystDetail = false) {
  if (!installed) return `LEFT JOIN (SELECT NULL::text AS phase, NULL::timestamptz AS "updatedAt",
    NULL::timestamptz AS "completedAt", FALSE AS "hasDocument", NULL::text AS issue) auco ON FALSE`;
  const key = alias === "c" ? "creditoId" : "draftId";
  // Only the analyst detail needs the reason. Never expose an event payload or provider code.
  const detail = !analystDetail || alias !== "draft" ? "" : `
      ${aucoInboxIssueSql} AS issue,`;
  const updatedAt = detail ? `GREATEST(p."updatedAt", (SELECT max(last."receivedAt")
    FROM public."AucoWebhookInbox" last WHERE last."processHash" IN (p."faceHash",p."docHash"))) AS "updatedAt"` : 'p."updatedAt"';
  return `LEFT JOIN (
    SELECT p."${key}", ${updatedAt}, p."completedAt",p."docHash" IS NOT NULL AS "hasDocument",${detail}
      CASE WHEN EXISTS (
        SELECT 1 FROM public."AucoWebhookInbox" alert
        WHERE alert."needsReview" AND alert."processHash" IN (p."faceHash",p."docHash")
          AND NOT ${resolvedRejection("alert")}
      ) THEN 'REVIEW' ELSE p."state" END AS phase
    FROM public."AucoFactoryProcess" p
  ) auco ON auco."${key}" = ${alias}."id"`;
}
