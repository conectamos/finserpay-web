import {readFile} from 'node:fs/promises'
import {salesChanges} from './sara-natural-conversation.mjs'

const live='movil_collections_live'
const mode="current_setting('finser.sofia_commercial_mode',true)='v1'"
const sofia='Sofía · MOVIL AI',sara='Sara · MOVIL AI'
const quote=value=>"'"+value.replaceAll("'","''")+"'"
const catalogPath=new URL('../../lib/integraciones/movil-ai/collections-live/sofia-commercial-copy.json',import.meta.url)
const candidate=live+'.candidate(text,text,text,uuid,uuid)'
const actorFor=kind=>"(CASE WHEN "+kind+"='sales' THEN "+quote(sofia)+" ELSE "+quote(sara)+" END)"
const canonical=value=>"trim(regexp_replace(translate(lower(coalesce("+value+",'')),'áéíóúü','aeiouu'),'[[:punct:][:space:]¡¿]+',' ','g'))"

function replaceOnce(sql,before,after) {
  if(sql.split(before).length!==2)throw Error('Unexpected commercial routing installation baseline')
  return sql.replace(before,()=>after)
}
async function definition(db,sig){
  const {rows}=await db.query('SELECT prosrc AS body,pg_get_functiondef(oid) AS ddl FROM pg_proc WHERE oid=$1::regprocedure',[sig])
  return rows[0]
}

const actorProof=`CREATE OR REPLACE FUNCTION ${live}.sofia_confirmed_outbound(s text,rev text,proof text,conversation uuid,message_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $sales$
 SELECT EXISTS(SELECT FROM ${live}.turn t JOIN public."AttentionMetaOutbox" o ON o.id=t.outbox_id AND o."conversationId"=t.conversation_id
   JOIN public."AttentionMessage" sent ON sent.id=o."messageId" AND sent."conversationId"=conversation
   JOIN ${live}.scope a ON a.scope_ref=t.scope_ref AND a.owner_revision=t.owner_revision AND a.proof_digest=t.proof_digest
   WHERE t.scope_ref=s AND t.owner_revision=rev AND t.proof_digest=proof AND t.conversation_id=conversation AND t.action_kind='sales'
   AND sent.id=message_id AND sent.direction='outbound' AND sent.author=${quote(sofia)} AND sent.text=o.text
   AND o.wamid~'^wamid[.][A-Za-z0-9_+/=.-]+$' AND length(o.wamid)<=506 AND sent."metaWamid"=o.wamid AND sent."externalId"='meta:'||o.wamid
   AND o."actorKey"='SYSTEM_MOVIL' AND o."userId" IS NULL AND o."authorName"=${quote(sofia)} AND o.template IS NULL AND o.attachment IS NULL
   AND o.status IN ('accepted','sent','delivered','read') AND o."acceptedAt" IS NOT NULL AND o."sendStartedAt" IS NOT NULL
   AND o."phoneNumberId"=a.phone_number_id AND o."wabaId"=a.waba_id AND sent."metaPhoneNumberId"=a.phone_number_id
   AND t.source_digest IS NULL AND t.document_digest IS NULL)
$sales$`

