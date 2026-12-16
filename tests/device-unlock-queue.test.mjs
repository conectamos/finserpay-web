import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { loadReissueModule as load } from "./credit-approval-reissue-fixture.mjs";

const db = new PGlite();
const calls = { queries: [], unlocks: [], writes: [] };
const credits = new Map();
let responses = [];
const sql = async (strings, ...values) => {
  const query = strings.reduce((text, segment, i) => text + (i ? "$" + i : "") + segment, "");
  return (await db.query(query, values)).rows;
};
function unchanged(where) {
  const credit = credits.get(where.id);
  return credit && where.deviceUid === credit.deviceUid && where.updatedAt === credit.updatedAt &&
    where.bloqueoRobo === credit.bloqueoRobo && where.estado.not !== credit.estado;
}
const prisma = {
  $queryRaw: sql, $executeRaw: sql,
  $transaction: run => run(prisma),
  credito: {
    findUnique: async ({ where, select }) => {
      assert.ok(select.contratoSnapshot && select.equipoMarca && select.deviceUid);
      return credits.get(where.id);
    },
    findFirst: async ({ where }) => unchanged(where) ? { id: where.id } : null,
    update: async data => {
      if (!unchanged(data.where)) throw new Error("Credit changed");
      calls.writes.push(data);
    },
  },
};
const queue = load("lib/device-unlock-queue.ts", {
  "@/lib/prisma": { default: prisma },
  "@/lib/ally-payments-core": load("lib/ally-payments-core.ts"),
  "@/lib/credit-import-flags": load("lib/credit-import-flags.ts"),
  "@/lib/credit-abono-audit": { ensureCreditAbonoAuditColumns: async () => {} },
  "@/lib/credit-payment-plan": {
    buildCreditPaymentPlan: ({ planCapitalVigente }) => ({ estadoPago: planCapitalVigente || "AL_DIA" }),
  },
  "@/lib/credit-factory": { resolveCreditState: () => "GENERADO" },
  "@/lib/equality-device-meta": load("lib/equality-device-meta.ts"),
  "@/lib/equality-zero-touch": {
    isEqualityConfigured: () => true, isEqualityApiError: () => false,
    normalizeEqualityDeviceUid: value => String(value ?? "").replace(/\s+/g, ""),
    queryEqualityDevices: async (uid, { signal }) => {
      calls.queries.push(uid);
      assert.ok(signal instanceof AbortSignal);
      const payload = responses.shift();
      if (payload instanceof Error) throw payload;
      return typeof payload === "function" ? payload() : payload;
    },
    unlockEqualityDevice: async (uid, { signal }) => {
      assert.ok(signal instanceof AbortSignal);
      calls.unlocks.push(uid);
      return { resultCode: "SUCCESS" };
    },
  },
}, { AbortSignal, setTimeout: callback => callback() });

before(async () => {
  await db.exec(`
    CREATE TABLE "Credito" ("id" int PRIMARY KEY, "equipoMarca" text, "contratoSnapshot" jsonb);
    CREATE TABLE "CreditoAbono" ("id" int PRIMARY KEY, "creditoId" int, valor float, estado text, "anuladoAt" timestamp, "fechaAbono" timestamp DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE "WompiPaymentIntent" (
      "id" int PRIMARY KEY, "creditoId" int, "processedAbonoId" int, "reference" text,
      "processedAt" timestamp, "updatedAt" timestamp, "status" text, currency text DEFAULT 'COP', "amountInCents" int DEFAULT 1000000
    );
  `);
  await queue.ensureDeviceUnlockCommandTable();
});
beforeEach(async () => {
  await db.exec('TRUNCATE "DeviceUnlockCommand", "WompiPaymentIntent", "CreditoAbono", "Credito" RESTART IDENTITY');
  credits.clear();
  for (const list of Object.values(calls)) list.length = 0;
  responses = [];
});
after(async () => db.close());

