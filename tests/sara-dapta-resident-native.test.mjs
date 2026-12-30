import test from 'node:test'
import assert from 'node:assert/strict'
import {X509Certificate} from 'node:crypto'
import {existsSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import path from 'node:path'
import {createJiti} from 'jiti'

// This test is executed by the native resident harness, which exposes the
// already-tested fixture via an in-memory loader without editing its source.
const root=fileURLToPath(new URL('..',import.meta.url))
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}})
const {createCollectionsLiveRuntime}=await jiti.import('../lib/integraciones/movil-ai/collections-live/runtime.ts')
const {saraPaymentHelp,saraPayoffGuidance}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts')
const {saraDaptaContextCandidate}=await jiti.import('../lib/integraciones/movil-ai/collections-live/sara-dapta-context-model.ts')
const prefix='FINSER_MOVIL_COLLECTIONS_LIVE_',identity='FINSER_MOVIL_COLLECTIONS_IDENTITY_'
const scope='MCOL-S-'+'1'.repeat(32)
const modelEndpoint='https://api.dapta.ai/api/7496b9a3ee788b2c/finser-pay-motor-conversacional-movil-ai-produccion'
const modelKey='Il1GJ-'+'A'.repeat(38)
const baseline='Claro, con gusto te ayudo. ¿Quieres consultar tu crédito o revisar algún pago?'
const signed=copy=>'*Sara · FINSER PAY:*\n'+copy
const paymentInputs=['para un pago','realizar un pago']
const ambiguous='Amiga, con esa deuda que tengo estoy buscando una manera de liquidar'
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const baselineContextOnly=process.argv.includes('--baseline-context')