function salesReply(c) {
  const lit=quote
  return `CREATE OR REPLACE FUNCTION ${live}.sofia_commercial_reply(s text,rev text,proof text,inbound uuid,contact text)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $sales$
DECLARE m record; prior record;msg text;device text;price text;menu_family text;selected_label text;
 has_generic_device boolean:=false;has_mode boolean;has_capacity boolean;has_condition boolean;
BEGIN
 IF NOT coalesce(${mode},false) THEN RETURN NULL; END IF;
 SELECT src.*,a.phone_number_id,a.waba_id INTO m FROM ${live}.authorized(s,rev,proof) a
   JOIN public."AttentionMessage" src ON src.id=inbound AND src."metaPhoneNumberId"=a.phone_number_id AND src.direction='inbound'
   WHERE (src.attachment IS NULL OR src.attachment='null'::jsonb) AND length(src.text) BETWEEN 1 AND 240
     AND src."externalId"='meta:'||src."metaWamid" AND src."metaWamid"~'^wamid[.][A-Za-z0-9_+/=.-]+$';
 IF NOT FOUND THEN RETURN NULL; END IF;
 msg:=regexp_replace(${canonical('m.text')},'^(hola|buen(os)? dias|buenas tardes|buenas noches|buenas)( (sara|sofia))? ','');
 msg:=regexp_replace(msg,'^(por favor |(solo )?(quisiera|quiero) (saber|averiguar) |me puedes decir |me podrias decir )','');
 msg:=regexp_replace(msg,' (porfa|por favor|gracias)$','');
 IF msg ~ '(^| )(mi (credito|saldo|cuota|deuda)|mis (pagos|cuotas|recibos)|prorroga|recibo|paz y salvo|deuda|liquidar|vencimiento|mora|bloque[a-z]*|desbloque[a-z]*|repar[a-z]*|garantia|asesor humano|una persona|no me escrib[a-z]*|no autorizo|cancelar|no quiero|no enviar mensajes)( |$)' THEN RETURN NULL; END IF;
 device:='((el |un |la )?(celular |telefono |equipo )?((apple )?iphone ?[0-9]{1,2}|samsung( galaxy)?|galaxy|xiaomi|redmi|poco|motorola|huawei|honor|oppo|infinix|tecno|vivo|realme)( (pro|max|plus|mini|ultra|lite|galaxy|redmi|note|edge|neo|play|power|de|gb|tb|nuevo|exhibicion|cpo|[a-z]{0,3}[0-9]{1,4}[a-z]{0,2})){0,7}|(un |el )?(celular|telefono|equipo))';
 has_mode:=msg~'(^| )(de contado|al contado|en efectivo|a credito|financiad[oa])( |$)';
 has_capacity:=msg~'(^| )[0-9]{1,4} ?(gb|tb)( |$)';
 has_condition:=msg~'(^| )(nuevo|cpo|exhibicion)( |$)';
 -- The old receive policy and candidate retain credit, human, stop, attachment and eligibility priority.
 IF msg~'^(cuanto (vale|cuesta|sale)|que (vale|cuesta)|que precio tiene|precio|valor|quiero comprar|quiero cotizar|busco|cotizame|cual es el (precio|valor))( (el|del|de|un|la|celular|equipo|telefono)){0,4} (apple )?iphone ?[0-9]' THEN
   price:=${live}.sofia_finser_iphone_price(msg,has_mode);
   IF price IS NOT NULL THEN RETURN price; END IF;
 END IF;
 IF msg~'^(cuanto (vale|cuesta|sale)|que (vale|cuesta)|que precio tiene|precio|valor|quiero comprar|quiero cotizar|busco|cotizame|cual es el (precio|valor))( (el|del|de|un|la|celular|equipo|telefono)){0,4} (samsung|xiaomi|redmi|motorola|huawei|honor|oppo|infinix|tecno|vivo|realme|poco) ' THEN
   price:=${live}.sofia_finser_android_price(msg,has_mode);
   RETURN coalesce(price,${lit(c.askModel)});
 END IF;
 IF msg ~ ('^((cuanto (vale|cuesta|sale)|que (vale|cuesta)|cual es el (precio|valor) (de(l)? )?|que precio (tiene|vale)|precio (de(l)? )?|valor (de(l)? )?|quiero (comprar|cotizar)|quisiera (comprar|cotizar)|necesito (comprar|cotizar)|cotizame|busco|quiero) ?)'||device||'( de contado| al contado| a credito| financiado| en efectivo)?$') THEN
   has_generic_device:=msg~'(^| )(celular|telefono|equipo)( de contado| al contado| a credito| financiado| en efectivo)?$';
   IF NOT has_generic_device THEN
   price:=${live}.sofia_finser_iphone_price(msg,has_mode);
   IF price IS NOT NULL THEN RETURN price; END IF;
   IF has_mode AND msg LIKE '%iphone%' THEN RETURN CASE WHEN has_condition THEN ${lit(c.priceUnavailable)} ELSE ${lit(c.askCondition)} END; END IF;
   IF has_mode AND has_capacity THEN RETURN ${lit(c.priceUnavailable)}; END IF;
   IF has_mode THEN RETURN ${lit(c.askCapacity)}; END IF;
   IF msg~'(^| )(apple )?iphone ?13( (de )?[0-9]{1,4} ?(gb|tb))?$' THEN RETURN ${lit(c.askModeIphone13)}; END IF;
   RETURN ${lit(c.askMode)};
   END IF;
 END IF;
 -- Only the immediately preceding message can provide structured commercial context.
 SELECT o.text,origin.text AS question INTO prior
   FROM (SELECT p.* FROM public."AttentionMessage" p WHERE p."conversationId"=m."conversationId" AND p.id<>inbound
     AND (p."sentAt",p.id)<(m."sentAt",m.id) ORDER BY p."sentAt" DESC,p.id DESC LIMIT 1) sent
   JOIN public."AttentionMetaOutbox" o ON o."messageId"=sent.id AND o."conversationId"=sent."conversationId"
   JOIN ${live}.turn t ON t.outbox_id=o.id AND t.scope_ref=s AND t.owner_revision=rev AND t.proof_digest=proof
   JOIN public."AttentionMessage" origin ON origin.id=t.inbound_id AND origin.direction='inbound' AND origin."conversationId"=sent."conversationId"
   WHERE ${live}.sofia_confirmed_outbound(s,rev,proof,sent."conversationId",sent.id)
   AND origin."metaPhoneNumberId"=m.phone_number_id AND origin."externalId"='meta:'||origin."metaWamid"
   AND o."contactId"=contact AND o.status IN ('delivered','read') AND sent."deliveryStatus" IN ('delivered','read')
   AND sent."sentAt"<m."sentAt" AND sent."sentAt">m."sentAt"-interval '23 hours'
   AND (m."replyToWamid" IS NULL OR m."replyToWamid"=sent."metaWamid")
   AND NOT EXISTS(SELECT FROM public."AttentionMessage" peer WHERE peer."conversationId"=sent."conversationId" AND peer."sentAt"=sent."sentAt" AND peer.id<>sent.id);
 IF FOUND AND starts_with(prior.text,'Precios base de FINSER PAY para iPhone ') THEN
   menu_family:=(regexp_match(split_part(prior.text,chr(10),1),'^Precios base de FINSER PAY para (iPhone ([6-9]|1[0-9])( Pro Max| Pro| Plus| mini)?):$'))[1];
   IF has_generic_device THEN RETURN coalesce(${live}.sofia_finser_iphone_price(lower(menu_family),false),${lit(c.priceUnavailable)}); END IF;
   IF msg~'^[1-3]$' THEN
     selected_label:=(regexp_match(split_part(prior.text,chr(10),1+msg::integer),'^• (iPhone [^:]+): '))[1];
   ELSIF msg~'^(el |la |quiero |prefiero )?(de )?(32|64|128|256|512|1024)( ?(gb|gigas?))?$|^(de )?[12] ?tb$|^(el |de |lo prefiero )?(nuevo|exhibicion|cpo)$' THEN
     IF msg~'[0-9]' THEN
       msg:=(regexp_match(msg,'[0-9]+'))[1]||CASE WHEN msg~'tb$' THEN ' tb' ELSE ' gb' END;
     ELSE msg:=(regexp_match(msg,'(cpo|exhibicion|nuevo)$'))[1]; END IF;
     price:=${live}.sofia_finser_iphone_price(lower(menu_family)||' '||msg,false);
     selected_label:=(regexp_match(price,'^El precio base del (iPhone [^:]+) en FINSER PAY es '))[1];
   END IF;
   IF selected_label IS NOT NULL AND position(chr(10)||'• '||selected_label||': $' IN prior.text)>0 THEN
     RETURN coalesce(${live}.sofia_finser_iphone_price(${canonical('selected_label')},false),${lit(c.priceUnavailable)});
   END IF;
 END IF;
 IF has_generic_device THEN
   IF FOUND AND prior.text IN (${lit(c.askModeIphone13)},${lit(c.askMode)}) THEN RETURN prior.text; END IF;
   RETURN ${lit(c.askModel)};
 END IF;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF starts_with(prior.text,'El precio base del ') AND prior.text LIKE '% ¿Lo quieres de contado o financiado?'
   AND msg~'^(lo (quiero|busco) )?(contado|de contado|al contado|efectivo|en efectivo|financiad[oa]|financiacion|a credito|credito)$' THEN
   selected_label:=(regexp_match(prior.text,'^El precio base del ([^:]+) en FINSER PAY es '))[1];
   RETURN coalesce(${live}.sofia_finser_iphone_price(${canonical('selected_label')},true),${live}.sofia_finser_android_price(${canonical('selected_label')},true),${lit(c.priceUnavailable)});
 END IF;
 IF prior.text IN (${lit(c.askModel)},${lit(c.askVariant)}) THEN
   price:=coalesce(${live}.sofia_finser_iphone_price(msg,has_mode),${live}.sofia_finser_android_price(msg,has_mode));
   IF price IS NOT NULL THEN RETURN price; END IF;
 END IF;
 IF prior.text=${lit(c.askModel)} AND msg~('^'||device||'$') AND msg!~'^(un |el )?(celular|equipo|telefono)$' THEN
   IF msg~'^(el |un )?(apple )?iphone ?13( (de )?[0-9]{1,4} ?(gb|tb))?$' THEN RETURN ${lit(c.askModeIphone13)}; END IF;
   RETURN ${lit(c.askMode)};
 END IF;
 IF prior.text IN (${lit(c.askMode)},${lit(c.askModeIphone13)}) AND msg~'^(lo (quiero|busco) )?(contado|de contado|al contado|efectivo|en efectivo|financiad[oa]|financiacion|a credito|credito)$' THEN
   price:=${live}.sofia_finser_iphone_price(${canonical('prior.question')},true);
   IF price IS NOT NULL THEN RETURN price; END IF;
   IF lower(prior.question) LIKE '%iphone%' THEN RETURN CASE WHEN ${canonical('prior.question')}~'(^| )(cpo|exhibicion|nuevo)( |$)' THEN ${lit(c.priceUnavailable)} ELSE ${lit(c.askCondition)} END; END IF;
   IF ${canonical('prior.question')}~'(^| )[0-9]{1,4} ?(gb|tb)( |$)' THEN RETURN ${lit(c.priceUnavailable)}; END IF;
   RETURN ${lit(c.askCapacity)};
 END IF;
 IF (prior.text=${lit(c.askCondition)} AND msg~'^(lo (quiero|prefiero) )?(nuevo|de exhibicion|exhibicion|cpo|cualquiera)$')
   OR (prior.text=${lit(c.askCapacity)} AND msg~'^(de |el de |quiero el de )?(32|64|128|256|512|1024)( ?(gb|gigas?))?$|^(1|2) ?tb$|^(no se|cualquiera|la basica)$') THEN
   IF msg~'[0-9]' THEN msg:=(regexp_match(msg,'[0-9]+'))[1]||CASE WHEN msg~'tb$' THEN ' tb' ELSE ' gb' END; END IF;
   price:=${live}.sofia_finser_iphone_price(${canonical('prior.question')}||' '||msg,${canonical('prior.question')}~'(^| )(de contado|al contado|en efectivo|a credito|financiad[oa])( |$)');
   IF price IN (${lit(c.askCondition)},${lit(c.askCapacity)}) THEN RETURN ${lit(c.priceUnavailable)}; END IF;
   RETURN coalesce(price,${lit(c.priceUnavailable)});
 END IF;
 RETURN NULL;
END $sales$`
}

