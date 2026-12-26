import { archiveEndpoint, type ArchiveDelivery } from './consent-archive-transport'
import type { ArchiveResult } from './consent-archive'
import type { ArchiveDiagnostic } from './consent-archive-diagnostics'

const maxBody=24_576
const reply=(status:number,body:Record<string,unknown>)=>Response.json(body,{status,headers:{'cache-control':'no-store'}})
type ArchiveHandler={handle(delivery:ArchiveDelivery):Promise<ArchiveResult>}

async function readBoundedBody(request:Request):Promise<Uint8Array|null>{
  const length=request.headers.get('content-length')
  if(length&&(!/^\d+$/.test(length)||Number(length)>maxBody))return null
  const reader=request.body?.getReader()
  if(!reader)return null
  const parts:Uint8Array[]=[];let size=0
  try{
    for(;;){
      const next=await reader.read()
      if(next.done)break
      size+=next.value.byteLength
      if(size>maxBody){await reader.cancel();return null}
      parts.push(next.value)
    }
    if(size<2||length&&size!==Number(length))return null
    return Buffer.concat(parts,size)
  }catch{return null}
  finally{reader.releaseLock()}
}

/** Candidate route adapter. No Next route is mounted by this package. */
export function createConsentArchivePost(config:{enabled?:boolean;handler:ArchiveHandler;diagnostic?:ArchiveDiagnostic}){
  return async function archivePost(request:Request):Promise<Response>{
    if(config.enabled!==true)return reply(503,{code:'CONSENT_ARCHIVE_DISABLED'})
    try{
      const intended=request.headers.get('x-mfin-channel')===archiveEndpoint.channel&&/^[A-Za-z0-9_-]{1,64}$/.test(request.headers.get('x-mfin-key-id')??'')
      const url=new URL(request.url)
      if(request.method!=='POST'||url.pathname!==archiveEndpoint.path||url.search||url.hash){if(intended)config.diagnostic?.('http-route-rejected');return reply(404,{code:'CONSENT_ARCHIVE_UNAVAILABLE'})}
      const body=await readBoundedBody(request)
      if(!body){if(intended)config.diagnostic?.('http-body-rejected');return reply(400,{code:'CONSENT_ARCHIVE_INVALID'})}
      const result=await config.handler.handle({method:'POST',path:archiveEndpoint.path,headers:request.headers,body})
      if(result.status==='registered'||result.status==='duplicate')return reply(200,{status:result.status,archiveRef:result.archiveRef})
      return result.status==='disabled'?reply(503,{code:'CONSENT_ARCHIVE_DISABLED'}):reply(403,{code:'CONSENT_ARCHIVE_UNAVAILABLE'})
    }catch{return reply(403,{code:'CONSENT_ARCHIVE_UNAVAILABLE'})}
  }
}
