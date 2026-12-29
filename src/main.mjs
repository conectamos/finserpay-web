import { readFile, realpath, stat, chmod } from 'node:fs/promises'
import { createWhisperCpuProvider, MODEL_SHA, QUALITY_MODEL_SHA, verifiedFile } from './transcriber.mjs'
import { openLedger } from './ledger.mjs'
import { createAudioServer } from './server.mjs'
import { assertUnprivilegedRuntime } from './bootstrap.mjs'

await assertUnprivilegedRuntime()

const CLI = '/opt/whisper/whisper-cli'
const MODEL = '/opt/whisper/ggml-base-q8_0.bin'
const QUALITY_MODEL = '/opt/whisper/ggml-small-q5_1.bin'
const FFMPEG = '/usr/bin/ffmpeg'
const LEDGER = '/data/audio-ledger.sqlite'
const hashPattern = /^[a-f0-9]{64}$/
const key = value => hashPattern.test(value ?? '') && !/^0+$/.test(value) ? Buffer.from(value, 'hex') : null
const enabled = process.env.MOVIL_AUDIO_ENABLED === 'true'
const port = Number(process.env.PORT ?? 8080)
if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid service port')

let provider, ledger, requestKey
if (enabled) {
  let stage = 'CONFIGURATION'
  try {
    requestKey = key(process.env.MOVIL_AUDIO_HMAC_KEY_HEX)
    const ledgerKey = key(process.env.MOVIL_AUDIO_LEDGER_KEY_HEX)
    if (!requestKey || !ledgerKey || requestKey.equals(ledgerKey) ||
        (process.env.MOVIL_AUDIO_LEDGER_PATH ?? LEDGER) !== LEDGER) throw new Error('Invalid service config')
    stage = 'ENGINE_MANIFEST'
    const manifest = JSON.parse(await readFile('/opt/whisper/manifest.json', 'utf8'))
    if (!hashPattern.test(manifest.cliSha256 ?? '') || !hashPattern.test(manifest.ffmpegSha256 ?? '') ||
        manifest.modelSha256 !== MODEL_SHA || manifest.qualityModelSha256 !== QUALITY_MODEL_SHA) {
      throw new Error('Invalid engine manifest')
    }
    stage = 'ENGINE_INTEGRITY'
    await Promise.all([verifiedFile(CLI, manifest.cliSha256), verifiedFile(FFMPEG, manifest.ffmpegSha256), verifiedFile(MODEL, MODEL_SHA),
      verifiedFile(QUALITY_MODEL, QUALITY_MODEL_SHA)])
    stage = 'VOLUME_ACCESS'
    if (await realpath('/data') !== '/data' || !(await stat('/data')).isDirectory()) throw new Error('Invalid ledger directory')
    process.umask(0o077)
    stage = 'LEDGER_OPEN'
    ledger = openLedger({ path: LEDGER, key: ledgerKey })
    stage = 'LEDGER_MAINTAIN'
    await chmod(LEDGER, 0o600)
    ledger.maintain()
    stage = 'PROVIDER'
    provider = createWhisperCpuProvider({ cliPath: CLI, cliSha256: manifest.cliSha256, modelPath: MODEL, qualityModelPath: QUALITY_MODEL,
      ffmpegPath: FFMPEG, ffmpegSha256: manifest.ffmpegSha256, tempRoot: '/tmp/movil-audio' })
  } catch {
    // Keep the service unavailable on invalid keys, volume or executable integrity.
    console.error(`MOVIL_AUDIO_STARTUP_UNAVAILABLE ${stage}`)
    try { ledger?.close() } catch { /* No database diagnostics in startup logs. */ }
    ledger = undefined
    requestKey = undefined
  }
}
const server = createAudioServer({ enabled, key: requestKey, ledger, provider })
const maintenance = ledger ? setInterval(() => {
  try { ledger.maintain() } catch { /* Next request also performs bounded maintenance. */ }
}, 60_000) : null
maintenance?.unref()
server.on('error', () => {
  console.error('MOVIL_AUDIO_STARTUP_UNAVAILABLE LISTEN')
  process.exitCode = 1
})
server.listen({ port, host: '::', ipv6Only: false }, () => {
  if (!enabled || (provider && ledger && requestKey)) console.log(`MOVIL_AUDIO_STARTUP_READY ${enabled ? 'ready' : 'disabled'}`)
})
function stop() {
  if (maintenance) clearInterval(maintenance)
  server.close(() => ledger?.close())
}
process.once('SIGTERM', stop)
process.once('SIGINT', stop)
