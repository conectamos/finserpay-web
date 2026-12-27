import {createHash,createPublicKey,verify,X509Certificate} from 'node:crypto'
import {checkServerIdentity} from 'node:tls'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {normalizeCaFingerprint} from './database-ca.mjs'

const schema='finser_movil_origination'
const registrar='finser_movil_origination_scope_registrar'
const registrarLogin='finser_movil_origination_scope_registrar_login'
const writerLogin='finser_movil_origination_writer_login'
const verified=new WeakSet()
const unavailable=()=>new Error('Registro administrativo de originación no disponible.')
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
const keyId=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(value)
const iso=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value
const ref=(value,kind)=>typeof value==='string'&&new RegExp(`^MFIN-${kind?kind+'-':''}[a-f0-9]{32}$`).test(value)
const scopedRef=value=>typeof value==='string'&&/^MFIN-[A-Z]-[a-f0-9]{32}$/.test(value)
const exact=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key))
const payloadKeys=['version','purpose','issuerKeyId','issuedAt','caseRef','scopeRef','actorRef','referralRef','sellerRef','allyRef','actVersion','actDigest','noticeVersion','noticeDigest','validFrom','validUntil']
const grantKeys=[...payloadKeys,'authorityDigest']
export const ORIGINATION_SCOPE_DOCUMENT_PINS=Object.freeze({
  actVersion:'finser-multientidad-v1',
  actDigest:'c67cc92ce5bec6200b5fea8e6ee30b7b9b2cbd73d5ce8097342a50571a978b6a',
  noticeVersion:'finser-originacion-multientidad-privacidad-v1',
  noticeDigest:'4fe3fd3c087285c5e833021726850025b5b6bbfbc928c7dd2b9792762a038923',
})
const sha=value=>createHash('sha256').update(value).digest('hex')

// Fixed field order is the canonical serialization. The signed digest describes
// only opaque case authority and document pins, never identity or an assessment.
export function originationScopeGrantDigest(payload){
  if(!exact(payload,payloadKeys))throw unavailable()
  return sha('FINSER-MFIN-ORIGINATION-SCOPE-DIGEST-v1\0'+JSON.stringify(payloadKeys.map(key=>payload[key])))
}
export function originationScopeGrantSigningBytes(grant){
  return Buffer.from('FINSER-MFIN-ORIGINATION-SCOPE-AUTHORITY-v1\0'+grant.authorityDigest,'utf8')
}
function active(grant,now){
  return now instanceof Date&&Number.isFinite(now.getTime())&&iso(grant.issuedAt)&&iso(grant.validFrom)&&iso(grant.validUntil)&&
    grant.issuedAt<=grant.validFrom&&Date.parse(grant.validFrom)<=now.valueOf()&&now.valueOf()<Date.parse(grant.validUntil)&&
    now.valueOf()-Date.parse(grant.issuedAt)<=15*60_000
}

