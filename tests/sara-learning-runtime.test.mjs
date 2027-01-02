import assert from 'node:assert/strict'
import test from 'node:test'
import path from 'node:path'
import {readFileSync} from 'node:fs'
import {X509Certificate} from 'node:crypto'
import {createJiti} from 'jiti'

const root=path.resolve(import.meta.dirname,'..')
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}})
const {createCollectionsLiveExecutor}=await jiti.import('../lib/integraciones/movil-ai/collections-live/executor.ts')
const {createCollectionsLiveRuntime}=await jiti.import('../lib/integraciones/movil-ai/collections-live/runtime.ts')
const catalog=JSON.parse(readFileSync(new URL('../lib/integraciones/movil-ai/collections-live/sara-learning-catalog.json',import.meta.url)))
const sofiaCopy=JSON.parse(readFileSync(new URL('../lib/integraciones/movil-ai/collections-live/sofia-commercial-copy.json',import.meta.url)))
const ca=new X509Certificate(readFileSync(new URL('../scripts/movil-ai-mfin/tls-ca-root-fixture.pem',import.meta.url)))
const now=new Date(Date.parse(ca.validFrom)+10_000)
const prefix='FINSER_MOVIL_COLLECTIONS_LIVE_'
const scope='MCOL-S-'+'1'.repeat(32),revision='OWNER-REV-0001',proof='a'.repeat(64)
const owner={scopeRef:scope,ownerRevision:revision,proofDigest:proof}
const role='movil_collections_live_worker'
const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0')
const turn={inbound_id:uuid(1),conversation_id:uuid(2),conversation_version:1,inbound_at:new Date(now-1000),
  proof_ref:'TEST-PROOF-001',observed_at:new Date(now-500),valid_until:new Date(+now+10_000)}

test('only exact catalog alternatives for the same public action are eligible in learning mode',async()=>{
 let rows=[]
 const executor=learningEnabled=>createCollectionsLiveExecutor({enabled:true,learningEnabled,source:{observe:async()=>rows},
   provider:{},referenceKey:Buffer.alloc(32,4),clock:()=>now})
 for(const entry of catalog){
   rows=[{...turn,action_kind:entry.kind,reply_text:entry.baseline}]
   assert.equal((await executor(false).observe(owner)).status,'observed')
   rows[0].reply_text=entry.alternative
   assert.equal((await executor(true).observe(owner)).turns[0].decision.message,entry.alternative)
   assert.equal((await executor(false).observe(owner)).status,'blocked')
   for(const category of ['handoff','document','thanks']){
     rows[0].action_kind=category
     assert.equal((await executor(true).observe(owner)).status,'blocked')
   }
 }
 rows=[{...turn,action_kind:'greeting',reply_text:'Una respuesta escrita en el chat de muestra.'}]
 assert.equal((await executor(true).observe(owner)).status,'blocked')
})

function environment(enabled){
 return {[prefix+'ENABLED']:'true',[prefix+'PUBLIC_ONLY']:'true',[prefix+'RESIDENT_ENABLED']:'true',
   [prefix+'DISPATCHER']:'finser-resident',[prefix+'LEARNING_ENABLED']:enabled?'true':'false',
   [prefix+'SCOPE_REF']:scope,[prefix+'PG_ROLE']:role,[prefix+'PG_CA_PEM']:ca.toString(),[prefix+'PG_CA_SHA256']:ca.fingerprint256,
   [prefix+'DATABASE_URL']:'postgresql://'+role+':'+Buffer.alloc(32,5).toString('base64url')+'@postgres.railway.internal/lab',
   [prefix+'REQUEST_KEY_ID']:'lab-request',[prefix+'REQUEST_KEY_HEX']:Buffer.alloc(32,1).toString('hex'),
   [prefix+'RESPONSE_KEY_ID']:'lab-response',[prefix+'RESPONSE_KEY_HEX']:Buffer.alloc(32,2).toString('hex'),
   [prefix+'REFERENCE_KEY_HEX']:Buffer.alloc(32,3).toString('hex'),
   WHATSAPP_ATTENTION_PHONE_NUMBER_ID:'1162059967000416',WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:'2148284059050848'}
}

