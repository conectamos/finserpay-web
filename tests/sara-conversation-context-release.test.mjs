import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {applySaraContextualAbonoSchema,applySaraResumeContextSchema,applySaraImageHandoffSchema,verifyVoiceOwnerRetryBoundary} from '../scripts/movil-ai-mfin/install-collections-live.mjs'
import {installSaraDaptaDialogue,grantSaraDaptaDialogueRuntime,saraDaptaDialogueLegacyPresentationBody} from '../scripts/movil-ai-mfin/sara-dapta-dialogue.mjs'

const fixtureUrl=new URL('./atencion-sara-payment-proof-context.test.mjs',import.meta.url).href
const hooks=registerHooks({load(location,options,next){
 const loaded=next(location,options)
 if(location!==fixtureUrl)return loaded
 return {...loaded,source:readFileSync(new URL(location),'utf8').replace("import test from 'node:test'","const test=()=>undefined")+'\nexport {contextFixture,install}\n'}
}})
const {contextFixture,install}=await import(fixtureUrl)
hooks.deregister()

test('Consolidated Sara release upgrades the incumbent authority atomically and is idempotent',{timeout:240000},async()=>{
 const f=await contextFixture()
 try{
  await install(f)
  await f.q('BEGIN')
  await installSaraDaptaDialogue(f.db)
  await grantSaraDaptaDialogueRuntime(f.db)
  const signature='movil_collections_live.sara_dapta_dialogue_presentation(text,text,text,uuid,uuid)'
  const [presentation]=await f.q('SELECT prosrc AS body,pg_get_functiondef(oid) AS ddl FROM pg_proc WHERE oid=to_regprocedure($1)',[signature])
  assert.equal(presentation.ddl.split(presentation.body).length,2)
  await f.q(presentation.ddl.replace(presentation.body,()=>saraDaptaDialogueLegacyPresentationBody))
  await f.q('COMMIT')
  const capabilities=()=>f.q(`SELECT role,p.oid::regprocedure::text AS signature FROM pg_proc p
    JOIN pg_namespace n ON n.oid=p.pronamespace CROSS JOIN unnest(ARRAY['movil_collections_live_worker','movil_collections_identity_reader','movil_collections_control_writer']) role
    WHERE n.nspname LIKE 'movil_%' AND has_schema_privilege(role,n.oid,'USAGE') AND has_function_privilege(role,p.oid,'EXECUTE') ORDER BY 1,2`)
  const original=await capabilities(),counts=await f.protectedCounts()
  await f.q('BEGIN')
  try{
   await applySaraContextualAbonoSchema(f.db)
   await applySaraContextualAbonoSchema(f.db)
   await applySaraResumeContextSchema(f.db)
   await applySaraResumeContextSchema(f.db)
   await applySaraImageHandoffSchema(f.db)
   await applySaraImageHandoffSchema(f.db)
   await f.q('COMMIT')
  }catch(error){await f.q('ROLLBACK');throw error}
  await verifyVoiceOwnerRetryBoundary(f.db)
  assert.deepEqual(await capabilities(),original)
  assert.deepEqual(await f.protectedCounts(),counts)
 }finally{await f.db.close()}
})
