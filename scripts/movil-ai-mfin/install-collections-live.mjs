import {createHash,X509Certificate} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {normalizeCaFingerprint} from './database-ca.mjs';
import {createScramVerifier} from './provision-database-logins.mjs';
import {readSettlementQueueEvidence,settlementHistoricalCutoff} from './settlement-historical-hold.mjs';
const prefix='FINSER_MOVIL_COLLECTIONS_LIVE_',base='1bba0b449da8f6932599448cb61b8d1572aaf532';
const verifyBase='906fbf14b641056e4e1049171cf38c0e8cb36e8f';
const settlementVerifyBase='6e3a9b0fd451861cb6d23f2d7d82efdea34a3c81';
const historicalVerifyBase='f06f33db59ea66a518095d5561b16bdf9eade21e';
const installedSchemaManifest='a3fc74e44d261425b185fa1f1806c424b11b8ce36022b23f3d313505071ced9f';
const officialCaPin='382f4fad47d483576d9f640e5221549362fc99299cdfa87fde4135bd0a2eee48';
const rolePlans=[['FINSER_MOVIL_COLLECTIONS_LIVE_','movil_collections_live_worker',['observe','reserve','start_send','finish_send','read_receipt','resident_admit','service_state','service_counts','attach_document']],['FINSER_MOVIL_COLLECTIONS_IDENTITY_','movil_collections_identity_reader',['read_bundle','source_digest']],['FINSER_MOVIL_COLLECTIONS_CONTROL_','movil_collections_control_writer',['change_control']]];
const sqlNames=['setup-movil-collections-live.sql','setup-movil-collections-identity-read.sql','setup-whatsapp-automation-meta.sql'];
const hash=value=>createHash('sha256').update(value).digest('hex');
const fail=(stage,code)=>Error(`Instalación de cartera no acreditada (${stage}${code?'_'+code:''}).`);
const state=error=>/^[0-9A-Z]{5}$/.test(error?.code??'')?error.code:'UNKNOWN';
const utc=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
export function selectsCollectionsLiveRelease(env=process.env){return env[prefix+'INSTALL_ENABLED']==='true'||env[prefix+'VERIFY_ENABLED']==='true'||Boolean(env[prefix+'RELEASE_COMMIT']);}
function loginConfig(env,p,expected,owner,now){
 const url=new URL(env[p+'DATABASE_URL']),password=decodeURIComponent(url.password),ca=new X509Certificate(env[p+'PG_CA_PEM']);
 if(env[p+'PG_ROLE']!==expected||decodeURIComponent(url.username)!==expected||url.hostname!==owner.hostname||(url.port||'5432')!==(owner.port||'5432')||url.pathname!==owner.pathname||url.search||url.hash||!['postgres:','postgresql:'].includes(url.protocol)||!/^[A-Za-z0-9_-]{43}$/.test(password)||Buffer.from(password,'base64url').toString('base64url')!==password||password===decodeURIComponent(owner.password)||!ca.ca||ca.subject!==ca.issuer||!ca.verify(ca.publicKey)||normalizeCaFingerprint(ca.fingerprint256)!==normalizeCaFingerprint(env[p+'PG_CA_SHA256'])||+now<Date.parse(ca.validFrom)||+now>=Date.parse(ca.validTo))throw fail('database');
 return{url,password,ca:ca.toString(),pin:normalizeCaFingerprint(ca.fingerprint256)};
}
function connection(url,ca){return{host:url.hostname,port:Number(url.port||5432),user:decodeURIComponent(url.username),password:decodeURIComponent(url.password),database:decodeURIComponent(url.pathname.slice(1)),ssl:{rejectUnauthorized:true,ca},connectionTimeoutMillis:5000,statement_timeout:30000};}
async function roleVerified(client,name){const row=(await client.query('SELECT session_user::text AS login,current_user::text AS role,EXISTS(SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl) AS encrypted')).rows[0];if(row?.login!==name||row.role!==name||row.encrypted!==true)throw fail('tls_session');}
async function boundary(client,name,functions,schema){const row=(await client.query(`SELECT (SELECT rolcanlogin AND NOT(rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit) FROM pg_roles WHERE rolname=$1) AS restricted,
 NOT EXISTS(SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname=$1) AS no_memberships,
 NOT EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname<>'information_schema' AND c.relkind IN ('r','p','v','m','f') AND(has_table_privilege($1,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege($1,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) AS no_tables,
 NOT EXISTS(SELECT FROM pg_namespace n WHERE n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND has_schema_privilege($1,n.oid,'CREATE')) AS no_create,
 NOT EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE p.prosecdef AND n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname<>'information_schema' AND has_schema_privilege($1,n.oid,'USAGE') AND has_function_privilege($1,p.oid,'EXECUTE') AND NOT(n.nspname=$2 AND p.proname=ANY($3::text[]))) AS no_definers`,[name,schema,functions])).rows[0];if(!row||Object.values(row).some(v=>v!==true))throw fail('role_boundary');}
