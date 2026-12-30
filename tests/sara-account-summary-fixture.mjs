import assert from 'node:assert/strict'

export async function testAccountSummary({db,jiti,owner,row,bundle,currentQuote,current}){
  const {collectionsAccountSummary}=await jiti.import('../lib/integraciones/movil-ai/collections-live/account-summary.ts')
  const fields=(item,topic='balance')=>collectionsAccountSummary([item],'primary',topic).replace(/\u00a0/g,' ')
  const full=fields(current)
  for(const fact of ['Te quedan 2 cuotas pendientes','200.000','160.000'])assert.ok(full.includes(fact),fact)
  assert.doesNotMatch(full,/LAB-|folio|último pago|portal|vence/i)
  assert.equal(fields(current,'installment-count'),'Te quedan 2 cuotas pendientes.')
  assert.match(fields(current,'payoff'),/Puedes terminar de pagar tu crédito hoy con \$ ?160\.000/)
  assert.doesNotMatch(fields(current,'payoff'),/200\.000|cuotas pendientes/)
  const date=new Intl.DateTimeFormat('es-CO',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(current.fechaVencimiento+'T00:00:00Z'))
  assert.ok(fields(current,'next-payment').includes(date))
  assert.equal(fields(current,'payment-history'),'17/12/2026 · $ 100.000')
  assert.match(fields(current,'payoff'),/Bre-B.*902052909.*FINSER PAY/)
  assert.equal(fields(current,'status'),'Tu crédito está al día.')
  assert.equal(fields(current,'credit-list'),'Tienes 1 crédito registrado, al día.')
  assert.equal(collectionsAccountSummary([current],'additional','credit-list'),'El crédito que puedes consultar está al día.')
  assert.match(fields({...current,capitalLiquidacion:1234567.89},'payoff'),/1\.234\.567,89/)
  assert.equal(current.cuotasVencidas,0)
  assert.equal(current.valorCuotaPendiente,100000)
  assert.deepEqual(current.ultimoAbono,{fecha:'2026-12-17',valor:100000}) // the later voided payment is absent
  assert.doesNotMatch(collectionsAccountSummary([current],'additional','payment-history'),/recibos|comprobantes|cédula/i)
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
    assert.match(fields(late,'status'),/2 cuotas vencidas por \$ ?160\.000/)
    assert.match(fields(late,'next-payment'),/60\.000 venció el \d{1,2} de /)
    assert.equal(fields(late,'payment-history'),'18/12/2026 · $ 23.000\n18/12/2026 · $ 17.000\n17/12/2026 · $ 100.000')
    assert.deepEqual(late.ultimosAbonos.map(entry=>entry.valor),[23000,17000,100000])
    const several=Array.from({length:9},(_,index)=>({...late,folio:'LAB-'+index}))
    const history=collectionsAccountSummary([current,several[0]],'primary','payment-history').replace(/\u00a0/g,' ')
    assert.equal(history,'18/12/2026 · $ 23.000\n18/12/2026 · $ 17.000\n17/12/2026 · $ 100.000\n17/12/2026 · $ 100.000')
    assert.equal(collectionsAccountSummary([current,several[0]],'session','payment-history'),null)
    assert.ok(collectionsAccountSummary(Array.from({length:120},()=>late),'primary','payment-history').endsWith('Más movimientos en https://finserpay.com/clientes'))
    const short=collectionsAccountSummary(several,'primary','credit-list')
    assert.match(short,/9 créditos/);assert.match(short,/LAB-8: en mora/);assert.ok(short.length<2000)
    const many=Array.from({length:100},(_,i)=>({...late,folio:'LAB-'+String(i).padStart(3,'0')+'X'.repeat(65)}))
    const limited=collectionsAccountSummary(many,'primary','credit-list'),shown=(limited.match(/LAB-/g)||[]).length
    assert.ok(shown>5&&limited.length<=2000);assert.ok(limited.includes('Quedan '+(100-shown)+' créditos por mostrar'))
    await db.exec(`INSERT INTO public."CreditoAbono" VALUES (21,1,1000,'2026-12-19','ACTIVO',NULL,true,now())`)
    const fourth=await currentQuote()
    assert.deepEqual(fourth.ultimosAbonos.map(entry=>entry.valor),[1000,23000,17000])
    // A generic projection carries only three recent rows. It must not be
    // presented as the complete history when a fourth payment exists.
    assert.equal(collectionsAccountSummary([fourth],'primary','payment-history'),null)
    assert.match(fields(late,'payoff'),/no está disponible la liquidación anticipada/)
    await db.exec(`UPDATE public."CreditoAbono" SET "anuladoAt"=now()`)
    const empty=await currentQuote()
    assert.equal(empty.ultimoAbono,null)
    assert.match(fields(empty,'payment-history'),/Todavía no figuran pagos registrados/)
    await db.exec(`UPDATE public."Credito" SET "pazYSalvoEmitidoAt"=now()`)
    assert.match(fields(await currentQuote()),/está pagado.*saldo pendiente es de \$ ?0/)
  }finally{await db.query('ROLLBACK TO summary_variants')}
}
