import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createComplianceFixture } from "./mora-extension-compliance-fixture.mjs";
import { loadApprovalModule } from "./credit-approval-test-loader.mjs";

const errors=loadApprovalModule("lib/credit-approval-errors.ts");
const dates=loadApprovalModule("lib/colombia-date.ts");
const access=loadApprovalModule("lib/analyst-mora-access.ts",{
  "@/lib/auth":{},"@/lib/approval-shared-session":{},"@/lib/roles":{},"@/lib/credit-approval-errors":errors,
});
const central={id:1,nombre:"Nombre obsoleto",centralAdmin:true};
const analyst={id:2,nombre:"Analista",centralAdmin:false};
function service(prisma){
  return loadApprovalModule("lib/mora-extension-compliance.ts",{
    "@/lib/prisma":{default:prisma},"@/lib/analyst-mora-access":access,
    "@/lib/colombia-date":dates,"@/lib/credit-approval-errors":errors,
    "@/lib/mora-exception-schema":{ensureMoraExceptionRequestSchema:async()=>{}},
    "./mora-extension-compliance-policy":loadApprovalModule("lib/mora-extension-compliance-policy.ts"),
  });
}
const denied=error=>error.code==="FORBIDDEN"&&error.status===403;

test("configuración central versionada, no retroactiva y con idempotencia canónica",async t=>{
  const f=await createComplianceFixture(t),s=service(f.prisma),request=await f.createRequest();
  const before=await s.getMoraCompliancePolicy(central);
  await assert.rejects(()=>s.getMoraCompliancePolicy(analyst),denied);
  await assert.rejects(()=>s.getMoraCompliancePolicy({...central,id:3}),denied);
  const input={graceDays:3,restrictionDays:45,version:before.policy.version,reason:"Cambio aprobado",idempotencyKey:randomUUID()};
  await assert.rejects(()=>s.updateMoraCompliancePolicy(input,analyst),denied);
  const updated=await s.updateMoraCompliancePolicy(input,central);
  assert.equal(updated.policy.graceDays,3);assert.equal(updated.policy.restrictionDays,45);
  assert.equal(updated.policy.effectiveFrom,before.policy.effectiveFrom);
  assert.equal((await f.compliance(request.id)).graceDays,2);
  assert.equal((await f.compliance(request.id)).restrictionDays,30);
  const replay=await s.updateMoraCompliancePolicy({idempotencyKey:input.idempotencyKey,reason:"  Cambio aprobado  ",version:input.version,restrictionDays:45,graceDays:3},central);
  assert.equal(replay.unchanged,true);
  await assert.rejects(()=>s.updateMoraCompliancePolicy({...input,restrictionDays:46},central),e=>e.code==="IDEMPOTENCY_CONFLICT");
  await assert.rejects(()=>s.updateMoraCompliancePolicy({...input,idempotencyKey:randomUUID()},central),e=>e.code==="POLICY_CHANGED");
  const events=(await f.database.query(`SELECT * FROM "MoraExtensionComplianceEvent" WHERE action='POLICY_CHANGED'`)).rows;
  assert.equal(events.length,1);assert.equal(events[0].actorName,"Administrador vigente");
  assert.equal(events[0].actorUserId,1);assert.equal(events[0].payload.reason,"Cambio aprobado");
});