async function verifyInstalledFunctions(client,contents,plans){
 const definitions=new Map();
 for(const sql of contents){
  for(const match of sql.matchAll(/^CREATE OR REPLACE FUNCTION (movil_collections_(?:live|identity))\.(\w+)\s*\(([\s\S]*?)\)\s*(RETURNS[\s\S]*?)\bAS \$\$([\s\S]*?)\$\$;/gm)){
   const [,schema,name,args,header,body]=match,key=schema+'.'+name,language=/\bLANGUAGE (sql|plpgsql)\b/.exec(header)?.[1];
   if(definitions.has(key)||!language||!header.includes('SET search_path=pg_catalog'))throw fail('schema_functions');
   definitions.set(key,{body,language,security:header.includes('SECURITY DEFINER'),volatility:header.includes('IMMUTABLE')?'i':header.includes('STABLE')?'s':'v',args:args.trim()?args.split(',').length:0,returnsSet:/^RETURNS (TABLE|SETOF)\b/.test(header)});
  }
 }
 const {rows}=await client.query(`SELECT n.nspname AS schema,p.proname AS name,p.prosrc AS body,l.lanname AS language,p.prosecdef AS security,
  p.provolatile::text AS volatility,p.pronargs::int AS args,p.proretset AS "returnsSet",p.proconfig AS config,
  NOT EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS private
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_language l ON l.oid=p.prolang
  WHERE n.nspname IN ('movil_collections_live','movil_collections_identity')`);
 if(!definitions.size||rows.length!==definitions.size)throw fail('schema_functions');
 for(const row of rows){
  const expected=definitions.get(row.schema+'.'+row.name);
  if(!expected||row.body!==expected.body||row.language!==expected.language||row.security!==expected.security||row.volatility!==expected.volatility||row.args!==expected.args||row.returnsSet!==expected.returnsSet||JSON.stringify(row.config)!=='["search_path=pg_catalog"]'||row.private!==true)throw fail('schema_functions');
 }
 for(const p of plans){
  const {rows}=await client.query(`SELECT n.nspname AS schema,pr.proname AS name FROM pg_proc pr JOIN pg_namespace n ON n.oid=pr.pronamespace
   WHERE n.nspname IN ('movil_collections_live','movil_collections_identity') AND has_function_privilege($1,pr.oid,'EXECUTE')`,[p.name]);
  if(rows.length!==p.functions.length||rows.some(row=>row.schema!==p.schema||!p.functions.includes(row.name))||new Set(rows.map(row=>row.name)).size!==p.functions.length)throw fail('schema_grants');
 }
}
async function verifyInstalledSchema(client){
 const {rows}=await client.query(`SELECT
  (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='movil_collections_live' AND c.relkind='r')=4
    AND to_regclass('movil_collections_live.scope') IS NOT NULL AND to_regclass('movil_collections_live.control') IS NOT NULL
    AND to_regclass('movil_collections_live.control_event') IS NOT NULL AND to_regclass('movil_collections_live.turn') IS NOT NULL AS live_tables,
  NOT EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='movil_collections_identity' AND c.relkind IN ('r','p','v','m','f')) AS identity_no_tables,
  NOT row_security_active('movil_collections_live.scope') AND NOT row_security_active('movil_collections_live.control')
    AND NOT row_security_active('movil_collections_live.control_event') AND NOT row_security_active('movil_collections_live.turn')
    AND NOT row_security_active('public."AttentionMetaOutbox"') AND NOT row_security_active('public."WhatsAppAutomationMetaOutbox"') AS unfiltered,
  EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='public."AttentionMetaOutbox"'::regclass AND attname='userId' AND NOT attnotnull AND NOT attisdropped)
    AND EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public."AttentionMetaOutbox"'::regclass AND conname='AttentionMetaOutbox_movil_actor'
      AND convalidated AND position('SYSTEM_MOVIL' in pg_get_constraintdef(oid))>0 AND position('Sara · MOVIL AI' in pg_get_constraintdef(oid))>0) AS actor_guard,
  EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public."AttentionMetaOutbox"'::regclass AND tgname='AttentionMetaOutbox_movil_handoff' AND tgenabled='O'
    AND tgfoid='movil_collections_live.reconcile_handoff()'::regprocedure) AS handoff_guard,
  EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public."WhatsAppAutomationMetaOutbox"'::regclass
    AND conname='WhatsAppAutomationMetaOutbox_templateName_check' AND convalidated AND position('finser_bienvenida_plan_v1' in pg_get_constraintdef(oid))>0)
    AND to_regclass('public."WhatsAppAutomationMetaOutbox_conversation"') IS NOT NULL AS welcome_schema`);
 if(rows.length!==1||Object.values(rows[0]).some(value=>value!==true))throw fail('schema_catalog');
}
async function verifySettlementQueueSchema(client,activating,approvedHold){
 const {rows}=await client.query(`SELECT
   to_regclass('public."AllySettlementDeliveryAttempt"') IS NOT NULL AND to_regclass('public."AllySettlementDaptaClaim"') IS NOT NULL AS tables,
   has_table_privilege(current_user,'public."AllySettlementDeliveryAttempt"','SELECT') AND has_table_privilege(current_user,'public."AllySettlementDaptaClaim"','SELECT') AS readable,
   NOT row_security_active('public."AllySettlementDeliveryAttempt"') AND NOT row_security_active('public."AllySettlementDaptaClaim"') AS unfiltered,
   (SELECT count(*) FROM pg_attribute WHERE attrelid='public."AllySettlementDeliveryAttempt"'::regclass AND NOT attisdropped AND
      (attname='leaseUntil' AND atttypid='timestamptz'::regtype OR attname='claimToken' AND atttypid='uuid'::regtype OR attname='status' AND atttypid='text'::regtype
       OR attname='sendStartedAt' AND atttypid='timestamptz'::regtype OR attname='providerEventAt' AND atttypid='timestamptz'::regtype))=5
   AND EXISTS(SELECT FROM pg_attribute WHERE attrelid='public."AllySettlementDaptaClaim"'::regclass AND attname='receiptStatus' AND atttypid='text'::regtype AND NOT attisdropped) AS queue_columns`);
 if(rows.length!==1||Object.values(rows[0]).some(value=>value!==true))throw fail('settlement_queue_schema');
 if(approvedHold){
  const evidence=await readSettlementQueueEvidence(async(sql,cutoff)=>(await client.query(sql,[cutoff])).rows);
  const hold=evidence?.historicalHold;
  if(!hold?.eligible||hold.cutoff!==approvedHold.cutoff||hold.count!==approvedHold.count||hold.digest!==approvedHold.digest)throw fail('settlement_hold_mismatch');
  return hold.count;
 }
 if(activating){
  const transit=(await client.query(`SELECT
    NOT EXISTS(SELECT FROM public."AllySettlementDeliveryAttempt" WHERE channel='WHATSAPP' AND status IN ('PROCESSING','UNCERTAIN'))
    AND NOT EXISTS(SELECT FROM public."AllySettlementDaptaClaim" d JOIN public."AllySettlementDeliveryAttempt" a ON a.id=d."attemptId"
      WHERE a.channel='WHATSAPP' AND (a.status='QUEUED' OR (a.status IN ('PROCESSING','UNCERTAIN') AND (d."receiptStatus" IS NULL OR d."receiptStatus"='UNCERTAIN')))) AS clear`)).rows[0];
  if(transit?.clear!==true)throw fail('settlement_transit');
 }
 return 0;
}
async function prepareCollectionsLiveInternal(env=process.env,deps={}){
 const now=deps.now??new Date(),commit=env[prefix+'RELEASE_COMMIT'],verifying=env[prefix+'VERIFY_ENABLED']==='true',historicalVerifying=verifying&&env[prefix+'BASE_COMMIT']===historicalVerifyBase,settlementVerifying=historicalVerifying||verifying&&env[prefix+'BASE_COMMIT']===settlementVerifyBase,activating=env[prefix+'SETTLEMENT_ACTIVATION_ENABLED']==='true',expectedBase=verifying?(historicalVerifying?historicalVerifyBase:settlementVerifying?settlementVerifyBase:verifyBase):base;
 if((verifying?env[prefix+'INSTALL_ENABLED']!=='false':env[prefix+'INSTALL_ENABLED']!=='true'||!['false',undefined].includes(env[prefix+'VERIFY_ENABLED']))||env[prefix+'BASE_COMMIT']!==expectedBase||! /^[a-f0-9]{40}$/.test(commit??'')||commit===expectedBase||env.RAILWAY_GIT_COMMIT_SHA!==commit||env[prefix+'DISPATCHER']!=='finser-resident'||env[prefix+'PUBLIC_ONLY']!=='false'||
  [prefix+'ENABLED',prefix+'RESIDENT_ENABLED',prefix+'FINANCIAL_ENABLED',prefix+'DOCUMENTS_ENABLED','FINSER_MOVIL_COLLECTIONS_IDENTITY_ENABLED','FINSER_MOVIL_COLLECTIONS_IDENTITY_APPROVED','FINSER_MOVIL_COLLECTIONS_CONTROL_ENABLED','WHATSAPP_FINSER_WELCOME_PLAN_ENABLED','WHATSAPP_FINSER_WELCOME_PLAN_OWNER_CONFIRMED'].some(key=>env[key]!=='true'))throw fail('release');
 if(verifying&&(env.WHATSAPP_AUTOMATIONS_PROVIDER!=='meta'||env.DAPTA_BIENVENIDA_ENABLED!=='true'||env.WHATSAPP_ATTENTION_SEND_ENABLED!=='true'||env.WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED!=='true'||env.WHATSAPP_GRAPH_API_VERSION!=='v25.0'||!env.WHATSAPP_ATTENTION_ACCESS_TOKEN?.trim()))throw fail('runtime_flags');
 if(!['true','false',undefined].includes(env[prefix+'SETTLEMENT_ACTIVATION_ENABLED'])||activating&&!settlementVerifying)throw fail('settlement_runtime_flags');
 // The Dapta flow has a fixed legacy template. Meta can also use the
 // formatted version once its exact body is approved in the sender's WABA.
 const settlementTemplateAllowed=env.WHATSAPP_SETTLEMENT_TEMPLATE_NAME==='liquidacion_aliado' ||
   activating && env.WHATSAPP_SETTLEMENT_TEMPLATE_NAME==='liquidacion_aliado_v2';
 if(settlementVerifying&&(env.ALLY_SETTLEMENT_DELIVERY_ENABLED!=='true'||env.WHATSAPP_SETTLEMENT_PROVIDER!==(activating?'meta':'dapta')||env.WHATSAPP_SETTLEMENT_PHONE_NUMBER_ID!=='1162059967000416'||env.WHATSAPP_SETTLEMENT_BUSINESS_ACCOUNT_ID!=='2148284059050848'||!settlementTemplateAllowed||env.WHATSAPP_SETTLEMENT_TEMPLATE_LANGUAGE!=='es_CO'||activating&&(!env.WHATSAPP_SETTLEMENT_ACCESS_TOKEN?.trim()||env.WHATSAPP_SETTLEMENT_ACCESS_TOKEN!==env.WHATSAPP_ATTENTION_ACCESS_TOKEN)))throw fail('settlement_runtime_flags');
 const holdCutoff=env[prefix+'SETTLEMENT_HOLD_CUTOFF'],holdCount=env[prefix+'SETTLEMENT_HOLD_COUNT'],holdDigest=env[prefix+'SETTLEMENT_HOLD_DIGEST'];
 let approvedHold=null,heldCount=0;
 if(activating&&historicalVerifying){
  if(holdCutoff!==settlementHistoricalCutoff||! /^(?:0|[1-9]\d{0,8})$/.test(holdCount??'')||! /^[a-f0-9]{64}$/.test(holdDigest??''))throw fail('settlement_hold_approval');
  approvedHold={cutoff:holdCutoff,count:Number(holdCount),digest:holdDigest};
 }else if([holdCutoff,holdCount,holdDigest].some(Boolean))throw fail('settlement_hold_approval');
 const a=JSON.parse(env[prefix+'CONTROL_APPROVAL_JSON']??'null'),fields=['scopeRef','sender','phoneNumberId','wabaId','workspaceId','agentId','agentChannelIdFromConfig','ownerApprovalDigest','approvedAt'];
 if(!a||Object.keys(a).length!==fields.length||fields.some(k=>!Object.hasOwn(a,k))||!/^MCOL-S-[a-f0-9]{32}$/.test(a.scopeRef)||a.sender!=='+573124085562'||a.phoneNumberId!=='1162059967000416'||a.wabaId!=='2148284059050848'||a.phoneNumberId!==env.WHATSAPP_ATTENTION_PHONE_NUMBER_ID||a.wabaId!==env.WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID||a.workspaceId!==env.DAPTA_ATTENTION_WORKSPACE_ID||a.agentId!==env.DAPTA_ATTENTION_AGENT_ID||a.agentChannelIdFromConfig!==true||!env.DAPTA_ATTENTION_AGENT_CHANNEL_ID||! /^[a-f0-9]{64}$/.test(a.ownerApprovalDigest)||!utc(a.approvedAt)||Date.parse(a.approvedAt)>+now||+now-Date.parse(a.approvedAt)>86400000)throw fail('scope_approval');
 const crypt=['REQUEST_KEY_HEX','RESPONSE_KEY_HEX','REFERENCE_KEY_HEX'].map(k=>env[prefix+k]);crypt.push(env.FINSER_MOVIL_COLLECTIONS_CONTROL_KEY_HEX);
 if(crypt.some(k=>! /^[a-f0-9]{64}$/.test(k??'')||/^0+$/.test(k))||new Set(crypt).size!==4||! /^[A-Za-z0-9_-]{1,64}$/.test(env[prefix+'REQUEST_KEY_ID']??'')||! /^[A-Za-z0-9_-]{1,64}$/.test(env[prefix+'RESPONSE_KEY_ID']??'')||! /^[A-Za-z0-9_-]{8,128}$/.test(env.FINSER_MOVIL_COLLECTIONS_CONTROL_KEY_ID??'')||env[prefix+'REQUEST_KEY_ID']===env[prefix+'RESPONSE_KEY_ID'])throw fail('keys');
 const owner=new URL(env.DATABASE_URL);if(!/^[a-z0-9.-]+\.railway\.internal$/i.test(owner.hostname)||!/^\/[A-Za-z0-9_-]{1,80}$/.test(owner.pathname)||!owner.password)throw fail('database');
 const plans=rolePlans.map(([p,name,functions])=>{if(env[p+'SCOPE_REF']!==a.scopeRef)throw fail('scope');return{name,functions,schema:name==='movil_collections_identity_reader'?'movil_collections_identity':'movil_collections_live',...loginConfig(env,p,name,owner,now)}});
 if(new Set(plans.map(p=>p.password)).size!==plans.length||plans.some(p=>p.pin!==(deps.expectedCaPin??officialCaPin)))throw fail('database');
 const contents=await Promise.all(sqlNames.map(name=>(deps.readFile??readFile)(new URL('../'+name,import.meta.url),'utf8').then(s=>s.replaceAll('\r\n','\n'))));
 const manifest=hash(JSON.stringify(sqlNames.map((name,i)=>[name,hash(contents[i])])));
 if(manifest!==env[prefix+'SCHEMA_MANIFEST_SHA256']||verifying&&manifest!==installedSchemaManifest)throw fail('schema_digest');
 const createClient=deps.createClient??(options=>new pg.Client(options));const client=createClient(connection(owner,plans[0].ca));let stage='owner_connection';
 try{
  await client.connect();await roleVerified(client,decodeURIComponent(owner.username));await client.query(verifying?'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY':'BEGIN');
  try{
   stage='lock';await client.query("SET LOCAL lock_timeout='3000ms'");if(!verifying)await client.query("SELECT pg_advisory_xact_lock(hashtextextended('finserpay:collections-live-install:v1',0))");
   stage='shadow_scope';const source=(await client.query(`SELECT EXISTS(SELECT 1 FROM movil_collections_shadow.scope WHERE scope_ref=$1 AND sender=$2 AND phone_number_id=$3 AND waba_id=$4 AND workspace_id=$5 AND agent_id=$6 AND agent_channel_id=$7 AND owner='diana-or-native' AND revoked_at IS NULL AND valid_until>clock_timestamp()) AS matched`,[a.scopeRef,a.sender,a.phoneNumberId,a.wabaId,a.workspaceId,a.agentId,env.DAPTA_ATTENTION_AGENT_CHANNEL_ID])).rows[0];if(source?.matched!==true)throw fail(stage);
   stage='schema';
   if(verifying){await verifyInstalledSchema(client);await verifyInstalledFunctions(client,contents,plans);if(settlementVerifying)heldCount=await verifySettlementQueueSchema(client,activating,approvedHold);}
   else for(const sql of contents)await client.query(sql.replace(/^BEGIN;$/m,'').replace(/^COMMIT;$/m,''));
   for(const p of plans){stage='role';const old=(await client.query('SELECT rolcanlogin FROM pg_roles WHERE rolname=$1',[p.name])).rows[0];if(!old||verifying&&!old.rolcanlogin)throw fail(stage);if(!old.rolcanlogin)await client.query(`ALTER ROLE "${p.name}" LOGIN PASSWORD '${createScramVerifier(p.password)}'`);await boundary(client,p.name,p.functions,p.schema);}
   stage='control';const suffix=a.scopeRef.slice(-32);
   if(!verifying)await client.query(`INSERT INTO movil_collections_live.control(scope_ref,mode,owner_revision,proof_ref,proof_digest,owner_approval_digest,workspace_id,agent_id,agent_channel_id) VALUES($1,'shadow',$2,$3,$4,$4,$5,$6,$7) ON CONFLICT(scope_ref) DO NOTHING`,[a.scopeRef,'SHADOW-'+suffix,'SHADOW-PROOF-'+suffix,a.ownerApprovalDigest,a.workspaceId,a.agentId,env.DAPTA_ATTENTION_AGENT_CHANNEL_ID]);
   const proof=(await client.query(`SELECT (SELECT count(*) FROM movil_collections_live.control)=1 AND EXISTS(SELECT FROM movil_collections_live.control WHERE scope_ref=$1 AND mode='shadow' AND owner_revision=$2 AND proof_digest=$3 AND paused_at IS NULL AND heartbeat_at IS NULL${verifying?' AND owner_approval_digest=$3 AND proof_ref=$4 AND workspace_id=$5 AND agent_id=$6 AND agent_channel_id=$7 AND conflict_at IS NULL':''}) AND NOT EXISTS(SELECT FROM movil_collections_live.scope) AND NOT EXISTS(SELECT FROM movil_collections_live.turn) AND NOT EXISTS(SELECT FROM movil_collections_live.control_event)${verifying?` AND NOT EXISTS(SELECT FROM public."AttentionMetaOutbox" WHERE "actorKey"='SYSTEM_MOVIL') AND NOT EXISTS(SELECT FROM public."WhatsAppAutomationMetaOutbox" WHERE "templateName"='finser_bienvenida_plan_v1')`:''} AS verified`,verifying?[a.scopeRef,'SHADOW-'+suffix,a.ownerApprovalDigest,'SHADOW-PROOF-'+suffix,a.workspaceId,a.agentId,env.DAPTA_ATTENTION_AGENT_CHANNEL_ID]:[a.scopeRef,'SHADOW-'+suffix,a.ownerApprovalDigest])).rows[0];if(proof?.verified!==true)throw fail(stage);
   await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
 }catch(error){if(/^Instalación de cartera no acreditada/.test(error?.message??''))throw error;throw fail(stage,state(error));}finally{await client.end().catch(()=>{});}
 for(const p of plans){const reader=createClient(connection(p.url,p.ca));try{await reader.connect();await roleVerified(reader,p.name);await boundary(reader,p.name,p.functions,p.schema);}catch(error){throw fail('reader_probe_after_schema_commit',state(error));}finally{await reader.end().catch(()=>{});}}
 const result={schemaInstalled:!verifying,...(verifying?{schemaVerified:true,readOnly:true,liveScopes:0,liveTurns:0,controlAttempts:0,welcomeAttempts:0}:{}),...(settlementVerifying?{settlementQueueVerified:true,settlementProvider:activating?'meta':'dapta',...(activating?{settlementTransitClear:heldCount===0,...(approvedHold?{settlementHistoricalHoldVerified:true,settlementHistoricalHeldCount:heldCount}:{})}:{} )}:{}),manifest,controlMode:'shadow',liveOwners:0,restrictedLogins:3,encrypted:true,customerDataRead:false,messagesSent:0};console.log(JSON.stringify(result));return result;
}
export async function prepareCollectionsLiveFromRailway(env=process.env,deps={}){
 try{return await prepareCollectionsLiveInternal(env,deps);}catch(error){
  if(/^Instalación de cartera no acreditada \([a-z_]+(?:_[0-9A-Z]{5}|_UNKNOWN)?\)\.$/.test(error?.message??''))throw error;
  throw fail('configuration',state(error));
 }
}

// Only replace known function bodies; preserve existing ACLs and live ownership.
export async function updateRoutingFunctions(db,aliases=false,support=false){
 const original=(await readFile(new URL('../setup-movil-collections-live.sql',import.meta.url),'utf8')).replaceAll('\r\n','\n');
 for(const name of ['candidate','finish_send','reconcile_handoff']){
  const start=original.indexOf('CREATE OR REPLACE FUNCTION movil_collections_live.'+name+'(');
  const end=original.indexOf('$$;',start);
  if(start<0||end<0)throw fail('routing_source');
  const sql=original.slice(start,end+3);
  const guard=` AND c.mode IN ('unknown','ai','human')
 AND NOT EXISTS(SELECT FROM public."AttentionAudit" h WHERE h."conversationId"=c.id
   AND h.action IN ('CONVERSATION_CLAIM','CONVERSATION_TRANSFER','CONVERSATION_HUMAN_REQUEST')
   AND h."createdAt">=m."sentAt"-interval '30 minutes')
 AND NOT EXISTS(SELECT FROM public."AttentionMessage" h WHERE h."conversationId"=c.id
   AND h.direction='outbound' AND h."sentAt">=m."sentAt"-interval '30 minutes'
   AND h.author IS DISTINCT FROM 'Sara · MOVIL AI')`;
  const next=name==='candidate'?sql.replace(/ AND c\.mode IN \('unknown','ai'\)\n AND c\."assigneeKey".*?IS NULL AND c\."assigneeSellerId" IS NULL/,()=>guard)
    :sql.replaceAll("mode IN ('unknown','ai')","mode IN ('unknown','ai','human')").replaceAll('AND "assigneeKey" IS NULL AND "assigneeUserId" IS NULL AND "assigneeSellerId" IS NULL','');
  const body=s=>s.split('$$')[1];
  const current=async()=>{const r=await db.query("SELECT prosrc FROM pg_proc WHERE pronamespace='movil_collections_live'::regnamespace AND proname=$1 AND prosecdef",[name]);return r.rows.length===1?r.rows[0].prosrc.replaceAll('\r\n','\n'):null};
  if(aliases){
   if(name!=='candidate')continue;
   const adjusted=next.replace('x."wabaId"=a.waba_id HAVING count(*)=1',()=>`x."wabaId"=a.waba_id
     AND ((c.phone IS NOT NULL AND x."contactId" ~ '^[1-9][0-9]{6,14}$' AND c.phone='+'||x."contactId")
       OR (c.phone IS NULL AND x."contactId" ~ '^[A-Z]{2}[.][A-Za-z0-9]{1,128}$'))
     AND NOT EXISTS(SELECT FROM public."AttentionMetaBinding" other WHERE other."conversationId"=c.id
       AND other."phoneNumberId"=a.phone_number_id AND other."wabaId"=a.waba_id
       AND other."contactId"<>x."contactId" AND other."contactId" !~ '^[A-Z]{2}[.][A-Za-z0-9]{1,128}$')
     HAVING count(*)=1`);
   if(support){
    await upgradeSupport(db,adjusted,original);
    continue;
   }
   if(adjusted===next||await current()!==body(next))throw fail('routing_drift');
   await db.query(adjusted);
   if(await current()!==body(adjusted))throw fail('routing_check');
   continue;
  }
  if(next===sql||await current()!==body(sql))throw fail('routing_drift');
  await db.query(next);
  if(await current()!==body(next))throw fail('routing_check');
 }
}
/** A busy live service can hold a transient database lock. Every unsuccessful
 * attempt ends its transaction before waiting, and only lock contention is
 * eligible for retry. Never pause the resident to install routing. */
export async function withRoutingLockRetry(db,apply,{attempts=12,pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))}={}){
 for(let attempt=1;attempt<=attempts;attempt++){
  let stage='begin';
  const run=async(name,operation)=>{stage=name;return operation()};
  try{
   await db.query('BEGIN');await db.query("SET LOCAL lock_timeout='1000ms'");
   await apply(run);
   stage='commit';await db.query('COMMIT');return;
  }catch(error){
   const code=state(error);
   try{await db.query('ROLLBACK')}catch{throw fail('routing_rollback',code)}
   if(code!=='55P03'||stage==='commit'||attempt===attempts)throw fail('routing_'+stage,code);
   console.warn('collections-routing lock contention',{stage,attempt,code});
   await pause(350+attempt*150+Math.floor(Math.random()*350));
  }
 }
}

export async function upgradeRouting(env){
 const sha=env[prefix+'ROUTING_COMMIT'];
 if(!/^[a-f0-9]{40}$/.test(sha)||sha!==env.RAILWAY_GIT_COMMIT_SHA||selectsCollectionsLiveRelease(env)||env[prefix+'RESIDENT_ENABLED']!=='true'||env.WHATSAPP_SETTLEMENT_PROVIDER!=='meta')throw fail('routing_release');
 const owner=new URL(env.DATABASE_URL);
 const cfg=loginConfig(env,prefix,rolePlans[0][1],owner,new Date());
 if(cfg.pin!==officialCaPin||!owner.hostname.endsWith('.railway.internal'))throw fail('routing_ca');
 const db=new pg.Client(connection(owner,cfg.ca));
 try{
  try{await db.connect();await roleVerified(db,decodeURIComponent(owner.username))}
  catch(error){throw fail('routing_connection',state(error))}
  if(env[prefix+'SARA_EXTENSIONS_ENABLED']!=='true')throw fail('extension_disabled')
  if(env.PAYMENT_APPLIED_RECEIPT_ENABLED!=='true')throw fail('receipt_disabled')
  await withRoutingLockRetry(db,async run=>{
   await run('owner_lock',async()=>{
    const check=await db.query("SELECT 1 FROM movil_collections_live.control WHERE scope_ref=$1 AND mode='live' AND conflict_at IS NULL FOR UPDATE NOWAIT",[env[prefix+'SCOPE_REF']]);
    if(check.rowCount!==1)throw fail('routing_owner');
   });
   await run('additional_whatsapp',async()=>(await import('./sara-additional-whatsapp.mjs')).installAdditionalWhatsapp(db));
   await run('friendly_queries',()=>installSaraFriendlyQueries(db));
   await run('resume_ai',async()=>(await import('./sara-resume-ai.mjs')).installSaraResumeAI(db));
   await run('public_info',async()=>(await import('./sara-public-info.mjs')).installSaraPublicInfo(db));
   await run('device_state',async()=>(await import('./sara-device-state.mjs')).installSaraDeviceState(db));
   await run('natural_language',async()=>(await import('./sara-natural-language.mjs')).installSaraNaturalLanguage(db));
   await run('question_topics',async()=>(await import('./sara-question-topics.mjs')).installSaraQuestionTopics(db));
   if(env[prefix+'LEARNING_ENABLED']==='true')await run('learning',async()=>(await import('./sara-daily-learning.mjs')).installSaraDailyLearning(db));
   if(env[prefix+'SOFIA_COMMERCIAL_ENABLED']==='true')await run('commercial',async()=>(await import('./sara-commercial-routing.mjs')).installSaraCommercialRouting(db));
   if(['finser_bienvenida_plan_v2','finser_bienvenida_plan_v4','finser_bienvenida_plan_v5'].includes(env.WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE)){
    await run('welcome_schema',async()=>{
     await db.query("SET LOCAL statement_timeout='5000ms'");
     const {installWelcomeV2Template,installWelcomeV3Templates,installWelcomeV5Templates}=await import('../whatsapp-automation-meta-schema.mjs');
     const template=env.WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE;
     await (template==='finser_bienvenida_plan_v5'?installWelcomeV5Templates:template==='finser_bienvenida_plan_v4'?installWelcomeV3Templates:installWelcomeV2Template)(db);
    });
    await run('welcome_permission_routing',async()=>(await import('./sara-commercial-routing.mjs')).installWelcomePermissionRouting(db));
   }
  });
  console.log('collections-routing verified');
 }finally{await db.end()}
}

/** Only the explicitly approved welcome release can extend the live outbox.
 * This independent route leaves the existing holder and resident selectors intact. */
