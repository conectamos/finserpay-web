import {COLOMBIA_DEPARTMENT_CITY_OPTIONS,COLOMBIA_DEPARTMENT_OPTIONS} from '../../../colombia-locations'

type Option={value:string;label:string}
type Field={name:string;label:string;type:string;maxlength?:number;minlength?:number;options?:Option[];pattern?:string;hint?:string;wide?:boolean}
export type HolderInitialConsentAct={version:string;digest:string;text:string;recipients:readonly {id:string;name:string}[];privacyLinks:readonly {label:string;href:string}[]}
const escapeHtml=(value:string)=>value.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!))
const choice=(name:string,label:string,options:Option[]):Field=>({name,label,type:'select',options})
const field=(name:string,label:string,type='text',maxlength=180,pattern?:string):Field=>({name,label,type,maxlength,pattern})
const phone=(name:string,label:string):Field=>({...field(name,label,'tel',10,'[0-9]{10}'),hint:'10 dígitos, sin indicativo.'})
const simple=(...values:string[]):Option[]=>values.map(value=>({value,label:value}))

const personal:Field[]=[
  {...field('clientePrimerNombre','Primer nombre','text',80),minlength:2},
  {...field('clientePrimerApellido','Primer apellido','text',80),minlength:2},
  choice('clienteTipoDocumento','Tipo de documento',[{value:'CEDULA_DE_CIUDADANIA',label:'Cédula de ciudadanía'},{value:'CEDULA_DE_EXTRANJERIA',label:'Cédula de extranjería'},{value:'PASAPORTE',label:'Pasaporte'},{value:'PPT',label:'Permiso por protección temporal'}]),
  {...field('clienteDocumento','Número de documento','text',15,'[0-9]{5,15}'),hint:'Entre 5 y 15 números, sin puntos ni espacios.'},
  field('clienteFechaNacimiento','Fecha de nacimiento','date',10),
  field('clienteFechaExpedicion','Fecha de expedición','date',10),
]
const contact:Field[]=[
  phone('clienteTelefono','Celular con WhatsApp'),field('clienteCorreo','Correo electrónico','email',180),
  choice('clienteDepartamento','Departamento',[...COLOMBIA_DEPARTMENT_OPTIONS]),
  {...field('clienteCiudad','Ciudad o municipio','text',90),hint:'Puedes elegir una sugerencia o escribir tu municipio.'},
  {...field('clienteDireccion','Dirección completa','text',220),minlength:5,wide:true},
  choice('clienteGenero','Género',[{value:'MASCULINO',label:'Masculino'},{value:'FEMENINO',label:'Femenino'},{value:'OTRO',label:'Otro'},{value:'PREFIERO_NO_DECIR',label:'Prefiero no decirlo'}]),
  choice('clienteEstadoCivil','Estado civil',[{value:'SOLTERO',label:'Soltero(a)'},{value:'CASADO',label:'Casado(a)'},{value:'UNION_LIBRE',label:'Unión libre'},{value:'SEPARADO',label:'Separado(a)'},{value:'DIVORCIADO',label:'Divorciado(a)'},{value:'VIUDO',label:'Viudo(a)'}]),
  choice('clienteEstrato','Estrato',simple('1','2','3','4','5','6')),
]
const references:Field[]=[
  {...field('referenciaFamiliar1Nombre','Nombre completo'),wide:true},field('referenciaFamiliar1Parentesco','Parentesco','text',80),phone('referenciaFamiliar1Telefono','Celular de la primera referencia'),
  {...field('referenciaFamiliar2Nombre','Nombre completo'),wide:true},field('referenciaFamiliar2Parentesco','Parentesco','text',80),phone('referenciaFamiliar2Telefono','Celular de la segunda referencia'),
]

function renderField(f:Field){
  const attrs=`id="${f.name}" name="${f.name}" required autocomplete="off"${f.hint?` aria-describedby="${f.name}-hint"`:''}`
  const input=f.type==='select'?`<select ${attrs}><option value="">Selecciona una opción</option>${f.options!.map(o=>`<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`).join('')}</select>`:
    `<input ${attrs} type="${f.type}"${f.type!=='date'?` maxlength="${f.maxlength}"`:''}${f.minlength?` minlength="${f.minlength}"`:''}${f.pattern?` pattern="${f.pattern}" inputmode="numeric"`:''}${f.name==='clienteCiudad'?' list="municipios"':''}>`
  return `<div class="field${f.wide?' wide':''}"><label for="${f.name}">${escapeHtml(f.label)}</label>${input}${f.hint?`<small id="${f.name}-hint" class="hint">${escapeHtml(f.hint)}</small>`:''}</div>`
}

