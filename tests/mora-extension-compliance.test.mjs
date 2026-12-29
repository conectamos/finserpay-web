import assert from "node:assert/strict";
import test from "node:test";
import { createComplianceFixture } from "./mora-extension-compliance-fixture.mjs";
import { moraExtensionComplianceSchemaStatements } from "../scripts/mora-extension-compliance-schema.mjs";

test("la actualización de columnas de mora no bloquea las lecturas y pagos con el esquema vigente", async t => {
  const { database } = await createComplianceFixture(t);
  const upgrade = moraExtensionComplianceSchemaStatements().find(sql => sql.includes('ADD COLUMN IF NOT EXISTS "paymentDateReview"'));
  await database.transaction(async tx => {
    await tx.exec(upgrade);
    const locks = await tx.query(`SELECT mode FROM pg_locks WHERE pid=pg_backend_pid()
      AND relation IN ('"CreditoAbono"'::regclass,'"CreditMoraExtensionCompliance"'::regclass)
      AND mode IN ('AccessExclusiveLock','ShareLock','ShareRowExclusiveLock')`);
    assert.deepEqual(locks.rows, []);
  });
  await database.exec(`ALTER TABLE "CreditMoraExtensionCompliance" DROP COLUMN "paymentDateReview";
    ALTER TABLE "CreditoAbono" DROP COLUMN "fechaEfectivaPagoVerificada";
    DROP INDEX "CreditMoraExtensionCompliance_customer"; DROP INDEX "CreditMoraExtensionCompliance_due";`);
  await database.exec(upgrade);
  const restored = await database.query(`SELECT table_name, column_default FROM information_schema.columns
    WHERE (table_name, column_name) IN (('CreditoAbono','fechaEfectivaPagoVerificada'),
      ('CreditMoraExtensionCompliance','paymentDateReview')) AND is_nullable='NO' ORDER BY column_name`);
  assert.deepEqual(restored.rows.map(row => row.column_default), ["true", "false"]);
  const indexes = await database.query(`SELECT count(*)::int AS n FROM pg_indexes
    WHERE indexname IN ('CreditMoraExtensionCompliance_customer','CreditMoraExtensionCompliance_due')`);
  assert.equal(indexes.rows[0].n, 2);
});

test("concede dos días calendario completos y restringe treinta días desde incumplimiento", async t => {
  const f = await createComplianceFixture(t), request = await f.createRequest();
  await f.refresh("2030-12-05T04:59:59.999Z");
  assert.equal((await f.compliance(request.id)).state, "PENDING");
  await f.refresh("2030-12-05T05:00:00.000Z");
  const record = await f.compliance(request.id);
  assert.equal(record.toleranceEndsOn, "2030-12-04");
  assert.equal(record.state, "BREACHED");
  assert.equal(record.breachedOn, "2030-12-05");
  assert.equal(record.enabledOn, "2031-01-04");
  await f.refresh("2030-12-10T05:00:00Z");
  assert.equal((await f.compliance(request.id)).enabledOn, "2031-01-04");
  const events = (await f.database.query('SELECT action FROM "MoraExtensionComplianceEvent"')).rows;
  assert.deepEqual(events.map(row => row.action), ["BREACHED"]);
});

test("sumar pagos parciales completos dentro de tolerancia cumple sin penalizar", async t => {
  const f = await createComplianceFixture(t), request = await f.createRequest();
  await f.payment({ valor: 60000, fechaAbono: "2030-12-03T15:00:00" });
  await f.payment({ valor: 46000, fechaAbono: "2030-12-05T04:59:59.999" });
  await f.refresh("2030-12-08T05:00:00Z");
  const record = await f.compliance(request.id);
  assert.equal(record.state, "FULFILLED");
  assert.equal(Number(record.paidTowardPromise), 106000);
  assert.equal(record.notification, null);
});

test("un pago parcial, anulado o de otro crédito no satisface el compromiso", async t => {
  const f = await createComplianceFixture(t), request = await f.createRequest();
  await f.payment({ valor: 105999.99 });
  await f.payment({ valor: 0.01, estado: "ANULADO" });
  await f.payment({ valor: 0.01, anuladoAt: "2030-12-04T23:59:59" });
  await f.payment({ creditoId: 2, valor: 0.01 });
  await f.refresh("2030-12-05T05:00:00Z");
  assert.equal((await f.compliance(request.id)).state, "BREACHED");
  assert.equal(Number((await f.compliance(request.id)).paidTowardPromise), 105999.99);
});

