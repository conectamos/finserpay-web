import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'
import { createJiti } from 'jiti'

const jiti=createJiti(import.meta.url,{fsCache:false})
const {renderHolderForm}=await jiti.import('../lib/integraciones/movil-ai/holder-data-intake/form.ts')
const {validateIntakeValues}=await jiti.import('../lib/integraciones/movil-ai/holder-data-intake/service.ts')
const identity={clientePrimerNombre:'Ejemplo',clientePrimerApellido:'Ficticio',clienteTipoDocumento:'CEDULA_DE_CIUDADANIA',clienteDocumento:'1234500001',clienteFechaNacimiento:'2000-01-01',clienteFechaExpedicion:'2020-01-01',clienteTelefono:'3000000001',clienteCorreo:'prueba@example.invalid',clienteDepartamento:'BOGOTA_DC',clienteCiudad:'Bogotá',clienteDireccion:'Calle ficticia 01',clienteGenero:'OTRO',clienteEstadoCivil:'SOLTERO',clienteEstrato:'3'}
const refs={referenciaFamiliar1Nombre:'Persona ficticia Uno',referenciaFamiliar1Parentesco:'Prima',referenciaFamiliar1Telefono:'3000000002',referenciaFamiliar2Nombre:'Persona ficticia Dos',referenciaFamiliar2Parentesco:'Hermano',referenciaFamiliar2Telefono:'3000000003'}
const token='a'.repeat(43)

// A small deterministic DOM test harness exercises the exact embedded client
// script without a browser, a request outside this process, or credential data.
class Element {
  constructor(){this.hidden=false;this.disabled=false;this.textContent='';this.dataset={};this.children=[];this.attributes=new Map();this.listeners=new Map();this.classList={toggle(){}}}
  addEventListener(event,listener){this.listeners.set(event,listener)}
  async emit(event){await this.listeners.get(event)?.({preventDefault(){}})}
  setAttribute(key,value){this.attributes.set(key,value)}
  removeAttribute(key){this.attributes.delete(key)}
  querySelector(selector){if(selector==='span')return this.firstElementChild;if(selector==='h2')return this.heading;throw Error(selector)}
  focus(){this.focused=true}
  scrollIntoView(){}
  replaceChildren(){this.children=[]}
  append(option){this.children.push(option)}
}
class Input extends Element {
  constructor(name='',type='text',required=true,parent=null){super();this.name=name;this.type=type;this.value='';this.checked=false;this.required=required;this.parent=parent;this.customValidity=''}
  matches(selector){assert.equal(selector,':disabled');return this.disabled||this.parent?.disabled===true}
  setCustomValidity(value){this.customValidity=value}
  checkValidity(){return this.matches(':disabled')||!this.customValidity&&(!this.required||(this.type==='checkbox'?this.checked:Boolean(this.value)))}
  reportValidity(){this.reported=true;return this.checkValidity()}
}
function setup(fragment='#'+token){
  const html=renderHolderForm('test-nonce')
  const script=html.match(/<script nonce="test-nonce">([\s\S]+)<\/script>/)[1]
  const nodes=Object.fromEntries(['form','send','next','previous','status','feedback','feedbackTitle','formMessage','refs','refAuthorized','holder','steps','progress','progressLabel','stepTitle','municipios','referenceReview'].map(id=>[id,new Element()]))
  const steps=Array.from({length:4},()=>new Element());for(const step of steps)step.heading=new Element()
  const labels=Array.from({length:4},()=>{const e=new Element();e.firstElementChild=new Element();return e})
  nodes.steps.children=labels;nodes.send.firstElementChild=new Element();nodes.refs.disabled=true;nodes.refs.hidden=true;nodes.form.hidden=true
  nodes.refAuthorized=new Input('','checkbox',false);nodes.holder=new Input('','checkbox',true)
  const identityNames=Object.keys(identity),referenceNames=Object.keys(refs)
  for(const name of [...identityNames,...referenceNames])nodes[name]=new Input(name,name.includes('Fecha')?'date':name.endsWith('Telefono')?'tel':name==='clienteCorreo'?'email':'text',true,referenceNames.includes(name)?nodes.refs:null)
  const groups=[identityNames.slice(0,6).map(n=>nodes[n]),identityNames.slice(6).map(n=>nodes[n]),[nodes.refAuthorized,...referenceNames.map(n=>nodes[n])],[nodes.holder]]
  steps.forEach((step,i)=>{step.querySelectorAll=selector=>{assert.equal(selector,'input,select');return groups[i]}})
  const inputs=groups.flat();nodes.refs.querySelectorAll=()=>referenceNames.map(n=>nodes[n]);nodes.form.querySelectorAll=selector=>selector==='[data-step]'?steps:selector==='input,select'?inputs:[]
  nodes.form.reset=()=>{for(const input of inputs){input.value='';input.checked=false}}
  const requests=[],historyCalls=[]
  const context={
    document:{getElementById:id=>nodes[id],createElement:()=>new Element()},HTMLInputElement:Input,
    location:{hash:fragment,pathname:'/precalificacion/movil-ai/datos'},history:{replaceState(...args){historyCalls.push(args)}},
    matchMedia:()=>({matches:true}),fetch:async(path,init)=>{requests.push({path,init,body:JSON.parse(init.body)});return {ok:true,json:async()=>({status:requests.at(-1).body.action==='describe'?'waiting':'received'})}},
    FormData:class{constructor(form){assert.equal(form,nodes.form)}entries(){return inputs.filter(i=>i.name&&!i.matches(':disabled')).map(i=>[i.name,i.value])[Symbol.iterator]()}}
  }
  vm.runInNewContext(script,context)
  const fill=(values)=>{for(const [name,value] of Object.entries(values))nodes[name].value=value}
  return {nodes,steps,labels,fill,requests,historyCalls,ready:()=>new Promise(resolve=>setImmediate(resolve))}
}

