import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createJiti } from "jiti";

const root = path.resolve(import.meta.dirname, "..");
const jiti = createJiti(import.meta.url, { alias: { "@": root, "server-only": path.join(root, "node_modules/next/dist/compiled/server-only/empty.js") } });
const { createDaptaWelcomeRecordingProvider, DaptaWelcomeRecordingProviderError } = await jiti.import("../lib/dapta-welcome-recording-provider.ts");
const callId = "call_01000000-0000-4000-8000-000000000001", eventId = "02000000-0000-4000-8000-000000000001";
const agentId = "03000000-0000-4000-8000-000000000001", at = Date.parse("2026-12-19T15:00:00Z");
const input = { providerCallId: callId, eventId, creditId: 12, expectedAgentId: agentId };
const audio = readFileSync(path.join(root, "tests/fixtures/approval-call/tone.wav"));
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const validCall = () => ({ call_id: callId, agent_id: agentId, dynamic_variables: { event_id: eventId, credito_id: "12" }, call_status: "ended", call_analysis: { call_successful: true } });
const validMetadata = () => ({ url: "https://recordings.vendor.example/private/audio?signature=synthetic-private", expires_at: new Date(at + 600_000).toISOString(),
  file_name: "bienvenida.wav", sha256: sha(audio), size_bytes: audio.length });
const errorIs = code => error => error instanceof DaptaWelcomeRecordingProviderError && error.code === code && error.message === code && !String(error.stack).includes("synthetic-private");
function fixture(options = {}) {
  const env = { DAPTA_VOICE_RECORDINGS_API_KEY: "synthetic-private-server-key-no-production", DAPTA_VOICE_RECORDINGS_MEDIA_ORIGINS: "https://recordings.vendor.example", ...options.env };
  const requests = []; let clock = at;
  const provider = createDaptaWelcomeRecordingProvider({ env, now: () => clock, fetch: async (url, init) => {
    const target = new URL(url); requests.push({ target, init });
    assert.equal(init.headers["Accept-Encoding"], "identity");
    assert.equal(init.method, "GET"); assert.equal(init.redirect, "error"); assert.equal(init.cache, "no-store"); assert.ok(init.signal instanceof AbortSignal);
    if (target.origin === "https://developers.dapta.ai") {
      assert.equal(target.search, ""); assert.equal(init.headers.Authorization, `Bearer ${env.DAPTA_VOICE_RECORDINGS_API_KEY}`);
      assert.equal(init.headers.Accept, "application/json");
      assert.ok([`/v1/calls/${callId}`, `/v1/calls/${callId}/recording`].includes(target.pathname));
    } else { assert.equal(target.origin, "https://recordings.vendor.example"); assert.equal(init.headers.Authorization, undefined); }
    const response = options.respond ? await options.respond(target, init, env) : undefined;
    if (response !== undefined) return response;
    if (target.origin !== "https://developers.dapta.ai") return new Response(audio, { headers: { "content-type": "audio/wav", "content-length": String(audio.length) } });
    return Response.json(target.pathname.endsWith("/recording") ? options.metadata ?? validMetadata() : options.call ?? validCall());
  } });
  return { provider, env, requests, setClock: value => { clock = value; } };
}

test("exact correlated terminal calls use only the fixed private API and normalize approval without exposing payloads", async () => {
  for (const envelope of [value => value, value => ({ call: value }), value => ({ data: value }), value => ({ data: { call: value } })]) {
    const f = fixture({ call: envelope(validCall()) });
    assert.deepEqual(f.provider.status(), { configured: true, reason: null });
    assert.deepEqual(await f.provider.readCall(input), { status: "approved", providerCallId: callId });
    assert.equal(f.requests.length, 1);
  }
  for (const status of ["ended", "completed", "finished"]) {
    const call = validCall(); call.call_status = status; call.call_analysis.call_successful = false;
    assert.equal((await fixture({ call }).provider.readCall(input)).status, "not_approved");
  }
});

test("the encoded transport length can differ from the decoded response body", async () => {
  const f = fixture({ respond: () => Response.json(validCall(), {
    headers: { "content-encoding": "gzip", "content-length": "77" },
  }) });
  assert.equal((await f.provider.readCall(input)).status, "approved");
});

