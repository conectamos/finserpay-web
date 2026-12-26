import {createHash} from 'node:crypto'

export const RISK_CONSENT_VERSION='risk-finser-v1' as const
export const REUSE_CONSENT_VERSION='reuse-finser-v1' as const
export type FinancialConsentVersion=typeof RISK_CONSENT_VERSION|typeof REUSE_CONSENT_VERSION
export const RISK_CONSENT_DIGEST='f95d0753f63720d0e7569fc5e9b95d8d81007b0a69075e617fc8aa9d72570ee7'

// A reuse act authorizes continuation only. It is never an authority to run a credit inquiry.
export const approvedFinserReuseAct=Object.freeze({
  version:REUSE_CONSENT_VERSION,
  purpose:'continue-existing-financing',
  text:'¿Autorizas a FINSER PAY S.A.S. a utilizar tu evaluación de financiación vigente y los datos que nos suministres para completar tu solicitud de compra de celular? Tu decisión es voluntaria. Esta etapa no implica una nueva consulta a DataCrédito Experian',
  yes:'SÍ AUTORIZO',
  no:'NO AUTORIZO',
  privacyPolicy:'https://finserpay.com/politica-privacidad',
} as const)

export const REUSE_CONSENT_DIGEST=createHash('sha256').update(JSON.stringify([
  approvedFinserReuseAct.purpose,approvedFinserReuseAct.version,approvedFinserReuseAct.text,
  approvedFinserReuseAct.yes,approvedFinserReuseAct.no,
]),'utf8').digest('hex')

export function isFinancialConsentVersion(value:unknown):value is FinancialConsentVersion{
  return value===RISK_CONSENT_VERSION||value===REUSE_CONSENT_VERSION
}

export function approvedActDigest(version:FinancialConsentVersion):string{
  return version===REUSE_CONSENT_VERSION?REUSE_CONSENT_DIGEST:RISK_CONSENT_DIGEST
}

export function isApprovedContinuationActDigest(value:unknown):value is string{
  return value===RISK_CONSENT_DIGEST||value===REUSE_CONSENT_DIGEST
}
