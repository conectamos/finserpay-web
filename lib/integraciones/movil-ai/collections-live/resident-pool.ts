import {Pool,type PoolConfig} from 'pg'

/** The server statement timeout cannot settle a query if the network loses
 * its response. Apply a slightly longer client deadline; the existing scoped
 * callers discard a failed connection rather than reuse its transaction. */
export function createRecoverableCollectionsPool(config:PoolConfig){
  const statementLimit=typeof config.statement_timeout==='number'?config.statement_timeout:8000
  const pool=new Pool({...config,query_timeout:Math.max(12_000,statementLimit+4000),keepAlive:true,keepAliveInitialDelayMillis:5000})
  let lastReported=-Infinity
  // pg removes an idle client that failed. A listener keeps a transient idle
  // socket disconnect from crashing the entire FINSER web process.
  pool.on('error',()=>{
    const at=Date.now()
    if(at-lastReported<60_000)return
    lastReported=at
    try{console.warn('[collections-resident] idle connection lost; pool will replace it')}catch{/* diagnostics never interrupt recovery */}
  })
  return pool
}
