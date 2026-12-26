import { consentArchivePOST } from '@/lib/integraciones/movil-ai/consent-archive/consent-archive-server-instance'

export const runtime='nodejs'
export const dynamic='force-dynamic'
export function POST(request:Request){return consentArchivePOST(request)}
