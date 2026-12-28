import {residentCollectionsRuntime} from '@/lib/integraciones/movil-ai/collections-live/resident'

export const runtime='nodejs'
export const dynamic='force-dynamic'

// Signed observer. Only the resident FINSER worker has dispatch authority.
export function POST(request:Request){return residentCollectionsRuntime().POST(request)}
