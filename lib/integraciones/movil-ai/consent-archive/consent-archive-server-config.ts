import { X509Certificate, createPublicKey, type KeyObject } from 'node:crypto'
import { Pool } from 'pg'
import { createInstitutionScopedPool, type InstitutionDatabaseConfig, type InstitutionEnvironment, type InstitutionPoolFactory } from '../institutional-server-config'
import type { SqlClient, SqlPool } from '../postgres-store'
import type { ArchiveSigningKey } from './consent-archive-transport'
import type { ArchiveDiagnostic } from './consent-archive-diagnostics'

if(typeof window!=='undefined')throw Error('Consent archive server-only')
const writerLogin='finser_movil_consent_archive_writer_login',writerRole='finser_movil_consent_archive_writer',runtimeLogin='finser_mfin_runtime_login'
const unavailable=()=>new Error('Archivo institucional de consentimiento no disponible.')
const opaque=(kind:string,value:unknown):value is string=>typeof value==='string'&&new RegExp(`^MFIN-${kind?kind+'-':''}[a-f0-9]{32}$`).test(value)
const keyId=(value:unknown):value is string=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(value)
const hex=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
const referral=(value:unknown):value is string=>typeof value==='string'&&/^PILOT-FINANCE-REF-AUTO-TURN-[a-f0-9]{32}$/.test(value)
const secretBytes=(value:unknown)=>{
  if(typeof value!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(value))throw unavailable()
  const bytes=Buffer.from(value,'base64url')
  if(bytes.length!==32||bytes.toString('base64url')!==value||bytes.every(byte=>byte===0))throw unavailable()
  return bytes
}

