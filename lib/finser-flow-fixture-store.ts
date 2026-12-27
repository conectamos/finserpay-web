import type { Pool, PoolClient } from 'pg'
import { FixtureError, fixtureScope, type FixtureRow, type FixtureScope, type FixtureStore } from './finser-flow-fixture-service'

const rejected=()=>new FixtureError('unavailable')
function assertScope(row:FixtureRow,scope:FixtureScope){
  if(row.scope.caseRef!==scope.caseRef||row.scope.requestRef!==scope.requestRef||row.scope.recipientRef!==scope.recipientRef)throw rejected()
}
function assertUpdate(previous:FixtureRow,next:FixtureRow){
  assertScope(next,previous.scope)
  if(next.expiresAt!==previous.expiresAt||next.flowHash!==previous.flowHash||previous.secureHash&&next.secureHash!==previous.secureHash)throw rejected()
  const allowed:Record<FixtureRow['status'],FixtureRow['status'][]>={
    'flow-waiting':['flow-waiting','protected-pending','held'],'protected-pending':['protected-pending','ready-for-review'],
    'ready-for-review':['ready-for-review'],held:['held'],
  }
  if(!allowed[previous.status].includes(next.status))throw rejected()
}
export function createMemoryFixtureStore():FixtureStore{
  const records=new Map<string,FixtureRow>()
  let pending:Promise<unknown>=Promise.resolve()
  const exclusive=<T>(operation:()=>T):Promise<T>=>{
    const result=pending.then(operation);pending=result.catch(()=>undefined);return result
  }
  function run<T>(row:FixtureRow,operation:(row:FixtureRow)=>{row:FixtureRow;result:T}){
    const next=operation(structuredClone(row));assertUpdate(row,next.row)
    records.set(row.scope.caseRef,structuredClone(next.row));return next.result
  }
  return {
    provision:(scope,create,operate)=>exclusive(()=>{
      const row=records.get(scope.caseRef)??create();assertScope(row,scope)
      if([...records.values()].some(old=>old.scope.caseRef!==scope.caseRef&&old.scope.requestRef===scope.requestRef))throw rejected()
      return run(row,operate)
    }),
    withScope:(scope,operate)=>exclusive(()=>{const row=records.get(scope.caseRef);if(!row)throw rejected();assertScope(row,scope);return run(row,operate)}),
    withToken:(stage,hash,operate)=>exclusive(()=>{const row=[...records.values()].find(value=>(stage==='flow'?value.flowHash:value.secureHash)===hash);if(!row)throw new FixtureError('not-found');return run(row,operate)}),
  }
}

export const FIXTURE_DATABASE='finser_flow_fixture_lab'
export const FIXTURE_ROLE='finser_flow_fixture_runtime'
export const FIXTURE_GROUP='finser_flow_fixture_runtime_group'
const TABLE='flow_fixture.fixture_case'
type DatabaseRow={case_ref:string;request_ref:string;recipient_ref:string;expires_at:Date|string;status:FixtureRow['status'];flow_hash:string;secure_hash:string|null;sealed:string}
function fromRow(row:DatabaseRow):FixtureRow{
  return {scope:fixtureScope({version:1,fixtureOnly:true,caseRef:row.case_ref,requestRef:row.request_ref,recipientRef:row.recipient_ref}),expiresAt:new Date(row.expires_at).toISOString(),status:row.status,flowHash:row.flow_hash,secureHash:row.secure_hash,sealed:row.sealed}
}
export function createPgFixtureStore(pool:Pool,configuration:{database:string;scoped?:boolean}={database:FIXTURE_DATABASE}):FixtureStore{
  async function txn<T>(operation:(db:PoolClient)=>Promise<T>){
    const db=await pool.connect()
    try{
      await db.query('BEGIN')
      const identity=await db.query<{database:string;role:string;session_role:string;encrypted:boolean}>('SELECT current_database() AS database,current_user AS role,session_user AS session_role,(SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()) AS encrypted')
      const actual=identity.rows[0]
      if(!actual||actual.database!==configuration.database||actual.role!==FIXTURE_ROLE||actual.session_role!==FIXTURE_ROLE||actual.encrypted!==true)throw rejected()
      if(configuration.scoped){
        // PostgreSQL may hide pg_stat_ssl after SET ROLE. Verify TLS first,
        // then prove the exact effective role and fixture-only RLS separately.
        await db.query('SET LOCAL ROLE '+FIXTURE_GROUP)
        const role=await db.query<{role:string;session_role:string;rls:boolean;membership:boolean}>("SELECT current_user AS role,session_user AS session_role,row_security_active('flow_fixture.fixture_case') AS rls,pg_has_role(session_user,$1,'MEMBER') AS membership",[FIXTURE_GROUP])
        if(role.rows[0]?.role!==FIXTURE_GROUP||role.rows[0].session_role!==FIXTURE_ROLE||role.rows[0].rls!==true||role.rows[0].membership!==true)throw rejected()
      }
      const result=await operation(db);await db.query('COMMIT');return result
    }catch(error){try{await db.query('ROLLBACK')}catch{};throw error instanceof FixtureError?error:rejected()}finally{db.release()}
  }
  async function operateRow<T>(db:PoolClient,raw:DatabaseRow|undefined,operation:(row:FixtureRow)=>{row:FixtureRow;result:T}){
    if(!raw)throw rejected()
    const previous=fromRow(raw),next=operation(previous);assertUpdate(previous,next.row)
    if(next.row!==previous){
      const changed=await db.query('UPDATE '+TABLE+' SET status=$1,secure_hash=$2,sealed=$3 WHERE case_ref=$4 AND status=$5 AND sealed=$6',[next.row.status,next.row.secureHash,next.row.sealed,previous.scope.caseRef,previous.status,previous.sealed])
      if(changed.rowCount!==1)throw rejected()
    }
    return next.result
  }
  return {
    provision:(scope,create,operation)=>txn(async db=>{
      // A case and its unique request ref are provisioned under one lock.
      // Without this, concurrent exact retries can collide on request_ref
      // before PostgreSQL resolves ON CONFLICT(case_ref).
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended('finser-flow-fixture:'||$1,0))",[scope.caseRef])
      const candidate=create()
      await db.query('INSERT INTO '+TABLE+' (case_ref,request_ref,recipient_ref,expires_at,status,flow_hash,secure_hash,sealed) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (case_ref) DO NOTHING',[scope.caseRef,scope.requestRef,scope.recipientRef,candidate.expiresAt,candidate.status,candidate.flowHash,candidate.secureHash,candidate.sealed])
      const result=await db.query<DatabaseRow>('SELECT * FROM '+TABLE+' WHERE case_ref=$1 FOR UPDATE',[scope.caseRef])
      return operateRow(db,result.rows[0],row=>{assertScope(row,scope);return operation(row)})
    }),
    withScope:(scope,operation)=>txn(async db=>{
      const result=await db.query<DatabaseRow>('SELECT * FROM '+TABLE+' WHERE case_ref=$1 FOR UPDATE',[scope.caseRef])
      return operateRow(db,result.rows[0],row=>{assertScope(row,scope);return operation(row)})
    }),
    withToken:(stage,hash,operation)=>txn(async db=>{
      const column=stage==='flow'?'flow_hash':'secure_hash'
      const result=await db.query<DatabaseRow>('SELECT * FROM '+TABLE+' WHERE '+column+'=$1 FOR UPDATE',[hash])
      if(!result.rows[0])throw new FixtureError('not-found')
      return operateRow(db,result.rows[0],operation)
    }),
  }
}
