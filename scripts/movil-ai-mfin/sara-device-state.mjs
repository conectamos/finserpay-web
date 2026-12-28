// Only reports flags recorded by FINSER. No device identifiers, provider reads or commands.
const helper = 'movil_collections_live.device_state_question'
const normalize = "trim(regexp_replace(translate(lower(coalesce(raw,'')),'áéíóúü','aeiouu'),'[[:punct:][:space:]¡¿]+',' ','g'))"
const grammar = [
  '(mi |el )?(celular|telefono|equipo|dispositivo) (esta|sigue) (bloqueado|desbloqueado)',
  '(esta|sigue) (bloqueado|desbloqueado) (mi |el )?(celular|telefono|equipo|dispositivo)',
  '(por que )?(me )?(bloquearon|desbloquearon) (mi |el )?(celular|telefono|equipo|dispositivo)',
  '(por que |si )?(esta|sigue) (mi |el )?(celular|telefono|equipo|dispositivo) (bloqueado|desbloqueado)',
  '(estado|estatus) (de|del) bloqueo( de (mi|el) (equipo|dispositivo|celular|telefono))?',
  '(estado|estatus) (de mi|del) (equipo|dispositivo|celular|telefono)',
  '(el |mi )?(bloqueo|desbloqueo) (de mi |del )(equipo|dispositivo|celular|telefono)( ya)? (figura|se confirmo|se registro)',
].join('|')
const devicePattern = "'^(por favor )?(ya |quiero saber (si |el )?|dime (si |el )?|cual es el |consultar (el )?)?("+grammar+")( por favor)?$'"
const creditList = "'^(por favor )?(consultar |ver |dime |quiero ver |quisiera saber )?(mis creditos( activos| asociados)?|que creditos tengo|cuantos creditos tengo|creditos asociados a mi cedula)( por favor)?$'"

function once(ddl,anchor,replacement) {
  if(ddl.split(anchor).length!==2) throw Error('Unexpected collections device state migration baseline')
  return ddl.replace(anchor,()=>replacement)
}

export async function installSaraDeviceState(db) {
  const read=async signature=>(await db.query('SELECT pg_get_functiondef($1::regprocedure) AS definition',[signature])).rows[0].definition.replaceAll('\r\n','\n')
  await db.query(`CREATE OR REPLACE FUNCTION ${helper}(raw text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $body$
    SELECT ${normalize} ~ ${devicePattern}
  $body$`)
  await db.query(`REVOKE ALL ON FUNCTION ${helper}(text) FROM PUBLIC`)
  const checks=await db.query(`SELECT has_column_privilege(b.proowner,'public."Credito"','bloqueoMora','SELECT')
    AND has_column_privilege(b.proowner,'public."Credito"','bloqueoRobo','SELECT')
    AND has_function_privilege(b.proowner,$1::regprocedure,'EXECUTE') AS ok FROM pg_proc b
    WHERE b.oid='movil_collections_identity.read_bundle(text,text,text,uuid,uuid)'::regprocedure`,[helper+'(text)'])
  if(checks.rows.length!==1||checks.rows[0].ok!==true) throw Error('Existing credit source lacks device flag access')
  const support=await read('movil_collections_live.support_intent(text)')
  // support_intent is an invoker function; keep its matching self-contained so
  // existing callers never need privileges on the private read-bundle helper.
  const classifier=`WHEN message~${devicePattern} OR message~${creditList} THEN 'balance'`
  if(!support.includes(classifier)) await db.query(once(support,'SELECT CASE WHEN message~','SELECT CASE '+classifier+' WHEN message~'))
  const bundle=await read('movil_collections_identity.read_bundle(text,text,text,uuid,uuid)')
  const topic=`${helper}(t.request_text) AND t.intent='balance'`
  const fields='c."bloqueoMora",c."bloqueoRobo"'
  const pinned=`jsonb_build_object('deviceLock',jsonb_build_object('mora',c."bloqueoMora",'robo',c."bloqueoRobo"))`
  const tag="jsonb_build_object('supportTopic','device-lock')"
  const allowed=`(NOT (${topic}) OR t.alternate_grant IS NULL)`
  if([fields,pinned,tag,allowed].every(fragment=>bundle.includes(fragment))) return
  if(bundle.includes("'deviceLock'")||bundle.includes("'supportTopic'")) throw Error('Partial device state projection')
  let ddl=once(bundle,'SELECT c.id,c.folio,c.estado,','SELECT c.id,c.folio,c.estado,'+fields+',')
  ddl=once(ddl,'WHERE t.supplied_document IS NOT NULL AND (SELECT count(*) FROM matching_phone)',
    'WHERE t.supplied_document IS NOT NULL AND '+allowed+' AND (SELECT count(*) FROM matching_phone)')
  ddl=once(ddl,"jsonb_agg((CASE WHEN t.intent='balance' THEN jsonb_build_object('payoffTerms',",
    `jsonb_agg((CASE WHEN ${topic} THEN ${pinned} ELSE '{}'::jsonb END) || (CASE WHEN t.intent='balance' THEN jsonb_build_object('payoffTerms',`)
  ddl=once(ddl,'ELSE NULL END FROM identity_ok t',`|| CASE WHEN ${topic} THEN ${tag} ELSE '{}'::jsonb END
 ELSE NULL END FROM identity_ok t`)
  await db.query(ddl)
}
