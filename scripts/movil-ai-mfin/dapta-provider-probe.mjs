import {readFileSync} from 'node:fs'

const providerPath='/api/7496b9a3ee788b2c/finser-pay-motor-conversacional-movil-ai-produccion'
const responseLimit=2048
const socialWords=new Set(JSON.parse(readFileSync(new URL('../../lib/integraciones/movil-ai/collections-live/dapta-social-words.json',import.meta.url),'utf8')))

function exact(value,keys){
  return value!==null&&typeof value==='object'&&!Array.isArray(value)&&
    Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key))
}

function validGreeting(value,actor){
  if(!exact(value,['result'])||!exact(value.result,['version','intent','reply'])||
    value.result.version!==1||value.result.intent!=='greeting')return false
  const text=value.result.reply
  if(typeof text!=='string'||text.length<2||text.length>(actor==='sofia'?80:160)||
    text!==text.trim()||text!==text.normalize('NFC')||!/^[a-zA-ZáéíóúüñÁÉÍÓÚÜÑ ¿?¡!,.;'-]+$/.test(text)||
    (actor==='sofia'&&/[¿?]/.test(text)))return false
  const words=text.toLowerCase().match(/[a-záéíóúüñ]+/g)
  return !!words?.length&&words.every(word=>socialWords.has(word))
}

async function readJson(response){
  const media=response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  const length=response.headers.get('content-length')
  if(!response.ok||media!=='application/json'||length!==null&&(!/^\d+$/.test(length)||Number(length)>responseLimit))return null
  const reader=response.body?.getReader()
  if(!reader)return null
  let size=0
  const chunks=[]
  try{
    for(;;){
      const {value,done}=await reader.read()
      if(done)break
      size+=value.byteLength
      if(size>responseLimit)return null
      chunks.push(value)
    }
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))
  }finally{void reader.cancel().catch(()=>{})}
}

// This deployment proof exercises the dedicated provider with fictitious,
// public greetings only, independently from the resident WhatsApp worker.
export async function verifyDaptaProvider({env=process.env,fetchImpl=fetch}={}){
  let endpoint
  try{endpoint=new URL(env.FINSER_MOVIL_SARA_DAPTA_FLOW_URL??'')}
  catch{throw Error('Dapta provider configuration unavailable')}
  const timeout=Number(env.FINSER_MOVIL_SARA_DAPTA_TIMEOUT_MS??6000)
  if(endpoint.origin!=='https://api.dapta.ai'||endpoint.pathname!==providerPath||endpoint.username||
    endpoint.password||endpoint.hash||!/^\?x-api-key=Il1GJ-[A-Za-z0-9-]{38}$/.test(endpoint.search)||
    !Number.isInteger(timeout)||timeout<1||timeout>8000)throw Error('Dapta provider configuration unavailable')
  const apiKey=endpoint.searchParams.get('x-api-key')
  endpoint.search=''

  async function probe(actor){
    const start=Date.now(),controller=new AbortController()
    let timer
    try{
      const deadline=new Promise(resolve=>{timer=setTimeout(()=>{controller.abort();resolve(null)},timeout)})
      const payload=JSON.stringify({version:1,actor,messages:[{role:'user',text:'Hola'}]})
      const request=(async()=>readJson(await fetchImpl(endpoint.toString(),{
        method:'POST',redirect:'error',cache:'no-store',signal:controller.signal,
        headers:{'content-type':'application/json',accept:'application/json','x-api-key':apiKey},
        body:JSON.stringify({payload}),
      })))()
      const value=await Promise.race([request,deadline])
      if(!validGreeting(value,actor))throw Error('Dapta provider greeting unavailable')
      return Date.now()-start
    }catch{throw Error('Dapta provider synthetic verification failed')}
    finally{if(timer)clearTimeout(timer);controller.abort()}
  }
  const actors=['sara','sofia']
  const times=await Promise.all(actors.map(probe))
  return {verified:true,actors,maxObservedMs:Math.max(...times)}
}