test("el pago efectivo tardío mantiene restricción incluso si paga todo", async t => {
  const f = await createComplianceFixture(t), request = await f.createRequest();
  await f.refresh("2030-12-05T05:00:00Z");
  await f.payment({ fechaAbono: "2030-12-05T05:00:00" });
  await f.refresh("2030-12-06T05:00:00Z");
  const record = await f.compliance(request.id);
  assert.equal(record.state, "BREACHED");
  assert.equal(Number(record.paidTowardPromise), 0);
  assert.equal(record.enabledOn, "2031-01-04");
});

test("conciliación tardía con pago efectivo oportuno corrige incumplimiento y cancela aviso pendiente", async t => {
  const f = await createComplianceFixture(t), request = await f.createRequest();
  await f.refresh("2030-12-05T05:00:00Z");
  assert.equal((await f.compliance(request.id)).notification.status, "PENDING");
  await f.payment({ fechaAbono: "2030-12-05T04:59:59.999" });
  await f.refresh("2030-12-08T05:00:00Z");
  const record = await f.compliance(request.id);
  assert.equal(record.state, "FULFILLED");
  assert.equal(record.notification.status, "CANCELLED");
  assert.equal(record.notification.error, "PAYMENT_EFFECTIVE_WITHIN_DEADLINE");
  assert.ok((await f.database.query('SELECT action FROM "MoraExtensionComplianceEvent" WHERE "requestId"=$1', [request.id])).rows.some(row => row.action === "PAYMENT_RECONCILED"));
});

test("reversar pago vuelve a evaluar y rearma aviso conservando identidad idempotente", async t => {
  const f = await createComplianceFixture(t), request = await f.createRequest();
  await f.refresh("2030-12-05T05:00:00Z");
  await f.database.query(`UPDATE "CreditMoraExtensionCompliance" SET notification=notification||'{"attempts":2,"operationKey":"test-prior-operation"}'::jsonb WHERE "requestId"=$1`, [request.id]);
  const payment = await f.payment();
  await f.refresh("2030-12-08T05:00:00Z");
  assert.equal((await f.compliance(request.id)).state, "FULFILLED");
  await f.database.query('UPDATE "CreditoAbono" SET estado=$2,"anuladoAt"=$3::timestamp WHERE id=$1', [payment.id,"ANULADO","2030-12-08T14:00:00"]);
  await f.refresh("2030-12-08T15:00:00Z");
  const record = await f.compliance(request.id);
  assert.equal(record.state, "BREACHED");
  assert.equal(record.breachedOn, "2030-12-05");
  assert.equal(record.enabledOn, "2031-01-04");
  assert.equal(record.notification.status, "PENDING");
  assert.equal(record.notification.operationKey, "test-prior-operation");
  assert.equal(record.notification.attempts, 2);
});

test("un aviso SENT nunca se rearma ni se duplica al conciliar y revertir", async t => {
  const f = await createComplianceFixture(t), request = await f.createRequest();
  await f.refresh("2030-12-05T05:00:00Z");
  await f.database.query(`UPDATE "CreditMoraExtensionCompliance" SET notification=notification||'{"status":"SENT","operationKey":"sent-operation"}'::jsonb WHERE "requestId"=$1`, [request.id]);
  const payment = await f.payment(); await f.refresh("2030-12-06T05:00:00Z");
  await f.database.query('DELETE FROM "CreditoAbono" WHERE id=$1', [payment.id]); await f.refresh("2030-12-07T05:00:00Z");
  assert.equal((await f.compliance(request.id)).notification.status, "SENT");
});

test("cero tolerancia incumple al siguiente día y configuración posterior no cambia snapshot", async t => {
  const f = await createComplianceFixture(t);
  await f.database.exec('UPDATE "MoraExtensionCompliancePolicy" SET "graceDays"=0,"restrictionDays"=12,version=2 WHERE id=1');
  const request = await f.createRequest();
  await f.database.exec('UPDATE "MoraExtensionCompliancePolicy" SET "graceDays"=5,"restrictionDays"=60,version=3 WHERE id=1');
  await f.refresh("2030-12-03T05:00:00Z");
  const record = await f.compliance(request.id);
  assert.equal(record.state, "BREACHED"); assert.equal(record.toleranceEndsOn, "2030-12-02");
  assert.equal(record.breachedOn, "2030-12-03"); assert.equal(record.enabledOn, "2030-12-15");
  assert.equal(record.policyVersion, 2); assert.equal(record.graceDays, 0); assert.equal(record.restrictionDays, 12);
});

