import {createHash, createHmac, randomUUID, timingSafeEqual} from 'node:crypto'

export const MAX_VOICE_BYTES = 4 * 1024 * 1024
export const MAX_VOICE_DURATION_MS = 30_000
const MAX_LEASE_MS = 45_000
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const HASH = /^[a-f0-9]{64}$/
const acceptedMime = ['audio/ogg', 'audio/wav'] as const

export type VoiceClaim = {
  inboundId: string
  lease: string
  mediaId: string
  mimeType: typeof acceptedMime[number]
  sha256: string
  deadline: Date
}

export type TranscriptionResult = {
  text: string
  confidence: number
  durationMs: number
}

type Failure = 'invalid-media' | 'download-unavailable' | 'transcription-unavailable' | 'uncertain-transcript' | 'lease-expired'
type Store = {
  claim(): Promise<VoiceClaim | null>
  check(claim: VoiceClaim): Promise<boolean>
  complete(claim: VoiceClaim, result: TranscriptionResult, byteCount: number): Promise<boolean>
  fail(claim: VoiceClaim, reason: Failure): Promise<void>
}
type Dependencies = {
  enabled: boolean
  jobReferenceKey: Uint8Array
  store: Store
  download(input: {mediaId: string;maxBytes: number}): Promise<{bytes: Uint8Array;mimeType: string;status: number}>
  transcribe(input: {jobRef: string;bytes: Uint8Array;mimeType: string;sha256: string;signal: AbortSignal}): Promise<TranscriptionResult>
  clock?: () => Date
}
type Outcome = 'disabled' | 'idle' | 'busy' | 'held' | 'completed' | 'stale'

type ScopedQuery = (sql:string,params:unknown[])=>Promise<{rows:Record<string,unknown>[]}>
type VoiceOwner = {scopeRef:string;ownerRevision:string;proofDigest:string}
const failureCode:Record<Failure,string> = {
  'invalid-media':'integrity',
  'download-unavailable':'provider-unavailable',
  'transcription-unavailable':'provider-unavailable',
  'uncertain-transcript':'confidence',
  'lease-expired':'timeout',
}

/** The supplied query uses the existing restricted worker with the five
 * voice-only function grants and explicit owner-test transaction setting. */
export function createScopedVoiceStore(input:{query:ScopedQuery;owner:VoiceOwner;inboundId:string}):Store{
  const args=[input.owner.scopeRef,input.owner.ownerRevision,input.owner.proofDigest,input.inboundId]
  return {
    async claim(){
      const lease=randomUUID()
      const claimed=await input.query('SELECT * FROM movil_audio.claim($1,$2,$3,$4::uuid,$5::uuid)',[...args,lease])
      if(claimed.rows.length!==1)return null
      const row=claimed.rows[0]
      if(row.job_id!==input.inboundId||row.lease_token!==lease||typeof row.media_id!=='string'||
        typeof row.mime_type!=='string'||!acceptedMime.includes(row.mime_type as VoiceClaim['mimeType'])||
        typeof row.source_sha256!=='string'||!(row.lease_until instanceof Date)&&typeof row.lease_until!=='string')return null
      const deadline=row.lease_until instanceof Date?new Date(row.lease_until.getTime()):new Date(row.lease_until)
      return {inboundId:input.inboundId,lease,mediaId:row.media_id,mimeType:row.mime_type as VoiceClaim['mimeType'],
        sha256:row.source_sha256,deadline}
    },
    async check(claim){
      if(claim.inboundId!==input.inboundId)return false
      const result=await input.query('SELECT movil_audio.check_claim($1,$2,$3,$4::uuid,$5::uuid) AS valid',[...args,claim.lease])
      return result.rows.length===1&&result.rows[0].valid===true
    },
    async complete(claim,result,byteCount){
      if(claim.inboundId!==input.inboundId)return false
      const rows=await input.query('SELECT movil_audio.complete($1,$2,$3,$4::uuid,$5::uuid,$6,$7,$8::numeric,$9::integer,$10::integer) AS status',
        [...args,claim.lease,claim.sha256,result.text,result.confidence,result.durationMs,byteCount])
      return rows.rows.length===1&&rows.rows[0].status==='ready'
    },
    async fail(claim,reason){
      if(claim.inboundId!==input.inboundId)return
      await input.query('SELECT movil_audio.fail($1,$2,$3,$4::uuid,$5::uuid,$6)',[...args,claim.lease,failureCode[reason]])
    },
  }
}