function lab(enabled,review=async()=>{},commercial=false,options={}){
 const txs=[],messages=[]
 let sent=false,providers=0,holderReads=0
 const modeCopy=enabled?'copy-v1':null
 const greeting=catalog.find(item=>item.kind==='greeting')
 const reply=commercial?sofiaCopy.askModeIphone13:enabled?greeting.alternative:greeting.baseline
 const financialTurn={...turn,inbound_id:uuid(11),conversation_id:uuid(12),action_kind:'balance',reply_text:'',
   ...(options.financialAgeMilliseconds?{inbound_at:new Date(now-options.financialAgeMilliseconds)}:{})}
 const pool=(config)=>({async connect(){
   if(config.user==='movil_collections_identity_reader'){
     holderReads++
     if(options.holderNoMatch)return {async query(sql){
       if(sql.startsWith('SELECT session_user'))return {rows:[{login:config.user,role:config.user,encrypted:true,restricted:true,no_memberships:true,no_tables:true,no_schema_create:true,no_other_definers:true}]}
       if(sql.includes('movil_collections_identity.read_bundle'))return {rows:[{bundle:null,source_digest:null}]}
       if(['BEGIN READ ONLY','COMMIT','ROLLBACK','SET LOCAL jit=off','SET LOCAL plan_cache_mode=force_generic_plan','SET LOCAL log_parameter_max_length_on_error=0'].includes(sql))return {rows:[]}
       assert.fail('unexpected identity operation')
     },release(){}}
     throw Error('sensitive simulated holder error')
   }
   if(options.connectFailure)throw Object.assign(Error('sensitive simulated connect error'),{code:'08006'})
   const tx={mode:null,sales:null,jitDisabled:false,name:null,started:false,completed:false}
   txs.push(tx)
   return {async query(sql,args=[]){
     if(sql.startsWith('SELECT session_user')){
       if(options.roleFailure)throw Object.assign(Error('sensitive simulated role query error'),{code:'57014'})
       return {rows:[{login:role,role,encrypted:!options.roleRejected,restricted:true,no_memberships:true,no_tables:true,no_schema_create:true,no_other_definers:true}]}
     }
     if(sql.startsWith('BEGIN')){
       if(options.transactionFailure)throw Object.assign(Error('sensitive simulated transaction error'),{code:'secret-non-sqlstate'})
       tx.started=true;return {rows:[]}
     }
     if(sql==='COMMIT'||sql==='ROLLBACK'){tx.completed=true;return {rows:[]}}
     assert.equal(tx.started,true)
     if(sql==='SET LOCAL jit=off'){
       assert.equal(tx.name,null);assert.equal(tx.jitDisabled,false);tx.jitDisabled=true;return {rows:[]}
     }
     if(sql==="SELECT set_config('finser.sara_learning_mode',$1,true)"){
       assert.equal(tx.name,null);tx.mode=args[0];return {rows:[]}
     }
     if(sql==="SELECT set_config('finser.sofia_commercial_mode',$1,true)"){
       assert.equal(tx.name,null);assert.deepEqual(args,['v1']);tx.sales=args[0];return {rows:[]}
     }
     tx.name=/movil_collections_live[.](\w+)/.exec(sql)?.[1]
     assert.equal(tx.jitDisabled,['observe','reserve','start_send'].includes(tx.name))
     assert.equal(tx.sales,commercial&&['observe','reserve','start_send'].includes(tx.name)?'v1':null)
     switch(tx.name){
       case 'resident_admit':
         if(tx.mode==='refresh-v1'){if(await review()===false)return {rows:[]}}
         else assert.equal(tx.mode,null)
         if(options.denyOwner)return {rows:[]}
         if(options.admissionFailure)throw Object.assign(Error('sensitive simulated admission error'),{code:'42501'})
         return {rows:[{owner_revision:revision,proof_digest:proof}]}
       case 'observe':{
         assert.equal(tx.mode,modeCopy)
         if(options.observationFailure)throw Object.assign(Error('sensitive simulated observe error'),{code:'57014'})
         if(sql.includes('/* extension-preparation */')){
           tx.extensionScan=true
           if(options.extensionFailure)throw Object.assign(Error('sensitive simulated extension error'),{code:'57014'})
         }
         if(options.financialOnly)return {rows:sent?[]:[financialTurn]}
         const changed=options.changeAfterExtension&&!tx.extensionScan
         const rows=sent||options.empty?[]:[{...turn,action_kind:commercial?'sales':'greeting',reply_text:changed?'¡Buenas noches! Cuéntame, ¿qué necesitas revisar de tu crédito?':reply}]
         return {rows:options.financialRow?[financialTurn,...rows]:rows}
       }
       case 'reserve':{
         const source=options.financialOnly?financialTurn:turn
         assert.equal(tx.mode,modeCopy);assert.equal(args[3],source.inbound_id)
         return {rows:[{result:'reserved',outbox_id:uuid(3),lease_token:uuid(4),contact_key:'573000000000',inbound_at:source.inbound_at,inbound_wamid:'wamid.lab',reply_text:options.financialOnly?args[8]:reply}]}
       }
       case 'start_send':assert.equal(tx.mode,modeCopy);return {rows:[{started:true}]}
       case 'finish_send':assert.equal(tx.mode,null);sent=true;return {rows:[{state:'accepted'}]}
       case 'read_receipt':assert.equal(tx.mode,null);return {rows:[{...(options.financialOnly?financialTurn:turn),outbox_id:uuid(3),occurred_at:now,status:'accepted'}]}
       default:assert.fail('unexpected data operation')
     }
   },release(){assert.ok(tx.completed)}}
 }})
 const env=environment(enabled)
 if(commercial)env[prefix+'SOFIA_COMMERCIAL_ENABLED']='true'
 if(options.financialRow||options.financialOnly||options.extensions){
   const identity='FINSER_MOVIL_COLLECTIONS_IDENTITY_'
   const identityRole='movil_collections_identity_reader'
   Object.assign(env,{[prefix+'PUBLIC_ONLY']:'false',[prefix+'FINANCIAL_ENABLED']:'true',
     [prefix+'SARA_EXTENSIONS_ENABLED']:options.extensions?'true':'false',
     [identity+'ENABLED']:'true',[identity+'APPROVED']:'true',[identity+'SCOPE_REF']:scope,[identity+'PG_ROLE']:identityRole,
     [identity+'DATABASE_URL']:'postgresql://'+identityRole+':'+Buffer.alloc(32,6).toString('base64url')+'@postgres.railway.internal/lab',
     [identity+'PG_CA_PEM']:ca.toString(),[identity+'PG_CA_SHA256']:ca.fingerprint256})
 }
 const runtime=createCollectionsLiveRuntime(env,()=>{
   providers++
   return {verifyConnection:async()=>{},sendText:async(input,start)=>{
     await start();messages.push(input.text);return {providerMessageId:'wamid.synth',recipient:input.recipient}
   }}
 },pool,options.clock??(()=>now))
 return {runtime,txs,messages,providers:()=>providers,holderReads:()=>holderReads,reply,env}
}