test("missing analysis remains pending; strings, heuristics and contradictory wrappers never approve", async () => {
  for (const call of [
    { ...validCall(), call_status: "ongoing" }, { ...validCall(), call_analysis: undefined },
    { ...validCall(), call_analysis: null }, { ...validCall(), call_analysis: {} }, { ...validCall(), call_analysis: { call_successful: null } },
  ]) assert.equal((await fixture({ call }).provider.readCall(input)).status, "pending");
  for (const call of [
    { ...validCall(), call_analysis: { call_successful: "true" } }, { ...validCall(), call_analysis: { call_successful: 1 } },
    { ...validCall(), call_analysis: [] }, { ...validCall(), call_status: undefined },
    { ...validCall(), status: "in_progress" }, { ok: false, call: validCall() },
    { call: validCall(), error: "private-token-do-not-copy" }, { call: validCall(), data: validCall() },
  ]) await assert.rejects(fixture({ call }).provider.readCall(input), errorIs("INVALID_RESPONSE"));
});

test("correlation is mandatory even for pending calls, with either supported dynamic variable field and no alias contradictions", async () => {
  const aliases = validCall(); aliases.id = aliases.call_id; aliases.status = aliases.call_status;
  aliases.llm_dynamic_variables = aliases.dynamic_variables; delete aliases.dynamic_variables;
  assert.equal((await fixture({ call: aliases }).provider.readCall(input)).status, "approved");
  const canonical = { ...validCall(), id: callId.slice(5), agent_id: `agent_${agentId}`, call_status: "COMPLETED" };
  assert.equal((await fixture({ call: canonical }).provider.readCall(input)).status, "approved");
  for (const patch of [
    { call_id: "call_09000000-0000-4000-8000-000000000001" }, { id: "another-call" }, { agent_id: eventId }, { agent_id: undefined },
    { dynamic_variables: undefined }, { dynamic_variables: { event_id: eventId, credito_id: "13" } },
    { dynamic_variables: { event_id: agentId, credito_id: "12" } }, { dynamic_variables: { event_id: eventId, credito_id: 12 } },
    { llm_dynamic_variables: { event_id: eventId, credito_id: "13" } },
  ]) {
    const call = { ...validCall(), call_status: "ongoing", ...patch };
    await assert.rejects(fixture({ call }).provider.readCall(input), errorIs("CORRELATION"));
  }
  const f = fixture();
  for (const patch of [{ providerCallId: "../call" }, { eventId: "not-a-uuid" }, { creditId: 0 }, { expectedAgentId: "wrong" }])
    await assert.rejects(f.provider.readCall({ ...input, ...patch }), errorIs("CORRELATION"));
  assert.equal(f.requests.length, 0);
});

test("opaque callback call IDs stay exact and are encoded as a single path segment", async () => {
  const env = { DAPTA_VOICE_RECORDINGS_API_KEY: "synthetic-private-server-key-no-production" };
  for (const providerCallId of ["call_abc123", "call_abc:123"]) {
    const provider = createDaptaWelcomeRecordingProvider({ env, now: () => at, fetch: async url => {
      assert.equal(new URL(url).pathname, `/v1/calls/${encodeURIComponent(providerCallId)}`);
      assert.equal(new URL(url).search, ""); return Response.json({ ...validCall(), call_id: providerCallId });
    } });
    assert.equal((await provider.readCall({ ...input, providerCallId })).status, "approved");
  }
  for (const providerCallId of ["call_abc/123", "call_abc?123", "call_abc#123", "call_abc%2F123", "call_" + "a".repeat(160)]) {
    const provider = createDaptaWelcomeRecordingProvider({ env, now: () => at, fetch: async () => { throw new Error("Network forbidden"); } });
    await assert.rejects(provider.readCall({ ...input, providerCallId }), errorIs("CORRELATION"));
  }
  const wrong = validCall(); wrong.call_id = "abc123";
  const provider = createDaptaWelcomeRecordingProvider({ env, now: () => at, fetch: async () => Response.json(wrong) });
  await assert.rejects(provider.readCall({ ...input, providerCallId: "call_abc123" }), errorIs("CORRELATION"));
});

test("corrected verdict is fetched on every read; false is never cached as a permanent rejection", async () => {
  let successful = false;
  const f = fixture({ respond: target => target.pathname.endsWith("/recording") ? undefined : Response.json({ ...validCall(), call_analysis: { call_successful: successful } }) });
  assert.equal((await f.provider.readCall(input)).status, "not_approved"); successful = true;
  assert.equal((await f.provider.readCall(input)).status, "approved"); assert.equal(f.requests.length, 2);
});

