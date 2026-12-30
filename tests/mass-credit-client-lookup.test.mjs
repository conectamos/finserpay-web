import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { load, individualSample } from "./mass-credit-sadmin-fixture.mjs";

const admin = { rolNombre: "ADMIN", aliadoAccesoCodigo: "FINSERPAY" };
const body = { cedula: "900001", tipoDocumento: "CEDULA_DE_CIUDADANIA" };
const url = "https://finserpay.test/api/creditos/masivos/cliente";

function endpoint(query, session = admin, logs = []) {
  const record = (...args) => logs.push(args);
  const route = load("app/api/creditos/masivos/cliente/route.ts", {
    "next/server": { NextResponse: Response },
    "@/lib/auth": { getSessionUser: async () => session },
    "@/lib/prisma": { __esModule: true, default: { $queryRaw: query } },
  }, { console: { error: record, warn: record, log: record, info: record } });
  assert.equal(route.GET, undefined);
  return async (input, expectedStatus = 200) => {
    const response = await route.POST(new Request(url, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: typeof input === "string" ? input : JSON.stringify(input),
    }));
    assert.equal(response.status, expectedStatus);
    assert.match(response.headers.get("Cache-Control"), /private, no-store/);
    return response.json();
  };
}

test("only the central administrator may look up a client, with exact digits and a supported document type", async () => {
  let queries = 0;
  const query = async () => { queries++; return []; };
  for (const user of [null, { ...admin, rolNombre: "VENDEDOR" }, { ...admin, rolNombre: "ANALISTA_APROBACION" },
    { ...admin, aliadoAccesoCodigo: "OTRO" }]) {
    await endpoint(query, user)(body, user ? 403 : 401);
  }
  const lookup = endpoint(query);
  for (const cedula of [undefined, null, [], 900001, "00000", "1234", "1".repeat(16), "900.001", " 900001", "900001a"]) {
    await lookup({ ...body, cedula }, 400);
  }
  for (const tipoDocumento of [undefined, null, [], "CC", "OTRO", "constructor"]) {
    await lookup({ ...body, tipoDocumento }, 400);
  }
  await lookup("{", 400);
  assert.equal(queries, 0);
  for (const cedula of ["12345", "1".repeat(15)]) {
    assert.deepEqual(await lookup({ ...body, cedula }), { cliente: null });
  }
  assert.equal(queries, 2);
});

test("query failures reveal no customer information or database details", async () => {
  const logs = [];
  const result = await endpoint(async () => { throw new Error("DB error " + body.cedula); }, admin, logs)(body, 500);
  assert.ok(result.error);
  assert.doesNotMatch(JSON.stringify(result), /900001|DB error/);
  assert.deepEqual(logs, []);
});