const styles=String.raw`
:root{font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#151a21;background:#f5f6f4;color-scheme:light;--fp-bg:#f5f6f4;--fp-surface:#fff;--fp-navy:#071827;--fp-graphite:#151a21;--fp-muted:#626660;--fp-border:#d8dee5;--fp-lime:#b7e63d;--fp-lime-soft:#f2f9df;--fp-lime-strong:#7ca613;--fp-danger:#b42318;--fp-danger-soft:#fff1f0;--fp-radius-md:8px;--fp-radius-lg:12px;--fp-shadow:0 14px 38px rgba(16,24,40,.09)}
*{box-sizing:border-box}body{margin:0;min-height:100vh}main{max-width:860px;margin:auto;padding:32px 24px 40px}button,input,select{font:inherit}button{cursor:pointer}button:disabled{cursor:default;opacity:.48}button:focus-visible,input:focus-visible,select:focus-visible,a:focus-visible{outline:3px solid var(--fp-lime-strong);outline-offset:3px}button:active:not(:disabled){transform:translateY(1px)}[hidden]{display:none!important}
.masthead{display:flex;align-items:center;justify-content:space-between;gap:16px;background:var(--fp-navy);color:#fff;border-radius:var(--fp-radius-lg) var(--fp-radius-lg) 0 0;padding:16px 24px}.brand{display:block;width:142px;height:auto;max-width:49%;object-fit:contain}.secure{font-size:13px;color:#e0e9dd;display:flex;align-items:center;gap:7px;white-space:nowrap}.secure svg{color:var(--fp-lime);width:18px;height:18px;flex:none}
.card{background:var(--fp-surface);border:1px solid var(--fp-border);border-top:0;border-radius:0 0 var(--fp-radius-lg) var(--fp-radius-lg);padding:32px;box-shadow:var(--fp-shadow);scroll-margin-top:12px}.intro{padding-bottom:24px;border-bottom:1px solid var(--fp-border)}.eyebrow{font-size:12px;font-weight:700;color:#517612;text-transform:uppercase;letter-spacing:.06em;margin:0 0 8px}h1,h2,h3,p{margin:0}h1{font-size:32px;letter-spacing:-.035em;line-height:1.15;margin:0 0 10px}p{font-size:15px;line-height:1.6;color:var(--fp-muted)}.intro .description{max-width:570px}.privacy-note{display:flex;align-items:flex-start;gap:10px;margin-top:16px;padding:12px 14px;background:var(--fp-lime-soft);border:1px solid #dcebb4;border-radius:var(--fp-radius-md);color:var(--fp-graphite);font-size:13px;line-height:1.5}.privacy-note svg{width:19px;height:19px;flex:none;margin-top:1px;color:#517612}.privacy-note p{font-size:13px;color:var(--fp-graphite)}a{color:#375d0c;text-underline-offset:3px;font-weight:600}.privacy-note a{white-space:normal}
.stepper{margin:24px 0 28px}.stepper-title{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:13px;color:var(--fp-muted);margin-bottom:10px}.stepper-title strong{color:var(--fp-graphite)}progress{display:block;width:100%;height:5px;border:none;overflow:hidden;border-radius:4px;background:#e3e7e4;appearance:none}progress::-webkit-progress-bar{background:#e3e7e4}progress::-webkit-progress-value{background:var(--fp-lime-strong);border-radius:4px}progress::-moz-progress-bar{background:var(--fp-lime-strong);border-radius:4px}.steps{list-style:none;padding:0;margin:14px 0 0;display:grid;grid-template-columns:repeat(4,1fr);gap:8px}.steps li{display:flex;gap:8px;align-items:center;min-width:0;font-size:12px;color:var(--fp-muted);line-height:1.25}.steps li span{display:flex;justify-content:center;align-items:center;flex:none;width:26px;height:26px;border-radius:50%;border:1px solid var(--fp-border);font-weight:700;color:var(--fp-muted)}.steps li[aria-current=step]{color:var(--fp-graphite);font-weight:700}.steps li[aria-current=step] span{background:var(--fp-graphite);border-color:var(--fp-graphite);color:#fff}.steps li[data-completed=true] span{background:var(--fp-lime-soft);color:#405d09;border-color:#c5d87e}
.step h2{font-size:22px;letter-spacing:-.02em;line-height:1.3;margin-bottom:5px;color:var(--fp-graphite)}.step h2:focus{outline:none}.step .subtitle{margin-bottom:20px}.step h3{font-size:15px;font-weight:700;margin:20px 0 12px;color:var(--fp-graphite)}fieldset{border:0;margin:0;padding:0;min-width:0}.fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px 16px}.wide{grid-column:1/-1}.field label{display:block;font-size:14px;font-weight:650;margin-bottom:7px}.field input,.field select{display:block;width:100%;min-width:0;border:1px solid #bfc8c4;background:#fff;color:var(--fp-graphite);padding:12px;border-radius:var(--fp-radius-md);min-height:48px;font-size:16px}.field input[type=date]{max-width:100%;min-height:48px}.field input:hover,.field select:hover{border-color:#87958d}.field input[aria-invalid=true],.field select[aria-invalid=true]{border-color:var(--fp-danger)}.hint{display:block;margin-top:5px;font-size:12px;line-height:1.4;color:var(--fp-muted)}.check{display:flex;align-items:flex-start;gap:12px;border:1px solid var(--fp-border);border-radius:var(--fp-radius-md);padding:16px;line-height:1.55;font-size:14px;cursor:pointer;color:var(--fp-graphite);background:#fff}.check input{width:20px;height:20px;margin:1px 0 0;flex:none;accent-color:#628811}.check:has(input:checked){border-color:#a5bf56;background:#fcfdf6}.ref-block{margin-top:20px;padding-top:18px;border-top:1px solid var(--fp-border)}.ref-block legend{font-size:15px;font-weight:700;padding-right:9px}.ref-block fieldset+fieldset{margin-top:22px}.ref-block h3:first-of-type{margin-top:0}
.summary{list-style:none;margin:0 0 20px;padding:0;border:1px solid var(--fp-border);border-radius:var(--fp-radius-md);overflow:hidden}.summary li{padding:14px 16px;display:flex;align-items:center;justify-content:space-between;gap:10px}.summary li+li{border-top:1px solid var(--fp-border)}.summary strong{font-size:14px}.summary small{font-size:12px;color:var(--fp-muted);display:block;margin-top:3px}.edit{padding:8px 10px;border:0;background:transparent;color:#375d0c;font-size:13px;text-decoration:underline;text-underline-offset:3px;font-weight:700}.consent-note{margin:16px 0 10px;font-size:14px}.actions{display:flex;gap:12px;align-items:center;margin-top:24px;padding-top:20px;border-top:1px solid var(--fp-border)}.actions button{min-height:48px;border-radius:var(--fp-radius-md);font-size:15px;font-weight:700;padding:12px 20px}.previous{background:#fff;border:1px solid #cbd2ce;color:var(--fp-graphite)}.primary{border:1px solid transparent;background:var(--fp-lime);color:var(--fp-graphite);flex:1}.primary:hover:not(:disabled){background:#a8db30}.actions .primary{display:flex;justify-content:center;align-items:center;gap:8px}.actions .primary svg{width:18px;height:18px}.form-message{font-size:14px;line-height:1.5;margin-top:16px;padding:10px 12px;border-radius:var(--fp-radius-md);background:var(--fp-danger-soft);color:#921e16}.feedback{display:flex;align-items:center;gap:14px;padding:18px 0 2px}.feedback .feedback-icon{width:40px;height:40px;flex:none;background:var(--fp-lime-soft);color:#517612;border-radius:50%;display:grid;place-items:center}.feedback svg{width:24px;height:24px}.feedback h2{font-size:18px;line-height:1.3;margin-bottom:5px}.feedback.error .feedback-icon{background:var(--fp-danger-soft);color:var(--fp-danger)}.footer-note{text-align:center;font-size:12px;color:var(--fp-muted);margin-top:20px}.footer-note a{font-size:12px}.footer-note svg{width:13px;height:13px;vertical-align:-2px;color:#517612}
@media(max-width:620px){main{padding:14px 12px 24px}.masthead{padding:13px 16px}.brand{width:120px}.secure{font-size:11px}.secure svg{width:15px;height:15px}.card{padding:22px 18px}.intro{padding-bottom:18px}h1{font-size:26px}.intro p{font-size:14px}.privacy-note{padding:10px;gap:8px;margin-top:14px}.privacy-note p{font-size:12px}.stepper{margin:20px 0 24px}.stepper-title{font-size:12px}.steps{gap:4px;grid-template-columns:repeat(4,minmax(0,1fr))}.steps li{flex-direction:column;text-align:center;font-size:10px;gap:5px}.steps li span{width:23px;height:23px;font-size:11px}.step h2{font-size:20px}.step .subtitle{font-size:14px;margin-bottom:18px}.fields{grid-template-columns:1fr;gap:15px}.actions{gap:8px;margin-top:22px}.actions button{padding:12px 15px}.check{font-size:13px;padding:12px}.footer-note{margin-top:15px}}
@media(prefers-reduced-motion:reduce){*{scroll-behavior:auto!important;transition:none!important}button:active{transform:none}}
`