test('baseline runtime does no review work, and no custom SQL setting appears on dispatch',async()=>{
 const f=lab(false)
 assert.equal(await f.runtime.refreshLearning(),false)
 assert.equal(f.txs.length,0);assert.equal(f.providers(),0)
 assert.deepEqual(await f.runtime.tick(),{observed:1,accepted:1,held:0})
 assert.deepEqual(f.messages,['*Sara · FINSER PAY:*\n'+f.reply])
 assert.ok(f.txs.every(tx=>tx.mode===null))
})

test('the resident distinguishes successful empty observations from an admission or feed failure',async t=>{
 const warnings=[]
 t.mock.method(console,'warn',(...args)=>warnings.push(args[1]))
 let at=+now
 const live=lab(false,undefined,false,{empty:true,clock:()=>new Date(at)})
 assert.deepEqual(await live.runtime.tick(),{observed:0,accepted:0,held:0})
 at+=20_000
 assert.equal(live.runtime.observationHealth().lastHealthyAgeMs,20_000)
 assert.deepEqual(await live.runtime.tick(),{observed:0,accepted:0,held:0})
 assert.equal(live.runtime.observationHealth().lastHealthyAgeMs,0)
 assert.equal(live.runtime.observationHealth().consecutiveFailures,0)
 at+=29_999;live.runtime.checkObservationHealth()
 assert.ok(!warnings.includes('observation-stalled'))
 at++;live.runtime.checkObservationHealth();live.runtime.checkObservationHealth()
 assert.equal(warnings.filter(stage=>stage==='observation-stalled').length,1)
 assert.deepEqual(await live.runtime.tick(),{observed:0,accepted:0,held:0})
 assert.ok(warnings.includes('observation-recovered'))
 for(const unavailable of [{denyOwner:true},{observationFailure:true}]){
   const failing=lab(false,undefined,false,{...unavailable,clock:()=>new Date(at)})
   assert.deepEqual(await failing.runtime.tick(),{observed:0,accepted:0,held:1})
   assert.equal(failing.runtime.observationHealth().lastHealthyAgeMs,null)
   assert.equal(failing.runtime.observationHealth().consecutiveFailures,1)
 }
 live.env[prefix+'RESIDENT_ENABLED']='false'
 live.runtime.checkObservationHealth()
 assert.equal(live.runtime.observationHealth().enabled,false)
 assert.equal(live.runtime.observationHealth().lastHealthyAgeMs,null)
})