async function seed(id, extra = {}) {
  const credit = {
    id, bloqueoRobo: false, estado: "GENERADO", updatedAt: new Date(), equipoMarca: "Samsung", contratoSnapshot: { equipo: { plataforma: "ANDROID" } },
    deviceUid: "TEST-" + id, abonos: [{ valor: 10000 }], ...extra,
  };
  credits.set(id, credit);
  await sql`INSERT INTO "Credito" VALUES (${id}, ${credit.equipoMarca}, ${JSON.stringify(credit.contratoSnapshot)}::jsonb)`;
  await sql`INSERT INTO "CreditoAbono" VALUES (${id}, ${id}, 10000, 'ACTIVO', NULL)`;
  await sql`INSERT INTO "WompiPaymentIntent" VALUES (${id}, ${id}, ${id}, 'FP-QA',
    CURRENT_TIMESTAMP - ${id} * INTERVAL '1 hour', CURRENT_TIMESTAMP, 'APPROVED')`;
  return { creditoId: id, commandKey: "WOMPI:" + id + ":" + id, source: "WOMPI" };
}

const iphone = { equipoMarca: "Apple", contratoSnapshot: { equipo: { plataforma: "IPHONE" } } };
const device = (stateInfo, fields = {}) => ({
  deviceResponseList: [{ deviceUid: "TEST-1", stateInfo, ...fields }],
});

const idle = () => device("Idle", { transitionState: "Ready For Use", transitionQueue: ["Ready For Use"] });

test("un equipo liberado queda en revisión desde la primera lectura y el mismo abono no lo reactiva", async () => {
  const options = { ...await seed(1), source: "MANUAL_PAYMENT", commandKey: "MANUAL_PAYMENT:1:1" };
  const command = await queue.enqueueUnlockForCurrentCredit(options);
  responses = [device("Released")];
  const result = await queue.processDeviceUnlockCommand(command.id);
  assert.equal(result.status, "REVIEW_REQUIRED");
  assert.equal(result.reason, "DEVICE_RELEASED");
  assert.equal(result.confirmed, false);
  assert.equal(await queue.enqueueUnlockForCurrentCredit(options), null);
  await sql`UPDATE "DeviceUnlockCommand" SET "nextAttemptAt" = CURRENT_TIMESTAMP`;
  assert.equal((await queue.processPendingDeviceUnlockCommands()).processed, 0);
  assert.equal((await queue.processDeviceUnlockCommand(command.id)).status, "BUSY");
  const [row] = await sql`SELECT * FROM "DeviceUnlockCommand"`;
  assert.equal(row.status, "REVIEW_REQUIRED");
  assert.equal(row.attempts, 1);
  assert.equal(row.confirmedAt, null);
  assert.match(row.lastError, /liberado/i);
  assert.deepEqual(row.remotePayload, device("Released"));
  assert.deepEqual(calls, { queries: ["TEST-1"], unlocks: [], writes: [] });
});

test("Idle con activación pendiente admite tres intentos y queda fuera de la recuperación Wompi", async () => {
  const options = await seed(1);
  await queue.enqueueUnlockForCurrentCredit(options);
  for (let attempt = 1; attempt <= 3; attempt++) {
    await sql`UPDATE "DeviceUnlockCommand" SET "nextAttemptAt" = CURRENT_TIMESTAMP`;
    responses = [idle()];
    const batch = await queue.processPendingDeviceUnlockCommands();
    assert.equal(batch.processed, 1);
    assert.equal(batch.retry, attempt < 3 ? 1 : 0);
    assert.equal(batch.reviewRequired, attempt === 3 ? 1 : 0);
    assert.equal(batch.confirmed + batch.cancelled, 0);
    assert.equal(calls.queries.length, attempt);
    assert.equal(await queue.enqueueUnlockForCurrentCredit(options), null);
    assert.equal((await queue.recoverRecentApprovedWompiUnlockCommands()).checked, 0);
    assert.equal((await queue.processPendingDeviceUnlockCommands()).processed, 0);
  }
  const [row] = await sql`SELECT * FROM "DeviceUnlockCommand"`;
  assert.equal(row.status, "REVIEW_REQUIRED");
  assert.equal(row.attempts, 3);
  assert.equal(row.confirmedAt, null);
  assert.match(row.lastError, /inactivo/i);
  assert.deepEqual(row.remotePayload, idle());
  assert.equal(calls.unlocks.length + calls.writes.length, 0);
});

