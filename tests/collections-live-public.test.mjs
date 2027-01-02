import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {createHash,createHmac,X509Certificate} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {createJiti} from 'jiti';
const root=fileURLToPath(new URL('..',import.meta.url));
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}});
const {createCollectionsLiveExecutor,signedCollectionsCopy}=await jiti.import('../lib/integraciones/movil-ai/collections-live/executor.ts');
const {saraNaturalGreetings,saraPayoffGuidance,saraImageHandoff}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts');
const {createSaraDaptaModel,saraDaptaCandidate}=await jiti.import('../lib/integraciones/movil-ai/collections-live/sara-dapta-model.ts');
const {createCollectionsLiveRuntime,livePath}=await jiti.import('../lib/integraciones/movil-ai/collections-live/runtime.ts');
const scope='MCOL-S-'+'1'.repeat(32),revision='OWNER-REV-0001',proof='a'.repeat(64);
const owner={scopeRef:scope,ownerRevision:revision,proofDigest:proof};
const phoneId='1162059967000416',waba='2148284059050848';
const rowIds=(n)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const now=new Date('2026-12-28T01:00:00.000Z');
const native={inbound_id:rowIds(1),conversation_id:rowIds(2),conversation_version:1,inbound_at:'2026-12-28T00:59:20.000Z',action_kind:'greeting',
  reply_text:'¡Hola! Cuéntame, ¿qué necesitas revisar de tu crédito?',proof_ref:'OWNER-PROOF-0001',observed_at:'2026-12-28T00:59:40.000Z',valid_until:'2026-12-28T01:01:00.000Z'};
const hash=v=>createHash('sha256').update(v).digest('hex');

test('natural compound greetings stay with Sara and do not require adaptive learning',async()=>{
  let row=native;
  const source={observe:async()=>[row]};
  const service=learningEnabled=>createCollectionsLiveExecutor({enabled:true,learningEnabled,commercialEnabled:true,source,provider:{},referenceKey:Buffer.alloc(32,4),clock:()=>now});
  assert.equal(saraNaturalGreetings.length,8);
  assert.equal(new Set(saraNaturalGreetings).size,8);
  for(const reply of saraNaturalGreetings){
    row={...native,reply_text:reply};
    for(const enabled of [false,true]){
      const observation=await service(enabled).observe(owner);
      assert.equal(observation.status,'observed');
      const {decision}=observation.turns[0];
      assert.equal(decision.agent,'Sara');
      assert.equal(decision.type,'public-greeting');
      assert.equal(decision.message,reply);
      assert.equal(signedCollectionsCopy(decision.message,'greeting'),'*Sara · FINSER PAY:*\n'+reply);
    }
    for(const change of [{source_digest:proof},{document_digest:proof},{action_kind:'sales'},{reply_text:reply+' Tu crédito está aprobado.'}]){
      row={...native,reply_text:reply,...change};
      assert.equal((await service(true).observe(owner)).status,'blocked');
    }
  }
});

test('payoff guidance and IMEI context request the titular document without model or financial authority',async()=>{
  const {saraPayoffGuidance:sqlGuidance}=await import('../scripts/movil-ai-mfin/sara-payoff-context.mjs');
  assert.deepEqual(saraPayoffGuidance,sqlGuidance);
  let row;
  const source={observe:async()=>[row],prepareDocument:()=>assert.fail('No document permitted.')};
  const service=createCollectionsLiveExecutor({enabled:true,learningEnabled:true,daptaEnabled:true,modelEnabled:true,commercialEnabled:true,source,
    provider:{verifyConnection:()=>assert.fail('Observation cannot call provider.')},referenceKey:Buffer.alloc(32,4),clock:()=>now});
  const model=createSaraDaptaModel({enabled:true,dailyCredits:500,flowUrl:'https://api.dapta.ai/api/7496b9a3ee788b2c/finser-pay-motor-conversacional-movil-ai-produccion?x-api-key=Il1GJ-'+'A'.repeat(38),
    query:async()=>assert.fail('No Dapta budget should be requested.'),fetchImpl:async()=>assert.fail('No Dapta request permitted.')});
  assert.ok(model);
  assert.equal(new Set(Object.values(saraPayoffGuidance)).size,4);
  for(const reply of Object.values(saraPayoffGuidance)){
    row={...native,action_kind:'request-document',reply_text:reply};
    const result=await service.observe(owner);
    assert.equal(result.status,'observed');
    assert.equal(result.turns[0].decision.type,'request-document');
    assert.equal(result.turns[0].decision.agent,'Sara');
    assert.equal(result.turns[0].decision.message,reply);
    assert.equal(signedCollectionsCopy(reply,'request-document'),'*Sara · FINSER PAY:*\n'+reply);
    assert.equal(saraDaptaCandidate(row),false);
    assert.equal(await model.prepare(owner,row),false);
    assert.doesNotMatch(reply,/\d{5,}|\$|aprobado|pago confirmado/);
    for(const change of [{source_digest:proof},{document_digest:proof},{action_kind:'clarification'},
      {action_kind:'balance'},{action_kind:'sales'},{reply_text:reply+' Tu saldo es $1.'}]){
      row={...native,action_kind:'request-document',reply_text:reply,...change};
      assert.equal((await service.observe(owner)).status,'blocked');
      assert.equal(saraDaptaCandidate(row),false);
    }
  }
});

test('only the enabled commercial actor accepts catalog sales copy without financial evidence',async()=>{
  const copy=JSON.parse(readFileSync(new URL('../lib/integraciones/movil-ai/collections-live/sofia-commercial-copy.json',import.meta.url),'utf8'));
  let row={...native,action_kind:'sales'};
  const source={observe:async()=>[row]};
  const service=enabled=>createCollectionsLiveExecutor({enabled:true,learningEnabled:true,commercialEnabled:enabled,source,provider:{},referenceKey:Buffer.alloc(32,4),clock:()=>now});
  for(const message of Object.values(copy)){
    row={...native,action_kind:'sales',reply_text:message};
    assert.equal((await service(false).observe(owner)).status,'blocked');
    const {decision}=(await service(true).observe(owner)).turns[0];
    assert.equal(decision.message,message);assert.equal(decision.agent,'Sofía');
    assert.equal(decision.type,'commercial-reply');assert.equal(decision.reason,'phone-purchase-inquiry');
    assert.equal(signedCollectionsCopy(decision.message,'sales'),'*Sofía · MOVIL AI:*\n'+message);
    for(const change of [{source_digest:proof},{document_digest:proof},{action_kind:'handoff'},{action_kind:'payment-help'},
      {reply_text:'El equipo cuesta $1.000.'}]){
      row={...native,action_kind:'sales',reply_text:message,...change};
      assert.equal((await service(true).observe(owner)).status,'blocked');
    }
  }
  row=native;
  assert.equal((await service(true).observe(owner)).turns[0].decision.agent,'Sara');
});

