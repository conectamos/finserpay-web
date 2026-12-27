import {multiFinanceOriginationAdmission} from '@/lib/integraciones/movil-ai/multi-finance-origination/admission-runtime'

export const runtime='nodejs'
export const dynamic='force-dynamic'
export function POST(request:Request){return multiFinanceOriginationAdmission(request)}
