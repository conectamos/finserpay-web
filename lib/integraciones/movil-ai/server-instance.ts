import {createFinserCaptureRuntime} from './server-runtime'
import {institutionInstalledBindings} from './institution-installed-bindings'

// Next.js route modules import this server-only instance. No connection or worker is started at import.
// All switches default to false, and the unprovisioned institution returns null even if a flag is set.
export const finserRuntime=createFinserCaptureRuntime({
  enabled:process.env.FINSER_MFIN_CAPTURE_ENABLED==='true',
  resultsEnabled:process.env.FINSER_MFIN_VERIFIED_RESULTS_ENABLED==='true',
  callbacksEnabled:process.env.FINSER_MFIN_CALLBACKS_ENABLED==='true',
  pollingEnabled:process.env.FINSER_MFIN_OUTBOX_POLL_ENABLED==='true',
  proofEnabled:process.env.FINSER_MOVIL_INDIVIDUAL_PROOF_ENABLED==='true',
  continuationEnabled:process.env.FINSER_MOVIL_CONTINUATION_ENABLED==='true',
  preexistingReturnEnabled:process.env.FINSER_MFIN_PREEXISTING_RETURN_ENABLED==='true',
  preexistingQuoteEnabled:process.env.FINSER_MFIN_PREEXISTING_QUOTE_ENABLED==='true',
  mode:'institutional',
  finserOrigin:process.env.FINSER_MFIN_PUBLIC_ORIGIN,
  conectamosOrigin:process.env.FINSER_MFIN_CONECTAMOS_ORIGIN,
  movilOrigin:process.env.FINSER_MFIN_MOVIL_ORIGIN,
  bindings:institutionInstalledBindings(),
})
