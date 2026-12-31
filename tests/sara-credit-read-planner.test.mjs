import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {readFileSync} from 'node:fs'
import {upgradeSaraCreditReadPlanner,verifySaraCreditReadPlanner} from '../scripts/movil-ai-mfin/sara-credit-read-planner.mjs'

const fixtureUrl=new URL('./atencion-sara-payment-proof-context.test.mjs',import.meta.url).href
const hooks=registerHooks({load(location,options,next){
  const loaded=next(location,options)
  if(location!==fixtureUrl)return loaded
  return {...loaded,source:readFileSync(new URL(location),'utf8').replace("import test from 'node:test'","const test=()=>undefined")+'\nexport {contextFixture,install}\n'}
}})
const {contextFixture,install}=await import(fixtureUrl)
hooks.deregister()
const signatures=['birth_inbound','birth_document_context','birth_active_context','birth_next'].map(name=>'movil_collections_identity.'+name+'(text,text,text,uuid)')

test('verified credit read planner estimates retain identical authorization, holder projection and digest',{timeout:180000},async()=>{
  const f=await contextFixture()
  try{
    await install(f)
    const helpers=()=>f.q(`SELECT p.oid::regprocedure::text AS signature,to_jsonb(p)-'prorows'-'xmin' AS authority,p.prorows AS estimate
      FROM pg_proc p WHERE p.oid=ANY(ARRAY(SELECT to_regprocedure(s) FROM unnest($1::text[]) s)) ORDER BY p.oid::regprocedure::text`,[signatures])
    const before=await helpers()
    assert.equal(before.length,4)
    assert.ok(before.every(row=>row.estimate===1000))
    await f.worker('SELECT * FROM movil_collections_live.resident_admit($1)',['MCOL-S-'+'1'.repeat(32)])
    const primary=await f.chat(),doc='9900000001',due=new Date(Date.now()+14*86400000).toISOString().slice(0,10)
    await f.q(`INSERT INTO public."Credito"(id,folio,estado,"montoCredito","valorCuota","plazoMeses","frecuenciaPago","fechaPrimerPago","fechaProximoPago","clienteTelefono","clienteDocumento","clienteTipoDocumento","clienteFechaNacimiento","saldoBaseFinanciado","valorInteres","valorFianza")
      VALUES(991,'LAB-PLAN-ESTIMATE','ACTIVO',300000,100000,3,'QUINCENAL',$1,$1,$2,$3,'CC','1980-01-01',240000,45000,15000)`,[due,primary.contact.slice(2),doc])
    const first=await primary.input('Mi crédito')
    const prompt=await f.candidate(first)
    assert.equal(prompt.action_kind,'request-document')
    await f.send(first,prompt.action_kind,prompt.reply_text)
    const inbound=await primary.input(doc)
    const initial=await f.bundle(inbound)
    assert.deepEqual(initial.credits.map(credit=>credit.id),[991])
    assert.match(initial.nativeDigest,/^[a-f0-9]{64}$/)
    const unauthorized=()=>f.q(`SELECT movil_collections_identity.read_bundle($1,$2,$3,$4::uuid) AS bundle,
      movil_collections_identity.source_digest($1,$2,$3,$4::uuid) AS digest`,['MCOL-S-'+'1'.repeat(32),'OWNER-REV-0001','f'.repeat(64),inbound])
    const baselineDenied=await unauthorized()
    assert.deepEqual(baselineDenied,[{bundle:null,digest:null}])
    const counts=await f.protectedCounts()
    await f.q('BEGIN')
    try{
      await upgradeSaraCreditReadPlanner(f.db)
      await upgradeSaraCreditReadPlanner(f.db)
      await f.q('COMMIT')
    }catch(error){await f.q('ROLLBACK');throw error}
    await verifySaraCreditReadPlanner(f.db)
    assert.deepEqual(await helpers(),before.map(row=>({...row,estimate:1})))
    assert.deepEqual(await f.bundle(inbound),initial)
    assert.deepEqual(await unauthorized(),baselineDenied)
    assert.deepEqual(await f.protectedCounts(),counts)
    // Fresh financial changes remain observable through the exact existing
    // digest that reservation and start_send independently recompute.
    await f.q('UPDATE public."Credito" SET "valorCuota"=105000 WHERE id=$1',[991])
    assert.notEqual((await f.bundle(inbound)).nativeDigest,initial.nativeDigest)
  }finally{await f.db.close()}
})
