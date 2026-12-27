import {holderDataIntakeRuntime} from '@/lib/integraciones/movil-ai/holder-data-intake/runtime'
export const runtime='nodejs'
export const dynamic='force-dynamic'
export function GET(request:Request){return holderDataIntakeRuntime.formGET(request)}
export function POST(request:Request){return holderDataIntakeRuntime.formPOST(request)}
