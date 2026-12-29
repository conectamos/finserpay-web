import { bootstrapStage, prepareVolumeAndDropPrivileges } from './bootstrap.mjs'

try {
  await prepareVolumeAndDropPrivileges()
  // Service imports read configuration and secrets only after verification.
  await import('./main.mjs')
} catch (error) {
  console.error(`MOVIL_AUDIO_STARTUP_UNAVAILABLE ${bootstrapStage(error)}`)
  process.exitCode = 1
}
