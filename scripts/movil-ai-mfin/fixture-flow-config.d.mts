import type { KeyObject } from 'node:crypto'

export type FixtureEnvironment = Record<string, string | undefined>
export type FixtureMetaConfiguration = { origin: string; expiresAtMs: number; appSecret: string; privateKey: KeyObject }
export function inspectFixtureMetaConfiguration(env: FixtureEnvironment, now: Date): {
  configuration: FixtureMetaConfiguration | null
  reason: 'disabled' | 'origin' | 'expiry' | 'meta-app' | 'meta-secret' | 'meta-key' | 'meta-key-pin' | 'verified'
}
export function fixtureKey(raw: string | undefined): Buffer | null
export function inspectFixtureOperationalKeys(env: FixtureEnvironment, institution: boolean): 'runtime-key' | 'institution-key-id' | 'institution-key' | 'reused-key' | 'verified'
