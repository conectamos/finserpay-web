import {randomBytes} from 'node:crypto'
import {COLOMBIA_DEPARTMENT_OPTIONS} from '../../../colombia-locations'
import {createHolderIntakeService,exact,holderInvitePath,holderPath,holderStatusPath,parseInvite,parseStatusRequest} from './service'
import {boundedJsonBody,holderChannels,signHolderDelivery,verifyHolderDelivery,type HolderKeys} from './transport'

type Service=ReturnType<typeof createHolderIntakeService>
const headers={'Cache-Control':'private, no-store, max-age=0','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','X-Robots-Tag':'noindex, nofollow','Cross-Origin-Resource-Policy':'same-origin','Permissions-Policy':'camera=(), microphone=(), geolocation=()','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"}
const deny=(status=404)=>Response.json({status:'unavailable'},{status,headers})
const textEscape=(v:string)=>v.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!))
type Option={value:string;label:string}
type Field={name:string;label:string;type:string;maxlength?:number;options?:Option[];pattern?:string}
const choice=(name:string,label:string,options:Option[]):Field=>({name,label,type:'select',options})
const field=(name:string,label:string,type='text',maxlength=180,pattern?:string):Field=>({name,label,type,maxlength,pattern})
const phone=(name:string,label:string)=>field(name,label,'tel',10,'[0-9]{10}')
const simple=(...values:string[]):Option[]=>values.map(value=>({value,label:value}))
const personal:Field[]=[field('clientePrimerNombre','Primer nombre','text',80),field('clientePrimerApellido','Primer apellido','text',80),choice('clienteTipoDocumento','Tipo de documento',[{value:'CEDULA_DE_CIUDADANIA',label:'Cédula de ciudadanía'},{value:'CEDULA_DE_EXTRANJERIA',label:'Cédula de extranjería'},{value:'PASAPORTE',label:'Pasaporte'},{value:'PPT',label:'Permiso por protección temporal'}]),field('clienteDocumento','Número de documento','text',15,'[0-9]{5,15}'),field('clienteFechaExpedicion','Fecha de expedición','date',10),field('clienteFechaNacimiento','Fecha de nacimiento','date',10)]
const contact:Field[]=[phone('clienteTelefono','Celular con WhatsApp'),field('clienteCorreo','Correo electrónico','email',180),choice('clienteDepartamento','Departamento',[...COLOMBIA_DEPARTMENT_OPTIONS]),field('clienteCiudad','Ciudad o municipio','text',90),choice('clienteGenero','Género',[{value:'MASCULINO',label:'Masculino'},{value:'FEMENINO',label:'Femenino'},{value:'OTRO',label:'Otro'},{value:'PREFIERO_NO_DECIR',label:'Prefiero no decirlo'}]),choice('clienteEstadoCivil','Estado civil',[{value:'SOLTERO',label:'Soltero(a)'},{value:'CASADO',label:'Casado(a)'},{value:'UNION_LIBRE',label:'Unión libre'},{value:'SEPARADO',label:'Separado(a)'},{value:'DIVORCIADO',label:'Divorciado(a)'},{value:'VIUDO',label:'Viudo(a)'}]),choice('clienteEstrato','Estrato',simple('1','2','3','4','5','6')),field('clienteDireccion','Dirección completa','text',220)]
const references:Field[]=[field('referenciaFamiliar1Nombre','Nombre completo de la primera referencia'),field('referenciaFamiliar1Parentesco','Parentesco','text',80),phone('referenciaFamiliar1Telefono','Celular de la primera referencia'),field('referenciaFamiliar2Nombre','Nombre completo de la segunda referencia'),field('referenciaFamiliar2Parentesco','Parentesco','text',80),phone('referenciaFamiliar2Telefono','Celular de la segunda referencia')]
function renderField(f:Field){const attrs=`id="${f.name}" name="${f.name}" required autocomplete="off"`;return `<label for="${f.name}">${textEscape(f.label)}</label>${f.type==='select'?`<select ${attrs}><option value="">Selecciona</option>${f.options!.map(o=>`<option value="${textEscape(o.value)}">${textEscape(o.label)}</option>`).join('')}</select>`:`<input ${attrs} type="${f.type}" maxlength="${f.maxlength}"${f.pattern?` pattern="${f.pattern}" inputmode="numeric"`:''}>`}`}
const formHtml=(nonce:string)=>`<!doctype html><html lang="es-CO"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>FINSER PAY · Tus datos</title><style nonce="${nonce}">
:root{font-family:system-ui,sans-serif;color:#151a21;background:#f5f6f4;color-scheme:light}*{box-sizing:border-box}body{margin:0}main{max-width:560px;margin:auto;padding:24px 16px 40px}article{background:#fff;padding:24px;border-radius:12px;border:1px solid #d8dee5;box-shadow:0 4px 14px rgba(16,24,40,.05)}header{padding:8px 0 20px;font-size:21px;font-weight:800;letter-spacing:-.5px}header b{color:#517612}h1{font-size:24px;line-height:1.3;margin:0 0 12px}p{line-height:1.5;color:#626660;font-size:15px}fieldset{border:0;margin:20px 0;padding:0;border-top:1px solid #d8dee5}legend{font-weight:700;padding:0 8px 0 0}label{display:block;font-size:14px;font-weight:600;margin:16px 0 6px}input:not([type=checkbox]),select{background:#fff;width:100%;padding:12px 10px;font:inherit;border:1px solid #bfc8c4;border-radius:8px;color:#151a21;min-height:44px}input:focus,select:focus,button:focus{outline:2px solid #7ca613;outline-offset:2px}.check{display:flex;gap:10px;align-items:flex-start;font-weight:400;line-height:1.5;font-size:15px}.check input{width:20px;height:20px;flex:none;accent-color:#7ca613}button{font:inherit;font-weight:700;width:100%;margin-top:20px;padding:14px;border:0;border-radius:8px;color:#151a21;background:#b7e63d;min-height:48px}button:disabled{opacity:.5}a{color:#237f0b}#status{font-weight:600;padding:12px;border-radius:8px;background:#f2f9df;color:#151a21}form[hidden],fieldset[hidden]{display:none}
</style></head><body><main><header>FINSER <b>PAY</b></header><article><h1>Completa tus datos</h1><p>Comparte tu información en este formulario de FINSER PAY para revisar los datos de tu solicitud existente. Se guardará de forma protegida, pendiente de verificar tu identidad.</p><p>Este paso no realiza una nueva consulta a DataCrédito, no aprueba financiación ni formaliza una compra. Consulta la <a href="https://finserpay.com/politica-privacidad" target="_blank" rel="noopener noreferrer">política de privacidad</a>.</p><form id="form" autocomplete="off" hidden><fieldset><legend>Datos personales</legend>${personal.map(renderField).join('')}</fieldset><fieldset><legend>Contacto y ubicación</legend>${contact.map(renderField).join('')}</fieldset><label class="check"><input type="checkbox" id="refAuthorized"><span>Confirmo que cuento con autorización de mis dos referencias familiares para compartir estos datos con FINSER PAY para revisar mi solicitud.</span></label><fieldset id="refs" hidden disabled><legend>Referencias familiares</legend>${references.map(renderField).join('')}</fieldset><label class="check"><input type="checkbox" id="holder" required><span>Declaro ser titular de los datos y autorizo guardarlos para revisar y completar mi solicitud existente. Entiendo que FINSER PAY comprobará mi identidad y los datos antes de usar la información.</span></label><button id="send" type="submit" disabled>Enviar datos protegidos</button></form><p id="status" role="status" aria-live="polite">Comprobando acceso protegido…</p><noscript>Activa JavaScript para completar los datos.</noscript></article></main><script nonce="${nonce}">(()=>{'use strict';let token=location.hash.slice(1);history.replaceState(null,'',location.pathname);const form=document.getElementById('form'),button=document.getElementById('send'),status=document.getElementById('status'),refs=document.getElementById('refs'),auth=document.getElementById('refAuthorized');const post=async body=>{const r=await fetch(location.pathname,{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});if(!r.ok)throw Error('unavailable');return r.json()};const inaccessible=()=>{status.textContent='El acceso no está disponible. Solicita a Nicolás un nuevo enlace protegido.'};if(!/^[A-Za-z0-9_-]{43}$/.test(token)){inaccessible();return}auth.addEventListener('change',()=>{refs.hidden=!auth.checked;refs.disabled=!auth.checked;if(!auth.checked)for(const input of refs.querySelectorAll('input,select'))input.value=''});post({action:'describe',token}).then(data=>{if(data.status!=='waiting')throw Error('unavailable');form.hidden=false;button.disabled=false;status.textContent='Completa tus datos en este formulario.'}).catch(inaccessible);form.addEventListener('submit',async e=>{e.preventDefault();if(button.disabled||!token||!form.reportValidity())return;button.disabled=true;const fields=Object.fromEntries(new FormData(form).entries());try{const data=await post({action:'submit',token,fields,holderDeclared:document.getElementById('holder').checked,referencesAuthorized:auth.checked});if(data.status!=='received')throw Error('unavailable');token='';form.reset();form.hidden=true;status.textContent='Datos recibidos de forma protegida. Nicolás continuará la revisión cuando se verifique tu identidad.'}catch{status.textContent='No se pudo confirmar el registro. Verifica los datos o pide a Nicolás que confirme el estado antes de reintentar.';button.disabled=false}})})();</script></body></html>`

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
    return new Response(formHtml(nonce),{headers:{...headers,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':`default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`}})
  }
  async function formPOST(request:Request){
    if(!enabled||!allowed(request,holderPath,'POST',true))return deny()
    if(request.headers.get('origin')!==config.origin||request.headers.has('sec-fetch-site')&&request.headers.get('sec-fetch-site')!=='same-origin')return deny(403)
    try{const bytes=await boundedJsonBody(request,8192);if(!bytes)return deny(400)
      const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes),data=JSON.parse(text);if(JSON.stringify(data)!==text)return deny(400)
      if(exact(data,['action','token'])&&data.action==='describe'){const result=await config.service.describe(data.token);return result?Response.json(result,{headers}):deny(403)}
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
