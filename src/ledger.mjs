import { DatabaseSync } from 'node:sqlite'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

const RESPONSE_TTL = 15 * 60_000
const JOB_TTL = 7 * 24 * 60 * 60_000
const LEASE = 45_000
const held = reason => ({ status: 'held', reason })

/** Durable per-job reconciliation without storing source media. */
export function openLedger({ path, key, now = Date.now, maxJobs = 50_000 }) {
  if (!Buffer.isBuffer(key) || key.length !== 32 || !Number.isSafeInteger(maxJobs) || maxJobs < 1 || maxJobs > 50_000) {
    throw new Error('Invalid ledger configuration')
  }
  const db = new DatabaseSync(path)
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=1000;
    PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS jobs (
      ref TEXT PRIMARY KEY, hash TEXT NOT NULL, mime TEXT NOT NULL,
      created_at INTEGER NOT NULL, lease_until INTEGER NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('running','terminal','expired')),
      completed_at INTEGER, iv BLOB, tag BLOB, ciphertext BLOB
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS one_active_job ON jobs(state) WHERE state='running';
    CREATE INDEX IF NOT EXISTS jobs_created ON jobs(created_at);`)

  const lookup = db.prepare('SELECT * FROM jobs WHERE ref=?')
  const aad = row => Buffer.from(JSON.stringify([row.ref, row.hash, row.mime, row.lease_until]))
  function encrypt(row, value) {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(aad(row))
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()])
    return { iv, tag: cipher.getAuthTag(), ciphertext }
  }
  function decrypt(row) {
    if (!row.ciphertext) return held('expired')
    const decipher = createDecipheriv('aes-256-gcm', key, row.iv)
    decipher.setAAD(aad(row))
    decipher.setAuthTag(row.tag)
    return JSON.parse(Buffer.concat([decipher.update(row.ciphertext), decipher.final()]).toString('utf8'))
  }
  function transaction(work) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const value = work()
      db.exec('COMMIT')
      return value
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  function prune(at) {
    db.prepare(`UPDATE jobs SET state='expired', completed_at=?, iv=NULL, tag=NULL, ciphertext=NULL
      WHERE state='running' AND lease_until<=?`).run(at, at)
    db.prepare(`UPDATE jobs SET state='expired', iv=NULL, tag=NULL, ciphertext=NULL
      WHERE state='terminal' AND completed_at<=?`).run(at - RESPONSE_TTL)
    db.prepare("DELETE FROM jobs WHERE state='expired' AND created_at<=?").run(at - JOB_TTL)
  }
  return {
    claim({ ref, hash, mime }) {
      return transaction(() => {
        const at = now()
        prune(at)
        const existing = lookup.get(ref)
        if (existing) {
          if (existing.hash !== hash || existing.mime !== mime) return { kind: 'mismatch' }
          if (existing.state === 'running') return { kind: 'busy' }
          try { return { kind: 'replay', result: decrypt(existing) } }
          catch { return { kind: 'replay', result: held('integrity') } }
        }
        if (db.prepare("SELECT 1 FROM jobs WHERE state='running'").get()) return { kind: 'busy' }
        if (db.prepare('SELECT count(*) AS total FROM jobs').get().total >= maxJobs) return { kind: 'capacity' }
        const lease = at + LEASE
        db.prepare("INSERT INTO jobs(ref,hash,mime,created_at,lease_until,state) VALUES(?,?,?,?,?,'running')")
          .run(ref, hash, mime, at, lease)
        return { kind: 'claimed', lease }
      })
    },
    complete({ ref, lease, result }) {
      return transaction(() => {
        const at = now()
        const row = lookup.get(ref)
        if (!row || row.state !== 'running' || row.lease_until !== lease || at >= lease) return false
        const { iv, tag, ciphertext } = encrypt(row, result)
        return db.prepare(`UPDATE jobs SET state='terminal',completed_at=?,iv=?,tag=?,ciphertext=?
          WHERE ref=? AND lease_until=? AND state='running'`).run(at, iv, tag, ciphertext, ref, lease).changes === 1
      })
    },
    maintain() {
      transaction(() => prune(now()))
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    },
    close() { db.close() }
  }
}
