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
export function aucoRequestJoin(installed: boolean, alias: "d" | "draft" | "c") {
  if (!installed) return `LEFT JOIN (SELECT NULL::text AS phase, NULL::timestamptz AS "updatedAt",
    NULL::timestamptz AS "completedAt") auco ON FALSE`;
  const key = alias === "c" ? "creditoId" : "draftId";
  return `LEFT JOIN (
    SELECT p."${key}", p."updatedAt", p."completedAt",
      CASE WHEN EXISTS (
        SELECT 1 FROM public."AucoWebhookInbox" alert
        WHERE alert."needsReview" AND alert."processHash" IN (p."faceHash",p."docHash")
      ) THEN 'REVIEW' ELSE p."state" END AS phase
    FROM public."AucoFactoryProcess" p
  ) auco ON auco."${key}" = ${alias}."id"`;
}