/** Only an independently approved Ed25519 authority may grant a new origination case. */
export function verifyOriginationScopeGrant(envelope,settings,now=new Date()){
  if(settings?.enabled!==true||!keyId(settings.issuerKeyId)||!hex(settings.issuerPublicKeySha256)||
    typeof settings.issuerPublicKeyPem!=='string'||!settings.issuerPublicKeyPem.includes('-----BEGIN PUBLIC KEY-----')||/PRIVATE KEY/.test(settings.issuerPublicKeyPem)||
    !Array.isArray(settings.legacyExcludedCaseRefs)||settings.legacyExcludedCaseRefs.length===0||
    !settings.legacyExcludedCaseRefs.every(value=>ref(value,''))||!exact(envelope,['grant','signature']))throw unavailable()
  const {grant,signature}=envelope
  if(!exact(grant,grantKeys)||grant.version!==1||grant.purpose!=='register-new-multi-finance-origination-scope'||
    grant.issuerKeyId!==settings.issuerKeyId||!ref(grant.caseRef,'')||settings.legacyExcludedCaseRefs.includes(grant.caseRef)||
    !ref(grant.scopeRef,'V')||!ref(grant.actorRef,'O')||typeof grant.referralRef!=='string'||!/^PILOT-FINANCE-REF-AUTO-TURN-[a-f0-9]{32}$/.test(grant.referralRef)||
    !scopedRef(grant.sellerRef)||!scopedRef(grant.allyRef)||!active(grant,now)||!hex(grant.authorityDigest)||
    !Object.entries(ORIGINATION_SCOPE_DOCUMENT_PINS).every(([key,value])=>grant[key]===value)||
    typeof signature!=='string'||!/^[A-Za-z0-9_-]{86}$/.test(signature))throw unavailable()
  const payload=Object.fromEntries(payloadKeys.map(key=>[key,grant[key]]))
  if(originationScopeGrantDigest(payload)!==grant.authorityDigest)throw unavailable()
  try{
    const issuer=createPublicKey(settings.issuerPublicKeyPem),raw=Buffer.from(signature,'base64url')
    if(issuer.asymmetricKeyType!=='ed25519'||sha(issuer.export({type:'spki',format:'der'}))!==settings.issuerPublicKeySha256||
      raw.length!==64||raw.toString('base64url')!==signature||!verify(null,originationScopeGrantSigningBytes(grant),issuer,raw))throw unavailable()
  }catch{throw unavailable()}
  const result=Object.freeze({...grant})
  verified.add(result)
  return result
}

/**
 * The registrar has INSERT only. Any conflict requires a separate authorized
 * owner read-only verification of all existing fields. No duplicate is inferred
 * from the key alone, and conflicting existing records are never modified.
 */
export async function registerVerifiedOriginationScope(query,grant,now=new Date()){
  if(!verified.has(grant)||!active(grant,now))throw unavailable()
  await query('BEGIN')
  try{
    const [role]=(await query(`SELECT current_user=$1 AND session_user=$2
      AND EXISTS(SELECT 1 FROM pg_roles r WHERE r.rolname=current_user AND NOT(r.rolcanlogin OR r.rolinherit OR r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication))
      AND EXISTS(SELECT 1 FROM pg_roles r WHERE r.rolname=session_user AND r.rolcanlogin AND NOT(r.rolinherit OR r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication))
      AND (SELECT count(*)=1 AND bool_and(NOT m.admin_option) FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member WHERE r.rolname=session_user)
      AND row_security_active('${schema}.scope_authority') AND has_table_privilege(current_user,'${schema}.scope_authority','INSERT')
      AND NOT has_table_privilege(current_user,'${schema}.scope_authority','SELECT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
      AND NOT has_any_column_privilege(current_user,'${schema}.scope_authority','SELECT,UPDATE,REFERENCES')
      AND NOT EXISTS(SELECT 1 FROM pg_class t JOIN pg_namespace n ON n.oid=t.relnamespace
        WHERE n.nspname IN ('public','finser_movil_capture','finser_preinquiry','${schema}') AND t.relkind IN ('r','p')
          AND (n.nspname,t.relname) NOT IN (('${schema}','scope_authority'),('${schema}','scope_revocation'))
          AND (has_table_privilege(current_user,t.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
            OR has_any_column_privilege(current_user,t.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) AS ready`,[registrar,registrarLogin])).rows
    if(role?.ready!==true)throw unavailable()
    const result=await query(`INSERT INTO ${schema}.scope_authority(
      login_role,case_ref,scope_ref,actor_ref,referral_ref,seller_ref,ally_ref,authority_digest,act_version,act_digest,notice_version,notice_digest,valid_from,valid_until)
      SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::timestamptz,$14::timestamptz
      WHERE $13::timestamptz<=clock_timestamp() AND clock_timestamp()<$14::timestamptz AND clock_timestamp()<$15::timestamptz+interval '15 minutes'
      ON CONFLICT DO NOTHING`,[
      writerLogin,grant.caseRef,grant.scopeRef,grant.actorRef,grant.referralRef,grant.sellerRef,grant.allyRef,grant.authorityDigest,
      grant.actVersion,grant.actDigest,grant.noticeVersion,grant.noticeDigest,grant.validFrom,grant.validUntil,grant.issuedAt,
    ])
    if(result.rowCount!==0&&result.rowCount!==1)throw unavailable()
    await query('COMMIT')
    return {status:result.rowCount===1?'registered':'conflict-reconcile'}
  }catch{
    await query('ROLLBACK').catch(()=>{})
    throw unavailable()
  }
}

