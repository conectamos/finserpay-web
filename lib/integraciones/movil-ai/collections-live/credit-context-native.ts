import {X509Certificate} from 'node:crypto'
import type {PoolConfig} from 'pg'
import {buildCreditPaymentPlan} from '@/lib/credit-payment-plan'
import {calculateCreditEarlyPayoff} from '@/lib/credit-early-payoff'
import {parseCapitalPlanSnapshot} from '@/lib/credit-principal-payment'
import {createVerifiedHolderCreditSource,type HolderReadPort,type PlanPorts} from './credit-context'
import {createRecoverableCollectionsPool} from './resident-pool'

const role='movil_collections_identity_reader'
const prefix='FINSER_MOVIL_COLLECTIONS_IDENTITY_'
const unavailable=()=>Error('Holder context unavailable.')

type Client={query(sql:string,params?:unknown[]):Promise<{rows:unknown[]}>;release(destroy?:boolean):void}
type DriverPool={connect():Promise<Client>}
const roleQuery=`SELECT session_user::text AS login,current_user::text AS role,
 COALESCE((SELECT ssl FROM pg_catalog.pg_stat_ssl WHERE pid=pg_catalog.pg_backend_pid()),false) AS encrypted,
 (SELECT rolcanlogin AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit) FROM pg_catalog.pg_roles WHERE rolname=current_user) AS restricted,
 NOT EXISTS(SELECT FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles r ON r.oid=m.member WHERE r.rolname=current_user) AS no_memberships,
 NOT EXISTS(SELECT FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname<>'information_schema' AND c.relkind IN ('r','p','v','m','f')
    AND (has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) AS no_tables,
 NOT EXISTS(SELECT FROM pg_catalog.pg_namespace n WHERE n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND has_schema_privilege(current_user,n.oid,'CREATE')) AS no_schema_create,
 NOT EXISTS(SELECT FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
   WHERE p.prosecdef AND n.nspname NOT LIKE 'pg\\_%' ESCAPE '\\' AND n.nspname<>'information_schema'
     AND has_schema_privilege(current_user,n.oid,'USAGE') AND has_function_privilege(current_user,p.oid,'EXECUTE')
     AND NOT (n.nspname='movil_collections_identity' AND p.proname IN ('read_bundle','source_digest'))) AS no_other_definers`

type CheckedReader=HolderReadPort&{verify():Promise<boolean>}
async function verifyRole(client:Client){
  const check=(await client.query(roleQuery)).rows[0] as Record<string,unknown>|undefined
  if(!check||check.login!==role||check.role!==role||['encrypted','restricted','no_memberships','no_tables','no_schema_create','no_other_definers'].some(k=>check[k]!==true))throw unavailable()
}
type ReaderStage='connect'|'role'|'transaction'|'statement'
type ReportReaderFailure=(stage:ReaderStage,error:unknown)=>void
export function createIdentityReadPort(pool:DriverPool,scopeRef:string,birthyearEnabled=false,report?:ReportReaderFailure):CheckedReader{
  return {async verify(){const client=await pool.connect();let confirmed=false;try{await verifyRole(client);confirmed=true;return true}catch{return false}finally{client.release(!confirmed)}},async read(owner,inboundId){
    if(owner.scopeRef!==scopeRef)throw unavailable()
    let stage:ReaderStage='connect',client:Client|undefined,done=false
    try{
      client=await pool.connect()
      stage='role'
      await verifyRole(client)
      stage='transaction'
      await client.query('BEGIN READ ONLY')
      // The worker and reader use separate pools. Apply the same planning
      // policy to both, including the nested read used by source_digest.
      await client.query('SET LOCAL jit=off')
      // Reuse the same plan for the nested candidate lookup in the source
      // digest. This setting ends at COMMIT/ROLLBACK and affects no writes.
      await client.query('SET LOCAL plan_cache_mode=force_generic_plan')
      await client.query('SET LOCAL log_parameter_max_length_on_error=0')
      if(birthyearEnabled)await client.query("SELECT set_config('finser.sara_birthyear_mode',$1,true)",['v1'])
      stage='statement'
      const {rows}=await client.query(`SELECT movil_collections_identity.read_bundle($1,$2,$3,$4::uuid) AS bundle,
        movil_collections_identity.source_digest($1,$2,$3,$4::uuid) AS source_digest`,[owner.scopeRef,owner.ownerRevision,owner.proofDigest,inboundId])
      stage='transaction'
      await client.query('COMMIT');done=true
      if(rows.length!==1)return null
      const row=rows[0] as {bundle?:unknown;source_digest?:unknown}
      if(!row.bundle||typeof row.bundle!=='object'||typeof row.source_digest!=='string'||!/^[a-f0-9]{64}$/.test(row.source_digest))return null
      return {...row.bundle,nativeDigest:row.source_digest}
    }catch(error){
      report?.(stage,error)
      throw unavailable()
    }finally{
      if(client){
        if(!done)await client.query('ROLLBACK').catch(()=>undefined)
        client.release(!done)
      }
    }
  }}
}