test("configuration requires a dedicated key and explicit HTTPS media origins; malformed lists fail closed", async () => {
  for (const env of [
    { DAPTA_VOICE_RECORDINGS_API_KEY: undefined, DAPTA_API_KEY: "must-not-borrow-this-key" }, { DAPTA_VOICE_RECORDINGS_API_KEY: "short" },
    { DAPTA_VOICE_RECORDINGS_API_KEY: "synthetic key with whitespace" }, { DAPTA_VOICE_RECORDINGS_MEDIA_ORIGINS: undefined },
    ...["", "https://recordings.vendor.example/path", "http://recordings.vendor.example", "https://u:p@recordings.vendor.example",
      "https://recordings.vendor.example:443", "https://recordings.vendor.example:8443", "https://127.0.0.1", "https://localhost", "https://*.example", "https://recordings.vendor.example,"].map(value => ({ DAPTA_VOICE_RECORDINGS_MEDIA_ORIGINS: value })),
  ]) {
    const f = fixture({ env }); assert.deepEqual(f.provider.status(), { configured: false, reason: "CONFIGURATION" });
    await assert.rejects(f.provider.download({ providerCallId: callId }), errorIs("CONFIGURATION")); assert.equal(f.requests.length, 0);
  }
  const f = fixture({ env: { DAPTA_VOICE_RECORDINGS_MEDIA_ORIGINS: undefined } });
  assert.equal((await f.provider.readCall(input)).status, "approved");
});

test("download verifies real audio, exact size and SHA-256, never forwards bearer to the signed URL or returns its metadata", async () => {
  for (const hash of [sha(audio), Buffer.from(sha(audio), "hex").toString("base64")]) {
    const f = fixture({ metadata: { ...validMetadata(), sha256: hash } });
    const result = await f.provider.download({ providerCallId: callId });
    assert.deepEqual(Object.keys(result).sort(), ["bytes", "fileName", "mimeType", "sha256", "sizeBytes"]);
    assert.deepEqual(Buffer.from(result.bytes), audio); assert.equal(result.mimeType, "audio/wav");
    assert.equal(result.sha256, sha(audio)); assert.equal(result.sizeBytes, audio.length); assert.equal(result.fileName, "bienvenida.wav");
    assert.equal(f.requests.length, 2); assert.equal(f.requests[1].init.headers.Authorization, undefined);
    assert.doesNotMatch(JSON.stringify({ ...result, bytes: undefined }), /signature|expires_at|synthetic-private|https/);
  }
});

test("recording metadata alongside the matching call remains a private downloadable file", async () => {
  const metadata = { ...validMetadata(), content_type: "audio/wav", call: { call_id: callId, metadata: null } };
  for (const envelope of [metadata, { data: metadata }]) {
    const f = fixture({ metadata: envelope });
    assert.deepEqual(Buffer.from((await f.provider.download({ providerCallId: callId })).bytes), audio);
    assert.equal(f.requests.length, 2);
    assert.equal(f.requests[1].init.headers.Authorization, undefined);
  }
  for (const fields of [{ call: { call_id: eventId } }, { call_id: eventId }, { call: {} }]) {
    const f = fixture({ metadata: { ...metadata, ...fields } });
    await assert.rejects(f.provider.download({ providerCallId: callId }), errorIs("CORRELATION"));
    assert.equal(f.requests.length, 1);
  }
  for (const fields of [{ data: validMetadata() }, { call: { call_id: callId, url: validMetadata().url } }]) {
    const f = fixture({ metadata: { ...metadata, ...fields } });
    await assert.rejects(f.provider.download({ providerCallId: callId }), errorIs("INVALID_MEDIA"));
    assert.equal(f.requests.length, 1);
  }
});

test("invalid signed URL authority, expiry, filename, size or hash is rejected before any blob request", async () => {
  for (const patch of [
    ...["https://unlisted.example/private", "https://recordings.vendor.example.evil.example/private", "http://recordings.vendor.example/private",
      "https://user:password@recordings.vendor.example/private", "https://recordings.vendor.example:443/private", "https://recordings.vendor.example:8443/private",
      "https://recordings.vendor.example/private#fragment", "https://recordings.vendor.example/private\n"].map(url => ({ url })),
    { expires_at: new Date(at + 660_001).toISOString() }, { expires_at: "not-a-date" }, { expires_at: 123 },
    { file_name: "../recording.wav" }, { file_name: "recording\u202e.wav" }, { file_name: "recording.exe" },
    { size_bytes: 0 }, { size_bytes: 10 * 1024 * 1024 + 1 }, { size_bytes: String(audio.length) },
    ...[undefined, "", "invalid", "a".repeat(63), "A".repeat(42) + "B="].map(sha256 => ({ sha256 })),
  ]) {
    const f = fixture({ metadata: { ...validMetadata(), ...patch } });
    await assert.rejects(f.provider.download({ providerCallId: callId }), errorIs("INVALID_MEDIA")); assert.equal(f.requests.length, 1);
  }
  const expired = fixture({ metadata: { ...validMetadata(), expires_at: new Date(at).toISOString() } });
  await assert.rejects(expired.provider.download({ providerCallId: callId }), errorIs("RECORDING_NOT_READY")); assert.equal(expired.requests.length, 1);
});