async function main(){
  if(process.argv.length!==3||process.argv[2]!=='--register'||process.env.FINSER_MFIN_ORIGINATION_SCOPE_REGISTRATION_ENABLED!=='true')throw unavailable()
  const env=process.env
  const chunks=[];let size=0
  for await(const part of process.stdin){size+=part.length;if(size>8192)throw unavailable();chunks.push(part)}
  const grant=verifyOriginationScopeGrant(JSON.parse(Buffer.concat(chunks).toString('utf8')),{
    enabled:true,issuerKeyId:env.FINSER_MFIN_ORIGINATION_SCOPE_ISSUER_KEY_ID,
    issuerPublicKeyPem:env.FINSER_MFIN_ORIGINATION_SCOPE_ISSUER_PUBLIC_KEY_PEM,
    issuerPublicKeySha256:env.FINSER_MFIN_ORIGINATION_SCOPE_ISSUER_PUBLIC_KEY_SHA256,
    legacyExcludedCaseRefs:JSON.parse(env.FINSER_MFIN_ORIGINATION_LEGACY_EXCLUDED_CASE_REFS_JSON??'null'),
  })
  const target=new URL(env.FINSER_MFIN_ORIGINATION_SCOPE_REGISTRAR_DATABASE_URL??'')
  if(!['postgres:','postgresql:'].includes(target.protocol)||decodeURIComponent(target.username)!==registrarLogin||!target.password||
    !/^[a-z0-9.-]+\.railway\.internal$/i.test(target.hostname)||target.search||target.hash||!/^\/[A-Za-z0-9_-]{1,80}$/.test(target.pathname))throw unavailable()
  const caPem=env.FINSER_MFIN_PG_CA_PEM
  if(typeof caPem!=='string'||Buffer.byteLength(caPem)>65536||/PRIVATE KEY/.test(caPem)||(caPem.match(/-----BEGIN CERTIFICATE-----/g)??[]).length!==1)throw unavailable()
  const ca=new X509Certificate(caPem),clock=Date.now()
  if(!ca.ca||!ca.checkIssued(ca)||!ca.verify(ca.publicKey)||Date.parse(ca.validFrom)>clock||Date.parse(ca.validTo)<=clock||
    normalizeCaFingerprint(ca.fingerprint256)!==normalizeCaFingerprint(env.FINSER_MFIN_EXPECTED_PG_CA_SHA256))throw unavailable()
  const {Client}=(await import('pg')).default
  const client=new Client({
    host:target.hostname,port:Number(target.port||5432),database:decodeURIComponent(target.pathname.slice(1)),user:registrarLogin,password:decodeURIComponent(target.password),
    ssl:{ca:ca.toString(),rejectUnauthorized:true,checkServerIdentity:(host,cert)=>host===target.hostname?checkServerIdentity(host,cert):unavailable()},
    connectionTimeoutMillis:5000,
  })
  await client.connect()
  try{
    // PostgreSQL masks pg_stat_ssl for a distinct effective NOLOGIN role. Verify
    // the authenticated login's TLS state before SET ROLE.
    const [state]=(await client.query("SELECT current_user=$1 AND session_user=$1 AND EXISTS(SELECT 1 FROM pg_stat_ssl WHERE pid=pg_backend_pid() AND ssl) AS ready",[registrarLogin])).rows
    if(state?.ready!==true)throw unavailable()
    await client.query('SET ROLE finser_movil_origination_scope_registrar')
    const result=await registerVerifiedOriginationScope((sql,args)=>client.query(sql,args),grant)
    console.log(JSON.stringify(result))
  }finally{await client.end()}
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  await main().catch(()=>{console.error('Registro administrativo de originación no disponible.');process.exitCode=1})
}
