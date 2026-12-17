import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const input = {
  documentNumber: '987654321', solicitudId: 48,
  assessmentId: 'eb14adc7-d622-4dbe-93e0-dfd944d35baa',
  initialPaymentPercentage: 22.5, maxFinancedAmount: 2400000,
  reason: 'Autorización documentada por el administrador central',
  riskAcknowledged: true, mutationId: 'c63a5f86-71d9-4f02-9615-714d27fdac6a',
};
class ManualError extends Error { constructor(code) { super(code); this.code = code; } }
class StorageError extends Error { constructor(code) { super(code); this.code = code; } }
function harness(kind, options = {}) {
  const calls = [];
  const logs = [];
  const imports = {
    'next/server': { NextResponse: { json: (body, init) => Response.json(body, init) } },
    '@/lib/datacredito/admin-access': { getDataCreditoCentralAdmin: async () => options.auth ?? { ok: true, user: { id: 7 } } },
    '@/lib/datacredito/manual-sale-authorization': {
      ManualSaleAuthorizationError: ManualError,
      previewManualSaleAuthorization: async (...args) => {
        calls.push({ kind: 'preview', args });
        if (options.error) throw options.error;
        return options.preview ?? { candidates: [] };
      },
      createManualSaleAuthorization: async body => {
        calls.push({ kind: 'create', body });
        if (options.error) throw options.error;
        return { idempotent: options.idempotent === true, authorization: {
          id: 'synthetic-grant', solicitudId: input.solicitudId,
          offer: { initialPaymentPercentage: input.initialPaymentPercentage, maxFinancedAmount: input.maxFinancedAmount },
          expiresAt: new Date('2027-01-02T12:00:00Z'), documentHash: 'private-hash', actorUserId: 7,
        } };
      },
    },
    '@/lib/datacredito/storage': { DataCreditoStorageConfigurationError: StorageError },
    '@/lib/document-blacklist-response': { documentBlacklistErrorResponse: () => options.blacklistResponse ?? null },
  };
  const load = file => {
    const module = { exports: {} };
    const code = ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    runInNewContext(code, { module, exports: module.exports, require: name => imports[name] ?? require(name), Request, Response, Date, console: { error: (...args) => logs.push(args) } });
    return module.exports;
  };
  const shared = load('../app/api/creditos/datacredito/autorizaciones-manuales/responses.ts');
  imports['./responses'] = shared;
  imports['../responses'] = shared;
  return { calls, logs, route: load(`../app/api/creditos/datacredito/autorizaciones-manuales/${kind === 'search' ? 'buscar/' : ''}route.ts`) };
}
const request = body => new Request('https://finserpay.example/api', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

for (const kind of ['search', 'create']) {
  for (const status of [401, 403]) test(`${kind}: acceso central antes de leer la solicitud (${status})`, async () => {
    const h = harness(kind, { auth: { ok: false, status } });
    const bodyMustNotBeRead = new Proxy({}, { get() { throw Error('Acceso denegado antes de leer'); } });
    const response = await h.route.POST(bodyMustNotBeRead);
    assert.equal(response.status, status);
    assert.equal(h.calls.length, 0);
    assert.match(response.headers.get('cache-control'), /private.*no-store/);
  });
  test(`${kind}: únicamente POST y cuerpo JSON válido`, async () => {
    const h = harness(kind);
    assert.equal(h.route.GET, undefined);
    for (const body of [null, [], 2, 'invalid']) assert.equal((await h.route.POST(request(body))).status, 400);
    assert.equal((await h.route.POST(new Request('https://finserpay.example/api', { method: 'POST', body: '{' }))).status, 400);
    assert.equal(h.calls.length, 0);
  });
}

test('búsqueda privada atribuye actor de sesión sin crear ni transmitir campos arbitrarios', async () => {
  const candidate = { solicitudId: input.solicitudId, assessmentId: input.assessmentId };
  const h = harness('search', { preview: { candidates: [candidate] } });
  const response = await h.route.POST(request({ documentNumber: input.documentNumber, actorUserId: 999, approve: true }));
  assert.equal(response.status, 200);
  assert.deepEqual([...h.calls[0].args], [input.documentNumber, 7]);
  assert.equal(h.calls[0].kind, 'preview');
  assert.deepEqual((await response.json()).candidates, [candidate]);
});

test('autorización conserva ambas condiciones y atribuye actor central real', async () => {
  const h = harness('create');
  const response = await h.route.POST(request({ ...input, actorUserId: 999, offer: { maxFinancedAmount: 9000000 }, decision: 'APROBADO', active: true }));
  assert.equal(response.status, 201);
  assert.deepEqual(JSON.parse(JSON.stringify(h.calls[0].body)), { ...input, actorUserId: 7 });
  const body = await response.json();
  assert.deepEqual(body.authorization, { id: 'synthetic-grant', solicitudId: input.solicitudId, initialPaymentPercentage: 22.5, maxFinancedAmount: 2400000, expiresAt: '2027-01-02T12:00:00.000Z' });
  assert.equal(JSON.stringify(body).includes('private-hash'), false);
  assert.match(response.headers.get('cache-control'), /no-store/);
});

test('reintento idempotente conserva respuesta de la autorización existente', async () => {
  const h = harness('create', { idempotent: true });
  const response = await h.route.POST(request(input));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).idempotent, true);
});

test('errores de backend fallan cerrados sin publicar documentos ni payloads privados', async () => {
  for (const [error, status, code] of [
    [new ManualError('MANUAL_SALE_INVALID_INITIAL'), 400, 'MANUAL_SALE_INVALID_INITIAL'],
    [new ManualError('MANUAL_SALE_CENTRAL_ADMIN_REQUIRED'), 403, 'MANUAL_SALE_CENTRAL_ADMIN_REQUIRED'],
    [new ManualError('MANUAL_SALE_SOURCE_CHANGED'), 409, 'MANUAL_SALE_SOURCE_CHANGED'],
    [new StorageError('SCHEMA_NOT_READY'), 503, 'SCHEMA_NOT_READY'],
    [new Error(`private document ${input.documentNumber}`), 503, 'MANUAL_SALE_UNAVAILABLE'],
  ]) {
    const h = harness('create', { error });
    const response = await h.route.POST(request(input));
    const body = await response.json();
    assert.equal(response.status, status);
    assert.equal(body.code, code);
    assert.equal(JSON.stringify([body, h.logs]).includes(input.documentNumber), false);
  }
});

test('lista negra mantiene la respuesta de bloqueo del backend', async () => {
  const h = harness('create', { error: new Error('blocked'), blacklistResponse: Response.json({ code: 'DOCUMENT_BLACKLISTED' }, { status: 409 }) });
  const response = await h.route.POST(request(input));
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, 'DOCUMENT_BLACKLISTED');
});
