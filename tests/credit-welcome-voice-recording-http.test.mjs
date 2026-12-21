import assert from "node:assert/strict";
import test from "node:test";
import { loadReissueModule } from "./credit-approval-reissue-fixture.mjs";

const roles = loadReissueModule("lib/roles.ts");
const allies = loadReissueModule("lib/aliados.ts");
const lookup = loadReissueModule("lib/credit-route-lookup.ts");
const http = loadReissueModule("lib/credit-welcome-voice-http.ts", {
  "@/lib/roles": roles, "@/lib/aliados": allies, "@/lib/credit-route-lookup": lookup,
  "@/lib/credit-welcome-voice-document": {}, "@/lib/credit-welcome-voice-phone": loadReissueModule("lib/credit-welcome-voice-phone.ts"),
});
const audio = loadReissueModule("lib/credit-approval-call-http.ts", {
  "@/lib/credit-approval-errors": {},
  "@/lib/credit-approval-http": { approvalPrivateHeaders: { "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff" } },
  "@/lib/credit-approval-call-file": {},
});
const eventId = "ce6719dc-f861-439a-91dd-3d781944ab29";
const otherEventId = "395f4da3-f869-41bb-9553-ab145d608693";
const user = (patch = {}) => ({ id: 7, activo: true, rolNombre: "ADMIN", aliadoAccesoCodigo: "FINSERPAY",
  aliadoAccesoId: 2, sedeId: 5, sedeAccesoActiva: true, aliadoAccesoActivo: true, ...patch });
const recording = { bytes: Buffer.from([0, 1, 2, 3, 4, 5]), mimeType: "audio/ogg", fileName: "bienvenida.ogg" };
function fixture(options = {}) {
  let actor = options.actor === undefined ? user() : options.actor;
  let permitted = options.permitted !== false;
  const reads = [], scopes = [];
  const deps = {
    getUser: async () => actor,
    getSeller: async () => options.seller ?? null,
    findCredit: async (id, scope) => { scopes.push(JSON.parse(JSON.stringify(scope))); return permitted && id === 72 ? { id } : null; },
    loadRecording: async (creditId, id) => {
      reads.push({ creditId, eventId: id });
      options.afterLoad?.({ revoke: () => { permitted = false; }, logout: () => { actor = null; } });
      if (options.error) throw options.error;
      return creditId === 72 && id === eventId && options.missing !== true ? recording : null;
    },
    audioResponse: audio.approvalCallAudioResponse,
  };
  const GET = http.createCreditWelcomeVoiceRecordingHandler(deps);
  const read = ({ creditId = "72", id = eventId, range } = {}) => GET(new Request(`https://finser.test/api/creditos/${creditId}/bienvenida-voz/${id}/grabacion`, {
    headers: range ? { range } : {},
  }), { params: Promise.resolve({ id: creditId, eventId: id }) });
  return { GET, read, reads, scopes, deps };
}

test("private archived audio requires the same active nominal credit scope before any byte lookup", async () => {
  for (const actor of [null, user({ activo: false }), user({ sedeAccesoActiva: false }), user({ aliadoAccesoActivo: false }),
    user({ rolNombre: "VENDEDOR" }), user({ aliadoAccesoCodigo: "OTHER" }), user({ rolNombre: "ANALISTA_APROBACION", aliadoAccesoCodigo: "OTHER" })]) {
    const f = fixture({ actor });
    assert.equal((await f.read()).status, actor ? 403 : 401);
    assert.equal(f.reads.length, 0);
  }
  const denied = fixture({ permitted: false });
  assert.equal((await denied.read()).status, 404); assert.equal(denied.reads.length, 0);
  const otherCredit = fixture(); assert.equal((await otherCredit.read({ creditId: "73" })).status, 404);
  assert.equal(otherCredit.reads.length, 0);
  for (const creditId of ["0", "bad", "1e2"]) {
    const f = fixture(); assert.equal((await f.read({ creditId })).status, 400); assert.equal(f.reads.length, 0);
  }
  const malformed = fixture(); assert.equal((await malformed.read({ id: "not-an-event" })).status, 400);
  assert.equal(malformed.reads.length, 0);
});

test("archived bytes are scoped by exact credit and event; missing or foreign audio stays private", async () => {
  const f = fixture(); assert.equal((await f.read({ id: otherEventId })).status, 404);
  assert.deepEqual(f.reads, [{ creditId: 72, eventId: otherEventId }]);
  assert.equal((await fixture({ missing: true }).read()).status, 404);
  const failed = await fixture({ error: new Error("private database or provider detail") }).read();
  assert.equal(failed.status, 503); assert.doesNotMatch(await failed.text(), /database|provider detail/);
  for (const afterLoad of [({ revoke }) => revoke(), ({ logout }) => logout()]) {
    const revoked = fixture({ afterLoad });
    const response = await revoked.read(); assert.ok([401, 404].includes(response.status));
    assert.match(response.headers.get("content-type"), /application\/json/);
  }
});