test("no captura prórrogas anteriores al corte ni al editarlas o aprobarlas después", async t => {
  const f = await createComplianceFixture(t, { effectiveFrom: "2030-12-01T00:00:00Z" });
  const old = await f.createRequest({ createdAt: "2030-11-30T23:59:59Z", promiseAmount: null, expiresOn: null });
  assert.equal(await f.compliance(old.id), null);
  await f.database.query('UPDATE "CreditMoraExceptionRequest" SET "expiresOn"=$2::date WHERE id=$1', [old.id,"2030-12-08"]);
  assert.equal(await f.compliance(old.id), null);
  const pending = await f.createRequest({ createdAt: "2030-11-30T23:59:59Z", status: "PENDING" });
  await f.database.query('UPDATE "CreditMoraExceptionRequest" SET status=$2 WHERE id=$1', [pending.id,"APPROVED"]);
  assert.equal(await f.compliance(pending.id), null);
});

test("instalar dos veces conserva corte, snapshots y evento inmutable", async t => {
  const f = await createComplianceFixture(t), request = await f.createRequest();
  await f.refresh("2030-12-05T05:00:00Z");
  const policy = (await f.database.query('SELECT * FROM "MoraExtensionCompliancePolicy"')).rows[0];
  const before = await f.compliance(request.id); await f.install();
  assert.deepEqual((await f.database.query('SELECT * FROM "MoraExtensionCompliancePolicy"')).rows[0], policy);
  assert.deepEqual(await f.compliance(request.id), before);
  await assert.rejects(f.database.exec('UPDATE "MoraExtensionComplianceEvent" SET action=\'changed\''), /inmutable/);
});

test("todos los canales incluido central y otro crédito del mismo cliente respetan restricción SQL", async t => {
  const f = await createComplianceFixture(t);
  const today = (await f.database.query(`SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date::text AS day`)).rows[0].day;
  const pending = await f.createRequest({ creditoId: 2, status: "PENDING", expiresOn: today });
  const expiry = new Date(`${today}T12:00:00Z`); expiry.setUTCDate(expiry.getUTCDate() - 4);
  const request = await f.createRequest({ expiresOn: expiry.toISOString().slice(0,10), promiseDate: expiry.toISOString().slice(0,10), decidedAt: "2000-01-01T15:00:00Z" });
  await f.database.query('SELECT public.mora_compliance_refresh(public.mora_compliance_customer_key(1))');
  assert.equal((await f.compliance(request.id)).state, "BREACHED");
  for (const source of ["ANALYST_REQUEST","CENTRAL_DIRECT","SYSTEM_DIANA","SYSTEM_DIANA_REQUEST"]) {
    await assert.rejects(f.createRequest({ creditoId: 2, source, expiresOn: today }), /MORA_PRORROGA_RESTRICTED/);
  }
  await assert.rejects(f.createRequest({ creditoId: 2, status: "PENDING", expiresOn: today }), /MORA_PRORROGA_RESTRICTED/);
  await assert.rejects(f.database.query('UPDATE "CreditMoraExceptionRequest" SET status=$2 WHERE id=$1', [pending.id,"APPROVED"]), /MORA_PRORROGA_RESTRICTED/);
  await assert.rejects(f.createRequest({ creditoId: 2, type: "EXCEPCION", expiresOn: null, promiseAmount: null }), /MORA_PRORROGA_RESTRICTED/);
  assert.ok(await f.createRequest({ creditoId: 3, expiresOn: today }));
});

test("durante tolerancia no acepta nueva prórroga aunque el compromiso ya se pagó", async t => {
  const f = await createComplianceFixture(t);
  const today = (await f.database.query(`SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date::text AS day`)).rows[0].day;
  const expiry = new Date(`${today}T12:00:00Z`); expiry.setUTCDate(expiry.getUTCDate() - 1);
  const request = await f.createRequest({ expiresOn: expiry.toISOString().slice(0,10), promiseDate: expiry.toISOString().slice(0,10), decidedAt: "2000-01-01T15:00:00Z" });
  await f.payment({ fechaAbono: `${today}T12:00:00` });
  assert.equal((await f.compliance(request.id)).state, "FULFILLED");
  await assert.rejects(f.createRequest({ creditoId: 2, expiresOn: today }), /MORA_PRORROGA_RESTRICTED/);
});