test('wizard protects fragment and advances only after each valid step, preserving prior values',async()=>{
  const f=setup();await f.ready();const {nodes,steps,requests}=f
  assert.equal(f.historyCalls.length,1);assert.equal(f.historyCalls[0][2],'/precalificacion/movil-ai/datos');assert.deepEqual(requests.map(r=>r.body.action),['describe']);assert.equal(requests[0].init.credentials,'same-origin');assert.equal(requests[0].init.cache,'no-store')
  assert.equal(nodes.form.hidden,false);assert.equal(nodes.progress.value,1);assert.equal(steps[0].hidden,false);assert.equal(steps[1].hidden,true)
  await nodes.next.emit('click');assert.equal(nodes.progress.value,1);assert.equal(nodes.clientePrimerNombre.reported,true);assert.equal(requests.length,1)
  f.fill(identity);await nodes.next.emit('click');assert.equal(nodes.progress.value,2);await nodes.previous.emit('click');assert.equal(nodes.progress.value,1);assert.equal(nodes.clientePrimerNombre.value,identity.clientePrimerNombre)
  await nodes.next.emit('click');await nodes.next.emit('click');assert.equal(nodes.progress.value,3);assert.equal(nodes.refs.disabled,true)
  nodes.refAuthorized.checked=true;await nodes.refAuthorized.emit('change');assert.equal(nodes.refs.disabled,false);f.fill(refs);nodes.referenciaFamiliar2Telefono.value=identity.clienteTelefono;await nodes.next.emit('click');assert.equal(nodes.progress.value,3);assert.equal(nodes.referenciaFamiliar2Telefono.reported,true)
  nodes.refAuthorized.checked=false;await nodes.refAuthorized.emit('change');assert.equal(nodes.refs.disabled,true);assert.equal(nodes.referenciaFamiliar1Nombre.value,'');await nodes.next.emit('click');assert.equal(nodes.progress.value,4);assert.equal(nodes.referenceReview.textContent,'Sin referencias adicionales')
  await nodes.form.emit('submit');assert.equal(requests.length,1);assert.equal(nodes.holder.reported,true);nodes.holder.checked=true;await nodes.form.emit('submit');assert.equal(requests.length,2)
  const body=requests[1].body;assert.deepEqual(body,{action:'submit',token,fields:identity,holderDeclared:true,referencesAuthorized:false});assert.equal(validateIntakeValues(body.fields,body.holderDeclared,body.referencesAuthorized,new Date()).fieldCount,14);assert.equal(nodes.form.hidden,true);await nodes.form.emit('submit');assert.equal(requests.length,2)
})

test('optional authorized references produce the unchanged 20-field contract',async()=>{
  const f=setup();await f.ready();f.fill(identity);await f.nodes.next.emit('click');await f.nodes.next.emit('click');f.nodes.refAuthorized.checked=true;await f.nodes.refAuthorized.emit('change');f.fill(refs);await f.nodes.next.emit('click');assert.equal(f.nodes.progress.value,4);assert.equal(f.nodes.referenceReview.textContent,'2 referencias autorizadas');f.nodes.holder.checked=true;await f.nodes.form.emit('submit');const body=f.requests[1].body;assert.deepEqual(body.fields,{...identity,...refs});assert.equal(body.referencesAuthorized,true);assert.equal(validateIntakeValues(body.fields,body.holderDeclared,body.referencesAuthorized,new Date()).fieldCount,20)
})

test('invalid or missing fragment never sends a request or reveals fields',async()=>{
  const f=setup('#inválido');await f.ready();assert.equal(f.historyCalls.length,1);assert.equal(f.requests.length,0);assert.equal(f.nodes.form.hidden,true);assert.equal(f.nodes.feedbackTitle.textContent,'No pudimos abrir tu formulario')
})
