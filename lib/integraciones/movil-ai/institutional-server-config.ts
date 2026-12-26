import {Pool,type PoolConfig} from 'pg'
import {createHash} from 'node:crypto'
import type {MfinChannel,MfinSigningKey} from './authenticated-envelope'
import type {CaptureKeyring} from './capture-service'
import type {SqlClient,SqlPool} from './postgres-store'

export const institutionIncomingChannels=['movil-case-to-finser','finser-assessment-internal','movil-individual-proof-to-finser','movil-continuation-to-finser','movil-outbox-poll-to-finser'] as const satisfies readonly MfinChannel[]
export const institutionOutgoingChannels=['finser-link-to-conectamos','finser-form-result-to-movil','finser-individual-proof-to-movil','finser-continuation-to-conectamos','finser-continuation-receipt-to-movil','finser-outbox-poll-to-movil'] as const satisfies readonly MfinChannel[]
const channels=[...institutionIncomingChannels,...institutionOutgoingChannels]
export type InstitutionDbRole='finser_movil_capture_runtime'|'finser_movil_institutional_writer'
const otherRole=(role:InstitutionDbRole):InstitutionDbRole=>role==='finser_movil_capture_runtime'?'finser_movil_institutional_writer':'finser_movil_capture_runtime'
export type InstitutionEnvironment=Readonly<Record<string,string|undefined>>
const keyId=(v:unknown):v is string=>typeof v==='string'&&/^[a-zA-Z0-9_-]{1,64}$/.test(v)
const vaultId=(v:unknown):v is string=>typeof v==='string'&&/^[a-zA-Z0-9._-]{1,32}$/.test(v)
const roleName=(v:string)=>/^[a-z][a-z0-9_]{1,62}$/.test(v)
const exact=(value:unknown,keys:readonly string[]):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k))
const unavailable=()=>new Error('Configuración institucional no disponible.')
function keyBytes(v:unknown):Uint8Array{
  if(typeof v!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(v))throw unavailable()
  const key=Buffer.from(v,'base64url');if(key.byteLength!==32||key.toString('base64url')!==v||key.every(byte=>byte===0))throw unavailable();return key
}
function json(value:string|undefined):unknown{if(!value||value.length>32768)throw unavailable();return JSON.parse(value)}
function origin(value:string|undefined):string{if(!value)throw unavailable();const v=new URL(value);if(v.protocol!=='https:'||v.origin!==value||v.username||v.password||v.search||v.hash)throw unavailable();return v.origin}
export type InstitutionDatabaseConfig={url:string;loginRole:string;endpoint:string;ca?:string}
function database(url:string|undefined,login:string|undefined,ca:string|undefined):InstitutionDatabaseConfig{
  if(!url||!login||!roleName(login)||login==='finser_movil_capture_runtime'||login==='finser_movil_institutional_writer')throw unavailable()
  const value=new URL(url);if(!['postgres:','postgresql:'].includes(value.protocol)||decodeURIComponent(value.username)!==login||!value.password||!value.hostname||!/^\/[a-zA-Z0-9_-]{1,80}$/.test(value.pathname)||value.search||value.hash)throw unavailable()
  if(ca&&(!ca.includes('-----BEGIN CERTIFICATE-----')||ca.length>65536))throw unavailable()
  return {url,loginRole:login,endpoint:value.hostname+':'+(value.port||'5432')+value.pathname,...(ca?{ca}:{})}
}
export function parseInstitutionServerConfiguration(env:InstitutionEnvironment,mode:'institutional'|'fixture'){
  if(env.FINSER_MFIN_INSTITUTION_BINDINGS_ENABLED!=='true')return null
  try{
    const finserOrigin=origin(env.FINSER_MFIN_PUBLIC_ORIGIN),conectamosOrigin=origin(env.FINSER_MFIN_CONECTAMOS_ORIGIN)
    const movilOrigin=env.FINSER_MFIN_MOVIL_ORIGIN?origin(env.FINSER_MFIN_MOVIL_ORIGIN):null
    if(mode==='institutional'&&(finserOrigin!=='https://finserpay.com'||conectamosOrigin!=='https://conectamos.app')||mode==='fixture'&&[finserOrigin,conectamosOrigin,...(movilOrigin?[movilOrigin]:[])].some(v=>!new URL(v).hostname.endsWith('.invalid')))return null
    if(env.FINSER_MFIN_CALLBACKS_ENABLED==='true'&&!movilOrigin||env.FINSER_MFIN_CALLBACKS_ENABLED==='true'&&env.FINSER_MFIN_OUTBOX_POLL_ENABLED==='true')return null
    const runtime=database(env.FINSER_MFIN_RUNTIME_DATABASE_URL,env.FINSER_MFIN_RUNTIME_LOGIN_ROLE,env.FINSER_MFIN_PG_CA_PEM),writer=database(env.FINSER_MFIN_WRITER_DATABASE_URL,env.FINSER_MFIN_WRITER_LOGIN_ROLE,env.FINSER_MFIN_PG_CA_PEM)
    if(runtime.endpoint!==writer.endpoint||runtime.loginRole===writer.loginRole)return null
    const source=json(env.FINSER_MFIN_CHANNEL_KEYS_JSON);if(!exact(source,channels))return null
    const keyMap=new Map<MfinChannel,MfinSigningKey>(),ids=new Set<string>(),secrets=new Set<string>()
    const unique=(id:string,key:Uint8Array)=>{const fingerprint=Buffer.from(key).toString('base64url');if(ids.has(id)||secrets.has(fingerprint))throw unavailable();ids.add(id);secrets.add(fingerprint)}
    for(const channel of channels){const entry=source[channel];if(!exact(entry,['id','secret'])||!keyId(entry.id))return null;const secret=keyBytes(entry.secret);unique(entry.id,secret);keyMap.set(channel,{id:entry.id,secret})}
    const vault=json(env.FINSER_MFIN_VAULT_KEYS_JSON);if(!exact(vault,['activeId','keys'])||!vaultId(vault.activeId)||!vault.keys||typeof vault.keys!=='object'||Array.isArray(vault.keys))return null
    const entries=Object.entries(vault.keys);if(entries.length<1||entries.length>5)return null
    const vaultKeyMap=new Map<string,Uint8Array>();for(const [id,v] of entries){if(!vaultId(id))return null;const secret=keyBytes(v);unique(id,secret);vaultKeyMap.set(id,secret)}
    if(!vaultKeyMap.has(vault.activeId))return null
    const referenceSecret=keyBytes(env.FINSER_MFIN_REFERENCE_SECRET);if(secrets.has(Buffer.from(referenceSecret).toString('base64url')))return null
    if(env.FINSER_MFIN_PROVIDER_RECEIPT_SEAL_KEY){const receiptKey=keyBytes(env.FINSER_MFIN_PROVIDER_RECEIPT_SEAL_KEY);if(secrets.has(Buffer.from(receiptKey).toString('base64url'))||Buffer.from(receiptKey).equals(Buffer.from(referenceSecret)))return null}
    const activeId=vault.activeId,keyring:CaptureKeyring={activeKey:()=>({id:activeId,key:Uint8Array.from(vaultKeyMap.get(activeId)!)}),key:id=>{const v=vaultKeyMap.get(id);return v?Uint8Array.from(v):null}}
    const getKey=(channel:MfinChannel)=>{const key=keyMap.get(channel);return key?{id:key.id,secret:Uint8Array.from(key.secret)}:null}
    return {runtime,writer,finserOrigin,conectamosOrigin,movilOrigin,keyring,referenceSecret,installedRevision:env.FINSER_MFIN_ACCREDITED_SOURCE_REVISION,deploymentRevision:env.FINSER_MFIN_APPROVED_DEPLOYMENT_REVISION,
      resolveIncomingKey:(channel:MfinChannel,id:string)=>institutionIncomingChannels.includes(channel as typeof institutionIncomingChannels[number])&&getKey(channel)?.id===id?getKey(channel):null,
      incomingKeyIdentity:(channel:MfinChannel)=>{if(!institutionIncomingChannels.includes(channel as typeof institutionIncomingChannels[number]))return null;const k=getKey(channel);return k?{id:k.id,fingerprint:createHash('sha256').update(k.secret).digest('hex')}:null},
      signingKey:(channel:MfinChannel)=>institutionOutgoingChannels.includes(channel as typeof institutionOutgoingChannels[number])?getKey(channel):null}
  }catch{return null}
}