test("restricción se aplica al cliente, también central; sólo central libera con motivo auditable",async t=>{
  const f=await createComplianceFixture(t),s=service(f.prisma),request=await f.createRequest();
  const now=new Date("2030-12-05T05:00:00Z");
  const restricted=await f.prisma.$transaction(db=>s.readMoraProrrogaCompliance(db,2,now,true));
  assert.equal(restricted.phase,"RESTRICTED");assert.equal(restricted.requestId,request.id);
  assert.equal(restricted.remainingDays,30);assert.equal(restricted.enabledOn,"2031-01-04");assert.equal(restricted.canRelease,true);
  await assert.rejects(()=>f.prisma.$transaction(db=>s.assertMoraProrrogaCompliance(db,2,now)),e=>e.code==="MORA_PRORROGA_RESTRICTED");
  const input={reason:"Corrección autorizada por administración",idempotencyKey:randomUUID()};
  await assert.rejects(()=>s.releaseMoraComplianceRestriction(request.id,input,analyst,now),denied);
  await assert.rejects(()=>s.releaseMoraComplianceRestriction(request.id,input,{...central,id:3},now),denied);
  assert.equal((await f.compliance(request.id)).state,"BREACHED");
  const result=await s.releaseMoraComplianceRestriction(request.id,input,central,now);
  assert.equal(result.compliance.phase,"NONE");assert.equal((await f.compliance(request.id)).state,"WAIVED");
  assert.equal((await s.releaseMoraComplianceRestriction(request.id,input,central,now)).unchanged,true);
  await assert.rejects(()=>s.releaseMoraComplianceRestriction(request.id,{...input,reason:"Otra decisión"},central,now),e=>e.code==="IDEMPOTENCY_CONFLICT");
  const row=await f.compliance(request.id);
  assert.equal(row.releasedByUserId,1);assert.equal(row.releasedByName,"Administrador vigente");assert.equal(row.releaseReason,input.reason);
  assert.equal(row.notification.status,"CANCELLED");
  assert.equal((await f.database.query(`SELECT * FROM "MoraExtensionComplianceEvent" WHERE action='RELEASED'`)).rows.length,1);
});

test("tolerancia bloquea aun con pago completo; habilitación exacta no elimina historial",async t=>{
  const f=await createComplianceFixture(t),s=service(f.prisma),request=await f.createRequest();
  const fulfilled=await f.createRequest({creditoId:3});
  await f.payment({creditoId:3,fechaAbono:'2030-12-03T15:00:00'});
  const fulfilledGate=await f.prisma.$transaction(db=>s.readMoraProrrogaCompliance(db,3,new Date('2030-12-04T23:59:59Z')));
  assert.equal((await f.compliance(fulfilled.id)).state,'FULFILLED');
  assert.equal(fulfilledGate.phase,'TOLERANCE');
  let state=await f.prisma.$transaction(db=>s.readMoraProrrogaCompliance(db,1,new Date("2030-12-04T23:59:59Z"),true));
  assert.equal(state.phase,"TOLERANCE");assert.equal(state.canRelease,false);
  await f.refresh("2030-12-05T05:00:00Z");
  state=await f.prisma.$transaction(db=>s.readMoraProrrogaCompliance(db,1,new Date("2031-01-04T04:59:59Z"),true));
  assert.equal(state.phase,"RESTRICTED");assert.equal(state.remainingDays,1);
  state=await f.prisma.$transaction(db=>s.readMoraProrrogaCompliance(db,1,new Date("2031-01-04T05:00:00Z"),true));
  assert.equal(state.phase,"NONE");assert.equal((await f.compliance(request.id)).state,"BREACHED");
});

test("validación estricta rechaza JSON inválido, permisos falsificados y parámetros fuera de rango",async t=>{
  const f=await createComplianceFixture(t),s=service(f.prisma);
  for(const body of [null,[],1,"x",{}, {graceDays:-1,restrictionDays:30,version:1,reason:"Cambio válido",idempotencyKey:randomUUID()},
    {graceDays:2,restrictionDays:0,version:1,reason:"Cambio válido",idempotencyKey:randomUUID()},
    {graceDays:2,restrictionDays:30,version:1,reason:"x",idempotencyKey:randomUUID()},
    {graceDays:2,restrictionDays:30,version:1,reason:"Cambio válido",idempotencyKey:randomUUID(),effectiveFrom:"2000-01-01"}])
    await assert.rejects(()=>s.updateMoraCompliancePolicy(body,central),e=>e.code==="INVALID_INPUT");
  await assert.rejects(()=>s.getMoraCompliancePolicy({...central,id:2}),denied);
  await f.database.exec(`UPDATE "Usuario" SET activo=FALSE WHERE id=1`);
  await assert.rejects(()=>s.getMoraCompliancePolicy(central),denied);
});