export const officialCreditPlanPorts:PlanPorts={
  // The portal's capital and eligibility use these terms and the audited plan.
  // The mass-credit marker only splits recognized charges after capital is set.
  payoff:calculateCreditEarlyPayoff,
  build(input){
    const plan=buildCreditPaymentPlan(input)
    if(plan.estadoPago!=='AL_DIA'&&plan.estadoPago!=='MORA'&&plan.estadoPago!=='PAGADO')throw unavailable()
    return {...plan,estadoPago:plan.estadoPago}
  },
  verifyCapitalSnapshot(value){return parseCapitalPlanSnapshot(value)!==null}
}

/** Internal-only adapter, not mounted as a public route. The caller must
 * resolve the opaque inbound reference to a native UUID inside FINSER after
 * authenticating the request and the current exact owner proof. */
export function createNativeHolderCreditSource(env:NodeJS.ProcessEnv,referenceKey:Uint8Array,makePool:(config:PoolConfig)=>DriverPool=config=>createRecoverableCollectionsPool(config) as unknown as DriverPool,clock=()=>new Date(),report?:ReportReaderFailure){
  if(env[prefix+'ENABLED']!=='true'||env[prefix+'APPROVED']!=='true')return null
  try{
    const scopeRef=env[prefix+'SCOPE_REF']??'',url=new URL(env[prefix+'DATABASE_URL']??''),pem=env[prefix+'PG_CA_PEM']??''
    if(!/^MCOL-S-[a-f0-9]{32}$/.test(scopeRef)||env[prefix+'PG_ROLE']!==role||env.WHATSAPP_ATTENTION_PHONE_NUMBER_ID!=='1162059967000416'||env.WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID!=='2148284059050848')throw unavailable()
    const password=decodeURIComponent(url.password)
    if(!['postgres:','postgresql:'].includes(url.protocol)||decodeURIComponent(url.username)!==role||!/^[A-Za-z0-9_-]{43}$/.test(password)||Buffer.from(password,'base64url').toString('base64url')!==password||
      !/^[a-z0-9.-]+\.railway\.internal$/i.test(url.hostname)||!/^\/[A-Za-z0-9_-]{1,80}$/.test(url.pathname)||url.hash||url.search)throw unavailable()
    const ca=new X509Certificate(pem),pin=(env[prefix+'PG_CA_SHA256']??'').replaceAll(':','').toLowerCase(),at=clock().getTime()
    if(pem.length>65_536||!/^-----BEGIN CERTIFICATE-----[\r\n]+[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----$/.test(pem.trim())||!ca.ca||ca.subject!==ca.issuer||!ca.verify(ca.publicKey)||
      ca.fingerprint256.replaceAll(':','').toLowerCase()!==pin||at<Date.parse(ca.validFrom)||at>=Date.parse(ca.validTo))throw unavailable()
    const pool=makePool({host:url.hostname,port:Number(url.port||5432),user:role,password,database:decodeURIComponent(url.pathname.slice(1)),ssl:{rejectUnauthorized:true,ca:ca.toString()},max:2,connectionTimeoutMillis:5000,idleTimeoutMillis:30_000,statement_timeout:8000})
    const birthyearEnabled=env.FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED==='true'
    const reader=createIdentityReadPort(pool,scopeRef,birthyearEnabled,report)
    return {...createVerifiedHolderCreditSource({enabled:true,reader,canonical:officialCreditPlanPorts,referenceKey,clock,birthyearEnabled,nativeReceiptFlag:env.ATENCION_PAYMENT_RECEIPT_AUTOMATION_ENABLED==='true'}),verify:()=>reader.verify()}
  }catch{return null}
}
