import {randomBytes} from 'node:crypto'
import {renderHolderForm} from '../holder-data-intake/form'
import {MULTI_FINANCE_INITIAL_ACT} from '../holder-data-intake/initial-multi-finance-consent'
import {base64Key,exact} from '../holder-data-intake/service'
import {boundedJsonBody} from '../holder-data-intake/transport'
import {MULTI_FINANCE_PRIVACY_NOTICE} from './privacy-notice'
import {createOriginationService,originationInvitePath,originationPath,originationStatusPath,parseOriginationInvite,parseOriginationStatusRequest,type OriginationInvite,type OriginationStatusRequest} from './service'
import {originationChannels,signOriginationDelivery,verifyOriginationDelivery,type OriginationKeys} from './transport'

type Service=ReturnType<typeof createOriginationService>
export interface OriginationServiceResolver{
  invite(input:OriginationInvite,now:string):Promise<Service|null>
  token(token:string,now:string):Promise<Service|null>
  status(input:OriginationStatusRequest,now:string):Promise<Service|null>
}
const headers={'Cache-Control':'private, no-store, max-age=0','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','X-Robots-Tag':'noindex, nofollow','Cross-Origin-Resource-Policy':'same-origin','Permissions-Policy':'camera=(), microphone=(), geolocation=()','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"}
const deny=(status=404)=>Response.json({status:'unavailable'},{status,headers})

function canonicalAuthority(host:string,expected:URL){
  if(!host||/[\s,\/\\?#@%]/.test(host))return false
  try{const parsed=new URL(`https://${host}`);return parsed.host===expected.host&&!parsed.username&&!parsed.password}catch{return false}
}
function routeAllowed(request:Request,expected:URL,path:string,method:string,browser:boolean){
  try{
    const url=new URL(request.url)
    if(request.method!==method||url.pathname!==path||url.search||url.hash||url.username||url.password||!['http:','https:'].includes(url.protocol))return false
    const host=request.headers.get('host'),forwardedHost=request.headers.get('x-forwarded-host'),forwardedProto=request.headers.get('x-forwarded-proto')
    if(host!==null&&!canonicalAuthority(host,expected)||forwardedHost!==null&&!canonicalAuthority(forwardedHost,expected)||forwardedProto!==null&&forwardedProto!=='https')return false
    if(url.origin===expected.origin)return true
    return host!==null&&canonicalAuthority(host,expected)&&(!browser||forwardedProto==='https')
  }catch{return false}
}

export function disabledOriginationHandlers(){
  const handler=async(_request:Request)=>deny()
  return {formGET:handler,formPOST:handler,invitePOST:handler,statusPOST:handler}
}

export function createOriginationHandlers(config:{enabled:boolean;origin:string;keys:OriginationKeys;clock?:()=>Date}&({service:Service;resolver?:never}|{resolver:OriginationServiceResolver;service?:never})){
  const now=config.clock??(()=>new Date()),expected=new URL(config.origin)
  if(expected.protocol!=='https:'||expected.origin!==config.origin)throw Error('Origen no disponible.')
  const allowed=(request:Request,path:string,method:string,browser=false)=>config.enabled&&routeAllowed(request,expected,path,method,browser)
  const services:OriginationServiceResolver=config.resolver??{invite:async()=>config.service??null,token:async()=>config.service??null,status:async()=>config.service??null}
  async function formGET(request:Request){
    if(!allowed(request,originationPath,'GET',true))return deny()
    const nonce=randomBytes(18).toString('base64')
    const form=renderHolderForm(nonce,MULTI_FINANCE_INITIAL_ACT,MULTI_FINANCE_PRIVACY_NOTICE)
    return new Response(form,{headers:{...headers,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':`default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`}})
  }
  async function formPOST(request:Request){
    if(!allowed(request,originationPath,'POST',true))return deny()
    if(request.headers.get('origin')!==config.origin||request.headers.has('sec-fetch-site')&&request.headers.get('sec-fetch-site')!=='same-origin')return deny(403)
    try{
      const bytes=await boundedJsonBody(request,8192);if(!bytes)return deny(400)
      const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes),data=JSON.parse(text);if(JSON.stringify(data)!==text)return deny(400)
      if(exact(data,['action','token'])&&data.action==='describe'){
        if(typeof data.token!=='string'||!base64Key(data.token))return deny(403)
        const service=await services.token(data.token,now().toISOString())
        const result=service?await service.describe(data.token):null;return result?Response.json(result,{headers}):deny(403)
      }
      if(exact(data,['action','token','version','decision','digest','noticeVersion','noticeDigest'])&&data.action==='initial-consent'){
        if(typeof data.token!=='string'||!base64Key(data.token))return deny(403)
        const service=await services.token(data.token,now().toISOString())
        const result=service?await service.recordInitialConsent(data.token,data.version,data.decision,data.digest,data.noticeVersion,data.noticeDigest):null
        return result?Response.json(result,{headers}):deny(403)
      }
      if(exact(data,['action','token','fields','holderDeclared','referencesAuthorized'])&&data.action==='submit'){
        if(typeof data.token!=='string'||!base64Key(data.token))return deny(403)
        const service=await services.token(data.token,now().toISOString())
        const result=service?await service.submit(data.token,data.fields,data.holderDeclared,data.referencesAuthorized):null
        return result?Response.json(result,{headers}):deny(422)
      }
      return deny(400)
    }catch{return deny(403)}
  }
  async function invitePOST(request:Request){
    if(!allowed(request,originationInvitePath,'POST'))return deny()
    try{
      const body=await boundedJsonBody(request);if(!body)return deny(400)
      const requestChannel=originationChannels[0],responseChannel=originationChannels[1]
      const input=verifyOriginationDelivery(requestChannel,config.keys[requestChannel],request.headers,body,parseOriginationInvite,now())
      if(!input)return deny(403)
      const service=await services.invite(input,now().toISOString())
      const result=service?await service.invite(input):null;if(!result)return deny(409)
      const signed=signOriginationDelivery(responseChannel,config.keys[responseChannel],result,now())
      return new Response(new Uint8Array(signed.body),{status:200,headers:{...headers,...Object.fromEntries(signed.headers)}})
    }catch{return deny(403)}
  }
  async function statusPOST(request:Request){
    if(!allowed(request,originationStatusPath,'POST'))return deny()
    try{
      const body=await boundedJsonBody(request);if(!body)return deny(400)
      const requestChannel=originationChannels[2],responseChannel=originationChannels[3]
      const input=verifyOriginationDelivery(requestChannel,config.keys[requestChannel],request.headers,body,parseOriginationStatusRequest,now())
      if(!input)return deny(403)
      const service=await services.status(input,now().toISOString())
      const result=service?await service.status(input):null;if(!result)return deny(409)
      const signed=signOriginationDelivery(responseChannel,config.keys[responseChannel],result,now())
      return new Response(new Uint8Array(signed.body),{status:200,headers:{...headers,...Object.fromEntries(signed.headers)}})
    }catch{return deny(403)}
  }
  return {formGET,formPOST,invitePOST,statusPOST}
}
