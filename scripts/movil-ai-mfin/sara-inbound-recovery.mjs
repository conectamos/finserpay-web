const candidateSignature='movil_collections_live.candidate(text,text,text,uuid,uuid)';
const observeSignature='movil_collections_live.observe(text,text,text)';

const receiptGuard=` AND NOT EXISTS(SELECT 1 FROM public."AttentionPaymentReceiptJob" j WHERE j."conversationId"=c.id
   AND j."phoneNumberId"=a.phone_number_id AND (j."inboundWamid"=m."metaWamid" OR j.status IN ('PENDING','PROCESSING','UNKNOWN')))`;
const automationGuard=` AND NOT EXISTS(SELECT 1 FROM public."WhatsAppAutomationMetaOutbox" o WHERE o."conversationId"=c.id AND o.status IN ('queued','sending','uncertain'))`;
const orderGuard=' ORDER BY x.inbound_at,x.inbound_id LIMIT 20';

// Only an independently harmless, newly sent Meta turn may pass historical
// uncertainty. In particular a number, payment request, extension button,
// financial question or commercial continuation cannot use this exception.
const publicTurn=`policy.action_kind IN ('greeting','clarification','thanks')
     AND m."externalId"='meta:'||m."metaWamid"
     AND (m.attachment IS NULL OR m.attachment='null'::jsonb)
     AND (trim(m.text) IN ('?','¿','??') OR trim(regexp_replace(translate(lower(coalesce(m.text,'')),'áéíóúü','aeiouu'),'[[:punct:][:space:]¡¿]+',' ','g'))
       IN ('hola','buenas','buenos dias','buenas tardes','buenas noches','que tal',
           'gracias','muchas gracias','mil gracias','necesito ayuda','me puedes ayudar','me ayudas','tengo una duda','una pregunta'))`;
const cutoff=`m."sentAt"-interval '24 hours'`;
const historicalReceipt=`j.status='UNKNOWN' AND (${publicTurn})
     AND j."inboundWamid"<>m."metaWamid" AND j."wabaId"=a.waba_id AND j."contactId"=b."contactId"
     AND j."inboundAt"<${cutoff} AND j."updatedAt"<${cutoff}
     AND j."leaseToken" IS NULL AND j."leaseUntil" IS NULL
     AND EXISTS(SELECT 1 FROM public."AttentionPaymentReceiptOutbox" sent WHERE sent."jobId"=j.id
       AND sent."conversationId"=c.id AND sent."phoneNumberId"=a.phone_number_id
       AND sent."wabaId"=a.waba_id AND sent."contactId"=b."contactId"
       AND sent.status='UNKNOWN' AND sent."sendStartedAt"<${cutoff})
     AND NOT EXISTS(SELECT 1 FROM public."AttentionPaymentReceiptOutbox" pending WHERE pending."jobId"=j.id
       AND (pending.status IN ('QUEUED','SENDING') OR pending."updatedAt">=${cutoff}
         OR pending."sendStartedAt">=${cutoff} OR (pending.status='UNKNOWN' AND pending."sendStartedAt" IS NULL)))`;
const newReceiptGuard=` AND NOT EXISTS(SELECT 1 FROM public."AttentionPaymentReceiptJob" j WHERE j."conversationId"=c.id
   AND j."phoneNumberId"=a.phone_number_id AND (j."inboundWamid"=m."metaWamid" OR j.status IN ('PENDING','PROCESSING')
     OR (j.status='UNKNOWN' AND NOT coalesce((${historicalReceipt}),false))))`;
const historicalAutomation=`o.status='uncertain' AND (${publicTurn})
     AND o."phoneNumberId"=a.phone_number_id AND o."wabaId"=a.waba_id AND o."contactId"=b."contactId"
     AND o."createdAt"<${cutoff} AND o."updatedAt"<${cutoff} AND o."sendStartedAt"<${cutoff}
     AND o."leaseToken" IS NULL AND o."leaseUntil" IS NULL`;
const newAutomationGuard=` AND NOT EXISTS(SELECT 1 FROM public."WhatsAppAutomationMetaOutbox" o WHERE o."conversationId"=c.id
   AND (o.status IN ('queued','sending') OR (o.status='uncertain' AND NOT coalesce((${historicalAutomation}),false))))`;

// Round-robin the two observed classes under the existing cap. A financial
// preparation miss must not hide a newer unrelated, locally answerable turn.
const newOrderGuard=` ORDER BY row_number() OVER (PARTITION BY (x.action_kind IN ('balance','document')) ORDER BY x.inbound_at,x.inbound_id),
   x.inbound_at,x.inbound_id LIMIT 20`;

async function definition(db,signature) {
  const {rows}=await db.query(`SELECT prosrc AS body,pg_get_functiondef(oid) AS ddl,
    proowner::text AS owner,proacl::text AS acl,prosecdef AS definer,provolatile AS volatility,proconfig::text AS config
    FROM pg_proc WHERE oid=$1::regprocedure`,[signature]);
  if(rows.length!==1)throw Error('Missing Sara inbound recovery function');
  const {body,ddl,...authority}=rows[0];
  return {body:body.replaceAll('\r\n','\n'),ddl:ddl.replaceAll('\r\n','\n'),authority};
}

function patchExact(body,changes) {
  const installed=changes.every(([,after])=>body.split(after).length===2);
  if(installed)return body;
  if(changes.some(([before,after])=>body.includes(after)||body.split(before).length!==2))
    throw Error('Unexpected Sara inbound recovery baseline');
  for(const [before,after] of changes)body=body.replace(before,()=>after);
  return body;
}

async function apply(db,signature,changes) {
  const before=await definition(db,signature);
  const body=patchExact(before.body,changes);
  if(body!==before.body){
    if(before.ddl.split(before.body).length!==2)throw Error('Unexpected Sara function definition');
    await db.query(before.ddl.replace(before.body,()=>body));
  }
  const after=await definition(db,signature);
  if(after.body!==body||JSON.stringify(after.authority)!==JSON.stringify(before.authority))
    throw Error('Sara recovery authority verification failed');
}

// The caller holds the existing installation transaction and role. No queue
// state, message, lease, operation or grant is modified by this migration.
export async function installSaraInboundRecovery(db) {
  await apply(db,candidateSignature,[[receiptGuard,newReceiptGuard],[automationGuard,newAutomationGuard]]);
  await apply(db,observeSignature,[[orderGuard,newOrderGuard]]);
}
