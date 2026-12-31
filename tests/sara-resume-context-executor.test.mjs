import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createJiti} from 'jiti'

const jiti=createJiti(import.meta.url)
const {createCollectionsLiveExecutor}=await jiti.import('../lib/integraciones/movil-ai/collections-live/executor.ts')
const {saraBirthyearCopies,saraPaymentImagePrompt,saraPaymentProofDocument,saraImageHandoff,saraMenuDocument,isRetiredSaraImageCopy}=await jiti.import('../lib/integraciones/movil-ai/collections-live/public-copy.ts')
const catalog=JSON.parse(readFileSync(new URL('../lib/integraciones/movil-ai/collections-live/sara-resume-context-copies.json',import.meta.url),'utf8'))
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const now=new Date('2026-12-31T12:00:00.000Z')
const owner={scopeRef:'MCOL-S-'+'1'.repeat(32),ownerRevision:'OWNER-RESUME-FIXTURE',proofDigest:'a'.repeat(64)}
const proof='b'.repeat(64)
const native={inbound_id:id(1),conversation_id:id(2),conversation_version:1,inbound_at:'2026-12-31T11:49:00.000Z',
  action_kind:'clarification',reply_text:'',proof_ref:'LAB-PROOF-0001',observed_at:'2026-12-31T11:59:59.000Z',valid_until:'2026-12-31T12:01:00.000Z'}
const all=Object.values(catalog)
const copies={thanks:all.map(entry=>entry.thanks),clarification:all.map(entry=>entry.clarification)}

function fixture(row,{canStart=true,birthyearEnabled=false,presentation,allGates=false}={}){
  const events=[],posts=[]
  let finished=false
  const source={
    async observe(){return finished?[]:[row]},
    async reserve(_owner,prepared,claim){
      events.push('reserve')
      assert.deepEqual(prepared,row)
      assert.equal(claim.actionKind,'reply')
      return {result:'reserved',outbox_id:id(10),lease_token:id(11),contact_key:'573000000000',inbound_at:row.inbound_at,
        inbound_wamid:'wamid.resume.inbound',reply_text:row.reply_text}
    },
    async start(){events.push('start');return canStart},
    async finish(_owner,_outbox,_lease,wamid,uncertain){
      events.push('finish');assert.equal(wamid,canStart?'wamid.resume.outbound':null);assert.equal(uncertain,false)
      finished=true;return canStart?'accepted':'failed'
    },
    async receipt(){return finished?{inbound_id:row.inbound_id,conversation_id:row.conversation_id,outbox_id:id(10),expected_version:row.conversation_version,
      received_at:row.inbound_at,action_kind:row.action_kind,status:canStart?'accepted':'failed',occurred_at:now,human_queued:false}:null},
    async prepareDocument(){assert.fail('A public contextual reply cannot prepare a financial document.')},
    async attachDocument(){assert.fail('A public contextual reply cannot attach a financial document.')},
    ...(presentation===undefined?{}:{async presentation(){return presentation}}),
  }
  const provider={async verifyConnection(){events.push('verify')},async sendText(payload,beforeSend){
    events.push('provider');await beforeSend();events.push('post');posts.push(payload)
    return {providerMessageId:'wamid.resume.outbound',recipient:payload.recipient}
  },async uploadMedia(){assert.fail('A public contextual reply cannot upload media.')},
  async sendMedia(){assert.fail('A public contextual reply cannot send media.')},async downloadMedia(){assert.fail('A public contextual reply cannot read media.')}}
  const service=createCollectionsLiveExecutor({enabled:true,birthyearEnabled,learningEnabled:allGates,commercialEnabled:allGates,voiceEnabled:allGates,
    modelEnabled:allGates,daptaEnabled:allGates,daptaContextEnabled:allGates,source,provider,referenceKey:Buffer.alloc(32,3),clock:()=>now})
  return {service,events,posts}
}

test('all reviewed contextual copies project and dispatch only the matching native public reply once',async()=>{
  assert.deepEqual(Object.keys(catalog).sort(),['payment-proof','payment-status','payment-methods','credit-summary','payoff','extension','receipt','peace','device-support','image','general'].sort())
  for(const [topic,entry] of Object.entries(catalog)){
    assert.deepEqual(Object.keys(entry).sort(),['clarification','thanks'])
    for(const kind of ['thanks','clarification']){
      const text=entry[kind],row={...native,action_kind:kind,reply_text:text}
      assert.ok(typeof text==='string'&&text.trim()&&text.length<=4096,topic)
      const {service,events,posts}=fixture(row)
      const observed=await service.observe(owner)
      assert.equal(observed.status,'observed',`${topic}/${kind}`)
      assert.equal(observed.turns[0].decision.type,kind==='thanks'?'public-acknowledgement':'public-clarification')
      assert.equal(observed.turns[0].decision.agent,'Sara')
      assert.equal(observed.turns[0].decision.message,text)
      assert.deepEqual(events,[])
      assert.deepEqual(await service.tick(owner),{observed:1,accepted:1,held:0})
      assert.deepEqual(events,['verify','reserve','provider','start','post','finish'])
      assert.equal(posts[0].text,'*Sara · FINSER PAY:*\n'+text)
      assert.equal(posts[0].recipient,'573000000000')
      assert.equal(posts[0].replyToId,'wamid.resume.inbound')
      assert.equal(posts.length,1)
      assert.deepEqual(await service.tick(owner),{observed:0,accepted:0,held:0})
      assert.equal(posts.length,1)
    }
  }
})

