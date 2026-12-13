import assert from "node:assert/strict";
import test from "node:test";
import path from "node:path";
import { createJiti } from "jiti";
const root = path.resolve(import.meta.dirname, "..");
const jiti = createJiti(import.meta.url, { alias: { "@": root, "server-only": path.join(root, "node_modules/next/dist/compiled/server-only/empty.js") } });
const { createPaymentAppliedReceiptProvider, PaymentAppliedReceiptProviderError,
  PAYMENT_APPLIED_RECEIPT_TEMPLATE_NAME: name, PAYMENT_APPLIED_RECEIPT_TEMPLATE_LANGUAGE: language,
  PAYMENT_APPLIED_RECEIPT_TEMPLATE_BODY: body } = await jiti.import("../lib/payment-applied-receipt-provider.ts");
const { META_AUTOMATION_SCOPE: scope } = await jiti.import("../lib/whatsapp-automation-meta-config.ts");
const { MetaRateLimitError } = await jiti.import("../lib/whatsapp-meta-rate-limit.ts");
const recipient = "573000000001", mediaId = "123456789012345", attemptId = "08000000-0000-4000-8000-000000000001";
const pdf = new Uint8Array(Buffer.from("%PDF-synthetic-private-receipt")), fileName = "recibo-pago-101-401.pdf";
const approved = () => ({ id: "111112222233333", name, language, category: "MARKETING", status: "APPROVED", parameter_format: "POSITIONAL",
  components: [{ type: "HEADER", format: "DOCUMENT" }, { type: "BODY", text: body }] });
const validEnv = () => ({ PAYMENT_APPLIED_RECEIPT_ENABLED: "true", WHATSAPP_ATTENTION_SEND_ENABLED: "true", WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED: "true",
  WHATSAPP_GRAPH_API_VERSION: "v25.0", WHATSAPP_ATTENTION_PHONE_NUMBER_ID: scope.phoneNumberId, WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID: scope.wabaId,
  WHATSAPP_ATTENTION_ACCESS_TOKEN: "synthetic-token-private-no-real-credential" });
function fixture(settings = {}) {
  const env = { ...validEnv(), ...settings.env }, requests = [], sends = [], uploaded = [];
  let definition = approved(), now = Date.parse("2026-12-03T17:00:00Z"), owned = true, phone = "+57 3124085562";
  const fetcher = async (url, init) => {
    const target = new URL(url); assert.equal(target.origin, "https://graph.facebook.com"); assert.ok(target.pathname.startsWith("/v25.0/"));
    assert.equal(init.redirect, "error"); assert.equal(init.cache, "no-store"); assert.equal(init.headers.Authorization, `Bearer ${env.WHATSAPP_ATTENTION_ACCESS_TOKEN}`);
    assert.ok(init.signal instanceof AbortSignal); requests.push({ url: target, method: init.method });
    if (settings.onRequest) { const changed = await settings.onRequest(target, init); if (changed) return changed; }
    if (target.pathname === `/v25.0/${scope.phoneNumberId}`) return Response.json({ id: scope.phoneNumberId, display_phone_number: phone });
    if (target.pathname.endsWith("/phone_numbers")) return Response.json({ data: owned ? [{ id: scope.phoneNumberId, display_phone_number: phone }] : [] });
    if (target.pathname.endsWith("/message_templates")) return Response.json({ data: definition ? [definition] : [] });
    if (target.pathname.endsWith("/media")) {
      assert.ok(init.body instanceof FormData); assert.equal(init.body.get("messaging_product"), "whatsapp"); assert.equal(init.body.get("type"), "application/pdf");
      const file = init.body.get("file"); assert.equal(file.name, fileName); uploaded.push(new Uint8Array(await file.arrayBuffer()));
      return settings.uploadResponse ?? Response.json({ id: mediaId });
    }
    if (target.pathname === `/v25.0/${mediaId}`) return Response.json({ id: mediaId, mime_type: "application/pdf", file_size: 1200, url: "https://private-meta-media.invalid/not-fetched" });
    assert.equal(target.pathname, `/v25.0/${scope.phoneNumberId}/messages`); sends.push(JSON.parse(init.body));
    if (settings.sendError) throw new Error("Raw diagnostics could contain a private token or customer identifier");
    if (settings.afterMessagePost) settings.afterMessagePost(env);
    return settings.sendResponse ?? Response.json({ messaging_product: "whatsapp", contacts: [{ input: recipient, wa_id: recipient }], messages: [{ id: "wamid.synthetic-official-receipt" }] });
  };
  const provider = createPaymentAppliedReceiptProvider({ env, fetcher, now: () => now,
    rateLimit: settings.rateLimit ?? { assertAllowed: async () => {}, observe: async () => ({ limited: false, retryAt: null }) } });
  const input = { recipient, attemptId, mediaId, fileName, name: "Persona sintética" };
  return { provider, env, requests, sends, uploaded, input, setTemplate: value => { definition = value; }, setPhone: value => { phone = value; },
    setOwned: value => { owned = value; }, advance: ms => { now += ms; },
    prepare: () => provider.prepare({ pdf, fileName }), send: before => provider.send(input, before ?? (async () => {})) };
}
const errorIs = (code, uncertain = false) => error => error instanceof PaymentAppliedReceiptProviderError && error.code === code && error.uncertain === uncertain;

