import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'

const root=process.cwd()
const url=file=>pathToFileURL(join(root,file)).href
const installer=url('tests/collections-live-installer.test.mjs')
const fixture=url('tests/voice-collections-fixture.mjs')
const sourceFixture=url('tests/sara-dapta-context-integration.test.mjs')
const suite=url('tests/sara-dapta-resident-native.test.mjs')
const registered=[]
// Optional lab-only reproduction against the exact prior public-context SQL.
// Running the regular test never selects older source.
const baselineSource=process.argv.includes('--baseline-context')?new Map([
  'scripts/movil-ai-mfin/sara-dapta-context.mjs',
  'scripts/movil-ai-mfin/sara-payoff-context.mjs',
  'scripts/movil-ai-mfin/sara-dapta-context-health.mjs',
  'scripts/movil-ai-mfin/install-collections-live.mjs'
].map(file=>[url(file),execFileSync('git',['show','a45d72102ae9f57c9882956178502d454d9372f4:'+file],{cwd:root,encoding:'utf8'})])):new Map()
const roles=['movil_collections_live_worker','movil_collections_identity_reader']
const passwords=Object.fromEntries(roles.map((role,index)=>[role,Buffer.alloc(32,10+index).toString('base64url')]))
globalThis.__residentTestRegister=(label,options,run)=>registered.push({label,options,run})
function once(value,find,replacement){
  assert.equal(value.split(find).length,2,'native harness anchor')
  return value.replace(find,replacement)
}
registerHooks({load(location,context,next){
  const loaded=next(location,context)
  if(baselineSource.has(location))return {...loaded,source:baselineSource.get(location)}
  if(location===installer){
    const source=readFileSync(new URL(location),'utf8')
    const start=source.indexOf('  const identityTest='),end=source.indexOf(' }finally{await admin?.end()')
    assert.ok(start>0&&end>start)
    const replacement=`  await (await import(${JSON.stringify(import.meta.url)})).runNative(admin,createClient,{dbPassword,pem},t);\n`
    return {...loaded,source:once(source.slice(0,start)+replacement+source.slice(end),'timeout:180000},async()=>{','timeout:180000},async(t)=>{')}
  }
  if(location===fixture){
    return {...loaded,source:once(readFileSync(new URL(location),'utf8'),'const db=new PGlite()','const db=await globalThis.__nativeResidentFixture()')}
  }
  if(location===sourceFixture){
    const source=readFileSync(new URL(location),'utf8')
    // This existing integration fixture was already proven with native PG.
    // Export it in-memory and register no tests so the new resident test uses
    // exactly the same complete installed schema without copying setup.
    return {...loaded,source:once(source,"import test from 'node:test'","const test=()=>undefined")+"\nexport {contextFixture}\n"}
  }
  if(location===suite){
    return {...loaded,source:once(readFileSync(new URL(location),'utf8'),"import test from 'node:test'","const test=globalThis.__residentTestRegister")}
  }
  return loaded
}})

export async function runNative(admin,createClient,{dbPassword,pem},t){
  const result=(await admin.query("SELECT current_setting('server_version_num')::int AS version,ssl,version AS tls FROM pg_stat_ssl WHERE pid=pg_backend_pid()")).rows[0]
  assert.ok(result.version>=180000&&result.version<190000&&result.ssl&&admin.connection.stream.authorized===true)
  const clients=new Set(),closing=[],workerSessions=new Set()
  let sequence=0
  globalThis.__nativeResidentFixture=async()=>{
    const database=`sara_resident_native_${++sequence}`
    await admin.query('CREATE DATABASE '+database)
    async function open(role='postgres',password=dbPassword){
      const client=createClient({user:role,password,database,ssl:{rejectUnauthorized:true,ca:pem}})
      await client.connect()
      assert.equal(client.connection.stream.authorized,true)
      clients.add(client)
      // Exercise the runtime's own per-transaction guard, not an inherited
      // lab-only shortcut that can conceal expensive reader plans.
      if(role==='postgres')await client.query('SET jit=off')
      else await client.query('SET jit=on')
      await client.query("SET statement_timeout='8000ms'")
      if(role!=='postgres')workerSessions.add((await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid)
      return client
    }
    async function connection(){
      const client=await open()
      return {
        query:(...args)=>client.query(...args),
        exec:sql=>client.query(sql),
        close:async()=>{clients.delete(client);await client.end()},
        fork:connection,
        async runtimePool(capture){
          for(const role of roles)await client.query(`ALTER ROLE "${role}" LOGIN PASSWORD '${passwords[role]}'`)
          return {
            pem,passwords,
            factory(config){
              const routed=config.connectionString?new URL(config.connectionString):null
              const role=routed?decodeURIComponent(routed.username):config.user
              const supplied=routed?decodeURIComponent(routed.password):config.password
              assert.ok(roles.includes(role))
              assert.equal(supplied,passwords[role])
              assert.equal(config.ssl.rejectUnauthorized,true)
              assert.equal(routed?.hostname??config.host,'postgres.railway.internal')
              return {async connect(){
                const actual=await open(role,passwords[role])
                return {async query(sql,params){
                  try{
                    if(sql.includes('movil_collections_identity.read_bundle(')){
                      assert.equal((await actual.query('SHOW jit')).rows[0].jit,'off')
                      assert.equal((await actual.query('SHOW transaction_read_only')).rows[0].transaction_read_only,'on')
                    }
                    const result=await actual.query(sql,params);capture?.(sql,params,result.rows,null);return result
                  }
                  catch(error){capture?.(sql,params,[],error);throw error}
                },release(){clients.delete(actual);closing.push(actual.end())}}
              }}
            }
          }
        }
      }
    }
    return connection()
  }
  try{
    await import(suite)
    assert.equal(registered.length,1)
    for(const item of registered)await t.test(item.label,item.options,item.run)
    assert.equal(sequence,1)
    assert.ok(workerSessions.size>1,'resident SQL uses independent actual login/TLS sessions')
    console.log('PG18/TLS real-resident:',result.version,result.tls,'authorized peer;',workerSessions.size,'actual restricted worker sessions')
  }finally{
    for(const client of clients)await client.end().catch(()=>{})
    await Promise.allSettled(closing)
    delete globalThis.__nativeResidentFixture
    delete globalThis.__residentTestRegister
  }
}
await import(installer)