test('unknown or mismatched contextual copies, injected proof and financial action promotion are blocked before reservation',async()=>{
  for(const entry of all)for(const kind of ['thanks','clarification']){
    const reply_text=entry[kind],row={...native,action_kind:kind,reply_text}
    const other=kind==='thanks'?'clarification':'thanks'
    const malformed=[{...row,reply_text:reply_text+' No autorizado.'},{...row,source_digest:proof},{...row,document_digest:proof},
      {...row,action_kind:'balance',source_digest:proof},{...row,action_kind:'document',source_digest:proof,document_digest:proof},
      {...row,action_kind:'request-document'},{...row,action_kind:'payment-help'},{...row,action_kind:'handoff'},{...row,action_kind:'greeting'},{...row,action_kind:'sales'}]
    if(!copies[other].includes(reply_text))malformed.push({...row,action_kind:other})
    for(const candidate of malformed){
      const {service,events}=fixture(candidate,{birthyearEnabled:true})
      const result=await service.observe(owner)
      assert.equal(result.status,'blocked',`${kind}→${candidate.action_kind}`)
      assert.equal(result.reason,'source-invalid')
      assert.deepEqual(events,[])
    }
  }
  const {service,events,posts}=fixture({...native,action_kind:'clarification',reply_text:catalog['payment-proof'].clarification},{canStart:false})
  assert.deepEqual(await service.tick(owner),{observed:1,accepted:0,held:1})
  assert.deepEqual(events,['verify','reserve','provider','start','finish'])
  assert.deepEqual(posts,[])
})

test('ordinary verified financial answers and gated identity challenges keep their existing proof requirements',async()=>{
  const balance={...native,action_kind:'balance',reply_text:'Tu próxima cuota es de $100.000.',source_digest:proof}
  const {source_digest,...unverified}=balance
  assert.equal((await fixture(balance).service.observe(owner)).status,'observed')
  assert.equal((await fixture(unverified).service.observe(owner)).status,'blocked')
  const document={...native,action_kind:'document',reply_text:'Comprobante del pago registrado en FINSER PAY.',source_digest:proof,document_digest:'c'.repeat(64)}
  assert.equal((await fixture(document).service.observe(owner)).status,'observed')
  const {document_digest,...unsigned}=document
  assert.equal((await fixture(unsigned).service.observe(owner)).status,'blocked')
  const challenge={...native,action_kind:'clarification',reply_text:saraBirthyearCopies[0]}
  assert.equal((await fixture(challenge).service.observe(owner)).status,'blocked')
  assert.equal((await fixture(challenge,{birthyearEnabled:true}).service.observe(owner)).status,'observed')
})

test('retired image responses cannot be sent as any native action or reintroduced by a stored presentation',async()=>{
  const retired=[saraPaymentImagePrompt,saraPaymentProofDocument]
  for(const text of retired){
    for(const reply_text of [text,'*Sara · FINSER PAY:*\n'+text,'Con gusto.\n'+text,
      text.normalize('NFD').replace(/\p{M}/gu,'').toUpperCase().replace(/[.!«»]/g,' ').replace(/ /g,'\n')]){
      assert.equal(isRetiredSaraImageCopy(reply_text),true)
      for(const action_kind of ['greeting','thanks','clarification','request-document','payment-help','balance','document','handoff','sales']){
        const row={...native,action_kind,reply_text,...(action_kind==='balance'||action_kind==='document'?{source_digest:proof}:{}),
          ...(action_kind==='document'?{document_digest:'c'.repeat(64)}:{})}
        const {service,events,posts}=fixture(row,{birthyearEnabled:true,allGates:true})
        assert.equal((await service.observe(owner)).status,'blocked',action_kind)
        assert.deepEqual(events,[])
        assert.deepEqual(posts,[])
      }
    }
    const valid={...native,action_kind:'thanks',reply_text:catalog.general.thanks}
    const {service,events,posts}=fixture(valid,{canStart:false,allGates:true,presentation:'Con gusto.\n'+text})
    assert.equal((await service.observe(owner)).status,'observed')
    assert.deepEqual(await service.tick(owner),{observed:1,accepted:0,held:1})
    assert.deepEqual(events,['verify','reserve','finish'])
    assert.deepEqual(posts,[])
  }
  // Full-phrase matching must not confuse a legitimate typed payment request,
  // an official answer, or the approved human image handoff with old wording.
  for(const row of [
    {...native,action_kind:'handoff',reply_text:saraImageHandoff},
    {...native,action_kind:'request-document',reply_text:saraMenuDocument},
    {...native,action_kind:'balance',reply_text:'En FINSER PAY encontré un pago registrado por $100.000.',source_digest:proof},
    {...native,action_kind:'clarification',reply_text:catalog['payment-status'].clarification}
  ]){
    assert.equal(isRetiredSaraImageCopy(row.reply_text),false)
    assert.equal((await fixture(row,{birthyearEnabled:true,allGates:true}).service.observe(owner)).status,'observed')
  }
  assert.equal(isRetiredSaraImageCopy('Validar el pago'),false)
})