test("lookup uses one current credit only and returns editable customer fields without guessing names", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`CREATE TABLE "Credito" (
    id serial PRIMARY KEY, "createdAt" timestamp DEFAULT '2026-01-01', estado text DEFAULT 'PAGADO',
    "clienteNombre" text, "clientePrimerNombre" text, "clientePrimerApellido" text,
    "clienteDocumento" text, "clienteTipoDocumento" text, "clienteTelefono" text,
    "clienteCorreo" text, "clienteDireccion" text, "clienteDepartamento" text, "clienteCiudad" text,
    "clienteGenero" text, "clienteFechaNacimiento" timestamp, "clienteFechaExpedicion" timestamp,
    "equalityService" text, "contratoSnapshot" jsonb
  )`);
  const seed = async changes => {
    const row = { clienteDocumento: body.cedula, clienteTipoDocumento: "CC", clienteNombre: "OTRO CLIENTE", ...changes };
    const columns = Object.keys(row).map(key => '"' + key + '"').join(", ");
    const params = Object.keys(row).map((_, index) => "$" + (index + 1)).join(", ");
    await db.query(`INSERT INTO "Credito" (${columns}) VALUES (${params})`, Object.values(row));
  };
  const lookup = endpoint(async (parts, ...values) => {
    const sql = parts.reduce((out, part, i) => out + "$" + i + part);
    assert.match(sql, /^\s*SELECT/);
    assert.doesNotMatch(sql, /900001|SELECT\s+\*/i);
    return (await db.query(sql, values)).rows;
  });
  const row = individualSample();
  const name = "MARIO ANDRÉS PÉREZ RÍOS";
  const snapshot = {
    origen: { tipo: "IMPORTACION_MASIVA" },
    equipo: { imei: "NO EXPONER" }, financiero: { valor: "NO EXPONER" },
    cliente: {
      ...body, primerNombre: row.nombres, primerApellido: row.primerApellido, segundoApellido: row.segundoApellido,
      estadoCivil: row.estadoCivil, estrato: row.estrato, telefono: "3000000000", datoPrivado: "NO EXPONER",
      referenciasFamiliares: [
        { nombre: row.referenciaFamiliar1Nombre, parentesco: row.referenciaFamiliar1Parentesco, telefono: row.referenciaFamiliar1Telefono },
        { nombre: row.referenciaFamiliar2Nombre, parentesco: row.referenciaFamiliar2Parentesco, telefono: row.referenciaFamiliar2Telefono },
      ],
    },
  };
  await seed({ clienteNombre: name, clientePrimerNombre: row.nombres, clientePrimerApellido: row.primerApellido,
    clienteTelefono: "+57 " + row.telefono, clienteCorreo: row.correo, clienteDireccion: row.direccion,
    clienteDepartamento: row.departamento, clienteCiudad: row.ciudad, clienteGenero: row.sexo,
    clienteFechaNacimiento: row.fechaNacimiento, clienteFechaExpedicion: row.fechaExpedicion,
    contratoSnapshot: snapshot, createdAt: "2026-03-01" });
  await seed({ clienteTipoDocumento: "CE", clienteNombre: "DOCUMENTO EXTRANJERO", createdAt: "2026-04-01" });
  await seed({ clienteTipoDocumento: null, createdAt: "2026-05-01" });
  await seed({ estado: "ANULADO", createdAt: "2026-06-01" });
  await seed({ createdAt: "2026-02-01" });
  const { cliente } = await lookup(body);
  assert.deepEqual(cliente, {
    ...body, nombreCompleto: name, nombres: row.nombres, primerApellido: row.primerApellido,
    segundoApellido: row.segundoApellido, fechaNacimiento: row.fechaNacimiento, fechaExpedicion: row.fechaExpedicion,
    telefono: row.telefono, correo: row.correo, direccion: row.direccion, departamento: row.departamento,
    ciudad: row.ciudad, sexo: row.sexo, estadoCivil: row.estadoCivil, estrato: row.estrato,
    referenciaFamiliar1Nombre: row.referenciaFamiliar1Nombre, referenciaFamiliar1Telefono: row.referenciaFamiliar1Telefono,
    referenciaFamiliar1Parentesco: row.referenciaFamiliar1Parentesco, referenciaFamiliar2Nombre: row.referenciaFamiliar2Nombre,
    referenciaFamiliar2Telefono: row.referenciaFamiliar2Telefono, referenciaFamiliar2Parentesco: row.referenciaFamiliar2Parentesco,
  });
  assert.deepEqual(await lookup({ ...body, cedula: "0900001" }), { cliente: null });
  assert.deepEqual(await lookup({ ...body, tipoDocumento: "PASAPORTE" }), { cliente: null });
  assert.equal((await lookup({ ...body, tipoDocumento: "CEDULA_DE_EXTRANJERIA" })).cliente.nombreCompleto, "DOCUMENTO EXTRANJERO");

  await seed({ clienteNombre: "LUIS ALBERTO DEL RÍO GIL", clientePrimerApellido: "DEL RÍO",
    clienteTipoDocumento: "CEDULA_DE_CIUDADANIA", createdAt: "2026-07-01" });
  const previous = (await lookup(body)).cliente;
  assert.equal(previous.nombres, "LUIS ALBERTO");
  assert.equal(previous.segundoApellido, "GIL");
  assert.equal(previous.referenciaFamiliar1Telefono, "");
  assert.equal(previous.telefono, "");
  for (const contratoSnapshot of [
    { origen: { tipo: "IMPORTACION_MASIVA" }, cliente: { cedula: body.cedula } },
    { dataCreditoIdentity: { effective: { nameMode: "FULL_NAME_ONLY" } } },
  ]) {
    await seed({ clienteNombre: name, clientePrimerNombre: "MARIO", clientePrimerApellido: "ANDRÉS PÉREZ RÍOS",
      contratoSnapshot, createdAt: "2026-08-01" });
    const legacy = (await lookup(body)).cliente;
    assert.equal(legacy.nombreCompleto, name);
    assert.equal(legacy.nombres, "");
    assert.equal(legacy.primerApellido, "");
    assert.equal(legacy.segundoApellido, "");
  }
  for (const mismatch of [{ cedula: "900002" }, { tipoDocumento: "CE" }]) {
    await seed({ contratoSnapshot: { cliente: { ...snapshot.cliente, ...mismatch } }, createdAt: "2026-09-01" });
    assert.deepEqual(await lookup(body), { cliente: null });
  }
});