async function installConstraints(db) {
  // Compare server-deparsed constraints on the same engine before replacing either.
  const kinds=['greeting','thanks','clarification','request-document','payment-help','balance','document','handoff']
  const oldActor='(("userId" IS NOT NULL AND "actorKey"<>\'SYSTEM_MOVIL\') OR ("userId" IS NULL AND "actorKey"=\'SYSTEM_MOVIL\' AND "authorName"='+quote(sara)+' AND template IS NULL))'
  const newActor=oldActor.replace('"authorName"='+quote(sara),'("authorName"='+quote(sara)+' OR ("authorName"='+quote(sofia)+' AND attachment IS NULL))')
  const kind=items=>'action_kind IN ('+items.map(quote).join(',')+')'
  await db.query(`CREATE TEMP TABLE sofia_routing_check_shape ("userId" int,"actorKey" text,"authorName" text,template jsonb,attachment jsonb,action_kind text,
    CONSTRAINT oldactor CHECK(${oldActor}), CONSTRAINT newactor CHECK(${newActor}),
    CONSTRAINT oldkind CHECK(${kind(kinds)}), CONSTRAINT newkind CHECK(${kind([...kinds,'sales'])})) ON COMMIT DROP`)
  const read=async(table,name)=>(await db.query('SELECT pg_get_constraintdef(oid) AS value FROM pg_constraint WHERE conrelid=$1::regclass AND conname=$2 AND convalidated',[table,name])).rows[0]?.value
  for(const [table,name,suffix] of [['public."AttentionMetaOutbox"','AttentionMetaOutbox_movil_actor','actor'],[live+'.turn','turn_action_kind_check','kind']]){
    const actual=await read(table,name)
    const next=await read('pg_temp.sofia_routing_check_shape','new'+suffix)
    if(actual===next)continue
    if(!actual||actual!==await read('pg_temp.sofia_routing_check_shape','old'+suffix))throw Error('Unexpected existing commercial actor constraint')
    await db.query('ALTER TABLE '+table+' DROP CONSTRAINT "'+name+'", ADD CONSTRAINT "'+name+'" '+next)
  }
  await db.query('DROP TABLE pg_temp.sofia_routing_check_shape')
}