test("prepares only a validated private PDF and sends the fixed approved v2 DOCUMENT template without body variables", async () => {
  const f = fixture(); assert.deepEqual(f.provider.status(), { canSend: true });
  assert.deepEqual(await f.prepare(), { mediaId }); assert.equal(f.sends.length, 0); assert.deepEqual(f.uploaded[0], pdf);
  let guard = 0;
  const result = await f.send(async () => { guard++; assert.equal(f.sends.length, 0); });
  assert.deepEqual(result, { wamid: "wamid.synthetic-official-receipt" }); assert.equal(guard, 1); assert.equal(f.sends.length, 1);
  const sent = f.sends[0]; assert.equal(sent.to, recipient); assert.equal(sent.biz_opaque_callback_data, attemptId);
  assert.equal(sent.template.name, name); assert.equal(sent.template.language.code, language);
  assert.equal(name, "recibo_pago_finserpay_v2"); assert.equal(language, "es");
  assert.deepEqual(sent.template.components, [{ type: "header", parameters: [{ type: "document", document: { id: mediaId, filename: fileName } }] }]);
  assert.ok(!JSON.stringify(sent).includes("Persona sintética"));
  assert.ok(!JSON.stringify(sent).includes("http")); assert.equal(f.requests.filter(r => r.url.pathname.endsWith("/message_templates")).length, 1);
});

test("every channel and feature gate fails closed without network and never borrows another provider's credentials", async () => {
  for (const env of [{ PAYMENT_APPLIED_RECEIPT_ENABLED: "false" }, { WHATSAPP_ATTENTION_SEND_ENABLED: "false" },
    { WHATSAPP_ATTENTION_AI_CUTOVER_CONFIRMED: "false" }, { WHATSAPP_GRAPH_API_VERSION: "v26.0" },
    { WHATSAPP_ATTENTION_PHONE_NUMBER_ID: "999999999999999" }, { WHATSAPP_ATTENTION_BUSINESS_ACCOUNT_ID: "999999999999999" },
    { WHATSAPP_ATTENTION_ACCESS_TOKEN: undefined, WHATSAPP_ACCESS_TOKEN: "another-provider-must-never-be-used" }]) {
    const f = fixture({ env }); assert.equal(f.provider.status().canSend, false);
    await assert.rejects(f.prepare(), errorIs("PAYMENT_RECEIPT_NOT_CONFIGURED")); assert.equal(f.requests.length, 0);
  }
});

test("Meta 133010 identifies an unregistered sender without exposing diagnostics or treating a rejection as uncertain", async () => {
  const rejection = () => Response.json({ error: { code: 133010, message: "private upstream diagnostic" } }, { status: 400 });
  const upload = fixture({ uploadResponse: rejection() });
  await assert.rejects(upload.prepare(), errorIs("META_PHONE_NOT_REGISTERED"));
  assert.equal(upload.sends.length, 0);
  const message = fixture({ sendResponse: rejection() });
  await message.prepare();
  let guarded = 0;
  await assert.rejects(message.send(async () => { guarded++; }), error => {
    assert.equal(error.message, "META_PHONE_NOT_REGISTERED");
    return errorIs("META_PHONE_NOT_REGISTERED")(error);
  });
  assert.equal(guarded, 1);
  assert.equal(message.sends.length, 1);
});

