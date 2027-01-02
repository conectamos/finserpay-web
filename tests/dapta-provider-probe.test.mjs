import assert from 'node:assert/strict'
import test from 'node:test'
import {verifyDaptaProvider,verifyDaptaContextProvider,verifyDaptaDialogueProvider,verifyDaptaFirstProvider} from '../scripts/movil-ai-mfin/dapta-provider-probe.mjs'

const key='Il1GJ-'+'a'.repeat(38)
const endpoint='https://api.dapta.ai/api/7496b9a3ee788b2c/finser-pay-motor-conversacional-movil-ai-produccion'
const env={FINSER_MOVIL_SARA_DAPTA_FLOW_URL:`${endpoint}?x-api-key=${key}`,FINSER_MOVIL_SARA_DAPTA_TIMEOUT_MS:'1000'}
const reply=text=>Response.json({result:{version:1,intent:'greeting',reply:text}})

test('predeploy proves both actors through the private header and only synthetic greetings',async()=>{
  const seen=[]
  const result=await verifyDaptaProvider({env,fetchImpl:async(url,options)=>{
    assert.equal(url,endpoint)
    assert.equal(options.headers['x-api-key'],key)
    assert.equal(options.method,'POST')
    assert.equal(options.redirect,'error')
    const {payload}=JSON.parse(options.body)
    const request=JSON.parse(payload)
    assert.deepEqual(request.messages,[{role:'user',text:'Hola'}])
    assert.equal(request.version,1)
    seen.push(request.actor)
    return reply(request.actor==='sofia'?'¡Hola! Qué gusto saludarte hoy.':'¡Hola! Con gusto te ayudo. ¿Qué necesitas?')
  }})
  assert.deepEqual(seen.sort(),['sara','sofia'])
  assert.equal(result.verified,true)
  assert.deepEqual(result.actors,['sara','sofia'])
  assert.ok(result.maxObservedMs>=0)
  assert.equal(JSON.stringify(result).includes(key),false)
})

test('predeploy rejects another endpoint or an invalid credential before making any request',async()=>{
  for(const flowUrl of [endpoint,`${endpoint}?x-api-key=wrong`,`${endpoint.replace('motor-conversacional','otro')}?x-api-key=${key}`]){
    let calls=0
    await assert.rejects(verifyDaptaProvider({env:{...env,FINSER_MOVIL_SARA_DAPTA_FLOW_URL:flowUrl},fetchImpl:async()=>{calls++;return reply('Hola')}}),/configuration unavailable/)
    assert.equal(calls,0)
  }
})

test('predeploy stops when a provider returns an unexpected or unsafe response',async()=>{
  for(const result of [reply('Tu deuda es $100'),Response.json({result:{version:1,intent:'sales',reply:null}}),new Response('unavailable',{status:503})]){
    await assert.rejects(verifyDaptaProvider({env,fetchImpl:async(url,options)=>{
      const actor=JSON.parse(JSON.parse(options.body).payload).actor
      return actor==='sofia'?result:reply('¡Hola! Con gusto te ayudo.')
    }}),/synthetic verification failed/)
  }
})

test('context probe requires three expected intents from multi-turn synthetic messages and no financial answer',async()=>{
  const intents={
    '¿Y cuánto sería para liquidar hoy?':'payoff',
    'Voy a pagar cuota.':'payment-methods',
    'Dos días por favor.':'extension',
  }
  const seen=[]
  const mock=async(url,options)=>{
    assert.equal(url,endpoint)
    assert.equal(options.headers['x-api-key'],key)
    const request=JSON.parse(JSON.parse(options.body).payload)
    assert.equal(request.actor,'sara');assert.equal(request.version,1)
    assert.ok(request.messages.length>=2&&request.messages.some(m=>m.role==='assistant'))
    const intent=intents[request.messages.at(-1).text]
    assert.ok(intent);seen.push(intent)
    return Response.json({result:{version:1,intent,reply:null}})
  }
  const result=await verifyDaptaContextProvider({env,fetchImpl:mock})
  assert.deepEqual(seen.sort(),['extension','payment-methods','payoff'])
  assert.deepEqual(result.intents,['payoff','payment-methods','extension'])
  assert.equal(JSON.stringify(result).includes(key),false)
  await assert.rejects(verifyDaptaContextProvider({env,fetchImpl:async(url,options)=>{
    const response=await mock(url,options),value=await response.json()
    return Response.json({result:{...value.result,reply:'Tu deuda es de 100 pesos'}})
  }}),/synthetic verification failed/)
})

test('dialogue probe verifies v2 natural prose, pending account context, device and redacted credit topics',async()=>{
  const intents={'social':'greeting','payment-methods':'payment-methods','device-support':'device-support','credit-summary':'credit-summary'};
  const seen=[];
  const provider=async(url,options)=>{
    assert.equal(url,endpoint);assert.equal(options.headers['x-api-key'],key);
    const request=JSON.parse(JSON.parse(options.body).payload);
    assert.equal(request.version,2);assert.equal(request.actor,'sara');
    assert.deepEqual(Object.keys(request.native).sort(),['action','stage']);
    assert.equal(JSON.stringify(request).match(/\d{5,}/),null);
    const intent=intents[request.native.stage];assert.ok(intent);seen.push(intent);
    return Response.json({result:{version:2,intent,lead:'Claro, con gusto te ayudo.',closing:null}});
  };
  const result=await verifyDaptaDialogueProvider({env,fetchImpl:provider});
  assert.deepEqual(result.intents,['greeting','payment-methods','device-support','credit-summary']);
  assert.deepEqual(result.styled,[true,true,true,true]);assert.equal(seen.length,4);
  assert.equal(JSON.stringify(result).includes(key),false);
  await assert.rejects(verifyDaptaDialogueProvider({env,fetchImpl:async(url,options)=>{
    const value=await (await provider(url,options)).json();
    return Response.json({result:{...value.result,lead:'Tu crédito quedó aprobado por 1000000 pesos.'}});
  }}),/style verification failed/);
  await assert.rejects(verifyDaptaDialogueProvider({env,fetchImpl:async()=>Response.json({result:{version:1,intent:'greeting',reply:'Hola'}})}),/verification failed/);
});