test('Sofía quotes an exact official model or up to three distinct variants of one iPhone family',async()=>{
  const price=(model,amount,ask=true)=>'El precio base del '+model+' en FINSER PAY es $'+amount+'.'+(ask?' ¿Lo quieres de contado o financiado?':'');
  const list=(model,variants)=>['Precios base de FINSER PAY para '+model+':',...variants.map(([label,amount])=>'• '+label+': $'+amount),'¿Cuál te interesa?'].join('\n');
  const variants=[['iPhone 13 de 128 GB','2.200.000'],['iPhone 13 de 256 GB','2.300.000'],['iPhone 13 CPO','2.800.000']];
  let row={...native,action_kind:'sales'};
  const source={observe:async()=>[row]};
  const executor=enabled=>createCollectionsLiveExecutor({enabled:true,commercialEnabled:enabled,source,provider:{},referenceKey:Buffer.alloc(32,4),clock:()=>now});
  const good=[price('iPhone 13','1'),price('iPhone 13 Pro Max de 1 TB CPO','99.999.999',false),
    price('iPhone 13 de 128 GB de exhibición','1.234.567'),price('HONOR MAGIC 8 LITE','1.111.111'),
    price('INFINIX SMART 20 128GB','555.555',false),list('iPhone 13',variants),list('iPhone 13',variants.slice(0,2))];
  for(const text of good){
    row={...native,action_kind:'sales',reply_text:text};
    assert.equal((await executor(false).observe(owner)).status,'blocked');
    const {decision}=(await executor(true).observe(owner)).turns[0];
    assert.equal(decision.agent,'Sofía');assert.equal(decision.message,text);
  }
  const bad=[price('iPhone 21','100'),price('iPhone 13: crédito','2.500.000'),price('iPhone 13','0'),
    price('iPhone 13','100.000.000'),price('iPhone 13','1.2'),price('iPhone 13','1234'),price('iPhone 13','00.123'),
    price('iPhone 13','100')+' Tu crédito está aprobado.',price('iPhone 13','100')+'\n',
    price('HONOR MAGIC','100'),price('INFINIX SMART 12345','100'),price('HONOR Magic 8 Lite','100'),
    price('HONOR ABCDEFGHIJKLM 8','100'),price('HONOR A B C D E F G H 8','100'),price('OTRA MARCA X1','100'),
    list('HONOR MAGIC 8',[['HONOR MAGIC 8 LITE','555'],['HONOR MAGIC 8 PRO','666']]),
    list('iPhone 13',[]),list('iPhone 13',variants.slice(0,1)),list('iPhone 13',[...variants,['iPhone 13 nuevo','100']]),
    list('iPhone 13',[variants[0],variants[0]]),list('iPhone 13',[variants[0],['iPhone 13 Pro','100']]),
    list('iPhone 13',[variants[0],['iPhone 13','100.000.000']]),list('iPhone 13',variants).replace('¿Cuál te interesa?','Tu crédito está aprobado.')];
  for(const text of bad){
    row={...native,action_kind:'sales',reply_text:text};
    assert.equal((await executor(true).observe(owner)).status,'blocked',text);
  }
  for(const change of [{source_digest:proof},{document_digest:proof},{action_kind:'payment-help'}]){
    row={...native,action_kind:'sales',reply_text:good[0],...change};
    assert.equal((await executor(true).observe(owner)).status,'blocked');
  }
});

test('price replies use the same guarded reservation and send path; a changed price blocks the old message',async()=>{
  const initial='El precio base del iPhone 13 de 128 GB en FINSER PAY es $1.234.567.';
  const changed=initial.replace('1.234.567','1.234.568');
  for(const changeAt of ['never','reserve','start']){
    let official=initial,prepared=null,started=false,status=null;
    const posts=[];
    const source={
      async observe(){return status?[]:[{...native,action_kind:'sales',reply_text:official}]},
      async reserve(_owner,row){
        if(row.reply_text!==official)return null;
        prepared=row.reply_text;
        return {result:'reserved',outbox_id:rowIds(12),lease_token:rowIds(13),contact_key:'573000000000',inbound_at:native.inbound_at,inbound_wamid:'wamid.demo',reply_text:prepared};
      },
      async start(){if(prepared!==official)return false;started=true;return true},
      async finish(_owner,_out,_lease,wamid,uncertain){assert.equal(uncertain,false);status=wamid?'accepted':'failed'},
      async receipt(){return status?{...native,outbox_id:rowIds(12),status,occurred_at:now,human_queued:false}:null},
    };
    const provider={
      async verifyConnection(){if(changeAt==='reserve')official=changed},
      async sendText(input,beforePost){if(changeAt==='start')official=changed;await beforePost();posts.push(input.text);return {providerMessageId:'wamid.price',recipient:input.recipient}},
    };
    const service=createCollectionsLiveExecutor({enabled:true,commercialEnabled:true,source,provider,referenceKey:Buffer.alloc(32,4),clock:()=>now});
    const result=await service.tick(owner);
    assert.equal(result.accepted,changeAt==='never'?1:0);
    assert.equal(started,changeAt==='never');
    assert.deepEqual(posts,changeAt==='never'?['*Sofía · MOVIL AI:*\n'+initial]:[]);
    if(changeAt==='never')assert.deepEqual(await service.tick(owner),{observed:0,accepted:0,held:0});
  }
});

