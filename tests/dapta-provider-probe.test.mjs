import assert from 'node:assert/strict'
import test from 'node:test'
import {verifyDaptaProvider} from '../scripts/movil-ai-mfin/dapta-provider-probe.mjs'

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