test("libera automáticamente al completar treinta días sin modificar política de dispositivos", async t => {
  const f = await createComplianceFixture(t), request = await f.createRequest();
  const creditBefore = (await f.database.query('SELECT * FROM "Credito" WHERE id=1')).rows[0];
  await f.refresh("2031-01-04T04:59:59Z"); assert.equal((await f.compliance(request.id)).state, "BREACHED");
  await f.refresh("2031-01-04T05:00:00Z");
  const query = `SELECT EXISTS(SELECT 1 FROM "CreditMoraExtensionCompliance" WHERE "customerKey"=public.mora_compliance_customer_key(1) AND state='BREACHED' AND "enabledOn">$1::date) AS restricted`;
  assert.equal((await f.database.query(query,["2031-01-03"])).rows[0].restricted, true);
  assert.equal((await f.database.query(query,["2031-01-04"])).rows[0].restricted, false);
  assert.deepEqual((await f.database.query('SELECT * FROM "Credito" WHERE id=1')).rows[0], creditBefore);
  assert.equal((await f.database.query('SELECT status,"expiresOn" FROM "CreditMoraExceptionRequest" WHERE id=$1',[request.id])).rows[0].status,"APPROVED");
});

test("pagos previos no se cuentan dos veces y compromiso aprobado no se puede cambiar", async t => {
  const f = await createComplianceFixture(t);
  await f.payment();
  const request = await f.createRequest(); await f.refresh("2030-12-05T05:00:00Z");
  assert.equal((await f.compliance(request.id)).state,"BREACHED");
  for (const column of ["promiseAmount","compliancePromiseAmount"])
    await assert.rejects(f.database.query(`UPDATE "CreditMoraExceptionRequest" SET "${column}"=1 WHERE id=$1`,[request.id]), /compromiso aprobado/);
  await assert.rejects(f.database.query('UPDATE "CreditMoraExceptionRequest" SET "expiresOn"=NULL WHERE id=$1',[request.id]),/compromiso aprobado/);
});

test("un pago aprobado sin fecha confiable suficiente difiere incumplimiento sin ampliar protección", async t => {
  const f = await createComplianceFixture(t), request = await f.createRequest();
  const credit = (await f.database.query('SELECT * FROM "Credito" WHERE id=1')).rows[0];
  await f.payment({ fechaEfectivaPagoVerificada: false, fechaAbono: "2030-12-08T15:00:00" });
  await f.refresh("2030-12-08T16:00:00Z");
  const record = await f.compliance(request.id);
  assert.equal(record.state, "PENDING"); assert.equal(record.paymentDateReview, true);
  assert.equal(record.breachedOn, null); assert.equal(record.enabledOn, null); assert.equal(record.notification, null);
  assert.equal(Number(record.paidTowardPromise), 0);
  assert.deepEqual((await f.database.query('SELECT * FROM "Credito" WHERE id=1')).rows[0], credit);
  assert.equal((await f.database.query('SELECT "expiresOn"::text FROM "CreditMoraExceptionRequest" WHERE id=$1',[request.id])).rows[0].expiresOn, "2030-12-02");
});

test("fecha desconocida insuficiente no oculta incumplimiento y suficiente cancela aviso hasta verificar", async t => {
  const f = await createComplianceFixture(t), request = await f.createRequest();
  await f.payment({ valor: 60000 });
  const payment = await f.payment({ valor: 45999.99, fechaEfectivaPagoVerificada: false, fechaAbono: "2030-12-08T15:00:00" });
  await f.refresh("2030-12-08T16:00:00Z");
  assert.equal((await f.compliance(request.id)).state, "BREACHED");
  assert.equal((await f.compliance(request.id)).paymentDateReview, false);
  await f.database.query('UPDATE "CreditoAbono" SET valor=46000 WHERE id=$1',[payment.id]);
  await f.refresh("2030-12-08T16:00:00Z");
  const record = await f.compliance(request.id);
  assert.equal(record.state, "PENDING"); assert.equal(record.paymentDateReview, true);
  assert.equal(record.notification.status, "CANCELLED");
  assert.equal(record.notification.error, "PAYMENT_EFFECTIVE_DATE_UNVERIFIED");
});

test("verificar fecha efectiva oportuna cumple; verificarla fuera del plazo mantiene treinta días", async t => {
  for (const [creditoId, fecha, expected] of [[1,"2030-12-05T04:59:59.999","FULFILLED"],[3,"2030-12-05T05:00:00","BREACHED"]]) {
    const f = await createComplianceFixture(t), request = await f.createRequest({ creditoId });
    const payment = await f.payment({ creditoId, fechaEfectivaPagoVerificada: false, fechaAbono: "2030-12-08T15:00:00" });
    await f.refresh("2030-12-08T16:00:00Z", creditoId);
    assert.equal((await f.compliance(request.id)).paymentDateReview, true);
    await f.database.query('UPDATE "CreditoAbono" SET "fechaAbono"=$2::timestamp,"fechaEfectivaPagoVerificada"=TRUE WHERE id=$1',[payment.id,fecha]);
    await f.refresh("2030-12-08T16:00:00Z", creditoId);
    const record = await f.compliance(request.id);
    assert.equal(record.state, expected); assert.equal(record.paymentDateReview, false);
    if (expected === "BREACHED") { assert.equal(record.enabledOn, "2031-01-04"); assert.equal(record.notification.status, "PENDING"); }
  }
});