export function validateWelcomePlanV3Release(env){
 const sha=env.FINSER_WELCOME_PLAN_V3_RELEASE_COMMIT;
 const generalId=env.WHATSAPP_FINSER_WELCOME_PLAN_V3_META_ID;
 const v5=env.WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE==='finser_bienvenida_plan_v5';
 const nextId=env.WHATSAPP_FINSER_WELCOME_PLAN_V5_META_ID;
 const allyId=env.WHATSAPP_FINSER_WELCOME_CONECTAMOS_META_ID;
 const validId=id=>typeof id==='string'&&/^[1-9]\d{4,29}$/.test(id)&&!['2020158952294000','2338416367053944','1848082876428300'].includes(id);
 if(!/^[a-f0-9]{40}$/.test(sha??'')||sha!==env.RAILWAY_GIT_COMMIT_SHA||selectsCollectionsLiveRelease(env)||env[prefix+'ROUTING_COMMIT']||
    (!v5&&env.WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE!=='finser_bienvenida_plan_v4')||!validId(generalId)||!validId(allyId)||generalId===allyId||
    (v5&&nextId!=='1848082876428300')||
    env.WHATSAPP_AUTOMATIONS_PROVIDER!=='meta'||env.WHATSAPP_GRAPH_API_VERSION!=='v25.0'||
    env.WHATSAPP_ATTENTION_PHONE_NUMBER_ID!=='1162059967000416'||env.WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID!=='2148284059050848'||
    !env.WHATSAPP_ATTENTION_ACCESS_TOKEN?.trim()||
    ['WHATSAPP_ATTENTION_SEND_ENABLED','WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED','WHATSAPP_FINSER_WELCOME_PLAN_ENABLED',
      'WHATSAPP_FINSER_WELCOME_PLAN_OWNER_CONFIRMED','DAPTA_BIENVENIDA_ENABLED',prefix+'RESIDENT_ENABLED'].some(key=>env[key]!=='true'))
   throw fail('welcome_v3_release');
}
export async function upgradeWelcomePlanV3Templates(env=process.env){
 validateWelcomePlanV3Release(env);
 const owner=new URL(env.DATABASE_URL);
 const cfg=loginConfig(env,prefix,rolePlans[0][1],owner,new Date());
 if(cfg.pin!==officialCaPin||!owner.hostname.endsWith('.railway.internal'))throw fail('routing_ca');
 const db=new pg.Client(connection(owner,cfg.ca));
 try{
  try{await db.connect();await roleVerified(db,decodeURIComponent(owner.username))}
  catch(error){throw fail('routing_connection',state(error))}
  await withRoutingLockRetry(db,async run=>{
   await run('owner_lock',async()=>{
    const check=await db.query("SELECT 1 FROM movil_collections_live.control WHERE scope_ref=$1 AND mode='live' AND conflict_at IS NULL FOR UPDATE NOWAIT",[env[prefix+'SCOPE_REF']]);
    if(check.rowCount!==1)throw fail('routing_owner');
   });
   await run('welcome_schema',async()=>{
    await db.query("SET LOCAL statement_timeout='5000ms'");
    const {installWelcomeV3Templates,installWelcomeV5Templates}=await import('../whatsapp-automation-meta-schema.mjs');
    await (env.WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE==='finser_bienvenida_plan_v5'?installWelcomeV5Templates:installWelcomeV3Templates)(db);
   });
  });
  console.log('welcome-plan-v3 verified');
 }finally{await db.end()}
}

export function validateSaraRecoveryRelease(env) {
 const sha=env.FINSER_SARA_RECOVERY_RELEASE_COMMIT;
 const conversation=env.FINSER_SARA_RECOVERY_DIAGNOSTIC_CONVERSATION_ID;
 if(!/^[a-f0-9]{40}$/.test(sha??'') || sha!==env.RAILWAY_GIT_COMMIT_SHA ||
    selectsCollectionsLiveRelease(env) || env[prefix+'ROUTING_COMMIT'] || env.FINSER_WELCOME_PLAN_V3_RELEASE_COMMIT ||
    env.FINSER_AUCO_CAPTURE_RECOVERY_RELEASE_COMMIT===sha || env.FINSER_CREDIT_HOLDER_AUTH_RELEASE_COMMIT===sha ||
    env[prefix+'ENABLED']!=='true' || env[prefix+'RESIDENT_ENABLED']!=='true' ||
    env[prefix+'DISPATCHER']!=='finser-resident' || env.WHATSAPP_AUTOMATIONS_PROVIDER!=='meta' ||
    env.WHATSAPP_ATTENTION_SEND_ENABLED!=='true' || env.WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED!=='true' ||
    env.WHATSAPP_ATTENTION_PHONE_NUMBER_ID!=='1162059967000416' ||
    env.WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID!=='2148284059050848' ||
    (conversation&&!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(conversation)))throw fail('sara_recovery_release');
}

/** Compare eligibility of the authorized conversation without logging private content. */
export async function recoveryCaseEvidence(db,env) {
 const conversation=env.FINSER_SARA_RECOVERY_DIAGNOSTIC_CONVERSATION_ID;
 if(!conversation)return null;
 const errorCode=error=>['57014','55P03','42501','42P01','42703','42883','XX000'].includes(error?.code)?error.code:'unavailable';
 let facts;
 await db.query('SAVEPOINT recovery_case_read');
 try {
  if(env[prefix+'LEARNING_ENABLED']==='true')await db.query("SELECT set_config('finser.sara_learning_mode','copy-v1',true)");
  if(env[prefix+'SOFIA_COMMERCIAL_ENABLED']==='true')await db.query("SELECT set_config('finser.sofia_commercial_mode','v1',true)");
  const {rows}=await db.query(`WITH c AS (
    SELECT * FROM public."AttentionConversation" WHERE id=$1::uuid AND channel='whatsapp'
   ), m AS (
    SELECT msg.* FROM public."AttentionMessage" msg JOIN c ON msg."conversationId"=c.id
    WHERE msg.direction='inbound' ORDER BY msg."sentAt" DESC,msg.id DESC LIMIT 1
   )
   SELECT EXISTS(SELECT 1 FROM c) AS "conversationFound",
    EXISTS(SELECT 1 FROM c,m WHERE c."metaLastInboundAt"=m."sentAt" AND m."metaWamid" IS NOT NULL) AS "nativeLatest",
    EXISTS(SELECT 1 FROM c,m WHERE EXISTS(SELECT 1 FROM public."AttentionMessage" sent
      WHERE sent."conversationId"=c.id AND sent.direction='outbound' AND sent."sentAt">=m."sentAt")) AS "hasLaterOutbound",
    (SELECT count(*)::int FROM public."AttentionPaymentReceiptJob" j JOIN m ON j."conversationId"=m."conversationId"
      WHERE j."phoneNumberId"=m."metaPhoneNumberId" AND (j."inboundWamid"=m."metaWamid" OR j.status IN ('PENDING','PROCESSING','UNKNOWN'))) AS "receiptBlockers",
    (SELECT count(*)::int FROM public."AttentionMetaOutbox" o JOIN c ON o."conversationId"=c.id
      WHERE o.status IN ('queued','sending','uncertain')) AS "attentionBlockers",
    (SELECT count(*)::int FROM public."WhatsAppAutomationMetaOutbox" o JOIN c ON o."conversationId"=c.id
      WHERE o.status IN ('queued','sending','uncertain')) AS "automationBlockers",
    EXISTS(SELECT 1 FROM movil_collections_live.turn t JOIN m ON t.inbound_id=m.id) AS "priorTurn"`,[conversation]);
  await db.query('RELEASE SAVEPOINT recovery_case_read');
  facts=rows[0];
 }catch(error){
  await db.query('ROLLBACK TO SAVEPOINT recovery_case_read');
  await db.query('RELEASE SAVEPOINT recovery_case_read');
  return {available:false,factsStatus:errorCode(error)};
 }
 if(!facts)return {available:false,factsStatus:'unavailable'};
 await db.query('SAVEPOINT recovery_candidate_read');
 const startedAt=Date.now();
 let jit='unavailable';
 try{
  const settings=await db.query("SELECT current_setting('jit') AS jit");
  if(['on','off'].includes(settings.rows[0]?.jit))jit=settings.rows[0].jit;
  const {rows}=await db.query(`WITH m AS (
      SELECT id FROM public."AttentionMessage" WHERE "conversationId"=$2::uuid AND direction='inbound'
      ORDER BY "sentAt" DESC,id DESC LIMIT 1
    ), g AS (SELECT * FROM movil_collections_live.control WHERE scope_ref=$1)
    SELECT EXISTS(SELECT 1 FROM g CROSS JOIN m CROSS JOIN LATERAL
      movil_collections_live.candidate(g.scope_ref,g.owner_revision,g.proof_digest,m.id,NULL)) AS candidate`,
    [env[prefix+'SCOPE_REF'],conversation]);
  await db.query('RELEASE SAVEPOINT recovery_candidate_read');
  return {...facts,factsStatus:'ready',candidate:rows[0]?.candidate??null,candidateStatus:'ready',observed:null,jit,candidateMs:Date.now()-startedAt};
 }catch(error){
  await db.query('ROLLBACK TO SAVEPOINT recovery_candidate_read');
  await db.query('RELEASE SAVEPOINT recovery_candidate_read');
  return {...facts,factsStatus:'ready',candidate:null,candidateStatus:errorCode(error),observed:null,jit,candidateMs:Date.now()-startedAt};
 }
}

/** Scoped install only: leave other departments, roles and financial records intact. */
export async function upgradeSaraRecovery(env=process.env) {
 validateSaraRecoveryRelease(env);
 const owner=new URL(env.DATABASE_URL);
 const cfg=loginConfig(env,prefix,rolePlans[0][1],owner,new Date());
 if(cfg.pin!==officialCaPin||!owner.hostname.endsWith('.railway.internal'))throw fail('routing_ca');
 const db=new pg.Client(connection(owner,cfg.ca));
 try {
  try{await db.connect();await roleVerified(db,decodeURIComponent(owner.username))}
  catch(error){throw fail('routing_connection',state(error))}
  let caseBefore=null,caseAfter=null;
  await withRoutingLockRetry(db,async run=>{
   await run('owner_lock',async()=>{
    const check=await db.query("SELECT 1 FROM movil_collections_live.control WHERE scope_ref=$1 AND mode='live' AND conflict_at IS NULL FOR UPDATE NOWAIT",[env[prefix+'SCOPE_REF']]);
    if(check.rowCount!==1)throw fail('routing_owner');
   });
   await run('sara_recovery',async()=>{
    await db.query("SET LOCAL statement_timeout='5000ms'");
    caseBefore=await recoveryCaseEvidence(db,env);
    const {installSaraInboundRecovery}=await import('./sara-inbound-recovery.mjs');
    await installSaraInboundRecovery(db);
    const {installSaraObservePerformance}=await import('./sara-observe-performance.mjs');
    await installSaraObservePerformance(db);
    const {installSaraPlannerEstimates}=await import('./sara-planner-estimates.mjs');
    await installSaraPlannerEstimates(db);
    await db.query("SET LOCAL jit=off");
    caseAfter=await recoveryCaseEvidence(db,env);
   });
  });
  console.log('sara-inbound-recovery verified');
  if(caseBefore||caseAfter)console.log('sara-inbound-recovery case diagnostic',{before:caseBefore,after:caseAfter});
 }finally{await db.end()}
}

export function validateSaraNaturalConversationRelease(env) {
 const pin=env.FINSER_SARA_NATURAL_CONVERSATION_RELEASE_COMMIT;
 const competing=!!pin&&Object.keys(env).some(name=>name!=='FINSER_SARA_NATURAL_CONVERSATION_RELEASE_COMMIT'&&name.endsWith('_COMMIT')&&env[name]===pin);
 if(competing || env.FINSER_SARA_RECOVERY_RELEASE_COMMIT || env.FINSER_SARA_RECOVERY_DIAGNOSTIC_CONVERSATION_ID ||
    env.FINSER_MOVIL_SARA_DAPTA_RELEASE_COMMIT || env.FINSER_MOVIL_SARA_DAPTA_RELEASE_PHASE ||
    env[prefix+'SOFIA_COMMERCIAL_ENABLED']!=='true' || env.FINSER_MOVIL_SARA_DAPTA_ENABLED!=='true' ||
    env.FINSER_MOVIL_SARA_MODEL_ENABLED!=='false')throw fail('sara_natural_conversation_release');
 validateSaraRecoveryRelease({...env,
   FINSER_SARA_RECOVERY_RELEASE_COMMIT:env.FINSER_SARA_NATURAL_CONVERSATION_RELEASE_COMMIT});
}

/** Install only the reviewed dialogue behavior, keeping the recovered planner. */
export async function upgradeSaraNaturalConversation(env=process.env) {
 validateSaraNaturalConversationRelease(env);
 const owner=new URL(env.DATABASE_URL);
 const cfg=loginConfig(env,prefix,rolePlans[0][1],owner,new Date());
 if(cfg.pin!==officialCaPin||!owner.hostname.endsWith('.railway.internal'))throw fail('routing_ca');
 const db=new pg.Client(connection(owner,cfg.ca));
 try {
  try{await db.connect();await roleVerified(db,decodeURIComponent(owner.username))}
  catch(error){throw fail('routing_connection',state(error))}
  await withRoutingLockRetry(db,async run=>{
   await run('owner_lock',async()=>{
    const check=await db.query("SELECT 1 FROM movil_collections_live.control WHERE scope_ref=$1 AND mode='live' AND conflict_at IS NULL FOR UPDATE NOWAIT",[env[prefix+'SCOPE_REF']]);
    if(check.rowCount!==1)throw fail('routing_owner');
   });
   await run('sara_natural_conversation',async()=>{
    await db.query("SET LOCAL statement_timeout='5000ms'");
    await db.query("SET LOCAL jit=off");
    await verifyVoiceOwnerRetryBoundary(db);
    const economic=await import('./sara-economic-model.mjs');
    const retry=await import('./voice-owner-retry.mjs');
    await economic.verifySaraDaptaModel(db,{access:'active'});
    await retry.verifyRetrySchema(db);
    const {installSaraCreditLookupCopy,installSaraHistoricalCreditRead}=await import('./sara-natural-conversation.mjs');
    await installSaraCreditLookupCopy(db);
    await installSaraHistoricalCreditRead(db);
    await retry.verifyRetrySchema(db);
    await economic.verifySaraDaptaModel(db,{access:'active'});
    await verifyVoiceOwnerRetryBoundary(db);
   });
  });
  console.log('sara-natural-conversation verified');
 }finally{await db.end()}
}

export function validateSaraBirthyearRelease(env) {
 const pin=env.FINSER_SARA_BIRTHYEAR_RELEASE_COMMIT;
 if(!/^[a-f0-9]{40}$/.test(pin??'')||pin!==env.RAILWAY_GIT_COMMIT_SHA||
    !['true','false'].includes(env.FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED)||
    env.FINSER_SARA_NATURAL_CONVERSATION_RELEASE_COMMIT||env.FINSER_SARA_RECOVERY_RELEASE_COMMIT||
    env.FINSER_SARA_RECOVERY_DIAGNOSTIC_CONVERSATION_ID||
    env.FINSER_MOVIL_SARA_DAPTA_RELEASE_COMMIT||env.FINSER_MOVIL_SARA_DAPTA_RELEASE_PHASE||
    Object.keys(env).some(name=>name!=='FINSER_SARA_BIRTHYEAR_RELEASE_COMMIT'&&name.endsWith('_COMMIT')&&env[name]===pin)||
    env[prefix+'SOFIA_COMMERCIAL_ENABLED']!=='true'||env[prefix+'PUBLIC_ONLY']!=='false'||
    env.FINSER_MOVIL_SARA_DAPTA_ENABLED!=='true'||env.FINSER_MOVIL_SARA_MODEL_ENABLED!=='false')throw fail('sara_birthyear_release');
 validateSaraRecoveryRelease({...env,FINSER_SARA_RECOVERY_RELEASE_COMMIT:pin});
}

async function verifyInstalledSaraPaymentProof(db){
 return (await import('./sara-payment-proof-context.mjs')).verifyInstalledSaraPaymentProofContext(db);
}

