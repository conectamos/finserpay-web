// Extend the existing verified-holder read in place so reservation and
// start_send bind the same financial inputs through the existing source_digest.
export async function installSaraPayoffRead(db) {
  const result = await db.query(`SELECT pg_get_functiondef(
    'movil_collections_identity.read_bundle(text,text,text,uuid,uuid)'::regprocedure
  ) AS ddl`);
  const ddl = result.rows[0].ddl.replaceAll('\r\n', '\n');
  const selectFields = 'SELECT c.id,c.folio,c.estado,c."montoCredito",c."valorCuota"';
  const projectedFields = selectFields + ',c."saldoBaseFinanciado",c."valorInteres",c."valorFianza"';
  const aggregate = "jsonb_agg(jsonb_build_object('id',c.id,'folio',c.folio";
  const terms = `CASE WHEN t.intent='balance' THEN jsonb_build_object('payoffTerms',
       jsonb_build_object('saldoBaseFinanciado',c."saldoBaseFinanciado",'valorInteres',c."valorInteres",'valorFianza',c."valorFianza"))
       ELSE '{}'::jsonb END`;
  const withTerms = aggregate.replace('jsonb_agg(', 'jsonb_agg((' + terms + ') || ');
  if (ddl.includes(projectedFields) && ddl.includes(withTerms)) return;
  if (ddl.includes('payoffTerms') || ddl.split(selectFields).length !== 2 || ddl.split(aggregate).length !== 2) {
    throw Error('Unexpected verified-holder payoff projection.');
  }
  await db.query(ddl.replace(selectFields, projectedFields).replace(aggregate, withTerms));
}