async function installActorBinding(db) {
  const fn=live+'.verify_sofia_turn'
  await db.query(`CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $actor$
    DECLARE key uuid;kind text;turn_conv uuid;o record;
    BEGIN
     IF TG_TABLE_SCHEMA='public' THEN key:=NEW.id; ELSE key:=NEW.outbox_id; END IF;
     SELECT * INTO o FROM public."AttentionMetaOutbox" WHERE id=key;
     IF NOT FOUND THEN RETURN NEW; END IF;
     SELECT action_kind,conversation_id INTO kind,turn_conv FROM ${live}.turn WHERE outbox_id=key;
     IF (kind IS NOT NULL AND turn_conv IS DISTINCT FROM o."conversationId") OR (kind IS NOT DISTINCT FROM 'sales') IS DISTINCT FROM (o."actorKey" IS NOT DISTINCT FROM 'SYSTEM_MOVIL' AND o."userId" IS NULL AND o."authorName" IS NOT DISTINCT FROM ${quote(sofia)})
       OR (kind IS NOT NULL AND (o."actorKey" IS DISTINCT FROM 'SYSTEM_MOVIL' OR o."userId" IS NOT NULL OR o."authorName" IS DISTINCT FROM ${actorFor('kind')})) THEN
       RAISE EXCEPTION 'Invalid service turn attribution' USING ERRCODE='23514';
     END IF;
     RETURN NEW;
    END $actor$`)
  await db.query('REVOKE ALL ON FUNCTION '+fn+'() FROM PUBLIC')
  for(const [table,name,triggers,when] of [
    ['public."AttentionMetaOutbox"','finser_sofia_outbox_actor','INSERT OR UPDATE OF "actorKey","userId","authorName","conversationId"',''],
    [live+'.turn','finser_sofia_turn_actor','INSERT OR UPDATE OF outbox_id,action_kind,conversation_id','']
  ]) {
    const existing=(await db.query(`SELECT tgfoid=to_regprocedure($3) AND tgdeferrable AND tginitdeferred AND tgenabled='O' AS valid FROM pg_trigger WHERE tgrelid=$1::regclass AND tgname=$2`,[table,name,fn+'()'])).rows[0]
    if(existing?.valid===true)continue
    if(existing)throw Error('Unexpected commercial actor constraint trigger')
    await db.query(`CREATE CONSTRAINT TRIGGER ${name} AFTER ${triggers} ON ${table} DEFERRABLE INITIALLY DEFERRED FOR EACH ROW ${when} EXECUTE FUNCTION ${fn}()`)
  }
}