// Exercise the existing private provider contract before granting contextual routing.
// Every message is fictitious, public and independent of customer conversations.
export async function verifyDaptaContextProvider({env=process.env,fetchImpl=fetch}={}){
  let endpoint
  try{endpoint=new URL(env.FINSER_MOVIL_SARA_DAPTA_FLOW_URL??'')}
  catch{throw Error('Dapta context provider configuration unavailable')}
  const timeout=Number(env.FINSER_MOVIL_SARA_DAPTA_TIMEOUT_MS??6000)
  if(endpoint.origin!=='https://api.dapta.ai'||endpoint.pathname!==providerPath||endpoint.username||
    endpoint.password||endpoint.hash||!/^\?x-api-key=Il1GJ-[A-Za-z0-9-]{38}$/.test(endpoint.search)||
    !Number.isInteger(timeout)||timeout<1||timeout>8000)throw Error('Dapta context provider configuration unavailable')
  const apiKey=endpoint.searchParams.get('x-api-key')
  endpoint.search=''
  const cases=[
    {intent:'payoff',messages:[{role:'assistant',text:'Hola, con gusto te ayudo.'},{role:'user',text:'Quiero revisar mi crédito.'},{role:'assistant',text:'¿Quieres consultar las cuotas o liquidar el crédito?'},{role:'user',text:'Estoy pensando en pagar.'},{role:'assistant',text:'Puedo ayudarte a revisar el saldo o la liquidación.'},{role:'user',text:'¿Y cuánto sería para liquidar hoy?'}]},
    {intent:'payment-methods',messages:[{role:'assistant',text:'¿Quieres pagar la cuota o liquidar la deuda?'},{role:'user',text:'Voy a pagar cuota.'}]},
    {intent:'extension',messages:[{role:'user',text:'Quiero solicitar una prórroga.'},{role:'assistant',text:'¿Quieres solicitar una prórroga de uno o dos días?'},{role:'user',text:'Dos días por favor.'}]},
  ]
  async function probe({intent,messages}){
    const started=Date.now(),controller=new AbortController()
    let timer
    try{
      const deadline=new Promise(resolve=>{timer=setTimeout(()=>{controller.abort();resolve(null)},timeout)})
      const body=JSON.stringify({payload:JSON.stringify({version:1,actor:'sara',messages})})
      const response=(async()=>readJson(await fetchImpl(endpoint.toString(),{
        method:'POST',redirect:'error',cache:'no-store',signal:controller.signal,
        headers:{'content-type':'application/json',accept:'application/json','x-api-key':apiKey},body,
      })))()
      const value=await Promise.race([response,deadline])
      if(!exact(value,['result'])||!exact(value.result,['version','intent','reply'])||
        value.result.version!==1||value.result.intent!==intent||value.result.reply!==null)throw Error('Unexpected contextual intent')
      return Date.now()-started
    }catch{throw Error('Dapta context synthetic verification failed')}
    finally{if(timer)clearTimeout(timer);controller.abort()}
  }
  const times=await Promise.all(cases.map(probe))
  return {verified:true,intents:cases.map(item=>item.intent),maxObservedMs:Math.max(...times)}
}

