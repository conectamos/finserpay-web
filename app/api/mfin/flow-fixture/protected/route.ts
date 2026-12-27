import { createFixtureProtectedHandler } from '../../../../../lib/finser-flow-fixture-protected'
import { getFinserFlowFixtureService } from '../../../../../lib/finser-flow-fixture-runtime'

export const runtime='nodejs'
export const dynamic='force-dynamic'
export function POST(request:Request){
  return createFixtureProtectedHandler({getService:getFinserFlowFixtureService})(request)
}
