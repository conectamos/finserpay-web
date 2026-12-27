import {X509Certificate} from 'node:crypto'
import {Pool,type PoolConfig} from 'pg'
import type {SqlClient,SqlPool} from '../postgres-store'
import type {InstitutionEnvironment,InstitutionPoolFactory} from '../institutional-server-config'
import {base64Key,createHolderIntakeService,exact,hex,keyId,validAuthority,type IntakeAuthority} from './service'
import {holderChannels,type HolderKeys} from './transport'
import {createHolderIntakeHandlers} from './http'
import {createPostgresIntakeStore} from './store'

const loginRole='finser_movil_holder_intake_writer_login',writerRole='finser_movil_holder_intake_writer'
const unavailable=()=>Error('Custodia de datos no disponible.')
type IntakeConfiguration={origin:string;authority:IntakeAuthority;expectedConsentRef:string;expectedConsentEventRef:string;keys:HolderKeys;tokenKey:Buffer;dataKey:Buffer;dataKeyId:string;databaseUrl:string;ca:string}
function secret(v:unknown){const bytes=base64Key(v);if(!bytes)throw unavailable();return bytes}
function verifiedRoot(pem:string|undefined,pin:string|undefined,now:Date){
  if(!pem||pem.length>65536||!pin||!Number.isFinite(now.getTime()))throw unavailable()
  const fingerprint=pin.replaceAll(':','').toLowerCase()
  if(!hex(fingerprint)||!/^-----BEGIN CERTIFICATE-----[\r\n]+[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----$/.test(pem.trim()))throw unavailable()
  const cert=new X509Certificate(pem)
  if(cert.fingerprint256.replaceAll(':','').toLowerCase()!==fingerprint||!cert.ca||cert.subject!==cert.issuer||!cert.verify(cert.publicKey)||now.getTime()<Date.parse(cert.validFrom)||now.getTime()>=Date.parse(cert.validTo))throw unavailable()
  return cert.toString()
}
export function parseHolderIntakeConfiguration(env:InstitutionEnvironment,now=new Date()):IntakeConfiguration|null{
  if(env.FINSER_MFIN_HOLDER_DATA_INTAKE_ENABLED!=='true')return null
  try{
    const origin=env.FINSER_MFIN_PUBLIC_ORIGIN;if(origin!=='https://finserpay.com')return null
    const authority:IntakeAuthority={caseRef:env.FINSER_MFIN_ARCHIVE_CASE_REF??'',scopeRef:env.FINSER_MFIN_ARCHIVE_SCOPE_REF??'',actorRef:env.FINSER_MFIN_ARCHIVE_ACTOR_REF??'',referralRef:env.FINSER_MFIN_ARCHIVE_REFERRAL_REF??'',operatorKeyId:env.FINSER_MFIN_ARCHIVE_OPERATOR_KEY_ID??'',operatorFingerprint:env.FINSER_MFIN_ARCHIVE_OPERATOR_FINGERPRINT??''}
    if(!validAuthority(authority))return null
    const expectedConsentRef=env.FINSER_MFIN_ARCHIVE_EXPECTED_CONSENT_REF,expectedConsentEventRef=env.FINSER_MFIN_ARCHIVE_EXPECTED_EVENT_REF
    if(!expectedConsentRef||!/^MFIN-C-[a-f0-9]{32}$/.test(expectedConsentRef)||!expectedConsentEventRef||!/^MFIN-E-[a-f0-9]{32}$/.test(expectedConsentEventRef))return null
    const raw=env.FINSER_MFIN_HOLDER_DATA_KEYS_JSON;if(!raw||raw.length>32768)return null
    const parsed:unknown=JSON.parse(raw);if(!exact(parsed,holderChannels))return null
    const keys={} as HolderKeys
    for(const channel of holderChannels){const item=parsed[channel];if(!exact(item,['id','secret'])||!keyId(item.id))return null;keys[channel]={id:item.id,secret:secret(item.secret)}}
    const tokenKey=secret(env.FINSER_MFIN_HOLDER_DATA_TOKEN_KEY),dataKey=secret(env.FINSER_MFIN_HOLDER_DATA_ENCRYPTION_KEY),dataKeyId=env.FINSER_MFIN_HOLDER_DATA_ENCRYPTION_KEY_ID
    if(!keyId(dataKeyId)||new Set([...Object.values(keys).map(k=>k.id),dataKeyId,authority.operatorKeyId]).size!==6)return null
    const newKeys=[...Object.values(keys).map(k=>Buffer.from(k.secret)),tokenKey,dataKey]
    if(new Set(newKeys.map(k=>k.toString('base64url'))).size!==newKeys.length)return null
    const legacy:string[]=[env.FINSER_MFIN_ARCHIVE_TRANSPORT_KEY??'',env.FINSER_MFIN_REFERENCE_SECRET??'',env.FINSER_MFIN_PROVIDER_RECEIPT_SEAL_KEY??'']
    if(env.FINSER_MFIN_CHANNEL_KEYS_JSON){const old=JSON.parse(env.FINSER_MFIN_CHANNEL_KEYS_JSON) as Record<string,{secret:string;id:string}>;legacy.push(...Object.values(old).map(value=>value.secret))}
    if(env.FINSER_MFIN_VAULT_KEYS_JSON){const old=JSON.parse(env.FINSER_MFIN_VAULT_KEYS_JSON) as {keys:Record<string,string>};legacy.push(...Object.values(old.keys))}
    if(legacy.some(v=>typeof v==='string'&&newKeys.some(k=>k.toString('base64url')===v)))return null
    const databaseUrl=env.FINSER_MFIN_HOLDER_DATA_DATABASE_URL;if(!databaseUrl)return null
    const db=new URL(databaseUrl)
    if(!['postgres:','postgresql:'].includes(db.protocol)||decodeURIComponent(db.username)!==loginRole||!base64Key(decodeURIComponent(db.password))||!/^\/[A-Za-z0-9_-]{1,80}$/.test(db.pathname)||db.search||db.hash||!/^[-a-z0-9.]+\.railway\.internal$/i.test(db.hostname))return null
    const existing=env.FINSER_MFIN_ARCHIVE_WRITER_DATABASE_URL;if(!existing)return null
    const archiveDb=new URL(existing);if(archiveDb.hostname!==db.hostname||(archiveDb.port||'5432')!==(db.port||'5432')||archiveDb.pathname!==db.pathname||decodeURIComponent(db.password)===decodeURIComponent(archiveDb.password))return null
    const ca=verifiedRoot(env.FINSER_MFIN_PG_CA_PEM,env.FINSER_MFIN_EXPECTED_PG_CA_SHA256,now)
    return {origin,authority,expectedConsentRef,expectedConsentEventRef,keys,tokenKey,dataKey,dataKeyId,databaseUrl,ca}
  }catch{return null}
}
const defaultFactory:InstitutionPoolFactory=(config:PoolConfig)=>new Pool(config) as unknown as ReturnType<InstitutionPoolFactory>
export function createHolderIntakePool(config:Pick<IntakeConfiguration,'databaseUrl'|'ca'>,factory:InstitutionPoolFactory=defaultFactory):SqlPool{
  const pool=factory({connectionString:config.databaseUrl,ssl:{rejectUnauthorized:true,ca:config.ca},max:2,connectionTimeoutMillis:5000,idleTimeoutMillis:30_000,application_name:writerRole,options:'-c timezone=UTC -c statement_timeout=10000 -c lock_timeout=5000'})
  return {async connect(){const client=await pool.connect();try{
    await client.query('RESET ROLE')
    const {rows:[login]}=await client.query(`SELECT session_user::text AS login,r.rolcanlogin AND NOT(r.rolinherit OR r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication) AS limited,
      (SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()) AS encrypted,pg_has_role(session_user,$1,'MEMBER') AS member,
      (SELECT count(*)=1 FROM pg_auth_members m WHERE m.member=r.oid) AS sole FROM pg_catalog.pg_roles r WHERE r.rolname=session_user`,[writerRole])
    if(login?.login!==loginRole||login.limited!==true||login.encrypted!==true||login.member!==true||login.sole!==true)throw unavailable()
    await client.query('SET ROLE finser_movil_holder_intake_writer')
    const {rows:[role]}=await client.query(`SELECT current_user::text AS role,NOT(r.rolcanlogin OR r.rolinherit OR r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication) AS limited,
      row_security_active('finser_movil_capture.holder_intake_invitation') AS invitation_rls,row_security_active('finser_movil_capture.holder_intake_submission') AS submission_rls,
      NOT has_table_privilege(current_user,'finser_movil_capture.consent_archive_entry','SELECT,INSERT,UPDATE,DELETE,TRUNCATE') AS no_archive,
      has_table_privilege(current_user,'finser_movil_capture.holder_intake_invitation','SELECT') AND has_table_privilege(current_user,'finser_movil_capture.holder_intake_invitation','INSERT') AS invite_write,
      NOT has_table_privilege(current_user,'finser_movil_capture.holder_intake_submission','SELECT') AND has_table_privilege(current_user,'finser_movil_capture.holder_intake_submission','INSERT')
        AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['request_ref','case_ref','ally_id','receipt_ref','field_count','received_at']) c WHERE NOT has_column_privilege(current_user,'finser_movil_capture.holder_intake_submission',c,'SELECT'))
        AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['iv','tag','key_id','ciphertext']) c WHERE has_column_privilege(current_user,'finser_movil_capture.holder_intake_submission',c,'SELECT')) AS submission_write,
      NOT has_table_privilege(current_user,'finser_movil_capture.holder_intake_invitation','UPDATE,DELETE,TRUNCATE') AND NOT has_table_privilege(current_user,'finser_movil_capture.holder_intake_submission','UPDATE,DELETE,TRUNCATE') AS immutable,
      NOT has_table_privilege(current_user,'public."CreditoBorrador"','SELECT,INSERT,UPDATE,DELETE,TRUNCATE') AS no_draft,
      NOT has_table_privilege(current_user,'public."DataCreditoAssessment"','SELECT,INSERT,UPDATE,DELETE,TRUNCATE') AS no_assessment
      FROM pg_catalog.pg_roles r WHERE r.rolname=current_user`)
    if(role?.role!==writerRole||role?.limited!==true||role.invitation_rls!==true||role.submission_rls!==true||role.no_archive!==true||role.invite_write!==true||role.submission_write!==true||role.immutable!==true||role.no_draft!==true||role.no_assessment!==true)throw unavailable()
    const wrapped:SqlClient={query:async<T extends Record<string,unknown>>(sql:string,parameters?:readonly unknown[])=>{const result=await client.query(sql,parameters);return {rows:result.rows as T[],rowCount:result.rowCount}},release:()=>client.release()};return wrapped
  }catch{client.release(true);throw unavailable()}}}
}
function disabled(){const handler=async(_request:Request)=>Response.json({status:'unavailable'},{status:404,headers:{'Cache-Control':'no-store'}});return {formGET:handler,formPOST:handler,invitePOST:handler,statusPOST:handler}}
export function createHolderIntakeRuntime(env:InstitutionEnvironment,options:{clock?:()=>Date;factory?:InstitutionPoolFactory}={}){
  const clock=options.clock??(()=>new Date()),config=parseHolderIntakeConfiguration(env,clock())
  if(!config)return disabled()
  try{const store=createPostgresIntakeStore(createHolderIntakePool(config,options.factory),config.authority)
    const service=createHolderIntakeService({enabled:true,origin:config.origin,store,authority:config.authority,expectedConsentRef:config.expectedConsentRef,expectedConsentEventRef:config.expectedConsentEventRef,tokenKey:config.tokenKey,dataKey:config.dataKey,dataKeyId:config.dataKeyId,clock})
    return createHolderIntakeHandlers({enabled:true,origin:config.origin,service,keys:config.keys,clock})
  }catch{return disabled()}
}
export const holderDataIntakeRuntime=createHolderIntakeRuntime(process.env)
