import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  resolveRedescuentoPercentageByPlatform,
} from "../lib/aliados.ts";
import {
  commercialTotals,
  filterAllies,
  formatPercent,
  redescuentoPorPlataforma,
} from "../app/dashboard/aliados/ally-directory-data.ts";

const schema = readFileSync(
  new URL("../prisma/schema.prisma", import.meta.url),
  "utf8"
);
const aliadosLib = readFileSync(
  new URL("../lib/aliados.ts", import.meta.url),
  "utf8"
);
const aliadosApi = readFileSync(
  new URL("../app/api/aliados/admin/route.ts", import.meta.url),
  "utf8"
);
const aliadosUi = readFileSync(
  new URL("../app/dashboard/aliados/ally-panels.tsx", import.meta.url),
  "utf8"
);
const cartera = readFileSync(
  new URL("../app/dashboard/cartera/page.tsx", import.meta.url),
  "utf8"
);
const predeploy = readFileSync(
  new URL("../scripts/railway-predeploy.mjs", import.meta.url),
  "utf8"
);
const rediscountMigration = readFileSync(
  new URL("../scripts/ensure-aliado-redescuento-schema.mjs", import.meta.url),
  "utf8"
);
const dockerfile = readFileSync(
  new URL("../Dockerfile", import.meta.url),
  "utf8"
);

test("resuelve porcentajes distintos para Android y iPhone", () => {
  const settings = {
    redescuentoAndroidPorcentaje: 12.5,
    redescuentoIphonePorcentaje: 27.25,
    redescuentoPorcentaje: 10,
  };

  assert.equal(
    resolveRedescuentoPercentageByPlatform(settings, "ANDROID"),
    12.5
  );
  assert.equal(
    resolveRedescuentoPercentageByPlatform(settings, "IPHONE"),
    27.25
  );
});

test("la migracion conserva el porcentaje anterior en ambas plataformas", () => {
  const legacy = { redescuentoPorcentaje: 18.75 };

  assert.equal(
    resolveRedescuentoPercentageByPlatform(legacy, "ANDROID"),
    18.75
  );
  assert.equal(
    resolveRedescuentoPercentageByPlatform(legacy, "IPHONE"),
    18.75
  );
  assert.match(
    aliadosLib,
    /"redescuentoAndroidPorcentaje"\s*=\s*COALESCE\([\s\S]{0,180}"redescuentoPorcentaje"/
  );
  assert.match(
    aliadosLib,
    /"redescuentoIphonePorcentaje"\s*=\s*COALESCE\([\s\S]{0,180}"redescuentoPorcentaje"/
  );
  assert.match(
    rediscountMigration,
    /"redescuentoAndroidPorcentaje"\s*=\s*COALESCE\([\s\S]{0,180}"redescuentoPorcentaje"/
  );
  assert.match(
    rediscountMigration,
    /"redescuentoIphonePorcentaje"\s*=\s*COALESCE\([\s\S]{0,180}"redescuentoPorcentaje"/
  );
});

test("Railway migra el redescuento antes de iniciar la aplicacion", () => {
  assert.match(predeploy, /ensure-aliado-redescuento-schema\.mjs/);
  assert.match(dockerfile, /ensure-aliado-redescuento-schema\.mjs/);
  assert.match(
    rediscountMigration,
    /ALTER COLUMN "redescuentoAndroidPorcentaje" SET NOT NULL/
  );
  assert.match(
    rediscountMigration,
    /ALTER COLUMN "redescuentoIphonePorcentaje" SET NOT NULL/
  );
});

test("un credito historico sin plataforma conserva el porcentaje legado", () => {
  assert.equal(
    resolveRedescuentoPercentageByPlatform(
      {
        redescuentoAndroidPorcentaje: 8,
        redescuentoIphonePorcentaje: 22,
        redescuentoPorcentaje: 15,
      },
      null
    ),
    15
  );
});

test("el directorio conserva el cero por plataforma y el valor legado cuando falta uno", () => {
  const ally = { redescuentoAndroidPorcentaje: 0, redescuentoPorcentaje: 18.75 };

  assert.equal(resolveRedescuentoPercentageByPlatform(ally, "ANDROID"), 0);
  assert.equal(redescuentoPorPlataforma(ally, "android"), 0);
  assert.equal(redescuentoPorPlataforma(ally, "iphone"), 18.75);
  assert.equal(formatPercent(0), "0");
  assert.equal(formatPercent(12.25), "12,25");
});

test("la tabla filtra por nombre o código sin cambiar los indicadores comerciales", () => {
  const allies = [
    { nombre: "Distribuidora Ñandú", codigo: "DN-042", activo: true, totalSedes: 3, totalCreditos: 65, totalRecaudos: 15 },
    { nombre: "Red de prueba", codigo: "DN-104", activo: false, totalSedes: 1, totalCreditos: 8, totalRecaudos: 2 },
    { nombre: "Celulares de prueba", codigo: null, activo: true, totalSedes: 0, totalCreditos: 0, totalRecaudos: 0 },
  ];

  assert.deepEqual(filterAllies(allies, "  nandu ", "todos"), [allies[0]]);
  assert.deepEqual(filterAllies(allies, "dn-", "inactivos"), [allies[1]]);
  assert.deepEqual(filterAllies(allies, "dn-042", "inactivos"), []);
  assert.deepEqual(filterAllies(allies, "", "todos"), allies);
  assert.deepEqual(commercialTotals(allies), { active: 2, sites: 4, credits: 73, receipts: 17 });
});

test("modelo, API y formulario exponen los dos porcentajes", () => {
  for (const source of [schema, aliadosApi, aliadosUi]) {
    assert.match(source, /redescuentoAndroidPorcentaje/);
    assert.match(source, /redescuentoIphonePorcentaje/);
  }

  assert.match(aliadosUi, /Android \(%\)/);
  assert.match(aliadosUi, /iPhone \(%\)/);
});

test("cartera escoge el porcentaje segun la plataforma congelada del credito", () => {
  assert.match(cartera, /resolveAllyPaymentPlatform\(/);
  assert.match(cartera, /resolveRedescuentoPercentageByPlatform\(/);
  assert.match(cartera, /credito\.contratoSnapshot/);
});
