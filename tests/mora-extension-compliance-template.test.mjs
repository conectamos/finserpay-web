import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { ensureMoraComplianceWhatsAppTemplates } from "../scripts/prepare-mora-compliance-whatsapp-templates.mjs";

const config = await createJiti(import.meta.url, { fsCache: false }).import("../lib/whatsapp-automation-meta-config.ts");
const env = { WHATSAPP_ATTENTION_ACCESS_TOKEN: "fixture-secret", WHATSAPP_GRAPH_API_VERSION: "v25.0" };
const content = { prorroga_activada_v3: config.PRORROGA_ACTIVADA_V3_TEMPLATE_BODY, prorroga_incumplida: config.PRORROGA_INCUMPLIDA_TEMPLATE_BODY };
function fixture(options = {}) {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, init }); assert.equal(url.origin, "https://graph.facebook.com");
    assert.equal(url.pathname, `/v25.0/${config.META_AUTOMATION_SCOPE.wabaId}/message_templates`);
    assert.equal(init.redirect, "error"); assert.equal(init.headers.Authorization, "Bearer fixture-secret");
    assert.equal(url.searchParams.has("access_token"), false);
    if (options.throw) throw new Error("Bearer secret must never escape");
    if (init.method === "POST") return Response.json({ id: "123456789012345", category: "UTILITY", status: "PENDING" });
    const name = url.searchParams.get("name");
    const template = { id: "123456789012345", name, language: "es", category: "UTILITY", status: options.status || "APPROVED",
      parameter_format: "POSITIONAL", components: [{ type: "BODY", text: content[name] + (options.changed ? " Otro texto" : "") }] };
    return Response.json(options.listed || { data: options.exists ? [template] : [] });
  };
  return { calls, run: options => ensureMoraComplianceWhatsAppTemplates({ env, fetcher, ...options }) };
}

test("preparador no envía mensajes y el modo predeterminado solo consulta las dos plantillas", async () => {
  const f = fixture(); assert.equal(f.calls.length, 0);
  const result = await f.run(); assert.equal(result.approved, false);
  assert.deepEqual(result.templates.map(row => row.templateName), ["prorroga_activada_v3", "prorroga_incumplida"]);
  assert.ok(result.templates.every(row => row.status === "MISSING" && !row.created));
  assert.deepEqual(f.calls.map(row => row.init.method), ["GET", "GET"]);
});

test("apply crea solo nombres nuevos ausentes con texto exacto y conserva tres parámetros del incumplimiento", async () => {
  const f = fixture(), result = await f.run({ apply: true }); assert.equal(result.approved, false);
  assert.ok(result.templates.every(row => row.created && row.status === "PENDING"));
  const payloads = f.calls.filter(row => row.init.method === "POST").map(row => JSON.parse(row.init.body));
  assert.deepEqual(payloads.map(row => row.name), ["prorroga_activada_v3", "prorroga_incumplida"]);
  for (const row of payloads) {
    assert.equal(row.category, "UTILITY"); assert.equal(row.allow_category_change, false);
    assert.equal(row.components[0].text, content[row.name]);
  }
  assert.deepEqual(payloads[1].components[0].example.body_text, [["Ana Ejemplo", "30", "08/01/2027"]]);
  assert.ok(f.calls.every(row => !row.url.pathname.endsWith("/messages")));
});

test("plantillas existentes aprobadas no se recrean ni se modifican", async () => {
  const f = fixture({ exists: true }), result = await f.run({ apply: true });
  assert.equal(result.approved, true); assert.ok(result.templates.every(row => !row.created));
  assert.ok(f.calls.every(row => row.init.method === "GET"));
});

test("rechazada o pausada informa estado real sin sustituir la plantilla", async () => {
  for (const status of ["REJECTED", "PAUSED", "PENDING"]) {
    const f = fixture({ exists: true, status }), result = await f.run({ apply: true });
    assert.equal(result.approved, false); assert.ok(result.templates.every(row => row.status === status && !row.created));
    assert.ok(f.calls.every(row => row.init.method === "GET"));
  }
});

test("cuerpo alterado, listado incompleto o credenciales ajenas no autorizan creación", async () => {
  for (const options of [{ exists: true, changed: true }, { listed: { data: [], paging: { next: "https://example.invalid" } } }]) {
    const f = fixture(options); await assert.rejects(f.run({ apply: true }));
    assert.ok(f.calls.every(row => row.init.method === "GET"));
  }
  const f = fixture(); await assert.rejects(f.run({ apply: true, env: { ...env, WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID: "wrong" } }), { code: "META_SCOPE_MISMATCH" });
  assert.equal(f.calls.length, 0);
});

test("fallos remotos sanitizan secretos y no reintentan", async () => {
  const f = fixture({ throw: true });
  await assert.rejects(f.run({ apply: true }), error => {
    assert.equal(error.code, "META_TEMPLATE_REQUEST_FAILED"); assert.doesNotMatch(`${error.message} ${error.stack}`, /Bearer secret/); return true;
  });
  assert.equal(f.calls.length, 1);
});