async function installCandidate(db) {
  let {ddl,body}=await definition(db,candidate)
  const previousBody=body
  const proof=live+'.sofia_confirmed_outbound'
  const old="AND h.direction='outbound' AND h.author IS DISTINCT FROM 'Sara · MOVIL AI') AS message_at"
  const machine="AND h.direction='outbound' AND h.author IS DISTINCT FROM 'Sara · MOVIL AI' AND NOT (coalesce("+mode+",false) AND h.author IS NOT DISTINCT FROM "+quote(sofia)+" AND "+proof+"(s,rev,proof,c.id,h.id))) AS message_at"
  if(!body.includes(machine)) {
    const next=replaceOnce(body,old,machine)
    ddl=replaceOnce(ddl,body,next);body=next
  }
  if(!body.includes(live+'.sofia_commercial_reply(')) {
    const cols='inbound_id,conversation_id,conversation_version,inbound_at,contact_key,inbound_wamid'
    const oldBody=body
    body=`SELECT ${cols},CASE WHEN v.copy IS NULL THEN base.action_kind ELSE 'sales' END,coalesce(v.copy,base.reply_text)
      FROM (${body}) base(${cols},action_kind,reply_text)
      CROSS JOIN LATERAL (SELECT CASE WHEN ${mode} AND base.action_kind='clarification'
        AND base.reply_text IN ('Claro, con gusto te ayudo. ¿Quieres consultar tu crédito o revisar algún pago?',
          'Con gusto. ¿Qué quieres revisar primero, tu crédito o un pago?')
        THEN ${live}.sofia_commercial_reply(s,rev,proof,base.inbound_id,base.contact_key) END AS copy OFFSET 0) v`
    ddl=replaceOnce(ddl,oldBody,body)
  }
  if(body!==previousBody)await db.query(ddl)
}

async function installSendGuards(db) {
  const sigs=['reserve(text,text,text,uuid,integer,text,text,text,text,text,text)','start_send(text,text,text,uuid,uuid)','finish_send(text,text,text,uuid,uuid,text,boolean)','read_receipt(text,text,text,text,text)']
  for (const sig of sigs) {
    const {ddl,body}=await definition(db,live+'.'+sig)
    if(body.includes('sofia_sale_actor_v1'))continue
    let out=body
    if(sig.startsWith('reserve')) {
      const ref='IF NOT FOUND OR row.conversation_version<>expected_version THEN RETURN; END IF;'
      out=replaceOnce(out,ref,ref+`
 IF (expected_kind='sales' OR row.action_kind='sales') AND (NOT coalesce(${mode},false) OR expected_kind IS DISTINCT FROM 'sales'
     OR row.action_kind IS DISTINCT FROM 'sales' OR row.reply_text IS NULL OR row.reply_text IS DISTINCT FROM expected_reply
     OR expected_source_digest IS NOT NULL OR expected_document_digest IS NOT NULL) THEN RETURN; END IF; -- sofia_sale_actor_v1`)
      out=replaceOnce(out,"VALUES(oid,loc,NULL,'SYSTEM_MOVIL','Sara · MOVIL AI',","VALUES(oid,loc,NULL,'SYSTEM_MOVIL',"+actorFor('expected_kind')+',')
      out=replaceOnce(out,'AND previous.action_digest=action_digest','AND previous.action_digest=action_digest AND previous.action_kind IS NOT DISTINCT FROM expected_kind')
    } else if(sig.startsWith('read_receipt')) {
      const occurred='coalesce(o."deliveryAt",o."acceptedAt",o."sendStartedAt",o."updatedAt")'
      out=replaceOnce(out,occurred,"CASE WHEN t.action_kind='sales' AND o.status IN ('accepted','sent','delivered','read') THEN o.\"acceptedAt\" ELSE "+occurred+" END")
      out=replaceOnce(out,'AND o."actorKey"=\'SYSTEM_MOVIL\' AND o."userId" IS NULL','AND o."actorKey"=\'SYSTEM_MOVIL\' AND o."userId" IS NULL AND o."conversationId"=t.conversation_id AND o."authorName"='+actorFor('t.action_kind')+' /* sofia_sale_actor_v1 */')
    } else {
      const anchor='IF NOT FOUND OR o."actorKey"<>\'SYSTEM_MOVIL\' OR o."userId" IS NOT NULL'
      out=replaceOnce(out,anchor,anchor+' OR o."authorName" IS DISTINCT FROM '+actorFor('t.action_kind')+' OR o."conversationId" IS DISTINCT FROM t.conversation_id /* sofia_sale_actor_v1 */')
    }
    await db.query(replaceOnce(ddl,body,out))
  }
}

export function validateSofiaCommercialCopy(c) {
  const keys=['askModeIphone13','askMode','askModel','askCapacity','askCondition','askVariant','priceUnavailable',
    'contactNeiva','contactSeller','contactCity','contactPriorSeller']
  if(!c||typeof c!=='object'||Array.isArray(c)||Object.keys(c).length!==keys.length||!keys.every(k=>typeof c[k]==='string'&&c[k].trim()===c[k]&&c[k].length>=20&&c[k].length<=250)||
    new Set(Object.values(c)).size!==keys.length)throw Error('Invalid approved Sofía commercial copy')
  return c
}

async function approvedCommercialCopy(){
  return validateSofiaCommercialCopy(JSON.parse(await readFile(catalogPath,'utf8')))
}

const salesSignature=live+'.sofia_commercial_reply(text,text,text,uuid,text)'
const store='movil_collections_model'
const normalizeBody=body=>body.replaceAll('\r\n','\n')
const daptaSalesBaselines=[
  ['sales_ask_model','askModel'],['sales_ask_mode','askMode'],['sales_ask_variant','askVariant'],
  ['sales_ask_condition','askCondition'],['sales_ask_capacity','askCapacity'],
]

