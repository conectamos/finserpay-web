import { finserRuntime } from '@/lib/integraciones/movil-ai/server-instance'
export const runtime='nodejs'
export const dynamic='force-dynamic'
export function GET(request:Request){return finserRuntime.continuationGET(request)}
export function POST(request:Request){return finserRuntime.continuationPOST(request)}
