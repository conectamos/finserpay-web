import { createHash, X509Certificate } from 'node:crypto'
import { Pool } from 'pg'
import { createPersistentFinserFlowFixtureService, fixtureScope, type FinserFlowFixtureService } from './finser-flow-fixture-service'
import { createPgFixtureStore, FIXTURE_DATABASE, FIXTURE_ROLE } from './finser-flow-fixture-store'

const prefix='FINSER_MFIN_WHATSAPP_FLOW_FIXTURE_'
type Environment=Record<string,string|undefined>
function key(raw:string|undefined){
  if(!raw||!/^[-_A-Za-z0-9]{43}$/.test(raw))return null
  const bytes=Buffer.from(raw,'base64url');return bytes.length===32&&bytes.toString('base64url')===raw&&!bytes.every(b=>b===0)?bytes:null
}
export function parseFixtureDatabaseConfiguration(env:Environment,now:Date){
  if(env[prefix+'ENABLED']!=='true'||env[prefix+'APPROVED']!=='true'||env[prefix+'ORIGIN']!=='https://finserpay.com')return null
  try{
    const expiresAt=env[prefix+'EXPIRES_AT']??'',until=Date.parse(expiresAt)
    if(!Number.isFinite(until)||new Date(until).toISOString()!==expiresAt||until<=now.getTime()||until-now.getTime()>24*60*60_000)return null
    const scope=fixtureScope({version:1,fixtureOnly:true,caseRef:env[prefix+'CASE_REF'],requestRef:env[prefix+'REQUEST_REF'],recipientRef:env[prefix+'RECIPIENT_REF']})
    const url=new URL(env[prefix+'DATABASE_URL']??'')
    const mode=env[prefix+'DATABASE_MODE']??'dedicated-database',scoped=mode==='scoped-schema'
    const database=scoped?env[prefix+'DATABASE_NAME']??'':FIXTURE_DATABASE
    if(!['dedicated-database','scoped-schema'].includes(mode)||!(/^[A-Za-z0-9_-]{1,80}$/.test(database))||
      scoped&&(database===FIXTURE_DATABASE||url.hostname!==env[prefix+'DATABASE_HOST']||!url.hostname.endsWith('.railway.internal'))||
      !['postgres:','postgresql:'].includes(url.protocol)||url.pathname!=='/'+database||decodeURIComponent(url.username)!==FIXTURE_ROLE||
      !url.password||!url.hostname||url.search||url.hash)return null
    const ca=env[prefix+'PG_CA_PEM']??'',expected=env[prefix+'PG_CA_SHA256']??''
    const certificate=new X509Certificate(ca)
    if(!certificate.ca||!certificate.verify(certificate.publicKey)||certificate.issuer!==certificate.subject||
      Date.parse(certificate.validFrom)>now.getTime()||Date.parse(certificate.validTo)<=now.getTime()||
      !/^[a-f0-9]{64}$/.test(expected)||createHash('sha256').update(certificate.raw).digest('hex')!==expected||
      ca.replace(/\r\n/g,'\n').trim()!==certificate.toString().trim())return null
    const token=key(env[prefix+'TOKEN_KEY']),data=key(env[prefix+'DATA_KEY']),receipt=key(env[prefix+'RECEIPT_KEY'])
    if(!token||!data||!receipt||new Set([token.toString('hex'),data.toString('hex'),receipt.toString('hex')]).size!==3)return null
    return {scope,keys:{token,data,receipt},expiresAt,store:{database,scoped},pg:{host:url.hostname,port:url.port?Number(url.port):5432,database,user:FIXTURE_ROLE,password:decodeURIComponent(url.password),ssl:{ca:certificate.toString(),rejectUnauthorized:true},max:2,connectionTimeoutMillis:3000,statement_timeout:4000,query_timeout:5000,application_name:'finser-flow-fixture'}}
  }catch{return null}
}
let singleton:{configurationDigest:string;service:FinserFlowFixtureService;pool:Pool}|null=null
export async function getFinserFlowFixtureService(env:Environment=process.env):Promise<FinserFlowFixtureService|null>{
  const config=parseFixtureDatabaseConfiguration(env,new Date())
  if(!config)return null
  const configurationDigest=createHash('sha256').update(JSON.stringify(config)).digest('hex')
  if(singleton&&singleton.configurationDigest===configurationDigest)return singleton.service
  // No connection is made until an authenticated, scoped service operation.
  if(singleton){await singleton.pool.end();singleton=null}
  const pool=new Pool(config.pg)
  pool.on('error',()=>{})
  const service=createPersistentFinserFlowFixtureService({store:createPgFixtureStore(pool,config.store),keys:config.keys,allowedScope:config.scope})
  singleton={configurationDigest,service,pool};return service
}
