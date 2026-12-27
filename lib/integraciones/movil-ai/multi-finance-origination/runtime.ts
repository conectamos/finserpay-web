import {X509Certificate} from 'node:crypto'
import {Pool,type PoolConfig} from 'pg'
import type {SqlClient,SqlPool} from '../postgres-store'
import type {InstitutionEnvironment,InstitutionPoolFactory} from '../institutional-server-config'
import {base64Key,exact,hex,keyId} from '../holder-data-intake/service'
import {MULTI_FINANCE_INITIAL_ACT as act} from '../holder-data-intake/initial-multi-finance-consent'
import {MULTI_FINANCE_PRIVACY_NOTICE as notice} from './privacy-notice'
import {createOriginationService,originationTokenHash,validOriginationAuthority} from './service'
import {createOriginationHandlers,disabledOriginationHandlers,type OriginationServiceResolver} from './http'
import {createPostgresOriginationStore,createPostgresOriginationScopeResolver,type OriginationStoreScope} from './store'
import {originationChannels,type OriginationKeys} from './transport'

const loginRole='finser_movil_origination_writer_login',writerRole='finser_movil_origination_writer'
const unavailable=()=>Error('Originación no disponible.')
type OriginationConfiguration={origin:string;keys:OriginationKeys;tokenKey:Buffer;encryptionKey:Buffer;encryptionKeyId:string;databaseUrl:string;ca:string;excludedCaseRef:string|undefined}

