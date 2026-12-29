import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {installSaraEconomicModel,verifySaraEconomicModel,installSaraDaptaModel,grantSaraDaptaModelRuntime,verifySaraDaptaModel} from '../scripts/movil-ai-mfin/sara-economic-model.mjs'

// Native PostgreSQL18 TLS fixture. Connections are the actual restricted
// worker login, and transactions overlap on the same physical database.
export async function testEconomicModelContention(db,a,b,scope){
  const owner=[scope.scopeRef,'TEST-LEARNING-NATIVE','a'.repeat(64)],cap=7296000
  await db.query('BEGIN')
  // The earlier legacy synthetic fixture has not applied planner metadata;
  // the complete migration is independently tested against the exact planner.
  await db.query('ALTER FUNCTION movil_collections_live.candidate(text,text,text,uuid,uuid) ROWS 1')
  await installSaraEconomicModel(db,{grantRuntime:true})
  await db.query('COMMIT')
  await db.query('BEGIN READ ONLY')
  try{assert.equal(await verifySaraEconomicModel(db,{grantRuntime:true}),true)}finally{await db.query('ROLLBACK')}
  await db.query('SELECT * FROM movil_collections_live.resident_admit($1)',[scope.scopeRef])
  const incoming=async()=>{
    const conv=randomUUID(),id=randomUUID(),wamid='wamid.model.'+id,contact='573000000765'
    await db.query(`INSERT INTO public."AttentionConversation"(id,channel,"metaManaged",phone,status,mode,version)
      VALUES($1,'whatsapp',true,$2,'pending','ai',1)`,[conv,'+'+contact])
    await db.query('INSERT INTO public."AttentionMetaBinding" VALUES($1,$2,$3,$4)',[conv,scope.phoneNumberId,scope.wabaId,contact])
    await db.query(`INSERT INTO public."AttentionMessage"(id,"conversationId","externalId",direction,"metaPhoneNumberId","metaWamid",text,"sentAt")
      VALUES($1,$2,'meta:'||$3,'inbound',$4,$3,'Hola',clock_timestamp())`,[id,conv,wamid,scope.phoneNumberId])
    await db.query(`UPDATE public."AttentionConversation" SET "metaLastInboundAt"=(SELECT "sentAt" FROM public."AttentionMessage" WHERE id=$1) WHERE id=$2`,[id,conv])
    return id
  }
  const first=await incoming(),second=await incoming(),third=await incoming()
  for(const conn of [a,b]){
    await conn.query("RESET finser.sara_learning_mode")
    await conn.query("SET finser.sara_model_mode='v1'")
    await conn.query("SET jit=off")
  }
  const admit=(conn,id)=>conn.query('SELECT * FROM movil_collections_live.sara_model_admit($1,$2,$3,$4,1,$5,$6::bigint)',[...owner,id,'hello',cap])
  const settle=(conn,ref,actual,choice)=>conn.query('SELECT movil_collections_live.sara_model_settle($1,$2,$3,$4,$5::bigint,$6) AS chosen',[...owner,ref,actual,choice])
  await a.query('BEGIN')
  try{
    const one=await admit(a,first)
    assert.equal(one.rowCount,1)
    // The other backend cannot double reserve the same or another inbound
    // while the first budget transaction is in flight.
    assert.equal((await admit(b,first)).rowCount,0)
    assert.equal((await admit(b,second)).rowCount,0)
    assert.equal((await db.query('SELECT count(*)::int n FROM movil_collections_model.attempt')).rows[0].n,0)
    await a.query('COMMIT')
    assert.equal((await admit(b,first)).rowCount,0)
    const two=await admit(b,second)
    assert.equal(two.rowCount,1)
    assert.equal((await admit(a,third)).rowCount,0)
    assert.equal((await settle(a,one.rows[0].reservation_ref,210000,'b')).rows[0].chosen,true)
    assert.equal((await settle(b,two.rows[0].reservation_ref,null,null)).rows[0].chosen,false)
    assert.equal((await admit(a,third)).rowCount,0)
    assert.equal((await admit(b,first)).rowCount,0)
    assert.equal((await admit(b,second)).rowCount,0)
    await assert.rejects(a.query('SELECT * FROM movil_collections_model.attempt'),{code:'42501'})
    const ledger=(await db.query('SELECT spent_nanos::text,reserved_nanos::text FROM movil_collections_model.daily_budget')).rows[0]
    assert.deepEqual(ledger,{spent_nanos:'3858000',reserved_nanos:'0'})
  }finally{await a.query('ROLLBACK')}

  // Switch only this disposable TLS fixture to the separate Dapta budget.
  // Production uses the staged release and exact predeploy provider proof.
  await db.query('BEGIN')
  await db.query('REVOKE EXECUTE ON FUNCTION movil_collections_live.sara_model_admit(text,text,text,uuid,int,text,bigint),movil_collections_live.sara_model_settle(text,text,text,uuid,bigint,text) FROM movil_collections_live_worker')
  await installSaraDaptaModel(db)
  await verifySaraDaptaModel(db,{access:'dormant'})
  await grantSaraDaptaModelRuntime(db)
  await verifySaraDaptaModel(db,{access:'active'})
  await db.query('COMMIT')
  await db.query('SELECT * FROM movil_collections_live.resident_admit($1)',[scope.scopeRef])
  const fourth=await incoming(),fifth=await incoming(),sixth=await incoming()
  await Promise.all([a,b].map(conn=>conn.query("SET finser.sara_model_provider='dapta-v1'")))
  const daptaAdmit=(conn,id)=>conn.query('SELECT * FROM movil_collections_live.sara_dapta_admit($1,$2,$3,$4,1,$5,$6::bigint)',[...owner,id,'hello',20])
  const daptaSettle=(conn,id,reply)=>conn.query('SELECT movil_collections_live.sara_dapta_settle($1,$2,$3,$4,$5) AS chosen',[...owner,id,reply])
  const prior=(await db.query('SELECT * FROM movil_collections_model.daily_budget')).rows
  assert.equal((await daptaAdmit(a,first)).rowCount,0,'an old OpenAI attempt is never retried')
  await a.query('BEGIN')
  try{
   const one=await daptaAdmit(a,fourth)
   assert.equal(one.rowCount,1)
   assert.equal((await daptaAdmit(b,fourth)).rowCount,0)
   assert.equal((await daptaAdmit(b,fifth)).rowCount,0)
   assert.equal((await db.query('SELECT count(*)::int n FROM movil_collections_model.dapta_attempt')).rows[0].n,0)
   await a.query('COMMIT')
   assert.equal((await daptaAdmit(b,fourth)).rowCount,0)
   const two=await daptaAdmit(b,fifth)
   assert.equal(two.rowCount,1)
   assert.equal((await daptaAdmit(a,sixth)).rowCount,0)
   assert.equal((await daptaSettle(a,one.rows[0].reservation_ref,'¡Hola! Con gusto te ayudo. ¿Qué necesitas?')).rows[0].chosen,true)
   assert.equal((await daptaSettle(b,two.rows[0].reservation_ref,null)).rows[0].chosen,false)
   assert.equal((await daptaAdmit(a,sixth)).rowCount,0)
   assert.equal((await daptaAdmit(b,fifth)).rowCount,0)
   await assert.rejects(a.query('SELECT * FROM movil_collections_model.dapta_attempt'),{code:'42501'})
   assert.deepEqual((await db.query('SELECT * FROM movil_collections_model.daily_budget')).rows,prior)
   const ledger=(await db.query('SELECT spent_credits::text,limit_credits::text FROM movil_collections_model.dapta_daily_budget')).rows[0]
   assert.deepEqual(ledger,{spent_credits:'20',limit_credits:'20'})
  }finally{await a.query('ROLLBACK')}
}