/** Reconstruct the exact installed natural-conversation body from the two
 * historical migrations. The only new logic canonicalizes a previously
 * delivered, proven Sofía question; it never emits or quotes a Dapta reply. */
function sofiaDaptaBodies(copy){
  const original=salesReply(copy).split('$sales$')
  if(original.length!==3)throw Error('Unexpected commercial definition')
  let baseline=normalizeBody(original[1])
  for(const [before,after] of salesChanges(copy))baseline=replaceOnce(baseline,before,after)
  const approved=daptaSalesBaselines.map(([descriptor,key])=>`(${quote(descriptor)},${quote(copy[key])})`).join(',')
  let next=replaceOnce(baseline,' SELECT o.text,origin.text AS question INTO prior',
    ' SELECT coalesce(dapta_prior.baseline,o.text) AS text,origin.text AS question INTO prior')
  const anchor='   WHERE '+live+'.sofia_confirmed_outbound(s,rev,proof,sent."conversationId",sent.id)'
  next=replaceOnce(next,anchor,`   LEFT JOIN LATERAL (
     SELECT min(p.baseline) AS baseline FROM ${store}.dapta_attempt d
     JOIN ${store}.dapta_catalog() p ON p.descriptor=d.descriptor AND p.kind='sales'
     JOIN (VALUES ${approved}) approved(descriptor,baseline) ON approved.descriptor=p.descriptor AND approved.baseline=p.baseline
     WHERE d.native_digest=${store}.native_digest(origin."metaPhoneNumberId",origin."metaWamid")
       AND d.scope_ref=t.scope_ref AND d.owner_revision=t.owner_revision AND d.proof_digest=t.proof_digest
       AND d.inbound_id=t.inbound_id AND d.conversation_version=t.expected_version AND d.state='settled'
       AND d.reserved_at>=origin."sentAt" AND d.settled_at>=d.reserved_at AND d.settled_at<=o."sendStartedAt"
       AND ${store}.dapta_is_social_copy(d.reply_text) AND length(d.reply_text) BETWEEN 2 AND 80 AND d.reply_text!~'[?¿]'
       AND o.text=d.reply_text||chr(10)||chr(10)||p.baseline
       HAVING count(*)=1
   ) dapta_prior ON true /* sofia_dapta_continuity_v1 */
${anchor}`)
  return {baseline,installed:next}
}

async function sofiaDaptaDefinition(db){
  const {rows}=await db.query(`SELECT p.prosrc AS body,pg_get_functiondef(p.oid) AS ddl,p.proowner::text AS owner,
    p.proowner=current_user::regrole AS owned,p.proacl::text AS acl,p.prosecdef AS definer,p.provolatile AS volatility,
    p.proconfig::text AS config,p.prorows::int AS estimate,p.procost::int AS cost,l.lanname AS language,
    p.proretset AS returns_set,pg_get_function_result(p.oid) AS result,p.proargnames::text AS args,
    p.proargmodes::text AS modes,p.proisstrict AS strict,p.proparallel AS parallel,p.proleakproof AS leakproof,
    NOT EXISTS(SELECT FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee<>p.proowner) AS owner_acl
    FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure($1)`,[salesSignature])
  if(rows.length!==1)throw Error('Missing commercial Dapta continuity function')
  const {body,ddl,...authority}=rows[0]
  if(!authority.owned||!authority.owner_acl||!authority.definer||authority.volatility!=='s'||
     authority.language!=='plpgsql'||authority.config!=='{search_path=pg_catalog}'||authority.estimate!==0||
     authority.returns_set||authority.result!=='text'||authority.args!=='{s,rev,proof,inbound,contact}')
    throw Error('Unexpected commercial Dapta continuity authority')
  return {body:normalizeBody(body),ddl:normalizeBody(ddl),authority}
}

async function ensureSofiaDaptaContinuity(db,readOnly){
  const bodies=sofiaDaptaBodies(await approvedCommercialCopy())
  const before=await sofiaDaptaDefinition(db)
  if(before.body!==bodies.installed){
    if(readOnly||before.body!==bodies.baseline)throw Error('Unexpected commercial Dapta continuity baseline')
    await db.query(replaceOnce(before.ddl,before.body,bodies.installed))
  }
  const after=await sofiaDaptaDefinition(db)
  if(after.body!==bodies.installed||JSON.stringify(after.authority)!==JSON.stringify(before.authority))
    throw Error('Commercial Dapta continuity authority changed')
  return true
}

// Called only after installation of the private Dapta ledger and catalog.
// Historical Dapta questions remain recognizable if the model is disabled.
export const installSofiaDaptaContinuity=db=>ensureSofiaDaptaContinuity(db,false)
export const verifySofiaDaptaContinuity=db=>ensureSofiaDaptaContinuity(db,true)

