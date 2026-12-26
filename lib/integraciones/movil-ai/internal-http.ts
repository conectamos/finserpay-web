import type { createFinserCaptureService } from './capture-service'

type Service = ReturnType<typeof createFinserCaptureService>
type Operation = 'consent' | 'result'
type AuthenticatedOperation = { payload: unknown; principal: unknown; allyId: number; caseRef: string }
type Authentication = (operation: Operation, input: { method: string; path: string; headers: Headers; body: Uint8Array }) => Promise<AuthenticatedOperation | null>
const paths = { consent: '/api/mfin/internal/consent', result: '/api/mfin/internal/result' } as const
const maxBytes = 16_384

function reply(status: number, body: Record<string, unknown> = { ok: false }) {
  return Response.json(body, { status, headers: { 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer' } })
}

async function readBody(request: Request): Promise<Uint8Array | null> {
  const size = request.headers.get('content-length')
  if (size !== null && (!/^\d+$/.test(size) || Number(size) > maxBytes) || !request.body ||
      request.headers.get('content-type') !== 'application/json') return null
  const reader = request.body.getReader(), chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) return null
      chunks.push(value)
    }
    if (size !== null && Number(size) !== total) return null
    const body = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength }
    return body
  } finally { await reader.cancel().catch(() => undefined) }
}

/**
 * Unmounted internal route candidate. The authenticator must resolve real service/employee
 * credentials and the authorized ally and case (not claims from the JSON body).
 * The FINSER service independently checks consent and verified assessment evidence.
 */
export function createFinserCaptureInternalHandler(config: {
  enabled?: boolean; origin?: string; service?: Service; authenticate?: Authentication
}) {
  return async (request: Request): Promise<Response> => {
    if (config.enabled !== true || !config.origin || !config.service || !config.authenticate) return reply(404)
    try {
      const url = new URL(request.url), origin = new URL(config.origin)
      if (origin.protocol !== 'https:' || origin.pathname !== '/' || origin.search || origin.hash || origin.username || origin.password ||
          url.origin !== origin.origin || url.search || url.hash) return reply(404)
      if (request.method !== 'POST') return reply(405)
      const operation = (Object.keys(paths) as Operation[]).find(value => paths[value] === url.pathname)
      if (!operation) return reply(404)
      const body = await readBody(request)
      if (!body) return reply(413)
      const authenticated = await config.authenticate(operation, { method: request.method, path: url.pathname, headers: request.headers, body })
      if (!authenticated || !Number.isSafeInteger(authenticated.allyId) || authenticated.allyId < 1 ||
          !/^MFIN-[a-f0-9]{32}$/.test(authenticated.caseRef) || !authenticated.payload ||
          typeof authenticated.payload !== 'object' || !Object.hasOwn(authenticated.payload, 'caseRef') ||
          (authenticated.payload as { caseRef: string }).caseRef !== authenticated.caseRef) return reply(401)
      if (operation === 'consent') {
        const result = await config.service.recordConsent(authenticated.payload, authenticated.principal)
        return reply(200, { ok: true, status: result.status, receipt: result.receipt })
      }
      const result = await config.service.recordVerifiedResult(authenticated.allyId, authenticated.caseRef, authenticated.payload, authenticated.principal)
      return reply(200, { ok: true, resultRef: result.resultRef })
    } catch { return reply(409) }
  }
}
