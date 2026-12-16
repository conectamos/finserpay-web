import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import test from "node:test";
import { loadReissueModule as load } from "./credit-approval-reissue-fixture.mjs";

const sandbox = "https://sandbox.wompi.co/v1";
const publicKey = "pub_test_fixture";
const privateKey = "prv_test_fixture";
const integrity = "test_integrity_fixture";
const input = {
  amountInCents: 15_450_000, customerEmail: "qa@example.invalid",
  nequiPhone: "3991111111", reference: "FP-NEQUI-TEST",
};
const merchant = {
  presigned_acceptance: { acceptance_token: "terms", permalink: "https://example.invalid/terms" },
  presigned_personal_data_auth: { acceptance_token: "privacy", permalink: "https://example.invalid/privacy" },
};
const approval = {
  id: "qa-tx", reference: input.reference, status: "APPROVED", payment_method_type: "NEQUI",
  currency: "COP", amount_in_cents: input.amountInCents,
};

function sandboxClient(results, overrides = {}) {
  const requests = [];
  const env = {
    WOMPI_PUBLIC_KEY: publicKey, WOMPI_PRIVATE_KEY: privateKey, WOMPI_INTEGRITY_SECRET: integrity,
    ...overrides,
  };
  const client = load("lib/wompi.ts", { "node:crypto": crypto }, {
    process: { env }, AbortSignal,
    fetch: async (url, options) => {
      requests.push({ url, ...options });
      const next = results.shift();
      if (next instanceof Error) throw next;
      assert.ok(next, "Solicitud inesperada");
      return Response.json(next.body ?? { data: next }, { status: next.http ?? 200 });
    },
  });
  return { client, requests };
}

test("Nequi obtiene ambos tokens por /merchants/info y hace una única solicitud de cobro firmada", async () => {
  const { client, requests } = sandboxClient([merchant, approval]);
  assert.deepEqual(await client.createWompiNequiTransaction(input), approval);
  assert.equal(requests.length, 2);
  const [info, payment] = requests;
  assert.equal(info.url, sandbox + "/merchants/info");
  assert.equal(info.method ?? "GET", "GET");
  assert.ok(info.signal instanceof AbortSignal);
  assert.equal(info.cache, "no-store");
  assert.equal(info.redirect, "error");
  assert.equal(new Headers(info.headers).get("x-merchant-public-key"), publicKey);
  assert.equal(new Headers(info.headers).has("authorization"), false);
  assert.equal(payment.url, sandbox + "/transactions");
  assert.equal(payment.method, "POST");
  assert.equal(payment.redirect, "error");
  assert.equal(payment.headers.Authorization, "Bearer " + privateKey);
  const body = JSON.parse(payment.body);
  assert.equal(body.acceptance_token, "terms");
  assert.equal(body.accept_personal_auth, "privacy");
  assert.equal(body.amount_in_cents, input.amountInCents);
  assert.equal(body.currency, "COP");
  assert.equal(body.reference, input.reference);
  assert.equal(body.payment_method.type, "NEQUI");
  assert.equal(body.payment_method.phone_number, input.nequiPhone);
  assert.equal(body.signature, crypto.createHash("sha256")
    .update(input.reference + input.amountInCents + "COP" + integrity).digest("hex"));
  assert.ok(requests.every(r => !r.url.includes(publicKey) && !r.url.includes(privateKey)));
});

test("con la llave pública de pruebas la consulta de aceptación permanece en Sandbox", async () => {
  const { client, requests } = sandboxClient([merchant], { WOMPI_PRIVATE_KEY: "" });
  const tokens = await client.getWompiMerchantAcceptanceTokens();
  assert.equal(requests[0].url, sandbox + "/merchants/info");
  assert.equal(tokens.acceptancePermalink, merchant.presigned_acceptance.permalink);
  assert.equal(tokens.personalDataAcceptancePermalink, merchant.presigned_personal_data_auth.permalink);
});

test("una configuración que mezcla llaves reales y de prueba se detiene antes de acceder a la red", async () => {
  for (const env of [
    { WOMPI_PRIVATE_KEY: "prv_prod_fixture" }, { WOMPI_PUBLIC_KEY: "pub_prod_fixture" },
    { WOMPI_API_BASE_URL: "https://production.wompi.co/v1/" },
    { WOMPI_INTEGRITY_SECRET: "prod_integrity_fixture" },
  ]) {
    const { client, requests } = sandboxClient([merchant, approval], env);
    await assert.rejects(client.createWompiNequiTransaction(input), /ambiente/i);
    assert.equal(requests.length, 0);
  }
});

test("si el comercio no entrega los dos tokens válidos no se envía el cobro ni se usa la URL retirada", async () => {
  for (const result of [
    { http: 503, body: {} }, new Error("Fallo temporal"), {},
    { ...merchant, presigned_acceptance: null },
    { ...merchant, presigned_personal_data_auth: { acceptance_token: " " } },
    { ...merchant, presigned_acceptance: { acceptance_token: {} } },
  ]) {
    const { client, requests } = sandboxClient([result, approval]);
    await assert.rejects(client.createWompiNequiTransaction(input));
    assert.deepEqual(requests.map(r => r.url), [sandbox + "/merchants/info"]);
  }
});

test("una aprobación Nequi debe corresponder a la solicitud exacta antes de aplicar dinero", async () => {
  for (const changes of [
    { id: "" }, { reference: "FP-OTRA" }, { amount_in_cents: 1 },
    { currency: "USD" }, { payment_method_type: "CARD" },
  ]) {
    const { client, requests } = sandboxClient([merchant, { ...approval, ...changes }]);
    await assert.rejects(client.createWompiNequiTransaction(input), /no coincide/i);
    assert.equal(requests.length, 2);
  }
});

test("un fallo después de enviar el cobro no provoca un segundo POST automático", async () => {
  for (const failure of [new TypeError("fetch failed"), { http: 503 }, { http: 408 }, { http: 409 },
    { ...approval, status: "UNEXPECTED" },
    { body: {} }, { ...approval, status: "PENDING", reference: "FP-OTRO" }]) {
    const { client, requests } = sandboxClient([merchant, failure]);
    await assert.rejects(client.createWompiNequiTransaction(input), client.WompiNequiUnconfirmedError);
    assert.equal(requests.filter(r => r.method === "POST").length, 1);
    assert.ok(requests[1].signal instanceof AbortSignal);
  }
});