/** Isolated alternate-chat verification; financial-operation permissions are unchanged. */
export async function upgradeSaraBirthyearAuth(env=process.env){
 validateSaraBirthyearRelease(env);
 const owner=new URL(env.DATABASE_URL),cfg=loginConfig(env,prefix,rolePlans[0][1],owner,new Date());
 if(cfg.pin!==officialCaPin||!owner.hostname.endsWith('.railway.internal'))throw fail('routing_ca');
 const db=new pg.Client(connection(owner,cfg.ca));
 const activate=env.FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED==='true';
 try{
  try{await db.connect();await roleVerified(db,decodeURIComponent(owner.username))}
  catch(error){throw fail('routing_connection',state(error))}
  if(activate){
   try{
    const check=await db.query("SELECT 1 FROM movil_collections_live.control WHERE scope_ref=$1 AND mode='live' AND conflict_at IS NULL",[env[prefix+'SCOPE_REF']]);
    if(check.rowCount!==1)throw fail('routing_owner');
    const installed=await db.query("SELECT to_regclass('movil_collections_identity.birth_manifest') IS NOT NULL AS present");
    if(installed.rows[0].present){
     const current=await db.query("SELECT active FROM movil_collections_identity.birth_manifest WHERE singleton");
     if(current.rowCount!==1)throw fail('routing_birth_manifest');
     await (await import('./sara-birthyear-auth.mjs')).verifySaraBirthyearAuth(db,{access:current.rows[0].active?'active':'dormant'});
    }
    await verifyVoiceOwnerRetryBoundary(db);
    await db.query("SET statement_timeout='120000ms'");
    const added=await (await import('./sara-lookup-indexes.mjs')).ensureSaraLookupIndexes(db);
    await db.query("SET statement_timeout='30000ms'");
    console.log('sara credit search indexes verified',{added});
   }catch(error){throw fail('routing_sara_lookup_indexes',state(error))}
  }
  await withRoutingLockRetry(db,async run=>{
   await run('owner_lock',async()=>{
    const check=await db.query("SELECT 1 FROM movil_collections_live.control WHERE scope_ref=$1 AND mode='live' AND conflict_at IS NULL FOR UPDATE NOWAIT",[env[prefix+'SCOPE_REF']]);
    if(check.rowCount!==1)throw fail('routing_owner');
   });
   await run('sara_birthyear',async()=>{
    await db.query("SET LOCAL statement_timeout='5000ms'");
    await db.query('SET LOCAL jit=off');
    await verifyVoiceOwnerRetryBoundary(db);
    const economic=await import('./sara-economic-model.mjs');
    const retry=await import('./voice-owner-retry.mjs');
    const birthyear=await import('./sara-birthyear-auth.mjs');
    await economic.verifySaraDaptaModel(db,{access:'active'});
    await retry.verifyRetrySchema(db);
    await birthyear.installSaraBirthyearAuth(db);
    if(activate&&!await verifyInstalledSaraPaymentProof(db)){
     await birthyear.activateSaraBirthyearAuth(db);
     await birthyear.upgradeSaraBirthyearBindings(db);
     await birthyear.upgradeSaraIdentifiedMenu(db);
     await (await import('./sara-verification-followup.mjs')).upgradeSaraVerificationFollowup(db);
     await birthyear.upgradeSaraReadContinuity(db);
     await (await import('./sara-read-logout.mjs')).upgradeSaraReadLogout(db);
     await (await import('./sara-lookup-indexes.mjs')).verifySaraLookupIndexes(db);
     await (await import('./sara-identity-lookup.mjs')).upgradeSaraIdentityLookup(db);
     await (await import('./sara-payoff-context.mjs')).upgradeSaraWrittenMenu(db);
     await (await import('./sara-payoff-context.mjs')).upgradeSaraReviewQuestions(db);
     await (await import('./sara-payment-intent-recovery.mjs')).upgradeSaraPaymentQuestions(db);
     await birthyear.upgradeSaraExtensionGrantPriority(db);
     await birthyear.upgradeSaraSessionExtensions(db);
     await (await import('./sara-payment-link-context.mjs')).upgradeSaraPaymentLinkContext(db);
     await (await import('./sara-dapta-context.mjs')).verifySaraDaptaContext(db,{access:'active'});
    }
    await birthyear.verifySaraBirthyearAuth(db,{access:activate?'active':'dormant'});
    await retry.verifyRetrySchema(db);
    await economic.verifySaraDaptaModel(db,{access:'active'});
    await verifyVoiceOwnerRetryBoundary(db);
   });
  });
  console.log('sara birthyear verification schema verified',{active:activate});
 }finally{await db.end()}
}

export function validateSaraOpaqueBirthyearRelease(env){
 const pin=env.FINSER_SARA_BIRTHYEAR_OPAQUE_RELEASE_COMMIT;
 if(!/^[a-f0-9]{40}$/.test(pin??'')||pin!==env.RAILWAY_GIT_COMMIT_SHA||env.FINSER_SARA_BIRTHYEAR_RELEASE_COMMIT||
    env.FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED!=='true'||env.FINSER_MOVIL_SARA_DAPTA_DIALOGUE_ENABLED!=='true'||
    env.FINSER_MOVIL_SARA_DAPTA_CONTEXT_ENABLED!=='true'||
    Object.keys(env).some(name=>name!=='FINSER_SARA_BIRTHYEAR_OPAQUE_RELEASE_COMMIT'&&name.endsWith('_COMMIT')&&env[name]===pin))
   throw fail('sara_birthyear_opaque_release');
 validateSaraBirthyearRelease({...env,FINSER_SARA_BIRTHYEAR_OPAQUE_RELEASE_COMMIT:'',FINSER_SARA_BIRTHYEAR_RELEASE_COMMIT:pin});
}

/** Upgrade the verified Meta identity route under the original live owner.
 * No challenge, session, credit or caller grants are issued during deployment. */
export async function upgradeSaraOpaqueBirthyearRelease(env=process.env){
 validateSaraOpaqueBirthyearRelease(env);
 const owner=new URL(env.DATABASE_URL),cfg=loginConfig(env,prefix,rolePlans[0][1],owner,new Date());
 if(cfg.pin!==officialCaPin||!owner.hostname.endsWith('.railway.internal'))throw fail('routing_ca');
 const db=new pg.Client(connection(owner,cfg.ca));
 try{
  try{await db.connect();await roleVerified(db,decodeURIComponent(owner.username))}
  catch(error){throw fail('routing_connection',state(error))}
  await withRoutingLockRetry(db,async run=>{
   await run('owner_lock',async()=>{
    const check=await db.query("SELECT 1 FROM movil_collections_live.control WHERE scope_ref=$1 AND mode='live' AND conflict_at IS NULL FOR UPDATE NOWAIT",[env[prefix+'SCOPE_REF']]);
    if(check.rowCount!==1)throw fail('routing_owner');
   });
   await run('sara_birthyear_opaque',async()=>{
    await db.query("SET LOCAL statement_timeout='5000ms'");await db.query('SET LOCAL jit=off');
    await verifyVoiceOwnerRetryBoundary(db);
    const birthyear=await import('./sara-birthyear-auth.mjs');
    if(!await verifyInstalledSaraPaymentProof(db))await birthyear.upgradeSaraBirthyearOpaqueContacts(db);
    await birthyear.verifySaraBirthyearAuth(db,{access:'active'});
    await (await import('./sara-dapta-context.mjs')).verifySaraDaptaContext(db,{access:'active'});
    await (await import('./sara-dapta-dialogue.mjs')).verifySaraDaptaDialogue(db,{access:'active'});
    await verifyVoiceOwnerRetryBoundary(db);
   });
  });
  console.log('sara birthyear opaque Meta binding verified');
 }finally{await db.end()}
}

export function validateSaraPaymentProofRelease(env){
 const pin=env.FINSER_SARA_PAYMENT_PROOF_RELEASE_COMMIT;
 if(!/^[a-f0-9]{40}$/.test(pin??'')||pin!==env.RAILWAY_GIT_COMMIT_SHA||env.FINSER_SARA_BIRTHYEAR_OPAQUE_RELEASE_COMMIT||
    Object.keys(env).some(name=>name!=='FINSER_SARA_PAYMENT_PROOF_RELEASE_COMMIT'&&name.endsWith('_COMMIT')&&env[name]===pin))
   throw fail('sara_payment_proof_release');
 validateSaraOpaqueBirthyearRelease({...env,FINSER_SARA_PAYMENT_PROOF_RELEASE_COMMIT:'',FINSER_SARA_BIRTHYEAR_OPAQUE_RELEASE_COMMIT:pin});
}

export function validateSaraContextualAbonoRelease(env){
 const pin=env.FINSER_SARA_CONTEXTUAL_ABONO_RELEASE_COMMIT;
 if(!/^[a-f0-9]{40}$/.test(pin??'')||pin!==env.RAILWAY_GIT_COMMIT_SHA||env.FINSER_SARA_PAYMENT_PROOF_RELEASE_COMMIT||
    Object.keys(env).some(name=>name!=='FINSER_SARA_CONTEXTUAL_ABONO_RELEASE_COMMIT'&&name.endsWith('_COMMIT')&&env[name]===pin))
   throw fail('sara_contextual_abono_release');
 validateSaraPaymentProofRelease({...env,FINSER_SARA_CONTEXTUAL_ABONO_RELEASE_COMMIT:'',FINSER_SARA_PAYMENT_PROOF_RELEASE_COMMIT:pin});
}

export function validateSaraResumeContextRelease(env){
 const pin=env.FINSER_SARA_RESUME_CONTEXT_RELEASE_COMMIT;
 if(!/^[a-f0-9]{40}$/.test(pin??'')||pin!==env.RAILWAY_GIT_COMMIT_SHA||env.FINSER_SARA_CONTEXTUAL_ABONO_RELEASE_COMMIT||
    Object.keys(env).some(name=>name!=='FINSER_SARA_RESUME_CONTEXT_RELEASE_COMMIT'&&name.endsWith('_COMMIT')&&env[name]===pin))
   throw fail('sara_resume_context_release');
 validateSaraContextualAbonoRelease({...env,FINSER_SARA_RESUME_CONTEXT_RELEASE_COMMIT:'',FINSER_SARA_CONTEXTUAL_ABONO_RELEASE_COMMIT:pin});
}

export function validateSaraImageHandoffRelease(env){
 const pin=env.FINSER_SARA_IMAGE_HANDOFF_RELEASE_COMMIT;
 if(!/^[a-f0-9]{40}$/.test(pin??'')||pin!==env.RAILWAY_GIT_COMMIT_SHA||env.FINSER_SARA_RESUME_CONTEXT_RELEASE_COMMIT||
    Object.keys(env).some(name=>name!=='FINSER_SARA_IMAGE_HANDOFF_RELEASE_COMMIT'&&name.endsWith('_COMMIT')&&env[name]===pin))
   throw fail('sara_image_handoff_release');
 validateSaraResumeContextRelease({...env,FINSER_SARA_IMAGE_HANDOFF_RELEASE_COMMIT:'',FINSER_SARA_RESUME_CONTEXT_RELEASE_COMMIT:pin});
}

/** Images use the existing human review queue under the owner transaction. */
export async function applySaraImageHandoffSchema(db){
 const proof=await import('./sara-payment-proof-context.mjs');
 const hypothetical=await import('./sara-hypothetical-payment.mjs');
 const historical=await import('./sara-historical-session-extension.mjs');
 const resume=await import('./sara-resume-context.mjs');
 const dialogue=await import('./sara-dapta-dialogue.mjs');
 const images=await import('./sara-image-handoff.mjs');
 const queue=await import('./sara-image-handoff-queue.mjs');
 const planner=await import('./sara-credit-read-planner.mjs');
 const extensionLanguage=await import('./sara-extension-request-language.mjs');
 const identityContinuity=await import('./sara-identity-continuity.mjs');
 const financingContext=await import('./sara-financing-context.mjs');
 const terminalDenial=await import('./sara-terminal-credit-denial.mjs');
 const birthyearContinuity=await import('./sara-birthyear-turn-continuity.mjs');
 const birthyearSameSecond=await import('./sara-birthyear-same-second.mjs');
 const extensionConversation=await import('./sara-extension-conversation-context.mjs');
 const enrolledCredit=await import('./sara-enrolled-credit-eligibility.mjs');
 const persistedCredit=await import('./sara-persisted-credit-recognition.mjs');
 const daptaContext=await import('./sara-dapta-context.mjs');
 const payInstallment=await import('./sara-pay-installment.mjs');
 const daptaFirst=await import('./sara-dapta-first-bridge.mjs');
 await proof.verifySaraPaymentProofContinuation(db);
 await hypothetical.verifySaraHypotheticalPayment(db);
 await historical.verifySaraHistoricalSessionExtension(db);
 await resume.verifySaraResumeContext(db);
 await dialogue.verifySaraResumeDialogue(db);
 await verifyVoiceOwnerRetryBoundary(db);
 await images.upgradeSaraImageHandoff(db);
 await queue.upgradeSaraImageHandoffQueue(db);
 await dialogue.upgradeSaraHumanImageDialogue(db);
 await images.upgradeSaraImageCourtesy(db);
 await images.upgradeSaraConversationState(db);
 await planner.upgradeSaraCreditReadPlanner(db);
 await extensionLanguage.upgradeSaraExtensionRequestLanguage(db);
 await identityContinuity.upgradeSaraIdentityContinuity(db);
 await financingContext.upgradeSaraFinancingContext(db);
 await terminalDenial.upgradeSaraTerminalCreditDenial(db);
 await dialogue.upgradeSaraDaptaExtensionStage(db);
 await birthyearContinuity.upgradeSaraBirthyearTurnContinuity(db);
 await birthyearSameSecond.upgradeSaraBirthyearSameSecond(db);
 await extensionConversation.upgradeSaraExtensionConversationContext(db);
 await dialogue.upgradeSaraDaptaExtensionContext(db);
 await enrolledCredit.upgradeSaraEnrolledCreditEligibility(db);
 await persistedCredit.upgradeSaraPersistedCreditRecognition(db);
 await daptaContext.upgradeSaraDaptaPaymentReadTopics(db);
 await daptaContext.upgradeSaraDaptaExtensionReadRoute(db);
 await dialogue.upgradeSaraPersistedCreditDialogue(db);
 await payInstallment.upgradeSaraPayInstallment(db);
 await extensionConversation.upgradeSaraExtensionPendingDocument(db);
 await dialogue.upgradeSaraDaptaFirstDialogue(db);
 await daptaFirst.upgradeSaraDaptaFirstBridge(db);
 await extensionLanguage.upgradeSaraExtensionCourtesySpelling(db);
 await extensionConversation.upgradeSaraExtensionCourtesyPending(db);
 await proof.upgradeSaraPaymentReviewRouting(db);
 await images.verifySaraImageHandoff(db);
 await images.verifySaraImageCourtesy(db);
 await images.verifySaraConversationState(db);
 await planner.verifySaraCreditReadPlanner(db);
 await extensionLanguage.verifySaraExtensionRequestLanguage(db);
 await identityContinuity.verifySaraIdentityContinuity(db);
 await financingContext.verifySaraFinancingContext(db);
 await terminalDenial.verifySaraTerminalCreditDenial(db);
 await dialogue.verifySaraDaptaExtensionStage(db);
 await birthyearContinuity.verifySaraBirthyearTurnContinuity(db);
 await birthyearSameSecond.verifySaraBirthyearSameSecond(db);
 await extensionConversation.verifySaraExtensionConversationContext(db);
 await dialogue.verifySaraDaptaExtensionContext(db);
 await enrolledCredit.verifySaraEnrolledCreditEligibility(db);
 await persistedCredit.verifySaraPersistedCreditRecognition(db);
 await dialogue.verifySaraPersistedCreditDialogue(db);
 await daptaContext.verifySaraDaptaContext(db,{requirePaymentReadTopics:true,requireExtensionReadRoute:true});
 await payInstallment.verifySaraPayInstallment(db);
 await extensionConversation.verifySaraExtensionPendingDocument(db);
 await dialogue.verifySaraDaptaFirstDialogue(db,{access:'active'});
 await daptaFirst.verifySaraDaptaFirstBridge(db);
 await extensionLanguage.verifySaraExtensionCourtesySpelling(db);
 await extensionConversation.verifySaraExtensionCourtesyPending(db);
 await proof.verifySaraPaymentReviewRouting(db);
 await queue.verifySaraImageHandoffQueue(db);
 await dialogue.verifySaraHumanImageDialogue(db);
 await proof.verifySaraPaymentProofContinuation(db);
 await hypothetical.verifySaraHypotheticalPayment(db);
 await historical.verifySaraHistoricalSessionExtension(db);
 await resume.verifySaraResumeContext(db);
 await dialogue.verifySaraResumeDialogue(db);
 await verifyVoiceOwnerRetryBoundary(db);
}

export async function upgradeSaraImageHandoffRelease(env=process.env){
 validateSaraImageHandoffRelease(env);
 if(env.FINSER_MOVIL_COLLECTIONS_DAPTA_DIALOGUE_FIRST_ENABLED==='true'){
  const {verifyDaptaFirstProvider}=await import('./dapta-provider-probe.mjs');
  console.log('Dapta v3 independent intent synthetic provider verified',await verifyDaptaFirstProvider({env}));
 }
 const owner=new URL(env.DATABASE_URL),cfg=loginConfig(env,prefix,rolePlans[0][1],owner,new Date());
 if(cfg.pin!==officialCaPin||!owner.hostname.endsWith('.railway.internal'))throw fail('routing_ca');
 const db=new pg.Client(connection(owner,cfg.ca));
 try{
  try{await db.connect();await roleVerified(db,decodeURIComponent(owner.username))}
  catch(error){throw fail('routing_connection',state(error))}
  await withRoutingLockRetry(db,async run=>{
   await run('owner_lock',async()=>{
    const check=await db.query("SELECT 1 FROM movil_collections_live.control WHERE scope_ref=$1 AND mode='live' AND conflict_at IS NULL FOR UPDATE NOWAIT",[env[prefix+'SCOPE_REF']]);
    if(check.rowCount!==1)throw fail('routing_owner');
   });
   await run('sara_image_handoff',async()=>{
    await db.query("SET LOCAL statement_timeout='5000ms'");
    await db.query('SET LOCAL jit=off');
    await applySaraImageHandoffSchema(db);
   });
  });
  console.log('sara incoming images assigned to human review verified');
  console.log('sara legacy image validation retired and reviewed courtesy verified');
  console.log('sara human closure and pending image conversation state verified');
  console.log('sara birthyear turn continuity verified');
  console.log('sara extension conversation continuity verified');
  console.log('sara enrolled credit eligibility verified');
  console.log('sara persisted credit recognition verified');
  console.log('sara personalized installment payment verified');
  console.log('sara pending extension document continuity verified');
  console.log('Dapta first dialogue and native query bridge verified');
  console.log('sara verified credit read planner cardinality verified');
  console.log('sara identity, natural extension and financing conversation verified');
 }finally{await db.end()}
}