test('a completed lookup that cannot verify a credit sends the neutral reply once without payment instructions',async t=>{
 t.mock.method(console,'warn',()=>{})
 const f=lab(false,undefined,false,{financialOnly:true,holderNoMatch:true})
 const {saraTerminalCreditDenial}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts')
 assert.deepEqual(await f.runtime.tick(),{observed:1,accepted:1,held:0})
 assert.deepEqual(await f.runtime.tick(),{observed:0,accepted:0,held:0})
 assert.deepEqual(f.messages,['*Sara · FINSER PAY:*\n'+saraTerminalCreditDenial])
 assert.doesNotMatch(f.messages[0],/efecty|bancolombia|bre-b|medio de pago/i)
 assert.doesNotMatch(f.messages[0],/https?:\/\/|Validar identidad/i)
 assert.match(f.messages[0],/revisar la cédula del titular/)
 assert.equal(f.txs.filter(tx=>tx.name==='reserve').length,1)
})

test('a temporary credit read failure stays unsent and contributes only aggregate aged-pending evidence',async t=>{
 const warnings=[]
 t.mock.method(console,'warn',(...args)=>warnings.push(args))
 let at=+now
 const f=lab(false,undefined,false,{financialOnly:true,financialAgeMilliseconds:130_000,clock:()=>new Date(at)})
 assert.deepEqual(await f.runtime.tick(),{observed:0,accepted:0,held:0})
 assert.equal(f.runtime.observationHealth().pendingCount,1)
 assert.equal(f.runtime.observationHealth().oldestPendingAgeMs,130_000)
 at+=30_000
 // The excluded financial row is observed again, without creating a reply.
 assert.deepEqual(await f.runtime.tick(),{observed:0,accepted:0,held:0})
 assert.equal(f.messages.length,0)
 assert.equal(f.txs.filter(tx=>tx.name==='reserve').length,0)
 const aged=warnings.find(args=>args[1]==='aged-pending')
 assert.equal(aged?.[2].pendingCount,1)
 assert.equal(aged?.[2].oldestPendingAgeMs,160_000)
 assert.doesNotMatch(JSON.stringify(aged),/sensitive|wamid|5730|00000000-0000/)
})

test('an unavailable extension scan permits one protected read per cycle and still sends an ordinary greeting once',async t=>{
 const warns=[]
 t.mock.method(console,'warn',(...args)=>warns.push(args.join(' ')))
 const f=lab(false,undefined,false,{extensions:true,extensionFailure:true,financialRow:true})
 assert.deepEqual(await f.runtime.tick(),{observed:1,accepted:1,held:0})
 assert.deepEqual(await f.runtime.tick(),{observed:0,accepted:0,held:0})
 assert.deepEqual(f.messages,['*Sara · FINSER PAY:*\n'+f.reply])
 assert.equal(f.txs.filter(tx=>tx.extensionScan).length,2)
 assert.equal(f.txs.filter(tx=>tx.name==='reserve').length,1)
 assert.equal(f.holderReads(),2)
 assert.ok(f.txs.every(tx=>tx.completed))
 assert.deepEqual(warns,['[collections-resident] held db-extension-observe-statement-57014','[collections-resident] held extension-scan-unavailable','[collections-resident] held db-identity-connect-unknown','[collections-resident] held financial-row-unavailable'])
})

