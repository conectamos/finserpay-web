import {X509Certificate,timingSafeEqual} from 'node:crypto'
import {Pool,type PoolConfig} from 'pg'
import {handleVerifiedShadowRequest,shadowPath,signShadowResponse,verifyShadowRequest,type SigningKey} from './protocol'
import {createShadowPorts,type ShadowReadSource} from './source'

const prefix='FINSER_MOVIL_COLLECTIONS_SHADOW_'
export const shadowRole='movil_collections_shadow_reader'
const invalid=()=>Error('Shadow connection unavailable.')
function key(env:NodeJS.ProcessEnv,name:string):SigningKey{
  const id=env[prefix+name+'_KEY_ID']??'',secret=readSecret(env[prefix+name+'_KEY_HEX'])
  if(!/^[A-Za-z0-9_-]{1,64}$/.test(id))throw invalid()
  return{id,secret}
}
function readSecret(value:string|undefined){
  if(!value||!/^[a-f0-9]{64}$/.test(value)||/^0+$/.test(value))throw invalid()
  return Buffer.from(value,'hex')
}
export function shadowDatabaseConfig(env:NodeJS.ProcessEnv,now:Date):PoolConfig{
  if(env[prefix+'PG_ROLE']!==shadowRole)throw invalid()
  const url=new URL(env[prefix+'DATABASE_URL']??'')
  if(!['postgres:','postgresql:'].includes(url.protocol)||decodeURIComponent(url.username)!==shadowRole||!/^[A-Za-z0-9_-]{43}$/.test(decodeURIComponent(url.password))||
    !/^[a-z0-9.-]+\.railway\.internal$/i.test(url.hostname)||!/^\/[A-Za-z0-9_-]{1,80}$/.test(url.pathname)||url.hash||url.search)throw invalid()
  const pem=env[prefix+'PG_CA_PEM']??'',expected=(env[prefix+'PG_CA_SHA256']??'').replaceAll(':','').toLowerCase()
  if(!/^[a-f0-9]{64}$/.test(expected)||pem.length>65_536||!/^-----BEGIN CERTIFICATE-----[\r\n]+[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----$/.test(pem.trim()))throw invalid()
  const root=new X509Certificate(pem)
  if(root.fingerprint256.replaceAll(':','').toLowerCase()!==expected||!root.ca||root.subject!==root.issuer||!root.verify(root.publicKey)||now.getTime()<Date.parse(root.validFrom)||now.getTime()>=Date.parse(root.validTo))throw invalid()
  return{connectionString:url.toString(),ssl:{rejectUnauthorized:true,ca:root.toString()},max:2,connectionTimeoutMillis:5_000,idleTimeoutMillis:30_000,statement_timeout:8_000}
}
function config(env:NodeJS.ProcessEnv,now:Date){
  const requiredScope=env[prefix+'SCOPE_REF']??''
  if(!/^[A-Za-z0-9_-]{8,128}$/.test(requiredScope))throw invalid()
  const requestKey=key(env,'REQUEST'),responseKey=key(env,'RESPONSE'),referenceKey=readSecret(env[prefix+'REFERENCE_KEY_HEX'])
  if(requestKey.id===responseKey.id||timingSafeEqual(requestKey.secret,responseKey.secret)||timingSafeEqual(requestKey.secret,referenceKey)||timingSafeEqual(responseKey.secret,referenceKey))throw invalid()
  const workspaceId=env.DAPTA_ATTENTION_WORKSPACE_ID??'',agentId=env.DAPTA_ATTENTION_AGENT_ID??'',agentChannelId=env.DAPTA_ATTENTION_AGENT_CHANNEL_ID??''
  if(env.WHATSAPP_ATTENTION_PHONE_NUMBER_ID!=='1162059967000416'||env.WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID!=='2148284059050848'||
    [workspaceId,agentId,agentChannelId].some(value=>!/^[A-Za-z0-9_-]{8,128}$/.test(value)))throw invalid()
  return{requiredScope,requestKey,responseKey,referenceKey,database:shadowDatabaseConfig(env,now),workspaceId,agentId,agentChannelId}
}
type DriverClient={query(sql:string,parameters?:unknown[]):Promise<{rows:unknown[]}>;release(destroy?:boolean):void}
type DriverPool={connect():Promise<DriverClient>}
type PoolFactory=(config:PoolConfig)=>DriverPool
const defaultPoolFactory:PoolFactory=config=>new Pool(config) as unknown as DriverPool

const verifyRoleSql=`SELECT session_user::text AS login,current_user::text AS role,
  COALESCE((SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid=pg_catalog.pg_backend_pid()),false) AS encrypted,
  (SELECT NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit)
     FROM pg_catalog.pg_roles WHERE rolname=current_user) AS restricted,
  NOT EXISTS(SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname<>'information_schema' AND c.relkind IN ('r','p','v','m','f')
      AND (has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR
           has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) AS no_raw_tables,
  NOT EXISTS(SELECT 1 FROM pg_catalog.pg_namespace n WHERE n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\'
    AND has_schema_privilege(current_user,n.oid,'CREATE')) AS no_schema_create,
  NOT EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles r ON r.oid=m.member WHERE r.rolname=current_user) AS no_memberships,
  NOT EXISTS(SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    WHERE p.prosecdef AND n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname<>'information_schema'
      AND has_schema_privilege(current_user,n.oid,'USAGE') AND has_function_privilege(current_user,p.oid,'EXECUTE')
      AND NOT (n.nspname='movil_collections_shadow' AND p.proname IN ('read_scope','read_turns'))) AS no_other_definers`

/** One fixed read-only query boundary. No request-supplied query, credentials
 * or URL. Role and TLS guards apply on each checkout. */
function createRestrictedSource(pool:DriverPool):ShadowReadSource{
  async function read(sql:string,args:unknown[]){
    const client=await pool.connect()
    let normal=false
    try{
      const state=(await client.query(verifyRoleSql)).rows[0] as {login:string;role:string;encrypted:boolean;restricted:boolean;no_raw_tables:boolean;no_schema_create:boolean;no_memberships:boolean;no_other_definers:boolean}|undefined
      if(state?.login!==shadowRole||state.role!==shadowRole||state.encrypted!==true||state.restricted!==true||state.no_raw_tables!==true||state.no_schema_create!==true||state.no_memberships!==true||state.no_other_definers!==true)throw invalid()
      await client.query('BEGIN READ ONLY')
      const rows=(await client.query(sql,args)).rows
      await client.query('COMMIT');normal=true
      return rows
    }finally{
      if(!normal)await client.query('ROLLBACK').catch(()=>undefined)
      client.release(!normal)
    }
  }
  return {
    async scope(ref){const rows=await read('SELECT * FROM movil_collections_shadow.read_scope($1)',[ref]);return rows.length===1?rows[0] as NonNullable<Awaited<ReturnType<ShadowReadSource['scope']>>>:null},
    async turns(scopeRef,afterAt,afterId,observedAt){return await read('SELECT * FROM movil_collections_shadow.read_turns($1,$2::timestamptz,$3::uuid,$4::timestamptz)',[scopeRef,afterAt,afterId,observedAt]) as Awaited<ReturnType<ShadowReadSource['turns']>>}
  }
}
function unavailable(status:number){return Response.json({status:'blocked',reason:status===503?'UNAVAILABLE':'AUTH'},{status,headers:{'cache-control':'no-store'}})}
async function readBody(request:Request){
  const length=request.headers.get('content-length')
  if(length&&(!/^\d+$/.test(length)||Number(length)>4096))throw invalid()
  if(!request.body)throw invalid()
  const reader=request.body.getReader(),chunks:Uint8Array[]=[]
  let size=0
  try{
    for(;;){
      const result=await reader.read()
      if(result.done)break
      size+=result.value.byteLength
      if(size>4096){await reader.cancel();throw invalid()}
      chunks.push(result.value)
    }
    return Buffer.concat(chunks)
  }finally{reader.releaseLock()}
}
export function createShadowRuntime(env:NodeJS.ProcessEnv=process.env,factory:PoolFactory=defaultPoolFactory,clock=()=>new Date()){
  let ready:ReturnType<typeof config>|null=null,source:ShadowReadSource|null=null
  return {
    async POST(request:Request):Promise<Response>{
      if(env[prefix+'ENABLED']!=='true')return unavailable(503)
      try{
        const now=clock()
        const url=new URL(request.url)
        if(url.pathname!==shadowPath||url.search||url.hash||request.method!=='POST')return unavailable(401)
        if(!ready)ready=config(env,now)
        const body=await readBody(request)
        const verified=verifyShadowRequest({method:request.method,path:url.pathname,headers:request.headers,body},ready.requestKey,now)
        if(!verified)return unavailable(401)
        if(verified.scopeRef!==ready.requiredScope){
          const blocked=signShadowResponse(body,{status:'blocked',reason:'SCOPE'},ready.responseKey,now)
          blocked.headers.set('cache-control','no-store')
          return new Response(Buffer.from(blocked.body),{status:200,headers:blocked.headers})
        }
        if(!source)source=createRestrictedSource(factory(ready.database))
        const ports=createShadowPorts(source,ready.referenceKey,now),configScope=ready
        const result=await handleVerifiedShadowRequest(verified,{...ports,async readScope(ref){
          const scope=await ports.readScope(ref)
          return scope&&scope.phoneNumberId==='1162059967000416'&&scope.wabaId==='2148284059050848'&&
            scope.workspaceId===configScope.workspaceId&&scope.agentId===configScope.agentId&&scope.agentChannelId===configScope.agentChannelId?scope:null
        }},now)
        const signed=signShadowResponse(body,result,ready.responseKey,clock())
        signed.headers.set('cache-control','no-store')
        return new Response(Buffer.from(signed.body),{status:200,headers:signed.headers})
      }catch{return unavailable(503)}
    }
  }
}
export const shadowRuntime=createShadowRuntime()