test("private audio playback preserves full, suffix and bounded Range without public URLs or shared cache", async () => {
  for (const [range, status, expected, contentRange] of [
    [undefined, 200, [0, 1, 2, 3, 4, 5], null], ["bytes=1-3", 206, [1, 2, 3], "bytes 1-3/6"],
    ["bytes=-2", 206, [4, 5], "bytes 4-5/6"], ["bytes=4-", 206, [4, 5], "bytes 4-5/6"],
  ]) {
    const response = await fixture().read({ range });
    assert.equal(response.status, status); assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], expected);
    assert.equal(response.headers.get("content-range"), contentRange);
    assert.equal(response.headers.get("accept-ranges"), "bytes");
    assert.equal(response.headers.get("cache-control"), "private, no-store, max-age=0");
    assert.equal(response.headers.get("vary"), "Authorization, Cookie");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("content-type"), "audio/ogg");
    assert.match(response.headers.get("content-disposition"), /^inline;/);
  }
  for (const range of ["bytes=8-9", "bytes=-0", "bytes=1-2,4-5", "nonsense"]) {
    const response = await fixture().read({ range });
    assert.equal(response.status, 416); assert.equal(response.headers.get("content-range"), "bytes */6");
  }
});

test("central analysts can download while scoped sellers and ally administrators retain only existing history", async () => {
  const analyst = fixture({ actor: user({ rolNombre: "ANALISTA_APROBACION" }) });
  assert.equal((await analyst.read()).status, 200); assert.deepEqual(analyst.scopes, [{}, {}]);
  const seller = fixture({ actor: user({ rolNombre: "VENDEDOR", aliadoAccesoCodigo: "OTHER", aliadoAccesoId: 9 }),
    seller: { activo: true, tipoPerfil: "VENDEDOR", sedeId: 5 } });
  assert.equal((await seller.read()).status, 403);
  assert.equal(seller.reads.length, 0);
  assert.deepEqual(seller.scopes, [{ sedeId: { in: [5] } }]);
  for (const other of [seller, fixture({ actor: user({ aliadoAccesoCodigo: "OTHER", aliadoAccesoId: 9 }) })]) {
    const GET = http.createCreditWelcomeVoiceReadHandler({ ...other.deps, safeUrl: value => value,
      listCalls: async () => [{ id: eventId, creditId: 72, recordingUrl: "https://app.dapta.ai/call-log/private" }],
      listArchives: async () => assert.fail("Non-central history must not query private archive metadata"),
    });
    const response = await GET(new Request("https://finser.test/history"), { params: Promise.resolve({ id: "72" }) });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.items[0].audioStorage, "DAPTA_PRIVATE_LINK");
    assert.equal(body.items[0].recordingArchive, undefined);
  }
});

test("history exposes only safe archived metadata for events of the authorized credit", async () => {
  const f = fixture();
  const GET = http.createCreditWelcomeVoiceReadHandler({ ...f.deps, safeUrl: () => null,
    listCalls: async () => [{ id: eventId, creditId: 72, recordingUrl: null, transcript: "not public", snapshot: { document: "not public" } },
      { id: otherEventId, creditId: 73, recordingUrl: null }],
    listArchives: async id => { assert.equal(id, 72); return [{ eventId, importedAt: "2026-12-17T15:00:00Z", bytes: Buffer.from("private"), sha256: "private" },
      { eventId: otherEventId, importedAt: "2026-12-17T15:00:00Z" }]; },
  });
  const response = await GET(new Request("https://finser.test/api/creditos/72/bienvenida-voz"), { params: Promise.resolve({ id: "72" }) });
  assert.equal(response.status, 200);
  const body = await response.json(); assert.equal(body.items.length, 1);
  assert.equal(body.items[0].audioStorage, "FINSERPAY_PRIVATE");
  assert.deepEqual(body.items[0].recordingArchive, { importedAt: "2026-12-17T15:00:00.000Z" });
  assert.doesNotMatch(JSON.stringify(body), /private|not public|sha256|bytes|transcript|snapshot/);
});

test("credit and Attention route modules bind the scoped archive handlers without provider clients", async () => {
  const f = fixture(); const calls = [];
  const route = loadReissueModule("app/api/creditos/[id]/bienvenida-voz/[eventId]/grabacion/route.ts", {
    "@/lib/auth": { getSessionUser: async () => user() },
    "@/lib/seller-auth": { getSellerSessionUser: async () => null },
    "@/lib/prisma": { default: { credito: { findFirst: async input => {
      assert.deepEqual(JSON.parse(JSON.stringify(input.where)), { AND: [{ id: 72 }, {}] }); return { id: 72 };
    } } } },
    "@/lib/credit-welcome-voice-http": http,
    "@/lib/credit-approval-call-http": audio,
    "@/lib/credit-welcome-recording-archive-store": { loadCreditWelcomeRecordingArchive: async (_db, creditId, id) => {
      calls.push({ creditId, eventId: id }); return recording;
    } },
  });
  const response = await route.GET(new Request("https://finser.test/audio", { headers: { range: "bytes=1-2" } }),
    { params: Promise.resolve({ id: "72", eventId }) });
  assert.equal(response.status, 206); assert.deepEqual(calls, [{ creditId: 72, eventId }]);
  const attention = loadReissueModule("app/api/atencion/solicitudes/[id]/bienvenida/voz/[eventId]/grabacion/route.ts", {
    "@/lib/atencion-work-welcome-http": { attentionWorkWelcomeHandlers: { archiveRecording: f.GET } },
  });
  assert.equal(attention.GET, f.GET);
});
