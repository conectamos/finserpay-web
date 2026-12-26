import { createConsentArchiveHandler } from './consent-archive'
import { createConsentArchivePost } from './consent-archive-http'
import { createConsentArchiveOriginVerifier } from './consent-archive-origin-attestation'
import { createConsentArchiveCaseVerifier } from './consent-archive-case-authority'
import { createPostgresConsentArchiveStore } from './consent-archive-postgres-store'
import { createArchiveCaseReader, createArchiveWriterPool, parseArchiveInstitutionConfiguration } from './consent-archive-server-config'
import { createArchiveDiagnostic,type ArchiveDiagnostic } from './consent-archive-diagnostics'
import type { InstitutionEnvironment, InstitutionPoolFactory } from '../institutional-server-config'

/** The singleton builds lazy pools only after the dedicated archive config passes.
 * No credit provider, customer notification, old consent registration or draft mutation is wired. */
export function createArchiveInstitutionPost(env:InstitutionEnvironment,options:{mode?:'institutional'|'fixture';poolFactory?:InstitutionPoolFactory;now?:()=>Date;diagnostic?:ArchiveDiagnostic}={}){
  const clock=options.now??(()=>new Date()),mode=options.mode??'institutional'
  const disabled=createConsentArchivePost({enabled:false,handler:{async handle(){return {status:'disabled'}}}})
  const config=parseArchiveInstitutionConfiguration(env,mode,clock())
  if(!config)return disabled
  try{
    const diagnostic=options.diagnostic??(mode==='institutional'?createArchiveDiagnostic():undefined)
    const runtime=createArchiveCaseReader(config.runtime,options.poolFactory,diagnostic)
    const pool={async connect(){const db=await runtime.connect();return {async query<T>(sql:string,parameters:readonly unknown[]){
      const result=await db.query(sql,parameters);return {rows:result.rows as T[]}
    },release:()=>db.release()}}}
    const authority={verifyOriginal:createConsentArchiveOriginVerifier({mode,issuerKeyId:config.originKeyId,publicKey:config.originPublicKey,now:clock}),
      verifyCase:createConsentArchiveCaseVerifier({mode,enabled:true,pool,approved:config.approved,now:clock,diagnostic})}
    const store=createPostgresConsentArchiveStore(createArchiveWriterPool(config.writer,options.poolFactory,diagnostic),diagnostic)
    const handler=createConsentArchiveHandler({enabled:true,mode,authority,store,now:clock,diagnostic,
      resolveTransportKey:id=>id===config.transportKey.id?{id,secret:Uint8Array.from(config.transportKey.secret)}:null})
    return createConsentArchivePost({enabled:true,handler,diagnostic})
  }catch{return disabled}
}

export const consentArchivePOST=createArchiveInstitutionPost(process.env)
