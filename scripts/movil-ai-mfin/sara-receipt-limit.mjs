// The receipt quantity belongs to the exact request used to resolve the intent.
// Keeping it in the verified bundle also binds it to source_digest at dispatch.
const scope = 'movil_collections_identity.read_bundle(text,text,text,uuid,uuid)'
const intent = 'coalesce(movil_collections_live.support_intent(m.text),recent.intent) AS intent'
const prior = 'movil_collections_live.support_intent(earlier.text) AS intent FROM'
const projected = 'ELSE NULL END FROM identity_ok t'
const replacements = [
  [prior, 'movil_collections_live.support_intent(earlier.text) AS intent, movil_collections_live.wants_recent_receipts(earlier.text) AS recent_receipts FROM'],
  [intent, intent + `, CASE WHEN movil_collections_live.support_intent(m.text) IS NOT NULL
     THEN movil_collections_live.wants_recent_receipts(m.text) ELSE recent.recent_receipts END AS recent_receipts`],
  [projected, `|| CASE WHEN t.intent='receipt' AND t.recent_receipts
      THEN jsonb_build_object('receiptLimit',3) ELSE '{}'::jsonb END
 ` + projected],
]

export async function installReceiptLimit(db) {
  const read = async () => (await db.query(
    'SELECT pg_get_functiondef($1::regprocedure) AS ddl', [scope],
  )).rows[0].ddl.replaceAll('\r\n','\n')
  const current = await read()
  const hasEach = (ddl) => replacements.every(([, replacement]) => ddl.split(replacement).length === 2)
  if (hasEach(current)) return
  if (current.includes('recent_receipts') || current.includes("'receiptLimit'")) {
    throw Error('receipt_limit_partial')
  }
  let updated = current
  for (const [anchor, replacement] of replacements) {
    if (updated.split(anchor).length !== 2) throw Error('receipt_limit_base')
    updated = updated.replace(anchor, () => replacement)
  }
  await db.query(updated)
  if (!hasEach(await read())) throw Error('receipt_limit_verification')
}