const iconLock='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 1 1 8 0v3M12 14v3"/></svg>'
const iconShield='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 4 6v5c0 5 3 8 8 10 5-2 8-5 8-10V6l-8-3Z"/><path d="m8.5 12 2.5 2.5 4.5-5"/></svg>'
const iconArrow='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14m-6-6 6 6-6 6"/></svg>'

const initialConsentStyles=String.raw`
.initial-consent{margin-top:24px}.initial-consent h2{font-size:22px;letter-spacing:-.02em;line-height:1.3}.initial-consent h2:focus{outline:none}.consent-recipients{display:grid;gap:8px;padding:0;list-style:none;margin:16px 0}.consent-recipients li{border:1px solid var(--fp-border);padding:10px 12px;border-radius:var(--fp-radius-md);font-size:14px;font-weight:650}.consent-text{white-space:pre-wrap;line-height:1.65;color:var(--fp-graphite);font-size:14px;margin:18px 0;padding:16px;background:var(--fp-bg);border-radius:var(--fp-radius-md)}.consent-policies{border-top:1px solid var(--fp-border);padding-top:14px}.consent-policies h3{font-size:14px;margin-bottom:6px}.consent-policies ul{margin:0;padding-left:20px;line-height:1.65;font-size:14px}.consent-actions button{flex:1}.consent-actions .primary{display:inline-flex}.consent-actions .previous:hover:not(:disabled){background:var(--fp-bg)}
@media(max-width:620px){.initial-consent h2{font-size:20px}.consent-text{padding:12px}.consent-actions{align-items:stretch}}
`