test('an explicit native no-quote reservation sends without a provider context; a missing or malformed WAMID stays blocked',async()=>{
  for(const inboundWamid of ['','wamid.original',null,'invalid']){
    let status=null;const posts=[];
    const source={
      async observe(){return status?[]:[native]},
      async reserve(){return {result:'reserved',outbox_id:rowIds(12),lease_token:rowIds(13),contact_key:'573000000000',inbound_at:native.inbound_at,inbound_wamid:inboundWamid,reply_text:native.reply_text}},
      async start(){return true},
      async finish(_owner,_out,_lease,wamid){status=wamid?'accepted':'failed'},
      async receipt(){return status?{...native,outbox_id:rowIds(12),status,occurred_at:now,human_queued:false}:null},
    };
    const provider={async verifyConnection(){},async sendText(input,beforePost){await beforePost();posts.push(input);return {providerMessageId:'wamid.reply',recipient:input.recipient}}};
    const executor=createCollectionsLiveExecutor({enabled:true,source,provider,referenceKey:Buffer.alloc(32,4),clock:()=>now});
    await executor.tick(owner);
    assert.equal(posts.length,inboundWamid===''||inboundWamid==='wamid.original'?1:0);
    if(posts.length)assert.equal(posts[0].replyToId,inboundWamid||undefined);
  }
});

test('Sara accepts the public payment and extension replies without a credit source',async()=>{
  const copy=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts');
  const sql=await import('../scripts/movil-ai-mfin/sara-public-info.mjs');
  assert.equal(copy.saraPaymentHelp,sql.payment);
  assert.equal(copy.saraPublicRecovery,sql.recovery);
  assert.equal(copy.saraGeneralExtension,sql.generalExtension);
  assert.equal(copy.saraPublicMenu,sql.menu);
  assert.equal(copy.saraPublicContinue,sql.continueReply);
  const options=copy.saraPaymentHelp.split('\n').filter(line=>/902052909|06800016173|113950|finserpay.com\/clientes/.test(line));
  assert.equal(options.length,4);
  assert.match(options[0],/Bre-B.*902052909/);
  assert.match(options[1],/Bancolombia.*06800016173/);
  assert.match(options[2],/Efecty.*113950/);
  assert.match(options[3],/https:\/\/finserpay.com\/clientes/);
  const replies=[copy.saraPaymentHelp,copy.saraPublicRecovery,copy.saraGeneralExtension,copy.saraPublicMenu,copy.saraPublicContinue,copy.saraExtensionLimit];
  const rows=replies.map((reply_text,i)=>({...native,inbound_id:rowIds(i+21),action_kind:i===0?'payment-help':'clarification',reply_text}));
  const service=createCollectionsLiveExecutor({enabled:true,source:{async observe(){return rows}},provider:{},referenceKey:Buffer.alloc(32,4),clock:()=>now});
  const {turns}=await service.observe(owner);
  assert.deepEqual(turns.map(turn=>turn.decision.message),replies);
});

test('an unconfirmed credit lookup accepts only the neutral response without financial evidence',async()=>{
  const {saraCreditLookupUnverified}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts');
  assert.equal(saraCreditLookupUnverified,'Gracias. Para consultar esa información necesito confirmar que tienes acceso al crédito. Puedes revisarla en https://finserpay.com/clientes.');
  assert.doesNotMatch(saraCreditLookupUnverified,/Bre-B|Bancolombia|Efecty|Pagar cuota|otra entidad|revisar el número/i);
  assert.deepEqual(saraCreditLookupUnverified.match(/https?:\/\/[^\s]+/g),['https://finserpay.com/clientes.']);
  let row={...native,action_kind:'clarification',reply_text:saraCreditLookupUnverified};
  const source={observe:async()=>[row],prepareDocument:()=>assert.fail('No document permitted.'),receipt:()=>assert.fail('No receipt lookup permitted.')};
  const service=createCollectionsLiveExecutor({enabled:true,learningEnabled:true,source,provider:{verifyConnection:()=>assert.fail('Observation cannot call provider.')},referenceKey:Buffer.alloc(32,4),clock:()=>now});
  const observed=await service.observe(owner);
  assert.equal(observed.status,'observed');
  assert.equal(observed.turns[0].decision.type,'public-clarification');
  assert.equal(observed.turns[0].decision.message,saraCreditLookupUnverified);
  for(const change of [{source_digest:proof},{document_digest:proof},{action_kind:'balance'},{action_kind:'document'},{action_kind:'payment-help'}]){
    row={...native,action_kind:'clarification',reply_text:saraCreditLookupUnverified,...change};
    assert.equal((await service.observe(owner)).status,'blocked');
  }
});