test('a failed verified holder read holds only its financial row while Sara sends an ordinary greeting',async t=>{
 const warns=[]
 t.mock.method(console,'warn',(...args)=>warns.push(args.join(' ')))
 const f=lab(false,undefined,false,{financialRow:true})
 assert.deepEqual(await f.runtime.tick(),{observed:1,accepted:1,held:0})
 assert.deepEqual(await f.runtime.tick(),{observed:0,accepted:0,held:0})
 assert.deepEqual(f.messages,['*Sara · FINSER PAY:*\n'+f.reply])
 assert.equal(f.txs.filter(tx=>tx.name==='reserve').length,1)
 assert.equal(f.holderReads(),2)
 assert.deepEqual(warns,['[collections-resident] held db-identity-connect-unknown','[collections-resident] held financial-row-unavailable'])
})

test('a failed holder read during extension preparation is not retried during its dispatch cycle',async t=>{
 const warns=[]
 t.mock.method(console,'warn',(...args)=>warns.push(args.join(' ')))
 const f=lab(false,undefined,false,{extensions:true,financialRow:true})
 assert.deepEqual(await f.runtime.tick(),{observed:1,accepted:1,held:0})
 assert.deepEqual(f.messages,['*Sara · FINSER PAY:*\n'+f.reply])
 assert.equal(f.holderReads(),1)
 assert.equal(f.txs.filter(tx=>tx.name==='reserve').length,1)
 assert.deepEqual(warns,['[collections-resident] held db-identity-connect-unknown','[collections-resident] held financial-row-unavailable','[collections-resident] held extension-scan-unavailable'])
})

test('a successful extension feed is read once for discovery and each actual dispatch re-observes',async t=>{
 const f=lab(false,undefined,false,{extensions:true})
 assert.deepEqual(await f.runtime.tick(),{observed:1,accepted:1,held:0})
 assert.deepEqual(await f.runtime.tick(),{observed:0,accepted:0,held:0})
 assert.equal(f.txs.filter(tx=>tx.extensionScan).length,2)
 assert.equal(f.txs.filter(tx=>tx.name==='observe'&&!tx.extensionScan).length,1)
 assert.equal(f.txs.filter(tx=>tx.name==='reserve').length,1)
 assert.deepEqual(f.messages,['*Sara · FINSER PAY:*\n'+f.reply])
 const changed=lab(false,undefined,false,{extensions:true,changeAfterExtension:true})
 assert.deepEqual(await changed.runtime.tick(),{observed:1,accepted:0,held:1})
 assert.equal(changed.txs.filter(tx=>tx.extensionScan).length,1)
 assert.equal(changed.txs.filter(tx=>tx.name==='observe'&&!tx.extensionScan).length,1)
 assert.deepEqual(changed.messages,[])
 assert.equal(changed.txs.filter(tx=>tx.name==='reserve').length,0)
})

test('missing or unavailable owner admission never opens a financial scan or dispatches',async t=>{
 const warns=[]
 t.mock.method(console,'warn',(...args)=>warns.push(args.join(' ')))
 for(const options of [{denyOwner:true},{admissionFailure:true}]){
   const f=lab(false,undefined,false,{extensions:true,financialRow:true,...options})
   for(let attempt=0;attempt<2;attempt++)assert.deepEqual(await f.runtime.tick(),{observed:0,accepted:0,held:1})
   assert.deepEqual(f.messages,[])
   assert.deepEqual(f.txs.map(tx=>tx.name),['resident_admit','resident_admit'])
   assert.equal(f.holderReads(),0)
   assert.ok(f.txs.every(tx=>tx.completed))
 }
 assert.deepEqual(warns,['[collections-resident] held owner-admission-denied','[collections-resident] held db-admit-statement-42501','[collections-resident] held owner-admission-unavailable'])
})