const nativeAvailable=process.platform==='win32'&&existsSync('C:/Program Files/PostgreSQL/18/bin/initdb.exe')&&existsSync('C:/Program Files/Git/mingw64/bin/openssl.exe')
if(!globalThis.__nativeResidentFixture){
  test('resident context and direct-payment phrases using a disposable PostgreSQL 18/TLS server',{skip:!nativeAvailable,timeout:180000},()=>{
    const proof=spawnSync(process.execPath,[path.join(root,'tests/helpers/sara-dapta-resident-pg18-proof.mjs')],{cwd:root,encoding:'utf8',windowsHide:true,timeout:170000})
    assert.equal(proof.status,0,`${proof.stdout??''}\n${proof.stderr??''}`)
  })
}else test('real resident turns use native PG driver rows, current consent scope and the Dapta provider or deterministic financial public route',{skip:false},async()=>{
  const {contextFixture}=await import('./sara-dapta-context-integration.test.mjs')
  const f=await contextFixture()
  const events=[],posts=[],providerCalls=[],failures=[]
  const originalFetch=globalThis.fetch
  const originalDailyCredits=process.env.FINSER_MOVIL_SARA_DAPTA_DAILY_CREDITS
  let providerDown=false
  try{
    // Leave the unrelated voice fixture outside this text test's dispatch.
    await f.q(`UPDATE public."AttentionConversation" SET status='closed' WHERE phone='+573000000001'`)
    assert.equal(typeof f.db.runtimePool,'function','real native runtime harness is required')
    const native=await f.db.runtimePool((sql,params,rows,error)=>{
      if(error){failures.push({sql:sql.split('(')[0],code:error.code??'unknown'});return}
      if(sql.startsWith('SELECT * FROM movil_collections_live.observe')){
        events.push({operation:'observe',rows:rows.map(row=>({
          inbound:row.inbound_id,kind:row.action_kind,copy:row.reply_text,
          versionType:typeof row.conversation_version,rowKeys:Object.keys(row).sort(),
          contextCandidate:saraDaptaContextCandidate(row)
        }))})
      }else if(sql.startsWith('SELECT * FROM movil_collections_live.sara_dapta_context_admit')){
        events.push({operation:'admit',id:params[3],cap:params[5],rowCount:rows.length,messages:rows[0]?.messages})
      }else if(sql.startsWith('SELECT movil_collections_live.sara_dapta_context_settle')){
        events.push({operation:'settle',intent:params[4],chosen:rows[0]?.chosen})
      }else if(sql.startsWith('SELECT session_user')){
        assert.ok(rows.length===1)
        const row=rows[0];assert.equal(row.login,row.role);assert.equal(row.encrypted,true)
        events.push({operation:'role',role:row.role})
      }
    })
    const ca=new X509Certificate(native.pem)
    const login=role=>`postgresql://${role}:${native.passwords[role]}@postgres.railway.internal/railway`
    const worker='movil_collections_live_worker',reader='movil_collections_identity_reader'
    const env={[prefix+'ENABLED']:'true',[prefix+'RESIDENT_ENABLED']:'true',[prefix+'DISPATCHER']:'finser-resident',
      [prefix+'PUBLIC_ONLY']:'false',[prefix+'FINANCIAL_ENABLED']:'true',[prefix+'DOCUMENTS_ENABLED']:'true',
      [prefix+'LEARNING_ENABLED']:'true',[prefix+'SOFIA_COMMERCIAL_ENABLED']:'true',[prefix+'SARA_EXTENSIONS_ENABLED']:'true',
      [prefix+'SCOPE_REF']:scope,[prefix+'PG_ROLE']:worker,[prefix+'DATABASE_URL']:login(worker),
      [prefix+'PG_CA_PEM']:native.pem,[prefix+'PG_CA_SHA256']:ca.fingerprint256,
      [prefix+'REQUEST_KEY_ID']:'resident-request-fixture',[prefix+'REQUEST_KEY_HEX']:Buffer.alloc(32,1).toString('hex'),
      [prefix+'RESPONSE_KEY_ID']:'resident-response-fixture',[prefix+'RESPONSE_KEY_HEX']:Buffer.alloc(32,2).toString('hex'),
      [prefix+'REFERENCE_KEY_HEX']:Buffer.alloc(32,3).toString('hex'),
      [identity+'ENABLED']:'true',[identity+'APPROVED']:'true',[identity+'SCOPE_REF']:scope,
      [identity+'PG_ROLE']:reader,[identity+'DATABASE_URL']:login(reader),[identity+'PG_CA_PEM']:native.pem,[identity+'PG_CA_SHA256']:ca.fingerprint256,
      WHATSAPP_ATTENTION_PHONE_NUMBER_ID:'1162059967000416',WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:'2148284059050848',
      FINSER_MOVIL_SARA_DAPTA_ENABLED:'true',FINSER_MOVIL_SARA_DAPTA_CONTEXT_ENABLED:'true',
      FINSER_MOVIL_SARA_DAPTA_FLOW_URL:`${modelEndpoint}?x-api-key=${modelKey}`,FINSER_MOVIL_SARA_DAPTA_DAILY_CREDITS:'3000',
      FINSER_MOVIL_SARA_DAPTA_TIMEOUT_MS:'7000',FINSER_MOVIL_SARA_BIRTHYEAR_ENABLED:'true',
      FINSER_MOVIL_SARA_MODEL_ENABLED:'false',
    }
    globalThis.fetch=async(url,init)=>{
      assert.equal(url,modelEndpoint);assert.equal(init.headers['x-api-key'],modelKey)
      const payload=JSON.parse(JSON.parse(init.body).payload)
      const messages=payload.messages
      assert.equal(payload.actor,'sara')
      assert.ok(messages.length>=1&&messages.length<=6)
      assert.ok(messages.every(m=>/^[a-z ]+$/.test(m.text)))
      const latest=messages.at(-1).text
      providerCalls.push({latest,messages})
      if(providerDown)throw Error('synthetic Dapta outage')
      const intent=latest.includes('liquidar')?'payoff':latest.includes('pago')?'payment-methods':'unknown'
      return new Response(JSON.stringify({result:{version:1,intent,reply:intent==='unknown'?'Entiendo, cuéntame.':null}}),{headers:{'content-type':'application/json'}})
    }
    const provider={async verifyConnection(){},async sendText(input,beforePost){
      await beforePost()
      posts.push({recipient:input.recipient,text:input.text})
      return {providerMessageId:'wamid.resident.lab.'+posts.length,recipient:input.recipient}
    }}
    const runtime=createCollectionsLiveRuntime(env,()=>provider,native.factory)
    let aliasSequence=123
    async function aliasedChat(){
      const customer=await f.chat(),alias='CO.Alpha'+aliasSequence++
      // The signed Meta ingest may persist both the canonical telephone and
      // a portfolio-scoped opaque BSUID for the same verified conversation.
      await f.q(`INSERT INTO public."AttentionMetaBinding"("conversationId","phoneNumberId","wabaId","contactId") VALUES($1,$2,$3,$4)`,[
        customer.conversation,env.WHATSAPP_ATTENTION_PHONE_NUMBER_ID,env.WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID,alias])
      return customer
    }
    const chat=await aliasedChat()
    // A competing canonical numeric binding in the same conversation is
    // inconsistent. Even if the input is linguistically eligible, it must
    // never be projected or charged to the model, with a fresh budget.
    const conflict=await aliasedChat(),conflictingInput=await conflict.input(ambiguous)
    await f.q(`INSERT INTO public."AttentionMetaBinding"("conversationId","phoneNumberId","wabaId","contactId") VALUES($1,$2,$3,$4)`,[
      conflict.conversation,env.WHATSAPP_ATTENTION_PHONE_NUMBER_ID,env.WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID,'573000099999'])
    assert.equal((await f.q(`SELECT movil_collections_model.context_messages($1,$2,$3,$4::uuid) AS projection`,[
      scope,'OWNER-REV-0001','a'.repeat(64),conflictingInput]))[0].projection,null)
    assert.deepEqual(await f.worker(`SELECT * FROM movil_collections_live.sara_dapta_context_admit($1,$2,$3,$4::uuid,$5,$6::bigint)`,[
      scope,'OWNER-REV-0001','a'.repeat(64),conflictingInput,2,3000]),[])
    assert.equal(await f.spend(),0)
    await f.q(`UPDATE public."AttentionConversation" SET status='closed' WHERE id=$1`,[conflict.conversation])
    const evidence=[]
    async function message(customer,text,expected,{requireModel=false,forbidModel=false}={}){
      const inbound=await customer.input(text),beforeCalls=providerCalls.length,beforePosts=posts.length
      const candidate=await f.candidate(inbound)
      if(baselineContextOnly)assert.equal((await f.q(`SELECT movil_collections_model.context_messages($1,$2,$3,$4::uuid) AS projection`,[
        scope,'OWNER-REV-0001','a'.repeat(64),inbound]))[0].projection,null,'prior public context rejects an otherwise legitimate alias')
      const deadline=Date.now()+20000
      while(Date.now()<deadline){
        await runtime.tick()
        if(posts.slice(beforePosts).some(post=>post.recipient===customer.contact))break
        await delay(75)
      }
      const outbound=posts.slice(beforePosts).filter(post=>post.recipient===customer.contact)
      const attempts=(await f.attempts()).filter(row=>row.inbound_id===inbound)
      const relevant=events.filter(event=>event.id===inbound||event.rows?.some(row=>row.inbound===inbound))
      const info={text,beforeNativeKind:candidate?.action_kind,beforeNativeCopy:candidate?.reply_text,
        calls:providerCalls.length-beforeCalls,posted:outbound.map(post=>post.text),attempts:attempts.map(row=>row.state),
        observed:relevant.filter(event=>event.operation==='observe').flatMap(event=>event.rows.filter(row=>row.inbound===inbound)),
        admissions:relevant.filter(event=>event.operation==='admit'),failures}
      evidence.push(info)
      console.log('synthetic resident turn',JSON.stringify({text,beforeNativeKind:info.beforeNativeKind,calls:info.calls,
        posted:outbound.length,actionCopyMatched:outbound[0]?.text===signed(expected),attempts:info.attempts,
        observedShape:info.observed[0]?.rowKeys,conversationVersionType:info.observed[0]?.versionType,
        admissions:info.admissions.map(admission=>({cap:admission.cap,rowCount:admission.rowCount,messages:admission.messages})),errors:failures.length}))
      assert.equal(outbound.length,1,'one dispatch per current inbound')
      assert.equal(outbound[0].text,signed(expected),'customer payment or payoff request receives useful official guidance')
      if(requireModel){assert.equal(providerCalls.length-beforeCalls,1);assert.equal(attempts.length,1);assert.equal(attempts[0].state,'settled')}
      else if(forbidModel){assert.equal(providerCalls.length-beforeCalls,0);assert.equal(attempts.length,0)}
      else assert.ok(providerCalls.length-beforeCalls<=1)
      // Simulate the native Meta delivery receipt using the already-accepted
      // outbox and its actual native message, enabling a next chat turn.
      await f.q(`UPDATE public."AttentionMetaOutbox" o SET status='delivered',"deliveryAt"=clock_timestamp() FROM movil_collections_live.turn t WHERE t.inbound_id=$1 AND t.outbox_id=o.id AND o.status='accepted'`,[inbound])
      await f.q(`UPDATE public."AttentionMessage" m SET "deliveryStatus"='delivered' FROM public."AttentionMetaOutbox" o,movil_collections_live.turn t WHERE t.inbound_id=$1 AND t.outbox_id=o.id AND o."messageId"=m.id`,[inbound])
    }
    if(baselineContextOnly){
      // The same prior SQL and original generic policy with healthy budget
      // must recreate the observed missing projections, isolating the alias.
      for(const input of paymentInputs)await message(chat,input,baseline,{forbidModel:true})
      await message(await aliasedChat(),ambiguous,baseline,{forbidModel:true})
      assert.equal(await f.spend(),0)
      assert.equal(providerCalls.length,0)
      assert.equal(evidence.length,3)
      assert.ok(evidence.every(turn=>turn.admissions.length===1&&turn.admissions[0].rowCount===0))
      assert.equal(failures.length,0)
      console.log('prior contextual SQL alias reproduction',JSON.stringify({scenarios:3,projectionMissing:3,admissionsEmpty:3,providerCalls:0,spentCredits:0,posts:posts.length,dbErrors:failures.length}))
      return
    }
    for(const input of paymentInputs)await message(chat,input,saraPaymentHelp)
    await message(await aliasedChat(),ambiguous,saraPayoffGuidance.request,{requireModel:true})
    assert.ok(await f.spend()>=10&&await f.spend()<=30)
    const baselineSpend=await f.spend(),baselineProviderCalls=providerCalls.length

    // Prove the original symptom using a genuinely exhausted shared ledger,
    // then install the narrow native payment phrases while it stays exhausted.
    // This is an isolated fault reproduction, not a production diagnosis.
    await f.q(`UPDATE movil_collections_model.dapta_daily_budget SET spent_credits=limit_credits`)
    assert.equal(await f.spend(),3000)
    const exhaustedChat=await aliasedChat()
    for(const input of paymentInputs)await message(exhaustedChat,input,baseline,{forbidModel:true})

    await f.db.query('BEGIN')
    try{
      await (await import('../scripts/movil-ai-mfin/sara-payment-intent-recovery.mjs')).installSaraDirectPaymentPhrases(f.db)
      await f.db.query('COMMIT')
    }catch(error){await f.db.query('ROLLBACK');throw error}
    providerDown=true
    for(const input of paymentInputs)await message(exhaustedChat,input,saraPaymentHelp,{forbidModel:true})
    assert.equal(await f.spend(),3000)
    assert.equal(providerCalls.length,baselineProviderCalls)

    process.env.FINSER_MOVIL_SARA_DAPTA_DAILY_CREDITS='3000'
    await f.db.query('BEGIN READ ONLY')
    let summary
    try{
      summary=await (await import('../scripts/movil-ai-mfin/sara-dapta-context-health.mjs')).readSaraDaptaContextHealth(f.db)
      await f.db.query('COMMIT')
    }catch(error){await f.db.query('ROLLBACK');throw error}
    assert.equal(summary.read_only,true)
    assert.equal(summary.budget_cap,3000);assert.equal(summary.budget_used,3000);assert.equal(summary.budget_cap_matches,true)
    assert.equal(summary.recent_context_attempts,baselineProviderCalls)
    assert.equal(summary.target_generic_eligible,2)
    assert.equal(summary.target_unattempted_with_projection,2)
    assert.equal(summary.target_dapta_attempted,0)
    assert.equal(summary.target_legacy_binding_alias_conflict,2)
    assert.equal(summary.target_updated_binding_valid,2)
    assert.equal(summary.target_valid_same_scope_aliases,2)
    assert.equal(summary.target_valid_same_scope_aliases_projected,2)
    assert.equal(summary.target_updated_bound_ready,2)
    assert.equal(summary.target_updated_bound_ready_projection_missing,0)
    assert.equal(failures.length,0,'real role/SQL/transactions have no errors')
    assert.ok(evidence.every(turn=>turn.observed.length>=1))
    assert.ok(evidence.flatMap(turn=>turn.observed).every(row=>row.versionType==='number'))
    assert.ok(providerCalls.some(call=>call.latest.includes('liquidar')))
    assert.ok(events.some(event=>event.operation==='role'&&event.role===worker))
    assert.equal(posts.length,evidence.length)
    console.log('resident synthetic summary',JSON.stringify({scenarios:evidence.length,providerCalls:providerCalls.length,baselineSpend,simulatedExhaustedSpend:await f.spend(),sqlFailures:failures.length,outputPosts:posts.length,health:summary}))
  }finally{
    globalThis.fetch=originalFetch
    if(originalDailyCredits===undefined)delete process.env.FINSER_MOVIL_SARA_DAPTA_DAILY_CREDITS
    else process.env.FINSER_MOVIL_SARA_DAPTA_DAILY_CREDITS=originalDailyCredits
    await f.db.close()
  }
})