export async function installSaraCommercialRouting(db) {
  const c=await approvedCommercialCopy()
  await installConstraints(db)
  await installActorBinding(db)
  await db.query(actorProof)
  await db.query(iphonePriceSQL(c))
  await db.query(androidPriceSQL)
  const {rows:[dapta]}=await db.query("SELECT to_regclass('movil_collections_model.dapta_attempt') IS NOT NULL AS installed")
  if(dapta.installed)await verifySofiaDaptaContinuity(db)
  else await db.query(salesReply(c))
  for(const sig of ['sofia_confirmed_outbound(text,text,text,uuid,uuid)','sofia_commercial_reply(text,text,text,uuid,text)','sofia_finser_iphone_price(text,boolean)','sofia_finser_android_price(text,boolean)'])
    await db.query('REVOKE ALL ON FUNCTION '+live+'.'+sig+' FROM PUBLIC')
  await installCandidate(db)
  await installSendGuards(db)
}

/** A native welcome decision already handled by the signed Meta webhook is
 * not another conversational turn for Sara or Sofía. This only suppresses
 * duplicate replies. Sending the private plan still needs institutional proof. */
export async function installWelcomePermissionRouting(db) {
  const {ddl,body}=await definition(db,candidate)
  const guard=`NOT EXISTS(
      SELECT FROM public."AttentionAudit" a
      JOIN public."AttentionMessage" m ON m.id=base.inbound_id AND m."conversationId"=base.conversation_id
      JOIN public."WhatsAppAutomationMetaOutbox" o ON o.id::text=a.metadata->>'promptId'
      WHERE a."conversationId"=base.conversation_id AND a."actorKind"='system' AND a."actorKey"='SYSTEM_META'
        AND a."userId" IS NULL AND a."sellerId" IS NULL AND a.action='META_WELCOME_PERMISSION_DECISION'
        AND a.metadata->'version'='1'::jsonb AND a.metadata->>'decision' IN ('granted','declined')
        AND a.metadata->>'inboundId'=base.inbound_id::text AND a.metadata->>'inboundWamid'=base.inbound_wamid
        AND a.metadata->>'conversationId'=base.conversation_id::text AND a.metadata->>'mac'~'^[a-f0-9]{64}$'
        AND m.direction='inbound' AND m."metaWamid"=base.inbound_wamid AND m."replyToWamid"=a.metadata->>'promptWamid'
        AND o."templateName"='finser_permiso_plan_v1' AND o."operationKey"=a.metadata->>'operationKey'
        AND o."operationKey"~'^bienvenida:permiso:credito:[1-9][0-9]*$'
        AND o."conversationId"=base.conversation_id AND o."contactId"=base.contact_key AND o."phoneNumberId"=m."metaPhoneNumberId"
        AND o."sendStartedAt" IS NOT NULL AND (o.wamid=a.metadata->>'promptWamid'
          OR (o.wamid IS NULL AND o.status IN ('sending','uncertain')))
    ) /* welcome_permission_decision_v1 */`
  if(body.includes(guard))return
  if(body.includes('welcome_permission_decision_v1'))throw Error('Unexpected welcome permission routing baseline')
  const cols='inbound_id,conversation_id,conversation_version,inbound_at,contact_key,inbound_wamid,action_kind,reply_text'
  await db.query(replaceOnce(ddl,body,`SELECT ${cols} FROM (${body}) base(${cols}) WHERE ${guard}`))
}

const androidPriceSQL=`CREATE OR REPLACE FUNCTION ${live}.sofia_finser_android_price(raw text,has_mode boolean) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $price$
DECLARE model text; matches int; price numeric;
BEGIN
 IF to_regclass('public."CatalogoEquipoModelo"') IS NULL OR length(raw)>450 THEN RETURN NULL; END IF;
 model:=(regexp_match(regexp_replace(raw,' (de contado|al contado|en efectivo|a credito|financiad[oa])$',''),
   '(?:^| )((?:samsung|xiaomi|redmi|motorola|huawei|honor|oppo|infinix|tecno|vivo|realme|poco)(?: [a-z0-9]{1,12}){1,8})$'))[1];
 IF model IS NULL OR model!~'[0-9]' OR model~'[0-9]{5}' OR length(model)>70 THEN RETURN NULL; END IF;
 WITH rows AS (SELECT ${canonical('x.marca')} AS brand,${canonical('x.modelo')} AS ref,x."precioBaseVenta" AS amount
   FROM public."CatalogoEquipoModelo" x WHERE x.activo IS TRUE AND lower(x.modelo)~'^[a-z0-9 ]+$'),
 exact AS (SELECT * FROM rows WHERE brand=split_part(model,' ',1) AND
    (CASE WHEN starts_with(ref,brand||' ') THEN ref ELSE brand||' '||ref END)=model)
 SELECT count(*)::int,min(amount)::numeric INTO matches,price FROM exact;
 IF matches<>1 OR price IS NULL OR NOT(price BETWEEN 1 AND 99999999 AND price=trunc(price)) THEN RETURN NULL; END IF;
 RETURN 'El precio base del '||upper(model)||' en FINSER PAY es $'||replace(to_char(price,'FM99,999,990'),',','.')||'.'||
   CASE WHEN has_mode THEN '' ELSE ' ¿Lo quieres de contado o financiado?' END;
END $price$`