type DriverClient={query(sql:string,parameters?:readonly unknown[]):Promise<{rows:Record<string,unknown>[];rowCount:number|null}>;release(destroy?:boolean):void}
type DriverPool={connect():Promise<DriverClient>}
export type InstitutionPoolFactory=(config:PoolConfig)=>DriverPool
const defaultFactory:InstitutionPoolFactory=config=>new Pool(config) as unknown as DriverPool
/** Lazy connect. Authentication, role membership and both institutional RLS tables are checked on every checkout. */
export function createInstitutionScopedPool(config:InstitutionDatabaseConfig,role:InstitutionDbRole,factory:InstitutionPoolFactory=defaultFactory,options:{requireTlsBeforeRole?:boolean;onTlsCheck?:(verified:boolean)=>void}={}):SqlPool{
  const pool=factory({connectionString:config.url,ssl:{rejectUnauthorized:true,...(config.ca?{ca:config.ca}:{})},max:role==='finser_movil_capture_runtime'?8:3,connectionTimeoutMillis:5000,idleTimeoutMillis:30_000,application_name:role,options:'-c timezone=UTC -c statement_timeout=10000 -c lock_timeout=5000'})
  return {connect:async()=>{
    const client=await pool.connect();try{
      await client.query('RESET ROLE')
      if(options.requireTlsBeforeRole===true){
        // PostgreSQL may mask pg_stat_ssl after SET ROLE: read the actual same
        // backend's encrypted state while the authenticated session login is effective.
        const tls=(await client.query(`SELECT session_user::text AS login,current_user::text AS effective,
          EXISTS(SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl) AS encrypted`)).rows[0]
        const verified=tls?.login===config.loginRole&&tls.effective===config.loginRole&&tls.encrypted===true
        options.onTlsCheck?.(verified)
        if(!verified)throw unavailable()
      }
      const login=(await client.query(`SELECT session_user::text AS login,NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolcreaterole AND NOT r.rolcreatedb AS limited,
        pg_has_role(session_user,$1,'MEMBER') AS allowed,pg_has_role(session_user,$2,'MEMBER') AS other_role
        FROM pg_catalog.pg_roles r WHERE r.rolname=session_user`,[role,otherRole(role)])).rows[0]
      if(login?.login!==config.loginRole||login.limited!==true||login.allowed!==true||login.other_role!==false)throw unavailable()
      await client.query(role==='finser_movil_capture_runtime'?'SET ROLE finser_movil_capture_runtime':'SET ROLE finser_movil_institutional_writer')
      const active=(await client.query(`SELECT current_user::text AS role,NOT r.rolsuper AND NOT r.rolbypassrls AS limited,
        row_security_active('finser_movil_capture.institutional_case_authority') AS case_rls,row_security_active('finser_movil_capture.institutional_assessment_link') AS assessment_rls,
        row_security_active('finser_movil_capture.institutional_draft_link') AS draft_rls,row_security_active('finser_movil_capture.provider_proof_receipt') AS receipt_rls,
        row_security_active('finser_movil_capture.preexisting_assessment_link') AS preexisting_rls,
        to_regprocedure('finser_movil_capture.current_institutional_principal(text,text,text,timestamp with time zone)') IS NOT NULL AS principal_installed
        FROM pg_catalog.pg_roles r WHERE r.rolname=current_user`)).rows[0]
      if(active?.role!==role||active.limited!==true||active.case_rls!==true||active.assessment_rls!==true||active.draft_rls!==true||active.receipt_rls!==true||active.preexisting_rls!==true||active.principal_installed!==true)throw unavailable()
      const wrapped:SqlClient={query:async<T extends Record<string,unknown>>(sql:string,parameters?:readonly unknown[])=>{const result=await client.query(sql,parameters);return {rows:result.rows as T[],rowCount:result.rowCount}},release:()=>client.release()};return wrapped
    }catch{client.release(true);throw unavailable()}
  }}
}