test("las órdenes antiguas de inactivos y liberados salen de la cola con una nueva lectura válida", async () => {
  for (const [id, attempts, state, reason] of [
    [1, 3650, "Idle", "DEVICE_INACTIVE"], [2, 308, "Released", "DEVICE_RELEASED"],
    [3, 3, "DEVICE_INACTIVE", "DEVICE_INACTIVE"],
  ]) {
    const options = await seed(id);
    const command = await queue.enqueueUnlockForCurrentCredit(id === 2 ?
      { ...options, source: "MANUAL_PAYMENT", commandKey: "MANUAL_PAYMENT:2:2" } : options);
    await sql`UPDATE "DeviceUnlockCommand" SET status='RETRY', attempts=${attempts} WHERE id=${command.id}`;
    responses = [id === 1 ? idle() : device(state, { deviceUid: "TEST-" + id })];
    const result = await queue.processDeviceUnlockCommand(command.id);
    assert.equal(result.status, "REVIEW_REQUIRED");
    assert.equal(result.reason, reason);
  }
  assert.equal((await queue.processPendingDeviceUnlockCommands()).processed, 0);
  assert.deepEqual(calls, { queries: ["TEST-1", "TEST-2", "TEST-3"], unlocks: [], writes: [] });
});

test("si se activa dentro del plazo solo se confirma con el nuevo estado verificado", async () => {
  const command = await queue.enqueueUnlockForCurrentCredit(await seed(1));
  responses = [idle(), device("Active")];
  assert.equal((await queue.processDeviceUnlockCommand(command.id)).status, "RETRY");
  assert.equal(calls.writes.length, 0);
  await sql`UPDATE "DeviceUnlockCommand" SET "nextAttemptAt" = CURRENT_TIMESTAMP`;
  assert.equal((await queue.processDeviceUnlockCommand(command.id)).status, "CONFIRMED");
  assert.equal(calls.unlocks.length, 0);
  assert.equal(calls.writes.length, 1);
});

test("el cambio de estado tras un envío detiene las consultas y evita una confirmación falsa", async () => {
  for (const [id, state] of [[1, "Device-Released"], [2, "Inactive"]]) {
    const command = await queue.enqueueUnlockForCurrentCredit(await seed(id));
    await sql`UPDATE "DeviceUnlockCommand" SET attempts=2 WHERE id=${command.id}`;
    const fields = { deviceUid: "TEST-" + id };
    responses = [device("Locked", fields), device(state, fields), device("Active", fields)];
    assert.equal((await queue.processDeviceUnlockCommand(command.id)).status, "REVIEW_REQUIRED");
    assert.equal(responses.length, 1);
  }
  assert.equal(calls.unlocks.length, 2);
  assert.equal(calls.writes.length, 0);
});

test("una consulta vencida no reactiva, confirma ni envía tras la revisión de un intento más reciente", async () => {
  for (const [id, state] of [[1, "Locked"], [2, "Active"], [3, "Idle"], [4, null]]) {
    const command = await queue.enqueueUnlockForCurrentCredit(await seed(id));
    const fields = { deviceUid: "TEST-" + id };
    responses = [async () => {
      await sql`UPDATE "DeviceUnlockCommand" SET "lastAttemptAt"=now() - INTERVAL '6 minutes' WHERE id=${command.id}`;
      const result = await queue.processDeviceUnlockCommand(command.id);
      assert.equal(result.status, "REVIEW_REQUIRED");
      if (!state) throw new Error("timeout");
      return device(state, fields);
    }, device("Released", fields)];
    assert.equal((await queue.processDeviceUnlockCommand(command.id)).status, "BUSY");
    const [row] = await sql`SELECT * FROM "DeviceUnlockCommand" WHERE id=${command.id}`;
    assert.equal(row.status, "REVIEW_REQUIRED");
    assert.equal(row.attempts, 2);
    assert.deepEqual(row.remotePayload, device("Released", fields));
  }
  assert.equal(calls.unlocks.length + calls.writes.length, 0);
});

