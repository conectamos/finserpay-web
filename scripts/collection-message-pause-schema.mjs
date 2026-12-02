export const collectionMessagePauseSchemaStatements = [
  `CREATE TABLE IF NOT EXISTS "CollectionMessagePause" (
    id UUID PRIMARY KEY,document VARCHAR(15) NOT NULL UNIQUE CHECK(document ~ '^[0-9]{5,15}$' AND document !~ '^0+$'),
    reason TEXT NOT NULL CHECK(char_length(btrim(reason)) BETWEEN 1 AND 500),active BOOLEAN NOT NULL DEFAULT TRUE,
    version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
    "createdByUserId" INTEGER NOT NULL REFERENCES "Usuario"(id) ON DELETE RESTRICT,"createdByName" TEXT NOT NULL,
    "updatedByUserId" INTEGER NOT NULL REFERENCES "Usuario"(id) ON DELETE RESTRICT,"updatedByName" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,"updatedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE INDEX IF NOT EXISTS "CollectionMessagePause_active_created" ON "CollectionMessagePause"(active,"createdAt" DESC,id)`,
  `CREATE TABLE IF NOT EXISTS "CollectionMessagePauseEvent" (
    id UUID PRIMARY KEY,"pauseId" UUID NOT NULL REFERENCES "CollectionMessagePause"(id) ON DELETE RESTRICT,
    action TEXT NOT NULL CHECK(action IN ('ADDED','REACTIVATED','REMOVED')),
    "actorUserId" INTEGER NOT NULL REFERENCES "Usuario"(id) ON DELETE RESTRICT,"actorName" TEXT NOT NULL,
    reason TEXT NOT NULL CHECK(char_length(btrim(reason)) BETWEEN 1 AND 500),"before" JSONB,"after" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE INDEX IF NOT EXISTS "CollectionMessagePauseEvent_pause_created" ON "CollectionMessagePauseEvent"("pauseId","createdAt",id)`,
  `CREATE OR REPLACE FUNCTION public.collection_message_pause_event_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'CollectionMessagePauseEvent is append-only'; END $$`,
  `CREATE OR REPLACE TRIGGER "CollectionMessagePauseEvent_immutable" BEFORE UPDATE OR DELETE ON "CollectionMessagePauseEvent"
    FOR EACH ROW EXECUTE FUNCTION public.collection_message_pause_event_immutable()`,
  `CREATE OR REPLACE TRIGGER "CollectionMessagePauseEvent_no_truncate" BEFORE TRUNCATE ON "CollectionMessagePauseEvent"
    FOR EACH STATEMENT EXECUTE FUNCTION public.collection_message_pause_event_immutable()`,
  `SELECT id,document,reason,active,version,"createdByUserId","createdByName","updatedByUserId","updatedByName","createdAt","updatedAt" FROM "CollectionMessagePause" LIMIT 0`,
  `SELECT id,"pauseId",action,"actorUserId","actorName",reason,"before","after","createdAt" FROM "CollectionMessagePauseEvent" LIMIT 0`,
];

export async function installCollectionMessagePauseSchema(client) {
  await client.query("BEGIN");
  try {
    await client.query("SET LOCAL lock_timeout='10s'");
    await client.query("SET LOCAL statement_timeout='120s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('finserpay-collection-message-pause-schema'))");
    for(const sql of collectionMessagePauseSchemaStatements)await client.query(sql);
    await client.query("COMMIT");
  }catch(error){await client.query("ROLLBACK");throw error;}
}
