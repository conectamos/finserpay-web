import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { createRegistry, applyClaimCommand } from "../lib/fianza-registry.ts";

const jiti = createJiti(import.meta.url, { fsCache: false });
const { validateHistoricalClaimPackage, checkVerifiedHistoricalClaimIdentities } =
  await jiti.import("../lib/fianza-registry-historical-import.ts");

function fixture() {
  const date = "2026-12-24";
  const seed = {
    id: "AFIANZAMOS-SYNTHETIC", source: "Prueba", asOf: "2026-12-22",
    lines: Array.from({ length: 44 }, (_, i) => ({
      row: i + 2, credit: i < 2 ? `FC-SYNTHETIC-${i + 1}` : String(i + 1).padStart(6, "0"),
      daysOverdue: 80, balance: 15000, overdue: 9000,
    })),
  };
  const pending = seed.lines.slice(0, 43);
  const excluded = seed.lines.at(-1).credit;
  const initial = createRegistry(seed, "Carga de prueba", date + "T08:00:00.000Z");
  const registry = applyClaimCommand(initial, {
    kind: "exclude", expectedVersion: 0, creditIds: [excluded], amounts: { [excluded]: 0 },
    reference: "CARTERA-SYNTHETIC-ID144", date, support: "Saldado en corte ficticio",
  }, "Operador local", date + "T10:00:00.000Z");
  const cross = {
    batchId: seed.id, asOf: date + "T09:00:00.000Z",
    rows: seed.lines.map((line, i) => ({
      credit: line.credit, linked: true, number: i < 2 ? null : String(i + 1),
      portfolioDays: i === 43 ? 0 : 100, portfolioBalance: i === 43 ? 0 : 20000,
      portfolioOverdue: i === 43 ? 0 : 10000,
      verifiedCapital: i === 43 ? 0 : i < 27 ? 12000 : null,
      informativeCapital: i === 43 ? 0 : 12000, status: "Prueba", notes: [],
    })),
  };
  const selection = {
    batchId: seed.id, asOf: date + "T11:00:00.000Z", rollback: "ROLLBACK",
    rows: pending.map((line, i) => ({
      credit: line.credit, creditId: i + 101, row: line.row,
      number: cross.rows[i].number, portfolioDays: cross.rows[i].portfolioDays,
      portfolioBalance: cross.rows[i].portfolioBalance, portfolioOverdue: cross.rows[i].portfolioOverdue,
    })),
    selected: pending.slice(0, 40).map(line => line.credit),
  };
  return { seed, registry, cross, selection };
}

test("concilia las 44 filas, preserva la exclusión y reporta solo capital verificado", () => {
  const input = fixture();
  const before = JSON.stringify(input);
  const value = validateHistoricalClaimPackage(input);
  assert.equal(value.metadata.pending, 43);
  assert.equal(value.metadata.excluded, 1);
  assert.equal(value.metadata.selected, 40);
  assert.equal(value.metadata.contractualFolios, 2);
  assert.equal(value.metadata.capitalVerifiedCount, 27);
  assert.equal(value.metadata.capitalUnverifiedCount, 16);
  assert.equal(value.metadata.capitalVerifiedCents, 27 * 12000);
  assert.equal(value.metadata.verifiedIdentities, 0);
  assert.equal(value.metadata.historicalIdentityCandidates, 44);
  assert.equal(JSON.stringify(input), before);
  assert.deepEqual(checkVerifiedHistoricalClaimIdentities(value, { ...value.historicalIds }), { ...value.historicalIds });
});

test("rechaza cambios de origen, corte, historial, selección e identidades antes de importar", () => {
  for (const change of [
    input => input.seed.lines[0].balance++,
    input => input.registry.history.pop(),
    input => input.cross.rows[0].number = "4567",
    input => input.cross.rows.at(-1).portfolioBalance = 1,
    input => input.selection.rollback = "COMMIT",
    input => input.selection.rows[0].portfolioBalance++,
    input => input.selection.rows[0].creditId = input.selection.rows[1].creditId,
    input => input.selection.selected[0] = input.selection.selected[1],
    input => input.selection.selected[0] = input.seed.lines.at(-1).credit,
  ]) {
    const input = fixture();
    change(input);
    assert.throws(() => validateHistoricalClaimPackage(input));
  }
  const value = validateHistoricalClaimPackage(fixture());
  const confirmed = { ...value.historicalIds };
  const firstCredit = value.registry.batch.lines[0].credit;
  assert.throws(() => checkVerifiedHistoricalClaimIdentities(value, { ...confirmed, [firstCredit]: 999 }));
  delete confirmed[firstCredit];
  assert.throws(() => checkVerifiedHistoricalClaimIdentities(value, confirmed));
});