/** Context-only continuation, installed under the existing owner transaction. */
export async function applySaraResumeContextSchema(db){
 const birthyear=await import('./sara-birthyear-auth.mjs');
 const context=await import('./sara-dapta-context.mjs');
 const dialogue=await import('./sara-dapta-dialogue.mjs');
 const paymentProof=await import('./sara-payment-proof-context.mjs');
 const hypothetical=await import('./sara-hypothetical-payment.mjs');
 const historical=await import('./sara-historical-session-extension.mjs');
 const resume=await import('./sara-resume-context.mjs');
 await birthyear.verifySaraBirthyearAuth(db,{access:'active'});
 await context.verifySaraDaptaContext(db,{access:'active'});
 await paymentProof.verifySaraPaymentProofContinuation(db);
 await hypothetical.verifySaraHypotheticalPayment(db);
 await historical.verifySaraHistoricalSessionExtension(db);
 await verifyVoiceOwnerRetryBoundary(db);
 await resume.upgradeSaraResumeContext(db);
 await dialogue.upgradeSaraResumeDialogue(db);
 await resume.verifySaraResumeContext(db);
 await dialogue.verifySaraResumeDialogue(db);
 await paymentProof.verifySaraPaymentProofContinuation(db);
 await hypothetical.verifySaraHypotheticalPayment(db);
 await historical.verifySaraHistoricalSessionExtension(db);
 await verifyVoiceOwnerRetryBoundary(db);
}

export async function upgradeSaraResumeContextRelease(env=process.env){
 validateSaraResumeContextRelease(env);
 const owner=new URL(env.DATABASE_URL),cfg=loginConfig(env,prefix,rolePlans[0][1],owner,new Date());
 if(cfg.pin!==officialCaPin||!owner.hostname.endsWith('.railway.internal'))throw fail('routing_ca');
 const db=new pg.Client(connection(owner,cfg.ca));
 try{
  try{await db.connect();await roleVerified(db,decodeURIComponent(owner.username))}
  catch(error){throw fail('routing_connection',state(error))}
  await withRoutingLockRetry(db,async run=>{
   await run('owner_lock',async()=>{
    const check=await db.query("SELECT 1 FROM movil_collections_live.control WHERE scope_ref=$1 AND mode='live' AND conflict_at IS NULL FOR UPDATE NOWAIT",[env[prefix+'SCOPE_REF']]);
    if(check.rowCount!==1)throw fail('routing_owner');
   });
   await run('sara_resume_context',async()=>{
    await db.query("SET LOCAL statement_timeout='5000ms'");
    await db.query('SET LOCAL jit=off');
    await applySaraResumeContextSchema(db);
   });
  });
  console.log('sara human-resume public conversation context verified');
 }finally{await db.end()}
}

/** Called inside the existing owner-locked transaction; also tested in the lab. */
export async function applySaraContextualAbonoSchema(db){
 const birthyear=await import('./sara-birthyear-auth.mjs');
 const context=await import('./sara-dapta-context.mjs');
 const dialogue=await import('./sara-dapta-dialogue.mjs');
 const paymentProof=await import('./sara-payment-proof-context.mjs');
 const hypothetical=await import('./sara-hypothetical-payment.mjs');
 const historicalExtension=await import('./sara-historical-session-extension.mjs');
 await birthyear.verifySaraBirthyearAuth(db,{access:'active'});
 await context.verifySaraDaptaContext(db,{access:'active'});
 await paymentProof.verifySaraPaymentProofContext(db);
 await dialogue.upgradeSaraDaptaDialoguePresentation(db);
 await verifyVoiceOwnerRetryBoundary(db);
 await paymentProof.upgradeSaraPaymentProofContinuation(db);
 await historicalExtension.upgradeSaraHistoricalSessionExtension(db);
 await hypothetical.upgradeSaraHypotheticalPayment(db);
 await paymentProof.verifySaraPaymentProofContinuation(db);
 await hypothetical.verifySaraHypotheticalPayment(db);
 await historicalExtension.verifySaraHistoricalSessionExtension(db);
 await birthyear.verifySaraBirthyearAuth(db,{access:'active'});
 await context.verifySaraDaptaContext(db,{access:'active'});
 await dialogue.verifySaraDaptaDialogue(db,{access:'active'});
 await verifyVoiceOwnerRetryBoundary(db);
}

/** Reconcile conversational context and presentation atomically under the existing owner. */
export async function upgradeSaraContextualAbonoRelease(env=process.env){
 validateSaraContextualAbonoRelease(env);
 const owner=new URL(env.DATABASE_URL),cfg=loginConfig(env,prefix,rolePlans[0][1],owner,new Date());
 if(cfg.pin!==officialCaPin||!owner.hostname.endsWith('.railway.internal'))throw fail('routing_ca');
 const db=new pg.Client(connection(owner,cfg.ca));
 try{
  try{await db.connect();await roleVerified(db,decodeURIComponent(owner.username))}
  catch(error){throw fail('routing_connection',state(error))}
  await withRoutingLockRetry(db,async run=>{
   await run('owner_lock',async()=>{
    const check=await db.query("SELECT 1 FROM movil_collections_live.control WHERE scope_ref=$1 AND mode='live' AND conflict_at IS NULL FOR UPDATE NOWAIT",[env[prefix+'SCOPE_REF']]);
    if(check.rowCount!==1)throw fail('routing_owner');
   });
   await run('sara_contextual_abono',async()=>{
    await db.query("SET LOCAL statement_timeout='5000ms'");
    await db.query('SET LOCAL jit=off');
    await applySaraContextualAbonoSchema(db);
   });
  });
  console.log('sara conversational follow-up, hypothetical payment and receipt continuity verified');
 }finally{await db.end()}
}

/** Apply the receipt and document-correction route using the existing live owner. */
export async function upgradeSaraPaymentProofRelease(env=process.env){
 validateSaraPaymentProofRelease(env);
 const owner=new URL(env.DATABASE_URL),cfg=loginConfig(env,prefix,rolePlans[0][1],owner,new Date());
 if(cfg.pin!==officialCaPin||!owner.hostname.endsWith('.railway.internal'))throw fail('routing_ca');
 const db=new pg.Client(connection(owner,cfg.ca));
 try{
  try{await db.connect();await roleVerified(db,decodeURIComponent(owner.username))}
  catch(error){throw fail('routing_connection',state(error))}
  await withRoutingLockRetry(db,async run=>{
   await run('owner_lock',async()=>{
    const check=await db.query("SELECT 1 FROM movil_collections_live.control WHERE scope_ref=$1 AND mode='live' AND conflict_at IS NULL FOR UPDATE NOWAIT",[env[prefix+'SCOPE_REF']]);
    if(check.rowCount!==1)throw fail('routing_owner');
   });
   await run('sara_payment_proof',async()=>{
    await db.query("SET LOCAL statement_timeout='5000ms'");await db.query('SET LOCAL jit=off');
    const birthyear=await import('./sara-birthyear-auth.mjs'),context=await import('./sara-dapta-context.mjs'),dialogue=await import('./sara-dapta-dialogue.mjs');
    const paymentProof=await import('./sara-payment-proof-context.mjs');
    await verifyVoiceOwnerRetryBoundary(db);
    await birthyear.verifySaraBirthyearAuth(db,{access:'active'});
    await context.verifySaraDaptaContext(db,{access:'active'});
    await dialogue.verifySaraDaptaDialogue(db,{access:'active'});
    await paymentProof.upgradeSaraPaymentProofContext(db);
    await paymentProof.verifySaraPaymentProofContext(db);
    await birthyear.verifySaraBirthyearAuth(db,{access:'active'});
    await context.verifySaraDaptaContext(db,{access:'active'});
    await dialogue.verifySaraDaptaDialogue(db,{access:'active'});
    await verifyVoiceOwnerRetryBoundary(db);
   });
  });
  console.log('sara payment proof and document correction verified');
 }finally{await db.end()}
}

export function validateSaraPayoffContextRelease(env){
 const pin=env.FINSER_SARA_PAYOFF_CONTEXT_RELEASE_COMMIT;
 if(!/^[a-f0-9]{40}$/.test(pin??'')||pin!==env.RAILWAY_GIT_COMMIT_SHA||
    env.FINSER_SARA_BIRTHYEAR_RELEASE_COMMIT||env.FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED!=='true')throw fail('sara_payoff_context_release');
 validateSaraBirthyearRelease({...env,FINSER_SARA_PAYOFF_CONTEXT_RELEASE_COMMIT:'',FINSER_SARA_BIRTHYEAR_RELEASE_COMMIT:pin});
}

/** Preserve all installed identity and conversational boundaries while repairing payoff dialogue. */
export async function upgradeSaraPayoffContext(env=process.env){
 validateSaraPayoffContextRelease(env);
 const owner=new URL(env.DATABASE_URL),cfg=loginConfig(env,prefix,rolePlans[0][1],owner,new Date());
 if(cfg.pin!==officialCaPin||!owner.hostname.endsWith('.railway.internal'))throw fail('routing_ca');
 const db=new pg.Client(connection(owner,cfg.ca));
 try{
  try{await db.connect();await roleVerified(db,decodeURIComponent(owner.username))}
  catch(error){throw fail('routing_connection',state(error))}
  await withRoutingLockRetry(db,async run=>{
   await run('owner_lock',async()=>{
    const check=await db.query("SELECT 1 FROM movil_collections_live.control WHERE scope_ref=$1 AND mode='live' AND conflict_at IS NULL FOR UPDATE NOWAIT",[env[prefix+'SCOPE_REF']]);
    if(check.rowCount!==1)throw fail('routing_owner');
   });
   await run('sara_payoff_context',async()=>{
    await db.query("SET LOCAL statement_timeout='5000ms'");
    await db.query('SET LOCAL jit=off');
    const retry=await import('./voice-owner-retry.mjs');
    const economic=await import('./sara-economic-model.mjs');
    const birthyear=await import('./sara-birthyear-auth.mjs');
    await verifyVoiceOwnerRetryBoundary(db);
    await retry.verifyRetrySchema(db);
    await economic.verifySaraDaptaModel(db,{access:'active'});
    await birthyear.verifySaraBirthyearAuth(db,{access:'active'});
    const {installSaraPayoffContext}=await import('./sara-payoff-context.mjs');
    await installSaraPayoffContext(db);
    await birthyear.verifySaraBirthyearAuth(db,{access:'active'});
    await economic.verifySaraDaptaModel(db,{access:'active'});
    await retry.verifyRetrySchema(db);
    await verifyVoiceOwnerRetryBoundary(db);
   });
  });
  console.log('sara payoff context verified');
 }finally{await db.end()}
}

export function validateSaraDaptaContextRelease(env){
 const pin=env.FINSER_SARA_DAPTA_CONTEXT_RELEASE_COMMIT;
 if(!/^[a-f0-9]{40}$/.test(pin??'')||pin!==env.RAILWAY_GIT_COMMIT_SHA||
    !['true','false'].includes(env.FINSER_MOVIL_SARA_DAPTA_CONTEXT_ENABLED)||env.FINSER_SARA_PAYOFF_CONTEXT_RELEASE_COMMIT)throw fail('sara_dapta_context_release');
 validateSaraPayoffContextRelease({...env,FINSER_SARA_DAPTA_CONTEXT_RELEASE_COMMIT:'',FINSER_SARA_PAYOFF_CONTEXT_RELEASE_COMMIT:pin});
}

/** Install and verify the bounded context adapter without changing financial authorization. */
export async function upgradeSaraDaptaContext(env=process.env){
 validateSaraDaptaContextRelease(env);
 const activate=env.FINSER_MOVIL_SARA_DAPTA_CONTEXT_ENABLED==='true';
 if(activate){
  const raw=env.FINSER_MOVIL_SARA_DAPTA_FLOW_URL??'',cap=Number(env.FINSER_MOVIL_SARA_DAPTA_DAILY_CREDITS);
  if(!raw||raw!==raw.trim()||raw.length>2048||!Number.isSafeInteger(cap)||cap<10||cap>10000)throw fail('sara_context_configuration');
  const {verifyDaptaContextProvider}=await import('./dapta-provider-probe.mjs');
  const proof=await verifyDaptaContextProvider({env});
  console.log('Dapta contextual synthetic provider verified',proof);
 }
 const owner=new URL(env.DATABASE_URL),cfg=loginConfig(env,prefix,rolePlans[0][1],owner,new Date());
 if(cfg.pin!==officialCaPin||!owner.hostname.endsWith('.railway.internal'))throw fail('routing_ca');
 const db=new pg.Client(connection(owner,cfg.ca));
 try{
  try{await db.connect();await roleVerified(db,decodeURIComponent(owner.username))}
  catch(error){throw fail('routing_connection',state(error))}
  const checkContext=async stage=>{
   const {readSaraDaptaContextHealth}=await import('./sara-dapta-context-health.mjs');
   try{
    await db.query('BEGIN READ ONLY');
    await db.query("SET LOCAL statement_timeout='5000ms'");
    await db.query('SET LOCAL jit=off');
    const installed=await db.query("SELECT to_regprocedure('movil_collections_model.context_messages(text,text,text,uuid)') IS NOT NULL AS available");
    if(installed.rows[0]?.available){
     const summary=await readSaraDaptaContextHealth(db);
     console.log('Sara contextual counters',stage,JSON.stringify(summary));
    }
    await db.query('COMMIT');
   }catch(error){await db.query('ROLLBACK');throw fail('sara_context_read',state(error))}
  };
  if(activate)await checkContext('before');
  await withRoutingLockRetry(db,async run=>{
   await run('owner_lock',async()=>{
    const check=await db.query("SELECT 1 FROM movil_collections_live.control WHERE scope_ref=$1 AND mode='live' AND conflict_at IS NULL FOR UPDATE NOWAIT",[env[prefix+'SCOPE_REF']]);
    if(check.rowCount!==1)throw fail('routing_owner');
   });
   await run('sara_dapta_context',async()=>{
    await db.query("SET LOCAL statement_timeout='5000ms'");
    await db.query('SET LOCAL jit=off');
    const retry=await import('./voice-owner-retry.mjs');
    const economic=await import('./sara-economic-model.mjs');
    const birthyear=await import('./sara-birthyear-auth.mjs');
    const payoff=await import('./sara-payoff-context.mjs');
    const context=await import('./sara-dapta-context.mjs');
    await context.upgradeSaraContextVocabulary(db);
    await payoff.upgradeSaraPayoffContextBindings(db);
    await context.upgradeSaraContextBindings(db);
    await context.upgradeSaraContextIntentEvidence(db);
    if(activate){
     await (await import('./sara-payment-link-context.mjs')).upgradeSaraNativeConversation(db);
    }
    await verifyVoiceOwnerRetryBoundary(db);
    await retry.verifyRetrySchema(db);
    await economic.verifySaraDaptaModel(db,{access:'active'});
    await birthyear.verifySaraBirthyearAuth(db,{access:'active'});
    await payoff.verifySaraPayoffContext(db);
    await context.installSaraDaptaContext(db);
    if(activate)await context.grantSaraDaptaContextRuntime(db);
    if(activate){
     const payment=await import('./sara-payment-intent-recovery.mjs');
     await payment.installSaraDirectPaymentPhrases(db);
     await payment.verifySaraPaymentIntentRecovery(db);
     const replies=await db.query("SELECT count(*)::int AS matches FROM unnest($1::text[]) v CROSS JOIN LATERAL movil_collections_live.policy(v,NULL) r WHERE r.action_kind='payment-help' AND r.reply_text=$2",[['para un pago','realizar un pago'],context.saraContextGuidance['payment-methods']]);
     if(replies.rows[0]?.matches!==2)throw fail('sara_payment_phrases');
    }
    await context.verifySaraDaptaContext(db,{access:activate?'active':'dormant'});
    await payoff.verifySaraPayoffContext(db);
    await birthyear.verifySaraBirthyearAuth(db,{access:'active'});
    await economic.verifySaraDaptaModel(db,{access:'active'});
    await retry.verifyRetrySchema(db);
    await verifyVoiceOwnerRetryBoundary(db);
   });
  });
  if(activate)await checkContext('after');
  console.log('sara dapta context schema verified',{active:activate});
 }finally{await db.end()}
}

export function validateSaraDaptaDialogueRelease(env){
 const pin=env.FINSER_SARA_DAPTA_DIALOGUE_RELEASE_COMMIT;
 if(!/^[a-f0-9]{40}$/.test(pin??'')||pin!==env.RAILWAY_GIT_COMMIT_SHA||
    !['true','false'].includes(env.FINSER_MOVIL_SARA_DAPTA_DIALOGUE_ENABLED)||
    env.FINSER_MOVIL_SARA_DAPTA_CONTEXT_ENABLED!=='true'||env.FINSER_SARA_DAPTA_CONTEXT_RELEASE_COMMIT||
    Object.keys(env).some(name=>name!=='FINSER_SARA_DAPTA_DIALOGUE_RELEASE_COMMIT'&&name.endsWith('_COMMIT')&&env[name]===pin))
   throw fail('sara_dapta_dialogue_release');
 validateSaraDaptaContextRelease({...env,FINSER_SARA_DAPTA_DIALOGUE_RELEASE_COMMIT:'',FINSER_SARA_DAPTA_CONTEXT_RELEASE_COMMIT:pin});
}

/** Install presentation storage with no new runtime grants, then activate only after
 * the compatible application is live and the model's actual wire contract is verified. */