test("una orden antigua no convierte un error temporal en una revisión por inactividad", async () => {
  const options = { ...await seed(1), source: "EFECTY", commandKey: "EFECTY:1:1" };
  const command = await queue.enqueueUnlockForCurrentCredit(options);
  await sql`UPDATE "DeviceUnlockCommand" SET attempts=99, "remotePayload"=${JSON.stringify(idle())}::jsonb`;
  responses = [new Error("timeout"), device("Inactive")];
  assert.equal((await queue.processDeviceUnlockCommand(command.id)).status, "RETRY");
  await sql`UPDATE "DeviceUnlockCommand" SET "nextAttemptAt"=CURRENT_TIMESTAMP`;
  assert.equal((await queue.processDeviceUnlockCommand(command.id)).status, "REVIEW_REQUIRED");
  assert.equal(await queue.enqueueUnlockForCurrentCredit(options), null);
  assert.equal((await queue.processPendingDeviceUnlockCommands()).processed, 0);
  assert.deepEqual(calls, { queries: ["TEST-1", "TEST-1"], unlocks: [], writes: [] });
});

test("una revisión no bloquea otro pago válido del mismo equipo", async () => {
  const options = await seed(1);
  const command = await queue.enqueueUnlockForCurrentCredit(options);
  await sql`UPDATE "DeviceUnlockCommand" SET attempts=2`;
  responses = [device("Idle"), device("Locked"), device("Active")];
  assert.equal((await queue.processDeviceUnlockCommand(command.id)).status, "REVIEW_REQUIRED");
  await sql`INSERT INTO "CreditoAbono" VALUES (2, 1, 10000, 'ACTIVO', NULL)`;
  await queue.enqueueUnlockForCurrentCredit({ ...options, source: "EFECTY", commandKey: "EFECTY:1:2" });
  assert.equal((await queue.processPendingDeviceUnlockCommands()).confirmed, 1);
  assert.equal(calls.unlocks.length, 1);
  assert.equal(calls.writes.length, 1);
});

test("una orden posterior no desplaza a la anterior fuera del lote de reintentos", async () => {
  for (let id = 1; id <= 20; id++) {
    await seed(id, iphone);
    for (const hours of [1, 2]) {
      await sql`INSERT INTO "DeviceUnlockCommand"
        ("commandKey", "creditoId", "deviceUid", "source", "status", "nextAttemptAt")
        VALUES (${"TEST:" + id + ":" + hours}, ${id}, ${"TEST-" + id}, 'WOMPI', 'RETRY',
                CURRENT_TIMESTAMP - ${hours} * INTERVAL '1 hour')`;
    }
  }
  for (const expected of [20, 20, 0]) {
    const result = await queue.processPendingDeviceUnlockCommands({ limit: 20 });
    assert.equal(result.cancelled, expected);
    assert.equal(result.busy, 0);
  }
  assert.deepEqual(calls, { queries: [], unlocks: [], writes: [] });
});

test("26 reintentos históricos de iPhone quedan sin confirmar, sin tocar créditos ni llamar a Trustonic", async () => {
  for (let id = 1; id <= 26; id++) {
    const options = await seed(id, iphone);
    const credit = credits.get(id);
    assert.equal(await queue.enqueueDeviceUnlockCommand({ ...options, ...credit }), null);
    assert.equal(await queue.enqueueUnlockForCurrentCredit(options), null);
    const remote = { deviceResponseList: [{ deviceUid: credit.deviceUid, resultCode: "DEVICE_UID_NOT_FOUND" }] };
    await sql`INSERT INTO "DeviceUnlockCommand" ("commandKey","creditoId","deviceUid","source","status","remotePayload")
      VALUES (${options.commandKey}, ${id}, ${credit.deviceUid}, 'WOMPI', 'RETRY', ${JSON.stringify(remote)}::jsonb)`;
  }
  assert.equal((await queue.processPendingDeviceUnlockCommands()).cancelled, 20);
  assert.equal((await queue.processPendingDeviceUnlockCommands()).cancelled, 6);
  assert.equal((await queue.processPendingDeviceUnlockCommands()).processed, 0);
  const rows = await sql`SELECT * FROM "DeviceUnlockCommand"`;
  assert.equal(rows.length, 26);
  assert.ok(rows.every(row => row.status === "CANCELLED" && row.confirmedAt === null &&
    row.remotePayload.deviceResponseList[0].resultCode === "DEVICE_UID_NOT_FOUND" &&
    row.lastError.includes("iPhone")));
  assert.deepEqual(calls, { queries: [], unlocks: [], writes: [] });
});

