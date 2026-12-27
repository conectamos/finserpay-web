import { createFixtureInstitutionHandler, parseFixtureInstitutionKeys } from '../../../../../lib/finser-flow-fixture-institution'
import { getFinserFlowFixtureService } from '../../../../../lib/finser-flow-fixture-runtime'

export const runtime='nodejs'
export const dynamic='force-dynamic'
export function POST(request:Request){
  const operation='provision'
  return createFixtureInstitutionHandler({operation,keys:parseFixtureInstitutionKeys(operation,process.env),getService:getFinserFlowFixtureService})(request)
}
