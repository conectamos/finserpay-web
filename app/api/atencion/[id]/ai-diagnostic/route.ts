import { getAttentionAccess, attentionUuid } from '@/lib/atencion-core'
import { loadAttentionAiDiagnostic } from '@/lib/atencion-ai-diagnostic'
import { attentionHttpError, attentionJson } from '@/lib/atencion-http'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(_request: Request, context: { params: Promise<{id:string}> }) {
  try {
    const actor = await getAttentionAccess()
    const result = await loadAttentionAiDiagnostic(actor, attentionUuid((await context.params).id))
    return attentionJson(result, result.state==='unavailable'?503:200)
  } catch (error) { return attentionHttpError(error) }
}