test("changed size/hash, non-audio content, mismatched MIME and partial responses never become recordings", async () => {
  for (const settings of [
    { metadata: { ...validMetadata(), sha256: "0".repeat(64) } },
    { metadata: { ...validMetadata(), size_bytes: audio.length + 1 } },
    { respond: target => target.origin.includes("developers") ? undefined : new Response(audio, { headers: { "content-type": "audio/mpeg" } }) },
    { respond: target => target.origin.includes("developers") ? undefined : new Response(audio, { status: 206, headers: { "content-type": "audio/wav" } }) },
  ]) await assert.rejects(fixture(settings).provider.download({ providerCallId: callId }), errorIs("INVALID_MEDIA"));
  const html = Buffer.from("<html>Private upstream diagnostic</html>");
  const fake = fixture({ metadata: { ...validMetadata(), size_bytes: html.length, sha256: sha(html) }, respond: target => target.origin.includes("developers") ? undefined : new Response(html, { headers: { "content-type": "audio/wav" } }) });
  await assert.rejects(fake.provider.download({ providerCallId: callId }), errorIs("INVALID_MEDIA"));
});

test("bounded streaming cancels an oversized body regardless of content-length", async () => {
  let cancelled = false;
  const f = fixture({ respond: target => target.origin.includes("developers") ? undefined : new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(audio.length + 1)); }, cancel() { cancelled = true; },
  }), { headers: { "content-type": "audio/wav", "content-length": "1" } }) });
  await assert.rejects(f.provider.download({ providerCallId: callId }), errorIs("INVALID_MEDIA")); assert.equal(cancelled, true);
});

test("API HTTP failures have bounded safe classifications without copying upstream errors or signed URL secrets", async () => {
  for (const [status, code] of [[401, "AUTHENTICATION"], [403, "AUTHENTICATION"], [404, "CALL_NOT_FOUND"], [429, "RATE_LIMITED"], [500, "UNAVAILABLE"], [302, "INVALID_RESPONSE"], [400, "INVALID_RESPONSE"]]) {
    const f = fixture({ respond: () => new Response("PRIVATE_DIAGNOSTIC_AND_KEY", { status, headers: { "retry-after": "120" } }) });
    await assert.rejects(f.provider.readCall(input), error => errorIs(code)(error) && (code !== "RATE_LIMITED" || error.retryAt === at + 120_000));
    assert.equal(f.requests.length, 1);
  }
  for (const status of [404, 409, 425]) {
    const f = fixture({ respond: () => new Response("private", { status }) });
    await assert.rejects(f.provider.download({ providerCallId: callId }), errorIs("RECORDING_NOT_READY"));
  }
  for (const body of ["<html>wrong route</html>", "[1,2]", "{bad-json"]) {
    const f = fixture({ respond: () => new Response(body, { headers: { "content-type": "application/json" } }) });
    await assert.rejects(f.provider.readCall(input), errorIs("INVALID_RESPONSE"));
  }
  await assert.rejects(fixture({ respond: () => { throw new Error("PRIVATE_NETWORK_DETAILS"); } }).provider.readCall(input), errorIs("NETWORK"));
});

test("a signed URL rejection requests fresh metadata, while redirects never follow or receive credentials", async () => {
  for (const [status, code] of [[401, "RECORDING_NOT_READY"], [403, "RECORDING_NOT_READY"], [404, "RECORDING_NOT_READY"], [410, "RECORDING_NOT_READY"], [302, "INVALID_MEDIA"], [503, "UNAVAILABLE"]]) {
    const f = fixture({ respond: target => target.origin.includes("developers") ? undefined : new Response("private-blob-error", { status, headers: { location: "https://evil.example/steal" } }) });
    await assert.rejects(f.provider.download({ providerCallId: callId }), errorIs(code)); assert.equal(f.requests.length, 2);
  }
});

test("rotation during a request invalidates the result without retaining key or media URL", async () => {
  const f = fixture({ respond: (target, _init, env) => { env.DAPTA_VOICE_RECORDINGS_API_KEY = "rotated-synthetic-server-key-no-production"; return Response.json(validCall()); } });
  await assert.rejects(f.provider.readCall(input), errorIs("CONFIGURATION"));
  const download = fixture({ respond: (target, _init, env) => {
    if (target.origin.includes("developers")) return undefined;
    env.DAPTA_VOICE_RECORDINGS_MEDIA_ORIGINS = "https://another-explicit.example";
    return new Response(audio, { headers: { "content-type": "audio/wav" } });
  } });
  await assert.rejects(download.provider.download({ providerCallId: callId }), errorIs("CONFIGURATION"));
});