test('public-only executor binds authority, action digest, latest source and native outbox, one beforeSend',async()=>{
  const events=[];let sent=false,started=false,receiptStatus='queued';
  const outboxId=rowIds(12);
  const source={
    async observe(){return sent?[]:[native]},
    async reserve(_owner,row,claim){events.push('reserve');assert.equal(row.inbound_id,native.inbound_id);return{result:'reserved',outbox_id:outboxId,lease_token:rowIds(13),contact_key:'573000000000',inbound_at:native.inbound_at,inbound_wamid:'wamid.demo',reply_text:native.reply_text}},
    async start(){events.push('start');if(started)return false;started=true;return true},
    async finish(_owner,_id,_lease,providerId,uncertain){events.push('finish');assert.equal(providerId,'wamid.outbound');assert.equal(uncertain,false);sent=true;receiptStatus='accepted';return receiptStatus},
    async receipt(){return{inbound_id:native.inbound_id,conversation_id:native.conversation_id,outbox_id:outboxId,expected_version:1,received_at:native.inbound_at,action_kind:'greeting',status:receiptStatus,occurred_at:now.toISOString(),human_queued:false}}
  };
  const provider={async verifyConnection(){events.push('verify')},async sendText(payload,beforeSend){events.push('provider');assert.equal(payload.text,'*Sara · FINSER PAY:*\n'+native.reply_text);await beforeSend();events.push('post');return{providerMessageId:'wamid.outbound',recipient:payload.recipient}}};
  const service=createCollectionsLiveExecutor({enabled:true,source,provider,referenceKey:Buffer.alloc(32,4),clock:()=>now});
  const observed=await service.observe(owner);
  assert.equal(observed.status,'observed');assert.equal(observed.turns.length,1);
  assert.doesNotMatch(JSON.stringify(observed),/573000000000|00000000-0000-4000/);
  const {authority,decision}=observed.turns[0];
  assert.equal(authority.dianaPaused,true);assert.equal(decision.styleRevision,'finser-cartera-es-co-2026-12-27-v1');
  const claim={scopeRef:scope,ownerRevision:revision,proofDigest:proof,proofRef:authority.proofRef,
    conversationRef:authority.conversationRef,inboundRef:authority.inboundRef,eventDigest:authority.eventDigest,
    actionKind:'reply',actionDigest:hash(JSON.stringify(decision)),claimedAt:now.toISOString(),claimRef:'CLAIM-PUBLIC-0001'};
  assert.equal((await service.dispatch(owner,claim,{...decision,message:'Saldo de crédito inventado $1'})).status,'blocked');
  assert.equal(events.length,0);
  const result=await service.dispatch(owner,claim,decision);
  assert.equal(result.status,'accepted');assert.equal(result.receipt.humanQueued,false);
  assert.deepEqual(events,['verify','reserve','provider','start','post','finish']);
  const duplicate=await service.dispatch(owner,claim,decision);
  assert.equal(duplicate.status,'accepted');assert.equal(events.length,6);
  const closed=createCollectionsLiveExecutor({enabled:false,source,provider,referenceKey:Buffer.alloc(32,4),clock:()=>now});
  assert.equal((await closed.observe(owner)).status,'blocked');
});

test('resident-only observation telemetry reports healthy empty and oldest unconfirmed turn without identifiers',async()=>{
  const outcomes=[];
  const accepted={...native,inbound_at:'2026-12-28T00:59:10.000Z'};
  const pendingLater={...native,inbound_id:rowIds(3),inbound_at:'2026-12-28T00:59:30.000Z'};
  const pendingEarlier={...native,inbound_id:rowIds(4),inbound_at:'2026-12-28T00:59:25.000Z'};
  let rows=[],failed=false,sent=false;
  const source={
    async observe(){if(failed)throw Error('Unavailable.');return sent?rows.filter(row=>row.inbound_id!==accepted.inbound_id):rows},
    async reserve(_owner,row){
      if(row.inbound_id!==accepted.inbound_id)return null;
      return {result:'reserved',outbox_id:rowIds(12),lease_token:rowIds(13),contact_key:'573000000000',inbound_at:accepted.inbound_at,inbound_wamid:'wamid.demo',reply_text:accepted.reply_text};
    },
    async start(){return true},
    async finish(){sent=true;return 'accepted'},
    async receipt(){return {inbound_id:accepted.inbound_id,conversation_id:accepted.conversation_id,outbox_id:rowIds(12),expected_version:1,received_at:accepted.inbound_at,action_kind:'greeting',status:'accepted',occurred_at:now.toISOString(),human_queued:false}}
  };
  const provider={async verifyConnection(){},async sendText(payload,beforeSend){await beforeSend();return {providerMessageId:'wamid.outbound',recipient:payload.recipient}}};
  const service=createCollectionsLiveExecutor({enabled:true,source,provider,referenceKey:Buffer.alloc(32,4),clock:()=>now,
    onResidentObservation(outcome){outcomes.push(outcome);throw Error('Monitoring sink unavailable.')}});
  assert.equal((await service.observe(owner)).status,'observed');
  assert.deepEqual(outcomes,[]);
  assert.deepEqual(await service.tick(owner),{observed:0,accepted:0,held:0});
  assert.deepEqual(outcomes.pop(),{healthy:true,pendingCount:0,oldestPendingAt:null});
  rows=[accepted,pendingLater,pendingEarlier];
  assert.deepEqual(await service.tick(owner),{observed:3,accepted:1,held:2});
  assert.deepEqual(outcomes.pop(),{healthy:true,pendingCount:2,oldestPendingAt:Date.parse(pendingEarlier.inbound_at)});
  assert.deepEqual(outcomes,[]);
  failed=true;
  assert.deepEqual(await service.tick(owner),{observed:0,accepted:0,held:1});
  assert.deepEqual(outcomes.pop(),{healthy:false,pendingCount:0,oldestPendingAt:null});
  failed=false;rows=[{...pendingLater,reply_text:'Respuesta no autorizada.'}];
  assert.deepEqual(await service.tick(owner),{observed:0,accepted:0,held:1});
  assert.deepEqual(outcomes.pop(),{healthy:false,pendingCount:0,oldestPendingAt:null});
  assert.deepEqual(outcomes,[]);
});

