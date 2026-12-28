import {readFile} from 'node:fs/promises'

const definitions = {
  bundle: 'movil_collections_identity.read_bundle(text,text,text,uuid,uuid)',
  candidate: 'movil_collections_live.candidate(text,text,text,uuid,uuid)',
}

function once(sql, before, after) {
  if (sql.split(before).length !== 2) throw Error('Unexpected additional WhatsApp migration baseline')
  return sql.replace(before, () => after)
}

const priorVerified = "prev.action_kind IN ('balance','document') AND prev.source_digest IS NOT NULL"
function extendMemory(sql,contact) {
  // Reuse the actual document *typed in this chat*, not a document fetched by phone.
  // A recent denial can be followed by a genuine approval from the CRM.
  const saved = `(${priorVerified} OR (prev.action_kind='clarification' AND EXISTS (
       SELECT FROM movil_collections_identity.additional_whatsapp ag JOIN public."Credito" ac ON ac.id=ag.credit_id
       WHERE ag.phone=${contact} AND ag.revoked_at IS NULL AND ag.granted_at<=m."sentAt"
         AND movil_collections_identity.document(ac."clienteDocumento",ac."clienteTipoDocumento")=trim(d.text)
         AND ag.holder_binding=movil_collections_identity.additional_holder_binding(ac.id,ac.folio,trim(d.text),movil_collections_identity.phone(ac."clienteTelefono"))
     )))`
  return once(sql,priorVerified,saved)
}
const alternateTurn = `), current_turn AS (
   SELECT t.*,chosen.grant_id AS alternate_grant,chosen.credit_id AS alternate_credit,chosen.can_extend
   FROM requested_turn t
   LEFT JOIN LATERAL (
     SELECT (array_agg(g.grant_id))[1] AS grant_id, min(g.credit_id) AS credit_id,bool_and(g.can_extend) AS can_extend
     FROM movil_collections_identity.additional_whatsapp g JOIN public."Credito" cr ON cr.id=g.credit_id
     WHERE g.phone=t.contact_key AND g.revoked_at IS NULL AND g.granted_at<=t.request_at
       AND t.intent='balance' AND t.supplied_document IS NOT NULL
       AND (g.can_extend OR strpos(translate(lower(t.request_text),'ó','o'),'prorroga')=0)
       AND (t.linked_credit_id IS NULL OR t.linked_credit_id=cr.id)
       AND movil_collections_identity.document(cr."clienteDocumento",cr."clienteTipoDocumento")=trim(t.supplied_document)
       AND g.holder_binding=movil_collections_identity.additional_holder_binding(cr.id,cr.folio,trim(t.supplied_document),movil_collections_identity.phone(cr."clienteTelefono"))
       -- If this document is the primary holder in this chat, retain the ordinary scope.
       AND NOT EXISTS(SELECT FROM public."Credito" primary_credit
         WHERE movil_collections_identity.phone(primary_credit."clienteTelefono")=t.contact_key
         AND movil_collections_identity.document(primary_credit."clienteDocumento",primary_credit."clienteTipoDocumento")=trim(t.supplied_document))
     HAVING count(*)=1
   ) chosen ON true
 ), matching_phone AS (`

export async function installAdditionalWhatsapp(db) {
  const registry = await readFile(new URL('../setup-sara-additional-whatsapp.sql',import.meta.url),'utf8')
  // The caller holds a single installation transaction. pg and PGlite both support
  // multi-statement scripts, but PGlite uses exec rather than its prepared query API.
  if(typeof db.exec==='function') await db.exec(registry)
  else await db.query(registry)
  const read = async signature => (await db.query('SELECT pg_get_functiondef($1::regprocedure) AS ddl',[signature])).rows[0].ddl.replaceAll('\r\n','\n')
  const candidate = await read(definitions.candidate)
  if(!candidate.includes('additional_whatsapp ag')) await db.query(extendMemory(candidate,'b."contactId"'))
  let bundle = await read(definitions.bundle)
  if(bundle.includes("jsonb_build_object('alternateGrantRef',t.alternate_grant,'alternateCanExtend',t.can_extend)") && bundle.includes(alternateTurn)) return
  bundle = extendMemory(bundle,'k.contact_key')
  bundle = once(bundle, '), current_turn AS (', '), requested_turn AS (')
  bundle = once(bundle,'AS recent_receipts FROM public."AttentionMessage" earlier',
    'AS recent_receipts,earlier.text AS request_text,earlier."sentAt" AS request_at FROM public."AttentionMessage" earlier')
  bundle = once(bundle,'END AS recent_receipts\n   FROM authority',
    `END AS recent_receipts,
     CASE WHEN movil_collections_live.support_intent(m.text) IS NOT NULL THEN m.text ELSE recent.request_text END AS request_text,
     CASE WHEN movil_collections_live.support_intent(m.text) IS NOT NULL THEN m."sentAt" ELSE recent.request_at END AS request_at
   FROM authority`)
  bundle = once(bundle,'), matching_phone AS (',alternateTurn)
  const scope = 'JOIN public."Credito" c ON movil_collections_identity.phone(c."clienteTelefono")=t.contact_key'
  bundle = once(bundle,scope,`JOIN public."Credito" c ON CASE WHEN t.alternate_grant IS NOT NULL THEN c.id=t.alternate_credit
     ELSE movil_collections_identity.phone(c."clienteTelefono")=t.contact_key END`)
  bundle = once(bundle,'ELSE NULL END FROM identity_ok t',`|| CASE WHEN t.alternate_grant IS NOT NULL THEN jsonb_build_object('alternateGrantRef',t.alternate_grant,'alternateCanExtend',t.can_extend) ELSE '{}'::jsonb END
 ELSE NULL END FROM identity_ok t`)
  await db.query(bundle)
  if(!(await read(definitions.bundle)).includes(alternateTurn))throw Error('Additional WhatsApp projection was not installed')
}