export async function upgradeSaraDaptaDialogue(env=process.env){
 validateSaraDaptaDialogueRelease(env);
 const active=env.FINSER_MOVIL_SARA_DAPTA_DIALOGUE_ENABLED==='true';
 if(active){
  const {verifyDaptaContextProvider,verifyDaptaDialogueProvider}=await import('./dapta-provider-probe.mjs');
  console.log('Dapta dialogue legacy synthetic provider verified',await verifyDaptaContextProvider({env}));
  console.log('Dapta dialogue v2 synthetic provider verified',await verifyDaptaDialogueProvider({env}));
 }
 const owner=new URL(env.DATABASE_URL),cfg=loginConfig(env,prefix,rolePlans[0][1],owner,new Date());
 if(cfg.pin!==officialCaPin||!owner.hostname.endsWith('.railway.internal'))throw fail('routing_ca');
 const db=new pg.Client(connection(owner,cfg.ca));
 const dialogue=await import('./sara-dapta-dialogue.mjs');
 try{
  try{await db.connect();await roleVerified(db,decodeURIComponent(owner.username))}
  catch(error){throw fail('routing_connection',state(error))}
  await withRoutingLockRetry(db,async run=>{
   await run('owner_lock',async()=>{
    const check=await db.query("SELECT 1 FROM movil_collections_live.control WHERE scope_ref=$1 AND mode='live' AND conflict_at IS NULL FOR UPDATE NOWAIT",[env[prefix+'SCOPE_REF']]);
    if(check.rowCount!==1)throw fail('routing_owner');
   });
   await run('sara_dapta_dialogue',async()=>{
    await db.query("SET LOCAL statement_timeout='5000ms'");await db.query('SET LOCAL jit=off');
    await verifyVoiceOwnerRetryBoundary(db);
    await (await import('./sara-dapta-context.mjs')).verifySaraDaptaContext(db,{access:'active'});
    if(active){
     await dialogue.verifySaraDaptaDialogue(db,{access:'either'});
     await dialogue.grantSaraDaptaDialogueRuntime(db);
    }else await dialogue.installSaraDaptaDialogue(db);
    await dialogue.verifySaraDaptaDialogue(db,{access:active?'active':'dormant'});
    await verifyVoiceOwnerRetryBoundary(db);
   });
  });
  console.log('sara dapta dialogue schema verified',{active});
 }finally{await db.end()}
}

function voiceRelease(env,active){
 const sha=env.FINSER_MOVIL_COLLECTIONS_VOICE_RELEASE_COMMIT;
 const recipient=env.FINSER_MOVIL_AUDIO_TEST_RECIPIENT,expiresAt=env.FINSER_MOVIL_AUDIO_TEST_EXPIRES_AT;
 const keys=[env.FINSER_MOVIL_AUDIO_HMAC_KEY_HEX,env.FINSER_MOVIL_AUDIO_JOB_REFERENCE_KEY_HEX,env[prefix+'REFERENCE_KEY_HEX']];
 if(!/^[a-f0-9]{40}$/.test(sha??'')||sha!==env.RAILWAY_GIT_COMMIT_SHA||env.FINSER_MOVIL_COLLECTIONS_VOICE_ENABLED!==(active?'true':'false')||
    env.FINSER_MOVIL_SARA_MODEL_ENABLED!=='false'||!/^573[0-9]{9}$/.test(recipient??'')||!utc(expiresAt)||Date.parse(expiresAt)<=Date.now()||Date.parse(expiresAt)-Date.now()>86400000||
    keys.some(key=>!/^[a-f0-9]{64}$/.test(key??'')||/^0+$/.test(key))||new Set(keys).size!==keys.length||env.FINSER_MOVIL_AUDIO_ENDPOINT!=='http://movil-ai-audio.railway.internal:8080/v1/transcribe'||
    env[prefix+'ENABLED']!=='true'||env[prefix+'RESIDENT_ENABLED']!=='true'||env[prefix+'DISPATCHER']!=='finser-resident'||
    env.WHATSAPP_ATTENTION_SEND_ENABLED!=='true'||env.WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED!=='true'||
    env.WHATSAPP_ATTENTION_PHONE_NUMBER_ID!=='1162059967000416'||env.WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID!=='2148284059050848')throw fail('voice_release');
 const owner=new URL(env.DATABASE_URL),cfg=loginConfig(env,prefix,rolePlans[0][1],owner,new Date());
 if(cfg.pin!==officialCaPin||!owner.hostname.endsWith('.railway.internal'))throw fail('voice_ca');
 return {owner,cfg,recipient,expiresAt,scopeRef:env[prefix+'SCOPE_REF']};
}

// The incumbent 2b1 worker must retain its original exact permissions.
export async function verifyVoiceResidentBoundary(db,audioGranted,daptaGranted=false){
 if(typeof daptaGranted!=='boolean')throw fail('voice_resident_boundary');
 const signature='movil_collections_live.advance_birth_challenge(text,text,text,uuid)';
 const birthyear=(await db.query(`SELECT to_regprocedure($1::text) IS NOT NULL AS present,
  CASE WHEN to_regprocedure($1::text) IS NOT NULL THEN has_function_privilege($2::text,to_regprocedure($1::text),'EXECUTE') ELSE false END AS active`,[signature,rolePlans[0][1]])).rows[0];
 if(birthyear?.present)await (await import('./sara-birthyear-auth.mjs')).verifySaraBirthyearAuth(db,{access:birthyear.active?'active':'dormant'});
 const contextSignatures=['movil_collections_live.sara_dapta_context_admit(text,text,text,uuid,int,bigint)',
  'movil_collections_live.sara_dapta_context_settle(text,text,text,uuid,text,text)'];
 const context=(await db.query(`SELECT count(*) FILTER(WHERE oid IS NOT NULL)::int AS present,
  count(*) FILTER(WHERE oid IS NOT NULL AND has_function_privilege($2::text,oid,'EXECUTE'))::int AS granted
  FROM (SELECT to_regprocedure(signature) AS oid FROM unnest($1::text[]) signature) p`,[contextSignatures,rolePlans[0][1]])).rows[0];
 if(context?.present!==0){
  if(context?.present!==2||![0,2].includes(context.granted))throw fail('voice_resident_context_boundary');
  await (await import('./sara-dapta-context.mjs')).verifySaraDaptaContext(db,{access:context.granted===2?'active':'dormant'});
 }
 const dialogueSignatures=['movil_collections_live.sara_dapta_dialogue_admit(text,text,text,uuid,int,bigint)',
  'movil_collections_live.sara_dapta_dialogue_settle(text,text,text,uuid,text,text,text)',
  'movil_collections_live.sara_dapta_dialogue_presentation(text,text,text,uuid,uuid)'];
 const dialogue=(await db.query(`SELECT count(*) FILTER(WHERE oid IS NOT NULL)::int AS present,
  count(*) FILTER(WHERE oid IS NOT NULL AND has_function_privilege($2::text,oid,'EXECUTE'))::int AS granted
  FROM (SELECT to_regprocedure(signature) AS oid FROM unnest($1::text[]) signature) p`,[dialogueSignatures,rolePlans[0][1]])).rows[0];
 if(dialogue?.present!==0){
  if(dialogue?.present!==3||![0,3].includes(dialogue.granted))throw fail('voice_resident_dialogue_boundary');
  await (await import('./sara-dapta-dialogue.mjs')).verifySaraDaptaDialogue(db,{access:dialogue.granted===3?'active':'dormant'});
 }
 const expected=[...rolePlans[0][2],...(daptaGranted?['sara_dapta_admit','sara_dapta_settle']:[])],audio=['discover','claim','check_claim','complete','fail'];
 const row=(await db.query(`SELECT
  (SELECT NOT(rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit) FROM pg_roles WHERE rolname=$1) AS restricted,
  NOT EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE p.prosecdef AND n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname<>'information_schema'
   AND has_schema_privilege($1,n.oid,'USAGE') AND has_function_privilege($1,p.oid,'EXECUTE')
   AND NOT ((n.nspname='movil_collections_live' AND p.proname=ANY($2::text[])) OR ($3::boolean AND n.nspname='movil_audio' AND p.proname=ANY($4::text[])) OR ($5::boolean AND p.oid=to_regprocedure($6)) OR ($7::boolean AND p.oid IN (to_regprocedure($8),to_regprocedure($9))) OR ($10::boolean AND p.oid IN (SELECT to_regprocedure(x) FROM unnest($11::text[]) x)))) AS no_other_definers,
  NOT EXISTS(SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname=$1) AS no_memberships,
  NOT EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname<>'information_schema' AND c.relkind IN ('r','p','v','m','f')
   AND (has_table_privilege($1,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege($1,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) AS no_tables,
  NOT EXISTS(SELECT FROM pg_namespace n WHERE n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND has_schema_privilege($1,n.oid,'CREATE')) AS no_create`,[rolePlans[0][1],expected,audioGranted,audio,birthyear?.active===true,signature,context?.granted===2,...contextSignatures,dialogue?.granted===3,dialogueSignatures])).rows[0];
 if(!row||Object.values(row).some(value=>value!==true))throw fail('voice_resident_boundary');
}

/** One owner-controlled installation; no consent, message or enabled runtime is seeded. */
export async function upgradeVoiceCollections(env=process.env,{installModel}={}){
 const {owner,cfg,recipient,expiresAt,scopeRef}=voiceRelease(env,false);
 const db=new pg.Client(connection(owner,cfg.ca));
 try{
  await db.connect();await roleVerified(db,decodeURIComponent(owner.username));
  await withRoutingLockRetry(db,async run=>{
   await run('voice_owner',async()=>{
    const result=await db.query("SELECT 1 FROM movil_collections_live.control WHERE scope_ref=$1 AND mode='live' AND conflict_at IS NULL FOR UPDATE NOWAIT",[scopeRef]);
    if(result.rowCount!==1)throw fail('voice_owner');
   });
   await run('voice_install',async()=>{
    await db.query("SET LOCAL statement_timeout='5000ms'");await db.query("SET LOCAL jit=off");
    await verifyVoiceResidentBoundary(db,false);
    const {installSaraPaymentIntentRecovery}=await import('./sara-payment-intent-recovery.mjs');
    await installSaraPaymentIntentRecovery(db);
    const {installSaraDocumentContext}=await import('./sara-document-context.mjs');
    await installSaraDocumentContext(db);
    const {installVoiceCollections}=await import('./voice-collections-install.mjs');
    await installVoiceCollections(db,{scopeRef,recipient,expiresAt});
    if(installModel)await installModel(db);
    await verifyVoiceResidentBoundary(db,false);
   });
  });
  console.log('voice owner-test schema verified, runtime disabled');
 }finally{await db.end()}
}

// Later audio releases retain the exact conversational provider manifest.
// The old boundary is still checked when Dapta is absent or dormant.
async function verifyInstalledConversationProvider(db){
 const economic=await import('./sara-economic-model.mjs');
 const access=await economic.saraDaptaModelAccess(db);
 if(access!==null)await (await import('./sara-commercial-routing.mjs')).verifySofiaDaptaContinuity(db);
 return access==='active';
}

async function verifyVoiceActivationState(db,{recipient,expiresAt,scopeRef},lock=false){
 const logging=(await db.query(`SELECT current_setting('log_parameter_max_length')='0' OR
   (current_setting('log_statement')='none' AND current_setting('log_min_duration_statement')='-1'
     AND current_setting('log_min_duration_sample')='-1' AND current_setting('log_transaction_sample_rate')='0') AS safe`)).rows[0];
 if(logging?.safe!==true)throw fail('voice_transcript_logging');
 const result=await db.query(`SELECT g.recipient_key,g.expires_at,g.approved,
    NOT EXISTS(SELECT FROM movil_audio.job) AS no_jobs,NOT EXISTS(SELECT FROM movil_audio.consent) AS no_consents
    FROM movil_audio.gate g JOIN movil_collections_live.control c ON c.scope_ref=g.scope_ref AND c.owner_revision=g.owner_revision AND c.proof_digest=g.proof_digest
    WHERE g.scope_ref=$1 AND c.mode='live' AND c.conflict_at IS NULL AND g.expires_at>clock_timestamp()${lock?' FOR UPDATE OF g,c NOWAIT':''}`,[scopeRef]);
 const row=result.rows[0];
 if(result.rows.length!==1||row.recipient_key!==recipient||new Date(row.expires_at).toISOString()!==expiresAt||['approved','no_jobs','no_consents'].some(key=>row[key]!==true))throw fail('voice_activation_state');
 if(lock){
  // A fresh statement snapshot after acquiring the gate/owner locks also
  // excludes a claimant that committed just before the lock was obtained.
  const empty=(await db.query('SELECT NOT EXISTS(SELECT FROM movil_audio.job) AND NOT EXISTS(SELECT FROM movil_audio.consent) AS empty')).rows[0];
  if(empty?.empty!==true)throw fail('voice_activation_state');
 }
 const voice=await import('./voice-collections-install.mjs');
 await voice.verifyVoiceCollections(db,{access:'either'});
 const access=await voice.verifyVoiceWorkerAccess(db);
 await verifyVoiceResidentBoundary(db,access==='active',await verifyInstalledConversationProvider(db));
 await (await import('./sara-payment-intent-recovery.mjs')).verifySaraPaymentIntentRecovery(db);
 await (await import('./sara-document-context.mjs')).verifySaraDocumentContext(db);
 return access;
}

/** Same revision configuration activation: current owner, role, pin and schema proof only. */
export async function verifyVoiceCollectionsActivation(env=process.env){
 const {owner,cfg,recipient,expiresAt,scopeRef}=voiceRelease(env,true);
 const db=new pg.Client(connection(owner,cfg.ca));
 const runtime=new pg.Client(connection(cfg.url,cfg.ca));
 try{
  await db.connect();await roleVerified(db,decodeURIComponent(owner.username));
  await db.query('BEGIN READ ONLY');
  await verifyVoiceActivationState(db,{recipient,expiresAt,scopeRef});
  await db.query('COMMIT');
  await runtime.connect();await roleVerified(runtime,rolePlans[0][1]);
  console.log('voice owner-test activation verified, no customer operations');
 }finally{await runtime.end().catch(()=>undefined);await db.end()}
}

/** The proof-first predeploy calls this only after the new dormant app has
 * been installed and verified. No schema, role, consent or message is added. */
export async function activateVoiceCollectionsAccessInTransaction(db,approval){
 const access=await verifyVoiceActivationState(db,approval,true);
 const voice=await import('./voice-collections-install.mjs');
 if(access==='active')await voice.repairVoiceOwnerResume(db);
 await voice.grantVoiceCollectionsAccess(db);
 await voice.verifyVoiceCollections(db,{access:'active'});
 await verifyVoiceResidentBoundary(db,true,await verifyInstalledConversationProvider(db));
}

export async function activateVoiceCollectionsPermissions(env=process.env){
 const {owner,cfg,recipient,expiresAt,scopeRef}=voiceRelease(env,true);
 const db=new pg.Client(connection(owner,cfg.ca));
 try{
  await db.connect();await roleVerified(db,decodeURIComponent(owner.username));
  await withRoutingLockRetry(db,async run=>{
   await run('voice_activation_permissions',async()=>{
    await db.query("SET LOCAL statement_timeout='5000ms'");await db.query("SET LOCAL jit=off");
    await activateVoiceCollectionsAccessInTransaction(db,{recipient,expiresAt,scopeRef});
   });
  });
  console.log('voice worker permissions verified; five restricted voice functions, conversational permissions unchanged');
 }finally{await db.end()}
}

/** Distinct exact release: first install without a prospective authority. */
export function normalizeVoiceRetryRelease(env=process.env){
 const commit=env.FINSER_MOVIL_COLLECTIONS_VOICE_RETRY_COMMIT;
 if(env.FINSER_MOVIL_COLLECTIONS_VOICE_RELEASE_COMMIT||!/^[a-f0-9]{40}$/.test(commit??'')||commit!==env.RAILWAY_GIT_COMMIT_SHA)
  throw fail('voice_retry_release');
 const normalized={...env,FINSER_MOVIL_COLLECTIONS_VOICE_RELEASE_COMMIT:commit};
 delete normalized.FINSER_MOVIL_COLLECTIONS_VOICE_RETRY_COMMIT;
 return normalized;
}

export async function verifyVoiceOwnerRetryBoundary(db){
 const logging=(await db.query(`SELECT current_setting('log_parameter_max_length')='0' OR
   (current_setting('log_statement')='none' AND current_setting('log_min_duration_statement')='-1'
     AND current_setting('log_min_duration_sample')='-1' AND current_setting('log_transaction_sample_rate')='0') AS safe`)).rows[0];
 if(logging?.safe!==true)throw fail('voice_transcript_logging');
 await (await import('./voice-collections-install.mjs')).verifyVoiceCollections(db,{access:'active'});
 await verifyVoiceResidentBoundary(db,true,await verifyInstalledConversationProvider(db));
 await (await import('./sara-payment-intent-recovery.mjs')).verifySaraPaymentIntentRecovery(db);
 await (await import('./sara-document-context.mjs')).verifySaraDocumentContext(db);
}