function verifiedRoot(pem:string|undefined,expected:string|undefined,now:Date):string{
  if(!pem||pem.length>65_536||!expected||!Number.isFinite(now.getTime()))throw unavailable()
  const pin=expected.replaceAll(':','').toLowerCase()
  if(!hex(pin)||!/^-----BEGIN CERTIFICATE-----[\r\n]+[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----$/.test(pem.trim()))throw unavailable()
  const root=new X509Certificate(pem)
  if(root.fingerprint256.replaceAll(':','').toLowerCase()!==pin||!root.ca||root.subject!==root.issuer||!root.verify(root.publicKey)||
    now.getTime()<Date.parse(root.validFrom)||now.getTime()>=Date.parse(root.validTo))throw unavailable()
  return root.toString()
}

function database(url:string|undefined,login:string|undefined,expectedLogin:string,ca:string,mode:'institutional'|'fixture'):InstitutionDatabaseConfig{
  if(!url||login!==expectedLogin)throw unavailable()
  const target=new URL(url)
  if(!['postgres:','postgresql:'].includes(target.protocol)||decodeURIComponent(target.username)!==expectedLogin||!target.password||
    !/^[A-Za-z0-9_-]{43}$/.test(decodeURIComponent(target.password))||!/^\/[A-Za-z0-9_-]{1,80}$/.test(target.pathname)||target.search||target.hash||
    (mode==='institutional'?!/^[a-z0-9.-]+[.]railway[.]internal$/i.test(target.hostname):!target.hostname.endsWith('.invalid')))throw unavailable()
  return {url,loginRole:expectedLogin,endpoint:target.hostname+':'+(target.port||'5432')+target.pathname,ca}
}

function assertDistinctTransport(env:InstitutionEnvironment,key:ArchiveSigningKey){
  const encoded=Buffer.from(key.secret).toString('base64url')
  if([env.FINSER_MFIN_REFERENCE_SECRET,env.FINSER_MFIN_PROVIDER_RECEIPT_SEAL_KEY].includes(encoded))throw unavailable()
  if(env.FINSER_MFIN_CHANNEL_KEYS_JSON){
    const channels:unknown=JSON.parse(env.FINSER_MFIN_CHANNEL_KEYS_JSON)
    if(!channels||typeof channels!=='object'||Array.isArray(channels))throw unavailable()
    for(const value of Object.values(channels)){
      if(!value||typeof value!=='object'||value.id===key.id||value.secret===encoded)throw unavailable()
    }
  }
  if(env.FINSER_MFIN_VAULT_KEYS_JSON){
    const vault:unknown=JSON.parse(env.FINSER_MFIN_VAULT_KEYS_JSON)
    if(!vault||typeof vault!=='object'||!('keys' in vault)||!vault.keys||typeof vault.keys!=='object'||Array.isArray(vault.keys))throw unavailable()
    if(Object.hasOwn(vault.keys,key.id)||Object.values(vault.keys).includes(encoded))throw unavailable()
  }
}

export type ArchiveInstitutionConfiguration={runtime:InstitutionDatabaseConfig;writer:InstitutionDatabaseConfig;transportKey:ArchiveSigningKey;originKeyId:string;originPublicKey:KeyObject;
  approved:{caseRef:string;scopeRef:string;actorRef:string;referralRef:string;operatorKeyId:string;operatorFingerprint:string}}

export function parseArchiveInstitutionConfiguration(env:InstitutionEnvironment,mode:'institutional'|'fixture',now=new Date()):ArchiveInstitutionConfiguration|null{
  if(env.FINSER_MFIN_CONSENT_ARCHIVE_ENABLED!=='true')return null
  try{
    if(mode==='institutional'&&env.FINSER_MFIN_PUBLIC_ORIGIN!=='https://finserpay.com'||mode==='fixture'&&!env.FINSER_MFIN_PUBLIC_ORIGIN?.endsWith('.invalid'))return null
    const approved={caseRef:env.FINSER_MFIN_ARCHIVE_CASE_REF,scopeRef:env.FINSER_MFIN_ARCHIVE_SCOPE_REF,actorRef:env.FINSER_MFIN_ARCHIVE_ACTOR_REF,
      referralRef:env.FINSER_MFIN_ARCHIVE_REFERRAL_REF,operatorKeyId:env.FINSER_MFIN_ARCHIVE_OPERATOR_KEY_ID,operatorFingerprint:env.FINSER_MFIN_ARCHIVE_OPERATOR_FINGERPRINT}
    const transportId=env.FINSER_MFIN_ARCHIVE_TRANSPORT_KEY_ID,originKeyId=env.FINSER_MFIN_ARCHIVE_ORIGIN_ISSUER_KEY_ID,pem=env.FINSER_MFIN_ARCHIVE_ORIGIN_PUBLIC_KEY_PEM
    if(!opaque('',approved.caseRef)||!opaque('V',approved.scopeRef)||!opaque('O',approved.actorRef)||!referral(approved.referralRef)||!keyId(approved.operatorKeyId)||!hex(approved.operatorFingerprint)||
      !keyId(transportId)||!keyId(originKeyId)||new Set([transportId,originKeyId,approved.operatorKeyId]).size!==3||
      !pem||pem.length>512||!/^-----BEGIN PUBLIC KEY-----[\r\n]+[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----$/.test(pem.trim()))return null
    const originPublicKey=createPublicKey(pem),transportKey={id:transportId,secret:secretBytes(env.FINSER_MFIN_ARCHIVE_TRANSPORT_KEY)}
    if(originPublicKey.type!=='public'||originPublicKey.asymmetricKeyType!=='ed25519')return null
    assertDistinctTransport(env,transportKey)
    const ca=verifiedRoot(env.FINSER_MFIN_PG_CA_PEM,env.FINSER_MFIN_EXPECTED_PG_CA_SHA256,now)
    const runtime=database(env.FINSER_MFIN_RUNTIME_DATABASE_URL,env.FINSER_MFIN_RUNTIME_LOGIN_ROLE,runtimeLogin,ca,mode)
    const writer=database(env.FINSER_MFIN_ARCHIVE_WRITER_DATABASE_URL,env.FINSER_MFIN_ARCHIVE_WRITER_LOGIN_ROLE,writerLogin,ca,mode)
    if(runtime.endpoint!==writer.endpoint||new URL(runtime.url).password===new URL(writer.url).password)return null
    return {runtime,writer,transportKey,originKeyId,originPublicKey,approved:{caseRef:approved.caseRef,scopeRef:approved.scopeRef,actorRef:approved.actorRef,
      referralRef:approved.referralRef,operatorKeyId:approved.operatorKeyId,operatorFingerprint:approved.operatorFingerprint}}
  }catch{return null}
}

const defaultFactory:InstitutionPoolFactory=config=>new Pool(config) as unknown as ReturnType<InstitutionPoolFactory>

/** Exact institutional runtime reader role, additionally checks the actual encrypted server connection. */
export function createArchiveCaseReader(config:InstitutionDatabaseConfig,factory:InstitutionPoolFactory=defaultFactory,diagnostic?:ArchiveDiagnostic):SqlPool{
  const base=createInstitutionScopedPool(config,'finser_movil_capture_runtime',factory,{requireTlsBeforeRole:true,onTlsCheck:verified=>diagnostic?.(verified?'reader-tls-verified':'reader-tls-rejected')})
  return {async connect(){
    let client:SqlClient
    try{client=await base.connect()}catch(error){diagnostic?.('reader-connect-error',error);throw unavailable()}
    try{
      const checked=await client.query<{role:string;login:string;archiveWriter:boolean}>('SELECT current_user::text AS role,session_user::text AS login,pg_has_role(session_user,\'finser_movil_consent_archive_writer\',\'MEMBER\') AS "archiveWriter"')
      if(checked.rows[0]?.role!=='finser_movil_capture_runtime'||checked.rows[0]?.login!==config.loginRole||checked.rows[0]?.archiveWriter!==false){diagnostic?.('reader-check-rejected');throw unavailable()}
      diagnostic?.('reader-ready')
      return client
    }catch(error){diagnostic?.('reader-connect-error',error);client.release();throw unavailable()}
  }}
}

/** Separate dedicated LOGIN with TLS certificate and hostname validation plus an exact sole NOLOGIN membership. */
export function createArchiveWriterPool(config:InstitutionDatabaseConfig,factory:InstitutionPoolFactory=defaultFactory,diagnostic?:ArchiveDiagnostic):SqlPool{
  const pool=factory({connectionString:config.url,ssl:{rejectUnauthorized:true,ca:config.ca},max:2,connectionTimeoutMillis:5_000,idleTimeoutMillis:30_000,
    application_name:writerRole,options:'-c timezone=UTC -c statement_timeout=10000 -c lock_timeout=5000'})
  return {async connect(){
    let client:Awaited<ReturnType<ReturnType<InstitutionPoolFactory>['connect']>>
    try{client=await pool.connect()}catch(error){diagnostic?.('writer-connect-error',error);throw unavailable()}
    try{
      await client.query('RESET ROLE')
      const {rows:[login]}=await client.query(`SELECT session_user::text AS login,r.rolcanlogin AND NOT(r.rolinherit OR r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication) AS limited,
        (SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()) AS encrypted,pg_has_role(session_user,$1,'MEMBER') AS member,
        (SELECT count(*)=1 FROM pg_auth_members m WHERE m.member=r.oid) AS sole FROM pg_catalog.pg_roles r WHERE r.rolname=session_user`,[writerRole])
      if(login?.login!==config.loginRole||login.limited!==true||login.encrypted!==true||login.member!==true||login.sole!==true){diagnostic?.('writer-login-rejected');throw unavailable()}
      await client.query('SET ROLE finser_movil_consent_archive_writer')
      const {rows:[role]}=await client.query(`SELECT current_user::text AS role,NOT(r.rolcanlogin OR r.rolinherit OR r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication) AS limited,
        row_security_active('finser_movil_capture.consent_archive_entry') AS active,has_table_privilege(current_user,'finser_movil_capture.consent_archive_entry','SELECT') AS readable,
        has_table_privilege(current_user,'finser_movil_capture.consent_archive_entry','INSERT') AS appendable,
        NOT has_table_privilege(current_user,'finser_movil_capture.consent_archive_entry','UPDATE,DELETE,TRUNCATE') AS immutable
        FROM pg_catalog.pg_roles r WHERE r.rolname=current_user`)
      if(role?.role!==writerRole||role.limited!==true||role.active!==true||role.readable!==true||role.appendable!==true||role.immutable!==true){diagnostic?.('writer-role-rejected');throw unavailable()}
      diagnostic?.('writer-ready')
      const wrapped:SqlClient={query:async<T extends Record<string,unknown>>(sql:string,parameters?:readonly unknown[])=>{const result=await client.query(sql,parameters);return {rows:result.rows as T[],rowCount:result.rowCount}},release:()=>client.release()}
      return wrapped
    }catch(error){diagnostic?.('writer-connect-error',error);client.release(true);throw unavailable()}
  }}
}