test('native database diagnostics distinguish connect, role, rejection and transaction without exposing error data',async t=>{
 const warns=[]
 t.mock.method(console,'warn',(...args)=>warns.push(args.join(' ')))
 for(const options of [{connectFailure:true},{roleFailure:true},{roleRejected:true},{transactionFailure:true}]){
   const f=lab(false,undefined,false,options)
   for(let attempt=0;attempt<2;attempt++)assert.deepEqual(await f.runtime.tick(),{observed:0,accepted:0,held:1})
   assert.deepEqual(f.messages,[])
   assert.ok(f.txs.every(tx=>tx.completed))
 }
 assert.deepEqual(warns.filter(message=>message.includes('db-')),[
   '[collections-resident] held db-admit-connect-08006',
   '[collections-resident] held db-admit-role-57014',
   '[collections-resident] held db-admit-role-rejected-unknown',
   '[collections-resident] held db-admit-transaction-unknown'
 ])
 assert.ok(warns.every(message=>!message.includes('sensitive')&&!message.includes('secret')))
})

test('invalid runtime configuration is held before opening databases or creating a provider',async t=>{
 const warns=[]
 t.mock.method(console,'warn',(...args)=>warns.push(args.join(' ')))
 const env={...environment(false),[prefix+'PG_CA_SHA256']:'b'.repeat(64)}
 let opened=0,providers=0
 const runtime=createCollectionsLiveRuntime(env,()=>{providers++;throw Error('unexpected transport')},()=>{opened++;throw Error('unexpected database')},()=>now)
 for(let attempt=0;attempt<2;attempt++)assert.deepEqual(await runtime.tick(),{observed:0,accepted:0,held:1})
 assert.equal(opened,0);assert.equal(providers,0)
 assert.deepEqual(warns,['[collections-resident] held runtime-init-unavailable'])
})

test('Sofía sends one reply from the ordinary outbox independent of whether Sara learns',async()=>{
 for(const learning of [false,true]){
   const f=lab(learning,undefined,true)
   await f.runtime.refreshLearning()
   assert.deepEqual(await f.runtime.tick(),{observed:1,accepted:1,held:0})
   assert.deepEqual(await f.runtime.tick(),{observed:0,accepted:0,held:0})
   assert.deepEqual(f.messages,['*Sofía · MOVIL AI:*\n'+sofiaCopy.askModeIphone13])
   assert.equal(f.txs.filter(tx=>tx.name==='reserve').length,1)
   assert.equal(f.txs.filter(tx=>tx.name==='start_send').length,1)
 }
})

test('review requires live ownership and the same verified CA and dedicated login as message processing',async()=>{
 for(const [name,value,shouldReject] of [
   ['ENABLED','false',false],['RESIDENT_ENABLED','false',false],['DISPATCHER','external',false],
   ['PG_CA_SHA256','b'.repeat(64),true],['PG_ROLE','unrecognized_login',true]
 ]){
   const env={...environment(true),[prefix+name]:value}
   let opened=0,providers=0
   const runtime=createCollectionsLiveRuntime(env,()=>{providers++;throw Error('unexpected transport')},()=>{opened++;throw Error('unexpected SQL')},()=>now)
   if(shouldReject)await assert.rejects(runtime.refreshLearning());else assert.equal(await runtime.refreshLearning(),false)
   assert.equal(opened,0);assert.equal(providers,0)
 }
})

test('a slow or failed review does not delay dispatch; concurrent reviews coalesce and retry later',async()=>{
 let enter,release,attempts=0
 const started=new Promise(resolve=>{enter=resolve})
 const pending=new Promise(resolve=>{release=resolve})
 const f=lab(true,async()=>{if(++attempts===1){enter();await pending;throw Error('synthetic review failure')}})
 const a=f.runtime.refreshLearning(),b=f.runtime.refreshLearning()
 await started
 assert.equal(attempts,1);assert.equal(f.providers(),0);assert.deepEqual(f.messages,[])
 assert.deepEqual(await f.runtime.tick(),{observed:1,accepted:1,held:0})
 assert.deepEqual(f.messages,['*Sara · FINSER PAY:*\n'+f.reply])
 release()
 assert.ok((await Promise.allSettled([a,b])).every(result=>result.status==='rejected'))
 assert.equal(await f.runtime.refreshLearning(),true)
 assert.equal(attempts,2)
 assert.deepEqual(f.messages,['*Sara · FINSER PAY:*\n'+f.reply])
 assert.ok(f.txs.every(tx=>tx.completed))
})

