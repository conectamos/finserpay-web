import test from 'node:test'
import assert from 'node:assert/strict'
import { constants } from 'node:fs'
import { prepareVolumeAndDropPrivileges, assertUnprivilegedRuntime, bootstrapStage } from '../src/bootstrap.mjs'
import { createAudioServer } from '../src/server.mjs'

function fixture(options = {}) {
  const calls = []
  let uid = 0, gid = 0, groups = [0]
  let directory = { dev: 10, ino: 20, uid: 0, gid: 0, mode: 0o40755, isDirectory: () => true }
  const missing = () => Object.assign(new Error('synthetic missing'), { code: 'ENOENT' })
  const os = {
    platform: options.platform ?? 'linux', getuid: () => uid, geteuid: () => uid,
    getgid: () => gid, getegid: () => gid, getgroups: () => groups,
    setgroups(next) { calls.push('groups'); groups = next },
    setgid(next) { calls.push('gid'); gid = next },
    setuid(next) { calls.push('uid'); if (!options.dropUnchanged) uid = next },
    umask(value) { calls.push('umask'); assert.equal(value, 0o077) }
  }
  const filesystem = {
    async realpath(path) { calls.push('realpath'); assert.equal(path, '/data'); return options.realpath ?? path },
    async open(path, flags) {
      calls.push('open'); assert.equal(path, '/data')
      assert.equal(flags, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY)
      return {
        async stat() { return { ...directory } },
        async chown(nextUid, nextGid) {
          calls.push('chown'); assert.equal(uid, 0); assert.equal(nextUid, 1000); assert.equal(nextGid, 1000)
          if (options.chownFailure) throw Error('sensitive detail')
          directory = { ...directory, uid: nextUid, gid: nextGid }
        },
        async chmod(mode) { calls.push('chmod'); assert.equal(mode, 0o700); directory = { ...directory, mode: 0o40000 | mode } },
        async close() { calls.push('close') }
      }
    },
    async lstat(path) {
      calls.push(path)
      if (path === '/data') return { ...directory }
      if (options.files?.[path]) return options.files[path]
      throw missing()
    },
    async readFile(path, encoding) {
      calls.push('status'); assert.equal(path, '/proc/self/status'); assert.equal(encoding, 'utf8')
      assert.equal(uid, 1000); assert.equal(gid, 1000)
      return `Uid:\t1000\t1000\t${options.savedRoot ? '0' : '1000'}\t1000\nGid:\t1000\t1000\t1000\t1000\nCapEff:\t${options.capability ? '0000000000000001' : '0000000000000000'}\nCapPrm:\t0000000000000000\nCapAmb:\t0000000000000000\n`
    },
    async access(path, flags) {
      calls.push('access'); assert.equal(path, '/data'); assert.equal(flags, constants.R_OK | constants.W_OK | constants.X_OK)
      assert.equal(uid, 1000); assert.equal(gid, 1000)
      if (options.denied) throw Error('sensitive permission detail')
    }
  }
  return { os, filesystem, calls }
}

const regular = { uid: 1000, gid: 1000, mode: 0o100600, nlink: 1, isFile: () => true }

test('root fixes only exact no-follow volume directory, then permanently drops privileges', async () => {
  const f = fixture({ files: { '/data/audio-ledger.sqlite': regular, '/data/audio-ledger.sqlite-wal': regular } })
  await prepareVolumeAndDropPrivileges(f)
  assert.deepEqual(f.calls, ['realpath', 'open', '/data/audio-ledger.sqlite', '/data/audio-ledger.sqlite-wal',
    '/data/audio-ledger.sqlite-shm', '/data/audio-ledger.sqlite-journal', 'chown', 'chmod', 'close',
    'groups', 'gid', 'uid', 'status', 'access', '/data', 'umask'])
  assert.equal(f.os.getuid(), 1000)
  assert.equal(f.os.getgid(), 1000)
  await assertUnprivilegedRuntime(f)
})

test('root rejects symlink path and SQLite files with foreign owner, unsafe mode, type or hard links', async () => {
  const foreign = [ { uid: 0 }, { gid: 0 }, { mode: 0o100640 }, { isFile: () => false }, { nlink: 2 } ]
  for (const patch of foreign) {
    const f = fixture({ files: { '/data/audio-ledger.sqlite-shm': { ...regular, ...patch } } })
    await assert.rejects(prepareVolumeAndDropPrivileges(f), /^Error: LEDGER_FILE$/)
    assert.equal(f.calls.includes('chown'), false)
    assert.equal(f.calls.includes('uid'), false)
  }
  const f = fixture({ realpath: '/other' })
  await assert.rejects(prepareVolumeAndDropPrivileges(f), /^Error: DIRECTORY$/)
  assert.deepEqual(f.calls, ['realpath'])
})

test('failed ownership, incomplete privilege drop, retained capabilities and unwritable volume fail closed', async () => {
  for (const [options, stage] of [
    [{ chownFailure: true }, 'OWNERSHIP'], [{ dropUnchanged: true }, 'VERIFY'],
    [{ savedRoot: true }, 'VERIFY'], [{ capability: true }, 'VERIFY'], [{ denied: true }, 'ACCESS']
  ]) {
    const f = fixture(options)
    await assert.rejects(prepareVolumeAndDropPrivileges(f), error => bootstrapStage(error) === `BOOTSTRAP_${stage}`)
    assert.notEqual(f.calls.at(-1), 'umask')
  }
  assert.equal(bootstrapStage(Error('secret filesystem detail')), 'BOOTSTRAP_APPLICATION')
  const windows = fixture({ platform: 'win32' })
  await assert.rejects(prepareVolumeAndDropPrivileges(windows), /^Error: PLATFORM$/)
  assert.equal(windows.calls.length, 0)
})

test('private listener accepts IPv6 and IPv4 on one dual-stack socket', async t => {
  const server = createAudioServer()
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen({ host: '::', port: 0, ipv6Only: false }, resolve)
    })
  } catch (error) {
    if (['EAFNOSUPPORT', 'EADDRNOTAVAIL'].includes(error.code)) return t.skip('Host lacks IPv6 loopback')
    throw error
  }
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve) }))
  const port = server.address().port
  for (const host of ['127.0.0.1', '[::1]']) {
    const response = await fetch(`http://${host}:${port}/health`)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { status: 'disabled', busy: false })
  }
})
