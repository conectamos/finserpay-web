import { finserRuntime } from '@/lib/integraciones/movil-ai/server-instance'
export const runtime='nodejs'
export const dynamic='force-dynamic'
export function POST(request:Request){return finserRuntime.continuationIssuePOST(request)}
