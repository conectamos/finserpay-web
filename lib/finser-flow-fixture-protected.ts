import { randomBytes } from 'node:crypto'
import { fixtureRequiredSample,fixtureReferenceSample,type FinserFlowFixtureService } from './finser-flow-fixture-service'
import { fixtureRequestOrigin,readFixtureBody } from './finser-flow-fixture-institution'

const path='/api/mfin/flow-fixture/protected'
const privacyHeaders={'cache-control':'private, no-store, max-age=0','referrer-policy':'no-referrer','x-content-type-options':'nosniff','x-robots-tag':'noindex, nofollow','content-security-policy':"default-src 'none'; frame-ancestors 'none'"}
const deny=(status:number)=>new Response(null,{status,headers:privacyHeaders})
const isRecord=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value)
const exact=(record:Record<string,unknown>,keys:readonly string[])=>Object.keys(record).length===keys.length&&keys.every(key=>Object.hasOwn(record,key))
export function createFixtureProtectedHandler(options:{getService:()=>Promise<FinserFlowFixtureService|null>}){
  return async (request:Request)=>{
    if(!fixtureRequestOrigin(request,path)||request.headers.get('content-type')!=='application/json'||request.headers.get('origin')!=='https://finserpay.com')return deny(404)
    try{
      const body=await readFixtureBody(request),raw:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(body))
      if(!isRecord(raw)||typeof raw.secureToken!=='string'||!/^[-_A-Za-z0-9]{43}$/.test(raw.secureToken))return deny(400)
      const describe=raw.operation==='describe'&&exact(raw,['operation','secureToken'])
      const submit=raw.operation==='submit'&&exact(raw,['operation','secureToken','fields','holderDeclared','referencesAuthorized'])
      if(!describe&&!submit)return deny(400)
      const service=await options.getService()
      if(!service)return deny(404)
      const data=describe?await service.describeFinser(raw.secureToken):await service.submitFinser(raw.secureToken,{fields:raw.fields,holderDeclared:raw.holderDeclared,referencesAuthorized:raw.referencesAuthorized})
      return Response.json(data,{status:200,headers:privacyHeaders})
    }catch{return deny(409)}
  }
}