test("revisión de fecha impide nuevas solicitudes por cualquier crédito del cliente sin penalizar", async t => {
  const f = await createComplianceFixture(t);
  const today = (await f.database.query(`SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date::text AS day`)).rows[0].day;
  const expiry = new Date(`${today}T12:00:00Z`); expiry.setUTCDate(expiry.getUTCDate() - 4);
  const request = await f.createRequest({ expiresOn: expiry.toISOString().slice(0,10), promiseDate: expiry.toISOString().slice(0,10), decidedAt: "2000-01-01T15:00:00Z" });
  const payment = await f.payment({ fechaAbono: `${today}T12:00:00`, fechaEfectivaPagoVerificada: false });
  await f.database.query('SELECT public.mora_compliance_refresh(public.mora_compliance_customer_key(1))');
  assert.equal((await f.compliance(request.id)).state, "PENDING");
  assert.equal((await f.compliance(request.id)).paymentDateReview, true);
  await assert.rejects(f.createRequest({ creditoId: 2, status: "PENDING", expiresOn: today }), /MORA_PRORROGA_RESTRICTED/);
  await f.database.query('UPDATE "CreditoAbono" SET "fechaAbono"=$2::timestamp,"fechaEfectivaPagoVerificada"=TRUE WHERE id=$1',[payment.id,`${expiry.toISOString().slice(0,10)}T20:00:00`]);
  assert.equal((await f.compliance(request.id)).state, "FULFILLED");
  assert.ok(await f.createRequest({ creditoId: 2, expiresOn: today }));
});

test("una fecha por verificar no reabre una restricción de treinta días ya completada", async t => {
  const f = await createComplianceFixture(t), request = await f.createRequest();
  await f.refresh("2030-12-05T05:00:00Z");
  assert.equal((await f.compliance(request.id)).enabledOn, "2031-01-04");
  await f.payment({ fechaEfectivaPagoVerificada: false, fechaAbono: "2031-01-05T15:00:00" });
  await f.refresh("2031-01-05T16:00:00Z");
  const record = await f.compliance(request.id);
  assert.equal(record.paymentDateReview, false); assert.equal(record.enabledOn, "2031-01-04");
  const blocked = (await f.database.query(`SELECT EXISTS(SELECT 1 FROM "CreditMoraExtensionCompliance"
    WHERE "customerKey"=public.mora_compliance_customer_key(1) AND ("paymentDateReview" OR state='BREACHED' AND "enabledOn">'2031-01-05'::date)) AS blocked`)).rows[0].blocked;
  assert.equal(blocked, false);
});

test("revisión inicial sin incumplimiento no impide nuevas solicitudes indefinidamente", async t => {
  for (const [daysSinceExpiry, blocked] of [[4,true],[33,false]]) {
    const f = await createComplianceFixture(t);
    const today = (await f.database.query(`SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'America/Bogota')::date::text AS day`)).rows[0].day;
    const expires = new Date(`${today}T12:00:00Z`); expires.setUTCDate(expires.getUTCDate() - daysSinceExpiry);
    const expiry = expires.toISOString().slice(0,10);
    const request = await f.createRequest({ createdAt: `${expiry}T10:00:00Z`, decidedAt: `${expiry}T15:00:00Z`, expiresOn: expiry, promiseDate: expiry });
    await f.payment({ fechaEfectivaPagoVerificada: false, fechaAbono: `${today}T12:00:00` });
    await f.database.query('SELECT public.mora_compliance_refresh(public.mora_compliance_customer_key(1))');
    const record = await f.compliance(request.id);
    assert.equal(record.state, "PENDING"); assert.equal(record.paymentDateReview, true);
    assert.equal(record.breachedOn, null); assert.equal(record.enabledOn, null);
    const create = () => f.createRequest({ creditoId: 2, status: "PENDING", createdAt: `${today}T15:00:00Z`, expiresOn: today });
    if (blocked) await assert.rejects(create(), /MORA_PRORROGA_RESTRICTED/);
    else assert.ok(await create());
  }
});
