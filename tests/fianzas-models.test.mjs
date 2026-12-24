import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const active = read("prisma/schema.prisma");
const proposed = read("docs/fianzas/modelos.prisma");

function block(schema, name) {
  const match = schema.match(new RegExp("^(?:model|enum) " + name + " \\{([^}]*)\\}", "m"));
  assert.ok(match, "Falta el modelo o enumeración " + name);
  return match[1].trim().replace(/[ \t]+/g, " ");
}

test("los modelos propuestos están fuera de Prisma y respetan los identificadores enteros vigentes", () => {
  assert.match(read("prisma.config.ts"), /schema:\s*"prisma\/schema\.prisma"/);
  assert.doesNotMatch(active, /^(?:model|enum) Fianza/m);
  assert.doesNotMatch(proposed, /^\s*(?:generator\s+|url\s*=)/m);
  for (const name of ["Usuario", "Credito", "CreditoAbono"]) {
    for (const schema of [active, proposed]) assert.match(block(schema, name), /^id Int @id @default\(autoincrement\(\)\)/);
  }
  for (const schema of [active, proposed]) assert.match(block(schema, "CreditoAbono"), /\bcreditoId Int\b/);
  assert.match(block(proposed, "CreditoAbono"), /@@unique\(\[id, creditoId\]\)/);
});

test("fondo único en centavos, permiso denegado por defecto y certificación documental versionada", () => {
  assert.equal(block(proposed, "FianzaFondoId"), "CENTRAL_COP");
  const fund = block(proposed, "FianzaFondo");
  assert.match(fund, /^id FianzaFondoId @id/);
  assert.match(fund, /\bsaldoCentavos BigInt @default\(0\)/);
  assert.match(fund, /\bversionLibro BigInt @default\(0\)/);
  assert.match(fund, /\bcertificacionId String\? @unique/);
  assert.match(block(proposed, "FianzaPermiso"), /\bactivo Boolean @default\(false\)/);
  const certification = block(proposed, "FianzaCertificacion");
  for (const field of ["huellaSoporte", "huellaCorte", "corteAt", "venceAt", "versionLibro",
    "documentadoCentavos", "estimadoCentavos", "retenidoPagosCentavos", "retenidoAliadosCentavos",
    "disponibleCustodiaCentavos", "saldoConciliadoCentavos"]) assert.ok(certification.includes(field), field);
  assert.match(certification, /@@unique\(\[corteAt, revision\]\)/);
  for (const [, field, type] of proposed.matchAll(/(\w+Centavos)\s+(\w+)/g)) assert.equal(type, "BigInt", field);
  assert.doesNotMatch(proposed, /\b(?:Float|Decimal|Cascade|SetNull)\b/);
});

test("la operación, el asiento y la cobertura conservan identidades únicas y referencias restrictivas", () => {
  const operation = block(proposed, "FianzaOperacion");
  assert.match(operation, /id String @id @db\.Uuid/);
  assert.match(operation, /idempotencyKey String @unique/);
  for (const field of ["requestHash", "usuarioId", "motivo", "antes Json", "despues Json", "createdAt"]) {
    assert.ok(operation.includes(field), field);
  }
  const entry = block(proposed, "FianzaMovimiento");
  assert.match(entry, /^operacionId String @id/);
  assert.match(entry, /@@unique\(\[fondoId, versionLibro\]\)/);
  assert.match(block(proposed, "FianzaCobertura"), /^creditoId Int @id/);
  for (const model of ["FianzaEjecucion", "FianzaCobertura"]) {
    const body = block(proposed, model);
    for (const name of ["capital", "intereses", "fianza", "seguros", "otros"]) assert.ok(body.includes(name + "Centavos BigInt"));
    assert.doesNotMatch(body, /CreditoAbono|CajaMovimiento|Banco/);
  }
  for (const [, relation] of proposed.matchAll(/@relation\((.+)\)/g)) {
    assert.match(relation, /onDelete: Restrict, onUpdate: Restrict/);
  }
});

test("el abono y la orden de cierre se vinculan al mismo crédito sin coberturas ni versiones repetidas", () => {
  const payment = block(proposed, "FianzaAplicacionAbono");
  assert.match(payment, /\babonoId Int @unique/);
  assert.match(payment, /CreditoAbono @relation\(fields: \[abonoId, creditoId\], references: \[id, creditoId\]/);
  assert.match(payment, /@@unique\(\[recuperacionId, versionRecuperacion\]\)/);
  assert.match(block(proposed, "FianzaRecuperacion"), /^creditoId Int @id/);
  assert.deepEqual(block(proposed, "FianzaEstadoRecuperacion").split(/\s+/), ["MORA_FIANZA", "RECUPERADO_FIANZA"]);
  const release = block(proposed, "FianzaLiberacion");
  assert.match(release, /^creditoId Int @id/);
  assert.match(release, /operacionCierreId String @unique/);
  assert.match(release, /fields: \[operacionCierreId, creditoId\], references: \[operacionId, creditoId\]/);
  assert.match(release, /@default\(PENDIENTE\)/);
});