function privacyLinkUrl(value:string){
  const url=new URL(value)
  if(url.protocol!=='https:'||url.username||url.password)throw Error('Enlace de privacidad inválido')
  return escapeHtml(value)
}

export type HolderPrivacyNotice={version:string;digest:string;title:string;summary:string;sections:readonly {heading:string;text:string}[];privacyLinks:readonly {label:string;href:string}[];contacts:readonly {label:string;value:string}[]}

function renderPrivacyNotice(notice:HolderPrivacyNotice){
  return `<section class="consent-policies" aria-labelledby="originPrivacyTitle"><h3 id="originPrivacyTitle">${escapeHtml(notice.title)}</h3><p>${escapeHtml(notice.summary)}</p>${notice.sections.map(section=>`<section><h4>${escapeHtml(section.heading)}</h4><p class="consent-text">${escapeHtml(section.text)}</p></section>`).join('')}<h4>Canales de atención</h4><ul>${notice.contacts.map(contact=>`<li><strong>${escapeHtml(contact.label)}</strong> · ${escapeHtml(contact.value)}</li>`).join('')}</ul><h4>Avisos y políticas de referencia</h4><ul>${notice.privacyLinks.map(link=>`<li><a href="${privacyLinkUrl(link.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(link.label)}</a></li>`).join('')}</ul><p class="footer-note">Versión ${escapeHtml(notice.version)}</p></section>`
}

export function renderOriginationPrivacyNoticePage(nonce:string,notice:HolderPrivacyNotice){
  return `<!doctype html><html lang="es-CO"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>${escapeHtml(notice.title)} · FINSER PAY</title><style nonce="${nonce}">${styles}${initialConsentStyles}</style></head><body><main><header class="masthead"><img class="brand" src="/branding/finserpay-wordmark-transparent.png" width="142" height="48" alt="FINSER PAY"><div class="secure">${iconLock} Privacidad</div></header><article class="card"><h1>Privacidad de tu financiación</h1>${renderPrivacyNotice(notice)}</article></main></body></html>`
}

function renderInitialConsent(act:HolderInitialConsentAct,notice?:HolderPrivacyNotice){
  return `<section id="initialConsentStep" class="initial-consent step" aria-labelledby="initialConsentTitle" hidden>
    <div class="eyebrow">Paso inicial · Tu decisión</div><h2 id="initialConsentTitle" tabindex="-1">Autorización para revisar tus opciones de financiación</h2>
    <p>Revisa las entidades que podrán participar en la evaluación y el alcance de la autorización.</p>
    <ul class="consent-recipients" aria-label="Entidades incluidas">${act.recipients.map(({name})=>`<li>${escapeHtml(name)}</li>`).join('')}</ul>
    <p class="consent-text">${escapeHtml(act.text)}</p>
    ${notice?renderPrivacyNotice(notice):`<div class="consent-policies"><h3>Políticas de tratamiento de datos</h3><ul>${act.privacyLinks.map(link=>`<li><a href="${privacyLinkUrl(link.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(link.label)}</a></li>`).join('')}</ul></div>`}
    <p id="initialConsentError" class="form-message" role="alert" hidden></p>
    <div class="actions consent-actions" role="group" aria-label="Tu decisión sobre la autorización"><button id="initialConsentNo" type="button" class="previous">No autorizo</button><button id="initialConsentYes" type="button" class="primary">Sí, autorizo ${iconArrow}</button></div>
  </section>`
}

