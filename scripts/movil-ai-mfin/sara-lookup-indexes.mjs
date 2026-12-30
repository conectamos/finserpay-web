// Additional search keys only. The existing protected functions still
// validate the complete document type, recipient, issuer and active session.
// Built-ins keep unrelated credit writers independent of private ACLs.
const indexes=[
  ['sara_credit_document_digits_v1',`pg_catalog.regexp_replace("clienteDocumento",'[^0-9]','','g')`],
  ['sara_credit_phone_local_v1',`pg_catalog.right(pg_catalog.regexp_replace("clienteTelefono",'[^0-9]','','g'),10)`],
]
const canonical=value=>value.replaceAll('pg_catalog.','').replaceAll('"right"','right')
  .replaceAll('::text','').replaceAll('("clienteDocumento")','"clienteDocumento"')
  .replaceAll('("clienteTelefono")','"clienteTelefono"').replace(/, +/g,',')
async function inspect(db,name,expr){
  const {rows}=await db.query(`SELECT pg_catalog.pg_get_indexdef(ix.indexrelid,1,true) AS expression,
    ix.indrelid='public."Credito"'::regclass AND ix.indisvalid AND ix.indisready AND ix.indislive
      AND ix.indnkeyatts=1 AND ix.indnatts=1 AND NOT ix.indisunique AND ix.indpred IS NULL
      AND ix.indexprs IS NOT NULL AND am.amname='btree' AND i.relkind='i' AS ready
    FROM pg_catalog.pg_class i LEFT JOIN pg_catalog.pg_index ix ON ix.indexrelid=i.oid
    LEFT JOIN pg_catalog.pg_am am ON am.oid=i.relam WHERE i.oid=pg_catalog.to_regclass($1)`,['public.'+name])
  if(!rows.length)return false
  if(rows.length!==1||rows[0].ready!==true||canonical(rows[0].expression)!==canonical(expr))
    throw Error('Unexpected or incomplete Sara credit search index')
  return true
}
export async function verifySaraLookupIndexes(db){
  for(const [name,expr] of indexes)if(!await inspect(db,name,expr))throw Error('Missing Sara credit search index')
}
// Call only on an authenticated dedicated release connection in autocommit,
// before taking the short routing lock. Never drop or rebuild an existing index.
export async function ensureSaraLookupIndexes(db){
  let added=0
  for(const [name,expr] of indexes)await inspect(db,name,expr)
  for(const [name,expr] of indexes){
    if(await inspect(db,name,expr))continue
    await db.query(`CREATE INDEX CONCURRENTLY ${name} ON public."Credito" USING btree ((${expr}))`)
    added++
  }
  await verifySaraLookupIndexes(db)
  if(added)await db.query('ANALYZE public."Credito"')
  return added
}
