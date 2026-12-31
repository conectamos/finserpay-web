import {createHash,createHmac,timingSafeEqual,X509Certificate} from 'node:crypto'
import type {PoolConfig} from 'pg'
import {createRecoverableCollectionsPool} from './resident-pool'
export const controlPath='/api/mfin/collections/control'
const prefix='FINSER_MOVIL_COLLECTIONS_CONTROL_',role='movil_collections_control_writer'
const sha=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
const ref=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{8,128}$/.test(v)
const utc=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v
type ControlBody={version:1;requestRef:string;scopeRef:string;issuedAt:string;operation:'activate'|'drain'|'revoke';expectedRevision:string;newRevision:string;ownerApprovalDigest:string;proofRef:string;proofDigest:string;pausedAt:string|null;observedAt:string}
const unavailable=()=>Error('Control unavailable.')
type Client={query(sql:string,args?:unknown[]):Promise<{rows:unknown[]}>;release(destroy?:boolean):void}
type Driver={connect():Promise<Client>}
function config(env:NodeJS.ProcessEnv,now:Date){
 const scopeRef=env[prefix+'SCOPE_REF']??'',keyId=env[prefix+'KEY_ID']??'',value=env[prefix+'KEY_HEX'],url=new URL(env[prefix+'DATABASE_URL']??''),password=decodeURIComponent(url.password),pem=env[prefix+'PG_CA_PEM']??''
 if(!/^MCOL-S-[a-f0-9]{32}$/.test(scopeRef)||!ref(keyId)||!sha(value)||/^0+$/.test(value)||env[prefix+'PG_ROLE']!==role||!['postgres:','postgresql:'].includes(url.protocol)||decodeURIComponent(url.username)!==role||!/^[A-Za-z0-9_-]{43}$/.test(password)||Buffer.from(password,'base64url').toString('base64url')!==password||
   !/^[a-z0-9.-]+\.railway\.internal$/i.test(url.hostname)||!/^\/[A-Za-z0-9_-]{1,80}$/.test(url.pathname)||url.search||url.hash||pem.length>65536)throw unavailable()
 const ca=new X509Certificate(pem),pin=(env[prefix+'PG_CA_SHA256']??'').replaceAll(':','').toLowerCase()
 if(!ca.ca||ca.subject!==ca.issuer||!ca.verify(ca.publicKey)||ca.fingerprint256.replaceAll(':','').toLowerCase()!==pin||+now<Date.parse(ca.validFrom)||+now>=Date.parse(ca.validTo))throw unavailable()
 return{scopeRef,keyId,secret:Buffer.from(value,'hex'),pg:{host:url.hostname,port:Number(url.port||5432),user:role,password,database:decodeURIComponent(url.pathname.slice(1)),ssl:{rejectUnauthorized:true,ca:ca.toString()},max:1,connectionTimeoutMillis:5000,statement_timeout:8000} satisfies PoolConfig}
}
const fields=['version','requestRef','scopeRef','issuedAt','operation','expectedRevision','newRevision','ownerApprovalDigest','proofRef','proofDigest','pausedAt','observedAt']
const roleSql=`SELECT session_user::text AS login,current_user::text AS role,
  COALESCE((SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid=pg_catalog.pg_backend_pid()),false) AS encrypted,
  (SELECT rolcanlogin AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit) FROM pg_catalog.pg_roles WHERE rolname=current_user) AS restricted,
  NOT EXISTS(SELECT FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles r ON r.oid=m.member WHERE r.rolname=current_user) AS no_memberships,
  NOT EXISTS(SELECT FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname<>'information_schema' AND c.relkind IN ('r','p','v','m','f') AND (has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) AS no_tables,
  NOT EXISTS(SELECT FROM pg_catalog.pg_namespace n WHERE n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND has_schema_privilege(current_user,n.oid,'CREATE')) AS no_schema_create,
  NOT EXISTS(SELECT FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE p.prosecdef AND n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname<>'information_schema' AND has_schema_privilege(current_user,n.oid,'USAGE') AND has_function_privilege(current_user,p.oid,'EXECUTE') AND NOT(n.nspname='movil_collections_live' AND p.proname='change_control')) AS no_other_definers`
