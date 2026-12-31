import {createHash} from 'node:crypto'
import {verifySaraBirthyearAuth} from './sara-birthyear-auth.mjs'

const live='movil_collections_live',identity='movil_collections_identity'
const reserveSignature=live+'.reserve(text,text,text,uuid,integer,text,text,text,text,text,text)'
const route=identity+'.sara_image_handoff_route'
const hash=value=>createHash('sha256').update(value).digest('hex')
const copy='Recibí tu imagen. Voy a pasarla a un asesor para que la revise.'
const anchor=`RETURN QUERY SELECT 'reserved'::text,oid,lease,row.contact_key,row.inbound_at,`

// This block executes after the native candidate and exact reply were checked,
// while the existing reservation transaction holds the conversation row lock.
// Queue the image review even if Meta never accepts its acknowledgement.
const queue=`IF expected_kind='handoff' AND expected_reply='${copy}'
  AND expected_source_digest IS NULL AND expected_document_digest IS NULL
  AND ${route}(s,rev,proof,inbound) IN ('image','followup') THEN
   WITH target AS MATERIALIZED (
     SELECT c.id,c."assigneeKey" IS NULL AND c."assigneeUserId" IS NULL AND c."assigneeSellerId" IS NULL AS unassigned,
       c."assigneeKey"='analyst:51' AND c."assigneeUserId"=51 AND c."assigneeSellerId" IS NULL AND EXISTS(
         SELECT FROM public."Usuario" u JOIN public."Rol" r ON r.id=u."rolId"
         JOIN public."Sede" se ON se.id=u."sedeId" JOIN public."Aliado" al ON al.id=se."aliadoId"
         WHERE u.id=51 AND lower(trim(u.nombre))='agente ia' AND upper(trim(r.nombre))='ANALISTA_APROBACION'
           AND u.activo AND se.activa AND al.activo AND upper(trim(al.codigo))='FINSERPAY'
         FOR SHARE OF u,r,se,al
       ) AS institutional FROM public."AttentionConversation" c
       WHERE c.id=loc AND c.version=expected_version AND c.status<>'closed'
   ), moved AS (
     UPDATE public."AttentionConversation" c SET mode='human_requested',
       status=CASE WHEN target.unassigned OR target.institutional THEN 'pending' ELSE c.status END,
       "closedAt"=CASE WHEN target.unassigned OR target.institutional THEN NULL ELSE c."closedAt" END,
       "assigneeKey"=CASE WHEN target.institutional THEN NULL ELSE c."assigneeKey" END,
       "assigneeName"=CASE WHEN target.institutional THEN NULL ELSE c."assigneeName" END,
       "assigneeUserId"=CASE WHEN target.institutional THEN NULL ELSE c."assigneeUserId" END,
       version=c.version+1,"updatedAt"=clock_timestamp()
     FROM target WHERE c.id=target.id AND (c.mode<>'human_requested' OR target.institutional
       OR (target.unassigned AND (c.status<>'pending' OR c."closedAt" IS NOT NULL))) RETURNING c.version
   ), rebound AS (
     UPDATE ${live}.turn turn_row SET expected_version=moved.version FROM moved
       WHERE turn_row.inbound_id=inbound AND turn_row.outbox_id=oid RETURNING turn_row.expected_version
   ) UPDATE public."AttentionMetaOutbox" out_row SET "conversationVersion"=rebound.expected_version
     FROM rebound WHERE out_row.id=oid;
 END IF;
 ${anchor}`

async function definition(db){
  const {rows}=await db.query(`SELECT p.prosrc AS body,pg_get_functiondef(p.oid) AS ddl,p.proowner::text AS owner,p.proacl::text AS acl,
    p.proconfig::text AS config,p.provolatile AS volatility,p.prosecdef AS definer,p.proretset AS retset,p.prorettype::text AS rettype,
    p.proargtypes::text AS args,p.proargnames::text AS argnames,p.procost AS cost,p.prorows AS estimate
    FROM pg_proc p WHERE p.oid=to_regprocedure($1) AND p.proowner=current_user::regrole`,[reserveSignature])
  if(rows.length!==1)throw Error('Missing Sara image queue reservation')
  const {body,ddl,...authority}=rows[0]
  return {body,ddl,authority}
}

export async function verifySaraImageHandoffQueue(db){
  await verifySaraBirthyearAuth(db,{access:'active'})
  const installed=await definition(db)
  if(installed.body.split(queue).length!==2||installed.authority.definer!==true||installed.authority.config!=='{search_path=pg_catalog}')
    throw Error('Sara image queue reservation missing')
  return true
}

export async function upgradeSaraImageHandoffQueue(db){
  await verifySaraBirthyearAuth(db,{access:'active'})
  const prior=await definition(db)
  if(prior.body.split(queue).length===2)return verifySaraImageHandoffQueue(db)
  if(prior.body.includes(copy)||prior.body.split(anchor).length!==2||prior.ddl.split(prior.body).length!==2||
    prior.authority.definer!==true||prior.authority.config!=='{search_path=pg_catalog}')throw Error('Unexpected Sara image queue reservation baseline')
  const body=prior.body.replace(anchor,()=>queue)
  await db.query(prior.ddl.replace(prior.body,()=>body))
  const next=await definition(db)
  if(next.body!==body||JSON.stringify(next.authority)!==JSON.stringify(prior.authority))throw Error('Sara image queue reservation authority changed')
  const updated=await db.query(`UPDATE ${identity}.birth_manifest SET functions=jsonb_set(functions,ARRAY[$1,'sha'],to_jsonb($2::text),false)
    WHERE singleton AND active AND functions#>>ARRAY[$1,'sha']=$3 RETURNING singleton`,[reserveSignature,hash(body),hash(prior.body)])
  if(updated.rows.length!==1)throw Error('Sara image queue reservation manifest drift')
  return verifySaraImageHandoffQueue(db)
}
