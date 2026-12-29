import * as fs from 'node:fs/promises'
import { constants } from 'node:fs'

const DATA = '/data'
const UID = 1000
const GID = 1000
const ledgerFiles = ['audio-ledger.sqlite', 'audio-ledger.sqlite-wal', 'audio-ledger.sqlite-shm', 'audio-ledger.sqlite-journal']
const fixedErrors = new Set(['PLATFORM', 'DIRECTORY', 'LEDGER_FILE', 'OWNERSHIP', 'DROP', 'VERIFY', 'ACCESS'])
const fail = stage => new Error(stage)

function isPrivateLedgerFile(stat) {
  return stat.isFile() && stat.nlink === 1 && stat.uid === UID && stat.gid === GID && (stat.mode & 0o077) === 0
}

export async function assertUnprivilegedRuntime({ os = process, filesystem = fs } = {}) {
  if (os.platform !== 'linux' || os.getuid() !== UID || os.geteuid() !== UID ||
      os.getgid() !== GID || os.getegid() !== GID || os.getgroups().some(group => group !== GID)) throw fail('VERIFY')
  // Check all real/effective/saved/filesystem IDs and that no effective,
  // permitted or ambient capabilities survive the irreversible setuid.
  const status = await filesystem.readFile('/proc/self/status', 'utf8').catch(() => { throw fail('VERIFY') })
  const ids = name => status.match(new RegExp(`^${name}:\\s+(\\d+)\\s+(\\d+)\\s+(\\d+)\\s+(\\d+)$`, 'm'))?.slice(1)
  const all = (values, expected) => values?.length === 4 && values.every(value => value === String(expected))
  const noCaps = name => /^0+$/.test(status.match(new RegExp(`^${name}:\\s+([a-fA-F0-9]+)$`, 'm'))?.[1] ?? '')
  if (!all(ids('Uid'), UID) || !all(ids('Gid'), GID) || !['CapEff', 'CapPrm', 'CapAmb'].every(noCaps)) throw fail('VERIFY')
}

/** Only the fixed volume root may be changed. Existing database entries must
 * already belong to the unprivileged service and are never repaired as root. */
export async function prepareVolumeAndDropPrivileges({ os = process, filesystem = fs } = {}) {
  if (os.platform !== 'linux' || os.getuid() !== 0 || os.geteuid() !== 0) throw fail('PLATFORM')
  let volume
  try {
    if (await filesystem.realpath(DATA) !== DATA) throw fail('DIRECTORY')
    // Work through a no-follow directory descriptor, avoiding path-based chmod
    // or ownership changes to a symlink or to a replacement path.
    volume = await filesystem.open(DATA, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY)
    const before = await volume.stat()
    if (!before.isDirectory()) throw fail('DIRECTORY')
    for (const name of ledgerFiles) {
      const file = await filesystem.lstat(`${DATA}/${name}`).catch(error => {
        if (error?.code === 'ENOENT') return null
        throw fail('LEDGER_FILE')
      })
      if (file && !isPrivateLedgerFile(file)) throw fail('LEDGER_FILE')
    }
    await volume.chown(UID, GID).catch(() => { throw fail('OWNERSHIP') })
    // chown can alter mode bits on some filesystems, so apply mode afterwards.
    await volume.chmod(0o700).catch(() => { throw fail('OWNERSHIP') })
    const after = await volume.stat()
    if (after.dev !== before.dev || after.ino !== before.ino || !after.isDirectory() ||
        after.uid !== UID || after.gid !== GID || (after.mode & 0o7777) !== 0o700) throw fail('OWNERSHIP')
  } catch (error) {
    throw fixedErrors.has(error?.message) ? error : fail('DIRECTORY')
  } finally {
    if (volume) await volume.close().catch(() => { throw fail('DIRECTORY') })
  }

  try {
    os.setgroups([])
    os.setgid(GID)
    os.setuid(UID)
  } catch { throw fail('DROP') }
  await assertUnprivilegedRuntime({ os, filesystem })
  try {
    await filesystem.access(DATA, constants.R_OK | constants.W_OK | constants.X_OK)
    const dir = await filesystem.lstat(DATA)
    if (!dir.isDirectory() || dir.uid !== UID || dir.gid !== GID || (dir.mode & 0o7777) !== 0o700) throw fail('ACCESS')
  } catch { throw fail('ACCESS') }
  os.umask(0o077)
}

export function bootstrapStage(error) {
  return fixedErrors.has(error?.message) ? `BOOTSTRAP_${error.message}` : 'BOOTSTRAP_APPLICATION'
}