function validClaim(claim: VoiceClaim, now: number) {
  const remaining = claim.deadline instanceof Date ? claim.deadline.getTime() - now : NaN
  return UUID.test(claim.inboundId) && UUID.test(claim.lease) &&
    /^[0-9]{5,40}$/.test(claim.mediaId) && HASH.test(claim.sha256) &&
    acceptedMime.includes(claim.mimeType) && remaining > 0 && remaining <= MAX_LEASE_MS
}

function verifiedBytes(bytes: Uint8Array, mimeType: string, claim: VoiceClaim) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > MAX_VOICE_BYTES || mimeType !== claim.mimeType) return false
  const head = Buffer.from(bytes.subarray(0, 16))
  if (mimeType === 'audio/ogg' && head.subarray(0, 4).toString() !== 'OggS') return false
  if (mimeType === 'audio/wav' && (head.subarray(0, 4).toString() !== 'RIFF' || head.subarray(8, 12).toString() !== 'WAVE')) return false
  return timingSafeEqual(createHash('sha256').update(bytes).digest(), Buffer.from(claim.sha256, 'hex'))
}

function validResult(result: TranscriptionResult) {
  return typeof result?.text === 'string' && result.text.trim().length > 0 && result.text.length <= 1000 &&
    !/[\u0000-\u001f\u007f]/.test(result.text) && Number.isFinite(result.confidence) &&
    result.confidence >= 0 && result.confidence <= 1 &&
    Number.isSafeInteger(result.durationMs) && result.durationMs > 0 && result.durationMs <= MAX_VOICE_DURATION_MS
}

/** The store must authenticate the current scope, latest
 * native message, consent and lease in each transaction. The transcription port
 * receives only the audio bytes and hash, never a customer or conversation ID.
 * No send, financial operation or retry is performed here. */
export function createVoiceTranscriptionRunner(input: Dependencies) {
  if(input.jobReferenceKey.byteLength!==32||input.jobReferenceKey.every(value=>value===0))throw Error('Invalid voice reference key')
  const clock = input.clock ?? (() => new Date())
  let running = false
  async function held(claim: VoiceClaim, reason: Failure): Promise<Outcome> {
    try { await input.store.fail(claim, reason) } catch { /* The lease expires closed. */ }
    return 'held'
  }
  return {
    async tick(): Promise<Outcome> {
      if (!input.enabled) return 'disabled'
      if (running) return 'busy'
      running = true
      try {
        let claim: VoiceClaim | null
        try { claim = await input.store.claim() } catch { return 'held' }
        if (!claim) return 'idle'
        if (!validClaim(claim, clock().getTime())) return 'held'
        let media: Awaited<ReturnType<Dependencies['download']>>
        try {
          media = await input.download({mediaId: claim.mediaId, maxBytes: MAX_VOICE_BYTES})
        } catch { return held(claim, 'download-unavailable') }
        if (media.status !== 200 || !verifiedBytes(media.bytes, media.mimeType, claim)) return held(claim, 'invalid-media')
        // Consent or the latest native turn can change while Meta transfers the audio.
        try { if (!await input.store.check(claim)) return 'stale' } catch { return held(claim, 'transcription-unavailable') }
        const remaining = Math.min(MAX_VOICE_DURATION_MS, claim.deadline.getTime() - clock().getTime())
        if (remaining <= 0) return held(claim, 'lease-expired')
        const controller = new AbortController()
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => {controller.abort(); reject(new Error('transcription timeout'))}, remaining)
          })
          const result = await Promise.race([input.transcribe({
            jobRef:createHmac('sha256',input.jobReferenceKey).update(JSON.stringify(['movil-audio-job-ref-v1',claim.inboundId,claim.sha256])).digest('hex'),
            bytes: media.bytes, mimeType: media.mimeType, sha256: claim.sha256, signal: controller.signal,
          }), timeout])
          if (!validResult(result)) return held(claim, 'uncertain-transcript')
          if (clock().getTime() >= claim.deadline.getTime()) return held(claim, 'lease-expired')
          // The database CAS is authoritative for revocation, staleness and replay.
          const committed = await input.store.complete(claim, {...result, text: result.text.trim()}, media.bytes.length)
          return committed ? 'completed' : 'stale'
        } catch { return held(claim, 'transcription-unavailable') }
        finally { if (timer !== undefined) clearTimeout(timer) }
      } finally { running = false }
    },
  }
}