// Proof of the new wire protocol, including a prior pending topic and private
// data marker. All samples are invented; no holder data or real payment is used.
export async function verifyDaptaDialogueProvider({env=process.env,fetchImpl=fetch}={}){
  let endpoint;
  try{endpoint=new URL(env.FINSER_MOVIL_SARA_DAPTA_FLOW_URL??'')}
  catch{throw Error('Dapta dialogue provider configuration unavailable')}
  const configuredTimeout=Number(env.FINSER_MOVIL_SARA_DAPTA_TIMEOUT_MS??6000);
  const timeout=Math.min(configuredTimeout,4000);
  if(endpoint.origin!=='https://api.dapta.ai'||endpoint.pathname!==providerPath||endpoint.username||
    endpoint.password||endpoint.hash||!/^\?x-api-key=Il1GJ-[A-Za-z0-9-]{38}$/.test(endpoint.search)||
    !Number.isInteger(configuredTimeout)||configuredTimeout<1||configuredTimeout>8000)throw Error('Dapta dialogue provider configuration unavailable');
  const key=endpoint.searchParams.get('x-api-key');endpoint.search='';
  const vocabulary=JSON.parse(readFileSync(new URL('../../lib/integraciones/movil-ai/collections-live/dapta-dialogue-words.json',import.meta.url),'utf8'));
  const neutral=new Set([...socialWords,...vocabulary.neutral]);
  const validStyle=(value,stage,maximum,neutralOnly=false)=>{
    if(value===null)return true;
    if(typeof value!=='string'||value.length<2||value.length>maximum||value!==value.trim()||value!==value.normalize('NFC')||
       !/^[a-zA-ZáéíóúüñÁÉÍÓÚÜÑ ¿?¡!,.;'-]+$/.test(value))return false;
    const words=value.toLowerCase().match(/[a-záéíóúüñ]+/g)??[],topic=new Set(neutralOnly?[]:vocabulary.topic[stage]??[]);
    const usesTopic=words.some(word=>!neutral.has(word)),social=['social','thanks','general'].includes(stage);
    return words.length>0&&words.every(word=>neutral.has(word)||topic.has(word))&&
      (!(usesTopic||!social)||!words.some(word=>vocabulary.riskyWhenTopic.includes(word)))&&(!usesTopic||!/[¿?]/.test(value));
  };
  const cases=[
    {intent:'greeting',action:'greeting',stage:'social',messages:[{role:'user',text:'hola como estas'}]},
    {intent:'payment-methods',action:'payment-help',stage:'payment-methods',messages:[{role:'user',text:'me puedes enviar el numero de cuenta'},{role:'user',text:'muchas gracias'}]},
    {intent:'device-support',action:'request-document',stage:'device-support',messages:[{role:'user',text:'quiero saber como pagar'},{role:'assistant',text:'medios de pago'},{role:'user',text:'me puedes desbloquear el celular'}]},
    {intent:'credit-summary',action:'balance',stage:'credit-summary',messages:[{role:'user',text:'cuantas cuotas debo'},{role:'assistant',text:'solicita cedula del titular'},{role:'user',text:'dato omitido'}]},
  ];
  async function probe({intent,action,stage,messages}){
    const started=Date.now(),controller=new AbortController();let timer;
    try{
      const deadline=new Promise(resolve=>{timer=setTimeout(()=>{controller.abort();resolve(null)},timeout)});
      const body=JSON.stringify({payload:JSON.stringify({version:2,actor:'sara',messages,native:{action,stage}})});
      const value=await Promise.race([(async()=>readJson(await fetchImpl(endpoint.toString(),{method:'POST',redirect:'error',cache:'no-store',
        signal:controller.signal,headers:{'content-type':'application/json',accept:'application/json','x-api-key':key},body})))(),deadline]);
      if(!exact(value,['result'])||!exact(value.result,['version','intent','lead','closing'])||value.result.version!==2||value.result.intent!==intent||
         ![value.result.lead,value.result.closing].every(part=>part===null||typeof part==='string'))throw Error('Unexpected dialogue response');
      const styled=(value.result.lead!==null&&validStyle(value.result.lead,stage,160))||
        (value.result.closing!==null&&validStyle(value.result.closing,stage,80,true));
      return {ms:Date.now()-started,styled};
    }catch{throw Error('Dapta dialogue synthetic verification failed')}
    finally{if(timer)clearTimeout(timer);controller.abort()}
  }
  // Limit probe concurrency to match the live service's two request slots.
  const results=[];
  for(let position=0;position<cases.length;position+=2)results.push(...await Promise.all(cases.slice(position,position+2).map(probe)));
  if(!results[0].styled||results.filter(result=>result.styled).length<3)throw Error('Dapta dialogue synthetic style verification failed');
  return {verified:true,intents:cases.map(value=>value.intent),styled:results.map(value=>value.styled),maxObservedMs:Math.max(...results.map(value=>value.ms))};
}

// The V3 contract lets Dapta choose the business intent independently from
// a native hint. Verify the live provider with public fictional text before
// activating the new worker; never use a customer conversation for a probe.
export async function verifyDaptaFirstProvider({env=process.env,fetchImpl=fetch}={}){
  let endpoint;
  try{endpoint=new URL(env.FINSER_MOVIL_SARA_DAPTA_FLOW_URL??'')}
  catch{throw Error('Dapta v3 provider configuration unavailable')}
  const configuredTimeout=Number(env.FINSER_MOVIL_SARA_DAPTA_TIMEOUT_MS??6000),timeout=Math.min(configuredTimeout,4000);
  if(endpoint.origin!=='https://api.dapta.ai'||endpoint.pathname!==providerPath||endpoint.username||
    endpoint.password||endpoint.hash||!/^\?x-api-key=Il1GJ-[A-Za-z0-9-]{38}$/.test(endpoint.search)||
    !Number.isInteger(configuredTimeout)||configuredTimeout<1||configuredTimeout>8000)throw Error('Dapta v3 provider configuration unavailable');
  const key=endpoint.searchParams.get('x-api-key');endpoint.search='';
  const fixtures=[
    ['greeting','hola buenas tardes'],
    ['thanks','muchas gracias por la ayuda hasta luego'],
    ['unknown','no se como explicar lo que necesito'],
    ['identity','como puedo validar mi identidad'],
    ['payment-methods','me pueden dar el numero de cuenta para consignar'],
    ['pay-installment','voy a pagar mi cuota'],
    ['next-payment','cuando vence mi proxima cuota'],
    ['installment-count','cuantas cuotas me faltan'],
    ['credit-summary','quiero saber mi saldo total pendiente'],
    ['credit-list','quiero consultar los creditos asociados'],
    ['credit-status','quiero saber si estoy en mora'],
    ['financing-cost','no entiendo por que tanto interes'],
    ['hypothetical-payment','si abono dato omitido cuanto quedaria debiendo'],
    ['payoff','quiero liquidar toda mi deuda'],
    ['receipt','quiero una copia del recibo de pago'],
    ['paz-y-salvo','me dan el paz y salvo'],
    ['payment-history','quiero consultar mi historial de pagos'],
    ['payment-status','me pueden confirmar si recibieron el pago'],
    ['device-support','me bloquearon el celular despues de pagar'],
    ['sales','quiero comprar un celular cuanto cuesta'],
    ['human','quiero hablar con un asesor humano'],
  ].map(([intent,text])=>({intent,messages:[{role:'user',text}],native:{action:'clarification',stage:'general'}}));
  fixtures.push({intent:'extension',messages:[{role:'user',text:'me pueden esperar al lunes para hacer el pago'},{role:'assistant',text:'solicita cedula del titular'},{role:'user',text:'dato omitido'},{role:'user',text:'si se puede pagar ese dia'}],native:{action:'payment-help',stage:'payment-methods'}});
  fixtures.push(
    {label:'saludo-con-error',intent:'greeting',messages:[{role:'user',text:'hoa buenas tardes'}],native:{action:'clarification',stage:'general'}},
    {label:'revisar-cuota',intent:'next-payment',messages:[{role:'assistant',text:'hola con gusto te ayudo'},{role:'user',text:'revisar un pago'}],native:{action:'clarification',stage:'general'}},
    {label:'pago-realizado',intent:'payment-status',messages:[{role:'user',text:'ya pague mi cuota'}],native:{action:'clarification',stage:'general'}},
    {label:'prorroga-varios-mensajes',intent:'extension',messages:[{role:'assistant',text:'resumen del credito disponible'},{role:'user',text:'nesecito una prologa'},{role:'user',text:'xfa'},{role:'user',text:'por favor'}],native:{action:'clarification',stage:'general'}}
  );
  const knownIntents=new Set(fixtures.map(fixture=>fixture.intent));
  const validStyle=(value,max)=>value===null||typeof value==='string'&&value.length>=2&&value.length<=max&&
    value===value.trim()&&value===value.normalize('NFC')&&/^[a-zA-ZáéíóúüñÁÉÍÓÚÜÑ ¿?¡!,.;'-]+$/.test(value);
  async function probe({intent,messages,native}){
    const start=Date.now(),controller=new AbortController();let timer;
    try{
      const deadline=new Promise(resolve=>{timer=setTimeout(()=>{controller.abort();resolve(null)},timeout)});
      const body=JSON.stringify({payload:JSON.stringify({version:3,actor:'sara',messages,native})});
      const value=await Promise.race([(async()=>readJson(await fetchImpl(endpoint.toString(),{
        method:'POST',redirect:'error',cache:'no-store',signal:controller.signal,
        headers:{'content-type':'application/json',accept:'application/json','x-api-key':key},body,
      })))(),deadline]);
      const result=value?.result;
      const contract=exact(value,['result'])&&exact(result,['version','intent','lead','closing'])&&
        result.version===3&&[result.lead,result.closing].every(part=>part===null||typeof part==='string');
      const received=knownIntents.has(result?.intent)?result.intent:'invalid';
      // Style is deliberately independent from the typed intent. The resident
      // strips unsafe prose before presentation without losing a valid query.
      const styleAccepted=contract&&validStyle(result.lead,160)&&validStyle(result.closing,80);
      return {intent,received,contract,styleAccepted,ms:Date.now()-start};
    }catch{return {intent,received:'unavailable',contract:false,styleAccepted:false,ms:Date.now()-start}}
    finally{if(timer)clearTimeout(timer);controller.abort()}
  }
  // Normal resident concurrency is two. Keep the predeploy test equally bounded.
  const results=[];
  for(let offset=0;offset<fixtures.length;offset+=2)results.push(...await Promise.all(fixtures.slice(offset,offset+2).map(probe)));
  // A language model can vary on an isolated synthetic phrase. Retry an
  // initially failed laboratory case once and retain its first result in the
  // report. This never repeats a customer action or changes the live worker.
  const successful=result=>result.contract&&result.received===result.intent;
  const retryCases=fixtures.flatMap((fixture,index)=>successful(results[index])?[]:[{fixture,index}]);
  const retries=[];
  for(let offset=0;offset<retryCases.length;offset+=2)retries.push(...await Promise.all(retryCases.slice(offset,offset+2).map(async ({fixture,index})=>({index,result:await probe(fixture)}))));
  const retried=new Map(retries.map(({index,result})=>[index,result]));
  const failures=retryCases.filter(({index})=>!successful(retried.get(index)));
  if(failures.length)throw Error('Dapta v3 synthetic verification failed: '+failures.map(({fixture,index})=>`${fixture.label??fixture.intent}→${retried.get(index).received}`).join(', '));
  const accepted=results.map((result,index)=>successful(result)?result:retried.get(index));
  return {verified:true,intents:fixtures.map(fixture=>fixture.intent),maxObservedMs:Math.max(...results.concat(retries.map(retry=>retry.result)).map(result=>result.ms)),
    safeStyleSyntax:accepted.filter(result=>result.styleAccepted).length,
    repeatedSyntheticCases:retryCases.map(({fixture,index})=>({intent:fixture.intent,initial:results[index].received,...(fixture.label?{case:fixture.label}:{})}))};
}
