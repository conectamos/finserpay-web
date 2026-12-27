import {installedDeliveryStatusRoute} from '@/lib/integraciones/movil-ai/delivery-status-installed-source'

export const runtime='nodejs'
export const dynamic='force-dynamic'
export const POST=installedDeliveryStatusRoute(process.env)
