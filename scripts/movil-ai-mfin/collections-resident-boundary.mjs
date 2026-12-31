import {X509Certificate} from 'node:crypto'
import pg from 'pg'

export const residentRole='movil_collections_live_worker'
export const residentRoleQuery=`SELECT session_user::text AS login,current_user::text AS role,
  COALESCE((SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid=pg_catalog.pg_backend_pid()),false) AS encrypted,
  (SELECT NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit) FROM pg_catalog.pg_roles WHERE rolname=current_user) AS restricted,
  NOT EXISTS(SELECT FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles r ON r.oid=m.member WHERE r.rolname=current_user) AS no_memberships,
  NOT EXISTS(SELECT FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname<>'information_schema' AND c.relkind IN ('r','p','v','m','f') AND
    (has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) AS no_tables,
  NOT EXISTS(SELECT FROM pg_catalog.pg_namespace n WHERE n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND has_schema_privilege(current_user,n.oid,'CREATE')) AS no_schema_create,
  NOT EXISTS(SELECT FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    WHERE p.prosecdef AND n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname<>'information_schema'
      AND has_schema_privilege(current_user,n.oid,'USAGE') AND has_function_privilege(current_user,p.oid,'EXECUTE')
      AND NOT ((n.nspname='movil_collections_live' AND p.proname IN ('observe','reserve','start_send','finish_send','read_receipt','resident_admit','service_state','service_counts','attach_document','sara_model_admit','sara_model_settle','sara_dapta_admit','sara_dapta_settle'))
        OR COALESCE(p.oid=to_regprocedure('movil_collections_live.advance_birth_challenge(text,text,text,uuid)'),false)
        OR COALESCE(p.oid=to_regprocedure('movil_collections_live.sara_dapta_context_admit(text,text,text,uuid,int,bigint)'),false)
        OR COALESCE(p.oid=to_regprocedure('movil_collections_live.sara_dapta_context_settle(text,text,text,uuid,text,text)'),false)
        OR COALESCE(p.oid=to_regprocedure('movil_collections_live.sara_dapta_dialogue_admit(text,text,text,uuid,int,bigint)'),false)
        OR COALESCE(p.oid=to_regprocedure('movil_collections_live.sara_dapta_dialogue_settle(text,text,text,uuid,text,text,text)'),false)
        OR COALESCE(p.oid=to_regprocedure('movil_collections_live.sara_dapta_dialogue_presentation(text,text,text,uuid,uuid)'),false)
        OR (n.nspname='movil_audio' AND p.proname IN ('discover','claim','check_claim','complete','fail')))) AS no_other_definers`

const selector='FINSER_COLLECTIONS_RESIDENT_SUPERVISION_RELEASE_COMMIT'
const prefix='FINSER_MOVIL_COLLECTIONS_LIVE_'
const ref=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{8,128}$/.test(value)
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
const fail=stage=>new Error(`FINSER_RESIDENT_SUPERVISION_${stage}`)

export function residentSupervisionConfig(env,now=new Date()){
  const commit=env[selector]
  if(!/^[a-f0-9]{40}$/.test(commit??'')||commit!==env.RAILWAY_GIT_COMMIT_SHA||Object.entries(env).some(([name,value])=>name!==selector&&name.startsWith('FINSER_')&&name.endsWith('_COMMIT')&&value===commit))throw fail('RELEASE')
  const scope=env[prefix+'SCOPE_REF']
  if(env[prefix+'ENABLED']!=='true'||env[prefix+'RESIDENT_ENABLED']!=='true'||env[prefix+'DISPATCHER']!=='finser-resident'||env[prefix+'PG_ROLE']!==residentRole||!ref(scope))throw fail('GATES')
  const keys=['REQUEST_KEY_HEX','RESPONSE_KEY_HEX','REFERENCE_KEY_HEX'].map(key=>env[prefix+key])
  const ids=['REQUEST_KEY_ID','RESPONSE_KEY_ID'].map(key=>env[prefix+key])
  if(keys.some(key=>!hex(key)||/^0+$/.test(key))||new Set(keys).size!==3||ids.some(id=>!/^[A-Za-z0-9_-]{1,64}$/.test(id??''))||new Set(ids).size!==2)throw fail('KEYS')
  let url,ca
  try{
    url=new URL(env[prefix+'DATABASE_URL']??'')
    const pem=env[prefix+'PG_CA_PEM']??'',pin=(env[prefix+'PG_CA_SHA256']??'').replaceAll(':','').toLowerCase()
    if(!hex(pin)||pem.length>65_536||!/^-----BEGIN CERTIFICATE-----[\r\n]+[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----$/.test(pem.trim()))throw fail('TLS')
    ca=new X509Certificate(pem)
    if(!['postgres:','postgresql:'].includes(url.protocol)||decodeURIComponent(url.username)!==residentRole||!/^[A-Za-z0-9_-]{43}$/.test(decodeURIComponent(url.password))||!/^([a-z0-9.-]+)\.railway\.internal$/i.test(url.hostname)||!/^\/[A-Za-z0-9_-]{1,80}$/.test(url.pathname)||url.hash||url.search||!ca.ca||ca.subject!==ca.issuer||!ca.verify(ca.publicKey)||ca.fingerprint256.replaceAll(':','').toLowerCase()!==pin||+now<Date.parse(ca.validFrom)||+now>=Date.parse(ca.validTo))throw fail('TLS')
  }catch{throw fail('TLS')}
  return {scope,pg:{connectionString:url.toString(),ssl:{rejectUnauthorized:true,ca:ca.toString()},connectionTimeoutMillis:5000,statement_timeout:8000,query_timeout:12000,keepAlive:true}}
}

/** The only database calls are metadata and existing redacted service state.
 * No migration, send, admission, heartbeat update or customer read. */
export async function verifyResidentSupervisionRelease(env=process.env,{now=new Date(),connect=async options=>new pg.Client(options)}={}){
  const config=residentSupervisionConfig(env,now)
  let client,stage='CONNECT',begun=false,done=false
  try{
    client=await connect(config.pg)
    await client.connect()
    stage='BOUNDARY'
    await client.query('BEGIN READ ONLY')
    begun=true
    const boundary=(await client.query(residentRoleQuery)).rows[0]
    if(!boundary||boundary.login!==residentRole||boundary.role!==residentRole||['encrypted','restricted','no_memberships','no_tables','no_schema_create','no_other_definers'].some(key=>boundary[key]!==true))throw fail(stage)
    stage='OWNER'
    const result=await client.query('SELECT * FROM movil_collections_live.service_state($1)',[config.scope])
    const owner=result.rows[0]
    if(result.rows.length!==1||owner.mode!=='live'||owner.conflict!==false||!ref(owner.owner_revision)||!hex(owner.proof_digest))throw fail(stage)
    await client.query('COMMIT');done=true
    return {readOnly:true,verified:true,encrypted:true,restricted:true,ownerMode:'live',messagesSent:0,customerDataRead:false}
  }catch{throw fail(stage)}finally{
    if(client){if(begun&&!done)await client.query('ROLLBACK').catch(()=>undefined);await client.end().catch(()=>undefined)}
  }
}
