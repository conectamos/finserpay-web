import { createFixtureMetaFlowHandler, parseFixtureMetaConfiguration } from '../../../../../lib/finser-meta-flow-server'
import { getFinserFlowFixtureService } from '../../../../../lib/finser-flow-fixture-runtime'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  const configuration = parseFixtureMetaConfiguration(process.env, new Date())
  return createFixtureMetaFlowHandler({ configuration, getService: getFinserFlowFixtureService,
    reportAuthStage: stage => console.info(JSON.stringify({ event: 'finser_flow_fixture_auth', stage })) })(request)
}
