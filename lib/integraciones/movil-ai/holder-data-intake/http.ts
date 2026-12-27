import {randomBytes} from 'node:crypto'
import {renderHolderForm} from './form'
import {MULTI_FINANCE_INITIAL_ACT} from './initial-multi-finance-consent'
import {createHolderIntakeService,exact,holderInvitePath,holderPath,holderStatusPath,parseInvite,parseStatusRequest} from './service'
import {boundedJsonBody,holderChannels,signHolderDelivery,verifyHolderDelivery,type HolderKeys} from './transport'

type Service=ReturnType<typeof createHolderIntakeService>
const headers={'Cache-Control':'private, no-store, max-age=0','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','X-Robots-Tag':'noindex, nofollow','Cross-Origin-Resource-Policy':'same-origin','Permissions-Policy':'camera=(), microphone=(), geolocation=()','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"}
const deny=(status=404)=>Response.json({status:'unavailable'},{status,headers})
// Next can reconstruct Request.url from its internal listener behind Railway.
// Use the pinned public authority, never an arbitrary forwarded host as an allowlist.
function canonicalAuthority(host:string,expected:URL){
  if(!host||/[\s,\/\\?#@%]/.test(host))return false
  try{const parsed=new URL(`https://${host}`);return parsed.host===expected.host&&!parsed.username&&!parsed.password}catch{return false}
}
function matchesHolderRoute(request:Request,expected:URL,path:string,method:string,browser:boolean){
  try{
    const url=new URL(request.url)
    if(request.method!==method||url.pathname!==path||url.search||url.hash||url.username||url.password||!['http:','https:'].includes(url.protocol))return false
    const host=request.headers.get('host'),forwardedHost=request.headers.get('x-forwarded-host'),forwardedProto=request.headers.get('x-forwarded-proto')
    if(host!==null&&!canonicalAuthority(host,expected)||forwardedHost!==null&&!canonicalAuthority(forwardedHost,expected)||forwardedProto!==null&&forwardedProto!=='https')return false
    if(url.origin===expected.origin)return true
    // A forwarded host cannot substitute for the actual request Host. Machine
    // routes authenticate the exact method/path and body with their own HMAC;
    // the browser route additionally requires an externally HTTPS request.
    return host!==null&&canonicalAuthority(host,expected)&&(!browser||forwardedProto==='https')
  }catch{return false}
}

export function createHolderIntakeHandlers(config:{enabled?:boolean;origin:string;service:Service;keys:HolderKeys;clock?:()=>Date}){
  const now=config.clock??(()=>new Date()),enabled=config.enabled===true
  const expected=new URL(config.origin)
  if(expected.protocol!=='https:'||expected.origin!==config.origin)throw Error('Origen protegido no disponible.')
  const allowed=(r:Request,path:string,method:string,browser=false)=>matchesHolderRoute(r,expected,path,method,browser)
  async function formGET(request:Request){
    if(!enabled||!allowed(request,holderPath,'GET',true))return deny()
    const nonce=randomBytes(18).toString('base64')
    const form=config.service.multiFinanceInitialConsentEnabled?renderHolderForm(nonce,MULTI_FINANCE_INITIAL_ACT):renderHolderForm(nonce)
    return new Response(form,{headers:{...headers,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':`default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`}})
  }
  async function formPOST(request:Request){
    if(!enabled||!allowed(request,holderPath,'POST',true))return deny()
    if(request.headers.get('origin')!==config.origin||request.headers.has('sec-fetch-site')&&request.headers.get('sec-fetch-site')!=='same-origin')return deny(403)
    try{const bytes=await boundedJsonBody(request,8192);if(!bytes)return deny(400)
      const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes),data=JSON.parse(text);if(JSON.stringify(data)!==text)return deny(400)
      if(exact(data,['action','token'])&&data.action==='describe'){const result=await config.service.describe(data.token);return result?Response.json(result,{headers}):deny(403)}
      if(config.service.multiFinanceInitialConsentEnabled&&exact(data,['action','token','version','decision','digest'])&&data.action==='initial-consent'){
        const result=await config.service.recordInitialConsent(data.token,data.version,data.decision,data.digest)
        return result?Response.json(result,{headers}):deny(403)
      }
      if(exact(data,['action','token','fields','holderDeclared','referencesAuthorized'])&&data.action==='submit'){
        const result=await config.service.submit(data.token,data.fields,data.holderDeclared,data.referencesAuthorized)
        return result?Response.json(result,{headers}):deny(422)
      }return deny(400)
    }catch{return deny(403)}
  }
  async function invitePOST(request:Request){
    if(!enabled||!allowed(request,holderInvitePath,'POST'))return deny()
    try{const body=await boundedJsonBody(request);if(!body)return deny(400)
      const requestChannel=holderChannels[0],responseChannel=holderChannels[1],input=verifyHolderDelivery(requestChannel,config.keys[requestChannel],request.headers,body,parseInvite,now())
      if(!input)return deny(403);const result=await config.service.invite(input);if(!result)return deny(409)
      const signed=signHolderDelivery(responseChannel,config.keys[responseChannel],result,now())
      return new Response(new Uint8Array(signed.body),{status:200,headers:{...headers,...Object.fromEntries(signed.headers)}})
    }catch{return deny(403)}
  }
  async function statusPOST(request:Request){
    if(!enabled||!allowed(request,holderStatusPath,'POST'))return deny()
    try{const body=await boundedJsonBody(request);if(!body)return deny(400)
      const requestChannel=holderChannels[2],responseChannel=holderChannels[3],input=verifyHolderDelivery(requestChannel,config.keys[requestChannel],request.headers,body,parseStatusRequest,now())
      if(!input)return deny(403);const result=await config.service.status(input);if(!result)return deny(409)
      const signed=signHolderDelivery(responseChannel,config.keys[responseChannel],result,now())
      return new Response(new Uint8Array(signed.body),{status:200,headers:{...headers,...Object.fromEntries(signed.headers)}})
    }catch{return deny(403)}
  }
  return {formGET,formPOST,invitePOST,statusPOST}
}
