import { randomBytes } from 'node:crypto'
import { continuationPath, type createContinuationService } from './continuation-service'
import { signMfinDelivery, type MfinSigningKey } from './authenticated-envelope'

type Service=ReturnType<typeof createContinuationService>
export const continuationIssuePath='/api/mfin/internal/continuation'
const headers={'Cache-Control':'private, no-store, max-age=0','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
  'X-Frame-Options':'DENY','Cross-Origin-Resource-Policy':'same-origin','Permissions-Policy':'camera=(), microphone=(), geolocation=()'}
const deny=(status=404)=>Response.json({status:'unavailable'},{status,headers:{...headers,'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"}})
function json(value:unknown){return Response.json(value,{headers:{...headers,'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"}})}
async function body(request:Request):Promise<Record<string,unknown>|null>{
  if(!request.body||request.headers.get('content-type')!=='application/json')return null
  const max=8192,declared=request.headers.get('content-length');if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>max))return null
  const reader=request.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});let total=0,raw=''
  try{while(true){const part=await reader.read();if(part.done)break;total+=part.value.byteLength;if(total>max)return null;raw+=decoder.decode(part.value,{stream:true})}
    raw+=decoder.decode();const parsed:unknown=JSON.parse(raw)
    return parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?parsed as Record<string,unknown>:null
  }catch{return null}finally{await reader.cancel().catch(()=>{})}
}

/** Mounted only with a separately approved FINSER holder-session verifier. No client claims confer authority. */
export function createContinuationHttpHandlers(options:{enabled?:boolean;origin:string;service:Service;authenticateHolder:(request:Request)=>Promise<unknown|null>}){
  const origin=new URL(options.origin),enabled=options.enabled===true
  if(origin.protocol!=='https:'||origin.origin!==options.origin)throw Error('Origen de continuación inválido.')
  const allowed=(request:Request)=>{const url=new URL(request.url);return url.origin===origin.origin&&url.pathname===continuationPath&&!url.search&&!url.hash}
  async function GET(request:Request){
    if(!enabled||request.method!=='GET'||!allowed(request))return deny()
    const nonce=randomBytes(18).toString('base64')
    const html=`<!doctype html><html lang="es-CO"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>FINSER PAY · Completar datos</title><style nonce="${nonce}">
    :root{font-family:system-ui,sans-serif;color:#18201f;background:#f5f6f5}body{margin:0}main{max-width:520px;margin:auto;padding:24px}article{background:white;padding:24px;border-radius:14px;border:1px solid #dce2df}h1{font-size:24px}p{line-height:1.5;color:#505c58}label{display:block;font-weight:600;margin:16px 0 6px}input{box-sizing:border-box;width:100%;padding:12px;font:inherit;border:1px solid #bfc8c4;border-radius:6px}button{font:inherit;font-weight:700;width:100%;margin-top:24px;padding:14px;border:0;border-radius:7px;color:#fff;background:#18201f}button:disabled{opacity:.5}a{color:#075e54}
    </style></head><body><main><article><strong>FINSER PAY</strong><h1>Completa tus datos pendientes</h1><p>El formulario protegido corresponde a tu solicitud existente. Solo te pediremos los campos que siguen pendientes. No compartas datos personales en WhatsApp.</p><p>Completar estos campos no realiza otra consulta ni aprueba una venta. Consulta nuestra <a href="https://finserpay.com/politica-privacidad" target="_blank" rel="noopener noreferrer">política de privacidad</a>.</p><form id="form" autocomplete="off" hidden><div id="fields"></div><button type="submit" id="send" disabled>Guardar datos protegidos</button></form><p role="status" id="status" aria-live="polite">Comprobando acceso protegido…</p><noscript>Activa JavaScript para utilizar el formulario. Los datos solo se envían mediante el canal protegido de FINSER PAY.</noscript></article></main>
    <script nonce="${nonce}">(()=>{'use strict';const form=document.getElementById('form'),fields=document.getElementById('fields'),button=document.getElementById('send'),status=document.getElementById('status');let token=location.hash.slice(1);history.replaceState(null,'',location.pathname);let definitions=[];const fail=()=>{status.textContent='No fue posible completar el acceso protegido. Confirma tu identidad o solicita un nuevo acceso a FINSER PAY.';};const post=async payload=>{const response=await fetch(location.pathname,{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});const result=await response.json();if(!response.ok)throw Error('unavailable');return result};if(!/^[A-Za-z0-9_-]{43}$/.test(token)){fail();return}post({action:'describe',token}).then(data=>{if(!Array.isArray(data.fields)||!data.fields.length)throw Error('unavailable');definitions=data.fields;for(const f of definitions){if(!['date','tel','email','text'].includes(f.type)||typeof f.field!=='string'||typeof f.label!=='string')throw Error('unavailable');const l=document.createElement('label'),i=document.createElement('input');l.textContent=f.label;l.htmlFor=f.field;i.id=f.field;i.name=f.field;i.type=f.type;i.maxLength=f.maxLength;i.required=true;i.autocomplete='off';if(f.type==='tel'){i.inputMode='numeric';i.pattern='[0-9]{10}'}fields.append(l,i)}form.hidden=false;button.disabled=false;status.textContent='Completa únicamente los campos indicados.'}).catch(fail);form.addEventListener('submit',async e=>{e.preventDefault();if(!token||button.disabled)return;button.disabled=true;const values={};for(const f of definitions)values[f.field]=document.getElementById(f.field).value;try{const result=await post({action:'submit',token,values});if(result.status!=='received')throw Error('unavailable');token='';form.reset();form.hidden=true;status.textContent=result.clientDataComplete?'Datos recibidos en FINSER PAY. El equipo verificará los siguientes pasos.':'Datos recibidos. Nicolás continuará la revisión de los requisitos pendientes.'}catch{fail();button.disabled=false}})})();</script></body></html>`
    return new Response(html,{headers:{...headers,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':`default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`}})
  }
  async function POST(request:Request){
    if(!enabled||request.method!=='POST'||!allowed(request))return deny()
    if(request.headers.get('origin')!==origin.origin||request.headers.get('sec-fetch-site')!== 'same-origin'&&request.headers.has('sec-fetch-site'))return deny(403)
    try{
      const principal=await options.authenticateHolder(request);if(!principal)return deny(403)
      const data=await body(request);if(!data)return deny(400)
      if(data.action==='describe'&&Object.keys(data).length===2&&Object.hasOwn(data,'token')){
        const requested=await options.service.describe(data.token,principal);return requested?json(requested):deny(403)
      }
      if(data.action==='submit'&&Object.keys(data).length===3&&Object.hasOwn(data,'token')&&Object.hasOwn(data,'values')){
        const receipt=await options.service.submit(data.token,data.values,principal)
        return receipt?json({status:'received',clientDataComplete:receipt.clientDataComplete,remainingFieldCount:receipt.remainingFieldCount}):deny(403)
      }
      return deny(400)
    }catch{return deny(409)}
  }
  return {GET,POST}
}

/** Tool entrypoint for an authenticated, scope-bound Nicolás service. Only opaque references enter. */
export function createContinuationIssueHandler(options:{enabled?:boolean;origin:string;service:Service;
  responseKey:()=>MfinSigningKey|null;now?:()=>Date;
  authenticateOperator:(input:{request:Request;payload:{caseRef:string;draftRef:string;requestRef:string;continuationRef:string}})=>Promise<unknown|null>}){
  const origin=new URL(options.origin)
  if(origin.protocol!=='https:'||origin.origin!==options.origin)throw Error('Origen institucional inválido.')
  return async(request:Request)=>{
    if(options.enabled!==true)return deny()
    try{
      const url=new URL(request.url)
      if(request.method!=='POST'||url.origin!==origin.origin||url.pathname!==continuationIssuePath||url.search||url.hash)return deny()
      // Preserve the original signed bytes for the separately provisioned institutional authenticator.
      const parsed=await body(request.clone())
      if(!parsed||Object.keys(parsed).length!==4||typeof parsed.caseRef!=='string'||!/^MFIN-[a-f0-9]{32}$/.test(parsed.caseRef)||
        typeof parsed.draftRef!=='string'||!/^MFIN-B-[a-f0-9]{32}$/.test(parsed.draftRef)||typeof parsed.requestRef!=='string'||!/^MFIN-E-[a-f0-9]{32}$/.test(parsed.requestRef)||
        typeof parsed.continuationRef!=='string'||!/^MFIN-N-[a-f0-9]{32}$/.test(parsed.continuationRef))return deny(400)
      const payload={caseRef:parsed.caseRef,draftRef:parsed.draftRef,requestRef:parsed.requestRef,continuationRef:parsed.continuationRef}
      const principal=await options.authenticateOperator({request,payload});if(!principal)return deny(403)
      // Provision the response key before the issue operation so an unavailable signer cannot cause a send.
      const key=options.responseKey();if(!key||key.secret.byteLength!==32||!/^[a-zA-Z0-9_-]{1,64}$/.test(key.id))return deny(503)
      const outcome=await options.service.issue(payload,principal)
      const response=signMfinDelivery({channel:'finser-continuation-receipt-to-movil',path:continuationIssuePath},key,{
        caseRef:payload.caseRef,draftRef:payload.draftRef,requestRef:payload.requestRef,continuationRef:payload.continuationRef,
        status:outcome.status,fields:outcome.fields??[],unsupportedFields:outcome.unsupportedFields??[],delivery:outcome.delivery??null,
      },(options.now??(()=>new Date()))())
      response.headers.set('cache-control','no-store');response.headers.set('referrer-policy','no-referrer')
      return new Response(new Uint8Array(response.body),{status:200,headers:response.headers})
    }catch{return deny(409)}
  }
}
