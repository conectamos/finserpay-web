import test from 'node:test'
import assert from 'node:assert/strict'
import {withRoutingLockRetry} from '../scripts/movil-ai-mfin/install-collections-live.mjs'

function fixture({commitError,rollbackError}={}){
  const calls=[];let active=false;
  return {calls,get active(){return active},async query(sql){
    calls.push(sql);
    if(sql==='BEGIN'){assert.equal(active,false);active=true;}
    if(sql==='COMMIT'){if(commitError)throw commitError;active=false;}
    if(sql==='ROLLBACK'){if(rollbackError)throw rollbackError;active=false;}
    return {rows:[]};
  }};
}
const pgError=code=>Object.assign(new Error('Private database detail'),{code});

test('lock contention retries after rollback and releases the transaction before waiting',async()=>{
  const db=fixture();let attempt=0,pauses=0;
  await withRoutingLockRetry(db,async run=>{
    await run('owner_lock',async()=>{attempt++;if(attempt===1)throw pgError('55P03');});
    await run('welcome_schema',async()=>assert.equal(db.active,true));
  },{attempts:3,pause:async()=>{assert.equal(db.active,false);pauses++;}});
  assert.equal(attempt,2);assert.equal(pauses,1);assert.equal(db.active,false);
  assert.deepEqual(db.calls.filter(s=>['BEGIN','ROLLBACK','COMMIT'].includes(s)),['BEGIN','ROLLBACK','BEGIN','COMMIT']);
});

test('non-lock failures, failed rollback, and uncertain commit are not retried',async()=>{
  for(const kind of ['semantic','rollback','commit']){
    const db=fixture({rollbackError:kind==='rollback'?pgError('08006'):null,commitError:kind==='commit'?pgError('55P03'):null});let attempts=0;
    await assert.rejects(withRoutingLockRetry(db,async run=>{
      attempts++;await run('welcome_schema',async()=>{
        if(kind==='semantic')throw pgError('23514'); if(kind==='rollback')throw pgError('55P03');
      });
    },{attempts:3,pause:async()=>assert.fail('No retry is authorized for this failure')}),error=>{
      assert.equal(error.message.includes('Private database detail'),false);return /routing_(welcome_schema_23514|rollback_55P03|commit_55P03)/.test(error.message);
    });
    assert.equal(attempts,1);
  }
});

test('lock contention is bounded and the last transaction is rolled back',async()=>{
  const db=fixture();let pauses=0;
  await assert.rejects(withRoutingLockRetry(db,async run=>{
    await run('welcome_schema',async()=>{throw pgError('55P03');});
  },{attempts:2,pause:async()=>{assert.equal(db.active,false);pauses++;}}),/routing_welcome_schema_55P03/);
  assert.equal(pauses,1);assert.equal(db.active,false);
  assert.equal(db.calls.filter(s=>s==='ROLLBACK').length,2);
});
