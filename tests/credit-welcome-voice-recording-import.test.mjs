import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const root = path.resolve(import.meta.dirname, "..");
const jiti = createJiti(import.meta.url, {
  alias: {
    "@": root,
    "server-only": path.join(root, "node_modules/next/dist/compiled/server-only/empty.js"),
  },
});
const { runCreditWelcomeRecordingImport } = await jiti.import("../lib/credit-welcome-recording-import.ts");
const { DaptaWelcomeRecordingProviderError } = await jiti.import("../lib/dapta-welcome-recording-provider.ts");

const now = new Date("2026-12-21T18:00:00.000Z");
const agent = "00000000-0000-4000-8000-000000000001";
const env = {
  DAPTA_WELCOME_RECORDINGS_ENABLED: "true",
  DAPTA_WELCOME_RECORDINGS_START_AT: "2026-12-21T16:00:00Z",
  DAPTA_WELCOME_VOICE_AGENT_ID: agent,
};
const claim = {
  eventId: "00000000-0000-4000-8000-000000000002",
  creditId: 17,
  providerCallId: "call_example",
  leaseToken: "00000000-0000-4000-8000-000000000003",
  attempts: 1,
};
const file = { bytes: new Uint8Array(3), fileName: "welcome.wav", mimeType: "audio/wav" };

function fixture({ verdicts = ["approved", "approved"], failure, configured = true } = {}) {
  const calls = [];
  const provider = {
    status: () => ({ configured }),
    async readCall(input) {
      calls.push(["read", input]);
      if (failure) throw failure;
      return { status: verdicts.shift() };
    },
    async download(input) {
      calls.push(["download", input]);
      return file;
    },
  };
  const store = {
    async claim(input) { calls.push(["claim", input]); return claim; },
    async archive(item, payload) { calls.push(["archive", item, payload]); return true; },
    async stop(item, code) { calls.push(["stop", item, code]); return true; },
    async reschedule(item, input) { calls.push(["reschedule", item, input]); return true; },
  };
  const run = (overrides = env) => runCreditWelcomeRecordingImport({ env: overrides, now: () => now, provider, store });
  return { calls, run };
}

test("la importación apagada, sin fecha válida o sin proveedor configurado no reclama eventos", async () => {
  const disabled = fixture();
  assert.equal(await disabled.run({ ...env, DAPTA_WELCOME_RECORDINGS_ENABLED: "false" }), "disabled");
  assert.equal(await disabled.run({ ...env, DAPTA_WELCOME_RECORDINGS_START_AT: "2026-02-30T00:00:00Z" }), "not_configured");
  const missing = fixture({ configured: false });
  assert.equal(await missing.run(), "not_configured");
  assert.deepEqual(disabled.calls, []);
  assert.deepEqual(missing.calls, []);
});

test("archivo únicamente después de dos lecturas aprobadas de la misma llamada", async () => {
  const h = fixture();
  assert.equal(await h.run(), "archived");
  assert.deepEqual(h.calls.map(entry => entry[0]), ["claim", "read", "download", "read", "archive"]);
  assert.deepEqual(h.calls[1][1], h.calls[3][1]);
  assert.deepEqual(h.calls[1][1], {
    creditId: claim.creditId,
    eventId: claim.eventId,
    providerCallId: claim.providerCallId,
    expectedAgentId: agent,
  });
  assert.equal(h.calls.at(-1)[2], file);
});

test("un objetivo pendiente o rechazado no solicita y no guarda la grabación", async () => {
  for (const verdict of ["pending", "not_approved"]) {
    const h = fixture({ verdicts: [verdict] });
    assert.equal(await h.run(), "deferred");
    assert.deepEqual(h.calls.map(entry => entry[0]), ["claim", "read", "reschedule"]);
    assert.equal(h.calls.at(-1)[2].code, "GOAL_NOT_APPROVED");
  }
});

test("una corrección manual durante la descarga impide archivar ese audio", async () => {
  const h = fixture({ verdicts: ["approved", "not_approved"] });
  assert.equal(await h.run(), "deferred");
  assert.deepEqual(h.calls.map(entry => entry[0]), ["claim", "read", "download", "read", "reschedule"]);
});

test("un 401 de Dapta programa espera sin solicitar audio ni marcar el archivo como guardado", async () => {
  const h = fixture({ failure: new DaptaWelcomeRecordingProviderError("AUTHENTICATION") });
  assert.equal(await h.run(), "provider_auth_blocked");
  assert.deepEqual(h.calls.map(entry => entry[0]), ["claim", "read", "reschedule"]);
  assert.deepEqual(h.calls.at(-1)[2], {
    code: "AUTHENTICATION",
    nextAttemptAt: new Date(now.getTime() + 60 * 60_000),
  });
});
