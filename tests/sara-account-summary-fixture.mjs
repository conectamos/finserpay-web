import assert from 'node:assert/strict'

export async function testAccountSummary({db,jiti,owner,row,bundle,currentQuote,current}){
  const {collectionsAccountSummary}=await jiti.import('../lib/integraciones/movil-ai/collections-live/account-summary.ts')
  const fields=item=>collectionsAccountSummary([item],'primary').replace(/\u00a0/g,' ')
  const full=fields(current)
  for(const fact of ['Te quedan 2 cuotas','200.000','Estás al día.',current.fechaVencimiento,'100.000 el 2026-12-17','160.000','Mis últimos 3 recibos'])assert.ok(full.includes(fact),fact)
  assert.equal(current.cuotasVencidas,0)
  assert.equal(current.valorCuotaPendiente,100000)
  assert.deepEqual(current.ultimoAbono,{fecha:'2026-12-17',valor:100000}) // the later voided payment is absent
  assert.doesNotMatch(collectionsAccountSummary([current],'additional'),/recibos|comprobantes|cédula/i)
  await db.query('SAVEPOINT summary_delivery')
  try{
    const args=[owner.scopeRef,owner.ownerRevision,owner.proofDigest,row(10)]
    const {version}=await bundle()
    const digest=(await db.query('SELECT movil_collections_identity.source_digest($1,$2,$3,$4) AS digest',args)).rows[0].digest
    const text=collectionsAccountSummary([current],'primary')
    const reservation=(await db.query('SELECT * FROM movil_collections_live.reserve($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
      [...args,version,'CLAIM-LAB-SUMMARY','d'.repeat(64),'balance',text,digest,null])).rows[0]
    assert.equal(reservation?.result,'reserved')
    assert.equal((await db.query('SELECT text FROM public."AttentionMetaOutbox" WHERE id=$1',[reservation.outbox_id])).rows[0].text,text)
    assert.equal((await db.query('SELECT movil_collections_live.start_send($1,$2,$3,$4,$5) AS ok',
      [...args.slice(0,3),reservation.outbox_id,reservation.lease_token])).rows[0].ok,true)
  }finally{await db.query('ROLLBACK TO summary_delivery')}
  await db.query('SAVEPOINT summary_variants')
  try{
    await db.exec(`UPDATE public."Credito" SET "fechaPrimerPago"=current_date-365;
      INSERT INTO public."CreditoAbono" VALUES (19,1,17000,'2026-12-18','ACTIVO',NULL,true,now()),(20,1,23000,'2026-12-18','ACTIVO',NULL,true,now())`)
    const late=await currentQuote()
    assert.equal(late.cuotasVencidas,2)
    assert.equal(late.saldoVencido,160000)
    assert.equal(late.valorCuotaPendiente,60000)
    assert.match(fields(late),/2 cuotas vencidas por \$ ?160\.000/)
    assert.match(fields(late),/último abono registrado fue de \$ ?23\.000 el 2026-12-18/)
    assert.match(fields(late),/liquidación anticipada no está disponible/)
    await db.exec(`UPDATE public."CreditoAbono" SET "anuladoAt"=now()`)
    const empty=await currentQuote()
    assert.equal(empty.ultimoAbono,null)
    assert.match(fields(empty),/Todavía no figuran abonos registrados/)
    await db.exec(`UPDATE public."Credito" SET "pazYSalvoEmitidoAt"=now()`)
    assert.match(fields(await currentQuote()),/está pagado.*saldo pendiente es \$ ?0/)
  }finally{await db.query('ROLLBACK TO summary_variants')}
}