test('refresh reports an empty admission as pending and shares a confirmed admission between callers',async()=>{
 let attempts=0
 const f=lab(true,async()=>++attempts>1)
 assert.equal(await f.runtime.refreshLearning(),false)
 assert.deepEqual(await Promise.all([f.runtime.refreshLearning(),f.runtime.refreshLearning()]),[true,true])
 assert.equal(attempts,2);assert.equal(f.providers(),0)
})

test('resident retries a pending daily review after five minutes and a confirmed one after thirty, independently of dispatch',async t=>{
 const {startCollectionsResidentWorker}=await jiti.import('../lib/integraciones/movil-ai/collections-live/resident.ts')
 const settings={NODE_ENV:'production',NEXT_PHASE:'',...environment(true)}
 const original=Object.fromEntries(Object.keys(settings).map(key=>[key,process.env[key]]))
 Object.assign(process.env,settings)
 const priorState=globalThis.__finserCollectionsResident
 delete globalThis.__finserCollectionsResident
 t.after(()=>{
   for(const [key,value] of Object.entries(original))if(value===undefined)delete process.env[key];else process.env[key]=value
   if(priorState)globalThis.__finserCollectionsResident=priorState;else delete globalThis.__finserCollectionsResident
 })
 const timers=[],warns=[]
 const schedule=(run,ms)=>{const timer={run,ms,unref(){}};timers.push(timer);return timer}
 t.mock.method(globalThis,'setInterval',schedule)
 t.mock.method(globalThis,'setTimeout',schedule)
 t.mock.method(console,'warn',(...args)=>warns.push(args.join(' ')))
 let ticks=0,reviews=0,release
 const delayed=new Promise(resolve=>{release=resolve})
 const runtime={async tick(){ticks++;return {accepted:0,observed:0,held:1}},async refreshLearning(){
   reviews++
   if(reviews===2)throw Error('sensitive simulated upstream text')
   if(reviews===4)return delayed
   return reviews===3
 }}
 const settle=()=>new Promise(resolve=>setImmediate(resolve))
 startCollectionsResidentWorker(()=>runtime)
 await settle()
 assert.deepEqual(timers.map(timer=>timer.ms),[1000,5*60_000]);assert.equal(reviews,1)
 timers[0].run();await settle()
 assert.deepEqual(timers.map(timer=>timer.ms),[1000,5*60_000]);assert.equal(reviews,1)
 startCollectionsResidentWorker(()=>runtime)
 timers[0].run();await settle()
 assert.equal(timers.length,2);assert.equal(reviews,1)
 timers[1].run();await settle()
 assert.equal(reviews,2);assert.equal(timers[2].ms,5*60_000)
 timers[2].run();await settle()
 assert.equal(reviews,3);assert.equal(timers[3].ms,30*60_000)
 timers[3].run();timers[3].run();timers[0].run();await settle()
 assert.equal(reviews,4);assert.equal(timers.length,4);assert.equal(ticks,4)
 release(true);await settle()
 assert.equal(timers[4].ms,30*60_000)
 assert.deepEqual(warns,['[collections-resident] revisión diaria sin confirmación','[collections-resident] revisión diaria pendiente'])
 delete globalThis.__finserCollectionsResident
 process.env[prefix+'LEARNING_ENABLED']='false'
 startCollectionsResidentWorker(()=>runtime);await settle()
 timers[4].run();await settle()
 assert.deepEqual(timers.map(timer=>timer.ms),[1000,5*60_000,5*60_000,30*60_000,30*60_000,1000]);assert.equal(reviews,4)
})

test('the scheduled watchdog still checks while a resident dispatch is in flight without launching another dispatch',async t=>{
 const {startCollectionsResidentWorker}=await jiti.import('../lib/integraciones/movil-ai/collections-live/resident.ts')
 const settings={NODE_ENV:'production',NEXT_PHASE:'',...environment(false),DAPTA_BIENVENIDA_ENABLED:'false'}
 const original=Object.fromEntries(Object.keys(settings).map(key=>[key,process.env[key]]))
 const priorState=globalThis.__finserCollectionsResident
 Object.assign(process.env,settings);delete globalThis.__finserCollectionsResident
 t.after(()=>{
   for(const [key,value] of Object.entries(original))if(value===undefined)delete process.env[key];else process.env[key]=value
   if(priorState)globalThis.__finserCollectionsResident=priorState;else delete globalThis.__finserCollectionsResident
 })
 const timers=[]
 t.mock.method(globalThis,'setInterval',(run,ms)=>{const timer={ms,run,unref(){}};timers.push(timer);return timer})
 let ticks=0,checks=0,release
 const pending=new Promise(resolve=>{release=resolve})
 const runtime={checkObservationHealth(){checks++},async tick(){ticks++;if(ticks===1)await pending;return {observed:0,accepted:0,held:0}},async refreshLearning(){return false}}
 startCollectionsResidentWorker(()=>runtime)
 assert.equal(checks,1);assert.equal(ticks,1)
 timers[0].run();timers[0].run()
 assert.equal(checks,3);assert.equal(ticks,1)
 release();await new Promise(resolve=>setImmediate(resolve))
 timers[0].run();await new Promise(resolve=>setImmediate(resolve))
 assert.equal(checks,4);assert.equal(ticks,2)
})