test("unapproved, missing or changed template bodies, categories, parameters and document headers prevent uploads and sends", async () => {
  for (const mutate of [t => ({ ...t, status: "PENDING" }), t => ({ ...t, status: "REJECTED" }), t => ({ ...t, category: "UTILITY" }),
    t => ({ ...t, parameter_format: "NAMED" }), t => ({ ...t, components: [{ type: "HEADER", format: "IMAGE" }, t.components[1]] }),
    t => ({ ...t, components: [t.components[0], { type: "BODY", text: body + "." }] }),
    t => ({ ...t, components: [...t.components, { type: "FOOTER", text: "Unapproved extra content" }] })]) {
    const f = fixture(); f.setTemplate(mutate(approved())); await assert.rejects(f.prepare(), errorIs("TEMPLATE_NOT_APPROVED"));
    assert.equal(f.uploaded.length, 0); assert.equal(f.sends.length, 0);
  }
  const f = fixture(); f.setTemplate(null); await assert.rejects(f.prepare(), errorIs("TEMPLATE_MISSING"));
});

test("account ownership is independently verified and a matching sender in another WABA cannot pass", async () => {
  const owned = fixture(); owned.setOwned(false); await assert.rejects(owned.prepare(), errorIs("META_SCOPE_MISMATCH"));
  const wrong = fixture(); wrong.setPhone("+573000000099"); await assert.rejects(wrong.prepare(), errorIs("META_SCOPE_MISMATCH"));
  assert.equal(owned.uploaded.length + wrong.uploaded.length, 0);
});

test("successful preflight expires after one minute; configuration is checked even while metadata is cached", async () => {
  for (const change of [f => f.setTemplate({ ...approved(), status: "PENDING" }), f => f.setOwned(false), f => { f.env.PAYMENT_APPLIED_RECEIPT_ENABLED = "false"; }]) {
    const f = fixture(); await f.prepare(); change(f); f.advance(60000); let guards = 0;
    await assert.rejects(f.send(async () => { guards++; }), error => error instanceof PaymentAppliedReceiptProviderError && !error.uncertain);
    assert.equal(guards, 0); assert.equal(f.sends.length, 0);
  }
});

test("the financial guard is immediately before the only message POST and its failures remain definitely unsent", async () => {
  const f = fixture(); await f.prepare();
  await assert.rejects(f.send(async () => { throw new Error("Private financial data must stay private"); }), errorIs("RECEIPT_SEND_GUARD_REJECTED"));
  assert.equal(f.sends.length, 0);
  const changed = fixture(); await changed.prepare();
  await assert.rejects(changed.send(async () => { changed.env.WHATSAPP_ATTENTION_SEND_ENABLED = "false"; }), errorIs("PAYMENT_RECEIPT_NOT_CONFIGURED"));
  assert.equal(changed.sends.length, 0);
});

test("network, server, invalid ACK and contradictory receipts are uncertain and the provider never retries a message POST", async () => {
  const cases = [fixture({ sendError: true }), fixture({ sendResponse: new Response("upstream failure", { status: 503 }) }),
    fixture({ sendResponse: new Response("not-json") }), fixture({ sendResponse: Response.json({ messages: [{ id: "wamid.missing-contact" }] }) }),
    fixture({ sendResponse: Response.json({ messaging_product: "whatsapp", contacts: [{ input: recipient, wa_id: "573000000099" }], messages: [{ id: "wamid.wrong-person" }] }) }),
    fixture({ sendResponse: Response.json({ messaging_product: "whatsapp", contacts: [{ input: recipient, wa_id: recipient }], messages: [{ id: "wamid.contradiction" }], errors: { detail: "failed" } }) })];
  for (const f of cases) {
    await f.prepare(); await assert.rejects(f.send(), error => error instanceof PaymentAppliedReceiptProviderError && error.uncertain && !error.message.includes("private"));
    assert.equal(f.sends.length, 1);
  }
});

test("only structured 4xx Graph errors prove rejection; unstructured 4xx and config changes after the POST stay uncertain", async () => {
  const rejected = fixture({ sendResponse: Response.json({ error: { code: 131000, message: "Private provider text" } }, { status: 400 }) });
  await rejected.prepare(); await assert.rejects(rejected.send(), errorIs("META_REJECTED")); assert.equal(rejected.sends.length, 1);
  const unknown = fixture({ sendResponse: Response.json({ message: "No structured proof" }, { status: 400 }) });
  await unknown.prepare(); await assert.rejects(unknown.send(), errorIs("META_HTTP_ERROR", true));
  const changed = fixture({ afterMessagePost: env => { env.PAYMENT_APPLIED_RECEIPT_ENABLED = "false"; } });
  await changed.prepare(); await assert.rejects(changed.send(), errorIs("PAYMENT_RECEIPT_NOT_CONFIGURED", true));
});

