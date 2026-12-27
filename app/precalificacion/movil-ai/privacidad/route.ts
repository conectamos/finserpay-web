import {randomBytes} from 'node:crypto'
import {renderOriginationPrivacyNoticePage} from '@/lib/integraciones/movil-ai/holder-data-intake/form'
import {MULTI_FINANCE_PRIVACY_NOTICE} from '@/lib/integraciones/movil-ai/multi-finance-origination/privacy-notice'

export const runtime='nodejs'
export const dynamic='force-dynamic'

export function GET(){
  if(!MULTI_FINANCE_PRIVACY_NOTICE.approvedForRealClients)return new Response(null,{status:404})
  const nonce=randomBytes(18).toString('base64')
  return new Response(renderOriginationPrivacyNoticePage(nonce,MULTI_FINANCE_PRIVACY_NOTICE),{headers:{
    'content-type':'text/html; charset=utf-8',
    'cache-control':'no-store',
    'referrer-policy':'no-referrer',
    'x-content-type-options':'nosniff',
    'x-frame-options':'DENY',
    'content-security-policy':`default-src 'none'; style-src 'nonce-${nonce}'; img-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'`,
  }})
}