export async function verifyVoiceOwnerRetryRelease(env=process.env){
 const {owner,cfg,recipient,expiresAt,scopeRef}=voiceRelease(normalizeVoiceRetryRelease(env),true);
 const retry=await import('./voice-owner-retry.mjs');
 const config=retry.ownerRetryConfig(env,{recipient,expiresAt,scopeRef});
 const db=new pg.Client(connection(owner,cfg.ca));
 const runtime=new pg.Client(connection(cfg.url,cfg.ca));
 try{
  await db.connect();await roleVerified(db,decodeURIComponent(owner.username));
  await db.query('BEGIN READ ONLY');
  await verifyVoiceOwnerRetryBoundary(db);
  const row=config.phase==='install'?await retry.verifyRetryInstallationState(db,config):await retry.verifyOwnerRetrySource(db,config);
  if(config.phase==='activate')await retry.verifyRetryDormant(db);
  await db.query('COMMIT');
  await runtime.connect();await roleVerified(runtime,rolePlans[0][1]);
  console.log('voice owner retry preflight verified',{phase:config.phase,priorJobs:row.jobs});
 }finally{await runtime.end().catch(()=>undefined);await db.end()}
}

export async function applyVoiceOwnerRetryRelease(env=process.env){
 const {owner,cfg,recipient,expiresAt,scopeRef}=voiceRelease(normalizeVoiceRetryRelease(env),true);
 const retry=await import('./voice-owner-retry.mjs');
 const config=retry.ownerRetryConfig(env,{recipient,expiresAt,scopeRef});
 const db=new pg.Client(connection(owner,cfg.ca));
 let result;
 try{
  await db.connect();await roleVerified(db,decodeURIComponent(owner.username));
  await withRoutingLockRetry(db,async run=>{
   await run('voice_owner_retry',async()=>{
    await db.query("SET LOCAL statement_timeout='5000ms'");await db.query("SET LOCAL jit=off");
    await verifyVoiceOwnerRetryBoundary(db);
    result=config.phase==='install'?await retry.installOwnerRetrySchema(db,config):await retry.activateOwnerRetry(db,config);
    await verifyVoiceOwnerRetryBoundary(db);
   });
  });
 }finally{await db.end()}
 console.log('voice owner retry exact phase committed',{phase:config.phase,priorJobs:result?.priorJobs,attemptSlot:result?.attemptSlot});
}

/** Install dormant storage first, then grant exactly two functions on the same
 * already-running code release. The incumbent worker must not see new grants
 * before its definer allowlist supports them. */
export function saraDaptaRelease(env=process.env){
 const pin=env.FINSER_MOVIL_SARA_DAPTA_RELEASE_COMMIT,phase=env.FINSER_MOVIL_SARA_DAPTA_RELEASE_PHASE;
 const competing=Object.keys(env).some(name=>name!=='FINSER_MOVIL_SARA_DAPTA_RELEASE_COMMIT'&&
  name.endsWith('_COMMIT')&&env[name]===pin);
 if(!/^[a-f0-9]{40}$/.test(pin??'')||pin!==env.RAILWAY_GIT_COMMIT_SHA||!['install','activate'].includes(phase)||
    competing||env.FINSER_MOVIL_SARA_MODEL_ENABLED!=='false'||
    env.FINSER_MOVIL_SARA_DAPTA_ENABLED!==(phase==='activate'?'true':'false')||
    env[prefix+'ENABLED']!=='true'||env[prefix+'RESIDENT_ENABLED']!=='true'||env[prefix+'DISPATCHER']!=='finser-resident'||
    env.WHATSAPP_ATTENTION_SEND_ENABLED!=='true'||env.WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED!=='true'||
    env.WHATSAPP_ATTENTION_PHONE_NUMBER_ID!=='1162059967000416'||env.WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID!=='2148284059050848'||
    !/^MCOL-S-[a-f0-9]{32}$/.test(env[prefix+'SCOPE_REF']??''))throw fail('dapta_release');
 if(phase==='activate'){
  let url;
  try{url=new URL(env.FINSER_MOVIL_SARA_DAPTA_FLOW_URL)}catch{throw fail('dapta_flow')};
  const daily=env.FINSER_MOVIL_SARA_DAPTA_DAILY_CREDITS,timeout=env.FINSER_MOVIL_SARA_DAPTA_TIMEOUT_MS??'6000';
  if(url.origin!=='https://api.dapta.ai'||url.username||url.password||url.hash||
   url.pathname!=='/api/7496b9a3ee788b2c/finser-pay-motor-conversacional-movil-ai-produccion'||!/^\?x-api-key=Il1GJ-[A-Za-z0-9-]{38}$/.test(url.search)||
   !/^\d+$/.test(daily??'')||Number(daily)<10||Number(daily)>10000||
   !/^\d+$/.test(timeout)||Number(timeout)<1||Number(timeout)>8000)throw fail('dapta_flow');
 }
 return phase;
}
export async function installSaraDaptaRelease(env=process.env){
 const phase=saraDaptaRelease(env),owner=new URL(env.DATABASE_URL),cfg=loginConfig(env,prefix,rolePlans[0][1],owner,new Date());
 if(cfg.pin!==officialCaPin||!owner.hostname.endsWith('.railway.internal'))throw fail('dapta_ca');
 if(phase==='activate'){
  const proof=await (await import('./dapta-provider-probe.mjs')).verifyDaptaProvider({env});
  if(proof?.verified!==true||JSON.stringify(proof.actors)!=='["sara","sofia"]'||!Number.isSafeInteger(proof.maxObservedMs)||
    proof.maxObservedMs<0||proof.maxObservedMs>8000)throw fail('dapta_provider_proof');
  console.log('Dapta synthetic provider verified',{actors:proof.actors,maxObservedMs:proof.maxObservedMs});
 }
 const db=new pg.Client(connection(owner,cfg.ca)),runtime=new pg.Client(connection(cfg.url,cfg.ca));
 const economic=await import('./sara-economic-model.mjs'),voice=await import('./voice-collections-install.mjs'),
  retry=await import('./voice-owner-retry.mjs'),commercial=await import('./sara-commercial-routing.mjs');
 try{
  await db.connect();await roleVerified(db,decodeURIComponent(owner.username));
  await runtime.connect();await roleVerified(runtime,rolePlans[0][1]);
  await withRoutingLockRetry(db,async run=>{
   await run('dapta_owner',async()=>{
    await db.query("SET LOCAL statement_timeout='5000ms'");
    await db.query("SET LOCAL jit=off");
    if((await db.query("SELECT 1 FROM movil_collections_live.control WHERE scope_ref=$1 AND mode='live' AND conflict_at IS NULL FOR UPDATE NOWAIT",[env[prefix+'SCOPE_REF']])).rowCount!==1)
     throw fail('dapta_owner');
   });
   await run('dapta_install',async()=>{
    await voice.verifyVoiceCollections(db,{access:'active'});
    await retry.verifyRetrySchema(db);
    await (await import('./sara-payment-intent-recovery.mjs')).verifySaraPaymentIntentRecovery(db);
    await (await import('./sara-document-context.mjs')).verifySaraDocumentContext(db);
    const access=await economic.saraDaptaModelAccess(db);
    await verifyVoiceResidentBoundary(db,true,access==='active');
    if(phase==='install'){
     if(access==='active')throw fail('dapta_already_active');
     await economic.installSaraDaptaModel(db);
     await commercial.installSofiaDaptaContinuity(db);
     await economic.verifySaraDaptaModel(db,{access:'dormant'});
    }else{
     if(access===null)throw fail('dapta_schema_required');
     await commercial.verifySofiaDaptaContinuity(db);
     await economic.grantSaraDaptaModelRuntime(db);
     await economic.verifySaraDaptaModel(db,{access:'active'});
    }
    await retry.verifyRetrySchema(db);
    await verifyVoiceResidentBoundary(db,true,phase==='activate');
   });
  });
  console.log('Dapta public conversation schema and permissions verified',{phase});
 }finally{await runtime.end().catch(()=>undefined);await db.end()}
}