test("bad PDFs, filenames, recipients and attempt scopes never reach the message endpoint", async () => {
  const f = fixture();
  for (const input of [{ pdf: new Uint8Array([1, 2, 3]), fileName }, { pdf, fileName: "../../private.pdf" }, { pdf, fileName: "hidden.html" }])
    await assert.rejects(f.provider.prepare(input), errorIs("INVALID_RECEIPT_PDF"));
  assert.equal(f.requests.length, 0);
  for (const patch of [{ recipient: "ADMIN" }, { recipient: "CO.opaque" }, { attemptId: "not-uuid" }, { mediaId: "https://example.test/private.pdf" }])
    await assert.rejects(f.provider.send({ ...f.input, ...patch }, async () => {}), errorIs("INVALID_RECEIPT_INPUT"));
  assert.equal(f.requests.length, 0);
});

test("the exact user body permits only line-ending, repeated paragraph gaps and final blank-space normalization, never edits or variables", async () => {
  const expected = "💚 *¡GRACIAS POR SU PAGO!*\n\nLe confirmamos que su pago ha sido registrado exitosamente en nuestro sistema. ✅\n\nAgradecemos su compromiso y puntualidad. Recuerde que mantener su crédito al día le permite conservar un buen historial con nosotros y acceder a futuras oportunidades de financiación.\n\n¡Gracias por confiar en nosotros!\n\n*FINSER PAY*\nSeguimos creciendo contigo.";
  assert.equal(body, expected);
  const f = fixture(); f.setTemplate({ ...approved(), components: [approved().components[0], { type: "BODY", text: body.replace(/\n/g, "\r\n") + "\r\n\r\n  " }] });
  await f.prepare(); await f.provider.send({ ...f.input, name: "" }, async () => {});
  assert.equal(f.sends.length, 1); assert.equal(f.sends[0].template.components.length, 1);
  const editor = fixture(); editor.setTemplate({ ...approved(), components: [approved().components[0], { type: "BODY", text: body.replace(/\n\n/g, "\n\n\n\n") }] });
  await editor.prepare(); await editor.send(); assert.equal(editor.sends.length, 1);
  for (const text of [body.slice(0, -1), body.replace("*FINSER PAY*", "**FINSER PAY**"), body + " {{1}}", " " + body,
    body.replace("*FINSER PAY*\nSeguimos", "*FINSER PAY*\n\nSeguimos"), body.replace(/\n\n/g, "\n")]) {
    const changed = fixture(); changed.setTemplate({ ...approved(), components: [approved().components[0], { type: "BODY", text }] });
    await assert.rejects(changed.prepare(), errorIs("TEMPLATE_NOT_APPROVED")); assert.equal(changed.sends.length, 0);
  }
});

test("stored media is checked as a scoped private PDF without fetching its provider URL", async () => {
  const f = fixture(); await f.send(); assert.equal(f.sends.length, 1);
  assert.ok(f.requests.some(r => r.url.pathname.endsWith("/" + mediaId) && r.url.searchParams.get("phone_number_id") === scope.phoneNumberId));
  assert.ok(f.requests.every(r => r.url.origin === "https://graph.facebook.com"));
});

test("preflight/upload transport failures are unsent and do not reveal provider diagnostics", async () => {
  const preflight = fixture({ onRequest: async target => { if (target.pathname.endsWith("/message_templates")) throw new Error("Private URL/token detail"); } });
  await assert.rejects(preflight.prepare(), errorIs("META_UNAVAILABLE")); assert.equal(preflight.sends.length, 0);
  const upload = fixture({ uploadResponse: Response.json({ id: "invalid" }) });
  await assert.rejects(upload.prepare(), errorIs("META_INVALID_UPLOAD")); assert.equal(upload.sends.length, 0);
});

test("successful metadata is reused for one minute, concurrent preflights coalesce, and credential changes invalidate it", async () => {
  const f = fixture();
  await Promise.all([f.prepare(), f.prepare()]);
  assert.equal(f.requests.filter(r => r.url.pathname.endsWith("/message_templates")).length, 1);
  await f.prepare();
  assert.equal(f.requests.filter(r => r.url.pathname.endsWith("/message_templates")).length, 1);
  f.env.WHATSAPP_ATTENTION_ACCESS_TOKEN = "rotated-synthetic-token-no-real-credential";
  await f.prepare();
  assert.equal(f.requests.filter(r => r.url.pathname.endsWith("/message_templates")).length, 2);
  f.advance(60000); await f.prepare();
  assert.equal(f.requests.filter(r => r.url.pathname.endsWith("/message_templates")).length, 3);
  f.env.PAYMENT_APPLIED_RECEIPT_ENABLED = "false";
  await assert.rejects(f.send(), errorIs("PAYMENT_RECEIPT_NOT_CONFIGURED"));
  assert.equal(f.sends.length, 0);
});