export function protectedFixturePage(){
  const nonce=randomBytes(18).toString('base64url')
  const examples=JSON.stringify({...fixtureRequiredSample,...fixtureReferenceSample,clienteDepartamento:'ANTIOQUIA',clienteCiudad:'Medellín'})
  const html=`<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Formulario de laboratorio · FINSER PAY</title>
<style nonce="${nonce}">
*{box-sizing:border-box}body{font:16px system-ui,sans-serif;color:#122b3d;background:#edf3f8;margin:0}main{max-width:720px;margin:2rem auto;background:white;border:1px solid #d9e3ea;border-radius:16px;padding:2rem}h1{font-size:1.7rem;margin:0 0 .6rem}h2{font-size:1.05rem}.note{background:#e3f3f8;border-radius:8px;padding:1rem;color:#124660}.fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(235px,1fr));gap:1rem}label{display:block;margin:.35rem 0}input:not([type=checkbox]),select{width:100%;margin:.35rem 0;padding:.8rem;border:1px solid #9aaebd;border-radius:7px;font:inherit}button{margin:.7rem .5rem .7rem 0;border:0;border-radius:8px;background:#16667b;color:white;padding:.85rem 1rem;font-weight:650;cursor:pointer}button.secondary{background:#e3eef3;color:#123748}button:disabled{opacity:.5}#status{min-height:1.4rem;color:#124660}small{color:#526673}
</style></head><body><main><h1>Completa tu formulario de prueba</h1><p class="note">Laboratorio FINSER PAY y MOVIL AI · Solo datos ficticios. Usa los datos de demostración. Esta prueba no consulta DataCrédito, verifica identidad ni crea una solicitud de crédito.</p>
<p id="status" role="status" aria-live="polite">Cargando los campos pendientes…</p><form id="form" hidden><h2>Campos pendientes</h2><div id="fields" class="fields"></div><p><label><input type="checkbox" id="refs"> Incorporar referencias familiares ficticias de forma voluntaria</label></p><div id="reference-fields" class="fields" hidden></div><p><label><input type="checkbox" id="declare" required> Confirmo que todos los datos son ficticios y que deseo completar esta prueba.</label></p><button type="button" id="fill" class="secondary">Cargar datos ficticios</button><button type="submit" id="submit">Enviar datos pendientes</button></form><small>No se muestran valores ya aportados en WhatsApp o FINSER.</small></main>
<script nonce="${nonce}">
'use strict';(async()=>{const status=document.getElementById('status'),form=document.getElementById('form'),fields=document.getElementById('fields'),references=document.getElementById('reference-fields'),refs=document.getElementById('refs'),declare=document.getElementById('declare'),submit=document.getElementById('submit');
const token=location.hash.slice(1);history.replaceState(null,'',location.pathname);const samples=${examples};let pending=[],optional=[];
const updateStatus=(text)=>status.textContent=text;const unavailable=()=>{form.hidden=true;updateStatus('El formulario ficticio no está disponible. Revisa la invitación con Nicolás.');};
const call=async(body)=>{const response=await fetch('/api/mfin/flow-fixture/protected',{method:'POST',headers:{'content-type':'application/json'},cache:'no-store',credentials:'omit',redirect:'error',body:JSON.stringify({...body,secureToken:token})});if(!response.ok)throw Error('unavailable');return response.json();};
const render=(container,list)=>{container.replaceChildren();for(const item of list){const label=document.createElement('label');label.textContent=item.label;const input=item.type==='select'?document.createElement('select'):document.createElement('input');input.name=item.name;input.required=true;input.autocomplete='off';if(item.type==='select'){const blank=new Option('Seleccionar','');input.add(blank);for(const option of item.options??[])input.add(new Option(option.label,option.value))}else{input.type=item.type;if(item.maxlength)input.maxLength=item.maxlength;if(item.pattern)input.pattern=item.pattern}label.append(input);container.append(label);}};
if(!/^[-_A-Za-z0-9]{43}$/.test(token)){unavailable();return;}
try{const data=await call({operation:'describe'});if(data.status==='received'){updateStatus('Datos ficticios recibidos. Expediente pendiente de revisión oficial.');return;}pending=data.fields;optional=data.optionalReferences;render(fields,pending);render(references,[]);updateStatus(data.receivedCount+' campos ya incorporados · '+data.remainingCount+' pendientes');form.hidden=false;}catch{unavailable();return;}
refs.addEventListener('change',()=>{references.hidden=!refs.checked;render(references,refs.checked?optional:[]);});
document.getElementById('fill').addEventListener('click',()=>{for(const item of [...pending,...(refs.checked?optional:[])]){const input=form.elements.namedItem(item.name);if(input)input.value=samples[item.name]??'';}});
form.addEventListener('submit',async(event)=>{event.preventDefault();if(!declare.checked)return;const result={};for(const item of [...pending,...(refs.checked?optional:[])])result[item.name]=form.elements.namedItem(item.name).value;submit.disabled=true;try{const data=await call({operation:'submit',fields:result,holderDeclared:true,referencesAuthorized:refs.checked});form.reset();fields.replaceChildren();references.replaceChildren();form.hidden=true;updateStatus(data.receivedCount+' campos ficticios recibidos · 0 pendientes. Nicolás puede revisar el estado. No se hizo otra evaluación.');}catch{updateStatus('Usa únicamente los datos ficticios de demostración. Verifica los campos pendientes o la vigencia.');}finally{submit.disabled=false;}});})();</script></body></html>`
  return new Response(html,{status:200,headers:{...privacyHeaders,'content-type':'text/html; charset=utf-8','content-security-policy':`default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'`}})
}