test('resident rate cooldown holds ordinary turns without repeated dispatch and still queues incoming images',async()=>{
  let clock=now.getTime(),dispatchReads=0,verificationCalls=0,starts=0,posts=0;
  const retryAt=clock+60_000,done=new Map(),reserved=new Map(),claims=new Map();
  const ordinary=[native,{...native,inbound_id:rowIds(32),conversation_id:rowIds(42)}];
  const image={...native,inbound_id:rowIds(33),conversation_id:rowIds(43),action_kind:'handoff',reply_text:saraImageHandoff};
  let entries=ordinary;
  const currentRows=()=>entries.filter(row=>!done.has(row.inbound_id)).map(row=>({...row,observed_at:new Date(clock-500).toISOString(),valid_until:new Date(clock+60_000).toISOString()}));
  const source={
    async observe(){return currentRows()},
    async observeDispatch(_owner,matches){dispatchReads++;return currentRows().filter(matches)},
    async reserve(_owner,row,claim){
      const outbox_id=row.inbound_id===image.inbound_id?rowIds(53):row.inbound_id===native.inbound_id?rowIds(54):rowIds(55);
      reserved.set(outbox_id,row);
      claims.set(claim.claimRef,row.inbound_id);
      return {result:'reserved',outbox_id,lease_token:rowIds(99),contact_key:'573000000000',inbound_at:row.inbound_at,inbound_wamid:'wamid.demo',reply_text:row.reply_text};
    },
    async start(){starts++;return true},
    async finish(_owner,outboxId,_lease,providerId,uncertain){
      const row=reserved.get(outboxId);assert.ok(row);assert.equal(uncertain,false);
      const status=providerId?'accepted':'failed';done.set(row.inbound_id,{outboxId,row,status});return status;
    },
    async receipt(_owner,claim){
      const record=done.get(claims.get(claim.claimRef));if(!record)return null;
      const {row,outboxId,status}=record;
      return {inbound_id:row.inbound_id,conversation_id:row.conversation_id,outbox_id:outboxId,expected_version:row.conversation_version,
        received_at:row.inbound_at,action_kind:row.action_kind,status,occurred_at:new Date(clock).toISOString(),human_queued:row.action_kind==='handoff'};
    },
  };
  const provider={async verifyConnection(){verificationCalls++;if(clock<retryAt)throw Object.assign(Error('Meta paused'),{code:'META_RATE_LIMITED',retryAt})},
    async sendText(payload,beforeSend){await beforeSend();posts++;return {providerMessageId:'wamid.rate.lab.'+posts,recipient:payload.recipient}}};
  const providerPause={retryAt:0};
  const tick=()=>createCollectionsLiveExecutor({enabled:true,source,provider,referenceKey:Buffer.alloc(32,4),clock:()=>new Date(clock),providerPause}).tick(owner);
  assert.deepEqual(await tick(),{observed:2,accepted:0,held:2});
  assert.equal(dispatchReads,1);assert.equal(verificationCalls,1);assert.equal(reserved.size,0);
  clock+=2_000;entries=[...ordinary,image];
  assert.deepEqual(await tick(),{observed:3,accepted:0,held:3});
  assert.equal(dispatchReads,2);assert.equal(verificationCalls,2);assert.equal(reserved.size,1);
  assert.equal(done.get(image.inbound_id)?.status,'failed');assert.equal(starts,0);assert.equal(posts,0);
  clock=retryAt-1;
  assert.deepEqual(await tick(),{observed:2,accepted:0,held:2});
  assert.equal(dispatchReads,2);assert.equal(verificationCalls,2);
  clock=retryAt;
  assert.deepEqual(await tick(),{observed:2,accepted:2,held:0});
  assert.equal(dispatchReads,4);assert.equal(verificationCalls,4);assert.equal(reserved.size,3);assert.equal(posts,2);assert.equal(starts,2);
  assert.deepEqual(await tick(),{observed:0,accepted:0,held:0});
  assert.equal(posts,2);
});

test('Sara sends one signed WhatsApp document with the three latest official receipts; replay and stale payment cannot send again', async () => {
  const {recentPayments, inbound, sourceDigest} = await import('./collections-live-receipt-fixture.mjs');
  const {createCollectionsDocumentSource} = await jiti.import('../lib/integraciones/movil-ai/collections-live/document-source.ts');
  for (const changeAfterUpload of [false, true]) {
    const data = recentPayments(4);
    const docs = createCollectionsDocumentSource({enabled:true,database:data.database,referenceKey:Buffer.alloc(32,9),clock:()=>now});
    const document = await docs.read(owner,inbound,null,sourceDigest);
    const row = {...native, inbound_id:inbound, conversation_id:data.state.bundle.conversationId,
      action_kind:'document', reply_text:document.caption, source_digest:sourceDigest, document_digest:document.documentDigest};
    const outboxId=rowIds(12), lease=rowIds(13), events=[];
    let completed=false, started=false;
    const source={
      async observe(){return completed?[]:[row]},
      async reserve(){events.push('reserve');return {result:'reserved',outbox_id:outboxId,lease_token:lease,contact_key:'573000000000',inbound_at:row.inbound_at,inbound_wamid:'wamid.inbound',reply_text:row.reply_text}},
      async prepareDocument(authorized,turn,except){assert.equal(except,outboxId);return docs.read(authorized,turn.inbound_id,except,turn.source_digest)},
      async attachDocument(_owner,id,token,digest,media,name,length,bytesDigest){
        assert.equal(id,outboxId);assert.equal(token,lease);assert.equal(digest,document.documentDigest);assert.equal(media,'1234567');
        assert.equal(name,'recibos-pago-finser.pdf');assert.ok(length>1000);assert.match(bytesDigest,/^[a-f0-9]{64}$/);events.push('attach');return true;
      },
      async start(){assert.equal(started,false);started=true;events.push('start');return true},
      async finish(_owner,id,token,wamid,uncertain){assert.equal(id,outboxId);assert.equal(token,lease);assert.equal(uncertain,false);assert.equal(wamid,changeAfterUpload?null:'wamid.receipts');completed=true},
      async receipt(){return {outbox_id:outboxId,conversation_id:row.conversation_id,inbound_id:inbound,status:started?'accepted':'failed',occurred_at:now.toISOString(),human_queued:false}},
    };
    const provider={
      async verifyConnection(){},
      async sendText(){assert.fail('expected a document')},
      async uploadMedia(payload){
        events.push('upload');assert.equal(payload.mimeType,'application/pdf');assert.equal(payload.fileName,'recibos-pago-finser.pdf');
        const bytes=Buffer.from(payload.bytes).toString('latin1');assert.match(bytes,/^%PDF-/);
        assert.equal((bytes.match(/\/Type \/Page\b/g)||[]).length,3);
        if(changeAfterUpload)data.state.active[1].fechaEfectivaPagoVerificada=false;
        return {mediaId:'1234567'};
      },
      async sendMedia(payload,beforeSend){
        assert.equal(payload.caption,'*Sara · FINSER PAY:*\nTus últimos recibos de pago registrados en FINSER PAY.');
        assert.equal(payload.mediaId,'1234567');assert.equal(payload.replyToId,'wamid.inbound');
        await beforeSend();events.push('post');return {providerMessageId:'wamid.receipts',recipient:payload.recipient};
      },
    };
    const service=createCollectionsLiveExecutor({enabled:true,source,provider,referenceKey:Buffer.alloc(32,4),clock:()=>now});
    const {authority,decision}=(await service.observe(owner)).turns[0];
    const claim={scopeRef:scope,ownerRevision:revision,proofDigest:proof,proofRef:authority.proofRef,conversationRef:authority.conversationRef,
      inboundRef:authority.inboundRef,eventDigest:authority.eventDigest,actionKind:'document',actionDigest:hash(JSON.stringify(decision)),
      claimedAt:now.toISOString(),claimRef:'CLAIM-BATCH-RECEIPTS'};
    for(let attempt=0;attempt<2;attempt++)assert.equal((await service.dispatch(owner,claim,decision)).status,changeAfterUpload?'failed':'accepted');
    assert.deepEqual(events,changeAfterUpload?['reserve','upload','attach']:['reserve','upload','attach','start','post']);
  }
});

