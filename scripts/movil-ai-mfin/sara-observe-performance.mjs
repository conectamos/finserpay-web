const signature='movil_collections_live.observe(text,text,text)';

const priorBody=`
 SELECT x.inbound_id,x.conversation_id,x.conversation_version,x.inbound_at,x.action_kind,x.reply_text,a.proof_ref,a.observed_at,a.valid_until
 FROM movil_collections_live.authorized(s,rev,proof) a
 JOIN public."AttentionConversation" c ON c.channel='whatsapp' AND c."metaManaged" AND c."metaLastInboundAt">=a.paused_at
 JOIN LATERAL (SELECT m.id FROM public."AttentionMessage" m WHERE m."conversationId"=c.id AND m.direction='inbound' ORDER BY m."sentAt" DESC,m.id DESC LIMIT 1) latest ON true
 CROSS JOIN LATERAL movil_collections_live.candidate(s,rev,proof,latest.id,NULL) x
 WHERE NOT EXISTS(SELECT FROM movil_collections_live.turn t WHERE t.inbound_id=x.inbound_id)
 ORDER BY row_number() OVER (PARTITION BY (x.action_kind IN ('balance','document')) ORDER BY x.inbound_at,x.inbound_id),
   x.inbound_at,x.inbound_id LIMIT 20
`;

// These are a subset of candidate's existing necessary conditions. A lower
// bound relative to statement_timestamp keeps all possible 23-hour candidates;
// candidate itself checks the exact advancing clock. The indexed latest-message,
// timeline and turn-PK lookups run only on current conversations. MATERIALIZED
// prevents SQL planning from invoking the full definer for rejected rows.
// No scan cap is introduced, and candidate still independently revalidates
// every row before it enters the existing fair queue.
const optimizedBody=`
 WITH scope AS MATERIALIZED (SELECT a.* FROM movil_collections_live.authorized(s,rev,proof) a),
 inputs AS MATERIALIZED (
   SELECT latest.id AS inbound_id,a.proof_ref,a.observed_at,a.valid_until
   FROM scope a
   JOIN public."AttentionConversation" c ON c.channel='whatsapp' AND c."metaManaged"
     AND c.status<>'closed' AND c."metaLastInboundAt">=a.paused_at
     AND c."metaLastInboundAt">statement_timestamp()-interval '23 hours'
   JOIN LATERAL (SELECT m.id,m."sentAt",m."metaWamid",m."metaPhoneNumberId"
     FROM public."AttentionMessage" m WHERE m."conversationId"=c.id AND m.direction='inbound'
     ORDER BY m."sentAt" DESC,m.id DESC LIMIT 1) latest ON true
   WHERE latest."sentAt"=c."metaLastInboundAt" AND latest."metaPhoneNumberId"=a.phone_number_id
     AND latest."metaWamid"~'^wamid\\.[A-Za-z0-9_+/=.-]+$' AND length(latest."metaWamid")<=506
     AND NOT EXISTS(SELECT FROM movil_collections_live.turn t WHERE t.inbound_id=latest.id)
     AND NOT EXISTS(SELECT FROM public."AttentionMessage" n WHERE n."conversationId"=c.id
       AND n.direction='outbound' AND n."sentAt">=latest."sentAt")
 )
 SELECT x.inbound_id,x.conversation_id,x.conversation_version,x.inbound_at,x.action_kind,x.reply_text,a.proof_ref,a.observed_at,a.valid_until
 FROM inputs a CROSS JOIN LATERAL movil_collections_live.candidate(s,rev,proof,a.inbound_id,NULL) x
 ORDER BY row_number() OVER (PARTITION BY (x.action_kind IN ('balance','document')) ORDER BY x.inbound_at,x.inbound_id),
   x.inbound_at,x.inbound_id LIMIT 20
`;

async function definition(db) {
  const {rows}=await db.query(`SELECT prosrc AS body,pg_get_functiondef(oid) AS ddl,
    proowner::text AS owner,proacl::text AS acl,prosecdef AS definer,provolatile AS volatility,proconfig::text AS config
    FROM pg_proc WHERE oid=$1::regprocedure`,[signature]);
  if(rows.length!==1)throw Error('Missing Sara observe function');
  const {body,ddl,...authority}=rows[0];
  return {body:body.replaceAll('\r\n','\n'),ddl:ddl.replaceAll('\r\n','\n'),authority};
}

// The release caller holds the existing owner transaction. Only the already
// installed exact fair-queue definition is upgraded, without grants or state.
export async function installSaraObservePerformance(db) {
  const before=await definition(db);
  if(before.body!==optimizedBody){
    if(before.body!==priorBody||before.ddl.split(priorBody).length!==2)
      throw Error('Unexpected Sara observe performance baseline');
    await db.query(before.ddl.replace(priorBody,()=>optimizedBody));
  }
  const after=await definition(db);
  if(after.body!==optimizedBody||JSON.stringify(after.authority)!==JSON.stringify(before.authority))
    throw Error('Sara observe performance authority verification failed');
}