async function upgradeSupport(db,candidate,base){
 const identity=(await readFile(new URL('../setup-movil-collections-identity-read.sql',import.meta.url),'utf8')).replaceAll('\r\n','\n')
 function extract(name,src=base){
  const index=src.indexOf('CREATE OR REPLACE FUNCTION '+name+'(')
  if(index<0)throw fail('support_source')
  return src.slice(index,src.indexOf('$$;',index)+3)
 }
 async function install(old,next){
  const [,schema,name]=old.match(/FUNCTION ([a-z_]+)\.([a-z_]+)\(/)
  const current=await db.query('SELECT prosrc FROM pg_proc WHERE pronamespace=$1::regnamespace AND proname=$2',[schema,name])
  if(current.rows.length!==1||current.rows[0].prosrc.replaceAll('\r\n','\n')!==old.split('$$')[1]||old===next)throw fail('support_drift')
  await db.query(next)
 }
 const intent=extract('movil_collections_live.support_intent')
 await install(intent,intent.replace("SELECT CASE WHEN message~",()=>`SELECT CASE WHEN message~'^(cuantas cuotas (me )?(faltan|quedan|quedan por pagar|faltan por pagar|debo|tengo pendientes)|cuanto me falta por pagar|que saldo tengo|cuando pago mi cuota|cuando vence mi cuota)$' THEN 'balance'
 WHEN message~`))
 const policy=extract('movil_collections_live.policy')
 await install(policy,policy.replaceAll("'link de pago')","'link de pago','como puedo pagar mi cuota','como pago mi cuota','donde puedo pagar mi cuota','como puedo pagar','como puedo pagar mi credito','como pagar mi cuota','por donde puedo pagar','donde pago mi cuota','quiero pagar mi cuota')"))
 // Reuse only one unambiguous, recent CC supplied to a prior verified
 // service turn. Never infer an identity from names, notes or an alias.
 const recent=`SELECT min(trim(d.text)) AS document
   FROM public."AttentionMessage" d
   JOIN movil_collections_live.turn prev ON prev.inbound_id=d.id AND prev.scope_ref=s
   JOIN public."AttentionMetaOutbox" sent ON sent.id=prev.outbox_id
   WHERE d."conversationId"=m."conversationId" AND d.direction='inbound'
     AND d."metaPhoneNumberId"=m."metaPhoneNumberId" AND d."sentAt"<m."sentAt"
     AND d."sentAt">=m."sentAt"-interval '24 hours' AND trim(d.text)~'^[0-9]{5,15}$'
     AND prev.action_kind IN ('balance','document') AND prev.source_digest IS NOT NULL
     AND sent.status IN ('delivered','read')
     AND NOT EXISTS(SELECT FROM public."AttentionMessage" other WHERE other."conversationId"=m."conversationId"
       AND other.direction='inbound' AND other."sentAt" BETWEEN d."sentAt" AND m."sentAt"
       AND trim(other.text)~'^[0-9]{5,15}$' AND trim(other.text)<>trim(d.text))
   HAVING count(DISTINCT trim(d.text))=1`
 const use="policy.action_kind='request-document' AND saved.document IS NOT NULL"
 const revised=candidate.replace('b."contactId",m."metaWamid",policy.action_kind,',()=>`b."contactId",m."metaWamid",CASE WHEN ${use} THEN 'balance' ELSE policy.action_kind END,`)
 .replace(' policy\n WHERE m.',()=>` policy
 LEFT JOIN LATERAL (${recent}) saved ON policy.action_kind='request-document'
 WHERE m.`)
 .replace("AND c.mode IN ('unknown','ai','human')",`AND (c.mode IN ('unknown','ai','human') OR
  (c.mode='human_requested' AND policy.action_kind IN ('payment-help','request-document','balance','greeting')
   AND EXISTS(SELECT FROM movil_collections_live.turn ht JOIN public."AttentionMetaOutbox" ho ON ho.id=ht.outbox_id
    JOIN public."AttentionMessage" hi ON hi.id=ht.inbound_id
    WHERE ht.conversation_id=c.id AND ht.scope_ref=s AND ht.action_kind='handoff'
    AND ho.status IN ('accepted','sent','delivered','read') AND ho."sendStartedAt"<m."sentAt"
    AND lower(trim(hi.text)) IN ('cuántas cuotas me faltan','cuantas cuotas me faltan','¿cómo puedo pagar mi cuota?')
    AND NOT EXISTS(SELECT FROM public."AttentionMessage" nxt WHERE nxt."conversationId"=c.id AND nxt.direction='outbound' AND nxt."sentAt">ho."sendStartedAt" AND nxt.author IS DISTINCT FROM 'Sara · MOVIL AI')
    AND NOT EXISTS(SELECT FROM public."AttentionAudit" h WHERE h."conversationId"=c.id AND h."createdAt">=hi."sentAt" AND h.action IN ('CONVERSATION_CLAIM','CONVERSATION_TRANSFER','CONVERSATION_HUMAN_REQUEST')))))`)
 await install(candidate,revised)
 const bundle=extract('movil_collections_identity.read_bundle',identity)
 await install(bundle,bundle.replace('m.text AS supplied_document',()=>`CASE WHEN trim(m.text)~'^[0-9]{5,15}$' THEN m.text ELSE (${recent}) END AS supplied_document`)
 .replace('CROSS JOIN LATERAL (SELECT movil_collections_live.support_intent(earlier.text)', 'LEFT JOIN LATERAL (SELECT movil_collections_live.support_intent(earlier.text)')
 .replace('LIMIT 1) recent','LIMIT 1) recent ON true')
 .replace('recent.intent\n   FROM','coalesce(movil_collections_live.support_intent(m.text),recent.intent) AS intent\n   FROM')
 .replace("WHERE trim(m.text)~'^[0-9]{5,15}$' AND", ()=>"WHERE (trim(m.text)~'^[0-9]{5,15}$' OR movil_collections_live.support_intent(m.text) IS NOT NULL) AND")
 .replace('WHERE (SELECT count(*) FROM matching_phone)', 'WHERE t.supplied_document IS NOT NULL AND (SELECT count(*) FROM matching_phone)')
 .replace('AND recent.intent IS NOT NULL','AND coalesce(movil_collections_live.support_intent(m.text),recent.intent) IS NOT NULL'))
}

export async function installSaraProfile(db){
 const src=(await readFile(new URL('../setup-movil-collections-live.sql',import.meta.url),'utf8')).replaceAll('\r\n','\n')
 const i=src.indexOf('CREATE OR REPLACE FUNCTION movil_collections_live.support_intent(')
 const original=src.slice(i,src.indexOf('$$;',i)+3)
 const before=original.replace("SELECT CASE WHEN message~",()=>`SELECT CASE WHEN message~'^(cuantas cuotas (me )?(faltan|quedan|quedan por pagar|faltan por pagar|debo|tengo pendientes)|cuanto me falta por pagar|que saldo tengo|cuando pago mi cuota|cuando vence mi cuota)$' THEN 'balance'
 WHEN message~`)
 const guard=await db.query("SELECT prosrc FROM pg_proc WHERE pronamespace='movil_collections_live'::regnamespace AND proname='support_intent'")
 if(guard.rows.length!==1||guard.rows[0].prosrc!==before.split('$$')[1])throw fail('extension_drift')
 const installed=await db.query(`WITH role AS (
   INSERT INTO "Rol"(nombre,descripcion,"updatedAt") VALUES('SYSTEM_SARA_EXTENSION','Servicio sin inicio de sesión. Prórrogas verificadas de 1 o 2 días',now()) RETURNING id
 ), site AS (SELECT s.id FROM "Sede" s JOIN "Aliado" a ON a.id=s."aliadoId" WHERE s.activa AND a.activo AND upper(trim(a.codigo))='FINSERPAY' ORDER BY s.id LIMIT 1)
 INSERT INTO "Usuario"(nombre,usuario,"claveHash",activo,"rolId","sedeId","updatedAt")
 SELECT 'Sara · MOVIL AI','svc_sara_prorroga','!NO_LOGIN!',false,role.id,site.id,now() FROM role,site RETURNING activo`)
 if(installed.rows.length!==1||installed.rows[0].activo!==false)throw fail('service_principal')
 await db.query(before.replace('SELECT CASE WHEN message~',()=>`SELECT CASE WHEN message~'^(quiero |necesito |solicito |me puedes dar |puedo pedir |puedo solicitar )?(una |la )?prorroga( de [12] dias?)?$' OR native_label~'^confirmo prorroga [12] dias? por [0-9]+ el [0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN 'balance'
 WHEN message~`))
 console.log('sara-extension principal verified, interactive login disabled')
}

// Only public recovery copy. Neither disclosure nor a human queue transition.
export async function installRecovery(db){
 const base=(await readFile(new URL('../setup-movil-collections-live.sql',import.meta.url),'utf8')).replaceAll('\r\n','\n')
 for(const [name,guard,reply] of [
  ['reserve',"row.action_kind='balance' AND expected_kind='handoff'","expected_kind='clarification' AND expected_source_digest IS NULL AND expected_reply"],
  ['start_send',"current_row.action_kind='balance' AND t.action_kind='handoff'","t.action_kind='clarification' AND t.source_digest IS NULL AND o.text"]
 ]){
  const i=base.indexOf('CREATE OR REPLACE FUNCTION movil_collections_live.'+name+'(')
  const sql=base.slice(i,base.indexOf('$$;',i)+3)
  const prior=await db.query("SELECT prosrc FROM pg_proc WHERE pronamespace='movil_collections_live'::regnamespace AND proname=$1",[name])
  if(i<0||prior.rows.length!==1||prior.rows[0].prosrc.replaceAll('\r\n','\n')!==sql.split('$$')[1]||sql.split(guard).length!==3)throw fail('recovery_drift')
  const condition=guard.split(' AND ')[0]+" AND "+reply+"='Por seguridad, no pude verificar tu crédito en este chat. Revisa que estés escribiendo desde el número registrado y que la cédula esté correcta. También puedes consultar tus cuotas en https://finserpay.com/clientes.'"
  await db.query(sql.replaceAll(guard,()=>condition+' THEN NULL; ELSIF '+guard))
 }
}

export async function installThirdPartyHelp(db){
 const base=(await readFile(new URL('../setup-movil-collections-live.sql',import.meta.url),'utf8')).replaceAll('\r\n','\n')
 const i=base.indexOf('CREATE OR REPLACE FUNCTION movil_collections_live.policy(')
 const policy=base.slice(i,base.indexOf('$$;',i)+3)
 const expected=policy.replaceAll("'link de pago')","'link de pago','como puedo pagar mi cuota','como pago mi cuota','donde puedo pagar mi cuota','como puedo pagar','como puedo pagar mi credito','como pagar mi cuota','por donde puedo pagar','donde pago mi cuota','quiero pagar mi cuota')")
 const guard="message~'^(hola )?(como |donde )?(puedo |quiero |necesito |voy a )?(pagar|pago|abonar)(le)? (a |por )?(la |el |una |un )?((cuota|credito|deuda) (de |por )?)?(otra persona|un tercero|alguien mas|un familiar|mi (mama|papa|hermano|hermana|esposa|esposo|hijo|hija))( (con )?(la )?(cc|cedula) [0-9]{5,15})?$' OR message~'^(tengo el celular bloqueado|me bloquearon el celular|me bloquearon el telefono|estoy escribiendo desde otro whatsapp|escribo desde otro numero)( como (puedo pagar|pago)( mi cuota)?)?$'"
 const literal='WHEN movil_collections_live.support_intent(raw) IS NOT NULL THEN'
 for(const name of ['policy','reserve','start_send']){
  const result=await db.query("SELECT pg_get_functiondef(oid) AS ddl,prosrc FROM pg_proc WHERE pronamespace='movil_collections_live'::regnamespace AND proname=$1",[name])
  if(result.rows.length!==1)throw fail('payment_help_missing')
  const {ddl,prosrc}=result.rows[0]
  if(name==='policy'){
   if(prosrc.replaceAll('\r\n','\n')!==expected.split('$$')[1])throw fail('payment_help_policy')
   await db.query(expected.replace(literal+" 'request-document'", ()=>"WHEN "+guard+" THEN 'payment-help' "+literal+" 'request-document'").replace(literal+" 'Claro",()=>"WHEN "+guard+" THEN 'Puedes pagar en Efecty con el convenio 113950. Usa la cédula del titular como referencia. Si pagas por otra persona, confirma primero el valor con ella. No hace falta enviar la cédula por aquí.' "+literal+" 'Claro"))
  }else{
   const previous='Por seguridad, no pude verificar tu crédito en este chat. Revisa que estés escribiendo desde el número registrado y que la cédula esté correcta. También puedes consultar tus cuotas en https://finserpay.com/clientes.'
   if(prosrc.split(previous).length!==3)throw fail('payment_help_drift')
   await db.query(ddl.replaceAll(previous,'No pude verificar la titularidad desde este WhatsApp. Si quieres pagar, puedes hacerlo en Efecty con el convenio 113950 y la cédula del titular como referencia. Confirma el valor con el titular antes de pagar. Para consultar tus cuotas, entra en https://finserpay.com/clientes.'))
  }
 }
}

// Remember that a document was already supplied, never grant access from this signal.
export async function installSaraMenus(db){
 const read=async name=>{
  const {rows}=await db.query("SELECT pg_get_functiondef(oid) AS ddl FROM pg_proc WHERE pronamespace='movil_collections_live'::regnamespace AND proname=$1",[name])
  if(rows.length!==1)throw fail('menu_missing')
  return rows[0].ddl.replaceAll('\r\n','\n')
 }
 const policy=await read('policy')
 const before="WHEN native_label='ya realice el pago'"
 if(policy.split(before).length!==3||!policy.includes('Puedes pagar en Efecty con el convenio'))throw fail('menu_policy')
 const cases=[
   ["continuar","clarification",'Consulta tus cuotas en https://finserpay.com/clientes. Para una prórroga, escribe desde el WhatsApp registrado. Si solo quieres pagar, elige Pagar cuota.'],
   ["cambiar cedula","request-document","Escríbeme la cédula correcta, sin puntos ni espacios."],
   ["pagar cuota","payment-help","Puedes pagar en Efecty con el convenio 113950. Usa la cédula del titular como referencia. Si pagas por otra persona, confirma primero el valor con ella. No hace falta enviar la cédula por aquí."]
 ]
 let col=0
 await db.query(policy.replaceAll(before,()=>{col++;return cases.map(c=>"WHEN message='"+c[0]+"' THEN '"+c[col]+"' ").join('')+before}))
 const reset="AND trim(other.text)~'^[0-9]{5,15}$' AND trim(other.text)<>trim(d.text)"
 const cleared="AND ((trim(other.text)~'^[0-9]{5,15}$' AND trim(other.text)<>trim(d.text)) OR lower(trim(other.text)) IN ('cambiar cédula','cambiar cedula'))"
 const candidate=await read('candidate')
 const marker="ELSE policy.action_kind END,"
 const action="CASE WHEN policy.action_kind='greeting'"
 const join="FROM movil_collections_live.authorized(s,rev,proof) a"
 if(!candidate.includes(reset)||!candidate.includes(marker)||!candidate.includes(action)||!candidate.includes('saved.document')||!candidate.includes('CONVERSATION_CLAIM'))throw fail('menu_candidate')
 const reuse=`policy.action_kind='request-document' AND saved.document IS NULL AND movil_collections_live.support_intent(m.text) IS NOT NULL
 AND EXISTS(SELECT FROM public."AttentionMessage" d JOIN movil_collections_live.turn v ON v.inbound_id=d.id AND v.scope_ref=s
 JOIN public."AttentionMetaOutbox" o ON o.id=v.outbox_id
 WHERE d."conversationId"=m."conversationId" AND d.direction='inbound' AND d."metaPhoneNumberId"=m."metaPhoneNumberId"
 AND d."sentAt" BETWEEN m."sentAt"-interval '24 hours' AND m."sentAt" AND d.id<>m.id
 AND trim(d.text)~'^[0-9]{5,15}$' AND v.action_kind='clarification' AND o.status IN ('read','delivered')
 AND NOT EXISTS(SELECT FROM public."AttentionMessage" n WHERE n."conversationId"=m."conversationId" AND n.direction='inbound'
 AND n."sentAt" BETWEEN d."sentAt" AND m."sentAt" AND (trim(n.text)~'^[0-9]{5,15}$' AND trim(n.text)<>trim(d.text)
 OR lower(trim(n.text)) IN ('cambiar cédula','cambiar cedula'))))`
 await db.query(candidate.replace(reset,()=>cleared).replace(marker,()=>"WHEN "+reuse+" THEN 'clarification' "+marker)
   .replace(action,()=>"CASE WHEN "+reuse+" THEN 'Ya tengo la cédula que compartiste. Para revisar tu solicitud desde otro WhatsApp, elige cómo quieres seguir.' WHEN policy.action_kind='greeting'"))
}

// The live baseline already has receipts and the public recovery reply.
// Run the two dependent menu upgrades inside the caller's transaction.
export async function installSaraRelease(db){
  const {upgradeReceiptSources}=await import('../payment-applied-receipt-schema.mjs')
  await upgradeReceiptSources(db)
  await installThirdPartyHelp(db)
  await installSaraMenus(db)
}

export async function installSaraPaymentRefresh(db){
 const rows=(await db.query("SELECT pg_get_functiondef(oid) AS ddl FROM pg_proc WHERE pronamespace='movil_collections_live'::regnamespace AND proname='policy'")).rows
 if(rows.length===1 && rows[0].ddl.includes("WHEN trim(raw) IN ('?','¿','??')") && rows[0].ddl.includes('Te recomiendo pagar por Bre-B'))return
 if(rows.length!==1||!rows[0].ddl.includes("WHEN message='continuar'")||!rows[0].ddl.includes('Puedes pagar en Efecty'))throw fail('payment_refresh_base')
 const payment='¡Con gusto! Te recomiendo pagar por Bre-B: llave 902052909, FINSER PAY. También puedes pagar en Bancolombia ahorros 06800016173, Efecty convenio 113950 con la cédula del titular o en https://finserpay.com/clientes.'
 const question='¡Aquí estoy! Cuéntame, ¿qué necesitas revisar de tu crédito?'
 const previous="Puedes pagar en Efecty con el convenio 113950. Usa la cédula del titular como referencia. Si pagas por otra persona, confirma primero el valor con ella. No hace falta enviar la cédula por aquí."
 const other="Puedes consultar y pagar tu crédito desde la APP FINSER PAY en https://finserpay.com/clientes. Si tienes dudas, dime y te ayudo."
 let col=0
 const marker="WHEN native_label='ya realice el pago'"
 if(rows[0].ddl.split(marker).length!==3)throw fail('payment_refresh_marker')
 await db.query(rows[0].ddl.replaceAll(previous,payment).replaceAll(other,payment).replaceAll(marker,()=>{col++;return "WHEN trim(raw) IN ('?','¿','??') THEN '"+(col===1?'clarification':question)+"' "+marker}))
}

// Public payment guidance and extension limits do not depend on a credit lookup.
export async function installSaraFriendlyQueries(db){
 const {recovery:publicRecovery}=await import('./sara-public-info.mjs')
 const definition=async name=>(await db.query("SELECT pg_get_functiondef(oid) AS ddl FROM pg_proc WHERE pronamespace='movil_collections_live'::regnamespace AND proname=$1",[name])).rows[0]?.ddl
 const oldRecovery='No pude verificar la titularidad desde este WhatsApp. Si quieres pagar, puedes hacerlo en Efecty con el convenio 113950 y la cédula del titular como referencia. Confirma el valor con el titular antes de pagar. Para consultar tus cuotas, entra en https://finserpay.com/clientes.'
 const recovery='No pude verificar la titularidad desde este WhatsApp. Puedes pagar por Bre-B: llave 902052909, FINSER PAY; Bancolombia ahorros 06800016173 o Efecty convenio 113950 con la cédula del titular. Confirma el valor con el titular. Para consultar tu crédito, usa el número principal o solicita registrar este WhatsApp en FINSER PAY.'
 const limits='Puedo ayudarte con una prórroga de uno o dos días desde la fecha original de vencimiento, si tu crédito aplica. El máximo son dos días. ¿Quieres revisar esa opción?'
 const medium='¡Con gusto! Te recomiendo pagar por Bre-B: llave 902052909, FINSER PAY. También puedes pagar en Bancolombia ahorros 06800016173, Efecty convenio 113950 con la cédula del titular o en https://finserpay.com/clientes.'
 const intent=await definition('support_intent')
 const anchor="SELECT CASE WHEN movil_collections_live.wants_recent_receipts(raw)"
 const dates="WHEN message~'^(por favor )?(quiero saber |dime |cual es |cuales son |consultar |consulta )?(la |las |mi |mis )?(fecha(s)? de (mi )?pago|fecha(s)? de vencimiento|cuando (me toca pagar|debo pagar|vence( mi cuota)?|pago)|que dia(s)? (debo )?pago|que dias debo pagar)( por favor)?$' THEN 'balance'"
 if(!intent?.includes(dates)){
   if(intent?.split(anchor).length!==2)throw fail('friendly_intent')
   await db.query(intent.replace(anchor,()=>`SELECT CASE ${dates} WHEN movil_collections_live.wants_recent_receipts(raw)`))
 }
 const policy=await definition('policy')
 const marker="WHEN movil_collections_live.support_intent(raw) IS NOT NULL THEN"
 if(!policy?.includes(limits)){
   if(policy?.split(marker).length!==3)throw fail('friendly_policy')
   const more="message~'^(.* )?prorroga( .*|)$' AND message~'(^| )([3-9]|[1-9][0-9]+|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|quince|mas de dos|mas de 2) (dia(s)?)( |$)'"
   const options="message~'^(por favor )?(cuales son |cual es |dime |enviame |me das )?(los |las )?(medio(s)? de pago(s)?|opciones de pago|formas de pago|como (puedo |debo )?pagar( por bre b)?|quiero pagar por bre b|bre b)( por favor)?$'"
   let part=0
   const priorContinue='Consulta tus cuotas en https://finserpay.com/clientes. Para una prórroga, escribe desde el WhatsApp registrado. Si solo quieres pagar, elige Pagar cuota.'
   const continueCopy='Consulta tus cuotas y solicita una prórroga desde el WhatsApp principal o uno adicional autorizado. Si solo quieres pagar, elige Pagar cuota. Los recibos disponibles se envían al WhatsApp principal.'
   await db.query(policy.replace(priorContinue,continueCopy).replaceAll(marker,()=>{part++;return `WHEN ${more} THEN '${part===1?'clarification':limits}' WHEN ${options} THEN '${part===1?'payment-help':medium}' ${marker}`}))
 }
 for(const name of ['reserve','start_send']){
   const ddl=await definition(name)
   if(ddl?.includes(recovery)||ddl?.includes(publicRecovery))continue
   if(ddl?.split(oldRecovery).length!==3)throw fail('friendly_recovery')
   await db.query(ddl.replaceAll(oldRecovery,recovery))
 }
}

export async function installSaraQueries(db){
 await installSaraPaymentRefresh(db)
 await db.query(`CREATE OR REPLACE FUNCTION movil_collections_live.wants_recent_receipts(raw text)
 RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT trim(regexp_replace(translate(lower(coalesce(raw,'')),'áéíóúü','aeiouu'),'[[:punct:][:space:]¡¿]+',' ','g'))
 ~ '^(por favor )?(puedes enviarme |me puedes enviar |me envias |enviame |mandame |quiero |necesito |ver |consultar |descargar |solicito )?((mis|los) )?(ultimos? )?((3|tres) )?(recibos|comprobantes)( de (mis )?pagos?)?( por favor)?$'
 $$`)
 await db.query('REVOKE ALL ON FUNCTION movil_collections_live.wants_recent_receipts(text) FROM PUBLIC')
 const definition=async name=>(await db.query("SELECT pg_get_functiondef(oid) AS ddl FROM pg_proc WHERE pronamespace='movil_collections_live'::regnamespace AND proname=$1",[name])).rows[0]?.ddl
 const intent=await definition('support_intent')
 if(!intent?.includes("THEN 'receipt'"))throw fail('sara_receipt_intent')
 if(!intent.includes('wants_recent_receipts(raw)')){
   const marker='SELECT CASE WHEN message~'
   if(intent.split(marker).length!==2)throw fail('sara_intent_base')
   await db.query(intent.replace(marker,()=>`SELECT CASE WHEN movil_collections_live.wants_recent_receipts(raw) THEN 'receipt'
 WHEN message~'^(cuanto (debo|pago|me falta|me queda)( pagar)? (para |por )?liquidar( (mi|el) credito)?( hoy)?|como (puedo )?liquidar (mi|el) credito|cual es (mi |el )?saldo (a capital|para liquidar)( de hoy| hoy)?|liquidacion anticipada con el saldo a capital de hoy)$' THEN 'balance'
 WHEN message~'^(por favor )?(quiero saber |dime |consultar |consulta |necesito saber )?(cuanto debo( en total| hoy)?|cuanto (me )?(cuesta |vale )?liquidar( mi| el)? credito( hoy)?|cuanto (es |seria )?(la |mi )?liquidacion( anticipada)?( de (mi |el )?credito)?( hoy)?|cuanto (debo |tengo que )?pagar (para |por )?liquidar( mi| el)? credito|saldo( total| a capital| de capital| para liquidar)( hoy)?|(quiero )?liquidar( (mi|el))?( credito| deuda)?( hoy)?|liquidacion( anticipada)?( de (mi |el )?credito)?( hoy)?)$' THEN 'balance'
 WHEN message~`))
 }
 const reserve=await definition('reserve')
 const original="intent='receipt' AND expected_reply='Comprobante del pago registrado en FINSER PAY.'"
 const replacement=`intent='receipt' AND expected_reply=CASE WHEN movil_collections_identity.read_bundle(s,rev,proof,inbound)->>'receiptLimit'='3' THEN 'Tus últimos recibos de pago registrados en FINSER PAY.' ELSE 'Comprobante del pago registrado en FINSER PAY.' END`
 if(!reserve?.includes(replacement)){
   if(reserve?.split(original).length!==2)throw fail('sara_receipt_caption_base')
   const intentGuard="IF expected_kind='balance' AND intent IS DISTINCT FROM 'balance' THEN"
   if(reserve.split(intentGuard).length!==2)throw fail('sara_receipt_status_base')
   const allowReceiptStatus=`IF expected_kind='balance' AND intent IS DISTINCT FROM 'balance' AND NOT
    (intent IS NOT DISTINCT FROM 'receipt' AND expected_reply IN
     ('Todavía no aparecen pagos registrados en tu crédito. Cuando se registre un pago podrás pedirme el recibo por aquí.',
      'No pude preparar un comprobante verificado para esta consulta. Puedes revisar los pagos de cada crédito en https://finserpay.com/clientes.')) THEN`
   await db.query(reserve.replace(original,replacement).replace(intentGuard,allowReceiptStatus))
 }
 await (await import('./sara-payoff-read.mjs')).installSaraPayoffRead(db)
 await (await import('./sara-receipt-limit.mjs')).installReceiptLimit(db)
}