test('runtime gate off opens no connection; HMAC-authenticated observe is read-only and signed',async()=>{
  const url=`http://localhost${livePath}`;
  const off=createCollectionsLiveRuntime({},()=>{throw Error('provider invoked')},()=>{throw Error('DB invoked')});
  assert.equal((await off.POST(new Request(url,{method:'POST'}))).status,503);
  const pem=readFileSync(new URL('../scripts/movil-ai-mfin/tls-ca-root-fixture.pem',import.meta.url),'utf8');
  const ca=new X509Certificate(pem),date=new Date(Date.parse(ca.validFrom)+10_000),prefix='FINSER_MOVIL_COLLECTIONS_LIVE_';
  const requestKey=Buffer.alloc(32,1),responseKey=Buffer.alloc(32,2),keyId='live-test-request';
  const env={[prefix+'ENABLED']:'true',[prefix+'PUBLIC_ONLY']:'true',[prefix+'SCOPE_REF']:scope,[prefix+'PG_ROLE']:'movil_collections_live_worker',
    [prefix+'DATABASE_URL']:`postgresql://movil_collections_live_worker:${Buffer.alloc(32,5).toString('base64url')}@postgres.railway.internal/railway`,
    [prefix+'PG_CA_PEM']:pem,[prefix+'PG_CA_SHA256']:ca.fingerprint256,
    [prefix+'REQUEST_KEY_ID']:keyId,[prefix+'REQUEST_KEY_HEX']:requestKey.toString('hex'),[prefix+'RESPONSE_KEY_ID']:'live-test-response',[prefix+'RESPONSE_KEY_HEX']:responseKey.toString('hex'),
    [prefix+'REFERENCE_KEY_HEX']:Buffer.alloc(32,3).toString('hex'),WHATSAPP_ATTENTION_PHONE_NUMBER_ID:phoneId,WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID:waba};
  const queries=[];let opened=0,providerCreations=0;
  const dynamicNative={...native,inbound_at:new Date(date.getTime()-1000),observed_at:new Date(date.getTime()-500),valid_until:new Date(date.getTime()+10_000)};
  const observation={enabled:true,activeForMs:120_000,lastHealthyAgeMs:2000,lastCycleAgeMs:2000,consecutiveFailures:0,observed:3,accepted:1,held:2,pendingCount:2,oldestPendingAgeMs:1000,pendingEvidenceFresh:true};
  const recovery={state:'retry-wait',attempts:4,lastAt:date.toISOString(),nextAt:new Date(date.getTime()+2000).toISOString(),inFlightAgeMs:null};
  const runtime=createCollectionsLiveRuntime(env,()=>{providerCreations++;return{async verifyConnection(){throw Error('Unexpected provider verify')},async sendText(){throw Error('Unexpected provider send')}}},()=>{opened++;return{async connect(){return{async query(sql){queries.push(sql);
    if(sql.startsWith('SELECT session_user'))return{rows:[{login:'movil_collections_live_worker',role:'movil_collections_live_worker',encrypted:true,restricted:true,no_memberships:true,no_tables:true,no_schema_create:true,no_other_definers:true}]};
    if(sql.startsWith('SELECT * FROM movil_collections_live.service_state'))return{rows:[{mode:'shadow',owner_revision:revision,proof_digest:proof,heartbeat_at:null,conflict:false}]};
    return{rows:[]}},release(){}}}}},()=>date,undefined,undefined,()=>recovery,()=>observation);
  const body=Buffer.from(JSON.stringify({version:1,requestRef:'PUBLIC-REQUEST-01',issuedAt:date.toISOString(),owner,operation:'readiness'}));
  const nonce='d'.repeat(32),timestamp=date.toISOString(),signature=createHmac('sha256',requestKey).update(['finser-collections-live-request-v1','POST',livePath,keyId,timestamp,nonce,createHash('sha256').update(body).digest('hex')].join('\n')).digest('hex');
  const headers={'content-type':'application/json','x-mfin-collections-key-id':keyId,'x-mfin-collections-timestamp':timestamp,'x-mfin-collections-nonce':nonce,'x-mfin-collections-signature':signature};
  const denied=await runtime.POST(new Request(url,{method:'POST',body,headers:{...headers,'x-mfin-collections-signature':'0'.repeat(64)}}));
  assert.equal(denied.status,401);assert.equal(opened,0);
  const healthRequest=async(context,nonce)=>{
    const body=Buffer.from(JSON.stringify({version:1,requestRef:'HEALTH-REQUEST-01',issuedAt:timestamp,owner:context,operation:'resident-health'}));
    const signature=createHmac('sha256',requestKey).update(['finser-collections-live-request-v1','POST',livePath,keyId,timestamp,nonce,hash(body)].join('\n')).digest('hex');
    const response=await runtime.POST(new Request(url,{method:'POST',body,headers:{...headers,'x-mfin-collections-nonce':nonce,'x-mfin-collections-signature':signature}}));
    assert.equal(response.status,200);
    const output=Buffer.from(await response.arrayBuffer());
    assert.equal(response.headers.get('x-mfin-collections-response-signature'),createHmac('sha256',responseKey).update(['finser-collections-live-response-v1','live-test-response',hash(output)].join('\n')).digest('hex'));
    return JSON.parse(output).result;
  };
  assert.deepEqual(await healthRequest({...owner,scopeRef:'OTHER-SCOPE-01'},'c'.repeat(32)),{status:'blocked',reason:'scope'});assert.equal(opened,0);
  assert.deepEqual(await healthRequest({...owner,proofDigest:'e'.repeat(64)},'e'.repeat(32)),{status:'blocked',reason:'authority'});
  assert.deepEqual(await healthRequest(owner,'f'.repeat(32)),{status:'resident-health',observedAt:timestamp,workerHeartbeatAt:null,ownerMode:'shadow',ownerConflict:false,observation,recovery});
  assert.equal(providerCreations,0);assert.equal(opened,1);
  assert.ok(queries.filter(sql=>sql.startsWith('SELECT * FROM movil_collections_live.')).every(sql=>sql.startsWith('SELECT * FROM movil_collections_live.service_state')));
  const response=await runtime.POST(new Request(url,{method:'POST',body,headers}));
  assert.equal(response.status,200);assert.equal(opened,1);
  const output=Buffer.from(await response.arrayBuffer()),envelope=JSON.parse(output);
  const expected=createHmac('sha256',responseKey).update(['finser-collections-live-response-v1','live-test-response',createHash('sha256').update(output).digest('hex')].join('\n')).digest('hex');
  assert.equal(response.headers.get('x-mfin-collections-response-signature'),expected);
  assert.equal(envelope.result.status,'blocked');assert.equal(envelope.result.mode,'shadow');assert.equal(envelope.result.capabilities.dispatch,false);
  assert.ok(queries.includes('BEGIN READ ONLY'));assert.ok(!queries.includes('BEGIN'));
});

