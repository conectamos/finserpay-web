import assert from 'node:assert/strict'
import test from 'node:test'
import {verifyDaptaProvider,verifyDaptaContextProvider,verifyDaptaDialogueProvider} from '../scripts/movil-ai-mfin/dapta-provider-probe.mjs'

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