// Inline script is protected by the response nonce; all values remain only in
// this page's controls and the existing protected, same-origin POST.
const legacyDescribeScript=String.raw`  if(!/^[A-Za-z0-9_-]{43}$/.test(token)){token='';unavailable();return}
  post({action:'describe',token}).then(data=>{if(data.status!=='waiting')throw Error('unavailable');feedback.hidden=true;form.hidden=false;reveal(0,false)}).catch(()=>{token='';unavailable()});
`

function renderClientScript(initialConsent:boolean){return String.raw`(()=>{
  'use strict';
  let token=location.hash.slice(1);
  history.replaceState(null,'',location.pathname);
  const byId=id=>document.getElementById(id);
  const form=byId('form'),send=byId('send'),next=byId('next'),previous=byId('previous'),status=byId('status'),feedback=byId('feedback'),feedbackTitle=byId('feedbackTitle'),message=byId('formMessage'),refs=byId('refs'),auth=byId('refAuthorized'),holder=byId('holder');
  const steps=Array.from(form.querySelectorAll('[data-step]')),labels=Array.from(byId('steps').children),progress=byId('progress'),progressLabel=byId('progressLabel'),stepTitle=byId('stepTitle');
  const names=['Tus datos','Contacto y ubicación','Referencias','Revisión final'];
  let activeStep=0,busy=false;
  const post=async body=>{const response=await fetch(location.pathname,{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});if(!response.ok)throw Error('unavailable');return response.json()};
  const showFeedback=(title,text,kind)=>{feedback.classList.toggle('error',kind==='error');feedbackTitle.textContent=title;status.textContent=text;feedback.hidden=false};
  const showError=text=>{message.textContent=text;message.hidden=false};
  const clearError=()=>{message.hidden=true;message.textContent=''};
  const unavailable=()=>{form.hidden=true;showFeedback('No pudimos abrir tu formulario','El enlace puede haber vencido o ya haberse usado. Solicita a Nicolás un nuevo enlace protegido.','error')};
  const setBusy=value=>{busy=value;send.disabled=value;next.disabled=value;previous.disabled=value||activeStep===0;form.setAttribute('aria-busy',String(value));for(const input of form.querySelectorAll('.edit'))input.disabled=value;send.firstElementChild.textContent=value?'Enviando de forma protegida…':'Enviar datos protegidos'};
  const today=new Date().toISOString().slice(0,10);
  const birth=byId('clienteFechaNacimiento'),issued=byId('clienteFechaExpedicion');
  birth.max=today;issued.max=today;
  function updateDates(){issued.min=birth.value||'';issued.setCustomValidity(issued.value&&birth.value&&issued.value<birth.value?'La fecha de expedición no puede ser anterior al nacimiento.':'')}
  birth.addEventListener('change',updateDates);issued.addEventListener('change',updateDates);
  const department=byId('clienteDepartamento'),municipios=byId('municipios');
  function updateCities(){municipios.replaceChildren();for(const name of cityOptions[department.value]||[]){const option=document.createElement('option');option.value=name;municipios.append(option)}}
  department.addEventListener('change',updateCities);
  auth.addEventListener('change',()=>{refs.hidden=!auth.checked;refs.disabled=!auth.checked;if(!auth.checked)for(const input of refs.querySelectorAll('input,select')){input.value='';input.setCustomValidity('');input.removeAttribute('aria-invalid')}clearError()});
  function updateReferencePhones(){const own=byId('clienteTelefono'),first=byId('referenciaFamiliar1Telefono'),second=byId('referenciaFamiliar2Telefono');for(const input of [first,second]){const other=input===first?second:first;input.setCustomValidity(auth.checked&&input.value&&(input.value===own.value||input.value===other.value)?'El celular de cada referencia debe ser diferente del tuyo y de la otra referencia.':'')}}
  for(const id of ['clienteTelefono','referenciaFamiliar1Telefono','referenciaFamiliar2Telefono'])byId(id).addEventListener('input',updateReferencePhones);
  for(const input of form.querySelectorAll('input,select'))input.addEventListener('input',()=>{input.removeAttribute('aria-invalid');clearError()});
  function normalizeInput(input){if(input instanceof HTMLInputElement&&['text','email','tel'].includes(input.type))input.value=input.value.trim().normalize('NFC')}
  function firstInvalid(index){
    for(const input of steps[index].querySelectorAll('input,select')){if(input.matches(':disabled'))continue;normalizeInput(input);input.removeAttribute('aria-invalid')}
    updateDates();updateReferencePhones();
    for(const input of steps[index].querySelectorAll('input,select')){if(input.matches(':disabled'))continue;if(!input.checkValidity()){input.setAttribute('aria-invalid','true');return input}}
    return null;
  }
  function reveal(index,focus=true){
    activeStep=index;
    steps.forEach((step,i)=>{step.hidden=i!==index});
    labels.forEach((label,i)=>{label.dataset.completed=String(i<index);if(i===index)label.setAttribute('aria-current','step');else label.removeAttribute('aria-current');label.querySelector('span').textContent=i<index?'✓':String(i+1)});
    progress.value=index+1;progressLabel.textContent='Paso '+(index+1)+' de '+steps.length;stepTitle.textContent=names[index];
    previous.disabled=index===0||busy;next.hidden=index===steps.length-1;send.hidden=index!==steps.length-1;
    if(index===steps.length-1)byId('referenceReview').textContent=auth.checked?'2 referencias autorizadas':'Sin referencias adicionales';
    clearError();
    if(focus){steps[index].querySelector('h2').focus({preventScroll:true});form.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'})}
  }
  function rejectField(index,input){if(index!==activeStep)reveal(index);showError('Revisa el campo indicado para continuar.');input.focus();input.reportValidity()}
  function advance(){if(busy)return;const invalid=firstInvalid(activeStep);if(invalid){rejectField(activeStep,invalid);return}if(activeStep<steps.length-1)reveal(activeStep+1)}
  next.addEventListener('click',advance);previous.addEventListener('click',()=>{if(!busy&&activeStep>0)reveal(activeStep-1)});
  for(const edit of form.querySelectorAll('[data-edit-step]'))edit.addEventListener('click',()=>{if(!busy)reveal(Number(edit.dataset.editStep))});
${initialConsent?initialConsentClientScript:legacyDescribeScript}  form.addEventListener('submit',async event=>{
    event.preventDefault();if(busy||!token${initialConsent?'||!initialConsentGranted':''})return;if(activeStep<steps.length-1){advance();return}
    for(let i=0;i<steps.length;i++){const invalid=firstInvalid(i);if(invalid){rejectField(i,invalid);return}}
    setBusy(true);clearError();const fields=Object.fromEntries(new FormData(form).entries());
    try{const data=await post({action:'submit',token,fields,holderDeclared:holder.checked,referencesAuthorized:auth.checked});if(data.status!=='received')throw Error('unavailable');token='';form.reset();form.hidden=true;showFeedback('¡Listo! Recibimos tus datos.','Nicolás continuará la revisión cuando FINSER PAY verifique tu identidad. Puedes cerrar esta página.','success');feedback.focus()}
    catch{showError('No pudimos confirmar el registro. Revisa tus datos o pídele a Nicolás que confirme el estado antes de reintentar.');setBusy(false)}
  });
})();`}

