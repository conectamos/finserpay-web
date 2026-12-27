import {multiFinanceOriginationRuntime} from '@/lib/integraciones/movil-ai/multi-finance-origination/runtime'

export const runtime='nodejs'
export const dynamic='force-dynamic'
export function POST(request:Request){return multiFinanceOriginationRuntime.statusPOST(request)}