test("la recuperación filtra iPhone y Apple antes del límite y conserva la prioridad del contrato", async () => {
  const scenarios = [iphone, { contratoSnapshot: null, equipoMarca: "Apple iPhone" }, { equipoMarca: "Apple" }];
  for (const [index, fields] of scenarios.entries()) {
    const id = index + 1;
    await seed(id, fields);

  }
  const recovery = await queue.recoverRecentApprovedWompiUnlockCommands({ limit: 1 });
  assert.equal(recovery.enqueued, 1);
  assert.equal((await sql`SELECT "creditoId" FROM "DeviceUnlockCommand"`)[0].creditoId, 3);
  assert.equal((await queue.recoverRecentApprovedWompiUnlockCommands()).checked, 0);
});

test("una revisión reciente no convierte en elegible un pago histórico sin fecha de procesamiento", async () => {
  await seed(1);
  await seed(2);
  await sql`UPDATE "WompiPaymentIntent" SET "processedAt"=NULL, "updatedAt"=CURRENT_TIMESTAMP`;
  await sql`UPDATE "CreditoAbono" SET "fechaAbono"=CURRENT_TIMESTAMP - INTERVAL '45 days' WHERE id=1`;
  const recovery = await queue.recoverRecentApprovedWompiUnlockCommands();
  assert.equal(recovery.checked, 1);
  assert.equal(recovery.enqueued, 1);
  assert.deepEqual((await sql`SELECT "creditoId" FROM "DeviceUnlockCommand"`).map(x => x.creditoId), [2]);
  assert.deepEqual(calls, { queries: [], unlocks: [], writes: [] });
});

test("un abono anulado o eliminado no permite ejecutar ni recuperar una orden", async () => {
  for (const id of [1, 2, 3, 4, 5]) {
    const order = await queue.enqueueUnlockForCurrentCredit(await seed(id));
    if (id === 1) await sql`UPDATE "CreditoAbono" SET estado='ANULADO' WHERE id=1`;
    if (id === 2) await sql`UPDATE "CreditoAbono" SET "anuladoAt"=now() WHERE id=2`;
    if (id === 3) await sql`DELETE FROM "CreditoAbono" WHERE id=3`;
    if (id === 4) await sql`UPDATE "WompiPaymentIntent" SET status='DECLINED' WHERE id=4`;
    if (id === 5) await sql`UPDATE "CreditoAbono" SET valor=9999 WHERE id=5`;
    assert.equal((await queue.processDeviceUnlockCommand(order.id)).reason, "PAYMENT_INACTIVE");
  }
  await sql`DELETE FROM "DeviceUnlockCommand"`;
  assert.equal((await queue.recoverRecentApprovedWompiUnlockCommands()).enqueued, 0);
  assert.equal(calls.queries.length + calls.writes.length + calls.unlocks.length, 0);
});

test("una reversión durante la consulta o antes de guardar detiene la orden", async () => {
  for (const id of [1, 2]) {
    const order = await queue.enqueueUnlockForCurrentCredit(await seed(id));
    responses = [async () => {
      await sql`UPDATE "CreditoAbono" SET estado='ANULADO' WHERE id=${id}`;
      return device(id === 1 ? "Locked" : "Active", { deviceUid: "TEST-" + id });
    }];
    assert.equal((await queue.processDeviceUnlockCommand(order.id)).reason, "PAYMENT_INACTIVE");
  }
  assert.equal(calls.writes.length + calls.unlocks.length, 0);
});

