import {CaptureError,type CaptureStore,type CaptureTransaction,type CaptureCase,type ConsentEvent,type SealedIdentity,type Callback} from './capture-service'

type Row=Record<string,unknown>
export interface SqlClient {query<T extends Row=Row>(sql:string,parameters?:readonly unknown[]):Promise<{rows:T[];rowCount:number|null}>;release():void}
export interface SqlPool {connect():Promise<SqlClient>}
const fail=()=>new CaptureError('UNAVAILABLE')
const json=(value:unknown)=>JSON.stringify(value)

/** Candidate adapter. Supply a dedicated non-owner FINSER application pool only after integration authorization. */
export function createPostgresCaptureStore(pool:SqlPool):CaptureStore {
  async function transact<T>(work:(client:SqlClient)=>Promise<T>):Promise<T>{
    const client=await pool.connect()
    try{await client.query('BEGIN');const result=await work(client);await client.query('COMMIT');return result}
    catch(error){await client.query('ROLLBACK').catch(()=>{});throw error instanceof CaptureError?error:fail()}
    finally{client.release()}
  }
  async function scope(client:SqlClient,allyId:number){
    if(!Number.isSafeInteger(allyId)||allyId<1)throw fail()
    const [row]=(await client.query<{capture:boolean;consent:boolean;vault:boolean;outbox:boolean}>(`SELECT row_security_active('finser_movil_capture.capture_case') AS capture,row_security_active('finser_movil_capture.consent_event') AS consent,row_security_active('finser_movil_capture.identity_vault') AS vault,row_security_active('finser_movil_capture.callback_outbox') AS outbox`)).rows
    if(row?.capture!==true||row.consent!==true||row.vault!==true||row.outbox!==true)throw fail()
    await client.query("SELECT set_config('finser_movil_capture.ally_id',$1,true)",[String(allyId)])
  }
  function transaction(client:SqlClient,allyId:number):CaptureTransaction{
    const selectCase=async(sql:string,value:string):Promise<CaptureCase|null>=>{const {rows}=await client.query<{data:CaptureCase}>(sql,[value,allyId]);return rows[0]?.data??null}
    return {
      lockCaseRef:async caseRef=>{await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))',[caseRef])},
      getCase:async caseRef=>selectCase('SELECT data FROM finser_movil_capture.capture_case WHERE case_ref=$1 AND ally_id=$2 FOR UPDATE',caseRef),
      getCaseByTokenHash:async tokenHash=>selectCase('SELECT data FROM finser_movil_capture.capture_case WHERE token_hash=$1 AND ally_id=$2 FOR UPDATE',tokenHash),
      getConsentEvent:async eventRef=>{const {rows}=await client.query<{data:ConsentEvent}>('SELECT data FROM finser_movil_capture.consent_event WHERE event_ref=$1 AND ally_id=$2',[eventRef,allyId]);return rows[0]?.data??null},
      insertConsentEvent:async event=>{await client.query('INSERT INTO finser_movil_capture.consent_event(event_ref,case_ref,ally_id,data) VALUES($1,$2,$3,$4::jsonb)',[event.eventRef,event.caseRef,allyId,json(event)])},
      insertCase:async record=>{if(record.grant.scope.allyId!==allyId)throw fail();await client.query('INSERT INTO finser_movil_capture.capture_case(case_ref,ally_id,token_hash,expires_at,state,data) VALUES($1,$2,$3,$4::timestamptz,$5,$6::jsonb)',[record.caseRef,allyId,record.tokenHash,record.expiresAt,record.state,json(record)])},
      updateCase:async record=>{if(record.grant.scope.allyId!==allyId)throw fail();const changed=await client.query('UPDATE finser_movil_capture.capture_case SET token_hash=$3,expires_at=$4::timestamptz,state=$5,data=$6::jsonb WHERE case_ref=$1 AND ally_id=$2',[record.caseRef,allyId,record.tokenHash,record.expiresAt,record.state,json(record)]);if(changed.rowCount!==1)throw fail()},
      insertVault:async(caseRef,envelope:SealedIdentity)=>{await client.query('INSERT INTO finser_movil_capture.identity_vault(case_ref,ally_id,expires_at,envelope) VALUES($1,$2,$3::timestamptz,$4::jsonb)',[caseRef,allyId,envelope.expiresAt,json(envelope)])},
      deleteVault:async caseRef=>{await client.query('DELETE FROM finser_movil_capture.identity_vault WHERE case_ref=$1 AND ally_id=$2',[caseRef,allyId])},
      getCallback:async eventRef=>{const {rows}=await client.query<{ordinal:number;kind:Callback['kind'];payload:Callback['payload']}>('SELECT ordinal,kind,payload FROM finser_movil_capture.callback_outbox WHERE event_ref=$1 AND ally_id=$2',[eventRef,allyId]);return rows[0]??null},
      appendCallback:async callback=>{await client.query('INSERT INTO finser_movil_capture.callback_outbox(event_ref,case_ref,ally_id,ordinal,kind,payload) VALUES($1,$2,$3,$4,$5,$6::jsonb)',[callback.payload.eventRef,callback.payload.caseRef,allyId,callback.ordinal,callback.kind,json(callback.payload)])},
    }
  }
  return {
    withAlly:async(allyId,operation)=>transact(async client=>{await scope(client,allyId);return operation(transaction(client,allyId))}),
    withToken:async(hash,operation)=>transact(async client=>{
      const {rows}=await client.query<{ally_id:string|number|null}>('SELECT finser_movil_capture.scope_for_token($1) AS ally_id',[hash]);const value=rows[0]?.ally_id
      if(value===null||value===undefined)return null
      const allyId=Number(value);await scope(client,allyId);return operation(transaction(client,allyId))
    }),
  }
}