// Integrate the new consent gate only in the multientidad renderer. The
// previous form's describe/submit script and HTML remain intact.
const initialConsentClientScript=String.raw`
  const consentStep=byId('initialConsentStep'),consentTitle=byId('initialConsentTitle'),consentYes=byId('initialConsentYes'),consentNo=byId('initialConsentNo'),consentError=byId('initialConsentError');
  let initialConsentGranted=false,consentBusy=false;
  const validReceiptRef=ref=>typeof ref==='string'&&ref.length>0&&ref.length<=128;
  const setConsentBusy=value=>{consentBusy=value;consentYes.disabled=value;consentNo.disabled=value;consentStep.setAttribute('aria-busy',String(value))};
  const hideData=()=>{initialConsentGranted=false;form.hidden=true;form.inert=true};
  const showUnavailable=()=>{token='';hideData();consentStep.hidden=true;unavailable()};
  const showDenied=()=>{token='';hideData();form.reset();consentStep.hidden=true;showFeedback('Registramos tu decisión','Respetamos tu decisión. No te pediremos diligenciar los datos de esta solicitud. Si deseas continuar más adelante, habla con Nicolás.','success');feedback.focus()};
  const showGranted=()=>{
    initialConsentGranted=true;consentStep.hidden=true;feedback.hidden=true;form.inert=false;form.hidden=false;
    byId('holderIntroTitle').textContent='Completa tus datos';byId('holderIntroDescription').textContent='Gracias. Completa estos pasos a tu ritmo.';
    reveal(0,false);form.querySelectorAll('[data-step]')[0].querySelector('h2').focus({preventScroll:true});
  };
  function showConsent(){
    hideData();feedback.hidden=true;consentStep.hidden=false;consentTitle.focus({preventScroll:true});
  }
  async function decide(decision){
    if(consentBusy||!token||consentStep.hidden||initialConsentGranted)return;
    setConsentBusy(true);consentError.hidden=true;
    try{
      const data=await post({action:'initial-consent',token,version:initialConsentBinding.version,decision,digest:initialConsentBinding.digest,...(initialConsentBinding.noticeVersion?{noticeVersion:initialConsentBinding.noticeVersion,noticeDigest:initialConsentBinding.noticeDigest}:{})});
      if(data.status!==decision||!validReceiptRef(data.receiptRef))throw Error('unavailable');
      if(decision==='granted')showGranted();else showDenied();
    }catch{
      token='';hideData();consentError.textContent='No pudimos confirmar tu decisión. Solicita a Nicolás verificar el estado del formulario antes de continuar.';consentError.hidden=false;
    }
  }
  consentYes.addEventListener('click',()=>decide('granted'));consentNo.addEventListener('click',()=>decide('denied'));
  if(!/^[A-Za-z0-9_-]{43}$/.test(token)){showUnavailable();return}
  post({action:'describe',token}).then(data=>{
    const consent=data.initialConsent;
    if(data.status!=='waiting'||!consent||consent.version!==initialConsentBinding.version||consent.digest!==initialConsentBinding.digest||initialConsentBinding.noticeVersion&&(consent.noticeVersion!==initialConsentBinding.noticeVersion||consent.noticeDigest!==initialConsentBinding.noticeDigest))throw Error('unavailable');
    if(consent.status==='pending'&&consent.receiptRef===null)showConsent();
    else if(consent.status==='granted'&&validReceiptRef(consent.receiptRef))showGranted();
    else if(consent.status==='denied'&&validReceiptRef(consent.receiptRef))showDenied();
    else throw Error('unavailable');
  }).catch(showUnavailable);
`