test("dos abonos del mismo equipo se serializan y el segundo vuelve a consultar", async () => {
  const options = await seed(1);
  const first = await queue.enqueueUnlockForCurrentCredit(options);
  await sql`INSERT INTO "CreditoAbono" VALUES (2, 1, 10000, 'ACTIVO', NULL)`;
  await sql`INSERT INTO "WompiPaymentIntent" VALUES (2, 1, 2, 'FP-QA2', now(), now(), 'APPROVED')`;
  const second = await queue.enqueueUnlockForCurrentCredit({ ...options, commandKey: "WOMPI:2:2" });
  responses = [device("Locked"), device("Active"), device("Active")];
  const both = await Promise.all([first, second].map(x => queue.processDeviceUnlockCommand(x.id)));
  assert.deepEqual(both.map(x => x.status), ["CONFIRMED", "BUSY"]);
  assert.equal((await queue.processDeviceUnlockCommand(second.id)).status, "CONFIRMED");
  assert.equal(calls.unlocks.length, 1);
});

test("una orden sin identidad inicial no se asigna a un equipo futuro", async () => {
  const options = await seed(1, { deviceUid: "" });
  assert.equal(await queue.enqueueUnlockForCurrentCredit(options), null);
  await sql`INSERT INTO "DeviceUnlockCommand" ("commandKey","creditoId","deviceUid","source")
    VALUES ('WOMPI:1:1', 1, '', 'WOMPI')`;
  credits.get(1).deviceUid = "TEST-1";
  assert.equal((await queue.processDeviceUnlockCommand(1)).reason, "DEVICE_CHANGED");
  assert.equal(calls.queries.length, 0);
});

test("un Android no localizado conserva un reintento sin enviar orden, incluso si llega otro aviso", async () => {
  const options = await seed(1);
  const command = await queue.enqueueUnlockForCurrentCredit(options);
  responses = [device(null, { resultCode: "DEVICE_UID_NOT_FOUND" })];
  const result = await queue.processDeviceUnlockCommand(command.id);
  assert.equal(result.status, "RETRY");
  assert.match(result.reason, /DEVICE_UID_NOT_FOUND/);
  assert.equal(await queue.enqueueUnlockForCurrentCredit(options), null);
  const [row] = await sql`SELECT * FROM "DeviceUnlockCommand"`;
  assert.equal(row.status, "RETRY");
  assert.equal(row.attempts, 1);
  assert.equal((await queue.processPendingDeviceUnlockCommands()).processed, 0);
  assert.deepEqual(calls, { queries: ["TEST-1"], unlocks: [], writes: [] });
});

test("Android bloqueado, transición y confirmación verificadas con una única orden concurrente", async () => {
  const options = await seed(1);
  const command = await queue.enqueueUnlockForCurrentCredit(options);
  responses = [device("LOCKED"), device("Active", { transitionQueue: ["UNLOCK"] }),
    { dataResponse: device("Ready_for_use") }];
  const results = await Promise.all([queue.processDeviceUnlockCommand(command.id), queue.processDeviceUnlockCommand(command.id)]);
  assert.deepEqual(results.map(result => result.status).sort(), ["BUSY", "CONFIRMED"]);
  assert.deepEqual(calls.unlocks, ["TEST-1"]);
  assert.equal(calls.queries.length, 3);
  assert.equal(calls.writes.length, 1);
  assert.equal(calls.writes[0].data.bloqueoMora, false);
  assert.equal(await queue.enqueueUnlockForCurrentCredit(options), null);
  const [row] = await sql`SELECT * FROM "DeviceUnlockCommand"`;
  assert.equal(row.status, "CONFIRMED");
  assert.ok(row.confirmedAt);
});

