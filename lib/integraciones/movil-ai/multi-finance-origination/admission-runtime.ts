import {createHash,createPublicKey} from 'node:crypto'
import {Pool,type PoolConfig} from 'pg'
import type {InstitutionEnvironment,InstitutionPoolFactory} from '../institutional-server-config'
import type {SqlClient,SqlPool} from '../postgres-store'
import {base64Key,hex,keyId} from '../holder-data-intake/service'
import {MULTI_FINANCE_INITIAL_ACT as act} from '../holder-data-intake/initial-multi-finance-consent'
import {MULTI_FINANCE_PRIVACY_NOTICE as notice} from './privacy-notice'
import {parseOriginationConfiguration} from './runtime'
import {createOriginationAdmissionHandler,disabledOriginationAdmission,type AdmissionSettings,type AdmissionResult} from './admission'
import type {OriginationSigningKey} from './transport'
import {ORIGINATION_SCOPE_DOCUMENT_PINS,registerVerifiedOriginationScope} from '../../../../scripts/movil-ai-mfin/register-origination-scope.mjs'

const registrarLogin='finser_movil_origination_scope_registrar_login',registrar='finser_movil_origination_scope_registrar'
const unavailable=()=>Error('Admisión no disponible.')
const opaqueCase=(value:unknown):value is string=>typeof value==='string'&&/^MFIN-[a-f0-9]{32}$/.test(value)
type AdmissionConfiguration={origin:string;settings:AdmissionSettings;receiptKey:OriginationSigningKey;databaseUrl:string;ca:string}

export function parseOriginationAdmissionConfiguration(env:InstitutionEnvironment,now=new Date()):AdmissionConfiguration|null{
  if(env.FINSER_MFIN_ORIGINATION_ADMISSION_ENABLED!=='true')return null
  const originator=parseOriginationConfiguration(env,now)
  if(!originator)return null
  if(ORIGINATION_SCOPE_DOCUMENT_PINS.actVersion!==act.version||ORIGINATION_SCOPE_DOCUMENT_PINS.actDigest!==act.digest||
    ORIGINATION_SCOPE_DOCUMENT_PINS.noticeVersion!==notice.version||ORIGINATION_SCOPE_DOCUMENT_PINS.noticeDigest!==notice.digest)return null
  try{
    const databaseUrl=env.FINSER_MFIN_ORIGINATION_SCOPE_REGISTRAR_DATABASE_URL
    if(!databaseUrl)return null
    const target=new URL(databaseUrl),writer=new URL(originator.databaseUrl),password=decodeURIComponent(target.password)
    if(!['postgres:','postgresql:'].includes(target.protocol)||decodeURIComponent(target.username)!==registrarLogin||!base64Key(password)||
      target.hostname!==writer.hostname||(target.port||'5432')!==(writer.port||'5432')||target.pathname!==writer.pathname||target.search||target.hash)return null
    const otherPasswords=Object.entries(env).filter(([name,value])=>value&&(name==='DATABASE_URL'||name.endsWith('_DATABASE_URL'))&&name!=='FINSER_MFIN_ORIGINATION_SCOPE_REGISTRAR_DATABASE_URL')
      .map(([,value])=>decodeURIComponent(new URL(value!).password))
    if(otherPasswords.includes(password)||[...Object.values(originator.keys).map(key=>Buffer.from(key.secret)),originator.tokenKey,originator.encryptionKey].some(value=>value.toString('base64url')===password))return null
    const issuerKeyId=env.FINSER_MFIN_ORIGINATION_SCOPE_ISSUER_KEY_ID,issuerPublicKeyPem=env.FINSER_MFIN_ORIGINATION_SCOPE_ISSUER_PUBLIC_KEY_PEM,
      issuerPublicKeySha256=env.FINSER_MFIN_ORIGINATION_SCOPE_ISSUER_PUBLIC_KEY_SHA256
    if(!keyId(issuerKeyId)||!issuerPublicKeyPem||issuerPublicKeyPem.length>8192||/PRIVATE KEY/.test(issuerPublicKeyPem)||!issuerPublicKeyPem.includes('-----BEGIN PUBLIC KEY-----')||!hex(issuerPublicKeySha256))return null
    const issuer=createPublicKey(issuerPublicKeyPem)
    if(issuer.asymmetricKeyType!=='ed25519'||createHash('sha256').update(issuer.export({type:'spki',format:'der'})).digest('hex')!==issuerPublicKeySha256)return null
    const excludedRaw=env.FINSER_MFIN_ORIGINATION_LEGACY_EXCLUDED_CASE_REFS_JSON
    if(!excludedRaw||excludedRaw.length>32768||!opaqueCase(originator.excludedCaseRef))return null
    const excluded:unknown=JSON.parse(excludedRaw)
    if(!Array.isArray(excluded)||!excluded.length||!excluded.every(opaqueCase)||new Set(excluded).size!==excluded.length||!excluded.includes(originator.excludedCaseRef))return null
    return {origin:originator.origin,databaseUrl,ca:originator.ca,receiptKey:originator.keys['finser-multi-finance-status-to-movil'],
      settings:{enabled:true,issuerKeyId,issuerPublicKeyPem,issuerPublicKeySha256,legacyExcludedCaseRefs:excluded}}
  }catch{return null}
}

