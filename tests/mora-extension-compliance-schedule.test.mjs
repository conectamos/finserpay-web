import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { createComplianceFixture } from "./mora-extension-compliance-fixture.mjs";

const jiti = createJiti(import.meta.url, { fsCache: false });
const { isMoraComplianceWhatsAppWindow, nextMoraComplianceWhatsAppAttempt } = await jiti.import("../lib/mora-extension-compliance-policy.ts");
const cases = [
  ["2026-12-12T03:00:00.000Z", false, "2026-12-12T15:00:00.000Z"], // 22:00 del día anterior en Colombia.
  ["2026-12-12T14:59:59.999Z", false, "2026-12-12T15:00:00.000Z"],
  ["2026-12-12T15:00:00.000Z", true, "2026-12-12T15:00:00.000Z"],
  ["2026-12-12T15:59:59.999Z", true, "2026-12-12T15:59:59.999Z"],
  ["2026-12-12T16:00:00.000Z", false, "2026-12-13T15:00:00.000Z"],
  ["2027-01-01T04:59:59.999Z", false, "2027-01-01T15:00:00.000Z"],
];

test("ventana diaria Bogotá: sólo la hora 10, sin adelantar ni recuperar de noche", () => {
  for (const [instant, open, next] of cases) {
    assert.equal(isMoraComplianceWhatsAppWindow(new Date(instant)), open, instant);
    assert.equal(nextMoraComplianceWhatsAppAttempt(new Date(instant)), next, instant);
  }
  assert.equal(isMoraComplianceWhatsAppWindow(new Date("invalid")), false);
  assert.throws(() => nextMoraComplianceWhatsAppAttempt(new Date("invalid")), /INVALID_MORA_COMPLIANCE_SCHEDULE_TIME/);
});

test("el reloj SQL coincide con la política y el incumplimiento nocturno conserva su primera cita", async t => {
  const f = await createComplianceFixture(t);
  for (const [instant, , expected] of cases) {
    const [row] = (await f.database.query("SELECT public.mora_compliance_notice_at($1::timestamptz) AS at", [instant])).rows;
    assert.equal(row.at.toISOString(), expected, instant);
  }
  const request = await f.createRequest();
  await f.refresh("2030-12-06T03:00:00Z");
  const record = await f.compliance(request.id);
  assert.equal(record.state, "BREACHED");
  assert.equal(new Date(record.notification.nextAttemptAt).toISOString(), "2030-12-06T15:00:00.000Z");
  await f.refresh("2030-12-06T16:30:00Z");
  assert.equal(new Date((await f.compliance(request.id)).notification.nextAttemptAt).toISOString(), "2030-12-06T15:00:00.000Z");
});

test("rearmar por reversión espera 10AM y conserva la identidad incierta; SENT sigue definitivo", async t => {
  const f = await createComplianceFixture(t), request = await f.createRequest();
  await f.refresh("2030-12-05T05:00:00Z");
  await f.database.query(`UPDATE "CreditMoraExtensionCompliance" SET notification=notification||
    '{"attempts":2,"operationKey":"previous-uncertain-operation"}'::jsonb WHERE "requestId"=$1`, [request.id]);
  const payment = await f.payment();
  await f.refresh("2030-12-06T05:00:00Z");
  assert.equal((await f.compliance(request.id)).notification.status, "CANCELLED");
  await f.database.query('UPDATE "CreditoAbono" SET estado=\'ANULADO\' WHERE id=$1', [payment.id]);
  await f.refresh("2030-12-08T03:00:00Z");
  const notice = (await f.compliance(request.id)).notification;
  assert.equal(notice.operationKey, "previous-uncertain-operation"); assert.equal(notice.attempts, 2);
  assert.equal(new Date(notice.nextAttemptAt).toISOString(), "2030-12-08T15:00:00.000Z");
  await f.database.query(`UPDATE "CreditMoraExtensionCompliance" SET notification=notification||'{"status":"SENT"}'::jsonb WHERE "requestId"=$1`, [request.id]);
  const sent = (await f.compliance(request.id)).notification;
  await f.refresh("2030-12-08T22:00:00Z");
  assert.deepEqual((await f.compliance(request.id)).notification, sent);
});