test("si el Android ya está activo, o hay una transición, no se repite el desbloqueo", async () => {
  for (const id of [1, 2]) {
    const command = await queue.enqueueUnlockForCurrentCredit(await seed(id));
    responses = id === 1 ? [device("Active")] : [
      device("Locked", { deviceUid: "TEST-2", transitionState: "Pending" }),
      device("Unlocked", { deviceUid: "TEST-2" }),
    ];
    assert.equal((await queue.processDeviceUnlockCommand(command.id)).confirmed, true);
  }
  assert.equal(calls.unlocks.length, 0);
  assert.equal(calls.writes.length, 2);
});

test("sin identidad válida, sin estado, con error o con respuesta ambigua no se envía ni confirma una orden", async () => {
  const options = await seed(1);
  const command = await queue.enqueueUnlockForCurrentCredit(options);
  const invalid = [null, new Error("timeout"), device("Not active"), device("Not locked"), device(null),
    device("Active", { deviceUid: "OTHER" }), device("Locked", { deviceUid: null }),
    device("Active", { resultCode: "DEVICE_UID_NOT_FOUND" }),
    device("Not Released"), device("Idle", { deviceUid: "OTHER" }),
    device("Released", { resultCode: "DEVICE_UID_NOT_FOUND" }),
    { resultCode: "ERROR", ...device("Inactive") },
    { deviceResponseList: [...device("Active").deviceResponseList, {}] }];
  for (const response of invalid) {
    await sql`UPDATE "DeviceUnlockCommand" SET "nextAttemptAt" = CURRENT_TIMESTAMP`;
    responses = [response];
    assert.equal((await queue.processDeviceUnlockCommand(command.id)).status, "RETRY");
  }
  assert.equal(calls.queries.length, invalid.length);
  assert.equal(calls.unlocks.length + calls.writes.length, 0);
});

test("si la consulta posterior a la orden devuelve otro equipo, el crédito queda sin confirmar", async () => {
  const command = await queue.enqueueUnlockForCurrentCredit(await seed(1));
  responses = [device("Locked"), device("Active", { deviceUid: "OTHER" })];
  assert.equal((await queue.processDeviceUnlockCommand(command.id)).status, "RETRY");
  assert.equal(calls.unlocks.length, 1);
  assert.equal(calls.writes.length, 0);
});

test("un reporte de robo durante la consulta impide enviar una orden o guardar la confirmación", async () => {
  for (const id of [1, 2]) {
    const command = await queue.enqueueUnlockForCurrentCredit(await seed(id));
    responses = [() => {
      credits.get(id).bloqueoRobo = true;
      return device(id === 1 ? "Locked" : "Active", { deviceUid: "TEST-" + id });
    }];
    assert.equal((await queue.processDeviceUnlockCommand(command.id)).status, "RETRY");
    await sql`UPDATE "DeviceUnlockCommand" SET "nextAttemptAt" = CURRENT_TIMESTAMP`;
    assert.equal((await queue.processDeviceUnlockCommand(command.id)).reason, "ROBBERY_LOCK_ACTIVE");
  }
  assert.equal(calls.unlocks.length + calls.writes.length, 0);
  assert.equal(calls.queries.length, 2);
});

test("se vuelven a verificar robo, mora, importación y dispositivo al consumir la cola", async () => {
  const scenarios = [
    [{ bloqueoRobo: true }, "ROBBERY_LOCK_ACTIVE"],
    [{ estado: "ANULADO" }, "CREDIT_CANCELLED"],
    [{ planCapitalVigente: "MORA" }, "CREDIT_IN_MORA"],
    [{ contratoSnapshot: { origen: "IMPORTACION_MASIVA" } }, "MASS_IMPORTED_CREDIT"],
    [{ deviceUid: "OTRO" }, "DEVICE_CHANGED"],
    [{ deviceUid: null }, "DEVICE_UID_MISSING"],
    [iphone, "IPHONE_NOT_APPLICABLE"],
  ];
  for (const [index, [fields, reason]] of scenarios.entries()) {
    const id = index + 1;
    const command = await queue.enqueueUnlockForCurrentCredit(await seed(id));
    Object.assign(credits.get(id), fields);
    assert.equal((await queue.processDeviceUnlockCommand(command.id)).reason, reason);
  }
  assert.deepEqual(calls, { queries: [], unlocks: [], writes: [] });
});
