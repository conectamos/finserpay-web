import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { moraExtensionComplianceSchemaStatements } from "../scripts/mora-extension-compliance-schema.mjs";

export async function createComplianceFixture(t, { effectiveFrom = "2000-01-01T00:00:00Z" } = {}) {
  const database = new PGlite();
  t?.after(() => database.close());
  await database.exec(`
    CREATE TABLE "Aliado" (id INTEGER PRIMARY KEY,codigo TEXT,activo BOOLEAN);
    CREATE TABLE "Sede" (id INTEGER PRIMARY KEY,"aliadoId" INTEGER,activa BOOLEAN);
    CREATE TABLE "Rol" (id INTEGER PRIMARY KEY,nombre TEXT);
    CREATE TABLE "Usuario" (id INTEGER PRIMARY KEY,nombre TEXT,"rolId" INTEGER,"sedeId" INTEGER,activo BOOLEAN);
    INSERT INTO "Aliado" VALUES(1,'FINSERPAY',TRUE),(2,'ALLY',TRUE);
    INSERT INTO "Sede" VALUES(1,1,TRUE),(2,2,TRUE);
    INSERT INTO "Rol" VALUES(1,'ADMIN'),(2,'ANALISTA_APROBACION');
    INSERT INTO "Usuario" VALUES(1,'Administrador vigente',1,1,TRUE),(2,'Analista vigente',2,1,TRUE),(3,'Administrador aliado',1,2,TRUE);
    CREATE TABLE "Credito" (id INTEGER PRIMARY KEY,"clienteDocumento" TEXT,"clienteNombre" TEXT,"clienteTelefono" TEXT,
      estado TEXT DEFAULT 'ACTIVO',"bloqueoMora" BOOLEAN DEFAULT TRUE,"bloqueoMoraAt" TIMESTAMP DEFAULT '2029-01-01',"deviceUid" TEXT DEFAULT 'test-device');
    INSERT INTO "Credito"(id,"clienteDocumento","clienteNombre","clienteTelefono") VALUES
      (1,'1.234-567','Cliente sintético','3000000001'),(2,'1234567','Mismo cliente','3000000001'),(3,'7654321','Otro cliente','3000000003');
    CREATE TABLE "CreditoAbono" (id SERIAL PRIMARY KEY,"creditoId" INTEGER NOT NULL REFERENCES "Credito"(id),valor NUMERIC(20,2),
      estado TEXT DEFAULT 'ACTIVO',"anuladoAt" TIMESTAMP,"fechaAbono" TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,"createdAt" TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE "CreditMoraExceptionRequest" (id UUID PRIMARY KEY,"creditoId" INTEGER NOT NULL REFERENCES "Credito"(id),type TEXT DEFAULT 'PRORROGA',
      status TEXT DEFAULT 'APPROVED',source TEXT DEFAULT 'ANALYST_REQUEST',"createdAt" TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      "decidedAt" TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,"expiresOn" DATE,"promiseAmount" NUMERIC(20,2),"promiseDate" DATE);
    CREATE OR REPLACE FUNCTION public.mora_exception_history_immutable() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'El historial es inmutable'; END; $$ LANGUAGE plpgsql;
  `);
  async function install() {
    for (const sql of moraExtensionComplianceSchemaStatements()) await database.exec(sql);
  }
  await install();
  await database.query('UPDATE "MoraExtensionCompliancePolicy" SET "effectiveFrom"=$1::timestamptz WHERE id=1', [effectiveFrom]);
  const adapter = connection => ({
    async $queryRawUnsafe(sql, ...params) { return (await connection.query(sql, params)).rows; },
    async $executeRawUnsafe(sql, ...params) { return (await connection.query(sql, params)).affectedRows; },
  });
  const prisma = { ...adapter(database), $transaction: callback => database.transaction(tx => callback(adapter(tx))) };
  async function createRequest(patch = {}) {
    const row = { id: randomUUID(), creditoId: 1, type: "PRORROGA", status: "APPROVED", source: "ANALYST_REQUEST",
      createdAt: "2030-12-01T15:00:00Z", decidedAt: "2030-12-02T15:00:00Z", expiresOn: "2030-12-02", promiseAmount: 106000, promiseDate: "2030-12-02", compliancePromiseAmount: null, ...patch };
    await database.query(`INSERT INTO "CreditMoraExceptionRequest"(id,"creditoId",type,status,source,"createdAt","decidedAt","expiresOn","promiseAmount","promiseDate","compliancePromiseAmount")
      VALUES($1::uuid,$2,$3,$4,$5,$6::timestamptz,$7::timestamptz,$8::date,$9,$10::date,$11)`,
    [row.id,row.creditoId,row.type,row.status,row.source,row.createdAt,row.decidedAt,row.expiresOn,row.promiseAmount,row.promiseDate,row.compliancePromiseAmount]);
    return row;
  }
  async function payment(patch = {}) {
    const row = { creditoId: 1, valor: 106000, estado: "ACTIVO", anuladoAt: null, fechaAbono: "2030-12-04T23:59:59", fechaEfectivaPagoVerificada: true, ...patch };
    const result = await database.query(`INSERT INTO "CreditoAbono"("creditoId",valor,estado,"anuladoAt","fechaAbono","fechaEfectivaPagoVerificada") VALUES($1,$2,$3,$4::timestamp,$5::timestamp,$6) RETURNING *`,
      [row.creditoId,row.valor,row.estado,row.anuladoAt,row.fechaAbono,row.fechaEfectivaPagoVerificada]);
    return result.rows[0];
  }
  async function refresh(at, creditoId = 1) {
    await database.query('SELECT public.mora_compliance_refresh(public.mora_compliance_customer_key($1),$2::timestamptz)', [creditoId, at]);
  }
  async function compliance(requestId) {
    const row = (await database.query('SELECT * FROM "CreditMoraExtensionCompliance" WHERE "requestId"=$1::uuid', [requestId])).rows[0] || null;
    if (row) for (const key of ["expiresOn","toleranceEndsOn","breachedOn","enabledOn"])
      if (row[key] instanceof Date) row[key] = row[key].toISOString().slice(0,10);
    return row;
  }
  return { database, prisma, install, createRequest, payment, refresh, compliance };
}