export function createCollectionsControlRuntime(env:NodeJS.ProcessEnv,poolFactory:(options:PoolConfig)=>Driver=options=>createRecoverableCollectionsPool(options) as unknown as Driver,clock=()=>new Date()){
 let cfg:ReturnType<typeof config>|undefined,pool:Driver|undefined
 const blocked=(status=503)=>Response.json({status:'blocked'},{status,headers:{'cache-control':'no-store'}})
 return{async verify(){if(env[prefix+'ENABLED']!=='true')return false;try{cfg??=config(env,clock());pool??=poolFactory(cfg.pg);const client=await pool.connect();let verified=false;try{const state=(await client.query(roleSql)).rows[0] as Record<string,unknown>|undefined;verified=!!state&&state.login===role&&state.role===role&&['encrypted','restricted','no_memberships','no_tables','no_schema_create','no_other_definers'].every(k=>state[k]===true);return verified}finally{client.release(!verified)}}catch{return false}},async POST(req:Request){
  if(env[prefix+'ENABLED']!=='true')return blocked()
  try{
   const now=clock(),url=new URL(req.url)
   if(req.method!=='POST'||url.pathname!==controlPath||url.search||url.hash||req.headers.get('content-type')!=='application/json')return blocked(401)
   cfg??=config(env,now)
   const timestamp=req.headers.get('x-mfin-collections-timestamp'),nonce=req.headers.get('x-mfin-collections-nonce'),signature=req.headers.get('x-mfin-collections-signature'),length=Number(req.headers.get('content-length')??0)
   if(req.headers.get('x-mfin-collections-key-id')!==cfg.keyId||!utc(timestamp)||Math.abs(+now-Date.parse(timestamp))>120_000||!nonce||!/^[a-f0-9]{32}$/.test(nonce)||!sha(signature)||length>4096)return blocked(401)
   const bytes=new Uint8Array(await req.arrayBuffer());if(bytes.length===0||bytes.length>4096)return blocked(401)
   const digest=createHash('sha256').update(bytes).digest('hex'),expected=createHmac('sha256',cfg.secret).update(['finser-collections-control-request-v1','POST',controlPath,cfg.keyId,timestamp,nonce,digest].join('\n')).digest('hex')
   if(!timingSafeEqual(Buffer.from(signature,'hex'),Buffer.from(expected,'hex')))return blocked(401)
   const b=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)) as ControlBody
   if(!b||Object.keys(b).length!==fields.length||fields.some(k=>!Object.hasOwn(b,k))||b.version!==1||b.scopeRef!==cfg.scopeRef||!ref(b.requestRef)||!utc(b.issuedAt)||b.issuedAt>timestamp||Math.abs(+now-Date.parse(b.issuedAt))>120_000||!['activate','drain','revoke'].includes(b.operation)||!ref(b.expectedRevision)||!ref(b.newRevision)||!ref(b.proofRef)||!sha(b.ownerApprovalDigest)||!sha(b.proofDigest)||!utc(b.observedAt)||+now-Date.parse(b.observedAt)>120000||Date.parse(b.observedAt)>+now||!(b.pausedAt===null||utc(b.pausedAt))||b.operation==='activate'&&b.pausedAt===null)return blocked(401)
   pool??=poolFactory(cfg.pg);const client=await pool.connect();let done=false
   try{
    const state=(await client.query(roleSql)).rows[0] as Record<string,unknown>|undefined
    if(!state||state.login!==role||state.role!==role||['encrypted','restricted','no_memberships','no_tables','no_schema_create','no_other_definers'].some(k=>state[k]!==true))return blocked()
    await client.query('BEGIN');const result=await client.query('SELECT * FROM movil_collections_live.change_control($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::timestamptz,$11::timestamptz)',[b.scopeRef,b.requestRef,digest,b.operation,b.expectedRevision,b.newRevision,b.ownerApprovalDigest,b.proofRef,b.proofDigest,b.pausedAt,b.observedAt]);await client.query('COMMIT');done=true
    const body=Buffer.from(JSON.stringify({version:1,requestRef:b.requestRef,scopeRef:b.scopeRef,requestDigest:digest,issuedAt:clock().toISOString(),result:result.rows.length===1?result.rows[0]:{result:'blocked'}}))
    return new Response(body,{status:result.rows.length===1?200:409,headers:{'content-type':'application/json','cache-control':'no-store','x-mfin-collections-response-key-id':cfg.keyId,'x-mfin-collections-response-signature':createHmac('sha256',cfg.secret).update(['finser-collections-control-response-v1',cfg.keyId,createHash('sha256').update(body).digest('hex')].join('\n')).digest('hex')}})
   }finally{if(!done)await client.query('ROLLBACK').catch(()=>{});client.release(!done)}
  }catch{return blocked()}
 }}
}