test('v3 predeploy proves Dapta can direct distinct official operations despite a generic or conflicting native hint',async()=>{
  const expected=new Map([
    ['hola buenas tardes','greeting'],['muchas gracias por la ayuda hasta luego','thanks'],
    ['no se como explicar lo que necesito','unknown'],['como puedo validar mi identidad','identity'],
    ['me pueden dar el numero de cuenta para consignar','payment-methods'],['voy a pagar mi cuota','pay-installment'],
    ['cuando vence mi proxima cuota','next-payment'],['cuantas cuotas me faltan','installment-count'],
    ['quiero saber mi saldo total pendiente','credit-summary'],['quiero consultar los creditos asociados','credit-list'],
    ['quiero saber si estoy en mora','credit-status'],['no entiendo por que tanto interes','financing-cost'],
    ['si abono dato omitido cuanto quedaria debiendo','hypothetical-payment'],['quiero liquidar toda mi deuda','payoff'],
    ['quiero una copia del recibo de pago','receipt'],['me dan el paz y salvo','paz-y-salvo'],
    ['quiero consultar mi historial de pagos','payment-history'],['me pueden confirmar si recibieron el pago','payment-status'],
    ['me bloquearon el celular despues de pagar','device-support'],['quiero comprar un celular cuanto cuesta','sales'],
    ['quiero hablar con un asesor humano','human'],['si se puede pagar ese dia','extension'],
    ['hoa buenas tardes','greeting'],['revisar un pago','next-payment'],['ya pague mi cuota','payment-status'],['por favor','extension'],
  ]);
  const seen=[];let concurrent=0,maximum=0;
  const mock=async(url,options)=>{
    assert.equal(url,endpoint);assert.equal(options.headers['x-api-key'],key);
    const request=JSON.parse(JSON.parse(options.body).payload);
    assert.equal(request.version,3);assert.equal(request.actor,'sara');
    assert.deepEqual(Object.keys(request.native).sort(),['action','stage']);
    assert.equal(JSON.stringify(request).match(/\d{5,}/),null);
    const intent=expected.get(request.messages.at(-1).text);
    assert.ok(intent);seen.push(intent);
    if(request.messages.at(-1).text==='si se puede pagar ese dia'){
      assert.equal(request.native.action,'payment-help');
      assert.equal(request.messages.at(-2).text,'dato omitido');
    }
    if(request.messages.at(-1).text==='por favor'){
      assert.equal(request.messages.at(-2).text,'xfa');
      assert.equal(request.messages.at(-3).text,'nesecito una prologa');
    }
    concurrent++;maximum=Math.max(concurrent,maximum);
    await new Promise(resolve=>setTimeout(resolve,1));concurrent--;
    return Response.json({result:{version:3,intent,lead:'Con gusto te ayudo.',closing:null}});
  };
  const result=await verifyDaptaFirstProvider({env,fetchImpl:mock});
  assert.deepEqual(result.intents,[...expected.values()]);assert.equal(seen.length,expected.size);
  assert.equal(result.safeStyleSyntax,expected.size);
  assert.deepEqual(result.repeatedSyntheticCases,[]);
  assert.ok(maximum<=2);assert.equal(result.verified,true);assert.equal(JSON.stringify(result).includes(key),false);
  let unknownAttempts=0;
  const recovered=await verifyDaptaFirstProvider({env,fetchImpl:async(url,options)=>{
    const value=await (await mock(url,options)).json();
    if(value.result.intent==='unknown'&&++unknownAttempts===1)value.result.intent='greeting';
    return Response.json(value);
  }});
  assert.equal(unknownAttempts,2);
  assert.deepEqual(recovered.repeatedSyntheticCases,[{intent:'unknown',initial:'greeting'}]);
  await assert.rejects(verifyDaptaFirstProvider({env,fetchImpl:async(url,options)=>{
    const value=await (await mock(url,options)).json();
    const request=JSON.parse(JSON.parse(options.body).payload);
    if(request.messages.at(-1).text==='revisar un pago')value.result.intent='payment-status';
    return Response.json(value);
  }}),/revisar-cuota→payment-status/);
  await assert.rejects(verifyDaptaFirstProvider({env,fetchImpl:async()=>Response.json({result:{version:2,intent:'greeting',lead:null,closing:null}})}),/v3 synthetic verification failed/);
  const unsafeStyle=await verifyDaptaFirstProvider({env,fetchImpl:async(url,options)=>{
    const value=await (await mock(url,options)).json();
    return Response.json({result:{...value.result,lead:'Saldo confirmado 1000000'}});
  }});
  assert.equal(unsafeStyle.safeStyleSyntax,0,'safe native presentation still filters untrusted prose');
  await assert.rejects(verifyDaptaFirstProvider({env,fetchImpl:async()=>Response.json({result:{version:3,intent:'greeting',lead:3,closing:null}})}),/v3 synthetic verification failed/);
});
