import assert from 'node:assert/strict'
import {installRecovery,installSaraRelease,installSaraQueries,installSaraFriendlyQueries} from '../scripts/movil-ai-mfin/install-collections-live.mjs'
import {installAdditionalWhatsapp} from '../scripts/movil-ai-mfin/sara-additional-whatsapp.mjs'
import {installSaraResumeAI} from '../scripts/movil-ai-mfin/sara-resume-ai.mjs'
import {installSaraPublicInfo} from '../scripts/movil-ai-mfin/sara-public-info.mjs'
import {installSaraDeviceState} from '../scripts/movil-ai-mfin/sara-device-state.mjs'
import {installSaraNaturalLanguage} from '../scripts/movil-ai-mfin/sara-natural-language.mjs'
import {installSaraQuestionTopics} from '../scripts/movil-ai-mfin/sara-question-topics.mjs'
import {installSaraDailyLearning} from '../scripts/movil-ai-mfin/sara-daily-learning.mjs'

// Run inside the native PostgreSQL installer's disposable, synthetic TLS database.
export async function testLearningContention(db,openWorker,scope) {
  await db.query(`CREATE TABLE public."Rol"(id serial PRIMARY KEY,nombre text);
    CREATE TABLE public."Usuario"(id serial PRIMARY KEY,nombre text,activo boolean,"rolId" int,"sedeId" int);
    CREATE TABLE public."Sede"(id int,"aliadoId" int,activa boolean);
    ALTER TABLE public."Aliado" ADD COLUMN activo boolean,ADD COLUMN codigo text;
    ALTER TABLE public."AttentionAudit" ADD COLUMN id bigserial,ADD COLUMN metadata jsonb,ADD COLUMN "userId" int,
      ADD COLUMN "sellerId" int,ADD COLUMN "actorKind" text;
    CREATE TABLE public."PaymentAppliedReceipt"(source text NOT NULL CHECK(source IN ('MANUAL','CAPITAL','WOMPI','EFECTY')));
    ALTER TABLE public."Credito" ADD COLUMN "saldoBaseFinanciado" double precision, ADD COLUMN "valorInteres" double precision,
      ADD COLUMN "valorFianza" double precision,ADD COLUMN "bloqueoRobo" boolean,ADD COLUMN "bloqueoMora" boolean;
    ALTER TABLE public."AttentionMessage" ADD COLUMN "replyToWamid" text`)
  for(const install of [installRecovery,installSaraRelease,installSaraQueries,installAdditionalWhatsapp,installSaraFriendlyQueries,
    installSaraResumeAI,installSaraPublicInfo,installSaraDeviceState,installSaraNaturalLanguage,installSaraQuestionTopics,installSaraDailyLearning]) await install(db)
  await db.query(`UPDATE movil_collections_live.control SET mode='live',owner_revision='TEST-LEARNING-NATIVE',proof_digest=repeat('a',64),
    proof_ref='TEST-LEARNING-PROOF',paused_at=clock_timestamp()-interval '2 days',changed_at=clock_timestamp()-interval '1 minute' WHERE scope_ref=$1`,[scope.scopeRef])
  assert.equal((await db.query('SELECT * FROM movil_collections_live.resident_admit($1)',[scope.scopeRef])).rowCount,1)
  await db.query('COMMIT')
  const a=await openWorker()
  let b
  try {
    b=await openWorker()
    for(const connection of [a,b]) {
      await connection.query("SET finser.sara_learning_mode='refresh-v1'")
      await connection.query("SET statement_timeout='2000ms'")
    }
    const run=c=>c.query('SELECT * FROM movil_collections_live.resident_admit($1)',[scope.scopeRef])
    const e=(await db.query("SELECT (statement_timestamp() AT TIME ZONE 'America/Bogota')::time >= '00:30'::time AS mature")).rows[0]
    if(!e.mature) {
      assert.equal((await run(a)).rowCount,0)
      const [f]=(await db.query("SELECT pg_get_functiondef('movil_collections_live.refresh_sara_learning(text,text,text)'::regprocedure) AS ddl")).rows
      await db.query(f.ddl.replace("statement_timestamp()<cutoff+interval '30 minutes'","false"))
    }
    await a.query('BEGIN')
    assert.equal((await run(a)).rowCount,1)
    assert.equal((await run(b)).rowCount,0)
    assert.equal((await db.query('SELECT count(*)::int n FROM movil_collections_learning.daily_snapshot')).rows[0].n,0)
    // The normal heartbeat remains available while the learning transaction is open.
    await b.query("RESET finser.sara_learning_mode")
    assert.equal((await run(b)).rowCount,1)
    await b.query("SET finser.sara_learning_mode='refresh-v1'")
    await a.query('ROLLBACK')
    assert.equal((await run(b)).rowCount,1)
    assert.equal((await run(a)).rowCount,1)
    assert.equal((await db.query('SELECT count(*)::int n FROM movil_collections_learning.daily_snapshot')).rows[0].n,5)
    await assert.rejects(a.query('SELECT * FROM movil_collections_learning.daily_snapshot'),{code:'42501'})
    await db.query('BEGIN')
    try {
      await (await import('./sofia-commercial-routing-fixture.mjs')).testSofiaRouting(db,{scopeRef:scope.scopeRef,ownerRevision:'TEST-LEARNING-NATIVE',proofDigest:'a'.repeat(64)})
    } finally { await db.query('ROLLBACK') }
    await (await import('./sara-economic-native-fixture.mjs')).testEconomicModelContention(db,a,b,scope)
  } finally {
    await a.end()
    if(b)await b.end()
  }
}