function secret(value:unknown){const bytes=base64Key(value);if(!bytes)throw unavailable();return bytes}
function verifiedRoot(pem:string|undefined,pin:string|undefined,now:Date){
  if(!pem||pem.length>65536||!pin||!Number.isFinite(now.getTime()))throw unavailable()
  const fingerprint=pin.replaceAll(':','').toLowerCase()
  if(!hex(fingerprint)||!/^-----BEGIN CERTIFICATE-----[\r\n]+[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----$/.test(pem.trim()))throw unavailable()
  const cert=new X509Certificate(pem)
  if(cert.fingerprint256.replaceAll(':','').toLowerCase()!==fingerprint||!cert.ca||cert.subject!==cert.issuer||!cert.verify(cert.publicKey)||now.getTime()<Date.parse(cert.validFrom)||now.getTime()>=Date.parse(cert.validTo))throw unavailable()
  return cert.toString()
}

export function parseOriginationConfiguration(env:InstitutionEnvironment,now=new Date()):OriginationConfiguration|null{
  // Approval of the immutable notice is independent of the operational gates
  // and the separately registered authority of each case.
  if(env.FINSER_MFIN_ORIGINATION_ENABLED!=='true'||env.FINSER_MFIN_ORIGINATION_APPROVED!=='true'||(notice.approvedForRealClients as boolean)!==true)return null
  if(env.FINSER_MFIN_ORIGINATION_APPROVED_ACT_VERSION!==act.version||env.FINSER_MFIN_ORIGINATION_APPROVED_ACT_DIGEST!==act.digest||env.FINSER_MFIN_ORIGINATION_APPROVED_NOTICE_VERSION!==notice.version||env.FINSER_MFIN_ORIGINATION_APPROVED_NOTICE_DIGEST!==notice.digest)return null
  try{
    const origin=env.FINSER_MFIN_PUBLIC_ORIGIN;if(origin!=='https://finserpay.com')return null
    const raw=env.FINSER_MFIN_ORIGINATION_KEYS_JSON;if(!raw||raw.length>32768)return null
    const parsed:unknown=JSON.parse(raw);if(!exact(parsed,originationChannels))return null
    const keys={} as OriginationKeys
    for(const channel of originationChannels){const item=parsed[channel];if(!exact(item,['id','secret'])||!keyId(item.id))return null;keys[channel]={id:item.id,secret:secret(item.secret)}}
    const tokenKey=secret(env.FINSER_MFIN_ORIGINATION_TOKEN_KEY),encryptionKey=secret(env.FINSER_MFIN_ORIGINATION_ENCRYPTION_KEY),encryptionKeyId=env.FINSER_MFIN_ORIGINATION_ENCRYPTION_KEY_ID
    if(!keyId(encryptionKeyId)||new Set([...Object.values(keys).map(key=>key.id),encryptionKeyId]).size!==5)return null
    const newKeys=[...Object.values(keys).map(key=>Buffer.from(key.secret)),tokenKey,encryptionKey].map(key=>key.toString('base64url'))
    if(new Set(newKeys).size!==newKeys.length)return null
    const legacy=[env.FINSER_MFIN_HOLDER_DATA_TOKEN_KEY,env.FINSER_MFIN_HOLDER_DATA_ENCRYPTION_KEY,env.FINSER_MFIN_ARCHIVE_TRANSPORT_KEY,env.FINSER_MFIN_REFERENCE_SECRET,env.FINSER_MFIN_PROVIDER_RECEIPT_SEAL_KEY]
    for(const group of [env.FINSER_MFIN_HOLDER_DATA_KEYS_JSON,env.FINSER_MFIN_CHANNEL_KEYS_JSON])if(group){const values=JSON.parse(group) as Record<string,{secret:string}>;legacy.push(...Object.values(values).map(value=>value.secret))}
    if(env.FINSER_MFIN_VAULT_KEYS_JSON){const values=JSON.parse(env.FINSER_MFIN_VAULT_KEYS_JSON) as {keys:Record<string,string>};legacy.push(...Object.values(values.keys))}
    if(legacy.some(value=>value!==undefined&&newKeys.includes(value)))return null
    const databaseUrl=env.FINSER_MFIN_ORIGINATION_DATABASE_URL;if(!databaseUrl)return null
    const db=new URL(databaseUrl)
    if(!['postgres:','postgresql:'].includes(db.protocol)||decodeURIComponent(db.username)!==loginRole||!base64Key(decodeURIComponent(db.password))||!/^\/[A-Za-z0-9_-]{1,80}$/.test(db.pathname)||db.search||db.hash||!/^[-a-z0-9.]+\.railway\.internal$/i.test(db.hostname))return null
    const existing=env.FINSER_MFIN_HOLDER_DATA_DATABASE_URL
    if(existing){
      const holderDb=new URL(existing)
      if(holderDb.hostname!==db.hostname||(holderDb.port||'5432')!==(db.port||'5432')||holderDb.pathname!==db.pathname||decodeURIComponent(holderDb.password)===decodeURIComponent(db.password))return null
    }
    const ca=verifiedRoot(env.FINSER_MFIN_PG_CA_PEM,env.FINSER_MFIN_EXPECTED_PG_CA_SHA256,now)
    return {origin,keys,tokenKey,encryptionKey,encryptionKeyId,databaseUrl,ca,excludedCaseRef:env.FINSER_MFIN_ARCHIVE_CASE_REF}
  }catch{return null}
}

const defaultFactory:InstitutionPoolFactory=(config:PoolConfig)=>new Pool(config) as unknown as ReturnType<InstitutionPoolFactory>

export function createOriginationPool(config:Pick<OriginationConfiguration,'databaseUrl'|'ca'>,factory:InstitutionPoolFactory=defaultFactory):SqlPool{
  const pool=factory({connectionString:config.databaseUrl,ssl:{rejectUnauthorized:true,ca:config.ca},max:2,connectionTimeoutMillis:5000,idleTimeoutMillis:30_000,application_name:writerRole,options:'-c timezone=UTC -c statement_timeout=10000 -c lock_timeout=5000'})
  return {async connect(){
    const client=await pool.connect()
    try{
      await client.query('RESET ROLE')
      const {rows:[login]}=await client.query(`SELECT session_user::text AS login,r.rolcanlogin AND NOT(r.rolinherit OR r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication) AS limited,
        (SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()) AS encrypted,pg_has_role(session_user,$1,'MEMBER') AS member,
        (SELECT count(*)=1 FROM pg_auth_members m WHERE m.member=r.oid) AS sole FROM pg_catalog.pg_roles r WHERE r.rolname=session_user`,[writerRole])
      if(login?.login!==loginRole||login.limited!==true||login.encrypted!==true||login.member!==true||login.sole!==true)throw unavailable()
      await client.query('SET ROLE finser_movil_origination_writer')
      const {rows:[role]}=await client.query(`SELECT current_user::text AS role,NOT(r.rolcanlogin OR r.rolinherit OR r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication) AS limited,
        row_security_active('finser_movil_origination.invitation') AS invitation_rls,row_security_active('finser_movil_origination.decision') AS decision_rls,row_security_active('finser_movil_origination.capture') AS capture_rls,
        NOT has_table_privilege(current_user,'finser_movil_origination.scope_authority','SELECT,INSERT,UPDATE,DELETE,TRUNCATE') AS no_authority,
        NOT has_table_privilege(current_user,'finser_movil_origination.scope_revocation','SELECT,INSERT,UPDATE,DELETE,TRUNCATE') AS no_revocation,
        has_table_privilege(current_user,'finser_movil_origination.invitation','INSERT') AND has_table_privilege(current_user,'finser_movil_origination.decision','INSERT') AND has_table_privilege(current_user,'finser_movil_origination.capture','INSERT') AS writer,
        NOT has_table_privilege(current_user,'finser_movil_origination.capture','SELECT') AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['key_id','iv','tag','ciphertext']) c WHERE has_column_privilege(current_user,'finser_movil_origination.capture',c,'SELECT')) AS no_ciphertext,
        NOT EXISTS(SELECT 1 FROM unnest(ARRAY['invitation','decision','capture']) t WHERE has_table_privilege(current_user,'finser_movil_origination.'||t,'UPDATE,DELETE,TRUNCATE')) AS immutable,
        (SELECT count(*)=3 AND bool_and(NOT has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
          AND NOT has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))
          FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname='finser_movil_capture' AND c.relkind IN ('r','p')
            AND c.relname IN ('holder_intake_invitation','holder_intake_submission','consent_archive_entry')) AS no_legacy,
        (SELECT count(*)=2 AND bool_and(NOT has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
          AND NOT has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))
          FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname='public' AND c.relkind IN ('r','p')
            AND c.relname IN ('CreditoBorrador','DataCreditoAssessment')) AS no_credit
        FROM pg_catalog.pg_roles r WHERE r.rolname=current_user`)
      if(role?.role!==writerRole||role.limited!==true||role.invitation_rls!==true||role.decision_rls!==true||role.capture_rls!==true||role.no_authority!==true||role.no_revocation!==true||role.writer!==true||role.no_ciphertext!==true||role.immutable!==true||role.no_legacy!==true||role.no_credit!==true)throw unavailable()
      const wrapped:SqlClient={query:async<T extends Record<string,unknown>>(sql:string,parameters?:readonly unknown[])=>{const result=await client.query(sql,parameters);return {rows:result.rows as T[],rowCount:result.rowCount}},release:()=>client.release()}
      return wrapped
    }catch{client.release(true);throw unavailable()}
  }}
}

export function createOriginationRuntime(env:InstitutionEnvironment,options:{clock?:()=>Date;factory?:InstitutionPoolFactory}={}){
  const clock=options.clock??(()=>new Date()),config=parseOriginationConfiguration(env,clock())
  if(!config)return disabledOriginationHandlers()
  try{
    const pool=createOriginationPool(config,options.factory),scopes=createPostgresOriginationScopeResolver(pool)
    const scopedService=(scope:OriginationStoreScope|null)=>{
      if(!scope||!validOriginationAuthority(scope)||!hex(scope.authorityDigest)||scope.caseRef===config.excludedCaseRef||scope.actVersion!==act.version||scope.actDigest!==act.digest||scope.noticeVersion!==notice.version||scope.noticeDigest!==notice.digest)return null
      return createOriginationService({enabled:true,store:createPostgresOriginationStore(pool,scope),scope,origin:config.origin,tokenKey:config.tokenKey,encryptionKey:config.encryptionKey,encryptionKeyId:config.encryptionKeyId,clock})
    }
    const resolver:OriginationServiceResolver={
      async invite(input,now){
        // The HTTP layer passes a validated, HMAC-authenticated invitation.
        return scopedService(await scopes.invite(input.caseRef,input.authorityDigest,now))
      },
      async token(token,now){return scopedService(await scopes.token(originationTokenHash(token),now))},
      async status(input,now){return scopedService(await scopes.status(input.caseRef,input.requestRef,input.inviteReceiptRef,now))},
    }
    return createOriginationHandlers({enabled:true,origin:config.origin,resolver,keys:config.keys,clock})
  }catch{return disabledOriginationHandlers()}
}

export const multiFinanceOriginationRuntime=createOriginationRuntime(process.env)