const defaultFactory:InstitutionPoolFactory=(config:PoolConfig)=>new Pool(config) as unknown as ReturnType<InstitutionPoolFactory>
export function createOriginationRegistrarPool(config:Pick<AdmissionConfiguration,'databaseUrl'|'ca'>,factory:InstitutionPoolFactory=defaultFactory):SqlPool{
  const pool=factory({connectionString:config.databaseUrl,ssl:{rejectUnauthorized:true,ca:config.ca},max:2,connectionTimeoutMillis:5000,idleTimeoutMillis:30_000,
    application_name:registrar,options:'-c timezone=UTC -c statement_timeout=10000 -c lock_timeout=5000'})
  return {async connect(){
    const client=await pool.connect()
    try{
      await client.query('RESET ROLE')
      const {rows:[login]}=await client.query(`SELECT session_user::text AS login,current_user::text AS effective,
        r.rolcanlogin AND NOT(r.rolinherit OR r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication) AS limited,
        EXISTS(SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl) AS encrypted,
        (SELECT count(*)=1 AND bool_and(parent.rolname=$1 AND NOT m.admin_option AND NOT m.inherit_option AND m.set_option)
         FROM pg_auth_members m JOIN pg_roles parent ON parent.oid=m.roleid WHERE m.member=r.oid) AS membership,
        NOT has_schema_privilege(current_user,'finser_movil_origination','USAGE') AS requires_role
        FROM pg_roles r WHERE r.rolname=session_user`,[registrar])
      if(login?.login!==registrarLogin||login.effective!==registrarLogin||login.limited!==true||login.encrypted!==true||login.membership!==true||login.requires_role!==true)throw unavailable()
      await client.query('SET ROLE finser_movil_origination_scope_registrar')
      const wrapped:SqlClient={query:async<T extends Record<string,unknown>>(sql:string,parameters?:readonly unknown[])=>{
        const result=await client.query(sql,parameters);return {rows:result.rows as T[],rowCount:result.rowCount}},release:()=>client.release()}
      return wrapped
    }catch{client.release(true);throw unavailable()}
  }}
}

export function createOriginationAdmissionRuntime(env:InstitutionEnvironment,options:{clock?:()=>Date;factory?:InstitutionPoolFactory}={}){
  const clock=options.clock??(()=>new Date()),config=parseOriginationAdmissionConfiguration(env,clock())
  if(!config)return disabledOriginationAdmission()
  try{
    const pool=createOriginationRegistrarPool(config,options.factory)
    return createOriginationAdmissionHandler({enabled:true,origin:config.origin,settings:config.settings,receiptKey:config.receiptKey,clock,
      async register(grant,now){
        const client=await pool.connect()
        try{
          const result=await registerVerifiedOriginationScope((sql:string,args?:readonly unknown[])=>client.query(sql,args),grant,now)
          if(result.status!=='registered'&&result.status!=='conflict-reconcile')throw unavailable()
          return result as AdmissionResult
        }finally{client.release()}
      }})
  }catch{return disabledOriginationAdmission()}
}

export const multiFinanceOriginationAdmission=createOriginationAdmissionRuntime(process.env)
