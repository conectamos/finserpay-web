import {shadowRuntime} from '@/lib/integraciones/movil-ai/collections-shadow/runtime'

export const runtime='nodejs'
export const dynamic='force-dynamic'

/** Observer-only endpoint. A production send or conversation takeover cannot
 * be requested through this route. */
export function POST(request:Request){return shadowRuntime.POST(request)}