test("a shared cooldown stops cached sends before the financial POST guard without network", async () => {
  let blocked = false;
  const retryAt = Date.parse("2026-12-03T19:00:00Z");
  const f = fixture({ rateLimit: {
    assertAllowed: async () => { if (blocked) throw new MetaRateLimitError(retryAt); },
    observe: async () => ({ limited: false, retryAt: null }),
  } });
  await f.prepare(); const requests = f.requests.length; blocked = true; let guarded = 0;
  await assert.rejects(f.send(async () => { guarded++; }), e => errorIs("META_RATE_LIMITED")(e) && e.retryAt === retryAt);
  assert.equal(f.requests.length, requests); assert.equal(guarded, 0); assert.equal(f.sends.length, 0);
});

test("Meta rate rejection records shared cooldown, stops preflight fanout, and never repeats a message POST", async () => {
  const retryAt = Date.parse("2026-12-03T19:00:00Z");
  let blocked = false, observed = 0;
  const rateLimit = {
    assertAllowed: async () => { if (blocked) throw new MetaRateLimitError(retryAt); },
    observe: async (_scope, response) => { assert.equal(response.code, 80008); observed++; blocked = true; return { limited: true, retryAt }; },
  };
  const denied = () => Response.json({ error: { code: 80008, message: "private upstream details" } }, { status: 400 });
  const preflight = fixture({ rateLimit, onRequest: () => denied() });
  await assert.rejects(preflight.prepare(), e => errorIs("META_RATE_LIMITED")(e) && e.retryAt === retryAt);
  assert.equal(preflight.requests.length, 1); assert.equal(observed, 1);
  await assert.rejects(preflight.prepare(), errorIs("META_RATE_LIMITED")); assert.equal(preflight.requests.length, 1);
  blocked = false;
  const message = fixture({ rateLimit, sendResponse: denied() }); await message.prepare();
  await assert.rejects(message.send(), e => errorIs("META_RATE_LIMITED")(e) && e.retryAt === retryAt);
  assert.equal(message.sends.length, 1);
  await assert.rejects(message.send(), errorIs("META_RATE_LIMITED")); assert.equal(message.sends.length, 1);
});

test("a completed explicit rate rejection stays known when persisting its cooldown exceeds the HTTP deadline", async () => {
  let release;
  const observation = new Promise(resolve => { release = resolve; });
  const f = fixture({
    rateLimit: { assertAllowed: async () => {}, observe: async () => observation },
    sendResponse: Response.json({ error: { code: 80008 } }, { status: 400 }),
  });
  await f.prepare();
  try {
    await assert.rejects(f.send(), e => errorIs("META_RATE_LIMITED")(e) && Number.isSafeInteger(e.retryAt));
    assert.equal(f.sends.length, 1);
  } finally { release({ limited: true, retryAt: Date.parse("2026-12-03T19:00:00Z") }); }
});

test("a non-JSON HTTP 429 is a definite rate rejection and records its cooldown without a second POST", async () => {
  const retryAt = Date.parse("2026-12-03T19:00:00Z"); let blocked = false, observed = 0;
  const f = fixture({
    rateLimit: {
      assertAllowed: async () => { if (blocked) throw new MetaRateLimitError(retryAt); },
      observe: async (_scope, response) => {
        assert.equal(response.status, 429); assert.equal(response.code, null);
        assert.equal(response.headers.get("retry-after"), "120"); observed++; blocked = true;
        return { limited: true, retryAt };
      },
    },
    sendResponse: new Response("<html>Too Many Requests</html>", { status: 429, headers: { "Retry-After": "120" } }),
  });
  await f.prepare(); await assert.rejects(f.send(), errorIs("META_RATE_LIMITED"));
  assert.equal(f.sends.length, 1); assert.equal(observed, 1);
  await assert.rejects(f.send(), errorIs("META_RATE_LIMITED")); assert.equal(f.sends.length, 1);
});
