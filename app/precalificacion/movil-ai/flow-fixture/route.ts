import { parseFixtureDatabaseConfiguration } from '../../../../lib/finser-flow-fixture-runtime'
import { protectedFixturePage } from '../../../../lib/finser-flow-fixture-protected'

export const runtime='nodejs'
export const dynamic='force-dynamic'
export function GET(){
  if(!parseFixtureDatabaseConfiguration(process.env,new Date()))return new Response(null,{status:404,headers:{'cache-control':'no-store','x-robots-tag':'noindex, nofollow'}})
  return protectedFixturePage()
}