function iphonePriceSQL(catalog) {
  return `CREATE OR REPLACE FUNCTION ${live}.sofia_finser_iphone_price(raw text,has_mode boolean) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $price$
  DECLARE family text[];capacity text[];condition text;family_name text;tail text;number_rows int;invalid boolean;
    list text;single_label text;single_price text;variant_conditions int;
  BEGIN
    IF to_regclass('public."CatalogoEquipoModelo"') IS NULL OR length(raw)>450 THEN RETURN NULL; END IF;
    family:=regexp_match(raw,'(?:^| )iphone ?([6-9]|1[0-9])(?: (pro max|pro|plus|mini))?(?: |$)');
    IF family IS NULL THEN RETURN NULL; END IF;
    tail:=btrim(regexp_replace(substring(raw from 'iphone.*$'),'^iphone ?([6-9]|1[0-9])(?: (pro max|pro|plus|mini))?(?= |$)',''));
    IF (SELECT count(*) FROM regexp_matches(tail,'(?:^| )([0-9]{1,4}) *(gb|tb)(?= |$)','g'))>1 OR
       (SELECT count(*) FROM regexp_matches(tail,'(?:^| )(cpo|nuevo|exhibicion)(?= |$)','g'))>1 THEN RETURN ${quote(catalog.askVariant)}; END IF;
    tail:=btrim(regexp_replace(tail,'(?:^| )(?:de contado|al contado|en efectivo|a credito|financiad[oa]|de exhibicion|cpo|exhibicion|nuevo|(?:de )?[0-9]{1,4} *(?:gb|tb))(?= |$)',' ','g'));
    IF tail<>'' THEN RETURN ${quote(catalog.askVariant)}; END IF;
    capacity:=regexp_match(raw,'(?:^| )(32|64|128|256|512|1024|1|2) *(gb|tb)(?: |$)');
    IF capacity IS NULL AND raw~'[0-9]+ *(gb|tb)' THEN RETURN ${quote(catalog.askVariant)}; END IF;
    condition:=(regexp_match(raw,'(?:^| )(cpo|nuevo|exhibicion)(?: |$)'))[1];
    family_name:='iPhone '||family[1]||CASE family[2] WHEN 'pro max' THEN ' Pro Max' WHEN 'pro' THEN ' Pro' WHEN 'mini' THEN ' mini' WHEN 'plus' THEN ' Plus' ELSE '' END;
    WITH official AS (
      SELECT ${canonical('x.modelo')} AS model,x."precioBaseVenta" AS amount FROM public."CatalogoEquipoModelo" x
      WHERE x.activo IS TRUE AND ${canonical('x.marca')} IN ('apple','iphone','apple iphone')
    ), parsed AS (
      SELECT regexp_match(model,'^(?:apple )?(?:iphone ?)?([6-9]|1[0-9])(?: (pro max|pro|plus|mini))?(?: (?:de )?(32|64|128|256|512|1024|1|2) *(gb|tb))?(?: (cpo|nuevo|(?:de )?exhibicion))?$') AS parts,amount FROM official
    ), matched AS (
      SELECT *,replace(parts[5],'de ','') AS item_condition FROM parsed WHERE parts[1]=family[1] AND parts[2] IS NOT DISTINCT FROM family[2]
        AND (capacity IS NULL OR (parts[3]=capacity[1] AND parts[4]=capacity[2]))
        AND (condition IS NULL OR replace(parts[5],'de ','')=condition)
        AND (parts[3] IS NULL OR (parts[4]='gb' AND parts[3] IN ('32','64','128','256','512','1024')) OR (parts[4]='tb' AND parts[3] IN ('1','2')))
    ), variants AS (
      SELECT family_name||coalesce(' de '||parts[3]||' '||upper(parts[4]),'')||
        CASE item_condition WHEN 'cpo' THEN ' CPO' WHEN 'nuevo' THEN ' nuevo' WHEN 'exhibicion' THEN ' de exhibición' ELSE '' END AS label,
        min(amount) AS amount, (parts[3]::int)*CASE WHEN parts[4]='tb' THEN 1024 ELSE 1 END AS size,item_condition,
        bool_and(amount>=1 AND amount<=99999999 AND floor(amount)=amount) AND count(DISTINCT amount)=1 AS valid
      FROM matched GROUP BY parts[3],parts[4],item_condition
    ), formatted AS (
      SELECT *,CASE WHEN valid THEN '$'||replace(to_char(amount::numeric,'FM99,999,990'),',','.') END AS cop FROM variants
    ) SELECT count(*)::int, bool_or(valid IS NOT TRUE),string_agg('• '||label||': '||cop,chr(10) ORDER BY size NULLS LAST,label),
       min(label),min(cop),count(DISTINCT coalesce(item_condition,''))::int INTO number_rows,invalid,list,single_label,single_price,variant_conditions FROM formatted;
    IF number_rows=0 OR invalid THEN RETURN NULL; END IF;
    IF number_rows=1 THEN RETURN 'El precio base del '||single_label||' en FINSER PAY es '||single_price||'.'||
      CASE WHEN has_mode THEN '' ELSE ' ¿Lo quieres de contado o financiado?' END; END IF;
    IF number_rows<=3 THEN RETURN 'Precios base de FINSER PAY para '||family_name||':'||chr(10)||list||chr(10)||'¿Cuál te interesa?'; END IF;
    RETURN CASE WHEN variant_conditions>1 AND condition IS NULL THEN ${quote(catalog.askCondition)} ELSE ${quote(catalog.askCapacity)} END;
  END $price$`
}

