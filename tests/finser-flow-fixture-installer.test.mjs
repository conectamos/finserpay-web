import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {PGlite} from '@electric-sql/pglite'
import {inspectFixtureCluster,inspectScopedFixture,installScopedFixture,verifyFixtureSchema,verifyScopedFixturePrivileges} from '../scripts/movil-ai-mfin/install-flow-fixture.mjs'

const fixtureScope={caseRef:'LAB-WF-ABCDEF012345',requestRef:'LAB-FLOW-REQ-'+'1'.repeat(32),recipientRef:'LAB-RECIPIENT-'+'2'.repeat(32)}
const rawSql=readFileSync(new URL('../sql/finser-flow-fixture-scoped.sql',import.meta.url),'utf8')
test('scoped schema refuses inherited PUBLIC app grants and rolls back all new roles/schema, then installs exact FORCE RLS in disposable PostgreSQL',async t=>{
  const db=new PGlite();t.after(()=>db.close())
  const query=(sql,args)=>db.query(sql,args)
  // PGlite allows multi-statements through exec; installer uses a pg.Client
  // compatible query surface, so use exec for the exact DDL batches only.
  const client={query:async(sql,args)=>args||!sql.includes(';\n')?query(sql,args):{rows:await db.exec(sql)}}
  const {rows:[state]}=await db.query('SELECT current_database() AS database')
  const release={database:state.database,scope:fixtureScope,target:new URL('postgres://finser_flow_fixture_runtime:'+randomBytes(32).toString('base64url')+'@localhost/'+state.database),commit:'a'.repeat(40)}
  const sql=rawSql.replaceAll('__DATABASE__',release.database).replaceAll('__CASE__',fixtureScope.caseRef).replaceAll('__REQUEST__',fixtureScope.requestRef).replaceAll('__RECIPIENT__',fixtureScope.recipientRef)
  const manifest=createHash('sha256').update(sql).digest('hex')
  await db.exec('CREATE TABLE public.synthetic_unrelated(id integer); GRANT SELECT ON public.synthetic_unrelated TO PUBLIC')
  assert.deepEqual(await inspectScopedFixture(client,release),{existing:false})
  await assert.rejects(installScopedFixture(client,release,sql,manifest),/scoped-outside-access/)
  assert.deepEqual(await inspectScopedFixture(client,release),{existing:false})
  await db.exec('REVOKE SELECT ON public.synthetic_unrelated FROM PUBLIC; REVOKE CREATE ON SCHEMA public FROM PUBLIC')
  await installScopedFixture(client,release,sql,manifest)
  assert.deepEqual(await inspectScopedFixture(client,release),{existing:true})
  await verifyScopedFixturePrivileges(client,release)
  assert.equal(await verifyFixtureSchema(client,manifest,'finser_flow_fixture_runtime_group'),0)
  const row=[fixtureScope.caseRef,fixtureScope.requestRef,fixtureScope.recipientRef,new Date(Date.now()+15*60_000).toISOString(),'flow-waiting','1'.repeat(64),'a'.repeat(60)]
  await db.query('SET ROLE finser_flow_fixture_runtime_group')
  await assert.rejects(db.query('SELECT * FROM public.synthetic_unrelated'),/permission denied/)
  await assert.rejects(db.query('INSERT INTO flow_fixture.fixture_case (case_ref,request_ref,recipient_ref,expires_at,status,flow_hash,sealed) VALUES ($1,$2,$3,$4,$5,$6,$7)',['LAB-WF-000000000000',...row.slice(1)]))
  await db.query('INSERT INTO flow_fixture.fixture_case (case_ref,request_ref,recipient_ref,expires_at,status,flow_hash,sealed) VALUES ($1,$2,$3,$4,$5,$6,$7)',row)
  await assert.rejects(db.query('DELETE FROM flow_fixture.fixture_case'),/permission denied/)
  assert.equal((await db.query('SELECT count(*)::int AS count FROM flow_fixture.fixture_case')).rows[0].count,1)
  await db.query('RESET ROLE')
  assert.equal(await verifyFixtureSchema(client,manifest,'finser_flow_fixture_runtime_group'),1)
  await assert.rejects(inspectFixtureCluster(client),/cluster-isolation|partial-installation/)
})
