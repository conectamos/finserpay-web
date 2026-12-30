import { PGlite } from "@electric-sql/pglite";

// node:test retains the teardown callback while reporting the file. Keep
// only a releasable reference here, outside the fixture's other closures,
// so a closed database cannot pin its WebAssembly heap for the whole suite.
export function attentionTestDb(t, options) {
  let database = new PGlite(options);
  t.after(async () => {
    try {
      await database.close();
    } finally {
      database = null;
    }
  });
  return database;
}
