import assert from 'node:assert/strict'
const owner={scopeRef:'MCOL-S-'+'1'.repeat(32),ownerRevision:'OWNER-REV-0001',proofDigest:'a'.repeat(64)}
const inbound='00000000-0000-4000-8000-000000000112',outbox='00000000-0000-4000-8000-000000000113'
const sourceDigest='b'.repeat(64),now=new Date('2026-12-28T01:00:00.000Z')

function fixture({intent='receipt',certificate=false,paid=100000,currentVerified=true,multiple=false}={}){
  const settled=certificate?'2026-12-27T18:00:00.000Z':null
  const credit={id:1,folio:'LAB-CREDITO-001',estado:certificate?'PAZ_Y_SALVO':'ENTREGADO',clienteNombre:'Cliente Ficticio Documento',clienteDocumento:'1000000001',clienteTipoDocumento:'CC',clienteTelefono:'3000000001',
    montoCredito:300000,valorCuota:100000,plazoMeses:3,frecuenciaPago:'QUINCENAL',fechaPrimerPago:new Date('2026-11-17T00:00:00Z'),fechaProximoPago:null,pazYSalvoEmitidoAt:settled?new Date(settled):null,planCapitalVigente:null,
    cuotaInicial:100000,deliverableLabel:'Equipo ficticio',deviceUid:'LAB-DEVICE',referenciaEquipo:'LAB PHONE',imei:'350000000000031',sedeNombre:'Sede de laboratorio'}
  const active=[{id:7,creditoId:1,valor:paid,fechaAbono:new Date('2026-12-26T12:00:00.000Z'),createdAt:new Date('2026-12-26T12:00:01.000Z'),metodoPago:'EFECTIVO',observacion:null,fechaEfectivaPagoVerificada:currentVerified}]
  const subject={id:credit.id,folio:credit.folio,estado:credit.estado,montoCredito:credit.montoCredito,valorCuota:credit.valorCuota,plazoMeses:credit.plazoMeses,frecuenciaPago:credit.frecuenciaPago,
    fechaPrimerPago:credit.fechaPrimerPago.toISOString(),fechaProximoPago:null,pazYSalvoEmitidoAt:settled,planCapitalVigente:null,abonos:active.map(row=>({id:row.id,valor:row.valor,fechaAbono:row.fechaAbono.toISOString().slice(0,-1)}))}
  const bundle={conversationId:'00000000-0000-4000-8000-000000000111',inboundId:inbound,version:2,receivedAt:'2026-12-28T00:59:00.000Z',proofRef:'OWNER-PROOF-0001',ownerObservedAt:'2026-12-28T00:59:45.000Z',validUntil:'2026-12-28T01:01:00.000Z',intent,credits:multiple?[subject,{...subject,id:2,folio:'LAB-CREDITO-002'}]:[subject]}
  const state={bundle,sourceDigest,credit,active,reads:[],rawReads:0,transactions:0,permission:{role:'app_fixture',login:'app_fixture',read_only:true,encrypted:true,login_role:true,schema_usage:true,scoped_functions:true,required_reads:true,optional_reads:true}}
  const database={async readOnly(operation){
    state.transactions++
    return operation({async $queryRawUnsafe(sql,...values){
      state.reads.push({sql,values})
      if(sql.includes('WITH procedures AS'))return [state.permission]
      if(sql.includes('movil_collections_identity.read_bundle')){
        assert.deepEqual(values.slice(0,4),[owner.scopeRef,owner.ownerRevision,owner.proofDigest,inbound])
        return [{bundle:state.bundle,source_digest:state.sourceDigest}]
      }
      if(sql.includes('FROM public."Credito" c')){state.rawReads++;assert.deepEqual(values,[state.credit.id,state.credit.folio,state.credit.estado,state.bundle.intent==='paz-y-salvo']);return [state.credit]}
      if(sql.includes('FROM public."CreditoAbono"')){state.rawReads++;assert.deepEqual(values,[state.credit.id]);return state.active}
      if(sql.includes('to_regclass'))return [{ready:false,name:null}]
      throw Error('Unexpected query in synthetic read-only fixture.')
    }})
  }}
  return {state,database}
}
function recentPayments(count){
  const data=fixture(),sample=data.state.active[0]
  data.state.bundle.receiptLimit=3
  data.state.active=Array.from({length:count},(_,index)=>({...sample,id:7+index,valor:(index+1)*10000}))
  data.state.bundle.credits[0].abonos=data.state.active.map(p=>({id:p.id,valor:p.valor,fechaAbono:p.fechaAbono.toISOString()}))
  return data
}

export {owner,inbound,outbox,sourceDigest,now,fixture,recentPayments}
