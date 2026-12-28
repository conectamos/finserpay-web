import {createCollectionsControlRuntime} from '@/lib/integraciones/movil-ai/collections-live/control'
export const runtime='nodejs'
export const dynamic='force-dynamic'
const control=createCollectionsControlRuntime(process.env)
export function POST(request:Request){return control.POST(request)}
