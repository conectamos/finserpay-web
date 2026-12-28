/** Last independently signed Dapta queue observation for historical review. */
export const settlementHistoricalCutoff = '2026-12-28T03:02:42.611Z';

/** One SQL snapshot for both readiness and predeploy. No contact, source UUID
 * or provider message ID leaves the database. SHA-256 is built into PostgreSQL.
 */
const queueEvidenceSql = `WITH attempts AS (
  SELECT a.id,a."settlementId",a.sequence,a.channel,a.status,a."createdAt",a."attemptedAt",a."sendStartedAt",a."leaseUntil",
    a."providerEventAt",a."providerId" IS NOT NULL AS attempt_provider_present,
    d."attemptId" IS NOT NULL AS has_claim,d."claimedAt",d."receiptAt",d."receiptStatus",
    d."providerId" IS NOT NULL AS claim_provider_present,
    a.recipient ~ '^[1-9][0-9]{7,14}$' AND a.recipient=d.recipient AS recipient_matches,
    NOT EXISTS(SELECT FROM public."AllySettlementDeliveryAttempt" n WHERE n."settlementId"=a."settlementId" AND n.channel=a.channel AND n.sequence>a.sequence) AS latest
  FROM public."AllySettlementDeliveryAttempt" a LEFT JOIN public."AllySettlementDaptaClaim" d ON d."attemptId"=a.id
), historical AS (
  SELECT * FROM attempts WHERE channel='WHATSAPP' AND status='UNCERTAIN'
    AND "leaseUntil" IS NULL AND "sendStartedAt" IS NOT NULL AND "attemptedAt" IS NOT NULL
    AND "createdAt"<=$1::text::timestamptz AND "attemptedAt"<=$1::text::timestamptz AND "sendStartedAt"<=$1::text::timestamptz
    AND has_claim AND "claimedAt"<=$1::text::timestamptz AND "claimedAt">="sendStartedAt"
    AND recipient_matches AND latest AND ("receiptStatus" IS NULL OR "receiptStatus"='UNCERTAIN')
), aggregate AS (
  SELECT count(*) FILTER(WHERE channel='EMAIL' AND status='QUEUED')::int AS "emailQueued",
    count(*) FILTER(WHERE channel='WHATSAPP' AND status='QUEUED')::int AS "whatsappQueued",
    count(*) FILTER(WHERE channel='WHATSAPP' AND status='PROCESSING')::int AS "whatsappProcessing",
    count(*) FILTER(WHERE channel='WHATSAPP' AND status='UNCERTAIN')::int AS "whatsappUncertain",
    count(*) FILTER(WHERE channel='WHATSAPP' AND status='SENT')::int AS "whatsappSent",
    count(*) FILTER(WHERE channel='WHATSAPP' AND status='FAILED')::int AS "whatsappFailed",
    count(*) FILTER(WHERE channel='WHATSAPP' AND has_claim AND (status='QUEUED' OR (status IN ('PROCESSING','UNCERTAIN') AND ("receiptStatus" IS NULL OR "receiptStatus"='UNCERTAIN'))))::int AS "daptaOpenClaims",
    jsonb_build_object(
      'lease',count(*) FILTER(WHERE channel='WHATSAPP' AND status='UNCERTAIN' AND "leaseUntil" IS NOT NULL),
      'timing',count(*) FILTER(WHERE channel='WHATSAPP' AND status='UNCERTAIN' AND NOT COALESCE("createdAt"<=$1::text::timestamptz AND "attemptedAt"<=$1::text::timestamptz AND "sendStartedAt"<=$1::text::timestamptz,false)),
      'claim',count(*) FILTER(WHERE channel='WHATSAPP' AND status='UNCERTAIN' AND NOT COALESCE(has_claim AND "claimedAt"<=$1::text::timestamptz AND "claimedAt">="sendStartedAt" AND ("receiptStatus" IS NULL OR "receiptStatus"='UNCERTAIN'),false)),
      'recipient',count(*) FILTER(WHERE channel='WHATSAPP' AND status='UNCERTAIN' AND NOT COALESCE(recipient_matches,false)),
      'newerAttempt',count(*) FILTER(WHERE channel='WHATSAPP' AND status='UNCERTAIN' AND NOT latest)
    ) AS diagnostics
  FROM attempts
), evidence AS (
  SELECT count(*)::int AS held_count,
    encode(sha256(convert_to(jsonb_build_array('finser-settlement-historical-hold-v1',$1::text,
      COALESCE(jsonb_agg(jsonb_build_array(id::text,sequence,status,
        to_char("createdAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        to_char("attemptedAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        to_char("sendStartedAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        to_char("claimedAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        to_char("receiptAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        to_char("providerEventAt" AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        "receiptStatus",attempt_provider_present,claim_provider_present
      ) ORDER BY id),'[]'::jsonb))::text,'UTF8')),'hex') AS evidence_digest
  FROM historical
)
SELECT aggregate.*,held_count AS "heldCount",evidence_digest AS "evidenceDigest"
FROM aggregate CROSS JOIN evidence
WHERE NOT row_security_active('public."AllySettlementDeliveryAttempt"') AND NOT row_security_active('public."AllySettlementDaptaClaim"')`;

/** @param {(sql:string, cutoff:string)=>Promise<unknown>} query */
export async function readSettlementQueueEvidence(query){
  const rows=await query(queueEvidenceSql,settlementHistoricalCutoff);
  if(!Array.isArray(rows)||rows.length!==1||!rows[0]||typeof rows[0]!=='object')return null;
  const row=rows[0];
  const keys=['emailQueued','whatsappQueued','whatsappProcessing','whatsappUncertain','whatsappSent','whatsappFailed','daptaOpenClaims'];
  const diagnosticKeys=['lease','timing','claim','recipient','newerAttempt'];
  if(Object.keys(row).length!==keys.length+3||keys.some(key=>!Number.isSafeInteger(row[key])||row[key]<0)||
     !Number.isSafeInteger(row.heldCount)||row.heldCount<0||row.heldCount>row.whatsappUncertain||typeof row.evidenceDigest!=='string'||! /^[a-f0-9]{64}$/.test(row.evidenceDigest)||
     !row.diagnostics||typeof row.diagnostics!=='object'||Object.keys(row.diagnostics).length!==diagnosticKeys.length||
     diagnosticKeys.some(key=>!Number.isSafeInteger(row.diagnostics[key])||row.diagnostics[key]<0||row.diagnostics[key]>row.whatsappUncertain))return null;
  const counts={emailQueued:row.emailQueued,whatsappQueued:row.whatsappQueued,whatsappProcessing:row.whatsappProcessing,whatsappUncertain:row.whatsappUncertain,
    whatsappSent:row.whatsappSent,whatsappFailed:row.whatsappFailed,daptaOpenClaims:row.daptaOpenClaims};
  const eligible=counts.whatsappProcessing===0&&counts.whatsappUncertain===row.heldCount&&counts.daptaOpenClaims===row.heldCount;
  const diagnostics=Object.fromEntries(diagnosticKeys.map(key=>[key,row.diagnostics[key]]));
  return{counts,historicalHold:{eligible,cutoff:settlementHistoricalCutoff,count:row.heldCount,digest:eligible?row.evidenceDigest:null},diagnostics};
}
