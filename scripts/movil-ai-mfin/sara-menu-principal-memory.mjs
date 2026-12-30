const priorVerified="prev.action_kind IN ('balance','document') AND prev.source_digest IS NOT NULL"
const identity='movil_collections_identity'
const identifiedMenu='¡Listo! ¿Qué quieres revisar de tu crédito?'

// The new menu is a public clarification, so it carries no source digest.
// A subsequent private lookup can reuse its document only for the canonical
// primary contact and only after rechecking the actual delivered native turn.
// The reader still performs its ordinary per-credit authorization checks.
export function transformSaraMenuPrincipalMemory(body,recipient){
  if(typeof body!=='string'||!['b."contactId"','k.contact_key'].includes(recipient))throw Error('Unexpected Sara menu memory binding')
  const document=`${identity}.sara_document_text(d.text)`
  const principal=`${identity}.phone(c.phone)=${recipient}`
  const primaryMenu=`(prev.action_kind='clarification' AND prev.source_digest IS NULL AND prev.document_digest IS NULL
      AND prev.conversation_id=d."conversationId" AND prev.scope_ref=s AND prev.owner_revision=rev AND prev.proof_digest=proof
      AND ${document} IS NOT NULL AND d."metaPhoneNumberId"=a.phone_number_id
      AND d."metaWamid"~'^wamid[.][A-Za-z0-9_+/=.-]+$' AND d."externalId"='meta:'||d."metaWamid"
      AND (d.attachment IS NULL OR d.attachment='null'::jsonb) AND d."sentAt">=a.paused_at
      AND c.id=d."conversationId" AND c.channel='whatsapp' AND c."metaManaged" AND c.status<>'closed'
      AND ${recipient}~'^573[0-9]{9}$' AND ${principal}
      AND sent."conversationId"=d."conversationId" AND sent."contactId"=${recipient}
      AND sent."phoneNumberId"=a.phone_number_id AND sent."wabaId"=a.waba_id
      AND sent."actorKey"='SYSTEM_MOVIL' AND sent."userId" IS NULL AND sent."authorName"='Sara · MOVIL AI'
      AND sent.status IN ('delivered','read') AND sent.text='${identifiedMenu}' AND sent."messageId" IS NOT NULL
      AND sent.wamid~'^wamid[.][A-Za-z0-9_+/=.-]+$' AND sent."sendStartedAt" BETWEEN d."sentAt" AND m."sentAt"
      AND EXISTS(SELECT FROM public."AttentionMessage" confirmed_menu WHERE confirmed_menu.id=sent."messageId"
        AND confirmed_menu."conversationId"=d."conversationId" AND confirmed_menu.direction='outbound'
        AND confirmed_menu."metaPhoneNumberId"=a.phone_number_id AND confirmed_menu."metaWamid"=sent.wamid
        AND confirmed_menu."externalId"='meta:'||sent.wamid AND confirmed_menu.author='Sara · MOVIL AI'
        AND confirmed_menu.text=sent.text AND confirmed_menu."sentAt" BETWEEN d."sentAt" AND m."sentAt")
      AND EXISTS(SELECT FROM ${identity}.birth_inbound(s,rev,proof,inbound) matched_menu_binding
        WHERE matched_menu_binding.conversation_id=c.id AND matched_menu_binding.phone_number_id=a.phone_number_id
          AND matched_menu_binding.waba_id=a.waba_id AND matched_menu_binding.contact_key=${recipient})
      AND EXISTS(SELECT FROM public."Credito" menu_credit WHERE ${identity}.phone(menu_credit."clienteTelefono")=${recipient}
        AND ${identity}.document(menu_credit."clienteDocumento",menu_credit."clienteTipoDocumento")=${document}
        AND ${identity}.birth_credit_eligible(menu_credit.estado,menu_credit."equalityService",menu_credit."contratoSnapshot"))
      AND NOT EXISTS(SELECT FROM public."Credito" other_menu_credit WHERE ${identity}.phone(other_menu_credit."clienteTelefono")=${recipient}
        AND ${identity}.document(other_menu_credit."clienteDocumento",other_menu_credit."clienteTipoDocumento") IS DISTINCT FROM ${document})
      AND (c."linkedCreditId" IS NULL OR EXISTS(SELECT FROM public."Credito" linked_menu_credit WHERE linked_menu_credit.id=c."linkedCreditId"
        AND ${identity}.phone(linked_menu_credit."clienteTelefono")=${recipient}
        AND ${identity}.document(linked_menu_credit."clienteDocumento",linked_menu_credit."clienteTipoDocumento")=${document})))`
  const next=`(${priorVerified} OR ${primaryMenu})`
  if(body.split(priorVerified).length!==2)throw Error('Unexpected Sara principal memory baseline')
  if(body.includes(next))return body
  if(body.includes('confirmed_menu')||body.includes('matched_menu_binding'))throw Error('Partial Sara principal menu memory update')
  return body.replace(priorVerified,()=>next)
}
