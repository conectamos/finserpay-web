export type ArchiveDiagnosticStage =
  | 'http-body-rejected' | 'http-route-rejected'
  | 'transport-headers-rejected' | 'transport-clock-rejected' | 'transport-mac-rejected'
  | 'transport-authenticated' | 'transport-json-rejected' | 'transport-submission-rejected'
  | 'source-time-rejected' | 'origin-rejected' | 'origin-verified'
  | 'case-pins-rejected' | 'reader-connect-error' | 'reader-tls-rejected' | 'reader-tls-verified' | 'reader-check-rejected' | 'reader-ready'
  | 'principal-missing' | 'principal-rejected' | 'principal-verified' | 'case-lookup-error' | 'case-rejected' | 'case-verified'
  | 'writer-connect-error' | 'writer-login-rejected' | 'writer-role-rejected' | 'writer-ready'
  | 'store-record-rejected' | 'store-connect-error' | 'store-role-rejected' | 'store-existing-rejected'
  | 'store-prior-rejected' | 'store-insert-rejected' | 'store-transaction-error' | 'store-commit-error'
  | 'store-registered' | 'store-duplicate' | 'store-blocked' | 'handler-error'

export type ArchiveDiagnostic=(stage:ArchiveDiagnosticStage,error?:unknown)=>void

/** Logs only constant stage labels and a database SQLSTATE from a recognized driver error.
 * No identifiers, keys, raw errors, messages, stacks, body, status data or user attributes. */
export function createArchiveDiagnostic(log:(message:string)=>void=message=>console.warn(message)):ArchiveDiagnostic{
  const preauth=new Set<ArchiveDiagnosticStage>(['http-body-rejected','http-route-rejected','transport-headers-rejected','transport-clock-rejected','transport-mac-rejected'])
  let lastPreauth=0
  return (stage,error)=>{
    if(preauth.has(stage)){
      const now=Date.now();if(now-lastPreauth<60_000)return;lastPreauth=now
    }
    const code=error&&typeof error==='object'&&'code' in error&&typeof error.code==='string'&&/^[0-9A-Z]{5}$/.test(error.code)?error.code:undefined
    try{log(JSON.stringify({event:'mfin-consent-archive-diagnostic',stage,...(code?{sqlState:code}:{})}))}catch{}
  }
}