export function renderHolderForm(nonce:string,act?:HolderInitialConsentAct,notice?:HolderPrivacyNotice){
  // Static location suggestions are convenience only, not an exhaustive list.
  const cities=JSON.stringify(COLOMBIA_DEPARTMENT_CITY_OPTIONS).replace(/</g,'\\u003c')
  const privacyHref=notice?'/precalificacion/movil-ai/privacidad':'https://finserpay.com/politica-privacidad'
  const intro=act?`<div class="intro"><p class="eyebrow">Tu solicitud de financiación</p><h1 id="holderIntroTitle">Revisa tus opciones de financiación</h1><p id="holderIntroDescription" class="description">Hola, soy Nicolás. Primero revisa el alcance de la autorización y decide si deseas completar tus datos.</p><div class="privacy-note">${iconShield}<p>Tu decisión y tus datos se guardarán de forma protegida. Este formulario no inicia estudios crediticios, aprueba financiación ni formaliza una compra. <a href="${privacyHref}" target="_blank" rel="noopener noreferrer">${notice?'Aviso de privacidad de esta solicitud':'Política de privacidad'}</a>.</p></div></div>`:
    `<div class="intro"><p class="eyebrow">Tu solicitud de financiación</p><h1>Completa tus datos</h1><p class="description">Hola, soy Nicolás. Te acompaño para revisar tu solicitud. Completa estos pasos a tu ritmo.</p><div class="privacy-note">${iconShield}<p>Tu información se guardará de forma protegida, pendiente de verificar tu identidad. Este paso no realiza una nueva consulta a DataCrédito, no aprueba financiación ni formaliza una compra. <a href="https://finserpay.com/politica-privacidad" target="_blank" rel="noopener noreferrer">Política de privacidad</a>.</p></div></div>`
  const holderDeclaration=act?'Declaro ser titular de los datos y confirmo que la información diligenciada es correcta. Entiendo que FINSER PAY comprobará mi identidad y los datos antes de usar la información.':'Declaro ser titular de los datos y autorizo guardarlos para revisar y completar mi solicitud existente. Entiendo que FINSER PAY comprobará mi identidad y los datos antes de usar la información.'
  const script=act?`const initialConsentBinding=${JSON.stringify({version:act.version,digest:act.digest,...(notice?{noticeVersion:notice.version,noticeDigest:notice.digest}:{})}).replace(/</g,'\\u003c')};${renderClientScript(true)}`:renderClientScript(false)
  return `<!doctype html><html lang="es-CO"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>FINSER PAY · Tus datos</title><style nonce="${nonce}">${styles}${act?initialConsentStyles:''}</style></head><body><main>
  <header class="masthead"><img class="brand" src="/branding/finserpay-wordmark-transparent.png" width="142" height="48" alt="FINSER PAY"><div class="secure">${iconLock} Formulario protegido</div></header>
  <article class="card">${intro}
  <div id="feedback" class="feedback" role="status" aria-live="polite" tabindex="-1"><div class="feedback-icon">${iconShield}</div><div><h2 id="feedbackTitle">Estamos comprobando tu acceso</h2><p id="status">Espera un momento…</p></div></div>${act?'\n  '+renderInitialConsent(act,notice):''}
  <form id="form" autocomplete="off" novalidate hidden${act?' inert':''}>
    <div class="stepper"><div class="stepper-title"><strong id="progressLabel">Paso 1 de 4</strong><span id="stepTitle" aria-live="polite">Tus datos</span></div><progress id="progress" max="4" value="1" aria-label="Progreso del formulario"></progress><ol id="steps" class="steps"><li aria-current="step"><span>1</span> Tus datos</li><li><span>2</span> Ubicación</li><li><span>3</span> Referencias</li><li><span>4</span> Confirmación</li></ol></div>
    <section data-step="0" class="step" aria-labelledby="personalTitle"><h2 id="personalTitle" tabindex="-1">Empecemos por conocerte</h2><p class="subtitle">Escribe los datos tal como aparecen en tu documento de identidad.</p><fieldset aria-label="Datos personales"><div class="fields">${personal.map(renderField).join('')}</div></fieldset></section>
    <section data-step="1" class="step" aria-labelledby="contactTitle" hidden><h2 id="contactTitle" tabindex="-1">¿Cómo podemos contactarte?</h2><p class="subtitle">Indica dónde resides y cómo podemos comunicarnos contigo.</p><fieldset aria-label="Contacto y ubicación"><div class="fields">${contact.slice(0,5).map(renderField).join('')}</div><datalist id="municipios"></datalist><h3>Información complementaria</h3><div class="fields">${contact.slice(5).map(renderField).join('')}</div></fieldset></section>
    <section data-step="2" class="step" aria-labelledby="refsTitle" hidden><h2 id="refsTitle" tabindex="-1">Referencias familiares</h2><p class="subtitle">Este paso es opcional. Si decides incluirlas, asegúrate de contar con su autorización.</p><label class="check"><input type="checkbox" id="refAuthorized"><span>Confirmo que cuento con autorización de mis dos referencias familiares para compartir estos datos con FINSER PAY para revisar mi solicitud.</span></label><fieldset id="refs" class="ref-block" hidden disabled><fieldset><legend>Primera referencia</legend><div class="fields">${references.slice(0,3).map(renderField).join('')}</div></fieldset><fieldset><legend>Segunda referencia</legend><div class="fields">${references.slice(3).map(renderField).join('')}</div></fieldset></fieldset></section>
    <section data-step="3" class="step" aria-labelledby="reviewTitle" hidden><h2 id="reviewTitle" tabindex="-1">¡Ya casi terminamos!</h2><p class="subtitle">Puedes revisar lo que completaste antes de enviarlo a FINSER PAY.</p><ul class="summary"><li><div><strong>Datos personales</strong><small>Información diligenciada</small></div><button class="edit" type="button" data-edit-step="0">Revisar</button></li><li><div><strong>Contacto y ubicación</strong><small>Información diligenciada</small></div><button class="edit" type="button" data-edit-step="1">Revisar</button></li><li><div><strong>Referencias familiares</strong><small id="referenceReview">Sin referencias adicionales</small></div><button class="edit" type="button" data-edit-step="2">Revisar</button></li></ul><label class="check"><input type="checkbox" id="holder" required><span>${holderDeclaration}</span></label></section>
    <p id="formMessage" class="form-message" role="alert" hidden></p><nav class="actions" aria-label="Navegación del formulario"><button id="previous" type="button" class="previous" disabled>Anterior</button><button id="next" type="button" class="primary">Continuar ${iconArrow}</button><button id="send" type="submit" class="primary" hidden><span>Enviar datos protegidos</span>${iconLock}</button></nav>
  </form><noscript><p>Activa JavaScript para completar este formulario protegido.</p></noscript></article><p class="footer-note">${iconLock} FINSER PAY · <a href="${privacyHref}" target="_blank" rel="noopener noreferrer">Tratamiento de datos</a></p></main><script nonce="${nonce}">const cityOptions=${cities};${script}</script></body></html>`
}