test('PGlite native turn locks: only current unassigned Meta inbound, exact native receipt/opt-out skipped, no duplicate',async()=>{
  const db=new PGlite();
  try{
    await db.exec(`CREATE TABLE public."AttentionConversation"(id uuid PRIMARY KEY,channel text,"metaManaged" boolean,"metaLastInboundAt" timestamptz,
      status text,mode text,"assigneeKey" text,"assigneeUserId" int,"assigneeSellerId" int,version int,"lastContactAt" timestamptz,"updatedAt" timestamptz);
    CREATE TABLE public."AttentionMessage"(id uuid PRIMARY KEY,"conversationId" uuid REFERENCES public."AttentionConversation"(id),"externalId" text,direction text,text text,"sentAt" timestamptz,author text,
      "metaWamid" text,"metaPhoneNumberId" text,attachment jsonb,"deliveryStatus" text);
    CREATE TABLE public."AttentionMetaBinding"("conversationId" uuid,"phoneNumberId" text,"wabaId" text,"contactId" text);
    CREATE TABLE public."AttentionMetaOutbox"(id uuid PRIMARY KEY,"conversationId" uuid,"userId" int NOT NULL,"actorKey" text,"authorName" text,
      "requestId" uuid,fingerprint text,"conversationVersion" int,"phoneNumberId" text,"wabaId" text,"contactId" text,text text,attachment jsonb,template jsonb,status text,
      "leaseToken" uuid,"leaseUntil" timestamptz,attempts int,"sendStartedAt" timestamptz,wamid text,"messageId" uuid,"acceptedAt" timestamptz,"deliveryAt" timestamptz,"updatedAt" timestamptz DEFAULT now(),"errorCode" text,"uploadedMediaId" text);
    CREATE TABLE public."AttentionPaymentReceiptJob"("conversationId" uuid,"phoneNumberId" text,"inboundWamid" text,status text);
    CREATE TABLE public."AttentionDaptaEvent"("workspaceId" text,"agentId" text,"agentChannelId" text,"phoneNumberId" text,"wabaId" text,event text,"messageAt" timestamptz,status text,"conversationId" uuid);
    CREATE TABLE public."WhatsAppAutomationMetaOutbox"("conversationId" uuid,status text);`);
    await db.exec(readFileSync(new URL('../scripts/setup-movil-collections-live.sql',import.meta.url),'utf8'));
    await db.query(`INSERT INTO movil_collections_live.control(scope_ref,mode,owner_revision,proof_ref,proof_digest,owner_approval_digest,workspace_id,agent_id,agent_channel_id,paused_at,changed_at)
     VALUES($1,'live',$2,'OWNER-PROOF-0001',$3,$3,'lab-workspace','lab-agent','lab-channel',now()-interval '45 seconds',now()-interval '30 seconds')`,[scope,revision,proof]);
    await db.query(`INSERT INTO movil_collections_live.scope VALUES($1,'+573124085562',$2,$3,$4,'OWNER-PROOF-0001',$5,now()-interval '45 seconds',now()-interval '15 seconds',now()+interval '60 seconds',NULL)`,[scope,phoneId,waba,revision,proof]);
    async function add(n,text,options={}){
      const inbound=rowIds(n*10),conv=rowIds(n*10+1),contact=`573000000${String(n).padStart(3,'0')}`;
      await db.query(`INSERT INTO public."AttentionConversation" VALUES($1,'whatsapp',true,now()-interval '30 seconds','pending','ai',$2,NULL,NULL,1,now()-interval '30 seconds',now())`,[conv,options.assigned?'user:1':null]);
      await db.query('INSERT INTO public."AttentionMetaBinding" VALUES($1,$2,$3,$4)',[conv,phoneId,waba,contact]);
      await db.query(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt","metaWamid","metaPhoneNumberId",attachment)
      VALUES($1,$2,$3,'inbound',$4,(SELECT "metaLastInboundAt" FROM public."AttentionConversation" WHERE id=$2),$3,$5,NULL)`,[inbound,conv,`wamid.demo${n}`,text,phoneId]);
      return{inbound,conv};
    }
    const greeting=await add(1,'Hola!'),handoff=await add(2,'Quiero mi estado de crédito'),nativeReceipt=await add(3,'Ya realicé el pago'),optOut=await add(4,'NO ENVIAR MENSAJES'),assigned=await add(5,'Hola',{assigned:true}),lateHandoff=await add(6,'Quiero un asesor');
    await db.exec('SET ROLE movil_collections_live_worker');
    assert.equal((await db.query('SELECT * FROM movil_collections_live.resident_admit($1)',[scope])).rows[0].owner_revision,revision);
    const observed=(await db.query('SELECT * FROM movil_collections_live.observe($1,$2,$3)',[scope,revision,proof])).rows;
    assert.deepEqual(observed.map(x=>x.inbound_id),[greeting.inbound,handoff.inbound,lateHandoff.inbound]);assert.equal(observed[0].action_kind,'greeting');assert.equal(observed[1].action_kind,'handoff');
    assert.ok(!observed.some(x=>[nativeReceipt.inbound,optOut.inbound,assigned.inbound].includes(x.inbound_id)));
    const take=async(item,claim,answer=item.reply_text)=>(await db.query('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9)',[scope,revision,proof,item.inbound_id,item.conversation_version,claim,'b'.repeat(64),item.action_kind,answer])).rows;
    const altered=await take(observed[0],'CLAIM-PUBLIC-0001','Invented financial amount');assert.equal(altered.length,0);
    const [first]=await take(observed[0],'CLAIM-PUBLIC-0001');assert.equal(first.result,'reserved');
    assert.equal((await take(observed[0],'CLAIM-PUBLIC-0001'))[0].result,'duplicate');
    assert.equal((await db.query('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[scope,revision,'c'.repeat(64),first.outbox_id,first.lease_token])).rows[0].ok,false);
    assert.equal((await db.query('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[scope,revision,proof,first.outbox_id,first.lease_token])).rows[0].ok,true);
    assert.equal((await db.query('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[scope,revision,proof,first.outbox_id,first.lease_token])).rows[0].ok,false);
    assert.equal((await db.query('SELECT movil_collections_live.finish_send($1,$2,$3,$4,$5,$6,$7) AS state',[scope,revision,proof,first.outbox_id,first.lease_token,'wamid.test-outbound-1',false])).rows[0].state,'accepted');
    const [second]=await take(observed[1],'CLAIM-HANDOFF-0001');assert.equal(second.result,'reserved');
    assert.equal((await db.query('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[scope,revision,proof,second.outbox_id,second.lease_token])).rows[0].ok,true);
    assert.equal((await db.query('SELECT movil_collections_live.finish_send($1,$2,$3,$4,$5,$6,$7) AS state',[scope,revision,proof,second.outbox_id,second.lease_token,'wamid.test-outbound-2',false])).rows[0].state,'accepted');
    const [receipt]=(await db.query('SELECT * FROM movil_collections_live.read_receipt($1,$2,$3,$4,$5)',[scope,revision,proof,'CLAIM-HANDOFF-0001','b'.repeat(64)])).rows;
    assert.equal(receipt.human_queued,true);assert.equal(receipt.status,'accepted');
    const [third]=await take(observed[2],'CLAIM-LATE-0001');
    assert.equal((await db.query('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',[scope,revision,proof,third.outbox_id,third.lease_token])).rows[0].ok,true);
    assert.equal((await db.query('SELECT movil_collections_live.finish_send($1,$2,$3,$4,$5,$6,$7) AS state',[scope,revision,proof,third.outbox_id,third.lease_token,null,true])).rows[0].state,'uncertain');
    await assert.rejects(db.query('SELECT * FROM public."AttentionMessage"'));
    await db.exec('RESET ROLE');
    const [beforeWebhook]= (await db.query('SELECT mode FROM public."AttentionConversation" WHERE id=$1',[lateHandoff.conv])).rows;
    assert.equal(beforeWebhook.mode,'ai');
    await db.query(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,text,"sentAt",author,"metaWamid","metaPhoneNumberId","deliveryStatus")
      SELECT $1,"conversationId",'meta:wamid.webhook-test','outbound',text,"sendStartedAt","authorName",'wamid.webhook-test',"phoneNumberId",'accepted' FROM public."AttentionMetaOutbox" WHERE id=$2`,[rowIds(99),third.outbox_id]);
    await db.query(`UPDATE public."AttentionMetaOutbox" SET "messageId"=$1,wamid='wamid.webhook-test',status='accepted',"acceptedAt"=now() WHERE id=$2`,[rowIds(99),third.outbox_id]);
    assert.equal((await db.query('SELECT mode FROM public."AttentionConversation" WHERE id=$1',[lateHandoff.conv])).rows[0].mode,'human_requested');
    const meta=(await db.query('SELECT "userId","actorKey","authorName",status FROM public."AttentionMetaOutbox" ORDER BY "updatedAt"')).rows;
    assert.equal(meta.length,3);assert.ok(meta.every(item=>item.userId===null&&item.actorKey==='SYSTEM_MOVIL'&&item.status==='accepted'));
    const handoffMode=(await db.query('SELECT mode FROM public."AttentionConversation" WHERE id=$1',[handoff.conv])).rows[0].mode;
    assert.equal(handoffMode,'human_requested');
    assert.equal((await db.query('SELECT count(*) AS n FROM public."AttentionMessage" WHERE direction=\'outbound\'')).rows[0].n,3);
    await db.query(`INSERT INTO public."AttentionDaptaEvent" VALUES('lab-workspace','lab-agent','lab-channel',$1,$2,'new_message_sent',now(),'complete',$3)`,[phoneId,waba,greeting.conv]);
    await db.exec('SET ROLE movil_collections_live_worker');
    assert.equal((await db.query('SELECT * FROM movil_collections_live.resident_admit($1)',[scope])).rows.length,0);
    assert.equal((await db.query('SELECT * FROM movil_collections_live.service_state($1)',[scope])).rows[0].mode,'draining');
    await db.exec('RESET ROLE');await db.exec('SET ROLE movil_collections_control_writer');
    const controlArgs=[scope,'CONTROL-REQUEST-0001','d'.repeat(64),'revoke',revision,'OWNER-REV-0002','a'.repeat(64),'OWNER-PROOF-0002','e'.repeat(64),null,new Date()];
    const controlSQL='SELECT * FROM movil_collections_live.change_control($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)';
    assert.equal((await db.query(controlSQL,controlArgs)).rows[0].mode,'revoked');
    assert.equal((await db.query(controlSQL,controlArgs)).rows[0].result,'duplicate');
    await assert.rejects(db.query('SELECT * FROM public."AttentionMessage"'));
  }finally{await db.close()}
});
