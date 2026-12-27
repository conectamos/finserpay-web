import {createDeliveryStatusRuntime} from './delivery-status'
import type {OfficialDeliverySource} from './delivery-status'

/** Mount from app/api/mfin/delivery-status/route.ts after approved installation.
 * Without a privately composed canonical source this serves 503, regardless
 * of environment flags. A caller may not install a source dynamically. */
export function createDeliveryStatusRoute(env:Record<string,string|undefined>,installedSource?:OfficialDeliverySource){
  return createDeliveryStatusRuntime(env,installedSource)
}