test('welcome permission recovery uses a dedicated 20-second clock and never overlaps dispatch, itself or a new worker',async t=>{
 const {startCollectionsResidentWorker}=await jiti.import('../lib/integraciones/movil-ai/collections-live/resident.ts')
 const {META_AUTOMATION_SCOPE,FINSER_WELCOME_PLAN_V2_TEMPLATE}=await jiti.import('../lib/whatsapp-automation-meta-config.ts')
 const env={NODE_ENV:'production',NEXT_PHASE:'',...environment(false),DAPTA_BIENVENIDA_ENABLED:'true',WHATSAPP_AUTOMATIONS_PROVIDER:'meta',WHATSAPP_GRAPH_API_VERSION:'v25.0',
   WHATSAPP_ATTENTION_SEND_ENABLED:'true',WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED:'true',WHATSAPP_ATTENTION_ACCESS_TOKEN:'synthetic-token',
   WHATSAPP_ATTENTION_PHONE_NUMBER_ID:META_AUTOMATION_SCOPE.phoneNumberId,WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:META_AUTOMATION_SCOPE.wabaId,
   WHATSAPP_FINSER_WELCOME_PLAN_ENABLED:'true',WHATSAPP_FINSER_WELCOME_PLAN_OWNER_CONFIRMED:'true',
   WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE:FINSER_WELCOME_PLAN_V2_TEMPLATE}
 const priorState=globalThis.__finserCollectionsResident
 const prior=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]))
 Object.assign(process.env,env);delete globalThis.__finserCollectionsResident
 t.after(()=>{
   for(const [key,value] of Object.entries(prior))if(value===undefined)delete process.env[key];else process.env[key]=value
   if(priorState)globalThis.__finserCollectionsResident=priorState;else delete globalThis.__finserCollectionsResident
 })
 const timers=[]
 t.mock.method(globalThis,'setInterval',(run,ms)=>{const timer={ms,run,unref(){}};timers.push(timer);return timer})
 let ticks=0,scans=0,unblock
 const scanning=new Promise(resolve=>{unblock=resolve})
 const resume=async()=>{scans++;if(scans===1)await scanning}
 const runtime=()=>({async tick(){ticks++;return {held:1,observed:0,accepted:0}},async refreshLearning(){throw Error('unexpected review')}})
 const settle=()=>new Promise(resolve=>setImmediate(resolve))
 startCollectionsResidentWorker(runtime,resume);await settle()
 assert.deepEqual(timers.map(t=>t.ms),[1000,20000]);assert.equal(scans,1)
 timers[1].run();timers[0].run();startCollectionsResidentWorker(runtime,resume);await settle()
 assert.equal(timers.length,2);assert.equal(scans,1);assert.equal(ticks,2)
 unblock();await settle();timers[1].run();await settle();assert.equal(scans,2)
 process.env.DAPTA_BIENVENIDA_ENABLED='false'
 timers[1].run();await settle();assert.equal(scans,2)
 process.env.DAPTA_BIENVENIDA_ENABLED='true'
 delete process.env.WHATSAPP_FINSER_WELCOME_PLAN_TEMPLATE
 timers[1].run();await settle();assert.equal(scans,2)
 delete globalThis.__finserCollectionsResident
 startCollectionsResidentWorker(runtime,resume);timers[1].run();await settle()
 assert.deepEqual(timers.map(t=>t.ms),[1000,20000,1000]);assert.equal(scans,2)
})
